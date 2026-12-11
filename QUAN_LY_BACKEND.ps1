# Quản lý Backend Ánh Nguyệt và mở website từ dòng lệnh trên Windows.
param(
    [ValidateSet('Open', 'Start', 'Stop', 'Restart', 'Status')]
    [string]$Action = 'Open'
)

$ErrorActionPreference = 'Stop'
$serverDir = Join-Path $PSScriptRoot 'server'
$entry = Join-Path $serverDir 'server.js'
$stateDir = Join-Path $serverDir '.runtime'
$statePath = Join-Path $stateDir 'backend.json'
$baseUrl = 'http://127.0.0.1:5000'

# Đối chiếu PID, loại tiến trình và thời điểm khởi chạy trước khi cho phép quản lý.
function Get-ManagedBackend {
    if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) { return }
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    $process = Get-Process -Id ([int]$state.processId) -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'node' -and
        $process.StartTime.ToUniversalTime().Ticks.ToString() -eq [string]$state.startedAt) {
        return $process
    }
}

# Thử kết nối loopback để phát hiện cổng bận mà không tác động tiến trình đang nghe.
function Test-BackendPort {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync('127.0.0.1', 5000)
        return $task.Wait(300) -and $client.Connected
    } catch { return $false }
    finally { $client.Dispose() }
}

# Xác nhận Backend đang dùng đúng database và đang phục vụ giao diện chính.
function Test-Website {
    try {
        $api = Invoke-RestMethod -Uri "$baseUrl/api/health" -TimeoutSec 2
        if (-not $api.success -or $api.database -ne 'connected' -or
            $api.databaseName -ne 'anh_nguyet' -or -not $api.checkout_schema_ready) { return $false }
        $page = Invoke-WebRequest -Uri "$baseUrl/index.html" -UseBasicParsing -TimeoutSec 2
        return $page.StatusCode -eq 200 -and $page.Content -match 'data-page="home"'
    } catch { return $false }
}

try {
    New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    try {
        # Giữ khóa để các lệnh quản lý không cùng sửa trạng thái Backend.
        $lock = [IO.File]::Open((Join-Path $stateDir 'backend.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    } catch { throw 'Đang có thao tác khác với Backend. Vui lòng thử lại.' }
    try {
        $managed = Get-ManagedBackend
        if ($Action -eq 'Status') {
            if (Test-Website) { Write-Host "Website đang chạy tại $baseUrl." }
            elseif (Test-BackendPort) { Write-Host 'Cổng 5000 đang được sử dụng, website của bộ mở chưa sẵn sàng.' }
            else { Write-Host 'Backend đang dừng.' }
            exit 0
        }
        if ($Action -ne 'Stop') {
            & (Join-Path $PSScriptRoot 'THIET_LAP_ANH_NGUYET.ps1')
            if ($LASTEXITCODE) { throw 'Cài đặt chưa sẵn sàng. Chạy ANH_NGUYET.bat và xem hướng dẫn cấu hình.' }
        }
        if ($Action -in @('Stop', 'Restart') -and $managed) {
            # Chỉ dừng đối tượng tiến trình đã được xác minh ở bước đọc trạng thái.
            Stop-Process -InputObject $managed
            Wait-Process -InputObject $managed -Timeout 8 -ErrorAction SilentlyContinue
            if (-not $managed.HasExited) { throw 'Backend vẫn đang dừng. Vui lòng thử lại.' }
            Remove-Item -LiteralPath $statePath
            $managed = $null
        }
        if ($Action -eq 'Stop') {
            if (Test-BackendPort) { throw 'Cổng 5000 do tiến trình ngoài bộ mở quản lý. Hãy dừng bằng công cụ đã khởi chạy tiến trình đó.' }
            Write-Host 'Backend đã dừng.'
            exit 0
        }

        if (Test-BackendPort) {
            if ($Action -eq 'Restart' -or -not (Test-Website)) {
                throw 'Cổng 5000 đang bận. Hãy dừng Backend ở cửa sổ hoặc công cụ đã khởi chạy trước đó.'
            }
        } else {
            $env:DB_NAME = 'anh_nguyet'
            $env:PORT = '5000'
            $env:ANH_NGUYET_LOCAL_WEBSITE = '1'
            $node = (Get-Command node.exe).Source
            $logs = @{
                RedirectStandardOutput = (Join-Path $stateDir 'backend.log')
                RedirectStandardError = (Join-Path $stateDir 'backend-error.log')
            }
            # Khởi chạy Node.js từ thư mục Backend và tách nhật ký để chẩn đoán lỗi.
            $process = Start-Process -FilePath $node -ArgumentList ('"' + $entry + '"') -WorkingDirectory $serverDir -WindowStyle Hidden -PassThru @logs
            $state = @{ processId = $process.Id; startedAt = $process.StartTime.ToUniversalTime().Ticks.ToString() }
            $state | ConvertTo-Json -Compress | Set-Content -LiteralPath $statePath -Encoding ascii
            $deadline = [DateTime]::UtcNow.AddSeconds(30)
            do {
                if ($process.HasExited) { break }
                if (Test-Website) { break }
                Start-Sleep -Milliseconds 350
            } while ([DateTime]::UtcNow -lt $deadline)
            if (-not (Test-Website)) {
                throw 'Backend chưa sẵn sàng. Xem server/.runtime/backend-error.log và kiểm tra cổng 5000.'
            }
        }
        Write-Host "Website đã sẵn sàng tại $baseUrl."
        if ($Action -eq 'Open') {
            # Mở thẳng trang chủ do Backend phục vụ khi chạy bộ mở Windows.
            Start-Process "$baseUrl/index.html"
        }
    } finally { $lock.Dispose() }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
