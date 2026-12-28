# Mirror local SQL + studio JSON into a Google Drive Desktop folder
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
Write-Host 'Syncing local SQL + JSON → Google Drive Desktop folder...'
Write-Host 'Configure driveSync.folderPath in config\connections.json'
node -e "const d=require('./modules/drive-sync'); const r=d.syncToDrive(); console.log(JSON.stringify(r,null,2)); if(!r.ok) process.exit(1);"
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Sync failed.'
  Read-Host 'Press Enter'
  exit 1
}
Write-Host 'Done.'
Read-Host 'Press Enter'
