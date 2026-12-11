// Định dạng VND dùng chung, làm tròn khi hiển thị đến đơn vị đồng.
const vnd = new Intl.NumberFormat("vi-VN", {
  style: "currency",
  currency: "VND",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

// Định dạng số tiền theo đồng Việt Nam tại một điểm dùng chung.
export function formatVnd(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return "—";
  const amount = Number(value);
  return Number.isFinite(amount) ? vnd.format(amount) : "—";
}
