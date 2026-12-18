#!/bin/bash
# Double-click in the repo, or from the Desktop after setup.
# On a Mac this also writes ~/Desktop/פאנל Claude Local.command.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec "$ROOT/desktop-panel/open-panel.sh"
