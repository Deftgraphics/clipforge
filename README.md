# ClipForge

**A local clip studio for YouTube and Twitch.** Give it a link, a start time and a length — it downloads only that slice, cuts it to the second, and hands you a playable MP4 with a thumbnail. Long streams can be recorded forward and split into N equal parts.

![New clip screen](docs/screenshots/new-clip.png)

Built with **AutoClaw** (GLM) in a single working session: one request in plain language, then architecture, server, UI, installers, tests and docs. Nothing here was hand-typed from a scaffold — every file was written, run and debugged in that session and the ones after it.

- No npm dependencies, no build step, no framework — plain Node HTTP server plus HTML/CSS/JS
- All media work is done by `yt-dlp` + `FFmpeg`, which the app installs itself with one click
- Everything stays on your disk. Nothing is uploaded anywhere

---

## Quick start

1. Install **Node.js 18+** (the only prerequisite).
2. Run `npm start` (or double-click `ClipForge.exe` if you built the launcher).
3. Open `http://localhost:4310`.
4. **Setup → Install yt-dlp / FFmpeg** (one click each, ~115 MB total, needs internet once).
5. **New clip** → paste a URL → **Fetch source** → set start + length → **Create clips**.

---

## What it does

### Exact cuts from a finished video or VOD

| Field | Example | Meaning |
|---|---|---|
| Start | `1:02:30` or `00:12:30` | where the clip begins |
| Length | `45` | seconds (plain numbers are seconds) |
| End | computed | shown for confirmation |

Every range becomes its own file. Queue up to 60 ranges at once, or paste a column of timestamps and let it fill the list. Accepted formats: `90`, `1:30`, `01:02:03`, `1h2m3s`.

### Auto mode — "N clips of X seconds"

Pick a count (1–60) and a length, then choose placement: **evenly across the source**, **back-to-back from a start offset** (optional gap) or **random moments**. A live preview lists every planned clip (`00:46 → 01:16`) and draws them on the timeline before anything downloads. If count × length does not fit, it says how many do fit instead of guessing.

### Live recorder — forward capture

Joins the live edge, records for the length you choose, muxes video and audio, then finalises a clean MP4 (verified at 1920×1080 with stereo AAC). Set a clip count and it records the total, then splits into that many equal files (`p01`, `p02`, …). Two modes: **record now**, or **schedule a capture** for a local date/time.

### Channel watcher

Add channels; ClipForge polls every ~60 s and starts a capture when one goes live, chaining 60-minute chunks for multi-day streams, with a **sampling** mode (15 min every 3 h) when disk is limited.

### Shorts pipeline

A second workspace turns a long recording into vertical shorts: transcription, moment picking, face-aware reframing, burned captions, cover frame and render.

### Publishing (optional)

A **Schedule** tab connects YouTube, Facebook Pages, Instagram Reels, TikTok, X and Rumble through your own developer apps. Credentials stay in `data/schedule.json` on your PC; nothing is proxied through a server of mine.

### Small things that matter

- `clips/` is the library: **filename + JSON sidecar** are the record, no database
- HTTP range streaming (`206`) for instant scrubbing in the player
- Server-Sent Events for live job progress
- Queue pause / resume / cancel — cancel keeps no partial file
- Setup → **self-test** cuts a 5 s clip from a synthetic source to prove the engine works
- PWA manifest + service worker, so the same UI installs to a phone over your LAN
- Setup → **Diagnose** prints engine state, paths and versions

---

## How it works

```
URL ──► yt-dlp (metadata + signed media URLs)
          │
          ├── VOD:  --download-sections "*start-end"   → only that byte range
          │         --force-keyframes-at-cuts          → exact cut points
          │
          └── LIVE: single-file stream, recorded for N seconds, then remuxed
                    │
                    ▼
                 FFmpeg ──► MP4 / MKV / MP3 + thumbnail
                    │
                    ▼
                 clips/  ──► library, preview, download
```

A local server instead of a pure web page, because browsers cannot read Twitch/YouTube media URLs cross-origin, cannot run FFmpeg natively, and cannot write to a folder you choose. A zero-dependency Node server solves all three.

---

## Verified on real sources

Every line below was executed against a real URL while building the app:

| Test | Result |
|---|---|
| YouTube VOD, 5 s range | 5.000 s MP4, h264 720p + AAC |
| YouTube VOD, 6 s range at 4K | 6 s, 12.3 MB |
| Batch: 2 ranges in one job | 2 files, `p01` / `p02` suffixes |
| Twitch VOD, 4 s range | 4 s MP4, 193 KB |
| YouTube live, 12 s capture | 12.005 s, 1920×1080 + stereo AAC |
| Scheduled live capture | fired on time, 8.01 s clip |
| MP3 extraction | 4 s MP3, 474 KB |
| Cancel mid-recording | status `canceled`, no partial file kept |
| HTTP range streaming | `206 Partial Content` with correct `Content-Range` |
| Media self-test | 5.00 s cut from a 20 s synthetic source in 265 ms |

---

## Hard limits (platform facts, not bugs)

1. **No live rewind.** Nothing can capture minutes that passed before you pressed record. Twitch has no DVR; YouTube live exposes only live-edge DASH fragments and refuses partial downloads (`This format cannot be partially downloaded`). Past moments require the VOD.
2. **Channel detection is polling** every ~60 s, so a capture can start up to a minute late.
3. **Multi-day streams** are recorded in 60-minute chunks. Continuous 720p ≈ 1.1 GB/hour (5 days ≈ 130 GB). Use sampling mode when disk is tight.
4. **64-bit Windows** for the launcher and the bundled binaries. The server itself is plain Node and runs elsewhere.

---

## API (useful for automation)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/status` | engine state, tools, storage |
| POST | `/api/probe` | `{url}` → title, duration, live status |
| POST | `/api/jobs` | create a clip or live job |
| GET | `/api/jobs` | list jobs |
| GET | `/api/queue` | queue state, pause/resume |
| GET | `/api/clips` | list files in `clips/` |
| DELETE | `/api/clips/:file` | delete clip + sidecar + thumb |
| GET | `/api/events` | SSE stream of job progress |
| POST | `/api/selftest` | synthetic media engine test |

```bash
curl -X POST http://localhost:4310/api/jobs \
  -H "Content-Type: application/json" \
  -d '{"mode":"vod","url":"https://www.youtube.com/watch?v=VIDEO_ID",
       "quality":"1080","format":"mp4",
       "segments":[{"start":750,"duration":45},{"start":3723,"duration":30}]}'
```

Auto-generate 5 × 30 s clips from a 3:33 source:

```bash
curl -X POST http://localhost:4310/api/jobs \
  -H "Content-Type: application/json" \
  -d '{"mode":"vod","url":"https://youtu.be/VIDEO_ID","sourceDuration":213,
       "auto":{"count":5,"length":30,"layout":"even","start":0}}'
```

---

## Project layout

```
├─ server.js              HTTP server, API, range streaming, SSE
├─ lib/
│  ├─ jobs.js             job queue, VOD cutting, live capture + splitting
│  ├─ watchers.js         channel polling, auto-record, chunk chaining
│  ├─ ytdlp.js            probe, section download, ffmpeg helpers
│  ├─ tools.js            binary detection + one-click installers
│  ├─ shorts.js           vertical shorts: moments, reframe, captions, render
│  ├─ schedule/           OAuth + publishing per platform
│  └─ util.js             process runner, time parsing, file helpers
├─ public/                UI (index.html, styles.css, app.js, sw.js)
├─ shorts/make-short.js   CLI renderer for one vertical short (needs the Python deps in requirements.txt)
├─ launcher/              C# launcher source + build script
├─ docs/                  screenshots and the printable quick guide
└─ data/                  jobs.json, channels.json, config.json (created at runtime)
```

---

## Responsible use

Only capture content you own or have permission to use. Respect the platforms' terms of service and the rights of creators whose work you clip. ClipForge is a local recorder: it does not bypass DRM, uploads nothing, and writes every byte to your own disk.

## License

MIT. See `LICENSE`.
