# Cơ sở dữ liệu Ánh Nguyệt

DDL cài mới dành cho MySQL 8.4, dùng InnoDB, `utf8mb4` và collation mặc định `utf8mb4_0900_ai_ci`. Schema tiếng Anh tổng hợp cấu trúc backend cần đến migration 022. Có 27 bảng và ledger mới để trống.

## Cài mới trên máy nhận

1. Dùng MySQL Server dành cho máy nhận và xác nhận tên `anh_nguyet` chưa có bảng. Trong MySQL Workbench, mở và chạy `schema_full.sql`. Cách tách bước tương đương là chạy `01_create_database.sql` rồi `02_create_tables.sql` trong cùng phiên, với database đang chọn là `anh_nguyet`.
2. Với MySQL CLI trên Windows, mở `mysql --default-character-set=utf8mb4 -u <user> -p` từ thư mục gốc (thay `<user>`), sau đó dùng `SOURCE database/schema_full.sql` ngay trong MySQL client. Xem lỗi của từng câu lệnh trước khi qua bước tiếp theo.
3. Chạy `10_verification.sql` trong Workbench hoặc `SOURCE database/10_verification.sql` trong MySQL client. Tệp này chỉ đọc metadata, số bản ghi tổng hợp và cấu hình vận chuyển.
4. Chuẩn bị dữ liệu demo theo [hướng dẫn bàn giao](../HANDOFF.md). DDL chỉ tạo cấu trúc. Checkout hiện yêu cầu Admin cấu hình ít nhất một khu vực đang hoạt động có phí hợp lệ. Bản cài mới bắt đầu với voucher, danh mục, sản phẩm và tài khoản trống.

`schema_full.sql` gồm nội dung `01_create_database.sql` và `02_create_tables.sql`. Dùng một trong hai cách nạp DDL. Với các bảng đã có và cần nâng cấp, xem quy trình migration bên dưới.

## Cấu trúc và luồng nghiệp vụ

| Phần | Bảng và dữ liệu chính |
| --- | --- |
| Danh mục và phân loại | `categories`, `products`, `product_option_groups`, `product_option_values`, `product_variants`, `product_variant_option_values`, thuộc tính động và `product_images`. |
| Giỏ | `cart_items` lưu dòng theo Variant, khóa duy nhất theo người dùng và khóa dòng. `user_cart_items` giữ cấu trúc giỏ theo sản phẩm cũ. |
| Đơn COD | `orders` cho phép `customer_id` NULL, giữ snapshot giao hàng, tiền, voucher và khóa idempotency duy nhất. `order_items` giữ tên, giá, Variant/SKU và lựa chọn. COD mới bắt đầu `unpaid`; đơn cũ có thể còn `pending`. |
| Giao hàng | `shipping_regions` quản lý khu vực, `shipping_configuration` giữ cấu trúc phí đồng giá cũ. Trường mở rộng địa chỉ và đơn theo 020 lưu tỉnh/phường, tọa độ và ghi chú. |
| Voucher | `vouchers`, `voucher_redemptions` lưu giới hạn, thời hạn UTC và lượt dùng `reserved`, `redeemed`, `released`. |
| Tồn kho | `inventory_movements` lưu thay đổi tồn, có thể gắn Variant và chi tiết đơn. Backend xác minh giá/tồn và ghi đơn trong transaction. Hủy đơn hoàn tồn theo dòng hàng đã lưu. |
| Đánh giá | `product_reviews` lưu khách hàng và chế độ hiển thị; 021 thêm `order_id` nullable và `is_sample` mặc định 0. Giữ dữ liệu cũ khi nâng cấp. |
| Kiểm tra đơn và đánh giá | `staff_queue_checks` lưu dấu đầu tiên theo loại và mã mục, kèm người kiểm tra và thời điểm UTC. Mỗi đơn hoặc đánh giá chưa có dấu thuộc hàng đợi Chưa kiểm tra. |
| Phân quyền | `users`, `employee_invitations`, `employee_role_history` hỗ trợ Customer/Employee/Admin, trạng thái tài khoản và lịch sử cấp quyền. |

## Nâng cấp database hiện có

Đối chiếu schema đang dùng với ledger `schema_migrations`, xác nhận checksum và các điều kiện backup/restore của [runner](../server/scripts/apply-voucher-migrations-production.js). Runner dành cho môi trường đã định danh và kiểm chứng. Với cài mới từ DDL tổng hợp, ledger trống phản ánh việc không chạy từng migration. Chỉ xác lập baseline ledger khi người quản trị đã đối chiếu cấu trúc và có quy trình được duyệt. Backend khởi động không áp dụng migration.

- `000`–`002` là lịch sử đơn hàng, giỏ và COD. DDL cài mới lấy phần đánh giá tài khoản của `003` mà không tạo bảng yêu thích cũ.
- `004`–`008`, `010`, `012`, `014`–`015`, `017`–`021` là nguồn đối chiếu DDL mở rộng. `012` thay thế `009`, tệp có checksum khác giá trị đã ghim.
- `011` và `013` khởi tạo và điều chỉnh thời hạn voucher lịch sử. `016` backfill Variant cho các sản phẩm cũ. `005`, `008` và `012` cũng có bước điền dữ liệu lịch sử. DDL cài mới chỉ lấy cấu trúc; dữ liệu được chuẩn bị riêng.
- `020` và `021` hỗ trợ cả tên bảng tiếng Anh và tiếng Việt, kiểm tra cột/index/khóa ngoại trước khi bổ sung. Xử lý hai migration này theo quy trình thủ công được người quản trị duyệt, sau backup và kiểm chứng khôi phục.
- Chọn `--migration 022` để chạy migration hàng đợi qua runner. Migration chỉ tạo bảng dấu kiểm tra. Ngay sau khi áp dụng và khởi động lại backend, số ban đầu gồm toàn bộ đơn hàng và đánh giá hiện có mà tài khoản được quyền xem.
