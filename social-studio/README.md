# 🎧 ShiBass Social Studio

**A standalone desktop studio that edits your tracks into Reels, TikToks and Shorts, learns which
formats are working right now for artists in your genre, and refuses to post anything until you have
watched it and pressed approve.**

Runs entirely on your own machine. No monthly subscription, no ad budget, no cloud render farm. The
only network calls are the ones that publish a clip you approved, and the ones you explicitly ask the
radar to make.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  ShiBass Social Studio                                          [—] [□] [X]  │
├────────────────────────────────────┬─────────────────────────────────────────┤
│  תור אישורים   רדאר השראה          │  ┌───────────────┐  Demo Track 142      │
│  יצירת סרטון   חיבורי רשת          │  │               │  142 BPM · drop 0:15 │
│                                    │  │   9:16 clip   │  ┌─────────────────┐ │
│  ● מנוע רינדור      libx264        │  │               │  │ caption עברית   │ │
│  ● מודל קופי מקומי  Ollama         │  │  ▶ 0:12/0:30  │  │ English caption │ │
│  ● Instagram / Facebook            │  └───────────────┘  │ #hashtags       │ │
│  ● TikTok                          │  נצפה ████████ 100% └─────────────────┘ │
│                                    │  ✓ מוכן לפרסום ל: instagram, tiktok     │
│                                    │  [דחה] [רנדר מחדש] [תזמן] [אשר ופרסם]   │
└────────────────────────────────────┴─────────────────────────────────────────┘
```

---

## The one rule

**Nothing reaches a social network without an explicit human approval.**

That is not a UI convention here, it is enforced in three places:

1. The state machine has **no edge** from `PENDING_APPROVAL` to `PUBLISHING`. The only way in is
   through `APPROVED` or `SCHEDULED`, and the only way to reach those is an `approve()` call.
2. `approve()` refuses unless the preview has actually played through (progress comes from
   `timeupdate` on the real player, not a checkbox) and at least one platform is selected.
   If the machine has no audio device, Chromium can freeze the preview clock. After about a
   second and a half of a stalled clock the player continues muted so the watch gate can still
   move; unmute once a speaker is available.
3. The publisher re-checks all of it immediately before the first network call, and again per
   platform. It also compares a fingerprint of the caption, hashtags, platform list and rendered
   files against what was approved — **editing the caption, or replacing the render, after approval
   revokes the approval.** The command line does not mark a clip as watched unless `--watched` is
   passed, or the desktop player already recorded the preview.

The test suite asserts that an unapproved, tampered or rejected campaign produces *zero* network
calls.

---

## Quick start

```bash
cd social-studio
npm install                 # Electron only; the engine itself has no dependencies

node cli.js doctor          # check FFmpeg, the encoder, Ollama and your connections
node cli.js demo            # synthesise a demo track, seed the radar, fill the approval queue
npm start                   # open the desktop window
```

On Windows, double-click **`launchers/SocialStudio.cmd`** instead of the last two commands.

Requirements: **Node 20+** and **FFmpeg** on `PATH` (or `FFMPEG_PATH` set). Everything else is
optional and degrades cleanly — see [What is optional](#what-is-optional).

---

## How a track becomes a post

```
  drop files in            ┌──────────────────────────────────────┐
  (wav + cover + DAW  ───▶ │ 1. analyse      BPM, beat grid, drop │
   screen recording)       │                 clip windows         │
                           ├──────────────────────────────────────┤
                           │ 2. radar        which structures are │
                           │                 over-performing now  │
                           ├──────────────────────────────────────┤
                           │ 3. remix        structure + your     │
                           │                 material → a plan    │
                           ├──────────────────────────────────────┤
                           │ 4. copy         hook, he/en caption, │
                           │                 hashtags             │
                           ├──────────────────────────────────────┤
                           │ 5. render       FFmpeg, GPU if usable │
                           │                 9:16 · 1:1 · 16:9    │
                           ├──────────────────────────────────────┤
                           │ 6. YOU          watch it, edit the   │
                           │                 text, press approve  │
                           ├──────────────────────────────────────┤
                           │ 7. publish      temporary HTTPS URL, │
                           │                 Meta + TikTok APIs   │
                           └──────────────────────────────────────┘
```

### 1. Audio analysis

Tempo, beat grid and drop position, computed from an energy envelope. Three things this gets right
that a naive implementation does not:

- **Fractional beat periods.** A plain integer-lag autocorrelation locks onto the *sub-harmonic*
  whenever the beat period is not a whole number of analysis frames — a shift of two beats lines the
  kicks back up better than a rounded single beat does. Candidates are scored at fractional periods.
- **Metrical relatives, not just octaves.** A kick on every other click of a 280 BPM grid reads as
  93.3 BPM, which is 140 × 2/3. Halves and doubles alone will not catch that.
- **Amplitude-aware onsets.** A log-domain onset function is amplitude *invariant*, so a quiet
  offbeat hat spikes exactly as hard as the kick and the beat disappears. The envelope is
  power-compressed instead.

Measured error on synthesised material is under 0.1 BPM from 90 to 174 BPM, including a kick plus
offbeat hat pattern. The demo track is generated at exactly 142 BPM with a drop at 0:14 and is
measured at 141.98 BPM.

### 2. Artist radar — the zero-budget part

Point it at artists in your genre. For each post it asks: *did this do unusually well **for this
artist**?*

```
outlier score  = views ÷ recency-weighted median of that artist's other posts
robust z-score = (log views − log median) ÷ (1.4826 × log-space MAD)
```

Why medians and not averages: view counts are heavily skewed. One festival clip at fifty times
normal reach will drag a mean baseline up far enough to hide everything else. The post under test is
also excluded from its own baseline, or a channel with few posts scores every post as average.

A winner needs a large ratio **and** enough sibling posts for the baseline to mean anything **and** a
robust z-score — that last condition keeps artists whose reach is merely erratic out of the results.

Winners are then taken apart into the things you can actually reuse:

| Field | Example |
|---|---|
| hook type | mystery · tutorial · before-after · countdown · question · relatable · announcement |
| cut rate | `fast-cuts` (0.8+ cuts/sec) · `medium` · `single-shot` |
| call to action | comment · save · share · follow · link |
| which of our templates reproduces it | `hook-first`, `kinetic-captions`, … |

Both Hebrew and English captions are classified. **Structure is borrowed; wording never is.**

Collectors: a **manual** JSON/JSONL file you maintain (always works, zero dependencies) and
**yt-dlp** for watchlist entries that have a URL. yt-dlp is optional — if it is missing the scan says
so and carries on with the manual file.

### 3. Edit templates

| Template | What it does |
|---|---|
| `drop-visualizer` | Cover with a slow push-in, a frequency spectrum reacting to the mix, a flash on every kick |
| `beat-flash` | Cover, big hook line, hard flash on the kick. The cheapest template and the safe fallback |
| `kinetic-captions` | Word-by-word captions timed to the beat grid, keywords highlighted |
| `hook-first` | A teaser of the drop up front, then the track from the top |
| `studio-pip` | Split screen: your DAW recording on top, animated cover below |
| `before-after` | The same bars twice — dry, then after the mix and master |

Each renders 9:16, 1:1 and 16:9 (where the layout allows). Beat-synced effects come from the
measured grid, so flashes land on the kick rather than near it.

Hebrew burned into a clip goes through a bidi pass first: FFmpeg's `drawtext` paints glyphs in
logical order with no reordering, so Hebrew comes out mirrored otherwise. Wrapped captions are drawn
as one `drawtext` per line — collapsing them into one line puts the second line to the *left* of the
first, and a Hebrew reader hits it first.

### 4. Copy

A local Ollama model writes the hook and captions when one is running. When it is not — and on a
studio machine it often is not — a deterministic offline bank takes over: the same campaign always
gets the same copy, so a re-render cannot silently change text you already read and approved. Any
individual field the model omits or mangles is filled from the bank.

### 5. Rendering

Encoders are **probed, not trusted**. `h264_nvenc` is compiled into most FFmpeg builds and still
fails at runtime with `Cannot load libcuda.so.1` on a machine without the NVIDIA driver loaded.
Without a probe the studio picks NVENC, every render dies, and the failure looks like a broken filter
graph. Each candidate encoder is asked to encode two throwaway frames; the first that succeeds wins,
and `libx264` is always there as a floor.

Renders stage to a `.part` file and are renamed on success, so an interrupted render can never leave
a playable-looking file in the approval queue.

### 6. Approval

See [The one rule](#the-one-rule). The publish button is driven by real playback and the high-water
mark is persisted, so the gate survives switching campaigns or restarting the app.

Also available: **re-render** with a different structure or clip length, and **schedule** to the next
prime-time slot. The daily cadence in the config is a *ceiling* — over-posting suppresses reach as
surely as under-posting — and posts are spread across distinct slots rather than stacked on one hour.

### 7. Publishing

Meta and TikTok both fetch the video themselves over HTTPS; neither will read a file off your disk.
So publishing opens a **short-lived tunnel** exposing exactly one approved file:

- the path carries 192 bits of randomness
- wrong token, expired window and used-up request budget all answer `404` identically
- it closes on a timer, on a request cap, and when the upload finishes

`cloudflared` is the default provider and needs no account. If you already have a hostname pointing
at this machine, set `tunnel.provider` to `base-url` instead.

| Platform | Path |
|---|---|
| Instagram Reels | Graph API: container → poll → publish |
| Facebook page video | Graph API `/{page}/videos` with `file_url` |
| TikTok | Content Posting API. **Defaults to an inbox draft** |
| YouTube Shorts | Exported to a `manual-upload` folder |

**Why TikTok defaults to a draft:** the inbox path works with an unaudited app, and it lets you add a
trending sound in the TikTok app before posting — which is where the reach actually comes from.
Direct posting needs an audited app with `video.publish`, so it stays opt-in
(`publish.tiktokMode: "direct"`).

YouTube Shorts has no local publish path worth the OAuth quota, so the studio copies the file
somewhere obvious instead of pretending to post it.

Tokens live in an **AES-256-GCM vault**, keyed by `SOCIAL_STUDIO_PASSPHRASE` or by a `0600` key file
next to it. Meta and TikTok tokens are refreshed before every upload rather than on a schedule,
because the first sign of an expired token is otherwise a failed publish.

---

## What is optional

| Missing | What happens |
|---|---|
| Ollama | Copy comes from the deterministic offline bank |
| A working GPU encoder | Falls back through QSV / AMF to `libx264` |
| yt-dlp | The radar reads your manual posts file and reports the gap |
| cloudflared | Publishing to Meta/TikTok fails with a message pointing at `base-url` |
| A TrueType font | Captions use the FFmpeg default face |
| Any platform token | That platform is reported as not connected; the rest still work |

Only **FFmpeg** is genuinely required.

---

## Command line

The same engine, headless:

```bash
node cli.js doctor                                  # environment and connection report
node cli.js demo                                    # sample assets + radar + queue
node cli.js ingest track.wav cover.png --count 3    # analyse, render, queue
node cli.js queue                                   # what is awaiting approval
node cli.js show <id>                               # one campaign in full
node cli.js approve <id> --platforms instagram,tiktok --watched
node cli.js approve <id> --platforms tiktok --watched --dry-run
node cli.js reject <id> "hook is weak"
node cli.js rerender <id> --template hook-first --length 15
node cli.js radar scan | radar ideas | radar add "Captain Hook" https://…
node cli.js publish due                             # anything scheduled and now due
node cli.js history
node cli.js token meta <access-token> --ig <id> --page <id>
```

`--dry-run` walks the whole path, records exactly what would have been sent to each platform, and
makes no network call.

---

## Configuration

Everything lives under one directory:

```
<SOCIAL_STUDIO_HOME>/
├── config/tokens.enc        encrypted platform tokens
├── config/vault.key         0600, only when no passphrase is set
├── config.json              your overrides
├── campaigns.json           the queue and its full audit history
├── campaigns/<id>/*.mp4     renders
├── radar/watchlist.json     artists you follow
├── radar/manual-posts.json  posts you maintain by hand
├── radar/posts.json         collected metrics
├── publish_results.json     every publish, who approved it and when
├── assets/                  demo material
└── logs/studio.log
```

`SOCIAL_STUDIO_HOME` defaults to `F:\shibass-ai\promo-publisher` on Windows when it exists (then
`H:`, then `D:`), otherwise a folder in your home directory.

Useful `config.json` keys:

```jsonc
{
  "approval":  { "minWatchedFraction": 0.9 },      // how much must play before approve unlocks
  "publish":   { "tiktokMode": "draft", "dryRun": false },
  "tunnel":    { "provider": "cloudflared" },      // or "base-url" + "publicBaseUrl"
  "radar":     { "outlierThreshold": 2.5, "minSamplesPerArtist": 5 },
  "creative":  { "model": "myllama", "genre": "psytrance" },
  "schedule":  { "peakHours": [19, 20, 21], "cadencePerDay": { "instagram": 1, "tiktok": 2 } },
  "render":    { "encoderPreference": ["h264_nvenc", "libx264"], "fps": 30 }
}
```

Environment: `SOCIAL_STUDIO_HOME`, `SOCIAL_STUDIO_PASSPHRASE`, `SOCIAL_STUDIO_LOG_LEVEL`,
`FFMPEG_PATH`, `FFPROBE_PATH`.

---

## Tests

```bash
npm test        # 250 tests, no network access required
```

The suite is not only unit tests. Every one of the six templates is **actually rendered** by FFmpeg
at a small resolution and the output probed for a valid video and audio stream, and the publishing
flow runs end-to-end against a fake platform API including token refresh, retry, partial failure and
tunnel cleanup.

That is deliberate: rendering the clips is what caught the frozen beat flash (`eq` defaults to
`eval=init`), the undecidable muxer on the `.part` staging name, and the NVENC-listed-but-unusable
encoder. Watching the burned-in text caught the collapsed Hebrew line break. None of those are
visible in a static review.

---

## Security notes

- Tokens are encrypted at rest and never written to a log or sent to the renderer process.
- The desktop UI reads renders through a privileged custom scheme restricted to the campaigns
  directory, never `file://`, and the renderer has no Node integration.
- The media tunnel serves exactly one file at an unguessable path and closes on a timer, a request
  cap and on completion. Path traversal is covered by tests.
- `shell.openExternal` parses the URL, allows only `http` and `https`, and refuses URLs that carry
  credentials. "Reveal in folder" refuses paths outside the studio home, including sibling paths
  that only share the home directory prefix.

---

## Architecture

```
lib/
├── config.js       paths, defaults, per-machine overrides
├── campaigns.js    the approval state machine  ← the safety core
├── audio.js        tempo, beat grid, drop detection
├── ffmpeg.js       process wrapper, encoder probing, font discovery
├── filtergraph.js  filter-graph builders
├── bidi.js         Hebrew visual reordering for burned-in text
├── templates.js    the six edit structures
├── render.js       argv assembly (pure) and execution
├── creative.js     Ollama + deterministic offline bank
├── radar/          collectors, robust outlier maths, reverse engineering
├── remix.js        structure + assets → a render plan
├── tunnel.js       one-file HTTPS exposure with a hard lifetime
├── publishers/     Meta, TikTok, shared HTTP with backoff
├── publisher.js    orchestration + the last-line-of-defence guard
├── scheduler.js    prime-time slots and daily cadence
├── studio.js       the facade the app and the CLI both drive
└── vault.js        AES-256-GCM token store

desktop/            Electron main, preload bridge, RTL UI
cli.js              headless access to the same engine
scripts/demo-seed.js
```

`lib/` has **no Electron dependency**, so the whole engine is testable and scriptable without a
display.
