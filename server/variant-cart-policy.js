// Xác thực nhận diện Variant, lựa chọn mặc định và tồn kho trước khi lập đơn.
const crypto = require("node:crypto");

const LEGACY_EMPTY_OPTIONS_HASH = crypto
  .createHash("sha256")
  .update("variant-options:v1|", "utf8")
  .digest();

function isLegacyVariant(variant, hasOptionMappings) {
  const sku = String(variant?.sku || "");
  const canonicalLegacySku = `LEGACY-${variant?.product_id}`;
  const hasMappings = hasOptionMappings ??
    Number(variant?.option_count ?? variant?.options?.length ?? 0) > 0;
  // Bản backfill cũ còn nhận diện được bằng chữ ký tổ hợp rỗng đã ghim.
  const legacyMigrationSignature = Buffer.isBuffer(variant?.combination_hash) &&
    variant.combination_hash.equals(LEGACY_EMPTY_OPTIONS_HASH) &&
    Number(variant?.is_default) === 1 &&
    Number(variant?.is_active) === 1 &&
    !hasMappings;
  return sku.toUpperCase().startsWith("LEGACY-") ||
    sku === canonicalLegacySku ||
    legacyMigrationSignature;
}

function isRealClassifiedVariant(variant) {
  const optionCount = Number(
    variant?.option_count ?? variant?.options?.length ?? 0,
  );
  return !isLegacyVariant(variant, optionCount > 0) &&
    Number.isSafeInteger(optionCount) &&
    optionCount > 0;
}

function hasRealClassifiedVariants(variants) {
  return variants.some(isRealClassifiedVariant);
}

function isAllowedVariantSelection(variants, variantId) {
  const selected = variants.find(
    (variant) => Number(variant.id) === Number(variantId),
  );
  return Boolean(
    selected &&
    (!hasRealClassifiedVariants(variants) || isRealClassifiedVariant(selected)),
  );
}

function resolveSafeDefaultVariant(variants) {
  if (hasRealClassifiedVariants(variants)) return null;
  const activeVariants = variants.filter(
    (variant) => Number(variant.is_active) === 1,
  );
  if (activeVariants.length !== 1) return null;
  const [variant] = activeVariants;
  const price = Number(variant.price);
  const stock = Number(variant.stock);
  if (
    Number(variant.is_active) !== 1 ||
    Number(variant.is_default) !== 1 ||
    variant.price === null ||
    variant.price === undefined ||
    !Number.isFinite(price) ||
    price < 0 ||
    variant.stock === null ||
    variant.stock === undefined ||
    !Number.isSafeInteger(stock) ||
    stock < 0
  ) {
    return null;
  }
  return variant;
}

function createVariantOrderLine(variant, productId, quantity, options = null) {
  const numericProductId = Number(productId);
  const numericVariantId = Number(variant?.id);
  const numericQuantity = Number(quantity);
  const price = Number(variant?.price);
  const stock = Number(variant?.stock);
  if (
    !variant ||
    !Number.isSafeInteger(numericProductId) ||
    numericProductId < 1 ||
    !Number.isSafeInteger(numericVariantId) ||
    numericVariantId < 1 ||
    Number(variant.is_active) !== 1 ||
    Number(variant.product_id) !== numericProductId ||
    !Number.isSafeInteger(numericQuantity) ||
    numericQuantity < 1 ||
    variant.price === null ||
    variant.price === undefined ||
    !Number.isFinite(price) ||
    price < 0 ||
    !Number.isSafeInteger(stock) ||
    stock < numericQuantity
  ) {
    const error = new Error("Variant không còn hợp lệ hoặc không đủ tồn kho");
    error.code = "INVALID_VARIANT_ORDER_LINE";
    throw error;
  }
  return {
    itemType: "variant",
    productId: numericProductId,
    variantId: numericVariantId,
    quantity: numericQuantity,
    unitPrice: variant.price,
    stockBefore: stock,
    variantOptions: options,
  };
}

function variantStockUpdateParams(variantId, quantity) {
  return [quantity, variantId, quantity];
}

module.exports = {
  isLegacyVariant,
  isRealClassifiedVariant,
  hasRealClassifiedVariants,
  isAllowedVariantSelection,
  resolveSafeDefaultVariant,
  createVariantOrderLine,
  variantStockUpdateParams,
};
