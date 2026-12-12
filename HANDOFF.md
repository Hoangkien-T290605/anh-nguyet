# Bàn giao kỹ thuật Ánh Nguyệt

Tài liệu dành cho người vận hành và phát triển tiếp dự án. Hướng dẫn cài đặt và thao tác theo vai trò nằm trong [README](README.md).

## Mục lục

- [Kiến trúc và mã nguồn](#kiến-trúc-và-mã-nguồn)
- [Các trang giao diện](#các-trang-giao-diện)
- [Cơ sở dữ liệu](#cơ-sở-dữ-liệu)
- [API và quyền truy cập](#api-và-quyền-truy-cập)
- [Xác thực và phân quyền](#xác-thực-và-phân-quyền)
- [Quy trình nghiệp vụ](#quy-trình-nghiệp-vụ)
- [Migration, ảnh và dữ liệu](#migration-ảnh-và-dữ-liệu)
- [Bảo trì, sao lưu và khôi phục](#bảo-trì-sao-lưu-và-khôi-phục)
- [Phát triển thêm chức năng](#phát-triển-thêm-chức-năng)
- [Tình trạng bàn giao](#tình-trạng-bàn-giao)

## Kiến trúc và mã nguồn

Trình duyệt chạy các trang HTML và gọi API JSON qua `/api`. Express kiểm tra phiên và quyền, sau đó truy vấn MySQL bằng mysql2. Trong chế độ website cục bộ, Express phục vụ cả thư mục `frontend/`. `frontend/config.js` chọn origin của API, mặc định là cổng 5000 trên localhost hoặc cùng origin trên máy triển khai. Tệp tải lên được phục vụ qua `/uploads`.

| Tệp hoặc thư mục | Trách nhiệm |
| --- | --- |
| [frontend/src/js/main.js](frontend/src/js/main.js), [frontend/src/js/admin/main.js](frontend/src/js/admin/main.js) | Khởi tạo theo trang. Cổng nội bộ xác minh phiên và vai trò trước khi nạp màn hình nghiệp vụ. |
| [frontend/src/js/components/](frontend/src/js/components/), [frontend/src/js/pages/](frontend/src/js/pages/) | Header, Footer, tiến trình và chi tiết đơn hàng dùng chung. Các module trang xử lý tương tác riêng. |
| [frontend/src/js/services/](frontend/src/js/services/) | Gọi API, quản lý phiên theo tab, lưu và đồng bộ giỏ hàng, định dạng tiền. |
| [server/server.js](server/server.js) | Khởi động Express, cấu hình CORS và proxy, xác thực, phát hiện khả năng schema, đăng ký API và xử lý checkout COD. |
| [server/variant-combo-routes.js](server/variant-combo-routes.js), [server/variant-cart-policy.js](server/variant-cart-policy.js) | Tùy chọn, phân loại, giỏ và tồn theo phân loại. Các đường dẫn Combo cũ ở Frontend chỉ chuyển hướng về trang sản phẩm. |
| [server/guest-order-lookup.js](server/guest-order-lookup.js), [server/product-export.js](server/product-export.js) | Tra cứu công khai, giới hạn tần suất và lọc dữ liệu trả về. Kết xuất báo cáo Excel từ một ảnh chụp dữ liệu MySQL. |
| [server/password-recovery.js](server/password-recovery.js), [server/password-otp.js](server/password-otp.js), [server/mailer.js](server/mailer.js) | Khôi phục mật khẩu, xác minh mã dùng một lần và vận chuyển email. |
| [server/product-delete.js](server/product-delete.js), [server/product-image-storage.js](server/product-image-storage.js), [server/staff-queue.js](server/staff-queue.js) | Xử lý xóa hoặc ngừng bán sản phẩm, lưu ảnh tải lên và ghi dấu kiểm tra lần đầu. |

## Các trang giao diện

Các tên tệp dưới đây nằm trong `frontend/`.

| Nhóm | Trang |
| --- | --- |
| Cửa hàng | `index.html`, `products.html`, `product-detail.html`, `about.html`, `contact.html`. |
| Mua hàng và tài khoản | `cart.html`, `checkout.html`, `order-lookup.html`, `login.html`, `register.html`, `forgot-password.html`, `account.html`. |
| Nhân viên | `employee-login.html`, `employee-invite.html`, `employee-dashboard.html`, `employee-orders.html`, `employee-inventory.html`, `employee-customers.html`, `employee-reviews.html`, `employee-vouchers.html`, `employee-account.html`. |
| Quản trị | `admin-login.html`, `admin-dashboard.html`, `admin-products.html`, `admin-categories.html`, `admin-orders.html`, `admin-inventory.html`, `admin-shipping.html`, `admin-customers.html`, `admin-reviews.html`, `admin-vouchers.html`, `admin-employees.html`, `admin-admins.html`. |

## Cơ sở dữ liệu

[Schema tổng hợp](database/schema_full.sql) dùng InnoDB và `utf8mb4`. DDL cài mới dùng định danh tiếng Anh. Backend có lớp tương thích cho một số schema cũ dùng định danh tiếng Việt và kiểm tra khả năng schema khi khởi động.

| Nhóm | Quan hệ và dữ liệu chính |
| --- | --- |
| Tài khoản | `users` liên kết 1–n với `user_addresses` và `orders`. Đơn vãng lai có `customer_id` rỗng. `employee_invitations` và `employee_role_history` lưu lời mời và lịch sử quyền. |
| Danh mục và sản phẩm | `products.category` lưu tên tương ứng với `categories.name`. Sản phẩm liên kết 1–n với `product_images`, `product_variants` và `product_option_groups`. Nhóm có nhiều `product_option_values`. Bảng `product_variant_option_values` ghép các giá trị vào từng phân loại. |
| Thuộc tính động | `product_attribute_definitions` và `product_attribute_options` định nghĩa thuộc tính, `category_attribute_definitions` gắn chúng với danh mục, `product_attribute_values` lưu giá trị theo sản phẩm. |
| Giỏ, đơn và tồn | `cart_items` lưu từng dòng giỏ theo người dùng và phân loại. `user_cart_items` giữ cấu trúc giỏ cũ. `orders` liên kết 1–n với `order_items`, giữ ảnh chụp người nhận, khu vực, phí, voucher và tổng tiền. Dòng đơn giữ tên, ảnh, giá, SKU và lựa chọn phân loại. `inventory_movements` ghi biến động tồn theo sản phẩm, phân loại hoặc dòng đơn. `order_completion_dates` ghi mốc hoàn thành theo đơn. |
| Vận chuyển và voucher | `shipping_regions` quản lý khu vực có phí, `shipping_configuration` giữ cấu hình phí đồng giá cũ. `voucher_redemptions` gắn voucher với đơn và theo dõi lượt giữ, dùng hoặc giải phóng. |
| Đánh giá và vận hành | `product_reviews` gắn với sản phẩm, có thể gắn khách và đơn. `staff_queue_checks` lưu dấu kiểm tra theo loại và mã mục. `schema_migrations` lưu phiên bản và checksum migration. |

## API và quyền truy cập

Đường dẫn trong bảng có tiền tố chung `/api`. Các họ endpoint được nhóm theo nghiệp vụ. [Đăng ký route chính](server/server.js), [route phân loại](server/variant-combo-routes.js), [route OTP](server/password-recovery.js) và [route hàng đợi](server/staff-queue.js).

| Quyền | API |
| --- | --- |
| Công khai | `GET /hello`, `/health`, `/products`, `/products/best-sellers`, `/products/:id/{images,variants,reviews}`, `/checkout/config`. Danh sách `/products` có thể hiện sản phẩm ngừng bán khi được gọi bằng phiên Admin. |
| Công khai, JWT tùy chọn | `GET /vouchers/available`, `POST /vouchers/validate`, `POST /orders`. |
| Tra cứu công khai | `POST /orders/lookup` với `order_id` và `phone`. |
| Xác thực công khai | `POST /auth/register`, `/auth/login`, `/auth/forgot-password/{request-otp,verify-otp,reset}`. `GET /employee-invitations/:token` và `POST /employee-invitations/:token/accept` yêu cầu token lời mời. |
| Có phiên, theo chủ sở hữu | `GET/PUT /auth/me`, `POST /auth/avatar`, `/auth/change-password/{request-otp,verify-otp}`, `GET/POST /auth/addresses` và các thao tác địa chỉ theo mã. `GET/PUT /cart`, `/cart/variants`, `GET /orders`, `/orders/:id`. |
| Khách hàng đủ điều kiện | Đọc đánh giá của mình và quyền đánh giá qua `GET /products/:id/reviews/{mine,eligibility}`. Tạo, sửa hoặc xóa đánh giá của mình qua `/products/:id/reviews` và `/products/:id/reviews/:reviewId` theo kiểm tra của Backend. |
| Nhân viên hoặc Admin | `GET /employee/dashboard`, `/employee/dashboard/overview`, `/employee/vouchers`. Đọc `/admin/orders`, `/admin/orders/revision`, `/admin/customers` và chi tiết khách. Cập nhật trạng thái qua `PATCH /admin/orders/:id/status`. Các API `/admin/inventory`, lịch sử và điều chỉnh tồn, `/admin/variants/:variantId/movements`, `GET /admin/staff-queue/counts`, `PATCH /admin/{orders,reviews}/:id/staff-check` và các API đọc, ẩn/hiện đánh giá trong `/admin/reviews`. |
| Admin | `GET /admin/dashboard`, `POST /admin/orders`. Quản lý sản phẩm và thư viện ảnh qua `/products`, danh mục qua `/admin/categories`, tùy chọn và phân loại qua `/admin/products/:id/{options,variants,default-variant-price}`, `/admin/options` và `/admin/variants`. `GET /admin/products/export` xuất Excel. |
| Admin | Quản lý `/admin/shipping` và khu vực, `/admin/vouchers`, `/admin/employees` và lời mời, `/admin/users/:id/role`, `/admin/employee-role-history`. `GET /admin/admin-users` liệt kê Admin. Route đánh giá Admin hỗ trợ quản lý đánh giá mẫu và xóa đánh giá. |

## Xác thực và phân quyền

- Backend dùng bcrypt cho mật khẩu và JWT Bearer cho phiên. Middleware đọc lại tài khoản, vai trò và `session_version` từ MySQL, kiểm tra trạng thái nhân viên và yêu cầu đổi mật khẩu lần đầu.
- Frontend lưu phiên theo tab trong `sessionStorage`. Giới hạn truy cập nằm ở middleware Backend. Các màn hình nội bộ đồng thời kiểm tra vai trò để mở đúng cổng.
- Khôi phục mật khẩu dùng OTP 6 chữ số, hiệu lực 5 phút và tối đa 5 lần nhập sai. Lần đặt lại thành công tăng `session_version` để vô hiệu hóa JWT cũ. OTP và hạn mức tra cứu lưu trong bộ nhớ tiến trình. Khi khởi động lại, mã đang chờ và hạn mức trong bộ nhớ được đặt lại.
- Khi chạy sau reverse proxy, cấu hình `TRUSTED_PROXY_ADDRESSES` theo IP/CIDR tin cậy để Express xác định IP khách cho hạn mức. Giữ khóa JWT, thông tin MySQL và SMTP ngoài Git.

## Quy trình nghiệp vụ

**Chuẩn bị bản cài mới.** Đăng ký một tài khoản bằng giao diện, rồi người quản trị database trên máy đích cấp vai trò `admin` cho đúng tài khoản đó trong `users`. Đăng nhập lại ở cổng Admin, cấu hình khu vực vận chuyển có phí hợp lệ, tạo danh mục và sản phẩm có phân loại được mở bán và còn tồn. Qua **Quản lý nhân viên**, Admin có thể gửi lời mời hoặc cấp vai trò cho tài khoản khách đã có.

**Checkout COD và xử lý đơn.** Backend kiểm tra lại phân loại, giá, tồn, khu vực và voucher trong transaction. `Idempotency-Key` giúp giữ một đơn khi gửi lại cùng yêu cầu. Đơn mới chờ xác nhận, sau đó chuyển qua xác nhận, chuẩn bị, giao hàng và hoàn thành. Khi hoàn thành COD, nhân viên hoặc Admin xác nhận `cod_collected: true`. Hủy đơn ở trạng thái được phép sẽ hoàn tồn theo dòng đơn và giải phóng lượt voucher đang giữ. Dashboard phân biệt giá trị đơn hoàn thành, phần COD trình diễn và chỉ tiêu thực thu theo nguồn dữ liệu. Giao diện hiển thị mốc thời gian theo giờ Việt Nam.

**Tra cứu đơn công khai.** `POST /api/orders/lookup` đối chiếu mã đơn và số điện thoại người nhận lưu trên đơn, áp dụng cho cả đơn vãng lai và đơn có tài khoản. Phản hồi chỉ chứa dữ liệu đơn cần hiển thị và có `Cache-Control: no-store`. Sai một trong hai thông tin nhận cùng thông báo. Hạn mức là 30 yêu cầu mỗi IP trong 15 phút và 5 lần sai liên tiếp theo IP và mã đơn trong 15 phút. Đối chiếu thành công đặt lại chuỗi sai. Frontend dùng `Retry-After` của phản hồi 429 để đếm ngược và mở lại nút.

**Địa chỉ và vị trí giao hàng.** [Bộ chọn bản đồ dùng chung](frontend/src/js/components/delivery-map.js) phục vụ khách vãng lai, checkout có tài khoản và biểu mẫu địa chỉ trong tài khoản. Leaflet dùng ảnh nền OpenStreetMap và ghim SVG tím. Nominatim tìm địa điểm và chuyển tọa độ thành địa chỉ hiển thị trong ô tìm kiếm. Nhấn bản đồ, thả ghim hoặc dùng GPS cập nhật tọa độ, còn địa chỉ chi tiết và ghi chú được lưu riêng. Xóa vị trí xóa tọa độ và ô tìm kiếm. Khi mở lại địa chỉ đã lưu, ghim được khôi phục và địa chỉ định vị được tra lại. GPS cần HTTPS hoặc localhost.

**Dữ liệu giao hàng của đơn.** Các cột từ migration 020 lưu bản chụp địa chỉ, ghi chú và tọa độ tại lúc đặt. Chỉnh sửa địa chỉ tài khoản giữ nguyên bản chụp đơn đã đặt. Chi tiết đơn của khách, Admin và nhân viên hiển thị bản đồ chỉ xem khi có tọa độ hợp lệ. Đơn cũ thiếu tọa độ hiển thị thông báo. Phí giao hàng dùng khu vực đã chọn.

**Xuất Excel sản phẩm.** `GET /api/admin/products/export` nhận `scope=all|filtered|active|inactive`, danh sách `sheets` phân tách bằng dấu phẩy (`overview`, `products`, `variants`, `categories`) và bộ lọc `search`, `category`, `status` cho phạm vi `filtered`. Mặc định có bốn sheet. ExcelJS trả trực tiếp `AnhNguyet_DanhSachSanPham_YYYY-MM-DD.xlsx` theo ngày Việt Nam, từ một transaction chỉ đọc và nhất quán. Tổng tồn theo phân loại, gồm cả phân loại mặc định và ngừng kinh doanh. Sản phẩm cũ chưa có phân loại dùng giá và tồn trên sản phẩm. Giá thấp nhất và cao nhất lấy từ phân loại đang kinh doanh. Cột tên phân loại và trạng thái danh mục để trống khi schema thiếu trường lưu tương ứng.

## Migration, ảnh và dữ liệu

- **Cài mới:** Dùng `database/schema_full.sql` hoặc cặp `01_create_database.sql` và `02_create_tables.sql`. Ledger trống là bình thường khi tạo từ DDL tổng hợp.
- **Nâng cấp:** Đối chiếu cấu trúc hiện có, `schema_migrations` và checksum trước khi chạy từng migration đã duyệt. Backend khởi động chỉ kiểm tra schema. Migration 022 bổ sung dấu kiểm tra, 024 bổ sung `users.session_version`. Cơ sở dữ liệu bàn giao có mục ledger 023 lịch sử nhưng repository thiếu source để xác minh checksum mục này. Giữ nguyên byte của các migration đã ghi ledger. [Hướng dẫn migration](database/README.md#nâng-cấp-database-hiện-có).
- **Ảnh:** Tài nguyên giao diện đi cùng `frontend/assets/` và `frontend/vendor/`. Tệp sản phẩm cũ có thể nằm ở `frontend/images/products/`. Ảnh tải lên nằm theo nhóm `products/`, `avatars/` và `reviews/` dưới `server/uploads/`. Giữ đúng tên tệp và đường dẫn khi phục hồi, vì MySQL lưu tham chiếu.
- **Dữ liệu bàn giao:** Chuyển dump, ảnh tải lên và nhật ký đối soát qua kênh riêng có quyền truy cập. Repository giữ schema và các chữ ký nhận diện đơn trình diễn trong `server/legacy-demo-orders.json`. Loại trừ cấu hình thật, dump, ảnh cá nhân, log, cache và Excel có dữ liệu vận hành khỏi gói source.

## Bảo trì, sao lưu và khôi phục

1. Đối chiếu `GET /api/health`, chạy `ANH_NGUYET.bat Check` và xem `server/.runtime/` khi bộ mở báo lỗi. Sau thay đổi cấu hình, khởi động lại và kiểm tra `/api/health`, danh sách sản phẩm và màn hình nghiệp vụ liên quan.
2. Sao lưu MySQL và ảnh trong cùng mốc vận hành. Chạy ví dụ bên dưới từ thư mục gốc với login path `anhnguyet` đã thiết lập bằng `mysql_config_editor`. Giữ tệp dump, SHA-256 và bản sao các thư mục ảnh ở nơi được bảo vệ.

```powershell
$backup = Join-Path (Get-Location).Path 'database/backups'
New-Item -ItemType Directory -Path $backup -Force | Out-Null
$dump = Join-Path $backup ("anh-nguyet-{0}.sql" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
mysqldump --login-path=anhnguyet --single-transaction --routines --triggers --events --default-character-set=utf8mb4 --result-file="$dump" anh_nguyet
if ($LASTEXITCODE -ne 0) { throw 'Sao lưu MySQL thất bại.' }
Get-FileHash -Algorithm SHA256 -LiteralPath $dump
```

3. Kiểm tra SHA-256 trước khi phục hồi. Trên máy MySQL cô lập, mở hoặc tạo schema đích trống theo định dạng của dump. Nạp dump bằng MySQL Workbench hoặc lệnh `SOURCE` của MySQL client, rồi khôi phục các thư mục ảnh. Kiểm tra schema, số lượng bản ghi, URL ảnh, đăng nhập, một đơn đã biết và cấu hình COD trước khi chuyển ứng dụng sang bản phục hồi. [Chi tiết vận hành Backend](server/README.md).

## Phát triển thêm chức năng

1. Xác định vai trò, dữ liệu và API hiện có. Tận dụng thành phần dùng chung trong `frontend/src/js/components/` và `apiRequest` khi bổ sung màn hình.
2. Kiểm tra quyền và dữ liệu đầu vào ở Backend, dùng truy vấn tham số. Với thao tác nhiều bảng, giữ các cập nhật liên quan trong transaction.
3. Nếu cần đổi schema, bổ sung migration mới và cập nhật DDL cài mới. Kiểm tra trên cả schema trống và bản sao schema đang dùng.
4. Đặt ca hồi quy trong `server/test/`. Kiểm tra giao diện sáng/tối, các kích thước màn hình và truy cập theo vai trò. Chạy các luồng ghi trên dữ liệu thử nghiệm riêng.

## Tình trạng bàn giao

| Hạng mục | Kết quả |
| --- | --- |
| Kiểm thử tự động | `113/113` bài đạt khi rà soát tài liệu. |
| Bản đồ giao hàng | Edge headless kiểm tra 7 kích thước từ 320 đến 1920 px ở cả chế độ sáng và tối với dữ liệu mô phỏng. GPS thực tế và kết nối Nominatim trực tiếp còn cần xác nhận trên môi trường triển khai. |
| Tra cứu công khai | Đã đối chiếu đơn có tài khoản và đơn vãng lai với MySQL. Chrome đã kiểm tra cả hai chế độ sáng/tối ở 320, 360, 390, 768, 1024, 1366 và 1920 px. Đã kiểm tra giới hạn và tự mở lại nút. |
| Xuất Excel | Đã xác minh tải xuống từ Admin và đọc lại bằng ExcelJS, đối chiếu với dữ liệu MySQL. Việc mở trực tiếp bằng Excel, WPS Office và LibreOffice còn cần xác nhận trên máy nhận. |
| Triển khai trên máy nhận | Source và quy trình cài đặt nằm trong repository. Cấu hình thật, dữ liệu bàn giao và quyền truy cập được cấp riêng. |
