/**
 * PO 2026-12-24: Stop turns the microphone off at once, not after the final decode and the save. The nightly found the
 * track still live 10 s after Stop (`mic-live-after-stop`): only `destroy()` stopped it, after everything else.
 * The engine takes its audio synchronously at Stop, so the release costs none of it. Only the engine factory and the
 * microphone are replaced; the service and its state machine are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TranscriptionService from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { createMicStream } from '../utils/audioUtils';
import { Result } from '../modes/types';
import type { TranscriptionPolicy } from '../TranscriptionPolicy';

vi.mock('../STTStrategyFactory');
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));

const policy = { allowPrivate: true, preferredMode: 'private', allowFallback: false, executionIntent: 'test' } as unknown as TranscriptionPolicy;
type Frame = (f: Float32Array) => void;

function fakeMic() {
  const listeners = new Set<Frame>();
  const mic = {
    state: 'ready', sampleRate: 16000, live: true, close: vi.fn(), offFrame: vi.fn(),
    stop: vi.fn(() => { mic.live = false; }),
    onFrame: vi.fn((cb: Frame) => { listeners.add(cb); return () => { listeners.delete(cb); }; }),
    say: (value: number) => { if (mic.live) listeners.forEach((cb) => cb(new Float32Array(4).fill(value))); },
  };
  return mic;
}

/** As PrivateWhisper does: it owns its frame listener, and drops it (keeping what it heard) in the synchronous start of stop(). */
function installEngine(decode: () => Promise<void>) {
  const heard: number[] = [];
  const atStop: { micLive: boolean | null; heard: number } = { micLive: null, heard: 0 };
  vi.mocked(STTStrategyFactory.create).mockImplementation(() => {
    let off: () => void = () => undefined;
    let mic: ReturnType<typeof fakeMic> | null = null;
    return {
      checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }),
      init: vi.fn().mockResolvedValue(Result.ok(undefined)),
      start: vi.fn(async (m: ReturnType<typeof fakeMic>) => { mic = m; off = m.onFrame((f) => { heard.push(f[0]); }); }),
      stop: vi.fn(async () => { atStop.micLive = mic?.live ?? null; atStop.heard = heard.length; off(); await decode(); }),
      terminate: vi.fn().mockResolvedValue(undefined),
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
