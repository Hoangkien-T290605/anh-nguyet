// Kiểm thử định dạng và làm tròn VND khi hiển thị.
const assert = require("node:assert/strict");
const { test } = require("node:test");

test("VND hiển thị đến đơn vị đồng và giữ nguyên đầu vào", async () => {
  const { formatVnd } = await import("../../frontend/src/js/services/money.js");
  const display = (amount) => formatVnd(amount).replace(/\s/g, " ");
  assert.equal(display("65000.00"), "65.000 ₫");
  const exactAmount = "211320787.20";
  assert.equal(display(exactAmount), "211.320.787 ₫");
  assert.equal(exactAmount, "211320787.20");
  assert.equal(display("7200.05"), "7.200 ₫");
  assert.equal(display("7200.55"), "7.201 ₫");
  assert.equal(display(-1250.5), "-1.251 ₫");
  assert.equal(display(0), "0 ₫");
  for (const amount of [null, undefined, "", "abc", Infinity]) {
    assert.equal(display(amount), "—");
  }
});
