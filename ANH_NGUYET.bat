@echo off
rem Mở website Ánh Nguyệt hoặc chuyển lệnh đến bộ quản lý Backend.
setlocal
if /i "%~1"=="InitializeDatabase" goto initialize
if /i "%~1"=="Check" goto check
if /i "%~1"=="Start" goto manage
if /i "%~1"=="Stop" goto manage
if /i "%~1"=="Restart" goto manage
if /i "%~1"=="Status" goto manage
if not "%~1"=="" exit /b 64
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0QUAN_LY_BACKEND.ps1" -Action Open
set "ANH_NGUYET_EXIT=%errorlevel%"
if not "%ANH_NGUYET_EXIT%"=="0" pause
exit /b %ANH_NGUYET_EXIT%

rem Chuyển thao tác Start, Stop, Restart hoặc Status đến trình quản lý.
:manage
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0QUAN_LY_BACKEND.ps1" -Action "%~1"
exit /b %errorlevel%

rem Chỉ chuyển yêu cầu tạo schema khi người dùng chọn InitializeDatabase.
:initialize
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0THIET_LAP_ANH_NGUYET.ps1" -InitializeDatabase
exit /b %errorlevel%

rem Đối chiếu cấu hình, Node.js, dependency và MySQL theo chế độ kiểm tra.
:check
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0THIET_LAP_ANH_NGUYET.ps1" -CheckOnly
exit /b %errorlevel%
