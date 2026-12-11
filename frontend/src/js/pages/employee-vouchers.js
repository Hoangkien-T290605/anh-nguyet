// Cổng nhân viên tra cứu Voucher và điều kiện áp dụng.
import { apiRequest } from "../services/api.js";
import { escapeHTML, formatPrice as formatMoney } from "../components/product-card.js";

const statusNames = { active: "Đang hoạt động", scheduled: "Chưa bắt đầu", expired: "Đã hết hạn", exhausted: "Hết lượt", inactive: "Tạm ngừng" };
const pageSize = 20;
// Định dạng ngày trả về từ API để hiển thị trên trang.
const formatDate = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("vi-VN"); };

// Tải voucher và gắn điều khiển tra cứu cho cổng nhân viên.
export async function mountEmployeeVouchers() {
  const search = document.querySelector("[data-employee-voucher-search]");
  const filter = document.querySelector("[data-employee-voucher-status]");
  const message = document.querySelector("[data-employee-voucher-message]");
  const wrap = document.querySelector("[data-employee-voucher-wrap]");
  const rows = document.querySelector("[data-employee-voucher-rows]");
  const pagination = document.querySelector("[data-employee-voucher-pagination]");
  try {
    const token = JSON.parse(sessionStorage.getItem("anh-nguyet-auth") || "null")?.token || "";
    const result = await apiRequest("/employee/vouchers", { headers: { Authorization: "Bearer " + token } });
    const vouchers = Array.isArray(result.data) ? result.data : [];
    let currentPage = 1;
    // Cập nhật khu vực voucher của cổng nhân viên từ dữ liệu hiện tại của trang.
    function render() {
      const q = search.value.trim().toLocaleLowerCase("vi");
      const list = vouchers.filter((v) => (!q || (v.code + " " + v.campaign_name).toLocaleLowerCase("vi").includes(q)) && (filter.value === "all" || v.status === filter.value));
      const pageCount = Math.max(1, Math.ceil(list.length / pageSize));
      currentPage = Math.min(currentPage, pageCount);
      rows.innerHTML = list.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((v) => {
        const discount = v.discount_type === "percentage" ? Number(v.discount_value) + "%" + (v.maximum_discount == null ? "" : " · tối đa " + formatMoney(v.maximum_discount)) : formatMoney(v.discount_value);
        return `<tr>
          <td><strong>${escapeHTML(v.code)}</strong></td>
          <td>${escapeHTML(v.campaign_name)}<small>${escapeHTML(v.description || "")}</small></td>
          <td>${discount}<small>Đơn tối thiểu ${formatMoney(v.minimum_subtotal)}</small></td>
          <td>${Number(v.used_count).toLocaleString("vi-VN")} / ${Number(v.quantity_limit).toLocaleString("vi-VN")}</td>
          <td>${formatDate(v.starts_at)} – ${formatDate(v.ends_at)}</td>
          <td><span class="admin-voucher-status is-${escapeHTML(v.status)}">${escapeHTML(statusNames[v.status] || "Không xác định")}</span></td>
        </tr>`;
      }).join("");
      wrap.hidden = !list.length;
      message.textContent = list.length ? list.length + " Voucher phù hợp." : "Không có Voucher phù hợp.";
      pagination.hidden = pageCount <= 1;
      pagination.innerHTML = pagination.hidden ? "" : `<button type="button" data-voucher-page="-1" ${currentPage === 1 ? "disabled" : ""}>Trang trước</button>
        <span>Trang ${currentPage} / ${pageCount}</span>
        <button type="button" data-voucher-page="1" ${currentPage === pageCount ? "disabled" : ""}>Trang sau</button>`;
    }
    // Đưa phân trang về đầu khi thay điều kiện lọc.
    function resetPage() {
      currentPage = 1;
      render();
    }
    search.addEventListener("input", resetPage);
    filter.addEventListener("change", resetPage);
    pagination.addEventListener("click", (event) => {
      const button = event.target.closest("[data-voucher-page]");
      if (!button || button.disabled) return;
      currentPage += Number(button.dataset.voucherPage);
      render();
    });
    render();
  } catch (error) {
    message.textContent = error.message || "Không thể tải Voucher."; message.classList.add("is-error");
    if (error.status === 401) window.location.replace("employee-login.html?session=expired");
  }
}
