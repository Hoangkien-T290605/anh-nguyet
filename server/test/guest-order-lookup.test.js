// Kiểm thử API công khai và tiến trình chung mà không ghi dữ liệu nghiệp vụ.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createGuestOrderLookup, limitGuestOrderLookup } = require("../guest-order-lookup");

function response() {
  return {
    statusCode: 200, headers: {},
    set(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("tra cứu yêu cầu cả mã và số điện thoại, chỉ trả một đơn với danh sách trường công khai", async () => {
  let itemReads = 0;
  let orderReads = 0;
  const handler = createGuestOrderLookup({
    findOrder(id, phone) {
      orderReads++;
      if (id !== 12 || phone !== "0901234567") return null;
      return { id, status: "cancelled", subtotal: "150000", shipping_fee: "20000",
        discount_amount: "10000", total_amount: "160000", payment_method: "cod", payment_status: "unpaid",
        customer_id: null, recipient_phone: phone, recipient_name: "Người nhận", shipping_address: "Địa chỉ" };
    },
    loadItems() {
      itemReads++;
      return [{ product_name: "Trà", product_image: "/uploads/a.jpg", variant_sku: "TR01",
        variant_name_snapshot: "Hộp", variant_options: [{ id: 7, name: "Cỡ", value: "Lớn" }],
        quantity: 2, unit_price: 75000, line_total: 150000, product_id: 5, id: 7 }];
    },
    serializeTiming: () => ({ created_at: "2026-12-11T01:00:00.000Z", completed_at: null }),
  });
  for (const body of [{}, { order_id: 12 }, { phone: "0901234567" }, { order_id: true, phone: "0901234567" }]) {
    const res = response();
    await handler({ body }, res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(orderReads, 0);
  const wrongId = response();
  const wrongPhone = response();
  await handler({ body: { order_id: 13, phone: "0901234567" } }, wrongId);
  await handler({ body: { order_id: 12, phone: "0911234567" } }, wrongPhone);
  assert.equal(wrongId.statusCode, 404);
  assert.deepEqual(wrongId.body, wrongPhone.body);
  assert.equal(itemReads, 0);
  const res = response();
  await handler({ body: { order_id: "12", phone: " 0901234567 " } }, res);
  assert.equal(itemReads, 1);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body, {
    success: true, data: {
      id: "12", created_at: "2026-12-11T01:00:00.000Z", completed_at: null,
      status: "cancelled", subtotal: 150000, shipping_fee: 20000, discount_amount: 10000,
      total_amount: 160000, payment_method: "cod", payment_status: "unpaid", items: [{
        product_name: "Trà", product_image: "/uploads/a.jpg", variant_sku: "TR01",
        variant_name_snapshot: "Hộp", variant_options: [{ name: "Cỡ", value: "Lớn" }],
        quantity: 2, unit_price: 75000, line_total: 150000,
      }],
    },
  });
});

test("tra cứu lần thứ 31 bị chặn theo IP và có Retry-After", () => {
  const req = { ip: "192.0.2.100" };
  let passed = 0;
  for (let i = 0; i < 30; i++) limitGuestOrderLookup(req, response(), () => passed++);
  const res = response();
  limitGuestOrderLookup(req, res, () => passed++);
  assert.equal(passed, 30);
  assert.equal(res.statusCode, 429);
  assert.ok(Number(res.headers["Retry-After"]) > 0);
  limitGuestOrderLookup({ ip: "192.0.2.101" }, response(), () => passed++);
  assert.equal(passed, 31);
});

test("tra cứu cả đơn có tài khoản và vãng lai theo số nhận hàng đã lưu", async () => {
  const orders = [
    { id: 973, customer_id: 12, account_phone: "0901234567", recipient_phone: "0901234568" },
    { id: 974, customer_id: null, recipient_phone: "0901234569" },
  ];
  const handler = createGuestOrderLookup({
    findOrder: (id, phone) => orders.find((row) => row.id === id && row.recipient_phone === phone),
    loadItems: () => [], serializeTiming: () => ({}),
  });
  for (const order of orders) {
    const res = response();
    await handler({ body: { order_id: order.id, phone: order.recipient_phone } }, res);
    assert.equal(res.body.data.id, String(order.id));
    for (const key of ["customer_id", "account_phone", "recipient_phone"]) {
      assert.equal(Object.hasOwn(res.body.data, key), false);
    }
  }
  const res = response();
  await handler({ body: { order_id: 973, phone: orders[0].account_phone } }, res);
  assert.equal(res.statusCode, 404);
});

test("năm lần sai liên tiếp khóa theo IP và mã, kể cả yêu cầu đồng thời", async () => {
  let now = 0;
  let reads = 0;
  const window = 15 * 60000;
  const handler = createGuestOrderLookup({
    async findOrder(id, phone) {
      reads++;
      await Promise.resolve();
      return phone === "0901234567" ? { id } : null;
    },
    loadItems: () => [], serializeTiming: () => ({}), now: () => now,
  });
  async function call(order_id = 973, phone = "0901234568", ip = "192.0.2.100") {
    const res = response();
    await handler({ body: { order_id, phone }, ip }, res);
    return res;
  }
  for (let i = 0; i < 4; i++) assert.equal((await call()).statusCode, 404);
  assert.equal((await call(973, "0901234567")).statusCode, 200);
  const parallel = await Promise.all(Array.from({ length: 8 }, (_, index) => call(index % 2 ? "000973" : 973)));
  assert.deepEqual(parallel.map((res) => res.statusCode), [404, 404, 404, 404, 404, 429, 429, 429]);
  assert.equal(reads, 10);
  assert.equal(parallel[5].headers["Retry-After"], "900");
  assert.equal((await call(974)).statusCode, 404);
  assert.equal((await call(973, "0901234567", "192.0.2.101")).statusCode, 200);
  now = window - 1500;
  assert.equal((await call(973, "0901234567")).headers["Retry-After"], "2");
  now = window;
  assert.equal((await call(973, "0901234567")).statusCode, 200);
});

test("tiến trình dùng chung hiển thị đúng năm bước và trạng thái hủy", async () => {
  const { renderOrderProgress, renderOrderStatus } = await import("../../frontend/src/js/components/order-progress.js");
  const states = [["pending_confirmation", "Chờ xác nhận"], ["confirmed", "Đã xác nhận"],
    ["preparing", "Đang chuẩn bị"], ["shipping", "Đang giao hàng"], ["completed", "Hoàn thành"]];
  for (const [status, label] of states) {
    const html = renderOrderProgress({ status });
    assert.match(renderOrderStatus(status), new RegExp(label));
    assert.match(html, new RegExp(`aria-current="step"[\\s\\S]*?<strong>${label}</strong>`));
  }
  const cancelled = renderOrderProgress({ status: "cancelled" });
  assert.match(cancelled, /Đã hủy/);
  assert.doesNotMatch(cancelled, /aria-current="step"/);
});
