# Kiểm tra cổng và health API trước khi khởi chạy Backend từ tác vụ VS Code.
$ErrorActionPreference = "Stop"
$expectedDatabase = "anh_nguyet"
$expectedPort = 5000
$startupTimeoutSeconds = 30

if ($env:DB_NAME -ne $expectedDatabase -or $env:PORT -ne [string]$expectedPort) {
  throw "Cấu hình task phải đặt DB_NAME=anh_nguyet và PORT=5000. Backend chưa được khởi chạy."
}

Write-Output "BACKEND_STARTING database=$expectedDatabase port=$expectedPort"

# Kiểm tra cổng đang nghe trước khi quyết định dùng lại hoặc khởi chạy Backend.
function Test-BackendPortOpen {
  $client = [System.Net.Sockets.TcpClient]::new()
  $waitHandle = $null
  try {
    $connection = $client.BeginConnect("127.0.0.1", $expectedPort, $null, $null)
    $waitHandle = $connection.AsyncWaitHandle
    if (-not $waitHandle.WaitOne(500)) { return $false }
    try { $client.EndConnect($connection); return $true }
    catch { return $false }
  }
  finally {
    if ($null -ne $waitHandle) { $waitHandle.Dispose() }
    $client.Dispose()
  }
}

# Nếu cổng đã bận, chỉ dùng Backend có health đúng; không dừng tiến trình khác.
if (Test-BackendPortOpen) {
  $deadline = [DateTime]::UtcNow.AddSeconds($startupTimeoutSeconds)
  $lastHealthError = $null
  while ([DateTime]::UtcNow -lt $deadline) {
    if (-not (Test-BackendPortOpen)) { break }
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:$expectedPort/api/health" -Method Get -TimeoutSec 2
      if ($health.success -ne $true -or $health.database -ne "connected" -or $health.databaseName -ne $expectedDatabase) {
        throw "Health API chưa xác nhận database $expectedDatabase."
      }
      $products = Invoke-RestMethod -Uri "http://127.0.0.1:$expectedPort/api/products" -Method Get -TimeoutSec 5
      if ($products.success -ne $true -or $products.data -isnot [array]) {
        throw "GET /api/products không trả danh sách hợp lệ."
      }
      Write-Output "BACKEND_READY database=$expectedDatabase port=$expectedPort products=$($products.data.Count)"
      exit 0
    }
    # Giữ lỗi health gần nhất để báo nguyên nhân nếu hết thời gian chờ.
    catch { $lastHealthError = $_.Exception.Message }
    Start-Sleep -Milliseconds 500
  }

  if (Test-BackendPortOpen) {
    $detail = if ($lastHealthError) { " Lỗi kiểm tra gần nhất: $lastHealthError" } else { "" }
    throw "Cổng 5000 đang được dùng nhưng API chưa xác nhận đúng Backend/database anh_nguyet.$detail Không khởi chạy thêm hoặc dừng tiến trình đang dùng cổng."
  }
}

Push-Location $PSScriptRoot
try {
  & npm.cmd run dev
  if ($LASTEXITCODE -ne 0) {
    throw "npm.cmd run dev kết thúc với mã lỗi $LASTEXITCODE."
  }
}
finally {
  Pop-Location
}
