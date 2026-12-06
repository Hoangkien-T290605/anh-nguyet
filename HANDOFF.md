# Hướng dẫn bàn giao Ánh Nguyệt trên Windows

## Cài đặt trên máy nhận

1. Cài Node.js LTS (tối thiểu Node 20) và npm trong PATH, MySQL Server 8.4, VS Code và extension Live Server của Ritwick Dey (`ritwickdey.LiveServer`).
2. Giải nén ZIP, mở PowerShell ở thư mục có `README.md`, chạy:

   ```powershell
   npm.cmd --prefix server ci
   Copy-Item server/.env.example server/.env
   ```

3. Điền `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` và `JWT_SECRET` trong `server/.env`. Task cố định `DB_NAME=anh_nguyet` và `PORT=5000`. Giữ `.env` trên máy nhận. Cấu hình SMTP nếu demo tính năng email/OTP. Luồng gửi email mời còn cần `FRONTEND_BASE_URL` hợp lệ theo [hướng dẫn backend](server/README.md).
4. Tạo cơ sở dữ liệu trống và chạy DDL theo [hướng dẫn MySQL](database/README.md). Dùng tài khoản MySQL của ứng dụng có quyền đọc/ghi nghiệp vụ trên `anh_nguyet`. Dùng tài khoản quản trị MySQL riêng để chuẩn bị DDL.

## Chuẩn bị dữ liệu demo trên máy nhận

Schema cài mới tạo các bảng trống. Dùng thông tin giả lập cho tài khoản và đơn hàng. Chuẩn bị dữ liệu theo thứ tự sau.

1. Người quản trị máy nhận khởi tạo một Admin và hai Customer mới trong bảng `users`. Điền `full_name`, `email`, `password` và `role`; cột `password` cần hash bcrypt (cost 12 như backend), còn `is_active` và `must_change_password` dùng giá trị mặc định. Cấp quyền Employee cho một Customer qua **Quản lý nhân viên** sau khi đăng nhập Admin. Giữ Customer còn lại để thử mua hàng có tài khoản.
2. Trong Admin, tạo một khu vực vận chuyển đang hoạt động với mức phí đã duyệt, có thể thêm nhiều khu vực để so sánh. Mở `GET /api/checkout/config` và kiểm tra `payment_methods` có `cod` cùng ít nhất một khu vực có phí.
3. Tạo danh mục và sản phẩm có ít nhất hai phân loại với giá, tồn kho khác nhau, thêm một phân loại tồn bằng 0 để kiểm tra hết hàng. Nếu có ảnh đã được chủ sở hữu duyệt, tải lên qua quản trị sản phẩm. Với ảnh cũ được tham chiếu bằng tên tệp, chép đúng tên vào `frontend/images/products/`. Với URL `/uploads/products/…`, giữ tên và vị trí tương ứng dưới `server/uploads/products/`. ZIP kèm tài nguyên giao diện đã có trong source. Ảnh sản phẩm trên máy hiện tại cần được chủ sở hữu duyệt riêng trước khi chuyển giao.
4. Tạo một voucher còn hạn và một voucher hết hạn hoặc chọn voucher đã hết hạn trong bộ dữ liệu demo được duyệt. Kiểm tra các điều kiện sử dụng như giá trị đơn tối thiểu và giới hạn theo khách.

## Mở dự án

Mở **thư mục gốc** bằng VS Code, chấp thuận Workspace Trust và Automatic Tasks nếu được hỏi. Task chạy `npm.cmd run dev` trong `server`. Chờ `BACKEND_READY database=anh_nguyet port=5000 products=...`; task kiểm tra health và danh sách sản phẩm. Nếu cổng 5000 đang bận, task chỉ dùng lại backend khi xác minh đúng dịch vụ và database. Task khởi động chỉ kiểm tra cấu trúc và tình trạng sẵn sàng.

Mở `frontend/index.html` trong editor rồi bấm **Go Live** của Live Server. Trang khách mặc định ở `http://127.0.0.1:5500/index.html`. Nếu cổng 5500 bận, dùng cổng Live Server thông báo. Mở `admin-login.html` cho Admin, `employee-login.html` cho Employee và `order-lookup.html` để tra cứu đơn khách.

## Kịch bản bảo vệ

| Bước | Kết quả cần đối chiếu |
| --- | --- |
| Chọn phân loại và thêm giỏ | Chọn hai phân loại cùng sản phẩm. Giỏ có hai dòng riêng, đúng giá và số lượng. Chọn phân loại tồn 0 để kiểm tra chặn mua. |
| Đặt COD có tài khoản và không đăng nhập | Dùng hai phiên riêng. So sánh phí theo khu vực, tổng tiền và mã đơn. Bấm đặt hai lần và đối chiếu duy nhất một đơn cùng một lần trừ tồn. |
| Tra cứu đơn | Customer xem đơn của mình trong tài khoản. Khách tra cứu bằng mã đơn và số điện thoại đã nhập. |
| Kiểm tra quyền | Employee và Admin có thể cập nhật theo cùng thứ tự trạng thái: xác nhận → chuẩn bị → giao → hoàn thành. Đối chiếu Employee truy cập đơn hàng và Admin truy cập Dashboard, cấu hình phí và quản lý nhân viên. |
| Tồn kho, voucher và doanh thu | Đối chiếu tồn từng Variant sau khi đặt. Thử voucher hết hạn. Hoàn tất một đơn và đối chiếu dashboard Admin. Hủy một đơn khác, kiểm tra hoàn đúng tồn Variant và giải phóng lượt voucher đang giữ. |

Thực hiện các bước ghi dữ liệu trên máy demo của người nhận. Gói nộp chứa source, DDL và migration lịch sử. Giữ `.env`, dump/backup, tệp định danh máy chủ của runner, avatar, ảnh đánh giá và ảnh upload chưa được duyệt trong kho lưu riêng. Tệp định danh runner cần lấy từ người quản trị khi có công việc nâng cấp môi trường đang vận hành.
