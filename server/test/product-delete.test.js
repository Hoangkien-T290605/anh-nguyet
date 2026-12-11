// Kiểm tra xóa sản phẩm, giữ lịch sử và chặn thao tác thiếu quyền.
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { test } = require("node:test");
const {
  deleteProductSafely,
  registerProductDeleteRoute,
} = require("../product-delete");

const relationSpecs = [
  ["user_cart_items", "product_id", "products", "id"],
  ["order_items", "product_id", "products", "id"],
  ["inventory_movements", "product_id", "products", "id"],
  ["product_images", "product_id", "products", "id"],
  ["product_option_groups", "product_id", "products", "id"],
  ["product_reviews", "product_id", "products", "id"],
  ["product_variants", "product_id", "products", "id"],
  ["product_attribute_values", "product_id", "products", "id"],
  ["user_favorites", "product_id", "products", "id"],
  ["cart_items", "product_id", "products", "id"],
  ["cart_items", "variant_id", "product_variants", "id"],
  ["order_items", "variant_id", "product_variants", "id"],
  ["inventory_movements", "variant_id", "product_variants", "id"],
  ["product_variant_option_values", "variant_id", "product_variants", "id"],
  ["product_variant_option_values", "product_id", "product_variants", "product_id"],
  ["product_variant_option_values", "option_value_id", "product_option_values", "id"],
  ["product_variant_option_values", "option_group_id", "product_option_values", "option_group_id"],
  ["product_variant_option_values", "product_id", "product_option_values", "product_id"],
  ["product_option_values", "option_group_id", "product_option_groups", "id"],
  ["product_option_values", "product_id", "product_option_groups", "product_id"],
];

const tableColumns = {
  products: ["id", "image", "active"],
  cart_items: ["product_id", "variant_id"],
  inventory_movements: ["product_id", "variant_id"],
  order_items: ["product_id", "variant_id"],
  product_attribute_values: ["product_id"],
  product_images: ["product_id", "image_url", "file_name"],
  product_option_groups: ["id", "product_id"],
  product_option_values: ["id", "product_id", "option_group_id"],
  product_reviews: ["product_id"],
  product_variant_option_values: ["product_id", "variant_id", "option_value_id", "option_group_id"],
  product_variants: ["id", "product_id"],
  user_cart_items: ["product_id"],
  user_favorites: ["product_id"],
};

// Tạo kết nối MySQL giả để theo dõi các truy vấn và kết quả giao dịch xóa sản phẩm.
function makePool({
  references = {},
  missingColumn = null,
  metadataFailure = false,
  failDeleteTable = null,
} = {}) {
  const state = {
    beginCount: 0,
    commitCount: 0,
    rollbackCount: 0,
    releaseCount: 0,
    deleteCalls: [],
    productDeleteCount: 0,
    inactive: false,
  };
  const columnRows = Object.entries(tableColumns).flatMap(([table, names]) =>
    names
      .filter((name) => `${table}.${name}` !== missingColumn)
      .map((column) => ({ TABLE_NAME: table, COLUMN_NAME: column })),
  );
  for (const key of Object.keys(references)) {
    const [table, column] = key.split(".");
    if (!columnRows.some((row) => row.TABLE_NAME === table && row.COLUMN_NAME === column)) {
      columnRows.push({ TABLE_NAME: table, COLUMN_NAME: column });
    }
  }
  const foreignKeys = relationSpecs.map(([table, column, parent, parentColumn]) => ({
    TABLE_NAME: table,
    COLUMN_NAME: column,
    REFERENCED_TABLE_NAME: parent,
    REFERENCED_COLUMN_NAME: parentColumn,
  }));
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
    release() {
      state.releaseCount += 1;
    },
    async execute(sql, params = []) {
      const query = sql.replace(/\s+/g, " ").trim().toLowerCase();
      if (query.includes("information_schema.columns")) {
        if (metadataFailure) throw new Error("metadata inaccessible");
        return [columnRows];
      }
      if (query.includes("information_schema.key_column_usage")) {
        if (metadataFailure) throw new Error("metadata inaccessible");
        return [foreignKeys];
      }
      if (query.startsWith("select id, image, active from products")) {
        return [[{ id: params[0], image: "/uploads/products/p.png", active: 1 }]];
      }
      if (query.startsWith("select id from product_variants")) {
        return [[{ id: 501 }, { id: 502 }]];
      }
      const referenceMatch = /^select 1 as found from `([^`]+)` where `([^`]+)` in \((.+)\) limit 1 for update$/.exec(query);
      if (referenceMatch) {
        const key = `${referenceMatch[1]}.${referenceMatch[2]}`;
        const existing = references[key] || [];
        return [existing.some((value) => params.includes(value)) ? [{ found: 1 }] : []];
      }
      if (query.startsWith("select image_url, file_name from product_images")) {
        return [[{ image_url: "/uploads/products/gallery.png", file_name: "gallery.png" }]];
      }
      const deleteMatch = /^delete from `([^`]+)` where product_id = \?$/.exec(query);
      if (deleteMatch) {
        const table = deleteMatch[1];
        if (table === failDeleteTable) throw new Error("delete failed");
        state.deleteCalls.push({ table, productId: params[0] });
        return [{ affectedRows: 1 }];
      }
      if (query === "delete from products where id = ?") {
        state.productDeleteCount += 1;
        return [{ affectedRows: 1 }];
      }
      if (query.startsWith("update products set active = 0")) {
        state.inactive = true;
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected mock SQL: ${sql}`);
    },
  };
  return {
    pool: {
      async getConnection() {
        return connection;
      },
    },
    state,
  };
}

test("physically deletes a product and only its direct dependents transactionally", async () => {
  const { pool, state } = makePool();
  const result = await deleteProductSafely(pool, 7);
  assert.equal(result.deleted, true);
  assert.equal(state.productDeleteCount, 1);
  assert.equal(state.commitCount, 1);
  assert.equal(state.rollbackCount, 0);
  assert.ok(state.deleteCalls.some((call) => call.table === "product_variants" && call.productId === 7));
  assert.ok(state.deleteCalls.every((call) => call.productId === 7));
  assert.deepEqual(result.galleryImages.map((image) => image.file_name), ["gallery.png"]);
});

test("preserves history and deactivates when order details or inventory reference the product", async () => {
  for (const reference of ["order_items.product_id", "inventory_movements.product_id"]) {
    const { pool, state } = makePool({ references: { [reference]: [7] } });
    const result = await deleteProductSafely(pool, 7);
    assert.equal(result.deleted, false);
    assert.equal(result.preserved, true);
    assert.equal(state.inactive, true);
    assert.equal(state.productDeleteCount, 0);
    assert.equal(state.deleteCalls.length, 0);
    assert.equal(state.commitCount, 1);
    assert.equal(state.rollbackCount, 0);
  }
});

test("preserves orders linked through a Variant without deleting that Variant", async () => {
  const { pool, state } = makePool({
    references: { "order_items.variant_id": [501] },
  });
  const result = await deleteProductSafely(pool, 7);
  assert.equal(result.deleted, false);
  assert.equal(result.preserved, true);
  assert.equal(state.inactive, true);
  assert.equal(state.productDeleteCount, 0);
  assert.equal(state.deleteCalls.length, 0);
});

test("cleans scoped cart and option dependents without touching another product", async () => {
  const { pool, state } = makePool({
    references: {
      "cart_items.product_id": [7],
      "user_cart_items.product_id": [7],
      "product_variant_option_values.product_id": [7],
    },
  });
  await deleteProductSafely(pool, 7);
  assert.ok(state.deleteCalls.some((call) => call.table === "cart_items" && call.productId === 7));
  assert.ok(state.deleteCalls.some((call) => call.table === "product_variant_option_values" && call.productId === 7));
  assert.ok(state.deleteCalls.every((call) => call.productId !== 8));
});

test("preserves an unrecognized product reference instead of deleting its data", async () => {
  const { pool, state } = makePool({
    references: { "unknown_product_links.product_id": [7] },
  });
  const result = await deleteProductSafely(pool, 7);
  assert.equal(result.deleted, false);
  assert.equal(result.preserved, true);
  assert.equal(state.inactive, true);
  assert.equal(state.productDeleteCount, 0);
  assert.equal(state.rollbackCount, 0);
});

test("rolls back every delete when a dependent SQL delete fails", async () => {
  const { pool, state } = makePool({ failDeleteTable: "product_option_values" });
  await assert.rejects(() => deleteProductSafely(pool, 7), /delete failed/);
  assert.equal(state.productDeleteCount, 0);
  assert.equal(state.commitCount, 0);
  assert.equal(state.rollbackCount, 1);
});

test("refuses deletion when schema metadata or required relationships are unavailable", async () => {
  const metadata = makePool({ metadataFailure: true });
  await assert.rejects(
    () => deleteProductSafely(metadata.pool, 7),
    (error) => error.status === 503,
  );
  assert.equal(metadata.state.productDeleteCount, 0);
  assert.equal(metadata.state.rollbackCount, 1);

  const missingRelation = makePool({ missingColumn: "product_variants.product_id" });
  await assert.rejects(
    () => deleteProductSafely(missingRelation.pool, 7),
    (error) => error.status === 503,
  );
  assert.equal(missingRelation.state.productDeleteCount, 0);
  assert.equal(missingRelation.state.rollbackCount, 1);
});

test("admin authorization runs before any product deletion database work", async () => {
  const { pool, state } = makePool();
  let connectionRequests = 0;
  const app = express();
  registerProductDeleteRoute(app, {
    pool: {
      async getConnection() {
        connectionRequests += 1;
        return pool.getConnection();
      },
    },
    authenticate(req, res, next) {
      req.user = { role: req.headers.authorization === "Bearer admin" ? "admin" : "employee" };
      return next();
    },
    adminOnly(req, res, next) {
      if (req.user.role !== "admin") return res.status(403).json({ success: false });
      return next();
    },
    deleteProductImage: async () => {},
    deleteGalleryImage: async () => {},
  });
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
        path: "/api/products/7",
        method: "DELETE",
        headers: { Authorization: "Bearer employee" },
      }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      request.on("error", reject);
      request.end();
    });
    assert.equal(response, 403);
    assert.equal(connectionRequests, 0);
    assert.equal(state.productDeleteCount, 0);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("Admin product list changes only after the backend confirms deletion", async () => {
  const { pathToFileURL } = require("node:url");
  const path = require("node:path");
  const { deleteAdminProduct } = await import(pathToFileURL(
    path.resolve(__dirname, "../../frontend/src/js/services/admin-product-deletion.mjs"),
  ));
  const products = [{ id: 7 }, { id: 8 }];
  let resolveDelete;
  const pending = deleteAdminProduct(7, products, () => new Promise((resolve) => {
    resolveDelete = resolve;
  }));
  assert.deepEqual(products.map((product) => product.id), [7, 8]);
  resolveDelete({ success: true, data: { deleted: true }, message: "Đã xóa" });
  const result = await pending;
  assert.deepEqual(result.products.map((product) => product.id), [8]);

  await assert.rejects(
    () => deleteAdminProduct(7, products, async () => { throw new Error("backend failed"); }),
    /backend failed/,
  );
  assert.deepEqual(products.map((product) => product.id), [7, 8]);

  const preserved = await deleteAdminProduct(7, products, async () => ({
    success: true,
    data: { deleted: false, preserved: true },
    message: "Đã ngừng kinh doanh và bảo toàn lịch sử.",
  }));
  assert.equal(preserved.products.find((product) => product.id === 7).active, 0);
  assert.equal(preserved.products.find((product) => product.id === 8).active, undefined);
});
