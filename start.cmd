@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

rem 一键启动：双击本文件即可。
rem 有 Python 就走 Python 启动器（支持 --pets / --look / --restart），没有就直接跑 Electron。

if not exist "node_modules\electron\dist" (
  echo [cladis] 没找到 Electron，正在安装依赖（首次约需几分钟）...
  call npm install
  if errorlevel 1 goto fail
)

where python >nul 2>nul
if errorlevel 1 (
  echo [cladis] 没找到 python，改用纯 Electron 启动（不支持 --pets / --look / --restart）
  call npx electron . %*
) else (
  python -u tools\launch.py %*
)

echo.
echo [cladis] 已退出。
pause
goto :eof

:fail
echo.
echo [cladis] 依赖安装失败，请检查网络后重试：npm install
pause
