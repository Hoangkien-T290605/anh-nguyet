# Cơ sở dữ liệu Ánh Nguyệt

DDL cài mới dành cho MySQL 8.4, dùng InnoDB, `utf8mb4` và collation mặc định `utf8mb4_0900_ai_ci`. Schema tiếng Anh gồm 28 bảng, có mốc hoàn thành đơn và cột phiên bản phiên đăng nhập của migration 024. Ledger mới để trống.

## Đối soát thời gian và giao dịch

- Dấu nguồn của đợt `anh-nguyet-sim-20261206` nằm trong `orders.request_fingerprint`. Nhật ký nội bộ đi kèm đợt giữ mã đơn và lịch gốc. `order_completion_dates.source = 'legacy_snapshot'` là mốc sao chép, còn `status_transition` ghi thời điểm chuyển trạng thái. Giữ cả hai nguồn khi bàn giao dữ liệu hiện có.
- Theo quyết định chuẩn hóa đồ án ngày 08/12/2026, 48 đơn cũ #1–#48 được đánh dấu COD đã thanh toán. #1 và #2 được bổ sung phương thức COD. Dấu nguồn dùng chữ ký của mã đơn cùng fingerprint checkout trong `server/legacy-demo-orders.json`, giữ nguyên fingerprint gốc. Nhật ký nội bộ lưu giá trị trước và sau. Hai nhóm có tổng cộng 356 đơn trình diễn đã hoàn thành và đã thanh toán.
- Ngày đặt và ngày hoàn thành hiển thị theo giờ Việt Nam. Đợt 308 đơn có lịch trình diễn dịch đồng loạt lùi 28 ngày vào ngày 08/12/2026. Các đơn dùng trạng thái `completed` và thanh toán `paid` để trình diễn, được tính vào số bán, giá trị đơn hoàn thành và quyền đánh giá. Dashboard dùng dấu nguồn để tách giá trị này khỏi COD thực thu có chứng từ. Nhật ký chuẩn hóa lưu mã đơn, dấu nguồn và trạng thái thanh toán trước/sau.
- Nhật ký nội bộ cạnh bản sao lưu trước cập nhật giữ mã đơn, mốc gốc và mốc đã chuẩn hóa của từng đơn. `orders.created_at`, `orders.updated_at` và `order_completion_dates.completed_at` được chuẩn hóa. Dòng hàng và bút toán kho giữ mốc ghi gốc để đối soát.
- Thông tin voucher chụp trong đơn hàng chỉ mô tả mức giảm tại thời điểm lập đơn. Đối chiếu hạn mức dựa trên `voucher_redemptions` và trạng thái giữ, dùng hoặc giải phóng lượt. Đợt 308 đơn có 79 snapshot voucher và không có lượt sử dụng tương ứng tại lần đối soát 08/12/2026.
- Ledger 023 của database đang vận hành và các bảng lịch sử liên quan được giữ lại để đối soát. Bộ cài mới dùng schema hiện hành. Mọi thay đổi hoặc lưu trữ riêng các bảng cũ cần kiểm tra khóa ngoại, dữ liệu và được phê duyệt trước.

## Cài mới trên máy nhận

1. Dùng MySQL Server dành cho máy nhận và xác nhận tên `anh_nguyet` chưa tồn tại. Trên Windows có thể dùng `ANH_NGUYET.bat InitializeDatabase`. Khi thao tác thủ công trong MySQL Workbench, mở và chạy `schema_full.sql`. Cách tách bước tương đương là chạy `01_create_database.sql` rồi `02_create_tables.sql` trong cùng phiên, với database đang chọn là `anh_nguyet`.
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
- `016` tạo một Variant mặc định đang hoạt động cho mỗi sản phẩm chưa có Variant. SKU mang dạng `LEGACY-<id>`, giá và tồn kho lấy từ sản phẩm, còn hash biểu diễn tổ hợp thuộc tính rỗng. Script `server/scripts/validate-variant-backfill-016.js` đối chiếu dữ liệu trước và sau backfill.
- `020` và `021` hỗ trợ cả tên bảng tiếng Anh và tiếng Việt, kiểm tra cột/index/khóa ngoại trước khi bổ sung. Xử lý hai migration này theo quy trình thủ công được người quản trị duyệt, sau backup và kiểm chứng khôi phục.
- Chọn `--migration 022` để chạy migration hàng đợi qua runner. Migration chỉ tạo bảng dấu kiểm tra. Ngay sau khi áp dụng và khởi động lại backend, số ban đầu gồm toàn bộ đơn hàng và đánh giá hiện có mà tài khoản được quyền xem.
- Áp dụng thủ công [migration 024](migrations/024_password_recovery_session_version.sql) cho database đã có bảng `users` InnoDB và chưa có cột `session_version`. Cột mặc định 0 giúp JWT đã cấp vẫn được kiểm tra bình thường cho đến khi người dùng đặt lại mật khẩu. Ngày 09/12/2026, cột và mục ledger 024 đã được xác nhận trên database `anh_nguyet` hiện tại.

Khi bổ sung giải thích cho SQL lịch sử, cập nhật phần này để giữ nguyên byte và checksum của các tệp trong `migrations/`. Các script trong `server/di_chuyen_du_lieu/` ghi lại những bước chuyển đổi cũ của đơn, giỏ, tên bảng tiếng Việt, danh sách yêu thích và đánh giá. Dùng các mô tả và bảng đối chiếu hiện hành để đọc lại mục đích của chúng.

### Đối chiếu ledger ngày 08/12/2026

Ledger hiện có 20 dòng. Các bản `001`–`008`, `010`–`019` và `022` khớp SHA-256 với source sau khi đối chiếu chuẩn xuống dòng. `000` có baseline `orders_000_contract_v1`. `009` vắng trong ledger và source không khớp checksum lịch sử đã ghim. `012` là bản thay thế đã được ghi nhận.

| Migration | Tình trạng và phụ thuộc |
| --- | --- |
| `020` | Có source, chưa có ledger. Database có tọa độ ở `user_addresses` và chưa đủ snapshot địa chỉ/đơn. Script phụ thuộc bảng địa chỉ và bảng đơn hiện có. DDL cài mới đã gồm các cột này. |
| `021` | Có source, chưa có ledger. Database chưa có `product_reviews.order_id` và `is_sample`. Script dựa trên bảng đánh giá và khóa `orders.id`, tạo index và FK `ON DELETE SET NULL`. DDL cài mới đã gồm chúng. |
| `022` | Đã áp dụng và khớp checksum. `staff_queue_checks` có khóa chính `(check_kind, target_id)`. Runner cho phép chọn riêng; DDL cài mới đã có bảng. |
| `023` | Ledger ghi `023_notifications_returns.sql` với SHA-256 `3380b38ccedfc850c22abfbb085a44df2456b6c2ece17ca6818fad37617e428d`. Thiếu source lịch sử để tính lại checksum. Bản nháp khác đã bị loại khỏi source. 023 nằm ngoài danh sách thực thi của runner và schema cài mới. Giữ ledger và các bảng đã áp dụng. |

SHA-256 source chưa áp dụng tại lần rà soát là `880e725d84172094850a05c2318acbb6b4d2de783a4c657a4a09c4a1cdba156f` cho `020` và `3926dcbf599847a8adf7038e2e96c50ba20927968ee7370076335db73c0445a0` cho `021`. Đây là dấu vân tay tệp hiện có để người quản trị đối chiếu trước khi xin phê duyệt.
