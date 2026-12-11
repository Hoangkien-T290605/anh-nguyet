// Tạo kết nối SMTP, chuẩn hóa lỗi và dựng thư OTP của Ánh Nguyệt.
const nodemailer = require("nodemailer");

// Tạo cấu hình gửi thư nếu môi trường đã cung cấp thông tin SMTP.
function taoBoGoiThu() {
  const smtpHost = process.env.SMTP_HOST?.trim();
  if (smtpHost) {
    const port = Number(process.env.SMTP_PORT || 587);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("SMTP_PORT không hợp lệ");
    }
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPassword = process.env.SMTP_PASSWORD;
    if (Boolean(smtpUser) !== Boolean(smtpPassword)) {
      throw new Error("SMTP_USER và SMTP_PASSWORD phải được cấu hình cùng nhau");
    }
    return nodemailer.createTransport({
      host: smtpHost,
      port,
      secure: process.env.SMTP_SECURE === "true",
      ...(smtpUser ? { auth: { user: smtpUser, pass: smtpPassword } } : {}),
    });
  }

  const email = process.env.GMAIL_USER;
  const appPassword = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, "");

  if (!email || !appPassword) {
    throw new Error(
      "Chưa cấu hình GMAIL_USER và GMAIL_APP_PASSWORD trong file .env",
    );
  }

  return nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: email,
      pass: appPassword,
    },
  });
}

// Chọn địa chỉ gửi từ cấu hình và gắn tên hiển thị Ánh Nguyệt.
function diaChiGuiThu() {
  const email = process.env.SMTP_FROM?.trim() || process.env.GMAIL_USER?.trim() || process.env.SMTP_USER?.trim();
  if (!email) throw new Error("Thiếu địa chỉ gửi thư SMTP");
  return `"Ánh Nguyệt" <${email}>`;
}

// Rút gọn lỗi thư thành mã để nhật ký không chứa nội dung thư hoặc thông tin xác thực.
function maLoiEmail(error) {
  return typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/i.test(error.code)
    ? error.code.toUpperCase()
    : "EMAIL_DELIVERY_FAILED";
}

// Giữ cùng nội dung cho trình đọc thư HTML và văn bản.
function guiMaKhoiPhucMatKhau(email, otp) {
  const expiry = "Mã có hiệu lực trong 5 phút và chỉ dùng một lần.";
  const ignore = "Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.";
  return taoBoGoiThu().sendMail({
    from: diaChiGuiThu(),
    to: email,
    subject: "Mã khôi phục mật khẩu | Ánh Nguyệt",
    text: `Ánh Nguyệt\n\nMã OTP đặt lại mật khẩu của bạn là: ${otp}\n${expiry}\n\n${ignore}`,
    html: `<!doctype html><html lang="vi"><body style="background:#f5effa;color:#30243b;font:16px Arial,sans-serif;padding:24px">
      <main style="max-width:520px;margin:auto;padding:24px;background:#fff;border-radius:12px">
        <p style="color:#7041a6;font-weight:bold">Ánh Nguyệt</p>
        <h1 style="font-size:24px">Khôi phục mật khẩu</h1>
        <p>Mã OTP đặt lại mật khẩu của bạn là:</p>
        <p style="color:#7041a6;font-size:30px;font-weight:bold;letter-spacing:0.15em">${otp}</p>
        <p>${expiry}</p><p>${ignore}</p>
      </main>
    </body></html>`,
  });
}

module.exports = { taoBoGoiThu, diaChiGuiThu, maLoiEmail, guiMaKhoiPhucMatKhau };
