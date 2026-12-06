-- Hàng đợi tác nghiệp: một dấu kiểm tra cho mỗi đơn hoặc đánh giá.
-- Bản ghi chưa có dấu tự xuất hiện trong hàng đợi, không cần cập nhật dữ liệu cũ.
CREATE TABLE staff_queue_checks (
  check_kind ENUM('order','review') NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  reviewer_id INT NOT NULL,
  reviewer_name VARCHAR(100) NOT NULL,
  checked_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (check_kind, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
