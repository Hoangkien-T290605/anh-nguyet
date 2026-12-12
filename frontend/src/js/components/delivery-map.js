export const addressPlaceholder = "Số nhà, tên đường, phường/xã, tỉnh/thành phố...";

export function deliveryCoordinates(latitude, longitude) {
  const isNumber = (value) => typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "");
  if (!isNumber(latitude) || !isNumber(longitude)) return null;
  const lat = Number(latitude);
  const lng = Number(longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}

// Ghép phần địa chỉ lịch sử còn thiếu để hiển thị trên đơn đã lưu.
export function orderDeliveryAddress(order) {
  const parts = [String(order.shipping_address || "").trim()].filter(Boolean);
  for (const area of [order.shipping_ward_name, order.shipping_province_name]) {
    const name = area?.trim();
    if (name && !parts.some((part) => part.toLocaleLowerCase("vi").includes(name.toLocaleLowerCase("vi")))) {
      parts.push(name);
    }
  }
  return parts.join(", ");
}

export function renderDeliveryPicker() {
  return `<section class="checkout-address-map delivery-map">
    <div class="checkout-address-map-heading"><div><strong>Chọn vị trí giao hàng</strong><span>Nhấn vào bản đồ hoặc kéo ghim để xác định vị trí giao hàng chính xác, giúp người giao hàng dễ dàng tìm đến địa chỉ của bạn.</span></div></div>
    <div class="checkout-address-search">
      <input data-map-query aria-label="Địa điểm cần tìm trên bản đồ" maxlength="300" placeholder="Tìm địa điểm..." />
      <button type="button" data-map-search>Tìm</button>
    </div>
    <div class="checkout-address-map-canvas" data-delivery-map aria-label="Bản đồ chọn vị trí giao hàng"></div>
    <p class="checkout-address-map-error" data-map-tiles role="status" hidden>Không tải được ảnh bản đồ. Hãy kiểm tra kết nối mạng.</p>
    <p class="checkout-address-map-error" data-map-message role="status" hidden></p>
    <p class="checkout-address-coordinates" data-map-status role="status"></p>
    <button type="button" class="delivery-map-clear" data-map-clear hidden>Xóa vị trí</button>
  </section>`;
}

export function renderOrderDeliveryMap(order) {
  const coords = deliveryCoordinates(order.shipping_latitude, order.shipping_longitude);
  if (!coords) return '<p class="checkout-address-coordinates">Đơn hàng chưa có vị trí giao hàng.</p>';
  return `<details class="delivery-map" data-order-map="${coords.join(",")}">
    <summary>Xem vị trí giao hàng</summary>
    <div class="checkout-address-map-canvas" data-delivery-map aria-label="Vị trí giao hàng"></div>
    <p class="checkout-address-map-error" data-map-tiles role="status" hidden>Không tải được ảnh bản đồ. Hãy kiểm tra kết nối mạng.</p>
  </details>`;
}

function createDeliveryMap(section, coords) {
  const L = globalThis.L;
  const notice = section.querySelector("[data-map-tiles]");
  if (!L) {
    notice.textContent = "Bản đồ hiện không khả dụng.";
    notice.hidden = false;
    return null;
  }
  const map = L.map(section.querySelector("[data-delivery-map]"), { scrollWheelZoom: false })
    .setView(coords || [16.047079, 108.20623], coords ? 16 : 5);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).on("tileerror", () => { notice.hidden = false; })
    .on("loading", () => { notice.hidden = true; })
    .addTo(map);
  return map;
}

function deliveryMarker(map, coords, draggable) {
  const L = globalThis.L;
  // Đầu nhọn của SVG nằm đúng tại điểm neo (14, 36).
  const icon = L.divIcon({
    className: "delivery-map-pin",
    html: '<svg width="28" height="36" viewBox="0 0 28 36" aria-hidden="true"><path fill="#783bc0" d="M14 36C12 32 0 21 0 14a14 14 0 0 1 28 0c0 7-12 18-14 22Z"/><circle cx="14" cy="14" r="10" fill="none" stroke="white" stroke-width="2"/><circle cx="14" cy="14" r="4" fill="white"/></svg>',
    iconSize: [28, 36],
    iconAnchor: [14, 36],
  });
  return L.marker(coords, {
    icon, draggable, interactive: draggable, keyboard: draggable,
    title: "Vị trí giao hàng", alt: "Vị trí giao hàng",
  }).addTo(map);
}

export function mountDeliveryPicker(section, draft) {
  let coords = deliveryCoordinates(draft.latitude, draft.longitude);
  const map = createDeliveryMap(section, coords);
  const status = section.querySelector("[data-map-status]");
  const notice = section.querySelector("[data-map-message]");
  const clear = section.querySelector("[data-map-clear]");
  const search = section.querySelector("[data-map-search]");
  const query = section.querySelector("[data-map-query]");
  let marker;
  let request = 0;
  let queryRevision = 0;
  let active = true;
  const fetchController = new AbortController();
  const showMessage = (message = "") => {
    notice.textContent = message;
    notice.hidden = !message;
  };
  const updateStatus = () => {
    status.textContent = coords ? "Đã chọn vị trí giao hàng" : "Chưa chọn vị trí giao hàng (tùy chọn).";
    clear.hidden = !coords;
  };
  const drawMarker = () => {
    if (!map || !coords) return;
    if (marker) marker.setLatLng(coords);
    else {
      marker = deliveryMarker(map, coords, true);
      marker.on("dragstart", () => {
        request++;
        query.value = "";
        showMessage();
      });
      marker.on("dragend", () => selectPoint(marker.getLatLng().wrap()));
    }
  };
  // Chỉ phản hồi của ghim hiện tại được cập nhật ô tìm địa điểm.
  async function resolvePlaceAddress([lat, lng]) {
    const current = request;
    const revision = queryRevision;
    showMessage("Đang xác định địa chỉ...");
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`, {
        headers: { "Accept-Language": "vi" },
        signal: fetchController.signal,
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!active || current !== request) return;
      const address = typeof result?.display_name === "string" && result.display_name.trim();
      if (!address) throw new Error();
      if (revision === queryRevision) query.value = address;
      showMessage();
    } catch {
      if (active && current === request) showMessage("Không xác định được địa chỉ. Vị trí giao hàng vẫn được giữ.");
    }
  }
  // Tọa độ được lưu riêng, còn địa chỉ định vị chỉ hiển thị trong ô tìm kiếm.
  function selectPoint({ lat, lng }, { center = false, address = "" } = {}) {
    const point = deliveryCoordinates(lat, lng);
    if (!point) {
      showMessage("Tọa độ bản đồ không hợp lệ.");
      return;
    }
    request++;
    coords = point.map((value) => Number(value.toFixed(7)));
    [draft.latitude, draft.longitude] = coords;
    drawMarker();
    if (center && map) map.setView(coords, Math.max(map.getZoom(), 16));
    updateStatus();
    query.value = address;
    if (address) showMessage();
    else return resolvePlaceAddress(coords);
  }
  drawMarker();
  updateStatus();
  if (coords) resolvePlaceAddress(coords);
  clear.addEventListener("click", () => {
    request++;
    draft.latitude = draft.longitude = null;
    coords = null;
    marker?.remove();
    marker = null;
    query.value = "";
    updateStatus();
    showMessage();
  });
  map?.on("click", ({ latlng }) => selectPoint(latlng.wrap()));
  search.addEventListener("click", async () => {
    const term = query.value.trim();
    if (!term) return;
    const current = ++request;
    search.disabled = true;
    showMessage("Đang tìm địa điểm...");
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(term)}`, {
        headers: { "Accept-Language": "vi" },
        signal: fetchController.signal,
      });
      if (!response.ok) throw new Error();
      const [point] = await response.json();
      if (!active || current !== request) return;
      if (point) {
        const address = typeof point.display_name === "string" ? point.display_name.trim() : "";
        await selectPoint({ lat: point.lat, lng: point.lon }, { center: true, address });
      }
      else showMessage("Không tìm thấy địa điểm phù hợp.");
    } catch {
      if (active && current === request) showMessage("Không thể tìm địa điểm. Hãy kiểm tra kết nối rồi thử lại.");
    } finally {
      search.disabled = false;
    }
  });
  query.addEventListener("input", () => { queryRevision++; });
  query.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    search.click();
  });
  if (map) {
    const L = globalThis.L;
    const control = L.control({ position: "topright" });
    control.onAdd = () => {
      const wrapper = L.DomUtil.create("div", "leaflet-bar checkout-leaflet-location");
      const button = L.DomUtil.create("button", "checkout-leaflet-location-control", wrapper);
      button.type = "button";
      button.title = "Dùng vị trí hiện tại";
      button.setAttribute("aria-label", button.title);
      button.textContent = "⌖";
      L.DomEvent.disableClickPropagation(wrapper);
      button.addEventListener("click", () => {
        if (!navigator.geolocation || !globalThis.isSecureContext) {
          showMessage("Định vị GPS cần trình duyệt hỗ trợ và kết nối HTTPS hoặc localhost.");
          return;
        }
        const current = ++request;
        button.disabled = true;
        showMessage("Đang xác định vị trí hiện tại...");
        navigator.geolocation.getCurrentPosition(({ coords: position }) => {
          button.disabled = false;
          if (active && current === request) {
            selectPoint({ lat: position.latitude, lng: position.longitude }, { center: true });
          }
        }, (error) => {
          button.disabled = false;
          if (active && current === request) {
            showMessage(error.code === 1 ? "Bạn đã từ chối quyền định vị." : "Không lấy được vị trí hiện tại. Hãy thử lại.");
          }
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
      });
      return wrapper;
    };
    control.addTo(map);
  }
  requestAnimationFrame(() => { if (active) map?.invalidateSize(); });
  return () => {
    active = false;
    fetchController.abort();
    map?.remove();
  };
}

export function bindOrderDeliveryMaps(root) {
  const maps = new Map();
  root.addEventListener("toggle", (event) => {
    const section = event.target;
    if (!section.matches?.("[data-order-map]")) return;
    maps.get(section)?.remove();
    maps.delete(section);
    if (!section.open) return;
    const coords = deliveryCoordinates(...section.dataset.orderMap.split(","));
    if (!coords) return;
    const map = createDeliveryMap(section, coords);
    if (map) {
      deliveryMarker(map, coords, false);
      maps.set(section, map);
    }
  }, true);
  return () => {
    maps.forEach((map) => map.remove());
    maps.clear();
  };
}
