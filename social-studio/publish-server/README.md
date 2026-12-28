# ShiBass Local Server (portal + publish)

Node HTTP service that serves **HTML / CMD / PS1** and accepts publish only after desktop approval. With `dryRun:false` it publishes live to Meta/TikTok.

## What runs here

| Path | Purpose |
|------|---------|
| `GET /` | Hebrew HTML portal |
| `GET /studio/` | Studio UI (browser read-only) |
| `GET /downloads/*` | CMD + PS1 launchers |
| `GET /sql/schema.sql` | Schema copy only |
| `GET /media/:token/:file` | Staged video for Meta/TikTok fetch |
| `GET /v1/health` | Health JSON (`liveReady` when configured) |
| `POST /v1/publish` | Approved campaigns only |

**Live SQLite is never served over HTTP** — it stays under `data/shibass-local.sqlite` (or Google Drive Desktop sync).

## Live publish setup

1. Copy `config.example.json` → `config.json`
2. Set platform tokens (`instagram` / `facebook` / `tiktok`)
3. Expose this server with HTTPS (cloudflared / ngrok) and set:

```json
{
  "dryRun": false,
  "mediaBaseUrl": "https://YOUR-TUNNEL.example",
  "instagram": { "accessToken": "...", "pageId": "IG_USER_ID" },
  "tiktok": { "accessToken": "..." }
}
```

4. `mediaBaseUrl` must reach `GET /media/...` on this process (Meta pulls the video from that HTTPS URL).
5. Desktop: enable `publishServer` in `config/connections.json`. When health reports `liveReady`, Approve uses live mode automatically.

TikTok uses **inbox pull-from-URL** — the creator still confirms in the TikTok app.

## What stays local

- Watch / approve / reject (Electron)
- SQLite + JSON data
- Tokens (do not commit `config.json`)

## Run

```bat
cd social-studio
START-SERVER.cmd
```

Or:

```bash
npm run publish-server
```

Open http://127.0.0.1:8787/

## Drive (until you buy hosting)

Set in `config/connections.json`:

```json
"driveSync": {
  "enabled": true,
  "folderPath": "C:\\\\Users\\\\YOU\\\\Google Drive\\\\ShiBass-Local"
}
```

Then run `SYNC-DRIVE.cmd` / `SYNC-DRIVE.ps1`.
