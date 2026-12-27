/**
 * Core J1–J9 recording paths that main's merged coverage (CI 47966762743, ab7ab1ca) showed no test reached.
 *
 * Each case drives the real TranscriptionService and its real FSM; only the engine (STTStrategyFactory) and
 * the microphone (createMicStream) are replaced, because those are the browser/hardware boundaries.
 *
 *  - One recording, one engine: callbacks from a superseded engine never reach the page (STT integrity).
 *  - J7.a: a microphone refused at Start (Private model not yet downloaded) fails that Start only — the page
 *    keeps "download-required", no other engine is created, and nothing starts recording.
 *  - Stop pressed while the engine is still initializing tears the engine down and saves nothing.
 *  - J7.b/c: abandoning a pending Private download clears progress and aborts the in-flight request.
 *  - The engine-freeze watchdog warns once on drift and announces recovery once the heartbeat resumes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import TranscriptionService from '../TranscriptionService';
import { STTStrategyFactory } from '../STTStrategyFactory';
import { TranscriptionError } from '../errors';
import { Result } from '../modes/types';
import type { TranscriptionModeOptions } from '../modes/types';
import type { NavigateFunction } from 'react-router-dom';
import { createMicStream } from '../utils/audioUtils';
import type { SttStatus } from '@/types/transcription';
import type { MicStream } from '../utils/types';
import type { TranscriptionPolicy } from '../TranscriptionPolicy';
import { pageModelStatus, resetPageModelStatusForTests } from '../pageModelStatus';
import { useSessionStore } from '@/stores/useSessionStore';

// The speech engine's own files are not part of this check; without this the test cannot load where packages are linked in (CI's evidence run).
vi.mock('../engines/transformersV2WasmAssets', () => {
    const prefix = '/test-private-v2/';
    const files = ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm'];
    return {
        TRANSFORMERS_V2_WASM_PATH_PREFIX: prefix,
        TRANSFORMERS_V2_WASM_ASSET_URLS: Object.fromEntries(files.map(file => [file, prefix + file])),
    };
});
vi.mock('../STTStrategyFactory');
vi.mock('../utils/audioUtils', () => ({ createMicStream: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

type FakeStrategy = {
  checkAvailability: ReturnType<typeof vi.fn>;
  init: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  getEngineType: ReturnType<typeof vi.fn>;
  getLastHeartbeatTimestamp: ReturnType<typeof vi.fn>;
  getTranscript: ReturnType<typeof vi.fn>;
};

const fakeStrategy = (overrides: Partial<FakeStrategy> = {}): FakeStrategy => ({
  checkAvailability: vi.fn().mockResolvedValue({ isAvailable: true }),
  init: vi.fn().mockResolvedValue(Result.ok(undefined)),
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  terminate: vi.fn().mockResolvedValue(undefined),
  getEngineType: vi.fn().mockReturnValue('mock'),
  getLastHeartbeatTimestamp: vi.fn().mockReturnValue(Date.now()),
  getTranscript: vi.fn().mockResolvedValue(''),
  ...overrides,
});

const okMic = (): MicStream => ({
  state: 'ready',
  sampleRate: 16000,
  stop: vi.fn(),
  close: vi.fn(),
  onFrame: vi.fn().mockReturnValue(() => {}),
  offFrame: vi.fn(),
} as unknown as MicStream);

const privatePolicy = {
  allowNative: false,
  allowPrivate: true,
  allowCloud: true,
  preferredMode: 'private',
  allowFallback: false,
  executionIntent: 'test',
} as unknown as TranscriptionPolicy;

describe('TranscriptionService — core journey paths', () => {
  let statuses: SttStatus[];
  let onReady: ReturnType<typeof vi.fn>;
  let onModelLoadProgress: ReturnType<typeof vi.fn>;
  let onAudioData: ReturnType<typeof vi.fn>;
  let onCaptureLimitReached: ReturnType<typeof vi.fn>;
  let onMicrophoneLost: ReturnType<typeof vi.fn>;
  let services: TranscriptionService[];

  const createdCallbacks = (): TranscriptionModeOptions[] =>
    vi.mocked(STTStrategyFactory.create).mock.calls.map((call) => call[1] as TranscriptionModeOptions);
  const createdModes = (): string[] =>
    vi.mocked(STTStrategyFactory.create).mock.calls.map((call) => String(call[0]));

  const makeService = (opts: { policy?: TranscriptionPolicy; mockMic?: MicStream } = {}) => {
    const service = new TranscriptionService({
      onTranscriptUpdate: vi.fn(),
      onModelLoadProgress,
      onReady,
      onAudioData,
      onCaptureLimitReached,
      onMicrophoneLost,
      onStatusChange: (s: SttStatus) => statuses.push(s),
      session: null,
      navigate: vi.fn() as unknown as NavigateFunction,
      getAssemblyAIToken: vi.fn(),
      ...(opts.policy ? { policy: opts.policy } : {}),
      ...(opts.mockMic ? { mockMic: opts.mockMic } : {}),
    } as unknown as ConstructorParameters<typeof TranscriptionService>[0]);
    services.push(service);
    return service;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetPageModelStatusForTests();
    statuses = [];
    services = [];
    onReady = vi.fn();
    onModelLoadProgress = vi.fn();
    onAudioData = vi.fn();
    onCaptureLimitReached = vi.fn();
    onMicrophoneLost = vi.fn();
    vi.mocked(createMicStream).mockResolvedValue(okMic());
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const service of services) {
      await service.destroy().catch(() => {});
    }
  });

  it('passes the recording-limit signal to the callback the service was created with', async () => {
    vi.mocked(STTStrategyFactory.create).mockReturnValueOnce(fakeStrategy() as unknown as ReturnType<typeof STTStrategyFactory.create>);
    const service = makeService({ policy: privatePolicy, mockMic: okMic() });
    await service.init();
    const info = { bufferedSeconds: 900, limitSeconds: 900 };
    createdCallbacks()[0].onCaptureLimitReached?.(info);
    expect(onCaptureLimitReached).toHaveBeenCalledExactlyOnceWith(info);
  });

  describe('the microphone disconnects', () => {
    /** A microphone whose track ends the way the browser ends it: `ended` fires for a lost device, never for our own stop(). */
    const trackedMic = () => {
      const track = Object.assign(new EventTarget(), { readyState: 'live' as MediaStreamTrackState, stop: vi.fn() });
      track.stop.mockImplementation(() => { track.readyState = 'ended'; });
      const mic = { ...okMic(), _mediaStream: { getTracks: () => [track], getAudioTracks: () => [track] } } as unknown as MicStream;
      return { mic, unplug: () => { track.readyState = 'ended'; track.dispatchEvent(new Event('ended')); } };
    };
    const start = async (mic: MicStream) => {
      vi.mocked(STTStrategyFactory.create).mockReturnValue(fakeStrategy() as unknown as ReturnType<typeof STTStrategyFactory.create>);
      const service = makeService({ policy: privatePolicy, mockMic: mic });
      await service.init();
      await service.startTranscription(privatePolicy);
      expect(service.getState()).toBe('RECORDING');
      return service;
    };

    it('tells the app once when it is lost during a take', async () => {
      const { mic, unplug } = trackedMic();
      await start(mic);
      unplug();
      unplug();
      expect(onMicrophoneLost).toHaveBeenCalledTimes(1);
    });

    it('tells the app when the microphone it was handed had already ended, since no event will follow', async () => {
      const { mic, unplug } = trackedMic();
      unplug();
      vi.mocked(createMicStream).mockResolvedValueOnce(mic);
      vi.mocked(STTStrategyFactory.create).mockReturnValue(fakeStrategy() as unknown as ReturnType<typeof STTStrategyFactory.create>);
      await makeService({ policy: privatePolicy }).init();
      expect(onMicrophoneLost).toHaveBeenCalledTimes(1);
    });

    it('says nothing when the take is stopped by the app, or when a finished take\'s microphone ends later', async () => {
      const { mic, unplug } = trackedMic();
      const service = await start(mic);
      await service.stopTranscription();
      unplug();
      expect(onMicrophoneLost).not.toHaveBeenCalled();
    });

    it('opens the microphone available now when the one it held was unplugged before Start', async () => {
      const [gone, now] = [trackedMic(), trackedMic()];
      vi.mocked(createMicStream).mockResolvedValueOnce(gone.mic).mockResolvedValueOnce(now.mic);
      const engine = fakeStrategy();
      vi.mocked(STTStrategyFactory.create).mockReturnValue(engine as unknown as ReturnType<typeof STTStrategyFactory.create>);
      const service = makeService({ policy: privatePolicy });
      await service.init();
      gone.unplug();
      await service.startTranscription(privatePolicy);
      expect(service.getState()).toBe('RECORDING');
      expect(vi.mocked(engine.start).mock.calls[0][0]).toBe(now.mic);
    });
  });

  describe('one recording, one engine', () => {
    it('drops every callback from a superseded engine while the current engine still reaches the page', async () => {
      const engines = [fakeStrategy(), fakeStrategy()];
      vi.mocked(STTStrategyFactory.create)
        .mockReturnValueOnce(engines[0] as unknown as ReturnType<typeof STTStrategyFactory.create>)
        .mockReturnValueOnce(engines[1] as unknown as ReturnType<typeof STTStrategyFactory.create>);

      const service = makeService({ policy: privatePolicy, mockMic: okMic() });
      await service.init();
      expect(service.getState()).toBe('READY');

      // A new take replaces the engine (reset is the owned teardown before the next initialization).
      service.reset();
      await service.init();
      expect(service.getState()).toBe('READY');
      expect(STTStrategyFactory.create).toHaveBeenCalledTimes(2);

      const [stale, current] = createdCallbacks();
      onReady.mockClear();
      onModelLoadProgress.mockClear();
      const statusCountBefore = statuses.length;

      stale.onReady?.();
      stale.onModelLoadProgress?.(42);
      stale.onStatusChange?.({ type: 'info', message: 'stale engine status' });
      stale.onTranscriptUpdate?.({ transcript: { final: 'from the old engine' } } as never);
      stale.onError?.(TranscriptionError.engineFailure('private', 'stale engine failure'));

      expect(onReady).not.toHaveBeenCalled();
      expect(onModelLoadProgress).not.toHaveBeenCalled();
      expect(statuses.slice(statusCountBefore).map((s) => s.message)).not.toContain('stale engine status');
      expect(service.getState(), 'a superseded engine error must not fail the current take').toBe('READY');

      // Positive control: the same calls on the current engine DO reach the page.
      current.onReady?.();
      current.onStatusChange?.({ type: 'info', message: 'current engine status' });
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(statuses.map((s) => s.message)).toContain('current engine status');
      current.onError?.(TranscriptionError.engineFailure('private', 'current engine failure'));
      expect(service.getState()).toBe('FAILED');
    });

    it('drives Private "Starting…" vs "Speak now" from the current engine\'s own warming/recording status', async () => {
      vi.mocked(STTStrategyFactory.create).mockReturnValue(
        fakeStrategy() as unknown as ReturnType<typeof STTStrategyFactory.create>,
      );
      const service = makeService({ policy: privatePolicy, mockMic: okMic() });
      await service.init();
      const [callbacks] = createdCallbacks();

      callbacks.onStatusChange?.({ type: 'warming', message: 'Starting…' });
      expect((service as unknown as { privateMicReadyToSpeak: boolean }).privateMicReadyToSpeak).toBe(false);
      callbacks.onStatusChange?.({ type: 'recording', message: 'Speak now' });
      expect((service as unknown as { privateMicReadyToSpeak: boolean }).privateMicReadyToSpeak).toBe(true);
      expect(statuses.map((s) => s.type)).toEqual(expect.arrayContaining(['warming', 'recording']));
    });
  });

  describe('J7.a — microphone refused at Start', () => {
    it('fails only that Start: keeps "download-required", creates no other engine and starts nothing', async () => {
      const engine = fakeStrategy({
        checkAvailability: vi.fn().mockResolvedValue({ isAvailable: false, reason: 'CACHE_MISS' }),
      });
      vi.mocked(STTStrategyFactory.create).mockReturnValue(engine as unknown as ReturnType<typeof STTStrategyFactory.create>);
      const service = makeService({ policy: privatePolicy });

      // The page learns the Private model is not downloaded yet (background pulse, no mic).
      await service.warmUp('private');
      expect(service.getState()).toBe('DOWNLOAD_REQUIRED');
      expect(pageModelStatus()).toBe('download-required');
      expect(createMicStream).not.toHaveBeenCalled();

      // The person presses Download & start and the browser refuses the microphone.
      const refusal = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
      vi.mocked(createMicStream).mockRejectedValueOnce(refusal);
      await expect(service.startTranscription(privatePolicy)).resolves.toBeUndefined();

      expect(createMicStream).toHaveBeenCalledTimes(1);
      expect(service.getState()).toBe('FAILED');
      expect(service.getStartError()).toBe(refusal);
      // A refused mic is not a failed model: the page keeps the status it showed before the press, so one
      // press after allowing the microphone re-asks and records.
      expect(pageModelStatus()).toBe('download-required');
      // One engine only, and it never started: no silent switch to Cloud or any other engine.
      expect(new Set(createdModes())).toEqual(new Set(['private']));
      expect(engine.start).not.toHaveBeenCalled();
      // User-facing copy stays generic and actionable, never the raw browser exception.
      const last = statuses.filter((s) => s.type === 'error').pop();
      expect(last?.message).toMatch(/could not start/i);
      expect(last?.message).not.toContain('Permission denied');
    });
  });

  describe('Stop while the engine is still initializing', () => {
    it('terminates the initializing engine, returns an empty result and never reports ready afterwards', async () => {
      let finishInit: (value: unknown) => void = () => {};
      const engine = fakeStrategy({
        init: vi.fn().mockReturnValue(new Promise((resolve) => { finishInit = resolve; })),
      });
      vi.mocked(STTStrategyFactory.create).mockReturnValue(engine as unknown as ReturnType<typeof STTStrategyFactory.create>);
      const service = makeService({ policy: privatePolicy, mockMic: okMic() });
      useSessionStore.getState().setModelLoadingProgress(37);

      const initializing = service.init();
      await vi.waitFor(() => expect(service.getState()).toBe('ENGINE_INITIALIZING'));

      const result = await service.stopTranscription();

      expect(result).toEqual(expect.objectContaining({ success: true, transcript: '' }));
      expect(engine.terminate).toHaveBeenCalledTimes(1);
      expect(engine.start).not.toHaveBeenCalled();
      expect(useSessionStore.getState().modelLoadingProgress).toBeNull();

      // The engine finishing its load late must not resurrect the stopped take.
      finishInit(Result.ok(undefined));
      await initializing;
      expect(service.getState()).not.toBe('READY');
      expect(service.getState()).not.toBe('RECORDING');
    });

    it('returns nothing when there is no take to stop', async () => {
      vi.mocked(STTStrategyFactory.create).mockReturnValue(
        fakeStrategy() as unknown as ReturnType<typeof STTStrategyFactory.create>,
      );
      const service = makeService({ policy: privatePolicy, mockMic: okMic() });
      await expect(service.stopTranscription()).resolves.toBeNull();
    });
  });

  describe('J7.b/c — abandoning a Private download', () => {
    it('aborts the in-flight download and clears visible progress', async () => {
      vi.mocked(STTStrategyFactory.create).mockReturnValue(
        fakeStrategy() as unknown as ReturnType<typeof STTStrategyFactory.create>,
      );
      const service = makeService({ policy: privatePolicy, mockMic: okMic() });
      const controller = new AbortController();
      (service as unknown as { downloadController: AbortController | null }).downloadController = controller;
      useSessionStore.getState().setModelLoadingProgress(55);

      await service.abandonDownload();

      expect(controller.signal.aborted).toBe(true);
      expect((service as unknown as { downloadController: AbortController | null }).downloadController).toBeNull();
      expect(useSessionStore.getState().modelLoadingProgress).toBeNull();
    });
  });

  describe('engine-freeze watchdog', () => {
    it('warns once when the heartbeat drifts and announces recovery once it resumes', async () => {
      vi.useFakeTimers();
      let heartbeat = Date.now();
      const engine = fakeStrategy({ getLastHeartbeatTimestamp: vi.fn(() => heartbeat) });
      vi.mocked(STTStrategyFactory.create).mockReturnValue(engine as unknown as ReturnType<typeof STTStrategyFactory.create>);
      const service = makeService({ policy: privatePolicy, mockMic: okMic() });
      await service.startTranscription(privatePolicy);
      expect(service.getState()).toBe('RECORDING');

      const internals = service as unknown as { watchdogTimeoutMs: number; watchdogIntervalMs: number };
      // Freeze: no heartbeat for longer than the timeout.
      vi.advanceTimersByTime(internals.watchdogTimeoutMs + internals.watchdogIntervalMs * 2);
      const frozen = statuses.filter((s) => (s as { isFrozen?: boolean }).isFrozen === true);
      expect(frozen).toHaveLength(1);
      expect(frozen[0].type).toBe('warning');

      // Heartbeat resumes: exactly one recovery notice.
      heartbeat = Date.now();
      engine.getLastHeartbeatTimestamp.mockImplementation(() => Date.now());
      vi.advanceTimersByTime(internals.watchdogIntervalMs * 2);
      const recovered = statuses.filter((s) => (s as { isFrozen?: boolean }).isFrozen === false);
      expect(recovered).toHaveLength(1);
      expect(recovered[0].message).toBe('Speech recognition recovered');
    });
  });
});
