// Trang tra cứu công khai bằng mã đơn hàng và số điện thoại người nhận.
import { apiRequest } from "../services/api.js";
import { escapeHTML, formatPrice } from "../components/product-card.js";
import { formatOrderDate, renderOrderProgress, renderOrderStatus, renderPaymentStatus } from "../components/order-progress.js";
import { renderOrderItem } from "../components/order-item.js";

// Khởi tạo biểu mẫu tra cứu và hiển thị thông tin đơn hàng phù hợp.
export function mountOrderLookup() {
  const root = document.getElementById("order-lookup-goc");
  const queryId = new URLSearchParams(window.location.search).get("orderId") || "";
  let order = null;
  let error = "";
  let submitting = false;
  let orderId = /^\d{1,20}$/.test(queryId) ? queryId : "";
  let phone = "";
  let retryUntil = 0;
  let retryTimer;

  const secondsLeft = () => Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000));

  // Dùng mốc hết hạn tuyệt đối từ Retry-After để tự mở nút, không gửi lại yêu cầu.
  function updateRetryCountdown() {
    const seconds = secondsLeft();
    const form = root.querySelector("[data-order-lookup-form]");
    if (form) {
      const label = form.querySelector("[data-lookup-countdown]");
      const minutes = Math.floor(seconds / 60);
      label.hidden = !seconds;
      label.textContent = seconds ? `Thử lại sau ${minutes}:${String(seconds % 60).padStart(2, "0")}` : "";
      form.querySelector('button[type="submit"]').disabled = submitting || seconds > 0;
    }
    if (!seconds) {
      clearInterval(retryTimer);
      retryTimer = undefined;
    }
  }

  // Dùng tiến trình chung và trình bày riêng các khoản tiền lưu tại thời điểm đặt đơn.
  function renderLookupResult() {
    const result = order
      ? `<section class="order-lookup-result" tabindex="-1" aria-label="Kết quả tra cứu đơn hàng">
          <div class="account-order-card-heading"><div><span class="account-order-label">MÃ ĐƠN HÀNG</span><strong>#${escapeHTML(order.id)}</strong></div>${renderOrderStatus(order.status)}</div>
          ${renderOrderProgress(order)}
          <div class="order-lookup-sub"><span>Ngày đặt</span><strong>${escapeHTML(formatOrderDate(order.created_at))}</strong></div>
          <div class="order-lookup-sub"><span>Phương thức thanh toán</span><strong>${order.payment_method === "cod" ? "Thanh toán khi nhận hàng (COD)" : "Đang cập nhật"}</strong></div>
          <div class="order-lookup-sub"><span>Trạng thái thanh toán</span>${renderPaymentStatus(order.payment_status, order.payment_method)}</div>
          <h2>Sản phẩm</h2>
          <div class="account-order-detail-item">${order.items?.map((item) => renderOrderItem(item)).join("") ||
            '<p class="account-order-detail-empty">Không có thông tin sản phẩm.</p>'}</div>
          <dl class="order-lookup-totals">
            <div class="order-lookup-sub"><dt>Tạm tính</dt><dd><strong>${formatPrice(order.subtotal)}</strong></dd></div>
            <div class="order-lookup-sub"><dt>Phí vận chuyển</dt><dd><strong>${order.shipping_fee == null ? "—" : formatPrice(order.shipping_fee)}</strong></dd></div>
            <div class="order-lookup-sub"><dt>Giảm giá voucher</dt><dd><strong>${Number(order.discount_amount) > 0 ? "−" : ""}${formatPrice(order.discount_amount)}</strong></dd></div>
            <div class="order-lookup-sub order-lookup-total"><dt>Tổng thanh toán</dt><dd><strong>${formatPrice(order.total_amount)}</strong></dd></div>
          </dl>
          <button class="account-sub-button" type="button" data-new-lookup>Tra cứu đơn khác</button>
        </section>`
      : `<form class="order-lookup-form" data-order-lookup-form>
          <label class="checkout-guest-field">Mã đơn hàng<input name="order_id" inputmode="numeric" autocomplete="off" maxlength="21" value="${escapeHTML(orderId)}" ${submitting ? "readonly" : ""} required /></label>
          <label class="checkout-guest-field">Số điện thoại đã dùng khi đặt hàng<input name="phone" type="tel" autocomplete="tel" maxlength="20" value="${escapeHTML(phone)}" ${submitting ? "readonly" : ""} required /></label>
          ${error ? `<p class="checkout-top-row-alert checkout-alert-error" role="alert">${escapeHTML(error)}</p>` : ""}
          <p class="checkout-note" data-lookup-countdown role="timer" hidden></p>
          <button class="checkout-button" type="submit" ${submitting || secondsLeft() ? "disabled" : ""}>${submitting ? "ĐANG TRA CỨU..." : "TRA CỨU ĐƠN HÀNG"}</button>
          <p class="checkout-note">Cần cả mã đơn hàng và số điện thoại nhận hàng để xem thông tin.</p>
        </form>`;
    root.innerHTML = result;
    updateRetryCountdown();
  }

  root.addEventListener("click", (event) => {
    if (event.target.closest("[data-new-lookup]")) {
      order = null;
      orderId = "";
      phone = "";
      error = "";
      const url = new URL(window.location.href);
      url.searchParams.delete("orderId");
      history.replaceState(null, "", url);
      renderLookupResult();
      root.querySelector('[name="order_id"]').focus();
    }
  });

  root.addEventListener("submit", async (event) => {
    if (!event.target.matches("[data-order-lookup-form]")) return;
    event.preventDefault();
    if (submitting || secondsLeft()) return;
    const form = new FormData(event.target);
    orderId = String(form.get("order_id") || "").trim().replace(/^#/, "");
    phone = String(form.get("phone") || "").trim();
    if (!/^\d{1,20}$/.test(orderId) || !/^[+\d][+\d\s().-]{5,19}$/.test(phone)) {
      error = "Vui lòng nhập mã đơn và số điện thoại hợp lệ.";
      renderLookupResult();
      return;
    }

    submitting = true;
    error = "";
    renderLookupResult();
    try {
      const result = await apiRequest("/orders/lookup", {
        method: "POST",
        body: JSON.stringify({ order_id: orderId, phone }),
        cache: "no-store",
      });
      if (!result?.data) throw new Error("Không thể tra cứu đơn hàng. Vui lòng thử lại.");
      order = result.data;
      phone = "";
    } catch (requestError) {
      error = requestError.message || "Không thể tra cứu đơn hàng.";
      if (requestError.status === 429) {
        retryUntil = Date.now() + (requestError.retryAfter > 0 ? requestError.retryAfter : 1) * 1000;
        clearInterval(retryTimer);
        retryTimer = setInterval(updateRetryCountdown, 250);
      }
    } finally {
      submitting = false;
      renderLookupResult();
      if (order) root.querySelector(".order-lookup-result").focus();
    }
  });

  renderLookupResult();
}
