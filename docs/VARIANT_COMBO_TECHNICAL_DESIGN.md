# Thiết kế hệ thống Variant sản phẩm

**Trạng thái:** source Variant đã chuẩn bị; migrations 015-018 chưa áp dụng.
**Phạm vi:** sản phẩm, thuộc tính động, Variant, giỏ hàng, đơn hàng và tồn kho theo Variant.
**Ngoại trừ:** không còn Fixed/Custom Combo, revision Combo, cart/order/inventory dành cho Combo hoặc upload ảnh Combo.

## Định hướng

- Mỗi sản phẩm có ít nhất một Variant mặc định.
- Product không có lựa chọn vẫn dùng Variant rỗng/hash legacy.
- Nhóm thuộc tính được quản lý động trong trang Quản lý sản phẩm.
- Thuộc tính phân biệt giữa thuộc tính tạo Variant và thuộc tính mô tả/lọc.
- Variant lưu SKU, giá, tồn kho, trạng thái và mapping thuộc tính.
- Giỏ hàng xác định Variant bằng `variant_id`; hai tổ hợp khác nhau là hai dòng riêng.
- Checkout đọc lại giá/tồn theo Variant và yêu cầu xác nhận nếu giá snapshot thay đổi.
- Order lưu SKU và lựa chọn Variant; legacy order dòng product vẫn tương thích.
- Hủy đơn hoàn tồn theo Variant.

## Migration 015-018

### 015 — Variant base
- Tạo `product_option_groups`, `product_option_values`, `product_variants`, `product_variant_option_values`.
- Chỉ chạy sau ledger 014 và backup/preflight được xác nhận.
- Không backfill dữ liệu.

### 016 — Backfill Variant legacy
- Chạy sau 015.
- Với mỗi product chưa có Variant, tạo một Variant mặc định `LEGACY-<product_id>`.
- Copy `products.price` và `products.stock`, hash tổ hợp rỗng.
- Chạy pre/post validator trước và sau migration.
- Không sửa dữ liệu product lịch sử.

### 017 — Thuộc tính động
- Chạy sau 015 và 016 đã reconcile.
- Tạo `product_attribute_definitions`, `product_attribute_options`, `category_attribute_definitions`, `product_attribute_values`.
- Thêm cờ `is_variant_option` để phân biệt thuộc tính tạo Variant và thuộc tính mô tả/lọc.
- Không tạo bảng Combo.

### 018 — Cart, order và inventory theo Variant
- Chạy sau 017 và khi backend cutover được phê duyệt.
- Tạo `cart_items` chỉ với `item_type='variant'`.
- Bổ sung `variant_id` và snapshot Variant vào `order_items`.
- Bổ sung `variant_id`, `order_item_id`, `idempotency_key` vào inventory movements.
- Không tạo `cart_item_components`, combo cart, combo order hoặc combo inventory.
- Giữ các cột legacy; không drop dữ liệu lịch sử.

## Điều kiện triển khai

1. Backup database consistent và thư mục `server/uploads/`.
2. Freeze inventory trong quá trình backfill.
3. Xác minh checksum migration, DB identity, ledger, row counts và foreign keys.
4. Chạy 015, validator/reconciliation 016, 017, rồi 018 theo đúng thứ tự.
5. Dừng cutover nếu bất kỳ variant legacy nào thiếu, trùng, sai giá/tồn hoặc sai mapping.
6. Không sửa migration đã áp dụng; không truy cập database thật và không chạy migration từ source hiện tại.
