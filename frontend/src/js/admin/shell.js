// Khung giao diện quản trị: sidebar, topbar, tài khoản Admin và theme.
import { escapeHTML } from "../components/product-card.js";
import { apiRequest, getAvatarUrl } from "../services/api.js";
import { startStaffQueueRefresh } from "./staff-queue.js";

const AUTH_KEY = "anh-nguyet-auth";
const THEME_KEY = "anh-nguyet-theme";

const navigationItems = [
  { id: "dashboard", label: "Tổng quan", icon: "./assets/icon_tong_quan.png", href: "admin-dashboard.html" },
  { id: "products", label: "Quản lý sản phẩm", icon: "./assets/icon_quan_ly_san_pham.png", href: "admin-products.html" },
  { id: "categories", label: "Quản lý danh mục", icon: "./assets/icon_quan_ly_danh_muc.png", href: "admin-categories.html" },
  { id: "orders", label: "Quản lý đơn hàng", icon: "./assets/icon_quan_ly_don_hang.png", href: "admin-orders.html", queue: "order" },
  { id: "customers", label: "Quản lý khách hàng", icon: "./assets/icon_tai_khoan.png", href: "admin-customers.html" },
  { id: "reviews", label: "Quản lý đánh giá", icon: "./assets/icon_quan_ly_danh_gia.png", href: "admin-reviews.html", queue: "review" },
  { id: "inventory", label: "Quản lý tồn kho", icon: "./assets/icon_quan_ly_ton_kho.png", href: "admin-inventory.html" },
  { id: "shipping", label: "Cấu hình vận chuyển", icon: "./assets/icon_setting.png", href: "admin-shipping.html" },
  { id: "vouchers", label: "Quản lý Voucher", icon: "./assets/icon_quan_ly_voucher.png", href: "admin-vouchers.html" },
];

const employeeNavigationItems = [
  { id: "employee-dashboard", label: "Tổng quan", icon: "./assets/icon_tong_quan.png", href: "employee-dashboard.html" },
  { id: "employee-orders", label: "Đơn hàng", icon: "./assets/icon_quan_ly_don_hang.png", href: "employee-orders.html", queue: "order" },
  { id: "employee-inventory", label: "Tồn kho", icon: "./assets/icon_quan_ly_ton_kho.png", href: "employee-inventory.html" },
  { id: "employee-customers", label: "Tra cứu khách hàng", icon: "./assets/icon_tai_khoan.png", href: "employee-customers.html" },
  { id: "employee-reviews", label: "Kiểm duyệt đánh giá", icon: "./assets/icon_quan_ly_danh_gia.png", href: "employee-reviews.html", queue: "review" },
  { id: "employee-vouchers", label: "Tra cứu Voucher", icon: "./assets/icon_quan_ly_voucher.png", href: "employee-vouchers.html" },
  { id: "employee-account", label: "Tài khoản của tôi", icon: "./assets/icon_tai_khoan.png", href: "employee-account.html" },
];

function getInitials(name) {
  return String(name || "Admin")
    .trim()
    .split(/\s+/)
    .slice(-2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();
}

export function applyAdminTheme() {
  try {
    document.documentElement.dataset.theme =
      localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    document.documentElement.dataset.theme = "light";
  }
}

export function mountAdminShell(user, activePage, portal = "admin", token) {
  applyAdminTheme();
  const sidebar = document.getElementById("admin-sidebar");
  const topbar = document.getElementById("admin-topbar");
  const root = document.getElementById("admin-app");
  if (!sidebar || !topbar || !root) return;

  const isEmployeePortal = portal === "employee";
  const isAccountPage = activePage === "admin-users" || activePage === "employees";
  const fullName = user.full_name || (isEmployeePortal ? "Nhân viên" : "Quản trị viên");
  const items = isEmployeePortal ? employeeNavigationItems : navigationItems;
  const avatarUrl = getAvatarUrl(user.avatar_url);
  const defaultAvatarUrl = "./assets/icon-account.png";
  const avatarMarkup = `<span class="admin-user-avatar"><img class="admin-user-avatar-image" src="${escapeHTML(avatarUrl || defaultAvatarUrl)}" alt="Ảnh đại diện ${escapeHTML(fullName)}" data-admin-avatar-image data-using-default="${avatarUrl ? "false" : "true"}" /><span class="admin-user-initials" aria-hidden="true" hidden>${escapeHTML(getInitials(fullName))}</span></span>`;

  sidebar.innerHTML = `
    <a class="admin-brand" href="${isEmployeePortal ? "employee-dashboard.html" : "admin-dashboard.html"}">
      <img src="./assets/logo-anh-nguyet.png" alt="Logo Ánh Nguyệt" />
      <span>Ánh Nguyệt<small>${isEmployeePortal ? "EMPLOYEE PORTAL" : "ADMINISTRATION"}</small></span>
    </a>
    <nav class="admin-nav" aria-label="Điều hướng quản trị">
      ${items
        .map((item) => `<a class="admin-nav-link" href="${item.href}" ${activePage === item.id ? 'aria-current="page"' : ""}><span class="admin-nav-icon" aria-hidden="true"><img src="${item.icon}" alt="" /></span><span class="admin-nav-label">${item.label}</span>${item.queue ? `<span class="admin-nav-count" data-staff-queue-count="${item.queue}" hidden></span>` : ""}</a>`)
        .join("")}
    </nav>
    <div class="admin-sidebar-bottom">
      <div class="admin-sidebar-account" aria-label="Tài khoản ${escapeHTML(fullName)}">
        ${avatarMarkup}
        <span class="admin-sidebar-account-info"><strong>${escapeHTML(fullName)}</strong><span class="admin-sidebar-account-role">${isEmployeePortal ? "Nhân viên" : "Quản trị viên"}</span><span class="admin-sidebar-account-email" title="${escapeHTML(user.email || "")}">${escapeHTML(user.email || "")}</span></span>
        ${isEmployeePortal ? "" : `<button class="admin-account-settings${isAccountPage ? " is-current" : ""}" type="button" data-admin-settings-toggle aria-label="Mở menu tài khoản quản trị" aria-expanded="false"><img src="./assets/icon_setting.png" alt="" /></button>
        <div class="admin-account-settings-menu" data-admin-settings-menu hidden>
          <a href="admin-admins.html" ${activePage === "admin-users" ? 'aria-current="page"' : ""}><span>Tài khoản Admin</span></a>
          <a href="admin-employees.html" ${activePage === "employees" ? 'aria-current="page"' : ""}><span>Quản lý nhân viên</span></a>
          <button type="button" data-admin-logout><img src="./assets/icon_dang_xuat.png" alt="" /><span>Đăng xuất</span></button>
        </div>`}
      </div>
      ${isEmployeePortal ? `<button class="admin-signout" type="button" data-admin-logout><svg class="admin-signout-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M16 16l4-4-4-4M20 12H9" /></svg><span>Đăng xuất</span></button>
      <a class="admin-store-link" href="index.html">← Mở cửa hàng</a>` : ""}
    </div>`;

  if (token && !user.must_change_password) {
    let countsRequest;
    const badges = sidebar.querySelectorAll("[data-staff-queue-count]");
    startStaffQueueRefresh(async () => {
      countsRequest?.abort();
      const request = new AbortController();
      countsRequest = request;
      try {
        const result = await apiRequest("/admin/staff-queue/counts", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: request.signal,
        });
        if (request.signal.aborted) return;
        for (const badge of badges) {
          const count = result.data?.[badge.dataset.staffQueueCount];
          badge.hidden = !Number.isInteger(count) || count < 0;
          if (badge.hidden) continue;
          badge.classList.toggle("is-empty", count === 0);
          const formatted = count.toLocaleString("vi-VN");
          badge.textContent = formatted;
          badge.setAttribute("aria-label", `${formatted} chưa kiểm tra`);
          badge.title = `${formatted} chưa kiểm tra`;
        }
      } catch (error) {
        if (error.status === 401 || error.status === 403) {
          for (const badge of badges) badge.hidden = true;
        }
      }
    });
  }

  const pageTitles = {
    dashboard: "Tổng quan cửa hàng",
    products: "Quản lý sản phẩm",
    categories: "Quản lý danh mục",
    orders: "Quản lý đơn hàng",
    customers: "Quản lý khách hàng",
    reviews: "Quản lý đánh giá",
    inventory: "Quản lý tồn kho",
    shipping: "Cấu hình vận chuyển",
    vouchers: "Quản lý Voucher",
    "admin-users": "Tài khoản quản trị",
    employees: "Quản lý nhân viên",
    "employee-dashboard": "Tổng quan nhân viên",
    "employee-orders": "Đơn hàng",
    "employee-inventory": "Tồn kho",
    "employee-customers": "Tra cứu khách hàng",
    "employee-reviews": "Kiểm duyệt đánh giá",
    "employee-vouchers": "Tra cứu Voucher",
    "employee-account": "Tài khoản của tôi",
  };
  const pageTitle = pageTitles[activePage] || "Khu vực quản trị";
  topbar.innerHTML = `
    <button class="admin-menu-toggle" type="button" data-admin-menu-toggle aria-label="Mở menu quản trị" aria-expanded="false">☰</button>
    <div class="admin-topbar-title"><strong>${pageTitle}</strong><span>Quản lý cửa hàng Ánh Nguyệt</span></div>
    <div class="admin-topbar-actions">
      <div class="admin-topbar-account" aria-label="Tài khoản ${escapeHTML(fullName)}">
        ${avatarUrl ? `<img class="admin-topbar-account-avatar" src="${escapeHTML(avatarUrl)}" alt="Ảnh đại diện ${escapeHTML(fullName)}" />` : `<span class="admin-topbar-account-avatar" aria-hidden="true">${escapeHTML(getInitials(fullName))}</span>`}
        <span class="admin-topbar-account-info"><strong>${escapeHTML(fullName)}</strong><small>${isEmployeePortal ? "Nhân viên" : "Quản trị viên"} · ${escapeHTML(user.email || "")}</small></span>
      </div>
      <button class="admin-theme-toggle" type="button" data-admin-theme-toggle aria-label="Chuyển giao diện sáng/tối"><img src="${document.documentElement.dataset.theme === "dark" ? "./assets/icon_che_do_sang.png" : "./assets/icon_che_do_toi.png"}" alt="" /><span>${document.documentElement.dataset.theme === "dark" ? "Giao diện sáng" : "Giao diện tối"}</span></button>
      <a class="admin-open-store" href="index.html">Mở cửa hàng</a>
    </div>`;

  sidebar.querySelectorAll("[data-admin-avatar-image]").forEach((avatarImage) => avatarImage.addEventListener("error", () => {
    if (avatarImage.dataset.usingDefault !== "true") {
      avatarImage.dataset.usingDefault = "true";
      avatarImage.src = defaultAvatarUrl;
      return;
    }
    avatarImage.hidden = true;
    avatarImage.parentElement.querySelector(".admin-user-initials")?.removeAttribute("hidden");
  }));

  root.addEventListener("click", (event) => {
    if (event.target.closest("[data-admin-theme-toggle]")) {
      const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = nextTheme;
      try {
        localStorage.setItem(THEME_KEY, nextTheme);
      } catch {
        // Chủ đề vẫn đổi trong trang hiện tại nếu bộ nhớ trình duyệt bị chặn.
      }
      const button = topbar.querySelector("[data-admin-theme-toggle]");
      if (button) {
        button.innerHTML = `<img src="${nextTheme === "dark" ? "./assets/icon_che_do_sang.png" : "./assets/icon_che_do_toi.png"}" alt="" /><span>Giao diện ${nextTheme === "dark" ? "sáng" : "tối"}</span>`;
        button.setAttribute("aria-label", `Chuyển sang giao diện ${nextTheme === "dark" ? "sáng" : "tối"}`);
      }
      return;
    }
    const settingsToggle = event.target.closest("[data-admin-settings-toggle]");
    if (settingsToggle) {
      const menu = sidebar.querySelector("[data-admin-settings-menu]");
      const open = menu.hidden;
      menu.hidden = !open;
      settingsToggle.setAttribute("aria-expanded", String(open));
      return;
    }
    if (
      !event.target.closest("[data-admin-settings-menu]") &&
      !event.target.closest("[data-admin-settings-toggle]")
    ) {
      sidebar.querySelector("[data-admin-settings-menu]")?.setAttribute("hidden", "");
      sidebar.querySelector("[data-admin-settings-toggle]")?.setAttribute("aria-expanded", "false");
    }
    if (event.target.closest("[data-admin-logout]")) {
      sessionStorage.removeItem(AUTH_KEY);
      window.dispatchEvent(
        new CustomEvent("anh-nguyet-xac-thuc-cap-nhat", {
          detail: { user: null },
        }),
      );
      window.location.assign(isEmployeePortal ? "employee-login.html" : "admin-login.html");
      return;
    }
    const toggle = event.target.closest("[data-admin-menu-toggle]");
    if (toggle) {
      const isOpen = root.classList.toggle("admin-menu-open");
      toggle.setAttribute("aria-expanded", String(isOpen));
    } else if (
      root.classList.contains("admin-menu-open") &&
      !event.target.closest("#admin-sidebar")
    ) {
      root.classList.remove("admin-menu-open");
      topbar
        .querySelector("[data-admin-menu-toggle]")
        ?.setAttribute("aria-expanded", "false");
    }
  });
}
