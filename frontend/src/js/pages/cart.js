// Trang giỏ hàng đọc dữ liệu đã lưu, đồng bộ tồn kho và cho phép cập nhật số lượng.
import { apiRequest, getProductImageUrl } from "../services/api.js";
import { loadCart, readCart, writeCart } from "../services/cart.js";
import { escapeHTML, formatPrice } from "../components/product-card.js";

// Kết xuất trạng thái hiện tại và gắn thao tác cho các dòng hàng trong giỏ.
export async function mountCart() {
  const trangThai = document.getElementById("cart-status");
  const khuVucTrong = document.getElementById("cart-empty");
  const noiDungGioHang = document.getElementById("cart-content");
  const danhSachMatHang = document.getElementById("cart-item");
  const nutThanhToan = document.getElementById("checkout-button");
  let accountCart = false;
  try {
    const auth = JSON.parse(localStorage.getItem("anh-nguyet-auth") || "null");
    accountCart = Boolean(auth?.token && auth?.user?.id);
  } catch {
    accountCart = false;
  }
  let gioHang = readCart().filter((item) => item?.item_type !== "combo" && !item?.combo_id);
  let canhBaoDongBo = "";
  let daXacMinhTonKho = false;

  const cartKey = (item) =>
    item.item_type === "combo" || item.combo_id
      ? `combo:${Number(item.combo_id)}:${Number(item.combo_revision_id)}:${(item.components || [])
        .map((component) => `${Number(component.variant_id)}:${Number(component.quantity_per_bundle)}`)
        .sort().join(",")}`
      :
    item.variant_id
      ? `variant:${String(item.variant_id)}`
      : `product:${String(item._id ?? item.id)}`;

  const comboStockLimit = (item) => (item.components || []).reduce((limit, component) => {
    const perBundle = Number(component.quantity_per_bundle);
    const stock = Number(component.stock);
    if (!Number.isSafeInteger(perBundle) || perBundle < 1 || !Number.isFinite(stock)) return 0;
    return Math.min(limit, Math.floor(stock / perBundle));
  }, Number.MAX_SAFE_INTEGER);

  const matHangHopLe = (matHang) => {
    const soLuong = Number(matHang.quantity);
    const tonKho = Number(matHang.stock);
    if (matHang.item_type === "combo" || matHang.combo_id) {
      const bundles = Number(matHang.bundle_quantity);
      return !matHang.unavailable && !matHang.price_changed &&
        matHang.availability_state === "available" &&
        Number.isSafeInteger(bundles) && bundles > 0 &&
        bundles <= comboStockLimit(matHang);
    }
    return (
      !matHang.unavailable &&
      !matHang.price_changed &&
      !matHang.requires_reselection &&
      matHang.active !== false &&
      matHang.active !== 0 &&
      Number.isSafeInteger(soLuong) &&
      soLuong > 0 &&
      Number.isFinite(tonKho) &&
      tonKho > 0 &&
      soLuong <= tonKho
    );
  };

  window.addEventListener("anh-nguyet-cart-dong-bo-loi", (suKien) => {
    canhBaoDongBo = suKien.detail?.message
      ? `Chưa đồng bộ được giỏ hàng tài khoản: ${suKien.detail.message}`
      : "Chưa đồng bộ được giỏ hàng tài khoản.";
    renderCart();
  });
  window.addEventListener("anh-nguyet-cart-cap-nhat", () => {
    gioHang = readCart();
    renderCart();
  });

  // Hiển thị thông báo đồng bộ, trạng thái rỗng hoặc tổng tiền của giỏ.
  function renderCart() {
    if (!gioHang.length) {
      noiDungGioHang.hidden = true;
      khuVucTrong.hidden = false;
      nutThanhToan.disabled = true;
      trangThai.hidden = !canhBaoDongBo;
      trangThai.textContent = canhBaoDongBo;
      return;
    }

    khuVucTrong.hidden = true;
    noiDungGioHang.hidden = false;
    const matHangKhongHopLe = gioHang.find(
      (matHang) => !matHangHopLe(matHang),
    );
    const coMatHangKhongHopLe = Boolean(matHangKhongHopLe);
    const canhBaoSanPham = matHangKhongHopLe
      ? `${matHangKhongHopLe.price_changed ? "Giá của một Variant đã thay đổi. Hãy xem và xác nhận giá mới." : matHangKhongHopLe.unavailableReason || "Có sản phẩm không còn kinh doanh hoặc không đủ tồn kho."} Hãy xử lý dòng hàng đó trước khi thanh toán.`
      : "";
    const thongBao = canhBaoDongBo || canhBaoSanPham;
    trangThai.hidden = !thongBao;
    trangThai.textContent = thongBao;
    nutThanhToan.disabled =
      !daXacMinhTonKho || coMatHangKhongHopLe;

    const tamTinh = gioHang.reduce(
      (tong, matHang) =>
        tong +
        (matHangHopLe(matHang)
          ? Number(matHang.price || 0) *
            (matHang.item_type === "combo" || matHang.combo_id
              ? Number(matHang.bundle_quantity || 0)
              : Number(matHang.quantity || 0))
          : 0),
      0,
    );
    const tongSoLuong = gioHang.reduce(
      (tong, matHang) => tong + (matHang.item_type === "combo" || matHang.combo_id
        ? (matHang.components || []).reduce((sum, component) =>
          sum + Number(component.quantity_per_bundle || 0) * Number(matHang.bundle_quantity || 0), 0)
        : Number(matHang.quantity || 0)),
      0,
    );

    document.getElementById("cart-item-quantity").textContent =
      `${tongSoLuong} sản phẩm`;
    document.getElementById("cart-item-quantity-summary").textContent =
      String(tongSoLuong);
    document.getElementById("cart-tam-tinh").textContent =
      formatPrice(tamTinh);
    document.getElementById("cart-tong").textContent = formatPrice(tamTinh);

    danhSachMatHang.innerHTML = gioHang
      .map((matHang) => {
        const maSanPham = String(matHang._id ?? matHang.id);
        const maDongHang = cartKey(matHang);
        const urlAnh = getProductImageUrl(matHang.image);
        const isCombo = matHang.item_type === "combo" || matHang.combo_id;
        const comboQuantity = Number(matHang.bundle_quantity) || 1;
        const tonKhoToiDa = isCombo ? comboStockLimit(matHang) : Math.max(0, Number(matHang.stock) || 0);
        const khaDung = matHangHopLe(matHang);
        const lineQuantity = isCombo ? comboQuantity : Number(matHang.quantity) || 1;
        const linePrice = Number(matHang.price || 0) * (isCombo ? comboQuantity : Number(matHang.quantity || 0));

        return `<article class="cart-item" data-cart-item="${escapeHTML(maDongHang)}">
          <a class="cart-item-image" href="${isCombo ? `combo-detail.html?id=${encodeURIComponent(maSanPham)}` : `product-detail.html?id=${encodeURIComponent(maSanPham)}`}">
            ${urlAnh ? `<img src="${escapeHTML(urlAnh)}" alt="${escapeHTML(matHang.name)}" loading="lazy" data-cart-image>` : ""}
            <span class="cart-item-placeholder-empty" ${urlAnh ? "hidden" : ""}>❋</span>
          </a>
          <div class="cart-item-info">
            <span class="cart-item-category">${khaDung ? escapeHTML(isCombo ? "Combo" : matHang.category || "Sản phẩm") : "Không khả dụng"}</span>
            <h3><a href="${isCombo ? `combo-detail.html?id=${encodeURIComponent(maSanPham)}` : `product-detail.html?id=${encodeURIComponent(maSanPham)}`}">${escapeHTML(matHang.name || "Sản phẩm")}</a></h3>
            ${isCombo ? `<small>Revision ${Number(matHang.revision_no || 0)} · ${comboQuantity} bộ</small>${(matHang.components || []).map((component) => `<small>• ${escapeHTML(component.product_name || "Thành phần")} × ${Number(component.quantity_per_bundle)}${component.options?.length ? ` · ${escapeHTML(component.options.map((option) => `${option.name}: ${option.value}`).join(" · "))}` : ""}</small>`).join("")}` : ""}
            ${matHang.options?.length ? `<small>${escapeHTML(matHang.options.map((option) => `${option.name}: ${option.value}`).join(" · "))}</small>` : ""}
            ${matHang.sku ? `<small>SKU: ${escapeHTML(matHang.sku)}</small>` : ""}
            <strong>${khaDung ? `${formatPrice(matHang.price)}${isCombo ? " / bộ" : ""}` : "Không có giá hiện tại"}</strong>
            ${matHang.price_changed ? `<small role="status">Giá đã đổi từ ${formatPrice(matHang.price_snapshot)}.</small><button type="button" data-confirm-price="${escapeHTML(maDongHang)}">Xác nhận giá mới ${formatPrice(matHang.price)}</button>` : ""}
            ${matHang.unavailableReason ? `<small role="status">${escapeHTML(matHang.unavailableReason)}</small>` : ""}
            <button class="cart-delete" type="button" data-delete="${escapeHTML(maDongHang)}">Xóa ${isCombo ? "Combo" : "sản phẩm"}</button>
          </div>
          <div class="cart-item-quantity">
            <span>${isCombo ? "Số bộ" : "Số lượng"}</span>
            <div class="quantity-control-control">
              <button type="button" data-min="${escapeHTML(maDongHang)}" aria-label="Giảm số lượng">−</button>
              <strong>${lineQuantity}</strong>
              <button type="button" data-max="${escapeHTML(maDongHang)}" aria-label="Tăng số lượng" ${!khaDung || lineQuantity >= tonKhoToiDa ? "disabled" : ""}>+</button>
            </div>
          </div>
          <div class="cart-item-tong">
            <span>Thành tiền</span>
            <strong>${khaDung ? formatPrice(linePrice) : "—"}</strong>
          </div>
        </article>`;
      })
      .join("");

    danhSachMatHang.querySelectorAll("[data-cart-image]").forEach((anh) =>
      anh.addEventListener(
        "error",
        () => {
          anh.hidden = true;
          anh.parentElement.querySelector(".cart-item-placeholder-empty").hidden =
            false;
        },
        { once: true },
      ),
    );
  }

  // Lưu thay đổi vào dịch vụ giỏ hàng để giữ đồng bộ giữa các trang.
  function saveCart() {
    writeCart(gioHang);
    renderCart();
  }

  noiDungGioHang.addEventListener("click", (suKien) => {
    const nutXoa = suKien.target.closest("[data-delete]");
    const nutTang = suKien.target.closest("[data-max]");
    const nutGiam = suKien.target.closest("[data-min]");
    const nutXacNhanGia = suKien.target.closest("[data-confirm-price]");

    if (nutXacNhanGia) {
      gioHang = gioHang.map((matHang) =>
        cartKey(matHang) === nutXacNhanGia.dataset.confirmPrice
          ? {
              ...matHang,
              price_changed: false,
              price_snapshot: matHang.price,
              price_confirmed: true,
            }
          : matHang,
      );
      saveCart();
      return;
    }

    if (nutXoa) {
      gioHang = gioHang.filter(
        (matHang) => cartKey(matHang) !== nutXoa.dataset.delete,
      );
    }

    if (nutTang) {
      gioHang = gioHang.map((matHang) => {
        if (cartKey(matHang) !== nutTang.dataset.max) {
          return matHang;
        }
        if (matHang.item_type === "combo" || matHang.combo_id) {
          return { ...matHang, bundle_quantity: Math.min(comboStockLimit(matHang), Number(matHang.bundle_quantity || 1) + 1) };
        }
        const tonKhoToiDa = Math.max(0, Number(matHang.stock) || 0);
        return {
          ...matHang,
          quantity: Math.min(tonKhoToiDa, Number(matHang.quantity || 1) + 1),
        };
      });
    }

    if (nutGiam) {
      gioHang = gioHang.map((matHang) =>
        cartKey(matHang) === nutGiam.dataset.min
          ? matHang.item_type === "combo" || matHang.combo_id
            ? { ...matHang, bundle_quantity: Math.max(1, Number(matHang.bundle_quantity || 1) - 1) }
            : { ...matHang, quantity: Math.max(1, Number(matHang.quantity || 1) - 1) }
          : matHang,
      );
    }

    if (nutXoa || nutTang || nutGiam) saveCart();
  });

  document.getElementById("delete-cart").addEventListener("click", () => {
    gioHang = [];
    saveCart();
  });

  nutThanhToan.addEventListener("click", () => {
    if (!gioHang.length || nutThanhToan.disabled) return;
    window.location.assign("checkout.html");
  });

  await loadCart();
  gioHang = readCart();

  if (gioHang.length) {
    try {
      const ketQua = await apiRequest("/products", {
        signal: AbortSignal.timeout(12000),
      });
      const sanPhamDangBan = Array.isArray(ketQua.data) ? ketQua.data : [];
      const variantsByProduct = new Map();

      const refreshed = [];
      for (const matHangDaLuu of gioHang) {
        if (matHangDaLuu.item_type === "combo" || matHangDaLuu.combo_id) {
          try {
            const response = await apiRequest(`/combos/${encodeURIComponent(matHangDaLuu.combo_id)}`, {
              signal: AbortSignal.timeout(12000),
            });
            const current = response.data;
            if (Number(current.revision_id) !== Number(matHangDaLuu.combo_revision_id)) {
              refreshed.push({
                ...matHangDaLuu,
                unavailable: true,
                availability_state: "revision_expired",
                unavailableReason: "Combo đã có revision mới; giỏ hàng không tự chuyển revision.",
              });
              continue;
            }
            const availableById = new Map((current.combo_type === "fixed" ? current.components : current.eligible_variants)
              .map((component) => [Number(component.variant_id), component]));
            const components = (matHangDaLuu.components || []).map((saved) => ({
              ...saved,
              ...(availableById.get(Number(saved.variant_id)) || {}),
              quantity_per_bundle: Number(saved.quantity_per_bundle),
            }));
            const bundles = Math.max(1, Number(matHangDaLuu.bundle_quantity) || 1);
            const componentTotal = components.reduce((sum, component) =>
              sum + Math.round(Number(component.unit_price || 0) * 100) * Number(component.quantity_per_bundle), 0);
            let currentPrice = componentTotal / 100;
            if (current.pricing_mode === "fixed_price") currentPrice = Number(current.fixed_price);
            else if (current.pricing_mode === "percent_off") currentPrice = Math.floor(componentTotal * (10000 - Math.round(Number(current.discount_value) * 100)) / 10000) / 100;
            else if (current.pricing_mode === "fixed_discount") currentPrice = Math.max(0, componentTotal - Math.round(Number(current.discount_value) * 100)) / 100;
            const savedPrice = Number(matHangDaLuu.price_snapshot ?? matHangDaLuu.price);
            const missing = components.some((component) => !component.active ||
              Number(component.stock) < Number(component.quantity_per_bundle) * bundles);
            refreshed.push({
              ...current,
              ...matHangDaLuu,
              item_type: "combo",
              combo_id: Number(current.combo_id),
              combo_revision_id: Number(current.revision_id),
              revision_no: Number(current.revision_no),
              price: currentPrice,
              price_snapshot: Number.isFinite(savedPrice) ? savedPrice : currentPrice,
              price_changed: savedPrice !== currentPrice,
              components,
              unavailable: missing || !current.available,
              availability_state: missing || !current.available ? "unavailable" : "available",
              unavailableReason: missing
                ? "Một hoặc nhiều thành phần không đủ tồn kho."
                : current.unavailable_reason || "",
            });
          } catch (error) {
            refreshed.push({
              ...matHangDaLuu,
              unavailable: true,
              availability_state: "unavailable",
              unavailableReason: error.message || "Combo không còn khả dụng.",
            });
          }
          continue;
        }
        const product = sanPhamDangBan.find(
          (matHang) =>
            String(matHang._id ?? matHang.id) ===
            String(matHangDaLuu._id ?? matHangDaLuu.id),
        );
        if (!product) {
          refreshed.push({
            ...matHangDaLuu,
            unavailable: true,
            unavailableReason: "Sản phẩm không còn trong danh sách kinh doanh.",
          });
          continue;
        }

        const variantId = matHangDaLuu.variant_id ?? product.default_variant_id ?? null;
        if (variantId) {
          const productId = String(product.id ?? product._id);
          if (!variantsByProduct.has(productId)) {
            const response = await apiRequest(`/products/${encodeURIComponent(productId)}/variants`, {
              signal: AbortSignal.timeout(12000),
            });
            variantsByProduct.set(productId, Array.isArray(response.data) ? response.data : []);
          }
          const variant = variantsByProduct
            .get(productId)
            .find((item) => Number(item.id) === Number(variantId));
          if (!variant) {
            refreshed.push({
              ...matHangDaLuu,
              unavailable: true,
              unavailableReason: "Variant đã ngừng kinh doanh hoặc không còn tồn tại.",
            });
            continue;
          }
          const currentPrice = Number(variant.price);
          const currentStock = Math.max(0, Number(variant.stock) || 0);
          const savedPrice = Number(matHangDaLuu.price_snapshot ?? matHangDaLuu.price);
          const priceChanged =
            matHangDaLuu.price_changed || savedPrice !== currentPrice;
          refreshed.push({
            ...product,
            ...matHangDaLuu,
            product_id: Number(product.id ?? product._id),
            variant_id: Number(variant.id),
            price: currentPrice,
            price_snapshot: Number.isFinite(savedPrice) ? savedPrice : currentPrice,
            price_changed: priceChanged,
            price_confirmation_token:
              (accountCart ? matHangDaLuu.price_confirmation_token : "") ||
              variant.price_confirmation_token ||
              "",
            stock: currentStock,
            sku: variant.sku,
            image: variant.image || product.image,
            options: variant.options || [],
            quantity: Math.min(
              Math.max(1, Math.floor(Number(matHangDaLuu.quantity) || 1)),
              Math.max(1, currentStock),
            ),
            unavailable:
              !product.active ||
              !variant.is_active ||
              currentStock === 0,
            unavailableReason:
              !product.active || !variant.is_active
                ? "Variant hoặc sản phẩm hiện không kinh doanh."
                : currentStock === 0
                  ? "Variant hiện đã hết hàng."
                  : "",
          });
          continue;
        }

        const tonKhoToiDa = Math.max(0, Number(product.stock) || 0);
        if (
          product.active === false ||
          product.active === 0 ||
          tonKhoToiDa === 0
        ) {
          refreshed.push({
            ...product,
            ...matHangDaLuu,
            quantity: Math.max(1, Number(matHangDaLuu.quantity) || 1),
            unavailable: true,
            unavailableReason:
              product.active === false || product.active === 0
                ? "Sản phẩm hiện không kinh doanh."
                : "Sản phẩm hiện đã hết hàng.",
          });
          continue;
        }

        const soLuongCu = Math.max(
          1,
          Math.floor(Number(matHangDaLuu.quantity) || 1),
        );
        refreshed.push({
          ...product,
          ...matHangDaLuu,
          quantity: Math.min(soLuongCu, tonKhoToiDa),
          unavailable: false,
          unavailableReason: "",
        });
      }
      gioHang = refreshed;
      daXacMinhTonKho = true;
      writeCart(gioHang, { sync: false });
    } catch (loi) {
      daXacMinhTonKho = false;
      canhBaoDongBo = `Không thể đồng bộ giá và tồn kho từ máy chủ (${loi.message}). Đang hiển thị thông tin đã lưu trên thiết bị.`;
    }
  }

  renderCart();
}
