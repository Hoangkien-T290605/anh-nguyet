// Kiểm thử cấu trúc Excel, bộ lọc, kiểu ô và thống kê tồn kho sản phẩm.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { buildProductWorkbook, parseExportQuery, readProductExport } = require("../product-export");

const timestamp = 1797008400;
const data = {
  products: [
    { id: "001", name: "=Ánh trăng", category: "Trà", description: "=1+1", price: 20,
      stock: 99, active: 1, featured: 1, image: "https://example.com/a",
      product_details: { manufacturer: "Cần Thơ" }, export_created: timestamp },
    { id: 2, name: "Bánh", category: "Trà", price: 50, stock: 2, active: 0 },
  ],
  variants: [
    { id: 11, product_id: "001", sku: "0002", options: [], price: 25, stock: 3, is_default: 1, is_active: 1 },
    { id: 12, product_id: "001", sku: "0003", options: [{ option_name: "Vị", option_value: "Mật ong" }],
      price: 100, stock: 0, is_default: 0, is_active: 0 },
  ],
  categories: [{ id: 1, name: "Trà" }, { id: 2, name: "Danh mục trống" }],
};
async function loadWorkbook(query, input = data) {
  const buffer = await buildProductWorkbook(input, parseExportQuery(query), {
    actor: "Quản trị viên", moment: new Date("2026-12-10T18:00:00Z"),
    imageOrigins: { uploads: "http://localhost:5000", frontend: "https://example.com" },
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

test("mặc định xuất 4 sheet, giá và tồn dạng số, mã và văn bản giữ nguyên", async () => {
  const workbook = await loadWorkbook({});
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name),
    ["Tổng quan", "Sản phẩm", "Phân loại sản phẩm", "Danh mục"]);
  const overview = workbook.getWorksheet("Tổng quan");
  assert.equal(overview.getCell("C2").value.toISOString(), "2026-12-11T00:00:00.000Z");
  assert.equal(overview.getCell("F9").value, 5);
  assert.equal(overview.getCell("F11").value, 1);
  assert.equal(overview.getCell("F12").value, 175);
  const products = workbook.getWorksheet("Sản phẩm");
  assert.equal(products.getCell("B2").value, "001");
  assert.equal(products.getCell("F2").value, "=1+1");
  assert.equal(products.getCell("F2").type, ExcelJS.ValueType.String);
  assert.deepEqual(["G2", "H2", "I2", "J2", "K2"].map((cell) => products.getCell(cell).value), [20, 25, 25, 3, 2]);
  assert.equal(products.getCell("O2").hyperlink, "https://example.com/a");
  assert.equal(products.views[0].ySplit, 1);
  assert.equal(products.autoFilter, "A1:Q3");
  assert.equal(products.conditionalFormattings.length, 1);
  const variants = workbook.getWorksheet("Phân loại sản phẩm");
  assert.equal(variants.getCell("E2").value, "0002");
  assert.equal(variants.getCell("F2").value, null);
  assert.equal(variants.getCell("G3").value, "Vị: Mật ong");
  assert.equal(workbook.getWorksheet("Danh mục").getCell("E3").value, 0);
  assert.equal(workbook.getWorksheet("Danh mục").getCell("J2").value, null);
});

test("sản phẩm chỉ có phân loại mặc định hết hàng dùng tồn và giá của phân loại", async () => {
  const workbook = await loadWorkbook({}, {
    products: [{ ...data.products[0], image: "/uploads/products/a.jpg" }],
    variants: [{ ...data.variants[0], stock: 0 }],
    categories: data.categories,
  });
  const products = workbook.getWorksheet("Sản phẩm");
  assert.deepEqual(["H2", "I2", "J2", "K2"].map((cell) => products.getCell(cell).value), [25, 25, 0, 1]);
  assert.equal(products.getCell("O2").hyperlink, "http://localhost:5000/uploads/products/a.jpg");
  assert.equal(workbook.getWorksheet("Tổng quan").getCell("F10").value, 1);
  assert.equal(workbook.getWorksheet("Tổng quan").getCell("F12").value, 0);
});

test("kiểm tra tham số và chọn sheet theo thứ tự báo cáo, kể cả khi không có kết quả", async () => {
  for (const input of [{ sheets: "" }, { sheets: "products,products" }, { sheets: "other" },
    { scope: "constructor" }, { scope: ["active", "all"] }, { status: "other" }, { page: "1" }]) {
    assert.equal(parseExportQuery(input), null);
  }
  const workbook = await loadWorkbook({ scope: "filtered", sheets: "categories,products" },
    { products: [], variants: [], categories: data.categories });
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["Sản phẩm", "Danh mục"]);
  for (const sheet of workbook.worksheets) assert.equal(sheet.actualRowCount, 1);
  const categoryOnly = await loadWorkbook({ scope: "inactive", sheets: "categories" });
  assert.equal(categoryOnly.worksheets.length, 1);
  assert.equal(categoryOnly.worksheets[0].actualRowCount, 2);
});

test("đọc theo ảnh chụp chỉ đọc, ràng buộc danh mục và tìm từ khóa không dấu", async () => {
  const calls = [];
  const replies = [data.products];
  const connection = {
    query: async (sql) => calls.push(sql),
    execute: async (sql, params) => { calls.push([sql, params]); return [replies.shift()]; },
    commit: async () => calls.push("commit"),
    rollback: async () => calls.push("rollback"),
    release: () => calls.push("release"),
  };
  const filters = parseExportQuery({ scope: "filtered", status: "active", category: "Trà", search: "anh trang" });
  const result = await readProductExport({ getConnection: async () => connection }, filters, {});
  assert.equal(calls[1], "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
  assert.match(calls[2][0], /p.active = \? AND BINARY p.category = BINARY \?/);
  assert.deepEqual(calls[2][1], [1, "Trà"]);
  assert.deepEqual(result.products.map((row) => row.id), ["001"]);
  assert.deepEqual(calls.slice(-2), ["commit", "release"]);
});
