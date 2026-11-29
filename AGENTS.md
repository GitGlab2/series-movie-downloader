# Series Downloader — Agent Rules

When the user sends **a link** to a video page (`e.cimalight.co`, `yam.ahwaktv.net`, `z1.almeshkah.net`, `laroza1.lat`, or similar), do **everything automatically** — no questions, no explanations requested:

1. Detect series vs movie.
2. Create a desktop folder named after the content.
3. Download **every episode** of a series.
4. Download them **fully in parallel**.
5. Always take the **highest quality available**.
6. Verify every file, then report in Arabic.

## 0) One-command workflow (use this first)

```
node G:\series-movie-downloader\auto_download.js "<link>"
```

`auto_download.js` does the whole pipeline: detect → build queue → fetch links → download everything concurrently → verify → write a report. It is the canonical entry point; the older per-site scripts remain as fallbacks only.

## 1) Output location and naming (mandatory)

- Root: `C:\Users\Islam\Desktop\`
- **One folder only** per download batch, directly on the Desktop, named after the content:
  - one series → `C:\Users\Islam\Desktop\{Title}\` (e.g. `ميدتيرم`)
  - several series in one request → a single folder holding all of them, e.g.
    `C:\Users\Islam\Desktop\مسلسلات\`
- All episode files go **directly inside that one folder** (no per-series sub-folders, no
  `New folder\downloads` nesting, nothing scattered on the Desktop).
- Files: `{Title} - S01E{NN}.mp4` for series, `{Title}.mp4` for movies — the series name inside the
  filename keeps a shared folder unambiguous.
- Sanitize only illegal Windows characters (`\ / : * ? " < > |`), never the Arabic title.
- `multi_downloader.js` uses `FLAT=1` (via `auto_download.js`) to write everything into that folder.

## 2) Parallelism (mandatory)

- **Every episode downloads at the same time** — one curl process per episode, no worker cap
  (`DL_WORKERS=0` means unlimited; the downloader starts all available links at once).
- Link acquisition is the only serialized step (the host rate-limits the `/d/` endpoint); it runs
  in its own process (`links_fetcher.js`) and streams links to the downloader while downloads run.
- Never download sequentially, never wait for one episode to finish before starting the next.
- Per-episode resume: `.part` files + `curl -C -`; re-running the same command continues where it stopped.

## 3) Quality ladder (mandatory)

- Try modes in order and keep the best: `o` (Original) → `n` (Normal) → `l` (Low).
- On these mirrors `o` usually returns a "no hash" page (file not stored); then `n` is the highest
  available. Record the actual mode in the report and never silently downgrade a whole run because of
  one rate-limited episode (only `o` may be treated as globally unavailable).
- If a mirror offers better quality than vidspeed (e.g. Vikingfile 1080p ≈ 930 kbps vs vidspeed `n`
  ≈ 430 kbps), prefer the higher bitrate **only** if it can be verified; otherwise stay on the
  verified vidspeed `n` copy.
- Report the real bitrate (kbps) per episode in the final report.

## 4) Detect content type

- **Series**: the page has a season/episode list → download all episodes.
- **Movie**: single film → download the single file.
- Sources:
  - `e.cimalight.co/watch.php?vid=…` → server list on `downloads.php?vid=…`
  - `yam.ahwaktv.net/watch.php?vid=…` → servers on `see.php?vid=…`
  - `z1.almeshkah.net/play.php?vid=…` → servers inline on the page
  - `laroza1.lat/play.php|video.php?vid=…` → `download.php?vid=…`

## 5) Missing episode: fallback + verification (mandatory)

- If an episode is unavailable in the given source (deleted file, no servers, host blocked), search
  other mirrors for the **same series + same episode number** (`site:<mirror> "الحلقة N"`).
  `yam.ahwaktv.net` and `z1.almeshkah.net` are the most reliable cross-check sources and are
  curl-friendly.
- Never trust a random file. Verify before accepting:
  1. Page/title matches the same series **and** episode number, otherwise reject.
  2. Full episode, not a teaser/promo: duration from the file (MP4 `moov/mvhd`, or sum `#EXTINF`).
     Compare with sibling episodes of the same series; > ~10 % mismatch = suspicious.
  3. Structurally complete: bytes == `Content-Length`; MP4 `stsz` total ≈ `mdat` size;
     TS segments start with 0x47 and contain no HTML.
  4. Size vs duration sanity: MB ≈ kbps × seconds / 8. A 45-min episode at 5–30 MB is fake.
  5. Reject ad-redirect/parked chains, empty players, dead hosts.
  6. Prefer the user's source, then reachable mirrors, always the highest quality (`o > n > l`).
  7. If nothing genuine can be verified → report it as unavailable; never ship filler.
- Re-verify any replacement episode exactly like the others and state its real quality.

## 6) Verification before reporting (mandatory)

Run `node G:\series-movie-downloader\verify_downloads.js` and check for each file:
- size == expected `Content-Length`,
- `ftyp`/`moov`/`mdat` present, `stsz` total ≈ `mdat` size,
- duration plausible and consistent across the series,
- bitrate in the expected range.

## 7) Workflow by site

### cimalight.co (`e.cimalight.co`)
- Cloudflare-protected: `curl` may return 403; use the browser (`browser.tabs.open` + `browser.evaluate`) when blocked.
- Series: episode list on `watch.php`; download servers on `downloads.php?vid=<VID>`.
- Prefer the `vidspeed.org/d/<code>_<mode>` link.
- Avoid `anafast.org` (unreachable). `krakenfiles`/`faster-down`/`mixdrop`/`morencius` are blocked.
- `frdl.io` is usually "File Not Found"; `multiup.io` is JS-only.
- **Vikingfile** works browser-assisted: open `https://vikingfile.com/f/<code>`, wait for Turnstile,
  then read `#download-link`; download with `curl.exe -L -g -C - -e "https://vikingfile.com/f/<code>"`.

### yam.ahwaktv.net
- `see.php?vid=<VID>` exposes all server iframes including `vidspeed.org/embed-<code>.html`.
- Best mirror for cross-checking missing cimalight episodes; search: `search.php?keywords=<title>`.

### z1.almeshkah.net
- `play.php?vid=<VID>` exposes all servers (Vidspeed, Mp4, Rty1, Vidoba, Filemoon, Vidmoly, …).
- `mp4.okhd.site` and `rty1.film77.xyz` are unreachable here; `vidoba.org`, `filemoon.sx`,
  `vidmoly.net`, `abstream.to` respond but their download endpoints are usually paywalled/limited.

### laroza1.lat
- `node laroza_downloader.js "<url>"`; download page `download.php?vid=<VID>` gives direct
  okprimeone CDN links. Some episodes are streaming-only → report them. URLs contain brackets → use
  `curl -g`. Content may be MP4 despite `.mkv` extension → rename to `.mp4`.

## 8) Technical notes

- vidspeed flow: GET `https://vidspeeds.org/d/<code>_<mode>` (cookie jar) → parse `name="hash"` →
  POST `op=download_orig&id=<code>&mode=<mode>&hash=<hash>` → parse the `.mp4` href.
  `vidspeed.org` now redirects to `vidspeeds.org`, whose DNS answers are unreachable here; bypass
  with `curl --resolve vidspeeds.org:443:<edge-ip>` (resolve via `vidspeed.org` DNS, e.g.
  `104.21.78.81` / `172.67.218.155`). Retry on "Security error" with 4–20 s backoff.
- Rate limiting: the `/d/` endpoint throttles per IP. Pace link acquisition (~7 s between episodes),
  retry failed links in passes with a growing cooldown (60→240 s), and never mark `n`/`l` globally
  unavailable from a single failure.
- Direct CDN links carry `e=43200` (12 h validity) — no need to refresh them mid-download.
- No ffmpeg/yt-dlp available; rely on `curl.exe` and Node's `fs`.

## Communication

- Reply in Arabic.
- Report: folder path, file list (episode, size, duration, bitrate), and any unavailable episodes or
  quality limitations.
