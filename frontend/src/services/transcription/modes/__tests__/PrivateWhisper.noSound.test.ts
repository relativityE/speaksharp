/**
 * A muted microphone sends only zeros, which never release the warm-up gate: the page said "Getting your mic ready…" for ever.
 * Drives the REAL PrivateWhisper with frames and reads the statuses it publishes and the audio it hands to the final decode.
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('../PrivateWhisper');
import PrivateWhisper from '../PrivateWhisper';
import { Result } from '../types';
import type { MicStream } from '../../utils/types';
import { PRIV_CLOUD_AUDIO } from '../../sttConstants';
import { MIC_NO_SOUND_AFTER_MS } from '@/utils/micSilence';

vi.mock('@xenova/transformers', () => ({}));
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../../engines/PrivateSTT', () => {
  const engine = () => ({
    init: async () => Result.ok('transformers-js'), checkAvailability: async () => ({ isAvailable: true, reason: 'CACHE_HIT', message: 'ready' }),
    transcribe, start: vi.fn(), stop: vi.fn(), destroy: vi.fn(),
    getMetadata: () => ({ candidateId: 'v2:base.en', engineVersion: 'private_v2', modelName: 'base.en', deviceType: 'browser' }), getEngineType: () => 'transformers-js',
  });
  return { PrivateSTT: vi.fn().mockImplementation(engine), createPrivateSTT: vi.fn(engine) };
});

const FRAME = 1024;
const RATE = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
const FRAME_MS = (FRAME / RATE) * 1000;
const tone = (level: number) => Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? level : -level));
const zeros = () => new Float32Array(FRAME);

let status: { type: string; noSound?: boolean }[];
let pw: PrivateWhisper;
let onFrame: (f: Float32Array) => void;
const micStream = (): MicStream => ({
  state: 'ready', sampleRate: RATE, onFrame: vi.fn((cb: (f: Float32Array) => void) => { onFrame = cb; return () => { onFrame = () => undefined; }; }),
  offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
});
/** Plays `seconds` of identical frames at the real frame rate. */
const play = async (seconds: number, frame: () => Float32Array) => {
  for (let t = 0; t < seconds * 1000; t += FRAME_MS) { onFrame(frame()); await vi.advanceTimersByTimeAsync(FRAME_MS); }
};
const saidNoSound = () => status.filter((s) => s.noSound).length;
const live = () => status.some((s) => s.type === 'recording');

beforeEach(async () => {
  vi.useFakeTimers();
  transcribe.mockReset().mockResolvedValue(Result.ok('decoded'));
  status = [];
  pw = new PrivateWhisper({ onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn(), onReady: vi.fn(), onStatusChange: (s) => { status.push(s); } });
  await pw.init();
  await pw.start(micStream());
  status.length = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('a microphone that sends no sound', () => {
  it('muted (only zeros): says so once, and never claims to be recording', async () => {
    await play(MIC_NO_SOUND_AFTER_MS / 1000 - 0.5, zeros);
    expect(saidNoSound(), 'a slow microphone gets time to warm up').toBe(0);
    await play(60, zeros);
    expect(saidNoSound()).toBe(1);
    expect(live()).toBe(false);
  });

  it('unavailable (no frames at all): says so too', async () => {
    await vi.advanceTimersByTimeAsync(MIC_NO_SOUND_AFTER_MS + 10);
    expect(saidNoSound()).toBe(1);
  });

  it('ordinary silence (a live microphone in a quiet room) starts as before and is never called no sound', async () => {
    await play(10, () => tone(0.0003));
    expect(live()).toBe(true);
    expect(saidNoSound()).toBe(0);
  });

  it('recovers by itself when sound arrives, and the wait is no part of the take', async () => {
    await play(30, zeros);
    expect(saidNoSound()).toBe(1);
    await play(4, () => tone(0.2));
    expect(live()).toBe(true);
    await pw.stop();
    const longest = Math.max(...transcribe.mock.calls.map(([audio]) => (audio as Float32Array).length));
    expect(longest / RATE).toBeGreaterThan(3.9); // every sound frame, from the first
    expect(longest / RATE).toBeLessThan(5);      // not the 30 silent seconds
  });

  it('a pause after recording began is not a microphone with no sound, even if it is digital silence', async () => {
    await play(2, () => tone(0.2));
    await play(10, zeros);
    expect(live()).toBe(true);
    expect(saidNoSound()).toBe(0);
  });

  it('a take stopped while waiting says nothing afterwards', async () => {
    await play(1, zeros);
    await pw.stop();
    await vi.advanceTimersByTimeAsync(MIC_NO_SOUND_AFTER_MS * 2);
    expect(saidNoSound()).toBe(0);
  });

  it('a take stopped after the notice never begins, even if sound arrives later', async () => {
    await play(10, zeros);
    expect(saidNoSound()).toBe(1);
    await pw.stop();
    await play(4, () => tone(0.2));
    expect(live()).toBe(false);
  });
});

describe('how long the kept speech is', () => {
  it('counts from the first loud sound to now, pauses included, and not the quiet before it', async () => {
    await play(2, () => tone(0.0005));
    expect(pw.getKeptSpeechSeconds(), 'nobody has spoken yet').toBe(0);
    await play(6, () => tone(0.2));
    await play(3, () => tone(0.0005));
    expect(pw.getKeptSpeechSeconds()).toBeGreaterThan(8.8);
    expect(pw.getKeptSpeechSeconds()).toBeLessThan(9.3);
  });

  it('a first take, whose opening was held back and arrives at once, is as long as the same audio heard as it came', async () => {
    const heldBack = Math.round(2500 / FRAME_MS);
    for (let i = 0; i < heldBack; i++) onFrame(tone(0.2));
    await play(10, () => tone(0.2));
    const first = pw.getKeptSpeechSeconds();
    await pw.stop();
    await pw.start(micStream());
    expect(pw.getKeptSpeechSeconds(), 'nothing is carried into the next take').toBe(0);
    for (let i = 0; i < heldBack; i++) { onFrame(tone(0.2)); await vi.advanceTimersByTimeAsync(FRAME_MS); }
    await play(10, () => tone(0.2));
    expect(pw.getKeptSpeechSeconds()).toBe(first);
    expect(first).toBeGreaterThan(12.4);
  });

  it('a long wait on a muted microphone adds nothing', async () => {
    await play(30, zeros);
    await play(4, () => tone(0.2));
    expect(pw.getKeptSpeechSeconds()).toBeGreaterThan(3.9);
    expect(pw.getKeptSpeechSeconds()).toBeLessThan(4.2);
  });
});
