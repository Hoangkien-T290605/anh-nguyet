// Kiểm tra chỉ cập nhật giá của Variant LEGACY mặc định hợp lệ.
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { test } = require("node:test");
const { createVariantComboRouter } = require("../variant-combo-routes");

// Mô phỏng các Variant và ghi nhận thao tác giao dịch khi đồng bộ giá mặc định.
function makeDefaultPricePool(initialVariants) {
  const state = {
    variants: initialVariants.map((variant) => ({ ...variant })),
    updateCalls: [],
    beginCount: 0,
    commitCount: 0,
    rollbackCount: 0,
  };
  const connection = {
    async beginTransaction() {
      state.beginCount += 1;
    },
    async commit() {
      state.commitCount += 1;
    },
    async rollback() {
      state.rollbackCount += 1;
    },
    release() {},
    async execute(sql, params = []) {
      const query = sql.replace(/\s+/g, " ").trim().toLowerCase();
      if (query.startsWith("select id from products where id = ? for update")) {
        return params[0] === 10 ? [[{ id: 10 }]] : [[]];
      }
      if (query.startsWith("select id, sku, is_default, is_active from product_variants")) {
        return [state.variants.filter((variant) => variant.product_id === params[0])];
      }
      if (query.startsWith("update product_variants set price = ?")) {
        state.updateCalls.push({ sql, params: [...params] });
        const variant = state.variants.find((item) =>
          item.id === params[1] && item.product_id === params[2] &&
          item.is_default === 1 && item.is_active === 1,
        );
        if (variant) variant.price = params[0];
        return [{ affectedRows: variant ? 1 : 0 }];
      }
      throw new Error(`Unexpected mock connection query: ${sql}`);
    },
  };
  const pool = {
    async execute(sql, params = []) {
      const query = sql.replace(/\s+/g, " ").trim().toLowerCase();
      if (query.includes("information_schema.tables")) {
        return [[
          { TABLE_NAME: "product_option_groups" },
          { TABLE_NAME: "product_option_values" },
          { TABLE_NAME: "product_variants" },
          { TABLE_NAME: "product_variant_option_values" },
        ]];
      }
      if (query.startsWith("select id, product_id, sku, price, stock, image, is_default")) {
        return [state.variants.filter((variant) => variant.product_id === params[0])];
      }
      if (query.includes("from product_variant_option_values mapping")) return [[]];
      throw new Error(`Unexpected mock pool query: ${sql}`);
    },
    async getConnection() {
      return connection;
    },
  };
  return { pool, state };
}

// Mở máy chủ HTTP cục bộ với các route Variant và kết nối giả.
async function createTestServer(pool) {
  const app = express();
  // Giải mã phần thân JSON dùng chung cho các API nhận biểu mẫu.
  app.use(express.json());
  // Gắn các API phân loại và truyền vào middleware xác thực, phân quyền hiện có.
  app.use(createVariantComboRouter({
    pool,
    authenticate(req, res, next) {
      if (req.headers.authorization !== "Bearer admin") {
        return res.status(401).json({ success: false });
      }
      req.user = { role: "admin" };
      return next();
    },
    adminOnly(req, res, next) {
      if (req.user.role !== "admin") return res.status(403).json({ success: false });
      return next();
    },
    staffOnly(_req, _res, next) {
      return next();
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return server;
}

// Gọi route qua HTTP để kiểm tra mã trạng thái và dữ liệu trả về.
async function sendRequest(server, method, path, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path,
      method,
      headers: {
        Authorization: "Bearer admin",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
    }, (res) => {
      let responseBody = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { responseBody += chunk; });
      res.on("end", () => resolve({
        status: res.statusCode,
        body: JSON.parse(responseBody),
      }));
    });
    request.on("error", reject);
    if (body) request.write(JSON.stringify(body));
    request.end();
  });
}

// Cấp máy chủ và trạng thái giả cho từng ca, rồi đóng kết nối thử nghiệm.
async function withServer(variants, callback) {
  const { pool, state } = makeDefaultPricePool(variants);
  const server = await createTestServer(pool);
  try {
    return await callback(server, state);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("updates only the current LEGACY default Variant price", async () => {
  const original = {
    id: 501,
    product_id: 10,
    sku: "LEGACY-10",
    price: 25000,
    stock: 8,
    is_default: 1,
    is_active: 1,
  };
  await withServer([original], async (server, state) => {
    const response = await sendRequest(
      server,
      "PUT",
      "/api/admin/products/10/default-variant-price",
      { price: 31500 },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, { variant_id: 501, price: 31500 });
    assert.equal(state.variants[0].id, 501);
    assert.equal(state.variants[0].sku, "LEGACY-10");
    assert.equal(state.variants[0].stock, 8);
    assert.equal(state.variants[0].price, "31500");
    assert.equal(state.updateCalls.length, 1);
    assert.match(state.updateCalls[0].sql, /SET price = \?/);
    assert.doesNotMatch(state.updateCalls[0].sql, /SET[\s\S]*?\b(?:stock|sku)\s*=/i);
    assert.deepEqual(state.updateCalls[0].params, ["31500", 501, 10]);
    assert.equal(state.commitCount, 1);
    assert.equal(state.rollbackCount, 0);

    const reopened = await sendRequest(
      server,
      "GET",
      "/api/admin/products/10/variants",
    );
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.data[0].id, 501);
    assert.equal(reopened.body.data[0].price, 31500);
  });
});

test("refuses default-price updates when a real Variant exists", async () => {
  await withServer([
    {
      id: 501,
      product_id: 10,
      sku: "LEGACY-10",
      price: 25000,
      is_default: 0,
      is_active: 1,
    },
    {
      id: 502,
      product_id: 10,
      sku: "VAR-502",
      price: 40000,
      is_default: 1,
      is_active: 1,
    },
  ], async (server, state) => {
    const response = await sendRequest(
      server,
      "PUT",
      "/api/admin/products/10/default-variant-price",
      { price: 31500 },
    );
    assert.equal(response.status, 409);
    assert.equal(state.updateCalls.length, 0);
    assert.equal(state.rollbackCount, 1);
    assert.equal(state.variants[1].price, 40000);
  });
});

test("refuses default-price updates when no active default exists", async () => {
  await withServer([
    {
      id: 501,
      product_id: 10,
      sku: "LEGACY-10",
      price: 25000,
      is_default: 1,
      is_active: 0,
    },
  ], async (server, state) => {
    const response = await sendRequest(
      server,
      "PUT",
      "/api/admin/products/10/default-variant-price",
      { price: 31500 },
    );
    assert.equal(response.status, 409);
    assert.equal(state.updateCalls.length, 0);
    assert.equal(state.rollbackCount, 1);
  });
});

test("rejects attempts to include stock or SKU in the default-price request", async () => {
  await withServer([
    {
      id: 501,
      product_id: 10,
      sku: "LEGACY-10",
      price: 25000,
      stock: 8,
      is_default: 1,
      is_active: 1,
    },
  ], async (server, state) => {
    const response = await sendRequest(
      server,
      "PUT",
      "/api/admin/products/10/default-variant-price",
      { price: 31500, stock: 99, sku: "changed" },
    );
    assert.equal(response.status, 400);
    assert.equal(state.updateCalls.length, 0);
    assert.equal(state.rollbackCount, 0);
  });
});
