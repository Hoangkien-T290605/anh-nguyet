// Trang tổng quan Admin: thống kê kinh doanh, tồn kho và đơn hàng gần đây.
import { apiRequest, getProductImageUrl } from "../services/api.js";
import { escapeHTML } from "../components/product-card.js";

const AUTH_KEY = "anh-nguyet-auth";
const STATUS_LABELS = {
  pending_confirmation: "Chờ xác nhận",
  confirmed: "Đã xác nhận",
  preparing: "Đang chuẩn bị",
  shipping: "Đang giao hàng",
  completed: "Hoàn thành",
  cancelled: "Đã hủy",
};
const STATUS_COLORS = ["#9a74c4", "#7041a6", "#8b63b3", "#5386b6", "#43865a", "#bd5966"];

function readSession() {
  try {
    const session = JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
    return session?.token ? session : null;
  } catch {
    return null;
  }
}

function dateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Đổi định dạng ngày để hiển thị, giữ nguyên chuỗi YYYY-MM-DD cho bộ lọc API.
function displayCalendarDate(value) {
  return value.split("-").reverse().join("/");
}

function completeDailySeries(rows, from, to) {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const cursor = new Date(`${from}T12:00:00`);
  const last = new Date(`${to}T12:00:00`);
  const completed = [];
  while (cursor <= last) {
    const date = dateInputValue(cursor);
    completed.push(byDate.get(date) || { date, order_count: 0, revenue: 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return completed;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatCurrency(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(amount)
    : "—";
}

function validCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

// Vẽ theo chiều rộng thực của thẻ để nhãn giữ cỡ chữ và luôn nằm trong biểu đồ.
function drawBarChart(rows, valueKey, mode, width) {
  const chartHeight = 222;
  const top = 18;
  const baseline = chartHeight - 53;
  const plotHeight = baseline - top;
  const maxValue = rows.reduce((max, row) => Math.max(max, validCount(row[valueKey])), 1);
  const revenue = mode === "revenue";
  // Chọn bước trục 1, 2 hoặc 5 theo bậc 10 để nhãn gọn và số đơn luôn là số nguyên.
  const targetStep = Math.max(1, maxValue / 4);
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const tickStep = magnitude * ([1, 2, 5].find((factor) => factor * magnitude >= targetStep) ?? 10);
  const tickCount = Math.ceil(maxValue / tickStep);
  const axisMax = tickCount * tickStep;
  const left = revenue ? 54 : 38;
  const right = width - 17;
  const plotWidth = right - left;
  const step = plotWidth / rows.length;
  const barWidth = Math.min(24, step * 0.65);
  const labelCount = Math.min(rows.length, Math.max(2, Math.floor(plotWidth / 35)));
  const labels = new Set(Array.from({ length: labelCount }, (_, index) =>
    labelCount === 1 ? 0 : Math.round(index * (rows.length - 1) / (labelCount - 1)),
  ));
  const bars = rows.map((row, index) => {
    const value = validCount(row[valueKey]);
    const barHeight = value ? Math.max(2, (value / axisMax) * plotHeight) : 1;
    const start = left + index * step;
    const x = start + (step - barWidth) / 2;
    const date = displayCalendarDate(row.date);
    const detail = escapeHTML(`${date} · ${revenue ? formatCurrency(value) : `${value.toLocaleString("vi-VN")} đơn hàng`}`);
    return `<g class="admin-chart-column" tabindex="0" role="img" aria-label="${detail}">
      <rect class="admin-chart-hit-area" x="${start}" y="${top}" width="${step}" height="${plotHeight}"/>
      <rect class="admin-chart-bar${value ? "" : " is-zero"}" x="${x}" y="${baseline - barHeight}" width="${barWidth}" height="${barHeight}" rx="3"/>
      <text x="${start + step / 2}" y="${baseline + 22}" text-anchor="middle" class="admin-chart-label">${labels.has(index) ? escapeHTML(date.slice(0, 5)) : ""}</text>
      <text class="admin-chart-detail" x="3" y="${chartHeight - 6}" aria-hidden="true">${detail}</text>
    </g>`;
  }).join("");
  const grid = Array.from({ length: tickCount + 1 }, (_, index) => {
    const value = index * tickStep;
    const y = baseline - (value / axisMax) * plotHeight;
    const label = revenue && value >= 1_000_000
      ? `${(value / 1_000_000).toLocaleString("vi-VN")} tr đ`
      : revenue && value >= 1_000
        ? `${(value / 1_000).toLocaleString("vi-VN")} ngh đ`
        : `${value.toLocaleString("vi-VN")}${revenue ? " đ" : ""}`;
    return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" class="admin-chart-gridline"/>
      <text class="admin-chart-axis-label" x="${left - 6}" y="${y}" dy=".35em" text-anchor="end">${label}</text>`;
  }).join("");
  return `<svg class="admin-bar-chart${revenue ? " is-revenue" : ""}" viewBox="0 0 ${width} ${chartHeight}" role="group" aria-label="Biểu đồ ${revenue ? "doanh thu" : "số đơn hàng"}">${grid}${bars}</svg>`;
}

function renderStatusChart(statusRows) {
  const known = Object.keys(STATUS_LABELS).map((status, index) => ({
    status,
    label: STATUS_LABELS[status],
    count: validCount(statusRows.find((row) => row.status === status)?.count),
    color: STATUS_COLORS[index],
  }));
  const total = known.reduce((sum, row) => sum + row.count, 0);
  if (!total) return '<p class="admin-dashboard-empty">Chưa có đơn hàng trong khoảng này</p>';
  let accumulated = 0;
  const stops = known.map((row) => {
    const start = (accumulated / total) * 100;
    accumulated += row.count;
    return `${row.color} ${start.toFixed(2)}% ${(accumulated / total * 100).toFixed(2)}%`;
  });
  return `<div class="admin-status-chart-layout"><div class="admin-status-donut" role="img" aria-label="Cơ cấu ${total} đơn hàng theo trạng thái" style="--admin-status-chart: conic-gradient(${stops.join(",")})"><span><strong>${total.toLocaleString("vi-VN")}</strong><small>đơn hàng</small></span></div><ul class="admin-status-legend">${known.map((row) => `<li><span><i style="--status-color:${row.color}"></i>${row.label}</span><strong>${row.count.toLocaleString("vi-VN")}</strong></li>`).join("")}</ul></div>`;
}

export function mountAdminDashboard() {
  const content = document.getElementById("admin-content");
  const session = readSession();
  if (!content) return;
  if (!session) {
    window.location.replace("admin-login.html?returnTo=admin-dashboard.html");
    return;
  }

  const today = new Date();
  const initialStart = new Date(today);
  initialStart.setDate(initialStart.getDate() - 6);
  let fromDate = dateInputValue(initialStart);
  let toDate = dateInputValue(today);
  let dashboardData = null;
  let requestNumber = 0;
  let loading = true;
  let loadError = "";

  content.innerHTML = `
    <header class="admin-page-heading admin-dashboard-heading">
      <h1>Tổng quan cửa hàng</h1>
    </header>
    <form class="admin-dashboard-filter" aria-label="Lọc theo thời gian">
      <label class="admin-dashboard-period">Dữ liệu
        <select data-dashboard-scope>
          <option value="actual">Thực tế</option>
          <option value="simulation">Mô phỏng đồ án</option>
        </select>
      </label>
      <label class="admin-dashboard-period">Khoảng thời gian
        <select data-dashboard-period>
          <option value="7">7 ngày qua</option>
          <option value="30">30 ngày qua</option>
          <option value="today">Hôm nay</option>
          <option value="month">Tháng này</option>
          <option value="custom">Tùy chỉnh</option>
        </select>
      </label>
      <div class="admin-dashboard-custom-range" data-dashboard-custom hidden>
        <label>Từ ngày<input type="date" data-dashboard-from value="${fromDate}" /></label>
        <label>Đến ngày<input type="date" data-dashboard-to value="${toDate}" /></label>
        <button class="admin-primary-button" type="submit">Áp dụng</button>
      </div>
    </form>
    <p class="admin-dashboard-feedback" data-dashboard-feedback role="status" aria-live="polite"></p>
    <section class="admin-stat-grid" data-dashboard-stats aria-label="Thống kê tổng quan"></section>
    <section class="admin-dashboard-chart-grid" aria-label="Biểu đồ thống kê">
      <article class="admin-dashboard-panel admin-dashboard-chart-panel"><header><div><h2 data-dashboard-revenue-title>Doanh thu theo ngày</h2><p>Chỉ tính đơn hàng đã hoàn thành</p></div></header><div data-dashboard-revenue></div></article>
      <article class="admin-dashboard-panel admin-dashboard-chart-panel"><header><div><h2>Đơn hàng theo ngày</h2><p>Số đơn được tạo trong khoảng đã chọn</p></div></header><div data-dashboard-orders-chart></div></article>
      <article class="admin-dashboard-panel admin-dashboard-status-panel"><header><div><h2>Trạng thái đơn hàng</h2><p>Phân bổ trong cùng khoảng thời gian</p></div></header><div data-dashboard-status></div></article>
    </section>
    <section class="admin-dashboard-data-grid">
      <article class="admin-dashboard-panel"><header><div><h2>Đơn hàng gần đây</h2><p>Trong khoảng thời gian đang chọn</p></div><a href="admin-orders.html">Quản lý đơn hàng</a></header><div data-dashboard-recent></div></article>
      <article class="admin-dashboard-panel"><header><div><h2>Sản phẩm bán chạy</h2><p>Dựa trên các đơn hàng đã hoàn thành</p></div><a href="admin-products.html">Quản lý sản phẩm</a></header><div data-dashboard-best-sellers></div></article>
    </section>`;

  const periodSelect = content.querySelector("[data-dashboard-period]");
  const scopeSelect = content.querySelector("[data-dashboard-scope]");
  const revenueTitle = content.querySelector("[data-dashboard-revenue-title]");
  const filterForm = content.querySelector(".admin-dashboard-filter");
  const customRange = content.querySelector("[data-dashboard-custom]");
  const feedback = content.querySelector("[data-dashboard-feedback]");
  const revenueNode = content.querySelector("[data-dashboard-revenue]");
  const ordersChartNode = content.querySelector("[data-dashboard-orders-chart]");
  const chartWidths = new WeakMap();
  let series = [];
  let hasOrders = false;
  let hasCompletedOrders = false;

  function renderCharts() {
    if (loading || loadError || !dashboardData) return;
    const emptyMessage = '<p class="admin-dashboard-empty">Chưa có đơn hàng trong khoảng này</p>';
    for (const [node, key, mode] of [
      [revenueNode, "revenue", "revenue"],
      [ordersChartNode, "order_count", "orders"],
    ]) {
      const width = node.clientWidth;
      if (width < 75 || chartWidths.get(node) === width) continue;
      chartWidths.set(node, width);
      node.innerHTML = !hasOrders ? emptyMessage
        : mode === "revenue" && !hasCompletedOrders
          ? '<p class="admin-dashboard-empty">Chưa có đơn hàng hoàn thành trong khoảng này</p>'
          : drawBarChart(series, key, mode, width);
    }
  }

  const chartObserver = new ResizeObserver(renderCharts);
  chartObserver.observe(revenueNode);
  chartObserver.observe(ordersChartNode);

  function showFeedback(message, isError = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle("is-error", isError);
    feedback.setAttribute("role", isError ? "alert" : "status");
  }

  function render() {
    const statsNode = content.querySelector("[data-dashboard-stats]");
    const statusNode = content.querySelector("[data-dashboard-status]");
    const recentNode = content.querySelector("[data-dashboard-recent]");
    const bestSellersNode = content.querySelector("[data-dashboard-best-sellers]");
    if (loading) {
      statsNode.innerHTML = Array.from({ length: 4 }, () => '<div class="admin-stat-card is-loading"><span class="admin-stat-icon admin-stat-icon-placeholder" aria-hidden="true">◌</span><div><small>Đang tải</small><strong>—</strong></div></div>').join("");
      for (const node of [revenueNode, ordersChartNode, statusNode, recentNode, bestSellersNode]) node.innerHTML = '<p class="admin-dashboard-empty">Đang tải dữ liệu...</p>';
      return;
    }
    if (loadError) {
      statsNode.innerHTML = `<div class="admin-dashboard-error" role="alert"><strong>Không tải được Dashboard</strong><span>${escapeHTML(loadError)}</span><button type="button" class="admin-secondary-button" data-dashboard-retry>Thử lại</button></div>`;
      for (const node of [revenueNode, ordersChartNode, statusNode, recentNode, bestSellersNode]) node.innerHTML = '<p class="admin-dashboard-empty">Dữ liệu chưa tải được.</p>';
      return;
    }

    const stats = dashboardData.stats || {};
    const cards = [
      ["icon_quan_ly_san_pham.png", "Tổng sản phẩm", validCount(stats.total_products).toLocaleString("vi-VN"), "Trong toàn hệ thống"],
      ["icon_quan_ly_don_hang.png", "Tổng đơn hàng", validCount(stats.total_orders).toLocaleString("vi-VN"), "Trong khoảng đã chọn"],
      ["icon_tai_khoan.png", "Tổng khách hàng", validCount(stats.total_customers).toLocaleString("vi-VN"), "Tài khoản khách hàng trong hệ thống"],
      ["icon_quan_ly_voucher.png", dashboardData.scope === "simulation" ? "Tổng giá trị mô phỏng" : "Tổng doanh thu", formatCurrency(stats.total_revenue), "Đơn hàng đã hoàn thành", true],
    ];
    statsNode.innerHTML = cards.map(([icon, label, value, note, isRevenue]) => `<article class="admin-stat-card${isRevenue ? " admin-stat-card-revenue" : ""}"><img class="admin-stat-icon" src="./assets/${icon}" width="40" height="40" alt="" /><div><small>${label}</small><strong>${value}</strong><span>${note}</span></div></article>`).join("");

    series = completeDailySeries(
      Array.isArray(dashboardData.series) ? dashboardData.series : [],
      fromDate,
      toDate,
    );
    const statusRows = Array.isArray(dashboardData.orders_by_status) ? dashboardData.orders_by_status : [];
    hasOrders = validCount(stats.total_orders) > 0;
    hasCompletedOrders = statusRows.some((row) => row.status === "completed" && validCount(row.count) > 0);
    chartWidths.delete(revenueNode);
    chartWidths.delete(ordersChartNode);
    renderCharts();
    statusNode.innerHTML = renderStatusChart(statusRows);
    renderRecentOrders(recentNode, dashboardData.recent_orders);
    renderBestSellers(bestSellersNode, dashboardData.top_products);
    showFeedback(`Thống kê từ ${displayCalendarDate(fromDate)} đến ${displayCalendarDate(toDate)}.`);
  }

  function renderRecentOrders(node, orders) {
    if (!Array.isArray(orders) || !orders.length) {
      node.innerHTML = '<p class="admin-dashboard-empty">Chưa có đơn hàng trong khoảng này</p>';
      return;
    }
    node.innerHTML = `<div class="admin-dashboard-table-wrap"><table class="admin-dashboard-table"><thead><tr><th>Mã đơn</th><th>Khách hàng</th><th>Ngày đặt</th><th>Tổng tiền</th><th>Trạng thái</th><th></th></tr></thead><tbody>${orders.map((order) => {
      const id = escapeHTML(order.id ?? "—");
      const status = STATUS_LABELS[order.status] || "Không xác định";
      return `<tr><td><strong>#${id}</strong></td><td>${escapeHTML(order.customer_name || "Khách vãng lai")}</td><td>${escapeHTML(formatDate(order.created_at))}</td><td>${formatCurrency(order.total_amount)}</td><td><span class="admin-dashboard-status-badge">${status}</span></td><td><a href="admin-orders.html" aria-label="Mở quản lý đơn hàng ${id}">Xem</a></td></tr>`;
    }).join("")}</tbody></table></div>`;
  }

  function renderBestSellers(node, products) {
    if (!Array.isArray(products) || !products.length) {
      node.innerHTML = '<p class="admin-dashboard-empty">Chưa có sản phẩm bán trong các đơn hoàn thành của khoảng thời gian này.</p>';
      return;
    }
    node.innerHTML = `<div class="admin-dashboard-table-wrap"><table class="admin-dashboard-table admin-dashboard-product-table"><thead><tr><th>Sản phẩm</th><th>Đã bán</th><th>${dashboardData.scope === "simulation" ? "Giá trị mô phỏng" : "Doanh thu"}</th></tr></thead><tbody>${products.map((product) => {
      const image = getProductImageUrl(product.image);
      return `<tr><td><span class="admin-dashboard-product"><span class="admin-dashboard-product-image">${image ? `<img src="${escapeHTML(image)}" alt="" loading="lazy" data-dashboard-image />` : "❋"}</span><span>${escapeHTML(product.name || "Sản phẩm đã lưu trong đơn")}</span></span></td><td>${validCount(product.quantity_sold).toLocaleString("vi-VN")}</td><td>${formatCurrency(product.revenue)}</td></tr>`;
    }).join("")}</tbody></table></div>`;
    node.querySelectorAll("[data-dashboard-image]").forEach((image) => image.addEventListener("error", () => {
      image.hidden = true;
      image.parentElement.textContent = "❋";
    }, { once: true }));
  }

  async function loadDashboard() {
    const request = ++requestNumber;
    revenueTitle.textContent = scopeSelect.value === "simulation" ? "Giá trị mô phỏng theo ngày" : "Doanh thu theo ngày";
    loading = true;
    loadError = "";
    render();
    try {
      const query = new URLSearchParams({ from: fromDate, to: toDate, scope: scopeSelect.value });
      const result = await apiRequest(`/admin/dashboard?${query}`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (request !== requestNumber) return;
      if (!result || result.success !== true || !result.stats || !Array.isArray(result.series)) {
        throw new Error("Không thể tải dữ liệu thống kê.");
      }
      dashboardData = result;
    } catch (error) {
      if (request !== requestNumber) return;
      if (error.status === 401) {
        window.location.replace("admin-login.html?session=expired&returnTo=admin-dashboard.html");
        return;
      }
      loadError = error.message || "Không thể tải số liệu quản trị.";
    } finally {
      if (request === requestNumber) {
        loading = false;
        render();
      }
    }
  }

  function presetRange(value) {
    const end = new Date();
    const start = new Date(end);
    if (value === "today") {
      // Cả hai mốc cùng ngày.
    } else if (value === "month") {
      start.setDate(1);
    } else {
      start.setDate(start.getDate() - (Number(value) - 1));
    }
    fromDate = dateInputValue(start);
    toDate = dateInputValue(end);
    customRange.querySelector("[data-dashboard-from]").value = fromDate;
    customRange.querySelector("[data-dashboard-to]").value = toDate;
  }

  periodSelect.addEventListener("change", () => {
    const custom = periodSelect.value === "custom";
    customRange.hidden = !custom;
    if (!custom) {
      presetRange(periodSelect.value);
      loadDashboard();
    }
  });
  scopeSelect.addEventListener("change", () => {
    if (scopeSelect.value === "simulation") {
      periodSelect.value = "custom";
      customRange.hidden = false;
      fromDate = "2026-12-06";
      toDate = "2027-01-02";
      customRange.querySelector("[data-dashboard-from]").value = fromDate;
      customRange.querySelector("[data-dashboard-to]").value = toDate;
    } else {
      periodSelect.value = "7";
      customRange.hidden = true;
      presetRange("7");
    }
    void loadDashboard();
  });
  filterForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (customRange.hidden) return;
    const start = customRange.querySelector("[data-dashboard-from]").value;
    const end = customRange.querySelector("[data-dashboard-to]").value;
    if (!start || !end || start > end) {
      showFeedback("Vui lòng chọn khoảng ngày hợp lệ.", true);
      return;
    }
    fromDate = start;
    toDate = end;
    loadDashboard();
  });
  content.addEventListener("click", (event) => {
    if (event.target.closest("[data-dashboard-retry]")) loadDashboard();
  });

  loadDashboard();
}
