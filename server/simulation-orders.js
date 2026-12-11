// Tiền tố của đợt tạo dữ liệu lịch sử, dành cho đối soát nội bộ.
// Fingerprint do checkout tạo là SHA-256 dạng hex.
const { createHash } = require("node:crypto");
const { orderSignatures } = require("./legacy-demo-orders.json");

const BATCH = "anh-nguyet-sim-20261206";
const PREFIX = BATCH + ":";
const FIRST_DAY = "2026-12-06";
const LAST_DAY = "2027-01-02";

// Tạo hoặc đối chiếu dấu SHA-256 để xác minh nguồn dữ liệu.
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

// Nhận diện đơn mô phỏng theo dấu dữ liệu đã thống nhất để phục vụ đối soát.
function isSimulation(fingerprint) {
  return typeof fingerprint === "string" && fingerprint.startsWith(PREFIX);
}

// Nhận diện đơn mô phỏng theo dấu dữ liệu đã thống nhất để phục vụ đối soát.
function bulkOrderCondition(alias = "") {
  return `COALESCE(${alias ? alias + "." : ""}request_fingerprint LIKE '${PREFIX}%', FALSE)`;
}

const legacySignaturesSql = orderSignatures.map((signature) => {
  if (!/^[a-f0-9]{64}$/.test(signature)) throw new Error("Dấu nguồn đơn trình diễn không hợp lệ");
  return `'${signature}'`;
}).join(", ");

// Gắn nguồn riêng cho 48 đơn đã duyệt bằng mã đơn và fingerprint lưu từ checkout.
// Một đơn mới trùng mã khi cài database khác sẽ không khớp dấu nguồn này.
function legacyDemoOrderCondition(alias = "") {
  const column = alias ? alias + "." : "";
  return `COALESCE(SHA2(CONCAT(${column}id, ':', ${column}request_fingerprint), 256) IN (${legacySignaturesSql}), FALSE)`;
}

// Nhận diện đơn mô phỏng theo dấu dữ liệu đã thống nhất để phục vụ đối soát.
function demoOrderCondition(alias = "") {
  return `(${bulkOrderCondition(alias)} OR ${legacyDemoOrderCondition(alias)})`;
}

// Giữ nguyên ghi chú gốc trong nhật ký kho để đối soát đợt tạo dữ liệu.
function inventoryNoteForDisplay(note) {
  const batchNote = `[${BATCH}] `;
  if (!note?.startsWith(batchNote)) return note;
  const reason = note.slice(batchNote.length);
  if (reason === "Nhập kho phục vụ đồ án") return "Nhập kho";
  return /^Đơn hàng #\d+$/.test(reason) ? reason : note;
}

// Tạo các mã nhận diện nhất quán cho đơn mô phỏng.
function makeOrderIdentity(accountId, date) {
  const hash = sha256(`${BATCH}:order:${accountId}:${date}`);
  return {
    key: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
    fingerprint: PREFIX + hash.slice(0, 64 - PREFIX.length),
  };
}

// Tạo các mốc xử lý có thứ tự cho đơn mô phỏng.
function buildSimulationTimeline(placedAt, key, regionCode) {
  const orderTime = new Date(placedAt).getTime();
  const hash = sha256(key);
  const pick = (index, range) => Number.parseInt(hash.slice(index, index + 4), 16) % range;
  const hour = 3600_000;
  const confirmation = orderTime + (15 + pick(0, 70)) * 60_000;
  const preparation = confirmation + (30 + pick(4, 85)) * 60_000;
  const shipping = preparation + (1 + pick(8, 5)) * hour;
  const regionHours = { NOI_THANH: [4, 15], NGOAI_THANH: [12, 28], TINH_THANH_KHAC: [24, 59] };
  const [minHours, range] = regionHours[regionCode] || regionHours.TINH_THANH_KHAC;
  const completion = shipping + (minHours + pick(12, range)) * hour;
  return Object.fromEntries(Object.entries({
    pending_confirmation: orderTime,
    confirmed: confirmation,
    preparing: preparation,
    shipping,
    completed: completion,
  }).map(([status, time]) => [status, new Date(time).toISOString()]));
}

module.exports = {
  BATCH, FIRST_DAY, LAST_DAY, sha256, isSimulation, bulkOrderCondition, inventoryNoteForDisplay,
  legacyDemoOrderCondition, demoOrderCondition, makeOrderIdentity, buildSimulationTimeline,
};
