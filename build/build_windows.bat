@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
cd /d "%~dp0.."
set "EXE=可视化点位编辑器_旧版.exe"
set "ICON=可视化点位编辑器.ico"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"

if not exist "%CSC%" (
  echo [错误] 未找到 C# 编译器 csc.exe。
  exit /b 1
)
if not exist "src\legacy\launcher.cs" (
  echo [错误] 缺少 src\legacy\launcher.cs。
  exit /b 1
)
if not exist "%ICON%" (
  echo [错误] 缺少 %ICON%。
  exit /b 1
)

set "BUILD_DIR=%TEMP%\xy-editor-build-%RANDOM%"
mkdir "%BUILD_DIR%" >nul 2>nul
copy /y "src\legacy\launcher.cs" "%BUILD_DIR%\launcher.cs" >nul
copy /y "%ICON%" "%BUILD_DIR%\icon.ico" >nul
"%CSC%" /nologo /target:winexe /optimize+ /out:"%BUILD_DIR%\editor.exe" /win32icon:"%BUILD_DIR%\icon.ico" /reference:System.Windows.Forms.dll "%BUILD_DIR%\launcher.cs"
if errorlevel 1 (
  echo [错误] EXE 编译失败。
  if /i not "%~1"=="/quiet" pause
  exit /b 1
)
copy /y "%BUILD_DIR%\editor.exe" "%EXE%" >nul
if errorlevel 1 (
  echo [错误] 无法写入 %EXE%。
  if /i not "%~1"=="/quiet" pause
  exit /b 1
)

echo 编译完成：%EXE%
if /i not "%~1"=="/quiet" pause
exit /b 0
