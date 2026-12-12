const assert = require("node:assert/strict");
const { test } = require("node:test");
const { kiemTraToaDo } = require("../delivery-coordinates");

const component = import("../../frontend/src/js/components/delivery-map.js");

test("delivery coordinates reject incomplete or invalid pairs and preserve zero", async () => {
  const { deliveryCoordinates, renderOrderDeliveryMap } = await component;
  for (const [latitude, longitude] of [[null, 0], [0, undefined], [false, 0], [[], 0], [" ", 0], [91, 0], [0, -181], [Infinity, 0]]) {
    assert.ok(kiemTraToaDo({ latitude, longitude }));
    assert.equal(deliveryCoordinates(latitude, longitude), null);
    assert.match(renderOrderDeliveryMap({ shipping_latitude: latitude, shipping_longitude: longitude }), /chưa có vị trí/);
  }
  assert.equal(kiemTraToaDo({}), null);
  assert.equal(kiemTraToaDo({ latitude: null, longitude: null }), null);
  assert.equal(kiemTraToaDo({ latitude: "0", longitude: "-180" }), null);
  assert.deepEqual(deliveryCoordinates("0", "-180"), [0, -180]);
  assert.match(renderOrderDeliveryMap({ shipping_latitude: "0", shipping_longitude: "-180" }), /data-order-map="0,-180"/);
});

test("historical order displays the full address without repeating its ward or province", async () => {
  const { orderDeliveryAddress } = await component;
  const historical = {
    shipping_address: "12 Lê Lợi",
    shipping_ward_name: "Phường Hải Châu",
    shipping_province_name: "Đà Nẵng",
  };
  const full = "12 Lê Lợi, Phường Hải Châu, Đà Nẵng";
  assert.equal(orderDeliveryAddress(historical), full);
  assert.equal(orderDeliveryAddress({ ...historical, shipping_address: full }), full);
  assert.equal(historical.shipping_address, "12 Lê Lợi");
});

test("picker shows the latest geocoded address separately from the delivery address", async (t) => {
  const { bindOrderDeliveryMaps, mountDeliveryPicker } = await component;
  const nodes = new Map();
  const node = (name) => {
    if (!nodes.has(name)) {
      nodes.set(name, {
        events: {},
        addEventListener(type, handler) { this.events[type] = handler; },
        setAttribute() {},
      });
    }
    return nodes.get(name);
  };
  const map = {
    events: {},
    setView() { return this; },
    getZoom() { return 15; },
    on(type, callback) { this.events[type] = callback; },
    invalidateSize() {},
    remove() {},
  };
  const markers = [];
  const wrapPoint = (lat, lng) => ({ lat, lng, wrap() { return this; } });
  const pendingReverse = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const endpoint = new URL(url);
    if (endpoint.pathname === "/reverse") {
      return new Promise((resolve) => pendingReverse.push(resolve));
    }
    if (endpoint.searchParams.get("q") === "Lỗi kết nối") return { ok: false };
    return { ok: true, json: async () => [{ lat: "15.1", lon: "108.4", display_name: "Địa chỉ tìm được" }] };
  });
  const finishReverse = async (address, index = 0) => {
    pendingReverse.splice(index, 1)[0]({
      ok: true, json: async () => ({ display_name: address }),
    });
    await new Promise(setImmediate);
  };
  const globals = {
    requestAnimationFrame: (callback) => callback(),
    isSecureContext: true,
    navigator: { geolocation: { getCurrentPosition(success, error) { error({ code: 1 }); } } },
    L: {
      map: () => map,
      tileLayer: () => ({ on(type, callback) { node("tiles").events[type] = callback; return this; }, addTo() {} }),
      divIcon: (options) => options,
      marker(point, options) {
        const marker = {
          point, options, addTo() { return this; },
          events: {},
          on(type, handler) { this.events[type] = handler; },
          getLatLng() { return wrapPoint(...this.point); },
          setLatLng(coords) { this.point = coords; },
          remove() {},
        };
        markers.push(marker);
        return marker;
      },
      control: () => ({ addTo() { this.onAdd(); } }),
      DomUtil: { create: (_tag, name) => node(name) },
      DomEvent: { disableClickPropagation() {} },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  const text = { recipient_name: "Người nhận", phone: "0901234567", address: "Địa chỉ tự nhập", delivery_note: "Gọi trước" };
  const draft = { ...text, latitude: null, longitude: null };
  const query = node("[data-map-query]");
  const notice = node("[data-map-message]");
  const dispose = mountDeliveryPicker({ querySelector: node }, draft);
  assert.deepEqual(draft, { ...text, latitude: null, longitude: null });
  assert.equal(markers.length, 0);
  map.events.click({ latlng: wrapPoint(16.1, 108.2) });
  assert.deepEqual(draft, { ...text, latitude: 16.1, longitude: 108.2 });
  assert.equal(notice.textContent, "Đang xác định địa chỉ...");
  draft.address = text.address = "Địa chỉ vừa sửa";
  assert.deepEqual(markers[0].point, [16.1, 108.2]);
  markers[0].point = [16.2, 108.3];
  markers[0].events.dragstart();
  assert.equal(pendingReverse.length, 1);
  markers[0].events.dragend();
  assert.deepEqual(draft, { ...text, latitude: 16.2, longitude: 108.3 });
  await finishReverse("Địa chỉ sau khi kéo", 1);
  await finishReverse("Kết quả cũ");
  assert.equal(query.value, "Địa chỉ sau khi kéo");
  query.value = "Đà Nẵng";
  await node("[data-map-search]").events.click();
  assert.deepEqual(draft, { ...text, latitude: 15.1, longitude: 108.4 });
  assert.equal(query.value, "Địa chỉ tìm được");
  node("checkout-leaflet-location-control").events.click();
  assert.match(node("[data-map-message]").textContent, /từ chối/);
  assert.deepEqual(draft, { ...text, latitude: 15.1, longitude: 108.4 });
  globals.navigator.geolocation.getCurrentPosition = (success) => success({ coords: { latitude: 16, longitude: 108 } });
  node("checkout-leaflet-location-control").events.click();
  assert.deepEqual(draft, { ...text, latitude: 16, longitude: 108 });
  await finishReverse("Địa chỉ GPS");
  assert.equal(query.value, "Địa chỉ GPS");
  map.events.click({ latlng: wrapPoint(16, 108) });
  query.value = "Đang nhập địa điểm mới";
  query.events.input();
  await finishReverse("Kết quả khi đang nhập");
  assert.equal(query.value, "Đang nhập địa điểm mới");
  query.value = "Lỗi kết nối";
  await node("[data-map-search]").events.click();
  assert.match(notice.textContent, /Không thể tìm địa điểm/);
  assert.equal(markers.length, 1);
  assert.match(markers[0].options.icon.html, /<svg/);
  assert.deepEqual(markers[0].options.icon.iconAnchor, [14, 36]);
  assert.equal(node("[data-map-status]").textContent, "Đã chọn vị trí giao hàng");
  map.events.click({ latlng: wrapPoint(16, 108) });
  await finishReverse("");
  assert.match(notice.textContent, /Không xác định được địa chỉ/);
  node("tiles").events.tileerror();
  assert.equal(node("[data-map-tiles]").hidden, false);
  assert.deepEqual(draft, { ...text, latitude: 16, longitude: 108 });
  map.events.click({ latlng: wrapPoint(16, 108) });
  dispose();
  await finishReverse("Kết quả sau khi đóng");
  assert.equal(query.value, "");
  const disposeReopened = mountDeliveryPicker({ querySelector: node }, draft);
  assert.deepEqual(markers[1].point, [16, 108]);
  assert.deepEqual(draft, { ...text, latitude: 16, longitude: 108 });
  await finishReverse("Địa chỉ đã lưu");
  assert.equal(query.value, "Địa chỉ đã lưu");
  map.events.click({ latlng: wrapPoint(16, 108) });
  node("[data-map-clear]").events.click();
  await finishReverse("Kết quả sau khi xóa");
  assert.equal(query.value, "");
  assert.deepEqual(draft, { ...text, latitude: null, longitude: null });
  disposeReopened();

  const orderSection = {
    matches: () => true,
    querySelector: node,
    dataset: { orderMap: "16,108" },
    open: true,
  };
  const disposeOrderMaps = bindOrderDeliveryMaps(node("orders"));
  node("orders").events.toggle({ target: orderSection });
  assert.deepEqual(markers[2].point, [16, 108]);
  assert.equal(markers[2].options.draggable, false);
  assert.equal(markers[2].options.interactive, false);
  disposeOrderMaps();
});
