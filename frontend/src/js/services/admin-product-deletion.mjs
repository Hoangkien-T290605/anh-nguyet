// Cập nhật danh sách quản trị theo kết quả xóa hoặc ngừng kinh doanh từ Backend.
export async function deleteAdminProduct(productId, products, sendDelete) {
  const result = await sendDelete(productId);
  if (result?.success !== true ||
      (result?.data?.deleted !== true && result?.data?.preserved !== true)) {
    throw new Error(result?.message || "Không thể xác nhận sản phẩm đã bị xóa khỏi database.");
  }
  // Sản phẩm còn lịch sử vẫn được giữ lại và chỉ chuyển sang trạng thái ngừng bán.
  if (result?.data?.preserved === true) {
    return {
      products: products.map((product) =>
        String(product.id ?? product._id ?? "") === String(productId)
          ? { ...product, active: 0 }
          : product,
      ),
      message: result.message || "Đã ngừng kinh doanh sản phẩm và bảo toàn dữ liệu lịch sử.",
    };
  }
  return {
    products: products.filter(
      (product) => String(product.id ?? product._id ?? "") !== String(productId),
    ),
    message: result.message || "Đã xử lý sản phẩm.",
  };
}
