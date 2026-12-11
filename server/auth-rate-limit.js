// Middleware giới hạn yêu cầu xác thực theo khóa và cửa sổ thời gian.
function createRateLimiter({
  windowMs,
  maxRequests,
  keyGenerator,
  message = "Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.",
  maxKeys = 10000,
  now = Date.now,
}) {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new TypeError("windowMs phải là số nguyên dương");
  }
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) {
    throw new TypeError("maxRequests phải là số nguyên dương");
  }
  if (typeof keyGenerator !== "function") {
    throw new TypeError("keyGenerator phải là hàm");
  }
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) {
    throw new TypeError("maxKeys phải là số nguyên dương");
  }
  if (typeof now !== "function") {
    throw new TypeError("now phải là hàm");
  }

  const windows = new Map();
  let lastCleanup = 0;

  return function rateLimit(req, res, next) {
    const currentTime = now();
    if (currentTime - lastCleanup >= 60_000 || windows.size >= maxKeys) {
      for (const [key, window] of windows) {
        if (currentTime < window.resetAt) break;
        windows.delete(key);
      }
      lastCleanup = currentTime;
    }

    const key = String(keyGenerator(req) ?? "unknown");
    let window = windows.get(key);
    if (!window || currentTime >= window.resetAt) {
      if (!window && windows.size >= maxKeys) {
        return res.status(503).json({
          success: false,
          message: "Dịch vụ tạm thời quá tải. Vui lòng thử lại sau.",
        });
      }
      if (window) windows.delete(key);
      window = { count: 0, resetAt: currentTime + windowMs };
    }

    if (window.count >= maxRequests) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((window.resetAt - currentTime) / 1000))));
      return res.status(429).json({ success: false, message });
    }

    window.count += 1;
    windows.set(key, window);
    return next();
  };
}

module.exports = { createRateLimiter };
// Giới hạn tần suất xác thực và dọn giới hạn đã hết hạn.
