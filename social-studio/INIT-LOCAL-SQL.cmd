@echo off
title ShiBass Local SQL
cd /d "%~dp0"
echo Initializing local SQLite from sql\schema.sql ...
node -e "const s=require('./modules/local-sql'); console.log(JSON.stringify(s.ensureLocalDatabase(),null,2)); console.log(JSON.stringify(s.importJsonIntoSqlite(),null,2)); console.log(JSON.stringify(s.exportDump(),null,2));"
if errorlevel 1 pause
echo SQL stays on this PC (or Drive sync). Not uploaded to the publish server.
pause
