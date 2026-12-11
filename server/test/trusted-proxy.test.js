// Kiểm thử Express chỉ tin địa chỉ chuyển tiếp từ proxy được cấu hình.
const assert = require("node:assert/strict");
const express = require("express");
const { test } = require("node:test");
const { configureTrustedProxies } = require("../trusted-proxy");

test("proxy forwarding is trusted only from configured proxy addresses", () => {
  const app = express();
  configureTrustedProxies(app, "127.0.0.1, 10.0.0.5");
  const trustsProxy = app.get("trust proxy fn");

  assert.equal(trustsProxy("127.0.0.1", 0), true);
  assert.equal(trustsProxy("10.0.0.5", 0), true);
  assert.equal(trustsProxy("203.0.113.10", 0), false);
});

test("empty proxy configuration leaves Express proxy trust disabled", () => {
  const app = express();

  assert.deepEqual(configureTrustedProxies(app, ""), []);
  assert.equal(app.get("trust proxy"), false);
});

test("invalid proxy ranges fail during configuration", () => {
  const app = express();
  assert.throws(() => configureTrustedProxies(app, "not-an-address"));
});
// Kiểm thử địa chỉ nguồn khi Express chạy trực tiếp hoặc sau proxy tin cậy.
