// Quản lý phiên xác thực riêng từng tab và thông báo khi trạng thái thay đổi.
export const AUTH_STORAGE_KEY = "anh-nguyet-auth";

export function readAuthSession() {
  try {
    return JSON.parse(sessionStorage.getItem(AUTH_STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

export function writeAuthSession(session) {
  sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  window.dispatchEvent(
    new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
      detail: { user: session?.user || null },
    }),
  );
}

export function clearAuthSession() {
  sessionStorage.removeItem(AUTH_STORAGE_KEY);
  window.dispatchEvent(
    new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
      detail: { user: null },
    }),
  );
}
