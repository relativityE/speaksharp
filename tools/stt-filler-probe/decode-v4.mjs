// Raw decode with the v4 runtime (@huggingface/transformers) — any local model directory.
// Usage: node decode-v4.mjs <repo-root> <model-id> <local-model-path/> '<dtype JSON, e.g. "q8">' <wav>...
import { readFileSync } from 'node:fs';
import path from 'node:path';
const ROOT = process.argv[2]; const MODEL = process.argv[3]; const LMP = process.argv[4]; const DT = JSON.parse(process.argv[5]); const files = process.argv.slice(6);
const t = await import(path.join(ROOT, 'node_modules/@huggingface/transformers/src/transformers.js'));
t.env.allowRemoteModels = false; t.env.localModelPath = LMP;
const asr = await t.pipeline('automatic-speech-recognition', MODEL, { dtype: DT, device: 'cpu' });
const load = (p) => { const b = readFileSync(p); let off = 12; let pcm; while (off < b.length) { const id = b.toString('ascii', off, off + 4); const sz = b.readUInt32LE(off + 4); if (id === 'data') { pcm = b.subarray(off + 8, off + 8 + sz); break; } off += 8 + sz + (sz & 1); } const a = new Float32Array(pcm.length / 2); for (let i = 0; i < a.length; i++) a[i] = pcm.readInt16LE(i * 2) / 32768; return a; };
const fill = (s) => ({ uh: (s.match(/\buh+\b/gi) ?? []).length, um: (s.match(/\bum+\b/gi) ?? []).length, ah: (s.match(/\bah+\b/gi) ?? []).length, words: s.split(/\s+/).filter(Boolean).length });
for (const f of files) {
  const a = load(f); const secs = a.length / 16000;
  const t0 = Date.now();
  const r = await asr(a, { chunk_length_s: 30, stride_length_s: secs < 30 ? 0 : 5, return_timestamps: true });
  console.log(JSON.stringify({ f: path.basename(f), ms: Date.now() - t0, ...fill(r.text), text: r.text.trim() }));
}
