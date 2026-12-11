// Phát hiện cột hỗ trợ địa chỉ, vận chuyển và đánh giá theo schema đang dùng.
function hasColumns(actualColumns, requiredColumns) {
  return requiredColumns.every((column) => actualColumns.has(column));
}

// Kiểm tra khả năng đọc và lưu các trường địa chỉ theo phiên bản schema.
function hasAddressMetadataColumns(actualColumns, localized = false) {
  return hasColumns(
    actualColumns,
    localized
      ? ["tinh_thanh_pho", "phuong_xa", "ghi_chu_giao_hang", "vi_do", "kinh_do"]
      : ["province_name", "ward_name", "delivery_note", "latitude", "longitude"],
  );
}

// Kiểm tra khả năng đọc và lưu các trường địa chỉ theo phiên bản schema.
function hasOrderShippingSnapshotColumns(actualColumns, localized = false) {
  return hasColumns(
    actualColumns,
    localized
      ? ["tinh_thanh_pho_giao_hang", "phuong_xa_giao_hang", "vi_do_giao_hang", "kinh_do_giao_hang", "ghi_chu_giao_hang"]
      : ["shipping_province_name", "shipping_ward_name", "shipping_latitude", "shipping_longitude", "delivery_note"],
  );
}

// Xác định riêng khả năng đánh giá tài khoản, liên kết đơn và nhãn đánh giá mẫu.
function getReviewSchemaCapabilities(actualColumns, localized = false) {
  return {
    accountReviews: hasColumns(
      actualColumns,
      localized ? ["ma_nguoi_dung", "dang_hien_thi"] : ["customer_id", "is_visible"],
    ),
    orderLink: actualColumns.has(localized ? "ma_don_hang" : "order_id"),
    sampleLabel: actualColumns.has(localized ? "la_danh_gia_mau" : "is_sample"),
  };
}

module.exports = {
  getReviewSchemaCapabilities,
  hasAddressMetadataColumns,
  hasOrderShippingSnapshotColumns,
};
// Xác định các tính năng được hỗ trợ theo cột thực tế của schema MySQL.
