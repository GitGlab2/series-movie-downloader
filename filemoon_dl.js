const https = require('https');
const fs = require('fs');
const crypto = require('crypto');

const CODE = 'ff7i6cwj6ydp';
const OUT = process.argv[2];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const BASE = 'https://filemoon.sx';

let cookies = '';
function req(method, path, bodyObj, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = bodyObj !== undefined && bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const r = https.request(BASE + path, {
      method,
      headers: {
        'User-Agent': UA,
        'Accept': 'application/json',
        'Referer': BASE + '/e/' + CODE,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(cookies ? { Cookie: cookies } : {}),
        ...(extraHeaders || {}),
      },
      timeout: 60000,
    }, (res) => {
      const setC = res.headers['set-cookie'];
      if (setC) {
        const jar = {};
        for (const c of setC) {
          const m = c.match(/^([^=]+)=/);
          if (m) jar[m[1]] = c.split(';')[0].split('=').slice(1).join('=');
        }
        const prev = Object.fromEntries(cookies.split('; ').filter(x => x).map(x => [x.split('=')[0], x.split('=').slice(1).join('=')]));
        Object.assign(prev, jar);
        cookies = Object.entries(prev).map(([k, v]) => k + '=' + v).join('; ');
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.on('timeout', () => reject(new Error('timeout')));
    if (data) r.write(data);
    r.end();
  });
}

const b64urlDecode = (s) => {
  let t = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = t.length % 4 === 0 ? 0 : 4 - (t.length % 4);
  t += '='.repeat(pad);
  return new Uint8Array(Buffer.from(t, 'base64'));
};
const b64urlEncode = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

(async () => {
  // 1. challenge
  const ch = await req('POST', '/api/videos/access/challenge', null);
  console.log('[challenge] http:' + ch.status);
  if (ch.status !== 200) { console.log(ch.body.slice(0, 300)); process.exit(1); }
  const challenge = JSON.parse(ch.body);
  console.log('  challenge_id:', challenge.challenge_id, 'nonce:', (challenge.nonce || '').slice(0, 20) + '...');

  // 2. keypair
  const { subtle } = crypto.webcrypto;
  const keyPair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pubJwk = await subtle.exportKey('jwk', keyPair.publicKey);

  // 3. sign nonce
  const sigBuf = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, new TextEncoder().encode(challenge.nonce));
  const signature = b64urlEncode(Buffer.from(sigBuf));

  // 4. client object (realistic Chrome/Windows)
  const client = {
    user_agent: UA,
    pixel_ratio: 1,
    screen_width: 1920,
    screen_height: 1080,
    color_depth: 24,
    languages: ['ar-EG', 'ar', 'en'],
    timezone: 'Africa/Cairo',
    hardware_concurrency: 8,
    device_memory: 8,
    touch_points: 0,
    webgl_vendor: 'Google Inc. (Intel)',
    webgl_renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)',
    canvas_hash: 'kZ9xQ2mN4pL7wR1vT8bC3nM6',
    audio_hash: 'hF3dS5gJ2lK9aQ7wZ4xC8vB1',
    webgl_params_hash: 'gP5oI8uY2rE7tN4wQ6aS9dF3',
    fonts_hash: 'fB2nM7xC5vZ1aL4qW8eR6yU0',
    codecs_hash: 'v:video/mp4; codecs="avc1.42E01E"=probably|a:audio/mp4; codecs="mp4a.40.2"=probably',
    media_devices: 'ai1ao1vi1',
    pointer_type: 'mouse',
    extra: { vendor: 'Google Inc.', appVersion: '5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' },
  };
  const entropy = 'high';
  const storage = {};

  // 5. attest
  const att = await req('POST', '/api/videos/access/attest', {
    viewer_id: '',
    device_id: '',
    challenge_id: challenge.challenge_id,
    nonce: challenge.nonce,
    signature,
    public_key: pubJwk,
    client,
    storage,
    attributes: { entropy },
  });
  console.log('[attest] http:' + att.status);
  if (att.status !== 200) { console.log(att.body.slice(0, 500)); process.exit(1); }
  const attResp = JSON.parse(att.body);
  console.log('  viewer_id:', attResp.viewer_id, 'token:', (attResp.token || '').slice(0, 24) + '...', 'confidence:', attResp.confidence);

  // 6. playback with fingerprint (exact shape the player sends)
  const fingerprint = {
    token: attResp.token,
    viewer_id: attResp.viewer_id,
    device_id: attResp.device_id,
    confidence: attResp.confidence,
  };
  const pb = await req('POST', '/api/videos/' + CODE + '/playback', { fingerprint });
  console.log('[playback] http:' + pb.status);
  if (pb.status !== 200) { console.log(pb.body.slice(0, 800)); process.exit(1); }
  const pbResp = JSON.parse(pb.body);

  // 7. decrypt playback.playback
  function Xt(s) { return b64urlDecode(s); }
  function Qa() {
    const e = {};
    for (let n = 1; n <= 20; n++) { const o = n ^ 0, a = 31 - n ^ 0; e[String(n)] = [o, a]; }
    return e;
  }
  function Ea(e, t) {
    const r = typeof e === 'string' ? e.trim() : '';
    const o = Qa()[r];
    if (!o) return [];
    const [a, i] = o;
    if (a < 1 || i < 1 || a > t || i > t) return [];
    return [a, i];
  }
  function ws(playback) {
    const t = Array.isArray(playback.key_parts) ? playback.key_parts : [];
    const r = Ea(playback.version, t.length);
    if (r.length === 0) return t;
    const n = r.map(o => Number(o)).filter(o => Number.isInteger(o) && o >= 1 && o <= t.length).map(o => t[o - 1]).filter(o => typeof o === 'string' && o.length > 0);
    return n.length > 0 ? n : t;
  }
  function ks(parts) {
    const t = parts.filter(s => typeof s === 'string' && s.length > 0).map(Xt);
    const r = t.reduce((a, i) => a + i.length, 0);
    const n = new Uint8Array(r);
    let o = 0;
    for (const a of t) n.set(a, o), o += a.length;
    return n;
  }
  const enc = pbResp.playback;
  if (!enc || !Array.isArray(enc.key_parts) || enc.key_parts.length === 0) {
    console.log('no encrypted playback config:', JSON.stringify(pbResp).slice(0, 500));
    process.exit(1);
  }
  const keyBytes = ks(ws(enc));
  const iv = Xt(enc.iv);
  const payload = Xt(enc.payload);
  const key = await subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv }, key, payload);
  const config = JSON.parse(new TextDecoder().decode(plain));
  console.log('[sources]');
  for (const s of config.sources) {
    console.log(' -', s.label, s.quality, s.height + 'p', (s.bitrate_kbps || '') + 'kbps', (s.size_bytes / 1048576).toFixed(1) + 'MB');
    console.log('   url:', s.url);
  }
  fs.writeFileSync(process.env.TEMP + '/fm_sources.json', JSON.stringify(config, null, 2));
  console.log('\nSaved sources to fm_sources.json');
  // print cookie for reuse
  console.log('\nCookie:', cookies);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
