// Kho OTP dùng chung cho mật khẩu, băm mã theo mục đích và đối chiếu an toàn.
const crypto = require("node:crypto");

const OTP_TTL_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
// Khóa HMAC tồn tại trong tiến trình, tách mã đã băm khỏi giá trị gửi qua thư.
const otpSecret = crypto.randomBytes(32);
const passwordOtpStore = new Map();

// Tạo HMAC có khóa riêng và gắn mục đích của OTP vào dữ liệu băm.
function hashOtp(key, otp) {
  return crypto.createHmac("sha256", otpSecret).update(key).update(":").update(otp).digest();
}

// Dùng chung kho và cơ chế tạo mã cho các luồng mật khẩu, tách khóa theo mục đích.
function issueOtp(key, now = Date.now(), previousHash) {
  let otp;
  let otpHash;
  do {
    otp = String(crypto.randomInt(1_000_000)).padStart(6, "0");
    otpHash = hashOtp(key, otp);
  } while (previousHash?.equals(otpHash));
  return { otp, challenge: { otpHash, expiresAt: now + OTP_TTL_MS, attempts: 0 } };
}

// So sánh HMAC bằng phép so sánh thời gian cố định.
function matchesOtp(key, challenge, otp) {
  return crypto.timingSafeEqual(challenge.otpHash, hashOtp(key, otp));
}

module.exports = { OTP_TTL_MS, MAX_ATTEMPTS, passwordOtpStore, issueOtp, matchesOtp };
