@echo off
title ShiBass Drive Sync
cd /d "%~dp0"
echo Syncing local SQL + JSON into Google Drive Desktop folder...
echo Set driveSync.folderPath in config\connections.json first.
node -e "const d=require('./modules/drive-sync'); const r=d.syncToDrive(); console.log(JSON.stringify(r,null,2)); if(!r.ok) process.exit(1);"
if errorlevel 1 (
  echo Sync failed.
  pause
  exit /b 1
)
echo Done.
pause
