@echo off
title Create ShiBass Desktop Panel shortcut
cd /d "%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$desktop = [Environment]::GetFolderPath('Desktop');" ^
  "$shortcutPath = Join-Path $desktop 'ShiBass Desktop Panel.lnk';" ^
  "$shell = New-Object -ComObject WScript.Shell;" ^
  "$shortcut = $shell.CreateShortcut($shortcutPath);" ^
  "$shortcut.TargetPath = (Resolve-Path '.\START-DESKTOP.cmd').Path;" ^
  "$shortcut.WorkingDirectory = (Resolve-Path '.').Path;" ^
  "$shortcut.WindowStyle = 1;" ^
  "$shortcut.Description = 'ShiBass Desktop Panel - status, info and images';" ^
  "$shortcut.Save();" ^
  "Write-Host \"Shortcut created: $shortcutPath\""

if errorlevel 1 (
  echo Failed to create a Desktop shortcut.
  pause
  exit /b 1
)

echo Desktop shortcut created: ShiBass Desktop Panel
pause
