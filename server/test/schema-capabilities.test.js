// Kiểm thử khả năng tương thích của địa chỉ và đánh giá với các phiên bản schema.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const path = require("node:path");
const {
  getReviewSchemaCapabilities,
  hasAddressMetadataColumns,
  hasOrderShippingSnapshotColumns,
} = require("../schema-capabilities");
const serverSource = fs.readFileSync(
  path.join(__dirname, "..", "server.js"),
  "utf8",
);

const migrationPath = path.join(
  __dirname,
  "..",
  "..",
  "database",
  "migrations",
);

test("complete saved-address and order snapshots are detected in both schema dialects", () => {
  assert.equal(hasAddressMetadataColumns(new Set([
    "province_name", "ward_name", "delivery_note", "latitude", "longitude",
  ])), true);
  assert.equal(hasAddressMetadataColumns(new Set([
    "tinh_thanh_pho", "phuong_xa", "ghi_chu_giao_hang", "vi_do", "kinh_do",
  ]), true), true);
  assert.equal(hasOrderShippingSnapshotColumns(new Set([
    "shipping_province_name", "shipping_ward_name", "shipping_latitude",
    "shipping_longitude", "delivery_note",
  ])), true);
  assert.equal(hasOrderShippingSnapshotColumns(new Set([
    "tinh_thanh_pho_giao_hang", "phuong_xa_giao_hang", "vi_do_giao_hang",
    "kinh_do_giao_hang", "ghi_chu_giao_hang",
  ]), true), true);
});

test("the sample-review API schema gate requires the exact API columns in either dialect", () => {
  assert.deepEqual(
    getReviewSchemaCapabilities(new Set([
      "customer_id", "is_visible", "order_id", "is_sample",
    ])),
    { accountReviews: true, orderLink: true, sampleLabel: true },
  );
  assert.deepEqual(
    getReviewSchemaCapabilities(new Set([
      "ma_nguoi_dung", "dang_hien_thi", "ma_don_hang", "la_danh_gia_mau",
    ]), true),
    { accountReviews: true, orderLink: true, sampleLabel: true },
  );
  assert.deepEqual(
    getReviewSchemaCapabilities(new Set(["customer_id", "is_visible"])),
    { accountReviews: true, orderLink: false, sampleLabel: false },
  );
});

test("Backend SQL translation maps every expanded field in the Vietnamese schema", () => {
  for (const [logical, physical] of [
    ["province_name", "tinh_thanh_pho"],
    ["ward_name", "phuong_xa"],
    ["delivery_note", "ghi_chu_giao_hang"],
    ["shipping_province_name", "tinh_thanh_pho_giao_hang"],
    ["shipping_ward_name", "phuong_xa_giao_hang"],
    ["shipping_latitude", "vi_do_giao_hang"],
    ["shipping_longitude", "kinh_do_giao_hang"],
    ["order_id", "ma_don_hang"],
    ["is_sample", "la_danh_gia_mau"],
  ]) {
    assert.ok(
      serverSource.includes(`${logical}: "${physical}"`),
      `Backend must translate ${logical} to ${physical}`,
    );
  }
});

test("migrations 020 and 021 add both dialects idempotently without rewriting review data", () => {
  const addressMigration = fs.readFileSync(
    path.join(migrationPath, "020_checkout_address_snapshot.sql"),
    "utf8",
  );
  for (const column of [
    "province_name", "ward_name", "delivery_note", "latitude", "longitude",
    "shipping_province_name", "shipping_ward_name", "shipping_latitude",
    "shipping_longitude",
    "tinh_thanh_pho", "phuong_xa", "ghi_chu_giao_hang", "vi_do", "kinh_do",
    "tinh_thanh_pho_giao_hang", "phuong_xa_giao_hang", "vi_do_giao_hang",
    "kinh_do_giao_hang",
  ]) {
    assert.ok(addressMigration.includes(column), `020 must include ${column}`);
  }
  assert.match(addressMigration, /information_schema\.COLUMNS/g);
  assert.match(addressMigration, /TABLE_NAME = 'dia_chi_nguoi_dung'/);
  assert.match(addressMigration, /TABLE_NAME = 'don_hang'/);

  const reviewMigration = fs.readFileSync(
    path.join(migrationPath, "021_review_order_sample_metadata.sql"),
    "utf8",
  );
  for (const column of ["order_id", "is_sample", "ma_don_hang", "la_danh_gia_mau"]) {
    assert.ok(reviewMigration.includes(column), `021 must include ${column}`);
  }
  assert.match(reviewMigration, /information_schema\.COLUMNS/g);
  assert.match(reviewMigration, /ADD COLUMN.*DEFAULT 0/s);
  assert.match(reviewMigration, /ON DELETE SET NULL/);
  assert.doesNotMatch(reviewMigration, /\bUPDATE\s+(?:product_reviews|danh_gia_san_pham)\b/i);
  assert.doesNotMatch(reviewMigration, /\bDELETE\s+FROM\s+(?:product_reviews|danh_gia_san_pham)\b/i);
});
// Kiểm thử phát hiện cột bắt buộc và tính năng tùy chọn của schema.
