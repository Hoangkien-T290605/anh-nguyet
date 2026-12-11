// Kiểm thử quyền, dấu kiểm tra và cập nhật đồng thời của hàng đợi tác nghiệp.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { registerStaffQueueRoutes } = require("../staff-queue");

const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const staffGuard = vm.runInNewContext(
  `(${source.match(/^function yeuCauQuyenNhanVien\([\s\S]*?^}/m)[0]})`,
  { coRoleNhanVien: true, coCotTrangThaiNguoiDung: true, coCotDoiMatKhauLanDau: true },
);

const actors = {
  employee: { id: 11, role: "employee", full_name: "Nhân viên mô phỏng" },
  admin: { id: 12, role: "admin", full_name: "Quản trị viên mô phỏng" },
  customer: { id: 13, role: "customer" },
};

// Tạo dữ liệu và kết nối giả cho các trường hợp schema sẵn sàng hoặc ghi thất bại.
function fixture({ ready = true, failInsert = false } = {}) {
  const records = { order: new Set(["1"]), review: new Set(["1", "2"]) };
  const checks = new Map();
  const routes = new Map();
  let queries = 0;
  const app = {
    get: (url, ...handlers) => routes.set(url, handlers),
    patch: (url, ...handlers) => routes.set(url, handlers),
  };
  const pool = {
    async execute(sql, params) {
      queries += 1;
      if (sql.includes("INSERT INTO staff_queue_checks")) {
        assert.doesNotMatch(sql, /ON DUPLICATE KEY UPDATE|INSERT IGNORE/i);
        const [kind, actorId, id] = params;
        if (failInsert) throw new Error("Mock write failed");
        if (!records[kind].has(id)) return [{ affectedRows: 0 }];
        // Hai lời gọi cùng đi vào INSERT, MySQL mô phỏng khóa chính theo loại và mã.
        await new Promise((resolve) => setImmediate(resolve));
        const key = `${kind}:${id}`;
        if (checks.has(key)) throw Object.assign(new Error("Duplicate"), { code: "ER_DUP_ENTRY" });
        checks.set(key, {
          reviewer_id: actorId,
          reviewer_name: Object.values(actors).find((actor) => actor.id === actorId).full_name,
          checked_at: "2026-12-06T03:00:00.123456Z",
        });
        return [{ affectedRows: 1 }];
      }
      const kind = sql.includes("FROM orders item") ? "order" : "review";
      if (sql.includes("COUNT(*)")) {
        assert.match(sql, /WHERE qc\.target_id IS NULL/);
        const total = [...records[kind]].filter((id) => !checks.has(`${kind}:${id}`)).length;
        return [[{ unchecked_total: total }]];
      }
      assert.match(sql, /qc\.target_id IS NOT NULL/);
      return [[checks.get(`${kind}:${params[0]}`)]];
    },
  };
  registerStaffQueueRoutes(app, {
    pool,
    authenticate(req, res, next) {
      req.user = actors[req.role];
      return req.user ? next() : res.status(401).json({});
    },
    staffOnly: staffGuard,
    isReady: () => ready,
    reviewsEnabled: () => true,
  });
  return {
    records,
    queryCount: () => queries,
    async request(url, role, id) {
      const handlers = routes.get(url);
      const req = { role, params: { id } };
      const result = { status: 200 };
      const res = {
        status(status) { result.status = status; return res; },
        json(body) { result.body = body; },
      };
      let index = 0;
      await handlers[index++](req, res, function next() {
        return handlers[index++](req, res, next);
      });
      return result;
    },
  };
}

const order = "/api/admin/orders/:id/staff-check";
const review = "/api/admin/reviews/:id/staff-check";
const counts = "/api/admin/staff-queue/counts";

test("direct queue API rejects anonymous and customer calls before reading or writing", async () => {
  const api = fixture();
  for (const route of [order, review, counts]) {
    assert.equal((await api.request(route, null, "1")).status, 401);
    assert.equal((await api.request(route, "customer", "1")).status, 403);
  }
  assert.equal(api.queryCount(), 0);
  assert.equal((await api.request(order, "admin", "18446744073709551616")).status, 400);
  assert.equal((await api.request(review, "employee", "3")).status, 404);
});

test("new items join legacy unchecked items once and concurrent marks preserve the winner", async () => {
  const api = fixture();
  assert.deepEqual((await api.request(counts, "admin")).body.data, { order: 1, review: 2 });
  api.records.order.add("2");
  api.records.review.add("3");
  assert.deepEqual((await api.request(counts, "employee")).body.data, { order: 2, review: 3 });
  for (const route of [order, review]) {
    const [first, second] = await Promise.all([
      api.request(route, "employee", "1"),
      api.request(route, "admin", "1"),
    ]);
    assert.deepEqual(first.body.data, {
      reviewer_id: actors.employee.id,
      reviewer_name: actors.employee.full_name,
      checked_at: "2026-12-06T03:00:00.123456Z",
    });
    assert.deepEqual(second.body, first.body);
    assert.deepEqual((await api.request(route, "admin", "1")).body, first.body);
  }
  assert.deepEqual((await api.request(counts, "admin")).body.data, { order: 1, review: 2 });
});

test("failed save leaves the item unchecked and missing migration disables queue actions", async () => {
  const failing = fixture({ failInsert: true });
  assert.equal((await failing.request(order, "admin", "1")).status, 500);
  assert.deepEqual((await failing.request(counts, "employee")).body.data, { order: 1, review: 2 });
  const unavailable = fixture({ ready: false });
  assert.equal((await unavailable.request(review, "employee", "1")).status, 503);
  assert.deepEqual((await unavailable.request(counts, "admin")).body.data, { order: null, review: null });
  assert.equal(unavailable.queryCount(), 0);
});
// Kiểm thử quyền truy cập và ghi dấu kiểm tra đơn hàng, đánh giá.
