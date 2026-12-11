// Dịch vụ gọi API dùng chung: chuẩn hóa origin, bearer token và các lỗi phản hồi.
import { clearAuthSession } from "./auth-session.js";

const currentLocation = globalThis.location;
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const defaultApiOrigin = currentLocation
  ? localHosts.has(currentLocation.hostname)
    ? `${currentLocation.protocol}//${currentLocation.hostname}:5000`
    : currentLocation.origin
  : "http://localhost:5000";
const API_ORIGIN = (
  globalThis.ANH_NGUYET_CONFIG?.apiBaseUrl || defaultApiOrigin
).replace(/\/+$/, "");

export const API_BASE_URL = `${API_ORIGIN}/api`;

// Chỉ xóa đúng phiên gửi request nếu Backend xác nhận token đó không còn hợp lệ.
function clearExpiredSession(options) {
  const authorization = options.headers?.Authorization;
  const token = /^Bearer\s+(.+)$/i.exec(authorization || "")?.[1];
  if (!token) return;

  try {
    const session = JSON.parse(sessionStorage.getItem("anh-nguyet-auth") || "null");
    if (session?.token !== token) return;
    clearAuthSession();
  } catch {
    // Trình duyệt có thể chặn sessionStorage; lỗi API vẫn được trả về cho trang gọi.
  }
}

// Chuyển đường dẫn ảnh đại diện thành URL tuyệt đối hợp lệ.
export function getAvatarUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";

  try {
    const source = value.trim();
    const url = /^https?:\/\//i.test(source)
      ? new URL(source)
      : new URL(source.replace(/^\/+/, ""), `${API_ORIGIN}/`);
    url.pathname = url.pathname.replace(/\/{2,}/g, "/");
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : "";
  } catch {
    return "";
  }
}

// Ảnh do Backend lưu cục bộ phải được tải từ cùng origin với API, không phải Live Server.
export function getApiAssetUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const source = value.trim();
    const url = /^https?:\/\//i.test(source)
      ? new URL(source)
      : new URL(source.replace(/^\/+/, ""), `${API_ORIGIN}/`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

// Gửi yêu cầu và xác minh kiểu phản hồi trước khi tải tệp.
export async function apiRequest(path, { responseType, ...options } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      signal:
        options.signal ??
        AbortSignal.timeout(options.body instanceof FormData ? 60000 : 12000),
      headers: {
        ...(options.body != null && !(options.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...options.headers,
      },
    });
  } catch (cause) {
    const error = new Error(
      cause?.name === "TimeoutError" || cause?.name === "AbortError"
        ? "Kết nối chậm hơn dự kiến. Vui lòng thử lại."
        : "Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối và thử lại.",
    );
    error.name = cause?.name || "NetworkError";
    throw error;
  }

  if (responseType && response.ok) {
    if (response.headers.get("Content-Type")?.split(";")[0] === responseType) return response;
    throw new Error("Máy chủ trả về dữ liệu không đúng định dạng tệp.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    if (response.status === 401) clearExpiredSession(options);
    const error = new Error(
      response.ok
        ? "Dữ liệu trả về không hợp lệ."
        : "Dữ liệu phản hồi không hợp lệ.",
    );
    error.status = response.status;
    if (response.status === 429) error.retryAfter = Number(response.headers.get("Retry-After"));
    throw error;
  }

  if (!response.ok || result?.success === false) {
    if (response.status === 401) clearExpiredSession(options);
    const error = new Error(result?.message || "Yêu cầu không thể hoàn tất.");
    error.status = response.status;
    error.code = result?.code;
    if (response.status === 429) error.retryAfter = Number(response.headers.get("Retry-After"));
    throw error;
  }

  return result;
}

const accountRequests = new Map();

// Đầu trang và hồ sơ dùng chung yêu cầu đang chạy, tách theo token của tab.
export function getCurrentAccount(token) {
  if (!accountRequests.has(token)) {
    const request = apiRequest("/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    }).finally(() => accountRequests.delete(token));
    accountRequests.set(token, request);
  }
  return accountRequests.get(token);
}

// Chuẩn hóa đường dẫn ảnh sản phẩm theo cấu trúc tài nguyên hiện tại.
export function getProductImageUrl(image) {
  if (!image) return "";
  if (/^https?:\/\//i.test(image)) return image;
  if (image.startsWith("index.html")) return image;
  if (image.startsWith("/uploads/")) return getApiAssetUrl(image);
  if (image.startsWith("uploads/")) return getApiAssetUrl(`/${image}`);
  const normalized = image.replace(/^\/+/, "");
  if (normalized.startsWith("images/products/")) {
    return normalized.split("/").map((part) => encodeURIComponent(part)).join("/");
  }
  return `images/products/${encodeURIComponent(image)}`;
}
