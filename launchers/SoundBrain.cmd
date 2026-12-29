@echo off
setlocal EnableExtensions
rem Same launcher as START-SOUNDBRAIN.cmd. Works from launchers\ or from a copied file.
if exist "%~dp0..\START-SOUNDBRAIN.cmd" (
  call "%~dp0..\START-SOUNDBRAIN.cmd"
  exit /b %ERRORLEVEL%
)
if exist "%USERPROFILE%\soundbrain-studio\START-SOUNDBRAIN.cmd" (
  call "%USERPROFILE%\soundbrain-studio\START-SOUNDBRAIN.cmd"
  exit /b %ERRORLEVEL%
)

echo The project launcher was not found next to this file.
echo Downloading SoundBrain to %USERPROFILE%\soundbrain-studio
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$dest=Join-Path $env:USERPROFILE 'soundbrain-studio';" ^
  "$zip=Join-Path $env:TEMP 'soundbrain-studio.zip';" ^
  "$extract=Join-Path $env:TEMP 'soundbrain-studio-extract';" ^
  "Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/shibass792/claude-code-local/archive/refs/heads/cursor/soundbrain-studio-engine-1c29.zip' -OutFile $zip;" ^
  "if (Test-Path $extract) { Remove-Item -Recurse -Force $extract };" ^
  "Expand-Archive -Path $zip -DestinationPath $extract -Force;" ^
  "if (Test-Path $dest) { Remove-Item -Recurse -Force $dest };" ^
  "Move-Item (Get-ChildItem $extract | Select-Object -First 1).FullName $dest"
if errorlevel 1 (
  echo Download failed.
  pause
  exit /b 1
)
call "%USERPROFILE%\soundbrain-studio\START-SOUNDBRAIN.cmd"
exit /b %ERRORLEVEL%
