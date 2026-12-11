// Quản lý phiên xác thực riêng từng tab và thông báo khi trạng thái thay đổi.
export const AUTH_STORAGE_KEY = "anh-nguyet-auth";

// Đọc thông tin phiên của tab để xác định tài khoản hoặc token gửi đến API.
export function readAuthSession() {
  try {
    return JSON.parse(sessionStorage.getItem(AUTH_STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

// Lưu phiên vào vùng lưu trữ của tab và thông báo cho giao diện.
export function writeAuthSession(session) {
  sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  window.dispatchEvent(
    new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
      detail: { user: session?.user || null },
    }),
  );
}

// Xóa phiên trong tab hiện tại để các tab khác vẫn giữ phiên riêng.
export function clearAuthSession() {
  sessionStorage.removeItem(AUTH_STORAGE_KEY);
  window.dispatchEvent(
    new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
      detail: { user: null },
    }),
  );
}
