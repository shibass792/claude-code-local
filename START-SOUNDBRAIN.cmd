@echo off
setlocal EnableExtensions
rem Find the project even when this file was copied to the Desktop or Downloads.
rem If the files are missing, download the SoundBrain branch and install it.

set "ROOT="
call :try "%~dp0"
call :try "%~dp0.."
call :try "%USERPROFILE%\soundbrain-studio"
call :try "%USERPROFILE%\claude-code-local"
call :try "%USERPROFILE%\claude-code-local-cursor-soundbrain-studio-engine-1c29"

if not defined ROOT (
  echo SoundBrain project files were not found next to this launcher.
  echo Downloading them to %USERPROFILE%\soundbrain-studio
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
    echo Download failed. Check the internet connection and run this file again.
    pause
    exit /b 1
  )
  set "ROOT=%USERPROFILE%\soundbrain-studio"
)

if not exist "%ROOT%\requirements-soundbrain.txt" (
  echo requirements-soundbrain.txt is still missing in:
  echo   %ROOT%
  pause
  exit /b 1
)

cd /d "%ROOT%"
echo Using project folder:
echo   %CD%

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
if exist pyproject.toml (
  %PY% -m pip install -e .
  if errorlevel 1 (
    echo Could not install the soundbrain package.
    pause
    exit /b 1
  )
)

%PY% -m soundbrain init
%PY% -m soundbrain doctor --lang he

echo.
echo Opening the local panel. Leave this window open while you use SoundBrain.
%PY% -m soundbrain serve --open
echo.
pause
exit /b 0

:try
if defined ROOT goto :eof
if exist "%~1\requirements-soundbrain.txt" if exist "%~1\soundbrain\cli.py" (
  for %%I in ("%~1") do set "ROOT=%%~fI"
)
goto :eof
