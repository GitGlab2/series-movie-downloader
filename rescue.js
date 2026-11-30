#!/usr/bin/env node
/**
 * rescue.js — last-resort episode rescue for the series downloader.
 *
 * For episodes whose vidspeed copy is gone, the `downloads.php` page of cimalight (or the
 * `watch.php` embed) usually still points at an anafast.org / vidoba.org / vidspeed.org file.
 * Those hosts run the same XFileSharing engine, so the vidspeed GET/POST dance works verbatim.
 *
 * Usage:
 *   node rescue.js jobs.json            # resolve links (o -> n -> l) and download in parallel
 *   node rescue.js jobs.json --links    # resolve only, print the direct URLs
 *
 * jobs.json:
 *   [{ "series": "ميدتيرم", "ep": 17, "host": "anafast.org", "code": "ljik7xwn9v4f" }]
 *
 * Notes:
 *  - "Security error" on POST is the normal throttle: retried with a cookie jar and backoff.
 *  - "No such file" is permanent (NOFILE); "This version is not available" means try the next mode.
 *  - Cloudflare hosts are pinned to a reachable edge (system DNS flakes out under load).
 */
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const EDGE = process.env.CF_EDGE || '104.21.78.81';
const HOME = process.env.SERIES_DOWNLOADER_HOME || 'C:\\Users\\Islam\\Desktop\\مسلسلات';
const MODES = (process.env.MODES || 'o,n,l').split(',');
const LINKS_ONLY = process.argv.includes('--links');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));

function req(host, jar, url, opts = {}) {
  const args = ['-sS', '-L', '-g', '-A', UA, '--max-time', '60', '-b', jar, '-c', jar,
    '--resolve', `${host}:443:${EDGE}`, '-e', opts.ref || `https://${host}/`];
  if (opts.data) args.push('-X', 'POST', '--data', opts.data);
  args.push(url);
  try { return execFileSync('curl.exe', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
  catch (e) { return ''; }
}

function resolve(job) {
  const jar = path.join(__dirname, '.state', `jar_${job.host.replace(/\W/g, '_')}.txt`);
  fs.mkdirSync(path.dirname(jar), { recursive: true });
  for (const mode of MODES) {
    const pageUrl = `https://${job.host}/d/${job.code}_${mode}`;
    const page = req(job.host, jar, pageUrl);
    if (!page) continue;
    if (/No such file|File Not Found|file was deleted/i.test(page)) return { error: 'NOFILE' };
    if (/not available for this video/i.test(page)) continue;
    let hash = (page.match(/name="hash"\s+value="([^"]+)"/) || [])[1];
    if (!hash) continue;
    const dims = (page.match(/(\d{3,4})x(\d{3,4})/) || [])[0] || '';
    const size = ((page.match(/(\d+(?:\.\d+)?)\s*(MB|GB)/i) || []).slice(0, 2).join(' ')) || '';
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) sleep(6000 * attempt);
      const body = req(job.host, jar, pageUrl, {
        ref: pageUrl, data: `op=download_orig&id=${job.code}&mode=${mode}&hash=${hash}`,
      });
      const mp4 = (body.match(/https?:\/\/[^"'\s<>]+?\.mp4[^"'\s<>]*/i) || [])[0];
      if (mp4) return { url: mp4, mode, dims, size };
      const nh = (body.match(/name="hash"\s+value="([^"]+)"/) || [])[1];
      if (nh && nh !== hash) hash = nh;
    }
  }
  return { error: 'NOTHING' };
}

function download(job, link) {
  return new Promise((resolveP) => {
    const dir = path.join(HOME, job.series);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${job.series} - S01E${String(job.ep).padStart(2, '0')}.mp4`);
    const tag = `[${job.series} E${job.ep}]`;
    if (fs.existsSync(dest)) {
      const size = fs.statSync(dest).size;
      if (size > 20 * 1024 * 1024) { console.log(tag, 'exists', (size / 1048576).toFixed(1), 'MB'); return resolveP(); }
      fs.unlinkSync(dest);
    }
    const part = dest + '.part';
    const child = spawn('curl.exe', ['-f', '-s', '-S', '-L', '-g', '-C', '-', '--connect-timeout', '25',
      '--speed-time', '120', '--speed-limit', '2048', '--retry', '8', '--retry-delay', '5', '--retry-all-errors',
      '-A', UA, '-e', `https://${job.host}/`, '-o', part, link.url], { stdio: 'ignore' });
    child.on('close', (code) => {
      if (code === 0 && fs.existsSync(part)) {
        fs.renameSync(part, dest);
        console.log(tag, `DONE ${(fs.statSync(dest).size / 1048576).toFixed(1)} MB (${link.mode} ${link.dims} ${link.size})`);
      } else {
        const mb = fs.existsSync(part) ? (fs.statSync(part).size / 1048576).toFixed(1) : '0';
        console.log(tag, 'FAIL', 'exit=' + code, 'partial=' + mb + 'MB');
      }
      resolveP();
    });
  });
}

(async () => {
  const work = [];
  for (const job of jobs) {
    const link = resolve(job);
    if (link.error) { console.log(`[${job.series} E${job.ep}] ${job.host}/${job.code}: ${link.error}`); continue; }
    console.log(`[${job.series} E${job.ep}] ${job.host}/${job.code}: ${link.mode} ${link.dims} ${link.size}`);
    console.log('   ' + link.url);
    work.push({ job, link });
    sleep(3000);
  }
  if (LINKS_ONLY) return;
  await Promise.all(work.map((w) => download(w.job, w.link)));
  console.log('rescue done');
})();
