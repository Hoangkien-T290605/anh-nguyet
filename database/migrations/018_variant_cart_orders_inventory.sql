-- Migration 018: giỏ hàng, đơn hàng và tồn kho theo Variant.
-- Không tạo cart/order/component hoặc quan hệ dành cho Combo.
-- Hàng sản phẩm, giỏ và đơn legacy được giữ nguyên; không xóa cột legacy.

CREATE TABLE cart_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT NOT NULL,
  item_type ENUM('variant') NOT NULL DEFAULT 'variant',
  product_id INT UNSIGNED NOT NULL,
  variant_id BIGINT UNSIGNED NOT NULL,
  quantity INT UNSIGNED NOT NULL DEFAULT 1,
  line_key BINARY(32) NOT NULL,
  unit_price_snapshot DECIMAL(12,2) NOT NULL,
  item_snapshot JSON NOT NULL,
  availability_state ENUM('available', 'price_changed', 'unavailable') NOT NULL DEFAULT 'available',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cart_items_user_line_key (user_id, line_key),
  UNIQUE KEY uq_cart_items_id_user (id, user_id),
  KEY idx_cart_items_user_created (user_id, created_at, id),
  KEY idx_cart_items_product (product_id),
  KEY idx_cart_items_variant (variant_id),
  CONSTRAINT fk_cart_items_user
    FOREIGN KEY (user_id) REFERENCES users (id)
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_cart_items_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_cart_items_variant
    FOREIGN KEY (variant_id, product_id) REFERENCES product_variants (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_cart_items_quantity CHECK (quantity > 0),
  CONSTRAINT chk_cart_items_price CHECK (unit_price_snapshot >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE order_items
  ADD COLUMN item_type ENUM('product', 'variant') NOT NULL DEFAULT 'product',
  ADD COLUMN variant_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN variant_sku_snapshot VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN variant_options_snapshot JSON DEFAULT NULL,
  ADD KEY idx_order_items_variant_product (variant_id, product_id),
  ADD CONSTRAINT fk_order_items_variant
    FOREIGN KEY (variant_id, product_id) REFERENCES product_variants (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT chk_order_items_variant_shape CHECK (
    (item_type = 'product' AND (variant_id IS NULL OR product_id IS NOT NULL)) OR
    (item_type = 'variant' AND variant_id IS NOT NULL AND product_id IS NOT NULL)
  );

ALTER TABLE inventory_movements
  ADD COLUMN variant_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN order_item_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN idempotency_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD UNIQUE KEY uq_inventory_movements_idempotency_key (idempotency_key),
  ADD KEY idx_inventory_movements_variant_created (variant_id, created_at, id),
  ADD KEY idx_inventory_movements_variant_product (variant_id, product_id),
  ADD KEY idx_inventory_movements_order_item (order_item_id, id),
  ADD CONSTRAINT fk_inventory_movements_variant
    FOREIGN KEY (variant_id, product_id) REFERENCES product_variants (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT fk_inventory_movements_order_item
    FOREIGN KEY (order_item_id) REFERENCES order_items (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT;
