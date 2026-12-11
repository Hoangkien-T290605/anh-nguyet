// Kiểm thử cách frontend xác định origin API khi triển khai và chạy cục bộ.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const path = require("node:path");

const configSource = fs.readFileSync(
  path.join(__dirname, "..", "..", "frontend", "config.js"),
  "utf8",
);

// Chạy cấu hình Frontend với URL và cấu hình có sẵn do ca kiểm thử cung cấp.
function resolveApiOrigin(pageUrl, existingConfig) {
  const window = {
    location: new URL(pageUrl),
    ...(existingConfig ? { ANH_NGUYET_CONFIG: existingConfig } : {}),
  };
  vm.runInNewContext(configSource, { window });
  return window.ANH_NGUYET_CONFIG.apiBaseUrl;
}

test("frontend defaults local development to the backend port", () => {
  assert.equal(resolveApiOrigin("http://127.0.0.1:5500/index.html"), "http://127.0.0.1:5000");
  assert.equal(resolveApiOrigin("http://localhost:5500/index.html"), "http://localhost:5000");
});

test("frontend defaults deployed pages to the same origin", () => {
  assert.equal(resolveApiOrigin("https://shop.example/products.html"), "https://shop.example");
});

test("explicit frontend API configuration is preserved", () => {
  assert.equal(
    resolveApiOrigin("https://shop.example/", { apiBaseUrl: "https://api.example" }),
    "https://api.example",
  );
});
// Kiểm thử địa chỉ API mặc định và cấu hình Frontend tùy chỉnh.
