// Dựng chân trang dùng chung cho toàn bộ trang của cửa hàng.
const logoUrl = "./assets/logo-anh-nguyet.png";
const phoneUrl = "./assets/icon-phone.png";

// Gắn nội dung chân trang và xử lý các tương tác của thành phần.
export function mountFooter() {
  const mount = document.getElementById("footer-container");
  if (!mount) return;

  mount.innerHTML = `
    <footer class="site-footer" id="footer">
        <div class="footer-brand"><a class="footer-logo" href="index.html" aria-label="Về trang chủ"><img src="${logoUrl}" alt="Logo Ánh Nguyệt" /></a><p>Tinh hoa từ đất - Sáng bừng vị ngon</p><small>© 2026 Ánh Nguyệt. Mọi quyền được bảo lưu.</small></div>
        <div class="footer-column"><h3>Thông tin</h3><a href="about.html">Giới thiệu</a><a href="products.html">Sản phẩm</a><a href="contact.html">Liên hệ</a></div>
        <div class="footer-column"><h3>Hỗ trợ khách hàng</h3><a href="order-lookup.html">Tra cứu đơn hàng</a><span class="footer-unavailable">Chính sách vận chuyển (sắp cập nhật)</span><span class="footer-unavailable">Chính sách đổi trả (sắp cập nhật)</span><span class="footer-unavailable">Phương thức thanh toán (sắp cập nhật)</span><span class="footer-unavailable">Điều khoản sử dụng (sắp cập nhật)</span></div>
        <div class="footer-column contact-cot"><h3>Liên hệ</h3><p class="contact-item"><img src="${phoneUrl}" alt="" /><a href="tel:0387536592">0387536592</a></p><a class="contact-item" href="mailto:anhnguyet.moonlightrice@gmail.com"><span class="contact-icon">✉</span><span>anhnguyet.moonlightrice@gmail.com</span></a><p class="contact-item"><span class="contact-icon">⌖</span><span>149D, Nguyễn Văn Trường, Ninh Kiều, Cần Thơ</span></p><div class="social-link" aria-label="Mạng xã hội chưa có liên kết"><span aria-hidden="true">f</span><span aria-hidden="true">◎</span><span aria-hidden="true">♪</span></div></div>
        <div class="footer-column footer-newsletter"><h3>Đăng ký nhận tin</h3><p>Chức năng hiện chưa khả dụng.</p></div>
    </footer>`;

  if (window.location.hash === "#footer") {
    requestAnimationFrame(() =>
      mount.querySelector(".site-footer")?.scrollIntoView({ block: "start" }),
    );
  }
}
