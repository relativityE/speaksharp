// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/TestFlags', () => ({
    ENV: {
        isE2E: false,
        isTest: false,
        debug: false,
    },
}));

// This test uses a fake Worker. Stub only its URL wrapper, not the real worker module.
vi.mock('../transformers-js.worker.ts?worker&url', () => ({ default: '/test-workers/transformers-js-v2.js' }));

// The fake worker does not load WASM. Keep dependency asset URLs out of the isolated efficacy runner.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => {
    const prefix = '/test-wasm/';
    return {
        TRANSFORMERS_V2_WASM_PATH_PREFIX: prefix,
        TRANSFORMERS_V2_WASM_ASSET_URLS: Object.fromEntries(
            ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm']
                .map(name => [name, prefix + name]),
        ),
    };
});

vi.mock('@/lib/logger', () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

type FakeWorkerMode = 'ready' | 'silent' | 'transcribe-result' | 'transcribe-error';

let fakeWorkerMode: FakeWorkerMode = 'ready';
/** #1818: what the fake worker says to the filler pass; 'silent' never answers it. */
let fakeFillers: { text: string; complete?: boolean; agreed?: boolean; settled?: boolean } | 'error' | 'silent' = { text: '' };
let fakeTranscript = 'worker transcript';
/** False: the take never paused, so the worker decoded it whole and has no text per window. */
let fakeParts = true;
const fakeWorkerInstances: FakeWorker[] = [];

type FakeWorkerMessage = {
    id: number;
    type: string;
    audio?: Float32Array;
    decodeOptions?: Record<string, unknown>;
    captureEvidence?: boolean;
    gapCheckOnly?: boolean;
    finalWindowSeconds?: number;
    setupFiles?: readonly string[];
    setupFileBytes?: Readonly<Record<string, number>>;
};

class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    postMessage = vi.fn((message: FakeWorkerMessage) => {
        if (fakeWorkerMode === 'silent') return;

        queueMicrotask(() => {
            if (message.type === 'transcribe' && fakeWorkerMode === 'transcribe-result') {
                this.onmessage?.({
                    data: {
                        id: message.id,
                        type: 'result',
                        transcript: fakeTranscript,
                        latencyMs: 42,
                        audioLengthSeconds: 1,
                        resultShape: 'text',
                        ...(message.finalWindowSeconds && fakeParts ? { parts: [fakeTranscript] } : {}),
                        inputEvidence: message.captureEvidence ? {
                            sha256: 'a'.repeat(64), samples: 16_000, bytes: 64_000,
                        } : undefined,
                    },
                } as MessageEvent);
                return;
            }

            if (message.type === 'fillers') {
                if (fakeFillers === 'silent') return;
                this.onmessage?.({
                    data: fakeFillers === 'error'
                        ? { id: message.id, type: 'error', errorName: 'Error', errorMessage: 'filler pass failed' }
                        : { id: message.id, type: 'fillers', text: fakeFillers.text, added: 1, complete: fakeFillers.complete ?? true, agreed: fakeFillers.agreed ?? true, settled: fakeFillers.settled ?? true, latencyMs: 5,
                            ...(message.captureEvidence ? { stages: { agreedText: 'agreed text', agreedMs: 3 } } : {}) },
                } as MessageEvent);
                return;
            }

            if (message.type === 'transcribe' && fakeWorkerMode === 'transcribe-error') {
                this.onmessage?.({
                    data: {
                        id: message.id,
                        type: 'error',
                        errorName: 'Error',
                        errorMessage: 'worker transcription failed',
                    },
                } as MessageEvent);
                return;
            }

            if (message.type === 'destroy') {
                this.onmessage?.({
                    data: { id: message.id, type: 'destroyed' },
                } as MessageEvent);
                return;
            }

            this.onmessage?.({
                data: { id: message.id, type: 'ready' },
            } as MessageEvent);
        });
    });
    terminate = vi.fn();

    constructor(public readonly url: string) {
        fakeWorkerInstances.push(this);
    }
}

describe('TransformersJSEngine worker message contract', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        fakeWorkerMode = 'ready';
        fakeFillers = { text: '' };
        fakeTranscript = 'worker transcript';
        fakeParts = true;
        fakeWorkerInstances.length = 0;
        delete window.__PRIVATE_V2_WORKER_EVIDENCE_ENABLED__;
        delete window.__PRIVATE_V2_WORKER_INPUT_EVIDENCE__;
        delete window.__PRIVATE_V2_FILLER_STAGES__;
        vi.stubGlobal('Worker', FakeWorker);
        vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        );
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        delete window.__PRIVATE_V2_WORKER_EVIDENCE_ENABLED__;
        delete window.__PRIVATE_V2_WORKER_INPUT_EVIDENCE__;
        delete window.__PRIVATE_V2_FILLER_STAGES__;
    });

    it('accepts asset checkpoints only from the active pending init', async () => {
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const onModelAssetCheckpoint = vi.fn();
        fakeWorkerMode = 'silent';
        const engine = new TransformersJSEngine({
            onReady: vi.fn(), onTranscriptUpdate: vi.fn(), onModelAssetCheckpoint,
        });
        const result = engine.init();
        await vi.waitFor(() => expect(fakeWorkerInstances[0]?.postMessage).toHaveBeenCalled());
        const worker = fakeWorkerInstances[0]!;
        expect(worker.url).toBe('/test-workers/transformers-js-v2.js');
        const { id } = worker.postMessage.mock.calls[0]![0];
        const checkpoint = { stage: 'requested', completed: 0, source: 'unknown' };
        const deliver = (data: Record<string, unknown>) => worker.onmessage?.({ data } as MessageEvent);
        deliver({ id: id + 1, type: 'model-assets', checkpoint });
        deliver({ id, type: 'model-assets', checkpoint });
        deliver({ id, type: 'ready' });
        expect((await result).isOk).toBe(true);
        deliver({ id, type: 'model-assets', checkpoint });
        expect(onModelAssetCheckpoint.mock.calls).toEqual([[checkpoint]]);
    });

    it('contract: init resolves when the worker responds with ready', async () => {
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });

        const result = await engine.init();

        expect(result.isOk).toBe(true);
        expect(fakeWorkerInstances).toHaveLength(1);
        expect(fakeWorkerInstances[0]?.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'init', isE2E: false }),
            [],
        );

        await engine.destroy();
    });

    it('contract: init fails instead of hanging forever when the worker never responds', async () => {
        vi.useFakeTimers();
        fakeWorkerMode = 'silent';
        const { TransformersJSEngine, TRANSFORMERS_WORKER_REQUEST_TIMEOUT_MS } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });

        const initPromise = engine.init();
        await vi.advanceTimersByTimeAsync(TRANSFORMERS_WORKER_REQUEST_TIMEOUT_MS);
        const result = await initPromise;

        expect(result.isOk).toBe(false);
        expect((result as { isOk: false; error: Error }).error.message).toContain('worker request timed out');
        expect(fakeWorkerInstances[0]?.terminate).toHaveBeenCalled();
    });

    it('contract: transcribe resolves with the worker transcript result', async () => {
        fakeWorkerMode = 'transcribe-result';
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });

        const init = await engine.init();
        const result = await engine.transcribe(new Float32Array(16000));

        expect(init.isOk).toBe(true);
        expect(result).toEqual(expect.objectContaining({
            isOk: true,
            data: 'worker transcript',
        }));
        expect(fakeWorkerInstances[0]?.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'transcribe',
                audio: expect.any(Float32Array),
                captureEvidence: false,
            }),
            expect.any(Array),
        );
        expect(window.__PRIVATE_V2_WORKER_INPUT_EVIDENCE__).toBeUndefined();

        await engine.destroy();
    });

    it('contract: route hashing is enabled only by the explicit evidence hook', async () => {
        fakeWorkerMode = 'transcribe-result';
        window.__PRIVATE_V2_WORKER_EVIDENCE_ENABLED__ = true;
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });

        await engine.init();
        const result = await engine.transcribe(new Float32Array(16_000));

        expect(result.isOk).toBe(true);
        expect(fakeWorkerInstances[0]?.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'transcribe', captureEvidence: true }),
            expect.any(Array),
        );
        expect(window.__PRIVATE_V2_WORKER_INPUT_EVIDENCE__).toEqual(expect.objectContaining({
            sha256: 'a'.repeat(64), samples: 16_000, bytes: 64_000,
        }));

        await engine.destroy();
    });

    it('records what each filler step gave only for the local evaluator, without changing the transcript', async () => {
        fakeWorkerMode = 'transcribe-result';
        fakeFillers = { text: 'um worker transcript' };
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
        await engine.init();
        const finalTake = () => engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true });

        const passes = () => fakeWorkerInstances[0].postMessage.mock.calls.map(([request]) => request).filter((request) => request.type === 'fillers');
        // The step switch does nothing in the app: it needs the evaluator's own opt-in as well.
        window.__PRIVATE_V2_GAP_CHECK_ONLY__ = true;
        const shipped = await finalTake();
        expect(window.__PRIVATE_V2_FILLER_STAGES__).toBeUndefined();
        window.__PRIVATE_V2_WORKER_EVIDENCE_ENABLED__ = true;
        const measured = await finalTake();

        expect(measured).toEqual(shipped);
        expect(passes().map((request) => request.gapCheckOnly)).toEqual([undefined, true]);
        delete window.__PRIVATE_V2_GAP_CHECK_ONLY__;
        expect(window.__PRIVATE_V2_FILLER_STAGES__).toEqual({
            plain: { text: 'worker transcript', ms: 42 }, secondListen: { text: 'agreed text', ms: 3 }, gapCheck: { text: 'um worker transcript', ms: 2 }, mark: 2,
        });
        await engine.destroy();
    });

    it('contract: sends sanitized decode-option overrides from the browser proof hook', async () => {
        fakeWorkerMode = 'transcribe-result';
        window.__PRIVATE_STT_DECODE_OPTIONS__ = {
            condition_on_previous_text: false,
            compression_ratio_threshold: 2.4,
            unsafe_option: 'ignored',
        };
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });

        const init = await engine.init();
        const result = await engine.transcribe(new Float32Array(16000));

        expect(init.isOk).toBe(true);
        expect(result.isOk).toBe(true);
        expect(fakeWorkerInstances[0]?.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'transcribe',
                decodeOptions: expect.objectContaining({
                    chunk_length_s: expect.any(Number),
                    stride_length_s: expect.any(Number),
                    return_timestamps: true,
                    condition_on_previous_text: false,
                    compression_ratio_threshold: 2.4,
                }),
            }),
            expect.any(Array),
        );

        const sent = fakeWorkerInstances[0]?.postMessage.mock.calls.find(([request]) => request.type === 'transcribe')?.[0];
        expect(sent?.decodeOptions).not.toHaveProperty('unsafe_option');
        await engine.destroy();
    });

    describe('#1818: the filler pass after Stop', () => {
        const spoken = 'We should start the project on Monday morning.';
        const hinted = 'We should start um, the project on Monday morning.';
        const ready = async () => {
            fakeWorkerMode = 'transcribe-result';
            fakeTranscript = spoken;
            const { TransformersJSEngine } = await import('../TransformersJSEngine');
            const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
            await engine.init();
            return engine;
        };
        const asked = () => fakeWorkerInstances[0]!.postMessage.mock.calls.filter(([m]) => m.type === 'fillers').length;

        it('adds the filler both decodes agree on to the final transcript', async () => {
            fakeFillers = { text: hinted };
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: hinted, fillerMark: 2 });
            expect(asked()).toBe(1);
            const [take, fillers] = fakeWorkerInstances[0]!.postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === 'transcribe' || m.type === 'fillers');
            expect(take).toMatchObject({ finalWindowSeconds: 30, fillersFollow: true });
            expect(fillers, 'the pass gets the text of each window').toMatchObject({ parts: [spoken], windowSeconds: 30 });
            await engine.destroy();
        });

        const calledOff = () => fakeWorkerInstances[0]!.postMessage.mock.calls.filter(([m]) => m.type === 'stop-fillers').length;
        it.each([
            ['there is no time left for it', { budgetMs: 1_000 }, () => { fakeParts = true; }, true],
            ['the take has no words', {}, () => { fakeTranscript = ' '; }, true],
            ['the take was decoded whole', {}, () => { fakeParts = false; }, true],
            ['the take failed', {}, () => { fakeWorkerMode = 'transcribe-error'; }, false],
        ])('U18: the worker is told to let go of what it kept for the pass when %s', async (_why, more, arrange, isOk) => {
            const engine = await ready();
            arrange();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true, ...more })).toMatchObject({ isOk });
            expect(asked()).toBe(0);
            expect(calledOff()).toBe(1);
            await engine.destroy();
        });

        it('U18: the worker is told to let go when the request for the pass never reaches it, and the take keeps its words', async () => {
            const engine = await ready();
            const worker = fakeWorkerInstances[0]!;
            const post = worker.postMessage.getMockImplementation()!;
            worker.postMessage.mockImplementation((message) => {
                if (message.type === 'fillers') throw new DOMException('no memory', 'DataCloneError');
                return post(message);
            });
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            expect(calledOff()).toBe(1);
            await engine.destroy();
        });

        it('U18: a worker that cannot be told to let go does not change the result of the take', async () => {
            fakeFillers = { text: hinted };
            const engine = await ready();
            const worker = fakeWorkerInstances[0]!;
            const post = worker.postMessage.getMockImplementation()!;
            worker.postMessage.mockImplementation((message) => {
                if (message.type === 'stop-fillers') throw new DOMException('closed', 'InvalidStateError');
                return post(message);
            });
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: hinted, fillerMark: 2 });
            expect(calledOff()).toBe(1);
            await engine.destroy();
        });

        it('U18: only a finished take that a pass may follow is kept, and it is let go once the pass has ended', async () => {
            fakeFillers = { text: hinted };
            const engine = await ready();
            await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true });
            await engine.transcribe(new Float32Array(16_000), { final: true });
            await engine.transcribe(new Float32Array(16_000));
            expect(calledOff()).toBe(1);
            const types = fakeWorkerInstances[0]!.postMessage.mock.calls.map(([m]) => m.type);
            expect(types.indexOf('stop-fillers')).toBeGreaterThan(types.indexOf('fillers'));
            const takes = fakeWorkerInstances[0]!.postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === 'transcribe');
            expect(takes.map((m) => 'fillersFollow' in m)).toEqual([true, false, false]);
            await engine.destroy();
        });

        it('is never asked for while the person is still speaking', async () => {
            fakeFillers = { text: hinted };
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000))).toEqual({ isOk: true, data: spoken });
            expect(fakeWorkerInstances[0]!.postMessage.mock.calls.find(([m]) => m.type === 'transcribe')![0]).not.toHaveProperty('finalWindowSeconds');
            expect(asked()).toBe(0);
            await engine.destroy();
        });

        it('is not asked for when the take was decoded whole because it never paused, and the count is not marked as from pause cuts', async () => {
            fakeFillers = { text: hinted };
            fakeParts = false;
            const engine = await ready();
            try {
                expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: spoken });
                expect(asked()).toBe(0);
            } finally {
                fakeParts = true;
                await engine.destroy();
            }
        });

        it('is not asked for by a final decode of part of a take', async () => {
            fakeFillers = { text: hinted };
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true })).toEqual({ isOk: true, data: spoken });
            expect(asked()).toBe(0);
            await engine.destroy();
        });

        it('a complete pass that adds nothing is still the pass: its count can be compared with other passes', async () => {
            fakeFillers = { text: spoken };
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: spoken, fillerMark: 2 });
            await engine.destroy();
        });

        it.each([[true, true, 2], [false, true, 3], [true, false, 4]])('says how the fillers were found: second decode %s, last step %s', async (agreed, settled, fillerMark) => {
            fakeFillers = { text: hinted, agreed, settled };
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: hinted, fillerMark });
            await engine.destroy();
        });

        it('is not asked for when the take has no words', async () => {
            const engine = await ready();
            fakeTranscript = '  ';
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: '  ' });
            expect(asked()).toBe(0);
            await engine.destroy();
        });

        it('keeps the transcript when the pass fails', async () => {
            fakeFillers = 'error';
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            expect(asked()).toBe(1);
            await engine.destroy();
        });

        it('keeps the transcript when the pass covered only part of the take', async () => {
            fakeFillers = { text: hinted, complete: false };
            const engine = await ready();
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true })).toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            expect(asked()).toBe(1);
            await engine.destroy();
        });

        it('stops an abandoned pass; its late answer changes neither that take nor the next one', async () => {
            fakeFillers = 'silent';
            const engine = await ready();
            const { FILLER_PASS_GIVE_UP_MS } = await import('../TransformersJSEngine');
            vi.useFakeTimers();
            const first = engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true });
            await vi.advanceTimersByTimeAsync(FILLER_PASS_GIVE_UP_MS);
            expect(await first).toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            vi.useRealTimers();
            const worker = fakeWorkerInstances[0]!;
            const calls = () => worker.postMessage.mock.calls.map(([m]) => m);
            expect(calls()[calls().length - 1]).toMatchObject({ type: 'stop-fillers' });
            const late = calls().find((m) => m.type === 'fillers')!;
            // Repeat at once, on the same worker, while the first pass still owes its answer.
            fakeTranscript = 'The second take is about something else entirely.';
            const second = engine.transcribe(new Float32Array(16_000));
            worker.onmessage?.({ data: { id: late.id, type: 'fillers', text: hinted, complete: true, latencyMs: 1 } } as MessageEvent);
            expect(await second).toEqual({ isOk: true, data: fakeTranscript });
            expect(await engine.getTranscript()).toBe(fakeTranscript);
            await engine.destroy();
        });

        const abandoned = async () => {
            fakeFillers = 'silent';
            const engine = await ready();
            const { FILLER_PASS_GIVE_UP_MS, FILLER_PASS_RELEASE_MS } = await import('../TransformersJSEngine');
            vi.useFakeTimers();
            const first = engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true });
            await vi.advanceTimersByTimeAsync(FILLER_PASS_GIVE_UP_MS);
            expect(await first).toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            return { engine, releaseMs: FILLER_PASS_RELEASE_MS };
        };

        it('a pass that never lets go: its worker is ended within the bound, and the engine says it has no model instead of waiting', async () => {
            const { engine, releaseMs } = await abandoned();
            const stuck = fakeWorkerInstances[0]!;
            (engine as unknown as { loadedModel: string }).loadedModel = 'whisper-base.en';
            let settled = false;
            const next = engine.transcribe(new Float32Array(16_000)).finally(() => { settled = true; });
            await vi.advanceTimersByTimeAsync(releaseMs - 1);
            expect(settled).toBe(false);
            expect(stuck.terminate).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect((await next).isOk).toBe(false);
            expect(stuck.terminate).toHaveBeenCalledTimes(1);
            expect(stuck.postMessage.mock.calls.filter(([m]) => m.type === 'transcribe'), 'only the first take reached the stuck worker').toHaveLength(1);
            expect(engine.getLoadedModel(), 'the finished take still says which model it ran on').toBe('whisper-base.en');
            vi.useRealTimers();
            await engine.destroy();
        });

        it('a pass that lets go in time keeps its worker', async () => {
            const { engine, releaseMs } = await abandoned();
            const worker = fakeWorkerInstances[0]!;
            const pass = worker.postMessage.mock.calls.map(([m]) => m).find((m) => m.type === 'fillers')!;
            worker.onmessage?.({ data: { id: pass.id, type: 'fillers', text: '', complete: false, latencyMs: 1 } } as MessageEvent);
            await vi.advanceTimersByTimeAsync(releaseMs * 2);
            expect(worker.terminate).not.toHaveBeenCalled();
            expect(fakeWorkerInstances).toHaveLength(1);
            vi.useRealTimers();
            await engine.destroy();
        });

        it('leaving while a pass is stuck ends the worker at once and starts no new one', async () => {
            const { engine, releaseMs } = await abandoned();
            const stuck = fakeWorkerInstances[0]!;
            await engine.destroy();
            expect(stuck.terminate).toHaveBeenCalledTimes(1);
            expect(stuck.postMessage.mock.calls.some(([m]) => m.type === 'destroy')).toBe(false);
            await vi.advanceTimersByTimeAsync(releaseMs * 2);
            expect(fakeWorkerInstances).toHaveLength(1);
            vi.useRealTimers();
        });

        // The strategy the app starts a take with: PrivateWhisper → PrivateSTT → this engine.
        const strategyFor = async (engine: unknown) => {
            const { PrivateSTT } = await import('../PrivateSTT');
            const { default: PrivateWhisper } = await vi.importActual<typeof import('../../modes/PrivateWhisper')>('../../modes/PrivateWhisper'); // setup.ts replaces it with a double
            const facade = new PrivateSTT({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() }, engine as never);
            const strategy = new PrivateWhisper({ onReady: vi.fn(), onTranscriptUpdate: vi.fn(), onModelLoadProgress: vi.fn() } as never, facade as never);
            expect((await strategy.init()).isOk).toBe(true);
            return strategy;
        };
        const mic = () => ({ onFrame: vi.fn(() => () => undefined), stop: vi.fn(), sampleRate: 16_000 });

        it('Start on an engine whose worker had to be ended is refused before any audio is taken', async () => {
            const { engine, releaseMs } = await abandoned();
            const strategy = await strategyFor(engine);
            const m = mic();
            const start = strategy.start(m as never).then(() => 'started', (e: Error) => e.message);
            await vi.advanceTimersByTimeAsync(releaseMs);
            expect(await start).toMatch(/recording was not started/);
            expect(m.onFrame, 'no microphone audio was taken').not.toHaveBeenCalled();
            await strategy.terminate();
            vi.useRealTimers();
        });

        it('Start waits for a pass that is letting go, then takes audio on the same worker', async () => {
            const { engine } = await abandoned();
            const strategy = await strategyFor(engine);
            const m = mic();
            const start = strategy.start(m as never);
            await vi.advanceTimersByTimeAsync(1_000);
            expect(m.onFrame).not.toHaveBeenCalled();
            const worker = fakeWorkerInstances[0]!;
            const pass = worker.postMessage.mock.calls.map(([x]) => x).find((x) => x.type === 'fillers')!;
            worker.onmessage?.({ data: { id: pass.id, type: 'fillers', text: '', complete: false, latencyMs: 1 } } as MessageEvent);
            await vi.advanceTimersByTimeAsync(0);
            await start;
            expect(m.onFrame).toHaveBeenCalled();
            expect(worker.terminate).not.toHaveBeenCalled();
            await strategy.terminate();
            vi.useRealTimers();
        });

        it('CR-2: the pass is not begun without the time to finish or be given up, and the words are kept', async () => {
            fakeFillers = { text: hinted };
            const engine = await ready();
            const { FILLER_PASS_GIVE_UP_MS, FILLER_PASS_RELEASE_MS } = await import('../TransformersJSEngine');
            const need = FILLER_PASS_GIVE_UP_MS + FILLER_PASS_RELEASE_MS;
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true, budgetMs: need - 1 }))
                .toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            expect(asked()).toBe(0);
            // CONTROL: with the time, it is asked for.
            expect(await engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true, budgetMs: need + 5_000 }))
                .toMatchObject({ data: hinted, fillerMark: 2 });
            expect(asked()).toBe(1);
            await engine.destroy();
        });

        it('keeps the transcript when the pass never answers', async () => {
            fakeFillers = 'silent';
            const engine = await ready();
            const { FILLER_PASS_GIVE_UP_MS } = await import('../TransformersJSEngine');
            vi.useFakeTimers();
            const result = engine.transcribe(new Float32Array(16_000), { final: true, spokenFillers: true });
            await vi.advanceTimersByTimeAsync(FILLER_PASS_GIVE_UP_MS);
            expect(await result).toEqual({ isOk: true, data: spoken, fillerMark: 5 });
            vi.useRealTimers();
            await engine.destroy();
        });
    });

    describe('CR-2: the final decode of a take has its own time, not the 120 s of a live decode', () => {
        const engineWith = async () => {
            fakeWorkerMode = 'ready';
            const { TransformersJSEngine } = await import('../TransformersJSEngine');
            const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
            await engine.init();
            fakeWorkerMode = 'silent';
            vi.useFakeTimers();
            return { engine, worker: fakeWorkerInstances[fakeWorkerInstances.length - 1]! };
        };
        const answer = (worker: FakeWorker, transcript: string) => {
            const request = worker.postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === 'transcribe').pop()!;
            worker.onmessage?.({ data: { id: request.id, type: 'result', transcript, latencyMs: 1, audioLengthSeconds: 1, resultShape: 'text' } } as MessageEvent);
        };
        afterEach(() => { vi.useRealTimers(); });

        it('a slow computer that needs 162 s still gets every word', async () => {
            const { engine, worker } = await engineWith();
            const result = engine.transcribe(new Float32Array(16_000), { final: true, budgetMs: 220_000 });
            await vi.advanceTimersByTimeAsync(162_000);
            answer(worker, 'the whole take');
            expect(await result).toEqual({ isOk: true, data: 'the whole take' });
            expect(worker.terminate).not.toHaveBeenCalled();
        });

        it('out of time, it says so by type and ends its worker', async () => {
            const { FinalDecodeTimeoutError } = await import('../../modes/types');
            const { engine, worker } = await engineWith();
            const result = engine.transcribe(new Float32Array(16_000), { final: true, budgetMs: 220_000 });
            await vi.advanceTimersByTimeAsync(219_999);
            expect(worker.terminate).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            const failed = await result;
            expect(failed.isOk).toBe(false);
            expect((failed as { error: Error }).error).toBeInstanceOf(FinalDecodeTimeoutError);
            expect(worker.terminate).toHaveBeenCalledTimes(1);
            const before = Date.now();
            await engine.destroy();
            expect(Date.now() - before, 'leaving never waits for the ended worker').toBe(0);
        });

        it('NEGATIVE CONTROL: a live decode keeps 120 s, its worker, and an ordinary error', async () => {
            const { FinalDecodeTimeoutError } = await import('../../modes/types');
            const { engine, worker } = await engineWith();
            const result = engine.transcribe(new Float32Array(16_000), { budgetMs: 220_000 });
            await vi.advanceTimersByTimeAsync(120_000);
            const failed = await result;
            expect(failed.isOk).toBe(false);
            expect((failed as { error: Error }).error).not.toBeInstanceOf(FinalDecodeTimeoutError);
            expect(worker.terminate).not.toHaveBeenCalled();
        });
    });

    it('contract: transcribe returns an error when the worker reports failure', async () => {
        fakeWorkerMode = 'transcribe-error';
        const { TransformersJSEngine } = await import('../TransformersJSEngine');
        const engine = new TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });

        const init = await engine.init();
        const result = await engine.transcribe(new Float32Array(16000));

        expect(init.isOk).toBe(true);
        expect(result.isOk).toBe(false);
        expect((result as { isOk: false; error: Error }).error.message).toContain('worker transcription failed');

        await engine.destroy();
    });
});

describe('Private model setup timeout: a stall fails fast, a slow but moving download is allowed', () => {
    // J5.b 12-09: one setup waited the full 120 s with no way to tell whether the download stalled or the model hung.
    // The fix judges setup by progress, not by a single wall clock: no new progress for the stall budget fails
    // the download; after the download completes, model startup has its own budget; a generous cap bounds the whole.
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        fakeWorkerMode = 'silent';
        fakeWorkerInstances.length = 0;
        vi.stubGlobal('Worker', FakeWorker);
        vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        );
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    const start = async () => {
        const mod = await import('../TransformersJSEngine');
        const engine = new mod.TransformersJSEngine({ onReady: vi.fn(), onTranscriptUpdate: vi.fn() });
        let settled: { isOk: boolean; error?: Error } | null = null;
        void engine.init().then((r) => { settled = r as { isOk: boolean; error?: Error }; });
        await vi.waitFor(() => expect(fakeWorkerInstances[0]?.postMessage).toHaveBeenCalled());
        const worker = fakeWorkerInstances[0]!;
        const { id } = worker.postMessage.mock.calls[0]![0];
        const deliver = (data: Record<string, unknown>) => worker.onmessage?.({ data: { id, ...data } } as MessageEvent);
        return { mod, deliver, result: () => settled };
    };

    it('a download that stops making progress fails at the stall budget, long before 120 s', async () => {
        const { mod, deliver, result } = await start();
        deliver({ type: 'progress', progress: 10 });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS - 1);
        expect(result()).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(result()?.isOk).toBe(false);
        expect(result()?.error?.message).toMatch(/timed out: model download stalled/);
        expect(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS).toBeLessThan(mod.TRANSFORMERS_WORKER_REQUEST_TIMEOUT_MS);
    });

    it('a slow download that keeps progressing is NOT cut off at 120 s', async () => {
        const { mod, deliver, result } = await start();
        // 47 MB at ~2 Mbps: about 190 s of steady progress.
        for (let p = 5; p <= 100; p += 5) {
            await vi.advanceTimersByTimeAsync(10_000);
            deliver({ type: 'progress', progress: p });
        }
        expect(result()).toBeNull(); // 200 s in, still running
        await vi.advanceTimersByTimeAsync(5_000);
        deliver({ type: 'ready' });
        await vi.advanceTimersByTimeAsync(0);
        expect(result()?.isOk).toBe(true);
        expect(200_000).toBeGreaterThan(mod.TRANSFORMERS_WORKER_REQUEST_TIMEOUT_MS);
    });

    it('after every model file finishes downloading, model startup has its own budget and its own message', async () => {
        const { mod, deliver, result } = await start();
        deliver({ type: 'setup-activity', downloading: false });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS);
        expect(result()).toBeNull(); // the stall budget no longer applies once the download is done
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STARTUP_TIMEOUT_MS - mod.PRIVATE_SETUP_STALL_TIMEOUT_MS);
        expect(result()?.isOk).toBe(false);
        expect(result()?.error?.message).toMatch(/timed out: model startup did not finish/);
    });

    it('EARLY 100%: a small file finishing first is not mistaken for the end of a slow, healthy download', async () => {
        // Sam's review of 945a0482: the worker's aggregate counts only files that have started, so a small file that
        // completes before the large model files begin reads 100% — and the monotonic guard then suppresses every later
        // percent. Startup must begin only when the worker says no file is still downloading (or the model loaded).
        const { mod, deliver, result } = await start();
        deliver({ type: 'progress', progress: 100 }); // config.json done; the ~47 MB model files have not started yet
        for (let t = 0; t < 150_000; t += 10_000) {
            await vi.advanceTimersByTimeAsync(10_000);
            deliver({ type: 'setup-activity', downloading: true }); // bytes still arriving; no new percent is posted
        }
        expect(result()).toBeNull(); // 150 s in: well past the 60 s startup budget, and still a healthy download
        deliver({ type: 'setup-activity', downloading: false });
        await vi.advanceTimersByTimeAsync(20_000);
        deliver({ type: 'ready' });
        await vi.advanceTimersByTimeAsync(0);
        expect(result()?.isOk).toBe(true);
        expect(150_000).toBeGreaterThan(mod.PRIVATE_SETUP_STARTUP_TIMEOUT_MS);
    });

    it('EARLY 100%: if nothing else arrives, the setup fails as a stalled download, not as model startup', async () => {
        const { mod, deliver, result } = await start();
        deliver({ type: 'progress', progress: 100 });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS);
        expect(result()?.isOk).toBe(false);
        expect(result()?.error?.message).toMatch(/timed out: model download stalled/);
    });

    it('a file starting after the others finished returns setup to the download budget', async () => {
        const { mod, deliver, result } = await start();
        deliver({ type: 'setup-activity', downloading: false });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STARTUP_TIMEOUT_MS - 1_000);
        deliver({ type: 'setup-activity', downloading: true });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS - 1);
        expect(result()).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(result()?.error?.message).toMatch(/timed out: model download stalled/);
    });

    it('CONTROL: during model startup, further non-download activity does not extend the startup budget', async () => {
        const { mod, deliver, result } = await start();
        deliver({ type: 'setup-activity', downloading: false });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STARTUP_TIMEOUT_MS - 1_000);
        deliver({ type: 'setup-activity', downloading: false });
        deliver({ type: 'model-assets', checkpoint: { stage: 'body', completed: 1, source: 'unknown' } });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(result()?.error?.message).toMatch(/timed out: model startup did not finish/);
    });

    it('sends the candidate model files, so the worker can tell when EVERY file has arrived', async () => {
        await start();
        const init = fakeWorkerInstances[0]!.postMessage.mock.calls[0]![0];
        expect(init.setupFiles).toEqual(expect.arrayContaining(
            ['config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']));
    });

    it('sends the size of every one of those files, from the candidate’s own pins, so the percent is of the whole download', async () => {
        await start();
        const init = fakeWorkerInstances[0]!.postMessage.mock.calls[0]![0];
        expect(Object.keys(init.setupFileBytes ?? {}).sort()).toEqual([...init.setupFiles!].sort());
        expect(init.setupFileBytes).toMatchObject({ 'config.json': 2_202, 'onnx/decoder_model_merged_quantized.onnx': 53_707_027 });
    });

    it('a slow download whose bytes keep arriving is not ended by the 10-minute cap', async () => {
        const { mod, deliver, result } = await start();
        // The worker reports `downloading: true` only when a file starts, finishes or has MORE bytes than before.
        for (let t = 0; t <= mod.PRIVATE_SETUP_MAX_MS; t += 20_000) {
            await vi.advanceTimersByTimeAsync(20_000);
            deliver({ type: 'setup-activity', downloading: true });
        }
        expect(result(), 'past the cap, with bytes still arriving').toBeNull();
        deliver({ type: 'setup-activity', downloading: false });
        await vi.advanceTimersByTimeAsync(5_000);
        deliver({ type: 'ready' });
        await vi.advanceTimersByTimeAsync(0);
        expect(result()?.isOk).toBe(true);
    });

    it('CONTROL: past the cap, a download whose bytes stop still fails after the stall budget', async () => {
        const { mod, deliver, result } = await start();
        for (let t = 0; t <= mod.PRIVATE_SETUP_MAX_MS; t += 20_000) {
            await vi.advanceTimersByTimeAsync(20_000);
            deliver({ type: 'setup-activity', downloading: true });
        }
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS - 1);
        expect(result()).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(result()?.isOk).toBe(false);
        expect(result()?.error?.message).toMatch(/timed out: model download stalled/);
    });

    it('CONTROL: percent messages without new bytes are still bounded by the overall cap', async () => {
        const { mod, deliver, result } = await start();
        let p = 0;
        while (result() === null && p < 99) {
            await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS - 1_000);
            p = Math.min(99, p + 1);
            deliver({ type: 'progress', progress: p });
        }
        expect(result()?.isOk).toBe(false);
        expect(result()?.error?.message).toMatch(/timed out: model setup exceeded/);
    });

    it('CONTROL: progress for another request does not keep this setup alive', async () => {
        const { mod, deliver, result } = await start();
        const worker = fakeWorkerInstances[0]!;
        const { id } = worker.postMessage.mock.calls[0]![0];
        deliver({ type: 'progress', progress: 10 });
        await vi.advanceTimersByTimeAsync(mod.PRIVATE_SETUP_STALL_TIMEOUT_MS - 1_000);
        worker.onmessage?.({ data: { id: id + 7, type: 'progress', progress: 50 } } as MessageEvent);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(result()?.isOk).toBe(false);
    });
});
