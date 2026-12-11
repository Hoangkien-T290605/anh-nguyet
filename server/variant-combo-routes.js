// Router chuyên trách cho Variant, thuộc tính động và các kiểm tra giỏ/đơn liên quan Variant.
// Các đường dẫn Combo cũ trả HTTP 410 để báo tính năng đã ngừng phục vụ.
const express = require("express");
const { inventoryNoteForDisplay } = require("./simulation-orders");
const crypto = require("node:crypto");
const {
  hasRealClassifiedVariants,
  isLegacyVariant,
  isAllowedVariantSelection,
  resolveSafeDefaultVariant,
} = require("./variant-cart-policy");

const TABLES = {
  variants: ["product_option_groups", "product_option_values", "product_variants", "product_variant_option_values"],
  attributes: ["product_attribute_definitions", "product_attribute_options", "category_attribute_definitions", "product_attribute_values"],
  cart: ["cart_items"],
  orders: ["order_items", "inventory_movements"],
};

// Mang mã lỗi nghiệp vụ từ khối xử lý đến nơi tạo phản hồi HTTP.
class RouteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Thử lại có giới hạn khi SKU được tạo trùng chỉ mục duy nhất.
async function insertVariantWithGeneratedSku(connection, variant) {
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const sku = `VAR-${crypto.randomBytes(16).toString("hex").toUpperCase()}`;
    try {
      const [result] = await connection.execute(
        `INSERT INTO product_variants
         (product_id, sku, price, stock, image, combination_hash, is_default, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          variant.productId,
          sku,
          variant.price,
          0,
          variant.image,
          variant.combinationHash,
          variant.isDefault ? 1 : 0,
          variant.isActive,
        ],
      );
      return { result, sku };
    } catch (error) {
      const details = `${error?.message || ""} ${error?.sqlMessage || ""}`;
      const skuConflict = error?.code === "ER_DUP_ENTRY" &&
        /uq_product_variants_sku/i.test(details);
      if (!skuConflict) throw error;
      if (attempt === maxAttempts - 1) {
        throw new RouteError(503, "Không thể cấp SKU duy nhất. Vui lòng thử lại.");
      }
    }
  }
  throw new RouteError(503, "Không thể cấp SKU duy nhất. Vui lòng thử lại.");
}

// Chặn mã ngoài miền số nguyên dương có thể biểu diễn chính xác trong JavaScript.
function positiveId(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new RouteError(400, `${label} không hợp lệ`);
  return parsed;
}

// Chuẩn hóa chuỗi đầu vào và áp dụng giới hạn độ dài của trường.
function text(value, label, maximum, required = true) {
  if (typeof value !== "string") {
    if (!required && value == null) return null;
    throw new RouteError(400, `${label} không hợp lệ`);
  }
  const result = value.trim();
  if ((!result && required) || result.length > maximum) throw new RouteError(400, `${label} không hợp lệ`);
  return result || null;
}

// Kiểm tra số tiền theo độ chính xác được chấp nhận trước khi lưu.
function money(value, label) {
  if ((typeof value !== "string" && typeof value !== "number") ||
      !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))) {
    throw new RouteError(400, `${label} không hợp lệ`);
  }
  return String(value);
}

// Đổi tiền sang đơn vị nhỏ nhất bằng BigInt để tránh sai số khi đối chiếu.
function moneyCents(value, label) {
  const normalized = money(value, label);
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

// Chuẩn hóa giá trị cờ từ API thành 0 hoặc 1 để lưu MySQL.
function booleanValue(value, label) {
  if (value !== true && value !== false && value !== 0 && value !== 1) {
    throw new RouteError(400, `${label} không hợp lệ`);
  }
  return value === true || value === 1 ? 1 : 0;
}

// Tạo mã băm từ danh sách nhóm/giá trị thuộc tính để nhận biết tổ hợp Variant duy nhất.
// Hai thứ tự thuộc tính khác nhau vẫn được chuẩn hóa thành cùng tổ hợp hợp lệ.
function optionHash(pairs) {
  const canonical = pairs
    .slice()
    .sort((left, right) => left.groupId - right.groupId)
    .map((pair) => `${pair.groupId}:${pair.valueId}`)
    .join(",");
  return crypto.createHash("sha256").update(`variant-options:v1|${canonical}`, "utf8").digest();
}

const VARIANT_DELETE_REFERENCE_TABLES = [
  {
    table: "product_variant_option_values",
    constraint: "fk_product_variant_option_variant_product",
    message: "Variant đang được cấu hình phân loại và không thể xóa",
  },
  {
    table: "cart_items",
    constraint: "fk_cart_items_variant",
    message: "Variant đang có trong giỏ hàng và không thể xóa",
  },
  {
    table: "order_items",
    constraint: "fk_order_items_variant",
    message: "Variant đã được tham chiếu bởi đơn hàng và không thể xóa",
  },
  {
    table: "inventory_movements",
    constraint: "fk_inventory_movements_variant",
    message: "Variant đã có lịch sử tồn kho và không thể xóa",
  },
];

const VARIANT_DELETE_REQUIRED_COLUMNS = {
  product_variants: ["id", "product_id", "sku", "combination_hash", "is_default", "is_active"],
  products: ["id"],
  product_variant_option_values: ["variant_id", "product_id"],
  cart_items: ["variant_id", "product_id"],
  order_items: ["variant_id", "product_id"],
  inventory_movements: ["variant_id", "product_id"],
};

// Kiểm tra quan hệ cần thiết trước khi cho phép xóa Variant.
async function assertVariantDeletionSchema(connection) {
  const tableNames = Object.keys(VARIANT_DELETE_REQUIRED_COLUMNS);
  const [columnRows] = await connection.execute(
    `SELECT TABLE_NAME, COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${tableNames.map(() => "?").join(",")})`,
    tableNames,
  );
  const columnsByTable = new Map();
  for (const row of columnRows) {
    const columns = columnsByTable.get(row.TABLE_NAME) || new Set();
    columns.add(row.COLUMN_NAME);
    columnsByTable.set(row.TABLE_NAME, columns);
  }
  const missingColumns = Object.entries(VARIANT_DELETE_REQUIRED_COLUMNS)
    .flatMap(([table, columns]) => columns
      .filter((column) => !columnsByTable.get(table)?.has(column))
      .map((column) => `${table}.${column}`));
  if (missingColumns.length) {
    throw new RouteError(503, "Không thể xác minh đầy đủ schema tham chiếu Variant; chưa xóa");
  }

  const [foreignKeyRows] = await connection.execute(
    `SELECT kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.COLUMN_NAME,
            kcu.REFERENCED_TABLE_NAME, kcu.REFERENCED_COLUMN_NAME,
            kcu.ORDINAL_POSITION, rc.DELETE_RULE
     FROM information_schema.KEY_COLUMN_USAGE kcu
     INNER JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
       ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
      AND rc.TABLE_NAME = kcu.TABLE_NAME
      AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
     WHERE kcu.CONSTRAINT_SCHEMA = DATABASE()
       AND kcu.REFERENCED_TABLE_NAME = 'product_variants'`,
  );
  const constraints = new Map();
  for (const row of foreignKeyRows) {
    const key = `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`;
    const entries = constraints.get(key) || [];
    entries.push(row);
    constraints.set(key, entries);
  }
  if (constraints.size !== VARIANT_DELETE_REFERENCE_TABLES.length) {
    throw new RouteError(503, "Không thể xác minh đầy đủ ràng buộc tham chiếu Variant; chưa xóa");
  }

  for (const reference of VARIANT_DELETE_REFERENCE_TABLES) {
    const entries = constraints.get(`${reference.table}.${reference.constraint}`);
    if (!entries || entries.length !== 2) {
      throw new RouteError(503, "Không thể xác minh đầy đủ ràng buộc tham chiếu Variant; chưa xóa");
    }
    const ordered = entries.slice().sort((left, right) => left.ORDINAL_POSITION - right.ORDINAL_POSITION);
    const expected = [
      ["variant_id", "id"],
      ["product_id", "product_id"],
    ];
    if (ordered.some((row, index) =>
      row.COLUMN_NAME !== expected[index][0] ||
      row.REFERENCED_TABLE_NAME !== "product_variants" ||
      row.REFERENCED_COLUMN_NAME !== expected[index][1] ||
      String(row.DELETE_RULE).toUpperCase() !== "RESTRICT"
    )) {
      throw new RouteError(503, "Không thể xác minh đầy đủ ràng buộc tham chiếu Variant; chưa xóa");
    }
  }
}

// Chọn thông báo xung đột theo ràng buộc bị trùng.
function duplicateConflictMessage(error) {
  const details = `${error?.message || ""} ${error?.sqlMessage || ""}`;
  const key = /for key\s+['"`]([^'"`]+)['"`]/i.exec(details)?.[1]?.split(".").pop();
  switch (key) {
    case "uq_product_variants_sku":
      return "SKU do hệ thống tạo đã bị trùng. Vui lòng thử lại.";
    case "uq_product_variants_product_combination":
      return "Tổ hợp thuộc tính này đã có Variant. Hãy chọn tổ hợp khác.";
    case "uq_product_variants_single_default":
      return "Sản phẩm chỉ được có một Variant mặc định.";
    case "uq_product_option_groups_product_name":
      return "Tên nhóm thuộc tính này đã tồn tại trong sản phẩm.";
    case "uq_product_option_values_group_value":
      return "Giá trị này đã tồn tại trong nhóm thuộc tính.";
    case "uq_product_attribute_definitions_name":
      return "Tên thuộc tính này đã tồn tại.";
    default:
      return "Dữ liệu đã tồn tại theo một ràng buộc duy nhất. Hãy kiểm tra lại lựa chọn thuộc tính.";
  }
}

// Chặn tạo trùng tổ hợp thuộc tính của cùng sản phẩm.
async function assertVariantCombinationAvailable(connection, productId, combinationHash, hasOptions) {
  const [[existing]] = await connection.execute(
    `SELECT sku, is_default FROM product_variants
     WHERE product_id = ? AND combination_hash = ? LIMIT 1 FOR UPDATE`,
    [productId, combinationHash],
  );
  if (!existing) return;

  const sku = existing.sku ? ` (SKU ${existing.sku})` : "";
  if (!hasOptions && existing.is_default) {
    throw new RouteError(
      409,
      `Variant mặc định không thuộc tính${sku} đã tồn tại. Hãy tạo nhóm thuộc tính, thêm giá trị và chọn ít nhất một giá trị trước khi tạo Variant.`,
    );
  }
  throw new RouteError(
    409,
    `Tổ hợp thuộc tính${sku} đã tồn tại. Hãy chọn tổ hợp khác.`,
  );
}

// Kiểm tra các giá trị thuộc đúng nhóm thuộc tính của sản phẩm.
function validateVariantOptionSelection(groups, pairs) {
  const activeGroupById = new Map(groups.map((group) => [group.id, group]));
  if (pairs.some((pair) => !activeGroupById.has(pair.groupId))) {
    throw new RouteError(400, "Giá trị thuộc tính thuộc nhóm không hoạt động");
  }
  if (pairs.some((pair) => !activeGroupById.get(pair.groupId).is_variant_option)) {
    throw new RouteError(400, "Nhóm thuộc tính đã chọn không được cấu hình để tạo Variant");
  }

  const variantGroups = groups.filter((group) => group.is_variant_option);
  const selectedGroups = new Set(pairs.map((pair) => pair.groupId));
  if (variantGroups.some((group) => group.is_required && !selectedGroups.has(group.id))) {
    throw new RouteError(400, "Cần chọn giá trị cho mọi nhóm thuộc tính bắt buộc");
  }
  return variantGroups;
}

// Biểu diễn tổ hợp lựa chọn thành khóa ổn định để đối chiếu.
function lineHash(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

// Tạo hoặc đối chiếu giá trị xác thực dùng cho giá và lựa chọn của dòng giỏ.
function priceToken(userId, variantId, currentPrice) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new RouteError(503, "Chưa cấu hình khóa xác nhận giá");
  const payload = Buffer.from(JSON.stringify({
    user_id: Number(userId),
    variant_id: Number(variantId),
    price: String(currentPrice),
    expires_at: Date.now() + 10 * 60 * 1000,
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

// Tạo hoặc đối chiếu giá trị xác thực dùng cho giá và lựa chọn của dòng giỏ.
function verifyPriceToken(token, userId, variantId, currentPrice) {
  if (typeof token !== "string" || token.length > 2048) return false;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined || !process.env.JWT_SECRET) return false;
  const expected = crypto.createHmac("sha256", process.env.JWT_SECRET).update(payload).digest();
  let actual;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return false;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number(data.user_id) === Number(userId) &&
      Number(data.variant_id) === Number(variantId) &&
      String(data.price) === String(currentPrice) &&
      Number.isFinite(data.expires_at) && data.expires_at >= Date.now();
  } catch {
    return false;
  }
}

// Chuẩn hóa lỗi nghiệp vụ Variant trước khi trả phản hồi HTTP.
function sendError(res, error, context) {
  if (error instanceof RouteError) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  if (error?.code === "ER_DUP_ENTRY") {
    return res.status(409).json({ success: false, message: duplicateConflictMessage(error) });
  }
  if (error?.code === "ER_NO_REFERENCED_ROW_2" || error?.code === "ER_ROW_IS_REFERENCED_2") {
    return res.status(409).json({ success: false, message: "Dữ liệu đang được sử dụng và không thể thay đổi theo yêu cầu" });
  }
  console.error(context, error?.code || "UNKNOWN");
  return res.status(500).json({ success: false, message: "Không thể hoàn tất thao tác" });
}

// Hàm khởi tạo router kết nối các API Variant, thuộc tính, giỏ và tồn kho với pool MySQL.
// Đầu vào gồm pool kết nối và middleware xác thực; kết quả là Express Router hoàn chỉnh.
function createVariantComboRouter({ pool, authenticate, adminOnly, staffOnly }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (/^\/(?:api\/)?(?:combos|cart\/combos|admin\/combos)(?:\/|$)/.test(req.path)) {
      return res.status(410).json({
        success: false,
        message: "Chức năng Combo đã được thay thế bởi biến thể sản phẩm",
      });
    }
    return next();
  });
  let schemaStatus = new Map();
  let schemaStatusAt = 0;

  // Chọn ảnh phù hợp từ dữ liệu Variant và sản phẩm.
  async function resolveVariantProductImage(executor, productId, image) {
    if (image == null || image === "") return null;
    const [[product]] = await executor.execute(
      "SELECT id, image FROM products WHERE id = ?",
      [productId],
    );
    if (!product) throw new RouteError(404, "Không tìm thấy sản phẩm");
    if (product.image === image) return image;
    try {
      const [[galleryImage]] = await executor.execute(
        "SELECT id, image_url FROM product_images WHERE product_id = ? AND image_url = ? LIMIT 1",
        [productId, image],
      );
      if (galleryImage) return galleryImage.image_url;
    } catch (error) {
      if (error?.code !== "ER_NO_SUCH_TABLE") throw error;
    }
    throw new RouteError(400, "Ảnh Variant phải thuộc thư viện ảnh của chính sản phẩm");
  }

  // Kiểm tra schema đáp ứng thao tác Variant hoặc tồn kho trước khi truy vấn.
  async function requireTables(tables, res) {
    try {
      const expired = Date.now() - schemaStatusAt > 30000;
      const names = [...new Set(expired ? tables : tables.filter((name) => !schemaStatus.has(name)))];
      if (names.length) {
        const [rows] = await pool.execute(
          `SELECT TABLE_NAME FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${names.map(() => "?").join(",")})`,
          names,
        );
        if (expired) schemaStatus.clear();
        names.forEach((name) => schemaStatus.set(name, false));
        rows.forEach((row) => schemaStatus.set(row.TABLE_NAME, true));
        schemaStatusAt = Date.now();
      }
      const missing = tables.filter((name) => !schemaStatus.get(name));
      if (missing.length) {
        res.status(503).json({
          success: false,
          code: "VARIANT_SCHEMA_REQUIRED",
          message: "Variant chưa được kích hoạt trong cơ sở dữ liệu",
          missing_schema: missing,
        });
        return false;
      }
      return true;
    } catch (error) {
      console.error("Lỗi kiểm tra schema Variant:", error.code || "UNKNOWN");
      res.status(503).json({ success: false, message: "Không thể xác minh schema Variant" });
      return false;
    }
  }

  // Kiểm tra schema đáp ứng thao tác Variant hoặc tồn kho trước khi truy vấn.
  async function requireVariantInventory(res) {
    if (!(await requireTables([...TABLES.variants, "inventory_movements"], res))) return false;
    try {
      const requiredColumns = ["variant_id", "order_item_id", "idempotency_key"];
      const [rows] = await pool.execute(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_movements'
           AND COLUMN_NAME IN (${requiredColumns.map(() => "?").join(",")})`,
        requiredColumns,
      );
      if (rows.length !== requiredColumns.length) {
        res.status(503).json({
          success: false,
          code: "VARIANT_INVENTORY_SCHEMA_REQUIRED",
          message: "Tồn kho Variant chưa được kích hoạt đầy đủ",
        });
        return false;
      }
      return true;
    } catch (error) {
      console.error("Lỗi kiểm tra schema tồn Variant:", error.code || "UNKNOWN");
      res.status(503).json({ success: false, message: "Không thể xác minh schema tồn Variant" });
      return false;
    }
  }

  // Đọc các nhóm và giá trị lựa chọn để dựng cấu hình phân loại của sản phẩm.
  async function readVariantOptions(executor, variantIds) {
    if (!variantIds.length) return new Map();
    const [rows] = await executor.execute(
      `SELECT mapping.variant_id, mapping.option_group_id, mapping.option_value_id,
              option_group.name AS option_name, option_values.value AS option_value
       FROM product_variant_option_values mapping
       INNER JOIN product_option_groups option_group ON option_group.id = mapping.option_group_id
       INNER JOIN product_option_values option_values ON option_values.id = mapping.option_value_id
       WHERE mapping.variant_id IN (${variantIds.map(() => "?").join(",")})
       ORDER BY mapping.variant_id, option_group.sort_order, option_group.id`,
      variantIds,
    );
    const result = new Map();
    for (const row of rows) {
      const values = result.get(Number(row.variant_id)) || [];
      values.push({
        group_id: Number(row.option_group_id),
        value_id: Number(row.option_value_id),
        name: row.option_name,
        value: row.option_value,
      });
      result.set(Number(row.variant_id), values);
    }
    return result;
  }

  // Đọc các nhóm và giá trị lựa chọn để dựng cấu hình phân loại của sản phẩm.
  async function readProductOptionGroups(executor, productId, activeOnly = false) {
    const [attributeDefinitionTables] = await executor.execute(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_attribute_definitions'`,
    );
    const hasAttributeDefinitions = attributeDefinitionTables.length > 0;
    const attributeFlag = hasAttributeDefinitions
      ? "COALESCE(attribute_definition.is_variant_option, 1)"
      : "1";
    const attributeJoin = hasAttributeDefinitions
      ? "LEFT JOIN product_attribute_definitions attribute_definition ON attribute_definition.name = option_group.name"
      : "";
    const activeFilter = activeOnly ? " AND option_group.is_active = 1" : "";
    const [rows] = await executor.execute(
      `SELECT option_group.id, option_group.product_id, option_group.name,
              option_group.is_required, option_group.sort_order, option_group.is_active,
              ${attributeFlag} AS is_variant_option
       FROM product_option_groups option_group
       ${attributeJoin}
       WHERE option_group.product_id = ?${activeFilter}
       ORDER BY option_group.sort_order, option_group.id`,
      [productId],
    );
    return rows.map((row) => ({
      ...row,
      id: Number(row.id),
      product_id: Number(row.product_id),
      is_required: Boolean(row.is_required),
      is_active: Boolean(row.is_active),
      is_variant_option: Boolean(row.is_variant_option),
    }));
  }

  // Trả các Variant phục vụ lựa chọn phân loại trên trang sản phẩm.
  router.get("/api/products/:productId/variants", async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      const [products] = await pool.execute(
        "SELECT id, active FROM products WHERE id = ? LIMIT 1",
        [productId],
      );
      if (!products.length || !products[0].active) throw new RouteError(404, "Không tìm thấy sản phẩm đang kinh doanh");
      const [rows] = await pool.execute(
        `SELECT id, product_id, sku, price, stock, image, is_default, is_active
         FROM product_variants WHERE product_id = ? AND is_active = 1
         ORDER BY is_default DESC, price ASC, id ASC`,
        [productId],
      );
      const options = await readVariantOptions(pool, rows.map((row) => Number(row.id)));
      return res.json({
        success: true,
        data: rows.map((row) => ({
          id: Number(row.id),
          product_id: Number(row.product_id),
          sku: row.sku,
          price: Number(row.price),
          stock: Number(row.stock),
          image: row.image,
          is_default: Boolean(row.is_default),
          is_active: Boolean(row.is_active),
          options: options.get(Number(row.id)) || [],
          price_confirmation_token: priceToken(0, row.id, row.price),
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải Variant sản phẩm:");
    }
  });

      // Đọc giỏ Variant theo phiên và đối chiếu thông tin sản phẩm hiện tại.
      router.get("/api/cart/variants", authenticate, async (req, res) => {
        if (!(await requireTables([...TABLES.variants, ...TABLES.cart], res))) return;
        try {
          const [rows] = await pool.execute(
            `SELECT c.id AS cart_item_id,
                    COALESCE(c.product_id, v.product_id) AS product_id,
                    c.variant_id, c.quantity,
                    c.unit_price_snapshot, c.item_snapshot, c.availability_state,
                    v.sku, v.price, v.stock, v.is_active AS variant_active,
                    p.name, p.category, p.image, p.active AS product_active
             FROM cart_items c
             LEFT JOIN product_variants v
               ON v.id = c.variant_id
                  AND (c.product_id IS NULL OR v.product_id = c.product_id)
             LEFT JOIN products p ON p.id = COALESCE(c.product_id, v.product_id)
             WHERE c.user_id = ? AND c.item_type = 'variant'
             ORDER BY c.created_at, c.id`,
            [req.user.id],
          );
          const variantIds = rows.map((row) => Number(row.variant_id)).filter(Number.isSafeInteger);
          const options = await readVariantOptions(pool, variantIds);
          const cartProductIds = [...new Set(
            rows.map((row) => Number(row.product_id)).filter(Number.isSafeInteger),
          )];
          const catalogByProduct = new Map();
          if (cartProductIds.length) {
            const [catalogRows] = await pool.execute(
              `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                      v.is_active, v.combination_hash,
                      COUNT(mapping.option_value_id) AS option_count
               FROM product_variants v
               LEFT JOIN product_variant_option_values mapping
                 ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
               WHERE v.product_id IN (${cartProductIds.map(() => "?").join(",")})
               GROUP BY v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                        v.is_active, v.combination_hash`,
              cartProductIds,
            );
            for (const variant of catalogRows) {
              const productId = Number(variant.product_id);
              const variants = catalogByProduct.get(productId) || [];
              variants.push(variant);
              catalogByProduct.set(productId, variants);
            }
          }
          const data = rows.map((row) => {
            const snapshot = row.item_snapshot && typeof row.item_snapshot === "object"
              ? row.item_snapshot
              : {};
            const changed = row.price != null && String(row.price) !== String(row.unit_price_snapshot);
            const variantSelectionAllowed = isAllowedVariantSelection(
              catalogByProduct.get(Number(row.product_id)) || [],
              row.variant_id,
            );
            const unavailable = !row.variant_id || !row.product_active ||
              !row.variant_active || !variantSelectionAllowed;
            const item = {
              ...snapshot,
              id: Number(row.product_id || snapshot.product_id),
              _id: Number(row.product_id || snapshot.product_id),
              product_id: Number(row.product_id || snapshot.product_id),
              variant_id: row.variant_id == null ? null : Number(row.variant_id),
              quantity: Number(row.quantity),
              price: row.price == null ? Number(row.unit_price_snapshot) : Number(row.price),
              price_snapshot: Number(row.unit_price_snapshot),
              stock: row.stock == null ? 0 : Number(row.stock),
              sku: row.sku || snapshot.sku || null,
              name: row.name || snapshot.name || "Sản phẩm",
              category: row.category || snapshot.category || "",
              image: row.image || snapshot.image || null,
              options: options.get(Number(row.variant_id)) || snapshot.options || [],
              variant_name: (options.get(Number(row.variant_id)) || snapshot.options || [])
                .map((option) => `${option.name}: ${option.value}`)
                .join(" · ") || "Mặc định",
              price_changed: changed,
              unavailable,
              unavailableReason: unavailable
                ? variantSelectionAllowed
                  ? "Variant hoặc sản phẩm hiện không còn kinh doanh."
                  : "Variant đã lưu không khớp với phân loại thực tế của sản phẩm."
                : "",
              cart_item_id: Number(row.cart_item_id),
            };
            if (changed) item.price_confirmation_token = priceToken(req.user.id, row.variant_id, row.price);
            return item;
          });

          const [legacyRows] = await pool.execute(
            `SELECT ci.product_id, ci.quantity, p.name, p.category, p.image, p.active,
                    p.price AS legacy_price, p.stock AS legacy_stock
             FROM user_cart_items ci
             INNER JOIN products p ON p.id = ci.product_id
             WHERE ci.user_id = ? ORDER BY ci.created_at, ci.product_id`,
            [req.user.id],
          );
          const legacyProductIds = [...new Set(legacyRows.map((row) => Number(row.product_id)))];
          const legacyVariants = new Map();
          if (legacyProductIds.length) {
            const [variantRows] = await pool.execute(
              `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                      v.is_active, v.combination_hash,
                      COUNT(mapping.option_value_id) AS option_count
               FROM product_variants v
               LEFT JOIN product_variant_option_values mapping
                 ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
               WHERE v.product_id IN (${legacyProductIds.map(() => "?").join(",")})
               GROUP BY v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                        v.is_active, v.combination_hash`,
              legacyProductIds,
            );
            for (const variant of variantRows) {
              const productId = Number(variant.product_id);
              const variants = legacyVariants.get(productId) || [];
              variants.push(variant);
              legacyVariants.set(productId, variants);
            }
          }
          const safeDefaults = new Map(
            [...legacyVariants].map(([productId, variants]) => [
              productId,
              resolveSafeDefaultVariant(variants),
            ]),
          );
          const legacyVariantIds = [...safeDefaults.values()]
            .filter(Boolean)
            .map((variant) => Number(variant.id));
          const legacyOptions = await readVariantOptions(pool, legacyVariantIds);
          const byVariant = new Map(data.filter((item) => item.variant_id).map((item) => [item.variant_id, item]));
          for (const row of legacyRows) {
            const productId = Number(row.product_id);
            const safeDefault = safeDefaults.get(productId);
            const variantId = safeDefault ? Number(safeDefault.id) : null;
            const existing = variantId ? byVariant.get(variantId) : null;
            if (existing) {
              existing.quantity += Number(row.quantity);
              continue;
            }
            const needsReselection = !safeDefault;
            data.push({
              id: productId,
              _id: productId,
              product_id: productId,
              variant_id: variantId,
              quantity: Number(row.quantity),
              price: Number(safeDefault?.price ?? row.legacy_price),
              price_snapshot: Number(safeDefault?.price ?? row.legacy_price),
              stock: Number(safeDefault?.stock ?? row.legacy_stock),
              sku: safeDefault?.sku || null,
              name: row.name,
              category: row.category,
              image: row.image,
              options: variantId ? legacyOptions.get(variantId) || [] : [],
              variant_name: variantId
                ? (legacyOptions.get(variantId) || [])
                  .map((option) => `${option.name}: ${option.value}`)
                  .join(" · ") || "Mặc định"
                : null,
              active: Boolean(row.active),
              unavailable: !row.active || needsReselection,
              unavailableReason: !row.active
                ? "Sản phẩm hiện không kinh doanh."
                : needsReselection
                  ? hasRealClassifiedVariants(legacyVariants.get(productId) || [])
                    ? "Sản phẩm có phân loại; vui lòng chọn Variant trên trang chi tiết."
                    : "Không xác định an toàn được Variant mặc định; vui lòng tải lại giỏ hàng."
                  : "",
              ...(needsReselection ? { requires_reselection: true } : {}),
              legacy_cart: true,
            });
          }
          return res.json({ success: true, count: data.length, data });
        } catch (error) {
          return sendError(res, error, "Lỗi tải giỏ Variant:");
        }
      });

      // Đồng bộ giỏ tài khoản theo Variant: giữ đúng product/variant, kiểm tra số lượng và giá snapshot.
      router.put("/api/cart/variants", authenticate, async (req, res) => {
        if (!(await requireTables([...TABLES.variants, ...TABLES.cart], res))) return;
        let connection;
        try {
          if (!Array.isArray(req.body?.items) || req.body.items.length > 100) {
            throw new RouteError(400, "Giỏ hàng phải có tối đa 100 dòng");
          }
          const input = req.body.items.map((item, index) => {
            if (item?.item_type !== undefined &&
                !["product", "variant"].includes(item.item_type)) {
              throw new RouteError(400, `Loại dòng hàng thứ ${index + 1} không hợp lệ`);
            }
            if (item?.item_type === "variant" && item.variant_id == null) {
              throw new RouteError(400, `Variant thứ ${index + 1} không có mã hợp lệ`);
            }
            return {
              productId: item?.product_id == null ? null : positiveId(item.product_id, "Mã sản phẩm"),
              variantId: item?.variant_id == null ? null : positiveId(item.variant_id, "Mã Variant"),
              quantity: positiveId(item?.quantity, "Số lượng"),
              priceSnapshot: item?.price_snapshot == null ? null : money(item.price_snapshot, "Giá đã lưu"),
              priceToken: item?.price_confirmation_token,
            };
          });
          if (input.some((item) => item.quantity > 1000000)) throw new RouteError(400, "Số lượng vượt giới hạn cho phép");
          if (input.some((item) => item.variantId === null && item.productId === null)) throw new RouteError(400, "Mỗi dòng giỏ cần mã sản phẩm hoặc Variant");

          connection = await pool.getConnection();
          await connection.beginTransaction();
          const [storedCartRows] = await connection.execute(
            `SELECT variant_id, unit_price_snapshot FROM cart_items
             WHERE user_id = ? AND item_type = 'variant' FOR UPDATE`,
            [req.user.id],
          );
          const storedPrices = new Map(
            storedCartRows.map((row) => [Number(row.variant_id), String(row.unit_price_snapshot)]),
          );
          const explicitVariantIds = [...new Set(
            input.filter((item) => item.variantId !== null).map((item) => item.variantId),
          )].sort((a, b) => a - b);
          if (explicitVariantIds.length) {
            const [references] = await connection.execute(
              `SELECT id, product_id FROM product_variants
               WHERE id IN (${explicitVariantIds.map(() => "?").join(",")})`,
              explicitVariantIds,
            );
            const productByVariant = new Map(
              references.map((row) => [Number(row.id), Number(row.product_id)]),
            );
            for (const item of input) {
              if (item.variantId === null) continue;
              const productId = productByVariant.get(item.variantId);
              if (!productId) throw new RouteError(404, "Không tìm thấy Variant");
              if (item.productId !== null && item.productId !== productId) {
                throw new RouteError(400, "Variant không thuộc sản phẩm đã gửi");
              }
              item.productId = productId;
            }
          }
          const productIds = [...new Set(input.map((item) => item.productId))].sort((a, b) => a - b);
          for (const productId of productIds) {
            const [[product]] = await connection.execute(
              "SELECT id, name, category, image, active FROM products WHERE id = ? FOR UPDATE",
              [productId],
            );
            if (!product) throw new RouteError(404, "Không tìm thấy sản phẩm");
            if (!product.active) throw new RouteError(409, `Sản phẩm “${product.name}” hiện không kinh doanh`);
          }
          const candidatesByProduct = new Map();
          if (productIds.length) {
            const [candidateRows] = await connection.execute(
              `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                      v.is_active, v.combination_hash,
                      COUNT(mapping.option_value_id) AS option_count
               FROM product_variants v
               LEFT JOIN product_variant_option_values mapping
                 ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
               WHERE v.product_id IN (${productIds.map(() => "?").join(",")})
               GROUP BY v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                        v.is_active, v.combination_hash
               ORDER BY v.product_id, v.id`,
              productIds,
            );
            for (const variant of candidateRows) {
              const productId = Number(variant.product_id);
              const candidates = candidatesByProduct.get(productId) || [];
              candidates.push(variant);
              candidatesByProduct.set(productId, candidates);
            }
          }
          const unresolved = input.filter((item) => item.variantId === null);
          if (unresolved.length) {
            for (const item of unresolved) {
              const candidates = candidatesByProduct.get(item.productId) || [];
              const safeDefault = resolveSafeDefaultVariant(candidates);
              if (!safeDefault) {
                throw new RouteError(
                  409,
                  hasRealClassifiedVariants(candidates)
                    ? "Sản phẩm có phân loại; hãy chọn Variant trên trang chi tiết"
                    : "Không xác định an toàn được Variant mặc định; vui lòng tải lại giỏ hàng",
                );
              }
              item.variantId = Number(safeDefault.id);
            }
          }
          for (const item of input) {
            if (!isAllowedVariantSelection(
              candidatesByProduct.get(item.productId) || [],
              item.variantId,
            )) {
              throw new RouteError(
                409,
                "Variant đã chọn không khớp với phân loại thực tế của sản phẩm",
              );
            }
          }
          if (new Set(input.map((item) => item.variantId)).size !== input.length) {
            throw new RouteError(400, "Mỗi Variant chỉ được xuất hiện một lần trong giỏ");
          }
          const variantIds = [...input.map((item) => item.variantId)].sort((a, b) => a - b);
          const variantsById = new Map();
          for (const variantId of variantIds) {
            const [[variant]] = await connection.execute(
              `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.image,
                      v.is_active AS variant_active, p.name, p.category, p.image AS product_image,
                      p.active AS product_active
               FROM product_variants v INNER JOIN products p ON p.id = v.product_id
               WHERE v.id = ? FOR UPDATE`,
              [variantId],
            );
            if (!variant) throw new RouteError(404, "Không tìm thấy Variant");
            if (!variant.variant_active || !variant.product_active) throw new RouteError(409, `Variant của “${variant.name}” hiện không kinh doanh`);
            const requested = input.find((item) => item.variantId === variantId);
            if (Number(variant.stock) < requested.quantity) throw new RouteError(409, `Variant “${variant.name}” không đủ tồn kho`);
            const storedPrice = storedPrices.get(variantId);
            const submittedPrice = requested.priceSnapshot;
            const submittedPriceChanged = submittedPrice !== null &&
              moneyCents(submittedPrice, "Giá đã lưu") !== moneyCents(variant.price, "Giá Variant");
            if (((storedPrice !== undefined && storedPrice !== String(variant.price)) ||
                submittedPriceChanged) &&
                !verifyPriceToken(requested.priceToken, req.user.id, variantId, variant.price)) {
              throw new RouteError(409, "Giá Variant đã thay đổi; cần xác nhận giá mới trước khi tiếp tục");
            }
            variantsById.set(variantId, variant);
          }

          await connection.execute(
            "DELETE FROM cart_items WHERE user_id = ? AND item_type = 'variant'",
            [req.user.id],
          );
          for (const item of input) {
            const variant = variantsById.get(item.variantId);
            const optionMap = await readVariantOptions(connection, [item.variantId]);
            const options = optionMap.get(item.variantId) || [];
            variant.options = options;
            const snapshot = {
              product_id: Number(variant.product_id),
              name: variant.name,
              category: variant.category,
              image: variant.image || variant.product_image,
              sku: variant.sku,
              options,
            };
            const lineKey = lineHash(`variant:${item.variantId}`);
            await connection.execute(
              `INSERT INTO cart_items
               (user_id, item_type, product_id, variant_id, quantity, line_key,
                unit_price_snapshot, item_snapshot, availability_state)
               VALUES (?, 'variant', ?, ?, ?, ?, ?, ?, 'available')`,
              [req.user.id, variant.product_id, item.variantId, item.quantity, lineKey, variant.price, JSON.stringify(snapshot)],
            );
          }
          await connection.execute("DELETE FROM user_cart_items WHERE user_id = ?", [req.user.id]);
          await connection.commit();
          return res.json({
            success: true,
            count: input.length,
            data: input.map((item) => {
              const variant = variantsById.get(item.variantId);
              return {
                id: Number(variant.product_id),
                _id: Number(variant.product_id),
                product_id: Number(variant.product_id),
                variant_id: item.variantId,
                quantity: item.quantity,
                price: Number(variant.price),
                price_snapshot: Number(variant.price),
                stock: Number(variant.stock),
                sku: variant.sku,
                name: variant.name,
                variant_name: (variant.options || [])
                  .map((option) => `${option.name}: ${option.value}`)
                  .join(" · ") || "Mặc định",
                category: variant.category,
                image: variant.image || variant.product_image,
                options: variant.options || [],
              };
            }),
          });
        } catch (error) {
          await connection?.rollback().catch(() => {});
          return sendError(res, error, "Lỗi lưu giỏ Variant:");
        } finally {
          connection?.release();
        }
      });

  // Đọc nhóm thuộc tính và giá trị được cấu hình cho sản phẩm.
  router.get("/api/admin/products/:productId/options", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      const groups = await readProductOptionGroups(pool, productId);
      const [values] = await pool.execute(
        `SELECT id, option_group_id, product_id, value, sort_order, is_active
         FROM product_option_values WHERE product_id = ? ORDER BY option_group_id, sort_order, id`,
        [productId],
      );
      return res.json({
        success: true,
        data: groups.map((group) => ({
          ...group,
          values: values.filter((value) => Number(value.option_group_id) === Number(group.id))
            .map((value) => ({ ...value, id: Number(value.id), option_group_id: Number(value.option_group_id), is_active: Boolean(value.is_active) })),
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải nhóm thuộc tính:");
    }
  });

  // Tạo nhóm thuộc tính và các giá trị lựa chọn cho sản phẩm.
  router.post("/api/admin/products/:productId/options", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      const name = text(req.body?.name, "Tên nhóm thuộc tính", 100);
      const isRequired = booleanValue(req.body?.is_required, "Trạng thái bắt buộc");
      const dataType = ["text", "number", "measure", "select", "boolean"].includes(req.body?.data_type)
        ? req.body.data_type : "select";
      const unit = req.body?.unit == null || req.body?.unit === ""
        ? null
        : text(req.body.unit, "Đơn vị thuộc tính", 32);
      if (dataType === "measure" && !unit) throw new RouteError(400, "Thuộc tính đo lường phải có đơn vị");
      if (dataType !== "measure" && unit) throw new RouteError(400, "Chỉ thuộc tính đo lường mới có đơn vị");
      const isVariantOption = booleanValue(req.body?.is_variant_option ?? true, "Nhóm tạo Variant");
      const isFilterable = booleanValue(req.body?.is_filterable ?? false, "Trạng thái lọc thuộc tính");
      const values = req.body?.values;
      if (!Array.isArray(values) || values.length < 1 || values.length > 100) throw new RouteError(400, "Nhóm cần có từ 1 đến 100 giá trị");
      const normalizedValues = values.map((value) => text(value, "Giá trị thuộc tính", 100));
      if (new Set(normalizedValues.map((value) => value.toLocaleLowerCase("vi"))).size !== normalizedValues.length) {
        throw new RouteError(400, "Giá trị thuộc tính không được trùng");
      }
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[product]] = await connection.execute("SELECT id FROM products WHERE id = ? FOR UPDATE", [productId]);
      if (!product) throw new RouteError(404, "Không tìm thấy sản phẩm");
      if (isRequired) {
        const [[variantCount]] = await connection.execute(
          "SELECT COUNT(*) AS total FROM product_variants WHERE product_id = ?",
          [productId],
        );
        if (Number(variantCount.total) > 0) {
          throw new RouteError(
            409,
            "Không thể thêm nhóm bắt buộc khi Variant đã tồn tại; cần gán giá trị cho các Variant trước.",
          );
        }
      }
      const [groupResult] = await connection.execute(
        "INSERT INTO product_option_groups (product_id, name, is_required) VALUES (?, ?, ?)",
        [productId, name, isRequired],
      );
      const groupId = Number(groupResult.insertId);
      for (const [index, value] of normalizedValues.entries()) {
        await connection.execute(
          "INSERT INTO product_option_values (option_group_id, product_id, value, sort_order) VALUES (?, ?, ?, ?)",
          [groupId, productId, value, index],
        );
      }
      const [attributeTables] = await connection.execute(
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_attribute_definitions'",
      );
      if (attributeTables.length) {
        await connection.execute(
          `INSERT INTO product_attribute_definitions
           (name, data_type, unit, is_variant_option, is_filterable, is_active)
           VALUES (?, ?, ?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE
             data_type = VALUES(data_type),
             unit = VALUES(unit),
             is_variant_option = VALUES(is_variant_option),
             is_filterable = VALUES(is_filterable),
             is_active = 1`,
          [name, dataType, unit, isVariantOption, isFilterable],
        );
      }
      await connection.commit();
      return res.status(201).json({ success: true, data: { id: groupId, product_id: productId, name, is_required: Boolean(isRequired), values: normalizedValues } });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi tạo nhóm thuộc tính:");
    } finally {
      connection?.release();
    }
  });

  // Kiểm tra Variant phụ thuộc trước khi xóa nhóm thuộc tính.
  router.delete("/api/admin/options/:groupId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const groupId = positiveId(req.params.groupId, "Mã nhóm thuộc tính");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[group]] = await connection.execute(
        "SELECT id, product_id FROM product_option_groups WHERE id = ? FOR UPDATE",
        [groupId],
      );
      if (!group) throw new RouteError(404, "Không tìm thấy nhóm thuộc tính");
      const [[referenced]] = await connection.execute(
        `SELECT COUNT(*) AS total
         FROM product_variant_option_values mapping
         INNER JOIN product_option_values value ON value.id = mapping.option_value_id
         WHERE mapping.option_group_id = ? AND value.option_group_id = ?`,
        [groupId, groupId],
      );
      if (Number(referenced.total) > 0) {
        throw new RouteError(409, "Nhóm thuộc tính đang được Variant sử dụng; hãy cập nhật hoặc xóa Variant liên quan trước");
      }
      await connection.execute("DELETE FROM product_option_values WHERE option_group_id = ?", [groupId]);
      await connection.execute("DELETE FROM product_option_groups WHERE id = ?", [groupId]);
      await connection.commit();
      return res.json({ success: true, message: "Đã xóa nhóm thuộc tính" });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi xóa nhóm thuộc tính:");
    } finally {
      connection?.release();
    }
  });

  // Cập nhật thông tin nhóm và đồng bộ phần cấu hình liên quan.
  router.patch("/api/admin/options/:groupId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const groupId = positiveId(req.params.groupId, "Mã nhóm thuộc tính");
      const updates = [];
      const params = [];
      if (req.body?.name !== undefined) {
        updates.push("name = ?");
        params.push(text(req.body.name, "Tên nhóm thuộc tính", 100));
      }
      if (req.body?.is_required !== undefined) {
        updates.push("is_required = ?");
        params.push(booleanValue(req.body.is_required, "Trạng thái bắt buộc"));
      }
      if (req.body?.is_active !== undefined) {
        updates.push("is_active = ?");
        params.push(booleanValue(req.body.is_active, "Trạng thái nhóm"));
      }
      if (req.body?.sort_order !== undefined) {
        const sort = Number(req.body.sort_order);
        if (!Number.isSafeInteger(sort) || sort < 0 || sort > 4294967295) throw new RouteError(400, "Thứ tự hiển thị không hợp lệ");
        updates.push("sort_order = ?");
        params.push(sort);
      }
      if (!updates.length) throw new RouteError(400, "Không có thông tin cần cập nhật");
      if (req.body?.is_required === true || req.body?.is_required === 1) {
        const [[group]] = await pool.execute(
          "SELECT id, product_id FROM product_option_groups WHERE id = ? LIMIT 1",
          [groupId],
        );
        if (!group) throw new RouteError(404, "Không tìm thấy nhóm thuộc tính");
        connection = await pool.getConnection();
        await connection.beginTransaction();
        await connection.execute(
          "SELECT id FROM products WHERE id = ? FOR UPDATE",
          [group.product_id],
        );
        const [[lockedGroup]] = await connection.execute(
          "SELECT id, product_id FROM product_option_groups WHERE id = ? FOR UPDATE",
          [groupId],
        );
        if (!lockedGroup) throw new RouteError(404, "Không tìm thấy nhóm thuộc tính");
        const [[missingSelections]] = await connection.execute(
          `SELECT COUNT(*) AS total
           FROM product_variants variant
           WHERE variant.product_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM product_variant_option_values mapping
               WHERE mapping.variant_id = variant.id AND mapping.option_group_id = ?
             )`,
          [group.product_id, groupId],
        );
        if (Number(missingSelections.total) > 0) {
          throw new RouteError(409, "Không thể đặt nhóm thành bắt buộc khi Variant hiện có chưa có giá trị.");
        }
      }
      const executor = connection || pool;
      const [result] = await executor.execute(
        `UPDATE product_option_groups SET ${updates.join(", ")} WHERE id = ?`,
        [...params, groupId],
      );
      if (!result.affectedRows) throw new RouteError(404, "Không tìm thấy nhóm thuộc tính");
      if (connection) await connection.commit();
      return res.json({ success: true, message: "Đã cập nhật nhóm thuộc tính" });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi cập nhật nhóm thuộc tính:");
    } finally {
      connection?.release();
    }
  });

  // Kiểm tra dữ liệu đầu vào trước khi bổ sung giá trị thuộc tính.
  router.post("/api/admin/options/:groupId/values", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const groupId = positiveId(req.params.groupId, "Mã nhóm thuộc tính");
      const value = text(req.body?.value, "Giá trị thuộc tính", 100);
      const [[group]] = await pool.execute(
        "SELECT id, product_id FROM product_option_groups WHERE id = ? AND is_active = 1 LIMIT 1",
        [groupId],
      );
      if (!group) throw new RouteError(404, "Không tìm thấy nhóm thuộc tính đang hoạt động");
      const [result] = await pool.execute(
        "INSERT INTO product_option_values (option_group_id, product_id, value) VALUES (?, ?, ?)",
        [groupId, group.product_id, value],
      );
      return res.status(201).json({ success: true, data: { id: Number(result.insertId), option_group_id: groupId, product_id: Number(group.product_id), value } });
    } catch (error) {
      return sendError(res, error, "Lỗi tạo giá trị thuộc tính:");
    }
  });

  // Cập nhật giá trị thuộc tính theo mã.
  router.patch("/api/admin/options/values/:valueId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const valueId = positiveId(req.params.valueId, "Mã giá trị thuộc tính");
      const updates = [];
      const params = [];
      if (req.body?.value !== undefined) {
        updates.push("value = ?");
        params.push(text(req.body.value, "Giá trị thuộc tính", 100));
      }
      if (req.body?.is_active !== undefined) {
        updates.push("is_active = ?");
        params.push(booleanValue(req.body.is_active, "Trạng thái giá trị"));
      }
      if (req.body?.sort_order !== undefined) {
        const sort = Number(req.body.sort_order);
        if (!Number.isSafeInteger(sort) || sort < 0 || sort > 4294967295) throw new RouteError(400, "Thứ tự hiển thị không hợp lệ");
        updates.push("sort_order = ?");
        params.push(sort);
      }
      if (!updates.length) throw new RouteError(400, "Không có thông tin cần cập nhật");
      const [result] = await pool.execute(
        `UPDATE product_option_values SET ${updates.join(", ")} WHERE id = ?`,
        [...params, valueId],
      );
      if (!result.affectedRows) throw new RouteError(404, "Không tìm thấy giá trị thuộc tính");
      return res.json({ success: true, message: "Đã cập nhật giá trị thuộc tính" });
    } catch (error) {
      return sendError(res, error, "Lỗi cập nhật giá trị thuộc tính:");
    }
  });

  // Chỉ xóa giá trị thuộc tính nếu thỏa điều kiện tham chiếu.
  router.delete("/api/admin/options/values/:valueId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const valueId = positiveId(req.params.valueId, "Mã giá trị thuộc tính");
      const [[referenced]] = await pool.execute(
        "SELECT COUNT(*) AS total FROM product_variant_option_values WHERE option_value_id = ?",
        [valueId],
      );
      if (Number(referenced.total) > 0) {
        throw new RouteError(409, "Giá trị đang được một Variant sử dụng; hãy cập nhật hoặc xóa Variant liên quan trước");
      }
      const [result] = await pool.execute(
        "DELETE FROM product_option_values WHERE id = ?",
        [valueId],
      );
      if (!result.affectedRows) throw new RouteError(404, "Không tìm thấy giá trị thuộc tính");
      return res.json({ success: true, message: "Đã xóa giá trị thuộc tính" });
    } catch (error) {
      return sendError(res, error, "Lỗi xóa giá trị thuộc tính:");
    }
  });

  // Lấy Variant và trạng thái quản trị của sản phẩm.
  router.get("/api/admin/products/:productId/variants", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      const [rows] = await pool.execute(
        "SELECT id, product_id, sku, price, stock, image, is_default, is_active, created_at, updated_at FROM product_variants WHERE product_id = ? ORDER BY is_default DESC, id",
        [productId],
      );
      const options = await readVariantOptions(pool, rows.map((row) => Number(row.id)));
      return res.json({
        success: true,
        data: rows.map((row) => ({
          ...row,
          id: Number(row.id),
          product_id: Number(row.product_id),
          price: Number(row.price),
          stock: Number(row.stock),
          is_default: Boolean(row.is_default),
          is_active: Boolean(row.is_active),
          options: options.get(Number(row.id)) || [],
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải Variant quản trị:");
    }
  });

  // Chỉ cho sửa trực tiếp giá của Variant mặc định đủ điều kiện.
  router.put("/api/admin/products/:productId/default-variant-price", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      if (!req.body || Object.keys(req.body).some((key) => key !== "price") ||
          req.body.price === undefined) {
        throw new RouteError(400, "Chỉ được gửi giá cần cập nhật");
      }
      const price = money(req.body.price, "Giá Variant");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[product]] = await connection.execute(
        "SELECT id FROM products WHERE id = ? FOR UPDATE",
        [productId],
      );
      if (!product) throw new RouteError(404, "Không tìm thấy sản phẩm");
      const [variants] = await connection.execute(
        `SELECT id, sku, is_default, is_active
         FROM product_variants WHERE product_id = ? FOR UPDATE`,
        [productId],
      );
      if (variants.some((variant) => !/^LEGACY-/i.test(String(variant.sku || "")))) {
        throw new RouteError(409, "Sản phẩm có phân loại thực tế; hãy chỉnh giá riêng trong Quản lý phiên bản");
      }
      const defaults = variants.filter((variant) => Number(variant.is_default) === 1);
      if (defaults.length !== 1 || Number(defaults[0].is_active) !== 1) {
        throw new RouteError(409, "Không thể xác định duy nhất Variant mặc định đang kinh doanh");
      }
      const defaultVariant = defaults[0];
      await connection.execute(
        `UPDATE product_variants
         SET price = ?
         WHERE id = ? AND product_id = ? AND is_default = 1 AND is_active = 1`,
        [price, defaultVariant.id, productId],
      );
      await connection.commit();
      return res.json({
        success: true,
        message: "Đã cập nhật giá Variant mặc định",
        data: { variant_id: Number(defaultVariant.id), price: Number(price) },
      });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi cập nhật giá Variant mặc định:");
    } finally {
      connection?.release();
    }
  });

  // API quản trị tạo Variant mới từ giá, trạng thái và tổ hợp option_value hợp lệ.
  router.post("/api/admin/products/:productId/variants", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      if (Object.hasOwn(req.body || {}, "stock")) throw new RouteError(400, "Tồn kho chỉ được cập nhật qua chức năng quản lý tồn kho");
      if (Object.hasOwn(req.body || {}, "sku")) throw new RouteError(400, "SKU do hệ thống tự tạo và không thể nhập");
      const price = money(req.body?.price, "Giá Variant");
      const rawImage = text(req.body?.image, "Ảnh Variant", 2048, false);
      const active = booleanValue(req.body?.is_active ?? true, "Trạng thái Variant");
      const makeDefault = booleanValue(req.body?.is_default ?? false, "Variant mặc định");
      const valueIds = req.body?.option_value_ids ?? [];
      if (!Array.isArray(valueIds) || valueIds.length > 20) throw new RouteError(400, "Danh sách thuộc tính không hợp lệ");
      const normalizedValueIds = valueIds.map((id) => positiveId(id, "Mã giá trị thuộc tính"));
      if (new Set(normalizedValueIds).size !== normalizedValueIds.length) throw new RouteError(400, "Không được lặp giá trị thuộc tính");

      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[product]] = await connection.execute("SELECT id FROM products WHERE id = ? FOR UPDATE", [productId]);
      if (!product) throw new RouteError(404, "Không tìm thấy sản phẩm");
      const image = await resolveVariantProductImage(connection, productId, rawImage);
      const groups = await readProductOptionGroups(connection, productId, true);
      const [values] = normalizedValueIds.length
        ? await connection.execute(
          `SELECT id, option_group_id FROM product_option_values
           WHERE product_id = ? AND is_active = 1 AND id IN (${normalizedValueIds.map(() => "?").join(",")})
           ORDER BY option_group_id, id FOR UPDATE`,
          [productId, ...normalizedValueIds],
        )
        : [[]];
      if (values.length !== normalizedValueIds.length) throw new RouteError(400, "Có giá trị thuộc tính không thuộc sản phẩm hoặc đã bị ẩn");
      const pairs = values.map((value) => ({ groupId: Number(value.option_group_id), valueId: Number(value.id) }));
      if (new Set(pairs.map((pair) => pair.groupId)).size !== pairs.length) throw new RouteError(400, "Mỗi nhóm thuộc tính chỉ được chọn một giá trị");
      validateVariantOptionSelection(groups, pairs);
      const combinationHash = optionHash(pairs);
      await assertVariantCombinationAvailable(connection, productId, combinationHash, pairs.length > 0);
      const [[count]] = await connection.execute("SELECT COUNT(*) AS total FROM product_variants WHERE product_id = ?", [productId]);
      const isDefault = makeDefault || Number(count.total) === 0;
      if (!active && isDefault) throw new RouteError(400, "Variant mặc định phải đang hoạt động");
      if (isDefault) await connection.execute("UPDATE product_variants SET is_default = 0 WHERE product_id = ? AND is_default = 1", [productId]);
      const { result: insert, sku } = await insertVariantWithGeneratedSku(connection, {
        productId,
        price,
        image,
        combinationHash,
        isDefault,
        isActive: active,
      });
      for (const pair of pairs) {
        await connection.execute(
          `INSERT INTO product_variant_option_values
           (variant_id, option_value_id, option_group_id, product_id)
           SELECT ?, value.id, value.option_group_id, value.product_id
           FROM product_option_values value
           WHERE value.id = ? AND value.product_id = ?`,
          [insert.insertId, pair.valueId, productId],
        );
      }
      await connection.commit();
      return res.status(201).json({ success: true, data: { id: Number(insert.insertId), product_id: productId, sku, price: Number(price), stock: 0, is_default: Boolean(isDefault), is_active: Boolean(active), options: pairs } });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi tạo Variant:");
    } finally {
      connection?.release();
    }
  });

  // Kiểm tra tổ hợp, giá và thông tin Variant trước khi lưu.
  router.put("/api/admin/variants/:variantId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const variantId = positiveId(req.params.variantId, "Mã Variant");
      if (Object.hasOwn(req.body || {}, "stock") ||
          Object.hasOwn(req.body || {}, "option_value_ids") ||
          Object.hasOwn(req.body || {}, "sku")) {
        throw new RouteError(400, "SKU, tồn kho và tổ hợp thuộc tính không được sửa qua API thông tin Variant");
      }
      const updates = [];
      const values = [];
      if (req.body?.price !== undefined) {
        updates.push("price = ?");
        values.push(money(req.body.price, "Giá Variant"));
      }
      if (req.body?.image !== undefined) {
        // Liên kết ảnh được xác minh sau khi khóa Variant và xác nhận product_id.
      }
      if (req.body?.is_active !== undefined) {
        updates.push("is_active = ?");
        values.push(booleanValue(req.body.is_active, "Trạng thái Variant"));
      }
      const makeDefault = req.body?.is_default === undefined ? null : booleanValue(req.body.is_default, "Variant mặc định");
      if (!updates.length && makeDefault === null) throw new RouteError(400, "Không có thông tin cần cập nhật");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[variantReference]] = await connection.execute(
        "SELECT id, product_id FROM product_variants WHERE id = ?",
        [variantId],
      );
      if (!variantReference) throw new RouteError(404, "Không tìm thấy Variant");
      await connection.execute("SELECT id FROM products WHERE id = ? FOR UPDATE", [variantReference.product_id]);
      if (req.body?.image !== undefined) {
        const rawImage = text(req.body.image, "Ảnh Variant", 2048, false);
        const image = await resolveVariantProductImage(connection, variantReference.product_id, rawImage);
        updates.push("image = ?");
        values.push(image);
      }
      const [[variant]] = await connection.execute(
        "SELECT id, product_id, is_default, is_active FROM product_variants WHERE id = ? FOR UPDATE",
        [variantId],
      );
      if (!variant) throw new RouteError(404, "Không tìm thấy Variant");
      if (makeDefault !== null) {
        if (makeDefault && variant.is_active === 0 && req.body?.is_active !== true) throw new RouteError(409, "Không thể chọn Variant ngừng kinh doanh làm mặc định");
        if (!makeDefault && variant.is_default) throw new RouteError(409, "Sản phẩm phải giữ một Variant mặc định; hãy chọn Variant thay thế trước");
        if (makeDefault) {
          await connection.execute("UPDATE product_variants SET is_default = 0 WHERE product_id = ? AND is_default = 1", [variant.product_id]);
          updates.push("is_default = ?");
          values.push(1);
        }
      }
      if (req.body?.is_active === false && variant.is_default && makeDefault !== 1) {
        throw new RouteError(409, "Hãy chọn Variant mặc định thay thế trước khi ngừng kinh doanh Variant này");
      }
      if (updates.length) {
        await connection.execute(`UPDATE product_variants SET ${updates.join(", ")} WHERE id = ?`, [...values, variantId]);
      }
      await connection.commit();
      return res.json({ success: true, message: "Đã cập nhật Variant" });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi cập nhật Variant:");
    } finally {
      connection?.release();
    }
  });

  // Kiểm tra các tham chiếu đơn, giỏ và tồn trước khi xóa Variant.
  router.delete("/api/admin/variants/:variantId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const variantId = positiveId(req.params.variantId, "Mã Variant");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      await assertVariantDeletionSchema(connection);
      const [[variantReference]] = await connection.execute(
        "SELECT id, product_id FROM product_variants WHERE id = ?",
        [variantId],
      );
      if (!variantReference) throw new RouteError(404, "Không tìm thấy Variant");
      const [[product]] = await connection.execute(
        "SELECT id FROM products WHERE id = ? FOR UPDATE",
        [variantReference.product_id],
      );
      if (!product) throw new RouteError(409, "Không thể xác minh sản phẩm của Variant; chưa xóa");
      const [[variant]] = await connection.execute(
        `SELECT id, product_id, sku, combination_hash, is_default, is_active
         FROM product_variants WHERE id = ? AND product_id = ? FOR UPDATE`,
        [variantId, variantReference.product_id],
      );
      if (!variant) throw new RouteError(404, "Không tìm thấy Variant");

      const referenceCounts = new Map();
      for (const reference of VARIANT_DELETE_REFERENCE_TABLES) {
        const [[count]] = await connection.execute(
          `SELECT COUNT(*) AS total FROM \`${reference.table}\` WHERE variant_id = ?`,
          [variantId],
        );
        const total = Number(count?.total);
        if (!Number.isSafeInteger(total) || total < 0) {
          throw new RouteError(503, "Không thể xác minh đầy đủ tham chiếu Variant; chưa xóa");
        }
        referenceCounts.set(reference.table, total);
      }

      if (isLegacyVariant(variant)) {
        throw new RouteError(409, "Variant LEGACY được bảo toàn và không thể xóa");
      }
      const blockingReference = VARIANT_DELETE_REFERENCE_TABLES.find(
        (reference) => reference.table !== "product_variant_option_values" &&
          referenceCounts.get(reference.table) > 0,
      );
      if (blockingReference) throw new RouteError(409, blockingReference.message);

      const [productVariants] = await connection.execute(
        `SELECT id, is_default, is_active
         FROM product_variants WHERE product_id = ? FOR UPDATE`,
        [variant.product_id],
      );
      const remainingVariants = productVariants.filter(
        (item) => String(item.id) !== String(variantId),
      );
      if (Number(variant.is_default) === 1) {
        throw new RouteError(409, "Không thể xóa Variant mặc định; hãy chọn Variant mặc định thay thế trước");
      }
      if (!remainingVariants.length) {
        throw new RouteError(409, "Không thể xóa Variant cuối cùng của sản phẩm");
      }
      const activeDefaults = remainingVariants.filter(
        (item) => Number(item.is_default) === 1 && Number(item.is_active) === 1,
      );
      if (activeDefaults.length !== 1) {
        throw new RouteError(409, "Sản phẩm phải còn đúng một Variant mặc định đang kinh doanh");
      }
      const optionMappingCount = referenceCounts.get("product_variant_option_values");
      if (optionMappingCount > 0) {
        const [mappingResult] = await connection.execute(
          "DELETE FROM product_variant_option_values WHERE variant_id = ? AND product_id = ?",
          [variantId, variant.product_id],
        );
        if (mappingResult.affectedRows !== optionMappingCount) {
          throw new RouteError(409, "Không thể xác nhận xóa liên kết phân loại; dữ liệu Variant được giữ nguyên");
        }
      }
      const [result] = await connection.execute(
        "DELETE FROM product_variants WHERE id = ? AND product_id = ?",
        [variantId, variant.product_id],
      );
      if (result.affectedRows !== 1) {
        throw new RouteError(409, "Không thể xác nhận xóa Variant; dữ liệu được giữ nguyên");
      }
      await connection.commit();
      return res.json({ success: true, message: "Đã xóa Variant" });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi xóa Variant:");
    } finally {
      connection?.release();
    }
  });

  // Ghi nhập/xuất tồn theo từng Variant, có khóa Idempotency-Key để tránh ghi trùng.
  router.post("/api/admin/variants/:variantId/movements", authenticate, staffOnly, async (req, res) => {
    if (!(await requireVariantInventory(res))) return;
    let connection;
    let variantId;
    let movementType;
    let quantity;
    let normalizedNote;
    let idempotencyKey;
    try {
      variantId = positiveId(req.params.variantId, "Mã Variant");
      ({ movement_type: movementType, quantity } = req.body || {});
      const { note } = req.body || {};
      if (!["inbound", "outbound"].includes(movementType) ||
          !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000) {
        throw new RouteError(400, "Loại hoặc số lượng điều chỉnh tồn kho không hợp lệ");
      }
      normalizedNote = text(note, "Ghi chú", 500);
      const suppliedKey = req.get("Idempotency-Key");
      if (typeof suppliedKey !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suppliedKey)) {
        throw new RouteError(400, "Idempotency-Key phải là UUID hợp lệ");
      }
      idempotencyKey = crypto.createHash("sha256").update(suppliedKey.toLowerCase(), "ascii").digest("hex");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[variant]] = await connection.execute(
        "SELECT id, product_id, stock FROM product_variants WHERE id = ? FOR UPDATE",
        [variantId],
      );
      if (!variant) throw new RouteError(404, "Không tìm thấy Variant");
      const [[existing]] = await connection.execute(
        `SELECT id, product_id, variant_id, admin_user_id, movement_type, quantity, note, stock_before, stock_after
         FROM inventory_movements WHERE idempotency_key = ?`,
        [idempotencyKey],
      );
      if (existing) {
        if (Number(existing.variant_id) !== variantId || existing.movement_type !== movementType ||
            Number(existing.quantity) !== quantity || existing.note !== normalizedNote ||
            Number(existing.admin_user_id) !== Number(req.user.id)) {
          throw new RouteError(409, "Idempotency-Key đã được dùng cho một điều chỉnh tồn khác");
        }
        await connection.commit();
        return res.json({ success: true, message: "Điều chỉnh tồn kho đã được ghi nhận trước đó", data: existing });
      }
      const before = Number(variant.stock);
      const after = movementType === "inbound" ? before + quantity : before - quantity;
      if (!Number.isSafeInteger(after) || after < 0 || after > 4294967295) {
        throw new RouteError(409, after < 0 ? "Số lượng xuất vượt tồn Variant hiện tại" : "Tồn Variant vượt giới hạn dữ liệu");
      }
      await connection.execute("UPDATE product_variants SET stock = ? WHERE id = ?", [after, variantId]);
      await connection.execute(
        `INSERT INTO inventory_movements
         (product_id, variant_id, admin_user_id, movement_type, quantity, stock_before, stock_after, note, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [variant.product_id, variantId, req.user.id, movementType, quantity, before, after, normalizedNote, idempotencyKey],
      );
      await connection.commit();
      return res.status(201).json({
        success: true,
        message: "Đã ghi nhận biến động tồn Variant",
        data: { product_id: Number(variant.product_id), variant_id: variantId, movement_type: movementType, quantity, stock_before: before, stock_after: after },
      });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      if (error?.code === "ER_DUP_ENTRY" && idempotencyKey) {
        try {
          const [[existing]] = await pool.execute(
            `SELECT id, product_id, variant_id, admin_user_id, movement_type, quantity, note, stock_before, stock_after
             FROM inventory_movements WHERE idempotency_key = ?`,
            [idempotencyKey],
          );
          if (existing) {
            if (Number(existing.variant_id) !== variantId || existing.movement_type !== movementType ||
                Number(existing.quantity) !== quantity || existing.note !== normalizedNote ||
                Number(existing.admin_user_id) !== Number(req.user.id)) {
              throw new RouteError(409, "Idempotency-Key đã được dùng cho một điều chỉnh tồn khác");
            }
            return res.json({ success: true, message: "Điều chỉnh tồn kho đã được ghi nhận trước đó", data: existing });
          }
        } catch (lookupError) {
          return sendError(res, lookupError, "Lỗi xác minh Idempotency-Key tồn kho:");
        }
      }
      return sendError(res, error, "Lỗi điều chỉnh tồn Variant:");
    } finally {
      connection?.release();
    }
  });

  // Trả nhật ký nhập xuất của Variant theo quyền tác nghiệp.
  router.get("/api/admin/variants/:variantId/movements", authenticate, staffOnly, async (req, res) => {
    if (!(await requireVariantInventory(res))) return;
    try {
      const variantId = positiveId(req.params.variantId, "Mã Variant");
      const [rows] = await pool.execute(
        `SELECT movement.id, movement.product_id, movement.variant_id,
                movement.order_item_id, movement.movement_type, movement.quantity,
                movement.stock_before, movement.stock_after, movement.note,
                movement.created_at, users.full_name AS admin_name
         FROM inventory_movements movement
         LEFT JOIN users ON users.id = movement.admin_user_id
         WHERE movement.variant_id = ?
         ORDER BY movement.id DESC
         LIMIT 100`,
        [variantId],
      );
      return res.json({
        success: true,
        data: rows.map((row) => ({
          ...row,
          id: Number(row.id),
          product_id: Number(row.product_id),
          variant_id: Number(row.variant_id),
          order_item_id: row.order_item_id == null ? null : Number(row.order_item_id),
          note: inventoryNoteForDisplay(row.note),
          quantity: Number(row.quantity),
          stock_before: Number(row.stock_before),
          stock_after: Number(row.stock_after),
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải lịch sử tồn Variant:");
    }
  });

  return router;
}

module.exports = {
  createVariantComboRouter,
  insertVariantWithGeneratedSku,
  optionHash,
  assertVariantCombinationAvailable,
  duplicateConflictMessage,
  validateVariantOptionSelection,
  verifyPriceToken,
};
