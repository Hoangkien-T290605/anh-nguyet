// Kiểm tra thông tin tra cứu và giới hạn dữ liệu trả về công khai.
const { createRateLimiter } = require("./auth-rate-limit");

const notFound = "Không tìm thấy đơn hàng phù hợp.";
const windowMs = 15 * 60 * 1000;
const limitMessage = "Bạn đã tra cứu quá nhiều lần. Vui lòng thử lại sau.";
const requestIp = (req) => req.ip || req.socket?.remoteAddress || "unknown";

// Dùng bộ giới hạn chung theo IP đã được Express xác định.
const limitGuestOrderLookup = createRateLimiter({
  windowMs,
  maxRequests: 30,
  keyGenerator: requestIp,
  message: limitMessage,
});

// Chỉ cung cấp thông tin đặt hàng cần thiết để khách theo dõi tiến trình.
function publicOrder(row, items, timing) {
  return {
    id: String(row.id),
    ...timing,
    subtotal: Number(row.subtotal),
    shipping_fee: row.shipping_fee == null ? null : Number(row.shipping_fee),
    discount_amount: Number(row.discount_amount || 0),
    total_amount: Number(row.total_amount),
    status: row.status,
    payment_method: row.payment_method || null,
    payment_status: row.payment_status || "pending",
    items: items.map((item) => ({
      product_name: item.product_name,
      product_image: item.product_image,
      variant_sku: item.variant_sku,
      variant_name_snapshot: item.variant_name_snapshot,
      variant_options: item.variant_options?.map((option) => ({ name: option.name, value: option.value })) || null,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
    })),
  };
}

// Đối chiếu cả hai trường trước khi đọc đơn và trả cùng một lỗi cho hai trường hợp sai.
function createGuestOrderLookup({ findOrder, loadItems, serializeTiming, now = Date.now }) {
  const attempts = new Map();
  const maxKeys = 30000;
  let lastCleanup = 0;

  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const rawId = req.body?.order_id;
    const orderCode = typeof rawId === "string" || typeof rawId === "number" ? String(rawId).trim() : "";
    const orderId = Number(orderCode);
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    if (!/^\d{1,20}$/.test(orderCode) || !Number.isSafeInteger(orderId) ||
        orderId < 1 || !/^[+\d][+\d\s().-]{5,19}$/.test(phone)) {
      return res.status(400).json({ success: false, message: "Vui lòng nhập mã đơn và số điện thoại hợp lệ." });
    }
    // Xử lý tuần tự cùng IP và mã đã chuẩn hóa để các yêu cầu đồng thời không vượt hạn mức.
    const key = JSON.stringify([requestIp(req), orderId]);
    const time = now();
    if (time - lastCleanup >= 60000 || attempts.size >= maxKeys) {
      for (const [id, entry] of attempts) {
        if (!entry.pending && entry.resetAt <= time) attempts.delete(id);
      }
      lastCleanup = time;
    }
    let entry = attempts.get(key);
    if (!entry) {
      if (attempts.size >= maxKeys) {
        return res.status(503).json({ success: false, message: "Dịch vụ tạm thời quá tải. Vui lòng thử lại sau." });
      }
      entry = { failures: 0, resetAt: 0, pending: 0, tail: Promise.resolve() };
      attempts.set(key, entry);
    }
    entry.pending++;
    const previous = entry.tail;
    let release;
    entry.tail = new Promise((resolve) => { release = resolve; });
    await previous;

    try {
      const current = now();
      if (entry.resetAt <= current) {
        entry.resetAt = 0;
        entry.failures = 0;
      }
      if (entry.failures >= 5) {
        res.set("Retry-After", String(Math.ceil((entry.resetAt - current) / 1000)));
        return res.status(429).json({ success: false, message: limitMessage });
      }
      const row = await findOrder(orderId, phone);
      if (!row) {
        if (!entry.failures) entry.resetAt = now() + windowMs;
        entry.failures++;
        return res.status(404).json({ success: false, message: notFound });
      }
      entry.failures = 0;
      entry.resetAt = 0;
      const items = await loadItems(row.id);
      return res.json({ success: true, data: publicOrder(row, items, serializeTiming(row)) });
    } catch (error) {
      console.error("Lỗi tra cứu đơn hàng công khai:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tra cứu đơn hàng. Vui lòng thử lại." });
    } finally {
      entry.pending--;
      if (!entry.pending && !entry.failures) attempts.delete(key);
      release();
    }
  };
}

module.exports = { createGuestOrderLookup, limitGuestOrderLookup };
