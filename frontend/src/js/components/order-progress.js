// Tiến trình dùng chung cho chi tiết đơn tài khoản và tra cứu đơn khách.
import { escapeHTML } from "./product-card.js";

// Thứ tự xử lý theo Backend. Đơn hủy không có lịch sử để suy ra bước trước đó.
const ORDER_STEPS = new Map([
  ["pending_confirmation", "Chờ xác nhận"],
  ["confirmed", "Đã xác nhận"],
  ["preparing", "Đang chuẩn bị"],
  ["shipping", "Đang giao"],
  ["completed", "Hoàn thành"],
]);
const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "medium",
  timeStyle: "short",
});

function parseOrderDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatOrderDate(value) {
  const date = parseOrderDate(value);
  return date ? dateFormatter.format(date) : "—";
}

export function renderOrderStatus(status, isSimulation = false) {
  const label = status === "cancelled" ? "Đã hủy" : ORDER_STEPS.get(status);
  const style = status === "completed" ? "complete" : label ? status : "unknown";
  return `<span class="account-order-status account-order-status-${style}">${label || "Đang cập nhật"}${isSimulation ? " · Mô phỏng" : ""}</span>`;
}

export function renderOrderProgress(order) {
  const steps = Array.from(ORDER_STEPS);
  const current = steps.findIndex(([status]) => status === order.status);
  const created = parseOrderDate(order.created_at);
  // created_at chỉ chứng minh thời điểm đặt. updated_at không ghi nhận từng bước.
  const placedAt = created
    ? `<small>Đặt lúc <time datetime="${escapeHTML(created.toISOString())}">${escapeHTML(dateFormatter.format(created))}</time></small>`
    : "";
  let content;
  if (order.status === "cancelled") {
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
      const simulatedTime = order.is_simulation ? parseOrderDate(order.simulation_timeline?.[status]) : null;
      const time = simulatedTime
        ? `<small><time datetime="${escapeHTML(simulatedTime.toISOString())}">${escapeHTML(dateFormatter.format(simulatedTime))}</time></small>`
        : index === 0 ? placedAt : "";
      return `<li class="order-progress-step is-${state}"${state === "current" ? ' aria-current="step"' : ""}>
        <span class="order-progress-icon" aria-hidden="true">${icon}</span>
        <div><strong>${label}</strong><small>${stateLabel}</small>${time}</div>
      </li>`;
    }).join("")}</ol>`;
  }
  return `<section class="order-progress" aria-label="Tiến trình đơn hàng">
    <h2>${order.is_simulation ? "Tiến trình đơn mô phỏng" : "Tiến trình đơn hàng"}</h2>
    ${content}
  </section>`;
}
