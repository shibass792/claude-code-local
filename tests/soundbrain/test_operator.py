"""The engine can be operated locally: doctor, panel, jobs, missing drives."""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

from conftest import write_cpr

from soundbrain import cli, learner, scanner, server
from soundbrain.config import Config
from soundbrain.db import Database


def test_missing_scan_root_is_reported(db: Database, cfg: Config, tmp_path: Path):
    missing = tmp_path / "unplugged-drive"
    stats = scanner.scan(db, cfg, roots=[str(cfg.roots[0]), str(missing)])
    assert str(missing) in stats.missing_roots
    assert stats.seen == 8


def test_unplugged_scan_root_does_not_mass_mark_library_missing(db: Database, cfg: Config, tmp_path: Path):
    """A configured root that is offline must not hide every file under it.

    Regression: mark_missing ran for every target, including roots the walk
    skipped. last_seen was never refreshed there, so the whole drive flipped to
    missing=1 and vanished from missing=0 queries.
    """
    drive = tmp_path / "ExternalSamples"
    drive.mkdir()
    from soundbrain.audio.io import write_wav
    import numpy as np

    write_wav(drive / "Kick.wav", np.zeros(4410, dtype=np.float32))
    scanner.scan(db, cfg, roots=[str(drive)])
    assert len(db.files(kind="audio")) == 1
    assert int(db.files(kind="audio")[0]["missing"] or 0) == 0

    gone = tmp_path / "ExternalSamples-renamed-away"
    drive.rename(gone)
    stats = scanner.scan(db, cfg, roots=[str(drive)])
    assert str(drive) in stats.missing_roots
    assert stats.missing == 0
    assert len(db.files(kind="audio")) == 1
    assert int(db.files(kind="audio")[0]["missing"] or 0) == 0


def test_cubase_backup_is_not_learned_as_a_second_project(tmp_path: Path, cfg: Config):
    folder = tmp_path / "Projects"
    folder.mkdir()
    project = write_cpr(folder / "Night.cpr", bpm=145.0)
    backup = folder / "Night.bak"
    backup.write_bytes(project.read_bytes())

    db = Database(tmp_path / "soundbrain.db")
    try:
        scanner.scan(db, cfg, roots=[str(folder)])
        names = {Path(str(row["path"])).name for row in db.files(kind="project")}
        assert names == {"Night.cpr", "Night.bak"}
        result = learner.ingest_projects(db, cfg)
        assert result["parsed"] == 1
        assert db.counts()["projects"] == 1
    finally:
        db.close()


def test_doctor_reports_the_next_step(tmp_path: Path, library: Path, capsys, monkeypatch):
    monkeypatch.setenv("SOUNDBRAIN_HOME", str(tmp_path / "home"))
    db_path = tmp_path / "home" / "soundbrain.db"
    assert cli.main(["--db", str(db_path), "init", "--roots", str(library)]) == 0
    capsys.readouterr()
    assert cli.main(["--db", str(db_path), "doctor", "--lang", "he"]) == 0
    output = capsys.readouterr().out
    assert "בדיקת מוכנות" in output
    assert "pipeline" in output


def test_panel_and_background_pipeline(tmp_path: Path, library: Path, projects_dir: Path):
    cfg = Config(roots=[str(library), str(projects_dir)], home=str(tmp_path / "home"))
    cfg.ensure_dirs()
    db = Database(cfg.db_path)
    httpd, _thread = server.serve_in_thread(db, cfg, port=0)
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    try:
        with urllib.request.urlopen(base + "/ui", timeout=10) as response:
            html = response.read().decode("utf-8")
            assert response.headers.get("X-Content-Type-Options") == "nosniff"
            assert "frame-ancestors 'none'" in (response.headers.get("Content-Security-Policy") or "")
        assert "SoundBrain" in html
        assert "escapeHtml" in html
        assert "סרוק, נתח ולמד" in html
        assert "התאמה" in html
        assert "הרגלים" in html
        assert "באס כמו Astrix" in html
        assert "סאונדים שנותחו" in html
        assert "סף ציון" in html
        assert "חסר בכיסוי" in html

        request = urllib.request.Request(
            base + "/jobs",
            data=json.dumps({"action": "pipeline"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            assert response.status == 202

        deadline = time.time() + 60
        state = {}
        while time.time() < deadline:
            with urllib.request.urlopen(base + "/jobs", timeout=10) as response:
                state = json.loads(response.read().decode("utf-8"))
            if state.get("status") in ("done", "error"):
                break
            time.sleep(0.2)
        assert state.get("status") == "done", state

        with urllib.request.urlopen(base + "/doctor?lang=he", timeout=10) as response:
            report = json.loads(response.read().decode("utf-8"))
        assert report["ok"] is True
        assert report["counts"]["audio"] == 8
        assert report["pending_audio"] == 0

        with urllib.request.urlopen(base + "/projects", timeout=10) as response:
            projects = json.loads(response.read().decode("utf-8"))
        assert projects["count"] >= 1
        with urllib.request.urlopen(base + "/lookup?q=" + urllib.parse.quote("Kick FullOn"), timeout=10) as response:
            found = json.loads(response.read().decode("utf-8"))
        assert found["role"] == "kick"
        with urllib.request.urlopen(base + "/files?role=kick", timeout=10) as response:
            files = json.loads(response.read().decode("utf-8"))
        assert files["count"] >= 1
        assert files["files"][0]["role"] == "kick"
        with urllib.request.urlopen(base + "/lookup?file_id=" + str(files["files"][0]["file_id"]), timeout=10) as response:
            by_id = json.loads(response.read().decode("utf-8"))
        assert by_id["file_id"] == files["files"][0]["file_id"]
        with urllib.request.urlopen(base + "/chain?instrument=Serum", timeout=10) as response:
            chain = json.loads(response.read().decode("utf-8"))
        assert "chain" in chain
        with urllib.request.urlopen(base + "/stats?lang=he", timeout=10) as response:
            stats = json.loads(response.read().decode("utf-8"))
        assert stats["lines"]

        like = urllib.request.Request(
            base + "/like",
            data=json.dumps({"file_id": found["file_id"]}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(like, timeout=10) as response:
            assert json.loads(response.read().decode("utf-8"))["ok"] is True
        again = urllib.request.Request(
            base + "/jobs",
            data=json.dumps({"action": "analyze"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(again, timeout=10) as response:
            assert response.status == 202
        deadline = time.time() + 30
        state = {}
        while time.time() < deadline:
            with urllib.request.urlopen(base + "/jobs", timeout=10) as response:
                state = json.loads(response.read().decode("utf-8"))
            if state.get("status") in ("done", "error"):
                break
            time.sleep(0.2)
        assert state.get("status") == "done", state
    finally:
        httpd.shutdown()
        httpd.server_close()
        db.close()
