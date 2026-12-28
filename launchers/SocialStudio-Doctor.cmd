@echo off
setlocal EnableExtensions
chcp 65001 >nul
REM Checks FFmpeg, the video encoder, the local model and the platform connections.

title ShiBass Social Studio - Doctor
color 0E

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
echo.
pause
exit /b 1

:found
cd /d "%STUDIO%"

echo.
echo   SOCIAL STUDIO - environment check
echo.
node cli.js doctor
echo.
echo   Nothing above needs to be green except the render engine.
echo   Missing Ollama, yt-dlp or cloudflared each degrade on their own.
echo.
pause
exit /b 0
