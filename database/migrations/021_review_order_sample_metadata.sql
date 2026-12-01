-- Migration 021: support the Admin sample-review API without rewriting reviews.
-- Existing reviews receive is_sample=0 and remain unlinked until explicitly matched.
-- Safe to resume when any target column or index already exists.

SET @review_table = CASE
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_reviews') THEN 'product_reviews'
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'danh_gia_san_pham') THEN 'danh_gia_san_pham'
  ELSE NULL
END;
SET @orders_table = CASE
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders') THEN 'orders'
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'don_hang') THEN 'don_hang'
  ELSE NULL
END;

SET @order_column = IF(@review_table = 'danh_gia_san_pham', 'ma_don_hang', 'order_id');
SET @ddl = IF(@review_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @review_table AND COLUMN_NAME = @order_column
), CONCAT('ALTER TABLE `', @review_table, '` ADD COLUMN `', @order_column, '` BIGINT UNSIGNED NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @sample_column = IF(@review_table = 'danh_gia_san_pham', 'la_danh_gia_mau', 'is_sample');
SET @ddl = IF(@review_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @review_table AND COLUMN_NAME = @sample_column
), CONCAT('ALTER TABLE `', @review_table, '` ADD COLUMN `', @sample_column, '` TINYINT(1) NOT NULL DEFAULT 0'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @index_name = 'idx_product_reviews_order_id';
SET @ddl = IF(@review_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @review_table AND INDEX_NAME = @index_name
), CONCAT('ALTER TABLE `', @review_table, '` ADD KEY `', @index_name, '` (`', @order_column, '`)'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @review_order_fk = IF(@review_table = 'danh_gia_san_pham',
  'fk_danh_gia_san_pham_don_hang', 'fk_product_reviews_order');
SET @order_id_column = IF(@orders_table = 'don_hang', 'ma_don_hang', 'id');
SET @ddl = IF(@review_table IS NOT NULL AND @orders_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = @review_order_fk
), CONCAT('ALTER TABLE `', @review_table, '` ADD CONSTRAINT `', @review_order_fk,
          '` FOREIGN KEY (`', @order_column, '`) REFERENCES `', @orders_table,
          '` (`', @order_id_column, '`) ON DELETE SET NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
