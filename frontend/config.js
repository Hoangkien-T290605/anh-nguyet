// Backend dùng cùng origin khi triển khai; môi trường local chạy API ở cổng 5000.
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const localApiOrigin = `${window.location.protocol}//${window.location.hostname}:5000`;
const defaultApiOrigin = localHosts.has(window.location.hostname)
  ? localApiOrigin
  : window.location.origin;

window.ANH_NGUYET_CONFIG = {
  ...window.ANH_NGUYET_CONFIG,
  apiBaseUrl: window.ANH_NGUYET_CONFIG?.apiBaseUrl || defaultApiOrigin,
};