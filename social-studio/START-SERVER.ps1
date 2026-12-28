# ShiBass — start publish server (serves HTML + downloads)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$config = Join-Path $PSScriptRoot 'publish-server\config.json'
$example = Join-Path $PSScriptRoot 'publish-server\config.example.json'
if (-not (Test-Path $config) -and (Test-Path $example)) {
  Copy-Item $example $config -Force
  Write-Host 'Created publish-server\config.json from example.'
}

Write-Host 'Starting ShiBass publish server → http://127.0.0.1:8787'
Write-Host 'HTML portal + CMD/PS1 downloads are served from the server.'
Write-Host 'SQL stays local (data\, sql\). Use SYNC-DRIVE.ps1 for Google Drive Desktop.'
npm run publish-server
if ($LASTEXITCODE -ne 0) { Read-Host 'Press Enter to close' }
