/**
 * Evaluator adapter for compact NeMo FastConformer-TDT models exported to ONNX (Parakeet TDT 110M and its derivatives).
 *
 * Everything that differs between two such exports is DATA in the candidate manifest: files with their pins, graph
 * input/output names, the joint's output form and the window. A new model of this family needs a manifest, not code.
 * It runs under Node on the CPU, so it measures the MODEL. It is not evidence about the browser, the app or its latency.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { AdapterFactory } from '../adapter';

export interface PinnedFile { role: 'encoder' | 'decoder' | 'joint' | 'vocabulary'; path: string; url: string; bytes: number; sha256: string }
export interface NemoTdtOptions {
  /** Where the pinned files live, relative to the repository root. */
  assetDirectory: string;
  files: PinnedFile[];
  blankId: number;
  /** Longest stretch decoded at once; longer clips use overlapping windows. 0 decodes the whole clip. */
  windowSeconds: number;
  overlapSeconds: number;
  threads?: number;
  decoder: { targets: string; targetLength?: string; hidden: string; cell: string; output: string; hiddenOut: string; cellOut: string };
  /** `decision`: the graph returns the chosen token and duration. `logits`: tokens, blank, then duration scores. */
  joint: { encoder: string; decoder: string } & ({ kind: 'decision'; token: string; duration: string } | { kind: 'logits'; output: string; durations: number[] });
}

const SAMPLE_RATE = 16_000, HOP = 160, WINDOW = 400, FFT = 512, BINS = FFT / 2 + 1, MELS = 80, SUBSAMPLING = 8, MAX_SYMBOLS = 10;
const FRAME_SECONDS = (HOP * SUBSAMPLING) / SAMPLE_RATE;

/** Slaney mel filterbank (librosa's default, which NeMo uses), row-major MELS x BINS. */
export function melFilterbank(): Float32Array {
  const toMel = (hz: number) => (hz < 1000 ? hz / (200 / 3) : 15 + Math.log(hz / 1000) / (Math.log(6.4) / 27));
  const toHz = (mel: number) => (mel < 15 ? mel * (200 / 3) : 1000 * Math.exp((mel - 15) * (Math.log(6.4) / 27)));
  const top = toMel(SAMPLE_RATE / 2);
  const edges = Array.from({ length: MELS + 2 }, (_, i) => toHz((top * i) / (MELS + 1)));
  const bank = new Float32Array(MELS * BINS);
  for (let m = 0; m < MELS; m += 1) {
    const [low, mid, high] = [edges[m], edges[m + 1], edges[m + 2]];
    for (let k = 0; k < BINS; k += 1) {
      const hz = (k * SAMPLE_RATE) / FFT;
      const weight = Math.max(0, Math.min((hz - low) / (mid - low), (high - hz) / (high - mid)));
      bank[m * BINS + k] = weight * (2 / (high - low));
    }
  }
  return bank;
}
/** Symmetric Hann window, as NeMo builds it. */
export const hannWindow = (): Float32Array => Float32Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)));

const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT));
function fft(re: Float64Array, im: Float64Array): void {
  for (let i = 1, j = 0; i < FFT; i += 1) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1, step = FFT / size;
    for (let start = 0; start < FFT; start += size) for (let k = 0; k < half; k += 1) {
      const p = start + k, q = p + half, c = COS[k * step], s = SIN[k * step];
      const tr = re[q] * c - im[q] * s, ti = re[q] * s + im[q] * c;
      re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
    }
  }
}
/** NeMo log-mel features: 0.97 pre-emphasis, centred frames, natural log, each band normalized over the clip. */
export function logMel(pcm: Float32Array, bank = melFilterbank(), window = hannWindow()): { data: Float32Array; frames: number } {
  const frames = Math.floor(pcm.length / HOP);
  if (frames < 2) return { data: new Float32Array(0), frames: 0 };
  const at = (i: number) => (i < 0 || i >= pcm.length ? 0 : i === 0 ? pcm[0] : pcm[i] - 0.97 * pcm[i - 1]);
  const data = new Float32Array(MELS * frames), offset = (FFT - WINDOW) / 2;
  const re = new Float64Array(FFT), im = new Float64Array(FFT);
  for (let t = 0; t < frames; t += 1) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < WINDOW; i += 1) re[offset + i] = at(t * HOP - FFT / 2 + offset + i) * window[i];
    fft(re, im);
    for (let m = 0; m < MELS; m += 1) {
      let energy = 0;
      for (let k = 0; k < BINS; k += 1) { const w = bank[m * BINS + k]; if (w) energy += w * (re[k] * re[k] + im[k] * im[k]); }
      data[m * frames + t] = Math.log(energy + 2 ** -24);
    }
  }
  for (let m = 0; m < MELS; m += 1) {
    const row = data.subarray(m * frames, (m + 1) * frames);
    const mean = row.reduce((sum, v) => sum + v, 0) / frames;
    const deviation = Math.sqrt(row.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (frames - 1)) + 1e-5;
    for (let t = 0; t < frames; t += 1) row[t] = (row[t] - mean) / deviation;
  }
  return { data, frames };
}

/** Windows covering a clip, and the part of each whose words are kept: neighbours meet in the middle of their overlap. */
export function windowPlan(seconds: number, windowSeconds: number, overlapSeconds: number): { start: number; end: number; keepFrom: number; keepTo: number }[] {
  if (!windowSeconds || seconds <= windowSeconds) return [{ start: 0, end: seconds, keepFrom: 0, keepTo: Infinity }];
  if (overlapSeconds < 0 || overlapSeconds >= windowSeconds) throw new Error('overlapSeconds must be smaller than windowSeconds');
  const starts: number[] = [];
  for (let start = 0; ; start += windowSeconds - overlapSeconds) { starts.push(start); if (start + windowSeconds >= seconds) break; }
  return starts.map((start, i) => ({ start, end: Math.min(seconds, start + windowSeconds),
    keepFrom: i ? start + overlapSeconds / 2 : 0, keepTo: i + 1 < starts.length ? starts[i + 1] + overlapSeconds / 2 : Infinity }));
}

/** Both published vocabulary forms: a JSON list, or `piece id` lines. */
export function parseVocabulary(text: string): string[] {
  if (text.trimStart().startsWith('[')) return JSON.parse(text) as string[];
  const pieces: string[] = [];
  for (const line of text.split('\n')) { const cut = line.lastIndexOf(' '); if (cut > 0) pieces[Number(line.slice(cut + 1))] = line.slice(0, cut); }
  return pieces;
}
export const piecesToText = (pieces: string[]) => pieces.join('').replace(/\u2581/g, ' ').trim();

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
/** The evaluator's usual inventory digest: SHA-256 over sorted `path:sha256` lines. */
export const inventoryDigest = (files: readonly { path: string; sha256: string }[]) =>
  sha256([...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => `${f.path}:${f.sha256}\n`).join(''));

interface Tensor { data: Float32Array | Int32Array | BigInt64Array; dims: readonly number[] }
interface Session { run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>>; release(): Promise<void> }
interface Runtime { InferenceSession: { create(path: string, options: object): Promise<Session> }; Tensor: new (type: string, data: unknown, dims: number[]) => Tensor }

export const createAdapter: AdapterFactory = context => {
  const options = context.options as unknown as NemoTdtOptions;
  const packageName = context.expected.runtime.slice(0, context.expected.runtime.lastIndexOf('@'));
  const require = createRequire(join(context.repositoryRoot, 'package.json'));
  const bank = melFilterbank(), hann = hannWindow();
  let ort: Runtime, sessions: { encoder: Session; decoder: Session; joint: Session } | null = null;
  /** Every session created so far, so a load that fails half-way still releases them; and the work that must end first. */
  let created: Session[] = [], active: Promise<unknown> = Promise.resolve(), closed = false;
  const track = <T>(work: () => Promise<T>): Promise<T> => { const run = work(); active = run.catch(() => undefined); return run; };
  let vocabulary: string[] = [], pending: { transcript: string; inputSha256: string } | null = null, loadMs: number | null = null;

  async function decodeWindow(pcm: Float32Array): Promise<{ piece: string; at: number }[]> {
    const { encoder, decoder, joint } = sessions!;
    const mel = logMel(pcm, bank, hann);
    if (!mel.frames) return [];
    const encoded = await encoder.run({ audio_signal: new ort.Tensor('float32', mel.data, [1, MELS, mel.frames]),
      length: new ort.Tensor('int64', BigInt64Array.from([BigInt(mel.frames)]), [1]) });
    const [, width, stride] = encoded.outputs.dims;
    const frames = Math.min(Number(encoded.encoded_lengths.data[0]), stride);
    const d = options.decoder, j = options.joint;
    const predict = async (token: number, hidden: unknown, cell: unknown) => {
      const out = await decoder.run({ [d.targets]: new ort.Tensor('int32', Int32Array.from([token]), [1, 1]), [d.hidden]: hidden, [d.cell]: cell,
        ...(d.targetLength ? { [d.targetLength]: new ort.Tensor('int32', Int32Array.from([1]), [1]) } : {}) });
      return { output: out[d.output], hidden: out[d.hiddenOut], cell: out[d.cellOut] };
    };
    const zero = () => new ort.Tensor('float32', new Float32Array(640), [1, 1, 640]);
    let state = await predict(options.blankId, zero(), zero());
    const kept: { piece: string; at: number }[] = [];
    for (let t = 0, emitted = 0; t < frames;) {
      if (closed) throw new Error('adapter_closed');
      const step = Float32Array.from({ length: width }, (_, i) => Number(encoded.outputs.data[i * stride + t]));
      const out = await joint.run({ [j.encoder]: new ort.Tensor('float32', step, [1, width, 1]), [j.decoder]: state.output });
      let token: number, duration: number;
      if (j.kind === 'decision') { token = Number(out[j.token].data[0]); duration = Number(out[j.duration].data[0]); }
      else {
        const scores = out[j.output].data as Float32Array, first = options.blankId + 1;
        token = 0; for (let i = 1; i < first; i += 1) if (scores[i] > scores[token]) token = i;
        let best = 0; for (let i = 1; i < j.durations.length; i += 1) if (scores[first + i] > scores[first + best]) best = i;
        duration = j.durations[best];
      }
      if (token === options.blankId) { t += Math.max(1, duration); emitted = 0; continue; }
      kept.push({ piece: vocabulary[token] ?? '', at: t * FRAME_SECONDS });
      state = await predict(token, state.hidden, state.cell);
      if (duration > 0) { t += duration; emitted = 0; } else if ((emitted += 1) >= MAX_SYMBOLS) { t += 1; emitted = 0; }
    }
    return kept;
  }

  return {
    initialize: () => track(async () => {
      const installed = (require(`${packageName}/package.json`) as { version: string }).version;
      if (`${packageName}@${installed}` !== context.expected.runtime) {
        throw new Error(`PREREQUISITE_RUNTIME_VERSION_MISMATCH: expected ${context.expected.runtime}, installed ${packageName}@${installed}`);
      }
      const directory = resolve(context.repositoryRoot, options.assetDirectory);
      const paths = {} as Record<PinnedFile['role'], string>;
      for (const file of options.files) {
        const path = resolve(directory, file.path);
        if (!path.startsWith(`${directory}/`)) throw new Error(`model file escapes its directory: ${file.path}`);
        const bytes = await readFile(path).catch(() => { throw new Error(`PREREQUISITE_MODEL_FILE_MISSING: ${file.path}`); });
        if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw new Error(`Model file differs from its pin: ${file.path}`);
        paths[file.role] = path;
      }
      if (inventoryDigest(options.files) !== context.expected.assetDigest) throw new Error('Pinned files differ from the manifest identity');
      vocabulary = parseVocabulary(await readFile(paths.vocabulary, 'utf8'));
      if (vocabulary.length < options.blankId) throw new Error('Vocabulary is smaller than the model expects');
      ort = require(packageName) as Runtime;
      const settings = { intraOpNumThreads: options.threads ?? 4 }, started = performance.now();
      const start = async (role: 'encoder' | 'decoder' | 'joint') => {
        if (closed) throw new Error('adapter_closed');
        const session = await ort.InferenceSession.create(paths[role], settings);
        created.push(session);
        return session;
      };
      sessions = { encoder: await start('encoder'), decoder: await start('decoder'), joint: await start('joint') };
      loadMs = Math.round(performance.now() - started);
      return { ...context.expected };
    }),
    decode: pcm => track(async () => {
      if (!sessions) throw new Error('model is not loaded');
      pending = null;
      const inputSha256 = sha256(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)), pieces: string[] = [];
      for (const part of windowPlan(pcm.length / SAMPLE_RATE, options.windowSeconds, options.overlapSeconds)) {
        const decoded = await decodeWindow(pcm.slice(Math.round(part.start * SAMPLE_RATE), Math.round(part.end * SAMPLE_RATE)));
        for (const { piece, at } of decoded) { const time = part.start + at; if (time >= part.keepFrom && time < part.keepTo) pieces.push(piece); }
      }
      pending = { transcript: piecesToText(pieces), inputSha256 };
    }),
    async finalize() {
      if (!pending) throw new Error('nothing was decoded');
      const result = pending; pending = null; return result;
    },
    async executionEvidence() {
      return { execution: 'node-cpu', productPath: false, note: 'Model-only result. Not evidence about the browser, the app or its latency.',
        modelLoadMs: loadMs, windowSeconds: options.windowSeconds, overlapSeconds: options.overlapSeconds };
    },
    async dispose() {
      closed = true;
      await active; // A session in use cannot be released: the current step ends first.
      const open = created; created = []; sessions = null; pending = null;
      const failed = (await Promise.allSettled(open.map(session => session.release()))).filter(result => result.status === 'rejected');
      if (failed.length) throw new Error(`model_release_failed: ${failed.map(result => String(result.reason)).join('; ')}`);
    },
  };
};
