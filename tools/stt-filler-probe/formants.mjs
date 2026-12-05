// Whisper-independent LPC formant estimate (order 16) of the FIRST voiced segment (middle 50%) of each WAV.
// Usage: node formants.mjs <wav>...   Caveat: energy-based segmentation, one voice per run; not a phonetic ground truth.
// LPC formant estimate of the FIRST voiced vowel in each wav (Whisper-independent).
import { readFileSync } from 'node:fs';
import path from 'node:path';
const FS = 16000;
const load = (p) => { const b = readFileSync(p); let off = 12; let pcm; while (off < b.length) { const id = b.toString('ascii', off, off + 4); const sz = b.readUInt32LE(off + 4); if (id === 'data') { pcm = b.subarray(off + 8, off + 8 + sz); break; } off += 8 + sz + (sz & 1); } const a = new Float64Array(pcm.length / 2); for (let i = 0; i < a.length; i++) a[i] = pcm.readInt16LE(i * 2) / 32768; return a; };
function lpc(x, order) {
  const r = new Float64Array(order + 1);
  for (let k = 0; k <= order; k++) { let s = 0; for (let i = k; i < x.length; i++) s += x[i] * x[i - k]; r[k] = s; }
  r[0] *= 1 + 1e-9;
  let a = new Float64Array(order + 1); a[0] = 1; let e = r[0];
  for (let i = 1; i <= order; i++) { let acc = r[i]; for (let j = 1; j < i; j++) acc += a[j] * r[i - j]; const k = -acc / e; const na = a.slice(); for (let j = 1; j < i; j++) na[j] = a[j] + k * a[i - j]; na[i] = k; a = na; e *= 1 - k * k; }
  return a;
}
function roots(c) { // c[0]=1 monic poly z^n + c1 z^(n-1)+...
  const n = c.length - 1; let re = [], im = [];
  for (let i = 0; i < n; i++) { const ang = 2 * Math.PI * i / n + 0.4; re.push(0.9 * Math.cos(ang)); im.push(0.9 * Math.sin(ang)); }
  for (let it = 0; it < 500; it++) {
    let delta = 0;
    for (let i = 0; i < n; i++) {
      let pr = 1, pi = 0; // eval poly via Horner
      for (let k = 1; k <= n; k++) { const tr = pr * re[i] - pi * im[i] + c[k]; const ti = pr * im[i] + pi * re[i]; pr = tr; pi = ti; }
      let dr = 1, di = 0;
      for (let j = 0; j < n; j++) if (j !== i) { const xr = re[i] - re[j], xi = im[i] - im[j]; const tr = dr * xr - di * xi; di = dr * xi + di * xr; dr = tr; }
      const den = dr * dr + di * di; const qr = (pr * dr + pi * di) / den, qi = (pi * dr - pr * di) / den;
      re[i] -= qr; im[i] -= qi; delta = Math.max(delta, Math.hypot(qr, qi));
    }
    if (delta < 1e-12) break;
  }
  return re.map((r, i) => [r, im[i]]);
}
function frameFormants(x) {
  const N = x.length; const y = new Float64Array(N);
  for (let i = 0; i < N; i++) { const pe = i ? x[i] - 0.97 * x[i - 1] : x[i]; y[i] = pe * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (N - 1))); }
  const a = lpc(y, 16);
  const f = [];
  for (const [r, i] of roots(Array.from(a))) { if (i <= 0) continue; const freq = Math.atan2(i, r) * FS / (2 * Math.PI); const bw = -Math.log(Math.hypot(r, i)) * FS / Math.PI; if (freq > 200 && bw < 400) f.push(freq); }
  return f.sort((p, q) => p - q);
}
const med = (v) => { const s = v.slice().sort((p, q) => p - q); return s.length ? Math.round(s[Math.floor(s.length / 2)]) : null; };
for (const file of process.argv.slice(2)) {
  const x = load(file); const hop = 160, win = 400;
  const en = []; for (let s = 0; s + win < x.length; s += hop) { let e = 0; for (let i = 0; i < win; i++) e += x[s + i] ** 2; en.push(e / win); }
  const thr = Math.max(...en) * 0.1;
  let st = en.findIndex((e) => e > thr); let end = st; let low = 0;
  while (end < en.length && low < 4) { if (en[end] > thr) low = 0; else low++; end++; }
  end -= low;
  const a0 = st + Math.floor((end - st) * 0.25), a1 = st + Math.ceil((end - st) * 0.75);
  const F1 = [], F2 = [], F3 = [];
  for (let fr = a0; fr < a1; fr++) { const f = frameFormants(x.subarray(fr * hop, fr * hop + win)); if (f.length >= 3) { F1.push(f[0]); F2.push(f[1]); F3.push(f[2]); } }
  console.log(JSON.stringify({ f: path.basename(file), vowel_ms: (end - st) * 10, F1: med(F1), F2: med(F2), F3: med(F3), frames: F1.length }));
}
