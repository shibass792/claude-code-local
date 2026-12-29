"""Readiness check so the engine can be operated without an assistant.

``soundbrain doctor`` answers: is Python ready, which decoders exist, which
scan roots are actually mounted, and how far the local database has got.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from .audio import io as audio_io
from .config import Config
from .db import Database


def diagnose(cfg: Config, db: Database | None = None) -> dict[str, Any]:
    """Return a machine-readable readiness report."""
    decoders = audio_io.decoders_available()
    roots = []
    for root in cfg.roots:
        path = Path(root)
        roots.append({"path": root, "exists": path.exists()})

    counts: dict[str, int] = {}
    pending_audio = 0
    analyzed = 0
    if db is not None:
        counts = db.counts()
        pending_audio = len(db.pending_analysis("audio"))
        analyzed = int(counts.get("analyses") or 0)

    problems: list[str] = []
    if sys.version_info < (3, 10):
        problems.append("Python 3.10 or newer is required")
    try:
        import numpy  # noqa: F401
    except ImportError:
        problems.append("numpy is missing — run: pip install -r requirements-soundbrain.txt")
    if not any(item["exists"] for item in roots):
        problems.append("none of the configured scan roots exist on this machine")
    if not decoders["soundfile"] and not decoders["ffmpeg"]:
        problems.append("only plain WAV can be decoded until soundfile or ffmpeg is installed")

    ready = not any(
        item.startswith("Python") or item.startswith("numpy") or item.startswith("none of")
        for item in problems
    )
    return {
        "ok": ready,
        "python": sys.version.split()[0],
        "decoders": decoders,
        "roots": roots,
        "database": str(cfg.db_path),
        "counts": counts,
        "analyzed": analyzed,
        "pending_audio": pending_audio,
        "problems": problems,
        "next": _next_step(counts, pending_audio, roots),
    }


def _next_step(counts: dict[str, int], pending_audio: int, roots: list[dict[str, Any]]) -> str:
    if not any(item["exists"] for item in roots):
        return "connect the studio drives, then run: python -m soundbrain init"
    if not counts.get("audio") and not counts.get("project"):
        return "python -m soundbrain pipeline"
    if pending_audio:
        return "python -m soundbrain analyze"
    if counts.get("project") and not counts.get("projects"):
        return "python -m soundbrain projects"
    return "open the local panel at /ui"


def _next_step_he(step: str) -> str:
    return {
        "connect the studio drives, then run: python -m soundbrain init": "חבר את כונני האולפן, ואז הרץ python -m soundbrain init",
        "python -m soundbrain pipeline": "הרץ סריקה, ניתוח ולמידה מהפאנל, או python -m soundbrain pipeline",
        "python -m soundbrain analyze": "יש קבצים שממתינים לניתוח. לחץ ניתוח אודיו בפאנל",
        "python -m soundbrain projects": "יש פרויקטים שעדיין לא נקראו. לחץ קריאת פרויקטים בפאנל",
        "open the local panel at /ui": "הפאנל כבר פתוח. אפשר לסרוק, לחפש ולבדוק התאמות",
    }.get(step, step)


def lines(report: dict[str, Any], lang: str = "en") -> list[str]:
    """Human-readable doctor output."""
    if lang == "he":
        out = [
            "SoundBrain — בדיקת מוכנות",
            f"  Python {report['python']}",
            "  מפענחים: " + ", ".join(f"{name}={'כן' if ok else 'לא'}" for name, ok in report["decoders"].items()),
            f"  מסד נתונים: {report['database']}",
        ]
        for root in report["roots"]:
            mark = "מחובר" if root["exists"] else "לא נמצא"
            out.append(f"  {root['path']}  [{mark}]")
        counts = report["counts"]
        if counts:
            out.append(
                "  במאגר: "
                + ", ".join(f"{key}={value}" for key, value in sorted(counts.items()))
            )
            out.append(f"  ממתינים לניתוח: {report['pending_audio']}")
        if report["problems"]:
            out.append("  בעיות:")
            out.extend(f"    - {item}" for item in report["problems"])
        else:
            out.append("  הכל מוכן להרצה מקומית")
        out.append(f"  הצעד הבא: {_next_step_he(str(report['next']))}")
        return out

    out = [
        "SoundBrain readiness",
        f"  Python {report['python']}",
        "  decoders: " + ", ".join(f"{name}={'yes' if ok else 'no'}" for name, ok in report["decoders"].items()),
        f"  database: {report['database']}",
    ]
    for root in report["roots"]:
        mark = "ok" if root["exists"] else "missing"
        out.append(f"  {root['path']}  [{mark}]")
    counts = report["counts"]
    if counts:
        out.append("  indexed: " + ", ".join(f"{key}={value}" for key, value in sorted(counts.items())))
        out.append(f"  waiting for analysis: {report['pending_audio']}")
    if report["problems"]:
        out.append("  problems:")
        out.extend(f"    - {item}" for item in report["problems"])
    else:
        out.append("  ready to run locally")
    out.append(f"  next: {report['next']}")
    return out
