@echo off
title ShiBass Desktop Panel
cd /d "%~dp0promo-publisher"
if not exist "main.js" (
  echo Missing promo-publisher. Run INSTALL-SHIBASS-UPDATES.cmd first.
  pause
  exit /b 1
)
echo Starting ShiBass Desktop Panel...
call START-DESKTOP.cmd
