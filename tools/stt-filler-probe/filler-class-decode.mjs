// Greedy decode with filler-class aggregation (vote-splitting test). Offline research only; not a product decoder.
// Usage: node filler-class-decode.mjs <repo-root> plain|class <wav>...   (25 s chunks; DIAG=1 logs class mass vs best word)
// Greedy decode with filler CLASS aggregation (vote-splitting fix). Offline research only.
import { readFileSync } from 'node:fs';
import path from 'node:path';
const ROOT = process.argv[2]; const MODE = process.argv[3]; const files = process.argv.slice(4);
const t = await import(path.join(ROOT, 'node_modules/@huggingface/transformers/src/transformers.js'));
t.env.allowRemoteModels = false; t.env.localModelPath = path.join(ROOT, 'frontend/public/models/');
const processor = await t.AutoProcessor.from_pretrained('whisper-base.en');
const tok = await t.AutoTokenizer.from_pretrained('whisper-base.en');
const model = await t.WhisperForConditionalGeneration.from_pretrained('whisper-base.en', { dtype: 'q8', device: 'cpu' });
const load = (p) => { const b = readFileSync(p); let off = 12; let pcm; while (off < b.length) { const id = b.toString('ascii', off, off + 4); const sz = b.readUInt32LE(off + 4); if (id === 'data') { pcm = b.subarray(off + 8, off + 8 + sz); break; } off += 8 + sz + (sz & 1); } const a = new Float32Array(pcm.length / 2); for (let i = 0; i < a.length; i++) a[i] = pcm.readInt16LE(i * 2) / 32768; return a; };
const softmax = (x) => { let m = -Infinity; for (const v of x) m = Math.max(m, v); let z = 0; const p = new Float64Array(x.length); for (let i = 0; i < x.length; i++) { p[i] = Math.exp(x[i] - m); z += p[i]; } for (let i = 0; i < x.length; i++) p[i] /= z; return p; };
const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
const CLASS = (w) => (/^u+h+$/.test(w) ? 'uh' : /^u+m+$/.test(w) ? 'um' : /^a+h+$/.test(w) ? 'ah' : /^e+r+$/.test(w) ? 'er' : null);
const isWordTok = (s) => /^\s*[A-Za-z]+\s*$/.test(s);
const EOT = 50256; let switches = 0;
async function greedy(input_features) {
  const ids = [50257, 50362];
  const run = async (seq) => { const dec = new t.Tensor('int64', BigInt64Array.from(seq.map(BigInt)), [1, seq.length]); const o = await model({ input_features, decoder_input_ids: dec }); const V = o.logits.dims[2]; return softmax(o.logits.data.slice((seq.length - 1) * V, seq.length * V)); };
  for (let step = 0; step < 220; step++) {
    const p = await run(ids);
    let arg = 0; for (let i = 1; i < p.length; i++) if (p[i] > p[arg]) arg = i;
    if (MODE === 'class') {
      const top = Array.from(p.keys()).sort((a, b) => p[b] - p[a]).slice(0, 10);
      const cand = top.filter((id) => { const s = tok.decode([id]); return isWordTok(s) && (CLASS(norm(s)) || ['u', 'a', 'e'].includes(norm(s))); });
      if (cand.length && !CLASS(norm(tok.decode([arg])))) {
        const mass = {}; const best = {}; let fillerIds = new Set();
        for (const id of cand) {
          const s = tok.decode([id]); const c = CLASS(norm(s));
          if (c) { mass[c] = (mass[c] ?? 0) + p[id]; fillerIds.add(id); if (!best[c] || p[id] > best[c].p) best[c] = { seq: [id], p: p[id] }; continue; }
          const q = await run([...ids, id]);
          const qo = Array.from(q.keys()).sort((a, b) => q[b] - q[a]).slice(0, 10);
          for (const j of qo) { const cj = CLASS(norm(s + tok.decode([j]))); if (cj && /^[a-zA-Z]+$/.test(tok.decode([j]).trim())) { const m = p[id] * q[j]; mass[cj] = (mass[cj] ?? 0) + m; if (!best[cj] || m > best[cj].p) best[cj] = { seq: [id, j], p: m }; } }
        }
        let bo = 0; for (const id of top) if (!fillerIds.has(id) && !cand.includes(id)) { bo = Math.max(bo, p[id]); }
        const [wc, wm] = Object.entries(mass).sort((a, b) => b[1] - a[1])[0] ?? [null, 0]; if (process.env.DIAG && wc) console.error("DIAG", JSON.stringify({ ctx: tok.decode(ids.slice(-5), { skip_special_tokens: true }), wc, wm: +wm.toFixed(3), bo: +bo.toFixed(3), arg: tok.decode([arg]) }));
        if (wc && wm > bo && !(best[wc].seq.length === 1 && best[wc].seq[0] === arg)) { ids.push(...best[wc].seq); switches++; continue; }
      }
    }
    if (arg === EOT) break; ids.push(arg);
    if (ids.length > 12 && ids.slice(-6).join() === ids.slice(-12, -6).join()) break;
  }
  return tok.decode(ids.slice(2), { skip_special_tokens: true }).trim();
}
const fill = (s) => ({ uh: (s.match(/\buh+\b/gi) ?? []).length, um: (s.match(/\bum+\b/gi) ?? []).length, ah: (s.match(/\bah+\b/gi) ?? []).length, words: s.split(/\s+/).filter(Boolean).length });
for (const f of files) {
  const a = load(f); const parts = []; switches = 0; const t0 = Date.now();
  for (let s = 0; s < a.length; s += 25 * 16000) { const { input_features } = await processor(a.subarray(s, Math.min(a.length, s + 25 * 16000))); parts.push(await greedy(input_features)); }
  const text = parts.join(' ');
  console.log(JSON.stringify({ f: path.basename(f), mode: MODE, switches, ms: Date.now() - t0, ...fill(text), text }));
}
