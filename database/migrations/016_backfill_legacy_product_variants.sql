-- Migration 016: tạo Variant mặc định cho sản phẩm legacy chưa có Variant.
-- Bắt buộc chạy pre-validator trước và post-validator sau:
-- server/scripts/validate-variant-backfill-016.js
-- Chỉ chạy qua một runner được phê duyệt; không chạy trực tiếp trên production.
-- Không cập nhật variant hiện hữu; mọi variant không khớp legacy signature phải được đối soát trước.

INSERT INTO product_variants
  (product_id, sku, price, stock, combination_hash, is_default, is_active)
SELECT
  p.id,
  CONCAT('LEGACY-', CAST(p.id AS CHAR)),
  p.price,
  p.stock,
  UNHEX(SHA2(_utf8mb4'variant-options:v1|', 256)),
  1,
  1
FROM products AS p
WHERE NOT EXISTS (
  SELECT 1
  FROM product_variants AS existing
  WHERE existing.product_id = p.id
);
