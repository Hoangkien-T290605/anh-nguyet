// Kiểm tra tạo SKU duy nhất và xác thực tổ hợp thuộc tính Variant.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");
const {
  assertVariantCombinationAvailable,
  duplicateConflictMessage,
  insertVariantWithGeneratedSku,
  optionHash,
  validateVariantOptionSelection,
} = require("../variant-combo-routes");

// Tạo lỗi trùng khóa kiểu MySQL để kiểm tra cách API xử lý xung đột SKU.
function duplicateEntry(keyName) {
  const error = new Error(`Duplicate entry for key '${keyName}'`);
  error.code = "ER_DUP_ENTRY";
  error.sqlMessage = error.message;
  return error;
}

const variant = {
  productId: 12,
  price: "199.00",
  image: null,
  combinationHash: Buffer.alloc(32),
  isDefault: true,
  isActive: 1,
};

test("retries generated SKU when the global SKU index collides", async () => {
  let calls = 0;
  let successfulValues;
  const connection = {
    async execute(_sql, values) {
      calls += 1;
      if (calls === 1) throw duplicateEntry("uq_product_variants_sku");
      successfulValues = values;
      return [{ insertId: 42 }];
    },
  };

  const { result, sku } = await insertVariantWithGeneratedSku(connection, variant);

  assert.equal(calls, 2);
  assert.equal(result.insertId, 42);
  assert.match(sku, /^VAR-[A-F0-9]{32}$/);
  assert.equal(successfulValues[1], sku);
});

test("does not retry duplicate errors from another constraint", async () => {
  const conflict = duplicateEntry("uq_product_variants_product_combination");
  let calls = 0;
  const connection = {
    async execute() {
      calls += 1;
      throw conflict;
    },
  };

  await assert.rejects(insertVariantWithGeneratedSku(connection, variant), (error) => error === conflict);
  assert.equal(calls, 1);
});

test("parallel Variant inserts keep generated SKUs unique", async () => {
  const insertedSkus = new Set();
  let nextId = 0;
  const connection = {
    async execute(_sql, values) {
      await new Promise((resolve) => setImmediate(resolve));
      const sku = values[1];
      if (insertedSkus.has(sku)) throw duplicateEntry("uq_product_variants_sku");
      insertedSkus.add(sku);
      nextId += 1;
      return [{ insertId: nextId }];
    },
  };

  const results = await Promise.all([
    insertVariantWithGeneratedSku(connection, variant),
    insertVariantWithGeneratedSku(connection, variant),
  ]);

  assert.equal(new Set(results.map(({ sku }) => sku)).size, 2);
  assert.equal(insertedSkus.size, 2);
});

test("fails explicitly after bounded SKU collision retries", async () => {
  let calls = 0;
  const connection = {
    async execute() {
      calls += 1;
      throw duplicateEntry("uq_product_variants_sku");
    },
  };

  await assert.rejects(
    insertVariantWithGeneratedSku(connection, variant),
    (error) => error.status === 503 && /SKU duy nhất/.test(error.message),
  );
  assert.equal(calls, 5);
});

test("empty option combination hashes exactly like the legacy default Variant", () => {
  const expected = crypto.createHash("sha256").update("variant-options:v1|").digest("hex").toUpperCase();
  assert.equal(optionHash([]).toString("hex").toUpperCase(), expected);
  assert.equal(expected, "3040536DD21F393EE31FE648F004727AFCE27F6360DF632E000B3D1BA11D297B");
});

test("option hash is independent of selection order", () => {
  assert.deepEqual(
    optionHash([{ groupId: 2, valueId: 7 }, { groupId: 1, valueId: 3 }]),
    optionHash([{ groupId: 1, valueId: 3 }, { groupId: 2, valueId: 7 }]),
  );
});

test("duplicate database constraints return a specific conflict message", () => {
  assert.match(
    duplicateConflictMessage(duplicateEntry("uq_product_variants_product_combination")),
    /Tổ hợp thuộc tính/,
  );
  assert.match(
    duplicateConflictMessage(duplicateEntry("uq_product_variants_sku")),
    /SKU/,
  );
  assert.match(
    duplicateConflictMessage(duplicateEntry("uq_product_variants_single_default")),
    /một Variant mặc định/,
  );
  assert.doesNotMatch(
    duplicateConflictMessage(duplicateEntry("uq_product_variants_product_combination")),
    /Mã SKU, tên/,
  );
});

test("existing empty default combination is rejected with a clear message", async () => {
  let queriedValues;
  const connection = {
    async execute(_sql, values) {
      queriedValues = values;
      return [[{ sku: "LEGACY-158", is_default: 1 }]];
    },
  };

  await assert.rejects(
    assertVariantCombinationAvailable(connection, 158, optionHash([]), false),
    (error) => error.status === 409 &&
      /Variant mặc định không thuộc tính/.test(error.message) &&
      /LEGACY-158/.test(error.message),
  );
  assert.equal(queriedValues[0], 158);
  assert.deepEqual(queriedValues[1], optionHash([]));
});

test("required Variant groups must be selected but non-Variant groups do not apply", () => {
  assert.throws(
    () => validateVariantOptionSelection([{ id: 1, is_required: true, is_variant_option: true }], []),
    /mọi nhóm thuộc tính bắt buộc/,
  );
  assert.deepEqual(
    validateVariantOptionSelection([{ id: 2, is_required: true, is_variant_option: false }], []),
    [],
  );
  assert.throws(
    () => validateVariantOptionSelection(
      [{ id: 2, is_required: false, is_variant_option: false }],
      [{ groupId: 2, valueId: 8 }],
    ),
    /không được cấu hình để tạo Variant/,
  );
});
