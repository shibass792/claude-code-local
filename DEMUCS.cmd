@echo off
chcp 65001 >nul
title ShiBass — Demucs audio stage
set "ROOT=H:\shibass-ai"
set "PP=%ROOT%\promo-publisher"

if not exist "%PP%\cli.js" (
  echo Missing promo-publisher. Run INSTALL-ALL-SHIBASS.cmd first.
  pause
  exit /b 1
)

echo Processing 2 — Demucs. WAV is never skipped.
echo If you see "audio stage not wired yet ... skipping" that is MIDI Forge, not this stage.
echo.
pushd "%PP%"
if "%~1"=="" (
  node cli.js demucs
) else (
  node cli.js demucs "%~1"
)
popd
echo.
echo Same API: http://127.0.0.1:4051/api/demucs
echo Wire once: powershell -ExecutionPolicy Bypass -File %ROOT%\scripts\wire-demucs-for-midi-forge.ps1
pause
