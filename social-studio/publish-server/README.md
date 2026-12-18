# ShiBass Local Server (portal + publish)

Node HTTP service that serves **HTML / CMD / PS1** and accepts publish only after desktop approval.

## What runs here

| Path | Purpose |
|------|---------|
| `GET /` | Hebrew HTML portal |
| `GET /studio/` | Studio UI (browser read-only) |
| `GET /downloads/*` | CMD + PS1 launchers |
| `GET /sql/schema.sql` | Schema copy only |
| `GET /v1/health` | Health JSON |
| `POST /v1/publish` | Approved campaigns only |

**Live SQLite is never served over HTTP** — it stays under `data/shibass-local.sqlite` (or Google Drive Desktop sync).

## What stays local

- Watch / approve / reject (Electron)
- SQLite + JSON data
- Tokens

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
