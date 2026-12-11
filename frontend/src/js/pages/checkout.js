// Trang thanh toán chuẩn bị dữ liệu giao hàng và gửi yêu cầu tạo đơn.
import { escapeHTML, formatPrice } from "../components/product-card.js";
import { API_BASE_URL, apiRequest, getProductImageUrl } from "../services/api.js";
import {
  clearCartAfterOrder,
  loadCart,
  readCart,
} from "../services/cart.js";

const AUTH_KEY = "anh-nguyet-auth";
const ORDER_ATTEMPT_KEY = "anh-nguyet-order-attempt";

// Tạo mã duy nhất để Backend nhận diện lần thử đặt hàng.
function createRequestId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(
    /[xy]/g,
    (character) => {
      const random = Math.floor(Math.random() * 16);
      return (character === "x" ? random : (random & 0x3) | 0x8).toString(16);
    },
  );
}

// Dùng lại khóa cho cùng một nội dung nhằm tránh tạo đơn trùng.
function getOrderAttemptKey(payload, auth) {
  const canonical = {
    account_id: auth?.user?.id ?? null,
    address_id: payload.address_id ?? null,
    guest: payload.guest ?? null,
    payment_method: payload.payment_method,
    shipping_region_code: payload.shipping_region_code ?? null,
    voucher_code: payload.voucher_code ?? null,
    items: payload.items
      .slice()
      .sort((left, right) => Number(left.product_id) - Number(right.product_id) ||
        Number(left.variant_id || 0) - Number(right.variant_id || 0)),
  };
  const signature = JSON.stringify(canonical);
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(ORDER_ATTEMPT_KEY) || "null",
    );
    if (saved?.signature === signature && saved?.key) return saved.key;
    const key = createRequestId();
    sessionStorage.setItem(
      ORDER_ATTEMPT_KEY,
      JSON.stringify({ signature, key }),
    );
    return key;
  } catch {
    return createRequestId();
  }
}

// Xóa khóa thử sau khi kết quả yêu cầu đã được xử lý.
function removeOrderAttemptKey(key) {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(ORDER_ATTEMPT_KEY) || "null",
    );
    if (saved?.key === key) sessionStorage.removeItem(ORDER_ATTEMPT_KEY);
  } catch {
    /* Trình duyệt có thể chặn vùng lưu trữ trong chế độ riêng tư. */
  }
}

// Đọc phiên đăng nhập hiện tại nếu có.
function readAuthSession() {
  try {
    const auth = JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
    return auth?.token && auth?.user ? auth : null;
  } catch {
    return null;
  }
}

// Hiển thị ngày hết hạn do Backend trả về, nếu Voucher có thời hạn.
function formatVoucherExpiration(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

// Chuẩn bị các dòng sản phẩm và Variant cho yêu cầu tạo đơn.
export function createCheckoutItems(currentCart) {
  const items = [];
  for (const [index, item] of currentCart.entries()) {
    if (item.price_changed || item.requires_reselection || item.unavailable ||
        (item.item_type && !["product", "variant"].includes(item.item_type))) {
      return {
        items: null,
        error: `Dòng hàng thứ ${index + 1} cần được cập nhật hoặc xác nhận trước khi thanh toán.`,
      };
    }
    const productId = Number(item.product_id ?? item._id ?? item.id);
    const quantity = Number(item.quantity);
    const variantId = item.variant_id == null ? null : Number(item.variant_id);
    if (
      !Number.isSafeInteger(productId) ||
      productId < 1 ||
      (item.item_type === "variant" &&
        (!Number.isSafeInteger(variantId) || variantId < 1)) ||
      (variantId !== null &&
        (!Number.isSafeInteger(variantId) || variantId < 1)) ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1
    ) {
      return {
        items: null,
        error: `Thông tin sản phẩm thứ ${index + 1} trong giỏ hàng không hợp lệ.`,
      };
    }
    items.push({
      item_type: variantId === null ? "product" : "variant",
      product_id: productId,
      ...(variantId !== null ? { variant_id: variantId } : {}),
      ...(item.price_snapshot !== undefined ? { price_snapshot: item.price_snapshot } : {}),
      ...(item.price_confirmation_token
        ? { price_confirmation_token: item.price_confirmation_token }
        : {}),
      quantity,
    });
  }
  return { items, error: "" };
}

// Lấy địa chỉ giao hàng bằng JWT của tài khoản.
function loadAddressesForSession(auth) {
  return fetch(`${API_BASE_URL}/auth/addresses`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal: AbortSignal.timeout(12000),
  }).then(async (response) => {
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("Không thể tải dữ liệu địa chỉ.");
    }
    if (response.status === 401) {
      sessionStorage.removeItem(AUTH_KEY);
      window.dispatchEvent(
        new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", { detail: { user: null } }),
      );
    }
    if (!response.ok || result?.success === false) {
      const error = new Error(
        result?.message || `Không thể tải địa chỉ (${response.status}).`,
      );
      error.status = response.status;
      throw error;
    }
    return Array.isArray(result.data) ? result.data : [];
  });
}

// Khởi tạo trang, kiểm tra giỏ hàng/địa chỉ và xử lý xác nhận đặt hàng.
export async function mountCheckout() {
  const root = document.getElementById("checkout-goc");
  await loadCart();
  let cart = readCart();
  let auth = readAuthSession();
  let addresses = [];
  let selectedId = "";
  let addressFormOpen = false;
  let editingAddressId = null;
  let addressDraft = {
    recipient_name: "",
    phone: "",
    address: "",
    province: "",
    ward: "",
    note: "",
    is_default: false,
    latitude: null,
    longitude: null,
  };
  let addressSaving = false;
  let addressMap = null;
  let addressMarker = null;
  let mapLocating = false;
  let shippingRegionCode = "";
  let addressState = auth ? "loading" : "guest";
  let addressError = "";
  let validationError = "";
  let createdOrder = null;
  let requestError = "";
  let isSubmitting = false;
  let guestRecipientName = "";
  let guestRecipientPhone = "";
  let guestShippingAddress = "";
  let createdAsGuest = false;
  let checkoutConfig = null;
  let checkoutConfigError = "";
  let paymentMethod = "cod";
  let voucherCode = "";
  let voucherResult = null;
  let voucherCartSignature = "";
  let voucherMessage = "";
  let voucherError = false;
  let isValidatingVoucher = false;
  let availableVouchers = [];
  let availableVoucherMessage = "";
  let voucherListExpanded = false;
  let voucherValidationId = 0;
  let pendingVoucherRevalidation = "";

  let subtotal = 0;
  let quantityCount = 0;

  // Nhận diện trạng thái giỏ để đối chiếu khi chuẩn bị gửi đơn.
  function currentCartSignature() {
    return JSON.stringify(cart.map((item) => ({
      product_id: Number(item.product_id ?? item._id ?? item.id),
      ...(item.variant_id ? { variant_id: Number(item.variant_id) } : {}),
      ...(item.price_snapshot !== undefined ? { price_snapshot: item.price_snapshot } : {}),
      ...(item.price_confirmation_token
        ? { price_confirmation_token: item.price_confirmation_token }
        : {}),
      quantity: Number(item.quantity),
    })).sort((a, b) =>
      Number(a.product_id) - Number(b.product_id) ||
      Number(a.variant_id || 0) - Number(b.variant_id || 0),
    ));
  }

  // Tính lại tạm tính và tổng số lượng từ dữ liệu giỏ hàng hiện hành.
  // Tính tạm tính và tổng số lượng từ các dòng giỏ hàng hiện tại.
  function updateCartTotal() {
    subtotal = cart.reduce(
      (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0),
      0,
    );
    quantityCount = cart.reduce(
      (sum, item) => sum + Number(item.quantity || 0),
      0,
    );
    if (voucherResult && voucherCartSignature !== currentCartSignature()) {
      voucherResult = null;
      voucherMessage = "Giỏ hàng đã thay đổi; vui lòng kiểm tra lại mã giảm giá.";
      voucherError = true;
    }
  }

  updateCartTotal();

  // Đổi phần nhập địa chỉ được hiển thị theo cách giao hàng đang chọn.
  function hienThiBanDoDiaChi() {
    const hasCoords = addressDraft?.latitude != null &&
      addressDraft?.longitude != null &&
      Number.isFinite(Number(addressDraft.latitude)) &&
      Number.isFinite(Number(addressDraft.longitude));
    return `<section class="checkout-address-map">
      <div class="checkout-address-map-heading">
        <div><strong>Chọn vị trí giao hàng</strong><span>Nhấn bản đồ hoặc kéo ghim để chọn tọa độ.</span></div>
      </div>
      <div class="checkout-address-search">
        <input name="address-map-search" aria-label="Địa chỉ cần tìm trên bản đồ" maxlength="300" placeholder="Tìm địa chỉ..." />
        <button type="button" data-address-search>Tìm</button>
      </div>
      <div class="checkout-address-map-canvas" data-address-map></div>
      <p class="checkout-address-map-error" data-address-map-error hidden>Không tải được bản đồ. Bạn vẫn có thể nhập địa chỉ thủ công.</p>
      ${hasCoords ? `<p class="checkout-address-coordinates" data-address-coordinates>Vĩ độ: ${Number(addressDraft.latitude).toFixed(7)} · Kinh độ: ${Number(addressDraft.longitude).toFixed(7)}</p>` : '<p class="checkout-address-coordinates" data-address-coordinates>Chưa chọn tọa độ. Phần bản đồ là tùy chọn.</p>'}
      <input type="hidden" name="address-latitude" value="${hasCoords ? escapeHTML(addressDraft.latitude) : ""}" />
      <input type="hidden" name="address-longitude" value="${hasCoords ? escapeHTML(addressDraft.longitude) : ""}" />
    </section>`;
  }

  // Đổi phần nhập địa chỉ được hiển thị theo cách giao hàng đang chọn.
  function hienThiBieuMauDiaChi() {
    if (!addressFormOpen) return "";
    const d = addressDraft;
    return `<form class="checkout-address-form" data-address-form>
      <div class="checkout-address-form-grid">
        <label>Họ tên người nhận<input name="recipient_name" maxlength="100" value="${escapeHTML(d.recipient_name)}" required /></label>
        <label>Số điện thoại<input name="phone" type="tel" maxlength="20" value="${escapeHTML(d.phone)}" required /></label>
        <label class="checkout-address-field-wide">Địa chỉ chi tiết<textarea name="address" rows="3" maxlength="2000" required>${escapeHTML(d.address)}</textarea></label>
        <label>Tỉnh/thành phố<input name="province" maxlength="100" value="${escapeHTML(d.province || "")}" /></label>
        <label>Phường/xã<input name="ward" maxlength="100" value="${escapeHTML(d.ward || "")}" /></label>
        <label class="checkout-address-field-wide">Ghi chú giao hàng<textarea name="delivery_note" rows="2" maxlength="500">${escapeHTML(d.note || "")}</textarea></label>
      </div>
      ${hienThiBanDoDiaChi()}
      <label class="checkout-address-default"><input type="checkbox" name="is_default" ${d.is_default ? "checked" : ""} /> Đặt làm địa chỉ mặc định</label>
      <div class="checkout-address-form-actions"><button type="button" data-address-cancel>Hủy</button><button type="submit" ${addressSaving ? "disabled" : ""}>${addressSaving ? "Đang lưu..." : "Lưu địa chỉ"}</button></div>
    </form>`;
  }

  // Đổi phần nhập địa chỉ được hiển thị theo cách giao hàng đang chọn.
  function hienThiBieuMauKhach() {
    return `<form class="checkout-address-form" data-guest-address-form>
      <div class="checkout-address-form-grid">
        <label>Họ tên người nhận<input name="guest-nguoi-nhan-ten" maxlength="100" value="${escapeHTML(guestRecipientName)}" required /></label>
        <label>Số điện thoại<input name="guest-nguoi-nhan-dien-thoai" type="tel" maxlength="20" value="${escapeHTML(guestRecipientPhone)}" required /></label>
        <label class="checkout-address-field-wide">Địa chỉ chi tiết<textarea name="guest-giao-hang-dia-chi" rows="3" maxlength="2000" required>${escapeHTML(guestShippingAddress)}</textarea></label>
        <label>Tỉnh/thành phố<input name="guest-province" maxlength="100" value="${escapeHTML(addressDraft.province || "")}" /></label>
        <label>Phường/xã<input name="guest-ward" maxlength="100" value="${escapeHTML(addressDraft.ward || "")}" /></label>
        <label class="checkout-address-field-wide">Ghi chú giao hàng<textarea name="guest-note" rows="2" maxlength="500">${escapeHTML(addressDraft.note || "")}</textarea></label>
      </div>
      ${hienThiBanDoDiaChi()}
      <div class="checkout-address-form-actions"><button type="button" data-address-cancel>Hủy</button><button type="submit">Xác nhận địa chỉ</button></div>
    </form>`;
  }

  // Đồng bộ trạng thái hộp thoại địa chỉ với lựa chọn trên trang thanh toán.
  function moPopupDiaChi({ guest = false, editing = null } = {}) {
    if (addressFormOpen) dongPopupDiaChi(false);
    addressFormOpen = true;
    editingAddressId = editing?.id ?? null;
    if (guest) {
      addressDraft = {
        recipient_name: guestRecipientName,
        phone: guestRecipientPhone,
        address: guestShippingAddress,
        province: addressDraft.province || "",
        ward: addressDraft.ward || "",
        note: addressDraft.note || "",
        is_default: false,
        latitude: addressDraft.latitude,
        longitude: addressDraft.longitude,
      };
    }
    const dialog = root.ownerDocument.querySelector("[data-checkout-address-dialog]");
    const body = dialog?.querySelector("[data-address-dialog-body]");
    const title = dialog?.querySelector("[data-address-dialog-title]");
    if (!dialog || !body) return;
    title.textContent = guest
      ? "Nhập địa chỉ giao hàng"
      : editing
        ? "Chỉnh sửa địa chỉ giao hàng"
        : "Thêm địa chỉ giao hàng";
    body.innerHTML = guest ? hienThiBieuMauKhach() : hienThiBieuMauDiaChi();
    if (!dialog.open) dialog.showModal();
    capNhatVungHienPopup();
    document.body.classList.add("checkout-address-dialog-open");
    requestAnimationFrame(() => {
      khoiTaoBanDoDiaChi();
    });
  }

  // Đồng bộ trạng thái hộp thoại địa chỉ với lựa chọn trên trang thanh toán.
  function dongPopupDiaChi(restoreScroll = true) {
    const dialog = root.ownerDocument.querySelector("[data-checkout-address-dialog]");
    if (dialog?.open) dialog.close();
    if (addressMap) {
      addressMap.remove();
      addressMap = null;
      addressMarker = null;
    }
    addressFormOpen = false;
    editingAddressId = null;
    if (restoreScroll) document.body.classList.remove("checkout-address-dialog-open");
  }

  // Cập nhật ghim bản đồ từ tọa độ địa chỉ đang chọn.
  function capNhatGhimTuToaDo(latitude, longitude, centerMap = true) {
    addressDraft.latitude = Number(latitude.toFixed(7));
    addressDraft.longitude = Number(longitude.toFixed(7));
    const coords = [addressDraft.latitude, addressDraft.longitude];
    if (addressMap) {
      if (centerMap) addressMap.setView(coords, Math.max(addressMap.getZoom(), 15));
      if (!addressMarker) {
        addressMarker = globalThis.L.marker(coords, { draggable: true }).addTo(addressMap);
        addressMarker.on("dragend", () => {
          const point = addressMarker.getLatLng();
          capNhatGhimTuToaDo(point.lat, point.lng, false);
        });
      } else {
        addressMarker.setLatLng(coords);
      }
    }
    requestAnimationFrame(() => {
      const dialog = root.ownerDocument.querySelector("[data-checkout-address-dialog]");
      const coordinateText = dialog?.querySelector("[data-address-coordinates]");
      if (coordinateText) {
        coordinateText.textContent = `Vĩ độ: ${addressDraft.latitude.toFixed(7)} · Kinh độ: ${addressDraft.longitude.toFixed(7)}`;
      }
      const latitudeInput = dialog?.querySelector('[name="address-latitude"]');
      const longitudeInput = dialog?.querySelector('[name="address-longitude"]');
      if (latitudeInput) latitudeInput.value = String(addressDraft.latitude);
      if (longitudeInput) longitudeInput.value = String(addressDraft.longitude);
      const notice = dialog?.querySelector("[data-address-map-error]");
      if (notice) notice.hidden = true;
    });
  }

  // Cập nhật thông báo trong vùng phản hồi của thao tác hiện tại.
  function hienThiThongBaoGPS(message) {
    const dialog = root.ownerDocument.querySelector("[data-checkout-address-dialog]");
    const notice = dialog?.querySelector("[data-address-map-error]");
    if (notice) {
      notice.hidden = false;
      notice.textContent = message;
    }
  }

  // Yêu cầu vị trí từ trình duyệt để hỗ trợ nhập địa chỉ giao hàng.
  function dinhViViTriHienTai() {
    if (!navigator.geolocation) {
      hienThiThongBaoGPS("Trình duyệt không hỗ trợ định vị GPS. Bạn vẫn có thể nhập địa chỉ thủ công.");
      return;
    }
    if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      hienThiThongBaoGPS("Trình duyệt yêu cầu HTTPS hoặc localhost để dùng định vị GPS.");
      return;
    }
    mapLocating = true;
    const dialog = root.ownerDocument.querySelector("[data-checkout-address-dialog]");
    const controlButton = dialog?.querySelector(".checkout-leaflet-location-control");
    if (controlButton) {
      controlButton.disabled = true;
      controlButton.setAttribute("aria-label", "Đang lấy vị trí hiện tại");
      controlButton.classList.add("is-loading");
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        mapLocating = false;
        capNhatGhimTuToaDo(position.coords.latitude, position.coords.longitude);
        if (controlButton) {
          controlButton.disabled = false;
          controlButton.setAttribute("aria-label", "Dùng vị trí hiện tại");
          controlButton.classList.remove("is-loading");
        }
      },
      (error) => {
        mapLocating = false;
        if (controlButton) {
          controlButton.disabled = false;
          controlButton.setAttribute("aria-label", "Dùng vị trí hiện tại");
          controlButton.classList.remove("is-loading");
        }
        const messages = {
          1: "Bạn đã từ chối quyền định vị. Bạn vẫn có thể nhập địa chỉ thủ công.",
          2: "Thiết bị không thể xác định vị trí hiện tại. Hãy kiểm tra dịch vụ định vị.",
          3: "Định vị GPS quá thời gian chờ. Bạn vẫn có thể nhập địa chỉ thủ công.",
        };
        hienThiThongBaoGPS(messages[error?.code] || "Không lấy được vị trí hiện tại. Bạn vẫn có thể nhập địa chỉ thủ công.");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }

  const addressDialog = root.ownerDocument.querySelector("[data-checkout-address-dialog]");

  // Trên điện thoại, dùng phần cửa sổ còn nhìn thấy khi bàn phím che trang.
  function capNhatVungHienPopup() {
    const viewport = window.visualViewport;
    if (!viewport || !addressDialog?.open) return;
    addressDialog.style.setProperty("--address-viewport-height", `${viewport.height}px`);
    addressDialog.style.setProperty("--address-viewport-center", `${viewport.offsetTop + viewport.height / 2}px`);
  }

  window.visualViewport?.addEventListener("resize", capNhatVungHienPopup);
  window.visualViewport?.addEventListener("scroll", capNhatVungHienPopup);
  addressDialog?.addEventListener("close", () => {
    addressFormOpen = false;
    editingAddressId = null;
    document.body.classList.remove("checkout-address-dialog-open");
  });
  addressDialog?.addEventListener("cancel", () => {
    addressFormOpen = false;
    editingAddressId = null;
  });
  addressDialog?.addEventListener("click", (event) => {
    if (event.target === addressDialog) dongPopupDiaChi();
  });
  addressDialog?.querySelector("[data-address-dialog-close]")?.addEventListener("click", (event) => {
    event.preventDefault();
    dongPopupDiaChi();
  });

  const addressDialogBody = addressDialog?.querySelector("[data-address-dialog-body]");
  addressDialogBody?.addEventListener("click", async (event) => {
    const cancelButton = event.target.closest("[data-address-cancel]");
    if (cancelButton) {
      event.preventDefault();
      dongPopupDiaChi();
      return;
    }

    // Bắt nút tìm trong popup và cập nhật các trường mà không dựng lại bản đồ.
    const searchButton = event.target.closest("[data-address-search]");
    if (!searchButton) return;
    const form = searchButton.closest("form");
    const query = form.elements["address-map-search"].value.trim();
    if (!query) return;
    searchButton.disabled = true;
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(query)}`, {
        headers: { "Accept-Language": "vi" },
      });
      if (!response.ok) throw new Error("Không thể tìm địa chỉ.");
      const [point] = await response.json();
      if (!point) throw new Error("Không tìm thấy địa chỉ phù hợp.");
      if (!addressDialog.open || !form.isConnected) return;

      const guest = form.matches("[data-guest-address-form]");
      const address = point.display_name || (guest ? guestShippingAddress : addressDraft.address);
      if (guest) guestShippingAddress = address;
      else addressDraft.address = address;
      addressDraft.province = point.address?.state || addressDraft.province;
      addressDraft.ward = point.address?.suburb || point.address?.city_district || addressDraft.ward;

      form.elements[guest ? "guest-giao-hang-dia-chi" : "address"].value = address;
      form.elements[guest ? "guest-province" : "province"].value = addressDraft.province;
      form.elements[guest ? "guest-ward" : "ward"].value = addressDraft.ward;
      capNhatGhimTuToaDo(Number(point.lat), Number(point.lon));
    } catch (error) {
      if (addressDialog.open && form.isConnected) {
        hienThiThongBaoGPS(error.message || "Không thể tìm địa chỉ trên bản đồ.");
      }
    } finally {
      searchButton.disabled = false;
    }
  });
  addressDialogBody?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.target.name !== "address-map-search") return;
    event.preventDefault();
    event.target.form.querySelector("[data-address-search]").click();
  });
  addressDialogBody?.addEventListener("input", (event) => {
    if (event.target.name === "guest-nguoi-nhan-ten") guestRecipientName = event.target.value;
    if (event.target.name === "guest-nguoi-nhan-dien-thoai") guestRecipientPhone = event.target.value;
    if (event.target.name === "guest-giao-hang-dia-chi") guestShippingAddress = event.target.value;
    if (event.target.name === "guest-province") addressDraft.province = event.target.value;
    if (event.target.name === "guest-ward") addressDraft.ward = event.target.value;
    if (event.target.name === "guest-note") addressDraft.note = event.target.value;
    if (["recipient_name", "phone", "address", "province", "ward", "delivery_note"].includes(event.target.name)) {
      addressDraft[event.target.name === "delivery_note" ? "note" : event.target.name] = event.target.value;
    }
  });
  addressDialogBody?.addEventListener("change", (event) => {
    if (event.target.name === "is_default") addressDraft.is_default = event.target.checked;
  });
  addressDialogBody?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const guestForm = event.target.matches("[data-guest-address-form]");
    const accountForm = event.target.matches("[data-address-form]");
    if (!guestForm && !accountForm) return;
    const data = new FormData(event.target);
    if (guestForm) {
      guestRecipientName = String(data.get("guest-nguoi-nhan-ten") || "").trim();
      guestRecipientPhone = String(data.get("guest-nguoi-nhan-dien-thoai") || "").trim();
      guestShippingAddress = String(data.get("guest-giao-hang-dia-chi") || "").trim();
      addressDraft.province = String(data.get("guest-province") || "").trim();
      addressDraft.ward = String(data.get("guest-ward") || "").trim();
      addressDraft.note = String(data.get("guest-note") || "").trim();
      if (!guestRecipientName || !guestRecipientPhone || !guestShippingAddress) {
        addressError = "Vui lòng nhập đầy đủ họ tên, số điện thoại và địa chỉ.";
        const notice = addressDialogBody.querySelector("[data-address-form-error]");
        if (notice) notice.remove();
        event.target.insertAdjacentHTML("afterbegin", `<p class="checkout-address-form-error" data-address-form-error role="alert">${escapeHTML(addressError)}</p>`);
        return;
      }
      addressError = "";
      dongPopupDiaChi();
      hienThiTrangThanhToan();
      return;
    }
    if (!auth || addressSaving) return;
    const payload = {
      recipient_name: String(data.get("recipient_name") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      address: String(data.get("address") || "").trim(),
      province: String(data.get("province") || "").trim(),
      ward: String(data.get("ward") || "").trim(),
      delivery_note: String(data.get("delivery_note") || "").trim(),
      is_default: data.get("is_default") === "on",
      latitude: addressDraft.latitude,
      longitude: addressDraft.longitude,
    };
    if (!payload.recipient_name || !payload.phone || !payload.address) {
      addressError = "Vui lòng nhập đầy đủ họ tên, số điện thoại và địa chỉ.";
      event.target.insertAdjacentHTML("afterbegin", `<p class="checkout-address-form-error" data-address-form-error role="alert">${escapeHTML(addressError)}</p>`);
      return;
    }
    addressSaving = true;
    try {
      const path = editingAddressId
        ? `/auth/addresses/${encodeURIComponent(editingAddressId)}`
        : "/auth/addresses";
      const result = await apiRequest(path, {
        method: editingAddressId ? "PUT" : "POST",
        headers: { Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify(payload),
      });
      if (result.data?.id) selectedId = String(result.data.id);
      await taiDanhSachDiaChi();
      dongPopupDiaChi();
      addressError = "";
      validationError = "";
      hienThiTrangThanhToan();
    } catch (error) {
      addressError = error.message || "Không thể lưu địa chỉ.";
      event.target.querySelector("[data-address-form-error]")?.remove();
      event.target.insertAdjacentHTML("afterbegin", `<p class="checkout-address-form-error" data-address-form-error role="alert">${escapeHTML(addressError)}</p>`);
    } finally {
      addressSaving = false;
    }
  });

  // Hiển thị khu vực và mức phí Backend đã kích hoạt.
  function hienThiChonVungVanChuyen() {
    const regions = Array.isArray(checkoutConfig?.shipping_regions) ? checkoutConfig.shipping_regions : [];
    if (!checkoutConfig?.shipping_regions_available) {
      return `<p class="checkout-shipping-note" role="status">Phí giao hàng theo khu vực chưa được cấu hình trong cơ sở dữ liệu.</p>`;
    }
    if (!regions.length) {
      return `<p class="checkout-shipping-note" role="status">Chưa có khu vực giao hàng nào được kích hoạt. Cửa hàng cần cấu hình giá trước khi nhận đơn.</p>`;
    }
    return `<label class="checkout-guest-field checkout-shipping-region">Khu vực giao hàng<select name="shipping-region" required><option value="">Chọn khu vực giao hàng</option>${regions.map((region) => `<option value="${escapeHTML(region.region_code)}" ${shippingRegionCode === region.region_code ? "selected" : ""}>${escapeHTML(region.region_name)} · ${formatPrice(region.fee)}</option>`).join("")}</select></label>`;
  }

  // Dựng lựa chọn địa chỉ hoặc biểu mẫu thông tin khách vãng lai.
  function hienThiKhuVucDiaChi() {
    if (addressState === "guest") {
      return `<div class="checkout-guest-all-field">
        <p class="checkout-guest-note">Bạn có thể đặt hàng không cần tài khoản. Nhập thông tin nhận hàng để cửa hàng liên hệ xác nhận.</p>
        ${addressError ? `<p class="checkout-top-row-alert checkout-alert-error" role="alert">${escapeHTML(addressError)}</p>` : ""}
        ${guestRecipientName || guestShippingAddress ? `<div class="checkout-guest-selected-address"><strong>${escapeHTML(guestRecipientName)}</strong><span>${escapeHTML(guestRecipientPhone)}</span><p>${escapeHTML(guestShippingAddress)}</p></div>` : ""}
        <button type="button" class="checkout-address-add" data-address-add-guest>${guestRecipientName || guestShippingAddress ? "Chỉnh sửa địa chỉ giao hàng" : "+ Nhập địa chỉ giao hàng"}</button>
        <a class="checkout-text-link" href="login.html?returnTo=checkout.html">Đăng nhập để dùng địa chỉ đã lưu</a>
      </div>`;
    }
    if (addressState === "loading")
      return `<div class="checkout-address-detail-loading"><span class="account-loading-spinner"></span><span>Đang tải sổ địa chỉ...</span></div>`;
    if (addressState === "error") {
      return `<div class="checkout-top-row-alert checkout-alert-error"><p>${escapeHTML(addressError)}</p><button type="button" class="checkout-retry" data-retry-address-detail>Thử tải lại</button></div>`;
    }
    if (!addresses.length) {
      return `<div class="checkout-address-detail-empty"><strong>Bạn chưa có địa chỉ nhận hàng</strong><p>Thêm địa chỉ để lưu cho tài khoản và sử dụng cho đơn này.</p><button type="button" class="checkout-address-add" data-address-add>+ Thêm địa chỉ giao hàng</button></div>`;
    }
    return `<div class="checkout-address-detail-toolbar"><strong>Địa chỉ đã lưu</strong><button type="button" class="checkout-address-add" data-address-add>+ Thêm địa chỉ mới</button></div><div class="checkout-address-detail-list">${addresses
      .map((address) => {
        const id = String(address.id);
        const isSelected = id === selectedId;
        return `<div class="checkout-address-detail-card ${isSelected ? "is-da-chon" : ""}"><label><input type="radio" name="shipping-dia-chi" value="${escapeHTML(id)}" ${isSelected ? "checked" : ""} /><span class="checkout-address-detail-content"><span class="checkout-recipient-row"><strong>${escapeHTML(address.recipient_name || "")}</strong>${address.is_default ? "<em>Địa chỉ mặc định</em>" : ""}</span><span class="checkout-recipient-phone">${escapeHTML(address.phone || "")}</span><span class="checkout-full-full-address-detail">${escapeHTML(address.address || "")}</span></span></label><button type="button" class="checkout-address-edit" data-address-edit="${escapeHTML(id)}" aria-label="Sửa địa chỉ của ${escapeHTML(address.recipient_name || "người nhận")}">Sửa</button></div>`;
      })
      .join("")}</div>`;
  }

  // Chuẩn bị bản đồ và sự kiện chọn vị trí trong biểu mẫu địa chỉ.
  function khoiTaoBanDoDiaChi() {
    const element = root.ownerDocument.querySelector("[data-address-map]");
    if (!element) return;
    const L = globalThis.L;
    if (!L?.map || !L?.tileLayer || !L?.marker) {
      const notice = addressDialog?.querySelector("[data-address-map-error]");
      if (notice) notice.hidden = false;
      return;
    }
    if (addressMap?.getContainer() === element) return;
    if (addressMap) addressMap.remove();
    const hasCoords = addressDraft?.latitude != null &&
      addressDraft?.longitude != null &&
      Number.isFinite(Number(addressDraft.latitude)) &&
      Number.isFinite(Number(addressDraft.longitude));
    const center = hasCoords
      ? [Number(addressDraft.latitude), Number(addressDraft.longitude)]
      : [16.047079, 108.206230];
    addressMap = L.map(element, { scrollWheelZoom: false }).setView(center, hasCoords ? 15 : 5);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap",
    }).addTo(addressMap);
    const LocationControl = L.Control.extend({
      options: { position: "topright" },
      onAdd() {
        const container = L.DomUtil.create("div", "leaflet-bar leaflet-control checkout-leaflet-location");
        const button = L.DomUtil.create("button", "checkout-leaflet-location-control", container);
        button.type = "button";
        button.title = "Dùng vị trí hiện tại";
        button.setAttribute("aria-label", "Dùng vị trí hiện tại");
        button.innerHTML = '<span aria-hidden="true">⌖</span>';
        L.DomEvent.disableClickPropagation(container);
        L.DomEvent.on(button, "click", (event) => {
          L.DomEvent.preventDefault(event);
          dinhViViTriHienTai();
        });
        return container;
      },
    });
    addressMap.addControl(new LocationControl());
    addressMarker = null;
    if (hasCoords) capNhatGhimTuToaDo(center[0], center[1], false);
    addressMap.on("click", async (event) => {
      const { lat, lng } = event.latlng;
      capNhatGhimTuToaDo(lat, lng, false);
      const map = addressMap;
      const guest = addressState === "guest";
      const field = addressDialog.querySelector(guest
        ? '[name="guest-giao-hang-dia-chi"]'
        : '[name="address"]');
      const previousAddress = field?.value;
      const latitude = addressDraft.latitude;
      const longitude = addressDraft.longitude;
      try {
        const result = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`, {
          headers: { "Accept-Language": "vi" },
        });
        if (!result.ok) return;
        const data = await result.json();
        // Giữ nội dung vừa nhập và vị trí mới chọn trong lúc chờ phản hồi.
        if (!data?.display_name || !field?.isConnected || !addressDialog.open ||
          map !== addressMap || latitude !== addressDraft.latitude || longitude !== addressDraft.longitude ||
          field.value !== previousAddress) return;
        field.value = data.display_name;
        if (guest) guestShippingAddress = data.display_name;
        else addressDraft.address = data.display_name;
      } catch {
        // Người dùng vẫn có thể nhập địa chỉ thủ công.
      }
    });
    requestAnimationFrame(() => addressMap?.invalidateSize());
  }

  // Chỉ lọc nhãn hiển thị. Giỏ và dữ liệu gửi khi đặt đơn vẫn giữ SKU và Variant.
  function checkoutVariantDetails(sku, variantName, options) {
    const legacy = /^LEGACY-/i.test(String(sku || ""));
    // Xác định địa chỉ được đánh dấu mặc định để ưu tiên chọn.
    const isDefault = (value) => /^(mặc định|default)$/i.test(String(value || "").trim());
    const choices = Array.isArray(options)
      ? options.filter((option) => !legacy || !isDefault(option.value))
        .map((option) => `${option.name}: ${option.value}`).join(" · ")
      : "";
    return [
      choices || (legacy && isDefault(variantName) ? "" : variantName),
      sku && !legacy ? `SKU: ${sku}` : "",
    ].filter(Boolean);
  }

  // Hiển thị sản phẩm, số lượng và tổng tiền dự kiến.
  function hienThiMatHang() {
    return cart
      .map((item) => {
        const id = String(item._id ?? item.id ?? "");
        const image = getProductImageUrl(item.image);
        const name = escapeHTML(item.name || "Sản phẩm");
        const quantity = Math.max(1, Number(item.quantity) || 1);
        const itemTotal = Number(item.price || 0) * quantity;
        const details = checkoutVariantDetails(item.sku, item.variant_name, item.options);
        return `<article class="checkout-product-row"><div class="checkout-product-image">${image ? `<img src="${escapeHTML(image)}" alt="${name}" loading="lazy" data-checkout-image />` : ""}<span ${image ? "hidden" : ""}>❋</span></div><div class="checkout-product-info"><span>${escapeHTML(item.category || "Sản phẩm")}</span><strong>${name}</strong>${details.map((detail) => `<small>${escapeHTML(detail)}</small>`).join("")}<small>${formatPrice(item.price)} × ${quantity}</small></div><strong class="checkout-product-tong">${formatPrice(itemTotal)}</strong><span class="checkout-product-code" hidden>${escapeHTML(id)}</span></article>`;
      })
      .join("");
  }

  // Cập nhật toàn bộ nội dung trang theo trạng thái thanh toán.
  function hienThiTrangThanhToan() {
    if (createdOrder) {
      const orderItems = Array.isArray(createdOrder.items)
        ? createdOrder.items
        : [];
      const trackingUrl = createdAsGuest
        ? `order-lookup.html?orderId=${encodeURIComponent(createdOrder.id)}`
        : "account.html?tab=orders";
      root.innerHTML = `<section class="checkout-order-success">
        <div class="checkout-success-icon" aria-hidden="true">✓</div>
        <span class="account-eyebrow">ÁNH NGUYỆT COLLECTION</span>
        <h1>Đặt hàng thành công</h1>
        <p class="checkout-success-order-id">Mã đơn hàng <strong>#<span data-created-order-code>${escapeHTML(createdOrder.id)}</span></strong></p>
        <p>Đơn hàng đang chờ cửa hàng xác nhận.</p>
        ${createdAsGuest ? `<button type="button" class="account-sub-button checkout-success-copy" data-copy-order-code>Sao chép mã đơn hàng</button>
          <p role="status" data-copy-order-status></p>
          <p>Hãy lưu mã đơn hàng và dùng cùng số điện thoại đã đặt hàng để tra cứu.</p>` : ""}
        <div class="checkout-success-frame">
          <h2>Thông tin nhận hàng</h2>
          <strong>${escapeHTML(createdOrder.recipient_name || "")}</strong>
          <span>${escapeHTML(createdOrder.recipient_phone || "")}</span>
          <p>${escapeHTML(createdOrder.shipping_address || "")}</p>
        </div>
        <div class="checkout-success-frame">
          <h2>Sản phẩm đã đặt</h2>
          ${orderItems.map((item) => {
            const details = checkoutVariantDetails(item.variant_sku, item.variant_name_snapshot, item.variant_options).join(" · ");
            return `<div class="checkout-success-item"><span>${escapeHTML(item.product_name || "Sản phẩm")} × ${Number(item.quantity) || 0}${details ? `<small>${escapeHTML(details)}</small>` : ""}</span><strong>${formatPrice(item.line_total)}</strong></div>`;
          }).join("")}
          <div class="checkout-success-item"><span>Giao hàng · ${escapeHTML(createdOrder.shipping_region_name || "Khu vực đã chọn")}</span><strong>${formatPrice(createdOrder.shipping_fee)}</strong></div>
          ${Number(createdOrder.discount_amount) > 0 ? `<div class="checkout-success-item"><span>Mã ${escapeHTML(createdOrder.voucher_code || "voucher")} · giảm giá</span><strong>−${formatPrice(createdOrder.discount_amount)}</strong></div>` : ""}
          <div class="checkout-success-tong"><span>Tổng thanh toán</span><strong>${formatPrice(createdOrder.total_amount)}</strong></div>
        </div>
        <a class="checkout-button checkout-success-tracking" href="${trackingUrl}">${createdAsGuest ? "TRA CỨU ĐƠN HÀNG" : "XEM ĐƠN HÀNG CỦA TÔI"}</a>
        <a class="checkout-link-back" href="products.html">Tiếp tục mua sắm</a>
      </section>`;
      return;
    }
    if (!cart.length) {
      root.innerHTML = `<section class="checkout-empty"><span>🛒</span><h2>Giỏ hàng đang trống</h2><p>Thêm sản phẩm vào giỏ trước khi tiếp tục thanh toán.</p><a class="cart-continue-button" href="products.html">KHÁM PHÁ SẢN PHẨM</a><a class="checkout-link-back" href="cart.html">Quay lại giỏ hàng</a></section>`;
      return;
    }

    const activeShippingRegions = Array.isArray(checkoutConfig?.shipping_regions) ? checkoutConfig.shipping_regions : [];
    const selectedShippingRegion = activeShippingRegions.find((region) => region.region_code === shippingRegionCode);
    const shippingFeeValue = selectedShippingRegion?.fee;
    const shippingFee = Number(shippingFeeValue);
    const shippingFeeReady = checkoutConfig?.shipping_regions_available === true &&
      shippingFeeValue != null && Number.isFinite(shippingFee) && shippingFee >= 0;
    const shippingFeeLabel = checkoutConfigError
      ? "Không tải được"
      : shippingFeeReady
        ? formatPrice(shippingFee)
        : activeShippingRegions.length && !selectedShippingRegion
          ? "Chưa gồm phí vận chuyển"
          : "Chưa cấu hình";
    const shippingFeeNote = checkoutConfigError
      ? "Không thể xác định phí vận chuyển. Vui lòng thử tải lại trang trước khi đặt hàng."
      : shippingFeeReady
        ? ""
        : activeShippingRegions.length && !selectedShippingRegion
          ? "Chọn khu vực giao hàng để tính phí và xác nhận đặt hàng."
          : "Hiện chưa có phí giao hàng cho khu vực này.";
    const activeVoucherResult = voucherResult && voucherCartSignature === currentCartSignature() ? voucherResult : null;
    const discountAmount = Number(activeVoucherResult?.discount_amount) || 0;
    const displaySubtotal = Number.isFinite(Number(activeVoucherResult?.subtotal))
      ? Number(activeVoucherResult.subtotal)
      : subtotal;
    const expectedTotal = displaySubtotal + (shippingFeeReady ? shippingFee : 0) - discountAmount;
    const voucherInfoMarkup = activeVoucherResult
      ? `<p class="checkout-voucher-message is-success" role="status"><strong>${escapeHTML(activeVoucherResult.campaign_name || activeVoucherResult.code)}</strong>${activeVoucherResult.description ? ` · ${escapeHTML(activeVoucherResult.description)}` : ""}</p>`
      : "";
    const cartEligibleVouchers = availableVouchers.filter((voucher) => {
      const minimumSubtotal = Number(voucher.minimum_subtotal);
      return Number.isFinite(minimumSubtotal) && subtotal >= minimumSubtotal;
    });
    const availableVoucherMarkup = cartEligibleVouchers.length
      ? `<div class="checkout-voucher-available">
        <button class="checkout-voucher-list-toggle" type="button" data-voucher-list-toggle aria-controls="checkout-voucher-list" aria-expanded="${voucherListExpanded}">
          <span>Mã đang khả dụng <small>· ${cartEligibleVouchers.length} mã</small></span>
          <span class="checkout-voucher-chevron" aria-hidden="true"></span>
        </button>
        <div class="checkout-voucher-list" id="checkout-voucher-list" aria-label="Danh sách mã giảm giá" tabindex="0" ${voucherListExpanded ? "" : "hidden"}>
          ${cartEligibleVouchers.map((voucher) => {
            const campaign = String(voucher.campaign_name || "").trim();
            const showCampaign = campaign && campaign.toUpperCase() !== String(voucher.code).toUpperCase();
            const discount = voucher.discount_type === "percentage"
              ? `${Number(voucher.discount_value)}%${voucher.maximum_discount == null ? "" : ` · tối đa ${formatPrice(voucher.maximum_discount)}`}`
              : formatPrice(voucher.discount_value);
            return `<article>
              <div><strong>${escapeHTML(voucher.code)}</strong>
                ${showCampaign ? `<span>${escapeHTML(campaign)}</span>` : ""}
                <small>Giảm ${discount} · Đơn tối thiểu ${formatPrice(voucher.minimum_subtotal)}</small>
                ${voucher.ends_at ? `<small>Hạn sử dụng: ${escapeHTML(formatVoucherExpiration(voucher.ends_at))}</small>` : ""}
              </div>
              <button type="button" data-voucher-choose="${escapeHTML(voucher.code)}" ${isValidatingVoucher || isSubmitting ? "disabled" : ""}>Dùng mã</button>
            </article>`;
          }).join("")}
        </div>
      </div>`
      : availableVouchers.length
        ? `<p class="checkout-voucher-message" role="status">Giỏ hàng chưa đạt điều kiện đơn tối thiểu của các mã hiện có.</p>`
        : availableVoucherMessage ? `<p class="checkout-voucher-message" role="status">${escapeHTML(availableVoucherMessage)}</p>` : "";

    const voucherControlMarkup = `<div class="checkout-voucher-control"><label for="checkout-voucher-code">Mã giảm giá</label><div class="checkout-voucher-entry"><input id="checkout-voucher-code" name="voucher-code" maxlength="40" autocomplete="off" value="${escapeHTML(voucherCode)}" placeholder="Nhập mã giảm giá" ${isValidatingVoucher || isSubmitting ? "disabled" : ""} /><button class="checkout-voucher-button" type="button" data-voucher-validate ${isValidatingVoucher || isSubmitting ? "disabled" : ""}>${isValidatingVoucher ? "ĐANG KIỂM TRA..." : "ÁP DỤNG"}</button>${activeVoucherResult ? `<button class="checkout-voucher-button checkout-voucher-remove" type="button" data-voucher-remove ${isValidatingVoucher || isSubmitting ? "disabled" : ""}>GỠ MÃ</button>` : ""}</div>${voucherMessage ? `<p class="checkout-voucher-message ${voucherError ? "is-error" : "is-success"}" role="${voucherError ? "alert" : "status"}">${escapeHTML(voucherMessage)}</p>` : ""}${voucherInfoMarkup}${activeVoucherResult ? `<div class="checkout-summary-item checkout-voucher-discount"><span>Giảm giá · ${escapeHTML(activeVoucherResult.code)}</span><strong>−${formatPrice(discountAmount)}</strong></div>` : ""}${checkoutConfig?.voucher_available === true ? availableVoucherMarkup : `<p class="checkout-shipping-note">Hiện chưa có mã giảm giá khả dụng.</p>`}</div>`;

    root.innerHTML = `${validationError || requestError ? `<div class="checkout-top-row-alert checkout-alert-error" role="alert"><p>${escapeHTML(validationError || requestError)}</p></div>` : ""}<div class="checkout-layout"><div class="checkout-detail">
      <section class="checkout-frame"><div class="checkout-frame-heading"><span class="checkout-buoc">01</span><div><h2>Thông tin nhận hàng</h2><p>${auth ? "Chọn địa chỉ đã lưu hoặc thêm địa chỉ mới" : "Nhập thông tin để đặt hàng không cần tài khoản."}</p></div></div>${hienThiKhuVucDiaChi()}${hienThiChonVungVanChuyen()}</section>
      <section class="checkout-frame"><div class="checkout-frame-heading"><span class="checkout-buoc">02</span><div><h2>Phương thức thanh toán</h2><p>Thanh toán trực tiếp khi nhận hàng.</p></div></div><label class="checkout-payment-option"><input type="radio" name="payment-method" value="cod" checked /><span><strong>Thanh toán khi nhận hàng (COD)</strong><small>Bạn thanh toán cho đơn vị giao hàng khi nhận sản phẩm.</small></span></label>${checkoutConfigError ? `<p class="checkout-top-row-alert checkout-alert-error" role="alert">${escapeHTML(checkoutConfigError)}</p>` : ""}</section>
      <section class="checkout-frame"><div class="checkout-frame-heading"><span class="checkout-buoc">03</span><div><h2>Kiểm tra đơn hàng</h2><p>${quantityCount} sản phẩm trong giỏ hàng.</p></div></div><div class="checkout-product-list">${hienThiMatHang()}</div></section>
    </div><aside class="checkout-summary"><h2>TỔNG KẾT ĐƠN HÀNG</h2><div class="checkout-summary-item"><span>Sản phẩm (${quantityCount})</span><strong>${formatPrice(displaySubtotal)}</strong></div><div class="checkout-summary-item"><span>Phí vận chuyển</span><strong>${shippingFeeLabel}</strong></div>${voucherControlMarkup}<div class="summary-divider"></div><div class="summary-tong"><span>${shippingFeeReady ? "Tổng thanh toán dự kiến" : "Tạm tính (chưa gồm phí vận chuyển)"}</span><strong>${formatPrice(expectedTotal)}</strong></div>${shippingFeeNote ? `<p class="checkout-shipping-note" id="checkout-shipping-note" role="status">${escapeHTML(shippingFeeNote)}</p>` : ""}<button class="checkout-button checkout-button-confirm" type="button" data-set-order ${shippingFeeNote ? 'aria-describedby="checkout-shipping-note"' : ""} ${isSubmitting || !shippingFeeReady ? "disabled" : ""}>${isSubmitting ? "ĐANG GỬI ĐƠN..." : "XÁC NHẬN ĐẶT HÀNG"}</button><a class="checkout-link-back" href="cart.html">← Quay lại giỏ hàng</a></aside></div>`;

    if (addressState === "guest" || addressFormOpen) {
      requestAnimationFrame(khoiTaoBanDoDiaChi);
    }
    root.querySelectorAll("[data-checkout-image]").forEach((image) =>
      image.addEventListener(
        "error",
        () => {
          image.hidden = true;
          image.parentElement.querySelector("span").hidden = false;
        },
        { once: true },
      ),
    );
  }

  // Tải các địa chỉ đã lưu của tài khoản đăng nhập.
  async function taiDanhSachDiaChi() {
    if (!auth) {
      addressState = "guest";
      hienThiTrangThanhToan();
      return;
    }
    addressState = "loading";
    addressError = "";
    hienThiTrangThanhToan();
    try {
      addresses = await loadAddressesForSession(auth);
      const defaultAddress =
        addresses.find((address) => address.is_default) || addresses[0];
      if (!addresses.some((address) => String(address.id) === selectedId))
        selectedId = defaultAddress ? String(defaultAddress.id) : "";
      if (!addresses.length) {
        addressFormOpen = false;
        editingAddressId = null;
        addressDraft = {
          recipient_name: auth.user.full_name || "",
          phone: auth.user.phone || "",
          address: "",
          province: "",
          ward: "",
          note: "",
          is_default: true,
          latitude: null,
          longitude: null,
        };
      }
      addressState = "ready";
    } catch (error) {
      if (error.status === 401) {
        auth = null;
        addressState = "guest";
        addressError =
          "Phiên tài khoản đã hết hạn. Bạn có thể đăng nhập lại hoặc tiếp tục đặt hàng với thông tin nhận hàng mới.";
        cart = readCart();
        updateCartTotal();
        selectedId = "";
      } else {
        addressState = "error";
        addressError =
          error.name === "TimeoutError"
            ? "Không thể tải địa chỉ nhận hàng. Vui lòng thử lại."
            : error.message || "Không thể tải địa chỉ nhận hàng.";
      }
    }
    hienThiTrangThanhToan();
  }

  // Đối chiếu mã voucher với giỏ và điều kiện của phiên thanh toán.
  async function validateVoucherCode(code, { quiet = false } = {}) {
    if (isValidatingVoucher || isSubmitting) return false;
    const normalizedCode = String(code || "").trim();
    if (!normalizedCode) {
      voucherMessage = "Vui lòng nhập mã giảm giá.";
      voucherError = true;
      hienThiTrangThanhToan();
      return false;
    }
    const requestId = ++voucherValidationId;
    const requestSignature = currentCartSignature();
    voucherResult = null;
    voucherCartSignature = "";
    isValidatingVoucher = true;
    voucherMessage = quiet ? "Đang kiểm tra lại mã với giỏ hàng mới..." : "Đang kiểm tra điều kiện mã giảm giá...";
    voucherError = false;
    voucherCode = normalizedCode;
    hienThiTrangThanhToan();
    try {
      const items = cart.map((item) => ({
        product_id: Number(item.product_id ?? item._id ?? item.id),
        ...(item.variant_id ? { variant_id: Number(item.variant_id) } : {}),
        quantity: Number(item.quantity),
      }));
      const authAtRequest = readAuthSession();
      const headers = authAtRequest?.token ? { Authorization: `Bearer ${authAtRequest.token}` } : {};
      const result = await apiRequest("/vouchers/validate", {
        method: "POST",
        headers,
        body: JSON.stringify({ code: normalizedCode, items }),
      });
      if (requestId !== voucherValidationId) return false;
      if (requestSignature !== currentCartSignature()) {
        voucherResult = null;
        voucherCartSignature = "";
        voucherMessage = "Giỏ hàng đã thay đổi trong lúc kiểm tra; vui lòng áp dụng lại mã.";
        voucherError = true;
        return false;
      }
      if (!result.success || !result.data) throw new Error("Backend không xác nhận mã giảm giá.");
      voucherResult = result.data;
      voucherCartSignature = requestSignature;
      voucherCode = result.data.code;
      voucherMessage = `Đã áp dụng ${result.data.campaign_name || result.data.code}, giảm ${formatPrice(result.data.discount_amount)}.`;
      voucherError = false;
      return true;
    } catch (error) {
      if (requestId === voucherValidationId) {
        voucherResult = null;
        voucherCartSignature = "";
        voucherMessage = error.message || "Không thể xác minh mã giảm giá.";
        voucherError = true;
      }
      return false;
    } finally {
      if (requestId === voucherValidationId) {
        isValidatingVoucher = false;
        hienThiTrangThanhToan();
        if (pendingVoucherRevalidation) {
          const pendingCode = pendingVoucherRevalidation;
          pendingVoucherRevalidation = "";
          void validateVoucherCode(pendingCode, { quiet: true });
        }
      }
    }
  }

  window.addEventListener("anh-nguyet-cart-cap-nhat", () => {
    const previousSignature = currentCartSignature();
    const revalidateCode = (voucherResult || isValidatingVoucher) && voucherCode ? voucherCode : "";
    cart = readCart();
    const changed = previousSignature !== currentCartSignature();
    updateCartTotal();
    if (!cart.length || createdOrder) {
      voucherValidationId += 1;
      pendingVoucherRevalidation = "";
      isValidatingVoucher = false;
      hienThiTrangThanhToan();
      return;
    }
    hienThiTrangThanhToan();
    if (changed && revalidateCode) {
      if (isValidatingVoucher) pendingVoucherRevalidation = revalidateCode;
      else void validateVoucherCode(revalidateCode, { quiet: true });
    }
  });

  root.addEventListener("change", (event) => {
    // Chọn khu vực bằng bàn phím, chuột hoặc bộ chọn gốc trên điện thoại.
    if (event.target.matches('[name="shipping-region"]')) {
      const restoreFocus = root.ownerDocument.activeElement === event.target;
      shippingRegionCode = event.target.value;
      validationError = "";
      hienThiTrangThanhToan();
      if (restoreFocus) root.querySelector('[name="shipping-region"]')?.focus({ preventScroll: true });
      return;
    }
    if (event.target.matches('[name="payment-method"]')) {
      paymentMethod = event.target.value;
      return;
    }
    if (event.target.matches('[name="shipping-dia-chi"]')) {
      const restoreFocus = root.ownerDocument.activeElement === event.target;
      selectedId = event.target.value;
      validationError = "";
      requestError = "";
      isSubmitting = false;
      hienThiTrangThanhToan();
      if (restoreFocus) root.querySelector('[name="shipping-dia-chi"]:checked')?.focus({ preventScroll: true });
    }
    if (event.target.name === "is_default" && addressFormOpen) {
      addressDraft.is_default = event.target.checked;
    }
  });
  root.addEventListener("input", (event) => {
    if (event.target.name === "guest-nguoi-nhan-ten")
      guestRecipientName = event.target.value;
    if (event.target.name === "guest-nguoi-nhan-dien-thoai")
      guestRecipientPhone = event.target.value;
    if (event.target.name === "guest-giao-hang-dia-chi")
      guestShippingAddress = event.target.value;
    if (event.target.name === "guest-province") addressDraft.province = event.target.value;
    if (event.target.name === "guest-ward") addressDraft.ward = event.target.value;
    if (event.target.name === "guest-note") addressDraft.note = event.target.value;
    if (addressFormOpen && ["recipient_name", "phone", "address", "province", "ward", "delivery_note"].includes(event.target.name)) {
      addressDraft[event.target.name === "delivery_note" ? "note" : event.target.name] = event.target.value;
    }
    if (event.target.name === "voucher-code") {
      voucherCode = event.target.value;
      voucherResult = null;
      voucherMessage = "";
    }
    if (event.target.name?.startsWith("guest-")) addressError = "";
  });
  root.addEventListener("submit", async (event) => {
    if (!event.target.matches("[data-address-form]")) return;
    event.preventDefault();
    if (!auth || addressSaving) return;
    const data = new FormData(event.target);
    const payload = {
      recipient_name: String(data.get("recipient_name") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      address: String(data.get("address") || "").trim(),
      province: String(data.get("province") || "").trim(),
      ward: String(data.get("ward") || "").trim(),
      delivery_note: String(data.get("delivery_note") || "").trim(),
      is_default: data.get("is_default") === "on",
      latitude: addressDraft.latitude,
      longitude: addressDraft.longitude,
    };
    if (!payload.recipient_name || !payload.phone || !payload.address) {
      addressError = "Vui lòng nhập đầy đủ họ tên, số điện thoại và địa chỉ.";
      hienThiTrangThanhToan();
      return;
    }
    addressSaving = true;
    addressError = "";
    hienThiTrangThanhToan();
    try {
      const path = editingAddressId
        ? `/auth/addresses/${encodeURIComponent(editingAddressId)}`
        : "/auth/addresses";
      const result = await apiRequest(path, {
        method: editingAddressId ? "PUT" : "POST",
        headers: { Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify(payload),
      });
      addressSaving = false;
      addressFormOpen = false;
      editingAddressId = null;
      await taiDanhSachDiaChi();
      if (result.data?.id) selectedId = String(result.data.id);
      validationError = "";
      hienThiTrangThanhToan();
    } catch (error) {
      addressSaving = false;
      addressError = error.message || "Không thể lưu địa chỉ.";
      hienThiTrangThanhToan();
    }
  });
  root.addEventListener("click", async (event) => {
    // Chỉ sao chép mã đơn của lần đặt hàng này, giữ điện thoại ngoài liên kết tra cứu.
    if (event.target.closest("[data-copy-order-code]") && createdAsGuest && createdOrder) {
      const status = root.querySelector("[data-copy-order-status]");
      try {
        await navigator.clipboard.writeText(String(createdOrder.id));
        status.textContent = "Đã sao chép mã đơn hàng.";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(root.querySelector("[data-created-order-code]"));
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        // Trình duyệt có thể chặn Clipboard API ngoài ngữ cảnh bảo mật.
        status.textContent = selection && document.execCommand("copy")
          ? "Đã sao chép mã đơn hàng."
          : "Hãy sao chép mã đơn hàng đang được chọn.";
      }
      return;
    }
    const guestAddressAdd = event.target.closest("[data-address-add-guest]");
    if (guestAddressAdd) {
      moPopupDiaChi({ guest: true });
      return;
    }
    const addressAdd = event.target.closest("[data-address-add]");
    if (addressAdd) {
      addressDraft = {
        recipient_name: auth?.user?.full_name || guestRecipientName,
        phone: auth?.user?.phone || guestRecipientPhone,
        address: "",
        province: "",
        ward: "",
        note: "",
        is_default: addresses.length === 0,
        latitude: null,
        longitude: null,
      };
      moPopupDiaChi();
      return;
    }
    const addressEdit = event.target.closest("[data-address-edit]");
    if (addressEdit) {
      const target = addresses.find((address) => String(address.id) === addressEdit.dataset.addressEdit);
      if (!target) return;
      addressDraft = {
        recipient_name: target.recipient_name || "",
        phone: target.phone || "",
        address: target.address || "",
        province: target.province || target.province_name || "",
        ward: target.ward || target.ward_name || "",
        note: target.delivery_note || target.note || "",
        is_default: Boolean(target.is_default),
        latitude: target.latitude == null ? null : Number(target.latitude),
        longitude: target.longitude == null ? null : Number(target.longitude),
      };
      moPopupDiaChi({ editing: target });
      return;
    }
    const voucherListToggle = event.target.closest("[data-voucher-list-toggle]");
    if (voucherListToggle) {
      voucherListExpanded = !voucherListExpanded;
      voucherListToggle.setAttribute("aria-expanded", String(voucherListExpanded));
      const voucherList = root.querySelector("#checkout-voucher-list");
      if (voucherList) voucherList.hidden = !voucherListExpanded;
      return;
    }
    if (event.target.closest("[data-voucher-remove]")) {
      if (isValidatingVoucher || isSubmitting) return;
      voucherCode = "";
      voucherResult = null;
      voucherCartSignature = "";
      voucherMessage = "Đã gỡ mã giảm giá.";
      voucherError = false;
      hienThiTrangThanhToan();
      return;
    }
    if (event.target.closest("[data-retry-address-detail]")) {
      await taiDanhSachDiaChi();
      return;
    }
    if (event.target.closest("[data-voucher-validate]")) {
      const input = root.querySelector('[name="voucher-code"]');
      voucherCode = input?.value.trim() || "";
      await validateVoucherCode(voucherCode);
      return;
    }
    const chooseVoucher = event.target.closest("[data-voucher-choose]");
    if (chooseVoucher) {
      voucherCode = chooseVoucher.dataset.voucherChoose || "";
      await validateVoucherCode(voucherCode);
      return;
    }
    if (event.target.closest("[data-set-order]")) {
      if (isSubmitting) return;
      const currentAuth = readAuthSession();
      if ((auth?.user?.id ?? null) !== (currentAuth?.user?.id ?? null)) {
        auth = currentAuth;
        await loadCart();
        cart = readCart();
        updateCartTotal();
        selectedId = "";
        if (auth) await taiDanhSachDiaChi();
        else {
          addressState = "guest";
          addresses = [];
        }
        hienThiTrangThanhToan();
        return;
      }
      const currentCart = readCart();
      cart = currentCart;
      updateCartTotal();
      if (!currentCart.length) {
        cart = [];
        hienThiTrangThanhToan();
        return;
      }
      if (!Array.isArray(checkoutConfig?.shipping_regions) || !checkoutConfig.shipping_regions.some((region) => region.region_code === shippingRegionCode)) {
        validationError = "Vui lòng chọn khu vực giao hàng có phí đã được cấu hình.";
        hienThiTrangThanhToan();
        return;
      }
      if (voucherCode && (!voucherResult || voucherCartSignature !== currentCartSignature())) {
        validationError = "Vui lòng kiểm tra lại mã giảm giá trước khi đặt hàng.";
        hienThiTrangThanhToan();
        return;
      }
      if (
        auth &&
        (!selectedId ||
          !addresses.some((address) => String(address.id) === selectedId))
      ) {
        if (addressFormOpen) {
          root.querySelector("[data-address-form]")?.requestSubmit();
          validationError = "Đang lưu địa chỉ. Vui lòng xác nhận đặt hàng lần nữa.";
          hienThiTrangThanhToan();
          return;
        }
        validationError =
          addressState === "ready"
            ? "Vui lòng chọn địa chỉ nhận hàng trước khi tiếp tục."
            : "Vui lòng tải địa chỉ nhận hàng hoặc đăng nhập lại.";
        hienThiTrangThanhToan();
        return;
      }
      if (!auth) {
        const phone = guestRecipientPhone.trim();
        if (
          !guestRecipientName.trim() ||
          guestRecipientName.trim().length > 100
        ) {
          validationError = "Vui lòng nhập họ tên người nhận hợp lệ.";
          hienThiTrangThanhToan();
          return;
        }
        if (!/^[+\d][+\d\s().-]{5,19}$/.test(phone)) {
          validationError = "Vui lòng nhập số điện thoại hợp lệ.";
          hienThiTrangThanhToan();
          return;
        }
        if (
          !guestShippingAddress.trim() ||
          guestShippingAddress.trim().length > 2000
        ) {
          validationError = "Vui lòng nhập địa chỉ nhận hàng hợp lệ.";
          hienThiTrangThanhToan();
          return;
        }
      }
      validationError = "";
      requestError = "";

      const checkoutItems = createCheckoutItems(currentCart);
      if (checkoutItems.error) {
        validationError = checkoutItems.error;
        hienThiTrangThanhToan();
        return;
      }
      const items = checkoutItems.items;

      isSubmitting = true;
      hienThiTrangThanhToan();
      const authForOrder = auth;
      const orderPayload = authForOrder
        ? { address_id: Number(selectedId), shipping_region_code: shippingRegionCode, payment_method: paymentMethod, items, ...(voucherResult ? { voucher_code: voucherResult.code } : {}) }
        : {
            payment_method: paymentMethod,
            shipping_region_code: shippingRegionCode,
            guest: {
              recipient_name: guestRecipientName.trim(),
              recipient_phone: guestRecipientPhone.trim(),
              shipping_address: guestShippingAddress.trim(),
              province: addressDraft.province?.trim() || null,
              ward: addressDraft.ward?.trim() || null,
              delivery_note: addressDraft.note?.trim() || null,
              latitude: addressDraft.latitude,
              longitude: addressDraft.longitude,
            },
            items,
            ...(voucherResult ? { voucher_code: voucherResult.code } : {}),
          };
      const idempotencyKey = getOrderAttemptKey(orderPayload, authForOrder);
      try {
        const headers = {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        };
        if (authForOrder?.token)
          headers.Authorization = `Bearer ${authForOrder.token}`;
        // Gửi yêu cầu COD kèm Idempotency-Key để mạng retry không tạo đơn trùng.
        const response = await fetch(`${API_BASE_URL}/orders`, {
          method: "POST",
          headers,
          body: JSON.stringify(orderPayload),
          signal: AbortSignal.timeout(30000),
        });

        let result;
        try {
          result = await response.json();
        } catch {
          throw new Error("Phản hồi đặt hàng không hợp lệ.");
        }

        if (response.status === 401) {
          sessionStorage.removeItem(AUTH_KEY);
          window.dispatchEvent(
            new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
              detail: { user: null },
            }),
          );
          auth = null;
          addressState = "guest";
          addressError =
            "Phiên đăng nhập đã hết hạn. Giỏ hàng tài khoản được giữ riêng; hãy tải lại trang để tiếp tục với giỏ hàng khách.";
          cart = readCart();
          updateCartTotal();
        }
        if (!response.ok || result?.success !== true) {
          throw new Error(
            result?.message || `Không thể tạo đơn hàng (${response.status}).`,
          );
        }
        if (
          result.data?.id === undefined ||
          result.data?.id === null ||
          String(result.data.id).trim() === ""
        ) {
          throw new Error(
            "Chưa nhận được mã đơn hàng; giỏ hàng vẫn được giữ nguyên.",
          );
        }

        createdOrder = result.data;
        createdAsGuest = result.data.customer_type === "guest" || !authForOrder;
        removeOrderAttemptKey(idempotencyKey);
        clearCartAfterOrder(authForOrder);
        cart = [];
        updateCartTotal();
      } catch (error) {
        requestError =
          error.name === "TimeoutError"
            ? "Yêu cầu quá thời gian. Giỏ hàng vẫn được giữ; bạn có thể thử lại."
            : error instanceof TypeError
            ? "Không thể kết nối máy chủ. Giỏ hàng của bạn vẫn được giữ nguyên."
            : error.message ||
              "Đặt hàng thất bại. Giỏ hàng của bạn vẫn được giữ nguyên.";
      } finally {
        isSubmitting = false;
        hienThiTrangThanhToan();
      }
    }
  });

  try {
    const result = await apiRequest("/checkout/config", {
      signal: AbortSignal.timeout(12000),
    });
    if (result?.success !== true) throw new Error("Backend chưa xác nhận cấu hình thanh toán.");
    checkoutConfig = result.data ?? result;
    if (!Array.isArray(checkoutConfig?.payment_methods) || !checkoutConfig.payment_methods.includes("cod")) {
      throw new Error("Backend chưa bật phương thức COD.");
    }
    if (!Array.isArray(checkoutConfig.shipping_regions)) throw new Error("Không thể tải danh sách khu vực giao hàng.");
    if (checkoutConfig.shipping_regions.some((region) => !region || typeof region.region_code !== "string" || typeof region.region_name !== "string" || !Number.isFinite(Number(region.fee)) || Number(region.fee) < 0)) throw new Error("Thông tin phí giao hàng không hợp lệ.");
  } catch (error) {
    checkoutConfig = null;
    checkoutConfigError =
      error.name === "TimeoutError"
        ? "Không thể tải cấu hình thanh toán."
        : error instanceof TypeError
          ? "Không thể kết nối máy chủ để tải cấu hình thanh toán."
          : error.message || "Không thể tải cấu hình thanh toán.";
  }
  if (checkoutConfig?.voucher_available === true && cart.length) {
    try {
      const currentAuth = readAuthSession();
      const headers = currentAuth?.token ? { Authorization: `Bearer ${currentAuth.token}` } : {};
      const result = await apiRequest("/vouchers/available", {
        headers,
        signal: AbortSignal.timeout(12000),
      });
      availableVouchers = Array.isArray(result.data) ? result.data : [];
      availableVoucherMessage = availableVouchers.length ? "" : "Hiện không có mã giảm giá khả dụng cho tài khoản và giỏ hàng này.";
    } catch (error) {
      availableVouchers = [];
      availableVoucherMessage = error.message || "Không thể tải danh sách mã giảm giá; bạn vẫn có thể nhập mã để kiểm tra.";
    }
  }
  hienThiTrangThanhToan();
  if (cart.length) await taiDanhSachDiaChi();
  if (!auth && cart.length) {
    moPopupDiaChi({ guest: true });
  }
}
