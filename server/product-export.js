// Đọc danh mục sản phẩm từ một ảnh chụp MySQL và tạo báo cáo Excel cho quản trị viên.
const ExcelJS = require("exceljs");

const MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const scopes = {
  all: "Tất cả sản phẩm", filtered: "Sản phẩm theo bộ lọc hiện tại",
  active: "Sản phẩm đang kinh doanh", inactive: "Sản phẩm ngừng kinh doanh",
};
const sheetNames = {
  overview: "Tổng quan", products: "Sản phẩm", variants: "Phân loại sản phẩm", categories: "Danh mục",
};
const money = '#,##0.##" ₫"';
const integer = "#,##0";
const date = "dd/mm/yyyy";
const dateTime = "dd/mm/yyyy hh:mm:ss";
const statusText = (active) => active ? "Đang kinh doanh" : "Ngừng kinh doanh";
const yesNo = (value) => value ? "Có" : "Không";
const normalize = (value) => String(value ?? "").toLocaleLowerCase("vi").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").trim();

// Kiểm tra phạm vi, danh sách sheet và bộ lọc trước khi mở kết nối.
function parseExportQuery(query) {
  const allowed = ["scope", "sheets", "search", "category", "status"];
  if (Object.entries(query).some(([key, value]) =>
    !allowed.includes(key) || typeof value !== "string" || value.length > 500)) return null;
  const { scope = "all", sheets = Object.keys(sheetNames).join(","), search = "", category = "", status = "all" } = query;
  const selected = sheets.split(",");
  if (!Object.hasOwn(scopes, scope) || !["all", "active", "inactive"].includes(status) ||
      selected.some((key) => !Object.hasOwn(sheetNames, key)) ||
      new Set(selected).size !== selected.length) return null;
  return { scope, sheets: selected, search, category, status: scope === "filtered" ? status : scope };
}

// Các truy vấn theo lô dùng chung giao dịch chỉ đọc và điều kiện SQL có tham số.
async function readProductExport(pool, filters, schema) {
  const connection = await pool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const conditions = [];
    const params = [];
    if (filters.status !== "all") {
      conditions.push("p.active = ?");
      params.push(filters.status === "active" ? 1 : 0);
    }
    if (filters.scope === "filtered" && filters.category) {
      conditions.push("BINARY p.category = BINARY ?");
      params.push(filters.category);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const timestamps = (alias) => `UNIX_TIMESTAMP(${alias}.created_at) AS export_created,
      UNIX_TIMESTAMP(${alias}.updated_at) AS export_updated`;
    const [rows] = await connection.execute(
      `SELECT p.id, p.name, p.category, p.description, p.price, p.stock, p.featured, p.active, p.image,
       ${schema.details ? "p.product_details," : ""} ${timestamps("p")}
       FROM products p ${where} ORDER BY p.created_at DESC, p.id`, params);
    const search = filters.scope === "filtered" ? normalize(filters.search) : "";
    const products = rows.filter((row) => !search ||
      [row.name, row.category, row.id].some((value) => normalize(value).includes(search)));
    const productIds = new Set(products.map((row) => String(row.id)));
    const variants = [];
    if (schema.variants && products.length) {
      const [variantRows] = await connection.execute(
        `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.image, v.is_default, v.is_active,
         ${timestamps("v")} FROM product_variants v INNER JOIN products p ON p.id = v.product_id
         ${where} ORDER BY v.product_id, v.is_default DESC, v.id`, params);
      const variantsById = new Map();
      for (const row of variantRows) {
        if (!productIds.has(String(row.product_id))) continue;
        row.options = [];
        variants.push(row);
        variantsById.set(String(row.id), row);
      }
      const [options] = await connection.execute(
        `SELECT mapping.variant_id, option_group.name AS option_name, option_values.value AS option_value
         FROM product_variant_option_values mapping
         INNER JOIN product_option_groups option_group ON option_group.id = mapping.option_group_id
         INNER JOIN product_option_values option_values ON option_values.id = mapping.option_value_id
         INNER JOIN products p ON p.id = mapping.product_id
         ${where} ORDER BY mapping.variant_id, option_group.sort_order, option_group.id`, params);
      for (const option of options) variantsById.get(String(option.variant_id))?.options.push(option);
    }
    const [categories] = schema.categories ? await connection.execute(
      `SELECT c.id, c.name, c.description, ${timestamps("c")} FROM categories c ORDER BY c.name, c.id`) : [[]];
    await connection.commit();
    return { products, variants, categories };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Tính tồn và giá trị theo từng phân loại, hoặc theo sản phẩm cũ chưa có phân loại.
function summarize(data, scope) {
  const variantsByProduct = new Map();
  for (const variant of data.variants) {
    const key = String(variant.product_id);
    if (!variantsByProduct.has(key)) variantsByProduct.set(key, []);
    variantsByProduct.get(key).push(variant);
  }
  const totals = () => ({ count: 0, active: 0, featured: 0, variants: 0, stock: 0, out: 0, valueCents: 0 });
  const overall = totals();
  const byCategory = new Map();
  const valueCents = (row) => Number(row.stock) * Math.round(Number(row.price) * 100);
  const products = data.products.map((row) => {
    const variants = variantsByProduct.get(String(row.id)) || [];
    const prices = variants.filter((variant) => variant.is_active && variant.price != null)
      .map((variant) => Number(variant.price));
    const stock = variants.length ? variants.reduce((sum, { stock }) => sum + Number(stock), 0) : Number(row.stock);
    const value = variants.length ? variants.reduce((sum, variant) => sum + valueCents(variant), 0) : valueCents(row);
    if (!byCategory.has(row.category)) byCategory.set(row.category, totals());
    for (const stats of [overall, byCategory.get(row.category)]) {
      stats.count++;
      stats.active += Number(Boolean(row.active));
      stats.featured += Number(Boolean(row.featured));
      stats.variants += variants.length;
      stats.stock += stock;
      stats.out += Number(stock === 0);
      stats.valueCents += value;
    }
    return { ...row, stock, variantCount: variants.length,
      min: prices.length ? Math.min(...prices) : null, max: prices.length ? Math.max(...prices) : null };
  });
  const categories = data.categories.filter((row) => scope === "all" || byCategory.has(row.name))
    .map((row) => ({ ...row, stats: byCategory.get(row.name) || totals() }));
  const categoryNames = new Set(data.categories.map((row) => row.name));
  const uncatalogued = [...byCategory].filter(([name]) => !categoryNames.has(name))
    .map(([name, stats]) => ({ name, stats }));
  return { products, categories, overall, uncatalogued };
}

// Dùng giá trị ngày Excel kiểu số với giờ Việt Nam, độc lập múi giờ máy chủ.
const vietnamDate = (epochMs) => new Date(epochMs + 7 * 3600000);
const rowDate = (seconds) => seconds == null ? null : vietnamDate(Number(seconds) * 1000);
const dates = (row) => [rowDate(row.export_created), rowDate(row.export_updated)];
const formatDay = (moment) => vietnamDate(moment.getTime()).toISOString().slice(0, 10);

// Chỉ tạo liên kết cho URL HTTP(S); văn bản nhập liệu luôn ghi như chuỗi Excel.
function imageCell(source, { frontend, uploads } = {}) {
  if (!source) return null;
  try {
    const isUpload = /^\/?uploads\//i.test(source);
    const base = isUpload ? uploads : frontend;
    const asset = !isUpload && !source.includes("/") && !source.includes(":")
      ? `images/products/${encodeURIComponent(source)}` : source;
    const url = new URL(asset, base || undefined);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
      return { text: source, hyperlink: url.href };
    }
  } catch {}
  return source;
}

const navy = "FF172840";
const gold = "FFFFD98B";
const cream = "FFFFF7E8";
const fill = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });

// Tạo bảng có tiêu đề cố định, bộ lọc, kiểu in và định dạng kiểu dữ liệu.
function makeSheet(workbook, name, columns, header = 1, orientation = "landscape") {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: header }],
    pageSetup: { paperSize: 9, orientation, fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      printTitlesRow: `${header}:${header}` },
  });
  sheet.columns = columns.map(([, width]) => ({ width }));
  const title = sheet.getRow(header);
  title.values = columns.map(([label]) => label);
  title.height = 33;
  title.eachCell((cell) => {
    cell.fill = fill(navy);
    cell.font = { bold: true, color: { argb: gold } };
    cell.alignment = { vertical: "middle", wrapText: true };
  });
  return sheet;
}

function writeTable(sheet, columns, rows, header = 1) {
  rows.forEach((values, index) => {
    const row = sheet.getRow(header + index + 1);
    row.values = values;
    let lines = 1;
    values.forEach((value, column) => {
      const cell = row.getCell(column + 1);
      cell.fill = fill(index % 2 ? cream : "FFFFFFFF");
      cell.border = { bottom: { style: "hair", color: { argb: "FFC8B99C" } } };
      cell.alignment = { vertical: "top", wrapText: true };
      cell.numFmt = columns[column][2] || "General";
      if (value?.hyperlink) cell.font = { color: { argb: "FF1E5AA4" }, underline: true };
      const text = typeof value === "string" ? value : value?.text;
      if (text) lines = Math.max(lines, text.split(/\r?\n/).reduce((count, line) =>
        count + Math.max(1, Math.ceil(line.length / Math.max(1, columns[column][1] - 3))), 0));
    });
    row.height = Math.min(405, lines * 16 + 4);
  });
  sheet.autoFilter = { from: { row: header, column: 1 }, to: { row: header + rows.length, column: columns.length } };
}

// Tô màu cả dòng khi hết hàng hoặc ngừng kinh doanh.
function flagRows(sheet, length, end, stock, status) {
  if (!length) return;
  sheet.addConditionalFormatting({
    ref: `A2:${end}${length + 1}`,
    rules: [{ type: "expression", formulae: [`OR($${stock}2=0,$${status}2="Ngừng kinh doanh")`],
      style: { fill: fill("FFFCE2DE"), font: { color: { argb: "FF8A231A" } } } }],
  });
}

const overviewColumns = [["STT", 8], ["Danh mục", 34], ["Số sản phẩm", 18, integer],
  ["Số phân loại", 18, integer], ["Tổng tồn kho", 18, integer], ["Giá trị tồn kho theo giá bán", 30, money]];
const productColumns = [["STT", 8], ["Mã sản phẩm", 15, "@"], ["Tên sản phẩm", 34], ["Mã danh mục", 15, "@"],
  ["Tên danh mục", 26], ["Mô tả sản phẩm", 65], ["Giá bán", 18, money], ["Giá bán thấp nhất", 19, money],
  ["Giá bán cao nhất", 19, money], ["Tổng số lượng tồn kho", 20, integer], ["Số lượng phân loại", 18, integer],
  ["Nơi bán", 24], ["Sản phẩm nổi bật", 16], ["Trạng thái kinh doanh", 23], ["Đường dẫn hình ảnh", 42],
  ["Ngày tạo", 23, dateTime], ["Ngày cập nhật", 23, dateTime]];
const variantColumns = [["STT", 8], ["Mã phân loại", 15, "@"], ["Mã sản phẩm", 15, "@"], ["Tên sản phẩm", 34],
  ["SKU", 26, "@"], ["Tên phân loại", 24], ["Thuộc tính phân loại", 38], ["Giá bán", 18, money],
  ["Số lượng tồn kho", 18, integer], ["Phân loại mặc định", 18], ["Trạng thái kinh doanh", 23],
  ["Đường dẫn hình ảnh", 42], ["Ngày tạo", 23, dateTime], ["Ngày cập nhật", 23, dateTime]];
const categoryColumns = [["STT", 8], ["Mã danh mục", 15, "@"], ["Tên danh mục", 30], ["Mô tả danh mục", 48],
  ["Tổng số sản phẩm", 18, integer], ["Số sản phẩm đang kinh doanh", 23, integer],
  ["Số sản phẩm ngừng kinh doanh", 23, integer], ["Tổng số phân loại", 18, integer],
  ["Tổng số lượng tồn kho", 20, integer], ["Trạng thái danh mục", 23], ["Ngày tạo", 23, dateTime],
  ["Ngày cập nhật", 23, dateTime]];

function writeOverview(workbook, data, summary, filters, actor, moment) {
  const header = 15;
  const sheet = makeSheet(workbook, sheetNames.overview, overviewColumns, header);
  const { overall, categories, uncatalogued } = summary;
  sheet.mergeCells("A1:F1");
  const title = sheet.getCell("A1");
  title.value = "ÁNH NGUYỆT – BÁO CÁO DỮ LIỆU SẢN PHẨM";
  title.font = { size: 19, bold: true, color: { argb: gold } };
  title.fill = fill(navy);
  title.alignment = { vertical: "middle", horizontal: "center" };
  sheet.getRow(1).height = 38;
  const local = vietnamDate(moment.getTime());
  const localDay = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const scope = filters.scope === "filtered"
    ? [scopes.filtered, filters.search && `Từ khóa: ${filters.search}`,
      filters.category && `Danh mục: ${filters.category}`,
      filters.status !== "all" && statusText(filters.status === "active")].filter(Boolean).join(" · ")
    : scopes[filters.scope];
  const sections = [
    [["Ngày xuất báo cáo", localDay, date], ["Thời gian xuất báo cáo", local, "hh:mm:ss"],
      ["Người thực hiện xuất báo cáo", actor]],
    [["Tổng số sản phẩm", overall.count], ["Tổng số sản phẩm đang kinh doanh", overall.active],
      ["Tổng số sản phẩm ngừng kinh doanh", overall.count - overall.active], ["Tổng số sản phẩm nổi bật", overall.featured],
      ["Tổng số phân loại sản phẩm", overall.variants], ["Tổng số danh mục", categories.length],
      ["Tổng số lượng tồn kho", overall.stock], ["Tổng số sản phẩm hết hàng", overall.out],
      ["Tổng số phân loại hết hàng", data.variants.filter((row) => Number(row.stock) === 0).length],
      ["Tổng giá trị tồn kho tính theo giá bán", overall.valueCents / 100, money]],
  ];
  sections.forEach((items, group) => items.forEach(([label, value, format], index) => {
    const row = index + (group ? 3 : 2);
    const columns = group ? ["D", "E", "F"] : ["A", "B", "C"];
    sheet.mergeCells(`${columns[0]}${row}:${columns[1]}${row}`);
    const labelCell = sheet.getCell(`${columns[0]}${row}`);
    labelCell.value = label;
    labelCell.font = { bold: true, color: { argb: navy } };
    labelCell.fill = fill(cream);
    labelCell.alignment = { wrapText: true, vertical: "middle" };
    const valueCell = sheet.getCell(`${columns[2]}${row}`);
    valueCell.value = value;
    valueCell.alignment = { wrapText: true, vertical: "middle" };
    valueCell.numFmt = format || (group ? integer : "General");
    sheet.getRow(row).height = Math.max(sheet.getRow(row).height || 0,
      typeof value === "string" ? 16 * Math.max(2, Math.ceil(value.length / 16)) : 31);
  }));
  sheet.mergeCells("A13:B13");
  sheet.mergeCells("C13:F13");
  const scopeLabel = sheet.getCell("A13");
  scopeLabel.value = "Phạm vi dữ liệu được xuất";
  scopeLabel.font = { bold: true, color: { argb: navy } };
  scopeLabel.fill = fill(cream);
  scopeLabel.alignment = { wrapText: true, vertical: "middle" };
  sheet.getCell("C13").value = scope;
  sheet.getCell("C13").alignment = { wrapText: true, vertical: "middle" };
  sheet.getRow(13).height = Math.min(405, Math.max(25, 16 * Math.ceil(scope.length / 72) + 4));
  writeTable(sheet, overviewColumns, [...categories, ...uncatalogued].map(({ name, stats }, index) =>
    [index + 1, name || "Không có danh mục", stats.count, stats.variants, stats.stock, stats.valueCents / 100]), header);
}

// Ghi từng sheet được chọn theo thứ tự cố định của báo cáo.
async function buildProductWorkbook(data, filters, { actor, moment, imageOrigins }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Ánh Nguyệt";
  workbook.created = moment;
  const summary = summarize(data, filters.scope);
  const categoryByName = new Map(data.categories.map((row) => [row.name, row]));
  const productById = new Map(data.products.map((row) => [String(row.id), row]));
  const selected = new Set(filters.sheets);
  if (selected.has("overview")) writeOverview(workbook, data, summary, filters, actor, moment);
  if (selected.has("products")) {
    const sheet = makeSheet(workbook, sheetNames.products, productColumns);
    writeTable(sheet, productColumns, summary.products.map((row, index) => {
      const details = typeof row.product_details === "string" ? JSON.parse(row.product_details) : row.product_details;
      const category = categoryByName.get(row.category);
      return [index + 1, String(row.id), row.name, category ? String(category.id) : null,
        row.category, row.description, Number(row.price), row.min, row.max, row.stock, row.variantCount,
        typeof details?.manufacturer === "string" ? details.manufacturer : null, yesNo(row.featured),
        statusText(row.active), imageCell(row.image, imageOrigins), ...dates(row)];
    }));
    flagRows(sheet, summary.products.length, "Q", "J", "N");
  }
  if (selected.has("variants")) {
    const sheet = makeSheet(workbook, sheetNames.variants, variantColumns);
    writeTable(sheet, variantColumns, data.variants.map((row, index) =>
      [index + 1, String(row.id), String(row.product_id), productById.get(String(row.product_id)).name,
        row.sku, null,
        row.options.map((option) => `${option.option_name}: ${option.option_value}`).join(" · ") || null,
        Number(row.price), Number(row.stock), yesNo(row.is_default), statusText(row.is_active),
        imageCell(row.image, imageOrigins), ...dates(row)]));
    flagRows(sheet, data.variants.length, "N", "I", "K");
  }
  if (selected.has("categories")) {
    const sheet = makeSheet(workbook, sheetNames.categories, categoryColumns);
    writeTable(sheet, categoryColumns, summary.categories.map(({ stats, ...row }, index) =>
      [index + 1, String(row.id), row.name, row.description, stats.count, stats.active, stats.count - stats.active,
        stats.variants, stats.stock, null, ...dates(row)]));
  }
  return workbook.xlsx.writeBuffer();
}

// Trả nội dung Excel trực tiếp sau khi hoàn tất, giữ phản hồi lỗi ở dạng JSON.
function createProductExportHandler(pool, getSchema, imageOrigins) {
  return async (req, res) => {
    const filters = parseExportQuery(req.query);
    if (!filters) return res.status(400).json({ success: false, message: "Phạm vi, bộ lọc hoặc danh sách sheet không hợp lệ." });
    try {
      const moment = new Date();
      const data = await readProductExport(pool, filters, getSchema());
      const buffer = await buildProductWorkbook(data, filters, { actor: req.user.email, moment, imageOrigins });
      res.set("Content-Disposition", `attachment; filename="AnhNguyet_DanhSachSanPham_${formatDay(moment)}.xlsx"`);
      res.set("Cache-Control", "no-store").type(MIME).send(Buffer.from(buffer));
    } catch (error) {
      console.error("Lỗi xuất Excel sản phẩm:", error.code || error.name);
      res.status(500).json({ success: false, message: "Không thể tạo báo cáo Excel sản phẩm. Vui lòng thử lại." });
    }
  };
}

module.exports = { buildProductWorkbook, createProductExportHandler, parseExportQuery, readProductExport };
