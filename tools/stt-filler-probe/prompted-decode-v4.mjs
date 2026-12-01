// Paired plain vs disfluency-PROMPTED decode (prompt via decoder_input_ids; v2 has no prompt support). Failed its criteria 2026-12-01.
// Usage: node prompted-decode-v4.mjs <repo-root> <wav>...
import { readFileSync } from 'node:fs';
import path from 'node:path';
const ROOT = process.argv[2]; const files = process.argv.slice(3);
const t = await import(path.join(ROOT, 'node_modules/@huggingface/transformers/src/transformers.js'));
t.env.allowRemoteModels = false; t.env.localModelPath = path.join(ROOT, 'frontend/public/models/');
const processor = await t.AutoProcessor.from_pretrained('whisper-base.en');
const tokenizer = await t.AutoTokenizer.from_pretrained('whisper-base.en');
const model = await t.WhisperForConditionalGeneration.from_pretrained('whisper-base.en', { dtype: 'q8', device: 'cpu' }).catch(() => t.WhisperForConditionalGeneration.from_pretrained('whisper-base.en', { quantized: true }));
const load = (p) => { const b = readFileSync(p); let off = 12; let pcm; while (off < b.length) { const id = b.toString('ascii', off, off + 4); const sz = b.readUInt32LE(off + 4); if (id === 'data') { pcm = b.subarray(off + 8, off + 8 + sz); break; } off += 8 + sz + (sz & 1); } const a = new Float32Array(pcm.length / 2); for (let i = 0; i < a.length; i++) a[i] = pcm.readInt16LE(i * 2) / 32768; return a; };
const tid = (t) => { const v = tokenizer.convert_tokens_to_ids ? tokenizer.convert_tokens_to_ids(t) : undefined; if (typeof v === 'number') return v; const e = tokenizer.encode(t, { add_special_tokens: false }); if (e.length !== 1) throw Error('no id for ' + t + ' ' + e); return e[0]; };
const SOT = tid('<|startoftranscript|>'); const PREV = tid('<|startofprev|>'); const NOTS = tid('<|notimestamps|>');
console.error('ids', SOT, PREV, NOTS);
const PROMPT = ' Um, uh, so, ah, I mean, uh, you know, um.';
const promptIds = tokenizer.encode(PROMPT, { add_special_tokens: false });
async function decodeChunk(chunk, prompted) {
  const { input_features } = await processor(chunk);
  const init = prompted ? [PREV, ...promptIds, SOT, NOTS] : [SOT, NOTS];
  const out = await model.generate({ inputs: input_features, decoder_input_ids: [init], max_new_tokens: 200 });
  const ids = Array.from(out.tolist ? out.tolist()[0] : out[0]).map(Number);
  return tokenizer.decode(ids.slice(init.length), { skip_special_tokens: true }).trim();
}
const fill = (s) => ({ uh: (s.match(/\buh+\b/gi) ?? []).length, um: (s.match(/\bum+\b/gi) ?? []).length, ah: (s.match(/\bah+\b/gi) ?? []).length, words: s.split(/\s+/).filter(Boolean).length });
for (const f of files) {
  const a = load(f); const chunks = [];
  for (let s = 0; s < a.length; s += 25 * 16000) chunks.push(a.subarray(s, Math.min(a.length, s + 25 * 16000)));
  for (const prompted of [false, true]) {
    const parts = []; for (const c of chunks) parts.push(await decodeChunk(c, prompted));
    const text = parts.join(' ');
    console.log(JSON.stringify({ f: path.basename(f), prompted, ...fill(text), text }));
  }
}
