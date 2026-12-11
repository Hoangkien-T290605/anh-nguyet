// Chuẩn hóa dữ liệu địa chỉ giao hàng và hỗ trợ cập nhật từng phần.
function resolveAddressMetadata(body = {}, existing = {}) {
  // Duyệt các tên trường được chấp nhận và giữ giá trị cũ khi thiếu dữ liệu mới.
  const readText = (keys, previous) => {
    for (const key of keys) {
      if (typeof body[key] === "string") {
        return body[key].trim() || null;
      }
    }
    return keys.some((key) => body[key] !== undefined) ? null : previous ?? null;
  };

  return {
    province_name: readText(["province", "province_name"], existing.province_name),
    ward_name: readText(["ward", "ward_name"], existing.ward_name),
    delivery_note: readText(["delivery_note"], existing.delivery_note),
  };
}

module.exports = { resolveAddressMetadata };
// Chuẩn hóa thông tin địa chỉ mở rộng và giữ dữ liệu khi sửa địa chỉ cũ.
