// Kiểm thử giới hạn theo khóa, cửa sổ thời gian và sức chứa bộ nhớ.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createRateLimiter } = require("../auth-rate-limit");

// Mô phỏng một yêu cầu để quan sát quyết định của middleware giới hạn tần suất.
function send(middleware, ip) {
  let proceeded = false;
  let statusCode = 200;
  let body;
  const headers = {};
  const response = {
    set(name, value) {
      headers[name] = value;
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };

  middleware({ ip }, response, () => {
    proceeded = true;
  });
  return { body, headers, proceeded, statusCode };
}

test("rate limiter rejects requests over the limit and reports the reset delay", () => {
  let currentTime = 1000;
  const limiter = createRateLimiter({
    windowMs: 30_000,
    maxRequests: 2,
    keyGenerator: (req) => req.ip,
    now: () => currentTime,
  });

  assert.equal(send(limiter, "192.0.2.1").proceeded, true);
  assert.equal(send(limiter, "192.0.2.1").proceeded, true);
  const limited = send(limiter, "192.0.2.1");

  assert.equal(limited.statusCode, 429);
  assert.equal(limited.proceeded, false);
  assert.equal(limited.headers["Retry-After"], "30");
  assert.equal(limited.body.success, false);

  currentTime += 30_000;
  assert.equal(send(limiter, "192.0.2.1").proceeded, true);
});

test("rate limiter keeps independent client quotas", () => {
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 1,
    keyGenerator: (req) => req.ip,
  });

  assert.equal(send(limiter, "192.0.2.1").proceeded, true);
  assert.equal(send(limiter, "192.0.2.2").proceeded, true);
  assert.equal(send(limiter, "192.0.2.1").statusCode, 429);
});

test("rate limiter bounds per-process key storage", () => {
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 1,
    maxKeys: 1,
    keyGenerator: (req) => req.ip,
  });

  assert.equal(send(limiter, "192.0.2.1").proceeded, true);
  assert.equal(send(limiter, "192.0.2.2").statusCode, 503);
});
// Kiểm thử giới hạn xác thực theo nguồn và giới hạn bộ nhớ.
