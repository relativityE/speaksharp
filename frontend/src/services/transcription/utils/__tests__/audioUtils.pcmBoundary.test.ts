/* @vitest-environment happy-dom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { Result } from '../../modes/types';
import { PRIV_STT, PRIV_STT_DERIVED } from '../../sttConstants';
import { captureForPcm } from '../../pcmBoundaryReceipt';

const engine = vi.hoisted(() => ({
  transcribe: vi.fn(), init: vi.fn(), start: vi.fn(), stop: vi.fn(), destroy: vi.fn(),
}));
vi.unmock('../../modes/PrivateWhisper');
vi.unmock('../AudioProcessor'); // the real joining of the kept pieces
vi.mock('@xenova/transformers', () => ({}));
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('../../../audio/pauseDetector', () => ({ PauseDetector: vi.fn(() => ({
  isMeaningfullySilent: () => false, processAudioFrame: () => {}, getCurrentSilenceDurationSeconds: () => 0,
})) }));
vi.mock('../../engines/PrivateSTT', () => ({
  createPrivateSTT: () => ({ ...engine, getEngineType: () => 'transformers-js' }),
}));

import PrivateWhisper from '../../modes/PrivateWhisper';
import { createMicStreamImpl } from '../audioUtils.impl';

type PortMessage = { kind: string; sequence?: number; sourceStart?: number; pcm?: Float32Array; frames?: number; samples?: number };
class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  port = { onmessage: null as ((event: MessageEvent<unknown>) => void) | null, postMessage: vi.fn() };
  connect = vi.fn((target: unknown) => target);
  disconnect = vi.fn();
  constructor(_context: unknown, _name: string, readonly options: { processorOptions: Record<string, unknown> }) {
    FakeWorkletNode.instances.push(this);
  }
  emit(data: PortMessage): void { this.port.onmessage?.({ data } as MessageEvent<unknown>); }
}
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state: AudioContextState = 'running';
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => undefined) };
  source = { connect: vi.fn((target: unknown) => target), disconnect: vi.fn() };
  gain = { gain: { value: 1 }, connect: vi.fn((target: unknown) => target), disconnect: vi.fn() };
  close = vi.fn(async () => undefined);
  resume = vi.fn(async () => undefined);
  createMediaStreamSource = vi.fn(() => this.source);
  createGain = vi.fn(() => this.gain);
  createOscillator = vi.fn();
  createMediaStreamDestination = vi.fn();
  constructor(_options: AudioContextOptions) { FakeAudioContext.instances.push(this); }
}

const trackStop = vi.fn();
const mediaStream = {
  getAudioTracks: () => [{ getSettings: () => ({ sampleRate: 48_000, channelCount: 1 }) }],
  getTracks: () => [{ stop: trackStop }],
} as unknown as MediaStream;
const originalAudioContext = window.AudioContext;
const originalMediaDevices = navigator.mediaDevices;
let captureOrdinal = 1;
const nextCaptureId = () => `00000000-0000-4000-8000-${String(captureOrdinal++).padStart(12, '0')}`;
const latestReceipt = async () => {
  const records = await window.__PRIVATE_PCM_RECEIPTS__?.read() as Array<{
    captureId: string; complete: boolean; workletClosed: boolean; listenerClosed: boolean;
    problems: string[]; receipts: Array<{
      domain: string; samples: number; sha256: string;
      spans: Array<{ start: number | null; samples: number }>;
    }>;
  }>;
  return records[records.length - 1]!;
};
const pcmSha256 = (audio: Float32Array) => {
  const bytes = new Uint8Array(audio.length * 4), view = new DataView(bytes.buffer);
  audio.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return createHash('sha256').update(bytes).digest('hex');
};

beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); FakeWorkletNode.instances = []; FakeAudioContext.instances = [];
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle, randomUUID: vi.fn(nextCaptureId) });
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true, value: { getUserMedia: vi.fn(async () => mediaStream) },
  });
  Object.defineProperty(globalThis, '__TEST__', { configurable: true, value: true });
  window.__SS_E2E__ = { isActive: true, engineType: 'real' };
  window.__PRIVATE_PCM_RECEIPTS_ENABLED__ = true;
  engine.init.mockResolvedValue(Result.ok('transformers-js'));
  engine.transcribe.mockResolvedValue(Result.ok('A grounded synthetic sentence.'));
  engine.destroy.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  delete window.__SS_E2E__; delete window.__PRIVATE_PCM_RECEIPTS_ENABLED__; delete window.__PRIVATE_PCM_RECEIPTS__;
  delete (globalThis as { __TEST__?: boolean }).__TEST__;
  if (originalAudioContext) Object.defineProperty(window, 'AudioContext', { configurable: true, value: originalAudioContext });
  else Reflect.deleteProperty(window, 'AudioContext');
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: originalMediaDevices });
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('composes actual mic transport, queued worklet packet and PrivateWhisper facade into one complete receipt', async () => {
  const decodeCalls: Array<{ audio: Float32Array; final: boolean }> = [];
  engine.transcribe.mockImplementation(async (audio: Float32Array, options?: { final?: boolean }) => {
    decodeCalls.push({ audio: audio.slice(), final: options?.final === true });
    return Result.ok('A grounded synthetic sentence.');
  });
  const stream = await createMicStreamImpl({ sampleRate: 16_000, frameSize: 1024 });
  const mode = new PrivateWhisper({ onTranscriptUpdate: vi.fn(), onReady: vi.fn(), onStatusChange: vi.fn() });
  await mode.init(); await mode.start(stream);
  expect((mode as unknown as { privateSTT: { transcribe: unknown } }).privateSTT.transcribe).toBe(engine.transcribe);
  const node = FakeWorkletNode.instances[0], context = FakeAudioContext.instances[0];
  expect(node.options.processorOptions).toMatchObject({ targetSampleRate: 16_000, frameSize: 1024, pcmReceipt: true });

  const frame = new Float32Array(PRIV_STT_DERIVED.MIN_TRANSCRIPTION_SAMPLES).fill(0.25);
  frame.fill(0, frame.length - 0.2 * 16_000); // Ends in a pause, so the live decode doesn't wait for one (U08).
  node.emit({ kind: 'speaksharp-pcm-frame-v1', sequence: 0, sourceStart: 0, pcm: frame });
  await vi.advanceTimersByTimeAsync(PRIV_STT.PROCESSING_INTERVAL_MS);
  expect(engine.transcribe).toHaveBeenCalled();

  // Stop transport, then deliver a packet that was already queued by the worklet. It must still
  // reach the facade before the final producer watermark rather than being silently discarded.
  stream.stop();
  const queued = new Float32Array(frame.length).fill(0.5);
  node.emit({ kind: 'speaksharp-pcm-frame-v1', sequence: 1, sourceStart: frame.length, pcm: queued });
  await mode.stop();
  node.emit({ kind: 'speaksharp-pcm-closed-v1', frames: 2, samples: frame.length + queued.length });

  const receipt = await latestReceipt();
  const finalCall = decodeCalls.find(call => call.final);
  expect(finalCall).toBeDefined();
  expect(finalCall?.audio.length).toBe(frame.length + queued.length);
  expect(finalCall?.audio.slice(0, frame.length)).toEqual(frame);
  expect(finalCall?.audio.slice(frame.length)).toEqual(queued);

  const listeners = receipt.receipts.filter(row => row.domain === 'listener_delivery');
  const finalDecode = receipt.receipts.find(row => row.domain === 'final_decode_input');
  expect(listeners.reduce((total, row) => total + row.samples, 0)).toBe(frame.length + queued.length);
  expect(listeners.flatMap(row => row.spans).reduce((total, span) => total + span.samples, 0))
    .toBe(frame.length + queued.length);
  expect(listeners.flatMap(row => row.spans).map(span => span.start)).toEqual([0, frame.length]);
  expect(listeners.map(row => row.sha256)).toEqual([pcmSha256(frame), pcmSha256(queued)]);
  expect(finalDecode?.samples).toBe(finalCall?.audio.length);
  expect(finalDecode?.spans.reduce((total, span) => total + span.samples, 0)).toBe(finalCall?.audio.length);
  expect(finalDecode?.sha256).toBe(pcmSha256(finalCall!.audio));
  expect(receipt.complete).toBe(true); expect(receipt.problems).toEqual([]);
  expect(receipt.receipts.map(row => row.domain)).toEqual(expect.arrayContaining([
    'worklet_output', 'listener_delivery', 'live_decode_input', 'final_decode_input',
  ]));
  expect(node.port.postMessage).toHaveBeenCalledTimes(1);
  expect(node.port.postMessage).toHaveBeenCalledWith({ kind: 'speaksharp-pcm-finish-v1' });
  expect(context.close).toHaveBeenCalledTimes(1); expect(trackStop).toHaveBeenCalledTimes(1);

  stream.close();
  expect(node.port.postMessage).toHaveBeenCalledTimes(1);
  expect(context.close).toHaveBeenCalledTimes(1); expect(trackStop).toHaveBeenCalledTimes(1);
});

it('bounds teardown when the producer watermark never arrives and rejects later packets as proof', async () => {
  const stream = await createMicStreamImpl({ sampleRate: 16_000, frameSize: 1024 });
  const node = FakeWorkletNode.instances[0], context = FakeAudioContext.instances[0];
  const frame = new Float32Array([0.5, -0.5]);
  node.emit({ kind: 'speaksharp-pcm-frame-v1', sequence: 0, sourceStart: 0, pcm: frame });
  const capture = captureForPcm(frame);
  expect(capture).toBeDefined();
  capture?.listener(frame); capture?.decode(frame, false); capture?.decode(frame, true); capture?.closeListener();

  stream.stop(); stream.close();
  expect(node.port.postMessage).toHaveBeenCalledTimes(1); expect(trackStop).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1001);
  expect(context.close).toHaveBeenCalledTimes(1);

  // A packet after the timeout cannot revive or complete the displaced capture.
  node.emit({ kind: 'speaksharp-pcm-frame-v1', sequence: 1, sourceStart: frame.length, pcm: frame });
  const receipt = await latestReceipt();
  expect(receipt.complete).toBe(false);
  expect(receipt).toMatchObject({ workletClosed: true, listenerClosed: true });
  expect(receipt.problems).toEqual(expect.arrayContaining(['worklet-metadata', 'late-frame']));
});

/** Half-second pieces of microphone audio, each at its own level, so any piece heard twice shows. */
const PIECE = 8_000;
const level = (i: number) => 0.2 + i * 0.01;
async function takeWithHeldBackOpening(deliver: (stream: Awaited<ReturnType<typeof createMicStreamImpl>>) => Awaited<ReturnType<typeof createMicStreamImpl>>) {
  const finals: Float32Array[] = [];
  engine.transcribe.mockImplementation(async (audio: Float32Array, options?: { final?: boolean }) => {
    if (options?.final) finals.push(audio.slice());
    return Result.ok('A grounded synthetic sentence.');
  });
  const stream = await createMicStreamImpl({ sampleRate: 16_000, frameSize: 1024 });
  const node = FakeWorkletNode.instances[0];
  let sent = 0;
  const speak = () => {
    node.emit({ kind: 'speaksharp-pcm-frame-v1', sequence: sent, sourceStart: sent * PIECE, pcm: new Float32Array(PIECE).fill(level(sent)) });
    sent += 1;
  };
  for (let i = 0; i < 5; i += 1) speak(); // spoken while the engine is still starting
  const mode = new PrivateWhisper({ onTranscriptUpdate: vi.fn(), onReady: vi.fn(), onStatusChange: vi.fn() });
  await mode.init(); await mode.start(deliver(stream));
  const atStart = mode.getKeptSpeechSeconds();
  for (let i = 0; i < 20; i += 1) { speak(); await vi.advanceTimersByTimeAsync(500); }
  const atStop = mode.getKeptSpeechSeconds();
  stream.stop();
  speak(); // already queued when Stop was pressed
  const flushed = mode.getKeptSpeechSeconds();
  await mode.stop();
  const heard = Array.from({ length: finals[0].length / PIECE }, (_, i) => finals[0][i * PIECE]);
  return { atStart, atStop, flushed, heard };
}

it('the kept-speech length counts every piece once: held back, live and flushed at Stop', async () => {
  const take = await takeWithHeldBackOpening((stream) => stream);
  expect(take).toMatchObject({ atStart: 2.5, atStop: 12.5, flushed: 13 });
  // The same audio the final transcript is made from, each piece once and in order.
  expect(take.heard).toEqual(Array.from({ length: 26 }, (_, i) => Math.fround(level(i))));
});

it('negative control: an opening delivered twice would show, in the length and in the audio alike', async () => {
  const take = await takeWithHeldBackOpening((stream) => ({ ...stream, onFrame: (cb) => { stream.onFrame(cb)(); return stream.onFrame(cb); } }));
  expect(take).toMatchObject({ atStart: 5, atStop: 15, flushed: 15.5 });
  expect(take.heard).toHaveLength(31);
});
