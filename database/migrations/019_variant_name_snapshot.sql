-- Migration 019: lưu tên hiển thị Variant tại thời điểm đặt hàng.
-- Giữ nguyên các snapshot legacy; chỉ bổ sung cột nullable cho đơn mới.

ALTER TABLE order_items
  ADD COLUMN variant_name_snapshot TEXT
    CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL;
