// Kiểm tra origin và tạo liên kết chấp nhận lời mời nhân viên.
function resolveFrontendBaseUrl(configured, production = process.env.NODE_ENV === "production") {
  if (typeof configured !== "string" || !configured.trim()) {
    throw new Error(
      "FRONTEND_BASE_URL chưa được cấu hình. Hãy đặt origin Frontend công khai trong server/.env, ví dụ https://shop.example (không có đường dẫn), rồi khởi động lại Backend.",
    );
  }

  let base;
  try {
    base = new URL(configured.trim());
  } catch {
    throw new Error("FRONTEND_BASE_URL không hợp lệ; cần là một origin Frontend tuyệt đối.");
  }

  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    (production && base.protocol !== "https:" && !localHost)
  ) {
    throw new Error(
      "FRONTEND_BASE_URL phải là origin Frontend HTTP(S) không có đường dẫn hoặc thông tin đăng nhập; môi trường production phải dùng HTTPS.",
    );
  }
  return base.origin;
}

// Tạo đường dẫn chấp nhận lời mời gắn với token được cấp.
function createEmployeeInviteUrl(token, configured, production) {
  const baseUrl = resolveFrontendBaseUrl(configured, production);
  const inviteUrl = new URL("/employee-invite.html", baseUrl);
  inviteUrl.searchParams.set("token", token);
  return inviteUrl.toString();
}

module.exports = { createEmployeeInviteUrl, resolveFrontendBaseUrl };
// Kiểm tra nguồn Frontend và tạo liên kết mời nhân viên.
