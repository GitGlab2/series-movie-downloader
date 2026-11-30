#!/usr/bin/env node
/**
 * Parallel downloader.
 *
 * Downloads every episode listed in queue.json using the direct MP4 links that
 * links_fetcher.js writes into links_multi.json.  All episodes run concurrently
 * (bounded by DL_WORKERS) with resume support; links that fail are dropped from
 * the cache so the fetcher can refresh them.
 *
 * Usage: DL_WORKERS=30 node multi_downloader.js [queue.json]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const QUEUE_FILE = path.resolve(process.argv[2] || path.join(__dirname, 'queue.json'));
const BASE = process.env.SERIES_DOWNLOADER_HOME || 'C:\\Users\\Islam\\Desktop';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const CACHE_FILE = path.join(BASE, process.env.LINKS_CACHE || 'links_multi.json');
const STATUS_FILE = path.join(BASE, process.env.FETCHER_STATUS || 'fetcher_status.json');
const RESULTS_FILE = path.join(BASE, process.env.RESULTS_FILE || 'multi_results.json');
const RAW_WORKERS = parseInt(process.env.DL_WORKERS || '0', 10);
const WORKERS = RAW_WORKERS > 0 ? RAW_WORKERS : Number.MAX_SAFE_INTEGER; // 0 = all at once
const FLAT = process.env.FLAT === '1'; // all files directly in BASE (one folder)
const IDLE_STOP_MS = parseInt(process.env.DL_IDLE_MS || '600000', 10); // stop when nothing moves for this long
const LINK_TTL = 6 * 60 * 60 * 1000;

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function safeName(s) { return s.replace(/[\\/:*?"<>|]/g, '_').trim(); }

// ---------- cache ----------
function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; }
}
function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch (e) { return null; }
}
function dropLink(key) {
  const c = readCache();
  if (c[key]) { delete c[key]; fs.writeFileSync(CACHE_FILE + '.tmp', JSON.stringify(c, null, 1), 'utf8'); fs.renameSync(CACHE_FILE + '.tmp', CACHE_FILE); }
}

// ---------- mp4 ----------
function findBox(fd, fileSize, wanted) {
  let pos = 0;
  while (pos + 8 <= fileSize) {
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, pos);
    if (n < 8) break;
    let size = buf.readUInt32BE(0);
    const type = buf.toString('latin1', 4, 8);
    if (size === 1 && n >= 16) size = Number(buf.readBigUInt64BE(8));
    if (size === 0) size = fileSize - pos;
    if (size < 8) break;
    if (type === wanted) return { pos, size };
    pos += size;
  }
  return null;
}
function mp4Duration(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const moov = findBox(fd, size, 'moov');
    if (!moov) {
      // moov may sit at the end of the file: scan the tail for the atom header
      const tailLen = Math.min(size, 16 * 1024 * 1024);
      const tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, size - tailLen);
      const idx = tail.lastIndexOf('moov');
      if (idx >= 4) {
        const boxStart = idx - 4;
        let boxSize = tail.readUInt32BE(boxStart);
        if (boxSize === 0 || boxStart + boxSize > tailLen) boxSize = tailLen - boxStart;
        const data = Buffer.alloc(boxSize);
        fs.readSync(fd, data, 0, boxSize, size - tailLen + boxStart);
        fs.closeSync(fd);
        return durationFromMoov(data);
      }
      fs.closeSync(fd);
      return 0;
    }
    const data = Buffer.alloc(moov.size);
    fs.readSync(fd, data, 0, moov.size, moov.pos);
    fs.closeSync(fd);
    return durationFromMoov(data);
  } catch (e) { return 0; }
}

function durationFromMoov(data) {
  try {
    let off = 8; // skip the moov header
    while (off + 8 <= data.length) {
      let s = data.readUInt32BE(off);
      const t = data.toString('latin1', off + 4, off + 8);
      if (s === 1) s = Number(data.readBigUInt64BE(off + 8));
      if (s < 8) break;
      if (t === 'mvhd') {
        // v0: [ver/flags 4][created 4][modified 4][timescale 4][duration 4]
        // v1: [ver/flags 4][created 8][modified 8][timescale 4][duration 8]
        const v = data[off + 8];
        if (v === 1) {
          const ts = data.readUInt32BE(off + 28);
          const dur = Number(data.readBigUInt64BE(off + 32));
          return ts ? dur / ts : 0;
        }
        const ts = data.readUInt32BE(off + 20);
        const dur = data.readUInt32BE(off + 24);
        return ts ? dur / ts : 0;
      }
      off += s;
    }
    return 0;
  } catch (e) { return 0; }
}

function curlHead(url) {
  try {
    const out = execFileSync('curl.exe', ['-s', '-L', '-g', '-I', '-A', UA, '--max-time', '40', encodeURI(url)], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
    const m = out.match(/content-length:\s*(\d+)/i);
    return m ? parseInt(m[1], 10) : 0;
  } catch (e) { return 0; }
}
function runCurl(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('curl.exe', args, { stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve(); else reject(new Error(`curl exit ${signal || code}`));
    });
  });
}

async function downloadOne(t) {
  const dir = FLAT ? BASE : path.join(BASE, safeName(t.series));
  fs.mkdirSync(dir, { recursive: true });
  const dest = t.movie
    ? path.join(dir, `${safeName(t.series)}.mp4`)
    : path.join(dir, `${safeName(t.series)} - S01E${String(t.ep).padStart(2, '0')}.mp4`);
  const tag = `[${t.series} E${String(t.ep).padStart(2, '0')}]`;

  if (fs.existsSync(dest)) {
    const st = fs.statSync(dest);
    if (st.size > 1024 * 1024 && mp4Duration(dest) > 60) return { ok: true, skipped: true, dest, size: st.size };
  }

  const partial = `${dest}.part`;
  const head = curlHead(t.link);
  log(tag, `start (${t.mode})${head ? ' ~' + Math.round(head / 1048576) + ' MB' : ''}`);
  const started = Date.now();
  try {
    await runCurl(['-f', '-s', '-S', '-L', '-g', '-C', '-',
      '--connect-timeout', '20', '--speed-time', '90', '--speed-limit', '1024',
      '--retry', '6', '--retry-delay', '5', '--retry-all-errors',
      '-A', UA, '-o', partial, encodeURI(t.link)]);
  } catch (e) {
    const cur = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
    log(tag, `curl failed (${e.message}) at ${(cur / 1048576).toFixed(1)} MB`);
    if (cur < 1024 * 1024) { try { fs.unlinkSync(partial); } catch (_) {} }
    return { ok: false, error: e.message, dest };
  }
  const size = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
  if (head && size !== head) {
    log(tag, `size mismatch ${size} != ${head}`);
    if (size > head || size < 1024 * 1024) { try { fs.unlinkSync(partial); } catch (_) {} }
    return { ok: false, error: 'size mismatch', dest };
  }
  const dur = mp4Duration(partial);
  if (!dur) { log(tag, 'WARNING: no duration'); }
  try { fs.unlinkSync(dest); } catch (_) {}
  fs.renameSync(partial, dest);
  log(tag, `DONE ${(size / 1048576).toFixed(1)} MB | ${(dur / 60).toFixed(1)} min | ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return { ok: true, dest, size, dur };
}

// ---------- main ----------
(async () => {
  const queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
  fs.mkdirSync(BASE, { recursive: true });
  const tasks = [];
  for (const s of queue.series) for (const ep of s.episodes) tasks.push({ series: s.title, movie: !!s.movie, ...ep });
  log(`episodes: ${tasks.length} | concurrent downloads: ${WORKERS}`);

  const state = new Map(); // key -> { status, attempts }
  for (const t of tasks) state.set(`${t.series}|${t.ep}`, { status: 'pending', attempts: 0 });

  const running = new Map();
  const results = [];
  let lastProgressLog = Date.now();
  let lastActivity = Date.now();
  let lastCacheMtime = 0;

  const pick = () => {
    const cache = readCache();
    for (const t of tasks) {
      if (running.size >= WORKERS) return;
      const key = `${t.series}|${t.ep}`;
      const st = state.get(key);
      if (st.status !== 'pending') continue;
      const c = cache[key];
      if (!c || !c.link) continue;
      if (Date.now() - (c.acquiredAt || 0) > LINK_TTL) { st.status = 'pending'; continue; }
      st.status = 'running';
      running.set(key, (async () => {
        let res;
        try { res = await downloadOne({ ...t, link: c.link, mode: c.mode }); }
        catch (e) { res = { ok: false, error: e.message }; }
        running.delete(key);
        if (res.ok) {
          st.status = 'done';
          lastActivity = Date.now();
          results.push({ series: t.series, ep: t.ep, ...res });
        } else {
          st.attempts++;
          // invalidate the link so the fetcher can refresh it, then retry
          if (st.attempts >= 4) { st.status = 'failed'; results.push({ series: t.series, ep: t.ep, ok: false, error: res.error }); }
          else { dropLink(key); st.status = 'pending'; }
        }
      })());
    }
  };

  for (;;) {
    try {
      const cm = fs.statSync(CACHE_FILE).mtimeMs;
      if (cm !== lastCacheMtime) { lastCacheMtime = cm; lastActivity = Date.now(); }
    } catch (e) { /* cache not written yet */ }
    pick();
    if (Date.now() - lastProgressLog > 60000) {
      lastProgressLog = Date.now();
      const counts = {};
      for (const v of state.values()) counts[v.status] = (counts[v.status] || 0) + 1;
      const bytes = [...running.keys()].reduce((sum, k) => {
        const t = tasks.find((x) => `${x.series}|${x.ep}` === k);
        const dir = FLAT ? BASE : path.join(BASE, safeName(t.series));
        const base = t.movie ? `${safeName(t.series)}.mp4` : `${safeName(t.series)} - S01E${String(t.ep).padStart(2, '0')}.mp4`;
        const p = path.join(dir, base + '.part');
        try { return sum + fs.statSync(p).size; } catch (e) { return sum; }
      }, 0);
      log(`progress ${JSON.stringify(counts)} active=${running.size} in-flight=${(bytes / 1048576).toFixed(0)}MB`);
    }
    if (running.size === 0) {
      const counts = {};
      for (const v of state.values()) counts[v.status] = (counts[v.status] || 0) + 1;
      if (!counts.pending) break;
      const status = readStatus();
      const cache = readCache();
      const haveLink = tasks.some((t) => {
        const k = `${t.series}|${t.ep}`;
        return state.get(k).status === 'pending' && cache[k] && cache[k].link;
      });
      if (status && status.done && !haveLink) break;
      if (!haveLink && Date.now() - lastActivity > IDLE_STOP_MS) {
        log('no links available and fetcher idle -> stopping');
        break;
      }
      await wait(3000);
      continue;
    }
    await wait(1500);
  }

  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  log(`\n=== DONE: ${ok.length}/${tasks.length} ok, ${failed.length} failed ===`);
  for (const f of failed) log(`FAILED ${f.series} E${f.ep}: ${f.error}`);
  fs.writeFileSync(RESULTS_FILE, JSON.stringify(results, null, 1), 'utf8');
  process.exit(failed.length ? 2 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
