# Wire Demucs to MIDI Forge (8791)

When you see:

```text
[i] test30.wav: WAV detected — audio stage not wired yet (Demucs venv), skipping.
```

MIDI Forge sees the file but **does not have a Demucs Python venv configured**.

You already have a **separate Audio Worker (8015)** that can run Demucs on the same folder.
This doc wires **MIDI Forge itself** so it stops skipping.

## One-time setup

```powershell
cd H:\shibass-ai
powershell -ExecutionPolicy Bypass -File .\scripts\wire-demucs-for-midi-forge.ps1
```

Default device is **auto**: uses CUDA only when the venv’s PyTorch was built with CUDA.
The stock `pip install torch` on Windows is CPU-only, so you will usually get `cpu` without the old CUDA error.

Force CPU (skip CUDA probe):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\wire-demucs-for-midi-forge.ps1 -Device cpu
```

## TorchCodec / save_audio error

If separation reaches 100% then fails with:

```text
ImportError: TorchCodec is required for save_with_torchcodec
```

Your venv has **torchaudio 2.9+** without **torchcodec**. ShiBass pins an older CPU stack in `config\demucs-requirements.txt` to avoid that on Windows.

Repair (reinstall pinned deps, rewrite `demucs.env`):

```powershell
powershell -ExecutionPolicy Bypass -File H:\shibass-ai\scripts\repair-demucs-venv.ps1
```

Then re-run failed WAVs (delete their entry from `config\demucs-processed.json` or touch the file).

This creates:

| Path | Purpose |
|------|---------|
| `H:\shibass-ai\.venv-demucs\` | Python venv with demucs + torch |
| `H:\shibass-ai\config\demucs.env` | env vars for hooks |
| `H:\shibass-ai\tools\demucs_wav_hook.py` | run demucs on one WAV |

## Before starting MIDI Forge

Load env (same session):

```powershell
Get-Content H:\shibass-ai\config\demucs.env | ForEach-Object {
  if ($_ -match '^([^=]+)=(.*)$') { Set-Item -Path "Env:$($matches[1])" -Value $matches[2] }
}
```

Or double-click: `START-MIDI-FORGE-DEMUCS.cmd` then start Forge from that window.

Required variables:

```powershell
$env:SHIBASS_DEMUCS_ENABLED="1"
$env:SHIBASS_DEMUCS_VENV="H:\shibass-ai\.venv-demucs"
$env:SHIBASS_DEMUCS_HOOK="H:\shibass-ai\tools\demucs_wav_hook.py"
$env:SHIBASS_STEMS_OUTPUT="H:\shibass-ai\10_OUTPUTS\stems"
```

## Manual test (no Forge)

```powershell
H:\shibass-ai\.venv-demucs\Scripts\python.exe H:\shibass-ai\tools\demucs_wav_hook.py H:\shibass-ai\10_OUTPUTS\MIDI_EXPORT\test30.wav
```

Stems go to: `H:\shibass-ai\10_OUTPUTS\stems\test30\`

## If Forge still skips

MIDI Forge (`music_brain`, not in this repo) may still print `skipping` until that process reads `SHIBASS_DEMUCS_*`.
That log is **not** success. This repo processes the WAV anyway:

1. **Studio API** — `POST http://127.0.0.1:4051/api/demucs` `{ "filePath": "..." }` (`skipped` is always `false`).
2. **CLI / desktop** — `DEMUCS.cmd`, `node promo-publisher\cli.js demucs file.wav`, Studio button **עיבוד 2 — Demucs**.
3. **Drop-in** — `sb-demucs.py` at the ShiBass root delegates to `tools\demucs_wav_hook.py`.
4. **Watcher** — `scripts\watch-midi-export-demucs.ps1` (started by `START-DAILY-LINE.cmd` after `config\demucs.env` exists).
5. **:8015** — if Full Audio Worker is down, `audio-worker-8015.js` binds idle and accepts `POST /separate`.

```powershell
powershell -ExecutionPolicy Bypass -File H:\shibass-ai\scripts\watch-midi-export-demucs.ps1
```

Or double-click `START-MIDI-FORGE-DEMUCS.cmd` (loads env + watcher + idle :8015).

Unwired status is an **error** plus `scripts\wire-demucs-for-midi-forge.ps1` — never a skip.

## Pipeline to Social Studio

After stems / render:

```powershell
powershell -ExecutionPolicy Bypass -File H:\shibass-ai\scripts\watch-social-inbox.ps1
```

Renders in `10_OUTPUTS\social\` enter the promo-publisher approval queue.
