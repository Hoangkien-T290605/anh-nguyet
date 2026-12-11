// Đầu trang đồng bộ điều hướng, tài khoản, giao diện và số lượng giỏ hàng.
import { getCartCount } from "../services/cart.js";
import { getCurrentAccount, getAvatarUrl } from "../services/api.js";

const logoUrl = "./assets/logo-anh-nguyet.png";

const AUTH_KEY = "anh-nguyet-auth";
const THEME_KEY = "anh-nguyet-theme";
let verifiedUser = null;
let verifiedToken = "";
let roleVerificationSequence = 0;

// Áp dụng chủ đề màu và lưu lựa chọn trên trình duyệt.
function applyTheme(theme) {
  const normalized = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = normalized;
  localStorage.setItem(THEME_KEY, normalized);
  const button = document.querySelector("[data-theme-toggle]");
  if (!button) return;
  button.setAttribute("aria-pressed", String(normalized === "dark"));
  button.setAttribute(
    "aria-label",
    normalized === "dark" ? "Chuyển giao diện sáng" : "Chuyển giao diện tối",
  );
  button.innerHTML = `<img src="${normalized === "dark" ? "./assets/icon_che_do_sang.png" : "./assets/icon_che_do_toi.png"}" alt="" />`;
}

// Đọc phiên đăng nhập đang lưu; role trong sessionStorage không được dùng để cấp quyền menu.
function getSavedSession() {
  try {
    const auth = JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
    return auth?.token && auth?.user ? auth : null;
  } catch {
    return null;
  }
}

// Mã hóa nội dung trước khi chèn vào giao diện.
function escapeHTML(value = "") {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
}

// Cập nhật nút và menu tài khoản theo trạng thái đăng nhập.
function renderAccount() {
  const mount = document.querySelector("[data-header-account]");
  if (!mount) return;
  const session = getSavedSession();
  // Menu điều hướng dùng chung cho desktop và mobile, hiện tra cứu khi chưa đăng nhập.
  const lookup = document.querySelector("[data-guest-order-lookup]");
  if (lookup) lookup.hidden = Boolean(session);
  const user = session
    ? verifiedToken === session.token && verifiedUser
      ? verifiedUser
      : session.user
    : null;

  if (!user) {
    mount.innerHTML =
      '<div class="account-guest"><a class="account-guest-login" href="login.html">Đăng nhập</a><a class="account-guest-register" href="register.html">Đăng ký</a></div>';
    return;
  }

  const name = escapeHTML(user.full_name || "Tài khoản");
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(-2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  const avatar = getAvatarUrl(user.avatar_url);

  mount.innerHTML = `
    <div class="account-dropdown-list">
      <button class="account-button-open" type="button" data-account-toggle aria-expanded="false">
        <span class="account-avatar">${avatar ? `<img src="${escapeHTML(avatar)}" alt="Ảnh đại diện" />` : initials}</span>
        <span class="account-button-open-name">${name}</span><span class="account-arrow"><img src="./assets/icon_setting.png" alt="" /></span>
      </button>
      <div class="account-menu" data-account-menu hidden>
        <div class="account-menu-heading"><span class="account-menu-name">${name}</span><span class="account-menu-email">${escapeHTML(user.email || "")}</span></div>
        <a class="account-menu-item" href="account.html"><span class="account-menu-icon"><img src="./assets/icon_tai_khoan.png" alt="" /></span>Tài khoản của tôi</a>
        ${verifiedToken === session.token && verifiedUser?.role === "admin" ? '<a class="account-menu-item" href="admin-dashboard.html"><span class="account-menu-icon"><img src="./assets/icon_khu_vuc_quan_tri.png" alt="" /></span>Khu vực quản trị</a>' : verifiedToken === session.token && verifiedUser?.role === "employee" ? '<a class="account-menu-item" href="employee-dashboard.html"><span class="account-menu-icon"><img src="./assets/icon_khu_vuc_quan_tri.png" alt="" /></span>Khu vực Nhân viên</a>' : ""}
        <a class="account-menu-item" href="account.html?tab=orders"><span class="account-menu-icon"><img src="./assets/icon_don_hang.png" alt="" /></span>Đơn mua</a>
        <div class="account-menu-divider"></div>
        <button class="account-menu-item account-menu-state-display" type="button" data-state-display><span class="account-menu-icon"><img src="./assets/icon_dang_xuat.png" alt="" /></span>Đăng xuất</button>
      </div>
    </div>`;
}

// Xác minh vai trò mới nhất từ Backend trước khi hiển thị liên kết quản trị.
function refreshVerifiedAccount() {
  const session = getSavedSession();
  const sequence = ++roleVerificationSequence;
  if (!session) {
    verifiedUser = null;
    verifiedToken = "";
    renderAccount();
    return;
  }

  verifiedUser = null;
  verifiedToken = "";
  renderAccount();
  void getCurrentAccount(session.token).then((result) => {
    if (sequence !== roleVerificationSequence) return;
    const currentSession = getSavedSession();
    if (!currentSession || currentSession.token !== session.token || !result.user) return;
    verifiedUser = result.user;
    verifiedToken = session.token;
    renderAccount();
  }).catch(() => {
    if (sequence !== roleVerificationSequence) return;
    verifiedUser = null;
    verifiedToken = "";
    renderAccount();
  });
}

// Khởi tạo đầu trang và đăng ký các sự kiện dùng chung.
export function mountHeader() {
  const mount = document.getElementById("site-header");
  if (!mount) return;
  const lookupPage = document.body.dataset.page === "order-lookup";

  mount.innerHTML = `
    <header class="site-header">
      <a class="brand" href="index.html" aria-label="Ánh Nguyệt - Trang chủ"><img src="${logoUrl}" alt="Logo Ánh Nguyệt" /></a>
      <button class="menu-toggle" type="button" data-menu-toggle aria-label="Mở hoặc đóng menu" aria-expanded="false">☰</button>
      <nav class="primary-navigation" data-primary-navigation aria-label="Điều hướng chính">
        <a class="nav-link ${document.body.dataset.page === "home" ? "is-active" : ""}" href="index.html">Trang chủ</a>
        <a class="nav-link ${["products", "product-detail"].includes(document.body.dataset.page) ? "is-active" : ""}" href="products.html">Sản phẩm</a>
        <a class="nav-link" href="about.html">Giới thiệu</a>
        <a class="nav-link" href="contact.html">Liên hệ</a>
        <a class="nav-link${lookupPage ? " is-active" : ""}" href="order-lookup.html" data-guest-order-lookup${lookupPage ? ' aria-current="page"' : ""}>Tra cứu đơn hàng</a>
        <button class="theme-toggle" type="button" data-theme-toggle aria-pressed="false" aria-label="Chuyển giao diện tối"><img src="./assets/icon_che_do_toi.png" alt="" /></button>
      </nav>
      <label class="search-box"><span aria-hidden="true">⌕</span><input type="search" data-search placeholder="Tìm kiếm sản phẩm..." aria-label="Tìm kiếm sản phẩm" /></label>
      <div data-header-account></div>
      <a class="header-action cart-link" href="cart.html"><span class="cart-icon" aria-hidden="true">🛒</span><span class="cart-label">Giỏ hàng</span><b data-cart-quantity>${getCartCount()}</b></a>
    </header>`;

  applyTheme(localStorage.getItem(THEME_KEY) || "light");
  refreshVerifiedAccount();

  const header = mount.querySelector(".site-header");
  // Dùng chiều cao thực để cuộn tới tiêu đề và giữ các khối sticky bên dưới Header.
  const updateHeaderHeight = () => {
    document.documentElement.style.setProperty("--store-header-height", `${header.offsetHeight}px`);
  };
  updateHeaderHeight();
  new ResizeObserver(updateHeaderHeight).observe(header);

  // Chỉ đổi trạng thái bóng khi cuộn, không thay đổi kích thước hoặc vị trí Header.
  const updateHeaderShadow = () => {
    header.classList.toggle("is-scrolled", window.scrollY > 0);
  };
  updateHeaderShadow();
  window.addEventListener("scroll", updateHeaderShadow, { passive: true });

  mount.addEventListener("click", (event) => {
    const menuButton = event.target.closest("[data-menu-toggle]");
    if (menuButton) {
      const nav = mount.querySelector("[data-primary-navigation]");
      const open = nav.classList.toggle("is-open");
      menuButton.setAttribute("aria-expanded", String(open));
    }

    if (event.target.closest("[data-theme-toggle]")) {
      applyTheme(
        document.documentElement.dataset.theme === "dark" ? "light" : "dark",
      );
    }

    const accountButton = event.target.closest("[data-account-toggle]");
    if (accountButton) {
      const menu = mount.querySelector("[data-account-menu]");
      const open = menu.hidden;
      menu.hidden = !open;
      accountButton.setAttribute("aria-expanded", String(open));
    }

    if (event.target.closest("[data-state-display]")) {
      sessionStorage.removeItem(AUTH_KEY);
      window.dispatchEvent(
        new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", { detail: { user: null } }),
      );
      renderAccount();
      window.location.assign("index.html");
    }
  });

  document.addEventListener("click", (event) => {
    const menu = mount.querySelector("[data-account-menu]");
    if (menu && !event.target.closest(".account-dropdown-list")) {
      menu.hidden = true;
      mount
        .querySelector("[data-account-toggle]")
        ?.setAttribute("aria-expanded", "false");
    }
  });

  window.addEventListener("anh-nguyet-cart-cap-nhat", (event) => {
    const count = mount.querySelector("[data-cart-quantity]");
    if (count)
      count.textContent = String(event.detail?.count ?? getCartCount());
  });

  window.addEventListener("anh-nguyet-xac-thuc-cap-nhat", () => {
    // Hồ sơ vừa cập nhật tên/ảnh vẫn dùng quyền đã xác thực của cùng token.
    if (verifiedToken && verifiedToken === getSavedSession()?.token) renderAccount();
    else refreshVerifiedAccount();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === AUTH_KEY || event.key === null) refreshVerifiedAccount();
  });
}
