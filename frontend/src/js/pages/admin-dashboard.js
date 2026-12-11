// Trang tổng quan dùng chung cho Admin và Nhân viên, thống kê theo quyền truy cập.
import { apiRequest, getProductImageUrl } from "../services/api.js";
import { formatVnd as formatCurrency } from "../services/money.js";
import { escapeHTML } from "../components/product-card.js";
import { formatOrderDate, getOrderStatusLabel, vietnamOrderDay } from "../components/order-progress.js";

const AUTH_KEY = "anh-nguyet-auth";
const DASHBOARD_STATUSES = ["pending_confirmation", "confirmed", "preparing", "shipping", "completed", "cancelled"];
const STATUS_COLORS = ["#9a74c4", "#7041a6", "#8b63b3", "#5386b6", "#43865a", "#bd5966"];
const axisFormatter = new Intl.NumberFormat("vi-VN", { notation: "compact", maximumFractionDigits: 1 });

// Đọc thông tin phiên của tab để xác định tài khoản hoặc token gửi đến API.
function readSession() {
  try {
    const session = JSON.parse(sessionStorage.getItem(AUTH_KEY) || "null");
    return session?.token ? session : null;
  } catch {
    return null;
  }
}

// Đổi định dạng ngày để hiển thị, giữ nguyên chuỗi YYYY-MM-DD cho bộ lọc API.
function displayCalendarDate(value) {
  return value.split("-").reverse().join("/");
}

// Bổ sung các ngày thiếu dữ liệu để trục thời gian của biểu đồ liên tục.
function completeDailySeries(rows, from, to) {
  if (Date.parse(to) - Date.parse(from) > 365 * 86400000) return rows;
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const cursor = new Date(`${from}T00:00:00Z`);
  const last = new Date(`${to}T00:00:00Z`);
  const completed = [];
  while (cursor <= last) {
    const date = cursor.toISOString().slice(0, 10);
    completed.push(byDate.get(date) || { date, order_count: 0, completed_value: 0, demo_paid_value: 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return completed;
}

// Chuẩn hóa số đếm để hiển thị nhất quán trong bảng tổng quan.
function validCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

// Vẽ theo chiều rộng thực của thẻ để nhãn giữ cỡ chữ và luôn nằm trong biểu đồ.
function drawBarChart(rows, valueKey, mode, width) {
  const chartHeight = 228;
  const top = 18;
  const baseline = chartHeight - 53;
  const plotHeight = baseline - top;
  const maxValue = rows.reduce((max, row) => Math.max(max, validCount(row[valueKey])), 1);
  const revenue = mode !== "orders";
  const chartLabel = mode === "demo" ? "giá trị COD trình diễn đã thanh toán" : revenue ? "giá trị đơn hoàn thành" : "số đơn hàng";
  // Chọn bước trục 1, 2 hoặc 5 theo bậc 10 để nhãn gọn và số đơn luôn là số nguyên.
  const targetStep = Math.max(1, maxValue / 4);
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const tickStep = magnitude * ([1, 2, 5].find((factor) => factor * magnitude >= targetStep) ?? 10);
  const tickCount = Math.ceil(maxValue / tickStep);
  const axisMax = tickCount * tickStep;
  const ticks = Array.from({ length: tickCount + 1 }, (_, index) => {
    const value = index * tickStep;
    return {
      y: baseline - (value / axisMax) * plotHeight,
      label: revenue ? formatCurrency(value) : axisFormatter.format(value),
    };
  });
  const left = 12 + Math.max(...ticks.map(({ label }) => label.length)) * 7;
  const right = width - 24;
  const plotWidth = right - left;
  const step = plotWidth / rows.length;
  const barWidth = Math.min(24, step * 0.65);
  const labelCount = Math.min(rows.length, Math.max(2, Math.floor(plotWidth / 42)));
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
      <title>${detail}</title>
      <rect class="admin-chart-hit-area" x="${start}" y="${top}" width="${step}" height="${plotHeight}"/>
      <rect class="admin-chart-bar${value ? "" : " is-zero"}" x="${x}" y="${baseline - barHeight}" width="${barWidth}" height="${barHeight}" rx="3"/>
      <text x="${start + step / 2}" y="${baseline + 22}" text-anchor="middle" class="admin-chart-label">${labels.has(index) ? escapeHTML(date.slice(0, 5)) : ""}</text>
      <text class="admin-chart-detail" x="3" y="${chartHeight - 6}" aria-hidden="true">${detail}</text>
    </g>`;
  }).join("");
  const grid = ticks.map(({ y, label }) => `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" class="admin-chart-gridline"/>
    <text class="admin-chart-axis-label" x="${left - 6}" y="${y}" dy=".35em" text-anchor="end">${escapeHTML(label)}</text>`).join("");
  return `<svg class="admin-bar-chart${revenue ? " is-revenue" : ""}" viewBox="0 0 ${width} ${chartHeight}" role="group" aria-label="Biểu đồ ${chartLabel}">${grid}${bars}</svg>`;
}

// Dựng biểu đồ từ số liệu đã tải và khoảng thời gian đang chọn.
function renderStatusChart(statusRows) {
  const known = DASHBOARD_STATUSES.map((status, index) => ({
    status,
    label: getOrderStatusLabel(status),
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

// Gắn bộ lọc thời gian và tải số liệu cho bảng tổng quan.
export function mountAdminDashboard(employeePortal = false) {
  const content = document.getElementById("admin-content");
  const session = readSession();
  const portal = employeePortal ? "employee" : "admin";
  const endpoint = employeePortal ? "/employee/dashboard/overview" : "/admin/dashboard";
  const loginPage = `${portal}-login.html?returnTo=${portal}-dashboard.html`;
  const ordersPage = `${portal}-orders.html`;
  if (!content) return;
  if (!session) {
    window.location.replace(loginPage);
    return;
  }

  let fromDate;
  let toDate;
  let dashboardData = null;
  let requestNumber = 0;
  let loading = true;
  let loadError = "";

  content.innerHTML = `
    <div class="admin-dashboard-toolbar">
      <header class="admin-page-heading admin-dashboard-heading">
        <h1>Tổng quan cửa hàng</h1>
      </header>
      <form class="admin-dashboard-filter" aria-label="Lọc theo thời gian">
        <label class="admin-dashboard-period">Khoảng thời gian
          <select data-dashboard-period>
            <option value="all">Toàn bộ thời gian</option>
            <option value="7">7 ngày qua</option>
            <option value="30">30 ngày qua</option>
            <option value="today">Hôm nay</option>
            <option value="month">Tháng này</option>
            <option value="custom">Tùy chỉnh</option>
          </select>
        </label>
        <div class="admin-dashboard-custom-range" data-dashboard-custom hidden>
          <label>Từ ngày<input type="date" data-dashboard-from /></label>
          <label>Đến ngày<input type="date" data-dashboard-to /></label>
          <button class="admin-primary-button" type="submit">Áp dụng</button>
        </div>
      </form>
    </div>
    <p class="admin-dashboard-feedback" data-dashboard-feedback role="status" aria-live="polite"></p>
    <section class="admin-stat-grid" data-dashboard-stats aria-label="Thống kê tổng quan"></section>
    <section class="admin-dashboard-chart-grid${employeePortal ? " is-employee" : ""}" aria-label="Biểu đồ thống kê">
      ${employeePortal ? "" : '<article class="admin-dashboard-panel admin-dashboard-chart-panel"><header><div><h2>Giá trị đơn hoàn thành theo ngày đặt</h2></div></header><div data-dashboard-revenue></div></article>'}
      ${employeePortal ? "" : '<article class="admin-dashboard-panel admin-dashboard-chart-panel"><header><div><h2>COD trình diễn đã thanh toán</h2><p>Theo ngày đặt</p></div></header><div data-dashboard-demo-paid></div></article>'}
      <article class="admin-dashboard-panel admin-dashboard-chart-panel"><header><div><h2>Đơn hàng theo ngày</h2><p>Theo ngày đặt</p></div></header><div data-dashboard-orders-chart></div></article>
      <article class="admin-dashboard-panel admin-dashboard-status-panel"><header><div><h2>Trạng thái đơn hàng</h2><p>Phân bổ trong cùng khoảng thời gian</p></div></header><div data-dashboard-status></div></article>
    </section>
    <section class="admin-dashboard-data-grid">
      <article class="admin-dashboard-panel"><header><div><h2>Đơn hàng gần đây</h2><p>Trong khoảng thời gian đang chọn</p></div><a href="${ordersPage}">Quản lý đơn hàng</a></header><div data-dashboard-recent></div></article>
      <article class="admin-dashboard-panel"><header><div><h2>Sản phẩm bán chạy</h2><p>Dựa trên các đơn hàng đã hoàn thành</p></div>${employeePortal ? "" : '<a href="admin-products.html">Quản lý sản phẩm</a>'}</header><div data-dashboard-best-sellers></div></article>
    </section>`;

  const periodSelect = content.querySelector("[data-dashboard-period]");
  const filterForm = content.querySelector(".admin-dashboard-filter");
  const customRange = content.querySelector("[data-dashboard-custom]");
  const feedback = content.querySelector("[data-dashboard-feedback]");
  const revenueNode = content.querySelector("[data-dashboard-revenue]");
  const demoPaidNode = content.querySelector("[data-dashboard-demo-paid]");
  const ordersChartNode = content.querySelector("[data-dashboard-orders-chart]");
  const charts = [
    [revenueNode, "completed_value", "revenue"],
    [demoPaidNode, "demo_paid_value", "demo"],
    [ordersChartNode, "order_count", "orders"],
  ].filter(([node]) => node);
  const chartWidths = new WeakMap();
  let series = [];
  let hasOrders = false;
  let hasCompletedOrders = false;

  // Dựng biểu đồ từ số liệu đã tải và khoảng thời gian đang chọn.
  function renderCharts() {
    if (loading || loadError || !dashboardData) return;
    const emptyMessage = '<p class="admin-dashboard-empty">Chưa có đơn hàng trong khoảng này</p>';
    for (const [node, key, mode] of charts) {
      const width = node.clientWidth;
      if (width < 150 || chartWidths.get(node) === width) continue;
      chartWidths.set(node, width);
      node.innerHTML = !hasOrders ? emptyMessage
        : mode === "revenue" && !hasCompletedOrders
          ? '<p class="admin-dashboard-empty">Chưa có đơn hàng hoàn thành trong khoảng này</p>'
          : mode === "demo" && !series.some((row) => validCount(row[key]) > 0)
            ? '<p class="admin-dashboard-empty">Chưa có giá trị COD trình diễn trong khoảng này</p>'
          : drawBarChart(series, key, mode, width);
    }
  }

  const chartObserver = new ResizeObserver(renderCharts);
  for (const [node] of charts) chartObserver.observe(node);

  // Cập nhật thông báo trong vùng phản hồi của thao tác hiện tại.
  function showFeedback(message, isError = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle("is-error", isError);
    feedback.setAttribute("role", isError ? "alert" : "status");
  }

  // Cập nhật khu vực số liệu tổng quan từ dữ liệu hiện tại của trang.
  function render() {
    const statsNode = content.querySelector("[data-dashboard-stats]");
    const statusNode = content.querySelector("[data-dashboard-status]");
    const recentNode = content.querySelector("[data-dashboard-recent]");
    const bestSellersNode = content.querySelector("[data-dashboard-best-sellers]");
    if (loading) {
      statsNode.innerHTML = Array.from({ length: employeePortal ? 7 : 11 }, () => '<div class="admin-stat-card is-loading"><span class="admin-stat-icon admin-stat-icon-placeholder" aria-hidden="true">◌</span><div><small>Đang tải</small><strong>—</strong></div></div>').join("");
      for (const node of [...charts.map(([chart]) => chart), statusNode, recentNode, bestSellersNode]) node.innerHTML = '<p class="admin-dashboard-empty">Đang tải dữ liệu...</p>';
      return;
    }
    if (loadError) {
      statsNode.innerHTML = `<div class="admin-dashboard-error" role="alert"><strong>Không tải được Dashboard</strong><span>${escapeHTML(loadError)}</span><button type="button" class="admin-secondary-button" data-dashboard-retry>Thử lại</button></div>`;
      for (const node of [...charts.map(([chart]) => chart), statusNode, recentNode, bestSellersNode]) node.innerHTML = '<p class="admin-dashboard-empty">Dữ liệu chưa tải được.</p>';
      return;
    }

    const { stats, period } = dashboardData;
    // Chuẩn hóa số đếm để hiển thị nhất quán trong bảng tổng quan.
    const countText = (value) => value == null ? "—" : validCount(value).toLocaleString("vi-VN");
    const cards = [
      ["icon_quan_ly_san_pham.png", "Tổng sản phẩm", countText(stats.total_products), "Trong toàn hệ thống"],
      ["icon_quan_ly_don_hang.png", "Tổng đơn hàng", countText(stats.total_orders), "Trong khoảng đã chọn"],
      ["icon_quan_ly_don_hang.png", "Đơn hoàn thành", countText(stats.completed_order_count), "Trong khoảng đã chọn"],
      ["icon_quan_ly_voucher.png", "Đơn trình diễn đã thanh toán", countText(stats.demo_paid_order_count), "Trong khoảng đã chọn"],
      ["icon_quan_ly_ton_kho.png", "Sản phẩm sắp hết", countText(stats.low_stock_products), "Đang bán và còn từ 1 đến 5 đơn vị"],
      ["icon_quan_ly_danh_gia.png", "Tổng đánh giá", countText(stats.total_reviews), `${countText(stats.reviews_needing_attention)} đang ẩn`],
      ["icon_quan_ly_danh_gia.png", "Điểm đánh giá trung bình", stats.average_review_rating == null ? "—" : `${Number(stats.average_review_rating).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}/5`, "Tính trên đánh giá đang hiển thị"],
    ];
    if (!employeePortal) cards.push(
      ["icon_tai_khoan.png", "Tổng khách hàng", countText(stats.total_customers), "Tài khoản khách hàng trong hệ thống"],
      ["icon_quan_ly_voucher.png", "Tổng giá trị đơn hoàn thành", formatCurrency(stats.total_completed_value), "Theo ngày đặt", true],
      ["icon_quan_ly_voucher.png", "COD trình diễn đã thanh toán", formatCurrency(stats.demo_paid_value), "Nằm trong giá trị đơn hoàn thành"],
      ["icon_quan_ly_voucher.png", "COD thực thu có chứng từ", stats.confirmed_cod_amount == null ? "—" : formatCurrency(stats.confirmed_cod_amount), stats.confirmed_cod_amount == null ? "Chưa có nguồn chứng từ" : "Theo ngày đặt"],
    );
    statsNode.innerHTML = cards.map(([icon, label, value, note, isRevenue]) => `<article class="admin-stat-card${isRevenue ? " admin-stat-card-revenue" : ""}"><img class="admin-stat-icon" src="./assets/${icon}" width="40" height="40" alt="" /><div><small>${label}</small><strong>${value}</strong><span>${note}</span></div></article>`).join("");

    series = completeDailySeries(
      Array.isArray(dashboardData.series) ? dashboardData.series : [],
      period.from,
      period.to,
    );
    const statusRows = Array.isArray(dashboardData.orders_by_status) ? dashboardData.orders_by_status : [];
    hasOrders = validCount(stats.total_orders) > 0;
    hasCompletedOrders = statusRows.some((row) => row.status === "completed" && validCount(row.count) > 0);
    for (const [node] of charts) chartWidths.delete(node);
    renderCharts();
    statusNode.innerHTML = renderStatusChart(statusRows);
    renderRecentOrders(recentNode, dashboardData.recent_orders);
    renderBestSellers(bestSellersNode, dashboardData.top_products);
    showFeedback(`Thống kê đơn hàng từ ${displayCalendarDate(period.from)} đến ${displayCalendarDate(period.to)}.`);
  }

  // Dựng danh sách đơn gần đây từ dữ liệu bảng tổng quan.
  function renderRecentOrders(node, orders) {
    if (!Array.isArray(orders) || !orders.length) {
      node.innerHTML = '<p class="admin-dashboard-empty">Chưa có đơn hàng trong khoảng này</p>';
      return;
    }
    node.innerHTML = `<div class="admin-dashboard-table-wrap"><table class="admin-dashboard-table"><thead><tr><th>Mã đơn</th><th>Khách hàng</th><th>Ngày đặt</th>${employeePortal ? "" : "<th>Tổng tiền</th>"}<th>Trạng thái</th><th></th></tr></thead><tbody>${orders.map((order) => {
      const id = escapeHTML(order.id ?? "—");
      const status = getOrderStatusLabel(order.status);
      return `<tr><td><strong>#${id}</strong></td><td>${escapeHTML(order.customer_name || "Khách vãng lai")}</td><td>${escapeHTML(formatOrderDate(order.created_at))}</td>${employeePortal ? "" : `<td>${formatCurrency(order.total_amount)}</td>`}<td><span class="admin-dashboard-status-badge">${status}</span></td><td><a href="${ordersPage}?order=${encodeURIComponent(order.id)}" aria-label="Xem đơn hàng ${id}">Xem</a></td></tr>`;
    }).join("")}</tbody></table></div>`;
  }

  // Dựng danh sách sản phẩm bán chạy từ số liệu tổng hợp.
  function renderBestSellers(node, products) {
    if (!Array.isArray(products) || !products.length) {
      node.innerHTML = '<p class="admin-dashboard-empty">Chưa có sản phẩm bán trong các đơn hoàn thành của khoảng thời gian này.</p>';
      return;
    }
    node.innerHTML = `<div class="admin-dashboard-table-wrap"><table class="admin-dashboard-table admin-dashboard-product-table"><thead><tr><th>Sản phẩm</th><th>Đã bán</th>${employeePortal ? "" : "<th>Giá trị dòng hàng</th>"}</tr></thead><tbody>${products.map((product) => {
      const image = getProductImageUrl(product.image);
      return `<tr><td><span class="admin-dashboard-product"><span class="admin-dashboard-product-image">${image ? `<img src="${escapeHTML(image)}" alt="" loading="lazy" data-dashboard-image />` : "❋"}</span><span>${escapeHTML(product.name || "Sản phẩm đã lưu trong đơn")}</span></span></td><td>${validCount(product.quantity_sold).toLocaleString("vi-VN")}</td>${employeePortal ? "" : `<td>${formatCurrency(product.sales_value)}</td>`}</tr>`;
    }).join("")}</tbody></table></div>`;
    node.querySelectorAll("[data-dashboard-image]").forEach((image) => image.addEventListener("error", () => {
      image.hidden = true;
      image.parentElement.textContent = "❋";
    }, { once: true }));
  }

  // Tải dữ liệu bảng tổng quan theo bộ lọc và cổng của tài khoản hiện tại.
  async function loadDashboard() {
    const request = ++requestNumber;
    loading = true;
    loadError = "";
    showFeedback("");
    render();
    try {
      const query = fromDate && toDate ? `?${new URLSearchParams({ from: fromDate, to: toDate })}` : "";
      const result = await apiRequest(endpoint + query, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (request !== requestNumber) return;
      if (!result || result.success !== true || !result.stats || !result.period?.from || !result.period?.to || !Array.isArray(result.series)) {
        throw new Error("Không thể tải dữ liệu thống kê.");
      }
      dashboardData = result;
    } catch (error) {
      if (request !== requestNumber) return;
      if (error.status === 401) {
        window.location.replace(`${loginPage}&session=expired`);
        return;
      }
      loadError = error.message || "Không thể tải số liệu tổng quan.";
    } finally {
      if (request === requestNumber) {
        loading = false;
        render();
      }
    }
  }

  // Tính khoảng ngày cho lựa chọn thời gian nhanh.
  function presetRange(value) {
    if (value === "all") {
      fromDate = undefined;
      toDate = undefined;
      return;
    }
    toDate = vietnamOrderDay(new Date());
    const start = new Date(toDate + "T00:00:00Z");
    if (value === "month") start.setUTCDate(1);
    if (value !== "today" && value !== "month") {
      start.setUTCDate(start.getUTCDate() - (Number(value) - 1));
    }
    fromDate = start.toISOString().slice(0, 10);
    customRange.querySelector("[data-dashboard-from]").value = fromDate;
    customRange.querySelector("[data-dashboard-to]").value = toDate;
  }

  periodSelect.addEventListener("change", () => {
    const custom = periodSelect.value === "custom";
    customRange.hidden = !custom;
    if (!custom) {
      presetRange(periodSelect.value);
      loadDashboard();
    } else if (dashboardData) {
      customRange.querySelector("[data-dashboard-from]").value = dashboardData.period.from;
      customRange.querySelector("[data-dashboard-to]").value = dashboardData.period.to;
    }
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
