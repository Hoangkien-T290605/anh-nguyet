// Hàng đợi kiểm tra dùng chung. Dấu kiểm tra độc lập với trạng thái nghiệp vụ.
const targets = {
  order: { source: "orders item", path: "orders" },
  review: { source: "product_reviews item INNER JOIN products p ON p.id = item.product_id", path: "reviews" },
};

const checkColumns = "qc.reviewer_id, qc.reviewer_name, DATE_FORMAT(qc.checked_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS checked_at";

// Tạo phép nối tới dấu kiểm tra theo loại và mã bản ghi.
function queueJoin(kind, alias) {
  return ` LEFT JOIN staff_queue_checks qc ON qc.check_kind = '${kind}' AND qc.target_id = ${alias}.id`;
}

// Chuyển thông tin đã kiểm tra thành dữ liệu API dùng chung.
function serializeCheck(row) {
  return row.checked_at == null ? null : {
    reviewer_id: Number(row.reviewer_id),
    reviewer_name: row.reviewer_name,
    checked_at: row.checked_at,
  };
}

// Giới hạn API đếm và đánh dấu hàng đợi cho tài khoản có quyền tác nghiệp.
function registerStaffQueueRoutes(app, { pool, authenticate, staffOnly, isReady, reviewsEnabled }) {
  // Đếm các mục chưa có dấu kiểm tra cho tài khoản tác nghiệp.
  app.get("/api/admin/staff-queue/counts", authenticate, staffOnly, async (_req, res) => {
    if (!isReady()) return res.json({ success: true, data: { order: null, review: null } });
    try {
      const kinds = reviewsEnabled() ? ["order", "review"] : ["order"];
      const counts = await Promise.all(kinds.map(async (kind) => {
        const [[row]] = await pool.execute(
          `SELECT COUNT(*) AS unchecked_total FROM ${targets[kind].source}${queueJoin(kind, "item")} WHERE qc.target_id IS NULL`,
        );
        return [kind, Number(row.unchecked_total)];
      }));
      return res.json({ success: true, data: { order: null, review: null, ...Object.fromEntries(counts) } });
    } catch (error) {
      console.error("Lỗi đọc hàng đợi kiểm tra:", error.code || "UNKNOWN");
      return res.status(500).json({ success: false, message: "Không thể tải số mục chưa kiểm tra." });
    }
  });

  for (const [kind, { source, path }] of Object.entries(targets)) {
    // Lưu dấu kiểm tra theo loại và mã mục, giữ dấu đầu khi yêu cầu lặp.
    app.patch(`/api/admin/${path}/:id/staff-check`, authenticate, staffOnly, async (req, res) => {
      if (!isReady() || (kind === "review" && !reviewsEnabled())) {
        return res.status(503).json({ success: false, message: "Hàng đợi kiểm tra chưa sẵn sàng." });
      }
      const id = req.params.id;
      if (!/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) {
        return res.status(400).json({ success: false, message: "Mã mục kiểm tra không hợp lệ." });
      }
      try {
        try {
          // Khóa chính phân xử ghi đồng thời. Lần ghi sau đọc dấu có sẵn và không sửa người/thời điểm.
          await pool.execute(
            `INSERT INTO staff_queue_checks (check_kind, target_id, reviewer_id, reviewer_name, checked_at)
             SELECT ?, item.id, actor.id, actor.full_name, UTC_TIMESTAMP(6) FROM ${source}
             INNER JOIN users actor ON actor.id = ? WHERE item.id = ?`,
            [kind, req.user.id, id],
          );
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
        }
        const [[row]] = await pool.execute(
          `SELECT ${checkColumns} FROM ${source}${queueJoin(kind, "item")}
           WHERE item.id = ? AND qc.target_id IS NOT NULL`,
          [id],
        );
        if (!row) return res.status(404).json({ success: false, message: "Không tìm thấy mục kiểm tra." });
        return res.json({ success: true, data: serializeCheck(row) });
      } catch (error) {
        console.error("Lỗi ghi nhận kiểm tra:", error.code || "UNKNOWN");
        return res.status(500).json({ success: false, message: "Không thể lưu dấu kiểm tra." });
      }
    });
  }
}

module.exports = { checkColumns, queueJoin, serializeCheck, registerStaffQueueRoutes };
