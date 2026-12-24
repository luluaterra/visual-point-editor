@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "EXE=可视化点位编辑器.exe"
set "LOG=%TEMP%\xy-editor-launch.log"

rem 每次双击都重写一份日志 %TEMP%\xy-editor-launch.log；
rem 编译失败时窗口会停住并把日志打出来，便于定位原因。
echo ===== %DATE% %TIME% 启动编辑器.bat =====>"%LOG%"
echo 目录：%CD% >>"%LOG%"

set "NEED_BUILD=0"
if not exist "%EXE%" set "NEED_BUILD=1"
if "%NEED_BUILD%"=="0" (
  powershell.exe -NoProfile -NonInteractive -Command "$exe=Get-Item -LiteralPath '可视化点位编辑器.exe'; $inputs=@('src\native\native_launcher.cs','src\native\native.manifest','可视化点位编辑器.ico'); $changed=$false; foreach($p in $inputs){if((Get-Item -LiteralPath $p).LastWriteTime -gt $exe.LastWriteTime){$changed=$true}}; if($changed){exit 1}"
  if errorlevel 1 set "NEED_BUILD=1"
)
echo 是否需要重编 [%NEED_BUILD%]>>"%LOG%"

if "%NEED_BUILD%"=="1" (
  call "%~dp0build\build_native_windows.bat" /quiet >>"%LOG%" 2>&1
  if errorlevel 1 (
    echo 编译失败。>>"%LOG%"
    if exist "%EXE%" goto :build_failed_existing
    goto :fallback
  )
  echo 编译成功。>>"%LOG%"
)

if exist "%EXE%" (
  start "可视化点位编辑器" "%EXE%"
  exit /b 0
)

:fallback
where node >nul 2>nul
if not errorlevel 1 (
  powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath 'node.exe' -ArgumentList '%~dp0launcher.js' -WorkingDirectory '%~dp0' -WindowStyle Hidden"
  exit /b 0
)

echo [错误] 无法生成或启动编辑器 EXE。
echo 请确认已安装 .NET Framework 4.x 或 Node.js 22+。
pause
exit /b 1

:build_failed_existing
echo.
echo [错误] 重新编译原生 EXE 失败，现有 EXE 仍是旧版本，已中止启动。
echo        最常见原因：编辑器正在运行，EXE 被占用无法覆盖。
echo        处理办法：完全退出编辑器（含任务栏托盘与后台 node.exe），再双击本 BAT 重试。
echo.
echo ---- 本次编译日志：%LOG% ----
type "%LOG%"
echo ---- 日志结束 ----
echo.
pause
exit /b 1
