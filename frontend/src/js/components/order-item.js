// Dựng dòng sản phẩm dùng chung cho chi tiết đơn mua và tra cứu công khai.
import { getProductImageUrl } from "../services/api.js";
import { escapeHTML } from "./product-card.js";
import { formatVnd } from "../services/money.js";

// Thông tin biến thể lấy từ ảnh chụp của đơn hàng tại thời điểm đặt.
export function renderOrderItem(item, accountActions = "") {
  const image = getProductImageUrl(item.product_image);
  const name = item.product_name || "Sản phẩm";
  const details = [
    item.variant_name_snapshot && !item.variant_options?.length ? item.variant_name_snapshot : "",
    item.variant_sku ? `SKU: ${item.variant_sku}` : "",
    Array.isArray(item.variant_options)
      ? item.variant_options.map((option) => `${option.name}: ${option.value}`).join(" · ")
      : "",
  ].filter(Boolean).join(" · ");
  return `<div class="account-order-product">
    <div class="account-order-product-image">${image ? `<img src="${escapeHTML(image)}" alt="${escapeHTML(name)}" loading="lazy" decoding="async" data-order-image />` : "<span>❋</span>"}</div>
    <div class="account-order-product-content"><strong>${escapeHTML(name)}</strong>${details ? `<small>${escapeHTML(details)}</small>` : ""}<span>${Number(item.quantity) || 0} × ${escapeHTML(formatVnd(item.unit_price))}</span>${accountActions}</div>
    <strong class="account-order-product-tong">${escapeHTML(formatVnd(item.line_total))}</strong>
  </div>`;
}
