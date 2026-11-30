# Series Downloader — Agent Rules & Runbook

> **Trigger:** the user sends one link (or several) to a video page — `e.cimalight.co`,
> `yam.ahwaktv.net`, `z1.almeshkah.net`, `laroza1.lat`, or similar.
> Then do **everything automatically**: no questions, no confirmations, no explanations first.
> Detect → build the full episode list → create the folder → download **all** episodes **fully in
> parallel** at the **highest available quality** → verify → report in Arabic.

---

## 0) The one command (canonical entry point)

```powershell
node G:\series-movie-downloader\auto_download.js "<link>"
```

`auto_download.js` runs the whole pipeline itself:

1. fetch the page, detect **series vs movie** and the title,
2. collect every episode (season list) into `queue.json`,
3. create the output folder(s) on the Desktop,
4. start `links_fetcher.js` (link acquisition, own process) **and** `multi_downloader.js`
   (downloads, unlimited concurrency) together,
5. wait for the downloads, then run the verifier and print the report.

The two helper scripts can also be run by hand (see §9) — that is what is used when resuming a
big batch.

---

## 1) Output location and naming (mandatory)

- Root: `C:\Users\Islam\Desktop\`
- **One parent folder on the Desktop**, named after the content, holding everything:
  - one series → `C:\Users\Islam\Desktop\{Title}\`
  - several series in one request → `C:\Users\Islam\Desktop\مسلسلات\`
- Inside that parent folder: **one sub-folder per series/movie**, named after it:
  ```
  Desktop\مسلسلات\
      ميدتيرم\
      كتالوج\
      ورد وشوكولاتة\
      220 يوم\
      كارثة طبيعية\
  ```
- Nothing scattered directly on the Desktop; no `New folder\downloads` nesting.
- Files: `{Title} - S01E{NN}.mp4` for series, `{Title}.mp4` for movies.
- Sanitize only illegal Windows characters (`\ / : * ? " < > |`); **never** transliterate the Arabic
  title.
- Runtime metadata goes to `<parent>\.state\` (`links_*.json`, `fetcher_*.json`, `results_*.json`),
  never next to the videos.

---

## 2) Parallelism (mandatory)

- **Every episode downloads at the same time** — one `curl` process per episode, **no worker cap**.
  `DL_WORKERS=0` (default) means unlimited: the downloader starts every episode that has a link.
- The only serialized step is **link acquisition**: the host rate-limits `vidspeeds.org/d/`, so
  `links_fetcher.js` runs alone and streams links into the cache while downloads are already running.
- Never download sequentially; never wait for one episode before starting the next.
- Resume is per episode: `.part` file + `curl -C -`. Re-running the same command continues where it
  stopped. Do not delete `.part` files.

---

## 3) Quality ladder (mandatory)

- Try modes in this order and keep the best: **`o` (Original) → `n` (Normal) → `l` (Low)**.
- Reality on these mirrors: `o` returns *"This version is not available for this video"* for almost
  every file, so **`n` is the highest available** (~340–470 kbps, 34–64 min per episode,
  70–205 MB). `l` is a fallback (~85–100 kbps).
- Record the mode actually used per episode in the report; never hide a downgrade.
- A better copy (e.g. Vikingfile 1080p ≈ 930 kbps) may only replace the vidspeed copy if it can be
  **verified** (duration + size + playable MP4). Otherwise keep the verified `n`.
- Report the real measured bitrate (kbps) per episode.

---

## 4) Detect content type & the per-site maps

| Site | Watch page | Server / download list | Notes |
|---|---|---|---|
| `e.cimalight.co` | `watch.php?vid=<VID>` | `downloads.php?vid=<VID>` | watch/downloads return **200** to curl; only `search.php` is Cloudflare-blocked (**403**) — search on yam instead |
| `yam.ahwaktv.net` | `watch.php?vid=<VID>` | `see.php?vid=<VID>` (+ `downloads.php?vid=<VID>` for file hosts) | **most reliable**, curl-friendly |
| `z1.almeshkah.net` | `play.php?vid=<VID>` | servers inline on `play.php` | Cloudflare: `curl` gets **403** |
| `laroza1.lat` | `play.php` / `video.php` | `download.php?vid=<VID>` | domain now redirects to dead `laroza1.study` |

- **Series** = the page has a season/episode list → download every episode.
- **Movie** = single film → one file, named `{Title}.mp4`.
- On yam, `see.php` exposes the servers as `<li data-embed-url="…">` entries **and** as
  `vidspeed.org/embed-<code>.html`; parse both. Search episodes with
  `search.php?keywords=<title>`.

---

## 5) vidspeed link acquisition (the core flow)

```
GET  https://vidspeeds.org/d/<code>_<mode>          (cookie jar, referer https://vidspeeds.org/<code>)
     → parse  name="hash" value="<hash>"
POST https://vidspeeds.org/d/<code>_<mode>
     op=download_orig&id=<code>&mode=<mode>&hash=<hash>
     → parse the .mp4 href  → direct CDN link
```

- `vidspeed.org` redirects to **`vidspeeds.org`**, whose DNS is unreachable from this network.
  Bypass with `curl --resolve vidspeeds.org:443:<edge-ip>`; the edge IP is resolved from
  `vidspeed.org` (seen: `104.21.78.81`, `172.67.218.155`). `links_fetcher.js` resolves it at start
  and **pins every host** (`vidspeeds.org`, `yam.ahwaktv.net`, `e.cimalight.co`,
  `z1.almeshkah.net`) because system DNS flakes out while many downloads run.
- Page meanings (do not confuse them):
  - `name="hash"` present → good, proceed.
  - **"No such file"** (≈2703-byte page) → the file is really gone on vidspeed (all modes). Only then
    mark the episode unavailable *on vidspeed*.
  - **"This version is not available for this video"** (≈2957-byte page) → that mode is missing;
    try the next mode.
  - anything else / "Security error" on POST → **transient throttle**, retry with 4→20 s backoff.
- Direct CDN links carry `e=43200` (12 h validity) — no mid-download refresh needed.
- Rate limiting is **per IP** and worsens with concurrent CDN traffic. Pace link acquisition
  (~7 s between episodes) and retry failures in passes with a growing cooldown (60 → 240 s).
  Never mark `n`/`l` globally unavailable because of one failure.

---

## 6) Missing episode: fallback + verification (mandatory)

Order of attempts:

1. **Same episode, other upload** — yam often has duplicates. Search the title, group hits by
   `الحلقة\s*(\d+)`, and try every vid for that episode number.
2. **Other mirrors** — same series + same episode number on another site
   (`site:<mirror> "الحلقة N"`); `yam.ahwaktv.net` is the best cross-check, `z1.almeshkah.net`
   second.
3. **Other servers on the same page** — `1vid`, `hgcloud`, `vidhideplus`, `filemoon`, `mxdrop`,
   `uqload`, `vk`, dailymotion. Extract the real URL from the player (browser → `video.src` or
   `network.list`), then download with `curl`.
4. **File hosts on `downloads.php`** (usersdrive, 1cloudfile, bowfile, d-down, katfile, ddownload) —
   last resort; most are dead/paywalled/captcha.

**Never trust a random file. Verify before accepting:**

1. Page/title matches the same series **and** the same episode number — otherwise reject.
2. Full episode, not a teaser: duration from the file (`moov/mvhd`), compared with sibling episodes
   of the same series (> ~10 % mismatch = suspicious).
3. Structurally complete: bytes == `Content-Length`; MP4 `stsz` total ≈ `mdat` size; TS segments
   start with `0x47` and contain no HTML.
4. Size/duration sanity: MB ≈ kbps × seconds / 8. A 45-min episode at 5–30 MB is fake.
5. Reject ad-redirect/parked chains, empty players, dead hosts.
6. Prefer the user's source, then reachable mirrors, always the highest quality (`o > n > l`).
7. If nothing genuine can be verified → report it as **unavailable**; never ship filler.

---

## 7) What works / what is blocked on this network (verified)

**Works:** `yam.ahwaktv.net`, `vidspeeds.org` (with `--resolve`), direct vidspeed CDN
(`vsped-eco4-*.cdnz.quest`), `vk.com` (only DASH/webm — no muxer available, so not usable as MP4).

**Blocked / dead (do not waste time):**
- `e.cimalight.co/search.php` and all of `z1.almeshkah.net` → Cloudflare challenge for `curl` **and**
  for the in-app browser ("Performing security verification" never passes). cimalight
  `watch.php` / `downloads.php` themselves still answer 200.
- `1vid.xyz`, `uqload.cx`/`uqload.bz`, `vidhideplus.com`, `mxdrop.to`/`mixdrop.ps` → TCP timeout.
- `filemoon.sx` → returns a JS challenge page only.
- `hgcloud.to` → redirects to `hanerix.com` which times out.
- `tv.halabieh.com`, `w7.shahidwbas.tv`, `fusha(a)ar.*`, `laroza1.*`, `esky.live` → dead/parked.
- `usersdrive.com` file hosts → 404 (files removed).

So in practice: **vidspeed via yam is the pipeline**; everything else is a bonus.

---

## 8) Verification before reporting (mandatory)

```powershell
node G:\series-movie-downloader\verify_downloads.js "C:\Users\Islam\Desktop\مسلسلات"
```

Checks per file: size, real top-level boxes (`ftyp`/`moov`/`mdat`), `stsz` vs `mdat`, `mvhd`/`mdhd`
duration, bitrate. Any `mdat_ok=null`, 0-minute duration or absurd bitrate must be re-downloaded
before it appears in the report.

---

## 9) Manual run / resume / monitor (exact commands)

```powershell
# 1) link acquisition (own process, ~7 s per episode, retries with cooldown)
cd G:\series-movie-downloader
$env:SERIES_DOWNLOADER_HOME='C:\Users\Islam\Desktop\مسلسلات'
$env:LINKS_CACHE='.state/links_multi.json'
$env:FETCHER_STATUS='.state/fetcher_status.json'
node links_fetcher.js queue.json

# 2) downloads (second terminal, unlimited concurrency, resumes .part files)
cd G:\series-movie-downloader
$env:SERIES_DOWNLOADER_HOME='C:\Users\Islam\Desktop\مسلسلات'
$env:LINKS_CACHE='.state/links_multi.json'
$env:FETCHER_STATUS='.state/fetcher_status.json'
$env:DL_WORKERS='0'
node multi_downloader.js queue.json

# 3) verify
node G:\series-movie-downloader\verify_downloads.js "C:\Users\Islam\Desktop\مسلسلات"
```

- Env vars: `SERIES_DOWNLOADER_HOME` (parent folder), `LINKS_CACHE`, `FETCHER_STATUS`,
  `RESULTS_FILE` (all relative to the parent folder; put them under `.state\`), `DL_WORKERS`
  (`0` = unlimited), `FLAT=1` (write everything directly into the parent folder — only for a
  single-title batch).
- `queue.json` format: `{ "series": [ { "title": "...", "episodes": [ { "ep": 1, "source": "yam",
  "vid": "..." } ] } ] }` — `source` is `yam` / `cimalight` / `almeshkah`, `vid` is the site's id.
- The downloader stops after 10 min with no new links; that is normal at the end of a batch. Restart
  it after new links appear.
- Logs from the last run: `%TEMP%\opencode\dlpages\fetcher*.log`, `downloader*.log`.

---

## 10) Extra techniques that work (learned in production)

**Blocked Cloudflare edge ranges.** Several hosts (`1vid.xyz`, `mxdrop.click`, `mixdrop.ps`,
`vidhideplus.com`, …) resolve to `188.114.96.6` / `188.114.97.6`, which this network cannot reach
(TCP timeout). Cloudflare serves any hostname from any of its edges, so force a working edge:

```powershell
curl.exe -L -g --resolve "<host>:443:104.21.78.81" -A "<UA>" -e "https://yam.ahwaktv.net/" "https://<host>/..."
```

This single trick revived `1vid.xyz` and `mxdrop.click`. Try it before declaring a host dead.

**anafast.org / vidoba.org = the rescue mirrors (same XFileSharing engine as vidspeed).**
`e.cimalight.co/downloads.php?vid=<vid>` lists, per episode, a whole set of file hosts — the vidspeed
entry is only one of them. Two of those hosts are alive and reachable and speak the *exact* vidspeed
flow, so `links_fetcher`-style code works unchanged:

```
GET  https://anafast.org/d/<code>_<mode>     → <input name="hash" value="<hash>">   (+ "1920x1080, 598.6 MB")
POST https://anafast.org/d/<code>_<mode>  op=download_orig&id=<code>&mode=<mode>&hash=<hash>
     → https://afast-store2-lmy.cdnz.quest/v/../<code>_<mode>/<name>.mp4?t=…&e=18000…
```

- Same for `https://vidoba.org/d/<code>_<mode>` → `vroba-store{1,2}-*.cdnz.quest`.
- `mode=o` really exists here (1920x1080) on some files, `n` (1024 kbps) on most — much better than
  vidspeed's 230 KB/s. Always try `o` → `n` → `l`.
- The first POST usually answers **"Security error"**; that is the normal throttle. Retry 2–5 times
  with a cookie jar (`-b/-c jar.txt`) and 6–10 s backoff and it goes through. `NOFILE` is permanent,
  `NOVERSION` means "try the next mode".
- Codes differ per host! The `watch.php` page embeds `https://anafast.org/embed-<code>.html`, which
  gives the anafast code even when `downloads.php` doesn't list anafast for that episode.
- Helper: `%TEMP%\opencode\dlpages\afast2.js <host> <code[,code…]> [modes]` → prints and saves the
  direct links; `grab.js <jobs.json>` downloads them in parallel with `.part` resume.

**anafast/vidoba `o` (Original) can be Matroska inside an `.mp4` name.** The 1080p "Original" file is
often an MKV (first bytes `1a 45 df a3` = EBML, DocType `matroska`) even though the URL ends in
`.mp4`. `verify_downloads.js` then reports `mdat_ok=null`, 0 min and garbage boxes — that is *not*
a corrupt download, it is the wrong container. Remux (H.264 + AAC remuxes losslessly):

```powershell
ffmpeg -y -i "X.mp4" -c copy -movflags +faststart -f mp4 "X.remux.mp4"   # then replace X.mp4
```

Check the container first: `node %TEMP%\opencode\dlpages\inspect.js "<file>"` prints the real
top-level boxes; `ffprobe -show_entries stream=codec_name` confirms the codecs.

**krakenfiles.com** is alive and shows the true filename + size (e.g. `ميدتيرم الحلقة 17 … .mp4`,
598.61 MB) but the play/download endpoint is on `hs5.krakencloud.net` (157.180.13.217) which this
network cannot reach, and the POST needs a Cloudflare Turnstile token — treat it as a *metadata*
source only (it confirms which episode a file is), not a download source.

**mixdrop → direct MP4 (≈1000 kbps, better than vidspeed `n`).**
`https://mxdrop.click/e/<ref>` (or `mixdrop.ps`) returns a page whose player config is a packed
`eval(function(p,a,c,k,e,d){…}('…',a,c,'…'.split('|'))`. Unpack it (standard p/a/c/k unpacker, see
`%TEMP%\opencode\dlpages\unpack.js`) and read `wurl` → `//<cdn>.mxcontent.net/v2/<ref>.mp4?s=…`.
Download it with `curl -L -e https://mixdrop.ps/ -C -`. Verified: `video/mp4`, 206 on ranges.

**1vid → HLS 720p (AES-128).** The embed page's packed JS gives `file: https://…/master.m3u8`
(720p, ~1.2 Mbps). The media playlist is AES-128 encrypted TS. Only usable if you decrypt
(Node `crypto`) and concatenate the segments — the result is `.ts`, **not** MP4, so prefer mixdrop.

**Dead ends (verified):** `vidhideplus` → "file expired/deleted"; `hgcloud` → JS loader that
redirects to `hanerix.com` (timeout); `filemoon.sx` → JS challenge; `uqload.*` → timeout;
dailymotion id `x9u18z2` → deleted; `vk.com` → DASH/webm only (no muxer); `usersdrive`/`bowfile`
file hosts → file removed.

---

## 11) Pitfalls learned the hard way

- **Never overwrite an existing link with an error** in `links_*.json`; a transient DNS failure must
  not wipe a good CDN URL (the downloader would lose the episode).
- `curl exit 6` (could not resolve host) on a CDN URL = DNS flake, not a dead file. Retry; the
  `.part` file resumes.
- Do not judge "unavailable" from one attempt: retry passes, and only "No such file" is permanent.
- `vidspeed.org` vs `vidspeeds.org`: always resolve the edge IP and pass `--resolve`.
- Downloading 30+ episodes at once makes DNS lookups fail; pin hosts (`--resolve`) for everything.
- Cloudflare-protected sites may block both `curl` and the browser — do not loop on them; move to
  yam duplicates/other servers.
- No ffmpeg / yt-dlp: only `curl.exe` + Node `fs`. Do not plan on muxing or HLS→MP4 conversion.
  **Update:** a static ffmpeg build (essentials) was downloaded to
  `C:\Users\Islam\AppData\Local\Temp\opencode\ffmpegbin\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe` and is
  installed and working (v9.1). It can remux HLS/master playlists to MP4 directly, including AES-128
  (1vid) and `-c copy`. Use it when an HLS source is the only one left (`ffmpeg -i <m3u8> -c copy out.mp4`).
  Re-download if missing: `curl.exe -L -o ffmpeg.zip https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip` then extract.

---

## Communication

- Reply in **Arabic**.
- Report: folder path, table of files (episode, size, duration, bitrate, mode), plus:
  - episodes that are genuinely unavailable and why,
  - quality limitations (e.g. `o` missing → `n` used, or `l` used),
  - the final counts (`done / total`).

---

## ملخص بالعربي (للمستخدم)

- بمجرد ما تبعت لينك (أو أكتر) اشتغل أوتوماتيك: `node G:\series-movie-downloader\auto_download.js "<اللينك>"`
- الناتج: فولدر واحد على الديسكتوب (`مسلسلات` لو أكتر من مسلسل، أو اسم المسلسل لو واحد)،
  وجواه فولدر لكل مسلسل، وجوه كل فولدر كل الحلقات بصيغة `{الاسم} - S01E01.mp4`.
- كل الحلقات بتتحمل في نفس الوقت (بلا حد أقصى)، والروابط بتتجاب في عملية منفصلة عشان السيرفر
  بيحدّ الطلبات.
- أعلى جودة متاحة: `o` ثم `n` ثم `l` — وفي الغالب `o` مش موجود فالنتيجة `n` (~350–470 kbps).
- الملفات بتتحقق (حجم/مدة/بنية MP4) قبل التقرير، وأي حلقة مش موجودة بجد بتتقال صريح.
- مفيش أسئلة ولا تأكيدات — التنفيذ والتقرير بالعربي.

