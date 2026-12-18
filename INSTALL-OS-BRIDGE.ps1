#Requires -Version 5.1
# ASCII-only wrapper. See tools/os-bridge/Patch-OsBridge.ps1
param(
  [string]$TargetRoot = "H:\shibass-ai",
  [string]$Branch = "cursor/fix-electron-epipe-0efa"
)

$ErrorActionPreference = "Stop"
$expectedSha256 = "827886282f259ca74db3a5cd0f8da2f03ccc0360f02e5f9bd040e201d68fb1ce"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$nested = Join-Path $here "tools\os-bridge\Patch-OsBridge.ps1"

function Assert-PatcherHash([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    throw "Patch-OsBridge.ps1 is missing: $Path"
  }
  $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expectedSha256) {
    throw "Patch-OsBridge.ps1 SHA256 mismatch. Expected $expectedSha256 got $actual"
  }
}

if (Test-Path -LiteralPath $nested) {
  Assert-PatcherHash $nested
  & powershell -NoProfile -ExecutionPolicy Bypass -File $nested -TargetRoot $TargetRoot -Branch $Branch
  exit $LASTEXITCODE
}

Write-Host "Local tools/os-bridge is missing - downloading Patch-OsBridge.ps1"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$temp = Join-Path $env:TEMP "Patch-OsBridge.ps1"
$url = "https://raw.githubusercontent.com/shibass792/claude-code-local/$Branch/tools/os-bridge/Patch-OsBridge.ps1"
Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $temp
Assert-PatcherHash $temp
& powershell -NoProfile -ExecutionPolicy Bypass -File $temp -TargetRoot $TargetRoot -Branch $Branch
exit $LASTEXITCODE
