# Hướng dẫn bàn giao Ánh Nguyệt trên Windows

## Xuất Excel sản phẩm

Trang `frontend/admin-products.html` có nút **Xuất Excel** cạnh nút **Thêm sản phẩm**. Mặc định chọn **Tất cả sản phẩm** và đủ bốn sheet. Backend dùng ExcelJS 4.4.0, cài cùng dependency của `server` bằng `npm ci`. Báo cáo được tạo trong bộ nhớ từ một giao dịch MySQL chỉ đọc với ảnh chụp nhất quán.

`GET /api/admin/products/export` yêu cầu Bearer token của quản trị viên. `scope` nhận `all`, `filtered`, `active` hoặc `inactive`. `sheets` là danh sách phân tách bằng dấu phẩy gồm `overview`, `products`, `variants`, `categories`. Khi dùng `scope=filtered`, gửi thêm `search`, `category` và `status` với giá trị `all`, `active` hoặc `inactive`. API trả 400 cho tham số không hợp lệ, 401 cho phiên thiếu hoặc hết hạn và 403 cho tài khoản ngoài quyền quản trị.

| Sheet | Nội dung theo thứ tự |
| --- | --- |
| Tổng quan | Ngày xuất báo cáo, Thời gian xuất báo cáo, Người thực hiện xuất báo cáo, Phạm vi dữ liệu được xuất. Tổng số sản phẩm, đang kinh doanh, ngừng kinh doanh, nổi bật, phân loại, danh mục, tổng tồn kho, sản phẩm hết hàng, phân loại hết hàng và giá trị tồn kho. Bảng danh mục gồm STT, Danh mục, Số sản phẩm, Số phân loại, Tổng tồn kho, Giá trị tồn kho theo giá bán. |
| Sản phẩm | STT, Mã sản phẩm, Tên sản phẩm, Mã danh mục, Tên danh mục, Mô tả sản phẩm, Giá bán, Giá bán thấp nhất, Giá bán cao nhất, Tổng số lượng tồn kho, Số lượng phân loại, Nơi bán, Sản phẩm nổi bật, Trạng thái kinh doanh, Đường dẫn hình ảnh, Ngày tạo, Ngày cập nhật. |
| Phân loại sản phẩm | STT, Mã phân loại, Mã sản phẩm, Tên sản phẩm, SKU, Tên phân loại, Thuộc tính phân loại, Giá bán, Số lượng tồn kho, Phân loại mặc định, Trạng thái kinh doanh, Đường dẫn hình ảnh, Ngày tạo, Ngày cập nhật. |
| Danh mục | STT, Mã danh mục, Tên danh mục, Mô tả danh mục, Tổng số sản phẩm, Số sản phẩm đang kinh doanh, Số sản phẩm ngừng kinh doanh, Tổng số phân loại, Tổng số lượng tồn kho, Trạng thái danh mục, Ngày tạo, Ngày cập nhật. |

Tồn kho và giá trị tồn cộng theo từng phân loại, gồm cả phân loại mặc định và phân loại ngừng kinh doanh. Sản phẩm cũ chưa có phân loại dùng tồn và giá trên bản ghi sản phẩm. Giá thấp nhất và cao nhất lấy theo các phân loại đang kinh doanh, để trống nếu không có phân loại phù hợp. Nơi bán lấy từ `product_details.manufacturer`. Cột Tên phân loại và Trạng thái danh mục để trống vì schema hiện tại không lưu hai trường này. Lựa chọn thực tế của phân loại nằm trong cột Thuộc tính phân loại. Danh mục trống vẫn có trong phạm vi tất cả, các phạm vi còn lại lấy các danh mục có sản phẩm phù hợp.

Chạy `npm test` trong `server` để kiểm tra quy tắc xuất và đọc lại workbook. Khi nghiệm thu, tải báo cáo từ trang quản trị và đối chiếu từng sheet với MySQL theo cùng bộ lọc.

## Cài đặt trên máy nhận

1. Cài Node.js kèm npm (tối thiểu Node 20) và MySQL Server 8.4 nếu máy còn thiếu. Mở CMD ở thư mục có `README.md` và chạy `ANH_NGUYET.bat`.
2. Điền `DB_HOST`, `DB_PORT`, `DB_USER` và `DB_PASSWORD` vào `server/.env`. Bộ cài tạo khóa JWT ngẫu nhiên khi tạo tệp lần đầu. Giữ tệp này trên máy nhận. Cấu hình SMTP nếu trình diễn gửi OTP. Tham khảo cấu hình URL mời nhân viên khi dùng máy chủ công khai. [Hướng dẫn Backend](server/README.md).
3. **Cài schema trống** bằng `ANH_NGUYET.bat InitializeDatabase` khi tên `anh_nguyet` chưa tồn tại và tài khoản MySQL có quyền tạo database. Sau khi tạo schema, chuyển cấu hình sang tài khoản ứng dụng có quyền nghiệp vụ phù hợp. Nếu DDL dừng giữa chừng, kiểm tra lỗi trên MySQL trước khi dùng lại. Bộ mở thông thường chỉ đọc schema và ledger.
4. **Phục hồi dữ liệu trình diễn** bằng bản dump hiện hành đã duyệt, sao chép các thư mục ảnh theo bảng bên dưới và xác minh SHA-256. Dùng máy MySQL đích do người nhận quản lý, xác nhận tên `anh_nguyet` chưa tồn tại trước khi phục hồi. Dump đầy đủ có các lệnh phục hồi bảng, vì vậy chỉ dùng trên đích mới và tách riêng khỏi lệnh khởi tạo schema trống.
5. Chạy `ANH_NGUYET.bat Check` để kiểm tra Windows, dependency, kết nối MySQL, các cột cần thiết và checksum của migration có source. Ledger cài từ schema tổng hợp có thể trống. Migration 023 lịch sử ở database hiện tại chỉ có bản ghi ledger.

## Chuẩn bị dữ liệu demo trên máy nhận

Các bước dưới đây dành cho bản cài mới trên máy nhận. Khi bảo trì database `anh_nguyet` hiện có, giữ nguyên dữ liệu và dùng API đọc hoặc truy vấn chỉ đọc để kiểm tra.

1. Người quản trị máy nhận khởi tạo một Admin và hai Customer mới trong bảng `users`. Điền `full_name`, `email`, `password` và `role`; cột `password` cần hash bcrypt (cost 12 như backend), còn `is_active` và `must_change_password` dùng giá trị mặc định. Cấp quyền Employee cho một Customer qua **Quản lý nhân viên** sau khi đăng nhập Admin. Giữ Customer còn lại để thử mua hàng có tài khoản.
2. Trong Admin, tạo một khu vực vận chuyển đang hoạt động với mức phí đã duyệt, có thể thêm nhiều khu vực để so sánh. Mở `GET /api/checkout/config` và kiểm tra `payment_methods` có `cod` cùng ít nhất một khu vực có phí.
3. Tạo danh mục và sản phẩm có ít nhất hai phân loại với giá, tồn kho khác nhau, thêm một phân loại tồn bằng 0 để kiểm tra hết hàng. Nếu có ảnh đã được chủ sở hữu duyệt, tải lên qua quản trị sản phẩm. Với ảnh cũ được tham chiếu bằng tên tệp, chép đúng tên vào `frontend/images/products/`. Với URL `/uploads/products/…`, giữ tên và vị trí tương ứng dưới `server/uploads/products/`. ZIP kèm tài nguyên giao diện đã có trong source. Ảnh sản phẩm trên máy hiện tại cần được chủ sở hữu duyệt riêng trước khi chuyển giao.
4. Tạo một voucher còn hạn và một voucher hết hạn hoặc chọn voucher đã hết hạn trong bộ dữ liệu demo được duyệt. Kiểm tra các điều kiện sử dụng như giá trị đơn tối thiểu và giới hạn theo khách.

## Mở dự án

Chạy `ANH_NGUYET.bat` để mở trình duyệt ở `http://127.0.0.1:5000`. Ở cùng địa chỉ, mở `admin-login.html` cho Admin, `employee-login.html` cho nhân viên và `order-lookup.html` để tra cứu đơn khách. Bộ mở kiểm tra dependency và chỉ gọi `npm ci` nếu thiếu hoặc khác lockfile.

`ANH_NGUYET.bat Start` chạy Backend, `Status` xem trạng thái, `Restart` và `Stop` điều khiển tiến trình do bộ mở đã khởi chạy. Nếu cổng đang bận bởi Backend khởi chạy theo cách khác, dừng từ công cụ đã mở Backend đó. Nhật ký chẩn đoán cục bộ ở `server/.runtime/`. VS Code và Live Server là tùy chọn cho người phát triển.

## Kịch bản bảo vệ

| Bước | Kết quả cần đối chiếu |
| --- | --- |
| Chọn phân loại và thêm giỏ | Chọn hai phân loại cùng sản phẩm. Giỏ có hai dòng riêng, đúng giá và số lượng. Chọn phân loại tồn 0 để kiểm tra chặn mua. |
| Đặt COD có tài khoản và không đăng nhập | Dùng hai phiên riêng. So sánh phí theo khu vực, tổng tiền và mã đơn. Bấm đặt hai lần và đối chiếu duy nhất một đơn cùng một lần trừ tồn. |
| Tra cứu đơn | Customer xem đơn của mình trong tài khoản. Khách tra cứu bằng mã đơn và số điện thoại đã nhập. |
| Kiểm tra quyền | Employee và Admin có thể cập nhật theo cùng thứ tự trạng thái: xác nhận → chuẩn bị → giao → hoàn thành. Đối chiếu Employee truy cập đơn hàng và Admin truy cập Dashboard, cấu hình phí và quản lý nhân viên. |
| Tồn kho, voucher và thống kê | Đối chiếu tồn từng Variant sau khi đặt và thử voucher hết hạn. Khi hoàn thành đơn COD, xác nhận đã giao và thu đủ tiền. Dashboard Admin hiển thị giá trị đơn hoàn thành, phần COD trình diễn và COD thực thu có chứng từ. Hủy một đơn khác, kiểm tra hoàn đúng tồn Variant và giải phóng lượt voucher đang giữ. |
| Thời gian và đánh giá | Kiểm tra Ngày đặt, Hoàn thành và các mốc theo giờ Việt Nam. Đối chiếu quyền đánh giá theo sản phẩm của đơn hoàn thành đủ điều kiện. |
| Phiên và giao diện | Mở riêng từng phiên Admin, Nhân viên và Khách hàng. Đổi giao diện sáng/tối, thử chiều rộng desktop và mobile, rồi đối chiếu việc tải lại hoặc đăng xuất ở một tab. |

Thực hiện các bước ghi dữ liệu trên máy demo của người nhận.

## Bàn giao chức năng quên mật khẩu

- Dùng `login.html`, `employee-login.html` hoặc `admin-login.html` để mở luồng khôi phục và kiểm tra điều hướng về đúng trang đăng nhập. Dùng hộp thư mô phỏng hoặc tài khoản đã được chủ sở hữu cho phép.
- Bản cài cũ cần cột `users.session_version INT UNSIGNED NOT NULL DEFAULT 0`. Chạy [migration 024](database/migrations/024_password_recovery_session_version.sql) trong schema `anh_nguyet` nếu chưa có cột, đối chiếu ledger rồi khởi động lại Backend. Với tiến trình do bộ mở Windows quản lý, dùng `ANH_NGUYET.bat Restart`.
- OTP và quyền đặt lại dùng chung kho OTP trong bộ nhớ tiến trình, với khóa riêng theo mục đích. Cần một tiến trình Backend phục vụ cả ba bước. Khởi động lại sẽ hủy các mã và quyền đang chờ. Lần đặt lại thành công tăng phiên bản phiên và ghi bcrypt hash trong cùng thao tác InnoDB. JWT cũ thiếu phiên bản được xem là phiên bản 0. Trạng thái khóa, vai trò, email và yêu cầu đổi mật khẩu lần đầu vẫn áp dụng theo tài khoản.
- Đã áp dụng migration 024 trên `anh_nguyet` và xác nhận cột có giá trị mặc định 0. Ledger ghi thêm 024 và giữ mục 023 lịch sử. Kiểm thử lưu tài khoản và thư trong bộ nhớ, dùng API thật của ứng dụng để xác nhận mật khẩu mới, mật khẩu cũ và JWT cũ cho cả ba vai trò. Chạy lại bằng `npm.cmd --prefix server test`.
- Nghiệm thu ngày 09/12/2026 đạt 100/100 bài kiểm thử. Chrome kiểm tra luồng ba bước với API mô phỏng ở 1440×900 sáng, 390×844 tối và 320×700 sáng. Backend mới kết nối MySQL hiện tại, phục vụ trang khôi phục và xử lý yêu cầu với email không tồn tại. Ca gửi thư và đặt lại thành công dùng dữ liệu mô phỏng.

### Đối soát trên website chính

- Backend chính chạy tại `http://127.0.0.1:5000` từ thư mục dự án, do `ANH_NGUYET.bat Start` quản lý. Kiểm tra `GET /api/health` xác nhận database `anh_nguyet`. API yêu cầu OTP đã trả HTTP 200 trên cổng chính.
- SMTP thật đã qua bước xác thực. Website chính đã nhận yêu cầu gửi và gửi lại cho địa chỉ được chủ sở hữu cho phép. Kiểm tra hộp thư chỉ cần xác nhận thư và nội dung hiển thị, không chia sẻ mã. Kiểm thử đặt lại và thu hồi JWT vẫn dùng tài khoản trong bộ nhớ.
- Chrome kiểm tra trực tiếp ba cổng đăng nhập và trang khôi phục ở kích thước desktop, tablet và mobile. Kịch bản dùng API mô phỏng cho các màn hình lỗi và thành công, với Console và Network không ghi nhận lỗi ngoài kịch bản.

## Danh mục bàn giao

| Thành phần | Đường dẫn và cách chuyển |
| --- | --- |
| Source và hướng dẫn | `frontend/`, mã Backend và `server/package*.json`, `server/.env.example`, ba script Windows, `README.md`, `HANDOFF.md` và tài liệu từng thư mục. |
| Schema | `database/01_create_database.sql`, `02_create_tables.sql`, `schema_full.sql`, `10_verification.sql` và `migrations/`. Giữ nguyên byte của migration đã ghi checksum. |
| Dữ liệu hiện hành | Chọn một bản dump đã xác minh cùng tệp SHA-256. Chuyển riêng qua kênh riêng tư vì dump chứa dữ liệu tài khoản, địa chỉ, đơn hàng và hash mật khẩu. Nhật ký gốc của đợt 308 đơn đi cùng bộ dữ liệu nội bộ. |
| Ảnh | Giữ đúng đường dẫn và tên gốc trong `frontend/images/products/` và ảnh được tham chiếu dưới `server/uploads/products/`, `avatars/`, `reviews/`. Tài nguyên giao diện và thư viện cục bộ nằm trong `frontend/assets/` và `frontend/vendor/`. |

Loại khỏi gói source các tệp `.env` thật, `node_modules`, `npm-cache`, `server/.runtime`, log, tệp định danh môi trường của runner và các bản dump cũ, bao gồm `database/anh_nguyet.sql`. Giữ dữ liệu cá nhân, ảnh tài khoản và ảnh đánh giá trong bộ dữ liệu được cấp quyền. ZIP chính thức được tạo sau nghiệm thu và duyệt phạm vi chuyển dữ liệu.

### Mốc đối soát 08/12/2026

- Bộ dữ liệu hiện hành có 356 đơn hàng, 308 đơn thuộc đợt chuẩn hóa, 70 sản phẩm, 78 Variant và 24.197 đơn vị tồn. Hai bản dump trước và sau rà soát khớp sau khi bỏ dòng thời điểm xuất.
- Ảnh tham chiếu của các sản phẩm và Variant đang bán, avatar và ảnh đánh giá hiện có đầy đủ trên máy. Có 19 tên tệp ảnh cũ thiếu trong dữ liệu sản phẩm hoặc Variant đã ngừng bán. Giao diện dùng phần hiển thị thay thế khi ảnh cũ tải lỗi.
- Sau chuẩn hóa, 356 đơn trình diễn đã hoàn thành và ghi đã thanh toán. Nhật ký `anh_nguyet-cod-audit-20261208060741848.json` ghi đợt 308 đơn, còn `anh_nguyet-legacy-paid-audit-20261208065446909.json` ghi đợt 48 đơn cũ. Bản dữ liệu hiện hành để bàn giao nội bộ là `database/backups/anh_nguyet-after-legacy-paid-20261208065521902.sql` cùng tệp `.sha256`. Giữ tệp `server/legacy-demo-orders.json` đi cùng source để Dashboard nhận diện đúng 48 đơn này. Bộ dữ liệu chứa thông tin riêng tư và lịch sử database.
