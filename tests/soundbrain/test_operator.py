"""The engine can be operated locally: doctor, panel, jobs, missing drives."""

from __future__ import annotations

import json
import time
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
        assert "SoundBrain" in html
        assert "סרוק, נתח ולמד" in html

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
    finally:
        httpd.shutdown()
        httpd.server_close()
        db.close()
