-- Kiểm tra cấu trúc và số lượng dữ liệu tổng quát mà không hiển thị thông tin cá nhân.
USE `anh_nguyet`;

-- Danh sách bảng.
SHOW FULL TABLES WHERE Table_type = 'BASE TABLE';

SELECT version, name, checksum, applied_at
FROM schema_migrations
ORDER BY version;

-- Số lượng dữ liệu tổng quát, không trả thông tin cá nhân.
SELECT
  (SELECT COUNT(*) FROM products) AS product_count,
  (SELECT COUNT(*) FROM users) AS user_count,
  (SELECT COUNT(*) FROM orders) AS order_count,
  (SELECT COUNT(*) FROM order_items) AS order_item_count,
  (SELECT COUNT(*) FROM user_cart_items) AS cart_item_count;

-- Cột phục vụ Variant, giỏ hàng, đơn COD, tồn kho, đánh giá và phân quyền.
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND ((TABLE_NAME IN ('user_cart_items', 'cart_items', 'product_variants', 'order_items', 'inventory_movements', 'user_addresses', 'product_reviews', 'vouchers', 'voucher_redemptions', 'employee_invitations', 'employee_role_history'))
    OR (TABLE_NAME = 'orders' AND COLUMN_NAME IN (
      'customer_id', 'idempotency_key', 'request_fingerprint',
      'payment_method', 'payment_status', 'shipping_fee', 'total_amount',
      'shipping_region_code', 'shipping_region_name', 'shipping_province_name',
      'shipping_ward_name', 'shipping_latitude', 'shipping_longitude', 'delivery_note',
      'voucher_id', 'discount_amount'
    ))
    OR (TABLE_NAME = 'users' AND COLUMN_NAME IN ('role', 'is_active', 'must_change_password'))
    OR (TABLE_NAME IN ('shipping_configuration', 'shipping_regions')))
ORDER BY TABLE_NAME, ORDINAL_POSITION;

-- Quan hệ khóa ngoại và chỉ mục.
SELECT TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME
FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE()
ORDER BY TABLE_NAME, CONSTRAINT_NAME;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('users', 'products', 'product_variants', 'user_cart_items', 'cart_items',
    'orders', 'order_items', 'inventory_movements', 'product_reviews', 'vouchers', 'voucher_redemptions')
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

-- Phí đồng giá cũ và số khu vực đang đủ điều kiện cho checkout COD.
SELECT id, flat_fee, updated_at FROM shipping_configuration;

SELECT COUNT(*) AS checkout_ready_region_count
FROM shipping_regions
WHERE is_active = TRUE AND fee IS NOT NULL;
