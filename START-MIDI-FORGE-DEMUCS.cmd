@echo off
title MIDI Forge + Demucs
cd /d "H:\shibass-ai"

if not exist "config\demucs.env" (
  echo Run scripts\wire-demucs-for-midi-forge.ps1 first
  pause
  exit /b 1
)

for /f "usebackq tokens=1,* delims==" %%A in ("config\demucs.env") do (
  set "%%A=%%B"
)

if not defined SHIBASS_DEMUCS_VENV (
  echo config\demucs.env is incomplete. Re-run wire-demucs-for-midi-forge.ps1
  pause
  exit /b 1
)

echo Demucs venv: %SHIBASS_DEMUCS_VENV%
echo Stems out:   %SHIBASS_STEMS_OUTPUT%
echo Watch dir:   H:\shibass-ai\10_OUTPUTS\MIDI_EXPORT
echo.
echo Starting Demucs watcher (processes WAV even if Forge skips)...
start "ShiBass Demucs Watcher" powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\watch-midi-export-demucs.ps1"
echo Starting Demucs audio stage :8015 if Full Audio Worker is down...
start "ShiBass Demucs 8015" /MIN cmd /c "cd /d %~dp0promo-publisher && node audio-worker-8015.js"
echo.
echo 1. Restart MIDI Forge / music_brain on port 8791 from THIS window so it reads SHIBASS_DEMUCS_*.
echo 2. Drop WAV into MIDI_EXPORT — watcher + Studio API :4051/api/demucs run Demucs. No skip.
echo 3. If Full Audio Worker already owns 8015, that process stays. This bridge only binds if idle.
echo 4. If save fails with TorchCodec, run FIX-DEMUCS-TORCHCODEC.ps1 once.
echo 5. Manual: node promo-publisher\cli.js demucs path\to\file.wav
echo.
cmd /k
