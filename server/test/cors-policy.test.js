// Kiểm thử origin hợp lệ, danh sách CORS và quy tắc phát triển cục bộ.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { isAllowedCorsOrigin, parseAllowedOrigins } = require("../cors-policy");

test("production CORS only accepts configured exact origins", () => {
  const allowed = parseAllowedOrigins("https://shop.example,https://admin.example");

  assert.equal(isAllowedCorsOrigin("https://shop.example", allowed, true), true);
  assert.equal(isAllowedCorsOrigin("https://shop.example.attacker.test", allowed, true), false);
  assert.equal(isAllowedCorsOrigin("https://other.example", allowed, true), false);
  assert.equal(isAllowedCorsOrigin(undefined, allowed, true), true);
});

test("development permits local frontend origins but not arbitrary sites", () => {
  const allowed = parseAllowedOrigins("");

  assert.equal(isAllowedCorsOrigin("http://127.0.0.1:5500", allowed, false), true);
  assert.equal(isAllowedCorsOrigin("http://localhost:5500", allowed, false), true);
  assert.equal(isAllowedCorsOrigin("https://attacker.test", allowed, false), false);
});

test("CORS configuration rejects malformed and non-origin URLs", () => {
  assert.throws(() => parseAllowedOrigins("not-a-url"), /invalid origin/);
  assert.throws(() => parseAllowedOrigins("https://shop.example/path"), /without paths/);
});
// Kiểm thử quy tắc CORS cho origin cục bộ và môi trường triển khai.
