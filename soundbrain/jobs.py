"""Background scan / analyse / learn jobs for the local panel.

The HTTP bridge stays responsive while a pipeline runs. The job opens its own
SQLite connection; WAL plus the busy timeout let the panel keep reading.
"""

from __future__ import annotations

import threading
import time
from typing import Any

from . import analyzer, brain, learner, scanner
from .config import Config
from .db import Database

ACTIONS = ("pipeline", "scan", "analyze", "projects", "learn")


class JobRunner:
    """One job at a time, started from the local panel or the CLI."""

    def __init__(self, db_path: str, cfg: Config):
        self.db_path = db_path
        self.cfg = cfg
        self._lock = threading.Lock()
        self._state: dict[str, Any] = {"status": "idle"}

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def start(self, action: str) -> dict[str, Any]:
        if action not in ACTIONS:
            raise ValueError(f"unknown action: {action}")
        with self._lock:
            if self._state.get("status") == "running":
                raise RuntimeError("a job is already running")
            self._state = {
                "status": "running",
                "action": action,
                "stage": "starting",
                "detail": "",
                "started_at": time.time(),
            }
        thread = threading.Thread(target=self._run, args=(action,), daemon=True, name="soundbrain-job")
        thread.start()
        return self.snapshot()

    def _set(self, **fields: Any) -> None:
        with self._lock:
            self._state.update(fields)

    def _run(self, action: str) -> None:
        db = Database(self.db_path)
        try:
            result: dict[str, Any] = {}
            if action in ("pipeline", "scan"):
                self._set(stage="scan", detail="indexing drives")
                stats = scanner.scan(db, self.cfg)
                result["scan"] = stats.as_dict()
            if action in ("pipeline", "analyze"):
                self._set(stage="analyze", detail="listening to audio")

                def progress(path: str, index: int, total: int) -> None:
                    self._set(detail=f"{index}/{total} {path}")

                result["analyze"] = analyzer.analyze_pending(db, self.cfg, progress=progress)
            if action in ("pipeline", "projects"):
                self._set(stage="projects", detail="reading projects")
                result["projects"] = learner.ingest_projects(db, self.cfg)
            if action in ("pipeline", "learn"):
                self._set(stage="learn", detail="updating Brain Mode")
                result["brain"] = brain.observe_all(db, self.cfg)
            self._set(status="done", stage="done", detail="", result=result, finished_at=time.time())
        except Exception as exc:  # noqa: BLE001 - the panel must see the failure
            self._set(status="error", stage="error", detail=f"{type(exc).__name__}: {exc}", finished_at=time.time())
        finally:
            db.close()
