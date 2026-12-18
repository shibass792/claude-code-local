@echo off
title ShiBass Server Portal
cd /d "%~dp0"
set PORTAL=http://127.0.0.1:8787/
echo Opening %PORTAL%
start "" "%PORTAL%"
echo If the page does not load, run START-SERVER.cmd first.
timeout /t 4 >nul
