-- Migration 015: tạo cấu trúc nền cho product options và variants.
-- Chỉ tạo schema; không backfill sản phẩm hay thay đổi bảng/dữ liệu hiện có.
-- Chỉ áp dụng qua runner sau khi preflight database và backup được xác minh.

CREATE TABLE product_option_groups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
  is_required TINYINT(1) NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_option_groups_product_name (product_id, name),
  UNIQUE KEY uq_product_option_groups_id_product (id, product_id),
  KEY idx_product_option_groups_product_active_order (product_id, is_active, sort_order, id),
  CONSTRAINT fk_product_option_groups_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_product_option_groups_required CHECK (is_required IN (0, 1)),
  CONSTRAINT chk_product_option_groups_active CHECK (is_active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_option_values (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  option_group_id BIGINT UNSIGNED NOT NULL,
  product_id INT UNSIGNED NOT NULL,
  value VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_option_values_group_value (option_group_id, value),
  UNIQUE KEY uq_product_option_values_id_product (id, product_id),
  UNIQUE KEY uq_product_option_values_id_group_product (id, option_group_id, product_id),
  KEY idx_product_option_values_group_product (option_group_id, product_id),
  KEY idx_product_option_values_product_group_active (product_id, option_group_id, is_active, sort_order),
  CONSTRAINT fk_product_option_values_group_product
    FOREIGN KEY (option_group_id, product_id)
    REFERENCES product_option_groups (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_product_option_values_active CHECK (is_active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_variants (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  sku VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  price DECIMAL(12,2) NOT NULL,
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  image VARCHAR(2048) DEFAULT NULL,
  combination_hash BINARY(32) NOT NULL,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  default_product_key INT UNSIGNED
    GENERATED ALWAYS AS (CASE WHEN is_default = 1 THEN product_id ELSE NULL END) STORED,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_variants_sku (sku),
  UNIQUE KEY uq_product_variants_product_combination (product_id, combination_hash),
  UNIQUE KEY uq_product_variants_single_default (default_product_key),
  UNIQUE KEY uq_product_variants_id_product (id, product_id),
  KEY idx_product_variants_product_active_price (product_id, is_active, price, id),
  KEY idx_product_variants_product_stock_active (product_id, stock, is_active),
  CONSTRAINT fk_product_variants_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_product_variants_price CHECK (price >= 0),
  CONSTRAINT chk_product_variants_default CHECK (is_default IN (0, 1)),
  CONSTRAINT chk_product_variants_active CHECK (is_active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_variant_option_values (
  variant_id BIGINT UNSIGNED NOT NULL,
  option_value_id BIGINT UNSIGNED NOT NULL,
  option_group_id BIGINT UNSIGNED NOT NULL,
  product_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (variant_id, option_value_id),
  UNIQUE KEY uq_product_variant_option_group (variant_id, option_group_id),
  KEY idx_product_variant_option_variant_product (variant_id, product_id),
  KEY idx_product_variant_option_value_group_product (option_value_id, option_group_id, product_id),
  CONSTRAINT fk_product_variant_option_variant_product
    FOREIGN KEY (variant_id, product_id)
    REFERENCES product_variants (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_product_variant_option_value_group_product
    FOREIGN KEY (option_value_id, option_group_id, product_id)
    REFERENCES product_option_values (id, option_group_id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
