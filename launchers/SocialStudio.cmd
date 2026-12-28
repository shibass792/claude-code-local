@echo off
setlocal EnableExtensions
chcp 65001 >nul
REM Copy this file to the Desktop - it finds the repo automatically.

title ShiBass Social Studio
color 0B

set "STUDIO="

for %%D in (
  "%~dp0..\social-studio"
  "%USERPROFILE%\claude-code-local\social-studio"
  "%USERPROFILE%\Desktop\claude-code-local\social-studio"
  "F:\shibass-ai\claude-code-local\social-studio"
  "H:\shibass-ai\claude-code-local\social-studio"
  "H:\claude-code-local\social-studio"
  "D:\claude-code-local\social-studio"
) do (
  if exist "%%~D\package.json" (
    set "STUDIO=%%~D"
    goto :found
  )
)

echo.
echo  ShiBass Social Studio not found.
echo  Make sure claude-code-local exists with social-studio inside it.
echo.
pause
exit /b 1

:found
cd /d "%STUDIO%"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed or not on PATH.
  echo  Install Node 20 or newer from https://nodejs.org
  echo.
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  if not defined FFMPEG_PATH (
    echo.
    echo  FFmpeg was not found on PATH.
    echo  Install it, or set FFMPEG_PATH to ffmpeg.exe before running this.
    echo.
    pause
    exit /b 1
  )
)

if not exist "node_modules\electron" (
  echo.
  echo   First run - installing the desktop shell...
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo  npm install failed.
    echo.
    pause
    exit /b 1
  )
)

echo.
echo   SHIBASS SOCIAL STUDIO
echo   %STUDIO%
echo.

call npm start
set "EC=%ERRORLEVEL%"
if not "%EC%"=="0" (
  echo.
  echo  The studio exited with %EC%.
  echo  Run  node cli.js doctor  to check FFmpeg, the encoder and your connections.
  echo.
  pause
)
exit /b %EC%
