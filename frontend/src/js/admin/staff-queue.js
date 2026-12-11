// Giao diện dấu kiểm tra đơn và đánh giá, đồng bộ bảng tác nghiệp với API.
import { escapeHTML } from "../components/product-card.js";
import { apiRequest } from "../services/api.js";

const refreshEvent = "anh-nguyet-staff-queue-refresh";
const storageKey = "anh-nguyet-staff-queue-change";
const refreshInterval = 15000;

// Đăng ký hàm cập nhật giao diện khi một mục được đánh dấu đã kiểm tra.
export function onStaffQueueRefresh(listener) {
  window.addEventListener(refreshEvent, listener);

  // Thông báo thay đổi để danh sách và số đếm cùng được cập nhật.
  function refreshLists() {
    if (!document.hidden) window.dispatchEvent(new Event(refreshEvent));
  }

  const timer = window.setInterval(refreshLists, refreshInterval);
  document.addEventListener("visibilitychange", refreshLists);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) refreshLists();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === storageKey) refreshLists();
  });
  window.addEventListener("beforeunload", () => window.clearInterval(timer), { once: true });
}

// Gửi dấu kiểm tra đến Backend và thông báo cho các màn hình liên quan.
export async function markStaffCheck(path, id, token) {
  const result = await apiRequest(`/admin/${path}/${encodeURIComponent(id)}/staff-check`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!result.data?.checked_at) throw new Error("Không thể xác nhận dấu kiểm tra.");
  window.dispatchEvent(new Event(refreshEvent));
  try {
    localStorage.setItem(storageKey, String(Date.now()));
  } catch {
    // Các tab vẫn tự cập nhật theo chu kỳ.
  }
  return result.data;
}

// Dựng trạng thái kiểm tra và thông tin người xử lý để hiển thị trong danh sách hoặc chi tiết.
export function renderStaffCheck(item, saving = false) {
  if (item.staff_check === undefined) return "";
  if (item.staff_check) return '<span class="admin-staff-check is-checked">Đã kiểm tra</span>';
  return `<span class="admin-staff-check">Chưa kiểm tra</span>
    <button class="admin-customer-view" type="button" data-staff-check-id="${escapeHTML(item.id)}" ${saving ? "disabled" : ""}>${saving ? "Đang lưu..." : "Đánh dấu đã kiểm tra"}</button>`;
}

// Dựng trạng thái kiểm tra và thông tin người xử lý để hiển thị trong danh sách hoặc chi tiết.
export function renderStaffCheckDetail(item, formatDate) {
  const check = item.staff_check;
  if (check === undefined) return "";
  return `<div class="admin-staff-check-detail">
    <div><span>Kiểm tra</span><strong>${check ? "Đã kiểm tra" : "Chưa kiểm tra"}</strong></div>
    ${check ? `<div><span>Người kiểm tra</span><strong>${escapeHTML(check.reviewer_name || "—")}</strong></div>
    <div><span>Thời điểm kiểm tra</span><strong>${escapeHTML(formatDate(check.checked_at))}</strong></div>` : ""}
  </div>`;
}
// Đồng bộ dấu kiểm tra của nhân viên giữa các tab quản lý đơn và đánh giá.
