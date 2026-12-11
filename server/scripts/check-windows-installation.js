// Kiểm tra kết nối, cấu trúc và lịch sử migration cho bộ cài Windows.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const mysql = require("mysql2/promise");
const dotenv = require("dotenv");

const root = path.resolve(__dirname, "../..");
const schemaDirectory = path.join(root, "database");
const database = "anh_nguyet";
const requiredColumns = {
  users: ["id", "email", "password", "role", "is_active", "must_change_password", "session_version"],
  products: ["id", "stock", "active"],
  product_variants: ["id", "product_id", "stock", "is_active"],
  cart_items: ["user_id", "variant_id"],
  orders: ["id", "status", "created_at", "request_fingerprint", "shipping_region_code"],
  order_items: ["id", "order_id", "variant_id", "variant_name_snapshot"],
  inventory_movements: ["id", "variant_id", "idempotency_key"],
  product_reviews: ["customer_id", "product_id", "is_visible"],
  shipping_regions: ["region_code", "is_active"],
  voucher_redemptions: ["order_id", "usage_status"],
  staff_queue_checks: ["check_kind", "target_id"],
  schema_migrations: ["version", "checksum"],
};

// DDL chỉ chạy khi người dùng yêu cầu và CREATE DATABASE xác nhận tên chưa tồn tại.
async function inspectInstallation(createDatabase) {
  const configPath = path.join(root, "server", ".env");
  const config = dotenv.parse(fs.readFileSync(configPath));
  if ((config.DB_NAME || database) !== database || !config.DB_PASSWORD ||
      config.DB_PASSWORD === "CHANGE_ME" || !config.JWT_SECRET ||
      config.JWT_SECRET === "REPLACE_WITH_A_LONG_RANDOM_SECRET") {
    throw new Error("Điền DB_USER, DB_PASSWORD và JWT_SECRET trong server/.env. DB_NAME phải là anh_nguyet.");
  }
  const connection = await mysql.createConnection({
    host: config.DB_HOST || "localhost",
    port: Number(config.DB_PORT || 3306),
    user: config.DB_USER || "root",
    password: config.DB_PASSWORD,
    connectTimeout: 5000,
    multipleStatements: createDatabase,
  });
  try {
    const [[server]] = await connection.query("SELECT VERSION() AS version");
    const [major, minor] = server.version.split(".").map(Number);
    if (/mariadb/i.test(server.version) || major < 8 || (major === 8 && minor < 4)) {
      throw new Error("Cần MySQL Server 8.4 trở lên để dùng bộ cài này.");
    }

    if (createDatabase) {
      const [[existing]] = await connection.execute(
        "SELECT COUNT(*) AS found FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?", [database],
      );
      if (existing.found) throw new Error("Database anh_nguyet đã tồn tại. Đã dừng khởi tạo để giữ nguyên dữ liệu.");
      // CREATE không có IF NOT EXISTS để fail khi một phiên khác vừa tạo database.
      await connection.query("CREATE DATABASE `anh_nguyet` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
    }
    await connection.query("USE `anh_nguyet`");
    if (createDatabase) {
      try {
        const ddl = fs.readFileSync(path.join(schemaDirectory, "02_create_tables.sql"), "utf8");
        await connection.query(ddl);
      } catch {
        throw new Error("Schema mới tạo có thể chưa đầy đủ. Mở MySQL để kiểm tra database anh_nguyet trước khi tiếp tục.");
      }
    }

    const [columns] = await connection.execute(
      "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?", [database],
    );
    const present = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    const missing = Object.entries(requiredColumns).flatMap(([table, names]) =>
      names.map((name) => `${table}.${name}`).filter((column) => !present.has(column)),
    );
    if (missing.length) throw new Error("Schema thiếu thành phần cần thiết: " + missing.join(", "));

    const [ledger] = await connection.query("SELECT version, checksum FROM schema_migrations ORDER BY version");
    const directory = path.join(schemaDirectory, "migrations");
    const files = new Map(fs.readdirSync(directory).filter((file) => /^\d{3}_.+\.sql$/.test(file))
      .map((file) => [file.slice(0, 3), file]));
    for (const entry of ledger) {
      const version = String(entry.version).slice(0, 3).padStart(3, "0");
      const file = files.get(version);
      if (version === "000" && entry.checksum === "orders_000_contract_v1") continue;
      if (!file) {
        console.warn(`Ledger ${version}: thiếu source lịch sử để đối chiếu.`);
        continue;
      }
      const original = fs.readFileSync(path.join(directory, file));
      const normalized = original.toString("utf8").replace(/\r\n/g, "\n");
      // Tạo hoặc đối chiếu dấu SHA-256 để xác minh nguồn dữ liệu.
      const sha = (value) => createHash("sha256").update(value).digest("hex");
      if (![sha(original), sha(normalized)].includes(entry.checksum)) {
        throw new Error(`Checksum migration ${version} khác ledger. Liên hệ người quản trị database.`);
      }
    }
    console.log(`MySQL ${server.version}, schema ${database}, ledger ${ledger.length} dòng.`);
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  inspectInstallation(process.argv.includes("--initialize")).catch((error) => {
    const messages = {
      ER_BAD_DB_ERROR: "Chưa có database anh_nguyet. Dùng -InitializeDatabase để tạo mới hoặc phục hồi bản sao lưu theo tài liệu.",
      ER_DB_CREATE_EXISTS: "Database anh_nguyet đã tồn tại. Đã dừng khởi tạo để giữ nguyên dữ liệu.",
      ER_ACCESS_DENIED_ERROR: "MySQL từ chối kết nối. Kiểm tra tài khoản, mật khẩu và quyền trong server/.env.",
      ER_DBACCESS_DENIED_ERROR: "Tài khoản MySQL thiếu quyền đối với anh_nguyet.",
      ECONNREFUSED: "Không kết nối được MySQL. Khởi động MySQL Server và kiểm tra DB_HOST, DB_PORT.",
      ETIMEDOUT: "Hết thời gian kết nối tới MySQL. Kiểm tra DB_HOST, DB_PORT và mạng.",
    };
    console.error(messages[error.code] || (error.code ? `Lỗi kiểm tra MySQL (${error.code}).` : error.message));
    process.exitCode = 1;
  });
}
