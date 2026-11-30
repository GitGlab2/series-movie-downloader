#!/usr/bin/env node
/**
 * Link fetcher (separate process from the downloader).
 *
 * Walks queue.json, resolves each episode page to a vidspeed code, obtains a
 * direct MP4 URL and appends it to links_multi.json.  The downloader process
 * watches that file, so downloads can run at full parallelism while links are
 * still being acquired.
 *
 * Usage: node links_fetcher.js [queue.json]
 */
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const { execFileSync } = require('child_process');

const QUEUE_FILE = path.resolve(process.argv[2] || path.join(__dirname, 'queue.json'));
const BASE = process.env.SERIES_DOWNLOADER_HOME || 'C:\\Users\\Islam\\Desktop';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const VS_HOST = 'vidspeeds.org';
const JAR = path.join(require('os').tmpdir(), 'multi_vidspeed_cookies.txt');
const CACHE_FILE = path.join(BASE, process.env.LINKS_CACHE || 'links_multi.json');
const STATUS_FILE = path.join(BASE, process.env.FETCHER_STATUS || 'fetcher_status.json');
const LINK_TTL = 6 * 60 * 60 * 1000;

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

let EDGE_IP = null;
const HOST_IPS = new Map();
async function resolveEdge() {
  try {
    const ips = await dns.promises.resolve4('vidspeed.org');
    if (ips && ips.length) EDGE_IP = ips[0];
  } catch (e) { /* fall back to system DNS */ }
  log('vidspeed edge IP:', EDGE_IP || '(system DNS)');
  if (EDGE_IP) HOST_IPS.set('vidspeeds.org', EDGE_IP);
  // pin the content sites too: their DNS flakes out while many downloads run
  for (const h of ['yam.ahwaktv.net', 'e.cimalight.co', 'z1.almeshkah.net']) {
    try {
      const ips = await dns.promises.resolve4(h);
      if (ips && ips.length) HOST_IPS.set(h, ips[0]);
    } catch (e) { /* ignore */ }
  }
  log('pinned hosts:', [...HOST_IPS.entries()].map(([h, ip]) => `${h}=${ip}`).join(', '));
}
function resolveArgs(host) {
  const ip = HOST_IPS.get(host) || (host === 'vidspeeds.org' ? EDGE_IP : null);
  return ip ? ['--resolve', `${host}:443:${ip}`] : [];
}
function curlText(url, extra = [], host = null, timeout = 60) {
  let h = host;
  if (!h) { try { h = new URL(url).hostname; } catch (e) { h = null; } }
  const args = ['-f', '-s', '-S', '-L', '-g', '-A', UA, '-b', JAR, '-c', JAR, '--max-time', String(timeout)];
  if (h) args.push(...resolveArgs(h));
  args.push(...extra, url);
  return execFileSync('curl.exe', args, { encoding: 'utf8', maxBuffer: 30 * 1024 * 1024 });
}

function pageUrl(ep) {
  if (ep.source === 'cimalight') return `https://e.cimalight.co/downloads.php?vid=${ep.vid}`;
  if (ep.source === 'yam') return `https://yam.ahwaktv.net/see.php?vid=${ep.vid}`;
  if (ep.source === 'almeshkah') return `https://z1.almeshkah.net/play.php?vid=${ep.vid}`;
  throw new Error('unknown source ' + ep.source);
}
function fetchPage(url) {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try { return curlText(url); } catch (e) { lastErr = e; sleep(3000 * (i + 1)); }
  }
  throw lastErr;
}
function extractCode(html) {
  const m = html.match(/vidspeed\.org\/embed-([a-z0-9]+)\.html/i)
    || html.match(/vidspeed\.org\/d\/([a-z0-9]+)(?:_[onl])?\.html/i);
  return m ? m[1] : null;
}
function extractEpNum(html) {
  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const m = title.match(/الحلقة\s*(\d+)/);
  return { title, num: m ? parseInt(m[1], 10) : null };
}

function vsFetch(p, referer) {
  return curlText(`https://${VS_HOST}${p}`, referer ? ['-e', referer] : [], VS_HOST, 45);
}
function tryMode(code, mode, attempts) {
  const base = `https://${VS_HOST}/d/${code}_${mode}`;
  const referer = `https://${VS_HOST}/${code}`;
  let wait = 4000;
  for (let a = 0; a < attempts; a++) {
    try {
      const html = vsFetch(`/d/${code}_${mode}`, referer);
      const hash = (html.match(/name="hash"\s*value="([^"]+)"/) || [])[1];
      if (!hash) {
        if (/No such file/i.test(html)) return { status: 'nofile' };
        if (/This version is not available/i.test(html)) return { status: 'unavailable' };
        // transient page (throttle) -> retry
        sleep(wait); wait = Math.min(wait + 4000, 20000); continue;
      }
      const data = `op=download_orig&id=${code}&mode=${mode}&hash=${encodeURIComponent(hash)}`;
      const post = curlText(`https://${VS_HOST}/d/${code}_${mode}`, ['-X', 'POST', '-e', base,
        '-H', 'Content-Type: application/x-www-form-urlencoded', '-d', data], VS_HOST, 60);
      if (post.includes('Security error')) { sleep(wait); wait = Math.min(wait + 4000, 20000); continue; }
      const link = (post.match(/href="(https:\/\/[^"]+\.(?:mp4|mkv)[^"]*)"/i) || [])[1];
      if (!link) {
        if (/No such file/i.test(post)) return { status: 'nofile' };
        sleep(wait); wait = Math.min(wait + 4000, 20000); continue;
      }
      return { status: 'ok', link: link.replace(/&amp;/g, '&') };
    } catch (e) { sleep(wait); wait = Math.min(wait + 4000, 20000); }
  }
  return { status: 'ratelimited' };
}
function acquireLink(code) {
  let transient = false;
  for (const mode of ['o', 'n', 'l']) {
    const r = tryMode(code, mode, mode === 'o' ? 1 : 2);
    if (r.status === 'ok') return { link: r.link, mode };
    if (r.status === 'nofile') return { error: 'file deleted on vidspeed' };
    if (r.status === 'ratelimited') transient = true;
  }
  if (transient) {
    for (const mode of ['n', 'l']) {
      const r = tryMode(code, mode, 5);
      if (r.status === 'ok') return { link: r.link, mode };
      if (r.status === 'nofile') return { error: 'file deleted on vidspeed' };
    }
    return { error: 'rate limited' };
  }
  return { error: 'not stored on vidspeed' };
}

// ---------- mirror fallback (yam) ----------
const yamCache = new Map();
function yamSearch(title) {
  if (yamCache.has(title)) return yamCache.get(title);
  let list = [];
  try {
    const html = curlText(`https://yam.ahwaktv.net/search.php?keywords=${encodeURIComponent(title)}`);
    list = [...html.matchAll(/<a\b[^>]*href=["'][^"']*(?:watch|play)\.php\?vid=([A-Za-z0-9]+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => ({
        vid: m[1],
        text: m[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
      }))
      .filter((x) => x.text.includes(title));
  } catch (e) { /* ignore */ }
  yamCache.set(title, list);
  return list;
}
function yamVidFor(title, ep) {
  const list = yamSearch(title);
  const hit = list.find((x) => new RegExp(`الحلقة\\s*${ep}(\\D|$)`).test(x.text));
  return hit ? hit.vid : null;
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; }
}
function writeCache(c) {
  const tmp = CACHE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(c, null, 1), 'utf8');
  fs.renameSync(tmp, CACHE_FILE);
}
function writeStatus(s) {
  const tmp = STATUS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1), 'utf8');
  fs.renameSync(tmp, STATUS_FILE);
}

(async () => {
  const queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
  fs.mkdirSync(BASE, { recursive: true });
  await resolveEdge();

  const tasks = [];
  for (const s of queue.series) for (const ep of s.episodes) tasks.push({ series: s.title, ...ep });

  const cache = readCache();
  let pending = tasks.filter((t) => {
    const c = cache[`${t.series}|${t.ep}`];
    return !(c && c.link && Date.now() - (c.acquiredAt || 0) < LINK_TTL);
  });
  log(`tasks: ${tasks.length}, need link: ${pending.length}`);

  const blacklist = {}; // tasks whose page has no vidspeed code at all
  let cooldown = 60000;
  for (let pass = 0; pass < 8 && pending.length; pass++) {
    const still = [];
    for (const t of pending) {
      const key = `${t.series}|${t.ep}`;
      if (blacklist[key]) continue;
      const tag = `[${t.series} E${String(t.ep).padStart(2, '0')}]`;
      const PERMANENT = /deleted on vidspeed|not stored on vidspeed|no vidspeed code/;
      const tryPage = (url) => {
        const html = fetchPage(url);
        const code = extractCode(html);
        if (!code) return { error: 'no vidspeed code' };
        return acquireLink(code);
      };
      try {
        let r;
        try { r = tryPage(pageUrl(t)); }
        catch (e) { r = { error: 'page error: ' + String(e.message).slice(0, 80) }; }

        if (!r.link && t.source !== 'yam') {
          const altVid = yamVidFor(t.series, t.ep);
          if (altVid) {
            log(tag, `primary failed (${r.error}) -> yam mirror ${altVid}`);
            try {
              const r2 = tryPage(`https://yam.ahwaktv.net/see.php?vid=${altVid}`);
              if (r2.link) { r = r2; cache[key + '|alt'] = { vid: altVid }; }
            } catch (e) { /* keep primary error */ }
          }
        }

        if (r.link) {
          cache[key] = { link: r.link, mode: r.mode, acquiredAt: Date.now(), source: cache[key + '|alt'] ? 'yam' : t.source };
          writeCache(cache);
          log(tag, 'link ready (' + r.mode + ')');
        } else if (cache[key] && cache[key].link) {
          // never throw away a link we already have because of a transient failure
          log(tag, 'kept existing link (retry said:', r.error + ')');
        } else if (PERMANENT.test(r.error)) {
          cache[key] = { error: r.error };
          writeCache(cache);
          log(tag, 'unavailable:', r.error);
        } else {
          cache[key] = { error: r.error };
          writeCache(cache);
          log(tag, 'failed:', r.error);
          still.push(t);
        }
      } catch (e) {
        log(tag, 'page error:', String(e.message).slice(0, 100));
        still.push(t);
      }
      sleep(7000);
    }
    pending = still;
    writeStatus({ done: pending.length === 0, pending: pending.length, pass: pass + 1 });
    if (pending.length) {
      log(`${pending.length} left, cooling down ${Math.round(cooldown / 1000)}s`);
      sleep(cooldown);
      cooldown = Math.min(cooldown + 60000, 240000);
    }
  }

  const missing = tasks.filter((t) => {
    const c = cache[`${t.series}|${t.ep}`];
    return !(c && c.link);
  }).map((t) => `${t.series} E${t.ep}`);
  writeStatus({ done: true, pending: 0, missing });
  log(`finished. links missing: ${missing.length}${missing.length ? ' -> ' + missing.join(', ') : ''}`);
})().catch((e) => { console.error(e); process.exit(1); });
