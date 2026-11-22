// Router chuyên trách cho Variant, thuộc tính động và các kiểm tra giỏ/đơn liên quan Variant.
// Các tuyến Combo cũ được giữ ở lớp cũ nhưng không còn là luồng nghiệp vụ Variant-only.
const express = require("express");
const crypto = require("node:crypto");

const TABLES = {
  variants: ["product_option_groups", "product_option_values", "product_variants", "product_variant_option_values"],
  attributes: ["product_attribute_definitions", "product_attribute_options", "category_attribute_definitions", "product_attribute_values"],
  combos: ["combos", "combo_revisions", "combo_items", "combo_rules", "combo_eligible_variants"],
  cart: ["cart_items", "cart_item_components"],
  orders: ["order_items", "order_item_components", "inventory_movements"],
};

class RouteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function positiveId(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new RouteError(400, `${label} không hợp lệ`);
  return parsed;
}

function text(value, label, maximum, required = true) {
  if (typeof value !== "string") {
    if (!required && value == null) return null;
    throw new RouteError(400, `${label} không hợp lệ`);
  }
  const result = value.trim();
  if ((!result && required) || result.length > maximum) throw new RouteError(400, `${label} không hợp lệ`);
  return result || null;
}

function money(value, label) {
  if ((typeof value !== "string" && typeof value !== "number") ||
      !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))) {
    throw new RouteError(400, `${label} không hợp lệ`);
  }
  return String(value);
}

function moneyCents(value, label) {
  const normalized = money(value, label);
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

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

function lineHash(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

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

function sendError(res, error, context) {
  if (error instanceof RouteError) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  if (error?.code === "ER_DUP_ENTRY") {
    return res.status(409).json({ success: false, message: "Mã SKU, tên hoặc tổ hợp đã tồn tại" });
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
    if (/^\/api\/(?:combos|cart\/combos|admin\/combos)(?:\/|$)/.test(req.path)) {
      return res.status(410).json({
        success: false,
        message: "Chức năng Combo đã được thay thế bởi biến thể sản phẩm",
      });
    }
    return next();
  });
  let schemaStatus = new Map();
  let schemaStatusAt = 0;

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

  async function requireTables(tables, res) {
    try {
      if (Date.now() - schemaStatusAt > 30000) {
        const names = [...new Set(Object.values(TABLES).flat())];
        const [rows] = await pool.execute(
          `SELECT TABLE_NAME FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${names.map(() => "?").join(",")})`,
          names,
        );
        schemaStatus = new Map(names.map((name) => [name, false]));
        rows.forEach((row) => schemaStatus.set(row.TABLE_NAME, true));
        schemaStatusAt = Date.now();
      }
      const missing = tables.filter((name) => !schemaStatus.get(name));
      if (missing.length) {
        res.status(503).json({
          success: false,
          code: "VARIANT_COMBO_SCHEMA_REQUIRED",
          message: "Variant và Combo chưa được kích hoạt trong cơ sở dữ liệu",
          missing_schema: missing,
        });
        return false;
      }
      return true;
    } catch (error) {
      console.error("Lỗi kiểm tra schema Variant/Combo:", error.code || "UNKNOWN");
      res.status(503).json({ success: false, message: "Không thể xác minh schema Variant/Combo" });
      return false;
    }
  }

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

  async function readVariantOptions(executor, variantIds) {
    if (!variantIds.length) return new Map();
    const [rows] = await executor.execute(
      `SELECT mapping.variant_id, mapping.option_group_id, mapping.option_value_id,
              groups.name AS option_name, option_values.value AS option_value
       FROM product_variant_option_values mapping
       INNER JOIN product_option_groups groups ON groups.id = mapping.option_group_id
       INNER JOIN product_option_values option_values ON option_values.id = mapping.option_value_id
       WHERE mapping.variant_id IN (${variantIds.map(() => "?").join(",")})
       ORDER BY mapping.variant_id, groups.sort_order, groups.id`,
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

  async function publicCombo(executor, comboId) {
    const [rows] = await executor.execute(
      `SELECT c.id AS combo_id, c.combo_type, c.is_active, r.id AS revision_id,
              r.revision_no, r.name, r.description, r.image, r.pricing_mode,
              r.fixed_price, r.discount_value, r.starts_at, r.ends_at
       FROM combos c
       INNER JOIN combo_revisions r
         ON r.id = c.current_revision_id AND r.combo_id = c.id
       WHERE c.id = ? AND c.is_active = 1 AND r.is_published = 1
         AND (r.starts_at IS NULL OR r.starts_at <= UTC_TIMESTAMP(3))
         AND (r.ends_at IS NULL OR r.ends_at > UTC_TIMESTAMP(3))
       LIMIT 1`,
      [comboId],
    );
    if (!rows.length) throw new RouteError(404, "Combo không còn khả dụng");
    const combo = rows[0];
    combo.combo_id = Number(combo.combo_id);
    combo.revision_id = Number(combo.revision_id);
    combo.revision_no = Number(combo.revision_no);
    if (combo.combo_type === "fixed") {
      const [components] = await executor.execute(
        `SELECT i.variant_id, i.quantity_per_bundle, p.id AS product_id, p.name AS product_name,
                p.category, p.image, p.active AS product_active,
                v.sku, v.price, v.stock, v.is_active
         FROM combo_items i
         INNER JOIN product_variants v ON v.id = i.variant_id
         INNER JOIN products p ON p.id = v.product_id
         WHERE i.combo_revision_id = ? ORDER BY i.sort_order, i.variant_id`,
        [combo.revision_id],
      );
      combo.components = components.map((item) => ({
        variant_id: Number(item.variant_id),
        product_id: Number(item.product_id),
        product_name: item.product_name,
        category: item.category,
        image: item.image,
        sku: item.sku,
        unit_price: Number(item.price),
        stock: Number(item.stock),
        active: Boolean(item.is_active && item.product_active),
        quantity_per_bundle: Number(item.quantity_per_bundle),
      }));
      const options = await readVariantOptions(executor, combo.components.map((item) => item.variant_id));
      combo.components.forEach((item) => { item.options = options.get(item.variant_id) || []; });
      combo.rules = null;
      combo.eligible_variants = [];
    } else {
      const [[rules]] = await executor.execute(
        "SELECT min_items, max_items, min_distinct_variants, max_distinct_variants FROM combo_rules WHERE combo_revision_id = ?",
        [combo.revision_id],
      );
      const [eligible] = await executor.execute(
        `SELECT e.variant_id, e.min_quantity_per_bundle, e.max_quantity_per_bundle,
                v.sku, v.price, v.stock, v.is_active, p.id AS product_id, p.name AS product_name,
                p.category, p.image, p.active AS product_active
         FROM combo_eligible_variants e
         INNER JOIN product_variants v ON v.id = e.variant_id
         INNER JOIN products p ON p.id = v.product_id
         WHERE e.combo_revision_id = ? ORDER BY e.sort_order, e.variant_id`,
        [combo.revision_id],
      );
      combo.components = [];
      combo.rules = rules ? {
        min_items: Number(rules.min_items),
        max_items: Number(rules.max_items),
        min_distinct_variants: Number(rules.min_distinct_variants),
        max_distinct_variants: Number(rules.max_distinct_variants),
      } : null;
      combo.eligible_variants = eligible.map((item) => ({
        variant_id: Number(item.variant_id),
        product_id: Number(item.product_id),
        product_name: item.product_name,
        category: item.category,
        image: item.image,
        sku: item.sku,
        unit_price: Number(item.price),
        stock: Number(item.stock),
        active: Boolean(item.is_active && item.product_active),
        min_quantity_per_bundle: Number(item.min_quantity_per_bundle),
        max_quantity_per_bundle: item.max_quantity_per_bundle == null ? null : Number(item.max_quantity_per_bundle),
      }));
      const options = await readVariantOptions(executor, combo.eligible_variants.map((item) => item.variant_id));
      combo.eligible_variants.forEach((item) => { item.options = options.get(item.variant_id) || []; });
    }
    if (combo.combo_type === "fixed") {
      const evaluated = resolveComboSelection(combo, []);
      combo.unit_price = evaluated.unit_price;
      combo.available = combo.components.every((item) =>
        item.active && item.stock >= item.quantity_per_bundle,
      );
      combo.unavailable_reason = combo.available ? "" : "Có thành phần Combo không đủ tồn kho hoặc đã ngừng kinh doanh.";
    } else {
      combo.unit_price = null;
      combo.available = Boolean(combo.eligible_variants.some((item) => item.active && item.stock > 0));
      combo.unavailable_reason = combo.available ? "" : "Không có Variant thành phần đang kinh doanh.";
    }
    return combo;
  }

  function resolveComboSelection(combo, requested) {
    let components;
    if (combo.combo_type === "fixed") {
      components = combo.components.map((item) => ({
        ...item,
        quantity_per_bundle: item.quantity_per_bundle,
      }));
    } else {
      if (!Array.isArray(requested) || !requested.length) {
        throw new RouteError(400, "Vui lòng chọn thành phần cho Custom Combo");
      }
      const eligible = new Map(combo.eligible_variants.map((item) => [item.variant_id, item]));
      const seen = new Set();
      components = requested.map((choice) => {
        const variantId = positiveId(choice?.variant_id, "Mã Variant thành phần");
        const quantity = positiveId(choice?.quantity_per_bundle, "Số lượng thành phần");
        if (quantity > 1000000) throw new RouteError(400, "Số lượng thành phần vượt giới hạn cho phép");
        const variant = eligible.get(variantId);
        if (!variant || seen.has(variantId)) throw new RouteError(400, "Lựa chọn Variant không thuộc revision Combo hoặc bị trùng");
        if (quantity < variant.min_quantity_per_bundle ||
            (variant.max_quantity_per_bundle !== null && quantity > variant.max_quantity_per_bundle)) {
          throw new RouteError(400, `Số lượng ${variant.product_name} không nằm trong giới hạn cho phép`);
        }
        seen.add(variantId);
        return { ...variant, quantity_per_bundle: quantity };
      });
      const rules = combo.rules;
      const total = components.reduce((sum, item) => sum + item.quantity_per_bundle, 0);
      if (!rules || total < rules.min_items || total > rules.max_items ||
          components.length < rules.min_distinct_variants ||
          components.length > rules.max_distinct_variants) {
        throw new RouteError(400, "Lựa chọn chưa đáp ứng giới hạn số món hoặc số loại Variant");
      }
    }

    const componentsTotal = components.reduce(
      (sum, item) => sum + moneyCents(item.unit_price, "Giá thành phần") * BigInt(item.quantity_per_bundle),
      0n,
    );
    let unitPrice = componentsTotal;
    if (combo.pricing_mode === "fixed_price") {
      unitPrice = moneyCents(combo.fixed_price, "Giá Combo");
    } else if (combo.pricing_mode === "percent_off") {
      const discountBasis = moneyCents(combo.discount_value, "Mức giảm");
      unitPrice = componentsTotal - (componentsTotal * discountBasis / 10000n);
    } else if (combo.pricing_mode === "fixed_discount") {
      const discount = moneyCents(combo.discount_value, "Mức giảm");
      unitPrice = componentsTotal > discount ? componentsTotal - discount : 0n;
    }
    if (unitPrice > 999999999999n) {
      throw new RouteError(400, "Giá một bộ Combo vượt giới hạn dữ liệu");
    }
    return {
      components,
      unit_price: Number(unitPrice) / 100,
      unit_price_cents: unitPrice,
    };
  }

  function comboLineKey(comboId, revisionId, components) {
    const selection = components
      .slice()
      .sort((left, right) => left.variant_id - right.variant_id)
      .map((item) => `${item.variant_id}:${item.quantity_per_bundle}`)
      .join(",");
    return lineHash(`combo:${comboId}:${revisionId}:${selection}`);
  }

  // API công khai đọc các tổ hợp Variant đang kinh doanh để trang chi tiết cập nhật giá/tồn/ảnh.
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

      router.get("/api/cart/variants", authenticate, async (req, res) => {
        if (!(await requireTables([...TABLES.variants, ...TABLES.cart], res))) return;
        try {
          const [rows] = await pool.execute(
            `SELECT c.id AS cart_item_id, c.product_id, c.variant_id, c.quantity,
                    c.bundle_quantity,
                    c.unit_price_snapshot, c.item_snapshot, c.availability_state,
                    v.sku, v.price, v.stock, v.is_active AS variant_active,
                    p.name, p.category, p.image, p.active AS product_active
             FROM cart_items c
             LEFT JOIN product_variants v ON v.id = c.variant_id
             LEFT JOIN products p ON p.id = COALESCE(c.product_id, v.product_id)
             WHERE c.user_id = ? AND c.item_type = 'variant'
             ORDER BY c.created_at, c.id`,
            [req.user.id],
          );
          const variantIds = rows.map((row) => Number(row.variant_id)).filter(Number.isSafeInteger);
          const options = await readVariantOptions(pool, variantIds);
          const data = rows.map((row) => {
            const snapshot = row.item_snapshot && typeof row.item_snapshot === "object"
              ? row.item_snapshot
              : {};
            const changed = row.price != null && String(row.price) !== String(row.unit_price_snapshot);
            const unavailable = !row.variant_id || !row.product_active || !row.variant_active;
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
              price_changed: changed,
              unavailable,
              unavailableReason: unavailable ? "Variant hoặc sản phẩm hiện không còn kinh doanh." : "",
              cart_item_id: Number(row.cart_item_id),
            };
            if (changed) item.price_confirmation_token = priceToken(req.user.id, row.variant_id, row.price);
            return item;
          });

          const [legacyRows] = await pool.execute(
            `SELECT ci.product_id, ci.quantity, p.name, p.category, p.image, p.active,
                    p.price AS legacy_price, p.stock AS legacy_stock,
                    v.id AS variant_id, v.sku, v.price AS variant_price, v.stock AS variant_stock
             FROM user_cart_items ci
             INNER JOIN products p ON p.id = ci.product_id
             LEFT JOIN product_variants v ON v.product_id = p.id AND v.is_default = 1
             WHERE ci.user_id = ? ORDER BY ci.created_at, ci.product_id`,
            [req.user.id],
          );
          const byVariant = new Map(data.filter((item) => item.variant_id).map((item) => [item.variant_id, item]));
          for (const row of legacyRows) {
            const variantId = row.variant_id == null ? null : Number(row.variant_id);
            const existing = variantId ? byVariant.get(variantId) : null;
            if (existing) {
              existing.quantity += Number(row.quantity);
              continue;
            }
            data.push({
              id: Number(row.product_id),
              _id: Number(row.product_id),
              product_id: Number(row.product_id),
              variant_id: variantId,
              quantity: Number(row.quantity),
              price: Number(row.variant_price ?? row.legacy_price),
              price_snapshot: Number(row.variant_price ?? row.legacy_price),
              stock: Number(row.variant_stock ?? row.legacy_stock),
              sku: row.sku || null,
              name: row.name,
              category: row.category,
              image: row.image,
              options: variantId ? options.get(variantId) || [] : [],
              active: Boolean(row.active),
              unavailable: !row.active,
              unavailableReason: row.active ? "" : "Sản phẩm hiện không kinh doanh.",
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
            if (item?.item_type === "combo" || item?.combo_id) {
              throw new RouteError(400, `Dòng ${index + 1}: cần gửi Combo qua API Combo, không phải API Variant`);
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
          const unresolved = input.filter((item) => item.variantId === null);
          if (unresolved.length) {
            const unresolvedProductIds = [...new Set(unresolved.map((item) => item.productId))];
            const [defaults] = await connection.execute(
              `SELECT id, product_id FROM product_variants
               WHERE is_default = 1 AND product_id IN (${unresolvedProductIds.map(() => "?").join(",")})
               ORDER BY id`,
              unresolvedProductIds,
            );
            const defaultByProduct = new Map(defaults.map((row) => [Number(row.product_id), Number(row.id)]));
            for (const item of unresolved) {
              item.variantId = defaultByProduct.get(item.productId) || null;
              if (item.variantId === null) {
                throw new RouteError(409, "Sản phẩm chưa có Variant mặc định; vui lòng tải lại giỏ hàng");
              }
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
            const [cartResult] = await connection.execute(
              `INSERT INTO cart_items
               (user_id, item_type, product_id, variant_id, quantity, bundle_quantity, line_key,
                unit_price_snapshot, item_snapshot, availability_state)
               VALUES (?, 'variant', ?, ?, ?, 1, ?, ?, ?, 'available')`,
              [req.user.id, variant.product_id, item.variantId, item.quantity, lineKey, variant.price, JSON.stringify(snapshot)],
            );
            await connection.execute(
              `INSERT INTO cart_item_components
               (cart_item_id, component_no, variant_id, product_id, variant_sku_snapshot,
                product_name_snapshot, product_image_snapshot, options_snapshot, quantity_per_bundle)
               VALUES (?, 1, ?, ?, ?, ?, ?, ?, 1)`,
              [cartResult.insertId, item.variantId, variant.product_id, variant.sku, variant.name, variant.image || variant.product_image, JSON.stringify(options)],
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

  router.get("/api/cart/combos", authenticate, async (req, res) => {
      if (!(await requireTables([...TABLES.combos, ...TABLES.cart, ...TABLES.variants], res))) return;
      try {
  const [rows] = await pool.execute(
    `SELECT ci.id AS cart_item_id, ci.combo_id, ci.combo_revision_id,
            ci.bundle_quantity, ci.unit_price_snapshot, ci.item_snapshot,
            ci.availability_state, c.current_revision_id, c.is_active,
            r.revision_no, r.is_published, r.starts_at, r.ends_at,
            (c.is_active = 1 AND r.is_published = 1
              AND (r.starts_at IS NULL OR r.starts_at <= UTC_TIMESTAMP(3))
              AND (r.ends_at IS NULL OR r.ends_at > UTC_TIMESTAMP(3))) AS revision_effective
     FROM cart_items ci
     LEFT JOIN combos c ON c.id = ci.combo_id
     LEFT JOIN combo_revisions r
       ON r.id = ci.combo_revision_id AND r.combo_id = ci.combo_id
     WHERE ci.user_id = ? AND ci.item_type = 'combo'
     ORDER BY ci.created_at, ci.id`,
    [req.user.id],
  );
  const data = rows.map((row) => {
    let snapshot = row.item_snapshot;
    if (typeof snapshot === "string") {
      try { snapshot = JSON.parse(snapshot); } catch { snapshot = {}; }
    }
    const revisionExpired = !row.current_revision_id ||
      Number(row.current_revision_id) !== Number(row.combo_revision_id);
    const effective = Boolean(row.revision_effective && !revisionExpired);
    return {
      ...snapshot,
      id: Number(row.combo_id),
      _id: Number(row.combo_id),
      item_type: "combo",
      combo_id: Number(row.combo_id),
      combo_revision_id: Number(row.combo_revision_id),
      revision_no: row.revision_no == null ? snapshot.revision_no : Number(row.revision_no),
      bundle_quantity: Number(row.bundle_quantity),
      quantity: 1,
      price: Number(row.unit_price_snapshot),
      price_snapshot: Number(row.unit_price_snapshot),
      availability_state: revisionExpired ? "revision_expired" : (effective ? "available" : "unavailable"),
      unavailable: !effective,
      unavailableReason: revisionExpired
        ? "Combo đã có revision mới; giỏ hàng không tự chuyển revision."
        : effective ? "" : "Combo hiện không còn khả dụng.",
      cart_item_id: Number(row.cart_item_id),
    };
  });
  for (const item of data) {
    if (item.unavailable) continue;
    const combo = await publicCombo(pool, item.combo_id);
    const selection = resolveComboSelection(combo, (item.components || []).map((component) => ({
      variant_id: component.variant_id,
      quantity_per_bundle: component.quantity_per_bundle,
    })));
    item.components = selection.components;
    item.price = selection.unit_price;
    item.price_changed = moneyCents(String(selection.unit_price), "Giá Combo") !==
      moneyCents(String(item.price_snapshot), "Giá Combo đã lưu");
    const components = item.components;
    for (const component of components) {
      const requested = Number(component.quantity_per_bundle) * item.bundle_quantity;
      if (!component.active || Number(component.stock) < requested) {
        item.availability_state = "unavailable";
        item.unavailable = true;
        item.unavailableReason = `Thành phần ${component.product_name || ""} không đủ tồn kho hoặc đã ngừng kinh doanh.`;
        break;
      }
    }
  }
  return res.json({ success: true, count: data.length, data });
      } catch (error) {
  return sendError(res, error, "Lỗi tải giỏ Combo:");
      }
  });

  router.put("/api/cart/combos", authenticate, async (req, res) => {
      if (!(await requireTables([...TABLES.combos, ...TABLES.cart, ...TABLES.variants], res))) return;
      let connection;
      try {
  if (!Array.isArray(req.body?.items) || req.body.items.length > 100) {
    throw new RouteError(400, "Giỏ Combo phải có tối đa 100 dòng");
  }
  const input = req.body.items.map((item) => {
    const comboId = positiveId(item?.combo_id, "Mã Combo");
    const revisionId = positiveId(item?.combo_revision_id, "Revision Combo");
    const bundleQuantity = positiveId(item?.bundle_quantity, "Số bộ Combo");
    if (bundleQuantity > 1000000) throw new RouteError(400, "Số bộ Combo vượt giới hạn cho phép");
    const priceSnapshot = item?.price_snapshot == null
      ? null : money(item.price_snapshot, "Giá Combo đã xác nhận");
    const priceConfirmed = item?.price_confirmed === true;
    const components = Array.isArray(item?.components)
      ? item.components.map((component) => ({
        variant_id: positiveId(component?.variant_id, "Mã Variant thành phần"),
        quantity_per_bundle: positiveId(component?.quantity_per_bundle, "Số lượng thành phần"),
      }))
      : [];
    if (components.some((component) =>
      component.quantity_per_bundle > 1000000 ||
      component.quantity_per_bundle * bundleQuantity > 4294967295)) {
      throw new RouteError(400, "Số lượng tổng thành phần vượt giới hạn dữ liệu");
    }
    const lineKey = comboLineKey(comboId, revisionId, components);
    return { comboId, revisionId, bundleQuantity, components, lineKey, priceSnapshot, priceConfirmed };
  });
  if (new Set(input.map((item) => item.lineKey.toString("hex"))).size !== input.length) {
    throw new RouteError(400, "Các dòng Combo trùng cấu hình phải được gộp");
  }

  connection = await pool.getConnection();
  await connection.beginTransaction();
  const [storedRows] = await connection.execute(
    `SELECT combo_id, combo_revision_id, line_key, unit_price_snapshot, item_snapshot
     FROM cart_items WHERE user_id = ? AND item_type = 'combo' FOR UPDATE`,
    [req.user.id],
  );
  const stored = new Map(storedRows.map((row) => [Buffer.from(row.line_key).toString("hex"), row]));
  await connection.execute(
    "DELETE FROM cart_items WHERE user_id = ? AND item_type = 'combo'",
    [req.user.id],
  );
  const responseData = [];
  for (const item of input) {
    const [[revision]] = await connection.execute(
      `SELECT c.combo_type, c.current_revision_id, c.is_active,
              r.id AS revision_id, r.revision_no
       FROM combos c INNER JOIN combo_revisions r
         ON r.id = ? AND r.combo_id = c.id
       WHERE c.id = ?`,
      [item.revisionId, item.comboId],
    );
    if (!revision) throw new RouteError(404, "Không tìm thấy revision Combo");
    const lineKeyHex = item.lineKey.toString("hex");
    if (Number(revision.current_revision_id) !== item.revisionId) {
      const previous = stored.get(lineKeyHex);
      if (!previous) throw new RouteError(409, "Revision Combo đã thay đổi; không thể tự chuyển lựa chọn mới sang revision cũ");
      await connection.execute(
        `INSERT INTO cart_items
         (user_id, item_type, combo_id, combo_revision_id, quantity, bundle_quantity,
          line_key, unit_price_snapshot, item_snapshot, availability_state)
         VALUES (?, 'combo', ?, ?, 1, ?, ?, ?, ?, 'revision_expired')`,
        [req.user.id, item.comboId, item.revisionId, item.bundleQuantity, item.lineKey,
          previous.unit_price_snapshot, previous.item_snapshot],
      );
      let previousSnapshot = previous.item_snapshot;
      if (typeof previousSnapshot === "string") previousSnapshot = JSON.parse(previousSnapshot);
      responseData.push({
        ...previousSnapshot, id: item.comboId, _id: item.comboId, item_type: "combo",
        combo_id: item.comboId, combo_revision_id: item.revisionId,
        bundle_quantity: item.bundleQuantity, quantity: 1,
        price: Number(previous.unit_price_snapshot),
        price_snapshot: Number(previous.unit_price_snapshot),
        availability_state: "revision_expired", unavailable: true,
        unavailableReason: "Combo đã có revision mới; giỏ hàng không tự chuyển revision.",
      });
      continue;
    }

    const combo = await publicCombo(connection, item.comboId);
    if (combo.revision_id !== item.revisionId || !revision.is_active) {
      throw new RouteError(409, "Combo hiện không còn khả dụng");
    }
    const selection = resolveComboSelection(combo, item.components);
    const storedPrice = stored.get(lineKeyHex)?.unit_price_snapshot;
    const currentPrice = moneyCents(String(selection.unit_price), "Giá Combo");
    const previousPriceChanged = storedPrice !== undefined &&
      moneyCents(String(storedPrice), "Giá Combo đã lưu") !== currentPrice;
    const submittedPriceMatches = item.priceSnapshot !== null &&
      moneyCents(item.priceSnapshot, "Giá Combo đã xác nhận") === currentPrice;
    if (previousPriceChanged && !(item.priceConfirmed && submittedPriceMatches)) {
      throw new RouteError(409, "Giá Combo đã thay đổi; hãy xác nhận giá mới trước khi lưu giỏ");
    }
    const sortedVariantIds = selection.components.map((part) => part.variant_id).sort((a, b) => a - b);
    for (const variantId of sortedVariantIds) {
      const part = selection.components.find((component) => component.variant_id === variantId);
      const requested = part.quantity_per_bundle * item.bundleQuantity;
      const [[current]] = await connection.execute(
        `SELECT v.stock, v.is_active AS variant_active, p.active AS product_active
         FROM product_variants v INNER JOIN products p ON p.id = v.product_id
         WHERE v.id = ? FOR UPDATE`,
        [variantId],
      );
      if (!current || !current.variant_active || !current.product_active || Number(current.stock) < requested) {
        throw new RouteError(409, `Thành phần Variant ${variantId} không đủ tồn kho`);
      }
    }
    const snapshot = {
      name: combo.name,
      description: combo.description,
      image: combo.image,
      combo_type: combo.combo_type,
      revision_no: combo.revision_no,
      pricing_mode: combo.pricing_mode,
      components: selection.components.map((part) => ({
        variant_id: part.variant_id,
        product_id: part.product_id,
        product_name: part.product_name,
        category: part.category,
        image: part.image,
        sku: part.sku,
        unit_price: part.unit_price,
        quantity_per_bundle: part.quantity_per_bundle,
      })),
    };
    const [cartResult] = await connection.execute(
      `INSERT INTO cart_items
       (user_id, item_type, combo_id, combo_revision_id, quantity, bundle_quantity,
        line_key, unit_price_snapshot, item_snapshot, availability_state)
       VALUES (?, 'combo', ?, ?, 1, ?, ?, ?, ?, 'available')`,
      [req.user.id, item.comboId, item.revisionId, item.bundleQuantity, item.lineKey,
        selection.unit_price, JSON.stringify(snapshot)],
    );
    for (const [index, component] of selection.components.entries()) {
      await connection.execute(
        `INSERT INTO cart_item_components
         (cart_item_id, component_no, variant_id, product_id, variant_sku_snapshot,
          product_name_snapshot, product_image_snapshot, options_snapshot, quantity_per_bundle)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [cartResult.insertId, index + 1, component.variant_id, component.product_id,
          component.sku || null, component.product_name, component.image || null,
          JSON.stringify(component.options || []), component.quantity_per_bundle],
      );
    }
    responseData.push({
      ...snapshot, id: item.comboId, _id: item.comboId, item_type: "combo",
      combo_id: item.comboId, combo_revision_id: item.revisionId,
      bundle_quantity: item.bundleQuantity, quantity: 1,
      price: selection.unit_price, price_snapshot: selection.unit_price,
      availability_state: "available", unavailable: false, unavailableReason: "",
    });
  }
  await connection.commit();
  return res.json({ success: true, count: responseData.length, data: responseData });
      } catch (error) {
  await connection?.rollback().catch(() => {});
  return sendError(res, error, "Lỗi lưu giỏ Combo:");
      } finally {
  connection?.release();
      }
  });

  // API quản trị đọc cấu hình nhóm thuộc tính và giá trị có thể chọn của từng sản phẩm.
  router.get("/api/admin/products/:productId/options", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      const [groups] = await pool.execute(
        `SELECT id, product_id, name, is_required, sort_order, is_active
         FROM product_option_groups WHERE product_id = ? ORDER BY sort_order, id`,
        [productId],
      );
      const [values] = await pool.execute(
        `SELECT id, option_group_id, product_id, value, sort_order, is_active
         FROM product_option_values WHERE product_id = ? ORDER BY option_group_id, sort_order, id`,
        [productId],
      );
      return res.json({
        success: true,
        data: groups.map((group) => ({
          ...group,
          id: Number(group.id),
          product_id: Number(group.product_id),
          is_required: Boolean(group.is_required),
          is_active: Boolean(group.is_active),
          values: values.filter((value) => Number(value.option_group_id) === Number(group.id))
            .map((value) => ({ ...value, id: Number(value.id), option_group_id: Number(value.option_group_id), is_active: Boolean(value.is_active) })),
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải nhóm thuộc tính:");
    }
  });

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

  // API quản trị tạo Variant mới từ SKU, giá, trạng thái và tổ hợp option_value hợp lệ.
  router.post("/api/admin/products/:productId/variants", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const productId = positiveId(req.params.productId, "Mã sản phẩm");
      if (Object.hasOwn(req.body || {}, "stock")) throw new RouteError(400, "Tồn kho chỉ được cập nhật qua chức năng quản lý tồn kho");
      const sku = text(req.body?.sku, "SKU", 100);
      if (!/^[A-Za-z0-9._-]+$/.test(sku)) throw new RouteError(400, "SKU chỉ được gồm chữ ASCII, số, dấu chấm, gạch dưới hoặc gạch nối");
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
      const [groups] = await connection.execute(
        "SELECT id, is_required FROM product_option_groups WHERE product_id = ? AND is_active = 1",
        [productId],
      );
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
      const selectedGroups = new Set(pairs.map((pair) => pair.groupId));
      if (groups.some((group) => group.is_required && !selectedGroups.has(Number(group.id)))) {
        throw new RouteError(400, "Cần chọn giá trị cho mọi nhóm thuộc tính bắt buộc");
      }
      if (pairs.some((pair) => !groups.some((group) => Number(group.id) === pair.groupId))) {
        throw new RouteError(400, "Variant có giá trị thuộc nhóm thuộc tính không hoạt động");
      }
      const [[count]] = await connection.execute("SELECT COUNT(*) AS total FROM product_variants WHERE product_id = ?", [productId]);
      const isDefault = makeDefault || Number(count.total) === 0;
      if (!active && isDefault) throw new RouteError(400, "Variant mặc định phải đang hoạt động");
      if (isDefault) await connection.execute("UPDATE product_variants SET is_default = 0 WHERE product_id = ? AND is_default = 1", [productId]);
      const [insert] = await connection.execute(
        `INSERT INTO product_variants
         (product_id, sku, price, stock, image, combination_hash, is_default, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [productId, sku.toUpperCase(), price, 0, image, optionHash(pairs), isDefault ? 1 : 0, active],
      );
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
      return res.status(201).json({ success: true, data: { id: Number(insert.insertId), product_id: productId, sku: sku.toUpperCase(), price: Number(price), stock: 0, is_default: Boolean(isDefault), is_active: Boolean(active), options: pairs } });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi tạo Variant:");
    } finally {
      connection?.release();
    }
  });

  router.put("/api/admin/variants/:variantId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.variants, res))) return;
    let connection;
    try {
      const variantId = positiveId(req.params.variantId, "Mã Variant");
      if (Object.hasOwn(req.body || {}, "stock") || Object.hasOwn(req.body || {}, "option_value_ids")) {
        throw new RouteError(400, "Tồn kho và tổ hợp thuộc tính không được sửa qua API thông tin Variant");
      }
      const updates = [];
      const values = [];
      if (req.body?.sku !== undefined) {
        const sku = text(req.body.sku, "SKU", 100);
        if (!/^[A-Za-z0-9._-]+$/.test(sku)) throw new RouteError(400, "SKU không hợp lệ");
        updates.push("sku = ?");
        values.push(sku.toUpperCase());
      }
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
          quantity: Number(row.quantity),
          stock_before: Number(row.stock_before),
          stock_after: Number(row.stock_after),
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải lịch sử tồn Variant:");
    }
  });

  router.get("/api/combos", async (req, res) => {
    if (!(await requireTables([...TABLES.combos, ...TABLES.variants], res))) return;
    try {
      const [rows] = await pool.execute(
        `SELECT c.id FROM combos c
         INNER JOIN combo_revisions r ON r.id = c.current_revision_id AND r.combo_id = c.id
         WHERE c.is_active = 1 AND r.is_published = 1
           AND (r.starts_at IS NULL OR r.starts_at <= UTC_TIMESTAMP(3))
           AND (r.ends_at IS NULL OR r.ends_at > UTC_TIMESTAMP(3))
         ORDER BY c.id DESC`,
      );
      const data = [];
      for (const row of rows) data.push(await publicCombo(pool, Number(row.id)));
      return res.json({ success: true, count: data.length, data });
    } catch (error) {
      return sendError(res, error, "Lỗi tải Combo:");
    }
  });

  router.get("/api/combos/:comboId", async (req, res) => {
    if (!(await requireTables([...TABLES.combos, ...TABLES.variants], res))) return;
    try {
      return res.json({ success: true, data: await publicCombo(pool, positiveId(req.params.comboId, "Mã Combo")) });
    } catch (error) {
      return sendError(res, error, "Lỗi tải chi tiết Combo:");
    }
  });

  router.get("/api/admin/combos", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.combos, res))) return;
    try {
      const [rows] = await pool.execute(
        `SELECT c.id AS combo_id, c.combo_type, c.is_active,
                r.id AS revision_id, r.revision_no, r.name, r.description,
                r.image, r.pricing_mode, r.fixed_price, r.discount_value,
                r.is_published, r.starts_at, r.ends_at
         FROM combos c
         LEFT JOIN combo_revisions r
           ON r.id = c.current_revision_id AND r.combo_id = c.id
         ORDER BY c.id DESC`,
      );
      return res.json({
        success: true,
        count: rows.length,
        data: rows.map((row) => ({
          ...row,
          combo_id: Number(row.combo_id),
          revision_id: row.revision_id == null ? null : Number(row.revision_id),
          revision_no: row.revision_no == null ? null : Number(row.revision_no),
          is_active: Boolean(row.is_active),
          is_published: Boolean(row.is_published),
        })),
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải danh sách Combo Admin:");
    }
  });

  router.get("/api/admin/combos/:comboId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables([...TABLES.combos, ...TABLES.variants], res))) return;
    try {
      const comboId = positiveId(req.params.comboId, "Mã Combo");
      const [[combo]] = await pool.execute(
        `SELECT c.id AS combo_id, c.combo_type, c.is_active,
                r.id AS revision_id, r.revision_no, r.name, r.description,
                r.image, r.pricing_mode, r.fixed_price, r.discount_value,
                r.is_published, r.starts_at, r.ends_at
         FROM combos c LEFT JOIN combo_revisions r
           ON r.id = c.current_revision_id AND r.combo_id = c.id
         WHERE c.id = ?`,
        [comboId],
      );
      if (!combo) throw new RouteError(404, "Không tìm thấy Combo");
      const revisions = [];
      const [revisionRows] = await pool.execute(
        `SELECT id, revision_no, name, description, image, pricing_mode, fixed_price, discount_value,
                is_published, starts_at, ends_at, created_at
         FROM combo_revisions WHERE combo_id = ? ORDER BY revision_no DESC`,
        [comboId],
      );
      for (const revision of revisionRows) {
        const revisionId = Number(revision.id);
        const [items] = await pool.execute(
          `SELECT i.variant_id, i.quantity_per_bundle, v.product_id
           FROM combo_items i INNER JOIN product_variants v ON v.id = i.variant_id
           WHERE i.combo_revision_id = ? ORDER BY i.sort_order, i.variant_id`,
          [revisionId],
        );
        const [[rules]] = await pool.execute(
          `SELECT min_items, max_items, min_distinct_variants, max_distinct_variants
           FROM combo_rules WHERE combo_revision_id = ?`,
          [revisionId],
        );
        const [eligible] = await pool.execute(
          `SELECT e.variant_id, e.min_quantity_per_bundle, e.max_quantity_per_bundle,
                  v.product_id
           FROM combo_eligible_variants e
           INNER JOIN product_variants v ON v.id = e.variant_id
           WHERE e.combo_revision_id = ? ORDER BY e.sort_order, e.variant_id`,
          [revisionId],
        );
        revisions.push({
          ...revision,
          id: revisionId,
          revision_no: Number(revision.revision_no),
          items: items.map((item) => ({
            variant_id: Number(item.variant_id),
            product_id: Number(item.product_id),
            quantity_per_bundle: Number(item.quantity_per_bundle),
          })),
          rules: rules ? {
            min_items: Number(rules.min_items),
            max_items: Number(rules.max_items),
            min_distinct_variants: Number(rules.min_distinct_variants),
            max_distinct_variants: Number(rules.max_distinct_variants),
          } : null,
          eligible_variants: eligible.map((item) => ({
            variant_id: Number(item.variant_id),
            product_id: Number(item.product_id),
            min_quantity_per_bundle: Number(item.min_quantity_per_bundle),
            max_quantity_per_bundle: item.max_quantity_per_bundle == null ? null : Number(item.max_quantity_per_bundle),
          })),
        });
      }
      return res.json({
        success: true,
        data: {
          ...combo,
          combo_id: Number(combo.combo_id),
          revision_id: combo.revision_id == null ? null : Number(combo.revision_id),
          is_active: Boolean(combo.is_active),
          revisions,
        },
      });
    } catch (error) {
      return sendError(res, error, "Lỗi tải Combo Admin:");
    }
  });

  async function writeComboRevision(connection, comboId, comboType, body, makeCurrent) {
    const revision = body?.revision;
    if (!revision || typeof revision !== "object" || Array.isArray(revision)) throw new RouteError(400, "Thiếu cấu hình revision Combo");
    const name = text(revision.name, "Tên Combo", 255);
    const description = text(revision.description, "Mô tả Combo", 65535, false);
    const image = text(revision.image, "Ảnh Combo", 2048, false);
    const pricingMode = revision.pricing_mode;
    if (!["fixed_price", "component_total", "percent_off", "fixed_discount"].includes(pricingMode)) throw new RouteError(400, "Cách tính giá Combo không hợp lệ");
    let fixedPrice = null;
    let discountValue = null;
    if (pricingMode === "fixed_price") fixedPrice = money(revision.fixed_price, "Giá Combo");
    if (pricingMode === "percent_off") {
      discountValue = money(revision.discount_value, "Mức giảm");
      if (Number(discountValue) <= 0 || Number(discountValue) > 100) throw new RouteError(400, "Mức giảm phần trăm phải lớn hơn 0 và không quá 100");
    }
    if (pricingMode === "fixed_discount") {
      discountValue = money(revision.discount_value, "Mức giảm");
      if (Number(discountValue) <= 0) throw new RouteError(400, "Mức giảm phải lớn hơn 0");
    }
    const isPublished = booleanValue(revision.is_published ?? false, "Trạng thái phát hành");
    const startsAt = revision.starts_at || null;
    const endsAt = revision.ends_at || null;
    for (const date of [startsAt, endsAt]) {
      if (date !== null &&
          (typeof date !== "string" ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(date) ||
            Number.isNaN(Date.parse(date)))) {
        throw new RouteError(400, "Thời gian hiệu lực phải là ISO-8601 UTC hợp lệ");
      }
    }
    const [[next]] = await connection.execute(
      "SELECT COALESCE(MAX(revision_no), 0) + 1 AS revision_no FROM combo_revisions WHERE combo_id = ?",
      [comboId],
    );
    const [revisionResult] = await connection.execute(
      `INSERT INTO combo_revisions
       (combo_id, revision_no, name, description, image, pricing_mode, fixed_price, discount_value, starts_at, ends_at, is_published, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [comboId, Number(next.revision_no), name, description, image, pricingMode, fixedPrice, discountValue, startsAt, endsAt, isPublished, body.admin_user_id],
    );
    const revisionId = Number(revisionResult.insertId);
    if (comboType === "fixed") {
      const items = revision.items;
      if (!Array.isArray(items) || items.length < 1 || items.length > 100) throw new RouteError(400, "Fixed Combo phải có từ 1 đến 100 thành phần");
      const seen = new Set();
      for (const item of items) {
        const variantId = positiveId(item?.variant_id, "Mã Variant thành phần");
        const quantity = Number(item?.quantity_per_bundle);
        if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000 || seen.has(variantId)) throw new RouteError(400, "Thành phần Fixed Combo không hợp lệ hoặc bị trùng");
        const [[variant]] = await connection.execute(
          `SELECT v.id FROM product_variants v
           INNER JOIN products p ON p.id = v.product_id
           WHERE v.id = ? AND v.is_active = 1 AND p.active = 1 FOR UPDATE`,
          [variantId],
        );
        if (!variant) throw new RouteError(400, "Combo chỉ nhận Variant đang kinh doanh");
        seen.add(variantId);
        await connection.execute(
          "INSERT INTO combo_items (combo_revision_id, variant_id, quantity_per_bundle, sort_order) VALUES (?, ?, ?, ?)",
          [revisionId, variantId, quantity, seen.size - 1],
        );
      }
    } else {
      const rules = revision.rules;
      const eligible = revision.eligible_variants;
      if (!rules || !Array.isArray(eligible) || eligible.length < 1 || eligible.length > 100) throw new RouteError(400, "Custom Combo cần giới hạn và danh sách Variant hợp lệ");
      const minItems = Number(rules.min_items), maxItems = Number(rules.max_items);
      const minDistinct = Number(rules.min_distinct_variants), maxDistinct = Number(rules.max_distinct_variants);
      if (![minItems, maxItems, minDistinct, maxDistinct].every(Number.isSafeInteger) ||
          minItems < 1 || maxItems < minItems || maxItems > 1000000 ||
          minDistinct < 1 || maxDistinct < minDistinct ||
          maxDistinct > eligible.length || minDistinct > maxItems || maxDistinct > maxItems) {
        throw new RouteError(400, "Giới hạn tổng số món hoặc số loại Variant không hợp lệ");
      }
      await connection.execute(
        "INSERT INTO combo_rules (combo_revision_id, min_items, max_items, min_distinct_variants, max_distinct_variants) VALUES (?, ?, ?, ?, ?)",
        [revisionId, minItems, maxItems, minDistinct, maxDistinct],
      );
      const seen = new Set();
      for (const [index, item] of eligible.entries()) {
        const variantId = positiveId(item?.variant_id, "Mã Variant được phép");
        const min = item.min_quantity_per_bundle === undefined ? 0 : Number(item.min_quantity_per_bundle);
        const max = item.max_quantity_per_bundle == null ? null : Number(item.max_quantity_per_bundle);
        if (!Number.isSafeInteger(min) || min < 0 || min > 1000000 ||
            (max !== null && (!Number.isSafeInteger(max) || max < 1 || max > 1000000 || max < min)) ||
            seen.has(variantId)) {
          throw new RouteError(400, "Giới hạn lựa chọn Variant không hợp lệ hoặc bị trùng");
        }
        const [[variant]] = await connection.execute(
          `SELECT v.id FROM product_variants v
           INNER JOIN products p ON p.id = v.product_id
           WHERE v.id = ? AND v.is_active = 1 AND p.active = 1 FOR UPDATE`,
          [variantId],
        );
        if (!variant) throw new RouteError(400, "Combo chỉ nhận Variant đang kinh doanh");
        seen.add(variantId);
        await connection.execute(
          "INSERT INTO combo_eligible_variants (combo_revision_id, variant_id, min_quantity_per_bundle, max_quantity_per_bundle, sort_order) VALUES (?, ?, ?, ?, ?)",
          [revisionId, variantId, min, max, index],
        );
      }
    }
    if (makeCurrent) {
      await connection.execute("UPDATE combos SET current_revision_id = ?, is_active = ? WHERE id = ?", [revisionId, isPublished, comboId]);
    }
    return { id: revisionId, revision_no: Number(next.revision_no), name };
  }

  router.post("/api/admin/combos", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables([...TABLES.combos, ...TABLES.variants], res))) return;
    let connection;
    try {
      const comboType = req.body?.combo_type;
      if (!["fixed", "custom"].includes(comboType)) throw new RouteError(400, "Loại Combo không hợp lệ");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [comboResult] = await connection.execute("INSERT INTO combos (combo_type) VALUES (?)", [comboType]);
      const comboId = Number(comboResult.insertId);
      const revision = await writeComboRevision(connection, comboId, comboType, { ...req.body, admin_user_id: req.user.id }, true);
      await connection.commit();
      return res.status(201).json({ success: true, data: { combo_id: comboId, combo_type: comboType, current_revision: revision } });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi tạo Combo:");
    } finally {
      connection?.release();
    }
  });

  router.post("/api/admin/combos/:comboId/revisions", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables([...TABLES.combos, ...TABLES.variants], res))) return;
    let connection;
    try {
      const comboId = positiveId(req.params.comboId, "Mã Combo");
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [[combo]] = await connection.execute("SELECT id, combo_type FROM combos WHERE id = ? FOR UPDATE", [comboId]);
      if (!combo) throw new RouteError(404, "Không tìm thấy Combo");
      const revision = await writeComboRevision(connection, comboId, combo.combo_type, { ...req.body, admin_user_id: req.user.id }, req.body?.revision?.is_published === true);
      await connection.commit();
      return res.status(201).json({ success: true, data: { combo_id: comboId, current_revision: revision } });
    } catch (error) {
      await connection?.rollback().catch(() => {});
      return sendError(res, error, "Lỗi tạo revision Combo:");
    } finally {
      connection?.release();
    }
  });

  router.post("/api/admin/combos/:comboId/revisions/:revisionId/publish", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.combos, res))) return;
    try {
      const comboId = positiveId(req.params.comboId, "Mã Combo");
      const revisionId = positiveId(req.params.revisionId, "Revision Combo");
      const [result] = await pool.execute(
        `UPDATE combos c INNER JOIN combo_revisions r
           ON r.combo_id = c.id AND r.id = ?
           SET r.is_published = 1, c.current_revision_id = r.id, c.is_active = 1
           WHERE c.id = ?
           AND (r.starts_at IS NULL OR r.starts_at <= UTC_TIMESTAMP(3))
           AND (r.ends_at IS NULL OR r.ends_at > UTC_TIMESTAMP(3))`,
        [revisionId, comboId],
      );
      if (!result.affectedRows) throw new RouteError(409, "Revision chưa phát hành hoặc không còn hiệu lực");
      return res.json({ success: true, message: "Đã chuyển Combo sang revision được chọn" });
    } catch (error) {
      return sendError(res, error, "Lỗi phát hành revision Combo:");
    }
  });

  router.delete("/api/admin/combos/:comboId", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.combos, res))) return;
    try {
      const comboId = positiveId(req.params.comboId, "Mã Combo");
      const [result] = await pool.execute("UPDATE combos SET is_active = 0 WHERE id = ?", [comboId]);
      if (!result.affectedRows) throw new RouteError(404, "Không tìm thấy Combo");
      return res.json({ success: true, message: "Đã ngừng kinh doanh Combo" });
    } catch (error) {
      return sendError(res, error, "Lỗi ngừng kinh doanh Combo:");
    }
  });

  router.patch("/api/admin/combos/:comboId/active", authenticate, adminOnly, async (req, res) => {
    if (!(await requireTables(TABLES.combos, res))) return;
    try {
      const comboId = positiveId(req.params.comboId, "Mã Combo");
      const active = booleanValue(req.body?.is_active, "Trạng thái Combo");
      const [result] = await pool.execute(
        `UPDATE combos c INNER JOIN combo_revisions r
           ON r.id = c.current_revision_id AND r.combo_id = c.id
         SET c.is_active = ?
         WHERE c.id = ? AND (? = 0 OR (r.is_published = 1
           AND (r.starts_at IS NULL OR r.starts_at <= UTC_TIMESTAMP(3))
           AND (r.ends_at IS NULL OR r.ends_at > UTC_TIMESTAMP(3))))`,
        [active, comboId, active],
      );
      if (!result.affectedRows) throw new RouteError(409, "Combo chưa có revision phát hành hợp lệ");
      return res.json({ success: true, message: "Đã cập nhật trạng thái Combo" });
    } catch (error) {
      return sendError(res, error, "Lỗi cập nhật trạng thái Combo:");
    }
  });

  return router;
}

module.exports = { createVariantComboRouter, verifyPriceToken };
