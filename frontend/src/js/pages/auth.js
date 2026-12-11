// Trang đăng nhập và đăng ký: kiểm tra biểu mẫu, gửi thông tin xác thực và lưu phiên JWT.
import { apiRequest } from "../services/api.js";

const LOGO_PATH = "./assets/logo-anh-nguyet.png";
const AUTH_STORAGE_KEY = "anh-nguyet-auth";

// Hiển thị hoặc ẩn thông báo lỗi của biểu mẫu.
function showError(element, content) {
  element.textContent = content;
  element.hidden = !content;
}

// Gắn luồng gửi biểu mẫu theo chế độ đăng nhập hoặc đăng ký.
export function mountAuth(mode) {
  const laDangKy = mode === "register";
  const bieuMau = document.getElementById("auth-form");
  const thongBaoLoi = document.getElementById("auth-error");
  const thongBaoThanhCong = document.getElementById("auth-success");
  const nutGui = document.getElementById("auth-send");
  const anhLogo = document.querySelector("[data-auth-logo]");
  const oMatKhau = bieuMau.elements.password;
  const oXacNhanMatKhau = laDangKy
    ? bieuMau.elements["confirm-password"]
    : null;
  let dangGui = false;

  anhLogo.src = LOGO_PATH;

  if (!laDangKy && new URLSearchParams(window.location.search).get("passwordReset") === "1") {
    thongBaoThanhCong.textContent = "Đặt lại mật khẩu thành công. Vui lòng đăng nhập.";
    thongBaoThanhCong.hidden = false;
  }

  if (
    !laDangKy &&
    new URLSearchParams(window.location.search).get("registered") === "1"
  ) {
    thongBaoThanhCong.textContent = "Đăng ký thành công. Vui lòng đăng nhập.";
    thongBaoThanhCong.hidden = false;
  }
  if (
    !laDangKy &&
    new URLSearchParams(window.location.search).get("session") === "expired"
  ) {
    showError(
      thongBaoLoi,
      "Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.",
    );
  }

  bieuMau.addEventListener("input", () => showError(thongBaoLoi, ""));

  document
    .querySelector("[data-password-toggle]")
    .addEventListener("click", (suKien) => {
      const nutAnHien = suKien.currentTarget;
      const dangHienMatKhau = oMatKhau.type === "password";
      oMatKhau.type = dangHienMatKhau ? "text" : "password";
      if (oXacNhanMatKhau) {
        oXacNhanMatKhau.type = dangHienMatKhau ? "text" : "password";
      }
      nutAnHien.textContent = dangHienMatKhau ? "Ẩn" : "Hiện";
      nutAnHien.setAttribute(
        "aria-label",
        dangHienMatKhau ? "Ẩn mật khẩu" : "Hiện mật khẩu",
      );
      nutAnHien.setAttribute("aria-pressed", String(dangHienMatKhau));
    });

  // Kiểm tra dữ liệu ở trình duyệt trước khi gửi đến API phù hợp.
  bieuMau.addEventListener("submit", async (suKien) => {
    suKien.preventDefault();
    if (dangGui) return;
    showError(thongBaoLoi, "");

    const duLieuBieuMau = Object.fromEntries(
      new FormData(bieuMau).entries(),
    );
    const hoTen = String(duLieuBieuMau.full_name || "").trim();
    const email = String(duLieuBieuMau.email || "").trim();

    if (!email || !bieuMau.elements.email.validity.valid) {
      showError(thongBaoLoi, "Vui lòng nhập địa chỉ email hợp lệ.");
      bieuMau.elements.email.focus();
      return;
    }
    if (laDangKy && (!hoTen || hoTen.length > 100)) {
      showError(thongBaoLoi, "Vui lòng nhập họ tên không quá 100 ký tự.");
      bieuMau.elements.full_name.focus();
      return;
    }
    if (laDangKy && String(duLieuBieuMau.phone || "").length > 20) {
      showError(thongBaoLoi, "Số điện thoại không được vượt quá 20 ký tự.");
      bieuMau.elements.phone.focus();
      return;
    }
    if (oMatKhau.value.length < 6) {
      showError(thongBaoLoi, "Mật khẩu phải có ít nhất 6 ký tự.");
      oMatKhau.focus();
      return;
    }
    if (oMatKhau.value.length > 72) {
      showError(thongBaoLoi, "Mật khẩu không được vượt quá 72 ký tự.");
      oMatKhau.focus();
      return;
    }
    if (laDangKy && oMatKhau.value !== oXacNhanMatKhau.value) {
      showError(thongBaoLoi, "Mật khẩu xác nhận không khớp.");
      oXacNhanMatKhau.focus();
      return;
    }

    // Khóa JSON gửi Backend được giữ đúng hợp đồng API hiện tại.
    const duLieuGui = laDangKy
      ? {
          full_name: hoTen,
          email,
          password: oMatKhau.value,
          phone: String(duLieuBieuMau.phone || "").trim(),
          address: String(duLieuBieuMau.address || "").trim(),
        }
      : { email, password: oMatKhau.value };

    nutGui.disabled = true;
    dangGui = true;
    nutGui.textContent = "Đang xử lý...";
    bieuMau.setAttribute("aria-busy", "true");

    try {
      const ketQua = await apiRequest(
        `/auth/${laDangKy ? "register" : "login"}`,
        {
          method: "POST",
          body: JSON.stringify(duLieuGui),
          signal: AbortSignal.timeout(12000),
        },
      );

      if (ketQua.token && ketQua.user) {
        sessionStorage.setItem(
          AUTH_STORAGE_KEY,
          JSON.stringify({ token: ketQua.token, user: ketQua.user }),
        );
        window.dispatchEvent(
          new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
            detail: { user: ketQua.user },
          }),
        );
        const duongDanQuayLai =
          new URLSearchParams(window.location.search).get("returnTo") || "";
        const duongDanMuaSamAnToan =
          /^account\.html\?tab=(profile|addresses|orders)(?:&order=\d{1,20})?$/.test(duongDanQuayLai) ||
          ["checkout.html", "products.html", "cart.html"].includes(duongDanQuayLai) ||
          /^product-detail\.html\?id=\d+$/.test(duongDanQuayLai);
        const duongDanAdminAnToan = ["admin-dashboard.html", "admin-products.html", "admin-categories.html", "admin-customers.html", "admin-orders.html", "admin-reviews.html", "admin-inventory.html", "admin-shipping.html", "admin-vouchers.html", "admin-admins.html", "admin-employees.html"].includes(duongDanQuayLai);
        const duongDanNhanVienAnToan = ["employee-dashboard.html", "employee-orders.html", "employee-inventory.html", "employee-customers.html", "employee-reviews.html", "employee-vouchers.html", "employee-account.html"].includes(duongDanQuayLai);
        let destination = "index.html";
        if (duongDanMuaSamAnToan ||
            (ketQua.user.role === "admin" && duongDanAdminAnToan) ||
            (ketQua.user.role === "employee" && duongDanNhanVienAnToan)) destination = duongDanQuayLai;
        window.location.assign(destination);
        return;
      }

      if (laDangKy) {
        if (!ketQua.user || typeof ketQua.user !== "object") {
          throw new Error("Không thể xác nhận đăng ký. Vui lòng thử lại.");
        }
        window.location.assign("login.html?registered=1");
        return;
      }

      throw new Error("Không thể xác nhận phiên đăng nhập.");
    } catch (loi) {
      showError(
        thongBaoLoi,
        loi.name === "TimeoutError" || loi.name === "AbortError"
          ? "Yêu cầu đã quá thời gian chờ. Vui lòng thử lại."
          : loi.message || "Đã xảy ra lỗi. Vui lòng thử lại.",
      );
    } finally {
      dangGui = false;
      nutGui.disabled = false;
      nutGui.textContent = laDangKy ? "Đăng ký" : "Đăng nhập";
      bieuMau.removeAttribute("aria-busy");
    }
  });
}
