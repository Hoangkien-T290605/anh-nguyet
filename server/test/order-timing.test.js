// Kiểm thử cách hiển thị thời gian và trạng thái đơn theo giờ Việt Nam.
const assert = require("node:assert/strict");
const { test } = require("node:test");
test("completed progress uses the saved timestamps in Vietnam time and a single order status", async () => {
  const { formatOrderDate, renderOrderProgress, renderOrderStatus, vietnamOrderDay } =
    await import("../../frontend/src/js/components/order-progress.js");
  const order = {
    status: "completed",
    display_status: "planned", // Trường giao diện cũ không được ghi đè trạng thái thực tế của đơn.
    created_at: "2026-12-31T17:30:00Z",
    completed_at: "2027-01-02T16:45:00Z",
  };
  assert.equal(vietnamOrderDay(order.created_at), "2027-01-01");
  assert.match(formatOrderDate(order.created_at), /00:30/);
  assert.match(renderOrderStatus(order.status), />Hoàn thành</);
  const progress = renderOrderProgress(order);
  assert.match(progress, /Đã hoàn tất/);
  assert.match(progress, /23:45/);
  assert.doesNotMatch(progress, /dự kiến|mô phỏng/i);
});

test("a completed order without a saved completion time keeps its status and omits the timestamp", async () => {
  const { renderOrderProgress } = await import("../../frontend/src/js/components/order-progress.js");
  const progress = renderOrderProgress({
    status: "completed",
    updated_at: "2026-12-08T14:20:00Z",
  });
  assert.match(progress, /Đã hoàn tất/);
  assert.doesNotMatch(progress, /21:20|Invalid Date/);
});
// Kiểm thử hiển thị mốc đơn theo giờ Việt Nam và trường hợp thiếu mốc hoàn thành.
