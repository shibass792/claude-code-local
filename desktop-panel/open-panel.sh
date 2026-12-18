#!/bin/bash
# Open the Claude Local desktop panel. Starts the local page if it is down.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PANEL_PORT:-8765}"
URL="http://127.0.0.1:${PORT}/"
LOG="${TMPDIR:-/tmp}/claude-local-panel.log"

if ! curl -sf --max-time 1 "$URL" >/dev/null 2>&1; then
  nohup python3 "$ROOT/desktop-panel/panel_server.py" >>"$LOG" 2>&1 &
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    curl -sf --max-time 1 "$URL" >/dev/null 2>&1 && break
    sleep 0.3
  done
fi

DESKTOP="${XDG_DESKTOP_DIR:-$HOME/Desktop}"
mkdir -p "$DESKTOP" "$HOME/.local/share/applications"
DESKFILE="$DESKTOP/claude-local-panel.desktop"
cat >"$DESKFILE" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=פאנל Claude Local
Comment=סטטוס, מידע ותמונות של Claude Code Local
Exec=$ROOT/desktop-panel/open-panel.sh
Icon=$ROOT/smart-router/oneai_icon.png
Terminal=false
Categories=Utility;
StartupNotify=true
EOF
cp "$DESKFILE" "$HOME/.local/share/applications/claude-local-panel.desktop"
chmod +x "$DESKFILE" "$ROOT/desktop-panel/open-panel.sh"
if command -v gio >/dev/null 2>&1; then
  gio set "$DESKFILE" metadata::trusted true >/dev/null 2>&1 || true
fi

if command -v google-chrome >/dev/null 2>&1; then
  google-chrome --app="$URL" --window-size=1280,860 >/dev/null 2>&1 &
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 &
else
  echo "$URL"
fi
