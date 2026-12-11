// Giao diện ba bước khôi phục mật khẩu, gồm đếm ngược gửi lại OTP và quay về cổng đăng nhập.
import { apiRequest } from "../services/api.js";

// Điều phối ba bước khôi phục và đưa người dùng về đúng cổng đăng nhập.
export function mountPasswordRecovery() {
  const forms = [...document.querySelectorAll("[data-recovery-step]")];
  const [emailForm, otpForm, passwordForm] = forms;
  const stepLabel = document.getElementById("recovery-step");
  const notice = document.getElementById("recovery-notice");
  const error = document.getElementById("recovery-error");
  const success = document.getElementById("recovery-success");
  const resend = document.getElementById("resend-recovery-otp");
  const changeEmail = document.getElementById("change-recovery-email");
  const back = document.getElementById("recovery-back");
  const from = new URLSearchParams(location.search).get("from");
  back.href = from === "admin" ? "admin-login.html" : from === "employee" ? "employee-login.html" : "login.html";
  let email = "";
  // Giữ quyền đặt lại trong bộ nhớ của trang; tải lại trang sẽ bắt đầu lại.
  let resetToken = "";
  let resendAt = 0;
  let timer;
  let busy = false;

  // Đặt nội dung và trạng thái hiển thị của thông báo khôi phục.
  function message(element, content = "") {
    element.textContent = content;
    element.hidden = !content;
  }

  // Chuyển biểu mẫu, cập nhật nhãn bước và đưa tiêu điểm vào ô cần nhập.
  function showStep(step) {
    message(error);
    stepLabel.textContent = `Bước ${step} / 3`;
    forms.forEach((form, index) => { form.hidden = index + 1 !== step; });
    forms[step - 1].querySelector("input").focus();
  }

  // Tính thời gian chờ từ mốc hết hạn để bộ đếm đúng cả khi tab chạy nền.
  function updateResend() {
    const seconds = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
    resend.textContent = seconds ? `Gửi lại mã (${seconds}s)` : "Gửi lại mã";
    resend.disabled = busy || seconds > 0;
    if (!seconds) clearInterval(timer);
  }

  // Khóa nút trong lúc gửi và khôi phục thao tác sau khi nhận phản hồi.
  async function submit(action) {
    if (busy) return;
    busy = true;
    message(error);
    const buttons = [...document.querySelectorAll(".auth-recovery button")];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await action();
    } catch (failure) {
      if (failure.code === "RESET_GRANT_INVALID") {
        resetToken = "";
        passwordForm.reset();
        otpForm.reset();
        showStep(2);
        message(notice);
      }
      message(error, failure.message);
    } finally {
      busy = false;
      buttons.forEach((button) => { button.disabled = false; });
      updateResend();
      document.querySelector(".auth-recovery form:not([hidden]) input")?.focus();
    }
  }

  // Gửi JSON đến API khôi phục, không gắn token phiên đăng nhập.
  const post = (path, body) => apiRequest(`/auth/forgot-password/${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

  // Yêu cầu cấp mã và đồng bộ bộ đếm với thời gian chờ Backend trả về.
  const requestOtp = () => submit(async () => {
    const result = await post("request-otp", { email });
    resendAt = Date.now() + result.retryAfter * 1000;
    clearInterval(timer);
    timer = setInterval(updateResend, 250);
    updateResend();
    otpForm.reset();
    showStep(2);
    message(notice, result.message);
  });

  // Bước nhập email chỉ chuyển tiếp sau khi API nhận yêu cầu gửi mã.
  emailForm.addEventListener("submit", (event) => {
    event.preventDefault();
    email = emailForm.elements.email.value.trim().toLowerCase();
    void requestOtp();
  });
  resend.addEventListener("click", requestOtp);
  changeEmail.addEventListener("click", () => {
    message(notice);
    showStep(1);
  });

  // Bước OTP đổi trạng thái giao diện khi Backend cấp quyền đặt lại.
  otpForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit(async () => {
      const result = await post("verify-otp", { email, otp: otpForm.elements.otp.value });
      resetToken = result.resetToken;
      otpForm.reset();
      message(notice);
      showStep(3);
    });
  });

  // Kiểm tra hai ô mật khẩu trước khi dùng quyền đặt lại và chuyển trang.
  passwordForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(passwordForm));
    if (new TextEncoder().encode(fields.new_password).length > 72) {
      message(error, "Mật khẩu mới không được vượt quá 72 byte.");
      return;
    }
    if (fields.new_password !== fields.confirm_password) {
      message(error, "Mật khẩu xác nhận không khớp.");
      passwordForm.elements.confirm_password.focus();
      return;
    }
    void submit(async () => {
      const result = await post("reset", { ...fields, email, resetToken });
      resetToken = "";
      passwordForm.reset();
      passwordForm.hidden = true;
      stepLabel.hidden = true;
      message(success, result.message);
      back.href += "?passwordReset=1";
      window.setTimeout(() => location.replace(back.href), 800);
    });
  });

  document.querySelectorAll("[data-recovery-toggle]").forEach((button) => {
    const field = document.getElementById(button.getAttribute("aria-controls"));
    const label = button.getAttribute("aria-label").slice(5);
    button.addEventListener("click", () => {
      const show = field.type === "password";
      field.type = show ? "text" : "password";
      button.textContent = show ? "Ẩn" : "Hiện";
      button.setAttribute("aria-label", `${button.textContent} ${label}`);
      button.setAttribute("aria-pressed", String(show));
    });
  });
}
