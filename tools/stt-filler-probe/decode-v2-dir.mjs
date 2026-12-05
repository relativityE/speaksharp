// Raw decode of every WAV in a directory with the SHIPPING runtime (@xenova/transformers v2, q8 whisper-base.en).
// Usage: node decode-v2-dir.mjs <repo-root> <wav-dir> ['[{"num_beams":3}]']   (product options: 30 s window, 5 s stride at >=30 s, timestamps on)
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
const ROOT = process.argv[2]; const DIR = process.argv[3]; const variants = JSON.parse(process.argv[4] ?? '[{}]');
const t = await import(path.join(ROOT, 'node_modules/@xenova/transformers/src/transformers.js'));
t.env.allowRemoteModels = false; t.env.localModelPath = path.join(ROOT, 'frontend/public/models/');
const asr = await t.pipeline('automatic-speech-recognition', 'whisper-base.en', { quantized: true });
function load(p) {
  const b = readFileSync(p); let off = 12; let pcm = null;
  while (off < b.length) { const id = b.toString('ascii', off, off + 4); const sz = b.readUInt32LE(off + 4); if (id === 'data') { pcm = b.subarray(off + 8, off + 8 + sz); break; } off += 8 + sz + (sz & 1); }
  const a = new Float32Array(pcm.length / 2); for (let i = 0; i < a.length; i++) a[i] = pcm.readInt16LE(i * 2) / 32768; return a;
}
const files = readdirSync(DIR).filter((f) => f.endsWith('.wav')).sort();
for (const f of files) {
  const audio = load(path.join(DIR, f)); const secs = audio.length / 16000;
  const product = { chunk_length_s: 30, stride_length_s: secs < 30 ? 0 : 5, return_timestamps: true };
  const row = { f };
  for (const v of variants) { const out = await asr(audio, { ...product, ...v }); row[JSON.stringify(v)] = out.text.trim(); }
  console.log(JSON.stringify(row));
}
