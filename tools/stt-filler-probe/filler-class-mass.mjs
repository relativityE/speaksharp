// First-token probability per filler CLASS (uh/um/ah/er), summed over spellings incl. one-step lookahead (" U"+"h").
// Usage: node filler-class-mass.mjs <repo-root> <wav>...   (v4 runtime, local q8 whisper-base.en)
import { readFileSync } from 'node:fs';
import path from 'node:path';
const ROOT = process.argv[2]; const files = process.argv.slice(3);
const t = await import(path.join(ROOT, 'node_modules/@huggingface/transformers/src/transformers.js'));
t.env.allowRemoteModels = false; t.env.localModelPath = path.join(ROOT, 'frontend/public/models/');
const processor = await t.AutoProcessor.from_pretrained('whisper-base.en');
const tok = await t.AutoTokenizer.from_pretrained('whisper-base.en');
const model = await t.WhisperForConditionalGeneration.from_pretrained('whisper-base.en', { dtype: 'q8', device: 'cpu' });
const load = (p) => { const b = readFileSync(p); let off = 12; let pcm; while (off < b.length) { const id = b.toString('ascii', off, off + 4); const sz = b.readUInt32LE(off + 4); if (id === 'data') { pcm = b.subarray(off + 8, off + 8 + sz); break; } off += 8 + sz + (sz & 1); } const a = new Float32Array(pcm.length / 2); for (let i = 0; i < a.length; i++) a[i] = pcm.readInt16LE(i * 2) / 32768; return a; };
const softmax = (x) => { let m = -Infinity; for (const v of x) m = Math.max(m, v); let z = 0; const p = new Float64Array(x.length); for (let i = 0; i < x.length; i++) { p[i] = Math.exp(x[i] - m); z += p[i]; } for (let i = 0; i < x.length; i++) p[i] /= z; return p; };
async function next(input_features, ids) { const dec = new t.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]); const o = await model({ input_features, decoder_input_ids: dec }); const V = o.logits.dims[2]; return softmax(o.logits.data.slice((ids.length - 1) * V, ids.length * V)); }
const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
const CLASS = (w) => (/^u+h+$/.test(w) ? 'uh' : /^u+m+$/.test(w) ? 'um' : /^a+h+$/.test(w) ? 'ah' : /^e+r+$/.test(w) ? 'er' : null);
const PREFIX = (w) => ['u', 'a', 'e'].includes(w) || CLASS(w);
for (const f of files) {
  const { input_features } = await processor(load(f));
  const base = [50257, 50362]; const p = await next(input_features, base);
  const order = Array.from(p.keys()).sort((a, b) => p[b] - p[a]).slice(0, 60);
  const mass = { uh: 0, um: 0, ah: 0, er: 0 }; let bestOther = { t: '', p: 0 };
  for (const id of order) {
    const s = tok.decode([id]); const w = norm(s);
    if (CLASS(w) && /^\s*[A-Za-z]+\s*$/.test(s)) { mass[CLASS(w)] += p[id]; continue; }
    if (PREFIX(w) && /^\s*[A-Za-z]+\s*$/.test(s)) { // one-step lookahead
      const q = await next(input_features, [...base, id]);
      const qo = Array.from(q.keys()).sort((a, b) => q[b] - q[a]).slice(0, 20);
      for (const j of qo) { const c = CLASS(norm(s + tok.decode([j])).replace(/[^a-z]/g, '')); if (c && /^[a-zA-Z]+[,.]?$/.test(tok.decode([j]).trim())) mass[c] += p[id] * q[j]; }
      continue;
    }
    if (p[id] > bestOther.p) bestOther = { t: s, p: p[id] };
  }
  const r = Object.fromEntries(Object.entries(mass).map(([k, v]) => [k, +v.toFixed(3)]));
  const fillerTotal = Object.values(mass).reduce((a, b) => a + b, 0);
  const win = Object.entries(mass).sort((a, b) => b[1] - a[1])[0];
  console.log(JSON.stringify({ f: path.basename(f), ...r, fillerTotal: +fillerTotal.toFixed(3), bestOther: `${JSON.stringify(bestOther.t)}:${bestOther.p.toFixed(3)}`, classWinner: fillerTotal > bestOther.p ? win[0] : 'no-filler' }));
}
