/**
 * One adapter for many kinds of speech model. The runtime (sherpa-onnx, WebAssembly, one thread) knows how to run each type; the type, whether
 * it streams and how it decodes are declared in `models.json`, and the files come from the resolved configuration (`models.ts`).
 * A finished take is cut at pauses by the app's own code, so every model hears the same pieces the live model would.
 * It runs under Node: it measures the MODEL, not the app, and its times compare only with other models run through this adapter.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { finishedTake } from '../../../frontend/src/services/transcription/utils/pauseWindows';
import type { AdapterFactory, DecodedClip } from '../adapter';
import { runtimeType, type GeneralOptions } from '../models';

const SAMPLE_RATE = 16_000, WINDOW_SECONDS = 30, LIVE_CHUNK = SAMPLE_RATE / 5;
/** Speech with no pause is cut at its quietest moment in this stretch of each window. */
const QUIETEST_FROM_SECONDS = 15, QUIETEST_TO_SECONDS = 25, QUIET_SECONDS = 0.2;
interface Stream { acceptWaveform(sampleRate: number, samples: Float32Array): void; inputFinished?(): void; free(): void }
interface Recognizer { createStream(): Stream; decode(stream: Stream): void; isReady?(stream: Stream): boolean; getResult(stream: Stream): { text: string }; free(): void }
export interface GeneralRuntime { createOfflineRecognizer(config: object): Recognizer; createOnlineRecognizer(config: object): Recognizer }

/** The runtime's settings, all of them as declared for the model. */
export function recognizerConfig({ type, streaming, decoding, maxActivePaths, roles }: GeneralOptions, pathOf: (file: string) => string): object {
  const { tokens, ...weights } = Object.fromEntries(Object.entries(roles).map(([role, path]) => [role, pathOf(path)]));
  return { featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 }, modelConfig: { [runtimeType({ type, streaming })]: weights, tokens, numThreads: 1, provider: 'cpu', debug: 0 },
    decodingMethod: decoding, ...(maxActivePaths === undefined ? {} : { maxActivePaths }), ...(streaming ? { enableEndpoint: 0 } : {}) };
}

/** The app's cuts. Speech with no pause cannot be cut that way, so it is cut at its quietest moments, which can touch a word: the report says how often. */
export function piecesOf(pcm: Float32Array): { pieces: Float32Array[]; cutInSpeech: boolean } {
  const { windows, audio } = finishedTake(pcm, WINDOW_SECONDS);
  if (windows) return { pieces: windows, cutInSpeech: false };
  const pieces: Float32Array[] = [], width = QUIET_SECONDS * SAMPLE_RATE;
  let from = 0;
  while (audio.length - from > QUIETEST_TO_SECONDS * SAMPLE_RATE) {
    let quietest = Infinity, cut = from + QUIETEST_TO_SECONDS * SAMPLE_RATE;
    for (let at = from + QUIETEST_FROM_SECONDS * SAMPLE_RATE; at + width <= from + QUIETEST_TO_SECONDS * SAMPLE_RATE; at += width / 2) {
      let energy = 0;
      for (let k = at; k < at + width; k += 1) energy += audio[k] ** 2;
      if (energy < quietest) { quietest = energy; cut = at + width / 2; }
    }
    pieces.push(audio.subarray(from, cut));
    from = cut;
  }
  if (from < audio.length) pieces.push(audio.subarray(from));
  return { pieces, cutInSpeech: pieces.length > 1 };
}

/** Some models write punctuation and capitals as marks: `hey <cap> peel <,>`. Only these published marks are read. Anything else in angle brackets stays, and is scored. */
export const withoutMarks = (text: string): string => text.replace(/<(?:cap|upp|unk)>/g, ' ').replace(/\s*<([.,?!])>/g, '$1').replace(/\s+/g, ' ').trim();

/** Some models cannot take less than a second of sound, so a shorter piece is followed by silence. */
const atLeastASecond = (piece: Float32Array): Float32Array => { const out = new Float32Array(Math.max(piece.length, SAMPLE_RATE)); out.set(piece); return out; };

export const createGeneralAdapter = (loadRuntime: (root: string) => { version: string; runtime: GeneralRuntime }): AdapterFactory => (context) => {
  const options = context.options as unknown as GeneralOptions;
  let recognizer: Recognizer | null = null, pending: DecodedClip | null = null, cutInSpeech = 0, decodes = 0;
  const afterLastSoundMs: number[] = [];
  const run = (audio: Float32Array): string => {
    const stream = recognizer!.createStream();
    try {
      if (options.streaming) {
        for (let from = 0; from < audio.length; from += LIVE_CHUNK) {
          stream.acceptWaveform(SAMPLE_RATE, audio.slice(from, from + LIVE_CHUNK));
          while (recognizer!.isReady!(stream)) recognizer!.decode(stream);
        }
        const spoken = performance.now();
        stream.inputFinished!();
        while (recognizer!.isReady!(stream)) recognizer!.decode(stream);
        afterLastSoundMs.push(performance.now() - spoken);
      } else {
        stream.acceptWaveform(SAMPLE_RATE, atLeastASecond(audio));
        recognizer!.decode(stream);
      }
      return recognizer!.getResult(stream).text;
    } finally { stream.free(); }
  };
  return {
    async initialize() {
      const { version, runtime } = loadRuntime(context.repositoryRoot);
      if (`sherpa-onnx@${version}` !== context.expected.runtime) throw new Error(`PREREQUISITE_RUNTIME_VERSION_MISMATCH: expected ${context.expected.runtime}, installed sherpa-onnx@${version}`);
      const pathOf = (file: string) => resolve(context.repositoryRoot, options.assetDirectory, file);
      const config = recognizerConfig(options, pathOf);
      recognizer = options.streaming ? runtime.createOnlineRecognizer(config) : runtime.createOfflineRecognizer(config);
      return { ...context.expected };
    },
    async decode(pcm) {
      if (!recognizer) throw new Error('model is not loaded');
      pending = null;
      const inputSha256 = createHash('sha256').update(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)).digest('hex');
      const cut = options.streaming ? { pieces: [pcm], cutInSpeech: false } : piecesOf(pcm), texts: string[] = [];
      // The runtime is synchronous, so a stop request is only heard between pieces.
      for (const piece of cut.pieces) { texts.push(run(piece)); await new Promise((done) => { setImmediate(done); }); }
      decodes += 1; if (cut.cutInSpeech) cutInSpeech += 1;
      pending = { transcript: texts.map(withoutMarks).filter(Boolean).join(' '), rawTranscript: texts.join('\n'), inputSha256 };
    },
    async finalize() {
      if (!pending) throw new Error('nothing was decoded');
      const result = pending; pending = null; return result;
    },
    async executionEvidence() {
      return { execution: 'node-wasm', productPath: false, type: options.type, streaming: options.streaming, decoding: options.decoding, windowSeconds: options.streaming ? null : WINDOW_SECONDS, decodes, cutInSpeech, afterLastSoundMs,
        note: 'Model-only result. Not evidence about the browser, the app or its latency.' };
    },
    async dispose() { recognizer?.free(); recognizer = null; pending = null; },
  };
};

export const createAdapter: AdapterFactory = createGeneralAdapter((root) => {
  const require = createRequire(join(root, 'package.json'));
  try { return { version: (require('sherpa-onnx/package.json') as { version: string }).version, runtime: require('sherpa-onnx') as GeneralRuntime }; }
  catch (error) { throw new Error('PREREQUISITE_RUNTIME_MISSING: the general speech runtime (sherpa-onnx) is not installed in this checkout.', { cause: error }); }
});
