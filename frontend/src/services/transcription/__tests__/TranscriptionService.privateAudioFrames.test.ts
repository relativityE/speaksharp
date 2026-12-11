/**
 * Private takes must feed pause / mic-level analysis.
 *
 * Production wiring (SessionPage → useSessionLifecycle → useSpeechRecognition_prod → SpeechRuntimeController): the
 * controller attaches its callbacks with `service.subscribe()`. For Private, the service's own mic pump does NOT
 * analyse frames (`shouldAnalyzeFrames = mode !== 'private'`); the engine owns the mic and forwards each frame
 * through its `onAudioData` (PrivateWhisper.onStart → mic.onFrame(listener) → this.onAudioData(frame)). Before the
 * fix those frames stopped inside the service, so every Private take saved zero pauses.
 *
 * Only the engine factory and the microphone are replaced; the service, its FSM, its callback isolation and the
 * PauseDetector are real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import TranscriptionService from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { Result } from '../modes/types';
import type { TranscriptionModeOptions } from '../modes/types';
import type { MicStream } from '../utils/types';
import type { TranscriptionPolicy } from '../TranscriptionPolicy';
import { PauseDetector } from '../../audio/pauseDetector';

vi.mock('../STTStrategyFactory');
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

const policyFor = (mode: 'private' | 'mock') => ({
  allowPrivate: true, preferredMode: mode, allowFallback: false, executionIntent: 'test',
} as unknown as TranscriptionPolicy);

const frame = (amplitude: number) => new Float32Array(1600).fill(amplitude);
/** 1 s speech, 1.5 s silence, 1 s speech at 100 ms frames: exactly one pause. */
const takeWithOnePause = (): Float32Array[] => [
  ...Array.from({ length: 10 }, () => frame(0.3)),
  ...Array.from({ length: 15 }, () => frame(0)),
  ...Array.from({ length: 10 }, () => frame(0.3)),
];

type Engine = {
  options: TranscriptionModeOptions;
  emit: (frames: Float32Array[]) => void;
};

/** Each created engine records the isolated callbacks the service handed it, as PrivateWhisper's constructor does. */
function installEngines(): Engine[] {
  const engines: Engine[] = [];
  vi.mocked(STTStrategyFactory.create).mockImplementation((_mode, options) => {
    const engine: Engine = {
      options: options as TranscriptionModeOptions,
      emit: (frames) => frames.forEach((f) => engine.options.onAudioData?.(f)),
    };
    engines.push(engine);
    return {
      checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }),
      init: vi.fn().mockResolvedValue(Result.ok(undefined)),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      terminate: vi.fn().mockResolvedValue(undefined),
      getEngineType: vi.fn().mockReturnValue('transformers-js'),
      getLastHeartbeatTimestamp: vi.fn(() => Date.now()),
    } as never;
  });
  return engines;
}

describe('Private takes feed pause analysis (controller attached via subscribe)', () => {
  let micListener: ((f: Float32Array) => void) | null;
  let mic: MicStream;
  let received: Float32Array[];
  let services: TranscriptionService[];

  const attach = (mode: 'private' | 'mock') => {
    const service = new TranscriptionService({ policy: policyFor(mode), mockMic: mic } as never);
    service.subscribe({ onAudioData: (data: Float32Array) => { received.push(data); } }, 'SpeechRuntimeController');
    services.push(service);
    return service;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    received = [];
    services = [];
    micListener = null;
    mic = {
      state: 'ready', sampleRate: 16000, stop: vi.fn(), close: vi.fn(), offFrame: vi.fn(),
      onFrame: vi.fn((listener: (f: Float32Array) => void) => { micListener = listener; return () => { micListener = null; }; }),
    } as unknown as MicStream;
  });

  afterEach(async () => {
    for (const service of services) await service.destroy().catch(() => {});
  });

  it('delivers every frame of the active Private engine exactly once, and the pause is counted', async () => {
    const engines = installEngines();
    const service = attach('private');
    await service.startTranscription(policyFor('private'));
    expect(service.getState()).toBe('RECORDING');
    expect(micListener, 'Private: the service pump does not analyse frames itself').toBeNull();

    const sent = takeWithOnePause();
    engines[0].emit(sent);

    expect(received).toHaveLength(sent.length);
    received.forEach((f, i) => expect(f).toBe(sent[i]));

    const detector = new PauseDetector(undefined, undefined, 0);
    received.forEach((f, i) => detector.processAudioFrame(f, (i + 1) * 100));
    expect(detector.getMetrics(received.length * 100).totalPauses).toBe(1);
  });

  it('delivers nothing from a superseded engine, while the current engine still delivers', async () => {
    const engines = installEngines();
    const service = attach('private');
    await service.init();
    service.reset();
    await service.startTranscription(policyFor('private'));
    expect(engines).toHaveLength(2);

    engines[0].emit([frame(0.3), frame(0.3)]);
    expect(received).toHaveLength(0);

    engines[1].emit([frame(0.3)]);
    expect(received).toHaveLength(1);
  });

  it('delivers nothing after the service is terminated', async () => {
    const engines = installEngines();
    const service = attach('private');
    await service.startTranscription(policyFor('private'));
    await service.destroy();

    engines[0].emit([frame(0.3), frame(0)]);
    expect(received).toHaveLength(0);
  });

  it('non-Private (mock) frames still come only from the service mic pump: once each, never doubled', async () => {
    const engines = installEngines();
    const service = attach('mock');
    await service.startTranscription(policyFor('mock'));
    expect(micListener, 'mock: the service pump analyses frames').not.toBeNull();

    const sent = [frame(0.3), frame(0), frame(0.3)];
    sent.forEach((f) => micListener!(f));
    expect(received).toHaveLength(sent.length);
    sent.forEach((f, i) => expect(received[i]).toEqual(f));
    expect(engines).toHaveLength(1);
  });
});
