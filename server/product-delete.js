// Xóa sản phẩm an toàn theo quan hệ schema hoặc giữ lịch sử bằng cách ngừng bán.
const PRODUCT_TABLES = new Set([
  "cart_items",
  "inventory_movements",
  "order_items",
  "product_attribute_values",
  "product_images",
  "product_option_groups",
  "product_option_values",
  "product_reviews",
  "product_variant_option_values",
  "product_variants",
  "user_cart_items",
  "user_favorites",
]);

const PRODUCT_DELETE_ORDER = [
  "cart_items",
  "user_cart_items",
  "product_variant_option_values",
  "product_attribute_values",
  "product_reviews",
  "user_favorites",
  "product_images",
  "product_variants",
  "product_option_values",
  "product_option_groups",
];

const REQUIRED_COLUMNS = {
  cart_items: ["product_id", "variant_id"],
  inventory_movements: ["product_id"],
  order_items: ["product_id"],
  product_attribute_values: ["product_id"],
  product_images: ["product_id", "image_url", "file_name"],
  product_option_groups: ["product_id"],
  product_option_values: ["product_id"],
  product_reviews: ["product_id"],
  product_variant_option_values: ["product_id", "variant_id"],
  product_variants: ["id", "product_id"],
  user_cart_items: ["product_id"],
  user_favorites: ["product_id"],
};

const REQUIRED_RELATIONS = [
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

// Biểu diễn lỗi nghiệp vụ để API trả mã trạng thái phù hợp.
class ProductDeleteError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Chặn định danh không hợp lệ trước khi đưa vào câu SQL động.
function assertIdentifier(identifier) {
  if (!/^[A-Za-z0-9_]+$/.test(identifier)) {
    throw new ProductDeleteError(503, "Không thể xác minh cấu trúc tham chiếu sản phẩm.", "PRODUCT_SCHEMA_UNVERIFIED");
  }
  return `\`${identifier}\``;
}

// Tạo lỗi dành cho trường hợp schema thiếu dữ liệu kiểm chứng cần thiết.
function schemaError() {
  return new ProductDeleteError(
    503,
    "Chưa thể xác minh đầy đủ schema và các quan hệ sản phẩm; không có dữ liệu nào bị xóa.",
    "PRODUCT_SCHEMA_UNVERIFIED",
  );
}

// Kiểm tra truy vấn có ghi nhận dữ liệu tham chiếu hay không.
async function hasRows(connection, table, column, values) {
  if (!values.length) return false;
  const placeholders = values.map(() => "?").join(", ");
  const [rows] = await connection.execute(
    `SELECT 1 AS found FROM ${assertIdentifier(table)} WHERE ${assertIdentifier(column)} IN (${placeholders}) LIMIT 1 FOR UPDATE`,
    values,
  );
  return rows.length > 0;
}

// Đọc quan hệ bảng để xác định sản phẩm có thể được xóa an toàn hay không.
async function inspectProductDeleteSchema(connection) {
  // Chỉ cho phép xóa khi metadata xác nhận đủ cột và quan hệ cần bảo vệ.
  let columnRows;
  let foreignKeys;
  try {
    [columnRows] = await connection.execute(
      `SELECT TABLE_NAME, COLUMN_NAME
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()`,
    );
    [foreignKeys] = await connection.execute(
      `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = DATABASE()
         AND REFERENCED_TABLE_NAME IS NOT NULL`,
    );
  } catch {
    throw schemaError();
  }
  const columns = new Map();
  for (const row of columnRows) {
    const table = String(row.TABLE_NAME || "").toLowerCase();
    const column = String(row.COLUMN_NAME || "").toLowerCase();
    if (!table || !column) throw schemaError();
    if (!columns.has(table)) columns.set(table, new Set());
    columns.get(table).add(column);
  }
  const productColumns = columns.get("products");
  if (!productColumns || !["id", "image", "active"].every((name) => productColumns.has(name))) {
    throw schemaError();
  }
  if (!columns.has("order_items")) throw schemaError();
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    if (!columns.has(table)) continue;
    if (!required.every((name) => columns.get(table).has(name))) throw schemaError();
  }

  const references = foreignKeys.map((row) => ({
    table: String(row.TABLE_NAME || "").toLowerCase(),
    column: String(row.COLUMN_NAME || "").toLowerCase(),
    parent: String(row.REFERENCED_TABLE_NAME || "").toLowerCase(),
    parentColumn: String(row.REFERENCED_COLUMN_NAME || "").toLowerCase(),
  }));
  if (references.some((ref) =>
    !columns.get(ref.table)?.has(ref.column) ||
    !columns.get(ref.parent)?.has(ref.parentColumn) ||
    !ref.parentColumn,
  )) {
    throw schemaError();
  }
  for (const [table, column, parent, parentColumn] of REQUIRED_RELATIONS) {
    if (!columns.has(table)) continue;
    if (!columns.get(table).has(column)) {
      if (column === "variant_id" &&
          ["order_items", "inventory_movements"].includes(table)) continue;
      throw schemaError();
    }
    if (!columns.has(parent) || !columns.get(parent).has(parentColumn) ||
        !references.some((ref) =>
          ref.table === table &&
          ref.column === column &&
          ref.parent === parent &&
          ref.parentColumn === parentColumn,
        )) {
      throw schemaError();
    }
  }
  return { columns, references };
}

// Chọn xóa hoặc ngừng bán dựa trên quan hệ khóa ngoại và dữ liệu lịch sử.
async function deleteProductSafely(pool, productId) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const [products] = await connection.execute(
      "SELECT id, image, active FROM products WHERE id = ? FOR UPDATE",
      [productId],
    );
    if (!products.length) {
      throw new ProductDeleteError(404, "Không tìm thấy sản phẩm.", "PRODUCT_NOT_FOUND");
    }

    const { columns, references } = await inspectProductDeleteSchema(connection);

    let variantIds = [];
    if (columns.has("product_variants")) {
      if (!["id", "product_id"].every((name) => columns.get("product_variants").has(name))) {
        throw schemaError();
      }
      const [variants] = await connection.execute(
        "SELECT id FROM product_variants WHERE product_id = ? ORDER BY id FOR UPDATE",
        [productId],
      );
      variantIds = variants.map((variant) => variant.id);
    }

    let preservationReason = null;
    // Giữ bản ghi sản phẩm và lưu lý do cần bảo toàn dữ liệu.
    const preserveForReason = (reason) => {
      if (!preservationReason) preservationReason = reason;
    };

    for (const table of ["order_items", "inventory_movements"]) {
      if (!columns.has(table)) continue;
      if (await hasRows(connection, table, "product_id", [productId])) {
        preserveForReason(table === "order_items" ? "dữ liệu đơn hàng liên quan" : "lịch sử tồn kho liên quan");
      }
      if (columns.get(table).has("variant_id") &&
          await hasRows(connection, table, "variant_id", variantIds)) {
        preserveForReason(table === "order_items" ? "dữ liệu đơn hàng theo Variant" : "lịch sử tồn kho theo Variant");
      }
    }

    for (const table of columns.keys()) {
      if (table === "products" || !columns.get(table).has("product_id")) continue;
      if (PRODUCT_TABLES.has(table)) continue;
      if (await hasRows(connection, table, "product_id", [productId])) {
        preserveForReason("dữ liệu nghiệp vụ liên quan cần bảo toàn");
      }
    }

    for (const ref of references) {
      if (!["products", "product_variants"].includes(ref.parent)) continue;
      const expectedRelationship = REQUIRED_RELATIONS.some(([table, column, parent, parentColumn]) =>
        ref.table === table &&
        ref.column === column &&
        ref.parent === parent &&
        ref.parentColumn === parentColumn,
      );
      if (!expectedRelationship || !PRODUCT_TABLES.has(ref.table)) {
        const values = ref.parent === "products" || ref.parentColumn === "product_id"
          ? [productId]
          : variantIds;
        if (await hasRows(connection, ref.table, ref.column, values)) {
          preserveForReason("tham chiếu nghiệp vụ chưa được hỗ trợ");
        }
      }
    }

    for (const table of columns.keys()) {
      if (table === "product_variants" || PRODUCT_TABLES.has(table) ||
          !columns.get(table).has("variant_id")) continue;
      if (await hasRows(connection, table, "variant_id", variantIds)) {
        preserveForReason("tham chiếu Variant chưa được hỗ trợ");
      }
    }

    // Lịch sử hoặc quan hệ chưa được nhận diện sẽ chặn xóa vật lý.
    if (preservationReason) {
      await connection.execute(
        "UPDATE products SET active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [productId],
      );
      await connection.commit();
      transactionStarted = false;
      return {
        deleted: false,
        preserved: true,
        productImage: products[0].image,
        galleryImages: [],
        message: `Đã ngừng kinh doanh sản phẩm vì còn ${preservationReason}; dữ liệu lịch sử được giữ nguyên.`,
      };
    }

    let galleryImages = [];
    if (columns.has("product_images")) {
      const [images] = await connection.execute(
        "SELECT image_url, file_name FROM product_images WHERE product_id = ?",
        [productId],
      );
      galleryImages = images;
    }

    for (const table of PRODUCT_DELETE_ORDER) {
      if (!columns.has(table)) continue;
      await connection.execute(
        `DELETE FROM ${assertIdentifier(table)} WHERE product_id = ?`,
        [productId],
      );
    }
    const [result] = await connection.execute(
      "DELETE FROM products WHERE id = ?",
      [productId],
    );
    if (Number(result.affectedRows) !== 1) {
      throw new ProductDeleteError(409, "Không thể xác nhận xóa sản phẩm trong database.", "PRODUCT_DELETE_NOT_CONFIRMED");
    }
    await connection.commit();
    transactionStarted = false;
    return {
      deleted: true,
      preserved: false,
      productImage: products[0].image,
      galleryImages,
      message: "Xóa sản phẩm thành công.",
    };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    if (error instanceof ProductDeleteError) throw error;
    if (error.code === "ER_ROW_IS_REFERENCED_2" || error.code === "ER_ROW_IS_REFERENCED") {
      throw new ProductDeleteError(
        409,
        "Sản phẩm có dữ liệu lịch sử hoặc tham chiếu chưa thể xóa an toàn.",
        "PRODUCT_DELETE_RESTRICTED",
      );
    }
    throw error;
  } finally {
    connection.release();
  }
}

// Gắn luồng xóa sản phẩm vào router với kiểm tra phiên và quyền Admin.
function registerProductDeleteRoute(app, {
  pool,
  authenticate,
  adminOnly,
  deleteProductImage,
  deleteGalleryImage,
}) {
  // Chỉ Admin được yêu cầu xóa, với kiểm tra các dữ liệu cần bảo toàn.
  app.delete(
    "/api/products/:id",
    authenticate,
    adminOnly,
    async (req, res) => {
      const productId = Number(req.params.id);
      if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({ success: false, message: "ID sản phẩm không hợp lệ." });
      }

      try {
        const result = await deleteProductSafely(pool, productId);
        if (result.deleted) {
          try {
            await deleteProductImage(result.productImage);
          } catch (error) {
            console.error("Không thể dọn ảnh bìa sản phẩm sau khi xóa:", error.code || "UNKNOWN");
          }
          const cleanupResults = await Promise.allSettled(
            result.galleryImages.map(deleteGalleryImage),
          );
          if (cleanupResults.some((cleanup) => cleanup.status === "rejected")) {
            console.error("Không thể dọn một số tệp gallery sau khi xóa sản phẩm.");
          }
        }
        return res.json({
          success: true,
          data: { deleted: result.deleted, preserved: result.preserved },
          message: result.message,
        });
      } catch (error) {
        if (error instanceof ProductDeleteError) {
          return res.status(error.status).json({
            success: false,
            code: error.code,
            message: error.message,
          });
        }
        console.error("Lỗi xóa sản phẩm:", error.code || error.message);
        return res.status(500).json({
          success: false,
          message: "Không thể xóa sản phẩm.",
        });
      }
    },
  );
}

module.exports = {
  ProductDeleteError,
  deleteProductSafely,
  inspectProductDeleteSchema,
  registerProductDeleteRoute,
};
