// Đối chiếu điều kiện trước và sau backfill Variant legacy, không chạy migration.
const path = require("node:path");
const mysql = require("../node_modules/mysql2/promise");
require("../node_modules/dotenv").config({
  path: path.join(__dirname, "..", ".env"),
  quiet: true,
});

const PRODUCTION_DATABASE = "anh_nguyet";
const TEST_DATABASE_PATTERN = /^anh_nguyet_voucher_migration_test_\d{8}_[a-z0-9]+(?:_[a-z0-9]+)*$/;
const VARIANT_MIGRATION = "015_product_variants.sql";
const LEGACY_HASH_SQL = "UNHEX(SHA2(_utf8mb4'variant-options:v1|', 256))";
const runner = require("./apply-voucher-migrations-production");

// Lấy giá trị tham số xác định chế độ kiểm tra và database đích.
function argument(name) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

// Dừng kiểm tra khi phát hiện dữ liệu hoặc cấu hình ngoài dự kiến.
function fail(message) {
  throw new Error(message);
}

// Xác minh database đích đáp ứng điều kiện của thao tác hiện tại.
function validateTarget(mode, database) {
  // Chỉ chấp nhận database production đã định danh hoặc database test cô lập.
  if (mode === "production") {
    if (database !== PRODUCTION_DATABASE) fail("Production validation chỉ cho phép database anh_nguyet.");
  } else if (mode === "test") {
    if (!TEST_DATABASE_PATTERN.test(database || "") || database === PRODUCTION_DATABASE) {
      fail("Test validation chỉ cho phép database cô lập theo naming convention đã duyệt.");
    }
  } else {
    fail("Bắt buộc truyền --mode=test hoặc --mode=production.");
  }
}

// Kiểm tra điều kiện của schema hoặc sản phẩm trước khi đánh giá backfill Variant.
async function validateSchemaAndLedger(connection) {
  const migration014 = await runner.validatePreexistingMigration(
    connection,
    "014",
    "014_employee_roles_and_accounts.sql",
  );
  if (migration014 !== "applied") fail("Cần ledger và schema migration 014 hợp lệ.");

  const migration015 = await runner.validatePreexistingMigration(
    connection,
    "015",
    VARIANT_MIGRATION,
  );
  if (migration015 !== "applied") fail("Cần ledger và schema migration 015 hợp lệ.");
}

// Kiểm tra điều kiện của schema hoặc sản phẩm trước khi đánh giá backfill Variant.
async function validateProducts(connection) {
  const [[summary]] = await connection.execute(
    "SELECT COUNT(*) AS product_count, SUM(price < 0) AS negative_price_count FROM products",
  );
  if (Number(summary.product_count) !== 70 || Number(summary.negative_price_count || 0) !== 0) {
    fail(`Preflight cần đúng 70 products và giá không âm; hiện có ${summary.product_count} products.`);
  }
  return Number(summary.product_count);
}

// Thống kê Variant và tham chiếu của dữ liệu cũ để đối soát backfill.
async function getVariantCounts(connection) {
  // So sánh từng Variant với chữ ký legacy để phát hiện dữ liệu không an toàn.
  const [[counts]] = await connection.execute(
    "SELECT COUNT(*) AS total FROM product_variants",
  );
  const [[invalid]] = await connection.execute(
    `SELECT COUNT(*) AS total
       FROM product_variants AS variant
       LEFT JOIN products AS product ON product.id = variant.product_id
      WHERE product.id IS NULL
         OR variant.sku <> CONCAT('LEGACY-', CAST(product.id AS CHAR))
         OR variant.price <> product.price
         OR variant.stock <> product.stock
         OR variant.combination_hash <> ${LEGACY_HASH_SQL}
         OR variant.is_default <> 1
         OR variant.is_active <> 1
         OR EXISTS (
           SELECT 1 FROM product_variant_option_values AS mapping
           WHERE mapping.variant_id = variant.id
         )`,
  );
  const [[missing]] = await connection.execute(
    `SELECT COUNT(*) AS total
       FROM products AS product
      WHERE NOT EXISTS (
        SELECT 1 FROM product_variants AS variant
        WHERE variant.product_id = product.id
      )`,
  );
  const [[nonSingle]] = await connection.execute(
    `SELECT COUNT(*) AS total
       FROM (
         SELECT product.id
           FROM products AS product
           LEFT JOIN product_variants AS variant ON variant.product_id = product.id
          GROUP BY product.id
         HAVING COUNT(variant.id) <> 1 OR SUM(variant.is_default = 1) <> 1
       ) AS invalid_products`,
  );
  return {
    total: Number(counts.total),
    invalid: Number(invalid.total),
    missing: Number(missing.total),
    nonSingle: Number(nonSingle.total),
  };
}

// Thống kê Variant và tham chiếu của dữ liệu cũ để đối soát backfill.
async function getLegacyVariantReferenceCount(connection) {
  const references = [
    ["cart_items", "variant_id"],
    ["order_items", "variant_id"],
    ["inventory_movements", "variant_id"],
  ];
  let total = 0;
  for (const [table, column] of references) {
    const [[exists]] = await connection.execute(
      `SELECT COUNT(*) AS total
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column],
    );
    if (Number(exists.total) === 0) continue;
    const [[referencesFound]] = await connection.execute(
      `SELECT COUNT(*) AS total
         FROM \`${table}\` AS reference_row
         JOIN product_variants AS variant ON variant.id = reference_row.\`${column}\`
        WHERE variant.sku = CONCAT('LEGACY-', CAST(variant.product_id AS CHAR))`,
    );
    total += Number(referencesFound.total);
  }
  return total;
}

// Điều phối các bước xác minh trước hoặc sau backfill trên đích đã kiểm tra.
async function main() {
  const mode = argument("mode");
  const database = argument("database");
  const phase = argument("phase");
  if (!["pre", "post"].includes(phase)) fail("Bắt buộc truyền --phase=pre hoặc --phase=post.");
  validateTarget(mode, database);

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD,
    database,
    multipleStatements: false,
    dateStrings: true,
  });
  try {
    const identity = await runner.verifyConnectionIdentity(connection, mode);
    if (identity.database !== database) fail("MySQL database identity không khớp đối số.");
    const [[server]] = await connection.execute("SELECT VERSION() AS version");
    if (!String(server.version).startsWith("8.4.")) fail(`Validator yêu cầu MySQL 8.4.x; nhận ${server.version}.`);
    await validateSchemaAndLedger(connection);
    const productCount = await validateProducts(connection);
    const variantCounts = await getVariantCounts(connection);
    const references = await getLegacyVariantReferenceCount(connection);
    if (references !== 0) fail(`Có ${references} catalog/order/cart/inventory reference; không được backfill lại hoặc rollback 016.`);

    if (phase === "pre") {
      if (variantCounts.invalid !== 0) {
        fail("Có variant hiện hữu không khớp chính xác legacy signature; dừng, không ghi đè.");
      }
      if (variantCounts.total > productCount) {
        fail("Có nhiều variant hơn products; preflight không an toàn.");
      }
      console.log(`Pre-validator passed: MySQL ${server.version}; products=${productCount}; existing exact legacy variants=${variantCounts.total}; missing=${variantCounts.missing}.`);
      return;
    }

    if (variantCounts.total !== productCount || variantCounts.invalid !== 0 ||
        variantCounts.missing !== 0 || variantCounts.nonSingle !== 0) {
      fail(`Post-validator failed: products=${productCount}, variants=${variantCounts.total}, invalid=${variantCounts.invalid}, missing=${variantCounts.missing}, nonSingle=${variantCounts.nonSingle}.`);
    }
    console.log(`Post-validator passed: MySQL ${server.version}; products=${productCount}; variants=${variantCounts.total}; each product has one matching default.`);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(`Variant backfill validation failed: ${error.message}`);
  process.exitCode = 1;
});
