# Kiểm tra điều kiện cài đặt Windows và chuẩn bị cấu hình, dependency, schema.
param([switch]$CheckOnly, [switch]$InitializeDatabase)

$ErrorActionPreference = 'Stop'
$serverDir = Join-Path $PSScriptRoot 'server'
$configPath = Join-Path $serverDir '.env'

try {
    if ($CheckOnly -and $InitializeDatabase) {
        throw 'Hãy chọn một trong hai tùy chọn -CheckOnly hoặc -InitializeDatabase.'
    }
    # Kiểm tra công cụ và phiên bản Node.js trước khi dùng các script hỗ trợ.
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $node -or -not $npm) {
        throw 'Chưa tìm thấy Node.js và npm. Cài Node.js 20 trở lên, sau đó mở lại cửa sổ lệnh.'
    }
    $nodeVersion = & $node.Source -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or [int]($nodeVersion.Split('.')[0]) -lt 20) {
        throw 'Cần Node.js 20 trở lên.'
    }
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        if ($CheckOnly) { throw 'Thiếu server/.env. Chạy ANH_NGUYET.bat để tạo cấu hình ban đầu.' }
        # Dùng cấu hình mẫu và sinh khóa JWT riêng cho lần cài đầu.
        $template = [IO.File]::ReadAllText((Join-Path $serverDir '.env.example'))
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $bytes = New-Object byte[] 48
            $random.GetBytes($bytes)
        } finally { $random.Dispose() }
        $template = $template.Replace('REPLACE_WITH_A_LONG_RANDOM_SECRET', [Convert]::ToBase64String($bytes))
        $template = $template.Replace('CORS_ALLOWED_ORIGINS=https://example.com', 'CORS_ALLOWED_ORIGINS=')
        $template = $template.Replace('FRONTEND_BASE_URL=https://example.com', 'FRONTEND_BASE_URL=http://127.0.0.1:5000')
        $config = [IO.File]::Open($configPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try {
            $contents = [Text.UTF8Encoding]::new($false).GetBytes($template)
            $config.Write($contents, 0, $contents.Length)
        } finally { $config.Dispose() }
        Write-Host 'Đã tạo server/.env và khóa JWT riêng. Điền DB_HOST, DB_PORT, DB_USER và DB_PASSWORD rồi chạy lại.'
        exit 2
    }

    Push-Location $serverDir
    try {
        # Kiểm tra cổng MySQL trước khi tải dependency. Kiểm tra xác thực thực hiện ở bước schema.
        @'
const fs = require("node:fs");
const net = require("node:net");
const config = fs.readFileSync(".env", "utf8");
const endpoint = (key, fallback) => {
  const match = config.match(new RegExp("^\\s*(?:export\\s+)?" + key + "\\s*=([^\\r\\n]*)", "m"));
  const value = match?.[1].split("#", 1)[0].trim().replace(/^["']|["']$/g, "");
  return value || fallback;
};
const port = Number(endpoint("DB_PORT", 3306));
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);
const socket = net.createConnection({ host: endpoint("DB_HOST", "localhost"), port });
socket.setTimeout(4000);
socket.once("connect", () => socket.destroy());
socket.once("timeout", () => { process.exitCode = 1; socket.destroy(); });
socket.once("error", () => { process.exitCode = 1; });
'@ | & $node.Source
        if ($LASTEXITCODE -ne 0) {
            throw 'Chưa kết nối được cổng MySQL. Khởi động MySQL Server và kiểm tra DB_HOST, DB_PORT trong server/.env.'
        }
        # Đối chiếu cây npm đã cài để phát hiện dependency bị thiếu mà không gọi npm mỗi lần mở.
        @'
const fs = require("node:fs");
try {
  const expected = require("./package-lock.json").packages;
  const actual = require("./node_modules/.package-lock.json").packages;
  for (const [name, entry] of Object.entries(expected)) {
    if (!name) continue;
    if (actual[name]?.version !== entry.version || actual[name]?.integrity !== entry.integrity ||
        !fs.existsSync(name + "/package.json")) process.exit(1);
  }
} catch { process.exit(1); }
'@ | & $node.Source
        if ($LASTEXITCODE -ne 0) {
            if ($CheckOnly) { throw 'Thiếu dependency Backend hoặc khác package-lock.json. Chạy ANH_NGUYET.bat để cài.' }
            & $npm.Source ci --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw "Cài dependency từ package-lock.json thất bại (mã $LASTEXITCODE)." }
        }
        # Kiểm tra cấu trúc MySQL; chỉ yêu cầu tạo schema khi cờ khởi tạo được chọn.
        $options = @()
        if ($InitializeDatabase) { $options += '--initialize' }
        & $node.Source 'scripts/check-windows-installation.js' @options
        if ($LASTEXITCODE -ne 0) { throw 'Kiểm tra cài đặt chưa đạt. Xem thông báo MySQL bên trên.' }
        Write-Output 'ANH_NGUYET_SETUP_READY'
    } finally { Pop-Location }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
