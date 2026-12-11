// Kiểm tra xóa Variant và bảo vệ dữ liệu đơn hàng, giỏ hàng, kho liên quan.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const express = require("express");
const { test } = require("node:test");
const { createVariantComboRouter } = require("../variant-combo-routes");

const referenceConstraints = [
  ["product_variant_option_values", "fk_product_variant_option_variant_product"],
  ["cart_items", "fk_cart_items_variant"],
  ["order_items", "fk_order_items_variant"],
  ["inventory_movements", "fk_inventory_movements_variant"],
];
const requiredColumns = {
  product_variants: ["id", "product_id", "sku", "combination_hash", "is_default", "is_active"],
  products: ["id"],
  product_variant_option_values: ["variant_id", "product_id"],
  cart_items: ["variant_id", "product_id"],
  order_items: ["variant_id", "product_id"],
  inventory_movements: ["variant_id", "product_id"],
};

// Dựng dữ liệu tham chiếu dùng để kiểm tra ràng buộc xóa Variant.
function makeReferenceRows() {
  return referenceConstraints.flatMap(([table, constraint]) => [
    {
      TABLE_NAME: table,
      CONSTRAINT_NAME: constraint,
      COLUMN_NAME: "variant_id",
      REFERENCED_TABLE_NAME: "product_variants",
      REFERENCED_COLUMN_NAME: "id",
      ORDINAL_POSITION: 1,
      DELETE_RULE: "RESTRICT",
    },
    {
      TABLE_NAME: table,
      CONSTRAINT_NAME: constraint,
      COLUMN_NAME: "product_id",
      REFERENCED_TABLE_NAME: "product_variants",
      REFERENCED_COLUMN_NAME: "product_id",
      ORDINAL_POSITION: 2,
      DELETE_RULE: "RESTRICT",
    },
  ]);
}

// Mô phỏng truy vấn và giao dịch của các nhánh xóa Variant.
function makePool({
  variant = {
    id: 55,
    product_id: 7,
    sku: "VAR-55",
    combination_hash: Buffer.alloc(32, 1),
    is_default: 0,
    is_active: 1,
  },
  variants = null,
  references = {},
  missingConstraint = null,
  mappingDeleteAffectedRows,
} = {}) {
  const state = {
    beginCount: 0,
    commitCount: 0,
    rollbackCount: 0,
    deleteCalls: 0,
    deleteParams: null,
    mappingDeleteCalls: 0,
    mappingDeleteParams: null,
    getConnectionCount: 0,
  };
  const allVariants = variants || (variant ? [
    variant,
    {
      id: 56,
      product_id: variant.product_id,
      is_default: 1,
      is_active: 1,
    },
  ] : []);
  const columns = Object.entries(requiredColumns).flatMap(([table, names]) =>
    names.map((column) => ({ TABLE_NAME: table, COLUMN_NAME: column })),
  );
  const foreignKeys = makeReferenceRows().filter(
    (row) => row.CONSTRAINT_NAME !== missingConstraint,
  );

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
      if (query.includes("information_schema.columns")) return [columns];
      if (query.includes("information_schema.key_column_usage")) return [foreignKeys];
      if (query.startsWith("select id, product_id from product_variants where id = ?")) {
        return [[variant ? { id: variant.id, product_id: variant.product_id } : undefined].filter(Boolean)];
      }
      if (query.startsWith("select id from products where id = ? for update")) {
        return [[{ id: params[0] }]];
      }
      if (query.startsWith("select id, product_id, sku, combination_hash, is_default, is_active")) {
        return [[variant]];
      }
      if (query.startsWith("select count(*) as total from")) {
        const table = /from `([^`]+)`/.exec(query)?.[1];
        return [[{ total: Number(references[table] || 0) }]];
      }
      if (query.startsWith("select id, is_default, is_active from product_variants")) {
        return [allVariants];
      }
      if (query.startsWith("delete from product_variant_option_values")) {
        state.mappingDeleteCalls += 1;
        state.mappingDeleteParams = params;
        return [{ affectedRows: mappingDeleteAffectedRows ?? Number(references.product_variant_option_values || 0) }];
      }
      if (query.startsWith("delete from product_variants")) {
        state.deleteCalls += 1;
        state.deleteParams = params;
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected mock query: ${sql}`);
    },
  };

  const pool = {
    async execute() {
      return [[
        { TABLE_NAME: "product_option_groups" },
        { TABLE_NAME: "product_option_values" },
        { TABLE_NAME: "product_variants" },
        { TABLE_NAME: "product_variant_option_values" },
      ]];
    },
    async getConnection() {
      state.getConnectionCount += 1;
      return connection;
    },
  };
  return { pool, state };
}

// Gọi API xóa Variant với dữ liệu giả của từng tình huống.
async function requestDelete(options = {}) {
  const { pool, state } = makePool(options);
  const app = express();
  // Gắn các API phân loại và truyền vào middleware xác thực, phân quyền hiện có.
  app.use(createVariantComboRouter({
    pool,
    authenticate(req, res, next) {
      const role = req.headers.authorization === "Bearer admin"
        ? "admin"
        : req.headers.authorization === "Bearer employee"
          ? "employee"
          : null;
      if (!role) return res.status(401).json({ success: false });
      req.user = { role };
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
  try {
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port: server.address().port,
        path: "/api/admin/variants/55",
        method: "DELETE",
        headers: options.authorization ? { Authorization: options.authorization } : { Authorization: "Bearer admin" },
      }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      });
      request.on("error", reject);
      request.end();
    });
    return { ...response, state };
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("refuses deletion of a LEGACY Variant", async () => {
  const result = await requestDelete({
    variant: {
      id: 55,
      product_id: 7,
      sku: "LEGACY-7",
      combination_hash: crypto.createHash("sha256").update("variant-options:v1|").digest(),
      is_default: 1,
      is_active: 1,
    },
    variants: [{
      id: 55,
      product_id: 7,
      is_default: 1,
      is_active: 1,
    }],
  });
  assert.equal(result.status, 409);
  assert.match(result.body.message, /LEGACY/);
  assert.equal(result.state.deleteCalls, 0);
  assert.equal(result.state.rollbackCount, 1);
});

test("recognizes the LEGACY backfill signature beyond the SKU prefix", async () => {
  const result = await requestDelete({
    variant: {
      id: 55,
      product_id: 7,
      sku: "VAR-55",
      combination_hash: crypto.createHash("sha256").update("variant-options:v1|").digest(),
      is_default: 1,
      is_active: 1,
    },
    variants: [{
      id: 55,
      product_id: 7,
      is_default: 1,
      is_active: 1,
    }],
  });
  assert.equal(result.status, 409);
  assert.match(result.body.message, /LEGACY/);
  assert.equal(result.state.deleteCalls, 0);
});

test("refuses deletion of the only default Variant", async () => {
  const result = await requestDelete({
    variant: { id: 55, product_id: 7, sku: "VAR-55", combination_hash: Buffer.alloc(32, 1), is_default: 1, is_active: 1 },
    variants: [{ id: 55, product_id: 7, is_default: 1, is_active: 1 }],
  });
  assert.equal(result.status, 409);
  assert.match(result.body.message, /mặc định/);
  assert.equal(result.state.deleteCalls, 0);
});

test("refuses deletion of the last Variant", async () => {
  const result = await requestDelete({
    variant: { id: 55, product_id: 7, sku: "VAR-55", combination_hash: Buffer.alloc(32, 1), is_default: 0, is_active: 1 },
    variants: [{ id: 55, product_id: 7, is_default: 0, is_active: 1 }],
  });
  assert.equal(result.status, 409);
  assert.match(result.body.message, /cuối cùng/);
  assert.equal(result.state.deleteCalls, 0);
});

for (const [table, label] of [
  ["order_items", "order"],
  ["cart_items", "cart"],
  ["inventory_movements", "inventory history"],
]) {
  test(`refuses deletion when ${label} references the Variant`, async () => {
    const result = await requestDelete({ references: { [table]: 1 } });
    assert.equal(result.status, 409);
    assert.equal(result.state.deleteCalls, 0);
    assert.equal(result.state.rollbackCount, 1);
  });
}

test("removes a Variant's option mappings transactionally before deleting the Variant", async () => {
  const result = await requestDelete({ references: { product_variant_option_values: 2 } });
  assert.equal(result.status, 200);
  assert.equal(result.state.mappingDeleteCalls, 1);
  assert.deepEqual(result.state.mappingDeleteParams, [55, 7]);
  assert.equal(result.state.deleteCalls, 1);
  assert.equal(result.state.commitCount, 1);
});

test("rolls back if it cannot confirm removal of all option mappings", async () => {
  const result = await requestDelete({
    references: { product_variant_option_values: 2 },
    mappingDeleteAffectedRows: 1,
  });
  assert.equal(result.status, 409);
  assert.equal(result.state.deleteCalls, 0);
  assert.equal(result.state.rollbackCount, 1);
});

test("deletes an unreferenced ordinary Variant while preserving its ID", async () => {
  const result = await requestDelete();
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.state.deleteCalls, 1);
  assert.deepEqual(result.state.deleteParams, [55, 7]);
  assert.equal(result.state.commitCount, 1);
  assert.equal(result.state.rollbackCount, 0);
});

test("returns not found for a non-existent Variant ID", async () => {
  const result = await requestDelete({ variant: null });
  assert.equal(result.status, 404);
  assert.equal(result.state.deleteCalls, 0);
});

test("refuses deletion when a required reference constraint cannot be verified", async () => {
  const result = await requestDelete({ missingConstraint: "fk_order_items_variant" });
  assert.equal(result.status, 503);
  assert.match(result.body.message, /chưa xóa/);
  assert.equal(result.state.deleteCalls, 0);
  assert.equal(result.state.rollbackCount, 1);
});

test("rejects a non-Admin before opening a database connection", async () => {
  const result = await requestDelete({ authorization: "Bearer employee" });
  assert.equal(result.status, 403);
  assert.equal(result.state.getConnectionCount, 0);
  assert.equal(result.state.deleteCalls, 0);
});
