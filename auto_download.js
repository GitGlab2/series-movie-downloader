#!/usr/bin/env node
/**
 * One-command entry point.
 *
 *   node auto_download.js "<video page link>" [more links...]
 *
 * 1. Detects series vs movie and the source site.
 * 2. Builds a queue (all episodes, or the single film).
 * 3. Creates a folder on the Desktop named after the content.
 * 4. Fetches direct links (links_fetcher.js) while downloading every episode at
 *    the same time (multi_downloader.js, DL_WORKERS=0 = unlimited).
 * 5. Verifies the files and prints an Arabic-friendly report.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = __dirname;
const DESKTOP = process.env.SERIES_DOWNLOADER_HOME || 'C:\\Users\\Islam\\Desktop';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function log(...a) { console.log(...a); }
function sleep(ms) { const s = Date.now(); while (Date.now() - s < ms) {} }
function curl(args) {
  return execFileSync('curl.exe', ['-f', '-s', '-S', '-L', '-g', '--compressed', '-A', UA,
    '-H', 'Accept-Language: ar,en;q=0.8', '--max-time', '60', ...args], { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
}
function fetchPage(url) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return curl([url]); } catch (e) { last = e; sleep(4000); }
  }
  throw last;
}

// ---------- parsing ----------
const SITES = [
  { match: /e\.cimalight\.co/i, source: 'cimalight', serverPage: (vid) => `https://e.cimalight.co/downloads.php?vid=${vid}` },
  { match: /yam\.ahwaktv\.net/i, source: 'yam', serverPage: (vid) => `https://yam.ahwaktv.net/see.php?vid=${vid}` },
  { match: /almeshkah\.net/i, source: 'almeshkah', serverPage: (vid) => `https://z1.almeshkah.net/play.php?vid=${vid}` },
];

function cleanTitle(raw) {
  let t = raw.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(مشاهدة|تحميل|مسلسل|فيلم|فيلم|انمي|أنمي)\s+/g, '');
  t = t.split(/\s*[-–|]\s*/)[0];            // drop site suffix
  t = t.split(/الحلقة\s*\d+/)[0];            // drop episode part
  t = t.replace(/\b(HD|FHD|SD|مدبلج|مترجم|كامل|اونلاين|أونلاين)\b/gi, '');
  return t.replace(/[\s\-–_:]+$/g, '').trim();
}

function parsePage(html, url, site) {
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
  const og = (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || [])[1] || '';
  const title = cleanTitle(og || titleTag) || 'محتوى';

  const anchors = [...html.matchAll(/<a\b[^>]*href=["']([^"']*(?:watch|play|video)\.php\?vid=([A-Za-z0-9]+))["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => ({
      vid: m[2],
      text: m[3].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    }));

  const episodes = new Map();
  for (const a of anchors) {
    const m = a.text.match(/الحلقة\s*(\d+)/) || a.text.match(/(\d+)\s*$/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (!n || episodes.has(n)) continue;
    episodes.set(n, { ep: n, source: site.source, vid: a.vid });
  }

  if (episodes.size === 0) {
    // single movie: use the vid from the URL we were given
    const m = url.match(/vid=([A-Za-z0-9]+)/);
    if (!m) return null;
    return { title, movie: true, episodes: [{ ep: 1, source: site.source, vid: m[1] }] };
  }
  const list = [...episodes.values()].sort((a, b) => a.ep - b.ep);
  return { title, movie: false, episodes: list };
}

function siteFor(url) {
  const s = SITES.find((x) => x.match.test(url));
  if (!s) throw new Error(`unsupported site: ${url}`);
  return s;
}

// ---------- main ----------
const urls = process.argv.slice(2).filter((a) => /^https?:\/\//i.test(a));
if (urls.length === 0) {
  console.error('usage: node auto_download.js "<link>" [more links...]');
  process.exit(1);
}

const series = [];
const byTitle = new Map();
for (const url of urls) {
  const site = siteFor(url);
  log(`\n[fetch] ${url}`);
  let parsed = null;
  try {
    const html = fetchPage(url);
    parsed = parsePage(html, url, site);
  } catch (e) {
    log('  ! page failed: ' + String(e.message).split('\n')[0].slice(0, 120));
  }
  if (!parsed) { log('  ! could not parse page, skipping'); continue; }
  log(`  title: ${parsed.title} | ${parsed.movie ? 'movie' : parsed.episodes.length + ' episodes'}`);
  const key = parsed.title;
  if (byTitle.has(key)) {
    // same series sent twice: merge episode lists, keep the first vid seen per episode
    const existing = byTitle.get(key);
    for (const ep of parsed.episodes) if (!existing.episodes.some((x) => x.ep === ep.ep)) existing.episodes.push(ep);
    existing.episodes.sort((a, b) => a.ep - b.ep);
  } else {
    byTitle.set(key, parsed);
    series.push(parsed);
  }
}
if (!series.length) { console.error('nothing to download'); process.exit(1); }

const queueFile = path.join(ROOT, 'queue_auto.json');
fs.writeFileSync(queueFile, JSON.stringify({ series }, null, 1), 'utf8');

const slug = series.map((s) => s.title.replace(/[^\p{L}\p{N}]+/gu, '_')).join('_').slice(0, 40) || 'run';
// one folder on the Desktop for the whole batch; all files go directly inside it
const batchName = series.length === 1 ? series[0].title : 'مسلسلات';
const BASE = path.join(DESKTOP, batchName);
fs.mkdirSync(path.join(BASE, '.state'), { recursive: true });
const env = {
  ...process.env,
  SERIES_DOWNLOADER_HOME: BASE,
  LINKS_CACHE: '.state/links_' + slug + '.json',
  FETCHER_STATUS: '.state/fetcher_' + slug + '.json',
  RESULTS_FILE: '.state/results_' + slug + '.json',
  DL_WORKERS: process.env.DL_WORKERS || '0',
};

log(`\n[plan] ${series.length} title(s), ${series.reduce((n, s) => n + s.episodes.length, 0)} file(s)`);
log(`[plan] output folder: ${BASE} (one sub-folder per title)`);
log('[plan] downloading everything concurrently (no worker cap)\n');

function run(script, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, script), queueFile], { env: { ...env, ...extraEnv }, stdio: 'inherit' });
    child.once('close', (code) => resolve(code));
  });
}

(async () => {
  // link fetcher and downloader run side by side: downloads start as links arrive
  const fetcher = run('links_fetcher.js');
  const downloader = run('multi_downloader.js');
  const [fCode, dCode] = await Promise.all([fetcher, downloader]);
  log(`\n[exit] fetcher=${fCode} downloader=${dCode}`);

  // second pass: retry episodes whose CDN request died on a DNS/network flake
  log('\n[retry] second pass for failed downloads (finished files are skipped)');
  await run('multi_downloader.js', { DL_IDLE_MS: '120000' });

  log('\n[verify]');
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'verify_downloads.js'), BASE], { encoding: 'utf8' });
    console.log(out);
  } catch (e) { console.log(String(e.stdout || e.message)); }
  process.exit(dCode === 0 ? 0 : 2);
})();
