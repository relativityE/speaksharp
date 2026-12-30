// @vitest-environment happy-dom
/**
 * Sam 2026-12-24: the same promise as TranscriptionService.micOffAtStop, on the shipping Private strategy. PrivateWhisper and the
 * service are real; only the decoder is replaced. The last audio frame before Stop is in the final decode's input, and every
 * track the take owned reads `ended` while that decode is still running.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../modes/PrivateWhisper');
vi.mock('@xenova/transformers', () => ({}));
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
  TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('../STTStrategyFactory');
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));
const decoder = vi.hoisted(() => ({ transcribe: vi.fn() }));
vi.mock('../engines/PrivateSTT', () => {
  const make = () => ({
    init: vi.fn(async () => ({ isOk: true, data: undefined })), checkAvailability: vi.fn(async () => ({ isAvailable: true })),
    transcribe: decoder.transcribe, start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined),
    terminate: vi.fn(async () => undefined), destroy: vi.fn(async () => undefined), updateOptions: vi.fn(),
    getMetadata: () => ({ candidateId: 'v2:base.en', engineVersion: 'private_v2', modelName: 'base.en', deviceType: 'browser' }),
    getEngineType: () => 'transformers-js', getLastHeartbeatTimestamp: () => Date.now(),
  });
  return { PrivateSTT: vi.fn(make), createPrivateSTT: vi.fn(make) };
});

import TranscriptionService from '../TranscriptionService';
import PrivateWhisper from '../modes/PrivateWhisper';
import { STTStrategyFactory } from '../STTStrategyFactory';
import type { TranscriptionPolicy } from '../TranscriptionPolicy';

const policy = { allowPrivate: true, preferredMode: 'private', allowFallback: false, executionIntent: 'test' } as unknown as TranscriptionPolicy;
type Decoded = { isOk: true; data: string };

function realMic() {
  const listeners = new Set<(f: Float32Array) => void>();
  const tracks = [0, 1].map(() => {
    const t = { kind: 'audio', readyState: 'live' as 'live' | 'ended', stop: () => { t.readyState = 'ended'; } };
    return t;
  });
  return {
    state: 'ready', sampleRate: 16_000, tracks, _mediaStream: { getTracks: () => tracks }, close: vi.fn(), offFrame: vi.fn(),
    stop: () => tracks.forEach((t) => t.stop()),
    onFrame: (cb: (f: Float32Array) => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    say: (level: number, samples = 16_000) => listeners.forEach((cb) => cb(new Float32Array(samples).fill(level))),
  };
}

describe('Stop on the real Private strategy', () => {
  const services: TranscriptionService[] = [];
  afterEach(async () => { for (const s of services.splice(0)) await s.destroy().catch(() => undefined); vi.clearAllMocks(); });

  it('CASUALTY: the last frame before Stop is decoded, and every track is ended before the decode answers; a late answer never reaches the next take', async () => {
    const finals: { audio: Float32Array; answer: (r: Decoded) => void }[] = [];
    decoder.transcribe.mockImplementation((audio: Float32Array, options?: { final?: boolean; spokenFillers?: boolean }) =>
      options?.spokenFillers
        ? new Promise<Decoded>((answer) => { finals.push({ audio: audio.slice(0), answer }); })
        : Promise.resolve({ isOk: true, data: '' }));
    vi.mocked(STTStrategyFactory.create).mockImplementation(((_mode: unknown, options: never) => new PrivateWhisper(options)) as never);
    const start = async (mic: ReturnType<typeof realMic>) => {
      const service = new TranscriptionService({ policy, mockMic: mic, onTranscriptUpdate: vi.fn() } as never);
      services.push(service);
      await service.startTranscription(policy);
      expect(service.getState()).toBe('RECORDING');
      return service;
    };

    const mic = realMic();
    const service = await start(mic);
    mic.say(0.25); mic.say(0.25);
    mic.say(0.75, 4_096); // the distinguishable last frame, delivered in the task Stop is pressed in
    const stopping = service.stopTranscription();
    await vi.waitFor(() => expect(finals).toHaveLength(1), { timeout: 5_000 });

    expect(mic.tracks.map((t) => t.readyState), 'read while the decode still runs').toEqual(['ended', 'ended']);
    const heard = finals[0]!.audio;
    expect(heard.filter((v) => v === 0.75).length, 'the whole last frame').toBe(4_096);
    expect(heard[heard.length - 1]).toBe(0.75);
    expect(heard.filter((v) => v === 0.25).length).toBe(32_000);

    // Repeat: a second take records while the first is still being decoded.
    const next = realMic();
    const second = await start(next);
    next.say(0.5, 16_000);
    finals[0]!.answer({ isOk: true, data: 'the first take in full' });
    expect(await stopping).toMatchObject({ success: true, transcript: 'the first take in full' });
    await service.destroy();
    expect(next.tracks.map((t) => t.readyState), "the next take's microphone").toEqual(['live', 'live']);

    const secondStopping = second.stopTranscription();
    await vi.waitFor(() => expect(finals).toHaveLength(2), { timeout: 5_000 });
    expect(next.tracks.map((t) => t.readyState)).toEqual(['ended', 'ended']);
    expect(finals[1]!.audio.every((v) => v === 0.5), 'none of the first take').toBe(true);
    finals[1]!.answer({ isOk: true, data: 'the second take' });
    expect(await secondStopping).toMatchObject({ success: true, transcript: 'the second take' });
  }, 20_000);

  it.each([
    ['no words', { isOk: true, data: '' }],
    ['an error', { isOk: false, error: new Error('worker transcription failed') }],
  ])('first words shown only as a preview, then %s from the final and the last-chance decode: the preview is saved and marked incomplete', async (_name, failed) => {
    let live: unknown = { isOk: true, data: 'here is our plan for the week' };
    decoder.transcribe.mockImplementation(async (_audio: Float32Array, options?: { spokenFillers?: boolean }) => {
      if (options?.spokenFillers) { live = failed; return failed; }
      return live;
    });
    vi.mocked(STTStrategyFactory.create).mockImplementation(((_mode: unknown, options: never) => new PrivateWhisper(options)) as never);
    const shown = vi.fn();
    const mic = realMic();
    const service = new TranscriptionService({ policy, mockMic: mic, onTranscriptUpdate: shown } as never);
    services.push(service);
    await service.startTranscription(policy);
    mic.say(0.25, 32_000); mic.say(0, 4_000);
    await vi.waitFor(() => expect(shown).toHaveBeenCalledWith(expect.objectContaining({ transcript: expect.objectContaining({ partial: expect.stringContaining('here is our plan') }) })), { timeout: 5_000 });
    expect(shown.mock.calls.some(([update]) => update.transcript.final), 'nothing was committed').toBe(false);
    const saved = await service.stopTranscription();
    expect(saved).toMatchObject({ success: true, transcriptIncomplete: true });
    expect(saved?.transcript).toContain('here is our plan');
  });

  it('CONTROL: no words live and none at the end is silence: nothing is saved and nothing is marked', async () => {
    decoder.transcribe.mockImplementation(async () => ({ isOk: true, data: '' }));
    vi.mocked(STTStrategyFactory.create).mockImplementation(((_mode: unknown, options: never) => new PrivateWhisper(options)) as never);
    const mic = realMic();
    const service = new TranscriptionService({ policy, mockMic: mic, onTranscriptUpdate: vi.fn() } as never);
    services.push(service);
    await service.startTranscription(policy);
    mic.say(0.25, 32_000); mic.say(0, 4_000);
    const saved = await service.stopTranscription();
    expect(saved?.transcript).toBe('');
    expect(saved?.transcriptIncomplete).toBeUndefined();
  });
});
