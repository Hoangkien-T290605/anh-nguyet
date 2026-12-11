# Ánh Nguyệt

Website thương mại điện tử Ánh Nguyệt dùng HTML/CSS/JavaScript ES Modules, Node.js + Express và MySQL 8.4. Cửa hàng và hai cổng quản lý dùng chung hệ thống đơn hàng COD theo phân loại sản phẩm.

## Xuất Excel sản phẩm

Đăng nhập bằng tài khoản quản trị viên. Mở **Quản lý sản phẩm → Xuất Excel**, chọn phạm vi và ít nhất một sheet, rồi nhấn **Xuất Excel**. Mặc định báo cáo lấy tất cả sản phẩm và gồm Tổng quan, Sản phẩm, Phân loại sản phẩm, Danh mục. Phạm vi theo bộ lọc dùng từ khóa, danh mục và trạng thái hiện tại trên toàn bộ kết quả. Tên file có ngày xuất theo giờ Việt Nam.

API `GET /api/admin/products/export` dùng phiên quản trị hiện có và trả về file `.xlsx` từ MySQL. [Chi tiết API và cấu trúc báo cáo](HANDOFF.md#xuất-excel-sản-phẩm).

## Chạy trên Windows

1. Cài Node.js kèm npm (tối thiểu Node 20) và khởi động MySQL Server 8.4.
2. Mở `ANH_NGUYET.bat` lần đầu để tạo `server/.env` và khóa JWT riêng. Điền `DB_HOST`, `DB_PORT`, `DB_USER` và `DB_PASSWORD`. Nếu đã có cấu hình, bộ cài dùng tệp đó.
3. Trên máy nhận, chọn khởi tạo schema trống bằng `ANH_NGUYET.bat InitializeDatabase` hoặc phục hồi bản sao lưu được cấp theo tài liệu bàn giao. Hai cách phục vụ hai mục đích khác nhau. [Cài đặt và bàn giao](HANDOFF.md).
4. Mở `ANH_NGUYET.bat` để chuẩn bị dependency từ lockfile nếu cần và mở cửa hàng tại `http://127.0.0.1:5000`. Các trang `admin-login.html` và `employee-login.html` nằm ở cùng địa chỉ.

`ANH_NGUYET.bat Check` kiểm tra kết nối, schema, ledger và dependency. Dùng các lệnh `Start`, `Status`, `Restart` và `Stop` để quản lý Backend. Website chạy trực tiếp từ thư mục `frontend` trên địa chỉ loopback. Có thể dùng task VS Code và Live Server trên cổng 5500 khi phát triển.

Chạy kiểm thử có sẵn từ thư mục gốc bằng `npm.cmd --prefix server test`.

Với database `anh_nguyet` đang vận hành, dùng kết nối hiện tại và kiểm tra `/api/health`. Bước tạo schema chỉ dùng cho cài đặt mới. Xem cách đọc lịch đơn hàng, số liệu COD và quy trình đối soát trong [hướng dẫn database](database/README.md).

## Khôi phục mật khẩu

Tại trang đăng nhập Khách hàng, Nhân viên hoặc Admin, chọn **Quên mật khẩu?**, nhập email, xác nhận OTP rồi nhập mật khẩu mới hai lần. Sau khi thành công, trang chuyển về đúng cổng đăng nhập. Các phiên cũ của tài khoản sẽ hết hiệu lực.

Backend dùng cấu hình thư sẵn có trong `server/.env` (`SMTP_*` hoặc `GMAIL_USER` và `GMAIL_APP_PASSWORD`). OTP có 6 chữ số, hết hạn sau 5 phút và bị chặn sau 5 lần nhập sai. Có thể gửi lại sau 60 giây, tối đa 3 lượt cấp mã cho mỗi email trong 15 phút. Quyền đặt lại có hiệu lực 5 phút và dùng một lần. Mật khẩu mới cần ít nhất 8 ký tự, tối đa 72 byte UTF-8.

Với database hiện có, áp dụng migration `024_password_recovery_session_version.sql` nếu `users.session_version` chưa có, sau đó khởi động lại Backend. DDL cài mới đã có cột. Xem cách kiểm tra và giới hạn triển khai trong [hướng dẫn bàn giao](HANDOFF.md).

`ANH_NGUYET.bat Check` kiểm tra cột này và đối chiếu checksum của migration 024 khi đã có trong ledger. Email OTP dùng cùng cấu hình gửi thư hiện tại, có bản HTML nhận diện Ánh Nguyệt và bản văn bản.
