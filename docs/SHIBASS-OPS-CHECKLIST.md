# ShiBass — צ'קליסט הפעלה (Ops Handoff)

מסמך סיום יום — מה צריך לרוץ כדי שהמערכת תעבוד, מה כבר בנוי על ענפים, ומה עדיין פתוח.

> עדכון אחרון: 18 בדצמבר 2026 (Asia/Jerusalem)

---

## סדר הפעלה (Windows, `H:\`)

המערכת חיה על המחשב המקומי. סוכני Cursor Cloud **לא** יכולים להפעיל שירותים על `H:\`.

### 1. H-Drive API

```powershell
cd H:\shibass-ai\claude-code-local
git fetch origin
git checkout cursor/hdrive-auto-start-2807
.\launchers\HDrive-Start.cmd
```

- אל תסגור את החלון.
- בדיקה: `http://127.0.0.1:18765`

### 2. Music Brain + פאנל Cubase Match

```powershell
git checkout cursor/music-match-panel-327a
cd music-brain
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[youtube]"
```

1. עדכן נתיבי סריקה ב־`config.yaml` (`H:\`, `D:\`, …).
2. הרץ:

```powershell
music-brain pipeline
music-brain serve
```

3. פתח: `http://127.0.0.1:8787/match`

### 3. Control Center (אם לא עולה)

הרץ בחזית כדי לראות traceback:

```powershell
$StackRoot = "H:\shibass-ai\SHIBASS_MUSIC_AI_STACK"
& "$StackRoot\runtime\venv\Scripts\python.exe" `
  "$StackRoot\bridge\stack_dashboard.py" --port 8790 `
  --music-brain http://127.0.0.1:8788 `
  --omniroute http://127.0.0.1:20128 `
  --localai http://127.0.0.1:8081/v1/models
```

### 4. סריקת זיכרון — תהליך אחד בלבד

אם רצים שני סורקים במקביל:

```powershell
Stop-ScheduledTask "ShiBass Persistent Music Memory"
```

השאר את תהליך ה־system-venv בלבד.

---

## פורטים — מצב בריא

| שירות | פורט | הערות |
|--------|------|--------|
| H-Drive | `18765` | חלון launcher פתוח |
| Music Brain / Match | `8787` או `8788` | לפי branch / config |
| Control Center | `8790` (גיבוי `8791`) | `stack_dashboard.py` |
| OmniRoute | `20128` | npm-global |
| LocalAI | `8081` | אופציונלי — צריך Docker |
| MLX proxy | `4000` | Mac = ייצור; Linux Cloud = בדיקות CPU בלבד |
| ONE AI router | `4010` | עובד גם ב־Linux Cloud |

**אזהרה:** אל תריץ גם `system_ready serve` וגם `music-brain serve` על אותו פורט.

---

## ענפים חשובים (עדיין בלי PR ממוזג)

| Branch | תוכן |
|--------|------|
| `cursor/hdrive-auto-start-2807` | `HDrive-Start.cmd`, auto-start, H-drive control |
| `cursor/music-match-panel-327a` | Music Brain מלא + `/match` ל־Cubase |
| `cursor/h-drive-remote-control-b17e` | H-Drive Remote (לפני auto-start) |
| `cursor/soundbrain-studio-engine-1c29` | SoundBrain engine |
| `cursor/setup-dev-environment-fa36` | `AGENTS.md` להערות Cloud Linux |

---

## מה עדיין פתוח

1. **מתלל וידאו** — `transcriber-studio.html` / Whisper: endpoints חסרים (`/api/transcribe/url` וכו'), 503 תכוף. דורש תיקון בסטאק Windows של ShiBass.
2. **Control Center** — אם נופל, צריך את ה־traceback מהרצה בחזית.
3. **קוד ShiBass** (`music-brain`, `stack_dashboard.py`, memory scanner) — חלק גדול חי על `H:\` ולא תמיד ב־`main`.

---

## Claude מקומי (MLX)

**ייצור / שימוש יומיומי:** רק על **Mac Apple Silicon**:

```bash
bash setup.sh
# או double-click ל־launchers/*.command
```

**Cursor Cloud (Linux):** אפשר לבדוק את `proxy/server.py` עם backend CPU קטן (`mlx[cpu]` + מודל `bf16` קטן) לפי `AGENTS.md` / `scripts/cloud-agent-install.sh`. לא מחליף Mac לשימוש אמיתי.

---

## צ'קליסט מהיר למחר

- [ ] `HDrive-Start.cmd` → `:18765`
- [ ] `music-brain pipeline` + `serve` → `/match`
- [ ] Control Center על `:8790` (או traceback בחזית)
- [ ] סורק זיכרון אחד בלבד
- [ ] (אופציונלי) LocalAI / Docker על `:8081`
- [ ] מתלל וידאו — תיקון נפרד
