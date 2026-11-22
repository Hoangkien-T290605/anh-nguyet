-- Migration 017: thuộc tính động dành cho sản phẩm và biến thể.
-- Yêu cầu 015 và kết quả backfill Variant legacy 016 đã được xác nhận.
-- Không tạo bảng hoặc quan hệ dành cho Combo.
-- Không nạp dữ liệu demo hoặc dữ liệu thuộc tính giả.

CREATE TABLE product_attribute_definitions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
  data_type ENUM('text', 'number', 'measure', 'select', 'boolean') NOT NULL,
  unit VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci DEFAULT NULL,
  is_variant_option TINYINT(1) NOT NULL DEFAULT 0,
  is_filterable TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_attribute_definitions_name (name),
  KEY idx_product_attribute_definitions_variant_active_order (is_variant_option, is_active, sort_order, id),
  CONSTRAINT chk_product_attribute_definitions_variant_option CHECK (is_variant_option IN (0, 1)),
  CONSTRAINT chk_product_attribute_definitions_filterable CHECK (is_filterable IN (0, 1)),
  CONSTRAINT chk_product_attribute_definitions_active CHECK (is_active IN (0, 1)),
  CONSTRAINT chk_product_attribute_definitions_unit CHECK (
    (data_type = 'measure' AND unit IS NOT NULL AND CHAR_LENGTH(TRIM(unit)) > 0) OR
    (data_type <> 'measure' AND unit IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_attribute_options (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  definition_id BIGINT UNSIGNED NOT NULL,
  label VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_attribute_options_definition_label (definition_id, label),
  UNIQUE KEY uq_product_attribute_options_id_definition (id, definition_id),
  KEY idx_product_attribute_options_definition_active (definition_id, is_active, sort_order, id),
  CONSTRAINT fk_product_attribute_options_definition
    FOREIGN KEY (definition_id) REFERENCES product_attribute_definitions (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_product_attribute_options_active CHECK (is_active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE category_attribute_definitions (
  category_id INT UNSIGNED NOT NULL,
  definition_id BIGINT UNSIGNED NOT NULL,
  is_required TINYINT(1) NOT NULL DEFAULT 0,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (category_id, definition_id),
  KEY idx_category_attribute_definitions_definition (definition_id, category_id),
  CONSTRAINT fk_category_attribute_definitions_category
    FOREIGN KEY (category_id) REFERENCES categories (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_category_attribute_definitions_definition
    FOREIGN KEY (definition_id) REFERENCES product_attribute_definitions (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_category_attribute_definitions_required CHECK (is_required IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE product_attribute_values (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  definition_id BIGINT UNSIGNED NOT NULL,
  option_id BIGINT UNSIGNED DEFAULT NULL,
  value_text TEXT DEFAULT NULL,
  value_number DECIMAL(18,6) DEFAULT NULL,
  value_boolean TINYINT(1) DEFAULT NULL,
  unit_snapshot VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_attribute_values_product_definition (product_id, definition_id),
  KEY idx_product_attribute_values_definition_number (definition_id, value_number, product_id),
  KEY idx_product_attribute_values_definition_option (definition_id, option_id, product_id),
  CONSTRAINT fk_product_attribute_values_product
    FOREIGN KEY (product_id) REFERENCES products (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_product_attribute_values_definition
    FOREIGN KEY (definition_id) REFERENCES product_attribute_definitions (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_product_attribute_values_option_definition
    FOREIGN KEY (option_id, definition_id)
    REFERENCES product_attribute_options (id, definition_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_product_attribute_values_value CHECK (
    (option_id IS NOT NULL AND value_text IS NULL AND value_number IS NULL AND value_boolean IS NULL) OR
    (option_id IS NULL AND value_text IS NOT NULL AND value_number IS NULL AND value_boolean IS NULL) OR
    (option_id IS NULL AND value_text IS NULL AND value_number IS NOT NULL AND value_boolean IS NULL) OR
    (option_id IS NULL AND value_text IS NULL AND value_number IS NULL AND value_boolean IN (0, 1))
  ),
  CONSTRAINT chk_product_attribute_values_unit CHECK (
    unit_snapshot IS NULL OR CHAR_LENGTH(TRIM(unit_snapshot)) > 0
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
