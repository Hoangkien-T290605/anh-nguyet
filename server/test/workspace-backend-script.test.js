// Kiểm tra các điều kiện nhận diện cổng, database và lỗi khởi động trong script VS Code.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const path = require("node:path");

const script = fs.readFileSync(
  path.join(__dirname, "..", "start-workspace-backend.ps1"),
  "utf8",
);

test("workspace startup confirms the expected database before reusing a busy port", () => {
  assert.match(
    script,
    /health\.success -ne \$true -or \$health\.database -ne "connected" -or \$health\.databaseName -ne \$expectedDatabase/,
  );
  assert.match(
    script,
    /products\.success -ne \$true -or \$products\.data -isnot \[array\]/,
  );
  assert.match(script, /BACKEND_READY database=\$expectedDatabase port=\$expectedPort/);
});

test("workspace startup preserves the last readiness error and disposes its wait handle", () => {
  assert.match(script, /catch \{ \$lastHealthError = \$_.Exception.Message \}/);
  assert.match(script, /Lỗi kiểm tra gần nhất: \$lastHealthError/);
  assert.match(script, /\$waitHandle\.Dispose\(\)/);
});
// Kiểm thử điều kiện sẵn sàng và xử lý cổng bận của tác vụ Backend.
