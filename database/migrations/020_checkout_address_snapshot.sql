-- Migration 020: preserve complete saved-address and order-shipping snapshots.
-- Safe to resume when any target column already exists. Review the schema and
-- take a verified backup before applying manually; Backend startup never runs it.

SET @address_table = CASE
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_addresses') THEN 'user_addresses'
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dia_chi_nguoi_dung') THEN 'dia_chi_nguoi_dung'
  ELSE NULL
END;

SET @column_name = IF(@address_table = 'dia_chi_nguoi_dung', 'tinh_thanh_pho', 'province_name');
SET @ddl = IF(@address_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @address_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @address_table, '` ADD COLUMN `', @column_name, '` VARCHAR(100) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@address_table = 'dia_chi_nguoi_dung', 'phuong_xa', 'ward_name');
SET @ddl = IF(@address_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @address_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @address_table, '` ADD COLUMN `', @column_name, '` VARCHAR(100) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@address_table = 'dia_chi_nguoi_dung', 'ghi_chu_giao_hang', 'delivery_note');
SET @ddl = IF(@address_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @address_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @address_table, '` ADD COLUMN `', @column_name, '` VARCHAR(500) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@address_table = 'dia_chi_nguoi_dung', 'vi_do', 'latitude');
SET @ddl = IF(@address_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @address_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @address_table, '` ADD COLUMN `', @column_name, '` DECIMAL(10,7) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@address_table = 'dia_chi_nguoi_dung', 'kinh_do', 'longitude');
SET @ddl = IF(@address_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @address_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @address_table, '` ADD COLUMN `', @column_name, '` DECIMAL(10,7) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @orders_table = CASE
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders') THEN 'orders'
  WHEN EXISTS (SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'don_hang') THEN 'don_hang'
  ELSE NULL
END;

SET @column_name = IF(@orders_table = 'don_hang', 'tinh_thanh_pho_giao_hang', 'shipping_province_name');
SET @ddl = IF(@orders_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @orders_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @orders_table, '` ADD COLUMN `', @column_name, '` VARCHAR(100) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@orders_table = 'don_hang', 'phuong_xa_giao_hang', 'shipping_ward_name');
SET @ddl = IF(@orders_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @orders_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @orders_table, '` ADD COLUMN `', @column_name, '` VARCHAR(100) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@orders_table = 'don_hang', 'vi_do_giao_hang', 'shipping_latitude');
SET @ddl = IF(@orders_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @orders_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @orders_table, '` ADD COLUMN `', @column_name, '` DECIMAL(10,7) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@orders_table = 'don_hang', 'kinh_do_giao_hang', 'shipping_longitude');
SET @ddl = IF(@orders_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @orders_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @orders_table, '` ADD COLUMN `', @column_name, '` DECIMAL(10,7) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @column_name = IF(@orders_table = 'don_hang', 'ghi_chu_giao_hang', 'delivery_note');
SET @ddl = IF(@orders_table IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @orders_table AND COLUMN_NAME = @column_name
), CONCAT('ALTER TABLE `', @orders_table, '` ADD COLUMN `', @column_name, '` VARCHAR(500) NULL'),
   'SELECT 1');
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
