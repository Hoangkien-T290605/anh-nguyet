-- Tạo schema mới, không xóa database đã tồn tại.
CREATE DATABASE IF NOT EXISTS `anh_nguyet`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;
USE `anh_nguyet`;

-- Schema cài mới MySQL 8.4. Chọn database trống trước khi chạy.
-- Tổng hợp DDL đến 021; dữ liệu cấu hình và ledger được quản lý riêng.

-- Tài khoản và trạng thái phân quyền khách hàng, nhân viên và Admin.
CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `full_name` varchar(100) NOT NULL,
  `email` varchar(150) NOT NULL,
  `password` varchar(255) NOT NULL,
  `phone` varchar(20) DEFAULT NULL,
  `address` text,
  `avatar_url` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `role` enum('customer','employee','admin') NOT NULL DEFAULT 'customer',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  must_change_password TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Sản phẩm, giá và tồn kho tương thích với dữ liệu cũ.
CREATE TABLE `products` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `description` text,
  `price` decimal(12,2) NOT NULL,
  `category` varchar(100) NOT NULL,
  `image` varchar(2048) DEFAULT '',
  `stock` int unsigned NOT NULL DEFAULT '0',
  `featured` tinyint(1) NOT NULL DEFAULT '0',
  `active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  product_details JSON DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `user_addresses` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `recipient_name` varchar(100) NOT NULL,
  `phone` varchar(20) NOT NULL,
  `address` text NOT NULL,
  `is_default` tinyint(1) DEFAULT '0',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `latitude` decimal(10,7) DEFAULT NULL,
  `longitude` decimal(10,7) DEFAULT NULL,
  province_name VARCHAR(100) NULL,
  ward_name VARCHAR(100) NULL,
  delivery_note VARCHAR(500) NULL,
  PRIMARY KEY (`id`),
  KEY `fk_user_addresses_user` (`user_id`),
  CONSTRAINT `fk_user_addresses_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `vouchers` (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(40) NOT NULL,
  campaign_name VARCHAR(150) NOT NULL,
  discount_type ENUM('percentage', 'fixed') NOT NULL,
  discount_value DECIMAL(12,2) NOT NULL,
  minimum_subtotal DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  maximum_discount DECIMAL(14,2) DEFAULT NULL,
  quantity_limit INT UNSIGNED NOT NULL,
  used_count INT UNSIGNED NOT NULL DEFAULT 0,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  description VARCHAR(500) DEFAULT NULL,
  per_customer_limit INT UNSIGNED DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_vouchers_code (code),
  KEY idx_vouchers_active_dates (is_active, starts_at, ends_at),
  CONSTRAINT chk_vouchers_discount_value CHECK (discount_value > 0),
  CONSTRAINT chk_vouchers_percentage CHECK (discount_type <> 'percentage' OR discount_value <= 100),
  CONSTRAINT chk_vouchers_minimum CHECK (minimum_subtotal >= 0),
  CONSTRAINT chk_vouchers_max_discount CHECK (maximum_discount IS NULL OR maximum_discount > 0),
  CONSTRAINT chk_vouchers_quantity CHECK (quantity_limit > 0 AND used_count <= quantity_limit),
  CONSTRAINT chk_vouchers_dates CHECK (ends_at > starts_at),
  CONSTRAINT chk_vouchers_customer_limit CHECK (per_customer_limit IS NULL OR per_customer_limit > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Đơn COD giữ thông tin giao hàng, vận chuyển, voucher và khóa chống đặt trùng.
CREATE TABLE `orders` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `customer_id` int DEFAULT NULL,
  `user_address_id` int DEFAULT NULL,
  `recipient_name` varchar(100) NOT NULL,
  `recipient_phone` varchar(20) NOT NULL,
  `shipping_address` text NOT NULL,
  `subtotal` decimal(14,2) NOT NULL,
  `shipping_fee` decimal(14,2) DEFAULT NULL,
  `payment_method` varchar(20) DEFAULT NULL,
  `payment_status` enum('pending','unpaid','paid') NOT NULL DEFAULT 'pending',
  `total_amount` decimal(14,2) NOT NULL,
  `status` enum('pending_confirmation','confirmed','preparing','shipping','completed','cancelled') NOT NULL DEFAULT 'pending_confirmation',
  `idempotency_key` char(36) DEFAULT NULL,
  `request_fingerprint` char(64) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  voucher_id BIGINT UNSIGNED DEFAULT NULL,
  voucher_code VARCHAR(40) DEFAULT NULL,
  voucher_campaign_name VARCHAR(150) DEFAULT NULL,
  voucher_discount_type VARCHAR(20) DEFAULT NULL,
  voucher_discount_value DECIMAL(12,2) DEFAULT NULL,
  discount_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  shipping_region_code VARCHAR(32) DEFAULT NULL,
  shipping_region_name VARCHAR(100) DEFAULT NULL,
  shipping_province_name VARCHAR(100) NULL,
  shipping_ward_name VARCHAR(100) NULL,
  shipping_latitude DECIMAL(10,7) NULL,
  shipping_longitude DECIMAL(10,7) NULL,
  delivery_note VARCHAR(500) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_orders_idempotency_key` (`idempotency_key`),
  KEY `idx_orders_customer_created` (`customer_id`,`created_at`),
  KEY `idx_orders_status_created` (`status`,`created_at`),
  KEY `fk_orders_user_address` (`user_address_id`),
  CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_orders_user_address` FOREIGN KEY (`user_address_id`) REFERENCES `user_addresses` (`id`) ON DELETE SET NULL,
  KEY idx_orders_voucher_id (voucher_id),
  CONSTRAINT fk_orders_voucher FOREIGN KEY (voucher_id) REFERENCES vouchers (id) ON DELETE SET NULL,
  CONSTRAINT chk_orders_discount_amount CHECK (discount_amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `product_variants` (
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

-- Chi tiết đơn giữ tên, giá và lựa chọn Variant tại thời điểm đặt.
CREATE TABLE `order_items` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` bigint unsigned NOT NULL,
  `product_id` int unsigned DEFAULT NULL,
  `product_name` varchar(255) NOT NULL,
  `product_category` varchar(100) NOT NULL,
  `product_image` varchar(2048) DEFAULT NULL,
  `unit_price` decimal(12,2) NOT NULL,
  `quantity` int unsigned NOT NULL,
  `line_total` decimal(14,2) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  item_type ENUM('product', 'variant') NOT NULL DEFAULT 'product',
  variant_id BIGINT UNSIGNED DEFAULT NULL,
  variant_sku_snapshot VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  variant_options_snapshot JSON DEFAULT NULL,
  variant_name_snapshot TEXT
    CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL,
  PRIMARY KEY (`id`),
  KEY `idx_order_items_order` (`order_id`),
  KEY `idx_order_items_product` (`product_id`),
  CONSTRAINT `fk_order_items_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_order_items_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE SET NULL,
  KEY idx_order_items_variant_product (variant_id, product_id),
  CONSTRAINT fk_order_items_variant
    FOREIGN KEY (variant_id, product_id) REFERENCES product_variants (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_order_items_variant_shape CHECK (
    (item_type = 'product' AND variant_id IS NULL) OR
    (item_type = 'variant' AND variant_id IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Đánh giá tài khoản và liên kết đơn tùy chọn, tách nhãn đánh giá mẫu.
CREATE TABLE `product_reviews` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `product_id` int unsigned NOT NULL,
  `customer_name` varchar(100) NOT NULL DEFAULT 'Khách hàng',
  `rating` tinyint unsigned NOT NULL,
  `comment` text,
  `media` json DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  customer_id INT NULL,
  is_visible TINYINT(1) NOT NULL DEFAULT 1,
  order_id BIGINT UNSIGNED NULL,
  is_sample TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_review_product` (`product_id`),
  KEY `idx_review_rating` (`product_id`,`rating`),
  CONSTRAINT `fk_review_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_review_rating` CHECK ((`rating` between 1 and 5)),
  KEY idx_product_reviews_visible_created (is_visible, created_at),
  CONSTRAINT fk_product_reviews_customer FOREIGN KEY (customer_id) REFERENCES users (id) ON DELETE SET NULL,
  KEY idx_product_reviews_order_id (order_id),
  CONSTRAINT fk_product_reviews_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Giỏ sản phẩm legacy, giữ để tương thích với dữ liệu cũ.
CREATE TABLE `user_cart_items` (
  `user_id` int NOT NULL,
  `product_id` int unsigned NOT NULL,
  `quantity` int unsigned NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`,`product_id`),
  KEY `idx_user_cart_product` (`product_id`),
  CONSTRAINT `fk_user_cart_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_cart_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_user_cart_quantity` CHECK ((`quantity` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `shipping_configuration` (
  `id` tinyint unsigned NOT NULL,
  `flat_fee` decimal(12,2) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_shipping_configuration_fee` CHECK (((`flat_fee` is null) or (`flat_fee` >= 0))),
  CONSTRAINT `chk_shipping_configuration_singleton` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `schema_migrations` (
  `version` varchar(100) NOT NULL,
  `name` varchar(200) NOT NULL,
  `checksum` char(64) NOT NULL,
  `applied_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `voucher_redemptions` (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  voucher_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  customer_id INT DEFAULT NULL,
  voucher_code_snapshot VARCHAR(40) NOT NULL,
  discount_amount DECIMAL(14,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  usage_status ENUM('reserved','redeemed','released') NOT NULL DEFAULT 'redeemed',
  PRIMARY KEY (id),
  UNIQUE KEY uq_voucher_redemptions_order (order_id),
  KEY idx_voucher_redemptions_voucher (voucher_id, created_at),
  KEY idx_voucher_redemptions_customer (customer_id, created_at),
  CONSTRAINT fk_voucher_redemptions_voucher
    FOREIGN KEY (voucher_id) REFERENCES vouchers (id) ON DELETE RESTRICT,
  CONSTRAINT fk_voucher_redemptions_order
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_voucher_redemptions_customer
    FOREIGN KEY (customer_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT chk_voucher_redemptions_discount CHECK (discount_amount >= 0),
  KEY idx_voucher_redemptions_status (usage_status, voucher_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `categories` (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(500) DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Nhật ký tồn kho theo sản phẩm hoặc Variant và chi tiết đơn.
CREATE TABLE `inventory_movements` (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  admin_user_id INT DEFAULT NULL,
  movement_type ENUM('inbound', 'outbound', 'sale') NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  stock_before INT UNSIGNED NOT NULL,
  stock_after INT UNSIGNED NOT NULL,
  note VARCHAR(500) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  variant_id BIGINT UNSIGNED DEFAULT NULL,
  order_item_id BIGINT UNSIGNED DEFAULT NULL,
  idempotency_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_inventory_movements_product_created (product_id, created_at, id),
  KEY idx_inventory_movements_admin_created (admin_user_id, created_at),
  CONSTRAINT fk_inventory_movements_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_movements_admin FOREIGN KEY (admin_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT chk_inventory_movements_quantity CHECK (quantity > 0),
  CONSTRAINT chk_inventory_movements_stock CHECK (
    (movement_type = 'inbound' AND stock_after = stock_before + quantity) OR
    (movement_type = 'outbound' AND stock_before = stock_after + quantity) OR
    (movement_type = 'sale' AND stock_before = stock_after + quantity)
  ),
  UNIQUE KEY uq_inventory_movements_idempotency_key (idempotency_key),
  KEY idx_inventory_movements_variant_created (variant_id, created_at, id),
  KEY idx_inventory_movements_variant_product (variant_id, product_id),
  KEY idx_inventory_movements_order_item (order_item_id, id),
  CONSTRAINT fk_inventory_movements_variant
    FOREIGN KEY (variant_id, product_id) REFERENCES product_variants (id, product_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_inventory_movements_order_item
    FOREIGN KEY (order_item_id) REFERENCES order_items (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `product_images` (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT UNSIGNED NOT NULL,
  image_url VARCHAR(2048) NOT NULL,
  file_name VARCHAR(255) DEFAULT NULL,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_product_images_file_name (file_name),
  KEY idx_product_images_product_order (product_id, sort_order, id),
  CONSTRAINT fk_product_images_product
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `shipping_regions` (
  id SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  region_code VARCHAR(32) NOT NULL,
  region_name VARCHAR(100) NOT NULL,
  fee DECIMAL(12,2) DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_shipping_regions_code (region_code),
  KEY idx_shipping_regions_active_code (is_active, region_code),
  CONSTRAINT chk_shipping_regions_fee CHECK (fee IS NULL OR fee >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `employee_invitations` (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(150) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  invited_by_admin_id INT NOT NULL,
  accepted_user_id INT NULL,
  revoked_by_admin_id INT NULL,
  status ENUM('pending', 'accepted', 'expired', 'revoked') NOT NULL DEFAULT 'pending',
  email_delivery_status ENUM('pending', 'sending', 'sent', 'failed') NOT NULL DEFAULT 'pending',
  last_email_error_code VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at DATETIME NULL,
  expires_at DATETIME NOT NULL,
  accepted_at DATETIME NULL,
  revoked_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  pending_email VARCHAR(150) GENERATED ALWAYS AS (
    CASE WHEN status = 'pending' THEN email ELSE NULL END
  ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_employee_invitations_token_hash (token_hash),
  UNIQUE KEY uq_employee_invitations_pending_email (pending_email),
  KEY idx_employee_invitations_status_expiry (status, expires_at),
  KEY idx_employee_invitations_inviter (invited_by_admin_id, created_at),
  CONSTRAINT fk_employee_invitations_inviter FOREIGN KEY (invited_by_admin_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_employee_invitations_accepted_user FOREIGN KEY (accepted_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_employee_invitations_revoker FOREIGN KEY (revoked_by_admin_id)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `employee_role_history` (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_user_id INT NOT NULL,
  admin_user_id INT NULL,
  invitation_id BIGINT UNSIGNED NULL,
  action ENUM('granted', 'revoked', 'activated', 'deactivated', 'invitation_accepted') NOT NULL,
  role_before ENUM('customer', 'employee', 'admin') NULL,
  role_after ENUM('customer', 'employee', 'admin') NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_employee_role_history_user_created (employee_user_id, created_at, id),
  KEY idx_employee_role_history_admin_created (admin_user_id, created_at),
  CONSTRAINT fk_employee_role_history_employee FOREIGN KEY (employee_user_id)
    REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_employee_role_history_admin FOREIGN KEY (admin_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_employee_role_history_invitation FOREIGN KEY (invitation_id)
    REFERENCES employee_invitations (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `product_option_groups` (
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

CREATE TABLE `product_option_values` (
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

CREATE TABLE `product_variant_option_values` (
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

CREATE TABLE `product_attribute_definitions` (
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

CREATE TABLE `product_attribute_options` (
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

CREATE TABLE `category_attribute_definitions` (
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

CREATE TABLE `product_attribute_values` (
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

-- Giỏ tài khoản theo Variant, tách các phân loại của cùng sản phẩm.
CREATE TABLE `cart_items` (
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

CREATE TABLE staff_queue_checks (
  check_kind ENUM('order','review') NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  reviewer_id INT NOT NULL,
  reviewer_name VARCHAR(100) NOT NULL,
  checked_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (check_kind, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
