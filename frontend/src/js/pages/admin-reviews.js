// Trang quản lý đánh giá: lọc sản phẩm, xem nội dung/ảnh và kiểm duyệt.
import { API_BASE_URL, apiRequest } from "../services/api.js";
import { escapeHTML } from "../components/product-card.js";
import { markStaffCheck, onStaffQueueRefresh, renderStaffCheck, renderStaffCheckDetail } from "../admin/staff-queue.js";

const AUTH_KEY = "anh-nguyet-auth";
const PAGE_SIZE = 20;
const employeePortal = window.location.pathname.split("/").pop().startsWith("employee-");

// Chuyển người dùng về cổng đăng nhập phù hợp khi thiếu phiên hợp lệ.
function redirectToPortalLogin(expired = false) {
  const file = window.location.pathname.split("/").pop();
  window.location.replace((employeePortal ? "employee-login" : "admin-login") + ".html?" +
    (expired ? "session=expired&" : "") + "returnTo=" + encodeURIComponent(file));
}

// Đọc thông tin phiên của tab để xác định tài khoản hoặc token gửi đến API.
function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
  } catch {
    return null;
  }
}

// Định dạng ngày trả về từ API để hiển thị trên trang.
function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

// Định dạng điểm đánh giá trung bình để hiển thị.
function formatAverage(value) {
  return value == null || !Number.isFinite(Number(value)) ? "—" : `${Number(value).toFixed(2)} / 5`;
}

// Chuẩn hóa trạng thái hiển thị của đánh giá từ dữ liệu API.
function isVisible(review) {
  return review.is_visible !== false && review.is_visible !== 0;
}

// Đổi đường dẫn ảnh đánh giá thành địa chỉ dùng được trong trình duyệt.
function getMediaUrl(item) {
  const value = typeof item === "string" ? item : item?.url;
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const base = `${new URL(API_BASE_URL).origin}/`;
    const url = /^https?:\/\//i.test(value) ? new URL(value) : new URL(value, base);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

// Dựng dải ảnh đính kèm để xem trong chi tiết đánh giá.
function renderImageStrip(review, detailed = false) {
  const media = Array.isArray(review.media)
    ? review.media.map((item) => ({ item, url: getMediaUrl(item) })).filter(({ url }) => url)
    : [];
  if (!media.length) return '<p class="admin-review-no-images">Không có ảnh đính kèm.</p>';
  return `<div class="admin-review-images ${detailed ? "is-detailed" : ""}">${media.map(({ item, url }, index) =>
    `<a class="admin-review-image" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer" aria-label="Mở ảnh đánh giá ${index + 1}"><span data-review-image-fallback hidden>Không tải được ảnh</span><img src="${escapeHTML(url)}" alt="Ảnh đính kèm đánh giá ${index + 1}" loading="lazy" data-review-image />${item?.type ? `<small>${escapeHTML(item.type)}</small>` : ""}</a>`,
  ).join("")}</div>`;
}

// Khởi tạo bộ lọc, danh sách và các thao tác kiểm duyệt đánh giá.
export async function mountAdminReviews() {
  const root = document.getElementById("admin-reviews-root");
  const search = document.querySelector("[data-review-search]");
  const productFilter = document.querySelector("[data-review-product]");
  const ratingFilter = document.querySelector("[data-review-rating]");
  const visibilityFilter = document.querySelector("[data-review-visibility-filter]");
  const checkFilter = document.querySelector("[data-review-staff-check]");
  const fromDate = document.querySelector("[data-review-from]");
  const toDate = document.querySelector("[data-review-to]");
  const feedback = document.querySelector("[data-review-feedback]");
  const pagination = document.querySelector("[data-review-pagination]");
  const productsMessage = document.querySelector("[data-review-products-message]");
  const productsWrap = document.querySelector("[data-review-products-wrap]");
  const productsRows = document.querySelector("[data-review-products-rows]");
  const productsBody = document.querySelector("[data-review-products-body]");
  const productsToggle = document.querySelector("[data-review-products-toggle]");
  const productsToggleIcon = document.querySelector("[data-review-products-toggle-icon]");
  const productsToggleText = document.querySelector("[data-review-products-toggle-text]");
  const productsCount = document.querySelector("[data-review-products-count]");
  const summaryNote = document.querySelector("[data-review-summary-note]");
  const dialog = document.querySelector("[data-review-dialog]");
  const detail = document.querySelector("[data-review-detail]");
  const session = readSession();
  if (!session?.token) {
    redirectToPortalLogin();
    return;
  }

  const summaryFields = {
    total_reviews: document.querySelector("[data-review-total]"),
    visible_reviews: document.querySelector("[data-review-visible]"),
    hidden_reviews: document.querySelector("[data-review-hidden]"),
    average_rating: document.querySelector("[data-review-average]"),
  };
  let reviews = [];
  let currentPage = 1;
  let totalCount = 0;
  let loading = false;
  let loadError = "";
  let notice = "";
  let noticeError = false;
  let searchTimer;
  let deepLinkReviewId = new URLSearchParams(window.location.search).get("review");
  let listController;
  let listRequestId = 0;
  let productsExpanded = false;
  const pending = new Set();
  const savingChecks = new Set();
  const checkErrors = new Map();

  // Đồng bộ trạng thái mở rộng của nhóm thống kê theo sản phẩm.
  function setProductsExpanded(expanded) {
    if (!productsBody || !productsWrap || !productsToggle || !productsToggleIcon || !productsToggleText) return;
    productsExpanded = expanded;
    productsBody.hidden = !expanded;
    productsWrap.hidden = !expanded;
    productsToggle.setAttribute("aria-expanded", String(expanded));
    productsToggle.classList.toggle("is-expanded", expanded);
    productsToggleIcon.textContent = expanded ? "⌃" : "⌄";
    productsToggleText.textContent = expanded ? "Thu gọn" : "Xem thống kê";
  }

  // Cập nhật thông báo trong vùng phản hồi của thao tác hiện tại.
  function showFeedback(text = notice, isError = noticeError) {
    const message = text || loadError;
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle("is-error", isError || (!text && Boolean(loadError)));
    feedback.setAttribute("role", isError || (!text && loadError) ? "alert" : "status");
  }

  // Dựng điều khiển phân trang từ trang hiện tại và số trang có dữ liệu.
  function renderPagination() {
    const pages = Math.ceil(totalCount / PAGE_SIZE);
    pagination.hidden = loading || Boolean(loadError) || pages <= 1;
    if (pagination.hidden) {
      pagination.innerHTML = "";
      return;
    }
    pagination.innerHTML = `<button type="button" data-review-page="-1" ${currentPage <= 1 ? "disabled" : ""}>Trang trước</button><span>Trang ${currentPage} / ${pages} · ${totalCount} đánh giá</span><button type="button" data-review-page="1" ${currentPage >= pages ? "disabled" : ""}>Trang sau</button>`;
  }

  // Gắn ảnh dự phòng cho các phần tử ảnh không tải được.
  function bindImageFallbacks(scope = root) {
    scope.querySelectorAll("[data-review-image]").forEach((image) => {
      image.addEventListener("error", () => {
        image.hidden = true;
        const fallback = image.parentElement.querySelector("[data-review-image-fallback]");
        if (fallback) fallback.hidden = false;
      }, { once: true });
    });
  }

  // Dựng danh sách đánh giá theo bộ lọc và quyền kiểm duyệt.
  function renderReviews() {
    if (loading) {
      root.innerHTML = '<div class="checkout-loading"><span class="account-loading-spinner"></span><p>Đang tải đánh giá...</p></div>';
      renderPagination();
      return;
    }
    if (loadError) {
      root.innerHTML = `<div class="account-order-unavailable" role="alert"><h2>Không thể tải đánh giá</h2><p>${escapeHTML(loadError)}</p><button class="admin-review-retry" type="button" data-review-retry>Thử lại</button></div>`;
      renderPagination();
      return;
    }
    if (!reviews.length) {
      root.innerHTML = '<div class="account-order-detail-empty"><h2>Không tìm thấy đánh giá</h2><p>Thử thay đổi từ khóa hoặc bộ lọc.</p></div>';
      renderPagination();
      return;
    }
    root.innerHTML = `<div class="admin-review-list">${reviews.map((review) => {
      const id = String(review.id);
      const visible = isVisible(review);
      return `<article class="admin-review-card">
        <div class="admin-review-heading"><div><strong>${escapeHTML(review.product_name || "Sản phẩm")}</strong><span>Khách: ${escapeHTML(review.customer_name || "Khách hàng")}</span></div><span class="admin-review-status ${visible ? "is-visible" : "is-hidden"}">${visible ? "Đang hiển thị" : "Đã ẩn"}</span></div>
        <div class="admin-review-rating" aria-label="${Number(review.rating) || 0} trên 5 sao">${"★".repeat(Math.max(0, Math.min(5, Number(review.rating) || 0)))}<span>${Number(review.rating) || 0}/5</span></div>
        <p class="admin-review-comment">${escapeHTML(review.comment || "(Không có nhận xét)")}</p>
        ${renderImageStrip(review)}
        <p class="admin-review-created">${escapeHTML(formatDate(review.created_at))}</p>
        <div class="admin-review-actions"><button class="admin-customer-view" type="button" data-review-detail="${escapeHTML(id)}">Xem chi tiết</button><button class="admin-review-action" type="button" data-review-visibility="${visible ? "hide" : "show"}" data-review-id="${escapeHTML(id)}" ${pending.has(id) ? "disabled" : ""}>${pending.has(id) ? "Đang xử lý..." : visible ? "Ẩn đánh giá" : "Hiện đánh giá"}</button>${renderStaffCheck(review, savingChecks.has(id))}</div>
        ${!review.staff_check && checkErrors.has(id) ? `<p class="admin-review-check-error">${escapeHTML(checkErrors.get(id))}</p>` : ""}
      </article>`;
    }).join("")}</div>`;
    bindImageFallbacks();
    renderPagination();
  }

  // Đọc số liệu tổng hợp đánh giá rồi làm mới khu vực thống kê tương ứng.
  async function loadSummary() {
    if (!Object.values(summaryFields).every(Boolean)) return;
    try {
      const result = await apiRequest("/admin/reviews/summary", {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      const summary = result.data;
      summaryFields.total_reviews.textContent = String(summary.total_reviews);
      summaryFields.visible_reviews.textContent = String(summary.visible_reviews);
      summaryFields.hidden_reviews.textContent = String(summary.hidden_reviews);
      summaryFields.average_rating.textContent = formatAverage(summary.average_rating);
      summaryNote.textContent = "Điểm trung bình chỉ tính đánh giá đang hiển thị.";
      summaryNote.classList.remove("is-error");
    } catch (error) {
      if (error.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      summaryNote.textContent = error.message || "Không thể tải tổng quan đánh giá.";
      summaryNote.classList.add("is-error");
    }
  }

  // Đọc số liệu tổng hợp đánh giá rồi làm mới khu vực thống kê tương ứng.
  async function loadProductStatistics() {
    if (!productFilter || !productsMessage || !productsWrap || !productsCount || !productsRows) return;
    productsMessage.hidden = false;
    productsMessage.classList.remove("is-error");
    productsWrap.hidden = true;
    productsCount.textContent = "Đang tải...";
    productsMessage.textContent = "Đang tải thống kê sản phẩm...";
    try {
      const result = await apiRequest("/admin/reviews/products", {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!Array.isArray(result.data)) throw new Error("Không thể tải thống kê sản phẩm.");
      const selectedProduct = productFilter.value;
      productFilter.innerHTML = '<option value="all">Tất cả sản phẩm</option>' +
        result.data.map((product) => `<option value="${Number(product.product_id)}">${escapeHTML(product.product_name)}</option>`).join("");
      if ([...productFilter.options].some((option) => option.value === selectedProduct)) {
        productFilter.value = selectedProduct;
      }
      productsRows.innerHTML = result.data.length
        ? result.data.map((product) => `<tr>
          <td><button class="admin-review-product-link" type="button" data-filter-product="${Number(product.product_id)}"><strong>${escapeHTML(product.product_name)}</strong></button></td>
          <td><span class="admin-review-stat-number">${Number(product.total_reviews)}</span></td>
          <td><span class="admin-review-stat-number is-hidden-count">${Number(product.hidden_reviews)}</span></td>
          <td><span class="admin-review-stat-number">${Number(product.rating_5)}</span></td>
          <td><span class="admin-review-stat-number">${Number(product.rating_4)}</span></td>
          <td><span class="admin-review-stat-number">${Number(product.rating_3)}</span></td>
          <td><span class="admin-review-stat-number">${Number(product.rating_2)}</span></td>
          <td><span class="admin-review-stat-number">${Number(product.rating_1)}</span></td>
          <td><span class="admin-review-average"><span aria-hidden="true">★</span>${escapeHTML(formatAverage(product.average_rating))}</span></td>
        </tr>`).join("")
        : '<tr><td colspan="9">Chưa có sản phẩm trong database.</td></tr>';
      productsCount.textContent = `${result.data.length} sản phẩm được thống kê`;
      productsMessage.textContent = result.data.length ? "Tổng lượt và điểm trung bình chỉ tính đánh giá đang hiển thị." : "Chưa có sản phẩm.";
      setProductsExpanded(productsExpanded);
    } catch (error) {
      if (error.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      productsCount.textContent = "Không thể thống kê";
      productsMessage.textContent = error.message || "Không thể tải thống kê sản phẩm.";
      productsMessage.classList.add("is-error");
    }
  }

  // Tải nội dung đầy đủ của đánh giá đang chọn để mở hộp thoại.
  async function openReviewDetail(id) {
    detail.innerHTML = '<p role="status">Đang tải chi tiết đánh giá...</p>';
    detail.dataset.reviewId = id;
    if (!dialog.open) dialog.showModal();
    try {
      const result = await apiRequest(`/admin/reviews/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!result.data || String(result.data.id) !== id) {
        throw new Error("Không thể tải chi tiết đánh giá.");
      }
      const review = result.data;
      const visible = isVisible(review);
      detail.innerHTML = `<div class="admin-review-detail-meta">
        <div><span>Mã đánh giá</span><strong>#${escapeHTML(review.id)}</strong></div>
        <div><span>Sản phẩm</span><strong>${escapeHTML(review.product_name || "Sản phẩm")}</strong></div>
        <div><span>Khách hàng</span><strong>${escapeHTML(review.customer_name || "Khách hàng")}</strong><small>${review.customer_id == null ? "Khách vãng lai" : "Tài khoản khách hàng"}</small></div>
        ${review.order_id == null ? "" : `<div><span>Đơn hàng liên kết</span><strong>#${escapeHTML(review.order_id)}</strong></div>`}
        <div><span>Email khách hàng</span><strong>${escapeHTML(review.customer_email || "—")}</strong></div>
        <div><span>Số điện thoại</span><strong>${escapeHTML(review.customer_phone || "—")}</strong></div>
        <div><span>Đánh giá</span><strong class="admin-review-rating">${"★".repeat(Math.max(0, Math.min(5, Number(review.rating) || 0)))} <span>${Number(review.rating) || 0}/5 sao</span></strong></div>
        <div><span>Trạng thái</span><strong>${visible ? "Đang hiển thị" : "Đã ẩn"}</strong></div>
        <div><span>Thời gian gửi</span><strong>${escapeHTML(formatDate(review.created_at))}</strong></div>
      </div>${renderStaffCheckDetail(review, formatDate)}<section class="admin-review-detail-comment"><h3>Nội dung</h3><p>${escapeHTML(review.comment || "(Không có nhận xét)")}</p></section><section class="admin-review-detail-media"><h3>Ảnh đính kèm</h3>${renderImageStrip(review, true)}</section>`;
      bindImageFallbacks(detail);
    } catch (error) {
      if (error.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      detail.innerHTML = `<div class="admin-customer-detail-error" role="alert"><p>${escapeHTML(error.message || "Không thể tải chi tiết đánh giá.")}</p><button type="button" data-review-detail-retry="${escapeHTML(id)}">Thử lại</button></div>`;
    }
  }

  // Gửi bộ lọc và trang hiện tại để lấy danh sách đánh giá.
  async function loadReviews(background = false) {
    const requestId = ++listRequestId;
    listController?.abort();
    listController = new AbortController();
    if (!background) {
      loading = true;
      loadError = "";
      renderReviews();
    }
    let shouldRender = !background;
    const query = new URLSearchParams({
      page: String(currentPage),
      limit: String(PAGE_SIZE),
      status: visibilityFilter?.value || "all",
      staff_check: checkFilter.value,
    });
    if (search?.value.trim()) query.set("q", search.value.trim());
    if (productFilter && productFilter.value !== "all") query.set("product_id", productFilter.value);
    if (ratingFilter && ratingFilter.value !== "all") query.set("rating", ratingFilter.value);
    if (fromDate?.value) query.set("from", fromDate.value);
    if (toDate?.value) query.set("to", toDate.value);
    const targetReviewId = deepLinkReviewId;
    if (targetReviewId && /^\d+$/.test(targetReviewId)) query.set("review_id", targetReviewId);
    try {
      const result = await apiRequest(`/admin/reviews?${query}`, {
        headers: { Authorization: `Bearer ${session.token}` },
        signal: listController.signal,
      });
      if (requestId !== listRequestId) return;
      if (!Array.isArray(result.data) || !Number.isFinite(Number(result.count))) {
        throw new Error("Không thể tải danh sách đánh giá.");
      }
      checkFilter.disabled = result.staff_queue_ready !== true;
      const lastPage = Math.max(1, Math.ceil(Number(result.count) / PAGE_SIZE));
      if (currentPage > lastPage) {
        currentPage = lastPage;
        await loadReviews(background);
        return;
      }
      shouldRender ||= Boolean(loadError) || totalCount !== Number(result.count) ||
        JSON.stringify(reviews) !== JSON.stringify(result.data);
      loadError = "";
      reviews = result.data;
      totalCount = Number(result.count);
      if (Number(result.page) !== currentPage) currentPage = Number(result.page) || 1;
      if (targetReviewId) {
        deepLinkReviewId = null;
        const url = new URL(window.location.href);
        url.searchParams.delete("review");
        window.history.replaceState({}, "", url);
        if (reviews.some((review) => String(review.id) === targetReviewId)) {
          void openReviewDetail(targetReviewId);
        } else {
          notice = `Không tìm thấy đánh giá #${targetReviewId}.`;
          noticeError = true;
        }
      }
    } catch (error) {
      if (requestId !== listRequestId || error.name === "AbortError") return;
      if (error.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      if (!background) {
        loadError = error.message || "Không thể tải danh sách đánh giá.";
        reviews = [];
        totalCount = 0;
      }
    } finally {
      if (requestId === listRequestId) {
        loading = false;
        if (shouldRender) renderReviews();
        showFeedback();
      }
    }
  }

  // Ghi dấu đã kiểm tra cho đánh giá đang thao tác.
  async function checkReview(id) {
    if (savingChecks.has(id)) return;
    savingChecks.add(id);
    checkErrors.delete(id);
    notice = "";
    renderReviews();
    try {
      const check = await markStaffCheck("reviews", id, session.token);
      reviews = checkFilter.value === "unchecked"
        ? reviews.filter((item) => String(item.id) !== id)
        : reviews.map((item) => String(item.id) === id ? { ...item, staff_check: check } : item);
      notice = `Đã ghi nhận kiểm tra đánh giá #${id}.`;
      noticeError = false;
      renderReviews();
      showFeedback();
      await loadReviews(!loading);
    } catch (error) {
      if (error.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      const message = error.message || "Không thể lưu dấu kiểm tra.";
      checkErrors.set(id, message);
      notice = message;
      noticeError = true;
    } finally {
      savingChecks.delete(id);
      renderReviews();
      showFeedback();
    }
  }

  // Gửi thao tác kiểm duyệt và cập nhật lại dữ liệu hiển thị.
  async function actOnReview(id, action) {
    if (pending.has(id)) return;
    const review = reviews.find((item) => String(item.id) === id);
    if (!review) return;
    const nextVisible = action === "show";
    if (!window.confirm(`${nextVisible ? "Hiển thị lại" : "Ẩn"} đánh giá #${id}?`)) return;
    pending.add(id);
    notice = "";
    renderReviews();
    try {
      const result = await apiRequest(`/admin/reviews/${encodeURIComponent(id)}/visibility`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ is_visible: nextVisible }),
      });
      if (!result.success) throw new Error("Không thể xác nhận thay đổi trạng thái đánh giá.");
      notice = result.message || (nextVisible ? "Đã hiển thị đánh giá." : "Đã ẩn đánh giá.");
      noticeError = false;
      await Promise.all([loadSummary(), loadProductStatistics(), loadReviews()]);
      if (dialog.open && detail.dataset.reviewId === id) await openReviewDetail(id);
    } catch (error) {
      if (error.status === 401) {
        redirectToPortalLogin(true);
        return;
      }
      notice = error.message || "Không thể cập nhật trạng thái đánh giá.";
      noticeError = true;
    } finally {
      pending.delete(id);
      renderReviews();
      showFeedback();
    }
  }

  // Đưa phân trang về đầu khi thay điều kiện lọc.
  function reloadFromFirstPage() {
    currentPage = 1;
    notice = "";
    void loadReviews();
  }

  search?.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reloadFromFirstPage, 300);
  });
  for (const filter of [productFilter, ratingFilter, visibilityFilter, checkFilter, fromDate, toDate].filter(Boolean)) {
    filter.addEventListener("change", () => {
      if (fromDate?.value && toDate?.value && fromDate.value > toDate.value) {
        notice = "Ngày bắt đầu không thể sau ngày kết thúc.";
        noticeError = true;
        showFeedback();
        return;
      }
      reloadFromFirstPage();
    });
  }
  productsToggle?.addEventListener("click", () => {
    setProductsExpanded(!productsExpanded);
  });
  pagination.addEventListener("click", (event) => {
    const button = event.target.closest("[data-review-page]");
    if (!button || button.disabled) return;
    currentPage += Number(button.dataset.reviewPage);
    void loadReviews();
  });
  productsRows?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-filter-product]");
    if (!button) return;
    productFilter.value = button.dataset.filterProduct;
    reloadFromFirstPage();
    document.getElementById("admin-review-list").scrollIntoView({ behavior: "smooth" });
  });
  root.addEventListener("click", (event) => {
    if (event.target.closest("[data-review-retry]")) {
      void loadReviews();
      return;
    }
    const checkButton = event.target.closest("[data-staff-check-id]");
    if (checkButton) {
      void checkReview(checkButton.dataset.staffCheckId);
      return;
    }
    const visibilityButton = event.target.closest("[data-review-visibility]");
    if (visibilityButton) {
      void actOnReview(visibilityButton.dataset.reviewId, visibilityButton.dataset.reviewVisibility);
      return;
    }
    const detailButton = event.target.closest("[data-review-detail]");
    if (detailButton) void openReviewDetail(detailButton.dataset.reviewDetail);
  });
  detail.addEventListener("click", (event) => {
    const button = event.target.closest("[data-review-detail-retry]");
    if (button) void openReviewDetail(button.dataset.reviewDetailRetry);
  });
  document.querySelectorAll("[data-review-close]").forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  setProductsExpanded(false);
  showFeedback();
  onStaffQueueRefresh(() => {
    if (!loading && !pending.size && !savingChecks.size) void loadReviews(true);
  });
  await Promise.all([loadSummary(), loadProductStatistics(), loadReviews()]);
}
