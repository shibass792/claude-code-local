@echo off
title ShiBass — pin Social Studio to Desktop
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is required to pin ShiBass Social Studio to the Desktop.
  pause
  exit /b 1
)

echo Installing ShiBass shortcuts on the Windows Desktop...
node -e "const r=require('./modules/engines/desktop-shortcut').installShortcut(); console.log(JSON.stringify(r,null,2));"
if errorlevel 1 (
  echo Failed to create the desktop shortcut.
  pause
  exit /b 1
)

echo.
echo Done. Look on the Desktop for:
echo   - ShiBass שולחן עבודה.url   (browser: http://127.0.0.1:4051)
echo   - ShiBass Social Studio.bat  (Electron app)
echo   - ShiBass Social Studio.lnk  (Windows shortcut, when available)
echo.
pause
