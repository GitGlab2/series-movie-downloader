#!/usr/bin/env node
/**
 * Verifies downloaded episodes: MP4 box structure, duration from moov/mvhd,
 * stsz/mdat consistency, and bitrate sanity.
 *
 * Usage: node verify_downloads.js [root]
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] || path.join(process.env.SERIES_DOWNLOADER_HOME || 'C:\\Users\\Islam\\Desktop\\New folder', 'downloads');

function walkBoxes(buf, start, end, depth, out) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let header = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(pos + 8)); header = 16; }
    if (size === 0) size = end - pos;
    if (size < header || pos + size > end) break;
    out.push({ type, pos, size, header, depth });
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'udta', 'mvex'].includes(type)) {
      walkBoxes(buf, pos + header, pos + size, depth + 1, out);
    }
    pos += size;
  }
}

function topBoxes(fd, fileSize) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= fileSize) {
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, pos);
    if (n < 8) break;
    let size = buf.readUInt32BE(0);
    const type = buf.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(8)); header = 16; }
    if (size === 0) size = fileSize - pos;
    if (size < header) break;
    out.push({ type, pos, size, header, depth: 0 });
    pos += size;
  }
  return out;
}

function analyze(file) {
  const fd = fs.openSync(file, 'r');
  const fileSize = fs.fstatSync(fd).size;
  const top = topBoxes(fd, fileSize);
  const moovTop = top.find((b) => b.type === 'moov');
  let duration = 0;
  let stszTotal = 0;
  let mdhdDur = 0;
  let mdatSize = 0;
  const mdatTop = top.find((b) => b.type === 'mdat');
  if (mdatTop) mdatSize = mdatTop.size;
  if (moovTop) {
    const mbuf = Buffer.alloc(moovTop.size);
    fs.readSync(fd, mbuf, 0, moovTop.size, moovTop.pos);
    const boxes = [];
    walkBoxes(mbuf, 0, mbuf.length, 0, boxes);
    const mvhd = boxes.find((b) => b.type === 'mvhd');
    if (mvhd) {
      const o = mvhd.pos + mvhd.header;
      const v = mbuf[o];
      if (v === 1) {
        const ts = mbuf.readUInt32BE(o + 20);
        const dur = Number(mbuf.readBigUInt64BE(o + 24));
        duration = ts ? dur / ts : 0;
      } else {
        const ts = mbuf.readUInt32BE(o + 12);
        const dur = mbuf.readUInt32BE(o + 16);
        duration = ts ? dur / ts : 0;
      }
    }
    const mdhd = boxes.find((b) => b.type === 'mdhd');
    if (mdhd) {
      const o = mdhd.pos + mdhd.header;
      const v = mbuf[o];
      if (v === 1) {
        const ts = mbuf.readUInt32BE(o + 20);
        mdhdDur = ts ? Number(mbuf.readBigUInt64BE(o + 24)) / ts : 0;
      } else {
        const ts = mbuf.readUInt32BE(o + 12);
        mdhdDur = ts ? mbuf.readUInt32BE(o + 16) / ts : 0;
      }
    }
    for (const s of boxes.filter((b) => b.type === 'stsz')) {
      const o = s.pos + s.header;
      const sampleSize = mbuf.readUInt32BE(o + 4);
      const count = mbuf.readUInt32BE(o + 8);
      if (sampleSize) stszTotal += sampleSize * count;
      else for (let i = 0; i < count; i++) stszTotal += mbuf.readUInt32BE(o + 12 + i * 4);
    }
  }
  fs.closeSync(fd);
  const bitrate = duration ? (fileSize * 8) / duration : 0;
  return { fileSize, duration, mdhdDur, stszTotal, mdatSize, bitrate, top: top.map((b) => b.type) };
}

const rows = [];
for (const dir of fs.readdirSync(ROOT)) {
  const full = path.join(ROOT, dir);
  if (!fs.statSync(full).isDirectory()) continue;
  for (const f of fs.readdirSync(full)) {
    if (!f.toLowerCase().endsWith('.mp4')) continue;
    const p = path.join(full, f);
    const a = analyze(p);
    const mdatPayload = a.mdatSize ? a.mdatSize - 8 : 0;
    const mdatOk = mdatPayload > 0 && a.stszTotal > 0
      ? Math.abs(a.stszTotal - mdatPayload) < Math.max(4096, mdatPayload * 0.01)
      : null;
    rows.push({
      series: dir,
      file: f,
      mb: +(a.fileSize / 1048576).toFixed(1),
      min: +(a.duration / 60).toFixed(1),
      kbps: Math.round(a.bitrate / 1000),
      mdatOk,
      boxes: a.top.join(','),
    });
  }
}
rows.sort((x, y) => (x.series + x.file).localeCompare(y.series + y.file));
for (const r of rows) {
  console.log(`${r.series.padEnd(16)} ${r.file.padEnd(34)} ${String(r.mb).padStart(7)} MB ${String(r.min).padStart(6)} min ${String(r.kbps).padStart(5)} kbps mdat_ok=${r.mdatOk} [${r.boxes}]`);
}
console.log(`\ntotal files: ${rows.length}`);
const perSeries = {};
for (const r of rows) perSeries[r.series] = (perSeries[r.series] || 0) + 1;
console.log(JSON.stringify(perSeries, null, 1));
