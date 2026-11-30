// HLS downloader for iegybest.cimawbas.tv (vipserver.liiivideo.com)
// Usage: node hls_download.js [seriesFilter] [epFilter]
//   seriesFilter: optional substring of series title (Arabic)
//   epFilter: optional episode number to download only that one
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const DEST_ROOT = 'C:\\Users\\Islam\\Desktop\\New folder\\downloads';
const BASE = 'https://iegybest.cimawbas.tv';

const SERIES = [
  {
    title: 'ظلم المصطبة',
    episodes: [
      [1, '6323413bd'], [2, '1896d4c21'], [3, 'c90c5710b'], [4, '398fda553'], [5, '0feeb3482'],
      [6, 'f5ed49d7a'], [7, 'ce94e39d5'], [8, 'ded4fad1b'], [9, '961bceee8'], [10, '34f2b8da7'],
      [11, 'bbf6a64f1'], [12, '04e21247d'], [13, '02f54f348'], [14, 'cd300634e'], [15, '80fe41acf'],
    ],
  },
  {
    title: 'برغم القانون',
    episodes: [
      [1, '293991e4a'], [2, '64cc62b46'], [3, '312dda842'], [4, '49eea7103'], [5, 'b89edfcfa'],
      [6, '7846525f5'], [7, 'c26a895ba'], [8, '39eb1fefe'], [9, '62d557711'], [10, 'b4292f43c'],
      [11, '38b18deb4'], [12, 'ef13649a8'], [13, '2db57a3b7'], [14, '421de869a'], [15, '580f7e644'],
      [16, '4154313fb'], [17, '7ccf0ce03'], [18, 'b244e62fb'], [19, '0795c3492'], [20, '3a8dd2126'],
      [21, '939d04cb4'], [22, '53063e90e'], [23, '5de320893'], [24, '1374cba14'], [25, '706b353ef'],
      [26, '1affdf357'], [27, '0ea874907'], [28, '60e1dd6f1'], [29, '4c28fc01d'], [30, 'c06a121b2'],
    ],
  },
  {
    title: 'قهوة المحطة',
    episodes: [
      [1, 'ecacecde3'], [2, 'c8750144b'], [3, '4d8d33577'], [4, 'a34814dd2'], [5, 'e067fdeca'],
      [6, 'd68aca1bb'], [7, '319261b01'], [8, '71e031e27'], [9, '1489aec23'], [10, '78433b016'],
      [11, '754a7b19a'], [12, '7980f751b'], [13, '5d6b71f2e'], [14, '743caa8c7'], [15, '23d023dd5'],
    ],
  },
];

const seriesFilter = process.argv[2] || '';
const epFilter = process.argv[3] ? parseInt(process.argv[3], 10) : null;

function httpGet(url, referer, destFile) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http:') ? http : https;
    const req = mod.get(url, {
      headers: {
        'User-Agent': UA,
        'Referer': referer || BASE + '/',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeout: 180000,
    }, (res) => {
      // follow redirects
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).href;
        return httpGet(next, referer, destFile).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
      }
      if (destFile) {
        const out = fs.createWriteStream(destFile);
        const expected = parseInt(res.headers['content-length'] || '0', 10);
        let written = 0;
        res.on('data', (chunk) => { written += chunk.length; });
        res.pipe(out);
        res.on('error', (e) => { out.destroy(); fs.unlink(destFile, () => reject(e)); });
        out.on('error', reject);
        out.on('finish', () => out.close(() => {
          // Integrity: response must be complete and match Content-Length
          if (!res.complete) return fs.unlink(destFile, () => reject(new Error('truncated response (res.complete=false)')));
          if (expected && written !== expected) return fs.unlink(destFile, () => reject(new Error('truncated response: got ' + written + ' of ' + expected + ' bytes')));
          resolve(destFile);
        }));
      } else {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { body += d; });
        res.on('end', () => resolve(body));
        res.on('error', reject);
      }
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

function httpHead(url, referer) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http:') ? http : https;
    const req = mod.request(url, { method: 'HEAD', headers: { 'User-Agent': UA, 'Referer': referer || BASE + '/' }, timeout: 60000 }, (res) => {
      res.resume();
      if (res.statusCode !== 200) return reject(new Error('HEAD HTTP ' + res.statusCode));
      resolve(parseInt(res.headers['content-length'] || '0', 10));
    });
    req.on('timeout', () => req.destroy(new Error('HEAD timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function fetchText(url, referer, retries = 5) {
  for (let i = 0; i < retries; i++) {
    try { return await httpGet(url, referer, null); }
    catch (e) { if (i === retries - 1) throw e; await new Promise(r => setTimeout(r, 4000 * (i + 1))); }
  }
}

async function downloadFile(url, referer, dest, retries = 5) {
  for (let i = 0; i < retries; i++) {
    try {
      // Reuse cache from this (integrity-checked) run: segments are only kept if
      // response was complete, byte count matched Content-Length and first byte is 0x47.
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) {
        const first = Buffer.alloc(1);
        const fd = fs.openSync(dest, 'r');
        fs.readSync(fd, first, 0, 1, 0);
        fs.closeSync(fd);
        if (first[0] === 0x47) return dest;
        fs.unlinkSync(dest);
      }
      await httpGet(url, referer, dest);
      // TS segments must start with 0x47
      const first = Buffer.alloc(1);
      const fd = fs.openSync(dest, 'r');
      fs.readSync(fd, first, 0, 1, 0);
      fs.closeSync(fd);
      if (first[0] !== 0x47) throw new Error('not a TS segment (first byte 0x' + first[0].toString(16) + ')');
      if (fs.statSync(dest).size < 1000) throw new Error('segment too small');
      return dest;
    } catch (e) {
      try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch (e2) {}
      if (i === retries - 1) throw e;
      await new Promise(r => setTimeout(r, 3000 * (i + 1)));
    }
  }
}

// Decode Dean Edwards packer (eval(function(p,a,c,k,e,d){...}('p',a,c,'k|...'.split('|'))))
function unpack(html) {
  const start = html.indexOf("}('");
  if (start < 0) throw new Error('packer payload not found');
  let i = start + 3, p = '';
  while (i < html.length) {
    const ch = html[i];
    if (ch === '\\') { p += html[i + 1]; i += 2; continue; }
    if (ch === "'") { i++; break; }
    p += ch; i++;
  }
  const rest = html.slice(i);
  const m = rest.match(/^,(\d+),(\d+),'((?:[^'\\]|\\.)*)'\.split/);
  if (!m) throw new Error('packer tail not found: ' + JSON.stringify(rest.slice(0, 120)));
  const a = parseInt(m[1], 10);
  const c = parseInt(m[2], 10);
  const k = m[3].split('|');
  let out = p;
  let n = c;
  while (n--) {
    if (k[n]) out = out.replace(new RegExp('\\b' + n.toString(a) + '\\b', 'g'), k[n]);
  }
  return out;
}

function parseM3u8(content) {
  const lines = content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const streams = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bw = (lines[i].match(/BANDWIDTH=(\d+)/) || [0, 0])[1];
      const uri = lines[i + 1];
      if (uri && !uri.startsWith('#')) streams.push({ bandwidth: parseInt(bw, 10), uri });
    }
  }
  const segments = [];
  for (const l of lines) {
    if (!l.startsWith('#')) segments.push(l);
  }
  return { streams, segments };
}

async function getHighestQualityMaster(masterUrl, referer) {
  const body = await fetchText(masterUrl, referer);
  const { streams } = parseM3u8(body);
  if (!streams.length) return masterUrl; // already a media playlist
  streams.sort((x, y) => y.bandwidth - x.bandwidth);
  const best = streams[0];
  console.log('    qualities: ' + streams.map(s => (s.bandwidth / 1000).toFixed(0) + 'k').join(', ') + ' -> picking ' + (best.bandwidth / 1000).toFixed(0) + 'k');
  return new URL(best.uri, masterUrl).href;
}

async function mapLimit(items, limit, fn) {  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const cur = idx++;
      if (cur >= items.length) break;
      results[cur] = await fn(items[cur], cur);
    }
  });
  await Promise.all(workers);
  return results;
}

async function processEpisode(seriesTitle, epNum, vid) {
  const epName = seriesTitle + ' - S01E' + String(epNum).padStart(2, '0');
  const destDir = path.join(DEST_ROOT, seriesTitle);
  const finalFile = path.join(destDir, epName + '.mp4');
  const cacheDir = path.join(destDir, '.hls_cache', 'S01E' + String(epNum).padStart(2, '0'));
  fs.mkdirSync(cacheDir, { recursive: true });

  if (fs.existsSync(finalFile) && fs.statSync(finalFile).size > 10 * 1024 * 1024) {
    console.log('[skip] ' + epName + ' already exists');
    return { ep: epNum, status: 'skipped' };
  }

  console.log('[ep ' + epNum + '] resolving play page for vid=' + vid);
  const playUrl = BASE + '/play.php?vid=' + vid;
  const watchUrl = BASE + '/watch.php?vid=' + vid;
  const playHtml = await fetchText(playUrl, watchUrl);

  const embedMatch = playHtml.match(/https?:\/\/vipserver\.liiivideo\.com\/embed-[A-Za-z0-9]+\.html/)
    || playHtml.match(/https?:\/\/[^'"\s<>]*\.liiivideo\.com\/embed[^'"\s<>]*\.html/);
  if (!embedMatch) {
    // fallback: movearnpre embed
    const alt = playHtml.match(/https?:\/\/movearnpre\.com\/embed\/[A-Za-z0-9]+/);
    throw new Error('no liiivideo embed found in play page' + (alt ? ' (movearnpre alternative exists but host unreachable)' : ''));
  }
  const embedUrl = embedMatch[0];
  console.log('    embed: ' + embedUrl);

  const embedHtml = await fetchText(embedUrl, playUrl);
  const unpacked = unpack(embedHtml);
  const fileMatch = unpacked.match(/file:"([^"]+)"/);
  if (!fileMatch) throw new Error('no file: URL in unpacked player config');
  const masterUrl = new URL(fileMatch[1], embedUrl).href;
  console.log('    master: ' + masterUrl.split('?')[0]);

  const variantUrl = await getHighestQualityMaster(masterUrl, embedUrl);
  const variantBody = await fetchText(variantUrl, embedUrl);
  const { segments } = parseM3u8(variantBody);
  if (!segments.length) throw new Error('no segments in variant playlist');
  console.log('    ' + segments.length + ' segments');

  // download segments
  let done = 0;
  const SEG_CONCURRENCY = parseInt(process.env.SEG_CONCURRENCY || '6', 10);
  const segFiles = await mapLimit(segments, SEG_CONCURRENCY, async (seg, i) => {
    const segUrl = new URL(seg, variantUrl).href;
    const segPath = path.join(cacheDir, 'seg-' + String(i).padStart(5, '0') + '.ts');
    await downloadFile(segUrl, embedUrl, segPath);
    done++;
    if (done % 25 === 0 || done === segments.length) console.log('    [' + epName + '] seg ' + done + '/' + segments.length);
    return segPath;
  });

  // concatenate
  console.log('    joining -> ' + finalFile);
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(finalFile);
    out.on('error', reject);
    out.on('finish', resolve);
    (async () => {
      for (const f of segFiles) {
        await new Promise((res, rej) => {
          const rs = fs.createReadStream(f);
          rs.on('error', rej);
          rs.on('end', res);
          rs.pipe(out, { end: false });
        });
      }
      out.end();
    })().catch(reject);
  });

  const sizeMB = (fs.statSync(finalFile).size / 1024 / 1024).toFixed(1);
  console.log('[done] ' + epName + '.mp4 (' + sizeMB + ' MB)');

  // cleanup cache on success
  try { fs.rmSync(cacheDir, { recursive: true, force: true }); } catch (e) {}
  return { ep: epNum, status: 'ok', sizeMB };
}

(async () => {
  // Build the full work list (both series)
  const work = [];
  for (const s of SERIES) {
    if (seriesFilter && !s.title.includes(seriesFilter)) continue;
    for (const [ep, vid] of s.episodes) {
      if (epFilter && ep !== epFilter) continue;
      work.push({ s, ep, vid });
    }
  }
  // Episodes download in PARALLEL - all of them at once (not sequentially)
  const EP_CONCURRENCY = parseInt(process.env.EP_CONCURRENCY || String(work.length), 10);
  console.log('Starting parallel download: ' + work.length + ' episodes, ALL in parallel, ' + (process.env.SEG_CONCURRENCY || '6') + ' segments per episode');
  const results = await mapLimit(work, EP_CONCURRENCY, async ({ s, ep, vid }) => {
    try {
      return await processEpisode(s.title, ep, vid);
    } catch (e) {
      console.error('[FAIL] ' + s.title + ' E' + ep + ': ' + e.message);
      return { ep, series: s.title, status: 'fail: ' + e.message };
    }
  });
  console.log('\n===== SUMMARY =====');
  for (const r of results) console.log(JSON.stringify(r));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
