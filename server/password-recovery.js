// API quên mật khẩu quản lý hạn mức, OTP và quyền đặt lại dùng một lần.
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { createRateLimiter } = require("./auth-rate-limit");
const { passwordOtpStore, OTP_TTL_MS, MAX_ATTEMPTS, issueOtp, matchesOtp } = require("./password-otp");

// Hạn mức gửi lại và cửa sổ tính số yêu cầu được dùng chung cho các email.
const RESEND_MS = 60_000;
const WINDOW_MS = 15 * 60_000;
const base = "/api/auth/forgot-password";
const sentMessage = "Nếu email thuộc tài khoản đủ điều kiện, mã OTP sẽ được gửi đến hộp thư của bạn.";
const invalidOtp = "Mã OTP không hợp lệ, đã hết hạn hoặc đã được sử dụng. Vui lòng kiểm tra mã hoặc gửi lại.";
const invalidGrant = "Quyền đặt lại mật khẩu đã hết hạn hoặc không hợp lệ. Vui lòng yêu cầu mã mới.";

// Chuẩn hóa địa chỉ để tra cứu tài khoản và tính giới hạn theo email.
function emailFrom(req) {
  const value = req.body?.email;
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  return email.length <= 150 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

// Băm token đặt lại trước khi lưu hoặc đối chiếu.
function digest(token) {
  return crypto.createHash("sha256").update(token).digest();
}

// Đăng ký API cấp mã, xác thực OTP và đặt lại mật khẩu cho tài khoản đủ điều kiện.
function registerPasswordRecovery(app, { pool, isReady, sendOtp, reportError, now = () => Date.now() }) {
  let nextCleanup = 0;
  // Tạo hạn mức theo IP riêng cho từng thao tác khôi phục.
  const byIp = (maxRequests) => createRateLimiter({
    windowMs: WINDOW_MS, maxRequests, now,
    keyGenerator: (req) => req.ip || req.socket.remoteAddress,
  });
  const byEmail = createRateLimiter({ windowMs: WINDOW_MS, maxRequests: 3, now, keyGenerator: emailFrom });
  // Trả lỗi theo định dạng chung của API khôi phục.
  const reject = (res, status, message, code) => res.status(status).json({ success: false, message, code });
  // Kiểm tra schema trước khi xử lý và ngăn lưu phản hồi xác thực vào bộ đệm.
  function available(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (!isReady()) return reject(res, 503, "Tính năng khôi phục mật khẩu đang tạm thời gián đoạn.");
    return next();
  }

  // Kiểm tra email và hạn mức, rồi lên lịch gửi thư sau khi trả phản hồi chung.
  app.post(base + "/request-otp", available, byIp(12), (req, res, next) => {
    const email = emailFrom(req);
    if (!email) return reject(res, 400, "Vui lòng nhập địa chỉ email hợp lệ.");
    const key = "forgot-password:" + email;
    const time = now();
    // Dọn cả yêu cầu cho email không tồn tại để giới hạn bộ nhớ.
    if (time >= nextCleanup) {
      for (const [entryKey, entry] of passwordOtpStore) {
        if (entryKey.startsWith("forgot-password:") && time >= Math.max(entry.expiresAt, entry.grantExpiresAt || 0)) {
          passwordOtpStore.delete(entryKey);
        }
      }
      nextCleanup = time + RESEND_MS;
    }
    const previous = passwordOtpStore.get(key);
    if (previous && time < previous.resendAt) {
      return res.json({ success: true, message: sentMessage, retryAfter: Math.ceil((previous.resendAt - time) / 1000) });
    }
    return next();
  }, byEmail, (req, res) => {
    const email = emailFrom(req);
    const key = "forgot-password:" + email;
    const time = now();
    const { otp, challenge } = issueOtp(key, time, passwordOtpStore.get(key)?.otpHash);
    challenge.resendAt = time + RESEND_MS;
    passwordOtpStore.set(key, challenge);
    res.json({ success: true, message: sentMessage, retryAfter: RESEND_MS / 1000 });

    // Trả cùng phản hồi trước khi truy vấn tài khoản hoặc chờ máy chủ thư.
    setImmediate(async () => {
      try {
        const [rows] = await pool.execute(
          "SELECT id, email, password, session_version, is_active FROM users WHERE email = ? LIMIT 1", [email],
        );
        const account = rows[0];
        if (!account?.is_active || account.email.toLowerCase() !== email ||
            passwordOtpStore.get(key) !== challenge || now() >= challenge.expiresAt) return;
        challenge.account = account;
        await sendOtp(account.email, otp);
      } catch (error) {
        if (!challenge.grantHash) delete challenge.account;
        reportError(error);
      }
    });
  });

  // Chặn mã hết hạn hoặc đã dùng và cấp quyền đặt lại sau khi đối chiếu đúng OTP.
  app.post(base + "/verify-otp", available, byIp(30), (req, res) => {
    const key = "forgot-password:" + emailFrom(req);
    const otp = req.body?.otp;
    const challenge = passwordOtpStore.get(key);
    if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
      return reject(res, 400, "Vui lòng nhập mã OTP gồm 6 chữ số.");
    }
    if (!challenge || challenge.verified || now() >= challenge.expiresAt || challenge.attempts >= MAX_ATTEMPTS) {
      return reject(res, 400, invalidOtp);
    }
    if (!matchesOtp(key, challenge, otp) || !challenge.account) {
      challenge.attempts += 1;
      return reject(res, 400, invalidOtp);
    }
    const resetToken = crypto.randomBytes(32).toString("base64url");
    challenge.verified = true;
    challenge.grantHash = digest(resetToken);
    challenge.grantExpiresAt = now() + OTP_TTL_MS;
    return res.json({ success: true, resetToken });
  });

  // Đổi mật khẩu và thu hồi phiên qua một lần cập nhật có điều kiện.
  app.post(base + "/reset", available, byIp(20), async (req, res) => {
    const key = "forgot-password:" + emailFrom(req);
    const { resetToken, new_password, confirm_password } = req.body || {};
    const challenge = passwordOtpStore.get(key);
    if (typeof resetToken !== "string" || !/^[\w-]{43}$/.test(resetToken) ||
        !challenge?.grantHash || now() >= challenge.grantExpiresAt ||
        !crypto.timingSafeEqual(digest(resetToken), challenge.grantHash)) {
      return reject(res, 400, invalidGrant, "RESET_GRANT_INVALID");
    }
    if (typeof new_password !== "string" || new_password.length < 8 || bcrypt.truncates(new_password)) {
      return reject(res, 400, "Mật khẩu mới phải có ít nhất 8 ký tự và không vượt quá 72 byte.");
    }
    if (new_password !== confirm_password) {
      return reject(res, 400, "Mật khẩu xác nhận không khớp.");
    }
    try {
      const account = challenge.account;
      if (await bcrypt.compare(new_password, account.password)) {
        return reject(res, 400, "Mật khẩu mới phải khác mật khẩu hiện tại.");
      }
      const passwordHash = await bcrypt.hash(new_password, 12);
      if (passwordOtpStore.get(key) !== challenge || now() >= challenge.grantExpiresAt) {
        return reject(res, 400, invalidGrant, "RESET_GRANT_INVALID");
      }
      // UPDATE InnoDB thực hiện nguyên tử: thay mật khẩu, tiêu thụ quyền gắn với
      // phiên bản và bcrypt hash cũ, và thu hồi JWT đã phát hành.
      const [result] = await pool.execute(
        "UPDATE users SET password = ?, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP " +
        "WHERE id = ? AND BINARY email = BINARY ? AND BINARY password = BINARY ? AND session_version = ? AND is_active = 1",
        [passwordHash, account.id, account.email, account.password, account.session_version],
      );
      if (passwordOtpStore.get(key) === challenge) {
        delete challenge.grantHash;
        delete challenge.account;
      }
      if (result.affectedRows !== 1) return reject(res, 400, invalidGrant, "RESET_GRANT_INVALID");
      return res.json({ success: true, message: "Đặt lại mật khẩu thành công. Vui lòng đăng nhập lại." });
    } catch (error) {
      reportError(error);
      return reject(res, 503, "Hiện không thể đặt lại mật khẩu. Vui lòng thử lại.");
    }
  });
}

module.exports = { registerPasswordRecovery };
