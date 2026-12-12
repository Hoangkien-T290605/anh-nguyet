// Backend Express của Ánh Nguyệt.
// Tệp này kết hợp xác thực, phân quyền, API sản phẩm, giỏ hàng, COD, đơn hàng,
// tồn kho, voucher, đánh giá, địa chỉ và tài nguyên upload ảnh của toàn bộ website.
const { kiemTraToaDo } = require("./delivery-coordinates");
const express = require("express");
const cors = require("cors");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { createProductExportHandler } = require("./product-export");
const { createGuestOrderLookup, limitGuestOrderLookup } = require("./guest-order-lookup");
const { taoBoGoiThu, diaChiGuiThu, maLoiEmail, guiMaKhoiPhucMatKhau } = require("./mailer");
const {
  luuAnhSanPhamCucBo,
  tenTepGalleryQuanTriDuoc,
} = require("./product-image-storage");
const {
  createVariantComboRouter,
  verifyPriceToken,
} = require("./variant-combo-routes");
const {
  hasRealClassifiedVariants,
  isLegacyVariant,
  isAllowedVariantSelection,
  resolveSafeDefaultVariant,
  createVariantOrderLine,
  variantStockUpdateParams,
} = require("./variant-cart-policy");
const { registerProductDeleteRoute } = require("./product-delete");
const { checkColumns, queueJoin, serializeCheck, registerStaffQueueRoutes } = require("./staff-queue");
const { demoOrderCondition, inventoryNoteForDisplay } = require("./simulation-orders");
let staffQueueReady = false;
let orderCompletionAuditReady = false;
let codReceiptsReady = false;
const { createRateLimiter } = require("./auth-rate-limit");
const { registerPasswordRecovery } = require("./password-recovery");
const { passwordOtpStore, MAX_ATTEMPTS, issueOtp, matchesOtp } = require("./password-otp");
const { isAllowedCorsOrigin, parseAllowedOrigins } = require("./cors-policy");
const { configureTrustedProxies } = require("./trusted-proxy");
const { resolveAddressMetadata } = require("./address-metadata");
const {
  getReviewSchemaCapabilities,
  hasAddressMetadataColumns,
  hasOrderShippingSnapshotColumns,
} = require("./schema-capabilities");
const {
  createEmployeeInviteUrl,
  resolveFrontendBaseUrl,
} = require("./employee-invite-url");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 5000;
const DATABASE_NAME = process.env.DB_NAME || "anh_nguyet";
configureTrustedProxies(app, process.env.TRUSTED_PROXY_ADDRESSES);

// CẤU HÌNH UPLOAD ẢNH

const avatarDirectory = path.join(__dirname, "uploads", "avatars");
const reviewImageDirectory = path.join(__dirname, "uploads", "reviews");
const productImageDirectory = path.join(__dirname, "uploads", "products");

fs.mkdirSync(avatarDirectory, { recursive: true });
fs.mkdirSync(reviewImageDirectory, { recursive: true });
fs.mkdirSync(productImageDirectory, { recursive: true });

// Phục vụ ảnh đã tải lên và yêu cầu trình duyệt dùng đúng loại nội dung.
app.use("/uploads", express.static(path.join(__dirname, "uploads"), {
  maxAge: "1d",
  setHeaders: (response) => response.setHeader("X-Content-Type-Options", "nosniff"),
}));

const allowedImageTypes = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const avatarStorage = multer.diskStorage({
  destination: (req, file, callback) => {
    callback(null, avatarDirectory);
  },

  filename: (req, file, callback) => {
    const extension = allowedImageTypes[file.mimetype];
    const filename = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${extension}`;

    callback(null, filename);
  },
});

const uploadAvatar = multer({
  storage: avatarStorage,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, callback) => {
    if (!Object.hasOwn(allowedImageTypes, file.mimetype)) {
      return callback(new Error("Chỉ chấp nhận ảnh JPG, PNG, WEBP hoặc GIF"));
    }

    callback(null, true);
  },
}).single("avatar");

const uploadProductImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!Object.hasOwn(allowedImageTypes, file.mimetype)) {
      return callback(new Error("Ảnh sản phẩm chỉ hỗ trợ JPG, PNG, WEBP hoặc GIF"));
    }
    callback(null, true);
  },
}).fields([{ name: "coverImage", maxCount: 1 }, { name: "imageFile", maxCount: 1 }]);

// Giữ ảnh gallery trong bộ nhớ tới khi xác minh chữ ký nội dung, rồi mới lưu cục bộ.
const uploadProductGallery = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, callback) => {
    if (!Object.hasOwn(allowedImageTypes, file.mimetype)) {
      return callback(new Error("Ảnh sản phẩm chỉ hỗ trợ JPG, PNG, WEBP hoặc GIF"));
    }
    callback(null, true);
  },
}).array("images", 10);


// Kiểm tra mã sản phẩm trước khi nhận tệp cho thư viện ảnh.
function kiemTraMaSanPhamGallery(req, res, next) {
  const productId = Number(req.params.id);
  if (!Number.isSafeInteger(productId) || productId < 1) {
    return res.status(400).json({ success: false, message: "Mã sản phẩm không hợp lệ" });
  }
  return next();
}

let coBangAnhSanPham = false;
let coCotMediaDanhGia = false;
let coCotChiTietSanPham = false;
let coRoleNhanVien = false;
let coCotTrangThaiNguoiDung = false;
let coCotPhienDangNhap = false;
let coCotDoiMatKhauLanDau = false;
let coCotDiaChiGiaoHangMoRong = false;
let coCotDonHangGiaoHangMoRong = false;
let coBangLoiMoiNhanVien = false;
let coBangLichSuQuyenNhanVien = false;
let coSchemaQuanLyNhanVien = false;

// Kiểm tra tên tệp trước khi dùng cho đường dẫn lưu trữ.
function tenTepGalleryHopLe(fileName) {
  return tenTepGalleryQuanTriDuoc(fileName);
}

// Lưu ảnh vào thư mục của nghiệp vụ và trả thông tin tệp cho luồng gọi.
async function luuTepGalleryCucBo(file) {
  const saved = await luuAnhSanPhamCucBo({
    directory: productImageDirectory,
    file,
    allowedImageTypes,
    nhanDangDinhDangAnh,
  });
  return {
    image_url: `/uploads/products/${saved.fileName}`,
    file_name: saved.fileName,
  };
}

// Xóa tệp đã xác thực đường dẫn trong thư mục ảnh tương ứng.
async function xoaTepGalleryCucBo(fileName) {
  if (!tenTepGalleryHopLe(fileName)) return;
  try {
    await fs.promises.unlink(path.join(productImageDirectory, fileName));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// Chỉ dọn tệp khi tra cứu xác nhận không còn bản ghi dùng ảnh.
async function xoaAnhGalleryNeuKhongDuocThamChieu(image) {
  if (!tenTepGalleryHopLe(image?.file_name) || typeof image?.image_url !== "string") return;
  const reviewReference = coBangDanhGia && coCotMediaDanhGia
    ? "UNION ALL SELECT 1 FROM product_reviews WHERE JSON_SEARCH(CASE WHEN JSON_VALID(media) THEN media ELSE JSON_ARRAY() END, 'one', ?) IS NOT NULL"
    : "";
  const parameters = [image.file_name, image.image_url, image.image_url, image.image_url];
  if (reviewReference) parameters.push(image.image_url);
  const [references] = await pool.execute(
    `SELECT 1 FROM product_images WHERE file_name = ?
     UNION ALL SELECT 1 FROM products WHERE image = ?
     UNION ALL SELECT 1 FROM order_items WHERE product_image = ?
     UNION ALL SELECT 1 FROM product_images WHERE image_url = ? ${reviewReference} LIMIT 1`,
    parameters,
  );
  if (!references.length) await xoaTepGalleryCucBo(image.file_name);
}

// Chuyển lỗi nhận tệp thành phản hồi API để biểu mẫu hiển thị đúng nguyên nhân.
function xuLyUploadGallery(req, res, next) {
  if (!coBangAnhSanPham) return res.status(503).json({ success: false, message: "Thư viện ảnh sản phẩm chưa được kích hoạt trong cơ sở dữ liệu" });
  uploadProductGallery(req, res, (error) => {
    if (error) {
      const message = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
        ? "Mỗi ảnh không được vượt quá 5 MB"
        : error instanceof multer.MulterError && error.code === "LIMIT_FILE_COUNT"
          ? "Mỗi lần tải tối đa 10 ảnh"
          : error.message || "Không thể nhận ảnh tải lên";
      return res.status(400).json({ success: false, message });
    }
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ success: false, message: "Vui lòng chọn ít nhất một ảnh" });
    for (const file of files) {
      if (nhanDangDinhDangAnh(file.buffer) !== file.mimetype) {
        return res.status(400).json({ success: false, message: "Nội dung tệp không khớp định dạng ảnh được hỗ trợ" });
      }
    }
    next();
  });
}

// Xác định định dạng ảnh được phép xử lý.
function nhanDangDinhDangAnh(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 6 && ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6))) return "image/gif";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return "";
}

// Xóa tệp đã xác thực đường dẫn trong thư mục ảnh tương ứng.
async function xoaTepAnhSanPham(file) {
  if (!file?.path) return;
  try {
    await fs.promises.unlink(file.path);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Lỗi dọn ảnh sản phẩm chưa liên kết:", error.code || "UNKNOWN");
  }
}

// Chỉ dọn tệp khi tra cứu xác nhận không còn bản ghi dùng ảnh.
async function xoaAnhSanPhamNeuKhongDuocThamChieu(imageUrl) {
  const prefix = "/uploads/products/";
  if (typeof imageUrl !== "string" || !imageUrl.startsWith(prefix)) return;
  const filename = path.basename(imageUrl);
  if (!filename || filename === "." || filename === "..") return;
  const galleryReference = coBangAnhSanPham
    ? "UNION ALL SELECT 1 FROM product_images WHERE image_url = ?"
    : "";
  const reviewReference = coBangDanhGia && coCotMediaDanhGia
    ? "UNION ALL SELECT 1 FROM product_reviews WHERE JSON_SEARCH(CASE WHEN JSON_VALID(media) THEN media ELSE JSON_ARRAY() END, 'one', ?) IS NOT NULL"
    : "";
  const parameters = [imageUrl, imageUrl];
  if (galleryReference) parameters.push(imageUrl);
  if (reviewReference) parameters.push(imageUrl);
  try {
    const [references] = await pool.execute(
      `SELECT 1 FROM products WHERE image = ?
       UNION ALL
       SELECT 1 FROM order_items WHERE product_image = ?
       ${galleryReference}
       ${reviewReference}
       LIMIT 1`,
      parameters,
    );
    if (references.length) return;
    await fs.promises.unlink(path.join(productImageDirectory, filename));
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Lỗi dọn ảnh sản phẩm không còn tham chiếu:", error.code || "UNKNOWN");
    }
  }
}

// Chuyển lỗi nhận tệp thành phản hồi API để biểu mẫu hiển thị đúng nguyên nhân.
function xuLyUploadAnhSanPham(req, res, next) {
  uploadProductImage(req, res, async (error) => {
    const uploadedFiles = req.files || {};
    const coverFiles = [...(uploadedFiles.coverImage || []), ...(uploadedFiles.imageFile || [])];
    if (error) {
      await Promise.allSettled(coverFiles.map((file) => xoaTepAnhSanPham(file)));
      const message = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
        ? "Ảnh sản phẩm không được vượt quá 5 MB"
        : error.message || "Không thể tải ảnh sản phẩm lên";
      return res.status(400).json({ success: false, message });
    }
    if (coverFiles.length > 1) {
      await Promise.allSettled(coverFiles.map((file) => xoaTepAnhSanPham(file)));
      return res.status(400).json({ success: false, message: "Chỉ được chọn một ảnh bìa cho mỗi sản phẩm" });
    }
    req.file = coverFiles[0] || null;

    try {
      req.body ||= {};
      if (typeof req.body.product_details === "string") {
        try {
          req.body.product_details = JSON.parse(req.body.product_details);
        } catch {
          await xoaTepAnhSanPham(req.file);
          return res.status(400).json({ success: false, message: "Thông tin chi tiết sản phẩm không đúng định dạng" });
        }
      }
      if (req.file) {
        const saved = await luuAnhSanPhamCucBo({
          directory: productImageDirectory,
          file: req.file,
          allowedImageTypes,
          nhanDangDinhDangAnh,
        });
        req.file.filename = saved.fileName;
        req.file.path = saved.filePath;
        req.file.destination = productImageDirectory;
        req.file.buffer = undefined;
      }

      for (const field of ["active", "featured"]) {
        if (req.body[field] === "true") req.body[field] = true;
        if (req.body[field] === "false") req.body[field] = false;
      }
      next();
    } catch (validationError) {
      await xoaTepAnhSanPham(req.file);
      console.error("Lỗi kiểm tra ảnh sản phẩm:", validationError.code || "UNKNOWN");
      const isInvalidImage = validationError.message === "Nội dung tệp không khớp định dạng ảnh được hỗ trợ";
      return res.status(isInvalidImage ? 400 : 500).json({
        success: false,
        message: isInvalidImage ? validationError.message : "Không thể lưu ảnh sản phẩm vào kho cục bộ",
      });
    }
  });
}

// Giữ ảnh trong bộ nhớ đến khi đã xác minh điều kiện nghiệp vụ, sau đó lưu cục bộ.
const reviewUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, callback) => {
    if (!allowedImageTypes[file.mimetype]) {
      return callback(new Error("Ảnh đánh giá chỉ hỗ trợ JPG, PNG, WEBP hoặc GIF"));
    }
    callback(null, true);
  },
}).array("images", 5);

// Xóa ảnh đại diện cũ chỉ khi đường dẫn thuộc thư mục upload của ứng dụng.
async function xoaAnhDaiDienCu(avatarUrl) {
  if (
    typeof avatarUrl !== "string" ||
    !avatarUrl.startsWith("/uploads/avatars/")
  ) {
    return;
  }

  const filename = path.basename(avatarUrl);

  if (!filename || filename === "." || filename === "..") {
    return;
  }

  const filePath = path.join(avatarDirectory, filename);

  try {
    const [references] = await pool.execute(
      "SELECT 1 FROM users WHERE avatar_url = ? LIMIT 1",
      [avatarUrl],
    );
    if (references.length) return;
    await fs.promises.unlink(filePath);
    console.log("Đã xóa ảnh đại diện cũ:", filename);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Lỗi xóa ảnh đại diện cũ:", error.code || "UNKNOWN");
    }
  }
}

const allowedCorsOrigins = parseAllowedOrigins(process.env.CORS_ALLOWED_ORIGINS);
// Áp dụng danh sách origin theo môi trường trước khi xử lý các API.
app.use(cors({
  exposedHeaders: ["Content-Disposition", "Retry-After"],
  origin: (origin, callback) => callback(
    null,
    isAllowedCorsOrigin(origin, allowedCorsOrigins, process.env.NODE_ENV === "production"),
  ),
}));
// Giải mã phần thân JSON dùng chung cho các API nhận biểu mẫu.
app.use(express.json());

const boKetNoiGoc = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD,
  database: DATABASE_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 100,
});

// Ánh xạ tên bảng vật lý Việt hóa sang tên tương thích với truy vấn hiện có.
const tenBangViet = {
  users: "nguoi_dung",
  products: "san_pham",
  user_addresses: "dia_chi_nguoi_dung",
  product_reviews: "danh_gia_san_pham",
  orders: "don_hang",
  order_items: "chi_tiet_don_hang",
  user_cart_items: "chi_tiet_gio_hang",
  vouchers: "ma_giam_gia",
  voucher_redemptions: "luot_su_dung_ma_giam_gia",
  categories: "danh_muc_san_pham",
  inventory_movements: "lich_su_ton_kho",
  shipping_configuration: "cau_hinh_van_chuyen",
  shipping_regions: "khu_vuc_van_chuyen",
  product_images: "thu_vien_anh_san_pham",
};

// Ánh xạ cột theo từng bảng; phản hồi API vẫn dùng các khóa JSON cũ.
const tenCotViet = {
  users: {
    id: "ma_nguoi_dung",
    full_name: "ho_ten",
    email: "email",
    password: "mat_khau_ma_hoa",
    phone: "so_dien_thoai",
    address: "dia_chi_mac_dinh",
    avatar_url: "duong_dan_anh_dai_dien",
    role: "vai_tro",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
  products: {
    id: "ma_san_pham",
    name: "ten_san_pham",
    description: "mo_ta",
    price: "gia_ban",
    category: "danh_muc",
    image: "duong_dan_anh",
    stock: "so_luong_ton",
    featured: "noi_bat",
    active: "dang_kinh_doanh",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
  product_images: {
    id: "ma_anh",
    product_id: "ma_san_pham",
    image_url: "duong_dan_anh",
    file_name: "ten_tep",
    sort_order: "thu_tu",
    is_primary: "la_anh_chinh",
    created_at: "ngay_tao",
  },
  user_addresses: {
    id: "ma_dia_chi",
    user_id: "ma_nguoi_dung",
    recipient_name: "ten_nguoi_nhan",
    phone: "so_dien_thoai",
    address: "dia_chi_day_du",
    province_name: "tinh_thanh_pho",
    ward_name: "phuong_xa",
    delivery_note: "ghi_chu_giao_hang",
    is_default: "mac_dinh",
    latitude: "vi_do",
    longitude: "kinh_do",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
  product_reviews: {
    id: "ma_danh_gia",
    product_id: "ma_san_pham",
    customer_name: "ten_khach_hang",
    customer_id: "ma_nguoi_dung",
    rating: "so_sao",
    comment: "noi_dung",
    media: "tep_dinh_kem",
    is_visible: "dang_hien_thi",
    order_id: "ma_don_hang",
    is_sample: "la_danh_gia_mau",
    created_at: "ngay_tao",
  },
  orders: {
    id: "ma_don_hang",
    customer_id: "ma_nguoi_dat",
    user_address_id: "ma_dia_chi",
    recipient_name: "ten_nguoi_nhan",
    recipient_phone: "so_dien_thoai_nhan",
    shipping_address: "dia_chi_giao_hang",
    shipping_province_name: "tinh_thanh_pho_giao_hang",
    shipping_ward_name: "phuong_xa_giao_hang",
    shipping_latitude: "vi_do_giao_hang",
    shipping_longitude: "kinh_do_giao_hang",
    delivery_note: "ghi_chu_giao_hang",
    subtotal: "tam_tinh",
    shipping_fee: "phi_van_chuyen",
    payment_method: "phuong_thuc_thanh_toan",
    payment_status: "trang_thai_thanh_toan",
    total_amount: "tong_tien",
    status: "trang_thai",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
    idempotency_key: "ma_yeu_cau",
    request_fingerprint: "dau_van_tay_yeu_cau",
    voucher_id: "ma_chuong_trinh_giam_gia",
    voucher_code: "ma_voucher_luc_dat",
    voucher_campaign_name: "ten_chuong_trinh_luc_dat",
    voucher_discount_type: "loai_giam_luc_dat",
    voucher_discount_value: "gia_tri_giam_luc_dat",
    discount_amount: "so_tien_giam",
    shipping_region_code: "ma_khu_vuc_van_chuyen",
    shipping_region_name: "ten_khu_vuc_van_chuyen",
  },
  vouchers: {
    id: "ma_chuong_trinh",
    code: "ma_voucher",
    campaign_name: "ten_chuong_trinh",
    description: "mo_ta",
    discount_type: "loai_giam",
    discount_value: "gia_tri_giam",
    minimum_subtotal: "don_hang_toi_thieu",
    maximum_discount: "giam_toi_da",
    quantity_limit: "so_luong_phat_hanh",
    per_customer_limit: "gioi_han_moi_khach",
    used_count: "so_luot_su_dung",
    starts_at: "bat_dau_luc",
    ends_at: "ket_thuc_luc",
    is_active: "dang_kich_hoat",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
  voucher_redemptions: {
    id: "ma_luot_su_dung",
    voucher_id: "ma_chuong_trinh_giam_gia",
    order_id: "ma_don_hang",
    customer_id: "ma_nguoi_dung",
    voucher_code_snapshot: "ma_voucher_luc_dat",
    discount_amount: "so_tien_giam",
    usage_status: "trang_thai_su_dung",
    created_at: "ngay_tao",
  },
  categories: {
    id: "ma_danh_muc",
    name: "ten_danh_muc",
    description: "mo_ta",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
  inventory_movements: {
    id: "ma_bien_dong",
    product_id: "ma_san_pham",
    admin_user_id: "ma_admin",
    movement_type: "loai_bien_dong",
    quantity: "so_luong",
    stock_before: "ton_truoc",
    stock_after: "ton_sau",
    note: "ghi_chu",
    created_at: "ngay_tao",
  },
  shipping_configuration: {
    id: "ma_cau_hinh",
    flat_fee: "phi_co_dinh",
    updated_at: "ngay_cap_nhat",
  },
  shipping_regions: {
    id: "ma_khu_vuc",
    region_code: "ma_khu_vuc_van_chuyen",
    region_name: "ten_khu_vuc",
    fee: "phi_van_chuyen",
    is_active: "dang_hoat_dong",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
  order_items: {
    id: "ma_chi_tiet",
    order_id: "ma_don_hang",
    product_id: "ma_san_pham",
    product_name: "ten_san_pham_luc_dat",
    product_category: "danh_muc_luc_dat",
    product_image: "anh_san_pham_luc_dat",
    unit_price: "don_gia",
    quantity: "so_luong",
    line_total: "thanh_tien",
    created_at: "ngay_tao",
  },
  user_cart_items: {
    user_id: "ma_nguoi_dung",
    product_id: "ma_san_pham",
    quantity: "so_luong",
    created_at: "ngay_tao",
    updated_at: "ngay_cap_nhat",
  },
};

const tokenSql =
  /\s+|'(?:\\.|''|[^'])*'|"(?:\\.|""|[^"])*"|`[^`]*`|[A-Za-z_][A-Za-z0-9_$]*|\d+(?:\.\d+)?|./gs;
const tuKhoaSql = new Set([
  "AS",
  "WHERE",
  "SET",
  "ON",
  "INNER",
  "LEFT",
  "RIGHT",
  "CROSS",
  "JOIN",
  "ORDER",
  "GROUP",
  "LIMIT",
  "OFFSET",
  "FOR",
  "VALUES",
  "VALUE",
  "RETURNING",
  "USE",
  "UNION",
  "WHEN",
  "THEN",
]);

// Chỉ dịch tên định danh khi database đang dùng schema vật lý tiếng Việt.
let coSoDuLieuDungTenViet = false;
let coCotDanhGiaTaiKhoan = false;
let coCotLienKetDonHangDanhGia = false;
let coCotDanhGiaMau = false;
let coBangDanhGia = false;
let coBangVoucher = false;
let coCotVoucherDonHang = false;
let coBangDanhMuc = false;
let coBangLichSuTonKho = false;
let coBangCauHinhVanChuyen = false;
let coBangKhuVucVanChuyen = false;
let coBangVariant = false;
let coCotVariantOrderItem = false;
let coCotVariantNameSnapshot = false;
let coCotVariantInventory = false;
let coBangVariantCart = false;
let coCotSnapshotKhuVucVanChuyen = false;
let coCotTrangThaiLuotVoucher = false;
let coCotMetadataVoucher = false;

// Chọn biểu thức SQL tương thích với các cột đang có trong schema.
function cotVoucherDonHangSelect(prefix = "") {
  return coBangVoucher && coCotVoucherDonHang
    ? `, ${prefix}voucher_id, ${prefix}voucher_code, ${prefix}voucher_campaign_name, ${prefix}voucher_discount_type, ${prefix}voucher_discount_value, ${prefix}discount_amount`
    : ", NULL AS voucher_id, NULL AS voucher_code, NULL AS voucher_campaign_name, NULL AS voucher_discount_type, NULL AS voucher_discount_value, 0 AS discount_amount";
}

// Chọn biểu thức SQL tương thích với các cột đang có trong schema.
// Chỉ đọc tọa độ từ bản chụp của đơn hàng.
function cotViTriGiaoHangSelect(prefix = "") {
  return coCotDonHangGiaoHangMoRong
    ? `, ${prefix}shipping_latitude, ${prefix}shipping_longitude, ${prefix}delivery_note,
       ${prefix}shipping_ward_name, ${prefix}shipping_province_name`
    : "";
}

function cotKhuVucVanChuyenDonHangSelect(prefix = "") {
  return coCotSnapshotKhuVucVanChuyen
    ? `, ${prefix}shipping_region_code, ${prefix}shipping_region_name`
    : ", NULL AS shipping_region_code, NULL AS shipping_region_name";
}

// Chọn biểu thức SQL tương thích với các cột đang có trong schema.
function cotMetadataDanhGiaSelect() {
  const orderIdColumn = coCotLienKetDonHangDanhGia
    ? "order_id"
    : "NULL AS order_id";
  const sampleColumn = coCotDanhGiaMau
    ? "is_sample"
    : "FALSE AS is_sample";
  return `, ${orderIdColumn}, ${sampleColumn}`;
}

// Dịch các định danh SQL trước khi gửi truy vấn đến MySQL.
function vietLaiCauSql(sql) {
  if (!coSoDuLieuDungTenViet) return sql;

  const tokens = sql.match(tokenSql) || [];
  const aliases = new Map();
  const tableIndexes = new Set();
  let primaryTable = null;
  // Bỏ qua khoảng trắng để tìm token SQL kế tiếp.
  const layChiSoTokenTiepTheo = (start) => {
    for (let index = start; index < tokens.length; index += 1) {
      if (!/^\s+$/.test(tokens[index])) return index;
    }
    return -1;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const word = tokens[index].replace(/^`|`$/g, "").toUpperCase();
    if (!["FROM", "JOIN", "UPDATE", "INTO"].includes(word)) continue;
    const tableIndex = layChiSoTokenTiepTheo(index + 1);
    if (tableIndex < 0) continue;
    const sourceTable = tokens[tableIndex].replace(/^`|`$/g, "");
    if (!tenBangViet[sourceTable]) continue;

    const destinationTable = tenBangViet[sourceTable];
    tokens[tableIndex] = tokens[tableIndex].startsWith("`")
      ? `\`${destinationTable}\``
      : destinationTable;
    tableIndexes.add(tableIndex);
    const possibleAliasIndex = layChiSoTokenTiepTheo(tableIndex + 1);
    let alias = sourceTable;
    if (
      possibleAliasIndex >= 0 &&
      tokens[possibleAliasIndex].replace(/^`|`$/g, "").toUpperCase() === "AS"
    ) {
      const explicitAliasIndex = layChiSoTokenTiepTheo(possibleAliasIndex + 1);
      if (explicitAliasIndex >= 0)
        alias = tokens[explicitAliasIndex].replace(/^`|`$/g, "");
    } else if (possibleAliasIndex >= 0) {
      const possibleAlias = tokens[possibleAliasIndex].replace(/^`|`$/g, "");
      if (
        /^[A-Za-z_][A-Za-z0-9_$]*$/.test(possibleAlias) &&
        !tuKhoaSql.has(possibleAlias.toUpperCase())
      ) {
        alias = possibleAlias;
      }
    }
    aliases.set(alias, sourceTable);
    aliases.set(sourceTable, sourceTable);
    if (!primaryTable && ["FROM", "UPDATE", "INTO"].includes(word))
      primaryTable = sourceTable;
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const quotedIdentifier = token.startsWith("`") && token.endsWith("`");
    const identifier = quotedIdentifier ? token.slice(1, -1) : token;
    if (
      (!quotedIdentifier && !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(identifier)) ||
      tableIndexes.has(index)
    )
      continue;
    const previousIndex = layChiSoTokenTiepTheo(index - 1);
    const nextIndex = layChiSoTokenTiepTheo(index + 1);
    let table = primaryTable;
    if (previousIndex >= 0 && tokens[previousIndex] === ".") {
      const aliasIndex = layChiSoTokenTiepTheo(previousIndex - 1);
      const alias =
        aliasIndex >= 0 ? tokens[aliasIndex].replace(/^`|`$/g, "") : "";
      table = aliases.get(alias) || table;
    } else if (nextIndex >= 0 && tokens[nextIndex] === ".") {
      continue;
    }
    const translated = tenCotViet[table]?.[identifier];
    if (translated)
      tokens[index] = quotedIdentifier ? `\`${translated}\`` : translated;
  }

  return tokens.join("");
}

// Đổi tên cột kết quả về hợp đồng JSON công khai của Frontend.
function doiTenCotVeHopDongApi(rows, fields) {
  if (!Array.isArray(rows) || !Array.isArray(fields) || !fields.length)
    return rows;
  return rows.map((row) => {
    const result = {};
    for (const field of fields) {
      const outputName = field.name;
      let key = outputName;
      const physicalTable = Object.keys(tenBangViet).find(
        (name) => tenBangViet[name] === field.orgTable,
      );
      if (physicalTable && field.orgName && outputName === field.orgName) {
        const columns = tenCotViet[physicalTable];
        key =
          Object.keys(columns).find(
            (name) => columns[name] === field.orgName,
          ) || outputName;
      }
      result[key] = row[outputName];
    }
    return result;
  });
}

// Bọc pool/kết nối để mọi truy vấn dùng chung bộ chuyển đổi định danh.
function ganBoChuyenDoiCoSoDuLieu(executor) {
  for (const method of ["query", "execute"]) {
    const original = executor[method].bind(executor);
    executor[method] = (sql, ...args) => {
      const translatedSql = typeof sql === "string" ? vietLaiCauSql(sql) : sql;
      return original(translatedSql, ...args).then(([rows, fields]) => [
        doiTenCotVeHopDongApi(rows, fields),
        fields,
      ]);
    };
  }
  return executor;
}

const pool = new Proxy(boKetNoiGoc, {
  get(target, property) {
    if (property === "query" || property === "execute") {
      return (sql, ...args) => {
        const translatedSql =
          typeof sql === "string" ? vietLaiCauSql(sql) : sql;
        return target[property](translatedSql, ...args).then(
          ([rows, fields]) => [doiTenCotVeHopDongApi(rows, fields), fields],
        );
      };
    }
    if (property === "getConnection") {
      return async (...args) =>
        ganBoChuyenDoiCoSoDuLieu(await target.getConnection(...args));
    }
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

// QUẢN LÝ MÃ OTP ĐỔI MẬT KHẨU

// Đọc địa chỉ Frontend qua bộ xác thực origin dùng cho liên kết gửi qua thư.
function layDiaChiGiaoDien() {
  return resolveFrontendBaseUrl(process.env.FRONTEND_BASE_URL);
}


// Dựng liên kết chấp nhận lời mời và gửi đến địa chỉ nhân viên.
async function guiLoiMoiNhanVien(email, token) {
  const invitationUrl = createEmployeeInviteUrl(
    token,
    process.env.FRONTEND_BASE_URL,
  );
  const transporter = taoBoGoiThu();
  await transporter.sendMail({
    from: diaChiGuiThu(),
    to: email,
    subject: "Lời mời tham gia đội ngũ Ánh Nguyệt",
    text: `Bạn được mời tham gia đội ngũ Ánh Nguyệt. Liên kết có hiệu lực trong 48 giờ: ${invitationUrl}\n\nNếu bạn không mong đợi thư này, vui lòng bỏ qua.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#342747"><h2 style="color:#8056a8">Ánh Nguyệt</h2><p>Bạn được mời tham gia đội ngũ Nhân viên.</p><p><a href="${invitationUrl}" style="display:inline-block;padding:12px 18px;background:#7041a6;color:#fff;text-decoration:none;border-radius:8px">Chấp nhận lời mời</a></p><p>Liên kết có hiệu lực trong 48 giờ. Nếu bạn không mong đợi thư này, vui lòng bỏ qua.</p></div>`,
  });
}

// HÀM HỖ TRỢ

// Chuyển một dòng sản phẩm MySQL thành cấu trúc JSON public.
function chuanHoaSanPham(row) {
  let productDetails = row.product_details;
  if (typeof productDetails === "string") {
    try { productDetails = JSON.parse(productDetails); } catch { productDetails = null; }
  }
  if (!productDetails || typeof productDetails !== "object" || Array.isArray(productDetails)) productDetails = null;
  if (productDetails) productDetails.manufacturer = "Thành phố Cần Thơ";
  if (!productDetails) productDetails = { manufacturer: "Thành phố Cần Thơ" };
  return {
    ...row,
    product_details: productDetails,
    _id: String(row.id),
    price: Number(row.price),
    stock: Number(row.stock),
    average_rating: Number(row.average_rating || 0),
    review_count: Number(row.review_count || 0),
    featured: Boolean(row.featured),
    active: Boolean(row.active),
  };
}

const cacTruongChiTietSanPham = new Set([
  "short_description", "ingredients", "origin", "manufacturer", "brand", "additional_info",
  "weight", "volume", "expiry", "storage", "usage", "packaging",
]);

// Kiểm tra trường dữ liệu chi tiết trước khi ghi thông tin sản phẩm.
function kiemTraChiTietSanPham(value) {
  if (value === null) return { value: null, error: "" };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { value: null, error: "Thông tin chi tiết sản phẩm phải là một đối tượng dữ liệu hợp lệ" };
  }
  const allowed = new Set([...cacTruongChiTietSanPham, "specifications"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    return { value: null, error: "Có trường thông tin chi tiết sản phẩm không được hỗ trợ" };
  }
  const normalized = {};
  for (const key of cacTruongChiTietSanPham) {
    if (value[key] === undefined || value[key] === "") continue;
    if (typeof value[key] !== "string" || value[key].length > 2000) {
      return { value: null, error: `Trường ${key} phải là văn bản không quá 2.000 ký tự` };
    }
    normalized[key] = value[key].trim();
  }
  normalized.manufacturer = "Thành phố Cần Thơ";
  if (value.specifications !== undefined && value.specifications !== null) {
    const entries = value.specifications;
    if (!entries || typeof entries !== "object" || Array.isArray(entries) || Object.keys(entries).length > 30) {
      return { value: null, error: "Thông số bổ sung phải là đối tượng tối đa 30 mục" };
    }
    const specifications = {};
    for (const [name, detail] of Object.entries(entries)) {
      if (!name.trim() || name.length > 80 || typeof detail !== "string" || detail.length > 500) {
        return { value: null, error: "Tên thông số tối đa 80 ký tự và giá trị phải là văn bản tối đa 500 ký tự" };
      }
      if (detail.trim()) specifications[name.trim()] = detail.trim();
    }
    if (Object.keys(specifications).length) normalized.specifications = specifications;
  }
  if (Buffer.byteLength(JSON.stringify(normalized), "utf8") > 12000) {
    return { value: null, error: "Tổng thông tin chi tiết sản phẩm vượt quá giới hạn cho phép" };
  }
  return { value: normalized, error: "" };
}

// Chuẩn hóa dữ liệu đánh giá trước khi trả về API.
function chuanHoaDanhGia(row) {
  let media = row.media;

  if (typeof media === "string") {
    try {
      media = JSON.parse(media);
    } catch {
      media = [];
    }
  }

  if (!Array.isArray(media)) {
    media = [];
  }

  return {
    ...row,
    id: Number(row.id),
    product_id: Number(row.product_id),
    customer_id: row.customer_id == null ? null : Number(row.customer_id),
    order_id: row.order_id == null ? null : Number(row.order_id),
    rating: Number(row.rating),
    is_visible: row.is_visible === undefined ? true : Boolean(row.is_visible),
    is_sample: row.is_sample === undefined ? false : Boolean(row.is_sample),
    media,
  };
}

// Serializer công khai chỉ phát các trường cần cho giao diện, không lộ mã tài khoản.
function chuanHoaDanhGiaCongKhai(row) {
  const review = chuanHoaDanhGia(row);
  return {
    id: review.id,
    product_id: review.product_id,
    customer_name: review.customer_name,
    rating: review.rating,
    comment: review.comment,
    media: review.media,
    created_at: review.created_at,
    ...(row.is_mine !== undefined ? { is_mine: Boolean(row.is_mine) } : {}),
  };
}

// Serializer riêng cho chủ đánh giá; trạng thái ẩn chỉ lộ cho chính chủ tài khoản.
function chuanHoaDanhGiaCuaToi(row) {
  const review = chuanHoaDanhGia(row);
  return {
    id: review.id,
    product_id: review.product_id,
    customer_name: review.customer_name,
    rating: review.rating,
    comment: review.comment,
    media: review.media,
    is_visible: review.is_visible,
    is_sample: review.is_sample,
    created_at: review.created_at,
  };
}

// Xác thực chữ ký nội dung ảnh trước khi tin MIME do trình duyệt gửi lên.
function xacDinhDinhDangAnh(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 6 && ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6))) return "image/gif";
  return null;
}

// Lưu ảnh vào thư mục của nghiệp vụ và trả thông tin tệp cho luồng gọi.
async function luuAnhDanhGia(file) {
  const format = xacDinhDinhDangAnh(file.buffer);
  if (!format || format !== file.mimetype) throw new Error("Định dạng nội dung ảnh không khớp với loại tệp được khai báo");
  const filename = `${Date.now()}-${crypto.randomBytes(12).toString("hex")}${allowedImageTypes[format]}`;
  const filePath = path.join(reviewImageDirectory, filename);
  try {
    await fs.promises.writeFile(filePath, file.buffer, { flag: "wx" });
  } catch (error) {
    try { await fs.promises.unlink(filePath); } catch { /* Không có tệp hoàn chỉnh để dọn. */ }
    throw error;
  }
  return { type: "image", url: `/uploads/reviews/${filename}` };
}

// Chỉ dọn ảnh nội bộ không còn được tham chiếu; URL ảnh ngoài máy chủ được giữ nguyên.
async function xoaAnhDanhGiaChuaLienKet(media = []) {
  for (const item of media) {
    const url = typeof item === "string" ? item : item?.url;
    const prefix = "/uploads/reviews/";
    if (typeof url !== "string" || !url.startsWith(prefix)) continue;
    const filename = url.slice(prefix.length);
    if (!filename || filename !== path.basename(filename) || !/^[\w-]+\.(jpg|png|webp|gif)$/i.test(filename)) continue;
    try {
      const [[reference]] = await pool.execute(
        `SELECT EXISTS(
          SELECT 1 FROM product_reviews
          WHERE JSON_CONTAINS(media, JSON_OBJECT('url', ?), '$')
             OR JSON_CONTAINS(media, JSON_QUOTE(?), '$')
        ) AS is_used`,
        [url, url],
      );
      if (reference?.is_used) continue;
      await fs.promises.unlink(path.join(reviewImageDirectory, filename));
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error("Không thể dọn ảnh đánh giá chưa liên kết:", error.code || "UNKNOWN");
      }
    }
  }
}

// Nhận ảnh kèm đánh giá và chuyển lỗi tải ảnh cho API.
function nhanTepDanhGia(req, res, next) {
  reviewUpload(req, res, (error) => {
    if (!error) return next();
    const status = error.code === "LIMIT_FILE_SIZE" || error.code === "LIMIT_FILE_COUNT" ? 400 : 400;
    return res.status(status).json({ success: false, message: error.message || "Tệp ảnh đánh giá không hợp lệ" });
  });
}

// Bỏ thông tin xác thực và chuẩn hóa hồ sơ người dùng trả về.
function chuanHoaNguoiDung(row) {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    email: row.email,
    role: row.role || "customer",
    is_active: row.is_active === undefined ? true : Boolean(row.is_active),
    must_change_password: Boolean(row.must_change_password),
    phone: row.phone,
    address: row.address,
    avatar_url: row.avatar_url || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// Chuẩn hóa địa chỉ giao hàng theo cấu trúc API hiện tại.
function chuanHoaDiaChi(row) {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    recipient_name: row.recipient_name,
    phone: row.phone,
    address: row.address,
    is_default: Boolean(row.is_default),
    latitude:
      row.latitude === null || row.latitude === undefined
        ? null
        : Number(row.latitude),
    longitude:
      row.longitude === null || row.longitude === undefined
        ? null
        : Number(row.longitude),
    province: row.province_name ?? row.shipping_province_name ?? null,
    province_name: row.province_name ?? row.shipping_province_name ?? null,
    ward: row.ward_name ?? row.shipping_ward_name ?? null,
    ward_name: row.ward_name ?? row.shipping_ward_name ?? null,
    delivery_note: row.delivery_note ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// Tạo JWT cho tài khoản đã được xác thực.
function taoToken(user, sessionVersion) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      sessionVersion: Number(sessionVersion ?? 0),
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );
}

// Xác minh JWT và đọc lại quyền/trạng thái từ MySQL để thu hồi phiên ngay khi khóa tài khoản.
async function xacThucToken(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Vui lòng đăng nhập để tiếp tục",
    });
  }

  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
  } catch {
    return res.status(401).json({ success: false, message: "Phiên đăng nhập không hợp lệ hoặc đã hết hạn" });
  }
  try {
    const fields = ["id", "email", "role"];
    if (coCotPhienDangNhap) fields.push("session_version");
    if (coCotTrangThaiNguoiDung) fields.push("is_active");
    if (coCotDoiMatKhauLanDau) fields.push("must_change_password");
    const [rows] = await pool.execute(
      `SELECT ${fields.map((field) => `\`${field}\``).join(", ")} FROM users WHERE id = ? LIMIT 1`,
      [claims.id],
    );
    if (!rows.length || (rows[0].role === "employee" && coCotTrangThaiNguoiDung && !rows[0].is_active)) {
      return res.status(401).json({ success: false, message: "Tài khoản không hoạt động hoặc không còn tồn tại" });
    }
    // JWT cũ dùng phiên bản 0 đến lần đặt lại mật khẩu đầu tiên.
    if (coCotPhienDangNhap && (claims.sessionVersion ?? 0) !== Number(rows[0].session_version)) {
      return res.status(401).json({ success: false, message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." });
    }
    req.user = {
      id: Number(rows[0].id),
      email: rows[0].email,
      role: rows[0].role,
      must_change_password: rows[0].role === "employee" && Boolean(rows[0].must_change_password),
    };
    const passwordChangeAllowed = req.path === "/api/auth/me" && req.method === "GET" ||
      req.path.startsWith("/api/auth/change-password/");
    if (req.user.must_change_password && !passwordChangeAllowed) {
      return res.status(403).json({ success: false, code: "PASSWORD_CHANGE_REQUIRED", message: "Vui lòng đổi mật khẩu tạm thời trước khi tiếp tục" });
    }
    return next();
  } catch (error) {
    console.error("Lỗi xác minh tài khoản phiên:", error.code || "UNKNOWN");
    return res.status(503).json({ success: false, message: "Hiện không thể xác minh trạng thái tài khoản" });
  }
}

// Cho phép khách chưa đăng nhập tiếp tục nhưng xác minh token nếu có gửi lên.
function xacThucTokenTuyChon(req, res, next) {
  if (!req.headers.authorization) {
    req.user = null;
    return next();
  }
  return xacThucToken(req, res, next);
}

// Chặn thao tác quản trị nếu phiên hiện tại không có quyền Admin.
async function yeuCauQuyenQuanTri(req, res, next) {
  try {
    if (req.user?.role !== "admin") {
      return res
        .status(403)
        .json({ success: false, message: "Bạn không có quyền quản trị" });
    }
    return next();
  } catch (error) {
    console.error("Lỗi kiểm tra quyền quản trị:", error.code || "UNKNOWN");
    return res
      .status(500)
      .json({ success: false, message: "Không thể xác minh quyền quản trị" });
  }
}

// Quyền tác nghiệp dành cho Employee và Admin; quyền Admin-only vẫn dùng middleware riêng.
function yeuCauQuyenNhanVien(req, res, next) {
  if (!req.user || !["employee", "admin"].includes(req.user.role)) {
    return res.status(403).json({ success: false, message: "Bạn không có quyền thực hiện thao tác này" });
  }
  if (req.user.role === "employee" &&
      (!coRoleNhanVien || !coCotTrangThaiNguoiDung || !coCotDoiMatKhauLanDau)) {
    return res.status(503).json({ success: false, code: "EMPLOYEE_SCHEMA_REQUIRED", message: "Quản lý nhân viên chưa được kích hoạt trong cơ sở dữ liệu" });
  }
  return next();
}

// Dừng thao tác nhân viên nếu schema chưa có các cấu trúc cần thiết.
function yeuCauSchemaNhanVien(res) {
  if (coSchemaQuanLyNhanVien) return false;
  res.status(503).json({ success: false, code: "EMPLOYEE_SCHEMA_REQUIRED", message: "Cần áp dụng migration tài khoản nhân viên trước khi sử dụng chức năng này" });
  return true;
}

// Chỉ quản trị viên được tải bản xuất sản phẩm từ MySQL.
const diaChiCucBoXuatExcel = process.env.NODE_ENV === "production" ? undefined : `http://127.0.0.1:${PORT}`;
app.get("/api/admin/products/export", xacThucToken, yeuCauQuyenQuanTri,
  createProductExportHandler(pool, () => ({
    details: coCotChiTietSanPham, variants: coBangVariant, categories: coBangDanhMuc,
  }), {
    frontend: process.env.FRONTEND_BASE_URL || (process.env.ANH_NGUYET_LOCAL_WEBSITE === "1" ? diaChiCucBoXuatExcel : undefined),
    uploads: diaChiCucBoXuatExcel || process.env.FRONTEND_BASE_URL,
  }));

// Gắn các API phân loại và truyền vào middleware xác thực, phân quyền hiện có.
app.use(createVariantComboRouter({
  pool,
  authenticate: xacThucToken,
  adminOnly: yeuCauQuyenQuanTri,
  staffOnly: yeuCauQuyenNhanVien,
}));

// Kiểm tra dữ liệu sản phẩm
// Kiểm tra các trường sản phẩm trước khi tạo mới hoặc cập nhật.
function kiemTraDuLieuSanPham(body, partial = false) {
  const errors = [];

  if (!partial || body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      errors.push("Tên sản phẩm là bắt buộc");
    }
  }

  if (!partial || body.price !== undefined) {
    if (
      body.price === "" ||
      body.price === undefined ||
      !Number.isFinite(Number(body.price)) ||
      Number(body.price) < 0
    ) {
      errors.push("Giá sản phẩm phải là số không âm");
    }
  }

  if (!partial || body.category !== undefined) {
    if (typeof body.category !== "string" || !body.category.trim()) {
      errors.push("Danh mục là bắt buộc");
    }
  }

  if (body.description !== undefined && typeof body.description !== "string") {
    errors.push("Mô tả phải là chuỗi ký tự");
  }

  if (body.image !== undefined && typeof body.image !== "string") {
    errors.push("Đường dẫn ảnh phải là chuỗi ký tự");
  } else if (body.image !== undefined && !duongDanAnhSanPhamHopLe(body.image)) {
    errors.push("Đường dẫn ảnh phải là tên tệp, đường dẫn ảnh sản phẩm nội bộ hoặc URL HTTP(S) hợp lệ");
  }

  if (body.product_details !== undefined) {
    const detailResult = kiemTraChiTietSanPham(body.product_details);
    if (detailResult.error) errors.push(detailResult.error);
  }

  if (body.stock !== undefined) {
    if (
      body.stock === "" ||
      !Number.isInteger(Number(body.stock)) ||
      Number(body.stock) < 0
    ) {
      errors.push("Tồn kho phải là số nguyên không âm");
    }
  }

  for (const field of ["featured", "active"]) {
    if (
      body[field] !== undefined &&
      typeof body[field] !== "boolean" &&
      body[field] !== 0 &&
      body[field] !== 1
    ) {
      errors.push(`${field} phải là true hoặc false`);
    }
  }

  return errors;
}

// Kiểm tra đường dẫn ảnh trước khi dùng cho sản phẩm.
function duongDanAnhSanPhamHopLe(value) {
  if (typeof value !== "string" || value.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(value)) return false;
  const image = value.trim();
  if (!image) return true;
  if (/^https?:\/\//i.test(image)) {
    try {
      const url = new URL(image);
      return !url.username && !url.password;
    } catch {
      return false;
    }
  }
  if (image.split(/[/?#]/).includes("..")) return false;
  return /^[\p{L}\p{N}_ .()'-]+\.(?:jpe?g|png|webp|gif)$/iu.test(image) ||
    /^\/?(?:images|uploads)\/products\/[\p{L}\p{N}_ .()'-]+\.(?:jpe?g|png|webp|gif)$/iu.test(image);
}

// Lấy giá trị đã chuẩn hóa để ghi sản phẩm vào cơ sở dữ liệu.
function layGiaTriSanPham(body) {
  return {
    name: body.name.trim(),
    description: body.description ?? "",
    price: Number(body.price),
    category: body.category.trim(),
    image: body.image ?? "",
    stock: body.stock === undefined ? 0 : Number(body.stock),
    featured: body.featured === true || body.featured === 1,
    active:
      body.active === undefined
        ? true
        : body.active === true || body.active === 1,
  };
}

const allowedFields = [
  "name",
  "description",
  "price",
  "category",
  "image",
  "stock",
  "featured",
  "active",
];

// Kiểm tra dữ liệu địa chỉ
// Kiểm tra và chuẩn hóa dữ liệu địa chỉ nhận hàng.
function kiemTraDuLieuDiaChi(body) {
  if (
    typeof body.recipient_name !== "string" ||
    !body.recipient_name.trim() ||
    body.recipient_name.trim().length > 100
  ) {
    return "Tên người nhận không hợp lệ";
  }

  if (
    typeof body.phone !== "string" ||
    !body.phone.trim() ||
    body.phone.trim().length > 20
  ) {
    return "Số điện thoại không hợp lệ";
  }

  if (typeof body.address !== "string" || !body.address.trim()) {
    return "Địa chỉ không được để trống";
  }

  if (
    body.is_default !== undefined &&
    typeof body.is_default !== "boolean" &&
    body.is_default !== 0 &&
    body.is_default !== 1
  ) {
    return "Trạng thái mặc định không hợp lệ";
  }

  if (body.delivery_note != null &&
    (typeof body.delivery_note !== "string" || body.delivery_note.trim().length > 500)) {
    return "Ghi chú giao hàng không hợp lệ";
  }

  return kiemTraToaDo(body);
}

const ORDER_STATUSES = new Set([
  "pending_confirmation",
  "confirmed",
  "preparing",
  "shipping",
  "completed",
  "cancelled",
]);

const gioiHanDangKy = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req) => req.ip || req.socket.remoteAddress || "unknown",
});
const gioiHanDangNhap = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 120,
  keyGenerator: (req) => req.ip || req.socket.remoteAddress || "unknown",
});
const gioiHanYeuCauOtp = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 3,
  keyGenerator: (req) => req.user?.id,
});
const gioiHanXacMinhOtp = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req) => req.user?.id,
});

// Mang mã lỗi nghiệp vụ từ khối xử lý đến nơi tạo phản hồi HTTP.
class LoiApiDonHang extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Đọc số nguyên dương và báo lỗi theo tên trường hiển thị.
function docSoNguyenDuong(value, fieldName) {
  const normalized = typeof value === "string" ? value.trim() : value;
  if (
    (typeof normalized !== "number" && !/^\d+$/.test(String(normalized))) ||
    !Number.isSafeInteger(Number(normalized)) ||
    Number(normalized) < 1
  ) {
    throw new LoiApiDonHang(400, `${fieldName} không hợp lệ`);
  }
  return Number(normalized);
}

// Quy đổi tiền sang số nguyên xu để tránh sai số dấu phẩy động.
function doiSangSoTienXu(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw new Error("Giá sản phẩm trong database không hợp lệ");
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0"));
}

// Chuyển số xu nguyên về giá trị tiền dùng trong phản hồi.
function doiTuSoTienXu(cents) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

// Đưa mã voucher về dạng dùng chung khi tra cứu.
function chuanHoaMaVoucher(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new LoiApiDonHang(400, "Mã giảm giá không hợp lệ");
  const code = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code)) {
    throw new LoiApiDonHang(400, "Mã giảm giá chỉ gồm chữ, số, gạch ngang hoặc gạch dưới (3–40 ký tự)");
  }
  return code;
}

// Tính mức giảm theo loại ưu đãi và giới hạn áp dụng.
function tinhSoTienGiam(voucher, subtotalCents) {
  if (subtotalCents < doiSangSoTienXu(voucher.minimum_subtotal)) {
    throw new LoiApiDonHang(409, `Đơn hàng tối thiểu ${Number(voucher.minimum_subtotal).toLocaleString("vi-VN")}đ để sử dụng mã này`);
  }
  let discountCents;
  if (voucher.discount_type === "percentage") {
    discountCents = (subtotalCents * doiSangSoTienXu(voucher.discount_value)) / 10000n;
    if (voucher.maximum_discount != null) {
      const cap = doiSangSoTienXu(voucher.maximum_discount);
      if (discountCents > cap) discountCents = cap;
    }
  } else {
    discountCents = doiSangSoTienXu(voucher.discount_value);
  }
  if (discountCents <= 0n) throw new LoiApiDonHang(409, "Giá trị đơn hàng chưa tạo được mức giảm tối thiểu");
  return discountCents > subtotalCents ? subtotalCents : discountCents;
}

// Đối chiếu điều kiện voucher với tài khoản, đơn và thời điểm hiện tại.
async function kiemTraVoucher(connection, code, subtotalCents, lock = false, customerId = null) {
  if (!coBangVoucher || !coCotVoucherDonHang || !coCotTrangThaiLuotVoucher || !coCotMetadataVoucher) {
    throw new LoiApiDonHang(503, "Chức năng mã giảm giá chưa được kích hoạt trong cơ sở dữ liệu");
  }
  const [rows] = await connection.execute(
    `SELECT id, code, campaign_name, description, discount_type, discount_value,
            minimum_subtotal, maximum_discount, quantity_limit, used_count,
            per_customer_limit,
            starts_at, ends_at, is_active,
            starts_at <= UTC_TIMESTAMP() AS has_started,
            ends_at >= UTC_TIMESTAMP() AS has_not_ended
     FROM vouchers WHERE code = ? ${lock ? "FOR UPDATE" : ""}`,
    [code],
  );
  const voucher = rows[0];
  if (!voucher) throw new LoiApiDonHang(404, "Mã giảm giá không tồn tại");
  if (!voucher.is_active) throw new LoiApiDonHang(409, "Mã giảm giá đang tạm ngừng");
  if (!voucher.has_started) throw new LoiApiDonHang(409, "Mã giảm giá chưa đến thời gian sử dụng");
  if (!voucher.has_not_ended) throw new LoiApiDonHang(409, "Mã giảm giá đã hết hạn");
  if (Number(voucher.used_count) >= Number(voucher.quantity_limit)) {
    throw new LoiApiDonHang(409, "Mã giảm giá đã hết lượt sử dụng");
  }
  if (voucher.per_customer_limit != null && customerId == null) {
    throw new LoiApiDonHang(409, "Vui lòng đăng nhập để sử dụng mã có giới hạn lượt theo khách hàng");
  }
  if (customerId != null && voucher.per_customer_limit != null) {
    const [[usage]] = await connection.execute(
      `SELECT COUNT(*) AS total FROM voucher_redemptions
       WHERE voucher_id = ? AND customer_id = ? AND usage_status <> 'released'`,
      [voucher.id, customerId],
    );
    if (Number(usage.total) >= Number(voucher.per_customer_limit)) {
      throw new LoiApiDonHang(409, "Bạn đã sử dụng hết số lượt cho phép của mã giảm giá này");
    }
  }
  return { voucher, discountCents: tinhSoTienGiam(voucher, subtotalCents) };
}

// Chuẩn hóa một dòng hàng lưu tại thời điểm khách đặt đơn.
function chuanHoaChiTietDonHang(row) {
  let optionSnapshot = row.variant_options_snapshot || null;
  if (typeof optionSnapshot === "string") {
    try {
      optionSnapshot = JSON.parse(optionSnapshot);
    } catch {
      optionSnapshot = null;
    }
  }
  return {
    id: String(row.id),
    product_id: row.product_id === null ? null : Number(row.product_id),
    product_name: row.product_name,
    product_category: row.product_category,
    product_image: row.product_image,
    unit_price: Number(row.unit_price),
    quantity: Number(row.quantity),
    line_total: Number(row.line_total),
    item_type: row.item_type || "product",
    variant_id: row.variant_id == null ? null : Number(row.variant_id),
    variant_sku: row.variant_sku_snapshot || null,
    variant_name_snapshot: row.variant_name_snapshot || null,
    variant_options: Array.isArray(optionSnapshot) ? optionSnapshot : null,
  };
}

// Số bán, giá trị đơn và quyền đánh giá dùng cùng điều kiện hoàn thành.
function completedSalesCondition(alias = "") {
  const column = alias ? alias + "." : "";
  return `${column}status = 'completed' AND ${column}created_at <= CURRENT_TIMESTAMP`;
}

// TIMESTAMP được đọc theo epoch để giờ đặt không phụ thuộc múi giờ của tiến trình Node.js.
function orderTimingColumns(alias = "", includeCompletion = false) {
  const column = alias ? alias + "." : "";
  const timing = `UNIX_TIMESTAMP(${column}created_at) AS order_created_seconds`;
  if (!includeCompletion || !orderCompletionAuditReady) return timing;
  const order = alias || "orders";
  return `${timing}, (SELECT UNIX_TIMESTAMP(oc.completed_at) FROM order_completion_dates oc
    WHERE oc.order_id = ${order}.id AND ${order}.status = 'completed'
      AND oc.completed_at BETWEEN ${order}.created_at AND CURRENT_TIMESTAMP(6)
    ) AS order_completed_seconds`;
}

// Chuẩn hóa mốc thời gian đơn để frontend dựng tiến trình.
function serializeOrderTiming(row) {
  const fromEpoch = (value) => new Date(Number(value) * 1000).toISOString();
  const createdAt = row.order_created_seconds == null ? row.created_at : fromEpoch(row.order_created_seconds);
  const completedAt = row.order_completed_seconds == null ? null : fromEpoch(row.order_completed_seconds);
  return {
    created_at: createdAt,
    completed_at: completedAt,
  };
}

function chuanHoaViTriGiaoHang(row) {
  const latitude = row.shipping_latitude ?? row.latitude ?? null;
  const longitude = row.shipping_longitude ?? row.longitude ?? null;
  const valid = latitude !== null && longitude !== null && !kiemTraToaDo({ latitude, longitude });
  return {
    shipping_latitude: valid ? Number(latitude) : null,
    shipping_longitude: valid ? Number(longitude) : null,
    shipping_ward_name: row.shipping_ward_name ?? row.ward_name ?? null,
    shipping_province_name: row.shipping_province_name ?? row.province_name ?? null,
    delivery_note: row.delivery_note || null,
  };
}

// Chuẩn hóa đơn và danh sách chi tiết theo hợp đồng API.
function chuanHoaDonHang(row, items = []) {
  return {
    id: String(row.id),
    user_address_id:
      row.user_address_id === null ? null : Number(row.user_address_id),
    recipient_name: row.recipient_name,
    recipient_phone: row.recipient_phone,
    shipping_address: row.shipping_address,
    ...chuanHoaViTriGiaoHang(row),
    subtotal: Number(row.subtotal),
    shipping_fee: row.shipping_fee === null ? null : Number(row.shipping_fee),
    shipping_region_code: row.shipping_region_code || null,
    shipping_region_name: row.shipping_region_name || null,
    total_amount: Number(row.total_amount),
    voucher_id: row.voucher_id == null ? null : Number(row.voucher_id),
    voucher_code: row.voucher_code || null,
    voucher_campaign_name: row.voucher_campaign_name || null,
    voucher_discount_type: row.voucher_discount_type || null,
    voucher_discount_value: row.voucher_discount_value == null ? null : Number(row.voucher_discount_value),
    discount_amount: Number(row.discount_amount || 0),
    status: row.status,
    payment_method: row.payment_method || null,
    payment_status: row.payment_status || "pending",
    ...serializeOrderTiming(row),
    updated_at: row.updated_at,
    ...(row.review_eligible === undefined ? {} : { review_eligible: Boolean(row.review_eligible) }),
    items,
  };
}

// Lấy chi tiết cho một hoặc nhiều đơn bằng kết nối hiện tại.
async function layChiTietDonHang(connection, orderIds) {
  if (!orderIds.length) return new Map();
  const placeholders = orderIds.map(() => "?").join(",");
  const variantColumns = coCotVariantOrderItem
    ? `, item_type, variant_id, variant_sku_snapshot, variant_options_snapshot${coCotVariantNameSnapshot ? ", variant_name_snapshot" : ""}`
    : "";
  const [rows] = await connection.execute(
    `SELECT id, order_id, product_id, product_name, product_category,
            product_image, unit_price, quantity, line_total${variantColumns}
     FROM order_items
     WHERE order_id IN (${placeholders})
     ORDER BY id ASC`,
    orderIds,
  );
  const grouped = new Map();
  for (const row of rows) {
    const key = String(row.order_id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(chuanHoaChiTietDonHang(row));
  }
  return grouped;
}

// Đọc tùy chọn Variant theo lô trong transaction checkout, giữ thứ tự snapshot.
async function layAnhChupTuyChonVariant(connection, variantIds) {
  const grouped = new Map();
  if (!variantIds.length) return grouped;
  const [rows] = await connection.execute(
    `SELECT mapping.variant_id, option_group.id AS group_id, option_group.name AS name,
            option_values.id AS value_id, option_values.value AS value
     FROM product_variant_option_values mapping
     INNER JOIN product_option_groups option_group ON option_group.id = mapping.option_group_id
     INNER JOIN product_option_values option_values ON option_values.id = mapping.option_value_id
     WHERE mapping.variant_id IN (${variantIds.map(() => "?").join(",")})
     ORDER BY mapping.variant_id, option_group.sort_order, option_group.id`,
    variantIds,
  );
  for (const row of rows) {
    const id = Number(row.variant_id);
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push({
      group_id: Number(row.group_id),
      name: row.name,
      value_id: Number(row.value_id),
      value: row.value,
    });
  }
  return grouped;
}

// Đồng bộ địa chỉ mặc định vào phần hồ sơ tương thích cũ.
async function dongBoDiaChiMacDinhVaoHoSo(connection, userId, address) {
  await connection.execute("UPDATE users SET address = ? WHERE id = ?", [
    address || null,
    userId,
  ]);
}

// API KIỂM TRA BACKEND

// Trả phản hồi kiểm tra HTTP đơn giản, độc lập với kiểm tra kết nối MySQL.
app.get("/api/hello", (req, res) => {
  res.json({
    success: true,
    message: "Backend Ánh Nguyệt đang hoạt động!",
  });
});

// Xác nhận kết nối MySQL và trạng thái các điều kiện schema dùng lúc khởi động.
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");

    res.json({
      success: true,
      database: "connected",
      databaseName: DATABASE_NAME,
      checkout_schema_ready: Boolean(
        coBangKhuVucVanChuyen && coCotSnapshotKhuVucVanChuyen,
      ),
    });
  } catch (error) {
    console.error("Lỗi kiểm tra MySQL:", error.message);

    res.status(503).json({
      success: false,
      database: "disconnected",
    });
  }
});

// API TÀI KHOẢN

// Đăng ký
app.post("/api/auth/register", gioiHanDangKy, async (req, res) => {
  try {
    const { full_name, email, password, phone, address } = req.body;

    if (
      typeof full_name !== "string" ||
      !full_name.trim() ||
      full_name.trim().length > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Họ tên không hợp lệ hoặc vượt quá 100 ký tự",
      });
    }

    if (
      typeof email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Địa chỉ email không hợp lệ",
      });
    }

    if (typeof password !== "string" || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Mật khẩu phải có ít nhất 6 ký tự",
      });
    }

    if (password.length > 72) {
      return res.status(400).json({
        success: false,
        message: "Mật khẩu không được vượt quá 72 ký tự",
      });
    }

    if (
      phone !== undefined &&
      phone !== null &&
      (typeof phone !== "string" || phone.length > 20)
    ) {
      return res.status(400).json({
        success: false,
        message: "Số điện thoại không hợp lệ",
      });
    }

    if (
      address !== undefined &&
      address !== null &&
      typeof address !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Địa chỉ không hợp lệ",
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const [existingUsers] = await pool.execute(
      "SELECT id FROM users WHERE email = ?",
      [normalizedEmail],
    );

    if (existingUsers.length > 0) {
      return res.status(409).json({
        success: false,
        message: "Email này đã được sử dụng",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const [result] = await pool.execute(
      `INSERT INTO users
        (full_name, email, password, phone, address)
       VALUES (?, ?, ?, ?, ?)`,
      [
        full_name.trim(),
        normalizedEmail,
        hashedPassword,
        phone?.trim() || null,
        address?.trim() || null,
      ],
    );

    const [rows] = await pool.execute("SELECT * FROM users WHERE id = ?", [
      result.insertId,
    ]);

    res.status(201).json({
      success: true,
      message: "Đăng ký tài khoản thành công",
      user: chuanHoaNguoiDung(rows[0]),
    });
  } catch (error) {
    console.error("Lỗi đăng ký:", error.message);

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        success: false,
        message: "Email này đã được sử dụng",
      });
    }

    res.status(500).json({
      success: false,
      message: "Không thể đăng ký tài khoản",
    });
  }
});

// Đăng nhập
app.post("/api/auth/login", gioiHanDangNhap, async (req, res) => {
  try {
    const { email, password } = req.body;

    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({
        success: false,
        message: "Vui lòng nhập email và mật khẩu",
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const [rows] = await pool.execute("SELECT * FROM users WHERE email = ?", [
      normalizedEmail,
    ]);

    if (!rows.length) {
      return res.status(401).json({
        success: false,
        message: "Email hoặc mật khẩu không chính xác",
      });
    }

    const userRow = rows[0];

    if (userRow.role === "employee" && coCotTrangThaiNguoiDung && !userRow.is_active) {
      return res.status(403).json({ success: false, message: "Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên." });
    }

    const passwordMatches = await bcrypt.compare(password, userRow.password);

    if (!passwordMatches) {
      return res.status(401).json({
        success: false,
        message: "Email hoặc mật khẩu không chính xác",
      });
    }

    const user = chuanHoaNguoiDung(userRow);
    const token = taoToken(user, userRow.session_version);

    res.json({
      success: true,
      message: "Đăng nhập thành công",
      token,
      user,
    });
  } catch (error) {
    console.error("Lỗi đăng nhập:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể đăng nhập",
    });
  }
});

// Lấy thông tin tài khoản
app.get("/api/auth/me", xacThucToken, async (req, res) => {
  try {
    const [rows] = await pool.execute("SELECT * FROM users WHERE id = ?", [
      req.user.id,
    ]);

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        message: "Không tìm thấy tài khoản",
      });
    }

    res.json({
      success: true,
      user: chuanHoaNguoiDung(rows[0]),
    });
  } catch (error) {
    console.error("Lỗi lấy thông tin tài khoản:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể lấy thông tin tài khoản",
    });
  }
});

// Cập nhật thông tin tài khoản và đồng bộ địa chỉ
app.put("/api/auth/me", xacThucToken, async (req, res) => {
  const connection = await pool.getConnection();

  try {
    const { full_name, phone, address } = req.body;

    if (
      full_name !== undefined &&
      (typeof full_name !== "string" ||
        !full_name.trim() ||
        full_name.trim().length > 100)
    ) {
      return res.status(400).json({
        success: false,
        message: "Họ tên không hợp lệ",
      });
    }

    if (
      phone !== undefined &&
      phone !== null &&
      (typeof phone !== "string" || phone.length > 20)
    ) {
      return res.status(400).json({
        success: false,
        message: "Số điện thoại không hợp lệ",
      });
    }

    if (
      address !== undefined &&
      address !== null &&
      typeof address !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Địa chỉ không hợp lệ",
      });
    }

    const updates = [];
    const values = [];

    if (full_name !== undefined) {
      updates.push("full_name = ?");
      values.push(full_name.trim());
    }

    if (phone !== undefined) {
      updates.push("phone = ?");
      values.push(phone?.trim() || null);
    }

    if (address !== undefined) {
      updates.push("address = ?");
      values.push(address?.trim() || null);
    }

    if (!updates.length) {
      return res.status(400).json({
        success: false,
        message: "Không có thông tin cần cập nhật",
      });
    }

    await connection.beginTransaction();

    const [userRows] = await connection.execute(
      `SELECT id, full_name, phone, address
       FROM users WHERE id = ? FOR UPDATE`,
      [req.user.id],
    );

    if (!userRows.length) {
      await connection.rollback();

      return res.status(404).json({
        success: false,
        message: "Không tìm thấy tài khoản",
      });
    }

    const currentUser = userRows[0];

    values.push(req.user.id);

    await connection.execute(
      `UPDATE users SET ${updates.join(", ")} WHERE id = ?`,
      values,
    );

    if (address !== undefined && address?.trim()) {
      const [defaultRows] = await connection.execute(
        `SELECT id
         FROM user_addresses
         WHERE user_id = ? AND is_default = TRUE
         LIMIT 1`,
        [req.user.id],
      );

      if (defaultRows.length) {
        await connection.execute(
          `UPDATE user_addresses
           SET address = ?
           WHERE id = ? AND user_id = ?`,
          [address.trim(), defaultRows[0].id, req.user.id],
        );
      } else if (phone?.trim() || currentUser.phone) {
        const recipientPhone = phone?.trim() || currentUser.phone;

        await connection.execute(
          `UPDATE user_addresses
           SET is_default = FALSE
           WHERE user_id = ?`,
          [req.user.id],
        );

        await connection.execute(
          `INSERT INTO user_addresses
            (user_id, recipient_name, phone, address, is_default)
           VALUES (?, ?, ?, ?, TRUE)`,
          [
            req.user.id,
            full_name?.trim() || currentUser.full_name,
            recipientPhone,
            address.trim(),
          ],
        );
      }
    }

    const [rows] = await connection.execute(
      "SELECT * FROM users WHERE id = ?",
      [req.user.id],
    );

    await connection.commit();

    res.json({
      success: true,
      message: "Cập nhật thông tin thành công",
      user: chuanHoaNguoiDung(rows[0]),
    });
  } catch (error) {
    await connection.rollback();

    console.error("Lỗi cập nhật tài khoản:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể cập nhật thông tin tài khoản",
    });
  } finally {
    connection.release();
  }
});

// API ĐỔI MẬT KHẨU BẰNG OTP

registerPasswordRecovery(app, {
  pool,
  isReady: () => coCotPhienDangNhap && coCotTrangThaiNguoiDung,
  sendOtp: guiMaKhoiPhucMatKhau,
  reportError(error) {
    console.error("Lỗi khôi phục mật khẩu:", maLoiEmail(error));
  },
});

// Bước 1: Kiểm tra mật khẩu hiện tại và gửi OTP
app.post(
  "/api/auth/change-password/request-otp",
  xacThucToken,
  gioiHanYeuCauOtp,
  async (req, res) => {
    try {
      const { current_password, new_password, confirm_password } = req.body;

      if (
        typeof current_password !== "string" ||
        !current_password ||
        typeof new_password !== "string" ||
        typeof confirm_password !== "string"
      ) {
        return res.status(400).json({
          success: false,
          message: "Vui lòng nhập đầy đủ thông tin mật khẩu",
        });
      }

      if (new_password.length < 8) {
        return res.status(400).json({
          success: false,
          message: "Mật khẩu mới phải có ít nhất 8 ký tự",
        });
      }

      if (new_password.length > 72) {
        return res.status(400).json({
          success: false,
          message: "Mật khẩu mới không được vượt quá 72 ký tự",
        });
      }

      if (new_password !== confirm_password) {
        return res.status(400).json({
          success: false,
          message: "Mật khẩu xác nhận không khớp",
        });
      }

      const [users] = await pool.execute(
        "SELECT id, email, password FROM users WHERE id = ?",
        [req.user.id],
      );

      if (!users.length) {
        return res.status(404).json({
          success: false,
          message: "Không tìm thấy tài khoản",
        });
      }

      const user = users[0];

      const passwordMatches = await bcrypt.compare(
        current_password,
        user.password,
      );

      if (!passwordMatches) {
        return res.status(400).json({
          success: false,
          message: "Mật khẩu hiện tại không chính xác",
        });
      }

      const isSamePassword = await bcrypt.compare(new_password, user.password);

      if (isSamePassword) {
        return res.status(400).json({
          success: false,
          message: "Mật khẩu mới phải khác mật khẩu hiện tại",
        });
      }

      if (!user.email) {
        return res.status(400).json({
          success: false,
          message: "Tài khoản chưa có địa chỉ email",
        });
      }

      const key = "change-password:" + req.user.id;
      const newPasswordHash = await bcrypt.hash(new_password, 12);
      const { otp, challenge } = issueOtp(key);
      challenge.newPasswordHash = newPasswordHash;
      challenge.currentPasswordHash = user.password;
      passwordOtpStore.set(key, challenge);

      try {
        const transporter = taoBoGoiThu();

        await transporter.sendMail({
          from: diaChiGuiThu(),
          to: user.email,
          subject: "Mã xác nhận đổi mật khẩu - Ánh Nguyệt",
          text:
            `Xin chào,\n\n` +
            `Mã OTP để xác nhận đổi mật khẩu của bạn là: ${otp}\n\n` +
            `Mã có hiệu lực trong 5 phút.\n` +
            `Vui lòng không chia sẻ mã này với bất kỳ ai.\n\n` +
            `Trân trọng,\nÁnh Nguyệt`,
          html: `
            <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#342747">
              <h2 style="color:#8056a8">Ánh Nguyệt</h2>
              <h3>Xác nhận đổi mật khẩu</h3>
              <p>Xin chào,</p>
              <p>Mã OTP xác nhận đổi mật khẩu của bạn là:</p>
              <div style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#8056a8;padding:18px 0">
                ${otp}
              </div>
              <p>Mã có hiệu lực trong <strong>5 phút</strong>.</p>
              <p>Vui lòng không chia sẻ mã này với bất kỳ ai.</p>
              <hr style="border:none;border-top:1px solid #eee">
              <p style="color:#888;font-size:12px">
                Email tự động từ hệ thống Ánh Nguyệt. Vui lòng không trả lời email này.
              </p>
            </div>
          `,
        });
      } catch (mailError) {
        if (passwordOtpStore.get(key) === challenge) passwordOtpStore.delete(key);

        console.error("Lỗi gửi email OTP:", maLoiEmail(mailError));

        return res.status(500).json({
          success: false,
          message:
            "Không thể gửi mã OTP. Vui lòng kiểm tra cấu hình email trong server/.env",
        });
      }

      res.json({
        success: true,
        message: "Mã OTP đã được gửi đến email đăng ký của bạn",
      });
    } catch (error) {
      console.error("Lỗi yêu cầu OTP đổi mật khẩu:", error.message);

      res.status(500).json({
        success: false,
        message: "Không thể gửi mã OTP",
      });
    }
  },
);

// Bước 2: Xác nhận OTP và cập nhật mật khẩu
app.post(
  "/api/auth/change-password/verify-otp",
  xacThucToken,
  gioiHanXacMinhOtp,
  async (req, res) => {
    try {
      const { otp } = req.body;

      if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({
          success: false,
          message: "Vui lòng nhập mã OTP gồm 6 chữ số",
        });
      }

      const key = "change-password:" + req.user.id;
      const otpData = passwordOtpStore.get(key);

      if (!otpData) {
        return res.status(400).json({
          success: false,
          message: "Không tìm thấy mã OTP. Vui lòng yêu cầu gửi mã mới",
        });
      }

      if (Date.now() >= otpData.expiresAt) {
        passwordOtpStore.delete(key);

        return res.status(400).json({
          success: false,
          message: "Mã OTP đã hết hạn. Vui lòng yêu cầu gửi mã mới",
        });
      }

      if (otpData.attempts >= MAX_ATTEMPTS) {
        passwordOtpStore.delete(key);

        return res.status(400).json({
          success: false,
          message:
            "Bạn đã nhập sai OTP quá số lần cho phép. Vui lòng gửi mã mới",
        });
      }

      if (!matchesOtp(key, otpData, otp)) {
        otpData.attempts += 1;

        if (otpData.attempts >= MAX_ATTEMPTS) {
          passwordOtpStore.delete(key);
        }

        return res.status(400).json({
          success: false,
          message: "Mã OTP không chính xác",
        });
      }

      // OTP đổi mật khẩu đang chờ không ghi đè lên mật khẩu vừa được đặt lại.
      const passwordUpdate = coCotDoiMatKhauLanDau
        ? "UPDATE users SET password = ?, must_change_password = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND BINARY password = BINARY ?"
        : "UPDATE users SET password = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND BINARY password = BINARY ?";
      const [result] = await pool.execute(passwordUpdate, [otpData.newPasswordHash, req.user.id, otpData.currentPasswordHash]);

      if (result.affectedRows === 0) {
        if (passwordOtpStore.get(key) === otpData) passwordOtpStore.delete(key);

        return res.status(404).json({
          success: false,
          message: "Không tìm thấy tài khoản để cập nhật mật khẩu",
        });
      }

      if (passwordOtpStore.get(key) === otpData) passwordOtpStore.delete(key);

      res.json({
        success: true,
        message: "Đổi mật khẩu thành công",
      });
    } catch (error) {
      console.error("Lỗi xác nhận OTP:", error.message);

      res.status(500).json({
        success: false,
        message: "Không thể xác nhận OTP và đổi mật khẩu",
      });
    }
  },
);

// API ẢNH ĐẠI DIỆN

app.post(
  "/api/auth/avatar",
  xacThucToken,
  (req, res, next) => {
    uploadAvatar(req, res, (error) => {
      if (error) {
        let message = error.message;

        if (error instanceof multer.MulterError) {
          if (error.code === "LIMIT_FILE_SIZE") {
            message = "Ảnh đại diện không được vượt quá 5MB";
          } else {
            message = "Không thể tải ảnh lên";
          }
        }

        return res.status(400).json({
          success: false,
          message,
        });
      }

      next();
    });
  },
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Vui lòng chọn ảnh đại diện",
      });
    }

    const newAvatarUrl = `/uploads/avatars/${req.file.filename}`;

    try {
      const imageContent = await fs.promises.readFile(req.file.path);
      if (nhanDangDinhDangAnh(imageContent) !== req.file.mimetype) {
        await xoaAnhDaiDienCu(newAvatarUrl);
        return res.status(400).json({
          success: false,
          message: "Nội dung tệp không khớp định dạng ảnh được hỗ trợ",
        });
      }

      const [existingRows] = await pool.execute(
        "SELECT avatar_url FROM users WHERE id = ?",
        [req.user.id],
      );

      if (!existingRows.length) {
        await xoaAnhDaiDienCu(newAvatarUrl);

        return res.status(404).json({
          success: false,
          message: "Không tìm thấy tài khoản",
        });
      }

      const oldAvatarUrl = existingRows[0].avatar_url;

      await pool.execute("UPDATE users SET avatar_url = ? WHERE id = ?", [
        newAvatarUrl,
        req.user.id,
      ]);

      const [rows] = await pool.execute("SELECT * FROM users WHERE id = ?", [
        req.user.id,
      ]);

      if (oldAvatarUrl && oldAvatarUrl !== newAvatarUrl) {
        await xoaAnhDaiDienCu(oldAvatarUrl);
      }

      res.json({
        success: true,
        message: "Cập nhật ảnh đại diện thành công",
        avatar_url: newAvatarUrl,
        user: chuanHoaNguoiDung(rows[0]),
      });
    } catch (error) {
      // Chỉ xóa nếu lần ghi tài khoản chưa liên kết ảnh mới.
      await xoaAnhDaiDienCu(newAvatarUrl);

      console.error("Lỗi upload ảnh đại diện:", error.message);

      res.status(500).json({
        success: false,
        message: "Không thể cập nhật ảnh đại diện",
      });
    }
  },
);

// API QUẢN LÝ ĐỊA CHỈ

// Lấy danh sách địa chỉ
app.get("/api/auth/addresses", xacThucToken, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT *
       FROM user_addresses
       WHERE user_id = ?
       ORDER BY is_default DESC, created_at DESC`,
      [req.user.id],
    );

    res.json({
      success: true,
      count: rows.length,
      data: rows.map(chuanHoaDiaChi),
    });
  } catch (error) {
    console.error("Lỗi lấy danh sách địa chỉ:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể lấy danh sách địa chỉ",
    });
  }
});

// Thêm địa chỉ
app.post("/api/auth/addresses", xacThucToken, async (req, res) => {
  const validationError = kiemTraDuLieuDiaChi(req.body);

  if (validationError) {
    return res.status(400).json({
      success: false,
      message: validationError,
    });
  }

  if (!coCotDiaChiGiaoHangMoRong && req.body.delivery_note?.trim()) {
    return res.status(503).json({
      success: false,
      message: "Hệ thống chưa hỗ trợ lưu ghi chú giao hàng vào địa chỉ.",
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [existingRows] = await connection.execute(
      "SELECT id FROM user_addresses WHERE user_id = ?",
      [req.user.id],
    );

    const shouldBeDefault =
      req.body.is_default === true ||
      req.body.is_default === 1 ||
      existingRows.length === 0;

    if (shouldBeDefault) {
      await connection.execute(
        "UPDATE user_addresses SET is_default = FALSE WHERE user_id = ?",
        [req.user.id],
      );
    }

    const addressMetadata = resolveAddressMetadata(req.body);
    const [result] = coCotDiaChiGiaoHangMoRong
      ? await connection.execute(
          `INSERT INTO user_addresses
            (user_id, recipient_name, phone, address, province_name, ward_name, delivery_note,
             is_default, latitude, longitude)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            req.user.id,
            req.body.recipient_name.trim(),
            req.body.phone.trim(),
            req.body.address.trim(),
            addressMetadata.province_name,
            addressMetadata.ward_name,
            addressMetadata.delivery_note,
            shouldBeDefault,
            req.body.latitude ?? null,
            req.body.longitude ?? null,
          ],
        )
      : await connection.execute(
          `INSERT INTO user_addresses
            (user_id, recipient_name, phone, address,
             is_default, latitude, longitude)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            req.user.id,
            req.body.recipient_name.trim(),
            req.body.phone.trim(),
            req.body.address.trim(),
            shouldBeDefault,
            req.body.latitude ?? null,
            req.body.longitude ?? null,
          ],
        );

    if (shouldBeDefault) {
      await dongBoDiaChiMacDinhVaoHoSo(
        connection,
        req.user.id,
        req.body.address.trim(),
      );
    }

    const [rows] = await connection.execute(
      "SELECT * FROM user_addresses WHERE id = ? AND user_id = ?",
      [result.insertId, req.user.id],
    );

    await connection.commit();

    res.status(201).json({
      success: true,
      message: "Thêm địa chỉ thành công",
      data: chuanHoaDiaChi(rows[0]),
    });
  } catch (error) {
    await connection.rollback();

    console.error("Lỗi thêm địa chỉ:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể thêm địa chỉ",
    });
  } finally {
    connection.release();
  }
});

// Cập nhật địa chỉ
app.put("/api/auth/addresses/:id", xacThucToken, async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({
      success: false,
      message: "ID địa chỉ không hợp lệ",
    });
  }

  const validationError = kiemTraDuLieuDiaChi(req.body);

  if (validationError) {
    return res.status(400).json({
      success: false,
      message: validationError,
    });
  }

  if (!coCotDiaChiGiaoHangMoRong && req.body.delivery_note?.trim()) {
    return res.status(503).json({
      success: false,
      message: "Hệ thống chưa hỗ trợ lưu ghi chú giao hàng vào địa chỉ.",
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [existingRows] = await connection.execute(
      "SELECT * FROM user_addresses WHERE id = ? AND user_id = ?",
      [id, req.user.id],
    );

    if (!existingRows.length) {
      await connection.rollback();

      return res.status(404).json({
        success: false,
        message: "Không tìm thấy địa chỉ",
      });
    }

    const oldAddress = existingRows[0];

    const shouldBeDefault =
      req.body.is_default === undefined
        ? Boolean(oldAddress.is_default)
        : req.body.is_default === true || req.body.is_default === 1;

    const latitude =
      req.body.latitude === undefined ? oldAddress.latitude : req.body.latitude;

    const longitude =
      req.body.longitude === undefined
        ? oldAddress.longitude
        : req.body.longitude;

    if (shouldBeDefault) {
      await connection.execute(
        "UPDATE user_addresses SET is_default = FALSE WHERE user_id = ?",
        [req.user.id],
      );
    }

    if (coCotDiaChiGiaoHangMoRong) {
      const addressMetadata = resolveAddressMetadata(req.body, oldAddress);
      await connection.execute(
        `UPDATE user_addresses
         SET recipient_name = ?, phone = ?, address = ?, province_name = ?, ward_name = ?,
             delivery_note = ?, is_default = ?, latitude = ?, longitude = ?
         WHERE id = ? AND user_id = ?`,
        [
          req.body.recipient_name.trim(),
          req.body.phone.trim(),
          req.body.address.trim(),
          addressMetadata.province_name,
          addressMetadata.ward_name,
          addressMetadata.delivery_note,
          shouldBeDefault,
          latitude,
          longitude,
          id,
          req.user.id,
        ],
      );
    } else {
      await connection.execute(
        `UPDATE user_addresses
         SET recipient_name = ?, phone = ?, address = ?, is_default = ?, latitude = ?, longitude = ?
         WHERE id = ? AND user_id = ?`,
        [
          req.body.recipient_name.trim(),
          req.body.phone.trim(),
          req.body.address.trim(),
          shouldBeDefault,
          latitude,
          longitude,
          id,
          req.user.id,
        ],
      );
    }

    if (shouldBeDefault) {
      await dongBoDiaChiMacDinhVaoHoSo(
        connection,
        req.user.id,
        req.body.address.trim(),
      );
    }

    const [rows] = await connection.execute(
      "SELECT * FROM user_addresses WHERE id = ? AND user_id = ?",
      [id, req.user.id],
    );

    await connection.commit();

    res.json({
      success: true,
      message: "Cập nhật địa chỉ thành công",
      data: chuanHoaDiaChi(rows[0]),
    });
  } catch (error) {
    await connection.rollback();

    console.error("Lỗi cập nhật địa chỉ:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể cập nhật địa chỉ",
    });
  } finally {
    connection.release();
  }
});

// Đặt địa chỉ mặc định
app.patch("/api/auth/addresses/:id/default", xacThucToken, async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({
      success: false,
      message: "ID địa chỉ không hợp lệ",
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [existingRows] = await connection.execute(
      "SELECT * FROM user_addresses WHERE id = ? AND user_id = ?",
      [id, req.user.id],
    );

    if (!existingRows.length) {
      await connection.rollback();

      return res.status(404).json({
        success: false,
        message: "Không tìm thấy địa chỉ",
      });
    }

    await connection.execute(
      "UPDATE user_addresses SET is_default = FALSE WHERE user_id = ?",
      [req.user.id],
    );

    await connection.execute(
      `UPDATE user_addresses
         SET is_default = TRUE
         WHERE id = ? AND user_id = ?`,
      [id, req.user.id],
    );

    await dongBoDiaChiMacDinhVaoHoSo(
      connection,
      req.user.id,
      existingRows[0].address,
    );

    const [rows] = await connection.execute(
      "SELECT * FROM user_addresses WHERE id = ? AND user_id = ?",
      [id, req.user.id],
    );

    await connection.commit();

    res.json({
      success: true,
      message: "Đã đặt địa chỉ mặc định",
      data: chuanHoaDiaChi(rows[0]),
    });
  } catch (error) {
    await connection.rollback();

    console.error("Lỗi đặt địa chỉ mặc định:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể đặt địa chỉ mặc định",
    });
  } finally {
    connection.release();
  }
});

// Xóa địa chỉ
app.delete("/api/auth/addresses/:id", xacThucToken, async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({
      success: false,
      message: "ID địa chỉ không hợp lệ",
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [existingRows] = await connection.execute(
      "SELECT * FROM user_addresses WHERE id = ? AND user_id = ?",
      [id, req.user.id],
    );

    if (!existingRows.length) {
      await connection.rollback();

      return res.status(404).json({
        success: false,
        message: "Không tìm thấy địa chỉ",
      });
    }

    const wasDefault = Boolean(existingRows[0].is_default);

    await connection.execute(
      "DELETE FROM user_addresses WHERE id = ? AND user_id = ?",
      [id, req.user.id],
    );

    if (wasDefault) {
      const [remainingRows] = await connection.execute(
        `SELECT *
           FROM user_addresses
           WHERE user_id = ?
           ORDER BY created_at ASC, id ASC
           LIMIT 1`,
        [req.user.id],
      );

      if (remainingRows.length) {
        await connection.execute(
          `UPDATE user_addresses
             SET is_default = TRUE
             WHERE id = ? AND user_id = ?`,
          [remainingRows[0].id, req.user.id],
        );

        await dongBoDiaChiMacDinhVaoHoSo(
          connection,
          req.user.id,
          remainingRows[0].address,
        );
      } else {
        await dongBoDiaChiMacDinhVaoHoSo(connection, req.user.id, null);
      }
    }

    await connection.commit();

    res.json({
      success: true,
      message: "Xóa địa chỉ thành công",
    });
  } catch (error) {
    await connection.rollback();

    console.error("Lỗi xóa địa chỉ:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể xóa địa chỉ",
    });
  } finally {
    connection.release();
  }
});

// API SẢN PHẨM
// Nhóm tuyến này đọc/cập nhật sản phẩm, danh mục, ảnh chính, gallery và thông tin chi tiết.
// Giá tồn kho tổng phải giữ tương thích với Variant; thay đổi tồn kho được chuyển sang inventory riêng.

// API ĐƠN HÀNG
// Nhóm tuyến này tạo đơn COD, đối chiếu giá/tồn Variant, lưu snapshot và tạo movement tồn kho.
// Trong transaction phải khóa giỏ, sản phẩm/Variant và kiểm tra Idempotency-Key trước khi ghi đơn.

// Giỏ chỉ thuộc về tài khoản đã xác thực. Giá lấy từ dữ liệu sản phẩm.
app.get("/api/cart", xacThucToken, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT p.*, ci.quantity AS cart_quantity
       FROM user_cart_items ci
       INNER JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = ?
       ORDER BY ci.created_at ASC, ci.product_id ASC`,
      [req.user.id],
    );
    res.json({
      success: true,
      count: rows.length,
      data: rows.map((row) => ({
        ...chuanHoaSanPham(row),
        quantity: Number(row.cart_quantity),
      })),
    });
  } catch (error) {
    console.error("Lỗi lấy giỏ hàng tài khoản:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể tải giỏ hàng" });
  }
});

// Đồng bộ giỏ tài khoản sau khi kiểm tra sản phẩm và số lượng ở Backend.
app.put("/api/cart", xacThucToken, async (req, res) => {
  let connection;
  try {
    if (!Array.isArray(req.body?.items) || req.body.items.length > 100) {
      throw new LoiApiDonHang(
        400,
        "Giỏ hàng phải là danh sách tối đa 100 sản phẩm",
      );
    }
    const items = req.body.items.map((item, index) => ({
      productId: docSoNguyenDuong(
        item?.product_id,
        `Mã sản phẩm thứ ${index + 1}`,
      ),
      quantity: docSoNguyenDuong(
        item?.quantity,
        `Số lượng sản phẩm thứ ${index + 1}`,
      ),
    }));
    if (items.some((item) => item.quantity > 1000000)) {
      throw new LoiApiDonHang(400, "Số lượng sản phẩm vượt giới hạn cho phép");
    }
    if (new Set(items.map((item) => item.productId)).size !== items.length) {
      throw new LoiApiDonHang(
        400,
        "Mỗi sản phẩm chỉ được xuất hiện một lần trong giỏ hàng",
      );
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    const productsById = new Map();
    for (const productId of items
      .map((item) => item.productId)
      .sort((a, b) => a - b)) {
      const [rows] = await connection.execute(
        "SELECT * FROM products WHERE id = ? FOR UPDATE",
        [productId],
      );
      if (!rows.length)
        throw new LoiApiDonHang(404, `Không tìm thấy sản phẩm mã ${productId}`);
      if (!rows[0].active) {
        throw new LoiApiDonHang(
          409,
          `Sản phẩm “${rows[0].name}” hiện không kinh doanh`,
        );
      }
      const requested = items.find((item) => item.productId === productId);
      if (Number(rows[0].stock) < requested.quantity) {
        throw new LoiApiDonHang(
          409,
          `Sản phẩm “${rows[0].name}” không đủ tồn kho`,
        );
      }
      productsById.set(productId, rows[0]);
    }

    await connection.execute("DELETE FROM user_cart_items WHERE user_id = ?", [
      req.user.id,
    ]);
    for (const item of items) {
      await connection.execute(
        `INSERT INTO user_cart_items (user_id, product_id, quantity)
         VALUES (?, ?, ?)`,
        [req.user.id, item.productId, item.quantity],
      );
    }
    await connection.commit();

    res.json({
      success: true,
      count: items.length,
      data: items.map((item) => ({
        ...chuanHoaSanPham(productsById.get(item.productId)),
        quantity: item.quantity,
      })),
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch {
        /* Transaction có thể đã kết thúc. */
      }
    }
    if (error instanceof LoiApiDonHang) {
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    }
    console.error("Lỗi lưu giỏ hàng tài khoản:", error.code || "UNKNOWN");
    return res
      .status(500)
      .json({ success: false, message: "Không thể lưu giỏ hàng" });
  } finally {
    connection?.release();
  }
});

// Danh mục là bảng tra cứu bổ sung; sản phẩm vẫn lưu tên danh mục hiện có.
function danhMucTableUnavailable(res) {
  if (coBangDanhMuc) return false;
  res.status(503).json({ success: false, message: "Quản lý danh mục cần áp dụng migration quản trị danh mục trước" });
  return true;
}

// Đọc danh mục phục vụ bảng quản trị.
app.get("/api/admin/categories", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  try {
    const page = req.query.page === undefined ? 1 : docSoNguyenDuong(req.query.page, "Số trang");
    const limit = req.query.limit === undefined ? 50 : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
    if (limit > 100) throw new LoiApiDonHang(400, "Tối đa 100 danh mục mỗi trang");
    const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const filter = query ? "WHERE c.name LIKE ?" : "";
    const params = query ? [`%${query}%`] : [];
    if (!coBangDanhMuc) {
      const productFilter = query ? "WHERE category LIKE ?" : "";
      const productParams = query ? params : [];
      const [[count]] = await pool.execute(`SELECT COUNT(DISTINCT category) AS total FROM products ${productFilter}`, productParams);
      const [rows] = await pool.execute(
        `SELECT NULL AS id, category AS name, NULL AS description, COUNT(*) AS product_count,
          COALESCE(SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END), 0) AS active_product_count
         FROM products ${productFilter} GROUP BY category ORDER BY category ASC LIMIT ? OFFSET ?`,
        [...productParams, limit, (page - 1) * limit],
      );
      return res.json({ success: true, management_enabled: false, data: rows, pagination: { page, limit, total: Number(count.total), total_pages: Math.max(1, Math.ceil(Number(count.total) / limit)) } });
    }
    const [[count]] = await pool.execute(`SELECT COUNT(*) AS total FROM categories c ${filter}`, params);
    const [rows] = await pool.execute(
      `SELECT c.id, c.name, c.description, c.created_at, c.updated_at,
        COUNT(p.id) AS product_count,
        COALESCE(SUM(CASE WHEN p.active = 1 THEN 1 ELSE 0 END), 0) AS active_product_count
       FROM categories c LEFT JOIN products p ON p.category = c.name
       ${filter} GROUP BY c.id, c.name, c.description, c.created_at, c.updated_at
       ORDER BY c.name ASC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit],
    );
    res.json({ success: true, management_enabled: true, data: rows, pagination: { page, limit, total: Number(count.total), total_pages: Math.max(1, Math.ceil(Number(count.total) / limit)) } });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi tải danh mục Admin:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể tải danh mục" });
  }
});

// Kiểm tra thông tin trước khi tạo danh mục.
app.post("/api/admin/categories", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (danhMucTableUnavailable(res)) return;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
  if (!name || name.length > 100 || description.length > 500) return res.status(400).json({ success: false, message: "Tên danh mục hoặc mô tả không hợp lệ" });
  try {
    const [result] = await pool.execute("INSERT INTO categories (name, description) VALUES (?, ?)", [name, description || null]);
    res.status(201).json({ success: true, message: "Đã tạo danh mục", data: { id: Number(result.insertId), name, description: description || null, product_count: 0, active_product_count: 0 } });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Tên danh mục đã tồn tại" });
    console.error("Lỗi tạo danh mục Admin:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể tạo danh mục" });
  }
});

// Cập nhật danh mục xác định theo mã.
app.put("/api/admin/categories/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (danhMucTableUnavailable(res)) return;
  const id = Number(req.params.id);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
  if (!Number.isSafeInteger(id) || id < 1 || !name || name.length > 100 || description.length > 500) return res.status(400).json({ success: false, message: "Thông tin danh mục không hợp lệ" });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[category]] = await connection.execute("SELECT id, name FROM categories WHERE id = ? FOR UPDATE", [id]);
    if (!category) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy danh mục" }); }
    await connection.execute("UPDATE products SET category = ? WHERE category = ?", [name, category.name]);
    await connection.execute("UPDATE categories SET name = ?, description = ? WHERE id = ?", [name, description || null, id]);
    await connection.commit();
    res.json({ success: true, message: "Đã cập nhật danh mục và đồng bộ sản phẩm" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Tên danh mục đã tồn tại" });
    console.error("Lỗi cập nhật danh mục Admin:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể cập nhật danh mục" });
  } finally { connection?.release(); }
});

// Kiểm tra các tham chiếu trước khi xóa danh mục.
app.delete("/api/admin/categories/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (danhMucTableUnavailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã danh mục không hợp lệ" });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[category]] = await connection.execute("SELECT id, name FROM categories WHERE id = ? FOR UPDATE", [id]);
    if (!category) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy danh mục" }); }
    const [[usage]] = await connection.execute("SELECT COUNT(*) AS total FROM products WHERE category = ?", [category.name]);
    if (Number(usage.total) > 0) { await connection.rollback(); return res.status(409).json({ success: false, message: "Danh mục đang được sản phẩm sử dụng; hãy chuyển sản phẩm sang danh mục khác trước" }); }
    await connection.execute("DELETE FROM categories WHERE id = ?", [id]);
    await connection.commit();
    res.json({ success: true, message: "Đã xóa danh mục trống" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi xóa danh mục Admin:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể xóa danh mục" });
  } finally { connection?.release(); }
});

// Nhóm API cấu hình vận chuyển; Admin thiết lập vùng giao và mức phí, COD dùng dữ liệu này lúc tạo đơn.
app.get("/api/admin/shipping", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangCauHinhVanChuyen) return res.status(503).json({ success: false, message: "Cấu hình vận chuyển chưa được khởi tạo trong database" });
  try {
    const [rows] = await pool.execute("SELECT id, flat_fee, updated_at FROM shipping_configuration WHERE id = 1 LIMIT 1");
    return res.json({ success: true, data: rows[0] ? { ...rows[0], flat_fee: rows[0].flat_fee == null ? null : Number(rows[0].flat_fee) } : null, supported: { flat_fee: true, regions: false, methods: ["cod"] } });
  } catch (error) {
    console.error("Lỗi tải cấu hình vận chuyển Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải cấu hình vận chuyển" });
  }
});

// Cập nhật cấu hình phí giao hàng dùng chung cho checkout COD.
app.put("/api/admin/shipping", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangCauHinhVanChuyen) return res.status(503).json({ success: false, message: "Cấu hình vận chuyển chưa được khởi tạo trong database" });
  const value = req.body?.flat_fee;
  if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 9999999999.99 || Math.round(value * 100) !== value * 100)) return res.status(400).json({ success: false, message: "Phí vận chuyển phải là số tiền không âm, tối đa hai chữ số thập phân hoặc để trống" });
  try {
    const [[existing]] = await pool.execute("SELECT id FROM shipping_configuration WHERE id = 1 LIMIT 1");
    if (!existing) return res.status(409).json({ success: false, message: "Chưa có dòng cấu hình vận chuyển; cần kiểm tra migration trước khi cập nhật" });
    await pool.execute("UPDATE shipping_configuration SET flat_fee = ? WHERE id = 1", [value]);
    const [[row]] = await pool.execute("SELECT id, flat_fee, updated_at FROM shipping_configuration WHERE id = 1");
    return res.json({ success: true, message: "Đã lưu cấu hình phí vận chuyển", data: { ...row, flat_fee: row.flat_fee == null ? null : Number(row.flat_fee) } });
  } catch (error) {
    console.error("Lỗi cập nhật cấu hình vận chuyển Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể cập nhật cấu hình vận chuyển" });
  }
});

// Quản lý các mức phí theo khu vực. Phí chưa được cấu hình luôn giữ NULL và không hoạt động.
app.get("/api/admin/shipping/regions", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangKhuVucVanChuyen || !coCotSnapshotKhuVucVanChuyen) return res.status(503).json({ success: false, message: "Cấu trúc khu vực vận chuyển chưa hoàn chỉnh" });
  try {
    const [rows] = await pool.execute("SELECT id, region_code, region_name, fee, is_active, created_at, updated_at FROM shipping_regions ORDER BY id ASC");
    return res.json({ success: true, data: rows.map((row) => ({ ...row, id: Number(row.id), fee: row.fee == null ? null : Number(row.fee), is_active: Boolean(row.is_active) })) });
  } catch (error) {
    console.error("Lỗi tải khu vực vận chuyển Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải khu vực vận chuyển" });
  }
});

// Kiểm tra mã khu vực và chi phí trước khi thêm cấu hình giao hàng.
app.post("/api/admin/shipping/regions", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangKhuVucVanChuyen || !coCotSnapshotKhuVucVanChuyen) return res.status(503).json({ success: false, message: "Cấu trúc khu vực vận chuyển chưa hoàn chỉnh" });
  const { region_code: regionCode, region_name: regionName, fee, is_active: isActive = false } = req.body || {};
  if (typeof regionCode !== "string" || !/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(regionCode) || typeof regionName !== "string" || !regionName.trim() || regionName.trim().length > 100 || (fee !== null && fee !== undefined && (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0 || fee > 9999999999.99 || Math.round(fee * 100) !== fee * 100)) || typeof isActive !== "boolean" || (isActive && (fee === null || fee === undefined))) {
    return res.status(400).json({ success: false, message: "Thông tin khu vực và phí vận chuyển không hợp lệ; khu vực hoạt động phải có mức phí" });
  }
  try {
    const [result] = await pool.execute("INSERT INTO shipping_regions (region_code, region_name, fee, is_active) VALUES (?, ?, ?, ?)", [regionCode, regionName.trim(), fee ?? null, isActive]);
    const [[row]] = await pool.execute("SELECT id, region_code, region_name, fee, is_active, created_at, updated_at FROM shipping_regions WHERE id = ?", [result.insertId]);
    return res.status(201).json({ success: true, message: "Đã tạo khu vực vận chuyển", data: { ...row, id: Number(row.id), fee: row.fee == null ? null : Number(row.fee), is_active: Boolean(row.is_active) } });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Mã khu vực đã tồn tại" });
    console.error("Lỗi tạo khu vực vận chuyển Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tạo khu vực vận chuyển" });
  }
});

// Cập nhật phí và trạng thái hoạt động của khu vực.
app.put("/api/admin/shipping/regions/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangKhuVucVanChuyen || !coCotSnapshotKhuVucVanChuyen) return res.status(503).json({ success: false, message: "Cấu trúc khu vực vận chuyển chưa hoàn chỉnh" });
  const id = Number(req.params.id);
  const { region_code: regionCode, region_name: regionName, fee, is_active: isActive } = req.body || {};
  if (!Number.isSafeInteger(id) || id < 1 || typeof regionCode !== "string" || !/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(regionCode) || typeof regionName !== "string" || !regionName.trim() || regionName.trim().length > 100 || (fee !== null && (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0 || fee > 9999999999.99 || Math.round(fee * 100) !== fee * 100)) || typeof isActive !== "boolean" || (isActive && fee === null)) {
    return res.status(400).json({ success: false, message: "Thông tin khu vực và phí vận chuyển không hợp lệ; khu vực hoạt động phải có mức phí" });
  }
  try {
    const [result] = await pool.execute("UPDATE shipping_regions SET region_code = ?, region_name = ?, fee = ?, is_active = ? WHERE id = ?", [regionCode, regionName.trim(), fee, isActive, id]);
    if (!result.affectedRows) {
      const [[exists]] = await pool.execute("SELECT id FROM shipping_regions WHERE id = ?", [id]);
      if (!exists) return res.status(404).json({ success: false, message: "Không tìm thấy khu vực vận chuyển" });
    }
    const [[row]] = await pool.execute("SELECT id, region_code, region_name, fee, is_active, created_at, updated_at FROM shipping_regions WHERE id = ?", [id]);
    return res.json({ success: true, message: "Đã cập nhật khu vực vận chuyển", data: { ...row, id: Number(row.id), fee: row.fee == null ? null : Number(row.fee), is_active: Boolean(row.is_active) } });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Mã khu vực đã được sử dụng" });
    console.error("Lỗi cập nhật khu vực vận chuyển Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể cập nhật khu vực vận chuyển" });
  }
});

// Nhóm API tồn kho; Employee/Admin xem tổng tồn, điều chỉnh Variant và xem lịch sử biến động.
app.get("/api/admin/inventory", xacThucToken, yeuCauQuyenNhanVien, async (req, res) => {
  try {
    const page = req.query.page === undefined ? 1 : docSoNguyenDuong(req.query.page, "Số trang");
    const limit = req.query.limit === undefined ? 20 : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
    if (limit > 100) throw new LoiApiDonHang(400, "Tối đa 100 sản phẩm mỗi trang");
    const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const category = typeof req.query.category === "string" ? req.query.category.trim().slice(0, 100) : "";
    const status = ["all", "available", "low", "out"].includes(req.query.status) ? req.query.status : "all";
    const stockExpression = coBangVariant
      ? "COALESCE(variant_totals.total_variant_stock, products.stock)"
      : "products.stock";
    const stockJoin = coBangVariant ? `LEFT JOIN (
        SELECT product_id AS variant_product_id, SUM(stock) AS total_variant_stock
        FROM product_variants GROUP BY product_id
      ) variant_totals ON variant_totals.variant_product_id = products.id` : "";
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) throw new LoiApiDonHang(400, "Số trang quá lớn");
    const conditions = [], params = [];
    if (query) { conditions.push("(name LIKE ? OR CAST(id AS CHAR) = ?)"); params.push(`%${query}%`, query); }
    if (category) { conditions.push("category = ?"); params.push(category); }
    if (status === "available") conditions.push(`${stockExpression} > 5`);
    if (status === "low") conditions.push(`${stockExpression} BETWEEN 1 AND 5`);
    if (status === "out") conditions.push(`${stockExpression} = 0`);
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const stockFiltered = status !== "all";
    const [[[count]], [rows], [categories]] = await Promise.all([
      pool.execute(`SELECT COUNT(*) AS total FROM products ${stockFiltered ? stockJoin : ""} ${where}`, params),
      pool.execute(`SELECT id, name, category, image, ${stockExpression} AS stock, active
        FROM products ${stockJoin} ${where} ORDER BY stock ASC, name ASC, id ASC LIMIT ? OFFSET ?`, [...params, limit, offset]),
      pool.execute("SELECT DISTINCT category AS name FROM products WHERE category <> '' ORDER BY category ASC"),
    ]);
    return res.json({ success: true, history_available: coBangLichSuTonKho, can_adjust: coBangLichSuTonKho && !coBangVariant, variant_adjustment_available: coBangVariant && coCotVariantInventory, stock_basis: coBangVariant ? "sum_of_variants" : "product", data: rows.map((row) => ({ ...row, id: Number(row.id), stock: Number(row.stock), active: Boolean(row.active) })), categories: categories.map((row) => row.name), pagination: { page, limit, total: Number(count.total), total_pages: Math.max(1, Math.ceil(Number(count.total) / limit)) } });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi tải tồn kho Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải tồn kho" });
  }
});

// Tải lịch sử nhập xuất của sản phẩm để đối soát tồn kho.
app.get("/api/admin/inventory/:productId/movements", xacThucToken, yeuCauQuyenNhanVien, async (req, res) => {
  if (!coBangLichSuTonKho) return res.status(503).json({ success: false, message: "Lịch sử tồn kho chưa được kích hoạt" });
  const productId = Number(req.params.productId);
  if (!Number.isSafeInteger(productId) || productId < 1) return res.status(400).json({ success: false, message: "Mã sản phẩm không hợp lệ" });
  try {
    const variantColumns = coCotVariantInventory
      ? ", m.variant_id, m.order_item_id"
      : "";
    const [rows] = await pool.execute(`SELECT m.id, m.movement_type, m.quantity, m.stock_before, m.stock_after, m.note, m.created_at${variantColumns}, u.full_name AS admin_name FROM inventory_movements m LEFT JOIN users u ON u.id = m.admin_user_id WHERE m.product_id = ? ORDER BY m.id DESC LIMIT 100`, [productId]);
    return res.json({ success: true, data: rows.map((row) => ({ ...row, note: inventoryNoteForDisplay(row.note) })) });
  } catch (error) {
    console.error("Lỗi tải lịch sử tồn kho:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải lịch sử tồn kho" });
  }
});

// Kiểm tra số lượng và ghi thay đổi tồn cùng lịch sử nhập xuất.
app.post("/api/admin/inventory/:productId/movements", xacThucToken, yeuCauQuyenNhanVien, async (req, res) => {
  if (!coBangLichSuTonKho) return res.status(503).json({ success: false, message: "Lịch sử tồn kho chưa được kích hoạt" });
  const productId = Number(req.params.productId);
  if (coBangVariant) {
    try {
      const [[variant]] = await pool.execute(
        "SELECT id FROM product_variants WHERE product_id = ? LIMIT 1",
        [productId],
      );
      if (variant) {
        return res.status(409).json({
          success: false,
          code: "VARIANT_INVENTORY_REQUIRED",
          message: "Sản phẩm đã có Variant; hãy điều chỉnh tồn kho theo Variant.",
        });
      }
    } catch (error) {
      console.error("Lỗi xác minh tồn kho Variant:", error.code || "UNKNOWN");
      return res.status(503).json({ success: false, message: "Không thể xác minh tồn kho Variant" });
    }
  }
  const { movement_type: movementType, quantity, note } = req.body || {};
  if (!Number.isSafeInteger(productId) || productId < 1 || !["inbound", "outbound"].includes(movementType) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000 || typeof note !== "string" || !note.trim() || note.trim().length > 500) return res.status(400).json({ success: false, message: "Thông tin điều chỉnh tồn kho không hợp lệ" });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[product]] = await connection.execute("SELECT id, stock FROM products WHERE id = ? FOR UPDATE", [productId]);
    if (!product) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" }); }
    const before = Number(product.stock);
    const after = movementType === "inbound" ? before + quantity : before - quantity;
    if (!Number.isSafeInteger(after) || after < 0 || after > 4294967295) { await connection.rollback(); return res.status(409).json({ success: false, message: after < 0 ? "Số lượng xuất vượt tồn kho hiện tại" : "Tồn kho vượt giới hạn dữ liệu" }); }
    await connection.execute("UPDATE products SET stock = ? WHERE id = ?", [after, productId]);
    await connection.execute("INSERT INTO inventory_movements (product_id, admin_user_id, movement_type, quantity, stock_before, stock_after, note) VALUES (?, ?, ?, ?, ?, ?, ?)", [productId, req.user.id, movementType, quantity, before, after, note.trim()]);
    await connection.commit();
    return res.status(201).json({ success: true, message: "Đã ghi nhận biến động tồn kho", data: { product_id: productId, movement_type: movementType, quantity, stock_before: before, stock_after: after } });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi điều chỉnh tồn kho Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể điều chỉnh tồn kho" });
  } finally { connection?.release(); }
});

// Liệt kê các tài khoản quản trị cho phiên có quyền Admin.
app.get("/api/admin/admin-users", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  try {
    const page = req.query.page === undefined ? 1 : docSoNguyenDuong(req.query.page, "Số trang");
    const limit = req.query.limit === undefined ? 20 : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
    if (limit > 50) throw new LoiApiDonHang(400, "Tối đa 50 tài khoản Admin mỗi trang");
    const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const filter = query ? "AND (full_name LIKE ? OR email LIKE ? OR phone LIKE ?)" : "";
    const params = query ? [`%${query}%`, `%${query}%`, `%${query}%`] : [];
    const [[count]] = await pool.execute(`SELECT COUNT(*) AS total FROM users WHERE role = 'admin' ${filter}`, params);
    const [rows] = await pool.execute(`SELECT id, full_name, email, phone, avatar_url, role, created_at FROM users WHERE role = 'admin' ${filter} ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]);
    return res.json({ success: true, data: rows.map(chuanHoaNguoiDung), pagination: { page, limit, total: Number(count.total), total_pages: Math.max(1, Math.ceil(Number(count.total) / limit)) } });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi tải tài khoản Admin:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải danh sách tài khoản Admin" });
  }
});

// Tài khoản nhân viên và lời mời: mọi thao tác quản trị đều Admin-only.
app.get("/api/admin/employees", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  try {
    const page = req.query.page === undefined ? 1 : docSoNguyenDuong(req.query.page, "Số trang");
    const limit = req.query.limit === undefined ? 20 : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
    if (limit > 50) throw new LoiApiDonHang(400, "Tối đa 50 tài khoản mỗi trang");
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const filter = q ? " AND (u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)" : "";
    const values = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
    const [[count]] = await pool.execute(`SELECT COUNT(*) AS total FROM users u WHERE u.role = 'employee'${filter}`, values);
    const [rows] = await pool.execute(
      `SELECT u.id, u.full_name, u.email, u.phone, u.avatar_url, u.role, u.is_active,
              u.must_change_password, u.created_at,
              (SELECT MIN(h.created_at) FROM employee_role_history h
               WHERE h.employee_user_id = u.id AND h.action IN ('granted','invitation_accepted')) AS granted_at
       FROM users u WHERE u.role = 'employee'${filter}
       ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`,
      [...values, limit, (page - 1) * limit],
    );
    return res.json({
      success: true,
      data: rows.map((row) => ({ ...chuanHoaNguoiDung(row), granted_at: row.granted_at })),
      pagination: { page, limit, total: Number(count.total), total_pages: Math.max(1, Math.ceil(Number(count.total) / limit)) },
    });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi tải nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải danh sách nhân viên" });
  }
});

// Đối chiếu email để hỗ trợ thao tác cấp quyền hoặc mời nhân viên.
app.get("/api/admin/employees/lookup", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const email = typeof req.query.email === "string" ? req.query.email.trim().toLowerCase() : "";
  if (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: "Địa chỉ email không hợp lệ" });
  }
  try {
    const [[user]] = await pool.execute(
      "SELECT id, full_name, email, phone, role, is_active FROM users WHERE email = ? LIMIT 1",
      [email],
    );
    return res.json({ success: true, data: user ? { ...user, id: Number(user.id), is_active: Boolean(user.is_active) } : null });
  } catch (error) {
    console.error("Lỗi tra cứu tài khoản nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tra cứu email" });
  }
});

// Kiểm tra điều kiện đầu vào của luồng gửi lời mời nhân viên.
function cauHinhGuiThuNhanVienHopLe() {
  const host = process.env.SMTP_HOST?.trim();
  if (host) {
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER?.trim();
    const password = process.env.SMTP_PASSWORD;
    return Number.isInteger(port) && port > 0 && port <= 65535 &&
      [undefined, "true", "false"].includes(process.env.SMTP_SECURE) &&
      Boolean(user) === Boolean(password) &&
      Boolean(process.env.SMTP_FROM?.trim() || user || process.env.GMAIL_USER?.trim());
  }
  return Boolean(process.env.GMAIL_USER?.trim() && process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, ""));
}

// Kiểm tra điều kiện đầu vào của luồng gửi lời mời nhân viên.
function emailNhanVienHopLe(email) {
  return typeof email === "string" && email.length <= 150 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Tạo dữ liệu lỗi gửi thư phù hợp để ghi trạng thái lời mời.
function thongTinGiaoThuThatBai(error) {
  const message = error?.message || "";
  if (/FRONTEND_BASE_URL/i.test(message)) {
    return { status: 503, message };
  }
  if (/Chưa cấu hình GMAIL_USER|Thiếu địa chỉ gửi thư|SMTP_USER và SMTP_PASSWORD|SMTP_PORT/i.test(message)) {
    return { status: 503, message: "Thiếu hoặc sai cấu hình SMTP; chưa gửi được thư mời" };
  }
  return { status: 502, message: "Thư mời đã được lưu nhưng email chưa gửi được; có thể thử gửi lại" };
}

// Đồng bộ trạng thái bản ghi lời mời với kết quả gửi SMTP.
async function capNhatTrangThaiGiaoLoiMoi(invitationId, tokenHash, deliveryStatus, errorCode = null) {
  const [result] = await pool.execute(
    `UPDATE employee_invitations
     SET email_delivery_status = ?, last_email_error_code = ?,
         sent_at = CASE WHEN ? = 'sent' THEN UTC_TIMESTAMP() ELSE NULL END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND token_hash = ? AND status = 'pending' AND email_delivery_status = 'sending'`,
    [deliveryStatus, errorCode, deliveryStatus, invitationId, tokenHash],
  );
  if (result.affectedRows !== 1) throw new Error("EMPLOYEE_INVITATION_DELIVERY_STATE_CONFLICT");
}

// Đồng bộ trạng thái bản ghi lời mời với kết quả gửi SMTP.
async function guiVaCapNhatLoiMoi({ invitationId, email, token, tokenHash }) {
  try {
    await guiLoiMoiNhanVien(email, token);
    await capNhatTrangThaiGiaoLoiMoi(invitationId, tokenHash, "sent");
    return { success: true };
  } catch (error) {
    const code = maLoiEmail(error);
    console.error("Lỗi gửi lời mời Nhân viên:", code);
    try {
      await capNhatTrangThaiGiaoLoiMoi(invitationId, tokenHash, "failed", code);
    } catch (stateError) {
      console.error("Không xác minh được trạng thái email lời mời:", stateError.code || stateError.message);
      return { success: false, status: 500, message: "Chưa xác minh được trạng thái gửi thư; hãy tải lại danh sách trước khi thử lại" };
    }
    return { success: false, ...thongTinGiaoThuThatBai(error), error_code: code };
  }
}

// Đọc lời mời và trạng thái gửi, chấp nhận hoặc thu hồi.
app.get("/api/admin/employees/invitations", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  try {
    const page = req.query.page === undefined ? 1 : docSoNguyenDuong(req.query.page, "Số trang");
    const limit = req.query.limit === undefined ? 20 : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
    if (limit > 50) throw new LoiApiDonHang(400, "Tối đa 50 lời mời mỗi trang");
    await pool.execute(
      "UPDATE employee_invitations SET status = 'expired' WHERE status = 'pending' AND expires_at <= UTC_TIMESTAMP()",
    );
    const [[count]] = await pool.execute("SELECT COUNT(*) AS total FROM employee_invitations");
    const [rows] = await pool.execute(
      `SELECT id, email, invited_by_admin_id, status, email_delivery_status, last_email_error_code,
              created_at, sent_at, expires_at, accepted_at, revoked_at
       FROM employee_invitations ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [limit, (page - 1) * limit],
    );
    return res.json({
      success: true,
      data: rows.map((row) => ({ ...row, id: Number(row.id), invited_by_admin_id: Number(row.invited_by_admin_id) })),
      pagination: { page, limit, total: Number(count.total), total_pages: Math.max(1, Math.ceil(Number(count.total) / limit)) },
    });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi tải lời mời Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải lời mời Nhân viên" });
  }
});

// Tạo lời mời nhân viên sau khi đối chiếu tài khoản và lời mời đang chờ.
app.post("/api/admin/employees", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!emailNhanVienHopLe(email)) return res.status(400).json({ success: false, message: "Địa chỉ Gmail không hợp lệ" });
  try {
    layDiaChiGiaoDien();
  } catch (error) {
    return res.status(503).json({
      success: false,
      code: "FRONTEND_BASE_URL_REQUIRED",
      message: error.message,
    });
  }
  if (!cauHinhGuiThuNhanVienHopLe()) return res.status(503).json({ success: false, code: "EMAIL_CONFIGURATION_REQUIRED", message: "Chưa cấu hình SMTP/Gmail; chưa tạo lời mời hoặc gửi email" });

  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  let connection;
  let invitationId;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[existingUser]] = await connection.execute("SELECT id, role FROM users WHERE email = ? LIMIT 1 FOR UPDATE", [email]);
    if (existingUser) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        code: "EMPLOYEE_EMAIL_ALREADY_REGISTERED",
        message: existingUser.role === "customer"
          ? "Email đã đăng ký; hãy cấp quyền Nhân viên cho tài khoản hiện có"
          : "Email đã thuộc một tài khoản quản trị hoặc Nhân viên",
      });
    }
    const [[pendingInvitation]] = await connection.execute(
      "SELECT id, expires_at FROM employee_invitations WHERE email = ? AND status = 'pending' FOR UPDATE",
      [email],
    );
    if (pendingInvitation) {
      const [[expired]] = await connection.execute(
        "SELECT expires_at <= UTC_TIMESTAMP() AS value FROM employee_invitations WHERE id = ?",
        [pendingInvitation.id],
      );
      if (Number(expired.value)) {
        await connection.execute("UPDATE employee_invitations SET status = 'expired' WHERE id = ?", [pendingInvitation.id]);
      } else {
        await connection.rollback();
        return res.status(409).json({ success: false, message: "Email đã có lời mời đang chờ; hãy dùng chức năng gửi lại lời mời" });
      }
    }
    const [result] = await connection.execute(
      `INSERT INTO employee_invitations
        (email, token_hash, invited_by_admin_id, status, email_delivery_status, expires_at)
       VALUES (?, ?, ?, 'pending', 'sending', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR))`,
      [email, tokenHash, req.user.id],
    );
    invitationId = Number(result.insertId);
    await connection.commit();
  } catch (error) {
    await connection?.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Email đã có lời mời đang chờ" });
    console.error("Lỗi tạo lời mời Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tạo lời mời Nhân viên" });
  } finally {
    connection?.release();
  }
  const delivery = await guiVaCapNhatLoiMoi({ invitationId, email, token, tokenHash });
  if (!delivery.success) {
    return res.status(delivery.status).json({
      success: false,
      code: delivery.error_code || "EMPLOYEE_INVITATION_EMAIL_FAILED",
      message: delivery.message,
      data: { id: invitationId, status: "pending", email_delivery_status: delivery.error_code ? "failed" : "sending" },
    });
  }
  return res.status(201).json({
    success: true,
    message: "Đã gửi lời mời. Liên kết có hiệu lực trong 48 giờ.",
    data: { id: invitationId, email, status: "pending", email_delivery_status: "sent" },
  });
});

// Cấp quyền nhân viên cho tài khoản hiện có và ghi lịch sử.
app.post("/api/admin/employees/grant", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!emailNhanVienHopLe(email)) return res.status(400).json({ success: false, message: "Địa chỉ email không hợp lệ" });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[target]] = await connection.execute(
      "SELECT id, full_name, email, phone, avatar_url, role, is_active, must_change_password, created_at FROM users WHERE email = ? LIMIT 1 FOR UPDATE",
      [email],
    );
    if (!target) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Không tìm thấy tài khoản đã đăng ký với email này" });
    }
    if (target.role !== "customer") {
      await connection.rollback();
      return res.status(409).json({ success: false, message: target.role === "employee" ? "Tài khoản này đã là Nhân viên" : "Không thể đổi tài khoản Admin thành Nhân viên" });
    }
    await connection.execute("UPDATE users SET role = 'employee', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [target.id]);
    await connection.execute(
      `INSERT INTO employee_role_history
        (employee_user_id, admin_user_id, action, role_before, role_after)
       VALUES (?, ?, 'granted', 'customer', 'employee')`,
      [target.id, req.user.id],
    );
    await connection.execute(
      `UPDATE employee_invitations SET status = 'revoked', revoked_by_admin_id = ?, revoked_at = UTC_TIMESTAMP()
       WHERE email = ? AND status = 'pending'`,
      [req.user.id, email],
    );
    await connection.commit();
    return res.status(201).json({
      success: true,
      message: "Đã cấp quyền Nhân viên; email, mật khẩu và lịch sử mua hàng được giữ nguyên",
      data: chuanHoaNguoiDung({ ...target, role: "employee" }),
    });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi cấp quyền Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể cấp quyền Nhân viên" });
  } finally {
    connection?.release();
  }
});

// Chuẩn bị và gửi lại lời mời, đồng bộ trạng thái gửi.
app.patch("/api/admin/employees/invitations/:id/resend", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  if (!layDiaChiGiaoDien() || !cauHinhGuiThuNhanVienHopLe()) {
    return res.status(503).json({ success: false, code: "EMAIL_CONFIGURATION_REQUIRED", message: "Thiếu cấu hình URL giao diện hoặc SMTP; chưa gửi lại thư mời" });
  }
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã lời mời không hợp lệ" });
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  let connection;
  let email;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[invitation]] = await connection.execute(
      "SELECT id, email, status, email_delivery_status, updated_at, expires_at FROM employee_invitations WHERE id = ? FOR UPDATE",
      [id],
    );
    if (!invitation) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Không tìm thấy lời mời" });
    }
    if (invitation.status !== "pending") {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "Chỉ có thể gửi lại lời mời đang chờ" });
    }
    const [[expired]] = await connection.execute(
      "SELECT expires_at <= UTC_TIMESTAMP() AS value FROM employee_invitations WHERE id = ?",
      [id],
    );
    if (Number(expired.value)) {
      await connection.execute("UPDATE employee_invitations SET status = 'expired' WHERE id = ?", [id]);
      await connection.commit();
      return res.status(410).json({ success: false, message: "Lời mời đã hết hạn; hãy tạo lời mời mới" });
    }
    if (invitation.email_delivery_status === "sending") {
      const [[stale]] = await connection.execute(
        "SELECT TIMESTAMPDIFF(SECOND, ?, CURRENT_TIMESTAMP) >= 300 AS value",
        [invitation.updated_at],
      );
      if (!Number(stale.value)) {
        await connection.rollback();
        return res.status(409).json({ success: false, message: "Email lời mời hiện đang được gửi; vui lòng chờ" });
      }
    }
    email = invitation.email;
    await connection.execute(
      `UPDATE employee_invitations
       SET token_hash = ?, email_delivery_status = 'sending', last_email_error_code = NULL,
           sent_at = NULL, expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [tokenHash, id],
    );
    await connection.commit();
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi chuẩn bị gửi lại lời mời:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể chuẩn bị gửi lại lời mời" });
  } finally {
    connection?.release();
  }
  const delivery = await guiVaCapNhatLoiMoi({ invitationId: id, email, token, tokenHash });
  if (!delivery.success) return res.status(delivery.status).json({ success: false, code: delivery.error_code || "EMPLOYEE_INVITATION_EMAIL_FAILED", message: delivery.message });
  return res.json({ success: true, message: "Đã gửi lại lời mời; liên kết trước đó không còn hiệu lực", data: { id, email_delivery_status: "sent" } });
});

// Thu hồi lời mời để token đang phát hành hết khả năng sử dụng.
app.patch("/api/admin/employees/invitations/:id/revoke", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã lời mời không hợp lệ" });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[invitation]] = await connection.execute("SELECT id, status FROM employee_invitations WHERE id = ? FOR UPDATE", [id]);
    if (!invitation) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Không tìm thấy lời mời" });
    }
    if (invitation.status !== "pending") {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "Lời mời không còn ở trạng thái chờ" });
    }
    await connection.execute(
      `UPDATE employee_invitations SET status = 'revoked', revoked_by_admin_id = ?, revoked_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [req.user.id, id],
    );
    await connection.commit();
    return res.json({ success: true, message: "Đã thu hồi lời mời; liên kết không còn hiệu lực" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi thu hồi lời mời Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể thu hồi lời mời" });
  } finally {
    connection?.release();
  }
});

// Lấy lịch sử thay đổi quyền của nhân viên cụ thể.
app.get("/api/admin/employees/:id/history", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã Nhân viên không hợp lệ" });
  try {
    const [[employee]] = await pool.execute(
      "SELECT id FROM users WHERE id = ? AND EXISTS (SELECT 1 FROM employee_role_history WHERE employee_user_id = users.id) LIMIT 1",
      [id],
    );
    if (!employee) return res.status(404).json({ success: false, message: "Không tìm thấy Nhân viên" });
    const [rows] = await pool.execute(
      `SELECT h.id, h.action, h.role_before, h.role_after, h.created_at,
              a.full_name AS admin_name, i.email AS invitation_email
       FROM employee_role_history h
       LEFT JOIN users a ON a.id = h.admin_user_id
       LEFT JOIN employee_invitations i ON i.id = h.invitation_id
       WHERE h.employee_user_id = ? ORDER BY h.created_at DESC, h.id DESC LIMIT 100`,
      [id],
    );
    return res.json({ success: true, data: rows.map((row) => ({ ...row, id: Number(row.id) })) });
  } catch (error) {
    console.error("Lỗi tải lịch sử quyền Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải lịch sử quyền Nhân viên" });
  }
});

// Lấy lịch sử cấp và thu hồi quyền nhân viên cho trang quản trị.
app.get("/api/admin/employee-role-history", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  let limit;
  try {
    limit = req.query.limit === undefined ? 100 : docSoNguyenDuong(req.query.limit, "Số lượng sự kiện");
    if (limit > 100) throw new LoiApiDonHang(400, "Tối đa 100 sự kiện lịch sử");
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi xác thực bộ lọc lịch sử Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải lịch sử phân quyền" });
  }
  const filter = q ? "AND (employee.full_name LIKE ? OR employee.email LIKE ?)" : "";
  const params = q ? [`%${q}%`, `%${q}%`, limit] : [limit];
  try {
    const [rows] = await pool.execute(
      `SELECT h.id, h.employee_user_id, employee.full_name AS employee_name,
              employee.email AS employee_email, employee.role AS current_role,
              h.action, h.role_before, h.role_after, h.created_at,
              admin.full_name AS admin_name, invitation.email AS invitation_email
       FROM employee_role_history h
       INNER JOIN users employee ON employee.id = h.employee_user_id
       LEFT JOIN users admin ON admin.id = h.admin_user_id
       LEFT JOIN employee_invitations invitation ON invitation.id = h.invitation_id
       WHERE 1 = 1 ${filter}
       ORDER BY h.created_at DESC, h.id DESC LIMIT ?`,
      params,
    );
    return res.json({
      success: true,
      data: rows.map((row) => ({ ...row, id: Number(row.id), employee_user_id: Number(row.employee_user_id) })),
    });
  } catch (error) {
    console.error("Lỗi tải lịch sử phân quyền Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải lịch sử phân quyền" });
  }
});

// Giới hạn chỉnh sửa thông tin cho bản ghi có vai trò nhân viên.
app.patch("/api/admin/employees/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const id = Number(req.params.id);
  const { full_name: fullName, phone } = req.body || {};
  if (!Number.isSafeInteger(id) || id < 1 || typeof fullName !== "string" || !fullName.trim() ||
      fullName.trim().length > 100 || (phone !== null && phone !== undefined && (typeof phone !== "string" || phone.length > 20))) {
    return res.status(400).json({ success: false, message: "Thông tin cập nhật không hợp lệ" });
  }
  try {
    const [result] = await pool.execute(
      "UPDATE users SET full_name = ?, phone = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND role = 'employee'",
      [fullName.trim(), phone?.trim() || null, id],
    );
    if (!result.affectedRows) {
      const [[exists]] = await pool.execute("SELECT id FROM users WHERE id = ? AND role = 'employee' LIMIT 1", [id]);
      if (!exists) return res.status(404).json({ success: false, message: "Không tìm thấy nhân viên" });
    }
    const [[row]] = await pool.execute(
      "SELECT id, full_name, email, phone, avatar_url, role, is_active, must_change_password, created_at FROM users WHERE id = ? AND role = 'employee'",
      [id],
    );
    return res.json({ success: true, data: chuanHoaNguoiDung(row) });
  } catch (error) {
    console.error("Lỗi cập nhật nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể cập nhật nhân viên" });
  }
});

// Cập nhật trạng thái hoạt động được kiểm tra khi xác thực các yêu cầu sau.
app.patch("/api/admin/employees/:id/status", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1 || typeof req.body?.is_active !== "boolean") {
    return res.status(400).json({ success: false, message: "Trạng thái tài khoản không hợp lệ" });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[target]] = await connection.execute(
      "SELECT id, is_active FROM users WHERE id = ? AND role = 'employee' FOR UPDATE",
      [id],
    );
    if (!target) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Không tìm thấy nhân viên" });
    }
    const active = Boolean(target.is_active);
    if (active !== req.body.is_active) {
      await connection.execute("UPDATE users SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [req.body.is_active, id]);
      await connection.execute(
        `INSERT INTO employee_role_history
          (employee_user_id, admin_user_id, action, role_before, role_after)
         VALUES (?, ?, ?, 'employee', 'employee')`,
        [id, req.user.id, req.body.is_active ? "activated" : "deactivated"],
      );
    }
    await connection.commit();
    return res.json({ success: true, message: req.body.is_active ? "Đã kích hoạt nhân viên" : "Đã khóa nhân viên" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi cập nhật trạng thái nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể cập nhật trạng thái nhân viên" });
  } finally {
    connection?.release();
  }
});

// Đặt mật khẩu tạm và yêu cầu nhân viên đổi sau khi đăng nhập.
app.post("/api/admin/employees/:id/password-reset", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const id = Number(req.params.id);
  const password = req.body?.temporary_password;
  if (!Number.isSafeInteger(id) || id < 1 || typeof password !== "string" || password.length < 12 || password.length > 72) {
    return res.status(400).json({ success: false, message: "Mật khẩu tạm thời phải có từ 12 đến 72 ký tự" });
  }
  try {
    const [result] = await pool.execute(
      "UPDATE users SET password = ?, must_change_password = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND role = 'employee'",
      [await bcrypt.hash(password, 12), id],
    );
    if (!result.affectedRows) return res.status(404).json({ success: false, message: "Không tìm thấy nhân viên" });
    return res.json({ success: true, message: "Đã đặt lại mật khẩu; nhân viên phải đổi mật khẩu khi đăng nhập" });
  } catch (error) {
    console.error("Lỗi đặt lại mật khẩu nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể đặt lại mật khẩu nhân viên" });
  }
});

// Áp dụng quy tắc thay đổi vai trò và ghi lại thao tác quản trị.
app.patch("/api/admin/users/:id/role", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const id = Number(req.params.id);
  const nextRole = req.body?.role;
  if (!Number.isSafeInteger(id) || id < 1 || !["customer", "employee", "admin"].includes(nextRole)) {
    return res.status(400).json({ success: false, message: "Vai trò không hợp lệ" });
  }
  if (id === req.user.id && nextRole !== "admin") {
    return res.status(409).json({ success: false, message: "Không thể tự hạ quyền tài khoản Admin đang đăng nhập" });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[target]] = await connection.execute("SELECT id, email, role, is_active FROM users WHERE id = ? FOR UPDATE", [id]);
    if (!target) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Không tìm thấy tài khoản" });
    }
    if (target.role === "admin" && target.is_active && nextRole !== "admin") {
      const [activeAdmins] = await connection.execute("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 FOR UPDATE");
      if (activeAdmins.length <= 1) {
        await connection.rollback();
        return res.status(409).json({ success: false, message: "Không thể hạ quyền Admin cuối cùng đang hoạt động" });
      }
    }
    if (target.role !== nextRole) {
      await connection.execute("UPDATE users SET role = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [nextRole, id]);
      if (target.role === "employee" || nextRole === "employee") {
        await connection.execute(
          `INSERT INTO employee_role_history
            (employee_user_id, admin_user_id, action, role_before, role_after)
           VALUES (?, ?, ?, ?, ?)`,
          [id, req.user.id, nextRole === "employee" ? "granted" : "revoked", target.role, nextRole],
        );
      }
      if (nextRole === "employee") {
        await connection.execute(
          `UPDATE employee_invitations SET status = 'revoked', revoked_by_admin_id = ?, revoked_at = UTC_TIMESTAMP()
           WHERE email = ? AND status = 'pending'`,
          [req.user.id, target.email],
        );
      }
    }
    await connection.commit();
    return res.json({ success: true, message: "Đã cập nhật vai trò tài khoản" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi cập nhật vai trò:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể cập nhật vai trò" });
  } finally {
    connection?.release();
  }
});

// Băm token lời mời trước khi lưu hoặc tra cứu.
function hashEmployeeInvitationToken(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return crypto.createHash("sha256").update(token).digest("hex");
}

// Đối chiếu hash token để kiểm tra lời mời còn hiệu lực.
app.get("/api/employee-invitations/:token", async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const tokenHash = hashEmployeeInvitationToken(req.params.token);
  if (!tokenHash) return res.status(400).json({ success: false, message: "Liên kết lời mời không hợp lệ" });
  try {
    const [[invitation]] = await pool.execute(
      `SELECT id, email, status, email_delivery_status, expires_at,
              expires_at <= UTC_TIMESTAMP() AS is_expired
       FROM employee_invitations WHERE token_hash = ? LIMIT 1`,
      [tokenHash],
    );
    if (!invitation) return res.status(404).json({ success: false, message: "Không tìm thấy lời mời" });
    if (invitation.status === "pending" && Number(invitation.is_expired)) {
      await pool.execute("UPDATE employee_invitations SET status = 'expired' WHERE id = ? AND status = 'pending'", [invitation.id]);
      return res.status(410).json({ success: false, message: "Lời mời đã hết hạn; hãy liên hệ Admin để được mời lại" });
    }
    if (invitation.status !== "pending") return res.status(410).json({ success: false, message: "Lời mời đã được sử dụng hoặc thu hồi" });
    if (invitation.email_delivery_status !== "sent") return res.status(409).json({ success: false, message: "Email lời mời chưa được gửi thành công" });
    return res.json({ success: true, data: { email: invitation.email, expires_at: invitation.expires_at } });
  } catch (error) {
    console.error("Lỗi xác minh lời mời Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể xác minh lời mời" });
  }
});

// Chấp nhận lời mời và tạo tài khoản trong cùng transaction với cập nhật trạng thái.
app.post("/api/employee-invitations/:token/accept", async (req, res) => {
  if (yeuCauSchemaNhanVien(res)) return;
  const tokenHash = hashEmployeeInvitationToken(req.params.token);
  if (!tokenHash) return res.status(400).json({ success: false, message: "Liên kết lời mời không hợp lệ" });
  const fullName = typeof req.body?.full_name === "string" ? req.body.full_name.trim() : "";
  const phone = req.body?.phone == null ? null : typeof req.body.phone === "string" ? req.body.phone.trim() : undefined;
  const password = req.body?.password;
  if (!fullName || fullName.length > 100 || phone === undefined || (phone && phone.length > 20) ||
      typeof password !== "string" || password.length < 12 || password.length > 72) {
    return res.status(400).json({ success: false, message: "Họ tên, số điện thoại hoặc mật khẩu không hợp lệ" });
  }
  let connection;
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[invitation]] = await connection.execute(
      `SELECT id, email, invited_by_admin_id, status, email_delivery_status,
              expires_at <= UTC_TIMESTAMP() AS is_expired
       FROM employee_invitations WHERE token_hash = ? FOR UPDATE`,
      [tokenHash],
    );
    if (!invitation) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: "Không tìm thấy lời mời" });
    }
    if (invitation.status !== "pending") {
      await connection.rollback();
      return res.status(410).json({ success: false, message: "Lời mời đã được sử dụng hoặc thu hồi" });
    }
    if (Number(invitation.is_expired)) {
      await connection.execute("UPDATE employee_invitations SET status = 'expired' WHERE id = ?", [invitation.id]);
      await connection.commit();
      return res.status(410).json({ success: false, message: "Lời mời đã hết hạn; hãy liên hệ Admin để được mời lại" });
    }
    if (invitation.email_delivery_status !== "sent") {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "Email lời mời chưa được gửi thành công" });
    }
    const [[existing]] = await connection.execute("SELECT id FROM users WHERE email = ? LIMIT 1 FOR UPDATE", [invitation.email]);
    if (existing) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "Email đã có tài khoản; hãy liên hệ Admin để cấp quyền cho tài khoản hiện có" });
    }
    const [created] = await connection.execute(
      `INSERT INTO users
        (full_name, email, password, phone, role, is_active, must_change_password)
       VALUES (?, ?, ?, ?, 'employee', 1, 0)`,
      [fullName, invitation.email, passwordHash, phone || null],
    );
    await connection.execute(
      `UPDATE employee_invitations
       SET status = 'accepted', accepted_user_id = ?, accepted_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [created.insertId, invitation.id],
    );
    await connection.execute(
      `INSERT INTO employee_role_history
        (employee_user_id, admin_user_id, invitation_id, action, role_before, role_after)
       VALUES (?, ?, ?, 'invitation_accepted', NULL, 'employee')`,
      [created.insertId, invitation.invited_by_admin_id, invitation.id],
    );
    await connection.commit();
    return res.status(201).json({ success: true, message: "Đã tạo tài khoản Nhân viên. Bạn có thể đăng nhập bằng email và mật khẩu vừa thiết lập." });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Email đã có tài khoản hoặc lời mời đã được chấp nhận" });
    console.error("Lỗi chấp nhận lời mời Nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể chấp nhận lời mời" });
  } finally {
    connection?.release();
  }
});

// Trả thông tin tổng quan dành cho phiên có quyền tác nghiệp.
app.get("/api/employee/dashboard", xacThucToken, yeuCauQuyenNhanVien, async (_req, res) => {
  try {
    const [statusRows] = await pool.execute("SELECT status AS status_key, COUNT(*) AS total FROM orders GROUP BY status");
    const byStatus = Object.fromEntries(statusRows.map((row) => [row.status_key, Number(row.total)]));
    const totalOrders = Object.values(byStatus).reduce((sum, count) => sum + count, 0);
    const operations = await loadDashboardOperations();
    return res.json({ success: true, data: { total_orders: totalOrders, pending_orders: byStatus.pending_confirmation || 0, processing_orders: (byStatus.confirmed || 0) + (byStatus.preparing || 0), shipping_orders: byStatus.shipping || 0, ...operations } });
  } catch (error) {
    console.error("Lỗi tải tổng quan nhân viên:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải tổng quan nhân viên" });
  }
});

// Nhóm API Voucher; hỗ trợ tra cứu Employee, quản trị Admin và xác minh điều kiện ở checkout.
app.get("/api/employee/vouchers", xacThucToken, yeuCauQuyenNhanVien, async (_req, res) => {
  if (voucherTableUnavailable(res)) return;
  try {
    const [rows] = await pool.execute("SELECT id, code, campaign_name, description, discount_type, discount_value, minimum_subtotal, maximum_discount, quantity_limit, used_count, starts_at, ends_at, is_active, CASE WHEN is_active = 0 THEN 'inactive' WHEN starts_at > UTC_TIMESTAMP() THEN 'scheduled' WHEN ends_at < UTC_TIMESTAMP() THEN 'expired' WHEN used_count >= quantity_limit THEN 'exhausted' ELSE 'active' END AS status FROM vouchers ORDER BY created_at DESC, id DESC LIMIT 200");
    return res.json({ success: true, data: rows });
  } catch (error) { console.error("Lỗi tra cứu voucher nhân viên:", error.code || "UNKNOWN"); return res.status(500).json({ success: false, message: "Không thể tải danh sách Voucher" }); }
});

// Cung cấp phương thức COD, phí và khu vực giao hàng cho trang thanh toán.
app.get("/api/checkout/config", async (req, res) => {
  try {
    const [regions] = coBangKhuVucVanChuyen
      ? await pool.execute("SELECT region_code, region_name, fee FROM shipping_regions WHERE is_active = TRUE AND fee IS NOT NULL ORDER BY id")
      : [[]];
    res.json({
      success: true,
      payment_methods: ["cod"],
      shipping_fee: null,
      shipping_regions_available: coBangKhuVucVanChuyen && coCotSnapshotKhuVucVanChuyen,
      shipping_regions: regions.map((row) => ({ ...row, fee: Number(row.fee) })),
      voucher_available:
        coBangVoucher &&
        coCotVoucherDonHang &&
        coCotTrangThaiLuotVoucher &&
        coCotMetadataVoucher,
    });
  } catch (error) {
    console.error("Lỗi tải cấu hình checkout:", error.code || "UNKNOWN");
    res.status(500).json({
      success: false,
      message: "Không thể tải cấu hình thanh toán và giao hàng",
    });
  }
});

// Chuẩn hóa mốc hiệu lực voucher để đối chiếu thời gian.
function chuanHoaThoiGianVoucher(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new LoiApiDonHang(400, `${field} là bắt buộc`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new LoiApiDonHang(400, `${field} không hợp lệ`);
  return date.toISOString().slice(0, 19).replace("T", " ");
}

// Chuẩn bị dữ liệu voucher từ yêu cầu gửi đến API quản trị.
function docDuLieuVoucher(body) {
  const code = chuanHoaMaVoucher(body?.code);
  if (!code) throw new LoiApiDonHang(400, "Mã voucher là bắt buộc");
  const campaignName = typeof body?.campaign_name === "string" ? body.campaign_name.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  const discountType = body?.discount_type;
  const discountValue = Number(body?.discount_value);
  const minimumSubtotal = Number(body?.minimum_subtotal ?? 0);
  const maximumDiscount = body?.maximum_discount == null || body.maximum_discount === "" ? null : Number(body.maximum_discount);
  const quantityLimit = Number(body?.quantity_limit);
  const perCustomerLimit = body?.per_customer_limit == null || body.per_customer_limit === "" ? null : Number(body.per_customer_limit);
  const startsAt = chuanHoaThoiGianVoucher(body?.starts_at, "Thời gian bắt đầu");
  const endsAt = chuanHoaThoiGianVoucher(body?.ends_at, "Thời gian kết thúc");
  if (!campaignName || campaignName.length > 150) throw new LoiApiDonHang(400, "Tên chương trình phải có từ 1 đến 150 ký tự");
  if (description.length > 500) throw new LoiApiDonHang(400, "Mô tả chương trình tối đa 500 ký tự");
  if (!['percentage', 'fixed'].includes(discountType)) throw new LoiApiDonHang(400, "Loại giảm giá không hợp lệ");
  // Chuẩn hóa số tiền dùng trong phản hồi Backend.
  const moneyFormat = (value) => /^(?:\d+)(?:\.\d{1,2})?$/.test(String(value));
  if (!moneyFormat(body?.discount_value) || !Number.isFinite(discountValue) || discountValue <= 0 || discountValue > 9999999999.99 || (discountType === "percentage" && discountValue > 100)) {
    throw new LoiApiDonHang(400, discountType === "percentage" ? "Giá trị phần trăm phải lớn hơn 0 và không vượt quá 100" : "Giá trị giảm tiền không hợp lệ");
  }
  if (!moneyFormat(body?.minimum_subtotal ?? 0) || !Number.isFinite(minimumSubtotal) || minimumSubtotal < 0 || minimumSubtotal > 999999999999.99) throw new LoiApiDonHang(400, "Đơn hàng tối thiểu không hợp lệ");
  if (maximumDiscount !== null && (!moneyFormat(body.maximum_discount) || !Number.isFinite(maximumDiscount) || maximumDiscount <= 0 || maximumDiscount > 999999999999.99 || discountType !== "percentage")) throw new LoiApiDonHang(400, "Mức giảm tối đa chỉ áp dụng cho mã phần trăm và phải lớn hơn 0");
  if (!Number.isSafeInteger(quantityLimit) || quantityLimit < 1 || quantityLimit > 2147483647) throw new LoiApiDonHang(400, "Số lượng phát hành phải là số nguyên dương");
  if (perCustomerLimit !== null && (!Number.isSafeInteger(perCustomerLimit) || perCustomerLimit < 1 || perCustomerLimit > 2147483647)) throw new LoiApiDonHang(400, "Giới hạn trên mỗi khách phải là số nguyên dương hoặc để trống");
  if (new Date(endsAt + "Z") <= new Date(startsAt + "Z")) throw new LoiApiDonHang(400, "Thời gian kết thúc phải sau thời gian bắt đầu");
  if (typeof body.is_active !== "boolean") throw new LoiApiDonHang(400, "Trạng thái kích hoạt không hợp lệ");
  return { code, campaignName, description: description || null, discountType, discountValue, minimumSubtotal, maximumDiscount, quantityLimit, perCustomerLimit, startsAt, endsAt, isActive: body.is_active };
}

// Trả lỗi thống nhất khi schema chưa hỗ trợ voucher.
function voucherTableUnavailable(res) {
  if (coBangVoucher && coCotVoucherDonHang && coCotTrangThaiLuotVoucher && coCotMetadataVoucher) return false;
  res.status(503).json({ success: false, message: "Voucher cần các migration 004, 006 và 007 được áp dụng trước khi sử dụng" });
  return true;
}

// Lấy danh sách voucher và các trạng thái dùng trong bảng quản trị.
app.get("/api/admin/vouchers", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
  const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 20));
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const type = ["percentage", "fixed"].includes(req.query.type) ? req.query.type : "all";
  const status = ["active", "inactive", "scheduled", "expired", "exhausted"].includes(req.query.status) ? req.query.status : "all";
  let dateFrom = null;
  let dateTo = null;
  for (const [key, label] of [["date_from", "Ngày bắt đầu lọc"], ["date_to", "Ngày kết thúc lọc"]]) {
    const value = req.query[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return res.status(400).json({ success: false, message: `${label} không hợp lệ` });
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return res.status(400).json({ success: false, message: `${label} không hợp lệ` });
    }
    if (key === "date_from") dateFrom = value;
    else dateTo = value;
  }
  if (dateFrom && dateTo && dateFrom > dateTo) {
    return res.status(400).json({ success: false, message: "Ngày bắt đầu không thể sau ngày kết thúc" });
  }
  const where = [];
  const params = [];
  if (query) { where.push("(code LIKE ? OR campaign_name LIKE ?)"); const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`; params.push(term, term); }
  if (type !== "all") { where.push("discount_type = ?"); params.push(type); }
  if (dateFrom) { where.push("ends_at >= ?"); params.push(`${dateFrom} 00:00:00`); }
  if (dateTo) { where.push("starts_at < DATE_ADD(?, INTERVAL 1 DAY)"); params.push(`${dateTo} 00:00:00`); }
  if (status === "inactive") where.push("is_active = 0");
  if (status === "scheduled") where.push("is_active = 1 AND starts_at > UTC_TIMESTAMP()");
  if (status === "expired") where.push("is_active = 1 AND ends_at < UTC_TIMESTAMP()");
  if (status === "exhausted") where.push("used_count >= quantity_limit");
  if (status === "active") where.push("is_active = 1 AND starts_at <= UTC_TIMESTAMP() AND ends_at >= UTC_TIMESTAMP() AND used_count < quantity_limit");
  const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
  try {
    const [[count]] = await pool.execute(`SELECT COUNT(*) AS total FROM vouchers ${filter}`, params);
    const [rows] = await pool.execute(
      `SELECT id, code, campaign_name, description, discount_type, discount_value, minimum_subtotal,
              maximum_discount, quantity_limit, per_customer_limit, used_count, starts_at, ends_at, is_active,
              CASE WHEN is_active = 0 THEN 'inactive' WHEN starts_at > UTC_TIMESTAMP() THEN 'scheduled'
                   WHEN ends_at < UTC_TIMESTAMP() THEN 'expired' WHEN used_count >= quantity_limit THEN 'exhausted' ELSE 'active' END AS status
       FROM vouchers ${filter} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit],
    );
    const ids = rows.map((row) => row.id);
    const usageMap = new Map();
    if (ids.length) {
      const [usageRows] = await pool.execute(
        `SELECT voucher_id,
          SUM(CASE WHEN usage_status = 'reserved' THEN 1 ELSE 0 END) AS reserved_count,
          SUM(CASE WHEN usage_status = 'redeemed' THEN 1 ELSE 0 END) AS redeemed_count
         FROM voucher_redemptions WHERE voucher_id IN (${ids.map(() => "?").join(",")}) GROUP BY voucher_id`, ids,
      );
      for (const usage of usageRows) usageMap.set(Number(usage.voucher_id), usage);
    }
    res.json({ success: true, data: rows.map((row) => ({ ...row, reserved_count: Number(usageMap.get(Number(row.id))?.reserved_count || 0), redeemed_count: Number(usageMap.get(Number(row.id))?.redeemed_count || 0) })), pagination: { page, limit, total: Number(count.total), total_pages: Math.ceil(Number(count.total) / limit) } });
  } catch (error) {
    console.error("Lỗi lấy mã giảm giá quản trị:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể tải danh sách mã giảm giá" });
  }
});

// Lấy chi tiết voucher và dữ liệu sử dụng cần hiển thị.
app.get("/api/admin/vouchers/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã voucher không hợp lệ" });
  try {
    const [[voucher]] = await pool.execute(
      `SELECT id, code, campaign_name, description, discount_type, discount_value, minimum_subtotal,
        maximum_discount, quantity_limit, per_customer_limit, used_count, starts_at, ends_at, is_active, created_at, updated_at,
        CASE WHEN is_active = 0 THEN 'inactive' WHEN starts_at > UTC_TIMESTAMP() THEN 'scheduled'
          WHEN ends_at < UTC_TIMESTAMP() THEN 'expired' WHEN used_count >= quantity_limit THEN 'exhausted' ELSE 'active' END AS status
       FROM vouchers WHERE id = ? LIMIT 1`, [id],
    );
    if (!voucher) return res.status(404).json({ success: false, message: "Không tìm thấy voucher" });
    const [redemptions] = await pool.execute(
      `SELECT r.order_id, r.voucher_code_snapshot, r.discount_amount, r.usage_status, r.customer_id, r.created_at,
        COALESCE(u.full_name, o.recipient_name) AS customer_name,
        o.status AS order_status, o.total_amount
       FROM voucher_redemptions r INNER JOIN orders o ON o.id = r.order_id
       LEFT JOIN users u ON u.id = COALESCE(r.customer_id, o.customer_id)
       WHERE r.voucher_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 100`, [id],
    );
    const [[usageSummary]] = await pool.execute(
      `SELECT SUM(CASE WHEN usage_status = 'reserved' THEN 1 ELSE 0 END) AS reserved_count,
        SUM(CASE WHEN usage_status = 'redeemed' THEN 1 ELSE 0 END) AS redeemed_count,
        SUM(CASE WHEN usage_status = 'released' THEN 1 ELSE 0 END) AS released_count
       FROM voucher_redemptions WHERE voucher_id = ?`, [id],
    );
    return res.json({ success: true, data: { voucher: { ...voucher, id: Number(voucher.id), discount_value: Number(voucher.discount_value), minimum_subtotal: Number(voucher.minimum_subtotal), maximum_discount: voucher.maximum_discount == null ? null : Number(voucher.maximum_discount), quantity_limit: Number(voucher.quantity_limit), per_customer_limit: voucher.per_customer_limit == null ? null : Number(voucher.per_customer_limit), used_count: Number(voucher.used_count), is_active: Boolean(voucher.is_active) }, usage_summary: { reserved_count: Number(usageSummary.reserved_count || 0), redeemed_count: Number(usageSummary.redeemed_count || 0), released_count: Number(usageSummary.released_count || 0) }, redemptions: redemptions.map((row) => ({ ...row, order_id: String(row.order_id), customer_id: row.customer_id == null ? null : Number(row.customer_id), discount_amount: Number(row.discount_amount), total_amount: Number(row.total_amount) })) } });
  } catch (error) {
    console.error("Lỗi tải chi tiết voucher:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải chi tiết voucher" });
  }
});

// Kiểm tra dữ liệu cấu hình trước khi tạo voucher.
app.post("/api/admin/vouchers", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  try {
    const data = docDuLieuVoucher(req.body);
    const [result] = await pool.execute(
      `INSERT INTO vouchers (code, campaign_name, description, discount_type, discount_value, minimum_subtotal,
        maximum_discount, quantity_limit, per_customer_limit, starts_at, ends_at, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.code, data.campaignName, data.description, data.discountType, data.discountValue, data.minimumSubtotal, data.maximumDiscount, data.quantityLimit, data.perCustomerLimit, data.startsAt, data.endsAt, data.isActive],
    );
    res.status(201).json({ success: true, message: "Đã tạo mã giảm giá", data: { id: String(result.insertId) } });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Mã giảm giá đã tồn tại" });
    console.error("Lỗi tạo mã giảm giá:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể tạo mã giảm giá" });
  }
});

// Kiểm tra và cập nhật thông tin voucher đã có.
app.put("/api/admin/vouchers/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã chương trình không hợp lệ" });
  let connection;
  try {
    const data = docDuLieuVoucher(req.body);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[existing]] = await connection.execute("SELECT used_count FROM vouchers WHERE id = ? FOR UPDATE", [id]);
    if (!existing) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy mã giảm giá" }); }
    if (data.quantityLimit < Number(existing.used_count)) throw new LoiApiDonHang(409, "Số lượng phát hành không thể thấp hơn số lượt đã sử dụng");
    await connection.execute(
      `UPDATE vouchers SET code = ?, campaign_name = ?, description = ?, discount_type = ?, discount_value = ?,
        minimum_subtotal = ?, maximum_discount = ?, quantity_limit = ?, per_customer_limit = ?, starts_at = ?, ends_at = ?, is_active = ?
       WHERE id = ?`,
      [data.code, data.campaignName, data.description, data.discountType, data.discountValue, data.minimumSubtotal, data.maximumDiscount, data.quantityLimit, data.perCustomerLimit, data.startsAt, data.endsAt, data.isActive, id],
    );
    await connection.commit();
    res.json({ success: true, message: "Đã cập nhật mã giảm giá" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ success: false, message: "Mã giảm giá đã tồn tại" });
    console.error("Lỗi sửa mã giảm giá:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể cập nhật mã giảm giá" });
  } finally { connection?.release(); }
});

// Bật hoặc tắt khả năng áp dụng voucher trong checkout.
app.patch("/api/admin/vouchers/:id/active", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1 || typeof req.body?.is_active !== "boolean") return res.status(400).json({ success: false, message: "Thông tin trạng thái mã giảm giá không hợp lệ" });
  try {
    const [result] = await pool.execute("UPDATE vouchers SET is_active = ? WHERE id = ?", [req.body.is_active, id]);
    if (!result.affectedRows) return res.status(404).json({ success: false, message: "Không tìm thấy mã giảm giá" });
    res.json({ success: true, message: req.body.is_active ? "Đã kích hoạt mã giảm giá" : "Đã tạm ngừng mã giảm giá" });
  } catch (error) {
    console.error("Lỗi đổi trạng thái voucher:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể cập nhật trạng thái mã giảm giá" });
  }
});

// Kiểm tra lịch sử liên quan trước khi xóa voucher.
app.delete("/api/admin/vouchers/:id", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "Mã voucher không hợp lệ" });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[voucher]] = await connection.execute("SELECT id, code FROM vouchers WHERE id = ? FOR UPDATE", [id]);
    if (!voucher) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy voucher" }); }
    const [[history]] = await connection.execute(
      `SELECT
        (SELECT COUNT(*) FROM voucher_redemptions WHERE voucher_id = ?) AS redemption_count,
        (SELECT COUNT(*) FROM orders WHERE voucher_id = ? OR (voucher_id IS NULL AND voucher_code = ?)) AS order_count`,
      [id, id, voucher.code],
    );
    if (Number(history.redemption_count) > 0 || Number(history.order_count) > 0) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "Voucher đã có lịch sử đơn hàng hoặc lượt sử dụng; hãy tạm ngừng thay vì xóa để bảo toàn lịch sử." });
    }
    await connection.execute("DELETE FROM vouchers WHERE id = ?", [id]);
    await connection.commit();
    return res.json({ success: true, message: "Đã xóa voucher chưa được sử dụng" });
  } catch (error) {
    await connection?.rollback().catch(() => {});
    console.error("Lỗi xóa voucher:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể xóa voucher" });
  } finally { connection?.release(); }
});

// Lấy voucher đang áp dụng và tính điều kiện theo phiên nếu có.
app.get("/api/vouchers/available", xacThucTokenTuyChon, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  try {
    const customerId = req.user?.id ?? null;
    const [rows] = await pool.execute(
      `SELECT v.id, v.code, v.campaign_name, v.description, v.discount_type, v.discount_value,
        v.minimum_subtotal, v.maximum_discount, v.per_customer_limit, v.starts_at, v.ends_at,
        v.quantity_limit - v.used_count AS remaining_count
       FROM vouchers v
       LEFT JOIN (
         SELECT voucher_id, COUNT(*) AS used_count FROM voucher_redemptions
         WHERE customer_id = ? AND usage_status <> 'released' GROUP BY voucher_id
       ) usage_by_customer ON usage_by_customer.voucher_id = v.id
       WHERE v.is_active = 1 AND v.starts_at <= UTC_TIMESTAMP() AND v.ends_at >= UTC_TIMESTAMP()
         AND v.used_count < v.quantity_limit
         AND (v.per_customer_limit IS NULL OR (? IS NOT NULL AND COALESCE(usage_by_customer.used_count, 0) < v.per_customer_limit))
       ORDER BY v.ends_at ASC, v.id ASC LIMIT 100`,
      [customerId, customerId],
    );
    return res.json({ success: true, data: rows.map((row) => ({
      id: String(row.id), code: row.code, campaign_name: row.campaign_name, description: row.description,
      discount_type: row.discount_type, discount_value: Number(row.discount_value),
      minimum_subtotal: Number(row.minimum_subtotal), maximum_discount: row.maximum_discount == null ? null : Number(row.maximum_discount),
      per_customer_limit: row.per_customer_limit == null ? null : Number(row.per_customer_limit),
      starts_at: row.starts_at, ends_at: row.ends_at, remaining_count: Number(row.remaining_count),
    })) });
  } catch (error) {
    console.error("Lỗi lấy voucher khả dụng:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải mã giảm giá khả dụng" });
  }
});

// Kiểm tra mã với dữ liệu giỏ và tài khoản trước khi tạo đơn.
app.post("/api/vouchers/validate", xacThucTokenTuyChon, async (req, res) => {
  if (voucherTableUnavailable(res)) return;
  try {
    const code = chuanHoaMaVoucher(req.body?.code);
    if (!code) throw new LoiApiDonHang(400, "Vui lòng nhập mã giảm giá");
    if (!Array.isArray(req.body?.items) || req.body.items.length < 1 || req.body.items.length > 100) throw new LoiApiDonHang(400, "Danh sách sản phẩm không hợp lệ");
    const items = req.body.items.map((item, index) => {
      if (item?.item_type !== undefined &&
          !["product", "variant"].includes(item.item_type)) {
        throw new LoiApiDonHang(400, `Loại dòng hàng thứ ${index + 1} không hợp lệ`);
      }
      if (item?.item_type === "variant" && item.variant_id == null) {
        throw new LoiApiDonHang(400, `Variant thứ ${index + 1} không có mã hợp lệ`);
      }
      return {
        productId: docSoNguyenDuong(item?.product_id, `Mã sản phẩm thứ ${index + 1}`),
        variantId: item?.variant_id == null
          ? null
          : docSoNguyenDuong(item.variant_id, `Mã Variant thứ ${index + 1}`),
        quantity: docSoNguyenDuong(item?.quantity, `Số lượng thứ ${index + 1}`),
      };
    });
    const lineKeys = items.map((item) => item.variantId === null
      ? `product:${item.productId}`
      : `variant:${item.variantId}`);
    if (new Set(lineKeys).size !== items.length || items.some(({ quantity }) => quantity > 1000000)) throw new LoiApiDonHang(400, "Sản phẩm hoặc số lượng không hợp lệ");
    const ids = [...new Set(items.map((item) => item.productId))].sort((a, b) => a - b);
    const [products] = await pool.execute(`SELECT id, price, active, stock FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    const productMap = new Map(products.map((product) => [Number(product.id), product]));
    const usesVariantInventory = coBangVariant &&
      coCotVariantOrderItem &&
      coCotVariantNameSnapshot &&
      coCotVariantInventory;
    if (!usesVariantInventory && items.some((item) => item.variantId !== null)) {
      throw new LoiApiDonHang(503, "Xác minh giá Variant chưa được kích hoạt");
    }
    if (usesVariantInventory) {
      const unresolved = items.filter((item) => item.variantId === null);
      const candidatesByProduct = new Map();
      if (ids.length) {
        const [candidateRows] = await pool.execute(
          `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                  v.is_active, v.combination_hash,
                  COUNT(mapping.option_value_id) AS option_count
           FROM product_variants v
           LEFT JOIN product_variant_option_values mapping
             ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
           WHERE v.product_id IN (${ids.map(() => "?").join(",")})
           GROUP BY v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                    v.is_active, v.combination_hash`,
          ids,
        );
        for (const variant of candidateRows) {
          const productId = Number(variant.product_id);
          const candidates = candidatesByProduct.get(productId) || [];
          candidates.push(variant);
          candidatesByProduct.set(productId, candidates);
        }
      }
      if (unresolved.length) {
        for (const item of unresolved) {
          const candidates = candidatesByProduct.get(item.productId) || [];
          const safeDefault = resolveSafeDefaultVariant(candidates);
          if (!safeDefault) {
            throw new LoiApiDonHang(
              409,
              hasRealClassifiedVariants(candidates)
                ? "Sản phẩm có phân loại; hãy chọn Variant trên trang chi tiết"
                : "Không xác định an toàn được Variant mặc định",
            );
          }
          item.variantId = Number(safeDefault.id);
        }
      }
      for (const item of items) {
        if (!isAllowedVariantSelection(
          candidatesByProduct.get(item.productId) || [],
          item.variantId,
        )) {
          throw new LoiApiDonHang(409, "Variant đã chọn không khớp với phân loại thực tế của sản phẩm");
        }
      }
      if (new Set(items.map((item) => item.variantId)).size !== items.length) {
        throw new LoiApiDonHang(400, "Variant trùng lặp trong giỏ hàng");
      }
      const variantIds = [...new Set(items.map((item) => item.variantId))].sort((a, b) => a - b);
      const [variants] = await pool.execute(
        `SELECT id, product_id, price, stock, is_active FROM product_variants
         WHERE id IN (${variantIds.map(() => "?").join(",")})`,
        variantIds,
      );
      const variantMap = new Map(variants.map((variant) => [Number(variant.id), variant]));
      let subtotalCents = 0n;
      for (const item of items) {
        const product = productMap.get(item.productId);
        const variant = variantMap.get(item.variantId);
        if (!product || !product.active || !variant || !variant.is_active ||
            Number(variant.product_id) !== item.productId ||
            Number(variant.stock) < item.quantity) {
          throw new LoiApiDonHang(409, "Giỏ hàng có Variant không còn khả dụng hoặc không đủ tồn kho");
        }
        subtotalCents += doiSangSoTienXu(variant.price) * BigInt(item.quantity);
      }
      if (subtotalCents > 99999999999999n) throw new LoiApiDonHang(400, "Tổng tiền giỏ hàng vượt giới hạn cho phép");
      const checked = await kiemTraVoucher(
        pool,
        code,
        subtotalCents,
        false,
        req.user?.id ?? null,
      );
      return res.json({ success: true, data: { code: checked.voucher.code, campaign_name: checked.voucher.campaign_name, description: checked.voucher.description || null, discount_type: checked.voucher.discount_type, discount_value: Number(checked.voucher.discount_value), minimum_subtotal: Number(checked.voucher.minimum_subtotal), maximum_discount: checked.voucher.maximum_discount == null ? null : Number(checked.voucher.maximum_discount), subtotal: Number(doiTuSoTienXu(subtotalCents)), discount_amount: Number(doiTuSoTienXu(checked.discountCents)), total_after_discount: Number(doiTuSoTienXu(subtotalCents - checked.discountCents)) } });
    }
    let subtotalCents = 0n;
    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product || !product.active || Number(product.stock) < item.quantity) throw new LoiApiDonHang(409, "Giỏ hàng có sản phẩm không còn khả dụng hoặc không đủ tồn kho");
      subtotalCents += doiSangSoTienXu(product.price) * BigInt(item.quantity);
    }
    if (subtotalCents > 99999999999999n) throw new LoiApiDonHang(400, "Tổng tiền giỏ hàng vượt giới hạn cho phép");
    const checked = await kiemTraVoucher(pool, code, subtotalCents, false, req.user?.id ?? null);
    res.json({ success: true, data: { code: checked.voucher.code, campaign_name: checked.voucher.campaign_name, description: checked.voucher.description || null, discount_type: checked.voucher.discount_type, discount_value: Number(checked.voucher.discount_value), minimum_subtotal: Number(checked.voucher.minimum_subtotal), maximum_discount: checked.voucher.maximum_discount == null ? null : Number(checked.voucher.maximum_discount), subtotal: Number(doiTuSoTienXu(subtotalCents)), discount_amount: Number(doiTuSoTienXu(checked.discountCents)), total_after_discount: Number(doiTuSoTienXu(subtotalCents - checked.discountCents)) } });
  } catch (error) {
    if (error instanceof LoiApiDonHang) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Lỗi xác minh mã giảm giá:", error.code || "UNKNOWN");
    res.status(500).json({ success: false, message: "Không thể xác minh mã giảm giá" });
  }
});

// Tạo đơn COD trong transaction, khóa tồn kho và kiểm tra yêu cầu trùng.
async function xuLyTaoDonHang(req, res, { customerIdOverride = null, adminInitiated = false } = {}) {
  const checkoutCustomerId = customerIdOverride ?? req.user?.id ?? null;
  const isAccountCheckout = checkoutCustomerId !== null;
  const useCustomerCart = isAccountCheckout && !adminInitiated;
  let connection;
  let transactionStarted = false;
  let idempotencyKey = null;
  let requestFingerprint = null;
  const voucherSelectColumns = cotVoucherDonHangSelect();

  try {
    if (!coBangKhuVucVanChuyen || !coCotSnapshotKhuVucVanChuyen) {
      throw new LoiApiDonHang(503, "Chức năng phí vận chuyển theo khu vực chưa được kích hoạt; đơn hàng chưa được tạo");
    }
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new LoiApiDonHang(400, "Dữ liệu đơn hàng không hợp lệ");
    }
    const paymentMethod = body.payment_method;
    if (paymentMethod !== "cod") {
      throw new LoiApiDonHang(
        400,
        "Phương thức thanh toán không hợp lệ; hiện chỉ hỗ trợ COD",
      );
    }
    const voucherCode = chuanHoaMaVoucher(body.voucher_code);
    const shippingRegionCode = typeof body.shipping_region_code === "string" ? body.shipping_region_code.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/.test(shippingRegionCode)) {
      throw new LoiApiDonHang(400, "Vui lòng chọn khu vực giao hàng hợp lệ");
    }
    if (voucherCode && (!coBangVoucher || !coCotVoucherDonHang || !coCotTrangThaiLuotVoucher || !coCotMetadataVoucher)) {
      throw new LoiApiDonHang(503, "Chức năng mã giảm giá chưa được kích hoạt trong cơ sở dữ liệu");
    }

    const addressId = isAccountCheckout
      ? docSoNguyenDuong(body.address_id, "Địa chỉ nhận hàng")
      : null;
    let shippingDetails;
    if (!isAccountCheckout) {
      const guest = body.guest;
      const recipientName =
        typeof guest?.recipient_name === "string"
          ? guest.recipient_name.trim()
          : "";
      const recipientPhone =
        typeof guest?.recipient_phone === "string"
          ? guest.recipient_phone.trim()
          : "";
      const shippingAddress =
        typeof guest?.shipping_address === "string"
          ? guest.shipping_address.trim()
          : "";
      if (!recipientName || recipientName.length > 100) {
        throw new LoiApiDonHang(400, "Vui lòng nhập họ tên người nhận hợp lệ");
      }
      if (!/^[+\d][+\d\s().-]{5,19}$/.test(recipientPhone)) {
        throw new LoiApiDonHang(400, "Vui lòng nhập số điện thoại hợp lệ");
      }
      if (!shippingAddress || shippingAddress.length > 2000) {
        throw new LoiApiDonHang(400, "Vui lòng nhập địa chỉ nhận hàng hợp lệ");
      }
      const coordinateError = kiemTraToaDo(guest);
      if (coordinateError) throw new LoiApiDonHang(400, coordinateError);
      if (guest.delivery_note != null &&
        (typeof guest.delivery_note !== "string" || guest.delivery_note.trim().length > 500)) {
        throw new LoiApiDonHang(400, "Ghi chú giao hàng không hợp lệ");
      }
      shippingDetails = {
        id: null,
        recipient_name: recipientName,
        phone: recipientPhone,
        address: shippingAddress,
        province_name: typeof guest?.province === "string" ? guest.province.trim() || null : null,
        ward_name: typeof guest?.ward === "string" ? guest.ward.trim() || null : null,
        shipping_latitude: guest?.latitude == null ? null : Number(guest.latitude),
        shipping_longitude: guest?.longitude == null ? null : Number(guest.longitude),
        delivery_note: typeof guest?.delivery_note === "string" ? guest.delivery_note.trim() || null : null,
      };
    }
    if (
      !Array.isArray(body.items) ||
      body.items.length < 1 ||
      body.items.length > 100
    ) {
      throw new LoiApiDonHang(400, "Đơn hàng phải có từ 1 đến 100 sản phẩm");
    }

    const requestedItems = body.items.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new LoiApiDonHang(400, `Sản phẩm thứ ${index + 1} không hợp lệ`);
      }
      if (item.item_type !== undefined &&
          !["product", "variant"].includes(item.item_type)) {
        throw new LoiApiDonHang(400, `Loại dòng hàng thứ ${index + 1} không hợp lệ`);
      }
      const productId = docSoNguyenDuong(
        item.product_id,
        `Mã sản phẩm thứ ${index + 1}`,
      );
      const variantId = item.variant_id === undefined || item.variant_id === null
        ? null
        : docSoNguyenDuong(item.variant_id, `Mã Variant thứ ${index + 1}`);
      if (item.item_type === "variant" && variantId === null) {
        throw new LoiApiDonHang(400, `Variant thứ ${index + 1} không có mã hợp lệ`);
      }
      if (variantId !== null &&
          (!coBangVariant || !coCotVariantOrderItem ||
            !coCotVariantNameSnapshot || !coCotVariantInventory)) {
        throw new LoiApiDonHang(503, "Checkout Variant chưa được kích hoạt đầy đủ; đơn hàng chưa được tạo");
      }
      if (variantId !== null &&
          ((typeof item.price_snapshot !== "string" && typeof item.price_snapshot !== "number") ||
            !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(item.price_snapshot)) ||
            (item.price_confirmation_token !== undefined &&
              (typeof item.price_confirmation_token !== "string" ||
                item.price_confirmation_token.length > 2048)))) {
        throw new LoiApiDonHang(400, "Thiếu giá đã xác nhận hoặc token báo giá Variant không hợp lệ");
      }
      const quantity = docSoNguyenDuong(
        item.quantity,
        `Số lượng sản phẩm thứ ${index + 1}`,
      );
      if (quantity > 1000000) {
        throw new LoiApiDonHang(
          400,
          "Số lượng mỗi sản phẩm vượt giới hạn cho phép",
        );
      }
      return {
        itemType: "product",
        productId,
        variantId,
        quantity,
        priceSnapshot: item.price_snapshot,
        priceConfirmationToken: item.price_confirmation_token,
      };
    });

    const requestKeys = requestedItems.map((item) => item.variantId === null
      ? `product:${item.productId}`
      : `variant:${item.variantId}`);
    if (new Set(requestKeys).size !== requestKeys.length) {
      throw new LoiApiDonHang(
        400,
        "Mỗi sản phẩm hoặc Variant chỉ được xuất hiện một lần trong đơn hàng",
      );
    }
    const requestedIds = [...new Set(requestedItems.map((item) => item.productId))];

    const suppliedIdempotencyKey = req.get("Idempotency-Key");
    if (
      typeof suppliedIdempotencyKey !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        suppliedIdempotencyKey,
      )
    ) {
      throw new LoiApiDonHang(400, "Mã yêu cầu đặt hàng không hợp lệ");
    }
    idempotencyKey = suppliedIdempotencyKey.toLowerCase();
    const fingerprintInput = {
      customer_id: checkoutCustomerId,
      address_id: addressId,
      guest: isAccountCheckout ? null : shippingDetails,
      payment_method: paymentMethod,
      shipping_region_code: shippingRegionCode,
      ...(voucherCode ? { voucher_code: voucherCode } : {}),
      items: requestedItems
        .slice()
        .sort((left, right) => Number(left.productId) - Number(right.productId) ||
          Number(left.variantId || 0) - Number(right.variantId || 0))
        .map((item) => item.variantId === null
          ? { productId: item.productId, quantity: item.quantity }
          : { productId: item.productId, variantId: item.variantId, quantity: item.quantity }),
    };
    requestFingerprint = crypto
      .createHash("sha256")
      .update(JSON.stringify(fingerprintInput))
      .digest("hex");

    const [existing] = await pool.execute(
      `SELECT id, customer_id, user_address_id, recipient_name, recipient_phone,
              shipping_address${cotViTriGiaoHangSelect()}, subtotal, shipping_fee${cotKhuVucVanChuyenDonHangSelect()}, total_amount, status,
              payment_method, payment_status, created_at, updated_at,
              idempotency_key, request_fingerprint${voucherSelectColumns}
       FROM orders WHERE idempotency_key = ? LIMIT 1`,
      [idempotencyKey],
    );
    if (existing.length) {
      if (existing[0].request_fingerprint !== requestFingerprint) {
        throw new LoiApiDonHang(
          409,
          "Mã yêu cầu này đã được dùng cho nội dung đơn hàng khác",
        );
      }
      const itemsByOrder = await layChiTietDonHang(pool, [existing[0].id]);
      return res.status(200).json({
        success: true,
        message: "Đơn hàng đã được tạo trước đó",
        data: {
          ...chuanHoaDonHang(
            existing[0],
            itemsByOrder.get(String(existing[0].id)) || [],
          ),
          customer_type:
            existing[0].customer_id === null ? "guest" : "account",
        },
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    // Khóa cấu hình khu vực trong lúc tính và lưu phí vào đơn.
    const [shippingRegions] = await connection.execute(
      "SELECT region_code, region_name, fee FROM shipping_regions WHERE region_code = ? AND is_active = TRUE FOR UPDATE",
      [shippingRegionCode],
    );
    if (!shippingRegions.length || shippingRegions[0].fee === null) {
      throw new LoiApiDonHang(
        409,
        "Khu vực giao hàng chưa có phí chính thức; đơn hàng chưa được tạo",
      );
    }
    const shippingFeeCents = doiSangSoTienXu(
      String(shippingRegions[0].fee),
    );
    const shippingRegion = shippingRegions[0];

    if (isAccountCheckout) {
      const [addressRows] = await connection.execute(
        `SELECT id, recipient_name, phone, address, latitude, longitude${coCotDiaChiGiaoHangMoRong ? ", province_name, ward_name, delivery_note" : ""}
         FROM user_addresses
         WHERE id = ? AND user_id = ?
         FOR UPDATE`,
        [addressId, checkoutCustomerId],
      );
      if (!addressRows.length) {
        throw new LoiApiDonHang(400, "Địa chỉ nhận hàng không hợp lệ");
      }
      shippingDetails = addressRows[0];
      // Địa chỉ cũ có tọa độ lỗi vẫn dùng được để giao hàng theo địa chỉ chữ.
      if (kiemTraToaDo(shippingDetails)) {
        shippingDetails.latitude = shippingDetails.longitude = null;
      }
    }
    if (!coCotDonHangGiaoHangMoRong &&
      (shippingDetails.delivery_note || shippingDetails.shipping_latitude != null || shippingDetails.latitude != null)) {
      throw new LoiApiDonHang(503, "Hệ thống chưa hỗ trợ lưu vị trí hoặc ghi chú giao hàng vào đơn hàng.");
    }

    const hasVariantOrderInventory = coBangVariant &&
      coCotVariantOrderItem &&
      coCotVariantInventory;
    if (hasVariantOrderInventory && !coCotVariantNameSnapshot) {
      throw new LoiApiDonHang(503, "Cần kích hoạt snapshot tên Variant trước khi nhận đơn hàng");
    }
    const usesVariantInventory = hasVariantOrderInventory &&
      coCotVariantNameSnapshot;
    const storedCartPrices = new Map();
    if (useCustomerCart && usesVariantInventory && coBangVariantCart) {
      const [cartRows] = await connection.execute(
        `SELECT variant_id, unit_price_snapshot
         FROM cart_items
         WHERE user_id = ? AND item_type = 'variant'
         FOR UPDATE`,
        [checkoutCustomerId],
      );
      for (const row of cartRows) {
        storedCartPrices.set(Number(row.variant_id), String(row.unit_price_snapshot));
      }
    }

    // Khóa sản phẩm theo thứ tự mã để các yêu cầu tạo đơn có thứ tự khóa nhất quán.
    const productsById = new Map();
    for (const productId of [...requestedIds].sort((a, b) => a - b)) {
      const [productRows] = await connection.execute(
        `SELECT id, name, category, image, price, stock, active
         FROM products
         WHERE id = ?
         FOR UPDATE`,
        [productId],
      );
      if (!productRows.length) {
        throw new LoiApiDonHang(404, `Không tìm thấy sản phẩm mã ${productId}`);
      }
      const product = productRows[0];
      if (!product.active) {
        throw new LoiApiDonHang(
          409,
          `Sản phẩm “${product.name}” hiện không kinh doanh`,
        );
      }
      productsById.set(productId, product);
    }

    const variantsById = new Map();
    if (usesVariantInventory) {
      const unresolvedProductIds = [...new Set(
        requestedItems
          .filter((item) => item.itemType === "product" && item.variantId === null)
          .map((item) => item.productId),
      )].sort((a, b) => a - b);
      const candidatesByProduct = new Map();
      if (requestedIds.length) {
        const [candidateRows] = await connection.execute(
          `SELECT v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                  v.is_active, v.combination_hash,
                  COUNT(mapping.option_value_id) AS option_count
           FROM product_variants v
           LEFT JOIN product_variant_option_values mapping
             ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
           WHERE v.product_id IN (${requestedIds.map(() => "?").join(",")})
           GROUP BY v.id, v.product_id, v.sku, v.price, v.stock, v.is_default,
                    v.is_active, v.combination_hash
           ORDER BY v.product_id, v.id`,
          requestedIds,
        );
        for (const variant of candidateRows) {
          const productId = Number(variant.product_id);
          const candidates = candidatesByProduct.get(productId) || [];
          candidates.push(variant);
          candidatesByProduct.set(productId, candidates);
        }
      }
      if (unresolvedProductIds.length) {
        for (const item of requestedItems) {
          if (item.variantId !== null) continue;
          const candidates = candidatesByProduct.get(item.productId) || [];
          const safeDefault = resolveSafeDefaultVariant(candidates);
          if (!safeDefault) {
            throw new LoiApiDonHang(
              409,
              hasRealClassifiedVariants(candidates)
                ? `Sản phẩm “${productsById.get(item.productId).name}” có phân loại; hãy chọn Variant trên trang chi tiết`
                : `Không xác định an toàn được Variant mặc định của “${productsById.get(item.productId).name}”`,
            );
          }
          item.variantId = Number(safeDefault.id);
          item.legacyProductRequest = true;
        }
      }
      for (const item of requestedItems) {
        if (!isAllowedVariantSelection(
          candidatesByProduct.get(item.productId) || [],
          item.variantId,
        )) {
          throw new LoiApiDonHang(
            409,
            `Variant đã chọn của “${productsById.get(item.productId).name}” không khớp với phân loại thực tế`,
          );
        }
      }

      const orderVariantKeys = requestedItems
        .filter((item) => item.itemType === "product")
        .map((item) => item.variantId);
      if (new Set(orderVariantKeys).size !== orderVariantKeys.length) {
        throw new LoiApiDonHang(
          400,
          "Các dòng hàng trùng Variant phải được gộp trước khi thanh toán",
        );
      }

      const variantKeys = [...new Set(orderVariantKeys)];
      for (const variantId of [...variantKeys].sort((a, b) => a - b)) {
        const [[variant]] = await connection.execute(
          `SELECT id, product_id, sku, price, stock, image, is_active
           FROM product_variants
           WHERE id = ?
           FOR UPDATE`,
          [variantId],
        );
        if (!variant || !variant.is_active) {
          throw new LoiApiDonHang(409, "Một Variant trong giỏ hàng không còn kinh doanh");
        }
        const item = requestedItems.find((candidate) =>
          candidate.itemType === "product" && candidate.variantId === variantId);
        if (item) {
          if (Number(variant.product_id) !== item.productId) {
            throw new LoiApiDonHang(400, "Variant không thuộc sản phẩm đã gửi");
          }
          const product = productsById.get(item.productId);
          const savedPrice = item.priceSnapshot == null
            ? null
            : doiSangSoTienXu(String(item.priceSnapshot));
          const currentPrice = doiSangSoTienXu(String(variant.price));
          const accountCartPrice = storedCartPrices.get(variantId);
          const accountPriceChanged = accountCartPrice !== undefined &&
            doiSangSoTienXu(accountCartPrice) !== currentPrice;
          const submittedPriceChanged = savedPrice !== null &&
            savedPrice !== currentPrice;
          if ((accountPriceChanged || submittedPriceChanged) &&
              !verifyPriceToken(
                item.priceConfirmationToken,
                checkoutCustomerId ?? 0,
                variantId,
                variant.price,
              )) {
            throw new LoiApiDonHang(
              409,
              `Giá Variant “${product.name}” đã thay đổi; vui lòng xác nhận giá mới`,
            );
          }
          if (Number(variant.stock) < item.quantity) {
            throw new LoiApiDonHang(
              409,
              `Variant của sản phẩm “${product.name}” không đủ tồn kho`,
            );
          }
        }
        variantsById.set(variantId, variant);
      }

      const requiredVariantStock = new Map();
      for (const item of requestedItems.filter((candidate) => candidate.itemType === "product" && candidate.variantId != null)) {
        requiredVariantStock.set(item.variantId, (requiredVariantStock.get(item.variantId) || 0) + item.quantity);
      }
      for (const [variantId, requiredQuantity] of requiredVariantStock) {
        const variant = variantsById.get(variantId);
        if (!variant || Number(variant.stock) < requiredQuantity) {
          throw new LoiApiDonHang(409, "Tồn kho Variant không đủ");
        }
      }
    } else {
      for (const [productId, product] of productsById) {
        const requestedQuantity = requestedItems
          .filter((item) => item.productId === productId)
          .reduce((sum, item) => sum + item.quantity, 0);
        if (Number(product.stock) < requestedQuantity) {
          throw new LoiApiDonHang(
            409,
            `Sản phẩm “${product.name}” không đủ tồn kho`,
          );
        }
      }
    }

    const optionsByVariant = await layAnhChupTuyChonVariant(connection, [...variantsById.keys()]);
    const orderItems = requestedItems.map((item) => {
      const product = productsById.get(item.productId);
      const variant = item.variantId === null
        ? null
        : variantsById.get(item.variantId);
      const variantOptions = variant
        ? optionsByVariant.get(item.variantId) || []
        : null;
      let variantOrderLine = null;
      if (variant) {
        try {
          variantOrderLine = createVariantOrderLine(
            variant,
            item.productId,
            item.quantity,
            variantOptions,
          );
        } catch (error) {
          if (error.code !== "INVALID_VARIANT_ORDER_LINE") throw error;
          throw new LoiApiDonHang(
            409,
            `Variant của sản phẩm “${product.name}” không còn hợp lệ hoặc không đủ tồn kho`,
          );
        }
      }
      const unitPriceCents = doiSangSoTienXu(
        String(variantOrderLine?.unitPrice ?? product.price),
      );
      const lineTotalCents = unitPriceCents * BigInt(item.quantity);
      return {
        itemType: variantOrderLine ? variantOrderLine.itemType : "product",
        productId: item.productId,
        variantId: variantOrderLine ? variantOrderLine.variantId : null,
        product,
        variant,
        quantity: item.quantity,
        unitPriceCents,
        lineTotalCents,
        variantOptions: variantOrderLine?.variantOptions ?? null,
        variantNameSnapshot: variant
          ? variantOptions.map((option) => `${option.name}: ${option.value}`).join(" · ") || "Mặc định"
          : null,
        stockBefore: variantOrderLine?.stockBefore ?? null,
      };
    });

    const subtotalCents = orderItems.reduce(
      (sum, item) => sum + item.lineTotalCents,
      0n,
    );
    const voucherUse = voucherCode
      ? await kiemTraVoucher(connection, voucherCode, subtotalCents, true, checkoutCustomerId)
      : null;
    const discountCents = voucherUse?.discountCents || 0n;
    const totalCents = subtotalCents + shippingFeeCents - discountCents;
    const maxOrderCents = 99999999999999n; // Giới hạn giá trị theo độ chính xác của DECIMAL(14,2).
    if (totalCents > maxOrderCents) {
      throw new LoiApiDonHang(400, "Tổng tiền đơn hàng vượt giới hạn cho phép");
    }

    const variantStockState = new Map(
      [...variantsById].map(([variantId, variant]) => [variantId, Number(variant.stock)]),
    );
    for (const item of orderItems) {
      const before = item.variantId !== null
        ? variantStockState.get(item.variantId)
        : Number(item.product.stock);
      const [stockResult] = item.variantId !== null
        ? await connection.execute(
          `UPDATE product_variants
           SET stock = stock - ?
           WHERE id = ? AND is_active = 1 AND stock >= ?`,
          variantStockUpdateParams(item.variantId, item.quantity),
        )
        : await connection.execute(
          `UPDATE products
           SET stock = stock - ?
           WHERE id = ? AND active = 1 AND stock >= ?`,
          [item.quantity, item.productId, item.quantity],
        );
      if (stockResult.affectedRows !== 1) {
        throw new LoiApiDonHang(
          409,
          `Tồn kho ${item.variant ? "Variant của " : ""}sản phẩm “${item.product.name}” vừa thay đổi`,
        );
      }
      item.stockBefore = before;
      if (item.variantId !== null) variantStockState.set(item.variantId, before - item.quantity);
    }

    const subtotal = doiTuSoTienXu(subtotalCents);
    const shippingFee = doiTuSoTienXu(shippingFeeCents);
    const totalAmount = doiTuSoTienXu(totalCents);
    const discountAmount = doiTuSoTienXu(discountCents);
    const orderInsertSql = coCotDonHangGiaoHangMoRong
      ? (coBangVoucher && coCotVoucherDonHang
        ? `INSERT INTO orders
          (customer_id, user_address_id, recipient_name, recipient_phone, shipping_address,
           shipping_province_name, shipping_ward_name, shipping_latitude, shipping_longitude, delivery_note,
           subtotal, shipping_fee, shipping_region_code, shipping_region_name, total_amount, status, payment_method, payment_status,
           idempotency_key, request_fingerprint, voucher_id, voucher_code,
           voucher_campaign_name, voucher_discount_type, voucher_discount_value, discount_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_confirmation', ?, 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?)`
        : `INSERT INTO orders
          (customer_id, user_address_id, recipient_name, recipient_phone, shipping_address,
           shipping_province_name, shipping_ward_name, shipping_latitude, shipping_longitude, delivery_note,
           subtotal, shipping_fee, shipping_region_code, shipping_region_name, total_amount, status,
           payment_method, payment_status, idempotency_key, request_fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_confirmation', ?, 'unpaid', ?, ?)`)
      : (coBangVoucher && coCotVoucherDonHang
        ? `INSERT INTO orders
          (customer_id, user_address_id, recipient_name, recipient_phone, shipping_address,
           subtotal, shipping_fee, shipping_region_code, shipping_region_name, total_amount, status, payment_method, payment_status,
           idempotency_key, request_fingerprint, voucher_id, voucher_code,
           voucher_campaign_name, voucher_discount_type, voucher_discount_value, discount_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_confirmation', ?, 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?)`
        : `INSERT INTO orders
          (customer_id, user_address_id, recipient_name, recipient_phone,
           shipping_address, subtotal, shipping_fee, shipping_region_code, shipping_region_name, total_amount, status,
           payment_method, payment_status, idempotency_key, request_fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_confirmation', ?, 'unpaid', ?, ?)`);
    const orderParams = coCotDonHangGiaoHangMoRong
      ? [
          checkoutCustomerId,
          shippingDetails.id,
          shippingDetails.recipient_name,
          shippingDetails.phone,
          shippingDetails.address,
          shippingDetails.province_name ?? shippingDetails.shipping_province_name ?? null,
          shippingDetails.ward_name ?? shippingDetails.shipping_ward_name ?? null,
          shippingDetails.shipping_latitude ?? shippingDetails.latitude ?? null,
          shippingDetails.shipping_longitude ?? shippingDetails.longitude ?? null,
          shippingDetails.delivery_note ?? null,
          subtotal,
          shippingFee,
          shippingRegion.region_code,
          shippingRegion.region_name,
          totalAmount,
          paymentMethod,
          idempotencyKey,
          requestFingerprint,
        ]
      : [
          checkoutCustomerId,
          shippingDetails.id,
          shippingDetails.recipient_name,
          shippingDetails.phone,
          shippingDetails.address,
          subtotal,
          shippingFee,
          shippingRegion.region_code,
          shippingRegion.region_name,
          totalAmount,
          paymentMethod,
          idempotencyKey,
          requestFingerprint,
        ];
    if (coBangVoucher && coCotVoucherDonHang) {
      orderParams.push(
        voucherUse?.voucher.id ?? null,
        voucherUse?.voucher.code ?? null,
        voucherUse?.voucher.campaign_name ?? null,
        voucherUse?.voucher.discount_type ?? null,
        voucherUse?.voucher.discount_value ?? null,
        discountAmount,
      );
    }
    const [orderResult] = await connection.execute(orderInsertSql, orderParams);

    const orderId = orderResult.insertId;
    for (const item of orderItems) {
      if (coCotVariantOrderItem) {
        const variantNameColumn = coCotVariantNameSnapshot
          ? ", variant_name_snapshot"
          : "";
        const variantNameValue = coCotVariantNameSnapshot ? ", ?" : "";
        const params = [
          orderId,
          item.productId,
          item.product.name,
          item.product.category,
          item.product.image || null,
          doiTuSoTienXu(item.unitPriceCents),
          item.quantity,
          doiTuSoTienXu(item.lineTotalCents),
          item.itemType,
          item.variantId,
          item.variant?.sku || null,
          item.variantOptions ? JSON.stringify(item.variantOptions) : null,
        ];
        if (coCotVariantNameSnapshot) params.push(item.variantNameSnapshot);
        const [itemResult] = await connection.execute(
          `INSERT INTO order_items
            (order_id, product_id, product_name, product_category, product_image,
             unit_price, quantity, line_total, item_type, variant_id,
             variant_sku_snapshot, variant_options_snapshot${variantNameColumn})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${variantNameValue})`,
          params,
        );
        item.orderItemId = Number(itemResult.insertId);
      } else {
        await connection.execute(
          `INSERT INTO order_items
            (order_id, product_id, product_name, product_category, product_image,
             unit_price, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            orderId,
            item.productId,
            item.product.name,
            item.product.category,
            item.product.image || null,
            doiTuSoTienXu(item.unitPriceCents),
            item.quantity,
            doiTuSoTienXu(item.lineTotalCents),
          ],
        );
      }
    }

    if (coBangLichSuTonKho) {
      for (const item of orderItems) {
        const stockBefore = Number(item.stockBefore);
        if (item.variantId !== null && coCotVariantInventory) {
          const movementKey = crypto.createHash("sha256")
            .update(`order:${orderId}:item:${item.orderItemId}:sale`)
            .digest("hex");
          await connection.execute(
            `INSERT INTO inventory_movements
              (product_id, variant_id, order_item_id, idempotency_key, admin_user_id,
               movement_type, quantity, stock_before, stock_after, note)
             VALUES (?, ?, ?, ?, NULL, 'sale', ?, ?, ?, ?)`,
            [
              item.productId,
              item.variantId,
              item.orderItemId,
              movementKey,
              item.quantity,
              stockBefore,
              stockBefore - item.quantity,
              `Đơn hàng #${orderId}`,
            ],
          );
        } else {
          await connection.execute(
            `INSERT INTO inventory_movements
              (product_id, admin_user_id, movement_type, quantity, stock_before, stock_after, note)
             VALUES (?, NULL, 'sale', ?, ?, ?, ?)`,
            [item.productId, item.quantity, stockBefore, stockBefore - item.quantity, `Đơn hàng #${orderId}`],
          );
        }
      }
    }

    if (voucherUse) {
      const [usageResult] = await connection.execute(
        "UPDATE vouchers SET used_count = used_count + 1 WHERE id = ? AND is_active = 1 AND starts_at <= UTC_TIMESTAMP() AND ends_at >= UTC_TIMESTAMP() AND used_count < quantity_limit",
        [voucherUse.voucher.id],
      );
      if (usageResult.affectedRows !== 1) throw new LoiApiDonHang(409, "Mã giảm giá vừa hết lượt sử dụng");
      await connection.execute(
        coCotTrangThaiLuotVoucher
          ? `INSERT INTO voucher_redemptions (voucher_id, order_id, customer_id, voucher_code_snapshot, discount_amount, usage_status)
             VALUES (?, ?, ?, ?, ?, 'reserved')`
          : `INSERT INTO voucher_redemptions (voucher_id, order_id, customer_id, voucher_code_snapshot, discount_amount)
             VALUES (?, ?, ?, ?, ?)`,
        [voucherUse.voucher.id, orderId, checkoutCustomerId, voucherUse.voucher.code, discountAmount],
      );
    }

    if (useCustomerCart) {
      await connection.execute(
        "DELETE FROM user_cart_items WHERE user_id = ?",
        [checkoutCustomerId],
      );
      if (coBangVariantCart) {
        await connection.execute(
          "DELETE FROM cart_items WHERE user_id = ?",
          [checkoutCustomerId],
        );
      }
    }

    await connection.commit();
    transactionStarted = false;

    const createdAt = new Date();
    res.status(201).json({
      success: true,
      message: "Đơn hàng đã được tạo và đang chờ xác nhận",
      data: {
        id: String(orderId),
        customer_type: isAccountCheckout ? "account" : "guest",
        user_address_id:
          shippingDetails.id === null ? null : Number(shippingDetails.id),
        recipient_name: shippingDetails.recipient_name,
        recipient_phone: shippingDetails.phone,
        shipping_address: shippingDetails.address,
        ...chuanHoaViTriGiaoHang(shippingDetails),
        subtotal: Number(subtotal),
        shipping_fee: Number(shippingFee),
          shipping_region_code: shippingRegion.region_code,
          shipping_region_name: shippingRegion.region_name,
        voucher_id: voucherUse ? Number(voucherUse.voucher.id) : null,
        voucher_code: voucherUse?.voucher.code || null,
        voucher_campaign_name: voucherUse?.voucher.campaign_name || null,
        voucher_discount_type: voucherUse?.voucher.discount_type || null,
        voucher_discount_value: voucherUse ? Number(voucherUse.voucher.discount_value) : null,
        discount_amount: Number(discountAmount),
        total_amount: Number(totalAmount),
        status: "pending_confirmation",
        payment_method: paymentMethod,
        payment_status: "unpaid",
        created_at: createdAt,
        updated_at: createdAt,
        items: orderItems.map((item) => ({
            product_id: item.productId,
            product_name: item.product.name,
            product_category: item.product.category,
            product_image: item.product.image || null,
            item_type: item.itemType,
            variant_id: item.variantId,
            variant_sku: item.variant?.sku || null,
            variant_name_snapshot: item.variantNameSnapshot,
            variant_options: item.variantOptions,
            unit_price: Number(doiTuSoTienXu(item.unitPriceCents)),
            quantity: item.quantity,
            line_total: Number(doiTuSoTienXu(item.lineTotalCents)),
          })),
      },
    });
  } catch (error) {
    if (transactionStarted && connection) {
      try {
        await connection.rollback();
      } catch {
        /* kết nối có thể đã đóng */
      }
    }
    if (error instanceof LoiApiDonHang) {
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    }
    if (error.code === "ER_DUP_ENTRY" && idempotencyKey) {
      try {
        const [existing] = await pool.execute(
          `SELECT id, customer_id, user_address_id, recipient_name, recipient_phone,
                  shipping_address${cotViTriGiaoHangSelect()}, subtotal, shipping_fee${cotKhuVucVanChuyenDonHangSelect()}, total_amount, status,
                  payment_method, payment_status, created_at, updated_at,
                  idempotency_key, request_fingerprint${voucherSelectColumns}
           FROM orders WHERE idempotency_key = ? LIMIT 1`,
          [idempotencyKey],
        );
        if (
          existing.length &&
          existing[0].request_fingerprint === requestFingerprint
        ) {
          const itemsByOrder = await layChiTietDonHang(pool, [existing[0].id]);
          return res.status(200).json({
            success: true,
            message: "Đơn hàng đã được tạo trước đó",
            data: {
              ...chuanHoaDonHang(
                existing[0],
                itemsByOrder.get(String(existing[0].id)) || [],
              ),
              customer_type:
                existing[0].customer_id === null ? "guest" : "account",
            },
          });
        }
        if (existing.length) {
          return res.status(409).json({
            success: false,
            message: "Mã yêu cầu này đã được dùng cho nội dung đơn hàng khác",
          });
        }
      } catch (lookupError) {
        console.error(
          "Lỗi kiểm tra mã yêu cầu đặt hàng:",
          lookupError.code || "UNKNOWN",
        );
      }
    }
    console.error("Lỗi tạo đơn hàng:", error.code || "UNKNOWN");
    return res
      .status(500)
      .json({ success: false, message: "Không thể tạo đơn hàng" });
  } finally {
    connection?.release();
  }
}

// Tiếp nhận yêu cầu đặt đơn COD từ khách hoặc tài khoản đã đăng nhập.
app.post("/api/orders", xacThucTokenTuyChon, (req, res) =>
  xuLyTaoDonHang(req, res),
);

// Chuẩn bị địa chỉ mặc định khi thao tác hồ sơ từ cổng quản trị.
async function taoDiaChiMacDinhTuAdmin(customerId, adminId) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  let discardConnection = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const [[customer]] = await connection.execute(
      "SELECT id FROM users WHERE id = ? AND role = 'customer' AND is_active = TRUE FOR UPDATE",
      [customerId],
    );
    if (!customer) throw new LoiApiDonHang(404, "Không tìm thấy tài khoản khách hàng đang hoạt động");

    const [[defaultAddress]] = await connection.execute(
      "SELECT id FROM user_addresses WHERE user_id = ? AND is_default = TRUE LIMIT 1 FOR UPDATE",
      [customerId],
    );
    if (defaultAddress) {
      await connection.commit();
      transactionStarted = false;
      return Number(defaultAddress.id);
    }

    const [[existingAddress]] = await connection.execute(
      "SELECT id FROM user_addresses WHERE user_id = ? LIMIT 1 FOR UPDATE",
      [customerId],
    );
    if (existingAddress) {
      throw new LoiApiDonHang(409, "Tài khoản có địa chỉ nhưng chưa đặt địa chỉ mặc định");
    }

    const sourceColumns = coCotDiaChiGiaoHangMoRong
      ? "province_name, ward_name, delivery_note, latitude, longitude"
      : "latitude, longitude";
    const [[sourceAddress]] = await connection.execute(
      `SELECT recipient_name, phone, address, ${sourceColumns}
       FROM user_addresses
       WHERE user_id = ? AND is_default = TRUE
       LIMIT 1 FOR UPDATE`,
      [adminId],
    );
    if (!sourceAddress) {
      throw new LoiApiDonHang(409, "Tài khoản Admin chưa có địa chỉ mặc định để sao chép");
    }

    const extraFields = coCotDiaChiGiaoHangMoRong
      ? ", province_name, ward_name, delivery_note"
      : "";
    const extraValues = coCotDiaChiGiaoHangMoRong
      ? [
          sourceAddress.province_name,
          sourceAddress.ward_name,
          sourceAddress.delivery_note,
        ]
      : [];
    const [result] = await connection.execute(
      `INSERT INTO user_addresses
        (user_id, recipient_name, phone, address, is_default, latitude, longitude${extraFields})
       VALUES (?, ?, ?, ?, TRUE, ?, ?${coCotDiaChiGiaoHangMoRong ? ", ?, ?, ?" : ""})`,
      [
        customerId,
        sourceAddress.recipient_name,
        sourceAddress.phone,
        sourceAddress.address,
        sourceAddress.latitude,
        sourceAddress.longitude,
        ...extraValues,
      ],
    );
    await connection.commit();
    transactionStarted = false;
    return Number(result.insertId);
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        connection.destroy();
        discardConnection = true;
        console.error("Lỗi rollback địa chỉ Admin:", rollbackError.code || "UNKNOWN");
      }
    }
    throw error;
  } finally {
    if (!discardConnection) connection.release();
  }
}

// Đưa đơn do nhân viên tạo qua cùng luồng kiểm tra giá và tồn kho.
app.post(
  "/api/admin/orders",
  xacThucToken,
  yeuCauQuyenQuanTri,
  async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        throw new LoiApiDonHang(400, "Dữ liệu đơn hàng không hợp lệ");
      }
      const customerId = docSoNguyenDuong(req.body.customer_id, "Mã khách hàng");
      if (req.body.payment_method !== "cod") {
        throw new LoiApiDonHang(400, "Đơn hàng tạo thay khách chỉ hỗ trợ COD");
      }
      if (req.body.voucher_code) {
        throw new LoiApiDonHang(400, "Đơn hàng tạo thay khách không nhận mã giảm giá");
      }
      const addressId = await taoDiaChiMacDinhTuAdmin(customerId, req.user.id);
      req.body = { ...req.body, address_id: addressId };
      return xuLyTaoDonHang(req, res, {
        customerIdOverride: customerId,
        adminInitiated: true,
      });
    } catch (error) {
      if (error instanceof LoiApiDonHang) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      console.error("Lỗi tạo đơn hàng Admin cho khách:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tạo đơn hàng cho khách hàng" });
    }
  },
);

// Chỉ trả danh sách đơn thuộc tài khoản đang đăng nhập.
app.get("/api/orders", xacThucToken, async (req, res) => {
  try {
    const page =
      req.query.page === undefined
        ? 1
        : docSoNguyenDuong(req.query.page, "Số trang");
    const limit =
      req.query.limit === undefined
        ? 20
        : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
    if (limit > 50)
      throw new LoiApiDonHang(400, "Số đơn hàng mỗi trang tối đa là 50");

    const status = req.query.status;
    if (status !== undefined && !ORDER_STATUSES.has(status)) {
      throw new LoiApiDonHang(400, "Trạng thái đơn hàng không hợp lệ");
    }

    const whereStatus = status ? " AND status = ?" : "";
    const values = status ? [req.user.id, status] : [req.user.id];
    const [countRows] = await pool.execute(
      `SELECT COUNT(*) AS total FROM orders WHERE customer_id = ?${whereStatus}`,
      values,
    );
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new LoiApiDonHang(400, "Số trang quá lớn");
    const [orders] = await pool.execute(
      `SELECT id, user_address_id, recipient_name, recipient_phone, shipping_address${cotViTriGiaoHangSelect()},
              subtotal, shipping_fee${cotKhuVucVanChuyenDonHangSelect()}, total_amount${cotVoucherDonHangSelect()}, status, payment_method,
              payment_status, updated_at, ${orderTimingColumns()}
       FROM orders
       WHERE customer_id = ?${whereStatus}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [...values, limit, offset],
    );
    const itemsByOrder = await layChiTietDonHang(
      pool,
      orders.map((order) => order.id),
    );

    res.json({
      success: true,
      count: Number(countRows[0].total),
      page,
      limit,
      data: orders.map((order) =>
        chuanHoaDonHang(order, itemsByOrder.get(String(order.id)) || []),
      ),
    });
  } catch (error) {
    if (error instanceof LoiApiDonHang) {
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    }
    console.error("Lỗi lấy danh sách đơn hàng:", error.code || "UNKNOWN");
    return res
      .status(500)
      .json({ success: false, message: "Không thể lấy danh sách đơn hàng" });
  }
});

// Kiểm tra quyền sở hữu trước khi đọc các dòng và mốc của đơn.
app.get("/api/orders/:id", xacThucToken, async (req, res) => {
  try {
    const orderId = docSoNguyenDuong(req.params.id, "Mã đơn hàng");
    const [orders] = await pool.execute(
      `SELECT id, user_address_id, recipient_name, recipient_phone, shipping_address${cotViTriGiaoHangSelect()},
              subtotal, shipping_fee${cotKhuVucVanChuyenDonHangSelect()}, total_amount${cotVoucherDonHangSelect()}, status, payment_method,
              payment_status, updated_at, ${orderTimingColumns("orders", true)}, (${completedSalesCondition()}) AS review_eligible
       FROM orders
       WHERE id = ? AND customer_id = ?
       LIMIT 1`,
      [orderId, req.user.id],
    );
    if (!orders.length) {
      return res
        .status(404)
        .json({ success: false, message: "Không tìm thấy đơn hàng" });
    }

    const itemsByOrder = await layChiTietDonHang(pool, [orders[0].id]);
    res.json({
      success: true,
      data: chuanHoaDonHang(
        orders[0],
        itemsByOrder.get(String(orders[0].id)) || [],
      ),
    });
  } catch (error) {
    if (error instanceof LoiApiDonHang) {
      return res
        .status(error.status)
        .json({ success: false, message: error.message });
    }
    console.error("Lỗi lấy chi tiết đơn hàng:", error.code || "UNKNOWN");
    res
      .status(500)
      .json({ success: false, message: "Không thể lấy chi tiết đơn hàng" });
  }
});

// Đối chiếu mã đơn với số điện thoại người nhận lưu trên đơn tại thời điểm đặt.
app.post("/api/orders/lookup", limitGuestOrderLookup, createGuestOrderLookup({
  async findOrder(orderId, phone) {
    const [orders] = await pool.execute(
      `SELECT id, subtotal, shipping_fee, total_amount, status,
              ${coBangVoucher && coCotVoucherDonHang ? "discount_amount" : "0 AS discount_amount"},
              payment_method, payment_status, ${orderTimingColumns("orders", true)}
       FROM orders
       WHERE id = ? AND recipient_phone = ?
       LIMIT 1`,
      [orderId, phone],
    );
    return orders[0];
  },
  async loadItems(id) {
    const itemsByOrder = await layChiTietDonHang(pool, [id]);
    return itemsByOrder.get(String(id)) || [];
  },
  serializeTiming: serializeOrderTiming,
}));

// Lấy số liệu tổng quan theo quyền của phiên và bộ lọc thời gian.
async function loadDashboardOperations() {
  const stock = coBangVariant
    ? "COALESCE((SELECT SUM(v.stock) FROM product_variants v WHERE v.product_id = p.id), p.stock)"
    : "p.stock";
  const [[[lowStock]], [[reviews]]] = await Promise.all([
    pool.execute(`SELECT COUNT(*) AS total FROM products p WHERE ${stock} BETWEEN 1 AND 5 AND p.active = 1`),
    coCotDanhGiaTaiKhoan
      ? pool.execute(`SELECT COUNT(*) AS total, COUNT(CASE WHEN r.is_visible = 0 THEN 1 END) AS hidden,
          AVG(CASE WHEN r.is_visible = 1${coCotDanhGiaMau ? " AND r.is_sample = FALSE" : ""} THEN r.rating END) AS average_rating
          FROM product_reviews r INNER JOIN products p ON p.id = r.product_id`)
      : Promise.resolve([[]]),
  ]);
  return {
    low_stock_products: Number(lowStock.total),
    reviews_needing_attention: reviews ? Number(reviews.hidden) : null,
    total_reviews: reviews ? Number(reviews.total) : null,
    average_review_rating: reviews?.average_rating == null ? null : Number(reviews.average_rating),
  };
}

// Lấy số liệu tổng quan theo quyền của phiên và bộ lọc thời gian.
async function loadUnifiedDashboard(req, res) {
  try {
    // Kiểm tra chuỗi ngày lịch trước khi dùng cho truy vấn báo cáo.
    const isCalendarDate = (value) => {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    // Xác định ngày báo cáo theo múi giờ Việt Nam.
    const vnDay = (utcDate) => `DATE(DATE_ADD(${utcDate}, INTERVAL 7 HOUR))`;
    const createdDay = vnDay("CAST(created_at AT TIME ZONE '+00:00' AS DATETIME)");
    const today = vnDay('UTC_TIMESTAMP()');
    let { from, to } = req.query;
    const allDates = from === undefined && to === undefined;
    if (allDates) {
      const [[bounds]] = await pool.execute(`SELECT
        COALESCE(DATE_FORMAT(MIN(${createdDay}), '%Y-%m-%d'), DATE_FORMAT(${today}, '%Y-%m-%d')) AS first_day,
        COALESCE(DATE_FORMAT(MAX(${createdDay}), '%Y-%m-%d'), DATE_FORMAT(${today}, '%Y-%m-%d')) AS last_day
        FROM orders`);
      from = bounds.first_day;
      to = bounds.last_day;
    } else if (!isCalendarDate(from) || !isCalendarDate(to) || from > to) {
      return res.status(400).json({
        success: false,
        message: "Khoảng ngày thống kê không hợp lệ",
      });
    }
    const daySpan = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000;
    if (!allDates && daySpan > 365) {
      return res.status(400).json({
        success: false,
        message: "Khoảng thống kê tối đa là 366 ngày",
      });
    }

    const periodValues = [Date.parse(`${from}T00:00:00+07:00`) / 1000,
      Date.parse(`${to}T00:00:00+07:00`) / 1000 + 86400];
    const period = (column = "created_at") => `${column} >= FROM_UNIXTIME(?) AND ${column} < FROM_UNIXTIME(?)`;
    const financials = req.user.role === "admin";
    const completed = completedSalesCondition();
    const demoPaid = `${completed} AND ${demoOrderCondition()} AND payment_method = 'cod' AND payment_status = 'paid'`;
    const completedValue = `COALESCE(SUM(CASE WHEN ${completed} THEN total_amount ELSE 0 END), 0)`;
    const demoPaidValue = `COALESCE(SUM(CASE WHEN ${demoPaid} THEN total_amount ELSE 0 END), 0)`;
    const orderCounts = `COUNT(CASE WHEN ${completed} THEN 1 END) AS completed_order_count,
      COUNT(CASE WHEN ${demoPaid} THEN 1 END) AS demo_paid_order_count`;
    const [productRows, orderCountRows, customerRows, statusRows, seriesRows, recentRows, topProductRows, operations, receiptRows] = await Promise.all([
      pool.execute("SELECT COUNT(*) AS total FROM products"),
      pool.execute(`SELECT COUNT(*) AS total, ${orderCounts}
        ${financials ? `, ${completedValue} AS total_value, ${demoPaidValue} AS demo_paid_value` : ""}
        FROM orders WHERE ${period()}`, periodValues),
      financials ? pool.execute("SELECT COUNT(*) AS total FROM users WHERE role = 'customer'") : null,
      pool.execute(`SELECT status AS status_key, COUNT(*) AS count FROM orders WHERE ${period()} GROUP BY status`, periodValues),
      pool.execute(`SELECT DATE_FORMAT(${createdDay}, '%Y-%m-%d') AS date,
        COUNT(*) AS order_count, ${orderCounts}
        ${financials ? `, ${completedValue} AS completed_value, ${demoPaidValue} AS demo_paid_value` : ""}
        FROM orders
        WHERE ${period()}
        GROUP BY date ORDER BY date ASC`, periodValues),
      pool.execute(`SELECT o.id, o.status, ${orderTimingColumns("o")},
        ${financials ? "o.total_amount," : ""}
        COALESCE(NULLIF(u.full_name, ''), NULLIF(o.recipient_name, ''), 'Khách vãng lai') AS customer_name
        FROM orders o LEFT JOIN users u ON u.id = o.customer_id
        WHERE ${period("o.created_at")}
        ORDER BY o.created_at DESC, o.id DESC LIMIT 8`, periodValues),
      pool.execute(`SELECT oi.product_id, COALESCE(p.name, oi.product_name) AS name,
        MAX(oi.product_image) AS image,
        SUM(oi.quantity) AS quantity_sold
        ${financials ? ", SUM(oi.line_total) AS sales_value" : ""}
        FROM order_items oi
        INNER JOIN orders o ON o.id = oi.order_id
        LEFT JOIN products p ON p.id = oi.product_id
        WHERE ${completedSalesCondition("o")} AND ${period("o.created_at")}
        GROUP BY oi.product_id, oi.product_name, p.name
        ORDER BY quantity_sold DESC, ${financials ? "sales_value DESC, " : ""}oi.product_id ASC LIMIT 5`, periodValues),
      loadDashboardOperations(),
      financials && codReceiptsReady ? pool.execute(`SELECT COALESCE(SUM(o.total_amount), 0) AS confirmed_amount
        FROM orders o
        WHERE ${period('o.created_at')} AND ${completedSalesCondition('o')}
          AND NOT ${demoOrderCondition('o')} AND o.payment_method = 'cod' AND o.payment_status = 'paid'
          AND EXISTS (SELECT 1 FROM order_cod_receipts r WHERE r.order_id = o.id
            AND TRIM(r.reference) <> '' AND r.confirmed_at <= UTC_TIMESTAMP(6))`, periodValues) : null,
    ]);
    const number = (value) => Number(value) || 0;
    return res.json({
      success: true,
      period: { from, to },
      stats: {
        total_products: number(productRows[0][0].total),
        total_orders: number(orderCountRows[0][0].total),
        completed_order_count: number(orderCountRows[0][0].completed_order_count),
        demo_paid_order_count: number(orderCountRows[0][0].demo_paid_order_count),
        ...operations,
        ...(financials ? {
          total_customers: number(customerRows[0][0].total),
          total_completed_value: number(orderCountRows[0][0].total_value),
          demo_paid_value: number(orderCountRows[0][0].demo_paid_value),
          confirmed_cod_amount: receiptRows === null ? null : number(receiptRows[0][0].confirmed_amount),
        } : {}),
      },
      orders_by_status: statusRows[0].map((row) => ({ status: row.status_key, count: number(row.count) })),
      series: seriesRows[0].map((row) => ({
        date: row.date,
        order_count: number(row.order_count),
        completed_order_count: number(row.completed_order_count),
        demo_paid_order_count: number(row.demo_paid_order_count),
        ...(financials ? {
          completed_value: number(row.completed_value),
          demo_paid_value: number(row.demo_paid_value),
        } : {}),
      })),
      recent_orders: recentRows[0].map((row) => ({
        id: Number(row.id),
        customer_name: row.customer_name,
        ...serializeOrderTiming(row),
        ...(financials ? { total_amount: number(row.total_amount) } : {}),
        status: row.status,
      })),
      top_products: topProductRows[0].map((row) => ({
        product_id: row.product_id === null ? null : Number(row.product_id),
        name: row.name,
        image: row.image || null,
        quantity_sold: number(row.quantity_sold),
        ...(financials ? { sales_value: number(row.sales_value) } : {}),
      })),
    });
  } catch (error) {
    console.error("Lỗi lấy thống kê Dashboard:", error.code || "UNKNOWN");
    return res.status(500).json({
      success: false,
      message: "Không thể tải thống kê quản trị",
    });
  }
}

// Cung cấp dữ liệu tổng quan theo quyền Admin.
app.get("/api/admin/dashboard", xacThucToken, yeuCauQuyenQuanTri, loadUnifiedDashboard);
// Dùng bộ tổng hợp chung với phạm vi số liệu dành cho nhân viên.
app.get("/api/employee/dashboard/overview", xacThucToken, yeuCauQuyenNhanVien, loadUnifiedDashboard);

// Dấu phiên bản chỉ đọc giúp các tab quản lý biết khi nào cần tải lại danh sách.
app.get("/api/admin/orders/revision", xacThucToken, yeuCauQuyenNhanVien, async (_req, res) => {
  try {
    const queueFields = staffQueueReady ? `, ${checkColumns}` : "";
    const queueTables = staffQueueReady ? queueJoin("order", "o") : "";
    const [rows] = await pool.query(`SELECT o.id, o.status, o.payment_status, o.created_at, o.updated_at${queueFields}
      FROM orders o${queueTables} ORDER BY o.id`);
    const revision = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    return res.json({ success: true, revision });
  } catch (error) {
    console.error("Lỗi kiểm tra phiên bản danh sách đơn:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể kiểm tra cập nhật đơn hàng" });
  }
});

// Xây điều kiện lọc theo dấu kiểm tra phục vụ hàng đợi tác nghiệp.
function dieuKienLocKiemTra(staffCheck = "all") {
  if (!["all", "unchecked", "checked"].includes(staffCheck)) {
    throw new LoiApiDonHang(400, "Bộ lọc kiểm tra không hợp lệ");
  }
  if (staffCheck === "all") return "";
  if (!staffQueueReady) {
    throw new LoiApiDonHang(503, "Hàng đợi kiểm tra chưa sẵn sàng.");
  }
  return staffCheck === "checked" ? "qc.target_id IS NOT NULL" : "qc.target_id IS NULL";
}

// Lọc và phân trang các đơn phục vụ màn hình tác nghiệp.
app.get(
  "/api/admin/orders",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    try {
      const page =
        req.query.page === undefined
          ? 1
          : docSoNguyenDuong(req.query.page, "Số trang");
      const limit =
        req.query.limit === undefined
          ? 20
          : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
      if (limit > 50)
        throw new LoiApiDonHang(400, "Số đơn hàng mỗi trang tối đa là 50");

      const conditions = [];
      const values = [];
      if (req.query.status !== undefined) {
        if (!ORDER_STATUSES.has(req.query.status))
          throw new LoiApiDonHang(400, "Trạng thái đơn hàng không hợp lệ");
        conditions.push("o.status = ?");
        values.push(req.query.status);
      }
      if (req.query.customer_type === "guest")
        conditions.push("o.customer_id IS NULL");
      else if (req.query.customer_type === "account")
        conditions.push("o.customer_id IS NOT NULL");
      else if (
        req.query.customer_type !== undefined &&
        req.query.customer_type !== "all"
      ) {
        throw new LoiApiDonHang(400, "Loại khách hàng không hợp lệ");
      }

      const staffCheckCondition = dieuKienLocKiemTra(req.query.staff_check);
      if (staffCheckCondition) conditions.push(staffCheckCondition);
      const checkJoin = staffQueueReady ? queueJoin("order", "o") : "";
      const where = conditions.length
        ? ` WHERE ${conditions.join(" AND ")}`
        : "";
      const [countRows] = await pool.execute(
        `SELECT COUNT(*) AS total FROM orders o${staffCheckCondition ? checkJoin : ""}${where}`,
        values,
      );
      const offset = (page - 1) * limit;
      if (!Number.isSafeInteger(offset))
        throw new LoiApiDonHang(400, "Số trang quá lớn");
      const [orders] = await pool.execute(
        `SELECT o.id, o.customer_id, customer.full_name AS customer_name, customer.email AS customer_email,
              o.user_address_id, o.recipient_name, o.recipient_phone, o.shipping_address${cotViTriGiaoHangSelect("o.")},
              o.subtotal, o.shipping_fee${cotKhuVucVanChuyenDonHangSelect("o.")}, o.total_amount${cotVoucherDonHangSelect("o.")},
              o.status, o.payment_method, o.payment_status, o.updated_at, ${orderTimingColumns("o", true)}${staffQueueReady ? `, ${checkColumns}` : ""}
       FROM orders o LEFT JOIN users customer ON customer.id = o.customer_id${checkJoin}${where}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT ? OFFSET ?`,
        [...values, limit, offset],
      );
      const itemsByOrder = await layChiTietDonHang(
        pool,
        orders.map((order) => order.id),
      );
      return res.json({
        success: true,
        count: Number(countRows[0].total),
        staff_queue_ready: staffQueueReady,
        page,
        limit,
        data: orders.map((order) => ({
          ...chuanHoaDonHang(order, itemsByOrder.get(String(order.id)) || []),
          customer_id:
            order.customer_id === null ? null : Number(order.customer_id),
          ...(staffQueueReady ? { staff_check: serializeCheck(order) } : {}),
          customer_name: order.customer_name || null,
          customer_email: order.customer_email || null,
          customer_type: order.customer_id === null ? "guest" : "account",
        })),
      });
    } catch (error) {
      if (error instanceof LoiApiDonHang) {
        return res
          .status(error.status)
          .json({ success: false, message: error.message });
      }
      console.error("Lỗi lấy danh sách đơn Admin:", error.code || "UNKNOWN");
      return res
        .status(500)
        .json({ success: false, message: "Không thể lấy danh sách đơn hàng" });
    }
  },
);

// Kiểm tra chuyển trạng thái và xử lý các tác động COD, tồn kho và voucher trong transaction.
app.patch(
  "/api/admin/orders/:id/status",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    let connection;
    let transactionStarted = false;
    try {
      const orderId = docSoNguyenDuong(req.params.id, "Mã đơn hàng");
      const { status, cod_collected: codCollected } = req.body || {};
      if (!ORDER_STATUSES.has(status))
        throw new LoiApiDonHang(400, "Trạng thái đơn hàng không hợp lệ");
      const transitions = {
        pending_confirmation: ["confirmed", "cancelled"],
        confirmed: ["preparing", "cancelled"],
        preparing: ["shipping", "cancelled"],
        shipping: ["completed"],
        completed: [],
        cancelled: [],
      };
      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;
      // Mọi quyết định chuyển trạng thái dùng bản ghi đã khóa, kể cả khi yêu cầu được gửi lại.
      const [[currentOrder]] = await connection.execute(
        `SELECT id, status, payment_method, payment_status, (created_at > CURRENT_TIMESTAMP) AS is_future
         FROM orders WHERE id = ? FOR UPDATE`, [orderId],
      );
      if (!currentOrder) throw new LoiApiDonHang(404, "Không tìm thấy đơn hàng");
      if (Number(currentOrder.is_future)) {
        throw new LoiApiDonHang(409, "Thời điểm đặt đơn trong tương lai cần được đối soát trước khi cập nhật");
      }
      if (currentOrder.status !== status && !transitions[currentOrder.status]?.includes(status)) {
        throw new LoiApiDonHang(409, "Không thể chuyển đơn hàng theo thứ tự trạng thái hiện tại");
      }
      // Xác nhận thu COD là điều kiện hoàn thành mới và không sửa căn cứ thanh toán của đơn cũ.
      const completingCod = status === "completed" && currentOrder.payment_method === "cod";
      if (completingCod && currentOrder.status === "completed" && currentOrder.payment_status !== "paid") {
        throw new LoiApiDonHang(409, "Đơn đã hoàn thành trước đây. Cần đối soát căn cứ thu COD riêng.");
      }
      if (completingCod && currentOrder.status !== "completed" && codCollected !== true) {
        throw new LoiApiDonHang(409, "Cần xác nhận đã giao thành công và thu đủ tiền COD để hoàn thành đơn");
      }
      if (currentOrder.status !== status) {
        if (status === "cancelled") {
        const itemColumns = coCotVariantOrderItem
          ? "id, product_id, variant_id, quantity"
          : "id, product_id, quantity";
        const itemOrder = coCotVariantOrderItem
          ? "product_id, variant_id, id"
          : "product_id, id";
        const [items] = await connection.execute(
          `SELECT ${itemColumns}
           FROM order_items
           WHERE order_id = ?
           ORDER BY ${itemOrder}`,
          [orderId],
        );
        const restoreTargets = [];
        for (const item of items) {
          if (item.product_id == null) {
            throw new LoiApiDonHang(409, "Chi tiết đơn hàng thiếu mã sản phẩm nên không thể hoàn kho an toàn");
          }
          if (item.variant_id != null && !coCotVariantInventory) {
            throw new LoiApiDonHang(503, "Schema tồn kho Variant chưa được kích hoạt; chưa hoàn kho");
          }
          restoreTargets.push({
            type: item.variant_id != null ? "variant" : "product",
            itemId: Number(item.id),
            productId: item.product_id == null ? null : Number(item.product_id),
            variantId: item.variant_id == null ? null : Number(item.variant_id),
            quantity: Number(item.quantity),
          });
        }

        const productIdsToLock = [...new Set(
          restoreTargets
            .filter((target) => target.type === "product" && target.productId !== null)
            .map((target) => target.productId),
        )].sort((a, b) => a - b);
        const productsForRestore = new Map();
        for (const productId of productIdsToLock) {
          const [[product]] = await connection.execute(
            "SELECT stock FROM products WHERE id = ? FOR UPDATE",
            [productId],
          );
          if (!product) {
            throw new LoiApiDonHang(409, "Không tìm thấy sản phẩm cần hoàn kho");
          }
          productsForRestore.set(productId, product);
        }
        const variantIdsToLock = [...new Set(
          restoreTargets
            .filter((target) => target.type === "variant")
            .map((target) => target.variantId),
        )].sort((a, b) => a - b);
        const variantsForRestore = new Map();
        for (const variantId of variantIdsToLock) {
          const [[variant]] = await connection.execute(
            "SELECT product_id, stock FROM product_variants WHERE id = ? FOR UPDATE",
            [variantId],
          );
          if (!variant) {
            throw new LoiApiDonHang(409, "Không tìm thấy Variant cần hoàn kho");
          }
          variantsForRestore.set(variantId, variant);
        }

        for (const target of restoreTargets) {
          if (!Number.isSafeInteger(target.quantity) || target.quantity < 1) {
            throw new LoiApiDonHang(409, "Số lượng hoàn kho trong đơn hàng không hợp lệ");
          }
          const currentStock = target.type === "variant"
            ? variantsForRestore.get(target.variantId)
            : productsForRestore.get(target.productId);
          if (!currentStock) {
            throw new LoiApiDonHang(409, "Không xác định được tồn kho cần hoàn");
          }
          if (target.type === "variant" &&
              Number(currentStock.product_id) !== target.productId) {
            throw new LoiApiDonHang(409, "Variant trong snapshot không khớp sản phẩm, không thể hoàn kho");
          }
          const before = Number(currentStock.stock);
          const after = before + target.quantity;
          if (!Number.isSafeInteger(after) || after > 4294967295) {
            throw new LoiApiDonHang(409, "Không thể hoàn kho vì tồn kho vượt giới hạn dữ liệu");
          }
          if (target.type === "variant") {
            await connection.execute(
              "UPDATE product_variants SET stock = ? WHERE id = ?",
              [after, target.variantId],
            );
            currentStock.stock = after;
          } else {
            await connection.execute(
              "UPDATE products SET stock = ? WHERE id = ?",
              [after, target.productId],
            );
            currentStock.stock = after;
          }
          if (coBangLichSuTonKho) {
            if (target.type === "variant" && coCotVariantInventory) {
              const movementKey = crypto.createHash("sha256")
                .update(`cancel:${orderId}:item:${target.itemId}`)
                .digest("hex");
              await connection.execute(
                `INSERT INTO inventory_movements
                  (product_id, variant_id, order_item_id, idempotency_key, admin_user_id,
                   movement_type, quantity, stock_before, stock_after, note)
                 VALUES (?, ?, ?, ?, ?, 'inbound', ?, ?, ?, ?)`,
                [
                  target.productId,
                  target.variantId,
                  target.itemId,
                  movementKey,
                  req.user.id,
                  target.quantity,
                  before,
                  after,
                  `Hoàn kho khi hủy đơn #${orderId}`,
                ],
              );
            } else {
              await connection.execute(
                `INSERT INTO inventory_movements
                  (product_id, admin_user_id, movement_type, quantity, stock_before, stock_after, note)
                 VALUES (?, ?, 'inbound', ?, ?, ?, ?)`,
                [target.productId, req.user.id, target.quantity, before, after, `Hoàn kho khi hủy đơn #${orderId}`],
              );
            }
          }
        }
          if (coCotTrangThaiLuotVoucher) {
            const [[redemption]] = await connection.execute(
              "SELECT voucher_id FROM voucher_redemptions WHERE order_id = ? AND usage_status = 'reserved' FOR UPDATE",
              [orderId],
            );
            if (redemption) {
              await connection.execute("UPDATE voucher_redemptions SET usage_status = 'released' WHERE order_id = ? AND usage_status = 'reserved'", [orderId]);
              await connection.execute("UPDATE vouchers SET used_count = IF(used_count > 0, used_count - 1, 0) WHERE id = ?", [redemption.voucher_id]);
            }
          }
        } else if (status === "completed" && coCotTrangThaiLuotVoucher) {
          await connection.execute(
            "UPDATE voucher_redemptions SET usage_status = 'redeemed' WHERE order_id = ? AND usage_status = 'reserved'",
            [orderId],
          );
        }
        // Khóa hàng đơn giữ xác nhận, trạng thái và mốc hoàn thành trong cùng transaction.
        const paymentUpdate = completingCod ? ", payment_status = 'paid'" : "";
        await connection.execute(`UPDATE orders SET status = ?${paymentUpdate} WHERE id = ?`, [status, orderId]);
        if (status === "completed" && orderCompletionAuditReady) {
          await connection.execute(
            `INSERT INTO order_completion_dates (order_id, completed_at, source)
             VALUES (?, CURRENT_TIMESTAMP(6), 'status_transition')
             ON DUPLICATE KEY UPDATE completed_at = CURRENT_TIMESTAMP(6), source = 'status_transition'`,
            [orderId],
          );
        }
      }
      await connection.commit();
      transactionStarted = false;
      connection.release();
      connection = null;
      const [orders] = await pool.execute(
        `SELECT id, customer_id, user_address_id, recipient_name, recipient_phone,
              shipping_address${cotViTriGiaoHangSelect()}, subtotal, shipping_fee${cotKhuVucVanChuyenDonHangSelect()}, total_amount${cotVoucherDonHangSelect()}, status,
                payment_method, payment_status, updated_at, ${orderTimingColumns("orders", true)}
       FROM orders WHERE id = ? LIMIT 1`,
        [orderId],
      );
      const itemsByOrder = await layChiTietDonHang(pool, [orderId]);
      return res.json({
        success: true,
        data: {
          ...chuanHoaDonHang(
            orders[0],
            itemsByOrder.get(String(orderId)) || [],
          ),
          customer_id:
            orders[0].customer_id === null
              ? null
              : Number(orders[0].customer_id),
          customer_type: orders[0].customer_id === null ? "guest" : "account",
        },
      });
    } catch (error) {
      if (transactionStarted && connection) {
        try { await connection.rollback(); }
        catch { connection.destroy(); connection = null; }
      }
      if (error instanceof LoiApiDonHang) {
        return res
          .status(error.status)
          .json({ success: false, message: error.message });
      }
      console.error("Lỗi cập nhật trạng thái đơn:", error.code || "UNKNOWN");
      return res
        .status(500)
        .json({ success: false, message: "Không thể cập nhật đơn hàng" });
    } finally {
      connection?.release();
    }
  },
);

// Danh sách khách hàng dành riêng cho Admin; không truy vấn cột mật khẩu.
app.get(
  "/api/admin/customers",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    try {
      const page =
        req.query.page === undefined
          ? 1
          : docSoNguyenDuong(req.query.page, "Số trang");
      const limit =
        req.query.limit === undefined
          ? 20
          : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
      if (limit > 50) {
        throw new LoiApiDonHang(400, "Số khách hàng mỗi trang tối đa là 50");
      }

      const search = req.query.q === undefined ? "" : req.query.q;
      if (typeof search !== "string" || search.trim().length > 100) {
        throw new LoiApiDonHang(400, "Từ khóa tìm kiếm không hợp lệ");
      }

      const conditions = ["role = ?"];
      const values = ["customer"];
      const normalizedSearch = search.trim();
      if (normalizedSearch) {
        const likeSearch = `%${normalizedSearch.replace(/[\\%_]/g, "\\$&")}%`;
        conditions.push("(full_name LIKE ? OR email LIKE ? OR phone LIKE ?)");
        values.push(likeSearch, likeSearch, likeSearch);
      }
      const status = req.query.status === undefined ? "all" : req.query.status;
      if (!["all", "active", "inactive"].includes(status)) {
        throw new LoiApiDonHang(400, "Trạng thái tài khoản không hợp lệ");
      }
      if (status !== "all" && !coCotTrangThaiNguoiDung) {
        throw new LoiApiDonHang(503, "Database chưa hỗ trợ lọc trạng thái tài khoản");
      }
      if (status === "active") {
        conditions.push("is_active = TRUE");
      }
      if (status === "inactive") {
        conditions.push("is_active = FALSE");
      }

      const where = ` WHERE ${conditions.join(" AND ")}`;
      const [countRows] = await pool.execute(
        `SELECT COUNT(*) AS total FROM users${where}`,
        values,
      );
      const offset = (page - 1) * limit;
      if (!Number.isSafeInteger(offset)) {
        throw new LoiApiDonHang(400, "Số trang quá lớn");
      }

      const statusColumn = coCotTrangThaiNguoiDung ? ", is_active" : "";
      const [customers] = await pool.execute(
        `SELECT id, full_name, email, phone, avatar_url, role, created_at${statusColumn}
         FROM users${where}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
        [...values, limit, offset],
      );

      return res.json({
        success: true,
        count: Number(countRows[0].total),
        page,
        limit,
        data: customers.map((customer) => ({
          id: Number(customer.id),
          full_name: customer.full_name,
          email: customer.email,
          phone: customer.phone,
          avatar_url: customer.avatar_url || null,
          role: customer.role,
          account_status: coCotTrangThaiNguoiDung
            ? (customer.is_active ? "Đang hoạt động" : "Không hoạt động")
            : null,
          created_at: customer.created_at,
        })),
      });
    } catch (error) {
      if (error instanceof LoiApiDonHang) {
        return res
          .status(error.status)
          .json({ success: false, message: error.message });
      }
      console.error("Lỗi lấy danh sách khách hàng Admin:", error.code || "UNKNOWN");
      return res
        .status(500)
        .json({ success: false, message: "Không thể lấy danh sách khách hàng" });
    }
  },
);

// Chi tiết một khách hàng kèm các địa chỉ giao hàng được lưu trong tài khoản.
app.get(
  "/api/admin/customers/:id",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    try {
      const customerId = docSoNguyenDuong(req.params.id, "Mã khách hàng");
      const statusColumn = coCotTrangThaiNguoiDung ? ", is_active" : "";
      const [customers] = await pool.execute(
        `SELECT id, full_name, email, phone, address, avatar_url, role, created_at${statusColumn}
         FROM users
         WHERE id = ? AND role = ?
         LIMIT 1`,
        [customerId, "customer"],
      );
      if (!customers.length) {
        return res
          .status(404)
          .json({ success: false, message: "Không tìm thấy khách hàng" });
      }

      const [addresses] = await pool.execute(
        `SELECT id, recipient_name, phone, address, is_default, created_at
         FROM user_addresses
         WHERE user_id = ?
         ORDER BY is_default DESC, id DESC`,
        [customerId],
      );
      const [[orderSummary]] = await pool.execute(
        `SELECT COUNT(*) AS order_count,
          SUM(CASE WHEN ${completedSalesCondition()} THEN 1 ELSE 0 END) AS completed_order_count,
          COALESCE(SUM(CASE WHEN ${completedSalesCondition()} THEN total_amount ELSE 0 END), 0) AS completed_order_value
         FROM orders WHERE customer_id = ?`,
        [customerId],
      );
      const [recentOrders] = await pool.execute(
        `SELECT id, status, total_amount, ${orderTimingColumns()} FROM orders
         WHERE customer_id = ? ORDER BY created_at DESC, id DESC`,
        [customerId],
      );
      const [customerReviews] = coCotDanhGiaTaiKhoan
        ? await pool.execute(
          `SELECT r.id, r.product_id, r.customer_name, r.customer_id, r.rating,
                  r.comment, r.media, r.is_visible${cotMetadataDanhGiaSelect()},
                  r.created_at, p.name AS product_name
           FROM product_reviews r
           INNER JOIN products p ON p.id = r.product_id
           WHERE r.customer_id = ?
           ORDER BY r.created_at DESC, r.id DESC`,
          [customerId],
        )
        : [[]];
      const customer = customers[0];
      return res.json({
        success: true,
        data: {
          id: Number(customer.id),
          full_name: customer.full_name,
          email: customer.email,
          phone: customer.phone,
          address: customer.address,
          avatar_url: customer.avatar_url || null,
          role: customer.role,
          account_status: coCotTrangThaiNguoiDung
            ? (customer.is_active ? "Đang hoạt động" : "Không hoạt động")
            : null,
          created_at: customer.created_at,
          order_summary: {
            order_count: Number(orderSummary.order_count || 0),
            completed_order_count: Number(orderSummary.completed_order_count || 0),
            completed_order_value: Number(orderSummary.completed_order_value || 0),
          },
          orders: recentOrders.map((order) => ({
            id: String(order.id), status: order.status,
            total_amount: Number(order.total_amount), ...serializeOrderTiming(order),
          })),
          reviews_available: coCotDanhGiaTaiKhoan,
          reviews: customerReviews.map(chuanHoaDanhGia),
          addresses: addresses.map((address) => ({
            id: Number(address.id),
            recipient_name: address.recipient_name,
            phone: address.phone,
            address: address.address,
            is_default: Boolean(address.is_default),
            created_at: address.created_at,
          })),
        },
      });
    } catch (error) {
      if (error instanceof LoiApiDonHang) {
        return res
          .status(error.status)
          .json({ success: false, message: error.message });
      }
      console.error("Lỗi lấy chi tiết khách hàng Admin:", error.code || "UNKNOWN");
      return res
        .status(500)
        .json({ success: false, message: "Không thể lấy chi tiết khách hàng" });
    }
  },
);

// Đọc thư viện ảnh; khi migration chưa được áp dụng vẫn trả ảnh bìa hiện hành.
app.get("/api/products/:id/images", async (req, res) => {
  const productId = Number(req.params.id);
  if (!Number.isSafeInteger(productId) || productId < 1) return res.status(400).json({ success: false, message: "Mã sản phẩm không hợp lệ" });
  try {
    const [[product]] = await pool.execute("SELECT id, image FROM products WHERE id = ? LIMIT 1", [productId]);
    if (!product) return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" });
    if (!coBangAnhSanPham) {
      const data = product.image ? [{ id: null, product_id: productId, image_url: product.image, file_name: null, sort_order: 0, is_primary: true }] : [];
      return res.json({ success: true, data, gallery_enabled: false });
    }
    const [images] = await pool.execute(
      "SELECT id, product_id, image_url, file_name, sort_order, is_primary, created_at FROM product_images WHERE product_id = ? ORDER BY sort_order, id",
      [productId],
    );
    return res.json({ success: true, data: images, gallery_enabled: true });
  } catch (error) {
    console.error("Lỗi đọc thư viện ảnh sản phẩm:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải thư viện ảnh sản phẩm" });
  }
});

// Lưu ảnh tham khảo cục bộ rồi liên kết trong MySQL theo mã sản phẩm.
app.post("/api/products/:id/images", xacThucToken, yeuCauQuyenQuanTri, kiemTraMaSanPhamGallery, xuLyUploadGallery, async (req, res) => {
  const productId = Number(req.params.id);
  if (!Number.isSafeInteger(productId) || productId < 1) return res.status(400).json({ success: false, message: "Mã sản phẩm không hợp lệ" });
  const uploaded = [];
  let committed = false;
  let connection;
  try {
    const uploadResults = await Promise.allSettled(req.files.map(luuTepGalleryCucBo));
    uploaded.push(...uploadResults.filter((result) => result.status === "fulfilled").map((result) => result.value));
    const uploadFailure = uploadResults.find((result) => result.status === "rejected");
    if (uploadFailure) throw uploadFailure.reason;
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[product]] = await connection.execute("SELECT id, image FROM products WHERE id = ? FOR UPDATE", [productId]);
    if (!product) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" }); }
    const [[aggregate]] = await connection.execute("SELECT COALESCE(MAX(sort_order), -1) AS max_order, COUNT(*) AS total FROM product_images WHERE product_id = ?", [productId]);
    let order = Number(aggregate.max_order) + 1;
    const isFirst = Number(aggregate.total) === 0;
    for (const item of uploaded) {
      await connection.execute(
        "INSERT INTO product_images (product_id, image_url, file_name, sort_order, is_primary) VALUES (?, ?, ?, ?, ?)",
        [productId, item.image_url, item.file_name, order, isFirst && order === Number(aggregate.max_order) + 1],
      );
      order += 1;
    }
    const [images] = await connection.execute("SELECT id, product_id, image_url, file_name, sort_order, is_primary, created_at FROM product_images WHERE product_id = ? ORDER BY sort_order, id", [productId]);
    await connection.commit();
    committed = true;
    return res.status(201).json({ success: true, data: images });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    console.error("Lỗi lưu gallery sản phẩm:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể lưu ảnh sản phẩm" });
  } finally {
    if (connection) connection.release();
    if (!committed) {
      const cleanupResults = await Promise.allSettled(uploaded.map((item) => xoaTepGalleryCucBo(item.file_name)));
      if (cleanupResults.some((result) => result.status === "rejected")) console.error("Không thể dọn một số tệp gallery chưa được liên kết.");
    }
  }
});

// Lưu thứ tự riêng của ảnh tham khảo; không thay đổi ảnh bìa trong products.image.
app.put("/api/products/:id/images/order", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangAnhSanPham) return res.status(503).json({ success: false, message: "Thư viện ảnh sản phẩm chưa được kích hoạt trong cơ sở dữ liệu" });
  const productId = Number(req.params.id);
  const imageIds = req.body?.image_ids;
  if (!Number.isSafeInteger(productId) || productId < 1 || !Array.isArray(imageIds) || imageIds.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) < 1) || new Set(imageIds.map(Number)).size !== imageIds.length) {
    return res.status(400).json({ success: false, message: "Danh sách thứ tự ảnh không hợp lệ" });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[product]] = await connection.execute("SELECT id FROM products WHERE id = ? FOR UPDATE", [productId]);
    if (!product) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" }); }
    const [rows] = await connection.execute("SELECT id, image_url FROM product_images WHERE product_id = ? ORDER BY sort_order, id FOR UPDATE", [productId]);
    if (rows.length !== imageIds.length || rows.some((row) => !imageIds.map(Number).includes(Number(row.id)))) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "Thư viện ảnh đã thay đổi. Hãy tải lại rồi thử lại." });
    }
    for (let index = 0; index < imageIds.length; index += 1) {
      await connection.execute("UPDATE product_images SET sort_order = ?, is_primary = ? WHERE id = ? AND product_id = ?", [index, index === 0, Number(imageIds[index]), productId]);
    }
    const [images] = await connection.execute("SELECT id, product_id, image_url, file_name, sort_order, is_primary, created_at FROM product_images WHERE product_id = ? ORDER BY sort_order, id", [productId]);
    await connection.commit();
    return res.json({ success: true, data: images });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    console.error("Lỗi sắp xếp ảnh sản phẩm:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể sắp xếp ảnh sản phẩm" });
  } finally {
    connection?.release();
  }
});

// Gỡ liên kết ảnh của đúng sản phẩm và dọn tệp khi hết tham chiếu.
app.delete("/api/products/:id/images/:imageId", xacThucToken, yeuCauQuyenQuanTri, async (req, res) => {
  if (!coBangAnhSanPham) return res.status(503).json({ success: false, message: "Thư viện ảnh sản phẩm chưa được kích hoạt trong cơ sở dữ liệu" });
  const productId = Number(req.params.id);
  const imageId = Number(req.params.imageId);
  if (![productId, imageId].every((id) => Number.isSafeInteger(id) && id > 0)) return res.status(400).json({ success: false, message: "Mã ảnh không hợp lệ" });
  let connection;
  let removed;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[product]] = await connection.execute("SELECT id FROM products WHERE id = ? FOR UPDATE", [productId]);
    if (!product) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" }); }
    const [[current]] = await connection.execute("SELECT id, image_url, file_name, is_primary FROM product_images WHERE id = ? AND product_id = ? FOR UPDATE", [imageId, productId]);
    if (!current) { await connection.rollback(); return res.status(404).json({ success: false, message: "Không tìm thấy ảnh trong thư viện sản phẩm" }); }
    removed = current;
    await connection.execute("DELETE FROM product_images WHERE id = ? AND product_id = ?", [imageId, productId]);
    const [remaining] = await connection.execute("SELECT id, image_url FROM product_images WHERE product_id = ? ORDER BY sort_order, id FOR UPDATE", [productId]);
    for (let index = 0; index < remaining.length; index += 1) {
      await connection.execute("UPDATE product_images SET sort_order = ?, is_primary = ? WHERE id = ? AND product_id = ?", [index, index === 0, Number(remaining[index].id), productId]);
    }
    const [images] = await connection.execute("SELECT id, product_id, image_url, file_name, sort_order, is_primary, created_at FROM product_images WHERE product_id = ? ORDER BY sort_order, id", [productId]);
    await connection.commit();
    try { await xoaAnhGalleryNeuKhongDuocThamChieu(removed); } catch (error) { console.error("Lỗi dọn tệp ảnh sản phẩm:", error.code || "UNKNOWN"); }
    return res.json({ success: true, data: images, message: "Đã xóa ảnh khỏi thư viện sản phẩm" });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    console.error("Lỗi xóa ảnh sản phẩm:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể xóa ảnh sản phẩm" });
  } finally {
    connection?.release();
  }
});

// Điều kiện chung cho đánh giá hiển thị tại cửa hàng và điểm tổng hợp sản phẩm.
function publicReviewConditions(alias = "") {
  const column = alias ? alias + "." : "";
  const filters = [];
  if (coCotDanhGiaTaiKhoan) filters.push(`${column}is_visible = TRUE`);
  if (coCotDanhGiaMau) filters.push(`${column}is_sample = FALSE`);
  return filters;
}

// Trả danh mục hoặc một sản phẩm kèm tối đa bốn sản phẩm liên quan.
app.get("/api/products", xacThucTokenTuyChon, async (req, res) => {
  try {
    const relatedId = req.query.related_to === undefined
      ? null
      : docSoNguyenDuong(req.query.related_to, "Mã sản phẩm");
    const reviewFilters = publicReviewConditions("r");
    const reviewJoin = coBangDanhGia
      ? `LEFT JOIN (
          SELECT r.product_id, ROUND(AVG(r.rating), 1) AS average_rating, COUNT(*) AS review_count
          FROM product_reviews r${reviewFilters.length ? ` WHERE ${reviewFilters.join(" AND ")}` : ""}
          GROUP BY r.product_id
        ) review_stats ON review_stats.product_id = p.id`
      : "";
    const reviewColumns = coBangDanhGia
      ? "COALESCE(review_stats.average_rating, 0) AS average_rating, COALESCE(review_stats.review_count, 0) AS review_count"
      : "0 AS average_rating, 0 AS review_count";
    const relatedJoin = relatedId === null ? "" : `INNER JOIN products selected
      ON selected.id = ? AND selected.active = TRUE AND BINARY selected.category = BINARY p.category`;
    const businessProductFilter = relatedId === null && req.user?.role === "admin"
      ? ""
      : "WHERE p.active = TRUE";
    const orderBy = relatedId === null
      ? "ORDER BY p.created_at DESC"
      : "ORDER BY (p.id = selected.id) DESC, p.created_at DESC, p.id ASC LIMIT 5";
    const [rows] = await pool.execute(
      `SELECT p.*, ${reviewColumns}
       FROM products p ${relatedJoin} ${reviewJoin} ${businessProductFilter}
       ${orderBy}`,
      relatedId === null ? [] : [relatedId],
    );

    const products = rows.map(chuanHoaSanPham);
    if (coBangVariant && products.length) {
      const productIds = products.map((product) => Number(product.id ?? product._id));
      const [variantStats] = await pool.execute(
        `SELECT v.product_id,
                v.id,
                v.sku,
                v.price,
                v.stock,
                v.is_default,
                v.is_active,
                v.combination_hash,
                COUNT(mapping.option_value_id) AS option_count
         FROM product_variants v
         LEFT JOIN product_variant_option_values mapping
           ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
         WHERE v.product_id IN (${productIds.map(() => "?").join(",")})
         GROUP BY v.product_id, v.id, v.sku, v.price, v.stock, v.is_default,
                  v.is_active, v.combination_hash`,
        productIds,
      );
      const statsByProduct = new Map();
      for (const row of variantStats) {
        const productId = Number(row.product_id);
        if (!statsByProduct.has(productId)) statsByProduct.set(productId, []);
        statsByProduct.get(productId).push(row);
      }
      for (const product of products) {
        const variants = statsByProduct.get(Number(product.id ?? product._id)) || [];
        const classifiedVariants = variants.filter((row) =>
          !isLegacyVariant(row, Number(row.option_count) > 0) &&
          Number(row.option_count) > 0,
        );
        const hasClassification = classifiedVariants.length > 0;
        const activeClassifiedVariants = classifiedVariants.filter((row) =>
          Number(row.is_active) === 1 &&
          row.price !== null &&
          row.price !== undefined &&
          Number.isFinite(Number(row.price)) &&
          Number(row.price) >= 0 &&
          row.stock !== null &&
          row.stock !== undefined &&
          Number.isSafeInteger(Number(row.stock)) &&
          Number(row.stock) >= 0,
        );
        const safeDefault = resolveSafeDefaultVariant(variants);
        if (hasClassification) {
          const classifiedPrices = activeClassifiedVariants.map((row) => Number(row.price));
          product.starting_price = classifiedPrices.length
            ? Math.min(...classifiedPrices)
            : Number(product.price);
          product.variant_count = activeClassifiedVariants.length;
          product.actual_variant_count = classifiedVariants.length;
          product.available_variant_count = activeClassifiedVariants.filter((row) => Number(row.stock) > 0).length;
          product.default_variant_id = null;
          product.default_variant_stock = 0;
        } else if (safeDefault) {
          product.starting_price = Number(safeDefault.price);
          product.variant_count = 0;
          product.actual_variant_count = 0;
          product.available_variant_count = Number(safeDefault.stock) > 0 ? 1 : 0;
          product.default_variant_id = Number(safeDefault.id);
          product.default_variant_stock = Number(safeDefault.stock);
        } else {
          product.starting_price = Number(product.price);
          product.variant_count = 0;
          product.actual_variant_count = 0;
          product.available_variant_count = 0;
          product.default_variant_id = null;
          product.default_variant_stock = 0;
        }
      }
    }

    res.json({
      success: true,
      count: products.length,
      data: products,
    });
  } catch (error) {
    if (error instanceof LoiApiDonHang) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    console.error("Lỗi lấy sản phẩm:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể lấy danh sách sản phẩm",
    });
  }
});

// Trả sản phẩm có số lượng bán thực tế cao nhất từ các đơn đã hoàn thành.
app.get("/api/products/best-sellers", async (req, res) => {
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % 5 !== 0) {
    return res.status(400).json({
      success: false,
      message: "Vị trí trang sản phẩm bán chạy không hợp lệ",
    });
  }

  const salesJoin = `
    INNER JOIN (
      SELECT oi.product_id, SUM(oi.quantity) AS total_sold
      FROM orders AS o
      INNER JOIN order_items AS oi ON oi.order_id = o.id
      WHERE ${completedSalesCondition("o")} AND oi.product_id IS NOT NULL
      GROUP BY oi.product_id
    ) AS sold ON sold.product_id = p.id`;

  try {
    const [[totalRows], [rows]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS total
         FROM products AS p ${salesJoin}
         WHERE p.active = TRUE AND sold.total_sold > 0`,
      ),
      pool.execute(
        `SELECT p.*, sold.total_sold AS sold_quantity
         FROM products AS p ${salesJoin}
         WHERE p.active = TRUE AND sold.total_sold > 0
         ORDER BY sold.total_sold DESC, p.id ASC
         LIMIT 5 OFFSET ?`,
        [offset],
      ),
    ]);

    let reviewStats = new Map();
    const productIds = rows.map((row) => row.id);
    if (coBangDanhGia && productIds.length) {
      const placeholders = productIds.map(() => "?").join(", ");
      const reviewVisibilityFilter = publicReviewConditions().map((condition) => ` AND ${condition}`).join("");
      const [reviewRows] = await pool.execute(
        `SELECT product_id, ROUND(AVG(rating), 1) AS average_rating, COUNT(*) AS review_count
         FROM product_reviews
         WHERE product_id IN (${placeholders})${reviewVisibilityFilter}
         GROUP BY product_id`,
        productIds,
      );
      reviewStats = new Map(
        reviewRows.map((row) => [Number(row.product_id), row]),
      );
    }

    const total = Number(totalRows[0]?.total || 0);
    const data = rows.map((row) => {
      const review = reviewStats.get(Number(row.id));
      return {
        ...chuanHoaSanPham({
          ...row,
          average_rating: review?.average_rating || 0,
          review_count: review?.review_count || 0,
        }),
        sold_quantity: Number(row.sold_quantity),
      };
    });

    if (coBangVariant && data.length) {
      const productIds = data.map((product) => Number(product.id ?? product._id));
      const [variantStats] = await pool.execute(
        `SELECT v.product_id,
                v.id,
                v.sku,
                v.price,
                v.stock,
                v.is_default,
                v.is_active,
                v.combination_hash,
                COUNT(mapping.option_value_id) AS option_count
         FROM product_variants v
         LEFT JOIN product_variant_option_values mapping
           ON mapping.variant_id = v.id AND mapping.product_id = v.product_id
         WHERE v.product_id IN (${productIds.map(() => "?").join(",")})
         GROUP BY v.product_id, v.id, v.sku, v.price, v.stock, v.is_default,
                  v.is_active, v.combination_hash`,
        productIds,
      );
      const statsByProduct = new Map();
      for (const row of variantStats) {
        const productId = Number(row.product_id);
        if (!statsByProduct.has(productId)) statsByProduct.set(productId, []);
        statsByProduct.get(productId).push(row);
      }
      for (const product of data) {
        const variants = statsByProduct.get(Number(product.id ?? product._id)) || [];
        const classifiedVariants = variants.filter((row) =>
          !isLegacyVariant(row, Number(row.option_count) > 0) &&
          Number(row.option_count) > 0,
        );
        const hasClassification = classifiedVariants.length > 0;
        const activeClassifiedVariants = classifiedVariants.filter((row) =>
          Number(row.is_active) === 1 &&
          row.price !== null &&
          row.price !== undefined &&
          Number.isFinite(Number(row.price)) &&
          Number(row.price) >= 0 &&
          row.stock !== null &&
          row.stock !== undefined &&
          Number.isSafeInteger(Number(row.stock)) &&
          Number(row.stock) >= 0,
        );
        const safeDefault = resolveSafeDefaultVariant(variants);
        if (hasClassification) {
          const classifiedPrices = activeClassifiedVariants.map((row) => Number(row.price));
          product.starting_price = classifiedPrices.length
            ? Math.min(...classifiedPrices)
            : Number(product.price);
          product.variant_count = activeClassifiedVariants.length;
          product.actual_variant_count = classifiedVariants.length;
          product.available_variant_count = activeClassifiedVariants.filter((row) => Number(row.stock) > 0).length;
          product.default_variant_id = null;
          product.default_variant_stock = 0;
        } else if (safeDefault) {
          product.starting_price = Number(safeDefault.price);
          product.variant_count = 0;
          product.actual_variant_count = 0;
          product.available_variant_count = Number(safeDefault.stock) > 0 ? 1 : 0;
          product.default_variant_id = Number(safeDefault.id);
          product.default_variant_stock = Number(safeDefault.stock);
        } else {
          product.starting_price = Number(product.price);
          product.variant_count = 0;
          product.actual_variant_count = 0;
          product.available_variant_count = 0;
          product.default_variant_id = null;
          product.default_variant_stock = 0;
        }
      }
    }

    return res.json({
      success: true,
      count: data.length,
      total,
      offset,
      limit: 5,
      hasMore: offset + data.length < total,
      data,
    });
  } catch (error) {
    console.error("Lỗi lấy sản phẩm bán chạy:", error.code || "UNKNOWN");
    return res.status(500).json({
      success: false,
      message: "Không thể tải danh sách sản phẩm bán chạy",
    });
  }
});

// Lấy đánh giá và thống kê đánh giá
// Nhóm API đánh giá: công khai đọc đánh giá đã duyệt; tài khoản mua hàng mới được gửi/sửa/xóa.
app.get("/api/products/:id/reviews", xacThucTokenTuyChon, async (req, res) => {
  try {
    const productId = Number(req.params.id);

    if (!Number.isSafeInteger(productId) || productId < 1) {
      return res.status(400).json({
        success: false,
        message: "ID sản phẩm không hợp lệ",
      });
    }

    const [products] = await pool.execute(
      "SELECT id FROM products WHERE id = ?",
      [productId],
    );

    if (!products.length) {
      return res.status(404).json({
        success: false,
        message: "Không tìm thấy sản phẩm",
      });
    }

    const reviewVisibilityFilter = publicReviewConditions().map((condition) => ` AND ${condition}`).join("");
    const customerReviewFields = coCotDanhGiaTaiKhoan
      ? ", CASE WHEN customer_id = ? THEN TRUE ELSE FALSE END AS is_mine"
      : "";
    const [summaryRows] = await pool.execute(
      `SELECT
        COUNT(*) AS totalReviews,
        COALESCE(AVG(rating), 0) AS averageRating,
        SUM(CASE WHEN rating = 5 THEN 1 ELSE 0 END) AS fiveStars,
        SUM(CASE WHEN rating = 4 THEN 1 ELSE 0 END) AS fourStars,
        SUM(CASE WHEN rating = 3 THEN 1 ELSE 0 END) AS threeStars,
        SUM(CASE WHEN rating = 2 THEN 1 ELSE 0 END) AS twoStars,
        SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) AS oneStar,
        SUM(
          CASE
            WHEN media IS NOT NULL AND JSON_LENGTH(media) > 0 THEN 1
            ELSE 0
          END
        ) AS mediaCount
       FROM product_reviews
       WHERE product_id = ?${reviewVisibilityFilter}`,
      [productId],
    );

    const summaryRow = summaryRows[0];

    const summary = {
      averageRating: Number(Number(summaryRow.averageRating).toFixed(1)),
      totalReviews: Number(summaryRow.totalReviews),
      ratingCounts: {
        5: Number(summaryRow.fiveStars || 0),
        4: Number(summaryRow.fourStars || 0),
        3: Number(summaryRow.threeStars || 0),
        2: Number(summaryRow.twoStars || 0),
        1: Number(summaryRow.oneStar || 0),
      },
      mediaCount: Number(summaryRow.mediaCount || 0),
    };

    const [reviewRows] = await pool.execute(
      `SELECT
        id,
        product_id,
        customer_name,
        rating,
        comment,
        media${customerReviewFields},
        created_at
       FROM product_reviews
       WHERE product_id = ?${reviewVisibilityFilter}
       ORDER BY created_at DESC, id DESC`,
      coCotDanhGiaTaiKhoan ? [req.user?.id || 0, productId] : [productId],
    );

    const reviews = reviewRows.map(chuanHoaDanhGiaCongKhai);

    res.json({
      success: true,
      productId,
      summary,
      count: reviews.length,
      data: reviews,
    });
  } catch (error) {
    console.error("Lỗi lấy đánh giá sản phẩm:", error.message);

    res.status(500).json({
      success: false,
      message: "Không thể lấy đánh giá sản phẩm",
    });
  }
});

// Trả đánh giá của riêng tài khoản hiện tại, kể cả khi Admin đã ẩn đánh giá.
app.get("/api/products/:id/reviews/mine", xacThucToken, async (req, res) => {
  if (!coCotDanhGiaTaiKhoan) {
    return res.status(503).json({ success: false, message: "Đánh giá gắn với tài khoản chưa được kích hoạt" });
  }
  const productId = Number(req.params.id);
  if (!Number.isSafeInteger(productId) || productId < 1) {
    return res.status(400).json({ success: false, message: "ID sản phẩm không hợp lệ" });
  }
  try {
    const [[product]] = await pool.execute("SELECT id FROM products WHERE id = ? LIMIT 1", [productId]);
    if (!product) return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" });
    const [[review]] = await pool.execute(
      `SELECT id, product_id, customer_name, rating, comment, media, is_visible${cotMetadataDanhGiaSelect()}, created_at
       FROM product_reviews
       WHERE product_id = ? AND customer_id = ?
       LIMIT 1`,
      [productId, req.user.id],
    );
    return res.json({
      success: true,
      data: review ? chuanHoaDanhGiaCuaToi(review) : null,
    });
  } catch (error) {
    console.error("Lỗi lấy đánh giá của khách hàng:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể tải đánh giá của bạn" });
  }
});

// Kiểm tra điều kiện gửi đánh giá cho khách đã mua và đơn đã hoàn thành.
app.get(
  "/api/products/:id/reviews/eligibility",
  xacThucToken,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng đánh giá gắn với tài khoản chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    try {
      const productId = Number(req.params.id);
      if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({ success: false, message: "ID sản phẩm không hợp lệ" });
      }
      const [[product]] = await pool.execute(
        "SELECT id FROM products WHERE id = ? LIMIT 1",
        [productId],
      );
      if (!product) return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" });
      const [[purchase]] = await pool.execute(
        `SELECT EXISTS(
          SELECT 1 FROM orders o
          INNER JOIN order_items oi ON oi.order_id = o.id
          WHERE o.customer_id = ? AND oi.product_id = ? AND ${completedSalesCondition("o")}
        ) AS has_completed_purchase`,
        [req.user.id, productId],
      );
      const [[previous]] = await pool.execute(
        "SELECT id FROM product_reviews WHERE customer_id = ? AND product_id = ? LIMIT 1",
        [req.user.id, productId],
      );
      return res.json({
        success: true,
        data: {
          can_review: Boolean(purchase.has_completed_purchase) && !previous,
          has_completed_purchase: Boolean(purchase.has_completed_purchase),
          has_reviewed: Boolean(previous),
        },
      });
    } catch (error) {
      console.error("Lỗi kiểm tra điều kiện đánh giá:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể kiểm tra điều kiện đánh giá" });
    }
  },
);

// Lưu một đánh giá gắn với tài khoản, chỉ sau khi đơn đã hoàn thành.
app.post(
  "/api/products/:id/reviews",
  xacThucToken,
  nhanTepDanhGia,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng đánh giá gắn với tài khoản chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    try {
      const productId = Number(req.params.id);
      const rating = Number(req.body?.rating);
      const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
      if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({ success: false, message: "ID sản phẩm không hợp lệ" });
      }
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ success: false, message: "Điểm đánh giá phải từ 1 đến 5 sao" });
      }
      if (comment.length > 3000) {
        return res.status(400).json({ success: false, message: "Nội dung đánh giá không được vượt quá 3000 ký tự" });
      }
      const [[product]] = await pool.execute("SELECT id FROM products WHERE id = ? LIMIT 1", [productId]);
      if (!product) return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" });
      const [[user]] = await pool.execute(
        "SELECT full_name FROM users WHERE id = ? LIMIT 1",
        [req.user.id],
      );
      if (!user) return res.status(404).json({ success: false, message: "Không tìm thấy tài khoản" });
      const [[purchase]] = await pool.execute(
        `SELECT EXISTS(
          SELECT 1 FROM orders o
          INNER JOIN order_items oi ON oi.order_id = o.id
          WHERE o.customer_id = ? AND oi.product_id = ? AND ${completedSalesCondition("o")}
        ) AS has_completed_purchase`,
        [req.user.id, productId],
      );
      if (!purchase.has_completed_purchase) {
        return res.status(403).json({ success: false, message: "Chỉ khách đã mua và có đơn hoàn thành mới được đánh giá sản phẩm này" });
      }
      const media = [];
      try {
        for (const file of req.files || []) media.push(await luuAnhDanhGia(file));
      } catch (error) {
        await xoaAnhDanhGiaChuaLienKet(media);
        throw error;
      }

      let result;
      let connection;
      let insertAttempted = false;
      let commitAttempted = false;
      let discardConnection = false;
      try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        insertAttempted = true;
        [result] = await connection.execute(
          `INSERT INTO product_reviews
            (product_id, customer_name, customer_id, rating, comment, media, is_visible)
           VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
          [productId, user.full_name, req.user.id, rating, comment || null, JSON.stringify(media)],
        );

        commitAttempted = true;
        await connection.commit();
      } catch (error) {
        let definitelyNotSaved = !insertAttempted;
        if (insertAttempted && !commitAttempted && connection) {
          try {
            await connection.rollback();
            definitelyNotSaved = true;
          } catch {
            // Không xóa ảnh khi không xác nhận được rollback.
            discardConnection = true;
          }
        }
        if (commitAttempted) {
          discardConnection = true;
          // Đóng kết nối để MySQL kết thúc transaction trước khi xác minh trạng thái commit.
          try {
            connection?.destroy();
            connection = null;
          } catch {
            // Nếu không đóng được kết nối, giữ ảnh vì trạng thái lưu còn chưa rõ.
          }
          // COMMIT có thể đã đến MySQL dù client nhận lỗi; chỉ dọn ảnh khi truy vấn xác nhận không có dòng.
          if (!connection && result?.insertId) {
            try {
              const [[persistedReview]] = await pool.execute(
                "SELECT id FROM product_reviews WHERE id = ? LIMIT 1",
                [result.insertId],
              );
              if (!persistedReview) await xoaAnhDanhGiaChuaLienKet(media);
            } catch {
              // Kết quả commit vẫn chưa xác định; giữ ảnh để tránh làm hỏng bản ghi đã lưu.
            }
          }
        }
        if (definitelyNotSaved) await xoaAnhDanhGiaChuaLienKet(media);
        throw error;
      } finally {
        if (discardConnection) connection?.destroy();
        else connection?.release();
      }

      // COMMIT đã thành công; lỗi đọc lại không được xóa ảnh mà dòng đánh giá đang tham chiếu.
      const [[review]] = await pool.execute(
        `SELECT id, product_id, customer_name, customer_id, rating, comment, media, is_visible${cotMetadataDanhGiaSelect()}, created_at
         FROM product_reviews WHERE id = ? LIMIT 1`,
        [result.insertId],
      );
      return res.status(201).json({
        success: true,
        message: "Đánh giá của bạn đã được đăng",
        data: chuanHoaDanhGiaCongKhai({ ...review, is_mine: true }),
      });
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ success: false, message: "Bạn đã đánh giá sản phẩm này trước đó" });
      }
      console.error("Lỗi lưu đánh giá:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể lưu đánh giá" });
    }
  },
);

// Khách chỉ được sửa đánh giá thuộc chính tài khoản; customer_id không nhận từ client.
app.put(
  "/api/products/:id/reviews/:reviewId",
  xacThucToken,
  nhanTepDanhGia,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) return res.status(503).json({ success: false, message: "Chức năng đánh giá theo tài khoản chưa được kích hoạt" });
    const productId = Number(req.params.id);
    const reviewId = Number(req.params.reviewId);
    const rating = Number(req.body?.rating);
    const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
    if (![productId, reviewId].every((value) => Number.isSafeInteger(value) && value > 0)) return res.status(400).json({ success: false, message: "Mã đánh giá không hợp lệ" });
    if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > 3000) return res.status(400).json({ success: false, message: "Điểm đánh giá phải từ 1 đến 5 sao và nội dung tối đa 3000 ký tự" });
    let uploaded = [];
    try {
      const [[review]] = await pool.execute("SELECT id, media FROM product_reviews WHERE id = ? AND product_id = ? AND customer_id = ? LIMIT 1", [reviewId, productId, req.user.id]);
      if (!review) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá của bạn" });
      let media = review.media;
      if (typeof media === "string") { try { media = JSON.parse(media); } catch { media = []; } }
      if (!Array.isArray(media)) media = [];
      if (media.length + (req.files?.length || 0) > 5) return res.status(400).json({ success: false, message: "Mỗi đánh giá tối đa 5 ảnh" });
      for (const file of req.files || []) uploaded.push(await luuAnhDanhGia(file));
      media = [...media, ...uploaded];
      await pool.execute("UPDATE product_reviews SET rating = ?, comment = ?, media = ? WHERE id = ? AND product_id = ? AND customer_id = ?", [rating, comment || null, JSON.stringify(media), reviewId, productId, req.user.id]);
      const [[updated]] = await pool.execute(`SELECT id, product_id, customer_name, rating, comment, media${cotMetadataDanhGiaSelect()}, created_at, TRUE AS is_mine FROM product_reviews WHERE id = ? LIMIT 1`, [reviewId]);
      return res.json({ success: true, message: "Đã cập nhật đánh giá", data: chuanHoaDanhGiaCongKhai(updated) });
    } catch (error) {
      await xoaAnhDanhGiaChuaLienKet(uploaded);
      console.error("Lỗi cập nhật đánh giá:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể cập nhật đánh giá" });
    }
  },
);

// Khách chỉ được xóa đánh giá thuộc chính tài khoản.
app.delete("/api/products/:id/reviews/:reviewId", xacThucToken, async (req, res) => {
  if (!coCotDanhGiaTaiKhoan) return res.status(503).json({ success: false, message: "Chức năng đánh giá theo tài khoản chưa được kích hoạt" });
  const productId = Number(req.params.id);
  const reviewId = Number(req.params.reviewId);
  if (![productId, reviewId].every((value) => Number.isSafeInteger(value) && value > 0)) return res.status(400).json({ success: false, message: "Mã đánh giá không hợp lệ" });
  try {
    const [[review]] = await pool.execute("SELECT media FROM product_reviews WHERE id = ? AND product_id = ? AND customer_id = ? LIMIT 1", [reviewId, productId, req.user.id]);
    if (!review) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá của bạn" });
    let media = review.media;
    if (typeof media === "string") { try { media = JSON.parse(media); } catch { media = []; } }
    const [result] = await pool.execute("DELETE FROM product_reviews WHERE id = ? AND product_id = ? AND customer_id = ?", [reviewId, productId, req.user.id]);
    if (!result.affectedRows) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá của bạn" });
    await xoaAnhDanhGiaChuaLienKet(Array.isArray(media) ? media : []);
    return res.json({ success: true, message: "Đã xóa đánh giá" });
  } catch (error) {
    console.error("Lỗi xóa đánh giá khách hàng:", error.code || "UNKNOWN");
    return res.status(500).json({ success: false, message: "Không thể xóa đánh giá" });
  }
});

// Xác nhận dữ liệu đơn phù hợp trước khi gắn đánh giá mẫu.
async function kiemTraDonDanhGiaMau(connection, orderId, productId, customerId = null) {
  const [[order]] = await connection.execute(
    `SELECT o.id, o.customer_id, o.status, u.full_name
     FROM orders o
     INNER JOIN users u ON u.id = o.customer_id
     WHERE o.id = ? AND u.role = 'customer' AND u.is_active = TRUE
     LIMIT 1 FOR UPDATE`,
    [orderId],
  );
  if (!order || order.status !== "completed") {
    throw new LoiApiDonHang(409, "Chỉ đơn hàng khách hàng đã hoàn thành mới được liên kết đánh giá");
  }
  if (customerId !== null && Number(order.customer_id) !== customerId) {
    throw new LoiApiDonHang(409, "Đánh giá và đơn hàng không cùng tài khoản khách hàng");
  }
  const [[line]] = await connection.execute(
    "SELECT id FROM order_items WHERE order_id = ? AND product_id = ? LIMIT 1 FOR UPDATE",
    [orderId, productId],
  );
  if (!line) {
    throw new LoiApiDonHang(409, "Sản phẩm không có trong đơn hàng được chọn");
  }
  return order;
}

// Kiểm tra sản phẩm và dữ liệu đơn trước khi lưu đánh giá mẫu.
app.post(
  "/api/admin/reviews/sample",
  xacThucToken,
  yeuCauQuyenQuanTri,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan || !coCotLienKetDonHangDanhGia || !coCotDanhGiaMau) {
      return res.status(503).json({ success: false, message: "Metadata đánh giá mẫu chưa được kích hoạt" });
    }
    let connection;
    let transactionStarted = false;
    try {
      const orderId = docSoNguyenDuong(req.body?.order_id, "Mã đơn hàng");
      const productId = docSoNguyenDuong(req.body?.product_id, "Mã sản phẩm");
      const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
      if (!comment || comment.length > 3000) {
        throw new LoiApiDonHang(400, "Nội dung đánh giá phải có tối đa 3000 ký tự");
      }

      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;
      const order = await kiemTraDonDanhGiaMau(connection, orderId, productId);
      const [result] = await connection.execute(
        `INSERT INTO product_reviews
          (product_id, customer_name, customer_id, order_id, rating, comment, media, is_visible, is_sample)
         VALUES (?, ?, ?, ?, 5, ?, ?, TRUE, TRUE)`,
        [
          productId,
          order.full_name,
          order.customer_id,
          orderId,
          comment,
          JSON.stringify([]),
        ],
      );
      const [[review]] = await connection.execute(
        `SELECT id, product_id, customer_name, customer_id, order_id, rating,
                comment, media, is_visible, is_sample, created_at
         FROM product_reviews WHERE id = ? LIMIT 1`,
        [result.insertId],
      );
      await connection.commit();
      transactionStarted = false;
      return res.status(201).json({
        success: true,
        message: "Đã tạo đánh giá mẫu cho đơn hàng hoàn thành",
        data: chuanHoaDanhGiaCongKhai(review),
      });
    } catch (error) {
      if (transactionStarted && connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          connection.destroy();
          discardConnection = true;
          console.error("Lỗi rollback đánh giá mẫu:", rollbackError.code || "UNKNOWN");
        }
      }
      if (error instanceof LoiApiDonHang) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ success: false, message: "Tài khoản này đã đánh giá sản phẩm" });
      }
      console.error("Lỗi tạo đánh giá mẫu Admin:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tạo đánh giá mẫu" });
    } finally {
      if (!discardConnection) connection?.release();
    }
  },
);

// Chỉ cập nhật nội dung của đánh giá có nhãn mẫu.
app.put(
  "/api/admin/reviews/:id/sample",
  xacThucToken,
  yeuCauQuyenQuanTri,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan || !coCotLienKetDonHangDanhGia || !coCotDanhGiaMau) {
      return res.status(503).json({ success: false, message: "Metadata đánh giá mẫu chưa được kích hoạt" });
    }
    let connection;
    let transactionStarted = false;
    let discardConnection = false;
    try {
      const reviewId = docSoNguyenDuong(req.params.id, "Mã đánh giá");
      const orderId = docSoNguyenDuong(req.body?.order_id, "Mã đơn hàng");
      const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
      if (!comment || comment.length > 3000) {
        throw new LoiApiDonHang(400, "Nội dung đánh giá phải có tối đa 3000 ký tự");
      }

      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;
      const [[reviewBefore]] = await connection.execute(
        "SELECT id, product_id, customer_id, rating FROM product_reviews WHERE id = ? LIMIT 1 FOR UPDATE",
        [reviewId],
      );
      if (!reviewBefore) throw new LoiApiDonHang(404, "Không tìm thấy đánh giá");
      if (Number(reviewBefore.rating) !== 5 || reviewBefore.customer_id == null) {
        throw new LoiApiDonHang(409, "Chỉ đánh giá 5 sao của tài khoản khách hàng mới được gắn nhãn mẫu");
      }
      await kiemTraDonDanhGiaMau(
        connection,
        orderId,
        Number(reviewBefore.product_id),
        Number(reviewBefore.customer_id),
      );
      await connection.execute(
        "UPDATE product_reviews SET order_id = ?, comment = ?, is_sample = TRUE WHERE id = ?",
        [orderId, comment, reviewId],
      );
      const [[review]] = await connection.execute(
        `SELECT id, product_id, customer_name, customer_id, order_id, rating,
                comment, media, is_visible, is_sample, created_at
         FROM product_reviews WHERE id = ? LIMIT 1`,
        [reviewId],
      );
      await connection.commit();
      transactionStarted = false;
      return res.json({
        success: true,
        message: "Đã cập nhật nội dung và nhãn đánh giá mẫu",
        data: chuanHoaDanhGiaCongKhai(review),
      });
    } catch (error) {
      if (transactionStarted && connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          connection.destroy();
          discardConnection = true;
          console.error("Lỗi rollback cập nhật đánh giá mẫu:", rollbackError.code || "UNKNOWN");
        }
      }
      if (error instanceof LoiApiDonHang) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      console.error("Lỗi cập nhật đánh giá mẫu Admin:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể cập nhật đánh giá mẫu" });
    } finally {
      if (!discardConnection) connection?.release();
    }
  },
);

// Thống kê trạng thái thực có trong schema; chưa có trạng thái chờ duyệt riêng.
app.get(
  "/api/admin/reviews/summary",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (_req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng kiểm duyệt đánh giá chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    try {
      const [[summary]] = await pool.execute(
        `SELECT COUNT(*) AS total_reviews,
          COALESCE(SUM(CASE WHEN is_visible = TRUE THEN 1 ELSE 0 END), 0) AS visible_reviews,
          COALESCE(SUM(CASE WHEN is_visible = FALSE THEN 1 ELSE 0 END), 0) AS hidden_reviews,
          ROUND(AVG(CASE WHEN is_visible = TRUE THEN rating END), 2) AS average_rating
         FROM product_reviews`,
      );
      return res.json({
        success: true,
        data: {
          total_reviews: Number(summary.total_reviews || 0),
          pending_reviews: null,
          pending_status_supported: false,
          visible_reviews: Number(summary.visible_reviews || 0),
          hidden_reviews: Number(summary.hidden_reviews || 0),
          average_rating: summary.average_rating == null ? null : Number(summary.average_rating),
          average_rating_includes: "visible",
        },
      });
    } catch (error) {
      console.error("Lỗi lấy tổng quan đánh giá quản trị:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tải tổng quan đánh giá" });
    }
  },
);

// Thống kê sản phẩm chỉ tính đánh giá đang hiển thị; đánh giá ẩn được tách riêng.
app.get(
  "/api/admin/reviews/products",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (_req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng kiểm duyệt đánh giá chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    try {
      const [rows] = await pool.execute(
        `SELECT p.id AS product_id, p.name AS product_name,
          COALESCE(SUM(CASE WHEN r.is_visible = TRUE THEN 1 ELSE 0 END), 0) AS total_reviews,
          COALESCE(SUM(CASE WHEN r.is_visible = FALSE THEN 1 ELSE 0 END), 0) AS hidden_reviews,
          COALESCE(SUM(CASE WHEN r.is_visible = TRUE AND r.rating = 5 THEN 1 ELSE 0 END), 0) AS rating_5,
          COALESCE(SUM(CASE WHEN r.is_visible = TRUE AND r.rating = 4 THEN 1 ELSE 0 END), 0) AS rating_4,
          COALESCE(SUM(CASE WHEN r.is_visible = TRUE AND r.rating = 3 THEN 1 ELSE 0 END), 0) AS rating_3,
          COALESCE(SUM(CASE WHEN r.is_visible = TRUE AND r.rating = 2 THEN 1 ELSE 0 END), 0) AS rating_2,
          COALESCE(SUM(CASE WHEN r.is_visible = TRUE AND r.rating = 1 THEN 1 ELSE 0 END), 0) AS rating_1,
          ROUND(AVG(CASE WHEN r.is_visible = TRUE THEN r.rating END), 2) AS average_rating
         FROM products p
         LEFT JOIN product_reviews r ON r.product_id = p.id
         GROUP BY p.id, p.name
         ORDER BY p.name ASC, p.id ASC`,
      );
      return res.json({
        success: true,
        count: rows.length,
        statistics_include: "visible",
        data: rows.map((row) => ({
          product_id: Number(row.product_id),
          product_name: row.product_name,
          total_reviews: Number(row.total_reviews || 0),
          hidden_reviews: Number(row.hidden_reviews || 0),
          rating_5: Number(row.rating_5 || 0),
          rating_4: Number(row.rating_4 || 0),
          rating_3: Number(row.rating_3 || 0),
          rating_2: Number(row.rating_2 || 0),
          rating_1: Number(row.rating_1 || 0),
          average_rating: row.average_rating == null ? null : Number(row.average_rating),
        })),
      });
    } catch (error) {
      console.error("Lỗi lấy thống kê đánh giá theo sản phẩm:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tải thống kê đánh giá sản phẩm" });
    }
  },
);

// Danh sách đánh giá có bộ lọc và phân trang ở Backend.
app.get(
  "/api/admin/reviews",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng kiểm duyệt đánh giá chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    try {
      const page = req.query.page === undefined ? 1 : docSoNguyenDuong(req.query.page, "Số trang");
      const limit = req.query.limit === undefined ? 20 : docSoNguyenDuong(req.query.limit, "Số lượng mỗi trang");
      if (limit > 50) throw new LoiApiDonHang(400, "Số đánh giá mỗi trang tối đa là 50");
      const conditions = [];
      const values = [];
      const search = req.query.q === undefined ? "" : req.query.q;
      if (typeof search !== "string" || search.trim().length > 100) {
        throw new LoiApiDonHang(400, "Từ khóa tìm kiếm không hợp lệ");
      }
      if (search.trim()) {
        const likeSearch = `%${search.trim().replace(/[\\%_]/g, "\\$&")}%`;
        conditions.push("(r.customer_name LIKE ? OR p.name LIKE ? OR r.comment LIKE ?)");
        values.push(likeSearch, likeSearch, likeSearch);
      }

      const productId = req.query.product_id;
      if (productId !== undefined && productId !== "") {
        conditions.push("r.product_id = ?");
        values.push(docSoNguyenDuong(productId, "Mã sản phẩm"));
      }
      const rating = req.query.rating;
      if (rating !== undefined && rating !== "" && rating !== "all") {
        if (!/^[1-5]$/.test(String(rating))) throw new LoiApiDonHang(400, "Số sao phải từ 1 đến 5");
        conditions.push("r.rating = ?");
        values.push(Number(rating));
      }
      const status = req.query.status === undefined ? "all" : req.query.status;
      if (!["all", "visible", "hidden"].includes(status)) {
        throw new LoiApiDonHang(400, "Trạng thái đánh giá không hợp lệ");
      }
      if (status === "visible") conditions.push("r.is_visible = TRUE");
      if (status === "hidden") conditions.push("r.is_visible = FALSE");

      const reviewId = req.query.review_id;
      if (reviewId !== undefined && reviewId !== "") {
        conditions.push("r.id = ?");
        values.push(docSoNguyenDuong(reviewId, "Mã đánh giá"));
      }
      const fromDate = req.query.from;
      const toDate = req.query.to;
      for (const [field, value] of [["Ngày bắt đầu", fromDate], ["Ngày kết thúc", toDate]]) {
        if (value !== undefined) {
          const parsedDate = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
            ? new Date(`${value}T00:00:00.000Z`)
            : null;
          if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== value) {
            throw new LoiApiDonHang(400, `${field} không hợp lệ`);
          }
        }
      }
      if (fromDate && toDate && fromDate > toDate) {
        throw new LoiApiDonHang(400, "Ngày bắt đầu không thể sau ngày kết thúc");
      }
      if (fromDate) {
        conditions.push("r.created_at >= ?");
        values.push(`${fromDate} 00:00:00`);
      }
      if (toDate) {
        conditions.push("r.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
        values.push(`${toDate} 00:00:00`);
      }

      const staffCheckCondition = dieuKienLocKiemTra(req.query.staff_check);
      if (staffCheckCondition) conditions.push(staffCheckCondition);

      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const [[countRow]] = await pool.execute(
        `SELECT COUNT(*) AS total
         FROM product_reviews r
         INNER JOIN products p ON p.id = r.product_id${staffQueueReady ? queueJoin("review", "r") : ""}
         ${where}`,
        values,
      );
      const offset = (page - 1) * limit;
      if (!Number.isSafeInteger(offset)) throw new LoiApiDonHang(400, "Số trang quá lớn");
      const [rows] = await pool.execute(
        `SELECT r.id, r.product_id, r.customer_name, r.customer_id, r.rating,
          r.comment, r.media, r.is_visible${cotMetadataDanhGiaSelect()},
          r.created_at, p.name AS product_name${staffQueueReady ? `, ${checkColumns}` : ""}
         FROM product_reviews r
         INNER JOIN products p ON p.id = r.product_id${staffQueueReady ? queueJoin("review", "r") : ""}
         ${where}
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT ? OFFSET ?`,
        [...values, limit, offset],
      );
      return res.json({
        success: true,
        count: Number(countRow.total),
        staff_queue_ready: staffQueueReady,
        page,
        limit,
        data: rows.map((row) => ({ ...chuanHoaDanhGia(row), ...(staffQueueReady ? { staff_check: serializeCheck(row) } : {}) })),
      });
    } catch (error) {
      if (error instanceof LoiApiDonHang) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      console.error("Lỗi lấy đánh giá quản trị:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tải danh sách đánh giá" });
    }
  },
);

// Lấy nội dung và ảnh đánh giá để tài khoản có quyền kiểm duyệt xem chi tiết.
app.get(
  "/api/admin/reviews/:id",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng kiểm duyệt đánh giá chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    try {
      const id = docSoNguyenDuong(req.params.id, "Mã đánh giá");
      const [[row]] = await pool.execute(
        `SELECT r.id, r.product_id, r.customer_name, r.customer_id, r.rating,
          r.comment, r.media, r.is_visible${cotMetadataDanhGiaSelect()},
          r.created_at, p.name AS product_name${staffQueueReady ? `, ${checkColumns}` : ""},
          u.email AS customer_email, u.phone AS customer_phone
         FROM product_reviews r
         INNER JOIN products p ON p.id = r.product_id${staffQueueReady ? queueJoin("review", "r") : ""}
         LEFT JOIN users u ON u.id = r.customer_id
         WHERE r.id = ? LIMIT 1`,
        [id],
      );
      if (!row) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá" });
      return res.json({ success: true, data: { ...chuanHoaDanhGia(row), ...(staffQueueReady ? { staff_check: serializeCheck(row) } : {}) } });
    } catch (error) {
      if (error instanceof LoiApiDonHang) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      console.error("Lỗi lấy chi tiết đánh giá quản trị:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tải chi tiết đánh giá" });
    }
  },
);

// Ẩn đánh giá khỏi trang sản phẩm; thao tác chỉ dành cho Admin.
app.patch(
  "/api/admin/reviews/:id/visibility",
  xacThucToken,
  yeuCauQuyenNhanVien,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng kiểm duyệt đánh giá chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || typeof req.body?.is_visible !== "boolean") {
      return res.status(400).json({ success: false, message: "Thông tin kiểm duyệt không hợp lệ" });
    }
    try {
      const [result] = await pool.execute(
        "UPDATE product_reviews SET is_visible = ? WHERE id = ?",
        [req.body.is_visible, id],
      );
      if (!result.affectedRows) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá" });
      return res.json({ success: true, message: req.body.is_visible ? "Đánh giá đã được hiển thị" : "Đánh giá đã được ẩn" });
    } catch (error) {
      console.error("Lỗi cập nhật hiển thị đánh giá:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể cập nhật đánh giá" });
    }
  },
);

// Xóa đánh giá theo yêu cầu kiểm duyệt của Admin.
app.delete(
  "/api/admin/reviews/:id",
  xacThucToken,
  yeuCauQuyenQuanTri,
  async (req, res) => {
    if (!coCotDanhGiaTaiKhoan) {
      return res.status(503).json({ success: false, message: "Chức năng kiểm duyệt đánh giá chưa được kích hoạt trong cơ sở dữ liệu" });
    }
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: "ID đánh giá không hợp lệ" });
    try {
      const [[review]] = await pool.execute("SELECT media FROM product_reviews WHERE id = ? LIMIT 1", [id]);
      if (!review) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá" });
      let media = review.media;
      if (typeof media === "string") { try { media = JSON.parse(media); } catch { media = []; } }
      const [result] = await pool.execute("DELETE FROM product_reviews WHERE id = ?", [id]);
      if (!result.affectedRows) return res.status(404).json({ success: false, message: "Không tìm thấy đánh giá" });
      await xoaAnhDanhGiaChuaLienKet(Array.isArray(media) ? media : []);
      return res.json({ success: true, message: "Đã xóa đánh giá" });
    } catch (error) {
      console.error("Lỗi xóa đánh giá:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể xóa đánh giá" });
    }
  },
);

// Thêm sản phẩm
app.post(
  "/api/products",
  xacThucToken,
  yeuCauQuyenQuanTri,
  xuLyUploadAnhSanPham,
  async (req, res) => {
    let productCreated = false;
    let connection;
    let transactionStarted = false;
    try {
      const errors = kiemTraDuLieuSanPham(req.body);

      if (req.body?.product_details !== undefined && !coCotChiTietSanPham) {
        await xoaTepAnhSanPham(req.file);
        return res.status(503).json({ success: false, message: "Cấu trúc lưu thông tin chi tiết sản phẩm chưa được kích hoạt trong database" });
      }

      if (errors.length) {
        await xoaTepAnhSanPham(req.file);
        return res.status(400).json({
          success: false,
          message: errors.join("; "),
        });
      }

      if ((coBangLichSuTonKho || coBangVariant) && Number(req.body.stock || 0) !== 0) {
        await xoaTepAnhSanPham(req.file);
        return res.status(400).json({ success: false, message: "Tồn kho ban đầu phải được ghi nhận qua chức năng quản lý tồn kho" });
      }

      if (coBangDanhMuc) {
        const [categoryRows] = await pool.execute("SELECT id FROM categories WHERE name = ? LIMIT 1", [String(req.body.category || "").trim()]);
        if (!categoryRows.length) {
          await xoaTepAnhSanPham(req.file);
          return res.status(400).json({ success: false, message: "Danh mục sản phẩm không tồn tại" });
        }
      }

      const product = layGiaTriSanPham(req.body);
      if (req.file) product.image = `/uploads/products/${req.file.filename}`;
      const productColumns = ["name", "description", "price", "category", "image", "stock", "featured", "active"];
      const productValues = [
          product.name,
          product.description,
          product.price,
          product.category,
          product.image,
          product.stock,
          product.featured,
          product.active,
      ];
      if (req.body?.product_details !== undefined) {
        productColumns.push("product_details");
        const details = kiemTraChiTietSanPham(req.body.product_details).value;
        productValues.push(details === null ? null : JSON.stringify(details));
      }
      const placeholders = productColumns.map(() => "?").join(", ");
      let defaultVariantId = null;
      if (coBangVariant) {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;
      }
      const executor = connection || pool;
      const [result] = await executor.execute(
        `INSERT INTO products (${productColumns.map((column) => `\`${column}\``).join(", ")}) VALUES (${placeholders})`,
        productValues,
      );
      if (coBangVariant) {
        const emptyOptionsHash = crypto.createHash("sha256")
          .update("variant-options:v1|", "utf8")
          .digest();
        const [variantResult] = await connection.execute(
          `INSERT INTO product_variants
           (product_id, sku, price, stock, image, combination_hash, is_default, is_active)
           VALUES (?, ?, ?, 0, ?, ?, 1, 1)`,
          [
            result.insertId,
            `LEGACY-${result.insertId}`,
            product.price,
            product.image || null,
            emptyOptionsHash,
          ],
        );
        defaultVariantId = Number(variantResult.insertId);
      }

      const [rows] = await executor.execute("SELECT * FROM products WHERE id = ?", [
        result.insertId,
      ]);
      if (transactionStarted) {
        await connection.commit();
        transactionStarted = false;
      }
      productCreated = result.affectedRows > 0;

      res.status(201).json({
        success: true,
        message: "Thêm sản phẩm thành công",
        data: {
          ...chuanHoaSanPham(rows[0]),
          ...(coBangVariant
            ? {
              variant_count: 1,
              starting_price: Number(product.price),
              default_variant_id: defaultVariantId,
            }
            : {}),
        },
      });
    } catch (error) {
      if (transactionStarted) await connection?.rollback().catch(() => {});
      if (req.file && !productCreated) {
        await xoaAnhSanPhamNeuKhongDuocThamChieu(`/uploads/products/${req.file.filename}`);
      }
      console.error("Lỗi thêm sản phẩm:", error.message);

      res.status(500).json({
        success: false,
        message: "Không thể thêm sản phẩm",
      });
    } finally {
      connection?.release();
    }
  },
);

// Cập nhật sản phẩm
app.put(
  "/api/products/:id",
  xacThucToken,
  yeuCauQuyenQuanTri,
  xuLyUploadAnhSanPham,
  async (req, res) => {
    let productImageLinked = false;
    try {
      const id = Number(req.params.id);

      if (!Number.isSafeInteger(id) || id < 1) {
        await xoaTepAnhSanPham(req.file);
        return res.status(400).json({
          success: false,
          message: "ID sản phẩm không hợp lệ",
        });
      }

      const errors = kiemTraDuLieuSanPham(req.body, true);

      if (req.body?.product_details !== undefined && !coCotChiTietSanPham) {
        await xoaTepAnhSanPham(req.file);
        return res.status(503).json({ success: false, message: "Cấu trúc lưu thông tin chi tiết sản phẩm chưa được kích hoạt trong database" });
      }

      if (errors.length) {
        await xoaTepAnhSanPham(req.file);
        return res.status(400).json({
          success: false,
          message: errors.join("; "),
        });
      }

      if ((coBangLichSuTonKho || coBangVariant) && req.body.stock !== undefined) {
        await xoaTepAnhSanPham(req.file);
        return res.status(400).json({ success: false, message: "Hãy dùng chức năng quản lý tồn kho để ghi nhận mọi biến động số lượng" });
      }
      if (coBangVariant && req.body.price !== undefined) {
        await xoaTepAnhSanPham(req.file);
        return res.status(409).json({
          success: false,
          code: "VARIANT_PRICE_REQUIRED",
          message: "Giá sản phẩm được quản lý qua phiên bản; hãy dùng Quản lý phiên bản.",
        });
      }

      if (coBangDanhMuc && req.body.category !== undefined) {
        const [categoryRows] = await pool.execute("SELECT id FROM categories WHERE name = ? LIMIT 1", [String(req.body.category || "").trim()]);
        if (!categoryRows.length) {
          await xoaTepAnhSanPham(req.file);
          return res.status(400).json({ success: false, message: "Danh mục sản phẩm không tồn tại" });
        }
      }

      const updates = allowedFields.filter(
        (field) => req.body[field] !== undefined,
      );
      if (req.body?.product_details !== undefined) updates.push("product_details");

      if (req.file && !updates.includes("image")) {
        updates.push("image");
      }

      if (!updates.length) {
        await xoaTepAnhSanPham(req.file);
        return res.status(400).json({
          success: false,
          message: "Không có thông tin cần cập nhật",
        });
      }

      const [existingProductRows] = await pool.execute(
        "SELECT image FROM products WHERE id = ? LIMIT 1",
        [id],
      );
      if (!existingProductRows.length) {
        await xoaTepAnhSanPham(req.file);
        return res.status(404).json({
          success: false,
          message: "Không tìm thấy sản phẩm",
        });
      }
      const oldProductImage = existingProductRows[0].image;

      const values = updates.map((field) => {
        if (field === "product_details") {
          const details = kiemTraChiTietSanPham(req.body.product_details).value;
          return details === null ? null : JSON.stringify(details);
        }
        const value = field === "image" && req.file
          ? `/uploads/products/${req.file.filename}`
          : req.body[field];

        if (field === "name" || field === "category") {
          return value.trim();
        }

        if (field === "price" || field === "stock") {
          return Number(value);
        }

        if (field === "featured" || field === "active") {
          return value === true || value === 1;
        }

        return value;
      });

      const setClause = updates.map((field) => `\`${field}\` = ?`).join(", ");

      const [result] = await pool.execute(
        `UPDATE products SET ${setClause} WHERE id = ?`,
        [...values, id],
      );
      productImageLinked = Boolean(req.file && result.affectedRows > 0);

      if (result.affectedRows === 0) {
        const [existing] = await pool.execute(
          "SELECT id FROM products WHERE id = ?",
          [id],
        );

        if (!existing.length) {
          await xoaTepAnhSanPham(req.file);
          return res.status(404).json({
            success: false,
            message: "Không tìm thấy sản phẩm",
          });
        }
      }

      const [rows] = await pool.execute("SELECT * FROM products WHERE id = ?", [
        id,
      ]);

      const currentProduct = chuanHoaSanPham(rows[0]);
      if (oldProductImage !== currentProduct.image) {
        await xoaAnhSanPhamNeuKhongDuocThamChieu(oldProductImage);
      }

      res.json({
        success: true,
        message: "Cập nhật sản phẩm thành công",
        data: currentProduct,
      });
    } catch (error) {
      if (req.file && !productImageLinked) {
        await xoaAnhSanPhamNeuKhongDuocThamChieu(`/uploads/products/${req.file.filename}`);
      }
      console.error("Lỗi cập nhật sản phẩm:", error.message);

      res.status(500).json({
        success: false,
        message: "Không thể cập nhật sản phẩm",
      });
    }
  },
);

registerStaffQueueRoutes(app, {
  pool,
  authenticate: xacThucToken,
  staffOnly: yeuCauQuyenNhanVien,
  isReady: () => staffQueueReady,
  reviewsEnabled: () => coCotDanhGiaTaiKhoan,
});


registerProductDeleteRoute(app, {
  pool,
  authenticate: xacThucToken,
  adminOnly: yeuCauQuyenQuanTri,
  deleteProductImage: xoaAnhSanPhamNeuKhongDuocThamChieu,
  deleteGalleryImage: xoaAnhGalleryNeuKhongDuocThamChieu,
});

// KHỞI ĐỘNG BACKEND

// Kiểm tra kết nối dữ liệu rồi khởi chạy máy chủ HTTP.
async function khoiDongMayChu() {
  try {
    if (!process.env.DB_PASSWORD) {
      throw new Error("Chưa cấu hình DB_PASSWORD trong server/.env");
    }

    if (!process.env.JWT_SECRET) {
      throw new Error("Chưa cấu hình JWT_SECRET trong server/.env");
    }

    const connection = await pool.getConnection();

    try {
      await connection.ping();
      const [tableRows] = await boKetNoiGoc.query("SHOW TABLES");
      const tableNames = tableRows.map((row) => Object.values(row)[0]);
      staffQueueReady = tableNames.includes("staff_queue_checks");
      orderCompletionAuditReady = tableNames.includes("order_completion_dates");
      codReceiptsReady = tableNames.includes("order_cod_receipts");
      coSoDuLieuDungTenViet = tableNames.includes("san_pham") && !tableNames.includes("products");
      coBangVariant = tableNames.includes("product_variants");
      coBangVariantCart = tableNames.includes("cart_items");
      const addressTableName = tableNames.includes("user_addresses")
        ? "user_addresses"
        : tableNames.includes("dia_chi_nguoi_dung")
          ? "dia_chi_nguoi_dung"
          : "";
      if (addressTableName) {
        const [addressColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${addressTableName}\``);
        const addressColumnNames = new Set(addressColumns.map((column) => column.Field));
        coCotDiaChiGiaoHangMoRong = hasAddressMetadataColumns(
          addressColumnNames,
          coSoDuLieuDungTenViet,
        );
      }
      const orderTableForShipping = tableNames.includes("orders")
        ? "orders"
        : tableNames.includes("don_hang")
          ? "don_hang"
          : "";
      if (orderTableForShipping) {
        const [orderColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${orderTableForShipping}\``);
        const orderColumnNames = new Set(orderColumns.map((column) => column.Field));
        coCotDonHangGiaoHangMoRong = hasOrderShippingSnapshotColumns(
          orderColumnNames,
          coSoDuLieuDungTenViet,
        );
      }
      if (!coSoDuLieuDungTenViet && tableNames.includes("order_items")) {
        const [orderItemColumns] = await boKetNoiGoc.query("SHOW COLUMNS FROM order_items");
        coCotVariantOrderItem = [
          "variant_id",
          "variant_sku_snapshot",
          "variant_options_snapshot",
          "item_type",
        ]
          .every((name) => orderItemColumns.some((column) => column.Field === name));
        coCotVariantNameSnapshot = orderItemColumns.some((column) =>
          column.Field === "variant_name_snapshot");
      } else {
        coCotVariantOrderItem = false;
        coCotVariantNameSnapshot = false;
      }
      if (!coSoDuLieuDungTenViet && tableNames.includes("inventory_movements")) {
        const [movementColumns] = await boKetNoiGoc.query("SHOW COLUMNS FROM inventory_movements");
        coCotVariantInventory = ["variant_id", "order_item_id", "idempotency_key"]
          .every((name) => movementColumns.some((column) => column.Field === name));
      }
      const userTableName = tableNames.includes("users") ? "users" : tableNames.includes("nguoi_dung") ? "nguoi_dung" : "";
      if (userTableName) {
        const [userColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${userTableName}\``);
        const userColumnMap = new Map(userColumns.map((column) => [column.Field, String(column.Type || "").toLowerCase()]));
        const roleType = userColumnMap.get(coSoDuLieuDungTenViet ? "vai_tro" : "role") || "";
        coRoleNhanVien = roleType.includes("employee") || roleType.includes("nhan_vien");
        coCotTrangThaiNguoiDung = userColumnMap.has(coSoDuLieuDungTenViet ? "dang_hoat_dong" : "is_active");
        coCotDoiMatKhauLanDau = userColumnMap.has(coSoDuLieuDungTenViet ? "doi_mat_khau_lan_dau" : "must_change_password");
        coCotPhienDangNhap = userColumnMap.has("session_version");
      }
      const productTableForDetails = tableNames.includes("products")
        ? "products"
        : tableNames.includes("san_pham")
          ? "san_pham"
          : "";
      if (productTableForDetails && !coSoDuLieuDungTenViet) {
        const [productColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${productTableForDetails}\``);
        coCotChiTietSanPham = productColumns.some((column) => column.Field === "product_details");
      } else {
        coCotChiTietSanPham = false;
      }
      coBangDanhGia = tableNames.includes("product_reviews") || tableNames.includes("danh_gia_san_pham");
      coBangVoucher =
        (tableNames.includes("vouchers") || tableNames.includes("ma_giam_gia")) &&
        (tableNames.includes("voucher_redemptions") || tableNames.includes("luot_su_dung_ma_giam_gia"));
      coBangDanhMuc = tableNames.includes("categories") || tableNames.includes("danh_muc_san_pham");
      const galleryTableName = tableNames.includes("product_images")
        ? "product_images"
        : tableNames.includes("thu_vien_anh_san_pham")
          ? "thu_vien_anh_san_pham"
          : "";
      if (galleryTableName) {
        const [galleryColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${galleryTableName}\``);
        const requiredGalleryColumns = coSoDuLieuDungTenViet
          ? ["ma_anh", "ma_san_pham", "duong_dan_anh", "ten_tep", "thu_tu", "la_anh_chinh", "ngay_tao"]
          : ["id", "product_id", "image_url", "file_name", "sort_order", "is_primary", "created_at"];
        const actualGalleryColumns = new Set(galleryColumns.map((row) => row.Field));
        coBangAnhSanPham = requiredGalleryColumns.every((column) => actualGalleryColumns.has(column));
      } else {
        coBangAnhSanPham = false;
      }
      coBangLichSuTonKho = tableNames.includes("inventory_movements") || tableNames.includes("lich_su_ton_kho");
      coBangCauHinhVanChuyen = tableNames.includes("shipping_configuration") || tableNames.includes("cau_hinh_van_chuyen");
      if (tableNames.includes("employee_invitations")) {
        const [columns] = await boKetNoiGoc.query("SHOW COLUMNS FROM employee_invitations");
        const [indexes] = await boKetNoiGoc.query("SHOW INDEX FROM employee_invitations");
        const columnNames = new Set(columns.map((column) => column.Field));
        // Xác minh tên và cột của chỉ mục duy nhất tại lúc khởi động.
        const hasUniqueIndex = (name, column) => indexes.some((index) =>
          index.Key_name === name && Number(index.Non_unique) === 0 && index.Column_name === column,
        );
        coBangLoiMoiNhanVien = [
          "id", "email", "token_hash", "invited_by_admin_id", "accepted_user_id",
          "revoked_by_admin_id", "status", "email_delivery_status", "last_email_error_code",
          "created_at", "sent_at", "expires_at", "accepted_at", "revoked_at", "updated_at", "pending_email",
        ].every((column) => columnNames.has(column)) &&
          hasUniqueIndex("uq_employee_invitations_token_hash", "token_hash") &&
          hasUniqueIndex("uq_employee_invitations_pending_email", "pending_email");
      }
      if (tableNames.includes("employee_role_history")) {
        const [columns] = await boKetNoiGoc.query("SHOW COLUMNS FROM employee_role_history");
        const columnNames = new Set(columns.map((column) => column.Field));
        coBangLichSuQuyenNhanVien = [
          "id", "employee_user_id", "admin_user_id", "invitation_id", "action",
          "role_before", "role_after", "created_at",
        ].every((column) => columnNames.has(column));
      }
      coSchemaQuanLyNhanVien = coRoleNhanVien && coCotTrangThaiNguoiDung &&
        coCotDoiMatKhauLanDau && coBangLoiMoiNhanVien && coBangLichSuQuyenNhanVien;
      const shippingRegionsTable = tableNames.includes("shipping_regions")
        ? "shipping_regions"
        : tableNames.includes("khu_vuc_van_chuyen")
          ? "khu_vuc_van_chuyen"
          : "";
      if (shippingRegionsTable) {
        const [shippingRegionColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${shippingRegionsTable}\``);
        const requiredShippingColumns = coSoDuLieuDungTenViet
          ? ["ma_khu_vuc", "ma_khu_vuc_van_chuyen", "ten_khu_vuc", "phi_van_chuyen", "dang_hoat_dong", "ngay_tao", "ngay_cap_nhat"]
          : ["id", "region_code", "region_name", "fee", "is_active", "created_at", "updated_at"];
        const actualShippingColumns = new Set(shippingRegionColumns.map((row) => row.Field));
        coBangKhuVucVanChuyen = requiredShippingColumns.every((column) => actualShippingColumns.has(column));
      } else {
        coBangKhuVucVanChuyen = false;
      }
      const voucherTableName = tableNames.includes("vouchers") ? "vouchers" : tableNames.includes("ma_giam_gia") ? "ma_giam_gia" : "";
      if (voucherTableName) {
        const [voucherColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${voucherTableName}\``);
        const voucherColumnNames = new Set(voucherColumns.map((row) => row.Field));
        coCotMetadataVoucher = voucherColumnNames.has(coSoDuLieuDungTenViet ? "mo_ta" : "description") &&
          voucherColumnNames.has(coSoDuLieuDungTenViet ? "gioi_han_moi_khach" : "per_customer_limit");
      }
      const redemptionTableName = tableNames.includes("voucher_redemptions") ? "voucher_redemptions" : tableNames.includes("luot_su_dung_ma_giam_gia") ? "luot_su_dung_ma_giam_gia" : "";
      if (redemptionTableName) {
        const [redemptionColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${redemptionTableName}\``);
        const redemptionColumnNames = new Set(redemptionColumns.map((row) => row.Field));
        coCotTrangThaiLuotVoucher = redemptionColumnNames.has(coSoDuLieuDungTenViet ? "trang_thai_su_dung" : "usage_status");
      }
      const orderTableName = tableNames.includes("orders") ? "orders" : tableNames.includes("don_hang") ? "don_hang" : "";
      if (orderTableName) {
        const [orderColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${orderTableName}\``);
        const orderColumnNames = new Set(orderColumns.map((row) => row.Field));
        const voucherOrderColumns = coSoDuLieuDungTenViet
          ? ["ma_chuong_trinh_giam_gia", "ma_voucher_luc_dat", "ten_chuong_trinh_luc_dat", "loai_giam_luc_dat", "gia_tri_giam_luc_dat", "so_tien_giam"]
          : ["voucher_id", "voucher_code", "voucher_campaign_name", "voucher_discount_type", "voucher_discount_value", "discount_amount"];
        coCotVoucherDonHang = voucherOrderColumns.every((column) => orderColumnNames.has(column));
        const shippingSnapshotColumns = coSoDuLieuDungTenViet
          ? ["ma_khu_vuc_van_chuyen", "ten_khu_vuc_van_chuyen"]
          : ["shipping_region_code", "shipping_region_name"];
        coCotSnapshotKhuVucVanChuyen = shippingSnapshotColumns.every((column) => orderColumnNames.has(column));
      }
      const reviewTableName = tableNames.includes("product_reviews")
        ? "product_reviews"
        : tableNames.includes("danh_gia_san_pham")
          ? "danh_gia_san_pham"
          : "";
      if (reviewTableName) {
        const [reviewColumns] = await boKetNoiGoc.query(`SHOW COLUMNS FROM \`${reviewTableName}\``);
        const reviewColumnNames = new Set(reviewColumns.map((row) => row.Field));
        const reviewCapabilities = getReviewSchemaCapabilities(
          reviewColumnNames,
          coSoDuLieuDungTenViet,
        );
        coCotMediaDanhGia = reviewColumnNames.has(coSoDuLieuDungTenViet ? "tep_dinh_kem" : "media");
        coCotDanhGiaTaiKhoan = reviewCapabilities.accountReviews;
        coCotLienKetDonHangDanhGia = reviewCapabilities.orderLink;
        coCotDanhGiaMau = reviewCapabilities.sampleLabel;
      }
      console.log("Đã kết nối MySQL thành công!");
      console.log(`Quản lý nhân viên: ${coSchemaQuanLyNhanVien ? "đã sẵn sàng" : "chưa có đủ schema"}`);
      console.log(
        `Schema database: ${coSoDuLieuDungTenViet ? "định danh tiếng Việt" : "định danh hiện có"}`,
      );
    } finally {
      connection.release();
    }

    const localWebsite = process.env.ANH_NGUYET_LOCAL_WEBSITE === "1";
    if (localWebsite) {
      // Bộ mở Windows phục vụ đúng thư mục Frontend, cùng origin với API.
      app.use(express.static(path.resolve(__dirname, "../frontend")));
    }
    const listenOptions = localWebsite
      ? { port: Number(PORT), host: "127.0.0.1" }
      : { port: Number(PORT) };
    const server = app.listen(listenOptions, async () => {
      console.log(`Backend Ánh Nguyệt đang chạy tại port ${PORT}`);
      try {
        const [healthResponse, productsResponse] = await Promise.all([
          fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(5000) }),
          fetch(`http://127.0.0.1:${PORT}/api/products`, { signal: AbortSignal.timeout(10000) }),
        ]);
        const [health, products] = await Promise.all([
          healthResponse.json(),
          productsResponse.json(),
        ]);

        if (
          !healthResponse.ok ||
          health.success !== true ||
          health.database !== "connected" ||
          health.databaseName !== DATABASE_NAME
        ) {
          throw new Error(`Health API không xác nhận database ${DATABASE_NAME}`);
        }
        if (
          !productsResponse.ok ||
          products.success !== true ||
          !Array.isArray(products.data)
        ) {
          throw new Error("GET /api/products không trả danh sách sản phẩm hợp lệ");
        }

        console.log(
          `BACKEND_READY database=${DATABASE_NAME} port=${PORT} products=${products.data.length}`,
        );
      } catch (error) {
        console.error("Backend chưa sẵn sàng:", error.message);
        server.close(() => {
          void pool.end().finally(() => process.exit(1));
        });
      }
    });
    server.once("error", (error) => {
      console.error(`Không thể mở Backend tại cổng ${PORT}:`, error.message);
      process.exit(1);
    });
  } catch (error) {
    console.error("Không thể khởi động backend:", error.message);
    process.exit(1);
  }
}

khoiDongMayChu();
