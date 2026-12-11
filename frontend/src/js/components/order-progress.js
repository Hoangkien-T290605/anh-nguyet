// Ngày giờ, trạng thái và tiến trình dùng chung cho các trang đơn hàng.
import { escapeHTML } from "./product-card.js";

// Thứ tự xử lý theo Backend. Đơn hủy không có lịch sử để suy ra bước trước đó.
const ORDER_STEPS = new Map([
  ["pending_confirmation", "Chờ xác nhận"],
  ["confirmed", "Đã xác nhận"],
  ["preparing", "Đang chuẩn bị"],
  ["shipping", "Đang giao hàng"],
  ["completed", "Hoàn thành"],
]);
const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});
const dayFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
});

// Chuyển dữ liệu thời gian của đơn sang đối tượng ngày hợp lệ trước khi định dạng.
function parseOrderDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Định dạng hoặc xác định ngày của mốc đơn theo giờ Việt Nam.
export function formatOrderDate(value) {
  const date = parseOrderDate(value);
  return date ? dateFormatter.format(date) : "—";
}

// Định dạng hoặc xác định ngày của mốc đơn theo giờ Việt Nam.
export function vietnamOrderDay(value) {
  const date = value instanceof Date ? value : parseOrderDate(value);
  return date && Number.isFinite(date.getTime()) ? dayFormatter.format(date) : "";
}

// Đổi mã trạng thái đơn thành nhãn tiếng Việt.
export function getOrderStatusLabel(status) {
  return status === "cancelled" ? "Đã hủy" : ORDER_STEPS.get(status) || "Đang cập nhật";
}

// Dựng nhãn hoặc tiến trình từ các mốc trạng thái đã biết của đơn hàng.
export function renderOrderStatus(status) {
  const label = getOrderStatusLabel(status);
  const style = status === "completed" ? "complete" : ORDER_STEPS.has(status) || status === "cancelled" ? status : "unknown";
  return `<span class="account-order-status account-order-status-${style}">${label}</span>`;
}

// Dùng cùng nhãn và màu thanh toán trong danh sách, chi tiết và tra cứu.
export function renderPaymentStatus(status, method) {
  if (status === "paid") return '<span class="order-payment-status is-paid">Đã thanh toán</span>';
  const label = status === "unpaid" || (status === "pending" && method === "cod")
    ? "Chưa thanh toán"
    : status === "pending" ? "Chờ thanh toán" : "Không xác định";
  return `<span class="order-payment-status">${label}</span>`;
}

// Dựng nhãn hoặc tiến trình từ các mốc trạng thái đã biết của đơn hàng.
export function renderOrderProgress(order) {
  const status = order.status;
  const steps = Array.from(ORDER_STEPS);
  const current = steps.findIndex(([step]) => step === status);
  const created = parseOrderDate(order.created_at);
  // Hiển thị mốc đã lưu của đơn, tránh suy diễn thời gian từng bước từ updated_at.
  const placedAt = created
    ? `<small>Đặt lúc <time datetime="${escapeHTML(created.toISOString())}">${escapeHTML(dateFormatter.format(created))}</time></small>`
    : "";
  let content;
  if (status === "cancelled") {
    content = `<p class="order-progress-cancelled"><span aria-hidden="true">×</span> <strong>Đã hủy</strong></p>${placedAt}`;
  } else if (current < 0) {
    content = "<p>Đang cập nhật tiến trình đơn hàng.</p>";
  } else {
    content = `<ol class="order-progress-steps" role="list">${steps.map(([status, label], index) => {
      const state = index < current ? "done" : index === current ? "current" : "upcoming";
      const stateLabel = state === "done" ? "Đã qua"
        : state === "upcoming" ? "Sắp tới"
        : status === "completed" ? "Đã hoàn tất" : "Hiện tại";
      const icon = state === "done" || (state === "current" && status === "completed") ? "✓" : index + 1;
      return `<li class="order-progress-step is-${state}"${state === "current" ? ' aria-current="step"' : ""}>
        <span class="order-progress-icon" aria-hidden="true">${icon}</span>
        <div><strong>${label}</strong><small>${stateLabel}</small>${index === 0 ? placedAt : ""}${status === "completed" && state === "current" && order.completed_at ? `<small>${escapeHTML(formatOrderDate(order.completed_at))}</small>` : ""}</div>
      </li>`;
    }).join("")}</ol>`;
  }
  return `<section class="order-progress" aria-label="Tiến trình đơn hàng">
    <h2>Tiến trình đơn hàng</h2>
    ${content}
  </section>`;
}
