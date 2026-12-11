// Trang quản lý sản phẩm, thư viện ảnh và phân loại.
import { API_BASE_URL, apiRequest, getProductImageUrl } from "../services/api.js";
import { escapeHTML, formatPrice } from "../components/product-card.js";
import { deleteAdminProduct } from "../services/admin-product-deletion.mjs";

const AUTH_KEY = "anh-nguyet-auth";
const PAGE_SIZE = 12;
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const ALLOWED_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif"]);
const FIXED_SALE_LOCATION = "Thành phố Cần Thơ";

// Gửi các tệp ảnh được chọn lên API thư viện ảnh của sản phẩm.
function uploadProductGallery(productId, files, token, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `${API_BASE_URL}/products/${encodeURIComponent(productId)}/images`);
    request.timeout = 60000;
    request.setRequestHeader("Authorization", `Bearer ${token}`);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener("load", () => {
      let result;
      try {
        result = JSON.parse(request.responseText);
      } catch {
        reject(new Error("Backend trả về dữ liệu tải ảnh không hợp lệ."));
        return;
      }
      if (request.status < 200 || request.status >= 300 || result?.success !== true) {
        const error = new Error(result?.message || `Không thể tải ảnh (${request.status}).`);
        error.status = request.status;
        reject(error);
        return;
      }
      if (!Array.isArray(result.data)) {
        reject(new Error("Backend xác nhận tải ảnh nhưng dữ liệu gallery không hợp lệ."));
        return;
      }
      resolve(result);
    });
    request.addEventListener("error", () => reject(new Error("Không thể kết nối máy chủ để tải ảnh.")));
    request.addEventListener("timeout", () => reject(new Error("Tải ảnh quá thời gian chờ.")));
    request.addEventListener("abort", () => reject(new Error("Đã hủy tải ảnh.")));
    const body = new FormData();
    files.forEach((file) => body.append("images", file));
    request.send(body);
  });
}

// Chuẩn hóa chữ và khoảng trắng trước khi đối chiếu từ khóa.
function normalizeText(value = "") {
  return String(value)
    .toLocaleLowerCase("vi")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim();
}

// Xác định mã sản phẩm từ dữ liệu của dòng đang thao tác.
function getProductId(product) {
  return String(product.id ?? product._id ?? "");
}

// Chuyển đổi các thuộc tính chi tiết giữa biểu mẫu và dữ liệu sản phẩm.
function parseProductDetails(productDetails) {
  if (typeof productDetails === "string") {
    try { productDetails = JSON.parse(productDetails); } catch { return {}; }
  }
  return productDetails && typeof productDetails === "object" && !Array.isArray(productDetails)
    ? productDetails
    : {};
}

// Chuyển đổi các thuộc tính chi tiết giữa biểu mẫu và dữ liệu sản phẩm.
function collectProductDetails(form) {
  const details = {};
  form.querySelectorAll("[data-product-detail-key]").forEach((input) => {
    const value = input.value.trim();
    if (value) details[input.dataset.productDetailKey] = value;
  });
  const specificationText = form.querySelector("[data-product-detail-specifications]").value;
  if (specificationText.trim()) {
    const specifications = {};
    for (const [index, line] of specificationText.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      const separator = line.indexOf(":");
      if (separator < 1 || !line.slice(separator + 1).trim()) {
        return { details: null, error: `Thông số ở dòng ${index + 1} cần có dạng “Tên: Giá trị”.` };
      }
      const name = line.slice(0, separator).trim();
      const value = line.slice(separator + 1).trim();
      if (name.length > 80 || value.length > 500 || Object.hasOwn(specifications, name)) {
        return { details: null, error: `Tên thông số tối đa 80 ký tự, giá trị tối đa 500 ký tự và không được trùng.` };
      }
      specifications[name] = value;
    }
    if (Object.keys(specifications).length > 30) {
      return { details: null, error: "Tối đa 30 thông số bổ sung." };
    }
    details.specifications = specifications;
  }
  details.manufacturer = FIXED_SALE_LOCATION;
  return { details, error: "" };
}

// Đọc thông tin phiên của tab để xác định tài khoản hoặc token gửi đến API.
function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
  } catch {
    return null;
  }
}

// Khởi tạo quản lý sản phẩm, ảnh, phân loại và tìm kiếm trong danh mục.
export async function mountAdminProducts() {
  const rowsNode = document.querySelector("[data-products-rows]");
  const tableWrap = document.querySelector("[data-products-table-wrap]");
  const message = document.querySelector("[data-products-message]");
  const categoryFilter = document.querySelector("[data-product-category]");
  const statusFilter = document.querySelector("[data-product-status]");
  const searchInput = document.querySelector("[data-product-search]");
  const pagination = document.querySelector("[data-products-pagination]");
  const dialog = document.querySelector("[data-product-dialog]");
  const form = document.querySelector("[data-product-form]");
  const variantDialog = document.querySelector("[data-variant-dialog]");
  const variantRows = document.querySelector("[data-variant-rows]");
  const variantMessage = document.querySelector("[data-variant-message]");
  const optionGroupsNode = document.querySelector("[data-option-groups]");
  const optionForm = document.querySelector("[data-option-form]");
  const variantForm = document.querySelector("[data-variant-form]");
  const variantOptionFields = document.querySelector("[data-variant-option-fields]");
  const formMessage = document.querySelector("[data-product-form-message]");
  const saveButton = document.querySelector("[data-product-save]");
  const galleryFileInput = document.querySelector("[data-product-gallery-files]");
  const galleryPreview = document.querySelector("[data-product-gallery-preview]");
  const galleryEmpty = document.querySelector("[data-product-gallery-empty]");
  const galleryList = document.querySelector("[data-product-gallery-list]");
  const galleryNote = document.querySelector("[data-product-gallery-note]");
  const coverImage = document.querySelector("[data-product-cover-image]");
  const coverEmpty = document.querySelector("[data-product-cover-empty]");
  const coverFileInput = document.querySelector("[data-product-cover-file]");
  const coverCancelButton = document.querySelector("[data-product-cover-cancel]");
  const coverCaption = document.querySelector("[data-product-cover-caption]");
  const session = readSession();
  if (!session?.token) {
    window.location.replace("admin-login.html?returnTo=admin-products.html");
    return;
  }

  let products = [];
  let managedCategories = [];
  let currentPage = 1;
  let loading = false;
  let saving = false;
  const pendingAvailability = new Set();
  const pendingDeletion = new Set();
  let previewObjectUrls = [];
  let coverPreviewObjectUrl = "";
  let originalCoverPath = "";
  let currentGallery = [];
  let galleryBusy = false;
  let productPriceMode = "product";
  let originalDefaultVariantPrice = null;
  let selectedVariantProduct = null;
  let managedVariants = [];
  let optionGroups = [];
  let variantGallery = [];
  let variantGalleryError = "";
  let variantGalleryLoading = false;

  // Cập nhật thông báo trong vùng phản hồi của thao tác hiện tại.
  function showMessage(text, isError = false) {
    message.textContent = text;
    message.hidden = !text;
    message.setAttribute("role", isError ? "alert" : "status");
    message.classList.toggle("is-error", isError);
  }

  // Tải báo cáo bằng phiên của tab và lấy bộ lọc tại thời điểm gửi yêu cầu.
  const exportDialog = document.querySelector("[data-export-dialog]");
  const exportForm = exportDialog.querySelector("[data-export-form]");
  const exportMessage = exportForm.querySelector("[data-export-message]");
  const exportSubmit = exportForm.querySelector("[type=submit]");
  const exportCancel = exportForm.querySelector("[data-export-cancel]");
  function showExportMessage(text, isError = false) {
    exportMessage.textContent = text;
    exportMessage.hidden = !text;
    exportMessage.classList.toggle("is-error", isError);
  }
  document.querySelector("[data-product-export]").addEventListener("click", () => {
    exportForm.reset();
    showExportMessage("");
    exportDialog.showModal();
  });
  exportCancel.addEventListener("click", () => exportDialog.close());
  exportDialog.addEventListener("cancel", (event) => {
    if (exportSubmit.disabled) event.preventDefault();
  });
  exportForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (exportSubmit.disabled) return;
    const values = new FormData(exportForm);
    const sheets = values.getAll("sheets");
    if (!sheets.length) {
      showExportMessage("Vui lòng chọn ít nhất một sheet.", true);
      return;
    }
    const scope = values.get("scope");
    const params = new URLSearchParams({ scope, sheets: sheets.join(",") });
    if (scope === "filtered") {
      params.set("search", searchInput.value.trim());
      params.set("category", categoryFilter.value);
      params.set("status", statusFilter.value);
    }
    exportSubmit.disabled = exportCancel.disabled = true;
    showExportMessage("Đang tạo file Excel…");
    try {
      const response = await apiRequest(`/admin/products/export?${params}`, {
        headers: { Authorization: `Bearer ${session.token}` },
        responseType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        signal: AbortSignal.timeout(120000),
      });
      const link = document.createElement("a");
      const filename = /filename="(AnhNguyet_DanhSachSanPham_\d{4}-\d{2}-\d{2}\.xlsx)"/i
        .exec(response.headers.get("Content-Disposition"))?.[1];
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
      const url = URL.createObjectURL(await response.blob());
      link.href = url;
      link.download = filename || `AnhNguyet_DanhSachSanPham_${today}.xlsx`;
      document.body.append(link);
      try { link.click(); } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      exportDialog.close();
      showMessage("Đã xuất dữ liệu sản phẩm ra Excel.");
    } catch (error) {
      showExportMessage(error.status === 401 ? "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." :
        error.message || "Không thể tải file Excel.", true);
    } finally {
      exportSubmit.disabled = exportCancel.disabled = false;
    }
  });

  // Áp dụng từ khóa và bộ lọc danh mục trên dữ liệu sản phẩm đã tải.
  function getFilteredProducts() {
    const query = normalizeText(searchInput.value);
    const category = categoryFilter.value;
    const state = statusFilter.value;
    return products.filter((product) => {
      const productId = getProductId(product);
      const matchesQuery =
        !query ||
        normalizeText(product.name).includes(query) ||
        normalizeText(product.category).includes(query) ||
        normalizeText(productId).includes(query);
      const matchesCategory = !category || product.category === category;
      const active = product.active !== false && product.active !== 0;
      const matchesState =
        state === "all" ||
        (state === "active" && active) ||
        (state === "inactive" && !active);
      return matchesQuery && matchesCategory && matchesState;
    });
  }

  // Dựng lựa chọn danh mục cho trang quản trị sản phẩm.
  function renderCategories() {
    const selected = categoryFilter.value;
    const categories = [...new Set([...products.map((product) => product.category), ...managedCategories].filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "vi"));
    categoryFilter.innerHTML = `<option value="">Tất cả danh mục</option>${categories
      .map((category) => `<option value="${escapeHTML(category)}">${escapeHTML(category)}</option>`)
      .join("")}`;
    if (categories.includes(selected)) categoryFilter.value = selected;
    document.getElementById("admin-product-categories").innerHTML = categories
      .map((category) => `<option value="${escapeHTML(category)}"></option>`)
      .join("");
  }

  // Gắn ảnh dự phòng cho các phần tử ảnh không tải được.
  function bindImageFallbacks() {
    rowsNode.querySelectorAll("[data-admin-product-image]").forEach((image) => {
      image.addEventListener("error", () => {
        image.hidden = true;
        image.parentElement.querySelector("[data-admin-product-image-empty]").hidden = false;
      }, { once: true });
    });
  }

  // Dựng điều khiển phân trang từ trang hiện tại và số trang có dữ liệu.
  function renderPagination(totalItems) {
    const pageCount = Math.ceil(totalItems / PAGE_SIZE);
    pagination.hidden = pageCount <= 1;
    if (pageCount <= 1) {
      pagination.innerHTML = "";
      return;
    }
    pagination.innerHTML = `
      <button type="button" data-page-step="-1" ${currentPage <= 1 ? "disabled" : ""}>Trang trước</button>
      <span>Trang ${currentPage} / ${pageCount} · ${totalItems} sản phẩm</span>
      <button type="button" data-page-step="1" ${currentPage >= pageCount ? "disabled" : ""}>Trang sau</button>`;
  }

  // Cập nhật khu vực sản phẩm từ dữ liệu hiện tại của trang.
  function render() {
    const filtered = getFilteredProducts();
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    currentPage = Math.min(currentPage, pageCount);
    const firstIndex = (currentPage - 1) * PAGE_SIZE;
    const visible = filtered.slice(firstIndex, firstIndex + PAGE_SIZE);
    tableWrap.hidden = loading || visible.length === 0;
    if (!loading && products.length && visible.length === 0) {
      showMessage(filtered.length ? "Trang này không có sản phẩm." : "Không tìm thấy sản phẩm phù hợp.");
    } else if (!loading && !products.length) {
      showMessage("API chưa có sản phẩm để hiển thị.");
    } else if (!loading) {
      showMessage(`Đang hiển thị ${filtered.length} sản phẩm phù hợp.`);
    }

    rowsNode.innerHTML = visible.map((product) => {
      const id = getProductId(product);
      const image = getProductImageUrl(product.image);
      const active = product.active !== false && product.active !== 0;
      const busy = pendingAvailability.has(id);
      const deleting = pendingDeletion.has(id);
      return `<tr>
        <td><div class="admin-product-table-image"><span data-admin-product-image-empty ${image ? "hidden" : ""}>❋</span>${image ? `<img src="${escapeHTML(image)}" alt="${escapeHTML(product.name || "Sản phẩm")}" loading="lazy" data-admin-product-image />` : ""}</div></td>
        <td class="admin-product-id">#${escapeHTML(id)}</td>
        <td><strong class="admin-product-name">${escapeHTML(product.name || "(Chưa có tên)")}</strong><small class="admin-product-description">${escapeHTML(product.description || "")}</small></td>
        <td><span class="admin-product-type-badge">Sản phẩm</span> ${escapeHTML(product.category || "—")}</td>
        <td class="admin-product-price">${Number(product.variant_count) > 0 ? "Từ " : ""}${formatPrice(product.starting_price ?? product.price)}</td>
        <td>${Number.isFinite(Number(product.stock)) ? Number(product.stock) : "—"}</td>
        <td><span class="admin-product-status ${active ? "is-active" : "is-inactive"}">${active ? "Đang kinh doanh" : "Ngừng kinh doanh"}</span>${product.featured ? '<small class="admin-product-featured">Nổi bật</small>' : ""}</td>
        <td><div class="admin-product-actions"><button type="button" data-edit-product="${escapeHTML(id)}" ${busy || deleting ? "disabled" : ""}>Sửa</button><button type="button" data-manage-variants="${escapeHTML(id)}" ${busy || deleting ? "disabled" : ""}>Phiên bản</button><button type="button" class="${active ? "is-danger" : ""}" data-toggle-product="${escapeHTML(id)}" ${busy || deleting ? "disabled" : ""}>${busy ? "Đang lưu..." : active ? "Ngừng kinh doanh" : "Kích hoạt"}</button><button type="button" class="is-danger" data-delete-product="${escapeHTML(id)}" ${busy || deleting ? "disabled" : ""}>${deleting ? "Đang xóa..." : "Xóa"}</button></div></td>
      </tr>`;
    }).join("");
    bindImageFallbacks();
    renderPagination(filtered.length);
  }

  // Tải sản phẩm từ Backend rồi cập nhật danh sách và bộ lọc.
  async function loadProducts() {
    loading = true;
    showMessage("Đang tải danh sách sản phẩm...");
    tableWrap.hidden = true;
    try {
      const result = await apiRequest("/products", {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!Array.isArray(result.data)) {
        throw new Error("Không thể tải danh sách sản phẩm.");
      }
      const seen = new Set();
      products = result.data.filter((product) => {
        if (!product || typeof product !== "object") return false;
        const id = getProductId(product);
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      try {
        const categoryResult = await apiRequest("/admin/categories?page=1&limit=100", {
          headers: { Authorization: `Bearer ${session.token}` },
        });
        managedCategories = Array.isArray(categoryResult.data)
          ? categoryResult.data.map((category) => category.name).filter(Boolean)
          : [];
      } catch (categoryError) {
        managedCategories = [];
        if (categoryError.status === 401) {
          window.location.replace("admin-login.html?session=expired&returnTo=admin-products.html");
          return;
        }
      }
      renderCategories();
      loading = false;
      render();
    } catch (error) {
      loading = false;
      tableWrap.hidden = true;
      pagination.hidden = true;
      showMessage(error.message || "Không thể tải danh sách sản phẩm.", true);
    }
  }

  // Giải phóng URL tạm của ảnh xem trước khi thay ảnh hoặc đóng biểu mẫu.
  function clearGalleryPreviews() {
    previewObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    previewObjectUrls = [];
    galleryPreview.replaceChildren();
    galleryEmpty.hidden = false;
  }

  // Giải phóng URL tạm của ảnh xem trước khi thay ảnh hoặc đóng biểu mẫu.
  function releaseCoverPreview() {
    if (coverPreviewObjectUrl) URL.revokeObjectURL(coverPreviewObjectUrl);
    coverPreviewObjectUrl = "";
  }

  // Cập nhật khung xem trước từ ảnh đang được chọn hoặc ảnh đã lưu.
  function renderCoverPreview() {
    releaseCoverPreview();
    const selectedFile = coverFileInput.files?.[0];
    let coverUrl = getProductImageUrl(form.elements.image.value.trim());
    if (selectedFile) {
      coverPreviewObjectUrl = URL.createObjectURL(selectedFile);
      coverUrl = coverPreviewObjectUrl;
    }
    coverImage.hidden = !coverUrl;
    coverEmpty.hidden = Boolean(coverUrl);
    coverImage.alt = selectedFile ? `Xem trước ảnh bìa ${selectedFile.name}` : "Ảnh bìa sản phẩm";
    if (coverUrl) coverImage.src = coverUrl;
    coverImage.onerror = () => {
      coverImage.hidden = true;
      coverEmpty.hidden = false;
      coverEmpty.textContent = coverUrl ? "Không tải được ảnh xem trước" : "Chưa có ảnh bìa";
    };
    coverImage.onload = () => {
      coverImage.hidden = false;
      coverEmpty.hidden = true;
      coverEmpty.textContent = "Chưa có ảnh bìa";
    };
    coverCaption.textContent = selectedFile
      ? `Ảnh mới đã chọn: ${selectedFile.name}. Ảnh sẽ được tải lên khi lưu sản phẩm.`
      : "Ảnh chính hiện tại · ảnh tham khảo được lưu riêng và không ghi đè ảnh chính.";
  }

  // Cập nhật khung xem trước từ ảnh đang được chọn hoặc ảnh đã lưu.
  function renderGallery() {
    galleryNote.classList.remove("is-error");
    const coverUrl = getProductImageUrl(form.elements.image.value);
    renderCoverPreview();
    galleryList.innerHTML = currentGallery.length
      ? currentGallery.map((image, index) => {
        const url = getProductImageUrl(image.image_url || image.url);
        const id = image.id == null ? "" : String(image.id);
        const isCoverCopy = url === coverUrl;
        const label = isCoverCopy ? "Ảnh bìa hiện tại (bản ghi cũ)" : index === 0 ? "Ảnh tham khảo đầu danh sách" : `Ảnh tham khảo ${index + 1}`;
        return `<article class="admin-product-gallery-item" data-gallery-item="${escapeHTML(id)}"><img src="${escapeHTML(url)}" alt="Ảnh tham khảo sản phẩm ${index + 1}" loading="lazy"><div><strong>${label}</strong><div class="admin-product-gallery-actions">${id ? `<button type="button" data-gallery-primary="${escapeHTML(id)}" ${galleryBusy || index === 0 ? "disabled" : ""}>Đưa lên đầu</button><button type="button" data-gallery-up="${escapeHTML(id)}" ${galleryBusy || index === 0 ? "disabled" : ""}>Lên</button><button type="button" data-gallery-down="${escapeHTML(id)}" ${galleryBusy || index === currentGallery.length - 1 ? "disabled" : ""}>Xuống</button><button class="is-danger" type="button" data-gallery-delete="${escapeHTML(id)}" ${galleryBusy ? "disabled" : ""}>Gỡ khỏi danh sách</button>` : "Ảnh hiện tại"}</div></div></article>`;
      }).join("")
      : '<span>Chưa có ảnh trong thư viện.</span>';
    galleryList.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => {
      const placeholder = document.createElement("span");
      placeholder.className = "admin-product-gallery-image-error";
      placeholder.textContent = "Không tải được ảnh";
      image.replaceWith(placeholder);
    }, { once: true }));
    galleryNote.textContent = "Ảnh bìa được giữ riêng trong thông tin sản phẩm. Danh sách này chỉ lưu ảnh tham khảo; thay đổi thứ tự không đổi ảnh bìa.";
  }

  // Đồng bộ ảnh bìa của biểu mẫu từ dữ liệu sản phẩm.
  function syncCoverFromProduct() {
    const productId = form.elements.id.value;
    if (productId) {
      const product = products.find((item) => getProductId(item) === productId);
      if (product) form.elements.image.value = product.image || "";
    }
    renderGallery();
  }

  // Lấy các ảnh đã lưu để hiển thị thư viện ảnh sản phẩm.
  async function loadGallery(productId) {
    currentGallery = [];
    if (!productId) { renderGallery(); return; }
    try {
      const result = await apiRequest(`/products/${encodeURIComponent(productId)}/images`);
      currentGallery = Array.isArray(result.data) ? result.data : [];
      renderGallery();
    } catch (error) {
      galleryNote.textContent = error.message || "Không thể tải thư viện ảnh.";
      galleryNote.classList.add("is-error");
    }
  }

  // Chuẩn bị biểu mẫu và dữ liệu ảnh của sản phẩm đang chỉnh.
  async function openForm(product = null) {
    clearGalleryPreviews();
    releaseCoverPreview();
    coverFileInput.value = "";
    form.reset();
    galleryNote.classList.remove("is-error");
    formMessage.hidden = true;
    form.elements.id.value = product ? getProductId(product) : "";
    form.elements.name.value = product?.name || "";
    form.elements.category.value = product?.category || "";
    form.elements.price.value = product?.starting_price ?? product?.price ?? "";
    productPriceMode = product ? "loading" : "product";
    originalDefaultVariantPrice = null;
    form.elements.price.disabled = Boolean(product);
    const hasVariants = Number(product?.variant_count) > 0;
    form.querySelector("[data-product-price-label]").textContent =
      hasVariants
        ? "Giá thấp nhất theo phân loại (đ)"
        : "Giá sản phẩm (đ)";
    const priceNote = form.querySelector("[data-product-price-note]");
    priceNote.hidden = !hasVariants;
    priceNote.textContent = hasVariants
      ? "Giá khách hàng thấy được lấy từ từng phiên bản; chỉnh giá trong mục Phiên bản."
      : "";
    form.elements.price.title = product ? "Đang tải thông tin phiên bản." : "";
    form.elements.stock.value = product?.stock ?? 0;
    form.elements.description.value = product?.description || "";
    form.elements.image.value = product?.image || "";
    originalCoverPath = product?.image || "";
    const details = parseProductDetails(product?.product_details);
    form.querySelectorAll("[data-product-detail-key]").forEach((input) => {
      input.value = input.dataset.productDetailKey === "manufacturer"
        ? FIXED_SALE_LOCATION
        : typeof details[input.dataset.productDetailKey] === "string"
        ? details[input.dataset.productDetailKey]
        : "";
    });
    form.querySelector("[data-product-detail-specifications]").value = Object.entries(details.specifications || {})
      .map(([name, value]) => `${name}: ${value}`)
      .join("\n");
    form.elements.active.checked = product ? product.active !== false && product.active !== 0 : true;
    form.elements.featured.checked = product ? product.featured === true || product.featured === 1 : false;
    document.querySelector("[data-product-dialog-title]").textContent = product
      ? `Chỉnh sửa sản phẩm #${getProductId(product)}`
      : "Thêm sản phẩm";
    saveButton.textContent = product ? "Lưu thay đổi" : "Thêm sản phẩm";
    await loadGallery(product ? getProductId(product) : "");
    dialog.showModal();
    if (product) await loadProductPriceConfiguration(product);
    form.elements.name.focus();
  }

  // Tìm mức giá hợp lệ thấp nhất trong danh sách Variant.
  function getLowestValidVariantPrice(variants) {
    const prices = (Array.isArray(variants) ? variants : [])
      .filter((variant) =>
        !/^LEGACY-/i.test(String(variant.sku || "")) &&
        (variant.is_active === true || variant.is_active === 1),
      )
      .map((variant) => Number(variant.price))
      .filter((price) => Number.isFinite(price) && price >= 0);
    return prices.length ? Math.min(...prices) : null;
  }

  // Đọc cấu hình Variant để xác định cách hiển thị và chỉnh giá sản phẩm.
  async function loadProductPriceConfiguration(product) {
    try {
      const result = await apiRequest(
        `/admin/products/${encodeURIComponent(getProductId(product))}/variants`,
        { headers: { Authorization: `Bearer ${session.token}` } },
      );
      if (!Array.isArray(result.data)) throw new Error("Dữ liệu phiên bản sản phẩm không hợp lệ.");
      const variants = result.data;
      const actualVariants = variants.filter(
        (variant) => !/^LEGACY-/i.test(String(variant.sku || "")),
      );
      const priceLabel = form.querySelector("[data-product-price-label]");
      const priceNote = form.querySelector("[data-product-price-note]");
      if (actualVariants.length) {
        productPriceMode = "managed-variants";
        form.elements.price.disabled = true;
        form.elements.price.title = "Cập nhật giá riêng trong mục Phiên bản.";
        priceLabel.textContent = "Giá thấp nhất theo phân loại (đ)";
        priceNote.hidden = false;
        priceNote.textContent = "Giá được tính từ các phiên bản đang kinh doanh; chỉnh giá riêng trong mục Phiên bản.";
        form.elements.price.value = String(
          getLowestValidVariantPrice(actualVariants) ?? product.price ?? "",
        );
        return;
      }

      const defaultVariant = variants.find(
        (variant) => variant.is_default === true || variant.is_default === 1,
      );
      const defaultPrice = Number(defaultVariant?.price);
      if (!defaultVariant || (defaultVariant.is_active !== true && defaultVariant.is_active !== 1) ||
          !Number.isFinite(defaultPrice) || defaultPrice < 0) {
        throw new Error("Không thể xác định Variant mặc định đang kinh doanh; chưa thể mở sửa giá.");
      }
      productPriceMode = "default-variant";
      originalDefaultVariantPrice = defaultPrice;
      form.elements.price.value = String(defaultPrice);
      form.elements.price.disabled = false;
      form.elements.price.title = "";
      priceLabel.textContent = "Giá sản phẩm (đ)";
      priceNote.hidden = false;
      priceNote.textContent = "Giá sẽ được cập nhật cho Variant mặc định hiện tại.";
    } catch (error) {
      if (error.status === 401) {
        window.location.replace("admin-login.html?session=expired&returnTo=admin-products.html");
        return;
      }
      if (product.variant_count === undefined &&
          error.status === 503 && error.code === "VARIANT_SCHEMA_REQUIRED") {
        productPriceMode = "product";
        form.elements.price.disabled = false;
        form.elements.price.title = "";
        form.querySelector("[data-product-price-label]").textContent = "Giá sản phẩm (đ)";
        form.querySelector("[data-product-price-note]").hidden = true;
        return;
      }
      productPriceMode = "unavailable";
      form.elements.price.disabled = true;
      form.elements.price.title = "Không thể xác minh phiên bản hiện tại.";
      formMessage.textContent = error.message || "Không thể tải thông tin giá Variant.";
      formMessage.hidden = false;
    }
  }

  // Thu thập dữ liệu biểu mẫu, lưu sản phẩm và xử lý ảnh theo kết quả API.
  async function saveProduct(event) {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    const id = form.elements.id.value;
    if (id && productPriceMode === "loading") {
      formMessage.textContent = "Đang tải thông tin Variant; vui lòng thử lưu lại.";
      formMessage.hidden = false;
      return;
    }
    const price = Number(form.elements.price.value);
    const priceEditable = !form.elements.price.disabled;
    if (priceEditable && (!Number.isFinite(price) || price < 0)) {
      formMessage.textContent = "Giá phải là số không âm.";
      formMessage.hidden = false;
      return;
    }
    const selectedImages = Array.from(galleryFileInput.files || []);
    if (selectedImages.some((file) => {
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      return !ALLOWED_IMAGE_TYPES.has(file.type) || !ALLOWED_IMAGE_EXTENSIONS.has(extension) || file.size <= 0 || file.size > MAX_IMAGE_SIZE;
    })) {
      formMessage.textContent = "Mỗi ảnh phải là JPG, PNG, WEBP hoặc GIF và không vượt quá 5 MB.";
      formMessage.hidden = false;
      return;
    }
    const detailResult = collectProductDetails(form);
    if (detailResult.error) {
      formMessage.textContent = detailResult.error;
      formMessage.hidden = false;
      return;
    }
    const payload = {
      name: form.elements.name.value.trim(),
      description: form.elements.description.value,
      category: form.elements.category.value.trim(),
      image: form.elements.image.value.trim(),
      active: form.elements.active.checked,
      featured: form.elements.featured.checked,
    };
    const currentProduct = id ? products.find((product) => getProductId(product) === id) : null;
    if (!id || productPriceMode === "product") {
      payload.price = price;
    }
    const updateDefaultVariantPrice = Boolean(
      id &&
      productPriceMode === "default-variant" &&
      price !== originalDefaultVariantPrice,
    );
    if (Object.keys(detailResult.details).length || currentProduct?.product_details) {
      payload.product_details = detailResult.details;
    }
    if (!payload.name || !payload.category) {
      formMessage.textContent = "Vui lòng nhập tên sản phẩm và danh mục.";
      formMessage.hidden = false;
      return;
    }

    saving = true;
    saveButton.disabled = true;
    saveButton.textContent = "Đang lưu...";
    form.setAttribute("aria-busy", "true");
    let savedSuccessfully = false;
    let defaultVariantPriceSaved = false;
    try {
      let body = JSON.stringify(payload);
      const coverFile = coverFileInput.files?.[0];
      if (coverFile) {
        const extension = coverFile.name.split(".").pop()?.toLowerCase() || "";
        if (!ALLOWED_IMAGE_TYPES.has(coverFile.type) || !ALLOWED_IMAGE_EXTENSIONS.has(extension) || coverFile.size <= 0 || coverFile.size > MAX_IMAGE_SIZE) {
          throw new Error("Ảnh bìa phải là JPG, JPEG, PNG, WEBP hoặc GIF và không vượt quá 5 MB.");
        }
        const formData = new FormData();
        Object.entries(payload).forEach(([key, value]) => {
          const fieldValue = key === "image" ? "" : key === "product_details" ? JSON.stringify(value) : String(value);
          formData.append(key, fieldValue);
        });
        formData.append("coverImage", coverFile);
        body = formData;
      }
      const result = await apiRequest(id ? `/products/${encodeURIComponent(id)}` : "/products", {
        method: id ? "PUT" : "POST",
        headers: { Authorization: `Bearer ${session.token}` },
        body,
      });
      if (!result.data) throw new Error("Không thể xác nhận sản phẩm đã được lưu.");
      savedSuccessfully = true;
      if (updateDefaultVariantPrice) {
        await apiRequest(
          `/admin/products/${encodeURIComponent(id)}/default-variant-price`,
          {
            method: "PUT",
            headers: { Authorization: `Bearer ${session.token}` },
            body: JSON.stringify({ price }),
          },
        );
        defaultVariantPriceSaved = true;
        originalDefaultVariantPrice = price;
      }
      const savedId = getProductId(result.data);
      form.elements.id.value = savedId;
      if (id) {
        products = products.map((product) => getProductId(product) === id
          ? {
            ...result.data,
            variant_count: product.variant_count,
            starting_price: updateDefaultVariantPrice ? price : product.starting_price,
            default_variant_id: product.default_variant_id,
          }
          : product);
      } else {
        products = [result.data, ...products];
      }
      if (selectedImages.length) {
        galleryNote.textContent = `Đang tải ${selectedImages.length} ảnh lên máy chủ: 0%`;
        galleryNote.classList.remove("is-error");
        await uploadProductGallery(savedId, selectedImages, session.token, (percent) => {
          galleryNote.textContent = `Đang tải ${selectedImages.length} ảnh lên máy chủ: ${percent}%`;
        });
        await loadGallery(savedId);
        syncCoverFromProduct();
        galleryFileInput.value = "";
        clearGalleryPreviews();
      }
      coverFileInput.value = "";
      originalCoverPath = result.data.image || "";
      releaseCoverPreview();
      renderCategories();
      if (!id) currentPage = 1;
      clearGalleryPreviews();
      dialog.close();
      render();
      showMessage(result.message || (id ? "Đã cập nhật sản phẩm." : "Đã thêm sản phẩm."));
    } catch (error) {
      if (error.status === 401) {
        window.location.replace("admin-login.html?session=expired&returnTo=admin-products.html");
        return;
      }
      const partialSaveMessage = updateDefaultVariantPrice && savedSuccessfully && !defaultVariantPriceSaved
        ? " Thông tin sản phẩm đã lưu nhưng giá Variant mặc định chưa được cập nhật."
        : savedSuccessfully
          ? " Sản phẩm đã được lưu; hãy thử tải ảnh lại khi chỉnh sửa."
          : "";
      formMessage.textContent = `${error.message || "Không thể lưu sản phẩm."}${partialSaveMessage}`;
      formMessage.hidden = false;
    } finally {
      saving = false;
      saveButton.disabled = false;
      saveButton.textContent = id ? "Lưu thay đổi" : "Thêm sản phẩm";
      form.removeAttribute("aria-busy");
    }
  }

  // Hiển thị phản hồi riêng trong khu vực quản lý Variant.
  function showVariantMessage(text, isError = false) {
    variantMessage.textContent = text;
    variantMessage.classList.toggle("is-error", isError);
    variantMessage.setAttribute("role", isError ? "alert" : "status");
  }

  // Dựng các nhóm thuộc tính và giá trị đang dùng để cấu hình Variant.
  function renderOptionGroups() {
    const variantGroups = optionGroups.filter((group) => group.is_active && group.is_variant_option);
    optionGroupsNode.innerHTML = optionGroups.length
      ? `<div class="admin-catalog-option-list">${optionGroups.map((group) => `
          <article class="admin-catalog-option-group" data-option-group="${escapeHTML(group.id)}">
            <div class="admin-catalog-option-group-heading">
              <strong>${escapeHTML(group.name)}</strong>
              <div>
                <button type="button" class="admin-secondary-button" data-add-option-value="${escapeHTML(group.id)}">+ Thêm lựa chọn</button>
                <button type="button" class="admin-secondary-button" data-edit-option-group="${escapeHTML(group.id)}">Sửa tên</button>
                <button type="button" class="admin-secondary-button is-danger" data-delete-option-group="${escapeHTML(group.id)}">Xóa</button>
              </div>
            </div>
            <div class="admin-catalog-value-list">${group.values.map((value) => `
              <div class="admin-catalog-value" data-option-value="${escapeHTML(value.id)}">
                <span>${escapeHTML(value.value)}${value.is_active ? "" : " · Đã ẩn"}</span>
                <div>
                  <button type="button" class="admin-secondary-button" data-edit-option-value="${escapeHTML(value.id)}">Sửa</button>
                  <button type="button" class="admin-secondary-button is-danger" data-delete-option-value="${escapeHTML(value.id)}">Xóa</button>
                </div>
              </div>`).join("")}</div>
          </article>`).join("")}</div>`
      : "<p>Chưa có nhóm phân loại. Thêm nhóm bên dưới để bắt đầu.</p>";
    variantOptionFields.innerHTML = variantGroups.length ? variantGroups.map((group) => `
      <label>${escapeHTML(group.name)}${group.is_required ? " *" : ""}
        <select data-variant-option="${escapeHTML(group.id)}" ${group.is_required ? "required" : ""}>
          <option value="">Chọn phân loại</option>
          ${group.values.filter((value) => value.is_active).map((value) => `<option value="${escapeHTML(value.id)}">${escapeHTML(value.value)}</option>`).join("")}
        </select>
      </label>`).join("") : "<p>Thêm nhóm phân loại trước khi tạo phiên bản.</p>";
  }

  // Dựng bảng Variant cùng giá, tồn kho và các thao tác có thể thực hiện.
  function renderVariants(variants) {
    variantRows.innerHTML = variants.length
      ? variants.map((variant) => {
        const options = Array.isArray(variant.options)
          ? variant.options.map((option) => `${option.name}: ${option.value}`).join(" · ")
          : "";
        const selectedImage = variant.image || "";
        const imageOptions = [
          `<option value="" ${!selectedImage ? "selected" : ""}>Dùng ảnh chính</option>`,
          ...variantGallery.map((image) => {
            const url = image.image_url || image.url;
            return `<option value="${escapeHTML(url)}" ${selectedImage === url ? "selected" : ""}>${escapeHTML(image.file_name ? `Ảnh sản phẩm ${image.id ?? ""}` : "Ảnh hiện tại")}</option>`;
          }),
        ].join("");
        const product = selectedVariantProduct
          ? products.find((item) => getProductId(item) === selectedVariantProduct.id)
          : null;
        const preview = getProductImageUrl(selectedImage || product?.image);
        return `<tr data-update-variant="${escapeHTML(variant.id)}">
          <td><strong class="admin-catalog-variant-name">${escapeHTML(options || "Mặc định")}</strong></td>
          <td><div class="admin-catalog-variant-image">${preview ? `<img class="admin-catalog-table-image" src="${escapeHTML(preview)}" alt="Ảnh ${escapeHTML(options || "phân loại")}" loading="lazy">` : '<span>Ảnh chính</span>'}<select aria-label="Ảnh phân loại" data-variant-image>${imageOptions}</select></div></td>
          <td><input aria-label="Giá" data-variant-price type="number" min="0" step="0.01" value="${Number(variant.price)}" required /></td>
          <td><div class="admin-catalog-status"><label><input data-variant-default type="checkbox" ${variant.is_default ? "checked" : ""} /> Mặc định</label><label><input data-variant-active type="checkbox" ${variant.is_active ? "checked" : ""} /> Đang bán</label></div></td>
          <td><code class="admin-catalog-variant-sku">${escapeHTML(variant.sku)}</code></td>
          <td><div class="admin-catalog-actions"><button class="admin-secondary-button" type="button" data-save-variant="${escapeHTML(variant.id)}">Lưu</button><button class="admin-secondary-button is-danger" type="button" data-delete-variant="${escapeHTML(variant.id)}">Xóa</button></div></td>
        </tr>`;
      }).join("")
      : '<tr><td colspan="6">Chưa có phiên bản.</td></tr>';
  }

  // Ghép ảnh bìa và toàn bộ ảnh gallery thành danh sách thumbnail; loại trùng theo URL chuẩn hóa.
  function syncVariantImageGallery() {
    const grid = document.querySelector("[data-variant-image-grid]");
    const valueInput = document.querySelector("[data-variant-image-value]");
    if (!grid || !valueInput) return;
    const selectedUrl = valueInput.value;
    const normalizedSelectedUrl = getProductImageUrl(selectedUrl);
    const product = selectedVariantProduct
      ? products.find((item) => getProductId(item) === selectedVariantProduct.id)
      : null;
    const coverUrl = product?.image || "";
    const items = [];
    if (coverUrl) items.push({ raw: coverUrl, normalized: getProductImageUrl(coverUrl), label: "Ảnh bìa" });
    const normalizedCover = getProductImageUrl(coverUrl);
    const seen = new Set(normalizedCover ? [normalizedCover] : []);
    variantGallery.forEach((image) => {
      const raw = image.image_url || image.url || image.src || image.path || image.location;
      if (typeof raw !== "string" || !raw.trim()) return;
      const normalized = getProductImageUrl(raw);
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      items.push({ raw, normalized, label: `Ảnh tham khảo ${items.length - (coverUrl ? 1 : 0) + 1}` });
    });
    if (variantGalleryError) {
      grid.innerHTML = `<p class="admin-catalog-image-empty is-error" role="alert">${escapeHTML(variantGalleryError)}</p>`;
    } else if (items.length) {
      grid.innerHTML = items.map((item) => {
        const isSelected = Boolean(normalizedSelectedUrl && normalizedSelectedUrl === item.normalized);
        return `<button type="button" class="admin-catalog-image-option ${isSelected ? "is-selected" : ""}" data-variant-image-choice="${escapeHTML(item.raw)}" aria-pressed="${isSelected}">
          <img src="${escapeHTML(item.normalized)}" alt="${escapeHTML(item.label)}" loading="lazy">
          <span>${escapeHTML(item.label)}</span>
        </button>`;
      }).join("");
    } else if (variantGalleryLoading) {
      grid.innerHTML = '<p class="admin-catalog-image-empty" role="status">Đang tải thư viện ảnh sản phẩm...</p>';
    } else {
      grid.innerHTML = '<p class="admin-catalog-image-empty">Sản phẩm chưa có ảnh trong thư viện. Hãy thêm ảnh tại phần Chi tiết sản phẩm trong biểu mẫu quản lý sản phẩm.</p>';
    }
    renderVariantImagePreview();
  }

  // Cập nhật khung xem trước từ ảnh đang được chọn hoặc ảnh đã lưu.
  function renderVariantImagePreview() {
    const valueInput = document.querySelector("[data-variant-image-value]");
    const useMain = document.querySelector("[data-variant-use-main-checkbox]");
    const preview = document.querySelector("[data-variant-image-preview-img]");
    const empty = document.querySelector("[data-variant-image-preview-empty]");
    if (!valueInput || !useMain || !preview || !empty) return;
    const product = selectedVariantProduct
      ? products.find((item) => getProductId(item) === selectedVariantProduct.id)
      : null;
    const fallbackUrl = getProductImageUrl(product?.image);
    const url = useMain.checked ? fallbackUrl : getProductImageUrl(valueInput.value) || fallbackUrl;
    preview.hidden = !url;
    empty.hidden = Boolean(url);
    if (url) preview.src = url;
  }

  // Tải ảnh sản phẩm làm nguồn ảnh có thể chọn cho Variant.
  async function loadVariantGallery() {
    if (!selectedVariantProduct) return;
    variantGalleryLoading = true;
    syncVariantImageGallery();
    try {
      const galleryResult = await apiRequest(`/products/${encodeURIComponent(selectedVariantProduct.id)}/images`, {
        signal: AbortSignal.timeout(12000),
      });
      if (galleryResult?.success === false || !Array.isArray(galleryResult?.data)) {
        throw new Error("Dữ liệu thư viện ảnh sản phẩm không hợp lệ.");
      }
      variantGallery = galleryResult.data;
      variantGalleryError = "";
    } catch (galleryError) {
      variantGallery = [];
      variantGalleryError = galleryError.message || "Không thể tải thư viện ảnh của sản phẩm.";
    }
    variantGalleryLoading = false;
    syncVariantImageGallery();
    if (managedVariants.length) renderVariants(managedVariants);
  }

  // Chuẩn bị dữ liệu lựa chọn và Variant cho hộp thoại của sản phẩm đang chọn.
  async function loadVariantManager() {
    if (!selectedVariantProduct) return false;
    showVariantMessage("Đang tải phân loại...");
    variantGallery = [];
    variantGalleryError = "";
    variantGalleryLoading = true;
    syncVariantImageGallery();
    void loadVariantGallery();
    try {
      const [variantResult, optionResult] = await Promise.all([
        apiRequest(`/admin/products/${encodeURIComponent(selectedVariantProduct.id)}/variants`, {
          headers: { Authorization: `Bearer ${session.token}` },
        }),
        apiRequest(`/admin/products/${encodeURIComponent(selectedVariantProduct.id)}/options`, {
          headers: { Authorization: `Bearer ${session.token}` },
        }),
      ]);
      const variants = Array.isArray(variantResult.data) ? variantResult.data : [];
      managedVariants = variants;
      optionGroups = Array.isArray(optionResult.data) ? optionResult.data : [];
      syncVariantImageGallery();
      renderVariants(variants);
      renderOptionGroups();
      showVariantMessage(`Đã tải ${variants.length} phiên bản.`);
      return true;
    } catch (error) {
      showVariantMessage(error.message || "Không thể tải cấu hình phiên bản.", true);
      if (error.status === 401) {
        window.location.replace("admin-login.html?session=expired&returnTo=admin-products.html");
      }
      return false;
    }
  }

  // Chuẩn bị dữ liệu lựa chọn và Variant cho hộp thoại của sản phẩm đang chọn.
  async function openVariantManager(product) {
    selectedVariantProduct = { id: getProductId(product), name: product.name };
    managedVariants = [];
    optionGroups = [];
    document.querySelector("[data-variant-title]").textContent = `Phiên bản · ${product.name}`;
    document.querySelector("[data-variant-product-name]").textContent = product.name;
    const useMain = document.querySelector("[data-variant-use-main-checkbox]");
    const imageValue = document.querySelector("[data-variant-image-value]");
    const grid = document.querySelector("[data-variant-image-grid]");
    if (useMain) useMain.checked = true;
    if (imageValue) imageValue.value = "";
    variantGallery = [];
    variantGalleryError = "";
    variantGalleryLoading = true;
    if (grid) grid.innerHTML = '<p class="admin-catalog-image-empty" role="status">Đang tải thư viện ảnh sản phẩm...</p>';
    syncVariantImageGallery();
    variantDialog.showModal();
    await loadVariantManager();
  }

  // Đồng bộ thao tác trên nhóm thuộc tính với biểu mẫu và API quản trị.
  async function editOptionGroup(groupId) {
    const group = optionGroups.find((item) => String(item.id) === String(groupId));
    if (!group) return;
    const name = window.prompt("Tên nhóm phân loại", group.name);
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 100) {
      showVariantMessage("Tên nhóm phân loại không hợp lệ.", true);
      return;
    }
    try {
      await apiRequest(`/admin/options/${encodeURIComponent(groupId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ name: trimmed }),
      });
      await loadVariantManager();
    } catch (error) {
      showVariantMessage(error.message || "Không thể sửa nhóm thuộc tính.", true);
    }
  }

  // Xử lý thao tác trên giá trị thuộc tính rồi cập nhật danh sách lựa chọn.
  async function addOptionValue(groupId) {
    const value = window.prompt("Tên lựa chọn");
    if (value === null) return;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 100) {
      showVariantMessage("Tên lựa chọn không hợp lệ.", true);
      return;
    }
    try {
      await apiRequest(`/admin/options/${encodeURIComponent(groupId)}/values`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ value: trimmed }),
      });
      await loadVariantManager();
    } catch (error) {
      showVariantMessage(error.message || "Không thể thêm lựa chọn.", true);
    }
  }

  // Đồng bộ thao tác trên nhóm thuộc tính với biểu mẫu và API quản trị.
  async function deleteOptionGroup(groupId) {
    if (!window.confirm("Xóa nhóm phân loại này? Chỉ xóa được khi chưa có Variant sử dụng.")) return;
    try {
      await apiRequest(`/admin/options/${encodeURIComponent(groupId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.token}` },
      });
      await loadVariantManager();
    } catch (error) {
      showVariantMessage(error.message || "Không thể xóa nhóm thuộc tính.", true);
    }
  }

  // Xử lý thao tác trên giá trị thuộc tính rồi cập nhật danh sách lựa chọn.
  async function editOptionValue(valueId) {
    let value = null;
    for (const group of optionGroups) {
      value = group.values.find((item) => String(item.id) === String(valueId)) || value;
    }
    if (!value) return;
    const name = window.prompt("Tên giá trị phân loại", value.value);
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 100) {
      showVariantMessage("Tên giá trị phân loại không hợp lệ.", true);
      return;
    }
    try {
      await apiRequest(`/admin/options/values/${encodeURIComponent(valueId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ value: trimmed }),
      });
      await loadVariantManager();
    } catch (error) {
      showVariantMessage(error.message || "Không thể sửa giá trị thuộc tính.", true);
    }
  }

  // Xử lý thao tác trên giá trị thuộc tính rồi cập nhật danh sách lựa chọn.
  async function deleteOptionValue(valueId) {
    if (!window.confirm("Xóa giá trị phân loại này? Chỉ xóa được khi chưa có Variant sử dụng.")) return;
    try {
      await apiRequest(`/admin/options/values/${encodeURIComponent(valueId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.token}` },
      });
      await loadVariantManager();
    } catch (error) {
      showVariantMessage(error.message || "Không thể xóa giá trị thuộc tính.", true);
    }
  }

  // Đồng bộ thao tác trên nhóm thuộc tính với biểu mẫu và API quản trị.
  async function saveOptionGroup(event) {
    event.preventDefault();
    if (!selectedVariantProduct || !optionForm.reportValidity()) return;
    const values = optionForm.elements.values.value
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (!values.length || new Set(values.map((value) => value.toLocaleLowerCase("vi"))).size !== values.length) {
      showVariantMessage("Nhập các giá trị khác nhau, mỗi dòng một giá trị.", true);
      return;
    }
    try {
      await apiRequest(`/admin/products/${encodeURIComponent(selectedVariantProduct.id)}/options`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({
          name: optionForm.elements.name.value.trim(),
          is_required: false,
          data_type: "select",
          unit: null,
          is_variant_option: true,
          is_filterable: false,
          values,
        }),
      });
      optionForm.reset();
      await loadVariantManager();
    } catch (error) {
      showVariantMessage(error.message || "Không thể tạo nhóm thuộc tính.", true);
    }
  }

  // Thu thập tổ hợp và các giá trị cần thiết trước khi tạo Variant.
  async function saveNewVariant(event) {
    event.preventDefault();
    if (!selectedVariantProduct) return;
    const optionSelects = [...variantOptionFields.querySelectorAll("[data-variant-option]")];
    const optionValueIds = optionSelects
      .map((select) => select.value)
      .filter(Boolean)
      .map(Number);
    const selectedGroupIds = new Set(optionSelects
      .filter((select) => select.value)
      .map((select) => Number(select.dataset.variantOption)));
    const missingRequiredGroup = optionGroups.find((group) =>
      group.is_active && group.is_variant_option && group.is_required && !selectedGroupIds.has(group.id));
    if (missingRequiredGroup) {
      showVariantMessage(`Hãy chọn giá trị cho nhóm thuộc tính bắt buộc “${missingRequiredGroup.name}”.`, true);
      return;
    }
    const existingEmptyVariant = managedVariants.find(
      (variant) => Array.isArray(variant.options) && variant.options.length === 0,
    );
    if (!optionValueIds.length && existingEmptyVariant) {
      showVariantMessage(
        "Hãy chọn ít nhất một lựa chọn để tạo phiên bản mới.",
        true,
      );
      return;
    }
    if (!variantForm.reportValidity()) return;
    const submitButton = variantForm.querySelector('button[type="submit"]');
    if (submitButton?.disabled) return;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.setAttribute("aria-busy", "true");
      submitButton.textContent = "Đang tạo...";
    }
    try {
      const result = await apiRequest(`/admin/products/${encodeURIComponent(selectedVariantProduct.id)}/variants`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({
          price: Number(variantForm.elements.price.value),
          image: variantForm.elements.use_main_image.checked
            ? null
            : (variantForm.elements.image.value.trim() || null),
          is_default: variantForm.elements.is_default.checked,
          is_active: true,
          option_value_ids: optionValueIds,
        }),
      });
      variantForm.reset();
      variantForm.elements.use_main_image.checked = true;
      variantForm.elements.image.value = "";
      syncVariantImageGallery();
      await loadVariantManager();
      await loadProducts();
      showVariantMessage("Đã thêm phiên bản.");
    } catch (error) {
      showVariantMessage(error.message || "Không thể tạo phiên bản.", true);
    } finally {
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.removeAttribute("aria-busy");
        submitButton.textContent = "+ Tạo phiên bản";
      }
    }
  }

  // Yêu cầu xóa Variant và xử lý phản hồi về dữ liệu phụ thuộc.
  async function deleteVariant(event) {
    const button = event.target.closest("[data-delete-variant]");
    const variantRow = button?.closest("[data-update-variant]");
    if (!button || !variantRow) return;
    const sku = variantRow.querySelector("code")?.textContent.trim() || "";
    if (sku.toUpperCase().startsWith("LEGACY-")) {
      showVariantMessage("Variant LEGACY mặc định được bảo toàn và không thể xóa.", true);
      return;
    }
    if (variantRow.querySelector("[data-variant-default]")?.checked) {
      showVariantMessage("Không thể xóa Variant mặc định. Hãy lưu một Variant khác làm mặc định trước.", true);
      return;
    }
    if (!window.confirm(`Xác nhận xóa phiên bản ${sku ? `“${sku}”` : "này"}? Dữ liệu giỏ hàng, đơn hàng và lịch sử tồn kho sẽ được bảo toàn.`)) return;
    const variantId = variantRow.dataset.updateVariant;
    try {
      button.disabled = true;
      showVariantMessage(`Đang xóa phiên bản ${sku ? `“${sku}”` : ""}...`);
      const result = await apiRequest(`/admin/variants/${encodeURIComponent(variantId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (result?.success !== true) throw new Error("Backend chưa xác nhận xóa phiên bản.");
      managedVariants = managedVariants.filter((variant) => String(variant.id) !== variantId);
      renderVariants(managedVariants);
      const refreshed = await loadVariantManager();
      await loadProducts();
      if (refreshed) showVariantMessage(result.message || "Đã xóa phiên bản.");
    } catch (error) {
      showVariantMessage(error.message || "Không thể xóa phiên bản.", true);
    } finally {
      button.disabled = false;
    }
  }

  // Gửi các trường Variant đã chỉnh sửa và đồng bộ dữ liệu trả về.
  async function updateVariant(event) {
    const button = event.target.closest("[data-save-variant]");
    const variantRow = button?.closest("[data-update-variant]");
    if (!button || !variantRow) return;
    const price = Number(variantRow.querySelector("[data-variant-price]").value);
    if (!Number.isFinite(price) || price < 0) {
      showVariantMessage("Giá phiên bản không hợp lệ.", true);
      return;
    }

    try {
      button.disabled = true;
      await apiRequest(`/admin/variants/${encodeURIComponent(variantRow.dataset.updateVariant)}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({
          price,
          image: variantRow.querySelector("[data-variant-image]")?.value || null,
          is_default: variantRow.querySelector("[data-variant-default]").checked,
          is_active: variantRow.querySelector("[data-variant-active]").checked,
        }),
      });
      await loadVariantManager();
      await loadProducts();
    } catch (error) {
      showVariantMessage(error.message || "Không thể cập nhật phiên bản.", true);
    } finally {
      button.disabled = false;
    }
  }

  // Đổi trạng thái kinh doanh rồi cập nhật danh sách theo kết quả API.
  async function toggleAvailability(button) {
    const id = button.dataset.toggleProduct;
    const product = products.find((item) => getProductId(item) === id);
    if (!product || pendingAvailability.has(id) || pendingDeletion.has(id)) return;
    const isActive = product.active !== false && product.active !== 0;
    const action = isActive ? "ngừng kinh doanh" : "kích hoạt lại";
    if (!window.confirm(`Bạn muốn ${action} sản phẩm “${product.name}”? Sản phẩm và dữ liệu liên quan sẽ được giữ nguyên.`)) return;
    pendingAvailability.add(id);
    button.disabled = true;
    button.textContent = "Đang lưu...";
    try {
      const result = await apiRequest(`/products/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ active: !isActive }),
      });
      if (!result.data) throw new Error("Không thể xác nhận thay đổi trạng thái.");
      products = products.map((item) => getProductId(item) === id ? result.data : item);
      render();
      showMessage(isActive ? "Đã ngừng kinh doanh sản phẩm." : "Đã kích hoạt sản phẩm.");
    } catch (error) {
      showMessage(error.message || "Không thể cập nhật trạng thái sản phẩm.", true);
      button.disabled = false;
    } finally {
      pendingAvailability.delete(id);
    }
  }

  // Áp dụng kết quả xóa hoặc ngừng kinh doanh vào danh sách quản trị.
  async function deleteProduct(button) {
    const id = button.dataset.deleteProduct;
    const product = products.find((item) => getProductId(item) === id);
    if (!product || pendingDeletion.has(id) || pendingAvailability.has(id)) return;
    if (!window.confirm(`Xử lý xóa sản phẩm “${product.name}” (mã #${id})?\n\nNếu sản phẩm có đơn hàng hoặc lịch sử tồn kho, hệ thống sẽ bảo toàn dữ liệu và ngừng kinh doanh thay vì xóa cứng.`)) return;

    pendingDeletion.add(id);
    render();
    let feedback = "";
    let feedbackIsError = false;
    try {
      const outcome = await deleteAdminProduct(id, products, (productId) =>
        apiRequest(`/products/${encodeURIComponent(productId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.token}` },
        }),
      );
      products = outcome.products;
      renderCategories();
      const pageCount = Math.max(1, Math.ceil(getFilteredProducts().length / PAGE_SIZE));
      currentPage = Math.min(currentPage, pageCount);
      feedback = outcome.message;
    } catch (error) {
      feedback = error.message || "Không thể xóa sản phẩm.";
      feedbackIsError = true;
    } finally {
      pendingDeletion.delete(id);
      render();
      if (feedback) showMessage(feedback, feedbackIsError);
    }
  }

  document.querySelector("[data-product-add]").addEventListener("click", () => openForm());
  form.elements.image.addEventListener("input", () => {
    coverFileInput.value = "";
    renderCoverPreview();
  });
  coverFileInput.addEventListener("change", () => {
    const file = coverFileInput.files?.[0];
    if (file) {
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      if (!ALLOWED_IMAGE_TYPES.has(file.type) || !ALLOWED_IMAGE_EXTENSIONS.has(extension) || file.size <= 0 || file.size > MAX_IMAGE_SIZE) {
        coverFileInput.value = "";
        formMessage.textContent = "Ảnh bìa phải là JPG, JPEG, PNG, WEBP hoặc GIF và không vượt quá 5 MB.";
        formMessage.hidden = false;
        renderCoverPreview();
        return;
      }
    }
    formMessage.hidden = true;
    renderCoverPreview();
  });
  coverCancelButton.addEventListener("click", () => {
    releaseCoverPreview();
    coverFileInput.value = "";
    form.elements.image.value = originalCoverPath;
    renderCoverPreview();
  });
  galleryFileInput.addEventListener("change", () => {
    clearGalleryPreviews();
    const files = Array.from(galleryFileInput.files || []);
    if (!files.length) return;
    if (files.length > 10 || files.some((file) => {
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      return !ALLOWED_IMAGE_TYPES.has(file.type) || !ALLOWED_IMAGE_EXTENSIONS.has(extension) || file.size <= 0 || file.size > MAX_IMAGE_SIZE;
    })) {
      galleryFileInput.value = "";
      formMessage.textContent = "Chọn tối đa 10 ảnh JPG, PNG, WEBP hoặc GIF, mỗi ảnh không quá 5 MB.";
      formMessage.hidden = false;
      return;
    }
    formMessage.hidden = true;
    galleryEmpty.hidden = true;
    files.forEach((file) => {
      const url = URL.createObjectURL(file);
      previewObjectUrls.push(url);
      const item = document.createElement("figure");
      const image = document.createElement("img");
      const caption = document.createElement("figcaption");
      image.src = url;
      image.alt = `Xem trước ${file.name}`;
      caption.textContent = file.name;
      item.append(image, caption);
      galleryPreview.append(item);
    });
  });
  document.querySelectorAll("[data-product-close]").forEach((button) => button.addEventListener("click", () => dialog.close()));
  document.querySelectorAll("[data-variant-close]").forEach((button) => button.addEventListener("click", () => variantDialog.close()));
  optionForm.addEventListener("submit", saveOptionGroup);
  variantForm.addEventListener("submit", saveNewVariant);
  optionGroupsNode.addEventListener("click", (event) => {
    const addValue = event.target.closest("[data-add-option-value]");
    if (addValue) {
      void addOptionValue(addValue.dataset.addOptionValue);
      return;
    }
    const editGroup = event.target.closest("[data-edit-option-group]");
    if (editGroup) {
      void editOptionGroup(editGroup.dataset.editOptionGroup);
      return;
    }
    const deleteGroup = event.target.closest("[data-delete-option-group]");
    if (deleteGroup) {
      void deleteOptionGroup(deleteGroup.dataset.deleteOptionGroup);
      return;
    }
    const editValue = event.target.closest("[data-edit-option-value]");
    if (editValue) {
      void editOptionValue(editValue.dataset.editOptionValue);
      return;
    }
    const deleteValue = event.target.closest("[data-delete-option-value]");
    if (deleteValue) void deleteOptionValue(deleteValue.dataset.deleteOptionValue);
  });
  document.querySelector("[data-variant-image-upload]")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selectedVariantProduct) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type) || file.size > MAX_IMAGE_SIZE) {
      showVariantMessage("Ảnh Variant phải là JPG, PNG, WEBP hoặc GIF và không quá 5 MB.", true);
      return;
    }
    try {
      showVariantMessage("Đang tải ảnh Variant...");
      const result = await uploadProductGallery(
        selectedVariantProduct.id,
        [file],
        session.token,
        () => {},
      );
      variantGallery = Array.isArray(result.data) ? result.data : [];
      variantGalleryError = "";
      const uploaded = variantGallery[variantGallery.length - 1];
      const uploadedUrl = uploaded?.image_url || uploaded?.url || "";
      if (!uploadedUrl) throw new Error("Backend không trả về ảnh vừa tải.");
      document.querySelector("[data-variant-image-value]").value = uploadedUrl;
      document.querySelector("[data-variant-use-main-checkbox]").checked = false;
      syncVariantImageGallery();
      showVariantMessage("Đã tải và chọn ảnh Variant.");
    } catch (error) {
      showVariantMessage(error.message || "Không thể tải ảnh Variant.", true);
    }
  });
  document.querySelector("[data-variant-use-main-checkbox]")?.addEventListener("change", (event) => {
    if (event.target.checked) document.querySelector("[data-variant-image-value]").value = "";
    syncVariantImageGallery();
  });
  document.querySelector("[data-variant-image-grid]")?.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-variant-image-choice]");
    if (!choice) return;
    const valueInput = document.querySelector("[data-variant-image-value]");
    const checkbox = document.querySelector("[data-variant-use-main-checkbox]");
    if (valueInput) valueInput.value = choice.dataset.variantImageChoice;
    if (checkbox) checkbox.checked = false;
    syncVariantImageGallery();
  });
  variantRows.addEventListener("click", (event) => {
    if (event.target.closest("[data-delete-variant]")) {
      void deleteVariant(event);
      return;
    }
    void updateVariant(event);
  });
  variantDialog.addEventListener("click", (event) => {
    if (event.target === variantDialog) variantDialog.close();
  });
  form.addEventListener("submit", saveProduct);
  dialog.addEventListener("close", () => {
    clearGalleryPreviews();
    releaseCoverPreview();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  searchInput.addEventListener("input", () => { currentPage = 1; render(); });
  categoryFilter.addEventListener("change", () => { currentPage = 1; render(); });
  statusFilter.addEventListener("change", () => { currentPage = 1; render(); });
  pagination.addEventListener("click", (event) => {
    const button = event.target.closest("[data-page-step]");
    if (!button || button.disabled) return;
    currentPage += Number(button.dataset.pageStep);
    render();
  });
  rowsNode.addEventListener("click", (event) => {
    const variantsButton = event.target.closest("[data-manage-variants]");
    if (variantsButton) {
      const product = products.find((item) => getProductId(item) === variantsButton.dataset.manageVariants);
      if (product) void openVariantManager(product);
      return;
    }
    const editButton = event.target.closest("[data-edit-product]");
    if (editButton) {
      const product = products.find((item) => getProductId(item) === editButton.dataset.editProduct);
      if (product) openForm(product);
      return;
    }
    const toggleButton = event.target.closest("[data-toggle-product]");
    if (toggleButton) void toggleAvailability(toggleButton);
    const deleteButton = event.target.closest("[data-delete-product]");
    if (deleteButton) void deleteProduct(deleteButton);
  });

  galleryList.addEventListener("click", async (event) => {
    if (galleryBusy) return;
    const remove = event.target.closest("[data-gallery-delete]");
    const primary = event.target.closest("[data-gallery-primary]");
    const up = event.target.closest("[data-gallery-up]");
    const down = event.target.closest("[data-gallery-down]");
    if (remove) {
      const target = currentGallery.find((image) => String(image.id) === remove.dataset.galleryDelete);
      if (!target || !window.confirm("Xóa ảnh này khỏi thư viện sản phẩm?")) return;
      galleryBusy = true;
      renderGallery();
      let operationError = "";
      try {
        const result = await apiRequest(`/products/${encodeURIComponent(form.elements.id.value)}/images/${encodeURIComponent(target.id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${session.token}` } });
        currentGallery = result.data || [];
        renderGallery();
        syncCoverFromProduct();
      } catch (error) { operationError = error.message || "Không thể xóa ảnh."; }
      finally {
        galleryBusy = false;
        renderGallery();
        if (operationError) { galleryNote.textContent = operationError; galleryNote.classList.add("is-error"); }
      }
      return;
    }
    const control = primary || up || down;
    if (!control) return;
    const index = currentGallery.findIndex((image) => String(image.id) === control.dataset.galleryPrimary || String(image.id) === control.dataset.galleryUp || String(image.id) === control.dataset.galleryDown);
    if (index < 0) return;
    const targetIndex = primary ? 0 : up ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= currentGallery.length) return;
    const reordered = [...currentGallery];
    const [item] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, item);
    galleryBusy = true;
    renderGallery();
    let operationError = "";
    try {
      const result = await apiRequest(`/products/${encodeURIComponent(form.elements.id.value)}/images/order`, { method: "PUT", headers: { Authorization: `Bearer ${session.token}` }, body: JSON.stringify({ image_ids: reordered.map((image) => Number(image.id)) }) });
      currentGallery = result.data || [];
      renderGallery();
      syncCoverFromProduct();
    } catch (error) { operationError = error.message || "Không thể sắp xếp ảnh."; }
    finally {
      galleryBusy = false;
      renderGallery();
      if (operationError) { galleryNote.textContent = operationError; galleryNote.classList.add("is-error"); }
    }
  });

  await loadProducts();
}
