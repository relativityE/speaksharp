/**
 * PO 2026-12-24: Stop turns the microphone off at once, not after the final decode and the save. The nightly found the
 * track still live 10 s after Stop (`mic-live-after-stop`): only `destroy()` stopped it, after everything else.
 * The engine takes its audio synchronously at Stop, so the release costs none of it. Only the engine factory and the
 * microphone are replaced; the service and its state machine are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TranscriptionService, { hasEngineNotConfirmedStopped } from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { createMicStream } from '../utils/audioUtils';
import { Result } from '../modes/types';
import type { TranscriptionPolicy } from '../TranscriptionPolicy';

// This suite reads no speech-engine asset. Keep the packaged WASM URLs out of the isolated evidence copy.
vi.mock('../engines/transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));
vi.mock('../STTStrategyFactory');
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));

const policy = { allowPrivate: true, preferredMode: 'private', allowFallback: false, executionIntent: 'test' } as unknown as TranscriptionPolicy;
type Frame = (f: Float32Array) => void;

function fakeTrack() {
  const track = { readyState: 'live' as 'live' | 'ended', stop: vi.fn(() => { track.readyState = 'ended'; }) };
  return track;
}

function fakeMic() {
  const listeners = new Set<Frame>();
  const tracks = [fakeTrack(), fakeTrack()];
  const mic = {
    state: 'ready', sampleRate: 16000, get live() { return tracks.some((t) => t.readyState === 'live'); }, tracks,
    _mediaStream: { getTracks: () => tracks }, close: vi.fn(), offFrame: vi.fn(),
    stop: vi.fn(() => { tracks.forEach((t) => t.stop()); }),
    onFrame: vi.fn((cb: Frame) => { listeners.add(cb); return () => { listeners.delete(cb); }; }),
    say: (value: number) => { if (mic.live) listeners.forEach((cb) => cb(new Float32Array(4).fill(value))); },
  };
  return mic;
}

/** As PrivateWhisper does: it owns its frame listener, and drops it (keeping what it heard) in the synchronous start of stop(). */
function installEngine(decode: () => Promise<void>, over: { stopThrows?: Error; terminate?: () => Promise<void> } = {}) {
  const heard: number[] = [];
  const atStop: { micLive: boolean | null; heard: number } = { micLive: null, heard: 0 };
  vi.mocked(STTStrategyFactory.create).mockImplementation(() => {
    let off: () => void = () => undefined;
    let mic: ReturnType<typeof fakeMic> | null = null;
    return {
      checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }),
      init: vi.fn().mockResolvedValue(Result.ok(undefined)),
      start: vi.fn(async (m: ReturnType<typeof fakeMic>) => { mic = m; off = m.onFrame((f) => { heard.push(f[0]); }); }),
      stop: over.stopThrows
        ? vi.fn(() => { throw over.stopThrows; })
        : vi.fn(async () => { atStop.micLive = mic?.live ?? null; atStop.heard = heard.length; off(); await decode(); }),
      terminate: vi.fn(over.terminate ?? (() => Promise.resolve())),
      getTranscript: vi.fn(async () => heard.map((v) => `w${v}`).join(' ')),
      getEngineType: vi.fn().mockReturnValue('transformers-js'),
      getLastHeartbeatTimestamp: vi.fn(() => Date.now()),
    } as never;
  });
  return { heard, atStop };
}

describe('Stop turns the microphone off before the final decode', () => {
  let services: TranscriptionService[];
  const start = async (mic: ReturnType<typeof fakeMic>) => {
    vi.mocked(createMicStream).mockResolvedValueOnce(mic as never);
    const service = new TranscriptionService({ policy, mockMic: mic } as never);
    services.push(service);
    await service.startTranscription(policy);
    expect(service.getState()).toBe('RECORDING');
    return service;
  };
  beforeEach(() => { vi.clearAllMocks(); services = []; });
  afterEach(async () => { for (const s of services) await s.destroy().catch(() => undefined); });

  it('CASUALTY: the microphone is off while the final decode still runs, and no audio heard before Stop is lost', async () => {
    let finish!: () => void;
    const engine = installEngine(() => new Promise<void>((r) => { finish = r; }));
    const mic = fakeMic();
    const service = await start(mic);
    mic.say(1); mic.say(2); mic.say(3);

    const stopping = service.stopTranscription();
    // Same task: nothing said up to the press is missed, and the engine had it all before the microphone went off.
    expect(engine.atStop).toEqual({ micLive: true, heard: 3 });
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(mic.live).toBe(false);
    mic.say(4);

    finish();
    expect(await stopping).toMatchObject({ success: true, transcript: 'w1 w2 w3' });
  });

  it('CASUALTY: a final decode that never ends leaves the microphone off', async () => {
    installEngine(() => new Promise<void>(() => undefined));
    const mic = fakeMic();
    const service = await start(mic);
    void service.stopTranscription();
    await Promise.resolve();
    expect(mic.live).toBe(false);
  });

  it('CASUALTY: a final decode that fails leaves the microphone off, and the failure is still reported', async () => {
    installEngine(() => Promise.reject(new Error('decode failed')));
    const mic = fakeMic();
    const service = await start(mic);
    expect(await service.stopTranscription()).toMatchObject({ success: false });
    expect(mic.live).toBe(false);
  });

  it('a microphone that throws while stopping does not cost the take its transcript', async () => {
    installEngine(() => Promise.resolve());
    const mic = fakeMic();
    const service = await start(mic);
    mic.say(7);
    mic.stop.mockImplementation(() => { throw new Error('device gone'); });
    expect(await service.stopTranscription()).toMatchObject({ success: true, transcript: 'w7' });
    // Its tracks are stopped one by one instead: the readback, not the call, says the microphone is off.
    expect(mic.tracks.map((t) => t.readyState)).toEqual(['ended', 'ended']);
    expect(service.didConfirmTermination()).toBe(true);
    expect(hasEngineNotConfirmedStopped()).toBe(false);
  });

  it('CASUALTY: a frame listener that throws while detaching does not leave the microphone on', async () => {
    installEngine(() => Promise.resolve());
    const mic = fakeMic();
    const service = await start(mic);
    mic.say(7);
    (service as unknown as { micFrameDisposer: () => void }).micFrameDisposer = () => { throw new Error('graph already closed'); };
    expect(await service.stopTranscription()).toMatchObject({ success: true, transcript: 'w7' });
    expect(mic.tracks.map((t) => t.readyState)).toEqual(['ended', 'ended']);
  });

  it('CASUALTY: one track that refuses to stop does not keep the other on, the take keeps its words, and nothing claims the microphone is off until it is', async () => {
    installEngine(() => Promise.resolve());
    const mic = fakeMic();
    const service = await start(mic);
    mic.say(7);
    mic.tracks[0]!.stop.mockImplementation(() => { throw new Error('device busy'); });
    expect(await service.stopTranscription()).toMatchObject({ success: true, transcript: 'w7' });
    expect(mic.tracks.map((t) => t.readyState)).toEqual(['live', 'ended']);
    expect(service.didConfirmTermination(), 'a live track is not a confirmed stop').toBe(false);
    expect(hasEngineNotConfirmedStopped()).toBe(true);

    // The next take's own microphone is never touched by the retry.
    const next = fakeMic();
    await start(next);
    mic.tracks[0]!.stop.mockImplementation(() => { mic.tracks[0]!.readyState = 'ended'; });
    await service.destroy();
    expect(mic.tracks.map((t) => t.readyState), 'teardown tries the same tracks again').toEqual(['ended', 'ended']);
    expect(service.didConfirmTermination()).toBe(true);
    expect(next.tracks.map((t) => t.readyState)).toEqual(['live', 'live']);
    expect(next.stop).not.toHaveBeenCalled();
  });

  it('CASUALTY (review): an engine whose stop() throws before returning anything still has its microphone turned off', async () => {
    installEngine(() => Promise.resolve(), { stopThrows: new Error('engine already gone') });
    const mic = fakeMic();
    const service = await start(mic);
    expect(await service.stopTranscription()).toMatchObject({ success: false });
    expect(mic.tracks.map((t) => t.readyState)).toEqual(['ended', 'ended']);
  });

  it('CASUALTY (review): teardown that ends the last track publishes the stop proof the normal Stop already earned, even if a redundant terminate rejects', async () => {
    installEngine(() => Promise.resolve(), { terminate: () => Promise.reject(new Error('already terminated')) });
    const mic = fakeMic();
    const service = await start(mic);
    mic.tracks[0]!.stop.mockImplementation(() => { throw new Error('device busy'); });
    expect(await service.stopTranscription()).toMatchObject({ success: true });
    expect(service.didConfirmTermination(), 'engine done, microphone still on').toBe(false);
    mic.tracks[0]!.stop.mockImplementation(() => { mic.tracks[0]!.readyState = 'ended'; });
    await service.destroy();
    expect(mic.tracks.map((t) => t.readyState)).toEqual(['ended', 'ended']);
    expect(service.didConfirmTermination()).toBe(true);
    expect(hasEngineNotConfirmedStopped()).toBe(false);
  });

  it('NEGATIVE (review): teardown that ends the last track never vouches for an engine that was not proven stopped', async () => {
    installEngine(() => Promise.reject(new Error('decode failed')), { terminate: () => Promise.reject(new Error('worker hung')) });
    const mic = fakeMic();
    const service = await start(mic);
    mic.tracks[0]!.stop.mockImplementation(() => { throw new Error('device busy'); });
    expect(await service.stopTranscription()).toMatchObject({ success: false });
    mic.tracks[0]!.stop.mockImplementation(() => { mic.tracks[0]!.readyState = 'ended'; });
    await service.destroy();
    expect(mic.tracks.map((t) => t.readyState), 'the microphone itself is off').toEqual(['ended', 'ended']);
    expect(service.didConfirmTermination(), 'the engine is not proven stopped').toBe(false);
    expect(hasEngineNotConfirmedStopped()).toBe(true);
  });

  it('a microphone that never confirms stays reported as not confirmed after teardown', async () => {
    installEngine(() => Promise.resolve());
    const mic = fakeMic();
    const service = await start(mic);
    mic.tracks[0]!.stop.mockImplementation(() => undefined);
    await service.stopTranscription();
    await service.destroy();
    expect(service.didConfirmTermination()).toBe(false);
    expect(hasEngineNotConfirmedStopped()).toBe(true);
  });

  it('the earlier take\'s late teardown never touches the next take\'s microphone', async () => {
    installEngine(() => Promise.resolve());
    const first = fakeMic();
    const one = await start(first);
    await one.stopTranscription();
    const second = fakeMic();
    await start(second);
    await one.destroy();
    expect(first.stop).toHaveBeenCalledTimes(1);
    expect(second.stop).not.toHaveBeenCalled();
    expect(second.live).toBe(true);
  });
});
