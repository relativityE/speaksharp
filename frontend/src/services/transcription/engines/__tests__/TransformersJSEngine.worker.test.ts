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
const fakeWorkerInstances: FakeWorker[] = [];

type FakeWorkerMessage = {
    id: number;
    type: string;
    audio?: Float32Array;
    decodeOptions?: Record<string, unknown>;
    captureEvidence?: boolean;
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
                        transcript: 'worker transcript',
                        latencyMs: 42,
                        audioLengthSeconds: 1,
                        resultShape: 'text',
                        inputEvidence: message.captureEvidence ? {
                            sha256: 'a'.repeat(64), samples: 16_000, bytes: 64_000,
                        } : undefined,
                    },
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
        fakeWorkerInstances.length = 0;
        delete window.__PRIVATE_V2_WORKER_EVIDENCE_ENABLED__;
        delete window.__PRIVATE_V2_WORKER_INPUT_EVIDENCE__;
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

    it('a download that trickles forever is still bounded by the overall cap', async () => {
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
