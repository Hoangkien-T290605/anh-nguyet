# Ánh Nguyệt

Website thương mại điện tử dùng HTML/CSS/JavaScript ES Modules, Node.js + Express và MySQL 8.4. Bản nộp hỗ trợ demo mua hàng COD theo phân loại sản phẩm.

## Chạy trên Windows

1. Cài Node.js LTS (tối thiểu Node 20), MySQL 8.4, VS Code và Live Server của Ritwick Dey (`ritwickdey.LiveServer`).
2. Từ thư mục gốc chạy `npm.cmd --prefix server ci`. Frontend dùng các tệp tĩnh đã có sẵn.
3. Sao chép `server/.env.example` thành `server/.env`, điền kết nối MySQL và JWT secret riêng. Xem [hướng dẫn bàn giao](HANDOFF.md) để cấu hình môi trường demo.
4. Tạo schema mới trên máy nhận theo [hướng dẫn MySQL](database/README.md), sau đó chuẩn bị tài khoản, sản phẩm, phí giao hàng và ảnh sản phẩm đã duyệt theo [hướng dẫn bàn giao](HANDOFF.md).
5. Mở thư mục gốc bằng VS Code và chấp thuận Workspace Trust, Automatic Tasks nếu được hỏi. Chờ Terminal báo `BACKEND_READY database=anh_nguyet port=5000 products=...`.
6. Mở `frontend/index.html` trong editor rồi bấm **Go Live** của Live Server. Cửa hàng mặc định ở `http://127.0.0.1:5500/index.html`.

Task tự chạy Backend trên cổng 5000. Live Server phục vụ thư mục `frontend` trên cổng 5500. Nếu Live Server chọn cổng khác, dùng địa chỉ nó thông báo. Trang quản trị và nhân viên lần lượt ở `admin-login.html` và `employee-login.html` trên cùng origin.

Chạy kiểm thử có sẵn từ thư mục gốc bằng `npm.cmd --prefix server test`.
