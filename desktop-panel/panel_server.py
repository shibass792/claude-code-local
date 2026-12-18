#!/usr/bin/env python3
"""Desktop panel for claude-code-local.

Stdlib-only local page: live service status, model lineup, routing
decisions, and the images already referenced by the project.
"""

from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ICON = ROOT / "smart-router" / "oneai_icon.png"
ROUTER = ROOT / "smart-router" / "router.py"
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
function card(label, value, state){
  const cls = state === true ? 'on' : state === false ? 'off' : '';
  return `<div class="card"><div class="k">${esc(label)} <span class="dot ${cls}"></span></div><div class="v">${esc(value)}</div></div>`;
}
function paint(data){
  const s = data.services;
  document.getElementById('status').innerHTML = [
    card('ראוטר 4010', s.router.up ? 'פעיל' : 'כבוי', s.router.up),
    card('MLX 4000', s.proxy.up ? 'פעיל' : 'כבוי', s.proxy.up),
    card('Python', data.python, null),
    card('mlx', data.mlx.installed ? data.mlx.version : 'לא מותקן', data.mlx.installed),
  ].join('');
  document.getElementById('routes').textContent = data.routes || 'אין פלט';
  document.getElementById('machine').textContent =
    data.machine + '\n' + data.platform + '\n' + (data.mlx.detail || '');
}
async function load(){
  const r = await fetch('/api/status');
  paint(await r.json());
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


def _http_ok(url: str, timeout: float = 1.5) -> tuple[bool, str]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            body = resp.read(400).decode("utf-8", "replace")
            return True, body
    except Exception as exc:
        return False, str(exc)


def _mlx_status() -> dict:
    py = Path.home() / ".local" / "mlx-server" / "bin" / "python"
    if not py.is_file():
        return {"installed": False, "version": "אין venv", "detail": str(py)}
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
    router_up, router_body = _http_ok("http://127.0.0.1:4010/health")
    proxy_up, proxy_body = _http_ok("http://127.0.0.1:4000/health")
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
<text x="320" y="196" text-anchor="middle" fill="#8eada8" font-family="sans-serif" font-size="16">thumbnail unavailable from this network</text>
<text x="320" y="230" text-anchor="middle" fill="#8eada8" font-family="sans-serif" font-size="14">youtube.com/watch?v={video_id}</text>
</svg>"""
    return svg.encode("utf-8")


def youtube_thumb(video_id: str) -> tuple[bytes, str] | None:
    if video_id not in {item[0] for item in DEMOS}:
        return None
    with _thumb_lock:
        cached = _thumb_cache.get(video_id)
    if cached:
        return cached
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
                    payload = (data, "image/jpeg")
                    with _thumb_lock:
                        _thumb_cache[video_id] = payload
                    return payload
            except (urllib.error.URLError, TimeoutError, OSError):
                continue
    payload = (_placeholder(video_id), "image/svg+xml")
    with _thumb_lock:
        _thumb_cache[video_id] = payload
    return payload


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


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"desktop panel http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == "__main__":
    main()
