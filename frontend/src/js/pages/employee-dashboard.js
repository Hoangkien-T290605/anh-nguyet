// Trang tổng quan nhân viên: công việc theo quyền Employee và dữ liệu vận hành.
import { apiRequest } from "../services/api.js";
import { escapeHTML } from "../components/product-card.js";

export async function mountEmployeeDashboard() {
  const message = document.querySelector("[data-employee-dashboard-message]");
  const metrics = document.querySelector("[data-employee-dashboard-metrics]");
  let token = "";
  try { token = JSON.parse(sessionStorage.getItem("anh-nguyet-auth") || "null")?.token || ""; } catch { /* phiên không hợp lệ */ }
  if (!token) { window.location.replace("employee-login.html"); return; }
  try {
    const result = await apiRequest("/employee/dashboard", { headers: { Authorization: `Bearer ${token}` } });
    const data = result.data;
    const orderIcon = "icon_quan_ly_don_hang.png";
    const cards = [
      [orderIcon, "Đơn hàng thực tế", data.total_orders],
      [orderIcon, "Đơn hàng mô phỏng", data.simulation_orders],
      [orderIcon, "Chờ xác nhận", data.pending_orders],
      [orderIcon, "Đang xử lý", data.processing_orders],
      [orderIcon, "Đang giao", data.shipping_orders],
      ["icon_quan_ly_ton_kho.png", "Sản phẩm sắp hết", data.low_stock_products],
      ["icon_quan_ly_danh_gia.png", "Đánh giá đang ẩn", data.reviews_needing_attention],
    ];
    metrics.innerHTML = cards.map(([icon, label, value]) => `<article class="admin-stat-card">
      <img class="admin-stat-icon" src="./assets/${icon}" width="40" height="40" alt="" />
      <div><small>${escapeHTML(label)}</small><strong>${value == null ? "Chưa khả dụng" : Number(value).toLocaleString("vi-VN")}</strong></div>
    </article>`).join("");
    metrics.hidden = false;
    message.hidden = true;
  } catch (error) {
    message.textContent = error.message || "Không thể tải thống kê Nhân viên.";
    message.classList.add("is-error");
    if (error.status === 401) window.location.replace("employee-login.html?session=expired");
  }
}
