#!/usr/bin/env python3
"""Drop-in audio stage for MIDI Forge / music_brain.

Forge looks for this file at the ShiBass root. It must run Demucs, never skip.
Delegates to tools/demucs_wav_hook.py with the same argv.
"""
from __future__ import annotations

import runpy
import sys
from pathlib import Path

HOOK = Path(__file__).resolve().parent / "tools" / "demucs_wav_hook.py"

if not HOOK.is_file():
    print(f"Demucs hook missing: {HOOK}", file=sys.stderr)
    print("Run: scripts\\wire-demucs-for-midi-forge.ps1", file=sys.stderr)
    raise SystemExit(1)

runpy.run_path(str(HOOK), run_name="__main__")
