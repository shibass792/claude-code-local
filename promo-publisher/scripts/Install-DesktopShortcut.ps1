#Requires -Version 5.1
<#
.SYNOPSIS
  Pin ShiBass Social Studio to the current user's Desktop.
#>
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js is required to install the desktop shortcut.'
}

$json = node -e "process.stdout.write(JSON.stringify(require('./modules/engines/desktop-shortcut').installShortcut()))"
$result = $json | ConvertFrom-Json
Write-Host "Desktop: $($result.desktopDir)"
Write-Host "URL:     $($result.url)"
Write-Host "Files:"
Write-Host "  $($result.files.url)"
Write-Host "  $($result.files.bat)"
if ($result.files.lnk) {
  Write-Host "  $($result.files.lnk)"
}
