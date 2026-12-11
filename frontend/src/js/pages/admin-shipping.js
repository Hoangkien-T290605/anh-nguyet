// Trang cấu hình vận chuyển: bảng khu vực và biểu mẫu thêm/sửa dùng chung.
import { apiRequest } from "../services/api.js";
import { formatVnd } from "../services/money.js";
import { escapeHTML } from "../components/product-card.js";

const AUTH_KEY = "anh-nguyet-auth";
const REGIONS_PATH = "/admin/shipping/regions";

// Đọc thông tin phiên của tab để xác định tài khoản hoặc token gửi đến API.
function readToken() {
  try {
    return JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null")?.token || "";
  } catch {
    return "";
  }
}

// Khởi tạo bảng khu vực giao hàng và cửa sổ chỉnh phí COD.
export async function mountAdminShipping() {
  const message = document.querySelector("[data-shipping-message]");
  const table = document.querySelector("[data-shipping-table]");
  const rows = document.querySelector("[data-shipping-regions]");
  const add = document.querySelector("[data-shipping-add]");
  const dialog = document.querySelector("[data-shipping-dialog]");
  const title = dialog.querySelector("[data-shipping-dialog-title]");
  const form = dialog.querySelector("[data-shipping-form]");
  const formError = form.querySelector("[data-shipping-form-error]");
  const submit = form.querySelector("[data-shipping-save]");
  const headers = { Authorization: `Bearer ${readToken()}` };
  let regions = [];
  let regionId = null;
  let saving = false;

  // Cập nhật thông báo trong vùng phản hồi của thao tác hiện tại.
  function showMessage(text, error = false) {
    message.textContent = text;
    message.classList.toggle("is-error", error);
    message.setAttribute("role", error ? "alert" : "status");
    message.hidden = !text;
  }

  // Cập nhật thông báo trong vùng phản hồi của thao tác hiện tại.
  function showFormError(text = "") {
    formError.textContent = text;
    formError.hidden = !text;
  }

  // Đưa người dùng về đăng nhập khi API báo phiên đã hết hạn.
  function redirectIfExpired(error) {
    if (error.status === 401) {
      window.location.replace("admin-login.html?session=expired&returnTo=admin-shipping.html");
    }
  }

  // Cập nhật khu vực khu vực giao hàng từ dữ liệu hiện tại của trang.
  function render() {
    table.hidden = regions.length === 0;
    rows.innerHTML = regions.map((region) => {
      // Phí 0 là một mức phí hợp lệ, chỉ giá trị null mới là chưa cấu hình.
      const fee = region.fee == null ? "Chưa cấu hình" : formatVnd(region.fee);
      const regionName = escapeHTML(region.region_name);
      return `<tr>
        <th scope="row">${regionName}</th>
        <td><code>${escapeHTML(region.region_code)}</code></td>
        <td>${fee}</td>
        <td><span class="admin-voucher-status is-${region.is_active ? "active" : "inactive"}">${region.is_active ? "Đang hoạt động" : "Chưa kích hoạt"}</span></td>
        <td><button class="admin-secondary-button" type="button" data-shipping-edit="${escapeHTML(region.id)}" aria-label="Sửa khu vực ${regionName}">Sửa</button></td>
      </tr>`;
    }).join("");
  }

  // Lấy dữ liệu khu vực giao hàng từ API để làm mới nội dung trang.
  async function load(successMessage = "") {
    add.disabled = true;
    showMessage("Đang tải cấu hình khu vực…");
    try {
      const result = await apiRequest(REGIONS_PATH, { headers });
      if (!Array.isArray(result.data)) throw new Error("Không thể đọc danh sách khu vực.");
      regions = result.data;
      render();
      add.hidden = false;
      add.disabled = false;
      showMessage(successMessage || (regions.length ? "" : "Chưa có khu vực giao hàng."));
    } catch (error) {
      regions = [];
      render();
      add.hidden = true;
      const detail = error.status === 503
        ? "Cấu hình khu vực vận chuyển chưa sẵn sàng."
        : error.message || "Không thể tải khu vực vận chuyển.";
      showMessage(successMessage ? `${successMessage} ${detail}` : detail, true);
      redirectIfExpired(error);
    }
  }

  // Điền dữ liệu khu vực hiện tại vào biểu mẫu chỉnh sửa vận chuyển.
  function openEditor(region) {
    if (saving) return;
    regionId = region?.id ?? null;
    form.reset();
    showFormError();
    title.textContent = region ? "Sửa khu vực" : "Thêm khu vực";
    if (region) {
      form.elements.region_name.value = region.region_name;
      form.elements.region_code.value = region.region_code;
      form.elements.fee.value = region.fee ?? "";
      form.elements.is_active.checked = region.is_active;
    }
    dialog.showModal();
  }

  add.addEventListener("click", () => openEditor());
  rows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-shipping-edit]");
    if (!button) return;
    const region = regions.find((item) => String(item.id) === button.dataset.shippingEdit);
    if (region) openEditor(region);
  });

  dialog.querySelectorAll("[data-shipping-close]").forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });
  dialog.addEventListener("cancel", (event) => {
    if (saving) event.preventDefault();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    showFormError();

    const feeText = form.elements.fee.value.trim();
    const payload = {
      region_code: form.elements.region_code.value.trim(),
      region_name: form.elements.region_name.value.trim(),
      fee: feeText === "" ? null : Number(feeText),
      is_active: form.elements.is_active.checked,
    };
    if (!payload.region_name) {
      showFormError("Vui lòng nhập tên khu vực.");
      form.elements.region_name.focus();
      return;
    }
    if (payload.is_active && payload.fee === null) {
      showFormError("Nhập phí vận chuyển trước khi kích hoạt khu vực.");
      form.elements.fee.focus();
      return;
    }

    const editingId = regionId;
    const editing = editingId !== null;
    const confirmation = editing
      ? `Lưu cấu hình khu vực ${payload.region_name}${payload.is_active ? " và bật áp dụng cho đơn COD" : " và tạm ngừng áp dụng"}?`
      : `Tạo khu vực ${payload.region_name} với trạng thái ${payload.is_active ? "đang hoạt động" : "chưa kích hoạt"}?`;
    if (!window.confirm(confirmation)) return;

    // Giữ dữ liệu biểu mẫu khi máy chủ từ chối và chặn gửi lặp trong lúc lưu.
    saving = true;
    for (const control of form.elements) control.disabled = true;
    submit.textContent = "Đang lưu…";
    form.setAttribute("aria-busy", "true");
    try {
      const path = editing ? `${REGIONS_PATH}/${encodeURIComponent(editingId)}` : REGIONS_PATH;
      const result = await apiRequest(path, {
        method: editing ? "PUT" : "POST",
        headers,
        body: JSON.stringify(payload),
      });
      if (!result.success) throw new Error("Máy chủ chưa xác nhận thay đổi.");
      dialog.close();
      await load(result.message || "Đã lưu cấu hình khu vực.");
      if (document.activeElement === document.body) {
        const button = Array.from(rows.querySelectorAll("[data-shipping-edit]"))
          .find((item) => item.dataset.shippingEdit === String(editingId));
        (button || add).focus({ preventScroll: true });
      }
    } catch (error) {
      showFormError(error.message || "Không thể lưu cấu hình khu vực.");
      redirectIfExpired(error);
    } finally {
      saving = false;
      for (const control of form.elements) control.disabled = false;
      submit.textContent = "Lưu khu vực";
      form.removeAttribute("aria-busy");
      if (dialog.open) submit.focus({ preventScroll: true });
    }
  });

  await load();
}
