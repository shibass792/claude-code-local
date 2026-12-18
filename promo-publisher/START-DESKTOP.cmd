@echo off
title ShiBass Desktop Panel
cd /d "%~dp0"

if not exist node_modules (
  echo Installing dependencies...
  call npm install
)

echo Starting ShiBass Desktop Panel...
echo First run: CREATE-DESKTOP-SHORTCUT.cmd to pin it to the Windows desktop.
call npm start
