@echo off
REM Double-click to install the desktop shortcut and open the panel.
set "ROOT=%~dp0.."
where py >nul 2>&1 && (
  py -3 "%ROOT%\desktop-panel\panel_server.py" --open
) || (
  python "%ROOT%\desktop-panel\panel_server.py" --open
)
if errorlevel 1 pause
