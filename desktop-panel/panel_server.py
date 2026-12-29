#!/usr/bin/env python3
"""Desktop panel for claude-code-local.

Stdlib-only local page: live service status, model lineup, routing
decisions, and the images already referenced by the project.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ICON = ROOT / "smart-router" / "oneai_icon.png"
ROUTER = ROOT / "smart-router" / "router.py"
THUMBS = Path(__file__).resolve().parent / "thumbs"
HOST = "127.0.0.1"
PORT = int(os.environ.get("PANEL_PORT", "8765"))

DEMOS = [
    ("V_J1LpNGwmY", "AirGap AI", "הדגמת NDA עם Wi-Fi כבוי"),
    ("03KVQmEx13Q", "The Rematch", "ארבעה מנועי AI, שלושה מקומיים, אותו מק"),
    ("2KeTDDodE0A", "Hexagon Shootout", "שלושה מודלים, מחשב אחד, אותו פרומפט"),
    ("4ETqEjjopUk", "NarrateClaude", "מצב קולי hands-free על המכשיר"),
    ("PLbV4QtFmFY", "Mac mini at home", "ה-Mac mini בבית הוא ה-AI"),
    ("7l8-s8xkpms", "DeepSeek מול Claude", "DeepSeek V4 Flash מול Claude בענן מול Gemma"),
]

PAGE = r"""<!DOCTYPE html>
<html lang="he" dir="rtl" class="notranslate" translate="no">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="google" content="notranslate">
<title>Claude Local · פאנל שולחן העבודה</title>
<style>
  :root {
    --bg: #071416;
    --panel: #0e2226;
    --ink: #e7f4f2;
    --muted: #8eada8;
    --line: #1c3a3f;
    --accent: #3ddecb;
    --ok: #7ddea2;
    --bad: #e07a72;
    --warn: #e2c36b;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 15px/1.45 "Segoe UI", "Noto Sans Hebrew", sans-serif;
  }
  header {
    display: flex;
    gap: 16px;
    align-items: center;
    padding: 18px 22px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  header img { width: 64px; height: 64px; border-radius: 14px; }
  h1 { margin: 0; font-size: 22px; font-weight: 650; }
  header p { margin: 2px 0 0; color: var(--muted); }
  .grow { flex: 1; }
  button {
    background: transparent;
    color: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 8px;
    padding: 8px 14px;
    cursor: pointer;
    font: inherit;
  }
  button:hover { background: #12352f; }
  main { padding: 18px 22px 32px; display: grid; gap: 16px; }
  .status { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
  .card, .block {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px;
  }
  .k { color: var(--muted); font-size: 12px; }
  .v { font-size: 18px; margin-top: 4px; }
  .why { color: var(--muted); font-size: 12px; margin-top: 6px; word-break: break-word; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-left: 6px; background: var(--warn); }
  .dot.on { background: var(--ok); }
  .dot.off { background: var(--bad); }
  .split { display: grid; grid-template-columns: 1.3fr 0.7fr; gap: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: right; padding: 7px 6px; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 500; }
  h2 { margin: 0 0 10px; font-size: 16px; }
  .gallery { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  figure { margin: 0; }
  figure img { width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 8px; background: #12352f; display: block; }
  figcaption { margin-top: 6px; }
  figcaption strong { display: block; }
  figcaption span { color: var(--muted); font-size: 12px; }
  a { color: var(--accent); text-decoration: none; }
  pre {
    margin: 0;
    white-space: pre-wrap;
    font: 12px/1.5 ui-monospace, monospace;
    color: #c9ebe6;
  }
  .note { color: var(--muted); font-size: 13px; }
  @media (max-width: 980px) {
    .status, .split, .gallery { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<header>
  <img src="/media/oneai.png" alt="ONE AI">
  <div>
    <h1>פאנל שולחן העבודה</h1>
    <p>Claude Code Local — סטטוס, דגמים, ניתוב ותמונות במקום אחד</p>
  </div>
  <div class="grow"></div>
  <div id="clock" class="k"></div>
  <div id="checked" class="k"></div>
  <button type="button" id="refresh">רענון</button>
</header>
<main>
  <section class="status" id="status"></section>
  <section class="split">
    <div class="block">
      <h2>הליין-אפ</h2>
      <table>
        <thead>
          <tr><th>דגם</th><th>מהירות</th><th>זיכרון</th><th>הקשר</th><th>הכי מתאים ל</th></tr>
        </thead>
        <tbody>
          <tr><td>Gemma 4 31B</td><td>~15 tok/s</td><td>~18 GB</td><td>128K</td><td>קוד יומיומי</td></tr>
          <tr><td>Qwen 3.5 122B</td><td>65 tok/s</td><td>~75 GB</td><td>256K</td><td>תפוקה מקסימלית</td></tr>
          <tr><td>DeepSeek V4 Flash</td><td>~32 tok/s</td><td>~81 GB</td><td>1M</td><td>הקשר ארוך</td></tr>
          <tr><td>Llama 3.3 70B</td><td>~7 tok/s</td><td>~70 GB</td><td>128K</td><td>חשיבה קשה</td></tr>
          <tr><td>Hermes 4 14B</td><td>—</td><td>~8 GB דיסק</td><td>40K</td><td>מק של 16 GB</td></tr>
        </tbody>
      </table>
      <p class="note">מספרים מתוך README של הפרויקט. Qwen נמדד על M5 Max 128GB. Gemma ו-Llama הם קירוב מהשטח.</p>
    </div>
    <div class="block">
      <h2>החלטות ניתוב (ONE AI)</h2>
      <pre id="routes">טוען…</pre>
      <p class="note">מקור: python3 smart-router/router.py --selftest</p>
    </div>
  </section>
  <section class="block">
    <h2>תמונות וסרטוני הדגמה</h2>
    <div class="gallery" id="gallery"></div>
  </section>
  <section class="split">
    <div class="block">
      <h2>מצבים ופורטים</h2>
      <table>
        <thead><tr><th>שירות</th><th>פורט</th><th>מה זה</th></tr></thead>
        <tbody>
          <tr><td>MLX proxy</td><td>4000</td><td>שרת Anthropic מקומי</td></tr>
          <tr><td>Gemma warm</td><td>4001</td><td>בריכה חמה</td></tr>
          <tr><td>GLM</td><td>4003</td><td>חשיבה קשה</td></tr>
          <tr><td>ONE AI router</td><td>4010</td><td>נתב אחד לכל הדגמים</td></tr>
          <tr><td>DeepSeek ds4</td><td>8000</td><td>הקשר של מיליון טוקנים</td></tr>
          <tr><td>הפאנל הזה</td><td>8765</td><td>שולחן העבודה</td></tr>
        </tbody>
      </table>
    </div>
    <div class="block">
      <h2>המכונה הזו</h2>
      <pre id="machine">טוען…</pre>
      <p class="note">הסקה מלאה של MLX על Metal רצה רק על Apple Silicon. כאן אפשר לראות סטטוס, ניתוב ותמונות. התאמת Cubase/Ableton לא נמצאת בריפו הזה.</p>
    </div>
  </section>
</main>
<script>
const DEMOS = %%DEMOS%%;
function esc(s){ return String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function card(label, value, state, why){
  const cls = state === true ? 'on' : state === false ? 'off' : '';
  const detail = why ? `<div class="why">${esc(why)}</div>` : '';
  return `<div class="card"><div class="k">${esc(label)} <span class="dot ${cls}"></span></div><div class="v">${esc(value)}</div>${detail}</div>`;
}
function checkedLabel(iso){
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso || '';
  return when.toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }) + ' · נבדק';
}
function paint(data){
  const s = data.services;
  document.getElementById('status').innerHTML = [
    card('ראוטר 4010', s.router.up ? 'פעיל' : 'כבוי', s.router.up, s.router.body),
    card('MLX 4000', s.proxy.up ? 'פעיל' : 'כבוי', s.proxy.up, s.proxy.body),
    card('Python', data.python, null, data.platform),
    card('mlx', data.mlx.installed ? data.mlx.version : 'לא מותקן', data.mlx.installed, data.mlx.detail),
  ].join('');
  document.getElementById('checked').textContent = checkedLabel(data.checked_at);
  document.getElementById('routes').textContent = data.routes || 'אין פלט';
  document.getElementById('machine').textContent =
    data.machine + '\n' + data.platform + '\n' + (data.mlx.detail || '');
}
async function load(){
  try {
    const r = await fetch('/api/status');
    if (!r.ok) throw new Error(String(r.status));
    paint(await r.json());
  } catch (err) {
    document.getElementById('routes').textContent = 'הסטטוס לא נטען: ' + err;
  }
}
document.getElementById('gallery').innerHTML = DEMOS.map(d => `
  <figure>
    <a href="https://www.youtube.com/watch?v=${esc(d.id)}" target="_blank" rel="noopener">
      <img src="/media/yt/${esc(d.id)}.jpg" alt="${esc(d.title)}">
    </a>
    <figcaption><strong>${esc(d.title)}</strong><span>${esc(d.blurb)}</span></figcaption>
  </figure>`).join('');
function tick(){
  document.getElementById('clock').textContent = new Date().toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }) + ' · ירושלים';
}
document.getElementById('refresh').onclick = load;
tick(); setInterval(tick, 1000); load();
</script>
</body>
</html>
"""


def _short_reason(text: str) -> str:
    message = text.strip()
    if message.startswith("<urlopen error ") and message.endswith(">"):
        message = message[len("<urlopen error ") : -1]
    if message.startswith("[Errno 111] "):
        message = message[len("[Errno 111] ") :]
    return message


def _http_ok(url: str, timeout: float = 1.5) -> tuple[bool, str]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            body = resp.read(400).decode("utf-8", "replace").strip()
            return True, body
    except Exception as exc:
        return False, _short_reason(str(exc))


def _port_taken(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex((HOST, port)) == 0


def _service_status(port: int, expect: str) -> tuple[bool, str]:
    up, body = _http_ok(f"http://{HOST}:{port}/health")
    if up and expect in body:
        return True, body
    if _port_taken(port):
        return False, f"פורט {port} תפוס, והשירות הצפוי לא עונה"
    return False, body


def _mlx_python() -> Path | None:
    bindir = Path.home() / ".local" / "mlx-server" / "bin"
    for name in ("python3", "python"):
        candidate = bindir / name
        if candidate.is_file():
            return candidate
    return None


def _mlx_status() -> dict:
    py = _mlx_python()
    if py is None:
        missing = Path.home() / ".local" / "mlx-server" / "bin" / "python3"
        return {"installed": False, "version": "אין venv", "detail": str(missing)}
    try:
        out = subprocess.check_output(
            [str(py), "-c", "import mlx.core as m; print(m.__version__)"],
            text=True,
            timeout=20,
            stderr=subprocess.STDOUT,
        ).strip()
        return {"installed": True, "version": out, "detail": f"venv {py}"}
    except Exception as exc:
        return {"installed": False, "version": "שגיאת ייבוא", "detail": str(exc)}


def _routes() -> str:
    try:
        out = subprocess.check_output(
            [sys.executable, str(ROUTER), "--selftest"],
            text=True,
            timeout=20,
            stderr=subprocess.STDOUT,
            cwd=str(ROOT),
        )
        return out.strip()
    except Exception as exc:
        return f"selftest נכשל: {exc}"


def status_payload() -> dict:
    router_up, router_body = _service_status(4010, "one-ai")
    proxy_up, proxy_body = _service_status(4000, "ok")
    return {
        "python": platform.python_version(),
        "machine": platform.machine(),
        "platform": platform.platform(),
        "mlx": _mlx_status(),
        "routes": _routes(),
        "services": {
            "router": {"up": router_up, "body": router_body},
            "proxy": {"up": proxy_up, "body": proxy_body},
        },
        "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


_thumb_cache: dict[str, bytes] = {}
_thumb_lock = threading.Lock()


_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36"


def _demo_title(video_id: str) -> str:
    for item_id, title, _blurb in DEMOS:
        if item_id == video_id:
            return title
    return video_id


def _placeholder(video_id: str) -> bytes:
    title = _demo_title(video_id).replace("&", "&amp;").replace("<", "&lt;")
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
<rect width="640" height="360" fill="#0e2226"/>
<rect x="8" y="8" width="624" height="344" rx="12" fill="none" stroke="#1c3a3f" stroke-width="2"/>
<text x="320" y="150" text-anchor="middle" fill="#3ddecb" font-family="sans-serif" font-size="28">{title}</text>
<text x="320" y="196" text-anchor="middle" fill="#8eada8" font-family="sans-serif" font-size="16">התמונה לא זמינה מהרשת הזו</text>
<text x="320" y="230" text-anchor="middle" fill="#8eada8" font-family="sans-serif" font-size="14">youtube.com/watch?v={video_id}</text>
</svg>"""
    return svg.encode("utf-8")


def _disk_thumb(video_id: str) -> bytes | None:
    path = THUMBS / f"{video_id}.jpg"
    if not path.is_file():
        return None
    data = path.read_bytes()
    if len(data) > 1000 and data[:2] == b"\xff\xd8":
        return data
    return None


def youtube_thumb(video_id: str) -> tuple[bytes, str] | None:
    if video_id not in {item[0] for item in DEMOS}:
        return None
    with _thumb_lock:
        cached = _thumb_cache.get(video_id)
    if cached:
        return cached
    stored = _disk_thumb(video_id)
    if stored:
        payload = (stored, "image/jpeg")
        with _thumb_lock:
            _thumb_cache[video_id] = payload
        return payload
    hosts = (
        "https://i.ytimg.com/vi/{vid}/{quality}",
        "https://img.youtube.com/vi/{vid}/{quality}",
    )
    for quality in ("maxresdefault.jpg", "hqdefault.jpg"):
        for template in hosts:
            url = template.format(vid=video_id, quality=quality)
            request = urllib.request.Request(url, headers={"User-Agent": _UA})
            try:
                with urllib.request.urlopen(request, timeout=8) as resp:
                    data = resp.read()
                if len(data) > 1000 and data[:2] == b"\xff\xd8":
                    THUMBS.mkdir(parents=True, exist_ok=True)
                    (THUMBS / f"{video_id}.jpg").write_bytes(data)
                    payload = (data, "image/jpeg")
                    with _thumb_lock:
                        _thumb_cache[video_id] = payload
                    return payload
            except (urllib.error.URLError, TimeoutError, OSError):
                continue
    return (_placeholder(video_id), "image/svg+xml")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        return

    def _send(self, code: int, body: bytes, content_type: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html"):
            demos = json.dumps(
                [{"id": i, "title": t, "blurb": b} for i, t, b in DEMOS],
                ensure_ascii=False,
            )
            html = PAGE.replace("%%DEMOS%%", demos).encode("utf-8")
            self._send(200, html, "text/html; charset=utf-8")
            return
        if path == "/api/status":
            self._send(200, json.dumps(status_payload(), ensure_ascii=False).encode(), "application/json; charset=utf-8")
            return
        if path == "/media/oneai.png" and ICON.is_file():
            self._send(200, ICON.read_bytes(), "image/png")
            return
        if path.startswith("/media/yt/") and path.endswith(".jpg"):
            video_id = path[len("/media/yt/") : -4]
            thumb = youtube_thumb(video_id)
            if thumb:
                data, content_type = thumb
                self._send(200, data, content_type)
                return
        self._send(404, b"not found", "text/plain; charset=utf-8")


def _desktop_dir() -> Path:
    home = Path.home()
    if sys.platform == "win32":
        for candidate in (
            home / "Desktop",
            home / "OneDrive" / "Desktop",
            home / "OneDrive - Personal" / "Desktop",
        ):
            if candidate.is_dir():
                return candidate
        return home / "Desktop"
    if sys.platform == "darwin":
        return home / "Desktop"
    xdg = os.environ.get("XDG_DESKTOP_DIR", "").strip()
    if xdg and xdg != str(home):
        return Path(xdg)
    return home / "Desktop"


def _mac_launcher(root: str) -> str:
    script = str(Path(root) / "desktop-panel" / "panel_server.py")
    return f"""#!/bin/bash
# פאנל Claude Local — שולחן העבודה
if ! python3 {json.dumps(script)} --open; then
  echo "הפאנל לא נפתח. הפרטים ב-/tmp/claude-local-panel.log"
  read -r _
  exit 1
fi
"""


def _win_launcher(root: str) -> str:
    script = str(Path(root) / "desktop-panel" / "panel_server.py")
    py = sys.executable
    return f"""@echo off
"{py}" "{script}" --open
if errorlevel 1 pause
"""


def _linux_desktop(root: str) -> str:
    icon = str(ICON)
    opener = str(Path(root) / "desktop-panel" / "open-panel.sh")
    return f"""[Desktop Entry]
Version=1.0
Type=Application
Name=פאנל Claude Local
Comment=סטטוס, מידע ותמונות של Claude Code Local
Exec="{opener}"
Icon={icon}
Terminal=false
Categories=Utility;
StartupNotify=true
"""


def install_desktop_shortcut() -> Path:
    """Put the panel icon on this machine's real Desktop folder."""
    desktop = _desktop_dir()
    desktop.mkdir(parents=True, exist_ok=True)
    root = str(ROOT)
    if sys.platform == "darwin":
        path = desktop / "פאנל Claude Local.command"
        path.write_text(_mac_launcher(root), encoding="utf-8")
        path.chmod(0o755)
        return path
    if sys.platform == "win32":
        path = desktop / "פאנל Claude Local.bat"
        path.write_text(_win_launcher(root), encoding="utf-8")
        return path
    path = desktop / "claude-local-panel.desktop"
    path.write_text(_linux_desktop(root), encoding="utf-8")
    path.chmod(0o755)
    apps = Path.home() / ".local" / "share" / "applications"
    apps.mkdir(parents=True, exist_ok=True)
    (apps / "claude-local-panel.desktop").write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    if shutil.which("gio"):
        subprocess.run(
            ["gio", "set", str(path), "metadata::trusted", "true"],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    return path


def panel_url() -> str:
    return f"http://{HOST}:{PORT}/"


def panel_responds() -> bool:
    try:
        with urllib.request.urlopen(panel_url(), timeout=1) as resp:
            return resp.status == 200
    except Exception:
        return False


def open_browser(url: str) -> None:
    if sys.platform == "darwin":
        subprocess.Popen(["open", url])
        return
    if sys.platform == "win32":
        webbrowser.open(url)
        return
    chrome = shutil.which("google-chrome") or shutil.which("google-chrome-stable")
    if chrome:
        subprocess.Popen(
            [chrome, f"--app={url}", "--window-size=1280,860"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return
    webbrowser.open(url)


def _log_path(name: str) -> Path:
    folder = Path(tempfile.gettempdir())
    folder.mkdir(parents=True, exist_ok=True)
    return folder / name


def _spawn_detached(args: list[str], log) -> None:
    kwargs: dict = {"stdout": log, "stderr": subprocess.STDOUT}
    if sys.platform == "win32":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
        kwargs["close_fds"] = True
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen(args, **kwargs)


def ensure_panel_server() -> None:
    if panel_responds():
        return
    log_path = _log_path("claude-local-panel.log")
    with log_path.open("a", encoding="utf-8") as log:
        _spawn_detached([sys.executable, str(Path(__file__).resolve())], log)
    for _ in range(40):
        if panel_responds():
            return
        time.sleep(0.25)
    raise SystemExit(f"הפאנל לא עלה. הפרטים ב-{log_path}")


def router_responds() -> bool:
    up, _body = _service_status(4010, "one-ai")
    return up


def ensure_router() -> None:
    if router_responds() or not ROUTER.is_file():
        return
    if _port_taken(4010):
        return
    log_path = _log_path("claude-local-router.log")
    with log_path.open("a", encoding="utf-8") as log:
        _spawn_detached([sys.executable, str(ROUTER)], log)
    for _ in range(40):
        if router_responds():
            return
        time.sleep(0.25)


def launch_panel() -> None:
    install_desktop_shortcut()
    ensure_router()
    ensure_panel_server()
    open_browser(panel_url())


def check_panel_files() -> None:
    if not ICON.is_file():
        raise SystemExit(f"missing icon: {ICON}")
    if not ROUTER.is_file():
        raise SystemExit(f"missing router: {ROUTER}")
    for video_id, _title, _blurb in DEMOS:
        stored = _disk_thumb(video_id)
        if video_id in {"V_J1LpNGwmY", "4ETqEjjopUk", "PLbV4QtFmFY"} and stored is None:
            raise SystemExit(f"missing thumbnail: {video_id}")
    mac = _mac_launcher(str(ROOT))
    win = _win_launcher(str(ROOT))
    if "--open" not in mac or "--open" not in win:
        raise SystemExit("desktop launchers do not call --open")
    print("panel files ok", flush=True)


def main() -> None:
    if "--install-desktop" in sys.argv:
        print(install_desktop_shortcut(), flush=True)
        return
    if "--open" in sys.argv:
        launch_panel()
        return
    if "--check" in sys.argv:
        check_panel_files()
        return
    install_desktop_shortcut()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"desktop panel http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == "__main__":
    main()
