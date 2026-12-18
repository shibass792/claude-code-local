# Create/refresh local SQLite DB — stays on this machine until you buy hosting
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
Write-Host 'Initializing local SQLite from sql\schema.sql ...'
node -e "const s=require('./modules/local-sql'); console.log(JSON.stringify(s.ensureLocalDatabase(),null,2)); console.log(JSON.stringify(s.importJsonIntoSqlite(),null,2)); console.log(JSON.stringify(s.exportDump(),null,2));"
Write-Host 'SQL stays local (data\shibass-local.sqlite). Optional: SYNC-DRIVE.ps1'
Read-Host 'Press Enter'
