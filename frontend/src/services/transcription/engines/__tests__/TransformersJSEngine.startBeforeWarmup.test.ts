// @vitest-environment happy-dom
/**
 * F3 (repeat-take wait): the Private engine is usable once its ONNX session is loaded, and its
 * one-second silent warm-up decode (padded to the 30 s Whisper window) finishes in the background.
 *
 * The worker posts `loaded` when the session exists and `ready` after the warm-up decode. Start used
 * to wait for `ready`, so a Practice Again pressed while the next take's engine was still building
 * waited for the whole warm-up before the microphone could open. These tests pin the contract that
 * lets recording begin at `loaded` without losing, reordering or duplicating audio:
 *
 *  - init resolves at `loaded`;
 *  - a decode asked for during the warm-up is held on the main thread and sent only after `ready`,
 *    exactly once, with the samples it was given at the moment it was asked;
 *  - a warm-up that fails, or a teardown during it, ends the held decode with an error and sends nothing;
 *  - after a failed warm-up the engine is not ready (no false readiness): its worker is ended, Start
 *    refuses and every later decode reports the failure without reaching any worker, until a fresh init;
 *  - `whenWarmedUp()` reports how the warm-up ended, so setup timing can keep its old endpoint.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/TestFlags', () => ({
    ENV: { isE2E: false, isTest: false, debug: false },
}));

vi.mock('@/lib/logger', () => ({
    default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Posted = { id: number; type: string; audio?: Float32Array };

const workers: ControlledWorker[] = [];

/** A worker that answers only when the test tells it to (destroy aside), so the warm-up window is explicit. */
class ControlledWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    posted: Posted[] = [];
    postMessage = vi.fn((message: Posted) => {
        // Structured clone: the worker owns its own copy, as a real postMessage would give it.
        this.posted.push({ ...message, audio: message.audio ? new Float32Array(message.audio) : undefined });
        if (message.type === 'destroy') {
            queueMicrotask(() => this.deliver({ id: message.id, type: 'destroyed' }));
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
    ready() { this.deliver({ id: this.initId(), type: 'ready' }); }
}

/** Lets queued promise continuations run without advancing any timer. */
async function flush(rounds = 10) {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function settledFlag<T>(promise: Promise<T>) {
    const state = { settled: false };
    void promise.then(() => { state.settled = true; }, () => { state.settled = true; });
    return state;
}

function speechLike(samples: number, seed: number): Float32Array {
    const out = new Float32Array(samples);
    for (let i = 0; i < samples; i++) out[i] = Math.sin((i + seed) * 0.013) * 0.4;
    return out;
}

describe('TransformersJSEngine F3: recording may begin before the warm-up decode finishes', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        workers.length = 0;
        vi.stubGlobal('Worker', ControlledWorker);
        vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        );
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    async function engineAtLoaded() {
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const onReady = vi.fn();
        const engine = new TransformersJSEngine({ onReady, onTranscriptUpdate: vi.fn() });
        const init = engine.init();
        const initState = settledFlag(init);
        await vi.waitFor(() => expect(workers[0]?.posted.some((m) => m.type === 'init')).toBe(true));
        const worker = workers[0]!;
        worker.loaded();
        await flush();
        return { engine, init, initState, worker, onReady };
    }

    it('init resolves when the session is loaded, without waiting for the warm-up decode', async () => {
        const { engine, init, initState, onReady } = await engineAtLoaded();

        expect(initState.settled).toBe(true);
        expect((await init).isOk).toBe(true);
        // The engine signals ready at `loaded` (it calls onReady from both loadModel and onInit, as it does today at `ready`).
        expect(onReady).toHaveBeenCalled();
        await engine.destroy();
    });

    it('a decode asked for during the warm-up is sent after it, once, with the samples it was given', async () => {
        const { engine, init, initState, worker } = await engineAtLoaded();
        expect(initState.settled).toBe(true);
        expect((await init).isOk).toBe(true);

        const first = speechLike(16_000, 1);
        const expected = Array.from(first);
        const decode = engine.transcribe(first);
        // The caller's buffer may be reused once the call returns; the decode keeps what it was handed.
        first.fill(0);
        await flush();

        // Nothing may reach the worker while its warm-up decode is still running on the same session.
        expect(worker.decodes()).toHaveLength(0);

        worker.ready();
        await vi.waitFor(() => expect(worker.decodes()).toHaveLength(1));
        const sent = worker.decodes()[0]!;
        expect(Array.from(sent.audio!)).toEqual(expected);
        worker.deliver({ id: sent.id, type: 'result', transcript: 'first words', latencyMs: 900, audioLengthSeconds: 1, resultShape: 'text' });

        await expect(decode).resolves.toEqual({ isOk: true, data: 'first words' });
        await flush();
        expect(worker.decodes()).toHaveLength(1);
        await engine.destroy();
    });

    it('decodes held during the warm-up go to the worker in the order they were asked, each once', async () => {
        const { engine, init, initState, worker } = await engineAtLoaded();
        expect(initState.settled).toBe(true);
        expect((await init).isOk).toBe(true);

        const a = speechLike(8_000, 11);
        const b = speechLike(12_000, 29);
        const decodeA = engine.transcribe(a);
        const decodeB = engine.transcribe(b);
        await flush();
        expect(worker.decodes()).toHaveLength(0);

        worker.ready();
        await vi.waitFor(() => expect(worker.decodes()).toHaveLength(2));
        const [sentA, sentB] = worker.decodes();
        expect(sentA!.audio!.length).toBe(8_000);
        expect(sentB!.audio!.length).toBe(12_000);
        expect(Array.from(sentA!.audio!)).toEqual(Array.from(a));
        expect(Array.from(sentB!.audio!)).toEqual(Array.from(b));
        worker.deliver({ id: sentA!.id, type: 'result', transcript: 'a', latencyMs: 1, audioLengthSeconds: 0.5, resultShape: 'text' });
        worker.deliver({ id: sentB!.id, type: 'result', transcript: 'b', latencyMs: 1, audioLengthSeconds: 0.75, resultShape: 'text' });
        await expect(decodeA).resolves.toEqual({ isOk: true, data: 'a' });
        await expect(decodeB).resolves.toEqual({ isOk: true, data: 'b' });
        await engine.destroy();
    });

    it('a failed warm-up decode ends the held decode with that failure and sends nothing', async () => {
        const { engine, init, initState, worker } = await engineAtLoaded();
        expect(initState.settled).toBe(true);
        expect((await init).isOk).toBe(true);

        const decode = engine.transcribe(speechLike(16_000, 3));
        await flush();
        worker.deliver({ id: worker.initId(), type: 'error', errorName: 'Error', errorMessage: 'warm-up decode failed' });

        const result = await decode;
        expect(result.isOk).toBe(false);
        expect((result as { isOk: false; error: Error }).error.message).toContain('warm-up decode failed');
        expect(worker.decodes()).toHaveLength(0);
        await engine.destroy();
    });

    it('a teardown during the warm-up ends the held decode and sends nothing', async () => {
        const { engine, init, initState, worker } = await engineAtLoaded();
        expect(initState.settled).toBe(true);
        expect((await init).isOk).toBe(true);

        const decode = engine.transcribe(speechLike(16_000, 5));
        await flush();
        await engine.destroy();

        const result = await decode;
        expect(result.isOk).toBe(false);
        expect(worker.decodes()).toHaveLength(0);
        expect(worker.terminate).toHaveBeenCalled();
    });

    it('after a failed warm-up the engine is not ready: worker ended, Start refused, later decodes fail and send nothing', async () => {
        const { engine, init, worker } = await engineAtLoaded();
        expect((await init).isOk).toBe(true);
        expect(engine.getLoadedModel()).not.toBeNull();
        const warmUp = engine.whenWarmedUp();
        expect(warmUp).not.toBeNull();

        worker.deliver({ id: worker.initId(), type: 'error', errorName: 'Error', errorMessage: 'warm-up decode failed' });
        const failure = await warmUp;
        expect(failure?.message).toContain('warm-up decode failed');

        // The failed worker is ended and nothing about it is reported as current.
        expect(worker.terminate).toHaveBeenCalled();
        expect(engine.getLoadedModel()).toBeNull();
        expect(engine.getRuntimeEvidence()).toBeNull();

        // A decode asked for AFTER the failure (for example the final decode at Stop) reports it and reaches no worker.
        const later = await engine.transcribe(speechLike(16_000, 13));
        expect(later.isOk).toBe(false);
        expect((later as { isOk: false; error: Error }).error.message).toContain('warm-up decode failed');
        expect(worker.decodes()).toHaveLength(0);

        // Start on this engine is refused rather than recording into an engine that cannot decode.
        await expect(engine.start()).rejects.toThrow(/not initialized/);
        await engine.destroy();
    });

    it('a warm-up that never finishes is still bounded by the setup startup budget, then the engine is not ready', async () => {
        // Main's setup timer gives model startup its own budget from `loaded`. Before F3 a hung warm-up failed the
        // init at that budget; with F3 the same timer must still end it, so a held decode cannot wait forever.
        vi.useFakeTimers();
        const { PRIVATE_SETUP_STARTUP_TIMEOUT_MS } = await import('../TransformersJSEngine');
        const { engine, init, worker } = await engineAtLoaded();
        expect((await init).isOk).toBe(true);
        const warmUp = engine.whenWarmedUp();
        expect(warmUp).not.toBeNull();
        const held = engine.transcribe(speechLike(16_000, 17));
        const heldState = settledFlag(held);

        await vi.advanceTimersByTimeAsync(PRIVATE_SETUP_STARTUP_TIMEOUT_MS - 1);
        expect(heldState.settled).toBe(false);
        expect(worker.decodes()).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);
        const failure = await warmUp;
        // The same message a hung startup gave before F3, so acquisition telemetry still records `timeout`.
        expect(failure?.message).toMatch(/timed out: model startup did not finish/);
        const result = await held;
        expect(result.isOk).toBe(false);
        expect((result as { isOk: false; error: Error }).error.message).toMatch(/model startup did not finish/);
        expect(worker.decodes()).toHaveLength(0);
        expect(worker.terminate).toHaveBeenCalled();
        await expect(engine.start()).rejects.toThrow(/not initialized/);
        await engine.destroy();
    });

    it('a warm-up failure that lands before init returns fails the init, as it did before F3', async () => {
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
        const init = engine.init();
        await vi.waitFor(() => expect(workers[0]?.posted.some((m) => m.type === 'init')).toBe(true));
        const worker = workers[0]!;
        // Both messages arrive before any of init's continuations run. A browser delivers them as separate tasks, so
        // there init has always finished first; this pins the backstop that init never succeeds over a known failure.
        worker.loaded();
        worker.deliver({ id: worker.initId(), type: 'error', errorName: 'Error', errorMessage: 'warm-up decode failed' });

        const result = await init;
        expect(result.isOk).toBe(false);
        expect((result as { isOk: false; error: Error }).error.message).toContain('warm-up decode failed');
        expect(worker.terminate).toHaveBeenCalled();
        await expect(engine.start()).rejects.toThrow(/not initialized/);
        await engine.destroy();
    });

    it('a fresh init after a failed warm-up starts a new worker and decodes normally there', async () => {
        const { engine, init, worker } = await engineAtLoaded();
        expect((await init).isOk).toBe(true);
        worker.deliver({ id: worker.initId(), type: 'error', errorName: 'Error', errorMessage: 'warm-up decode failed' });
        await engine.whenWarmedUp();

        const retry = engine.init();
        await vi.waitFor(() => expect(workers[1]?.posted.some((m) => m.type === 'init')).toBe(true));
        const next = workers[1]!;
        next.loaded();
        expect((await retry).isOk).toBe(true);
        next.ready();
        await expect(engine.whenWarmedUp()).resolves.toBeNull();

        const decode = engine.transcribe(speechLike(16_000, 17));
        await vi.waitFor(() => expect(next.decodes()).toHaveLength(1));
        const sent = next.decodes()[0]!;
        next.deliver({ id: sent.id, type: 'result', transcript: 'after retry', latencyMs: 1, audioLengthSeconds: 1, resultShape: 'text' });
        await expect(decode).resolves.toEqual({ isOk: true, data: 'after retry' });
        expect(worker.decodes()).toHaveLength(0);
        await engine.destroy();
    });

    it('whenWarmedUp resolves null when the warm-up finishes, and a teardown during it resolves to the teardown', async () => {
        const first = await engineAtLoaded();
        expect((await first.init).isOk).toBe(true);
        const warmed = first.engine.whenWarmedUp();
        first.worker.ready();
        await expect(warmed).resolves.toBeNull();
        await first.engine.destroy();

        workers.length = 0;
        const second = await engineAtLoaded();
        expect((await second.init).isOk).toBe(true);
        const cut = second.engine.whenWarmedUp();
        await second.engine.destroy();
        const teardown = await cut;
        expect(teardown).not.toBeNull();
        const { isTeardownRejection } = await import('@/contracts/STTEngine');
        expect(isTeardownRejection(teardown)).toBe(true);
    });

    it('CONTROL: a worker that answers ready without loaded (already warm) initializes and decodes at once', async () => {
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
        const init = engine.init();
        await vi.waitFor(() => expect(workers[0]?.posted.some((m) => m.type === 'init')).toBe(true));
        const worker = workers[0]!;
        worker.ready();
        expect((await init).isOk).toBe(true);
        // The init included the warm-up, so there is nothing left to wait for.
        expect(engine.whenWarmedUp()).toBeNull();

        const decode = engine.transcribe(speechLike(16_000, 7));
        await vi.waitFor(() => expect(worker.decodes()).toHaveLength(1));
        const sent = worker.decodes()[0]!;
        worker.deliver({ id: sent.id, type: 'result', transcript: 'warm', latencyMs: 1, audioLengthSeconds: 1, resultShape: 'text' });
        await expect(decode).resolves.toEqual({ isOk: true, data: 'warm' });
        await engine.destroy();
    });
});
