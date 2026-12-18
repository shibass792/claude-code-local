#!/bin/bash
# Open the Claude Local desktop panel. Starts the local page if it is down
# and places a shortcut on this machine's Desktop.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PANEL_PORT:-8765}"
URL="http://127.0.0.1:${PORT}/"
LOG="${TMPDIR:-/tmp}/claude-local-panel.log"

python3 "$ROOT/desktop-panel/panel_server.py" --install-desktop

if ! curl -sf --max-time 1 "$URL" >/dev/null 2>&1; then
  nohup python3 "$ROOT/desktop-panel/panel_server.py" >>"$LOG" 2>&1 &
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    curl -sf --max-time 1 "$URL" >/dev/null 2>&1 && break
    sleep 0.3
  done
fi

if [ "$(uname -s)" = "Darwin" ]; then
  open "$URL"
elif command -v google-chrome >/dev/null 2>&1; then
  google-chrome --app="$URL" --window-size=1280,860 >/dev/null 2>&1 &
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 &
else
  echo "$URL"
fi
