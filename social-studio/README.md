# ShiBass Social Studio

Standalone **desktop** app (Electron) for organic growth on Instagram, TikTok, and Facebook — local-first, zero ad spend, human approval before every post.

## What it does

1. **Desk command panel** — home dashboard with live stats, **full connection health board** (what works / what’s broken / what’s inside / panel vs server / how to fix), artist covers, radar posters, pending queue, history, and templates — without waiting on network replies.
2. **Local repair** — one-click `תקן הכל המקומי` recreates config/output scaffolding; Meta/TikTok tokens stay manual in `config/connections.json`.
3. **Artist & Trend Radar** — watches a local artist list, scores posts by outlier views (`views / artist avg`), and surfaces winning hooks/styles with cover + poster images.
4. **Idea Remix** — turns a viral structure into a ShiBass draft campaign (template + captions).
5. **Approval Gateway** — embedded 9:16 preview (or local poster when no media file), caption edit, platform toggles. Publish stays locked until the clip is watched once. **Approval never moves to the server.**
6. **Publisher (dry-run)** — records publish intent + mock public media URL locally.
7. **Optional publish-only server** — `publish-server/` accepts already-approved campaigns (`POST /v1/publish`). Enable via `connections.json → publishServer`.

## Quick start (Windows)

```bat
launchers\ShiBass-Social-Studio.cmd
```

Or:

```bat
cd social-studio
npm install
npm start
```

## Tests

```bat
cd social-studio
npm test
npm run lint:syntax
npm run radar:scan
```

### Server portal (HTML + CMD/PS1)

```bat
cd social-studio
START-SERVER.cmd
```

Open http://127.0.0.1:8787/ for the portal, `/downloads/` for scripts, `/studio/` for read-only UI.

### Local SQL (stays here until you buy hosting)

```bat
INIT-LOCAL-SQL.cmd
```

Creates `data/shibass-local.sqlite` from `sql/schema.sql`. The live DB is **not** uploaded to the server.

### Google Drive Desktop (optional, no paid DB yet)

In `config/connections.json`:

```json
"driveSync": {
  "enabled": true,
  "folderPath": "C:\\\\Users\\\\YOU\\\\Google Drive\\\\ShiBass-Local"
}
```

Then `SYNC-DRIVE.cmd` or the **סנכרן Drive** button in the Connections tab.

## Layout

```
social-studio/
├── main.js                 # Electron main process + IPC
├── preload.js              # contextBridge API
├── modules/
│   ├── radar.js            # outlier scoring + watchlist
│   ├── visuals.js          # local cover/poster asset mapping
│   ├── architecture-map.js # panel vs server + contents per component
│   ├── system-health.js    # full connection/status map + local repair
│   ├── publish-client.js   # desktop → publish-server forwarder
│   ├── dashboard.js        # desk panel aggregate payload
│   ├── approval-publisher.js
│   └── campaign-factory.js
├── publish-server/         # minimal publish-only HTTP service
├── config/                 # connections.example.json (tokens stay local)
├── ui/                     # desktop chrome (not a browser workflow)
│   └── assets/             # SVG covers + 9:16 posters
├── data/                   # watchlist + viral feed (local JSON)
└── output/                 # pending queue, publish results (gitignored runtime)
```

## Human-in-the-loop rules

- Status machine: `PENDING_APPROVAL` → `PUBLISHED` | `REJECTED`
- `publishCampaign` throws if `watchedOnce` is false
- Real network tokens are **not** required for dry-run; connection panel shows setup status
- Publish server refuses payloads without `approvedAt` from the desktop panel

## Next wiring (not in this PR)

- Live Meta Graph / TikTok calls inside `publish-server` when `dryRun=false`
- Cloudflare Tunnel / ngrok or object storage for public media URL
- Meta + TikTok OAuth token refresh (`config/tokens.enc`)
- FFmpeg / NVENC render templates (spectrum, PIP, kinetic captions)
- Optional Telegram approval mirror

## Brand note

UI tokens match ShiBass Music Brain (cyan on deep navy, Orbitron / Rajdhani) — not a generic purple dashboard.
