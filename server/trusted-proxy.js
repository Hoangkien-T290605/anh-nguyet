// Cấu hình proxy tin cậy cho Express trước khi sử dụng địa chỉ IP của yêu cầu.
function configureTrustedProxies(app, value = "") {
  const addresses = value
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);

  if (addresses.length) app.set("trust proxy", addresses);
  return addresses;
}

module.exports = { configureTrustedProxies };
// Cấu hình proxy tin cậy cho Express để xác định địa chỉ nguồn của yêu cầu.
