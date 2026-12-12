# Ánh Nguyệt

Ánh Nguyệt là đồ án website thương mại điện tử cho cửa hàng thực phẩm. Dự án phục vụ từ lúc khách chọn sản phẩm và phân loại, đặt hàng COD, đến khi nhân viên xử lý đơn và quản trị viên theo dõi cửa hàng.

## Mục lục

- [Báo cáo đồ án](#báo-cáo-đồ-án)
- [Chức năng theo vai trò](#chức-năng-theo-vai-trò)
- [Công nghệ và cấu trúc](#công-nghệ-và-cấu-trúc)
- [Yêu cầu môi trường](#yêu-cầu-môi-trường)
- [Cài đặt và cấu hình](#cài-đặt-và-cấu-hình)
- [Sử dụng và dừng website](#sử-dụng-và-dừng-website)
- [Kiểm thử](#kiểm-thử)
- [Lỗi thường gặp](#lỗi-thường-gặp)
- [Tác giả](#tác-giả)

## Báo cáo đồ án

[Xem báo cáo Đồ án 2 – Website Ánh Nguyệt (PDF)](docs/BaoCao_DoAn2_AnhNguyet.pdf)

## Chức năng theo vai trò

| Vai trò | Chức năng |
| --- | --- |
| Khách vãng lai | Xem, tìm và lọc sản phẩm, chọn phân loại, thêm vào giỏ, đặt hàng COD, nhận và sao chép mã đơn. Tra cứu đơn công khai bằng mã đơn và số điện thoại nhận hàng. |
| Khách hàng | Thêm chức năng đăng ký, đăng nhập, quản lý hồ sơ và địa chỉ, đồng bộ giỏ theo tài khoản, xem Đơn mua và đánh giá sản phẩm thuộc đơn đủ điều kiện. Có thể đổi hoặc đặt lại mật khẩu qua OTP email. |
| Nhân viên | Xem tổng quan vận hành, kiểm tra và xử lý đơn theo trạng thái, tra cứu khách hàng và voucher, quản lý tồn kho, kiểm duyệt đánh giá. |
| Quản trị viên | Quản lý sản phẩm, phân loại, ảnh, danh mục, tồn kho, đơn hàng, đánh giá, voucher và phí vận chuyển. Xem Dashboard, tra cứu khách hàng, quản lý tài khoản nhân viên và xuất báo cáo sản phẩm ra Excel. |

## Công nghệ và cấu trúc

Frontend dùng HTML, CSS và JavaScript ES Modules. Backend dùng Node.js, Express, MySQL 8.4 và mysql2. JWT và bcryptjs phục vụ xác thực, Multer xử lý tệp, Nodemailer gửi email và ExcelJS tạo tệp Excel. Bộ kiểm thử dùng `node:test`.

| Đường dẫn | Nội dung |
| --- | --- |
| `frontend/` | Trang cửa hàng, cổng nhân viên, cổng quản trị, thành phần JavaScript và tài nguyên giao diện. |
| `server/` | API, quy tắc nghiệp vụ, mẫu cấu hình `.env.example`, dependency và kiểm thử trong `test/`. |
| `database/` | Schema MySQL, migration và truy vấn xác minh. |
| `ANH_NGUYET.bat` | Điểm mở website và quản lý Backend trên Windows. |
| `HANDOFF.md` | Kiến trúc, API, vận hành và hướng dẫn phát triển tiếp. |

## Yêu cầu môi trường

- Node.js **20 trở lên** kèm npm, MySQL Server **8.4** và trình duyệt hỗ trợ ES Modules.
- Bộ mở tự động dùng Windows PowerShell. Với cách thủ công, cần MySQL client hoặc MySQL Workbench để nạp schema.
- SMTP chỉ cần khi dùng gửi lời mời nhân viên hoặc các luồng OTP email.

## Cài đặt và cấu hình

### Cài đặt tự động trên Windows

1. Khởi động MySQL và chạy `ANH_NGUYET.bat` từ thư mục dự án. Lần đầu bộ mở tạo `server/.env` và khóa JWT ngẫu nhiên rồi dừng để bạn điền cấu hình.
2. Cập nhật thông tin kết nối trong `server/.env`. Nếu cài mới và schema `anh_nguyet` chưa tồn tại, chạy `ANH_NGUYET.bat InitializeDatabase` bằng tài khoản MySQL có quyền tạo schema. Với database đang dùng, trỏ tới schema hiện có. Với bản sao lưu được cấp, dùng quy trình phục hồi trong tài liệu bàn giao.
3. Chạy lại `ANH_NGUYET.bat` để cài dependency còn thiếu, kiểm tra schema và mở website. Sau khi setup, có thể chạy `ANH_NGUYET.bat Check` để kiểm tra mà không khởi động Backend.

Nếu CMD báo các dòng lệnh bị cắt khi đọc tệp `.bat`, gọi script PowerShell tương ứng trực tiếp từ thư mục gốc.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\QUAN_LY_BACKEND.ps1 -Action Open
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\THIET_LAP_ANH_NGUYET.ps1 -CheckOnly
```

Với cài mới, thay `-CheckOnly` bằng `-InitializeDatabase` để tạo schema. Với thao tác vận hành, thay `Open` bằng `Start`, `Status`, `Restart` hoặc `Stop`.

### Cài đặt thủ công

Từ thư mục gốc trong PowerShell, sao chép mẫu nếu máy chưa có `server/.env`. Dùng giá trị ngẫu nhiên từ lệnh thứ hai cho `JWT_SECRET`.

```powershell
Copy-Item server/.env.example server/.env
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64'))"
npm.cmd --prefix server ci
```

Với máy cài mới, mở `database/schema_full.sql` trong MySQL Workbench và chạy trên máy MySQL đích chưa có schema `anh_nguyet`. Có thể dùng MySQL CLI từ thư mục gốc với `mysql --default-character-set=utf8mb4 -u TEN_TAI_KHOAN -p` rồi chạy `SOURCE database/schema_full.sql;` và `SOURCE database/10_verification.sql;` trong cửa sổ MySQL. Thay `TEN_TAI_KHOAN` bằng tài khoản được cấp. Sau khi tạo schema, ứng dụng nên kết nối bằng tài khoản MySQL dành riêng cho Backend.

Sau khi điền cấu hình, chạy Backend và phục vụ Frontend cùng origin trên cổng 5000.

```powershell
Set-Location server
$env:ANH_NGUYET_LOCAL_WEBSITE = '1'
npm.cmd start
```

Mở http://127.0.0.1:5000. Dừng tiến trình thủ công bằng `Ctrl+C` trong cửa sổ đã chạy lệnh.

### Biến môi trường

| Biến trong `server/.env` | Cách dùng |
| --- | --- |
| `PORT` | Cổng Backend, mặc định `5000`. Bộ mở Windows dùng cổng này. |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Địa chỉ, cổng và thông tin kết nối MySQL. Schema mặc định là `anh_nguyet`. |
| `JWT_SECRET` | Khóa ký JWT, tạo riêng cho mỗi môi trường và giữ ngoài Git. |
| `FRONTEND_BASE_URL` | Origin dùng khi tạo liên kết gửi qua thư. Khi chạy cùng Backend trên máy cá nhân, đặt `http://127.0.0.1:5000`. |
| `CORS_ALLOWED_ORIGINS`, `TRUSTED_PROXY_ADDRESSES` | Để trống khi chạy cùng origin cục bộ và kết nối trực tiếp. Khi tách Frontend hoặc dùng reverse proxy, chỉ khai báo origin và địa chỉ proxy được phép. |
| `SMTP_*` hoặc `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Cấu hình gửi thư. Dùng thông tin của môi trường triển khai và giữ riêng với source. |

## Sử dụng và dừng website

Cửa hàng nằm tại [trang chủ](http://127.0.0.1:5000/). Nhân viên vào [cổng nhân viên](http://127.0.0.1:5000/employee-login.html), quản trị viên vào [cổng quản trị](http://127.0.0.1:5000/admin-login.html).

- **Mua hàng:** Chọn sản phẩm và phân loại, thêm vào giỏ, điền hoặc chọn địa chỉ, chọn khu vực vận chuyển rồi xác nhận COD. Schema mới chỉ tạo cấu trúc. Quản trị viên cần có tài khoản, sản phẩm đang bán còn tồn và khu vực vận chuyển đang hoạt động để thử checkout. [Chuẩn bị bản cài mới](HANDOFF.md#quy-trình-nghiệp-vụ).
- **Tra cứu đơn:** Mở **Tra cứu đơn hàng** từ Header, menu mobile, Footer hoặc trang đặt hàng thành công. Nhập mã đơn và số điện thoại nhận hàng đã dùng khi đặt. Khách đã đăng nhập có thể mở **Đơn mua** từ menu tài khoản.
- **Địa chỉ giao hàng:** Nhập địa chỉ đầy đủ và ghi chú nếu cần. Khách vãng lai và khách có tài khoản có thể chọn ghim tím trên bản đồ Leaflet bằng cách nhấn bản đồ, kéo ghim, dùng GPS hoặc tìm địa điểm. Địa chỉ của ghim hiện trong ô **Tìm địa điểm...**. Ô **Địa chỉ chi tiết** giữ nội dung đã nhập. Vị trí là tùy chọn và phí giao hàng dựa trên khu vực vận chuyển đã chọn.
- **Xuất Excel:** Trong **Quản lý sản phẩm**, chọn **Xuất Excel**. Có thể xuất tất cả, theo bộ lọc hoặc theo trạng thái kinh doanh. Mặc định tệp gồm bốn sheet **Tổng quan**, **Sản phẩm**, **Phân loại sản phẩm**, **Danh mục**.
- **Quên mật khẩu:** Chọn **Quên mật khẩu?** ở cổng đăng nhập tương ứng, xác nhận OTP gửi qua email và đặt mật khẩu mới.

Với Backend do bộ mở Windows quản lý, dùng `ANH_NGUYET.bat Status` để kiểm tra, `ANH_NGUYET.bat Stop` để dừng và `ANH_NGUYET.bat Restart` sau khi đổi cấu hình. `ANH_NGUYET.bat Start` chỉ khởi động Backend.

## Kiểm thử

Chạy từ thư mục gốc sau khi cài dependency.

```powershell
npm.cmd --prefix server test
git diff --check
```

Kiểm tra website đang chạy qua [API sức khỏe](http://127.0.0.1:5000/api/health). Dùng database thử nghiệm riêng cho các bước có ghi đơn hàng, tồn kho hoặc tài khoản.

## Lỗi thường gặp

| Hiện tượng | Cách kiểm tra |
| --- | --- |
| MySQL không kết nối hoặc báo sai quyền | Kiểm tra dịch vụ MySQL, các biến `DB_*` và quyền trên schema. Chạy `ANH_NGUYET.bat Check`. |
| Cổng 5000 đang bận hoặc trình duyệt báo 404 ở trang chủ | Dừng Backend cũ từ công cụ đã khởi chạy. Nếu chạy thủ công, đặt `ANH_NGUYET_LOCAL_WEBSITE=1` trước khi khởi động. |
| Trang mở được nhưng API lỗi CORS | Ưu tiên chạy cùng origin. Nếu dùng Live Server, đối chiếu `frontend/config.js`, cổng API và `CORS_ALLOWED_ORIGINS`. |
| Không thể đặt COD | Kiểm tra tồn kho của phân loại và ít nhất một khu vực vận chuyển đang hoạt động, có phí hợp lệ. |
| Không nhận OTP hoặc đường dẫn lời mời mở sai môi trường | Kiểm tra cấu hình SMTP, hộp thư rác, `FRONTEND_BASE_URL` và nhật ký Backend. |
| Báo thiếu cột hoặc sai checksum migration | Đối chiếu schema và ledger theo [quy trình migration](HANDOFF.md#migration-ảnh-và-dữ-liệu). Nhật ký của bộ mở nằm trong `server/.runtime/`. |

## Tác giả

**Hoàng Kiên** · [GitHub dự án](https://github.com/Hoangkien-T290605/anh-nguyet).
