// Kiểm tra checksum nguồn migration và các quy tắc xác minh snapshot.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const path = require("node:path");
const runner = require("../scripts/apply-voucher-migrations-production");

const normalizedMigrations = [
  ["015", "015_product_variants.sql"],
  ["016", "016_backfill_legacy_product_variants.sql"],
  ["017", "017_dynamic_attributes.sql"],
  ["018", "018_variant_cart_orders_inventory.sql"],
  ["019", "019_variant_name_snapshot.sql"],
  ["022", "022_staff_queue_checks.sql"],
];

for (const [version, filename] of normalizedMigrations) {
  test(`migration ${version} source matches its approved checksum`, () => {
    assert.doesNotThrow(() => runner.approvedMigrationSource(version, filename));
    const source = runner.approvedMigrationSource(version, filename);
    assert.ok(runner.splitSqlStatements(source).length > 0);
    assert.equal(source, source.replace(/\r\n?/g, "\n"));
    assert.equal(
      source,
      fs.readFileSync(
        path.join(__dirname, "..", "..", "database", "migrations", filename),
        "utf8",
      ).replace(/\r\n?/g, "\n"),
    );
  });
}

test("production preflight rejects a restore attestation with an outdated snapshot", () => {
  assert.throws(
    () => runner.verifyProductionBackupSnapshot(
      { snapshotSha256: "current-snapshot" },
      { snapshotSha256: "older-backup-snapshot" },
    ),
    /không khớp backup đã restore/,
  );
});

test("production preflight accepts an exact restored snapshot match", () => {
  assert.doesNotThrow(() => runner.verifyProductionBackupSnapshot(
    { snapshotSha256: "matching-snapshot" },
    { snapshotSha256: "matching-snapshot" },
  ));
});

test("snapshot auto-increment values never fall below max ID plus one", () => {
  assert.equal(runner.effectiveAutoIncrement("1", "1"), "2");
  assert.equal(runner.effectiveAutoIncrement("12", "5"), "12");
  assert.equal(runner.effectiveAutoIncrement(null, null), "1");
});

test("composite foreign-key validation uses the metadata ordinal alias", () => {
  const foreignKey = (columnName, referencedColumnName, position) => ({
    TABLE_NAME: "child",
    CONSTRAINT_NAME: "fk_child_parent",
    COLUMN_NAME: columnName,
    ORDINAL_POSITION: position,
    REFERENCED_ORDINAL_POSITION: position,
    REFERENCED_TABLE_NAME: "parent",
    REFERENCED_COLUMN_NAME: referencedColumnName,
    DELETE_RULE: "RESTRICT",
    UPDATE_RULE: "RESTRICT",
  });
  assert.doesNotThrow(() => runner.assertCompositeForeignKey(
    { foreignKeys: [foreignKey("option_group_id", "id", 1), foreignKey("product_id", "product_id", 2)] },
    "child",
    "fk_child_parent",
    ["option_group_id", "product_id"],
    "parent",
    ["id", "product_id"],
    "RESTRICT",
  ));
});

test("custom backup storage is confined to local app data outside OneDrive", { skip: !process.env.LOCALAPPDATA }, () => {
  const localAppData = process.env.LOCALAPPDATA;
  assert.ok(localAppData, "LOCALAPPDATA is required for this Windows workspace");
  const environment = {
    LOCALAPPDATA: localAppData,
    OneDrive: process.env.OneDrive || path.join(localAppData, "OneDrive"),
  };
  const localBackupRoot = fs.mkdtempSync(path.join(localAppData, "variant-backup-root-"));
  try {
    assert.equal(
      runner.resolveBackupRoot(localBackupRoot, environment),
      fs.realpathSync(localBackupRoot),
    );
    assert.throws(
      () => runner.resolveBackupRoot(path.join(environment.OneDrive, "variant-backups"), environment),
      /nằm ngoài OneDrive/,
    );
  } finally {
    fs.rmSync(localBackupRoot, { recursive: true, force: true });
  }
});
