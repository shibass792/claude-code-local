# ShiBass Publish Server (minimal)

Publish-only Node HTTP service. **Human approval stays in the desktop panel.**

## What runs here

- `GET /v1/health` — status + role reminder
- `POST /v1/publish` — accepts an already-approved campaign payload
- Auth: `Authorization: Bearer <sharedToken>`
- Log: `publish-log.json`

## What stays on the panel

- Watch / approve / reject UI
- Radar, templates, local dry-run
- `watchedOnce` gate

## Run

```bash
cd social-studio/publish-server
cp config.example.json config.json
# edit sharedToken (match desktop connections.json → publishServer.sharedToken)
node server.js
```

Desktop `connections.json`:

```json
"publishServer": {
  "enabled": true,
  "baseUrl": "http://127.0.0.1:8787",
  "sharedToken": "change-me-local-only"
}
```

Keep `dryRun: true` until Meta/TikTok tokens are wired for live calls.
