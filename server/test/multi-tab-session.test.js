// Kiểm tra phiên xác thực riêng từng tab và bảo vệ quyền sở hữu dữ liệu.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

test("tab sessions remain isolated and logout does not clear another tab", async () => {
  const stores = [];
  const makeStorage = () => {
    const values = new Map();
    stores.push(values);
    return {
      getItem(key) {
        return values.has(key) ? values.get(key) : null;
      },
      setItem(key, value) {
        values.set(key, String(value));
      },
      removeItem(key) {
        values.delete(key);
      },
    };
  };

  global.CustomEvent = class CustomEvent {
    constructor(type, options) {
      this.type = type;
      this.detail = options?.detail;
    }
  };
  global.window = { dispatchEvent() {} };

  const moduleUrl = pathToFileURL(
    path.resolve(__dirname, "../../frontend/src/js/services/auth-session.js"),
  ).href;
  const auth = await import(moduleUrl);

  global.sessionStorage = makeStorage();
  auth.writeAuthSession({ token: "customer-a", user: { id: 1, role: "customer" } });

  global.sessionStorage = makeStorage();
  auth.writeAuthSession({ token: "customer-b", user: { id: 2, role: "customer" } });
  assert.equal(JSON.parse(stores[1].get("anh-nguyet-auth")).token, "customer-b");

  auth.clearAuthSession();
  assert.equal(stores[1].has("anh-nguyet-auth"), false);
  assert.equal(JSON.parse(stores[0].get("anh-nguyet-auth")).token, "customer-a");
});

test("auth and order source preserve tab isolation and account ownership checks", () => {
  const frontendRoot = path.resolve(__dirname, "../../frontend/src/js");
  const serverSource = fs.readFileSync(
    path.resolve(__dirname, "../server.js"),
    "utf8",
  );
  const files = [
    "services/api.js",
    "pages/auth.js",
    "pages/account.js",
    "pages/admin-orders.js",
    "admin/main.js",
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(frontendRoot, file), "utf8");
    assert.doesNotMatch(source, /localStorage[^\\n]*anh-nguyet-auth|localStorage[^\\n]*AUTH_KEY|localStorage[^\\n]*AUTH_STORAGE_KEY/i);
  }
  assert.match(serverSource, /WHERE id = \? AND customer_id = \?/);
  assert.match(serverSource, /SELECT COUNT\(\*\) AS total FROM orders WHERE customer_id = \?/);
  assert.match(serverSource, /app\.get\(\s*"\/api\/admin\/orders",\s*xacThucToken,\s*yeuCauQuyenNhanVien,/);
  assert.match(serverSource, /SELECT COUNT\(\*\) AS total FROM orders o\$\{staffCheckCondition \? checkJoin : ""\}\$\{where\}/);
});

test("checkout exposes address form, map and has no prohibited guidance", () => {
  const checkoutSource = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/src/js/pages/checkout.js"),
    "utf8",
  );
  const checkoutHtml = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/checkout.html"),
    "utf8",
  );
  const checkoutCss = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/site.css"),
    "utf8",
  );
  assert.match(checkoutSource, /hienThiBieuMauDiaChi/);
  const mapSource = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/src/js/components/delivery-map.js"),
    "utf8",
  );
  assert.match(checkoutSource, /mountDeliveryPicker/);
  assert.match(mapSource, /nominatim\.openstreetmap\.org/);
  assert.match(checkoutSource, /data-address-form/);
  assert.match(checkoutSource, /moPopupDiaChi/);
  assert.match(checkoutSource, /checkout-address-dialog-open/);
  assert.match(checkoutHtml, /vendor\/leaflet\/leaflet\.js/);
  assert.match(checkoutHtml, /<dialog class="checkout-address-dialog"/);
  assert.match(checkoutCss, /\.checkout-address-dialog\s*\{/);
  assert.match(checkoutCss, /inset:\s*50%/);
  assert.match(checkoutSource, /moPopupDiaChi\(\{ guest: true \}\)/);
  assert.match(mapSource, /navigator\.geolocation/);
  assert.match(mapSource, /L\.control\(/);
  assert.match(checkoutSource, /data-address-dialog-close/);
  assert.match(checkoutSource, /data-address-cancel/);
  assert.doesNotMatch(checkoutSource, /<button type="button" data-address-gps/);
  assert.doesNotMatch(checkoutSource, /Giá của một Variant đã thay đổi\. Hãy xem/);

  const cartSource = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/src/js/pages/cart.js"),
    "utf8",
  );
  const cartHtml = fs.readFileSync(
    path.resolve(__dirname, "../../frontend/cart.html"),
    "utf8",
  );
  assert.doesNotMatch(cartSource, /Giá của một Variant đã thay đổi\. Hãy xem và xác nhận giá mới/);
  assert.match(cartSource, /cart-price-change/);
  assert.doesNotMatch(cartHtml, /id="checkout-button"[^>]*disabled/);
  assert.doesNotMatch(checkoutSource + checkoutHtml + cartHtml, /Phí vận chuyển và xác nhận|Cửa hàng chưa cấu hình phí vận chuyển chính thức|Backend kiểm tra tồn kho/);
});
