// Kiểm thử origin được phép và đường dẫn chấp nhận lời mời nhân viên.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createEmployeeInviteUrl,
  resolveFrontendBaseUrl,
} = require("../employee-invite-url");

test("employee invitation links target the deployed frontend page at its origin root", () => {
  assert.equal(
    createEmployeeInviteUrl("token +/=", "https://shop.example", true),
    "https://shop.example/employee-invite.html?token=token+%2B%2F%3D",
  );
});

test("missing and unsafe frontend origins give explicit configuration guidance", () => {
  assert.throws(
    () => resolveFrontendBaseUrl("", true),
    /FRONTEND_BASE_URL.*origin Frontend công khai.*server\/\.env/i,
  );
  assert.throws(
    () => resolveFrontendBaseUrl("https://shop.example/admin", true),
    /không có đường dẫn/,
  );
  assert.throws(
    () => resolveFrontendBaseUrl("http://shop.example", true),
    /production phải dùng HTTPS/,
  );
  assert.equal(resolveFrontendBaseUrl("http://localhost:5500", true), "http://localhost:5500");
});
// Kiểm thử cấu hình origin và liên kết mời nhân viên.
