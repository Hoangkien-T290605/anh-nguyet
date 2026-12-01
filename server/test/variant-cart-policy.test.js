// Kiểm tra lựa chọn Variant, giá, tồn kho và đồng bộ giỏ hàng với đơn hàng.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const express = require("express");
const { test } = require("node:test");
const { createVariantComboRouter } = require("../variant-combo-routes");
const {
  createVariantOrderLine,
  hasRealClassifiedVariants,
  isLegacyVariant,
  isAllowedVariantSelection,
  resolveSafeDefaultVariant,
  variantStockUpdateParams,
} = require("../variant-cart-policy");

function loadCartService(storage = new Map([
  ["anh-nguyet-auth", "null"],
  ["anh-nguyet-cart", "[]"],
])) {
  const servicePath = path.join(
    __dirname,
    "..",
    "..",
    "frontend",
    "src",
    "js",
    "services",
    "cart.js",
  );
  const source = fs.readFileSync(servicePath, "utf8")
    .replace('import { apiRequest } from "./api.js";', "const apiRequest = async () => {};")
    .replace(/export async function /g, "async function ")
    .replace(/export function /g, "function ");
  const module = { exports: {} };
  const context = {
    module,
    localStorage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, value); },
      removeItem(key) { storage.delete(key); },
    },
    window: {
      addEventListener() {},
      dispatchEvent() {},
    },
    CustomEvent: class CustomEvent {
      constructor(type, options) {
        this.type = type;
        this.detail = options?.detail;
      }
    },
  };
  vm.runInNewContext(
    `${source}\nmodule.exports = { addToCart, readCart };`,
    context,
    { filename: servicePath },
  );
  return { ...module.exports, storage };
}

function loadCheckoutItemBuilder() {
  const checkoutPath = path.join(
    __dirname,
    "..",
    "..",
    "frontend",
    "src",
    "js",
    "pages",
    "checkout.js",
  );
  const source = fs.readFileSync(checkoutPath, "utf8")
    .replace(/^import[\s\S]*?;\r?\n/gm, "")
    .replace(/export async function /g, "async function ")
    .replace(/export function /g, "function ");
  const module = { exports: {} };
  vm.runInNewContext(
    `${source}\nmodule.exports = { createCheckoutItems };`,
    { module },
    { filename: checkoutPath },
  );
  return module.exports;
}

function loadProductCard() {
  const componentPath = path.join(
    __dirname,
    "..",
    "..",
    "frontend",
    "src",
    "js",
    "components",
    "product-card.js",
  );
  const source = fs.readFileSync(componentPath, "utf8")
    .replace('import { getProductImageUrl } from "../services/api.js";', "const getProductImageUrl = () => null;")
    .replace(/export function /g, "function ");
  const module = { exports: {} };
  vm.runInNewContext(
    `${source}\nmodule.exports = { createProductCard, hasRealProductClassifications };`,
    { module },
    { filename: componentPath },
  );
  return module.exports;
}

function makeVariant({
  id,
  product_id = 7,
  sku = `VAR-${id}`,
  price = 1200 + id,
  stock = 8,
  is_default = 0,
  is_active = 1,
  options = [],
} = {}) {
  return {
    id,
    product_id,
    sku,
    price,
    stock,
    is_default,
    is_active,
    options,
  };
}

function makeCartPool(variants) {
  const state = { cart: [], insertCalls: [] };
  const activeTables = [
    "product_option_groups",
    "product_option_values",
    "product_variants",
    "product_variant_option_values",
    "cart_items",
  ];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params = []) {
      const query = sql.replace(/\s+/g, " ").trim().toLowerCase();
      if (query.startsWith("select variant_id, unit_price_snapshot from cart_items")) {
        return [[]];
      }
      if (query.startsWith("select id, product_id from product_variants where id in")) {
        return [variants
          .filter((variant) => params.includes(variant.id))
          .map(({ id, product_id }) => ({ id, product_id }))];
      }
      if (query.startsWith("select id, name, category, image, active from products where id = ?")) {
        return [[{ id: params[0], name: "Test", category: "Bánh", image: null, active: 1 }]];
      }
      if (query.startsWith("select v.id, v.product_id, v.sku, v.price, v.stock, v.is_default")) {
        const productIds = params;
        return [variants
          .filter((variant) => productIds.includes(variant.product_id))
          .map((variant) => ({ ...variant, option_count: variant.options.length }))];
      }
      if (query.startsWith("select v.id, v.product_id, v.sku, v.price, v.stock, v.image")) {
        const variant = variants.find((item) => item.id === params[0]);
        if (!variant) return [[]];
        return [[{
          ...variant,
          variant_active: variant.is_active,
          name: "Test",
          category: "Bánh",
          product_image: null,
          product_active: 1,
        }]];
      }
      if (query.startsWith("select mapping.variant_id, mapping.option_group_id")) {
        const rows = variants
          .filter((variant) => params.includes(variant.id))
          .flatMap((variant) => variant.options.map((option) => ({
            variant_id: variant.id,
            option_group_id: option.group_id,
            option_value_id: option.value_id,
            option_name: option.name,
            option_value: option.value,
          })));
        return [rows];
      }
      if (query.startsWith("delete from cart_items")) {
        state.cart = [];
        return [{ affectedRows: 1 }];
      }
      if (query.startsWith("insert into cart_items")) {
        const record = {
          user_id: params[0],
          product_id: params[1],
          variant_id: params[2],
          quantity: params[3],
          unit_price_snapshot: params[5],
        };
        state.cart.push(record);
        state.insertCalls.push(record);
        return [{ affectedRows: 1 }];
      }
      if (query.startsWith("delete from user_cart_items")) {
        return [{ affectedRows: 0 }];
      }
      throw new Error(`Unexpected mock query: ${sql}`);
    },
  };
  return {
    state,
    pool: {
      async execute(_sql, params = []) {
        return [activeTables
          .filter((name) => params.includes(name))
          .map((TABLE_NAME) => ({ TABLE_NAME }))];
      },
      async getConnection() {
        return connection;
      },
    },
  };
}

async function withCartServer(variants, callback) {
  const { pool, state } = makeCartPool(variants);
  const app = express();
  app.use(express.json());
  app.use(createVariantComboRouter({
    pool,
    authenticate(req, _res, next) {
      req.user = { id: 42, role: "customer" };
      next();
    },
    adminOnly(_req, res) {
      res.status(403).end();
    },
    staffOnly(_req, res) {
      res.status(403).end();
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  try {
    return await callback(server, state);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

async function putCart(server, items) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path: "/api/cart/variants",
      method: "PUT",
      headers: { "Content-Type": "application/json" },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({
        status: response.statusCode,
        body: JSON.parse(body),
      }));
    });
    request.on("error", reject);
    request.end(JSON.stringify({ items }));
  });
}

test("legacy/default-only product resolves to its exact default Variant data", () => {
  const legacyDefault = makeVariant({
    id: 51,
    sku: "LEGACY-7",
    price: 25000,
    stock: 3,
    is_default: 1,
  });
  assert.equal(hasRealClassifiedVariants([legacyDefault]), false);
  assert.equal(resolveSafeDefaultVariant([legacyDefault]), legacyDefault);

  const legacySignature = {
    ...makeVariant({ id: 52, sku: "VAR-52", is_default: 1 }),
    combination_hash: crypto.createHash("sha256")
      .update("variant-options:v1|", "utf8")
      .digest(),
  };
  assert.equal(isLegacyVariant(legacySignature, false), true);
  assert.equal(resolveSafeDefaultVariant([legacySignature]), legacySignature);
});

test("frontend cart merges the same Variant and keeps different Variant IDs separate", () => {
  const { addToCart, readCart, storage } = loadCartService();
  addToCart({ id: 7, variant_id: 51, price: 25000, stock: 5 }, 1);
  addToCart({ id: 7, variant_id: 51, price: 25000, stock: 5 }, 1);
  addToCart({ id: 7, variant_id: 52, price: 42000, stock: 3 }, 1);
  const items = readCart();
  assert.deepEqual(Array.from(items, (item) => item.variant_id), [51, 52]);
  assert.deepEqual(Array.from(items, (item) => item.quantity), [2, 1]);
  const reopenedCart = loadCartService(storage).readCart();
  assert.deepEqual(Array.from(reopenedCart, (item) => item.variant_id), [51, 52]);
  assert.throws(
    () => addToCart({ id: 7, variant_id: 51, price: 25000, stock: 2 }, 1),
    /vượt quá tồn kho/,
  );
});

test("product cards show the add-to-cart label and do not classify LEGACY-only data", () => {
  const { createProductCard, hasRealProductClassifications } = loadProductCard();
  const markup = createProductCard({
    id: 7,
    name: "Test",
    price: 25000,
    variant_count: 2,
    actual_variant_count: 2,
    available_variant_count: 1,
  });
  assert.match(markup, /Thêm vào giỏ hàng<\/button>/);
  assert.doesNotMatch(markup, /Chọn phiên bản/);
  assert.equal(hasRealProductClassifications({
    variant_count: 1,
    actual_variant_count: 0,
  }), false);
  assert.equal(hasRealProductClassifications({
    variant_count: 1,
    actual_variant_count: 1,
  }), true);
});

test("checkout preserves each Variant ID and blocks lines requiring reselection", () => {
  const { createCheckoutItems } = loadCheckoutItemBuilder();
  const checkout = createCheckoutItems([
    { product_id: 7, variant_id: 51, item_type: "variant", quantity: 2, price_snapshot: 25000 },
    { product_id: 7, variant_id: 52, item_type: "variant", quantity: 1, price_snapshot: 42000 },
  ]);
  assert.equal(checkout.error, "");
  assert.deepEqual(
    JSON.parse(JSON.stringify(checkout.items)),
    [
      { item_type: "variant", product_id: 7, variant_id: 51, price_snapshot: 25000, quantity: 2 },
      { item_type: "variant", product_id: 7, variant_id: 52, price_snapshot: 42000, quantity: 1 },
    ],
  );
  assert.match(
    createCheckoutItems([
      { product_id: 7, item_type: "product", quantity: 1, requires_reselection: true },
    ]).error,
    /cập nhật hoặc xác nhận/,
  );
});

test("order line uses the selected Variant ID, current price, options, and stock target", () => {
  const selectedVariant = makeVariant({
    id: 52,
    price: "42000.50",
    stock: 6,
    options: [{ group_id: 1, value_id: 9, name: "Khối lượng", value: "500g" }],
  });
  const line = createVariantOrderLine(selectedVariant, 7, 2, selectedVariant.options);
  assert.deepEqual(line, {
    itemType: "variant",
    productId: 7,
    variantId: 52,
    quantity: 2,
    unitPrice: "42000.50",
    stockBefore: 6,
    variantOptions: selectedVariant.options,
  });
  assert.deepEqual(variantStockUpdateParams(line.variantId, line.quantity), [2, 52, 2]);
});

test("an invalid selected Variant is rejected instead of substituting the default", () => {
  const selectedVariant = makeVariant({ id: 52, is_active: 0 });
  assert.throws(
    () => createVariantOrderLine(selectedVariant, 7, 1),
    /không còn hợp lệ/,
  );
  assert.throws(
    () => createVariantOrderLine(makeVariant({ id: 52, product_id: 8 }), 7, 1),
    /không còn hợp lệ/,
  );
  assert.throws(
    () => createVariantOrderLine(makeVariant({ id: 52, stock: 0 }), 7, 1),
    /không còn hợp lệ/,
  );
});

test("classified products cannot resolve a default Variant without an explicit choice", () => {
  const variants = [
    makeVariant({ id: 50, sku: "LEGACY-7", is_default: 1 }),
    makeVariant({
      id: 52,
      is_active: 0,
      options: [{ group_id: 1, value_id: 9, name: "Khối lượng", value: "500g" }],
    }),
  ];
  assert.equal(hasRealClassifiedVariants(variants), true);
  assert.equal(resolveSafeDefaultVariant(variants), null);
  assert.equal(isAllowedVariantSelection(variants, 50), false);
  assert.equal(isAllowedVariantSelection(variants, 52), true);
});

test("ambiguous, inactive, or incomplete defaults are not inferred", () => {
  const first = makeVariant({ id: 51, is_default: 1 });
  assert.equal(resolveSafeDefaultVariant([first, makeVariant({ id: 52 })]), null);
  assert.equal(resolveSafeDefaultVariant([makeVariant({ ...first, is_active: 0 })]), null);
  assert.equal(resolveSafeDefaultVariant([makeVariant({ ...first, stock: null })]), null);
});

test("cart stores different selected Variant IDs as separate lines with authoritative price and stock", async () => {
  const variants = [
    makeVariant({
      id: 51,
      is_default: 1,
      price: 25000,
      stock: 7,
      options: [{ group_id: 1, value_id: 8, name: "Khối lượng", value: "250g" }],
    }),
    makeVariant({
      id: 52,
      price: 42000,
      stock: 4,
      options: [{ group_id: 1, value_id: 9, name: "Khối lượng", value: "500g" }],
    }),
  ];
  await withCartServer(variants, async (server, state) => {
    const result = await putCart(server, [
      { product_id: 7, item_type: "variant", variant_id: 51, quantity: 2 },
      { product_id: 7, item_type: "variant", variant_id: 52, quantity: 1 },
    ]);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.data.map((item) => item.variant_id), [51, 52]);
    assert.deepEqual(result.body.data.map((item) => item.price), [25000, 42000]);
    assert.deepEqual(result.body.data.map((item) => item.stock), [7, 4]);
    assert.deepEqual(state.cart.map((item) => item.variant_id), [51, 52]);
    assert.deepEqual(state.cart.map((item) => item.unit_price_snapshot), [25000, 42000]);
  });
});

test("a legacy product-only cart request is resolved only for an unambiguous default", async () => {
  const defaultVariant = makeVariant({
    id: 51,
    sku: "LEGACY-7",
    price: 25000,
    stock: 3,
    is_default: 1,
  });
  await withCartServer([defaultVariant], async (server, state) => {
    const result = await putCart(server, [
      { product_id: 7, item_type: "product", quantity: 2 },
    ]);
    assert.equal(result.status, 200);
    assert.equal(result.body.data[0].variant_id, 51);
    assert.equal(state.cart[0].variant_id, 51);
    assert.equal(state.cart[0].unit_price_snapshot, 25000);
  });
});

test("cart rejects classified, duplicate, unavailable, and cross-product Variants", async () => {
  const variants = [
    makeVariant({ id: 50, sku: "LEGACY-7", is_default: 1 }),
    makeVariant({
      id: 51,
      options: [{ group_id: 1, value_id: 8, name: "Cỡ", value: "Nhỏ" }],
    }),
    makeVariant({
      id: 52,
      stock: 0,
      options: [{ group_id: 1, value_id: 9, name: "Cỡ", value: "Lớn" }],
    }),
    makeVariant({ id: 53, product_id: 8 }),
  ];
  await withCartServer(variants, async (server, state) => {
    const implicit = await putCart(server, [
      { product_id: 7, item_type: "product", quantity: 1 },
    ]);
    assert.equal(implicit.status, 409);
    assert.match(implicit.body.message, /có phân loại/);

    const legacyFallback = await putCart(server, [
      { product_id: 7, item_type: "variant", variant_id: 50, quantity: 1 },
    ]);
    assert.equal(legacyFallback.status, 409);

    const duplicate = await putCart(server, [
      { product_id: 7, item_type: "variant", variant_id: 51, quantity: 1 },
      { product_id: 7, item_type: "variant", variant_id: 51, quantity: 1 },
    ]);
    assert.equal(duplicate.status, 400);

    const outOfStock = await putCart(server, [
      { product_id: 7, item_type: "variant", variant_id: 52, quantity: 1 },
    ]);
    assert.equal(outOfStock.status, 409);

    const wrongProduct = await putCart(server, [
      { product_id: 7, item_type: "variant", variant_id: 53, quantity: 1 },
    ]);
    assert.equal(wrongProduct.status, 400);
    assert.equal(state.insertCalls.length, 0);
  });
});
