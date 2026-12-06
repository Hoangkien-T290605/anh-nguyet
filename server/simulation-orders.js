// Dấu nhận diện đơn mô phỏng nằm trong cột request_fingerprint hiện có.
// Checkout thật tạo fingerprint SHA-256 dạng hex và không thể trùng tiền tố này.
const { createHash } = require("node:crypto");

const BATCH = "anh-nguyet-sim-20261206";
const PREFIX = BATCH + ":";
const FIRST_DAY = "2026-12-06";
const LAST_DAY = "2027-01-02";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isSimulation(fingerprint) {
  return typeof fingerprint === "string" && fingerprint.startsWith(PREFIX);
}

function simulationCondition(alias = "") {
  return `COALESCE(${alias ? alias + "." : ""}request_fingerprint LIKE '${PREFIX}%', FALSE)`;
}

function actualOrdersCondition(alias = "") {
  return `NOT ${simulationCondition(alias)} AND ${alias ? alias + "." : ""}created_at <= CURRENT_TIMESTAMP`;
}

function makeOrderIdentity(accountId, date) {
  const hash = sha256(`${BATCH}:order:${accountId}:${date}`);
  return {
    key: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
    fingerprint: PREFIX + hash.slice(0, 64 - PREFIX.length),
  };
}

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
  BATCH, FIRST_DAY, LAST_DAY, sha256, isSimulation, simulationCondition, actualOrdersCondition,
  makeOrderIdentity, buildSimulationTimeline,
};
