/**
 * @file PrivateWhisper.startBeforeWarmup.test.ts
 * @description F3 (repeat-take wait), Sam's review bar: quick Stop, warm-up failure and teardown while the engine's
 * warm-up decode is still running, with the REAL PrivateWhisper and the REAL TransformersJSEngine. Only the worker is
 * a double, so the warm-up window is explicit, and PrivateSTT is a pass-through (for v2 its transcribe hands the audio
 * straight to the engine; see PrivateSTT.transcribe).
 *
 * The take is spoken while the warm-up runs, which is the window F3 opens: Start no longer waits for it.
 *  - Quick Stop: the opening reaches the final decode exactly once, after the warm-up, and the committed transcript
 *    holds it, whether the warm-up ends inside Stop's in-flight drain or after it.
 *  - Warm-up failure: nothing is ever sent to the failed worker and no decode is sent twice.
 *  - Teardown: a session teardown finalizes the take once the warm-up ends (destroy runs Stop first); an engine torn
 *    down underneath a take ends every held decode, sends nothing and leaves Stop free to finish.
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.unmock('../PrivateWhisper');

import PrivateWhisper from '../PrivateWhisper';
import { MicStream } from '../../utils/types';
import { PRIV_CLOUD_AUDIO } from '../../sttConstants';
import type { TransformersJSEngine as Engine } from '../../engines/TransformersJSEngine';

vi.mock('@xenova/transformers', () => ({}));

// The worker path is the one F3 changes; under the unit-test flag the engine would load on the main thread instead.
vi.mock('@/config/TestFlags', async (orig) => {
  const actual = await orig() as { ENV: Record<string, unknown> };
  return { ...actual, ENV: { ...actual.ENV, isE2E: false, isTest: false, debug: false } };
});

type DecodeCall = { final: boolean; samples: number; result?: { isOk: boolean; error?: Error } };

const h = vi.hoisted(() => ({
  engine: null as null | { transcribe: (a: Float32Array) => Promise<{ isOk: boolean; error?: Error }>; destroy: () => Promise<void> },
  calls: [] as Array<{ final: boolean; samples: number; result?: { isOk: boolean; error?: Error } }>,
}));

vi.mock('../../audio/pauseDetector', () => ({
  PauseDetector: vi.fn(() => ({
    isMeaningfullySilent: () => false,
    processAudioFrame: () => undefined,
    getCurrentSilenceDurationSeconds: () => 0,
  })),
}));

vi.mock('../../engines/PrivateSTT', () => {
  const MockPrivateSTT = vi.fn(() => ({
    init: vi.fn(async () => ({ isOk: true, data: 'transformers-js' })),
    checkAvailability: vi.fn(async () => ({ isAvailable: true, reason: 'CACHE_HIT', message: 'ready' })),
    transcribe: vi.fn(async (audio: Float32Array, opts?: { final?: boolean }) => {
      const call: DecodeCall = { final: opts?.final === true, samples: audio.length };
      h.calls.push(call);
      const result = await h.engine!.transcribe(audio);
      call.result = result;
      return result;
    }),
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    destroy: vi.fn(async () => { await h.engine?.destroy(); }),
    getMetadata: () => ({ candidateId: 'v2:base.en', engineVersion: 'private_v2', modelName: 'base.en', deviceType: 'browser' }),
    getEngineType: () => 'transformers-js',
  }));
  return { PrivateSTT: MockPrivateSTT, createPrivateSTT: vi.fn(() => new MockPrivateSTT()) };
});

const SR = PRIV_CLOUD_AUDIO.TARGET_SAMPLE_RATE_HZ;
const FRAME = Math.round(SR * 0.1); // 100 ms mic frames
// Each spoken point is a distinct amplitude, so the fake decoder can say which point it heard.
const POINT_1 = 0.3;
const POINT_2 = 0.5;
const POINT_1_WORDS = 'my main point is planning';
const POINT_2_WORDS = 'the second point is timing';

function frames(seconds: number, value: number): Float32Array[] {
  return Array.from({ length: Math.round(seconds * 10) }, () => new Float32Array(FRAME).fill(value));
}

/** Whether a window holds at least 1.5 s of a point, so a window that cut most of it away does not count. */
function contains(buf: Float32Array, mark: number): boolean {
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (Math.abs(buf[i] - mark) <= 0.01) n++;
  return n >= SR * 1.5;
}

/** A 6 s take, all of it spoken while the warm-up decode is still running: the window F3 opens. */
function takeSpokenDuringWarmUp(): Float32Array[] {
  return [...frames(0.5, 0), ...frames(2.5, POINT_1), ...frames(0.5, 0), ...frames(2.5, POINT_2)];
}

type Posted = { id: number; type: string; audio?: Float32Array };

const workers: ControlledWorker[] = [];

/**
 * The model worker. It finishes its warm-up only when the test says so, and decodes whatever reaches it afterwards
 * at once. A decode that reaches it before the warm-up has finished is recorded as a violation: on a real worker it
 * would run on the session at the same time as the warm-up.
 */
class ControlledWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: Posted[] = [];
  warm = false;
  failed = false;
  sentBeforeWarm = 0;
  sentAfterFailure = 0;
  postMessage = vi.fn((message: Posted) => {
    this.posted.push({ ...message, audio: message.audio ? new Float32Array(message.audio) : undefined });
    if (message.type === 'destroy') {
      queueMicrotask(() => this.deliver({ id: message.id, type: 'destroyed' }));
    }
    if (message.type === 'transcribe') {
      if (this.failed) { this.sentAfterFailure += 1; return; }
      if (!this.warm) { this.sentBeforeWarm += 1; return; }
      const audio = message.audio!;
      const words = [contains(audio, POINT_1) ? POINT_1_WORDS : '', contains(audio, POINT_2) ? POINT_2_WORDS : '']
        .filter(Boolean).join(' ');
      queueMicrotask(() => this.deliver({
        id: message.id, type: 'result', transcript: words, latencyMs: 1, audioLengthSeconds: audio.length / SR, resultShape: 'text',
      }));
    }
  });
  terminate = vi.fn();
  constructor() { workers.push(this); }
  deliver(data: Record<string, unknown>) { this.onmessage?.({ data } as MessageEvent); }
  initId() { return this.posted.find((m) => m.type === 'init')!.id; }
  decodes() { return this.posted.filter((m) => m.type === 'transcribe'); }
  loaded() {
    this.deliver({
      id: this.initId(), type: 'loaded', loadTimeMs: 1_400, acquisition: null, model: 'whisper-base.en',
      device: 'wasm-singlethread', requestedThreads: 1, configuredThreads: 1, workerReportedThreads: null,
      crossOriginIsolated: false,
    });
  }
  /** The warm-up decode finished. */
  ready() { this.warm = true; this.deliver({ id: this.initId(), type: 'ready' }); }
  /** The warm-up decode failed. */
  fail() { this.failed = true; this.deliver({ id: this.initId(), type: 'error', errorName: 'Error', errorMessage: 'warm-up decode failed' }); }
}

describe('F3: Stop, warm-up failure and teardown while the warm-up decode is still running', () => {
  let pw: PrivateWhisper;
  let engine: Engine;
  let worker: ControlledWorker;
  let frameCb: ((f: Float32Array) => void) | undefined;
  let userAgent: { mockRestore: () => void };

  beforeEach(async () => {
    vi.useRealTimers();
    workers.length = 0;
    h.calls.length = 0;
    vi.stubGlobal('Worker', ControlledWorker);
    userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    );

    // The engine reaches `loaded`: with F3 its init returns here and Start may go ahead, while the warm-up runs on.
    const { TransformersJSEngine } = await import('../../engines/TransformersJSEngine');
    engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
    const init = engine.init();
    await vi.waitFor(() => {
      if (!workers[0]?.posted.some((m) => m.type === 'init')) throw new Error('the engine has not asked its worker to load yet');
    });
    worker = workers[0]!;
    worker.loaded();
    if (!(await init).isOk) throw new Error('with F3, init returns once the session is loaded');
    h.engine = engine as unknown as typeof h.engine;

    vi.useFakeTimers();
    pw = new PrivateWhisper({ onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn(), onReady: vi.fn(), onStatusChange: vi.fn() });
    await pw.init();
    const mic: MicStream = {
      state: 'ready',
      sampleRate: SR,
      onFrame: vi.fn((cb: (f: Float32Array) => void) => { frameCb = cb; return () => {}; }),
      offFrame: vi.fn(), stop: vi.fn(), close: vi.fn(), _mediaStream: new MediaStream(),
    };
    await pw.start(mic);
  });

  afterEach(async () => {
    vi.useRealTimers();
    try { await engine.destroy(); } catch { /* already torn down */ }
    userAgent.mockRestore();
    vi.unstubAllGlobals();
  });

  async function speak(take: Float32Array[]) {
    for (const f of take) {
      frameCb!(f);
      await vi.advanceTimersByTimeAsync(100);
    }
  }

  async function quickStop(warmUpEndsAfterStopMs: number, finalAskedBeforeWarmUpEnds: boolean) {
    await speak(takeSpokenDuringWarmUp());
    // Live decoding was asked for during the take, and every such decode is still waiting on the warm-up.
    expect(h.calls.some((c) => !c.final), 'sanity: a live decode was asked for during the take').toBe(true);
    expect(worker.decodes(), 'nothing reaches the worker while its warm-up decode runs').toHaveLength(0);

    const stopping = pw.stop();
    await vi.advanceTimersByTimeAsync(warmUpEndsAfterStopMs);
    // Inside the drain, Stop is still waiting for the live decode; past it, the final decode is already queued
    // behind the warm-up too. Either way nothing has reached the worker yet.
    expect(h.calls.filter((c) => c.final).length, 'where Stop is when the warm-up ends').toBe(finalAskedBeforeWarmUpEnds ? 1 : 0);
    expect(worker.decodes()).toHaveLength(0);
    worker.ready();
    await vi.advanceTimersByTimeAsync(20_000);
    await stopping;

    const finals = h.calls.filter((c) => c.final);
    expect(finals, 'one final decode per take').toHaveLength(1);
    expect(worker.sentBeforeWarm, 'no decode overlapped the warm-up').toBe(0);
    expect(worker.decodes().length, 'every decode asked for was sent once, and only once').toBe(h.calls.length);
    const finalSent = worker.decodes().filter((m) => m.audio!.length === finals[0]!.samples);
    expect(finalSent, 'the final decode reached the worker exactly once').toHaveLength(1);
    expect(contains(finalSent[0]!.audio!, POINT_1), 'the final decode holds the opening spoken during the warm-up').toBe(true);
    expect(contains(finalSent[0]!.audio!, POINT_2)).toBe(true);
    return pw.getTranscript();
  }

  it('quick Stop, warm-up ending inside the in-flight drain: the opening reaches the final decode once', async () => {
    const transcript = await quickStop(1_000, false);
    expect(transcript, 'the opening is in the committed transcript').toContain(POINT_1_WORDS);
    expect(transcript).toContain(POINT_2_WORDS);
  });

  it('quick Stop, warm-up ending after the in-flight drain gives up: the final decode still waits, in order, and keeps the opening', async () => {
    const transcript = await quickStop(7_000, true);
    expect(transcript, 'the opening is in the committed transcript').toContain(POINT_1_WORDS);
    expect(transcript).toContain(POINT_2_WORDS);
  });

  it('warm-up failure mid-take: nothing is sent to the failed worker and no decode is sent twice', async () => {
    await speak(takeSpokenDuringWarmUp().slice(0, 30));
    worker.fail();
    await vi.advanceTimersByTimeAsync(500);
    expect(worker.terminate, 'the failed worker is ended at once').toHaveBeenCalled();
    await speak(takeSpokenDuringWarmUp().slice(30));

    const stopping = pw.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    await stopping;

    expect(worker.sentBeforeWarm + worker.sentAfterFailure, 'no decode ever reached the failed worker').toBe(0);
    expect(worker.decodes()).toHaveLength(0);
    const finals = h.calls.filter((c) => c.final);
    expect(finals, 'the final decode ran once and was not retried into the failed worker').toHaveLength(1);
    expect(finals[0]!.result?.isOk).toBe(false);
    expect(finals[0]!.result?.error?.message).toContain('warm-up decode failed');
    // What the user is shown for this take is NOT asserted here: it is the open decision in the F3 report.
  });

  it('session teardown mid-take during the warm-up: the take is finalized once the warm-up ends, then the worker is ended', async () => {
    await speak(takeSpokenDuringWarmUp());
    // Teardown of the session runs Stop first (STTEngine.destroy), so the take is finalized, not dropped.
    const destroying = pw.destroy();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(worker.decodes(), 'still nothing sent while the warm-up runs').toHaveLength(0);
    worker.ready();
    await vi.advanceTimersByTimeAsync(20_000);
    await destroying;

    const finals = h.calls.filter((c) => c.final);
    expect(finals, 'one final decode for the take').toHaveLength(1);
    expect(worker.sentBeforeWarm).toBe(0);
    expect(worker.decodes().length, 'every decode asked for was sent once').toBe(h.calls.length);
    const finalSent = worker.decodes().filter((m) => m.audio!.length === finals[0]!.samples);
    expect(finalSent).toHaveLength(1);
    expect(contains(finalSent[0]!.audio!, POINT_1), 'the opening is in the final decode').toBe(true);
    expect(worker.terminate, 'the worker is ended once the session is torn down').toHaveBeenCalled();
  });

  it('engine torn down under a take during the warm-up: held decodes end, nothing is sent, and Stop does not hang', async () => {
    await speak(takeSpokenDuringWarmUp().slice(0, 30));
    const tearingDown = engine.destroy();
    await vi.advanceTimersByTimeAsync(1_000);
    await tearingDown;
    expect(worker.terminate).toHaveBeenCalled();
    for (const call of h.calls) expect(call.result?.isOk, 'every held decode was ended, none left hanging').toBe(false);

    await speak(takeSpokenDuringWarmUp().slice(30));
    const stopping = pw.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    await stopping;

    expect(worker.decodes(), 'nothing reached the torn-down worker').toHaveLength(0);
    const finals = h.calls.filter((c) => c.final);
    expect(finals, 'Stop asked for one final decode, which ended at once').toHaveLength(1);
    expect(finals[0]!.result?.isOk).toBe(false);
  });
});
