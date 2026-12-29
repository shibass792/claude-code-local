#!/bin/bash
# Open the Claude Local desktop panel. Starts the page if it is down
# and places a shortcut on this machine's Desktop.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec python3 "$ROOT/desktop-panel/panel_server.py" --open
