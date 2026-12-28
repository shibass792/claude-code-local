@echo off
setlocal EnableExtensions
cd /d "%~dp0\.."

set "PY="
where py >nul 2>&1 && set "PY=py -3"
if not defined PY (
  where python >nul 2>&1 && set "PY=python"
)
if not defined PY (
  echo Python 3.10 or newer was not found.
  echo Install Python from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
  pause
  exit /b 1
)

%PY% -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"
if errorlevel 1 (
  echo Python 3.10 or newer is required.
  pause
  exit /b 1
)

echo Installing SoundBrain requirements...
%PY% -m pip install -r requirements-soundbrain.txt
if errorlevel 1 (
  echo Could not install requirements.
  pause
  exit /b 1
)

%PY% -m soundbrain init
%PY% -m soundbrain doctor --lang he

echo.
echo Opening the local panel. Leave this window open while you use SoundBrain.
echo The panel can scan, search, and report on a project without any assistant.
%PY% -m soundbrain serve --open
echo.
pause
