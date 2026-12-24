@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
cd /d "%~dp0.."

rem Native shell uses the official Microsoft.Web.WebView2 NuGet package.
rem Set WEBVIEW2_SDK to override the package root; default is vendor\webview2.
if not defined WEBVIEW2_SDK set "WEBVIEW2_SDK=%CD%\vendor\webview2"
set "WEBVIEW2_LIB=%WEBVIEW2_SDK%\lib\net462"
set "WEBVIEW2_NATIVE=%WEBVIEW2_SDK%\runtimes\win-x64\native"
set "CORE=%WEBVIEW2_LIB%\Microsoft.Web.WebView2.Core.dll"
set "WINFORMS=%WEBVIEW2_LIB%\Microsoft.Web.WebView2.WinForms.dll"
set "LOADER=%WEBVIEW2_NATIVE%\WebView2Loader.dll"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"

if not exist "%CSC%" (
  echo [错误] 未找到 C# 编译器 csc.exe。
  exit /b 1
)
if not exist "src\native\native_launcher.cs" (
  echo [错误] 缺少 src\native\native_launcher.cs。
  exit /b 1
)
if not exist "src\native\native.manifest" (
  echo [错误] 缺少 src\native\native.manifest。
  exit /b 1
)
if not exist "%CORE%" (
  echo [错误] 缺少 WebView2 SDK：%CORE%
  echo       请将官方 Microsoft.Web.WebView2 NuGet 包解压到 vendor\webview2，或设置 WEBVIEW2_SDK。
  exit /b 1
)
if not exist "%WINFORMS%" (
  echo [错误] 缺少 WebView2 WinForms 程序集：%WINFORMS%
  exit /b 1
)
if not exist "%LOADER%" (
  echo [错误] 缺少 WebView2Loader.dll：%LOADER%
  exit /b 1
)
if not exist "可视化点位编辑器.ico" (
  echo [错误] 缺少 可视化点位编辑器.ico。
  exit /b 1
)

set "BUILD_DIR=%TEMP%\xy-editor-native-build-%RANDOM%"
mkdir "%BUILD_DIR%" >nul 2>nul
rem Copy source files into a temporary compile directory so generated build files
rem do not land in the project tree.
powershell.exe -NoProfile -NonInteractive -Command "Copy-Item -LiteralPath 'src\native\native_launcher.cs' -Destination '%BUILD_DIR%\native_launcher.cs' -Force"
if errorlevel 1 (
  echo [错误] 无法复制 native_launcher.cs（复制失败）。
  if /i not "%~1"=="/quiet" pause
  exit /b 1
)
powershell.exe -NoProfile -NonInteractive -Command "Copy-Item -LiteralPath 'src\native\update_manager.cs' -Destination '%BUILD_DIR%\update_manager.cs' -Force"
if errorlevel 1 (
  echo [错误] 无法复制 update_manager.cs（复制失败）。
  if /i not "%~1"=="/quiet" pause
  exit /b 1
)
copy /y "可视化点位编辑器.ico" "%BUILD_DIR%\icon.ico" >nul
copy /y "src\native\native.manifest" "%BUILD_DIR%\native.manifest" >nul

"%CSC%" /nologo /target:winexe /optimize+ /langversion:5 /out:"%BUILD_DIR%\可视化点位编辑器.exe" /win32icon:"%BUILD_DIR%\icon.ico" /win32manifest:"%BUILD_DIR%\native.manifest" /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Net.Http.dll /reference:System.Runtime.Serialization.dll /reference:System.Windows.Forms.dll /reference:"%CORE%" /reference:"%WINFORMS%" "%BUILD_DIR%\native_launcher.cs" "%BUILD_DIR%\update_manager.cs"
if errorlevel 1 (
  echo [错误] 原生 EXE 编译失败。
  if /i not "%~1"=="/quiet" pause
  exit /b 1
)

set "EXE=可视化点位编辑器.exe"
copy /y "%BUILD_DIR%\可视化点位编辑器.exe" "%EXE%" >nul
if errorlevel 1 goto :copy_failed
copy /y "%CORE%" "Microsoft.Web.WebView2.Core.dll" >nul
if errorlevel 1 goto :copy_failed
copy /y "%WINFORMS%" "Microsoft.Web.WebView2.WinForms.dll" >nul
if errorlevel 1 goto :copy_failed
copy /y "%LOADER%" "WebView2Loader.dll" >nul
if errorlevel 1 goto :copy_failed

echo 编译完成：%EXE%
echo 运行时要求：目标电脑需安装 Microsoft Edge WebView2 Runtime。
if /i not "%~1"=="/quiet" pause
exit /b 0

:copy_failed
echo [错误] 无法写入原生发布文件（EXE 或 DLL 被占用）。
echo        EXE 是覆盖目标，编辑器运行中会锁定它，请先完全退出编辑器再重编。
if /i not "%~1"=="/quiet" pause
exit /b 1

