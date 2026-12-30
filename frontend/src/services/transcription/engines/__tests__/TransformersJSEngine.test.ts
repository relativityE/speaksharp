/**
 * @file transformers-engine.test.ts
 * @description Unit tests for TransformersJSEngine logic (Architect Recommendation #1).
 * Verifies PCM processing and internal wiring without heavy WASM/Model downloads.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TransformersJSEngine } from '../TransformersJSEngine';
import { ENV } from '@/config/TestFlags';
import { PRIV_STT } from '../../sttConstants';
import { setupStrictZero } from '../../../../../../tests/setupStrictZero';
import configuredSelection from '../../../../config/private-stt.config.json';
import { CANDIDATES as REGISTERED_CANDIDATES, type CandidateId as RegisteredCandidateId } from '../../candidateRegistry';
/** Turn-key: the ONE checked-in selection line, read the way the app reads it, so adopting a qualified candidate needs no test edit. */
const CONFIGURED_CANDIDATE_ID = configuredSelection.candidate as RegisteredCandidateId;
const CONFIGURED_CANDIDATE = REGISTERED_CANDIDATES[CONFIGURED_CANDIDATE_ID];

// Hoist mock factories to top of file
const { mockPipeline, mockEnv, mockWasm } = vi.hoisted(() => {
    const wasm = { wasmPaths: '', numThreads: 0, simd: false };
    return {
        mockPipeline: vi.fn(),
        mockWasm: wasm,
        mockEnv: {
            allowLocalModels: false,
            allowRemoteModels: false,
            localModelPath: '/models/',
            useBrowserCache: true,
            backends: { onnx: { wasm } },
        },
    };
});

// Keep the packaged WASM URLs out of the isolated evidence copy.
vi.mock('../transformersV2WasmAssets', () => ({ TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/', TRANSFORMERS_V2_WASM_ASSET_URLS: {} }));

// Mock the flagging system - aligned with window.__SS_E2E__
vi.mock('@/config/TestFlags', () => ({
    ENV: {
        IS_E2E: false,
        IS_TEST_MODE: true,
        ENGINE_TYPE: 'system',
        USE_REAL_DATABASE: false,
        DEBUG_ENABLED: true,
        isTest: true,
        FLAGS: {
            DEBUG_ENABLED: true,
            DISABLE_WASM: false,
            BYPASS_MUTEX: true,
            FAST_TIMERS: true
        }
    }
}));

// Mock the module globally
vi.mock('@xenova/transformers', () => {
    return {
        pipeline: mockPipeline,
        env: mockEnv
    };
});

describe('TransformersJSEngine (Unit)', () => {
    let engine: TransformersJSEngine;

    beforeEach(async () => {
        vi.clearAllMocks();
        
        // Final Architectural Directive: Test Harness owns mutation at T=0
        await setupStrictZero();

        window.__SS_E2E__ = {
            isActive: true,
            engineType: 'system',
            registry: {}
        };

        engine = new TransformersJSEngine({ onTranscriptUpdate: vi.fn(), onReady: vi.fn() });

        // Reset defaults
        mockPipeline.mockReset();
        mockEnv.allowLocalModels = false;
        mockWasm.wasmPaths = '';

        // Default mock implementation - mirrors transformers.js ASR output shape.
        mockPipeline.mockImplementation(async (_task, _model, options) => {
            // Trigger the progress callback to satisfy the "trigger progress" test case
            if (options?.progress_callback) {
                // As the library reports it: a file, and its bytes. Half of the whole download.
                options.progress_callback({ status: 'progress', file: 'onnx/decoder_model_merged_quantized.onnx', progress: 74, loaded: 39_600_000, total: 53_707_027 });
            }
            
            // Return a mock transcriber function
            return async (audio: Float32Array) => {
                if (!(audio instanceof Float32Array)) throw new Error('Invalid input');
                return { text: 'Mocked transcription result' };
            };
        });
    });

    afterEach(async () => {
        if (engine) {
            await engine.destroy();
        }
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('CR-1: a browser without workers checks the same files', () => {
        const file = 'config.json';
        const path = `/models/${CONFIGURED_CANDIDATE.execution.localModelId}/${file}`;
        /** Real browser conditions for the page loader; the mocked library reads one stored file, then downloads one. */
        const load = async (stored: string | null, reply: () => Promise<Response>, dispose: (() => Promise<void>) | null = null) => {
            vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/140');
            const removed = vi.fn(async () => true), network = vi.fn(reply);
            vi.stubGlobal('caches', { open: async () => ({ match: async () => (stored === null ? undefined : new Response(stored)), delete: removed, put: vi.fn() }) });
            vi.stubGlobal('fetch', network);
            mockEnv.useBrowserCache = true;
            mockPipeline.mockImplementation(async () => {
                const env = mockEnv as typeof mockEnv & { useCustomCache?: boolean; customCache?: { match(key: string): Promise<Response | undefined> } };
                expect([env.useBrowserCache, env.useCustomCache]).toEqual([false, true]);
                const body = await env.customCache!.match(path) ?? await globalThis.fetch(path);
                // With `dispose`, the library carries on without the refused file and returns a model.
                await body.body!.getReader().read().catch(() => { if (!dispose) throw new Error('Unsupported model type: whisper'); });
                return Object.assign(async () => ({ text: '' }), dispose ? { dispose } : {});
            });
            const onReady = vi.fn();
            engine = new TransformersJSEngine({ onTranscriptUpdate: vi.fn(), onReady });
            const result = await engine.init();
            const restored = globalThis.fetch === network;
            vi.unstubAllGlobals();
            return { result, onReady, removed, network, restored };
        };

        it('a damaged stored file is refused and removed without a download', async () => {
            const { result, onReady, removed, network, restored } = await load('damaged', async () => new Response('unused'));
            expect(result.isOk).toBe(false);
            expect(String((result as { error: Error }).error.message)).toContain('MODEL_RESPONSE_INTEGRITY_FAILED');
            expect(onReady).not.toHaveBeenCalled();
            expect(removed).toHaveBeenCalledExactlyOnceWith(new URL(path, window.location.origin).href);
            expect(network).not.toHaveBeenCalled();
            expect(restored).toBe(true);
        });

        it.each([true, false])('a refused file the library carries on without is never ready, and that model is released (release works: %s)', async (works) => {
            const dispose = vi.fn(async () => { if (!works) throw new Error('release failed'); });
            const { result, onReady, removed } = await load('damaged', async () => new Response('unused'), dispose);
            expect(String((result as { error: Error }).error.message)).toContain('MODEL_RESPONSE_INTEGRITY_FAILED');
            expect(onReady).not.toHaveBeenCalled();
            expect(dispose).toHaveBeenCalledTimes(1);
            expect(removed).toHaveBeenCalledTimes(1);
            // A model that could not be released stays on record: teardown reports it, never a clean end.
            const teardown = await engine.destroy().then(() => 'clean', (error: Error) => error.message);
            expect(teardown).toContain(works ? 'clean' : 'release uncertain');
            engine = new TransformersJSEngine({ onTranscriptUpdate: vi.fn(), onReady });
        });

        it('a wrong download is refused', async () => {
            const { result, onReady, network, restored } = await load(null, async () => new Response('damaged'));
            expect(String((result as { error: Error }).error.message)).toContain('MODEL_RESPONSE_INTEGRITY_FAILED');
            expect(onReady).not.toHaveBeenCalled();
            expect(network).toHaveBeenCalledTimes(1);
            expect(restored).toBe(true);
        });
    });

    it('should have correct engine type', () => {
        expect(engine.type).toBe('transformers-js');
    });

    it('should initialize successfully', async () => {
        const callbacks = {
            onReady: vi.fn(),
            onModelLoadProgress: vi.fn(),
            onTranscriptUpdate: vi.fn()
        };
        engine = new TransformersJSEngine(callbacks);
        const result = await engine.init();

        expect(result.isOk).toBe(true);
        expect(mockPipeline).toHaveBeenCalledWith(
            'automatic-speech-recognition',
            CONFIGURED_CANDIDATE.execution.localModelId, // resolved local default (the configured candidate), local-only — strict no-HF
            expect.objectContaining({ quantized: true })
        );
        expect(mockPipeline.mock.calls[0]?.[2]).not.toEqual(expect.objectContaining({ revision: 'main' }));
        expect(callbacks.onModelLoadProgress).toHaveBeenCalledWith(0);
        expect(callbacks.onReady).toHaveBeenCalled();
        expect(mockEnv.allowLocalModels).toBe(true);
        expect(mockWasm.wasmPaths).toEqual(expect.stringMatching(/\/$/));
        expect(typeof mockWasm.wasmPaths).toBe('string');
    });

    describe('CR-2: the final decode without a Worker has the same limit', () => {
        const engineWith = async (decode: () => Promise<unknown>) => {
            mockPipeline.mockImplementation(async () => decode);
            await engine.init();
            vi.useFakeTimers();
        };

        it('out of time, it says so by type, and no later take starts on the busy model', async () => {
            let stuck = false;
            await engineWith(() => (stuck ? new Promise(() => undefined) : Promise.resolve({ text: 'warm' })));
            stuck = true;
            const result = engine.transcribe(new Float32Array(16_000), { final: true, budgetMs: 220_000 });
            let settled = false;
            void result.then(() => { settled = true; });
            await vi.advanceTimersByTimeAsync(219_999);
            expect(settled).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            const failed = await result;
            expect(failed.isOk).toBe(false);
            expect((failed as { error: Error }).error.name).toBe('FinalDecodeTimeoutError');
            await expect(engine.start({ onFrame: () => () => undefined } as never)).rejects.toThrow(/recording was not started/);
        });

        /** Seventy seconds of speech with a short pause at the end of every ten. */
        const speech = () => new Float32Array(70 * 16_000).map((_, i) => (i % 160_000 < 153_600 ? 0.1 : 0));

        it.each(['its limit', 'teardown'])('a finished take given up at %s starts no further window on the busy model', async (why) => {
            let hold = false;
            const answers: Array<(r: unknown) => void> = [];
            const decode = vi.fn(() => (hold ? new Promise((r) => { answers.push(r); }) : Promise.resolve({ text: 'warm' })));
            await engineWith(decode);
            hold = true;
            decode.mockClear();
            const result = engine.transcribe(speech(), { final: true, budgetMs: 220_000 });
            await vi.advanceTimersByTimeAsync(0);
            expect(decode).toHaveBeenCalledTimes(1);
            const closing = why === 'teardown' ? engine.destroy() : undefined;
            if (!closing) await vi.advanceTimersByTimeAsync(220_000);
            answers[0]({ text: 'too late' });
            await vi.advanceTimersByTimeAsync(10_000);
            expect((await result).isOk).toBe(false);
            await closing;
            expect(decode, 'the second and third window were never started').toHaveBeenCalledTimes(1);
        });

        it('CONTROL: in time, every window of a finished take is decoded', async () => {
            const decode = vi.fn(() => Promise.resolve({ text: 'part' }));
            await engineWith(decode);
            decode.mockClear();
            expect(await engine.transcribe(speech(), { final: true, budgetMs: 220_000 })).toEqual({ isOk: true, data: 'part part part' });
            expect(decode).toHaveBeenCalledTimes(3);
        });

        it('a long take that never pauses is decoded whole with overlap, and is not marked as counted from pause cuts', async () => {
            const decode = vi.fn(() => Promise.resolve({ text: 'the whole take' }));
            await engineWith(decode);
            decode.mockClear();
            const steady = new Float32Array(70 * 16_000).fill(0.1, 0, 60 * 16_000).fill(0.002, 60 * 16_000);
            expect(await engine.transcribe(steady, { final: true, spokenFillers: true, budgetMs: 220_000 })).toEqual({ isOk: true, data: 'the whole take' });
            expect(decode).toHaveBeenCalledExactlyOnceWith(expect.any(Float32Array), expect.objectContaining({ chunk_length_s: 30, stride_length_s: 5, return_timestamps: true }));
            const [heard] = decode.mock.calls[0] as unknown as [Float32Array];
            expect(heard).toHaveLength(steady.length);
            expect(heard[65 * 16_000], 'the soft last phrase is raised, as it is in a cut take').toBeCloseTo(0.02, 3);
        });

        it('an answer in time is the whole text, and a live decode has no such limit', async () => {
            let answer!: (r: unknown) => void;
            let hold = false;
            await engineWith(() => (hold ? new Promise((r) => { answer = r; }) : Promise.resolve({ text: 'warm' })));
            hold = true;
            const inTime = engine.transcribe(new Float32Array(16_000), { final: true, budgetMs: 220_000 });
            await vi.advanceTimersByTimeAsync(162_000);
            answer({ text: 'the whole take' });
            expect(await inTime).toEqual({ isOk: true, data: 'the whole take' });
            const live = engine.transcribe(new Float32Array(16_000), { budgetMs: 220_000 });
            await vi.advanceTimersByTimeAsync(300_000);
            answer({ text: 'late live words' });
            expect(await live).toEqual({ isOk: true, data: 'late live words' });
        });
    });

    it('should process PCM audio buffer correctly', async () => {
        // Init uses the default mockPipeline which returns 'Mocked transcription result'
        await engine.init();

        const pcmBuffer = new Float32Array(16000);
        const result = await engine.transcribe(pcmBuffer);

        expect(result.isOk).toBe(true);
        // Cast to success type to access .data strictly
        const successResult = result as unknown as { isOk: true; data: string };
        expect(successResult.data).toBe('Mocked transcription result');
    });

    it('uses short-chunk transcription options for live private updates', async () => {
        const transcriber = vi.fn(async () => ({ text: 'short live chunk' }));
        mockPipeline.mockImplementationOnce(async () => transcriber);

        await engine.init();
        const result = await engine.transcribe(new Float32Array(24000));

        expect(result.isOk).toBe(true);
        expect(transcriber).toHaveBeenCalledWith(expect.any(Float32Array), expect.objectContaining({
            chunk_length_s: PRIV_STT.WHISPER_WINDOW_SECONDS,
            stride_length_s: 0,
            return_timestamps: true,
        }));
    });

    it('uses Whisper stride only when the audio exceeds the model window', async () => {
        const transcriber = vi.fn(async () => ({ text: 'long chunk with stride' }));
        mockPipeline.mockImplementationOnce(async () => transcriber);

        await engine.init();
        const result = await engine.transcribe(new Float32Array((PRIV_STT.WHISPER_WINDOW_SECONDS + 1) * 16000));

        expect(result.isOk).toBe(true);
        expect(transcriber).toHaveBeenCalledWith(expect.any(Float32Array), expect.objectContaining({
            chunk_length_s: PRIV_STT.WHISPER_WINDOW_SECONDS,
            stride_length_s: PRIV_STT.WHISPER_STRIDE_SECONDS,
            return_timestamps: true,
        }));
    });

    it('does not reload the model when initialized twice', async () => {
        const callbacks = {
            onReady: vi.fn(),
            onModelLoadProgress: vi.fn(),
            onTranscriptUpdate: vi.fn(),
        };
        engine = new TransformersJSEngine(callbacks);

        await expect(engine.init()).resolves.toEqual(expect.objectContaining({ isOk: true }));
        await expect(engine.init()).resolves.toEqual(expect.objectContaining({ isOk: true }));

        expect(mockPipeline).toHaveBeenCalledTimes(1);
        expect(callbacks.onReady).toHaveBeenCalled();
    });

    it('should read transformers.js ASR text output shape', async () => {
        mockPipeline.mockImplementationOnce(async () => {
            return async () => ({ text: 'And so my fellow Americans' });
        });

        await engine.init();

        const result = await engine.transcribe(new Float32Array(16000));

        expect(result.isOk).toBe(true);
        const successResult = result as unknown as { isOk: true; data: string };
        expect(successResult.data).toBe('And so my fellow Americans');
    });

    it('should read bare string ASR output shape', async () => {
        mockPipeline.mockImplementationOnce(async () => {
            return async () => 'Bare string transcription result';
        });

        await engine.init();

        const result = await engine.transcribe(new Float32Array(16000));

        expect(result.isOk).toBe(true);
        const successResult = result as unknown as { isOk: true; data: string };
        expect(successResult.data).toBe('Bare string transcription result');
    });

    it('should return an empty transcript for unknown object output shapes', async () => {
        mockPipeline.mockImplementationOnce(async () => {
            return async () => ({ chunks: [] });
        });

        await engine.init();

        const result = await engine.transcribe(new Float32Array(16000));

        expect(result.isOk).toBe(true);
        const successResult = result as unknown as { isOk: true; data: string };
        expect(successResult.data).toBe('');
    });

    it('should keep backward compatibility with legacy transcript output shape', async () => {
        mockPipeline.mockImplementationOnce(async () => {
            return async () => ({ transcript: 'Legacy transcription result' });
        });

        await engine.init();

        const result = await engine.transcribe(new Float32Array(16000));

        expect(result.isOk).toBe(true);
        const successResult = result as unknown as { isOk: true; data: string };
        expect(successResult.data).toBe('Legacy transcription result');
    });

    it('should fail if transcriber is not initialized', async () => {
        const pcmBuffer = new Float32Array(16000);
        const result = await engine.transcribe(pcmBuffer);

        expect(result.isOk === false).toBe(true);
        const errorResult = result as { isOk: false; error: Error };
        expect(errorResult.error.message).toContain('not initialized');
    });

    it('fails closed with a clear no-HF error when the local model is missing (no Hugging Face fallback)', async () => {
        mockPipeline.mockRejectedValueOnce(new Error('Local model missing'));

        const result = await engine.init();

        expect(result.isOk === false).toBe(true);
        const errorResult = result as { isOk: false; error: Error };
        expect(errorResult.error.message).toContain('PRIVATE_LOCAL_MODEL_UNAVAILABLE');
        // Exactly ONE load attempt (local); strict no-HF means no remote retry.
        expect(mockPipeline).toHaveBeenCalledTimes(1);
        expect(mockPipeline.mock.calls[0]?.[1]).not.toMatch(/^Xenova\//);
        expect(mockEnv.allowRemoteModels).not.toBe(true);
    });

    it('does NOT fall back to Hugging Face when the bundled local model is missing/corrupt (strict no-HF)', async () => {
        mockPipeline.mockRejectedValueOnce(new Error('Unexpected token < at position 0'));

        const result = await engine.init();

        expect(result.isOk === false).toBe(true);
        // Only the local attempt happened; no remote (Xenova / Hugging Face) retry.
        expect(mockPipeline).toHaveBeenCalledTimes(1);
        const calledModels = mockPipeline.mock.calls.map((c) => c[1]);
        expect(calledModels.some((m) => typeof m === 'string' && m.startsWith('Xenova/'))).toBe(false);
        expect(mockEnv.allowRemoteModels).not.toBe(true);
    });

    it('loads the resolved local model (base.en default), not a hardcoded model, and never enables remote', async () => {
        const result = await engine.init();

        expect(result.isOk).toBe(true);
        expect(mockPipeline).toHaveBeenCalledWith(
            'automatic-speech-recognition',
            CONFIGURED_CANDIDATE.execution.localModelId,
            expect.objectContaining({ quantized: true })
        );
        // Strict no-HF: remote models are never enabled on the happy path.
        expect(mockEnv.allowRemoteModels).toBe(false);
    });

    it('should handle transcription errors', async () => {
        await engine.init();
        await engine.destroy(); // Clear existing transcriber to pick up the new mock
        mockPipeline.mockImplementationOnce(async () => {
            return async () => { throw new Error('Transcription failure'); };
        });
        // Non-cached init for this test to pick up the failing mock
        await engine.init();

        const result = await engine.transcribe(new Float32Array(16000));
        expect(result.isOk === false).toBe(true);
    });

    it('should exercise destroy method', async () => {
        await engine.init();
        await engine.destroy();
        await expect(engine.transcribe(new Float32Array(16000))).resolves.toEqual(expect.objectContaining({
            isOk: false,
        }));
    });

    it('exposes pause, resume, and terminate lifecycle methods without mutating transcript output', async () => {
        await engine.init();
        await expect(engine.pause()).resolves.toBeUndefined();
        await expect(engine.resume()).resolves.toBeUndefined();
        await expect(engine.terminate()).resolves.toBeUndefined();
        await expect(engine.transcribe(new Float32Array(16000))).resolves.toEqual(expect.objectContaining({
            isOk: false,
        }));
    });

    it('should exercise environmental branches', async () => {
        // Exercise logging paths by temporarily overriding the bridge state
        const original = ENV.IS_TEST_MODE;
        
        (ENV as unknown as Record<string, boolean>).IS_TEST_MODE = false;

        await engine.init();
        expect(engine).toBeDefined();

        // Reset
        (ENV as unknown as Record<string, boolean>).IS_TEST_MODE = original;
    });

    it('should handle "Unexpected token <" error specifically', async () => {
        mockPipeline
            .mockRejectedValueOnce(new Error("Unexpected token < at position 0"))
            .mockRejectedValueOnce(new Error("Remote model failed too"));

        const result = await engine.init();
        expect(result.isOk === false).toBe(true);
    });

    it('should trigger progress callback from transformers.js', async () => {
        const callbacks = { 
            onModelLoadProgress: vi.fn(),
            onReady: vi.fn(),
            onTranscriptUpdate: vi.fn()
        };
        engine = new TransformersJSEngine(callbacks);
        await engine.init();
        // 39.6 MB of the speech model's 79 MB and the engine file's 10 MB.
        expect(callbacks.onModelLoadProgress).toHaveBeenCalledWith(44);
    });

    it('should handle non-Error catch during init', async () => {
        mockPipeline
            .mockImplementationOnce(() => { throw "string error"; })
            .mockRejectedValueOnce(new Error('Remote model failed too'));
        const result = await engine.init();
        expect(result.isOk === false).toBe(true);
    });

    // MAXDEPTH Part 1 (observability): leaf engines must inherit the owning
    // service identity at construction so init logs are attributable. Before the
    // base-constructor fix they always reported serviceId='unknown', making a
    // single facade->leaf decorator init look like multiple orphan/"probe" engines.
    it('inherits serviceId/runId from constructor options (no orphan "unknown")', () => {
        const identified = new TransformersJSEngine({
            onTranscriptUpdate: vi.fn(),
            onReady: vi.fn(),
            serviceId: 'svc-abc',
            runId: 'run-xyz',
        } as unknown as ConstructorParameters<typeof TransformersJSEngine>[0]);
        expect((identified as unknown as { serviceId: string }).serviceId).toBe('svc-abc');
        expect((identified as unknown as { runId: string }).runId).toBe('run-xyz');
    });

    it('defaults serviceId/runId to "unknown" when options omit identity', () => {
        const anon = new TransformersJSEngine({ onTranscriptUpdate: vi.fn(), onReady: vi.fn() });
        expect((anon as unknown as { serviceId: string }).serviceId).toBe('unknown');
        expect((anon as unknown as { runId: string }).runId).toBe('unknown');
    });
});
