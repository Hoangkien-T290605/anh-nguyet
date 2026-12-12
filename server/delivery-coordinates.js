// Kiểm tra tọa độ địa chỉ nằm trong phạm vi hợp lệ.
function kiemTraToaDo(body) {
  const { latitude, longitude } = body;
  const isCoordinateValue = (value) => typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "");

  if ((latitude === null) !== (longitude === null)) {
    return "Vui lòng cung cấp đầy đủ kinh độ và vĩ độ";
  }

  if (latitude === undefined && longitude === undefined) {
    return null;
  }

  if (latitude === null && longitude === null) {
    return null;
  }

  if (
    !isCoordinateValue(latitude) ||
    !isCoordinateValue(longitude) ||
    !Number.isFinite(Number(latitude)) ||
    !Number.isFinite(Number(longitude))
  ) {
    return "Tọa độ bản đồ không hợp lệ";
  }

  if (Number(latitude) < -90 || Number(latitude) > 90) {
    return "Vĩ độ phải nằm trong khoảng -90 đến 90";
  }

  if (Number(longitude) < -180 || Number(longitude) > 180) {
    return "Kinh độ phải nằm trong khoảng -180 đến 180";
  }

  return null;
}

module.exports = { kiemTraToaDo };
