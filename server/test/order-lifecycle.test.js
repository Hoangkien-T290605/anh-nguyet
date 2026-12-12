// Kiểm thử giao dịch COD, chuyển trạng thái, hoàn tồn và xử lý yêu cầu lặp.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8").replace(/\r\n/g, "\n");
const start = source.indexOf('app.patch(\n  "/api/admin/orders/:id/status",');
const end = source.indexOf("\n// Danh sách khách hàng", start);

// Mô phỏng dữ liệu và các điểm lỗi để kiểm tra rollback đơn COD mà không ghi MySQL.
function orderFixture({ future = false, failHistory = false, failCompletion = false, status = "pending_confirmation" } = {}) {
  let state = { status, payment: "unpaid", stock: 6, usage: "reserved", usageCount: 1, movements: [], completionWrites: 0 };
  let backup;
  let handler;
  const connection = {
    async beginTransaction() { backup = structuredClone(state); },
    async commit() { backup = undefined; },
    async rollback() { state = backup; },
    release() {},
    async execute(sql, args) {
      if (sql.startsWith("SELECT id, status")) return [[{
        id: 11, status: state.status, payment_method: "cod", payment_status: state.payment, is_future: Number(future),
      }]];
      if (sql.includes("FROM order_items")) return [[{ id: 20, product_id: 8, variant_id: 5, quantity: 2 }]];
      if (sql.includes("FROM product_variants")) return [[{ product_id: 8, stock: state.stock }]];
      if (sql.startsWith("UPDATE product_variants")) state.stock = args[0];
      else if (sql.startsWith("INSERT INTO inventory_movements")) {
        if (failHistory) throw new Error("inventory journal unavailable");
        state.movements.push(Array.from(args));
      } else if (sql.startsWith("SELECT voucher_id")) return [state.usage === "reserved" ? [{ voucher_id: 12 }] : []];
      else if (sql.startsWith("UPDATE voucher_redemptions")) state.usage = sql.includes("'released'") ? "released" : "redeemed";
      else if (sql.startsWith("UPDATE vouchers")) state.usageCount -= 1;
      else if (sql.startsWith("UPDATE orders SET status")) {
        state.status = args[0];
        if (sql.includes("payment_status = 'paid'")) state.payment = "paid";
      } else if (sql.startsWith("INSERT INTO order_completion_dates")) {
        if (failCompletion) throw new Error("completion history unavailable");
        state.completionWrites += 1;
      }
      else assert.fail(`Unexpected SQL: ${sql}`);
      return [{}];
    },
  };
  // Mang mã lỗi nghiệp vụ từ khối xử lý đến nơi tạo phản hồi HTTP.
  class RouteError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), {
    app: { patch(_route, _auth, _staff, callback) { handler = callback; } },
    xacThucToken() {}, yeuCauQuyenNhanVien() {},
    docSoNguyenDuong: Number, LoiApiDonHang: RouteError,
    ORDER_STATUSES: new Set(["pending_confirmation", "confirmed", "preparing", "shipping", "completed", "cancelled"]),
    pool: { getConnection: async () => connection, execute: async () => [[{ customer_id: 2, status: state.status }]] },
    coCotVariantOrderItem: true, coCotVariantInventory: true, coBangLichSuTonKho: true,
    coCotTrangThaiLuotVoucher: true, orderCompletionAuditReady: true, crypto,
    cotViTriGiaoHangSelect: () => "",
    cotKhuVucVanChuyenDonHangSelect: () => "", cotVoucherDonHangSelect: () => "",
    orderTimingColumns: () => "created_at", layChiTietDonHang: async () => new Map(), chuanHoaDonHang: (row) => row,
    console: { error() {} },
  });
  return {
    state: () => state,
    async setStatus(status, codCollected) {
      let responseCode = 200;
      const req = { params: { id: "11" }, body: { status, cod_collected: codCollected }, user: { id: 31 } };
      await handler(req, { status(code) { responseCode = code; return this; }, json() {} });
      return responseCode;
    },
  };
}

test("COD requires explicit collection and updates payment and voucher only once", async () => {
  const order = orderFixture();
  assert.equal(await order.setStatus("shipping"), 409);
  for (const status of ["confirmed", "preparing", "shipping"]) {
    assert.equal(await order.setStatus(status, true), 200);
    assert.equal(order.state().payment, "unpaid");
  }
  for (const input of [undefined, false, "true"]) assert.equal(await order.setStatus("completed", input), 409);
  assert.equal(order.state().usage, "reserved");
  assert.equal(await order.setStatus("completed", true), 200);
  assert.equal(await order.setStatus("completed", true), 200);
  assert.equal(order.state().status, "completed");
  assert.equal(order.state().payment, "paid");
  assert.equal(order.state().completionWrites, 1);
  assert.equal(order.state().usage, "redeemed");
  assert.equal(order.state().usageCount, 1);
  assert.equal(order.state().stock, 6);
  assert.equal(await order.setStatus("cancelled"), 409);
});

test("a failed COD completion rolls back payment, status, and voucher changes", async () => {
  const order = orderFixture({ status: "shipping", failCompletion: true });
  const before = structuredClone(order.state());
  assert.equal(await order.setStatus("completed", true), 500);
  assert.deepEqual(order.state(), before);
});

test("replaying completion cannot mark a historical unpaid order as collected", async () => {
  const order = orderFixture({ status: "completed" });
  assert.equal(await order.setStatus("completed", true), 409);
  assert.equal(order.state().payment, "unpaid");
});

test("cancellation restores the exact Variant once and releases the voucher once", async () => {
  const order = orderFixture();
  assert.equal(await order.setStatus("cancelled"), 200);
  assert.equal(await order.setStatus("cancelled"), 200);
  assert.equal(order.state().stock, 8);
  assert.equal(order.state().usage, "released");
  assert.equal(order.state().usageCount, 0);
  assert.equal(order.state().movements.length, 1);
  assert.deepEqual(order.state().movements[0].slice(0, 3), [8, 5, 20]);
  assert.deepEqual(order.state().movements[0].slice(5, 8), [2, 6, 8]);
});

test("future orders and failed inventory history leave state unchanged", async () => {
  for (const [fixture, status] of [[{ future: true }, 409], [{ failHistory: true }, 500]]) {
    const order = orderFixture(fixture);
    const before = structuredClone(order.state());
    assert.equal(await order.setStatus("cancelled"), status);
    assert.deepEqual(order.state(), before);
  }
});
// Kiểm thử chuyển trạng thái đơn, hoàn tồn và giải phóng voucher bằng dữ liệu trong bộ nhớ.
