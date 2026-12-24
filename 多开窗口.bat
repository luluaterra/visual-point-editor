@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 再开一个完全独立的编辑器窗口（独立端口 + 独立用户数据目录），
rem 与已经开着的窗口互不影响，可以同时编辑不同的工程 / 楼栋。
rem 最多再开 5 个这样的窗口；每个窗口的图纸库各自独立，第一次用需要重新导入一次底图。
rem 关掉窗口即释放名额，下次可以继续用。

set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_EXE (
  echo [错误] 未找到 Node.js。请先安装 Node.js 22+ 后重试。
  pause
  exit /b 1
)

powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath '%NODE_EXE%' -ArgumentList '%~dp0launcher.js','--multi' -WorkingDirectory '%~dp0' -WindowStyle Hidden"
if errorlevel 1 (
  echo [错误] 启动多开窗口失败。
  echo Node.js 路径：%NODE_EXE%
  pause
  exit /b 1
)

exit /b 0
