# Backend Ánh Nguyệt

Express API dùng MySQL 8.4. Node.js 20 trở lên và npm là yêu cầu vận hành. Cài thư viện trong thư mục này bằng `npm.cmd ci` trong PowerShell Windows hoặc `npm ci` trong Git Bash; lệnh chạy chuẩn là `npm.cmd run dev` trong PowerShell Windows hoặc `npm run dev` trong Git Bash (Go Live gọi lệnh này sau khi kiểm tra môi trường).

## Cấu hình vận hành

Sao chép `.env.example` thành `.env` cục bộ rồi cấu hình thông tin MySQL, `JWT_SECRET`, SMTP và `FRONTEND_BASE_URL` theo môi trường. Không commit hoặc gửi file `.env`. `FRONTEND_BASE_URL` phải là origin public đang phục vụ các trang tĩnh Frontend (ví dụ `https://shop.example`, không kèm thư mục con); ở production phải dùng HTTPS. Không lấy URL từ request/Host header. Nếu thiếu hoặc sai, API mời trả `503 FRONTEND_BASE_URL_REQUIRED` cùng hướng dẫn cấu hình và chưa tạo lời mời. OTP và email mời cần SMTP hoạt động.

Khi Frontend và API dùng origin khác nhau, khai báo origin Frontend chính xác trong `CORS_ALLOWED_ORIGINS`; cùng origin không cần khai báo. Nếu Backend chạy sau reverse proxy, chỉ khai báo IP/CIDR đã xác minh trong `TRUSTED_PROXY_ADDRESSES`; mặc định Backend không tin `X-Forwarded-For`.

Giới hạn đăng nhập, đăng ký và OTP hiện lưu trong bộ nhớ của từng Backend process. Chúng không được chia sẻ giữa nhiều instance và bị xóa khi process khởi động lại; triển khai nhiều instance cần quota dùng chung được cấu hình ở gateway hoặc cơ chế đã được phê duyệt. `GET /api/health` có `checkout_schema_ready` để báo cấu trúc checkout tối thiểu, nhưng không xác nhận khu vực vận chuyển đang hoạt động hoặc có phí hợp lệ.

## Ảnh nội bộ

Ảnh upload mới được lưu trong `uploads/avatars/`, `uploads/products/` và `uploads/reviews/`, sau đó truy cập qua `/uploads/...`. Ảnh tham khảo sản phẩm được liên kết bằng `product_images.product_id`, đồng thời lưu URL, tên tệp và thứ tự hiển thị trong MySQL; chúng không ghi đè ảnh chính ở `products.image`. Thư mục này bị Git bỏ qua vì chứa ảnh người dùng và ảnh kinh doanh. Khi sao lưu hoặc chuyển máy, giữ nguyên cấu trúc thư mục và tên file để các đường dẫn đã lưu trong MySQL tiếp tục đúng. Không xóa ảnh cũ nếu chưa đối chiếu tất cả bản ghi tham chiếu.

Ảnh sản phẩm cũ có thể được phục vụ từ `frontend/images/products/` khi file ảnh tương ứng hiện diện. Backup upload hiện tại không chứa ảnh sản phẩm cũ; các URL trong dữ liệu MySQL không tự khôi phục được file. Ảnh upload mới không ghi vào thư mục tương thích này.

## Sao lưu và phục hồi

Sao lưu database và uploads cùng một mốc vận hành để đường dẫn ảnh khớp dữ liệu. Nên dùng MySQL login path đã cấu hình cục bộ thay vì đặt mật khẩu trong command line:

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path (Resolve-Path '..').Path 'database\backups'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$dump = Join-Path $backupDir "anh-nguyet-$stamp.sql"
mysqldump --login-path=anhnguyet --single-transaction --routines --triggers --events --default-character-set=utf8mb4 --result-file="$dump" anh_nguyet
Get-FileHash -Algorithm SHA256 $dump
```

Lưu riêng file dump cùng hash trong nơi được bảo vệ, không commit vào Git. Sao chép `server/uploads/` và, nếu cần các ảnh sản phẩm cũ, `frontend/images/products/` vào kho bàn giao có quyền truy cập giới hạn. Trước phục hồi, tạo một database cô lập mới đã được xác nhận; không nạp dump vào database có dữ liệu. Chỉ xác minh checksum và phục hồi theo quy trình được chủ database phê duyệt. Không phục hồi tự động khi khởi chạy website.

## Kiểm tra dịch vụ

- `GET /api/health` xác nhận trạng thái kết nối MySQL và tên database đang dùng.
- `GET /api/hello` xác nhận API phản hồi.
- `GET /api/products` xác nhận dữ liệu sản phẩm có thể đọc.
- Upload cần JWT/quyền phù hợp với endpoint; ảnh chỉ được xóa sau khi không còn bản ghi tham chiếu.

Go Live yêu cầu health báo database `anh_nguyet` trước khi mở Frontend. Đặt `DB_NAME` hoặc chạy migration không phải chức năng của Go Live trên database máy nhận.

Migrations `020_checkout_address_snapshot.sql` và `021_review_order_sample_metadata.sql` là thay đổi schema thủ công, idempotent theo cột/index/constraint và hỗ trợ tên schema Anh/Việt mà Backend nhận diện. Sao lưu database, xác minh bản restore cô lập và đối chiếu trạng thái migration trước khi chạy; không chạy chúng lúc Backend khởi động.

`DELETE /api/products/:id` chỉ dành cho Admin. Backend xác minh schema và khóa ngoại hiện có trong transaction; giỏ hàng, đánh giá, ảnh, thuộc tính, nhóm tùy chọn và Variant chỉ được dọn theo đúng `product_id` khi an toàn. Nếu có chi tiết đơn hàng hoặc lịch sử tồn kho, Backend giữ nguyên các bản ghi và đặt `products.active = 0`. Danh sách sản phẩm công khai chỉ trả sản phẩm đang hoạt động; Admin đã xác thực vẫn xem được sản phẩm đã ngừng kinh doanh. Luồng này không cần migration.

## Tài khoản Employee

Migration `014_employee_roles_and_accounts.sql` bổ sung role Employee, cờ trạng thái, lời mời một lần (chỉ lưu SHA-256 token) và lịch sử phân quyền; chỉ chạy qua runner được phê duyệt sau backup và restore kiểm chứng. Admin có thể cấp role cho Customer hiện có mà không đổi email/mật khẩu/lịch sử đơn hàng, hoặc mời email chưa đăng ký. Người nhận tự đặt tên/mật khẩu; lời mời hết hạn sau 48 giờ và có thể gửi lại/thu hồi. API quản lý Employee yêu cầu toàn bộ schema 014; thiếu schema không khóa các API Admin nghiệp vụ hiện có. JWT được đối chiếu role/trạng thái từ MySQL mỗi request; cờ khóa/buộc đổi mật khẩu chỉ áp dụng cho Employee. Email không được coi là gửi thành công nếu SMTP thất bại. Không sửa `.env` hoặc tự chạy migration trong lúc ứng dụng đang hoạt động.

## Variant sản phẩm

Backend quản lý Variant qua migration `015`–`018`; việc đọc trạng thái schema không tự áp dụng migration. Migration 017 chỉ tạo thuộc tính động Variant; không tạo bảng Combo. Migration 018 chỉ tạo cart/order/inventory theo Variant. Checkout xác minh lại Variant, giá và tồn kho trong transaction, lưu snapshot SKU/lựa chọn Variant trong đơn hàng và hoàn tồn theo đúng Variant khi hủy. Không còn API hoặc luồng Combo ghép nhiều sản phẩm.

## Thời gian và số liệu đơn hàng

API trả trạng thái nghiệp vụ lưu trong MySQL và `completed_at` khi có mốc hoàn thành hợp lệ trong `order_completion_dates`. Cửa hàng và cổng quản lý dùng cùng trạng thái và hiển thị ngày giờ theo `Asia/Ho_Chi_Minh`. Giá trị thời gian trong API dùng UTC.

Đơn COD bắt đầu ở trạng thái `unpaid`. Khi đơn đang giao, Admin hoặc Nhân viên gửi `status: "completed"` cùng `cod_collected: true` để xác nhận đã giao và thu đủ tiền. Backend khóa bản ghi và ghi `completed`, `paid`, mốc hoàn thành khi schema hỗ trợ, cùng cập nhật lượt voucher trong một transaction. Yêu cầu lặp cho đơn đã hoàn thành và đã thanh toán chỉ trả lại trạng thái hiện có. Xác nhận vận hành được hiển thị qua trạng thái thanh toán. Chứng từ thực thu vẫn là dữ liệu đối soát riêng.

Dashboard Admin dùng `total_completed_value` cho giá trị đơn hoàn thành theo ngày đặt. `demo_paid_value` là phần COD trình diễn đã thanh toán nằm trong tổng đó, gồm đợt 308 đơn tạo hàng loạt và 48 đơn cũ được duyệt. `confirmed_cod_amount` dựa trên chứng từ COD hợp lệ và loại cả hai nhóm trình diễn. Schema thiếu nguồn chứng từ trả `null` cho chỉ tiêu thực thu. Admin và Nhân viên xem số đơn hoàn thành và số đơn trình diễn đã thanh toán trong khoảng đang chọn.
