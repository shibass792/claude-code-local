# ShiBass — start Electron desktop panel (approval stays here)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Test-Path (Join-Path $PSScriptRoot 'node_modules\electron'))) {
  Write-Host 'Installing Social Studio dependencies...'
  npm install
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'npm install failed.'
    Read-Host 'Press Enter to close'
    exit 1
  }
}

Write-Host 'Starting ShiBass Social Studio desktop...'
npm start
if ($LASTEXITCODE -ne 0) { Read-Host 'Press Enter to close' }
