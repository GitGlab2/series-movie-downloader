// Inspect MP4 top-level box layout from both ends and report duration/bitrate.
const fs = require('fs');

function boxes(buf, base) {
  const out = [];
  let p = 0;
  while (p + 8 <= buf.length) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (size === 1) { if (p + 16 > buf.length) break; size = Number(buf.readBigUInt64BE(p + 8)); }
    if (size < 8 || !/^[a-zA-Z0-9 ]{4}$/.test(type)) break;
    out.push({ type, size, offset: base + p });
    if (size === 0) break;
    p += size;
    if (out.length > 40) break;
  }
  return out;
}

function mvhdDuration(buf, start) {
  // buf starts at the box header of moov
  let p = 8;
  while (p + 8 <= buf.length) {
    const size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (type === 'mvhd') {
      const o = p + 8;
      const v = buf[o];
      if (v === 1) {
        const ts = buf.readUInt32BE(o + 20);
        return ts ? Number(buf.readBigUInt64BE(o + 24)) / ts : 0;
      }
      const ts = buf.readUInt32BE(o + 12);
      return ts ? buf.readUInt32BE(o + 16) / ts : 0;
    }
    if (size < 8) break;
    p += size;
  }
  return 0;
}

const file = process.argv[2];
const fd = fs.openSync(file, 'r');
const size = fs.fstatSync(fd).size;
const head = Buffer.alloc(Math.min(size, 8 * 1024 * 1024));
fs.readSync(fd, head, 0, head.length, 0);
console.log('size', (size / 1048576).toFixed(2), 'MB');
console.log('head boxes:', boxes(head, 0).map((b) => `${b.type}@${b.offset}+${b.size}`).join(' '));
const headMoov = boxes(head, 0).find((b) => b.type === 'moov');
if (headMoov) {
  const mb = Buffer.alloc(Math.min(headMoov.size, head.length - headMoov.offset));
  fs.readSync(fd, mb, 0, mb.length, headMoov.offset);
  const d = mvhdDuration(mb, 0);
  console.log('moov@head duration', (d / 60).toFixed(1), 'min', 'bitrate', Math.round(size * 8 / d / 1000), 'kbps');
} else {
  const tailLen = Math.min(size, 32 * 1024 * 1024);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  console.log('tail boxes (best effort):', boxes(tail, size - tailLen).map((b) => `${b.type}@${b.offset}`).join(' '));
  const i = tail.lastIndexOf('moov');
  console.log('moov found in tail at', i >= 0 ? size - tailLen + i - 4 : 'NO');
}
fs.closeSync(fd);
