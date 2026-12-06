// Trang quản trị đơn hàng: lọc, xem chi tiết, cập nhật trạng thái và hoàn tồn.
import { apiRequest, getProductImageUrl } from "../services/api.js";
import { escapeHTML } from "../components/product-card.js";
import { renderOrderProgress } from "../components/order-progress.js";
import { markStaffCheck, onStaffQueueRefresh, renderStaffCheck, renderStaffCheckDetail } from "../admin/staff-queue.js";

const AUTH_KEY = "anh-nguyet-auth";
const employeePortal = window.location.pathname.split("/").pop().startsWith("employee-");
function redirectToPortalLogin(expired = false) { const returnTo = window.location.pathname.split("/").pop(); window.location.replace((employeePortal ? "employee-login" : "admin-login") + ".html?" + (expired ? "session=expired&" : "") + "returnTo=" + encodeURIComponent(returnTo)); }
const PAGE_SIZE = 10;
const STATUSES = [
  ["pending_confirmation", "Chờ xác nhận"],
  ["confirmed", "Đã xác nhận"],
  ["preparing", "Đang chuẩn bị"],
  ["shipping", "Đang giao"],
  ["completed", "Hoàn thành"],
  ["cancelled", "Đã hủy"],
];
const STATUS_LABELS = new Map(STATUSES);

// Nhãn hiển thị dùng chung cho Admin và Nhân viên, giữ mã gốc trong dữ liệu.
const PAYMENT_METHOD_LABELS = new Map([["cod", "Thanh toán khi nhận hàng"]]);
const PAYMENT_STATUS_LABELS = new Map([
  ["pending", "Chờ thanh toán"],
  ["unpaid", "Chưa thanh toán"],
  ["paid", "Đã thanh toán"],
]);
const STATUS_TRANSITIONS = {
  pending_confirmation: ["confirmed", "cancelled"],
  confirmed: ["preparing", "cancelled"],
  preparing: ["shipping", "cancelled"],
  shipping: ["completed"],
  completed: [],
  cancelled: [],
};

function readAuthSession() {
  try {
    const value = JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
    return value?.token && value?.user ? value : null;
  } catch {
    return null;
  }
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("vi-VN", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function formatCurrency(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("vi-VN", {
        style: "currency",
        currency: "VND",
        maximumFractionDigits: 0,
      }).format(amount)
    : "—";
}

function normalizeText(value) {
  return String(value ?? "")
    .toLocaleLowerCase("vi")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim();
}

function localDateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isGuestOrder(order) {
  return order.customer_type === "guest" || order.customer_id === null;
}

export async function mountAdminOrders() {
  const root = document.getElementById("admin-orders-goc");
  const searchInput = document.querySelector("[data-admin-order-search]");
  const statusFilter = document.querySelector("[data-admin-order-filter]");
  const checkFilter = document.querySelector("[data-order-staff-check]");
  const fromDateFilter = document.querySelector("[data-admin-order-from]");
  const toDateFilter = document.querySelector("[data-admin-order-to]");
  const feedback = document.querySelector("[data-admin-orders-feedback]");
  const pagination = document.querySelector("[data-admin-orders-pagination]");
  const auth = readAuthSession();

  if (!auth) {
    redirectToPortalLogin();
    return;
  }
  const requestedOrderId = new URLSearchParams(window.location.search).get("order");
  if (requestedOrderId && /^\d+$/.test(requestedOrderId)) {
    searchInput.value = requestedOrderId;
  }

  let orders = [];
  let loadError = "";
  let loading = true;
  let currentPage = 1;
  let updateMessage = "";
  let updateError = false;
  let fetching = false;
  let orderRevision = 0;
  const pendingStatuses = new Map();
  const saving = new Set();
  const savingChecks = new Set();
  const updateErrors = new Map();

  function showFeedback(text = "", isError = false) {
    feedback.textContent = text;
    feedback.hidden = !text;
    feedback.classList.toggle("is-error", isError);
    feedback.setAttribute("role", isError ? "alert" : "status");
  }

  function filteredOrders() {
    const query = normalizeText(searchInput.value);
    const selectedStatus = statusFilter.value;
    const selectedCheck = checkFilter.value;
    const fromDate = fromDateFilter.value;
    const toDate = toDateFilter.value;
    return orders.filter((order) => {
      const matchesStatus = selectedStatus === "all" || order.status === selectedStatus;
      const matchesCheck = selectedCheck === "all" || Boolean(order.staff_check) === (selectedCheck === "checked");
      const orderDate = localDateKey(order.created_at);
      const matchesDate = (!fromDate || orderDate >= fromDate) && (!toDate || orderDate <= toDate);
      const searchable = [
        order.id,
        order.customer_name,
        order.customer_email,
        order.recipient_name,
        order.recipient_phone,
        order.shipping_address,
        order.is_simulation ? "Mô phỏng đồ án" : "",
        ...(Array.isArray(order.items) ? order.items.map((item) => item.product_name) : []),
      ].join(" ");
      return matchesStatus && matchesCheck && matchesDate && (!query || normalizeText(searchable).includes(query));
    });
  }

  function renderItems(items) {
    if (!Array.isArray(items) || !items.length) {
      return '<p class="admin-order-empty-items">Đơn hàng không có chi tiết sản phẩm.</p>';
    }
    return `<div class="admin-order-items-table-wrap"><table class="admin-order-items-table">
      <thead><tr><th>Sản phẩm</th><th>Đơn giá</th><th>Số lượng</th><th>Thành tiền</th></tr></thead>
      <tbody>${items.map((item) => {
        const image = getProductImageUrl(item.product_image);
        const productName = item.product_name || "Sản phẩm đã lưu trong đơn";
        const variantDetails = [
          item.variant_name_snapshot && !item.variant_options?.length
            ? item.variant_name_snapshot
            : "",
          item.variant_sku ? `SKU: ${item.variant_sku}` : "",
          Array.isArray(item.variant_options)
            ? item.variant_options.map((option) => `${option.name}: ${option.value}`).join(" · ")
            : "",
        ].filter(Boolean).join(" · ");
        return `<tr>
          <td><div class="admin-order-product"><span class="admin-order-product-image" data-order-image-fallback>${image ? `<img src="${escapeHTML(image)}" alt="" loading="lazy" data-order-product-image />` : "❋"}</span><span>${escapeHTML(productName)}${variantDetails ? `<small>${escapeHTML(variantDetails)}</small>` : ""}</span></div></td>
          <td>${formatCurrency(item.unit_price)}</td>
          <td>${Number(item.quantity) || 0}</td>
          <td>${formatCurrency(item.line_total)}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;
  }

  function renderPagination(total) {
    const pageCount = Math.ceil(total / PAGE_SIZE);
    pagination.hidden = pageCount <= 1;
    if (pageCount <= 1) {
      pagination.innerHTML = "";
      return;
    }
    pagination.innerHTML = `<button type="button" data-order-page="-1" ${currentPage <= 1 ? "disabled" : ""}>Trang trước</button><span>Trang ${currentPage} / ${pageCount} · ${total} đơn hàng</span><button type="button" data-order-page="1" ${currentPage >= pageCount ? "disabled" : ""}>Trang sau</button>`;
  }

  function bindOrderImageFallbacks() {
    root.querySelectorAll("[data-order-product-image]").forEach((image) => {
      image.addEventListener("error", () => {
        image.hidden = true;
        image.parentElement.textContent = "❋";
      }, { once: true });
    });
  }

  function renderOrders() {
    if (loading) {
      root.innerHTML = '<div class="account-order-unavailable" role="status"><div class="account-loading-spinner"></div><p>Đang tải đơn hàng...</p></div>';
      pagination.hidden = true;
      return;
    }
    if (loadError) {
      root.innerHTML = `<div class="account-order-unavailable" role="alert"><div class="account-empty-icon">!</div><h2>Không tải được đơn hàng</h2><p>${escapeHTML(loadError)}</p><button class="account-primary-button" type="button" data-admin-retry>Thử lại</button></div>`;
      pagination.hidden = true;
      return;
    }

    const filtered = filteredOrders();
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    currentPage = Math.min(currentPage, pageCount);
    const visibleOrders = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    if (!orders.length) {
      root.innerHTML = '<div class="account-order-unavailable"><div class="account-empty-icon">▤</div><h2>Chưa có đơn hàng</h2></div>';
      showFeedback(updateMessage, updateError);
      pagination.hidden = true;
      return;
    }
    if (!visibleOrders.length) {
      root.innerHTML = '<div class="account-order-unavailable"><div class="account-empty-icon">⌕</div><h2>Không tìm thấy đơn hàng phù hợp</h2></div>';
      renderPagination(0);
      showFeedback(updateMessage, updateError);
      return;
    }

    const openDetails = new Set([...root.querySelectorAll(".admin-order-details[open]")].map((details) => details.closest("article").id));
    root.innerHTML = `<div class="admin-orders-list">${visibleOrders.map((order) => {
      const id = String(order.id);
      const status = pendingStatuses.get(id) || order.status;
      const statusLabel = STATUS_LABELS.get(order.status) || "Trạng thái không xác định";
      const customer = isGuestOrder(order)
        ? "Khách vãng lai"
        : `${escapeHTML(order.customer_name || "Khách hàng")}${order.customer_email ? ` · ${escapeHTML(order.customer_email)}` : ""}`;
      const shippingFee = order.shipping_fee === null || order.shipping_fee === undefined
        ? "Chưa cấu hình"
        : formatCurrency(order.shipping_fee);
      const allowedStatuses = [order.status, ...(STATUS_TRANSITIONS[order.status] || [])];
      const statusOptions = STATUSES.filter(([value]) => allowedStatuses.includes(value)).map(([value, label]) => `<option value="${value}" ${status === value ? "selected" : ""}>${label}</option>`).join("");
      const discountAmount = Number(order.discount_amount) || 0;
      return `<article class="admin-orders-card" id="admin-order-${escapeHTML(id)}">
        <div class="admin-orders-heading">
          <div><span class="account-order-label">MÃ ĐƠN</span><strong>#${escapeHTML(id)}</strong></div>
          <span class="account-order-status">${escapeHTML(statusLabel)}${order.is_simulation ? " · Mô phỏng" : ""}</span>
          <div class="admin-order-heading-total"><span class="account-order-label">TỔNG TIỀN</span><strong>${formatCurrency(order.total_amount)}</strong></div>
        </div>
        <div class="admin-orders-grid">
          <div><span>Người nhận</span><strong>${escapeHTML(order.recipient_name || "—")}</strong></div>
          <div><span>Số điện thoại</span><strong>${escapeHTML(order.recipient_phone || "—")}</strong></div>
          <div><span>Ngày đặt</span><strong>${escapeHTML(formatDate(order.created_at))}</strong></div>
          <div><span>Khách hàng</span><strong>${customer}</strong></div>
          <div><span>Phương thức</span><strong>${PAYMENT_METHOD_LABELS.get(order.payment_method) ?? (order.payment_method ? "Phương thức khác" : "—")}</strong></div>
          <div><span>Thanh toán</span><strong>${PAYMENT_STATUS_LABELS.get(order.payment_status) ?? (order.payment_status ? "Không xác định" : "—")}</strong></div>
        </div>
        <p class="admin-orders-address-detail"><strong>Địa chỉ nhận:</strong> ${escapeHTML(order.shipping_address || "—")}</p>
        <div class="admin-order-totals"><span>Tạm tính <strong>${formatCurrency(order.subtotal)}</strong></span>${discountAmount > 0 ? `<span>Voucher ${escapeHTML(order.voucher_code || "")} <strong>−${formatCurrency(discountAmount)}</strong></span>` : ""}<span>Phí vận chuyển <strong>${shippingFee}</strong></span></div>
        <details class="admin-order-details" ${openDetails.has(`admin-order-${id}`) ? "open" : ""}><summary>Chi tiết đơn hàng · ${Array.isArray(order.items) ? order.items.length : 0} sản phẩm</summary>${renderStaffCheckDetail(order, formatDate)}${order.is_simulation ? renderOrderProgress(order) : ""}${renderItems(order.items)}</details>
        <div class="admin-staff-check-actions">${renderStaffCheck(order, savingChecks.has(id))}</div>
        ${updateErrors.has(id) ? `<p class="admin-order-update-error" role="alert">${escapeHTML(updateErrors.get(id))}</p>` : ""}
        <div class="admin-orders-actions"><label>Trạng thái mới<select data-order-status="${escapeHTML(id)}">${statusOptions}</select></label><button class="account-primary-button" type="button" data-save-order-status="${escapeHTML(id)}" ${saving.has(id) ? "disabled" : ""}>${saving.has(id) ? "Đang lưu..." : "Cập nhật trạng thái"}</button></div>
      </article>`;
    }).join("")}</div>`;
    bindOrderImageFallbacks();
    renderPagination(filtered.length);
    showFeedback(updateMessage, updateError);
  }

  async function loadOrders(background = false) {
    if (fetching || saving.size || savingChecks.size) return;
    fetching = true;
    const revision = orderRevision;
    const initialLoad = !background || Boolean(loadError);
    if (initialLoad) {
      loading = true;
      loadError = "";
      renderOrders();
    }
    let shouldRender = initialLoad;
    try {
      const allOrders = [];
      let page = 1;
      let total = null;
      let queueReady = false;
      do {
        const result = await apiRequest(`/admin/orders?limit=50&page=${page}`, {
          headers: { Authorization: `Bearer ${auth.token}` },
        });
        const pageOrders = Array.isArray(result.data) ? result.data : [];
        if (!Array.isArray(result.data)) {
          throw new Error("Không thể tải danh sách đơn hàng.");
        }
        allOrders.push(...pageOrders);
        queueReady = result.staff_queue_ready === true;
        total = Number.isFinite(Number(result.count)) ? Number(result.count) : null;
        if (!pageOrders.length || total === null || allOrders.length >= total) break;
        page += 1;
      } while (page <= 1000);
      if (revision !== orderRevision || saving.size || savingChecks.size) return;
      checkFilter.disabled = !queueReady;
      if (!queueReady) checkFilter.value = "all";
      shouldRender ||= JSON.stringify(orders) !== JSON.stringify(allOrders);
      orders = allOrders;
    } catch (requestError) {
      if (requestError.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      if (initialLoad) loadError = requestError.message || "Không thể tải danh sách đơn hàng.";
    } finally {
      fetching = false;
      loading = false;
      if (shouldRender) renderOrders();
      if (initialLoad && requestedOrderId) {
        document.getElementById(`admin-order-${requestedOrderId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }

  searchInput.addEventListener("input", () => {
    currentPage = 1;
    renderOrders();
  });
  for (const filter of [statusFilter, checkFilter]) {
    filter.addEventListener("change", () => {
      currentPage = 1;
      renderOrders();
    });
  }
  for (const dateFilter of [fromDateFilter, toDateFilter]) {
    dateFilter.addEventListener("change", () => {
      if (fromDateFilter.value && toDateFilter.value && fromDateFilter.value > toDateFilter.value) {
        showFeedback("Ngày bắt đầu không thể sau ngày kết thúc.", true);
        return;
      }
      currentPage = 1;
      renderOrders();
    });
  }
  root.addEventListener("change", (event) => {
    const select = event.target.closest("[data-order-status]");
    if (select) pendingStatuses.set(select.dataset.orderStatus, select.value);
  });
  pagination.addEventListener("click", (event) => {
    const button = event.target.closest("[data-order-page]");
    if (!button || button.disabled) return;
    currentPage += Number(button.dataset.orderPage);
    renderOrders();
  });
  root.addEventListener("click", async (event) => {
    if (event.target.closest("[data-admin-retry]")) {
      await loadOrders();
      return;
    }
    const checkButton = event.target.closest("[data-staff-check-id]");
    if (checkButton) {
      const id = checkButton.dataset.staffCheckId;
      if (savingChecks.has(id)) return;
      savingChecks.add(id);
      updateErrors.delete(id);
      updateMessage = "";
      renderOrders();
      try {
        const check = await markStaffCheck("orders", id, auth.token);
        orderRevision += 1;
        orders = orders.map((item) => String(item.id) === id ? { ...item, staff_check: check } : item);
        updateMessage = `Đã ghi nhận kiểm tra đơn #${id}.`;
        updateError = false;
      } catch (error) {
        if (error.status === 401) {
          redirectToPortalLogin(true);
          return;
        }
        updateErrors.set(id, error.message || "Không thể lưu dấu kiểm tra.");
        updateMessage = `Không lưu được dấu kiểm tra đơn #${id}.`;
        updateError = true;
      } finally {
        savingChecks.delete(id);
        renderOrders();
      }
      return;
    }
    const button = event.target.closest("[data-save-order-status]");
    if (!button) return;
    const id = button.dataset.saveOrderStatus;
    if (saving.has(id)) return;
    const order = orders.find((item) => String(item.id) === id);
    const status = pendingStatuses.get(id);
    if (!order || !STATUS_LABELS.has(status) || status === order.status) {
      pendingStatuses.delete(id);
      updateErrors.delete(id);
      updateMessage = "Trạng thái đơn hàng không thay đổi.";
      updateError = false;
      renderOrders();
      return;
    }
    const nextLabel = STATUS_LABELS.get(status);
    if (!window.confirm(`Xác nhận chuyển đơn #${id} sang trạng thái “${nextLabel}”?`)) return;

    saving.add(id);
    updateErrors.delete(id);
    updateMessage = "";
    renderOrders();
    try {
      const result = await apiRequest(`/admin/orders/${encodeURIComponent(id)}/status`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify({ status }),
      });
      if (!result.data || String(result.data.id) !== id) {
        throw new Error("Không thể xác nhận thay đổi trạng thái đơn hàng.");
      }
      orderRevision += 1;
      orders = orders.map((item) => String(item.id) === id ? { ...item, ...result.data } : item);
      pendingStatuses.delete(id);
      updateMessage = `Đã cập nhật trạng thái đơn #${id}.`;
      updateError = false;
    } catch (requestError) {
      if (requestError.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      updateErrors.set(id, requestError.message || "Không thể cập nhật trạng thái đơn hàng.");
      updateMessage = "Không cập nhật được trạng thái đơn hàng.";
      updateError = true;
    } finally {
      saving.delete(id);
      renderOrders();
    }
  });

  onStaffQueueRefresh(() => void loadOrders(true));
  await loadOrders();
}
