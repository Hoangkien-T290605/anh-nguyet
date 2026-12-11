// Kiểm thử API xác thực voucher nhận diện đúng phạm vi khách và tài khoản.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const path = require("node:path");

const serverSource = fs.readFileSync(
  path.join(__dirname, "..", "server.js"),
  "utf8",
);
const routeStart = serverSource.indexOf('app.post("/api/vouchers/validate"');
const orderHandlerStart = serverSource.indexOf(
  "async function xuLyTaoDonHang",
  routeStart,
);
const voucherValidationRoute = serverSource.slice(routeStart, orderHandlerStart);

test("variant voucher validation uses the optional authenticated customer ID", () => {
  assert.notEqual(routeStart, -1);
  assert.notEqual(orderHandlerStart, -1);
  assert.doesNotMatch(voucherValidationRoute, /\bcheckoutCustomerId\b/);
  assert.match(
    voucherValidationRoute,
    /kiemTraVoucher\(pool,\s*code,\s*subtotalCents,\s*false,\s*req\.user\?\.id\s*\?\?\s*null\)/,
  );
});
// Kiểm thử giới hạn dữ liệu và tài khoản trong luồng kiểm tra voucher.
