// Thành phần dùng chung để dựng thẻ sản phẩm và xử lý ảnh dự phòng.
import { getProductImageUrl } from "../services/api.js";

// Mã hóa ký tự HTML để nội dung sản phẩm không chèn markup ngoài ý muốn.
export function escapeHTML(value = "") {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
}

// Hiển thị giá theo quy ước tiền tệ Việt Nam.
export function formatPrice(value) {
  return `${Number(value || 0).toLocaleString("vi-VN")}đ`;
}

// Dựng thẻ sản phẩm dùng chung cho danh sách và sản phẩm liên quan.
export function createProductCard(product, index = 0) {
  const id = String(product._id ?? product.id ?? "");
  const image = getProductImageUrl(product.image);
  const productDetail = [product.category, product.description]
    .filter(Boolean)
    .join(" · ");
  const categorySymbol =
    product.category === "Đồ uống"
      ? "♧"
      : product.category === "Mỹ phẩm"
        ? "✿"
        : "❋";
  const variantCount = Number(product.variant_count);
  const hasVariantData = Number.isSafeInteger(variantCount);
  const available = hasVariantData
    ? Number(product.available_variant_count) > 0
    : Number(product.stock) > 0;
  const selectVariant = hasVariantData && variantCount > 1;
  const displayPrice = hasVariantData
    ? Number(product.starting_price ?? product.price)
    : Number(product.price);
  const pricePrefix = hasVariantData && variantCount > 0 ? "Từ " : "";
  const reviewCount = Number(product.review_count) || 0;
  const average = Number(product.average_rating) || 0;
  const ratingMarkup = reviewCount
    ? `<span class="product-rating-score" aria-label="${average.toFixed(1)} trên 5 sao">★ ${average.toFixed(1)}</span><small>${reviewCount} đánh giá</small>`
    : `<span class="product-rating-empty">Chưa có đánh giá</span>`;
  return `<article class="product-card" role="link" tabindex="0" data-product="${escapeHTML(id)}" aria-label="Xem chi tiết ${escapeHTML(product.name)}"><div class="product-image-wrapper product-image-wrapper-${index % 5}">${image ? `<img class="product-image" src="${escapeHTML(image)}" alt="${escapeHTML(product.name)}" loading="lazy" data-product-image>` : ""}<span class="product-placeholder" aria-hidden="true" ${image ? "hidden" : ""}>${categorySymbol}</span><span class="product-brand">ÁNH NGUYỆT</span></div><div class="product-info"><h3>${escapeHTML(product.name || "Sản phẩm")}</h3><p class="product-detail">${escapeHTML(productDetail)}</p><strong class="product-price">${pricePrefix}${formatPrice(displayPrice)}</strong><div class="product-rating">${ratingMarkup}</div><button class="add-button" type="button" data-add-cart="${escapeHTML(id)}" ${available ? "" : "disabled"}><span aria-hidden="true">🛒</span>${!available ? "Tạm hết hàng" : selectVariant ? "Chọn phiên bản" : "Thêm vào giỏ hàng"}</button></div></article>`;
}

// Ẩn ảnh lỗi và hiện biểu tượng dự phòng tương ứng.
export function bindImageFallback(root) {
  root.querySelectorAll("[data-product-image]").forEach((image) =>
    image.addEventListener(
      "error",
      () => {
        image.hidden = true;
        const placeholder = image.parentElement.querySelector(
          ".product-placeholder",
        );
        if (placeholder) placeholder.hidden = false;
      },
      { once: true },
    ),
  );
}
