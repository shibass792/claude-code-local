@echo off
title ShiBass Publish Server
cd /d "%~dp0"

if not exist "publish-server\config.json" (
  if exist "publish-server\config.example.json" (
    copy /Y "publish-server\config.example.json" "publish-server\config.json" >nul
    echo Created publish-server\config.json from example.
  )
)

echo Starting ShiBass publish server on http://127.0.0.1:8787 ...
echo Portal HTML / downloads CMD+PS1: open that URL in a browser.
echo SQL stays local under data\ and sql\  — optional Drive sync via SYNC-DRIVE.cmd
call npm run publish-server
if errorlevel 1 pause
