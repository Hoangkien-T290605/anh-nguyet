// Kiểm thử giữ hoặc cập nhật các trường địa chỉ theo dữ liệu gửi đến.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { resolveAddressMetadata } = require("../address-metadata");

test("editing a legacy address without extension fields preserves saved metadata", () => {
  const saved = {
    province_name: "Cần Thơ",
    ward_name: "Ninh Kiều",
    delivery_note: "Gọi trước khi giao",
  };

  assert.deepEqual(
    resolveAddressMetadata({ address: "12 đường mới" }, saved),
    saved,
  );
});

test("address metadata can be explicitly cleared and accepts legacy API aliases", () => {
  assert.deepEqual(
    resolveAddressMetadata({
      province: "",
      ward_name: "An Bình",
      delivery_note: "  ",
    }, {
      province_name: "Cần Thơ",
      ward_name: "Ninh Kiều",
      delivery_note: "Gọi trước khi giao",
    }),
    {
      province_name: null,
      ward_name: "An Bình",
      delivery_note: null,
    },
  );
});
// Kiểm thử chuẩn hóa địa chỉ và giữ thông tin mở rộng khi cập nhật.
