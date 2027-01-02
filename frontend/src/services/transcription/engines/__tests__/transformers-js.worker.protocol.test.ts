// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANDIDATES } from '../../candidateRegistry';
import { buildWhisperDecodeOptions } from '../../decodeOptions';
import { pauseWindows } from '../../utils/pauseWindows';

// The protocol suite executes the real worker but stubs URL assets in the isolated test checkout.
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

type WorkerMessage = {
    id: number;
    type: string;
    [key: string]: unknown;
};

const postedMessages: WorkerMessage[] = [];

function installWorkerPostMessageSpy(): void {
    vi.stubGlobal('postMessage', vi.fn((message: WorkerMessage) => {
        postedMessages.push(message);
    }));
}

async function loadWorkerModule(): Promise<void> {
    await import('../transformers-js.worker');
}

function dispatchWorkerMessage(data: WorkerMessage, includeDescriptor = true): void {
    const handler = self.onmessage as ((event: MessageEvent<WorkerMessage>) => void) | null;
    if (!handler) {
        throw new Error('Worker onmessage handler was not installed');
    }
    const candidate = CANDIDATES['v2:base.en'];
    const profile = candidate.execution.decode;
    if (includeDescriptor && data.type === 'init') {
        data = { model: { key: candidate.execution.localModelId,
            localId: candidate.execution.localModelId, remoteId: candidate.model.id }, ...data };
    }
    if (includeDescriptor && data.type === 'transcribe' && profile.kind === 'whisper') {
        data = { ...data, decodeOptions: buildWhisperDecodeOptions(profile,
            (data.audio as Float32Array).length / candidate.model.sampleRateHz,
            data.decodeOptions as Record<string, unknown> | undefined) };
    }
    handler({ data } as MessageEvent<WorkerMessage>);
}

describe('transformers-js.worker protocol contract', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        // The real worker has no DOM. Keep its V8 map separate from browser asset wrappers.
        vi.stubGlobal('self', globalThis);
        vi.stubGlobal('onmessage', null);
        vi.stubGlobal('location', new URL('http://localhost:3000/'));
        postedMessages.length = 0;
        installWorkerPostMessageSpy();
    });

    afterEach(() => {
        vi.resetModules();
        vi.unstubAllGlobals();
    });

    it('contract: E2E init responds with ready without loading the model', async () => {
        await loadWorkerModule();

        dispatchWorkerMessage({ id: 1, type: 'init', isE2E: true });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual({ id: 1, type: 'ready' });
        });
    });

    it('contract: transcribe before init responds with an error instead of hanging', async () => {
        await loadWorkerModule();

        dispatchWorkerMessage({ id: 2, type: 'transcribe', audio: new Float32Array([0.1, -0.1]) });

        await vi.waitFor(() => {
            expect(postedMessages).toEqual([
                expect.objectContaining({
                    id: 2,
                    type: 'error',
                    errorMessage: expect.stringContaining('not initialized'),
                }),
            ]);
        });
    });

    describe('#1818: the filler pass and the take after it', () => {
        const SECOND = 16_000;
        class FakeTensor { constructor(_type?: string, _data?: BigInt64Array, readonly dims: number[] = []) {} }
        /** Speech with a short pause at the end of every ten seconds. */
        const speech = (seconds: number) => new Float32Array(seconds * SECOND).map((_, i) => (i % (10 * SECOND) < 9.6 * SECOND ? 0.1 : 0));
        const speechWithoutPause = (seconds: number) => new Float32Array(seconds * SECOND).fill(0.1);
        const said = 'So we begin today';
        /** A model whose tokens each take `tokenMs` on the test clock; `log` shows who had the model, and when. */
        const start = async ({ tokenMs = 10, tokens = 4, gapMs = 10 } = {}) => {
            const log: string[] = [];
            const clock = { ms: 0 };
            let next: (() => void) | null = null;
            /** Set: the decode waits here at every token until the test lets it go on. */
            const gate = { closed: false, open: () => { gate.closed = false; next?.(); } };
            vi.stubGlobal('performance', { now: () => clock.ms, getEntriesByType: () => [] });
            const ids: Record<string, number[]> = { '<|startofprev|>': [1], '<|startoftranscript|>': [2], '<|notimestamps|>': [3] };
            const pipe = Object.assign(vi.fn(async () => { log.push('take'); return { text: 'the next take' }; }), {
                tokenizer: { encode: (text: string) => ids[text] ?? [9, 9], decode: () => ' Um, so we begin today' },
                processor: async () => ({ input_features: new FakeTensor() }),
                model: Object.assign(vi.fn(async ({ decoder_input_ids }: { decoder_input_ids: FakeTensor }) => {
                    log.push('gaps');
                    clock.ms += gapMs;
                    return { logits: { data: new Float32Array(decoder_input_ids.dims[1] * 10), dims: [1, decoder_input_ids.dims[1], 10] }, encoder_outputs: 'encoded' };
                }), { generate: async (_: unknown, o: { decoder_input_ids: number[]; callback_function: () => void }) => {
                    log.push('pass in');
                    try {
                        for (let n = 0; n < tokens; n += 1) {
                            if (gate.closed) await new Promise<void>((resolve) => { next = resolve; });
                            clock.ms += tokenMs;
                            o.callback_function();
                        }
                        return [[...o.decoder_input_ids, 7, 7]];
                    } finally { log.push('pass out'); }
                } }),
            });
            vi.doMock('@xenova/transformers', () => ({ env: {}, pipeline: async () => pipe }));
            await loadWorkerModule();
            dispatchWorkerMessage({ id: 1, type: 'init', isE2E: false });
            await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 1, type: 'ready' }));
            log.length = 0; // the warm-up
            const reply = (id: number) => vi.waitFor(() => { const m = postedMessages.find((item) => item.id === id); expect(m).toBeDefined(); return m!; });
            const pass = (id: number, seconds: number, budgetMs = 30_000) => dispatchWorkerMessage({ id, type: 'fillers', audio: speech(seconds),
                parts: (pauseWindows(speech(seconds), 30) ?? []).map(() => said), hint: ' Um', windowSeconds: 30, budgetMs });
            return { log, clock, gate, reply, pass, pipe };
        };

        it('reads every window of the take and says the pass is complete', async () => {
            const { log, reply, pass } = await start();
            pass(2, 70);
            expect(await reply(2)).toMatchObject({ type: 'fillers', complete: true, agreed: true, settled: true, text: 'Um, So we begin today Um, So we begin today Um, So we begin today', added: 3 });
            expect(log.filter((l) => l === 'pass in')).toHaveLength(3);
            expect(log.filter((l) => l === 'gaps'), 'then the model is asked about the remaining gaps of each window').toHaveLength(3);
        });

        /** A model as the library runs it: each step gives the window to the encoder session unless it already has the answer. */
        const startWithEncoder = async () => {
            const encoded: number[] = [];
            const session = { run: vi.fn(async ({ input_features }: Record<string, { data: Float32Array }>) => { encoded.push(input_features.data[0]); return { last_hidden_state: { of: input_features.data[0] } }; }) };
            const features = (audio: Float32Array) => ({ input_features: { type: 'float32', data: Float32Array.of(audio.length), dims: [1, 1], constructor: FakeTensor } });
            const heard: unknown[] = [];
            const encoder = async (input_features: unknown) => { const { last_hidden_state } = await session.run({ input_features } as never); heard.push(last_hidden_state); return last_hidden_state; };
            const ids: Record<string, number[]> = { '<|startofprev|>': [1], '<|startoftranscript|>': [2], '<|notimestamps|>': [3] };
            const fail = { afterWindows: Infinity };
            const pipe = Object.assign(async (audio: Float32Array) => {
                await encoder(features(audio).input_features);
                if (heard.length >= fail.afterWindows) throw new Error('decode failed');
                return { text: said };
            }, {
                tokenizer: { encode: (text: string) => ids[text] ?? [9, 9], decode: () => ' Um, so we begin today' },
                processor: async (audio: Float32Array) => features(audio),
                model: Object.assign(async ({ decoder_input_ids, input_features, encoder_outputs }: { decoder_input_ids: FakeTensor; input_features?: unknown; encoder_outputs?: unknown }) => ({
                    logits: { data: new Float32Array(decoder_input_ids.dims[1] * 10), dims: [1, decoder_input_ids.dims[1], 10] }, encoder_outputs: encoder_outputs ?? await encoder(input_features) }),
                { session, generate: async (input_features: unknown, o: { decoder_input_ids: number[] }) => { await encoder(input_features); return [[...o.decoder_input_ids, 7, 7]]; } }),
            });
            vi.doMock('@xenova/transformers', () => ({ env: {}, pipeline: async () => pipe }));
            await loadWorkerModule();
            const reply = (id: number) => vi.waitFor(() => { const m = postedMessages.find((item) => item.id === id); expect(m).toBeDefined(); return m!; });
            dispatchWorkerMessage({ id: 1, type: 'init', isE2E: false });
            await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 1, type: 'ready' }));
            const take = async (id: number, fillersFollow = true) => {
                encoded.length = 0; heard.length = 0;
                dispatchWorkerMessage({ id, type: 'transcribe', audio: speech(70), finalWindowSeconds: 30, ...(fillersFollow ? { fillersFollow } : {}) });
                return reply(id);
            };
            const fillers = async (id: number) => {
                dispatchWorkerMessage({ id, type: 'fillers', audio: speech(70), parts: [said, said, said], hint: ' Um', windowSeconds: 30, budgetMs: 30_000 });
                expect(await reply(id)).toMatchObject({ complete: true, agreed: true, settled: true, added: 3 });
            };
            return { encoded, heard, fail, take, fillers };
        };

        it('U18: the encoder hears each window of a take once, however many steps listen to it, and nothing is kept for the next take', async () => {
            const { encoded, heard, take, fillers } = await startWithEncoder();
            await take(10);
            await fillers(11);
            expect(encoded, 'three windows, each encoded once').toHaveLength(3);
            expect(heard, 'and heard by all three steps').toHaveLength(9);
            expect(heard.slice(3, 6)).toEqual(heard.slice(0, 3));
            expect(heard.slice(6)).toEqual(heard.slice(0, 3));
            await take(20);
            await fillers(21);
            expect(encoded, 'the same sound in another take is encoded again').toHaveLength(3);
        });

        // A filler pass with nothing kept for it encodes each window for itself, and its own last step reuses nothing: three windows, two steps.
        it.each([
            ['no filler pass is to follow', false, false],
            ['the filler pass it was kept for is called off', true, true],
        ])('U18: nothing stays kept when %s', async (_why, fillersFollow, calledOff) => {
            const { encoded, take, fillers } = await startWithEncoder();
            await take(10, fillersFollow);
            if (calledOff) dispatchWorkerMessage({ id: 0, type: 'stop-fillers' });
            await fillers(11);
            expect(encoded).toHaveLength(3 + 6);
        });

        it('U18: nothing stays kept when the take itself fails part-way', async () => {
            const { encoded, fail, take, fillers } = await startWithEncoder();
            fail.afterWindows = 2;
            expect(await take(10)).toMatchObject({ type: 'error' });
            expect(encoded).toHaveLength(2);
            await fillers(11);
            expect(encoded).toHaveLength(2 + 6);
        });

        it('keeps the agreed fillers of the whole take when there is no time left for the remaining gaps', async () => {
            const { log, reply, pass } = await start({ gapMs: 40_000 });
            pass(2, 70);
            expect(await reply(2)).toMatchObject({ complete: true, agreed: true, settled: false, text: 'Um, So we begin today Um, So we begin today Um, So we begin today', added: 3 });
            expect(log.filter((l) => l === 'gaps')).toHaveLength(1);
        });

        it('keeps the agreed fillers of the whole take when the last step fails, and says that it failed', async () => {
            const { reply, pass, pipe } = await start();
            pipe.model.mockRejectedValueOnce(new TypeError('no scores'));
            pass(2, 70);
            expect(await reply(2)).toMatchObject({ type: 'fillers', complete: true, text: 'Um, So we begin today Um, So we begin today Um, So we begin today', added: 3, gapError: 'TypeError', agreed: true, settled: false });
        });

        it('a failed last step is a failed pass when it was the only one to read the whole take', async () => {
            const { reply, pass, pipe } = await start({ tokenMs: 2_000 });
            pipe.model.mockRejectedValueOnce(new TypeError('no scores'));
            pass(2, 300);
            expect(await reply(2)).toMatchObject({ type: 'error', errorName: 'TypeError' });
        });

        it('refuses a pass whose text does not match the windows of the take', async () => {
            const { log, reply } = await start();
            dispatchWorkerMessage({ id: 2, type: 'fillers', audio: speech(70), parts: [said], hint: ' Um', windowSeconds: 30, budgetMs: 30_000 });
            expect(await reply(2)).toMatchObject({ type: 'error' });
            expect(log).toEqual([]);
        });

        it('decodes a finished take once, window by window, with no overlap and no timestamps', async () => {
            const { reply, pipe } = await start();
            pipe.mockClear();
            dispatchWorkerMessage({ id: 2, type: 'transcribe', audio: speech(75), finalWindowSeconds: 30 });
            expect(await reply(2)).toMatchObject({ transcript: 'the next take the next take the next take', parts: ['the next take', 'the next take', 'the next take'] });
            const calls = pipe.mock.calls as unknown as Array<[Float32Array, Record<string, unknown>]>;
            expect(calls.map(([, options]) => [options.stride_length_s, options.return_timestamps])).toEqual([[0, false], [0, false], [0, false]]);
            expect(calls.reduce((sum, [audio]) => sum + audio.length, 0), 'every sample once').toBe(75 * SECOND);
        });

        it.each([['a live decode', speech(5), undefined], ['a take that is silent throughout', new Float32Array(5 * SECOND), 30]])('decodes %s whole, as before', async (_name, audio, finalWindowSeconds) => {
            const { reply, pipe } = await start();
            pipe.mockClear();
            dispatchWorkerMessage({ id: 2, type: 'transcribe', audio, finalWindowSeconds });
            const result = await reply(2);
            expect(result).toMatchObject({ transcript: 'the next take' });
            expect(result).not.toHaveProperty('parts');
            expect(pipe).toHaveBeenCalledTimes(1);
            expect((pipe.mock.calls as unknown as Array<[Float32Array, Record<string, unknown>]>)[0][1].return_timestamps).toBe(true);
        });

        it('decodes a long take that never pauses whole, with the overlap its options ask for, and offers no parts for a filler pass', async () => {
            const { reply, pipe } = await start();
            pipe.mockClear();
            // Loud speech, then a last phrase 34 dB softer with no pause before it.
            const audio = speechWithoutPause(70).map((x, i) => (i < 60 * SECOND ? x : x / 50));
            dispatchWorkerMessage({ id: 2, type: 'transcribe', audio, finalWindowSeconds: 30 });
            const result = await reply(2);
            expect(result).toMatchObject({ transcript: 'the next take' });
            expect(result).not.toHaveProperty('parts');
            const calls = pipe.mock.calls as unknown as Array<[Float32Array, Record<string, unknown>]>;
            expect(calls.map(([heard, options]) => [heard.length, options.chunk_length_s, options.stride_length_s, options.return_timestamps])).toEqual([[70 * SECOND, 30, 5, true]]);
            expect(calls[0][0][65 * SECOND], 'the soft last phrase is raised, as it is in a cut take').toBeCloseTo(0.02, 3);
        });

        it('stops inside a window when the budget runs out, and gives no text of the part it read', async () => {
            const { clock, reply, pass } = await start({ tokenMs: 9_000, tokens: 50 });
            pass(2, 30);
            expect(await reply(2)).toMatchObject({ type: 'fillers', complete: false, text: '' });
            expect(clock.ms).toBeLessThanOrEqual(36_000);
        });

        it('a take too long to decode again is still read whole for fillers, by the quicker step alone', async () => {
            const { log, clock, reply, pass } = await start({ tokenMs: 2_000 });
            pass(2, 300); // ten windows or more, of 8 s each to decode again
            const answer = await reply(2);
            const windows = pauseWindows(speech(300), 30)!.length;
            expect(answer).toMatchObject({ complete: true, agreed: false, settled: true, added: 0, text: Array(windows).fill(said).join(' ') });
            expect(log.filter((l) => l === 'pass in')).toHaveLength(1);
            expect(log.filter((l) => l === 'gaps')).toHaveLength(windows);
            expect(clock.ms).toBe(8_000 + windows * 10);
        });

        it('gives up, with no text of a part, when neither step can finish in time', async () => {
            const { log, clock, reply, pass } = await start({ tokenMs: 2_000, gapMs: 8_000 });
            pass(2, 300);
            expect(await reply(2)).toMatchObject({ type: 'fillers', complete: false, text: '', added: 0 });
            expect(log.filter((l) => l === 'pass in')).toHaveLength(1);
            expect(clock.ms).toBeLessThanOrEqual(38_000);
        });

        it.each([true, false])('the next take never runs while a pass has the model, and stops it (asked to stop first: %s)', async (askedToStop) => {
            const { log, gate, reply, pass } = await start();
            gate.closed = true;
            pass(2, 90);
            await vi.waitFor(() => expect(log).toEqual(['pass in']));
            if (askedToStop) dispatchWorkerMessage({ id: 0, type: 'stop-fillers' });
            dispatchWorkerMessage({ id: 3, type: 'transcribe', audio: new Float32Array(SECOND) });
            await new Promise((resolve) => { setTimeout(resolve, 20); });
            expect(log).toEqual(['pass in']);
            gate.open();
            expect(await reply(3)).toMatchObject({ type: 'result', transcript: 'the next take' });
            expect(log).toEqual(['pass in', 'pass out', 'take']);
            expect(await reply(2)).toMatchObject({ type: 'fillers', complete: false, text: '' });
            // The model is free again: a later pass runs whole.
            pass(4, 30);
            expect(await reply(4)).toMatchObject({ complete: true });
        });

        it('a pass that fails says so and leaves the model to the next take', async () => {
            const { reply, pass } = await start();
            dispatchWorkerMessage({ id: 2, type: 'fillers', audio: null, hint: ' Um', windowSeconds: 30, budgetMs: 1 });
            expect(await reply(2)).toMatchObject({ type: 'error' });
            dispatchWorkerMessage({ id: 3, type: 'transcribe', audio: new Float32Array(SECOND) });
            expect(await reply(3)).toMatchObject({ type: 'result' });
            pass(4, 30);
            expect(await reply(4)).toMatchObject({ complete: true });
        });
    });

    it('contract: model load failure responds with init error instead of ready', async () => {
        const pipeline = vi.fn(async () => {
            throw new Error('model artifact unavailable');
        });
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline,
        }));

        await loadWorkerModule();
        dispatchWorkerMessage({ id: 6, type: 'init', isE2E: false });

        await vi.waitFor(() => {
            expect(postedMessages).toEqual([
                expect.objectContaining({
                    id: 6,
                    type: 'error',
                    errorMessage: expect.stringContaining('MODEL_LOAD_FAILED'),
                }),
            ]);
        });
        expect(postedMessages[0]?.errorMessage).toContain('model artifact unavailable');
        expect(pipeline).toHaveBeenCalledTimes(1);
        expect(postedMessages).not.toContainEqual(expect.objectContaining({ id: 6, type: 'ready' }));
    });

    it('reports actual Cache Storage reuse and restores fetch after worker init', async () => {
        const candidate = CANDIDATES['v2:base.en'];
        const file = 'config.json';
        const loadEvent = { name: candidate.execution.localModelId, file };
        const fetchAsset = vi.fn<typeof fetch>();
        vi.stubGlobal('fetch', fetchAsset);
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline: async (_task: string, _model: string, options: {
                progress_callback: (event: typeof loadEvent & { status: string }) => void;
            }) => {
                for (const status of ['initiate', 'download', 'done']) options.progress_callback({ ...loadEvent, status });
                return vi.fn();
            },
        }));
        await loadWorkerModule();
        dispatchWorkerMessage({ id: 14, type: 'init', isE2E: false, modelAssetFiles: [file] });

        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 14, type: 'ready' }));
        const observations = postedMessages.filter((item) => item.type === 'model-assets').map((item) => item.checkpoint);
        expect(observations).toEqual([
            { stage: 'requested', completed: 0, source: 'unknown' },
            { stage: 'response', completed: 0, source: 'cache_storage_observed' },
            { stage: 'body', completed: 1, source: 'cache_storage_observed' },
        ]);
        expect(fetchAsset).not.toHaveBeenCalled();
        expect(self.fetch).toBe(fetchAsset);
    });

    it('EARLY 100%: keeps reporting a still-downloading model after a small file reaches 100%', async () => {
        // The percent reads 100% once config.json is done (the large file has not joined the total yet) and then holds,
        // so the setup timer reads the per-file setup activity instead.
        const model = CANDIDATES['v2:base.en'].execution.localModelId;
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline: async (_task: string, _model: string, options: {
                progress_callback: (event: Record<string, unknown>) => void;
            }) => {
                const emit = (file: string, status: string, loaded?: number, total?: number) =>
                    options.progress_callback({ name: model, file, status, loaded, total });
                emit('config.json', 'initiate');
                emit('config.json', 'progress', 10, 10);
                emit('config.json', 'done', 10, 10);
                emit('encoder_model.onnx', 'initiate');
                emit('encoder_model.onnx', 'progress', 1, 1_000);
                emit('encoder_model.onnx', 'done', 1_000, 1_000);
                return vi.fn();
            },
        }));
        await loadWorkerModule();
        dispatchWorkerMessage({ id: 19, type: 'init', isE2E: false, setupFiles: ['config.json', 'encoder_model.onnx'] });
        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 19, type: 'ready' }));
        const setup = postedMessages.filter((m) => m.type === 'progress' || m.type === 'setup-activity')
            .map((m) => (m.type === 'progress' ? `progress:${m.progress}` : `downloading:${m.downloading}`));
        // config.json alone reads 100%; setup stays "downloading" through the gap until the last expected file is done.
        expect(setup.indexOf('progress:100')).toBeGreaterThanOrEqual(0);
        expect(setup.filter((item) => item === 'downloading:false')).toEqual(['downloading:false']);
        expect(setup[setup.length - 1]).toBe('downloading:false');
    });

    it('REPEATED UNCHANGED BYTES from the worker are not reported as setup activity', async () => {
        const model = CANDIDATES['v2:base.en'].execution.localModelId;
        let clock = 0;
        vi.stubGlobal('performance', { now: () => clock, getEntriesByType: () => [] });
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline: async (_task: string, _model: string, options: {
                progress_callback: (event: Record<string, unknown>) => void;
            }) => {
                const emit = (status: string, loaded?: number) =>
                    options.progress_callback({ name: model, file: 'encoder_model.onnx', status, loaded, total: 1_000 });
                emit('initiate');
                clock += 2_000;
                emit('progress', 500);
                for (let i = 0; i < 4; i += 1) { clock += 10_000; emit('progress', 500); } // stuck at 500 bytes
                return vi.fn();
            },
        }));
        await loadWorkerModule();
        dispatchWorkerMessage({ id: 20, type: 'init', isE2E: false, setupFiles: ['encoder_model.onnx'] });
        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 20, type: 'ready' }));
        expect(postedMessages.filter((m) => m.type === 'setup-activity')).toEqual([
            { id: 20, type: 'setup-activity', downloading: true },
            { id: 20, type: 'setup-activity', downloading: true },
        ]); // the initiate and the first 500 bytes — never the four repeats
    });

    /** #2159: a pinned package file is buffered and verified before the library sees it; its transfer must still count as download activity. */
    const pinnedTransfer = async (options: { stallAfter?: number }) => {
        const model = CANDIDATES['v2:base.en'].execution.localModelId!;
        const file = 'onnx/encoder_model_quantized.onnx';
        const url = new URL(`/models/${model}/${file}`, self.location.origin).href;
        const chunks = [1, 2, 3, 4].map((n) => new Uint8Array(1_000).fill(n));
        const body = new Uint8Array(4_000);
        chunks.forEach((chunk, n) => body.set(chunk, n * 1_000));
        const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)))
            .map((n) => n.toString(16).padStart(2, '0')).join('');
        let clock = 0;
        let index = 0;
        vi.stubGlobal('performance', { now: () => clock, getEntriesByType: () => [] });
        vi.stubGlobal('caches', undefined);
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
            pull(controller) {
                if (options.stallAfter !== undefined && index === options.stallAfter) return new Promise<void>(() => {}); // bytes stop arriving
                clock += 2_000; // a slow network: each chunk arrives two seconds after the last
                if (index < chunks.length) controller.enqueue(chunks[index++]);
                else controller.close();
                return undefined;
            },
        }))));
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline: async (_task: string, _model: string, opts: { progress_callback: (event: Record<string, unknown>) => void }) => {
                opts.progress_callback({ name: model, file, status: 'initiate' });
                const response = await globalThis.fetch(url);
                await response.arrayBuffer();
                opts.progress_callback({ name: model, file, status: 'done' });
                return vi.fn();
            },
        }));
        await loadWorkerModule();
        dispatchWorkerMessage({ id: 21, type: 'init', isE2E: false, setupFiles: [file],
            responsePins: [{ url, sha256, bytes: body.byteLength }] });
    };

    it('PINNED SLOW TRANSFER: received bytes are reported as download activity before the file is done', async () => {
        await pinnedTransfer({});
        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 21, type: 'ready' }));
        const activity = postedMessages.filter((m) => m.type === 'setup-activity');
        expect(activity.filter((m) => m.downloading === true).length).toBeGreaterThanOrEqual(4); // initiate + bytes every 2 s
        expect(activity[activity.length - 1]).toEqual({ id: 21, type: 'setup-activity', downloading: false });
    });

    it('PINNED TRUE STALL: once bytes stop arriving, nothing more is reported, so the stall budget runs out', async () => {
        await pinnedTransfer({ stallAfter: 2 });
        await vi.waitFor(() => expect(postedMessages.filter((m) => m.type === 'setup-activity').length).toBe(2));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(postedMessages.filter((m) => m.type === 'setup-activity')).toEqual([
            { id: 21, type: 'setup-activity', downloading: true }, // initiate
            { id: 21, type: 'setup-activity', downloading: true }, // bytes received (2,000 lands inside the 1 s throttle); then silence
        ]);
        expect(postedMessages).not.toContainEqual({ id: 21, type: 'ready' });
    });

    it.each([true, false])('reports mixed Cache Storage and HTTP cache with Cache Storage first: %s', async (storageFirst) => {
        const candidate = CANDIDATES['v2:base.en'];
        const model = candidate.execution.localModelId;
        if (!model) throw new Error('The shipping candidate has no local model ID');
        const storageFile = 'config.json';
        const httpFile = 'tokenizer.json';
        const httpUrl = new URL(`/models/${model}/${httpFile}`, self.location.origin).href;
        const files = storageFirst ? [storageFile, httpFile] : [httpFile, storageFile];
        const timings: Array<{ name: string; startTime: number; transferSize: number; encodedBodySize: number }> = [];
        vi.stubGlobal('performance', { now: () => 0, getEntriesByType: () => timings });
        const fetchAsset = vi.fn<typeof fetch>().mockResolvedValue(new Response('model'));
        vi.stubGlobal('fetch', fetchAsset);
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline: async (_task: string, _model: string, options: {
                progress_callback: (event: { name: string; file: string; status: string }) => void;
            }) => {
                for (const file of files) {
                    const progress = (status: string) => options.progress_callback({ name: model, file, status });
                    progress('initiate');
                    if (file === httpFile) {
                        const response = await self.fetch(httpUrl);
                        await response.clone().text();
                        timings.push({ name: httpUrl, startTime: 1, transferSize: 0, encodedBodySize: 5 });
                    }
                    progress('download');
                    progress('done');
                }
                return vi.fn();
            },
        }));
        await loadWorkerModule();
        dispatchWorkerMessage({ id: 16, type: 'init', isE2E: false, modelAssetFiles: files });
        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 16, type: 'ready' }));
        const observations = postedMessages.filter((item) => item.type === 'model-assets').map((item) => item.checkpoint);
        expect(observations[observations.length - 1]).toEqual({ stage: 'body', completed: 2, source: 'mixed_cache_observed' });
        expect(fetchAsset).toHaveBeenCalledTimes(1);
    });

    describe('CR-1: the built-in model checks what its library stored and what it downloads', () => {
        const model = CANDIDATES['v2:base.en'].execution.localModelId!;
        const REQUIRED = 'onnx/encoder_model_quantized.onnx';
        const OPTIONAL = 'generation_config.json';
        const urlOf = (file: string) => new URL(`/models/${model}/${file}`, 'http://localhost:3000/').href;
        const good = { [REQUIRED]: new Uint8Array([1, 2, 3, 4]), [OPTIONAL]: new Uint8Array([5, 6]) };
        const bad = new Uint8Array([9]);
        /** Loads as @xenova/transformers 2.17.2 does (utils/hub.js getModelFile): stored copy, else fetch then store. */
        const setup = async (stored: Partial<typeof good>, served: Partial<Record<keyof typeof good, Uint8Array | number>> = {}) => {
            const files = new Map(Object.entries(stored).map(([file, body]) => [urlOf(file), body!]));
            const at = (key: string) => new URL(key, 'http://localhost:3000/').href;
            const cache = {
                match: async (key: string) => (files.has(at(key)) ? new Response(files.get(at(key))!.slice() as BodyInit) : undefined),
                put: async (key: string, response: Response) => { files.set(at(key), new Uint8Array(await response.arrayBuffer())); },
                delete: async (url: string) => files.delete(url),
            };
            vi.stubGlobal('caches', { has: async () => true, open: async () => cache, match: async () => undefined });
            const network = vi.fn(async (input: RequestInfo | URL) => {
                const file = String(input).split(`/models/${model}/`)[1] as keyof typeof good;
                const body = served[file] ?? good[file];
                return typeof body === 'number' ? new Response(null, { status: body }) : new Response(body.slice() as BodyInit);
            });
            vi.stubGlobal('fetch', network);
            const read = async (file: string, fatal: boolean) => {
                const from = env.useBrowserCache ? cache : env.useCustomCache ? env.customCache! : null;
                const hit = await from?.match(`/models/${model}/${file}`).catch(() => undefined);
                if (hit) return new Uint8Array(await hit.arrayBuffer());
                let response: Response | undefined;
                try { response = await self.fetch(`/models/${model}/${file}`); } catch { /* the library only warns here */ }
                if (!response || response.status === 404) {
                    if (fatal) throw new Error('`local_files_only=true` and file was not found locally');
                    return null;
                }
                if (response.status !== 200) throw new Error(`Error (${response.status})`);
                const body = new Uint8Array(await response.arrayBuffer());
                await from?.put(`/models/${model}/${file}`, new Response(body.slice() as BodyInit)).catch(() => undefined);
                return body;
            };
            const used = vi.fn(), dispose = vi.fn(async () => undefined), swallow = { errors: false };
            const env: { useBrowserCache: boolean; useCustomCache?: boolean; customCache?: typeof cache } = { useBrowserCache: true };
            vi.doMock('@xenova/transformers', () => ({ env, pipeline: async () => {
                // As the real library does (seen in Chrome): it tries each model class, and reports the last one's reason, not the file's.
                const optional = read(OPTIONAL, false).catch((error: unknown) => { if (swallow.errors) return null; throw error; });
                const files = await Promise.all([read(REQUIRED, true), optional]).catch(() => { throw new Error('Unsupported model type: whisper'); });
                used(...files);
                return Object.assign(vi.fn(), { dispose });
            } }));
            await loadWorkerModule();
            const responsePins = await Promise.all(Object.entries(good).map(async ([file, body]) => ({ url: urlOf(file), bytes: body.byteLength,
                sha256: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body))).map((n) => n.toString(16).padStart(2, '0')).join('') })));
            const load = async (id: number) => {
                dispatchWorkerMessage({ id, type: 'init', isE2E: false, responsePins, libraryCache: true });
                return vi.waitFor(() => {
                    const end = postedMessages.find((m) => m.id === id && (m.type === 'ready' || m.type === 'error'));
                    expect(end).toBeDefined();
                    return end!;
                });
            };
            const fetched = () => network.mock.calls.map(([input]) => String(input).split(`/models/${model}/`)[1]);
            return { load, fetched, used, dispose, swallow, network, cache, stored: () => Object.fromEntries([...files].map(([url, body]) => [url.split(`/${model}/`)[1], body])) };
        };

        it('valid stored files load with no download', async () => {
            const { load, fetched, used } = await setup(good);
            expect(await load(30)).toMatchObject({ type: 'ready' });
            expect(fetched()).toEqual([]);
            expect(used).toHaveBeenCalledExactlyOnceWith(good[REQUIRED], good[OPTIONAL]);
        });

        it.each([REQUIRED, OPTIONAL])('a damaged stored %s fails once, then the retry downloads only that file and loads', async (file) => {
            const { load, fetched, used, stored } = await setup({ ...good, [file]: bad });
            expect(await load(31)).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('MODEL_RESPONSE_INTEGRITY_FAILED') });
            expect(used).not.toHaveBeenCalled();
            expect(fetched()).toEqual([]);
            expect(await load(32)).toMatchObject({ type: 'ready' });
            expect(fetched()).toEqual([file]);
            expect(used).toHaveBeenCalledExactlyOnceWith(good[REQUIRED], good[OPTIONAL]);
            expect(stored()).toEqual(good);
        });

        it.each([REQUIRED, OPTIONAL])('a damaged %s from the server is refused and never stored, and a good one later loads', async (file) => {
            const served: Partial<typeof good> = { [file]: bad };
            const { load, stored, network } = await setup({}, served);
            expect(await load(33)).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('MODEL_RESPONSE_INTEGRITY_FAILED') });
            expect(stored()).not.toHaveProperty([file]);
            expect(self.fetch).toBe(network);
            delete served[file as keyof typeof good];
            expect(await load(34)).toMatchObject({ type: 'ready' });
            expect(stored()).toEqual(good);
        });

        it.each([REQUIRED, OPTIONAL])('a stored %s that changes or cannot be read when the library opens it is never used', async (file) => {
            const { load, fetched, used, stored, cache } = await setup(good);
            const real = cache.match;
            cache.match = async (key) => (key.endsWith(file) ? { headers: new Headers(), arrayBuffer: async () => { throw new Error('read failed'); } } as unknown as Response : real(key));
            expect(await load(36)).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('MODEL_RESPONSE_INTEGRITY_FAILED') });
            expect(used).not.toHaveBeenCalled();
            cache.match = real;
            expect(await load(37)).toMatchObject({ type: 'ready' });
            expect(fetched()).toEqual([file]);
            expect(stored()).toEqual(good);
        });

        it('storage that refuses to open means a checked download, never an unchecked copy', async () => {
            const { load, fetched, used } = await setup({ ...good, [REQUIRED]: bad });
            vi.stubGlobal('caches', { open: async () => { throw new Error('SecurityError'); } });
            expect(await load(38)).toMatchObject({ type: 'ready' });
            expect(fetched().sort()).toEqual([REQUIRED, OPTIONAL].sort());
            expect(used).toHaveBeenCalledExactlyOnceWith(good[REQUIRED], good[OPTIONAL]);
        });

        it('a file that cannot be checked is refused and kept', async () => {
            const { load, used, stored } = await setup(good);
            vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('digest unavailable'));
            expect(await load(39)).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('digest unavailable') });
            vi.restoreAllMocks();
            expect(used).not.toHaveBeenCalled();
            expect(stored()).toEqual(good);
        });

        it('a dropped connection on an optional file is a failed load, not a model without it', async () => {
            const { load, used, network } = await setup({ [REQUIRED]: good[REQUIRED] });
            network.mockRejectedValueOnce(new TypeError('Failed to fetch'));
            expect(await load(40)).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('Failed to fetch') });
            expect(used).not.toHaveBeenCalled();
        });

        it('a refused file the library carries on without is never ready: that model is released, and the retry loads', async () => {
            const { load, fetched, used, dispose, swallow, stored } = await setup({ ...good, [OPTIONAL]: bad });
            swallow.errors = true;
            dispose.mockRejectedValueOnce(new Error('release failed'));
            expect(await load(41)).toMatchObject({ type: 'error', errorMessage: expect.stringContaining('MODEL_RESPONSE_INTEGRITY_FAILED') });
            expect(used).toHaveBeenCalledExactlyOnceWith(good[REQUIRED], null);
            expect(dispose).toHaveBeenCalledTimes(1);
            expect(await load(42)).toMatchObject({ type: 'ready' });
            expect(fetched()).toEqual([OPTIONAL]);
            expect(used).toHaveBeenLastCalledWith(good[REQUIRED], good[OPTIONAL]);
            expect(dispose).toHaveBeenCalledTimes(1);
            expect(stored()).toEqual(good);
        });

        it('an optional file the server does not have is still optional', async () => {
            const { load, used } = await setup({}, { [OPTIONAL]: 404 });
            expect(await load(35)).toMatchObject({ type: 'ready' });
            expect(used).toHaveBeenCalledExactlyOnceWith(good[REQUIRED], null);
        });
    });

    it('uses the prepared in-memory model on the repeat without new model acquisition', async () => {
        const model = CANDIDATES['v2:base.en'].execution.localModelId;
        if (!model) throw new Error('The shipping candidate has no local model ID');
        const file = 'config.json';
        const url = `/models/${model}/${file}`;
        const cacheLookup = vi.fn(async (_url: string) => undefined);
        const fetchAsset = vi.fn<typeof fetch>(async () => new Response('model'));
        const decode = vi.fn(async () => ({ text: 'repeat transcript' }));
        vi.stubGlobal('fetch', fetchAsset);
        const pipeline = vi.fn(async (_task: string, _model: string, options: {
            progress_callback: (event: { name: string; file: string; status: string }) => void;
        }) => {
            const progress = (status: string) => options.progress_callback({ name: model, file, status });
            progress('initiate');
            await cacheLookup(url);
            await (await self.fetch(url)).text();
            progress('download');
            progress('done');
            return decode;
        });
        vi.doMock('@xenova/transformers', () => ({ env: {}, pipeline }));

        await loadWorkerModule();
        // The next take gets a fresh worker while the review is open. It loads once before the press.
        dispatchWorkerMessage({ id: 17, type: 'init', modelAssetFiles: [file] });
        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 17, type: 'ready' }));
        expect(postedMessages).toContainEqual(expect.objectContaining({
            id: 17, type: 'model-assets', checkpoint: expect.objectContaining({ stage: 'body', completed: 1 }),
        }));

        // Even if Start asks this same prepared worker to initialize again, it should reuse its pipeline.
        const decodesAfterPreparation = decode.mock.calls.length;
        postedMessages.length = 0;
        dispatchWorkerMessage({ id: 18, type: 'init', modelAssetFiles: [file] });
        await vi.waitFor(() => expect(postedMessages).toContainEqual({ id: 18, type: 'ready' }));
        dispatchWorkerMessage({ id: 19, type: 'transcribe', audio: new Float32Array(16_000).fill(0.25) });
        await vi.waitFor(() => expect(postedMessages).toContainEqual(expect.objectContaining({
            id: 19, type: 'result', transcript: 'repeat transcript',
        })));
        expect(pipeline).toHaveBeenCalledOnce();
        expect(cacheLookup).toHaveBeenCalledExactlyOnceWith(url);
        expect(fetchAsset).toHaveBeenCalledExactlyOnceWith(url, undefined);
        expect(decode).toHaveBeenCalledTimes(decodesAfterPreparation + 1);
        expect(postedMessages.some((message) => message.type === 'model-assets')).toBe(false);
    });

    it('reports a host denial on the worker path before an init error and restores fetch', async () => {
        const candidate = CANDIDATES['v2:base.en'];
        const file = 'config.json';
        const loadEvent = { name: candidate.execution.localModelId, file };
        const url = `/models/${candidate.execution.localModelId}/${file}`;
        const denied = new Response(null, { status: 403 });
        const fetchAsset = vi.fn<typeof fetch>().mockResolvedValue(denied);
        vi.stubGlobal('fetch', fetchAsset);
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline: async (_task: string, _model: string, options: {
                progress_callback: (event: typeof loadEvent & { status: string }) => void;
            }) => {
                options.progress_callback({ ...loadEvent, status: 'initiate' });
                const response = await self.fetch(url);
                if (!response.ok) throw new Error('model unavailable');
                return vi.fn();
            },
        }));
        await loadWorkerModule();
        dispatchWorkerMessage({ id: 15, type: 'init', isE2E: false, modelAssetFiles: [file] });

        await vi.waitFor(() => expect(postedMessages).toContainEqual(expect.objectContaining({ id: 15, type: 'error' })));
        const observations = postedMessages.filter((item) => item.type === 'model-assets').map((item) => item.checkpoint);
        expect(observations).toEqual([
            { stage: 'requested', completed: 0, source: 'unknown' },
            { stage: 'fetch_failed', completed: 0, source: 'unknown', failure: 'access_denied' },
        ]);
        expect(fetchAsset).toHaveBeenCalledTimes(1);
        expect(self.fetch).toBe(fetchAsset);
        expect(postedMessages).not.toContainEqual({ id: 15, type: 'ready' });
    });

    it.each([
        ['missing WASM configuration object', {}, null],
        ['throwing WASM thread assignment', {
            backends: {
                onnx: {
                    wasm: Object.defineProperty({ wasmPaths: '', simd: false }, 'numThreads', {
                        set: () => { throw new Error('thread configuration rejected'); },
                    }),
                },
            },
        }, 1],
    ])('contract: reports unknown configured threads for %s', async (_label, env, expectedRequest) => {
        const transcriber = vi.fn(async () => ({ text: '' }));
        const pipeline = vi.fn(async () => transcriber);
        vi.doMock('@xenova/transformers', () => ({ env, pipeline }));

        await loadWorkerModule();
        dispatchWorkerMessage({ id: 9, type: 'init', isE2E: false });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({
                id: 9,
                type: 'loaded',
                device: 'wasm-default-unverified',
                requestedThreads: expectedRequest,
                configuredThreads: null,
                workerReportedThreads: null,
            }));
            expect(postedMessages).toContainEqual({ id: 9, type: 'ready' });
        });
    });

    it('contract: reports the non-isolated thread count actually assigned to ORT', async () => {
        const wasm = { wasmPaths: '', numThreads: 0, simd: false };
        const transcriber = vi.fn(async () => ({ text: '' }));
        const pipeline = vi.fn(async () => transcriber);
        vi.doMock('@xenova/transformers', () => ({
            env: { backends: { onnx: { wasm } } },
            pipeline,
        }));

        await loadWorkerModule();
        dispatchWorkerMessage({ id: 10, type: 'init', isE2E: false });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({
                id: 10,
                type: 'loaded',
                device: 'wasm-singlethread',
                requestedThreads: 1,
                configuredThreads: 1,
                workerReportedThreads: null,
                crossOriginIsolated: false,
            }));
            expect(postedMessages).toContainEqual({ id: 10, type: 'ready' });
        });
        expect(wasm.numThreads).toBe(1);
        expect(wasm.wasmPaths).toEqual(expect.stringMatching(/\/$/));
        expect(typeof wasm.wasmPaths).toBe('string');
    });

    it.each([
        ['unknown hardware', undefined, 4],
        ['a reported 4-thread device', 4, 2],
        ['a reported 8-thread device', 8, 4],
    ])('#1258 composed path: an isolated worker on %s (hardwareConcurrency %s) assigns %s ORT threads', async (_label, hw, expected) => {
        vi.stubGlobal('crossOriginIsolated', true);
        vi.stubGlobal('navigator', { ...globalThis.navigator, hardwareConcurrency: hw });
        const wasm = { wasmPaths: '', numThreads: 0, simd: false };
        const transcriber = vi.fn(async () => ({ text: '' }));
        const pipeline = vi.fn(async () => transcriber);
        vi.doMock('@xenova/transformers', () => ({ env: { backends: { onnx: { wasm } } }, pipeline }));

        await loadWorkerModule();
        dispatchWorkerMessage({ id: 11, type: 'init', isE2E: false });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({ id: 11, type: 'loaded', requestedThreads: expected, configuredThreads: expected, crossOriginIsolated: true }));
        });
        expect(wasm.numThreads).toBe(expected);
    });

    it('contract: initialized worker returns a result message for transcribe requests', async () => {
        let observedAudio: Float32Array | null = null;
        let observedOptions: Record<string, unknown> | null = null;
        const transcriber = vi.fn(async (audio: Float32Array, options: Record<string, unknown>) => {
            observedAudio = audio;
            observedOptions = options;
            return { text: 'the stale smell of old beer' };
        });
        const pipeline = vi.fn(async () => transcriber);
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline,
        }));

        await loadWorkerModule();
        dispatchWorkerMessage({ id: 3, type: 'init', isE2E: false });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({ id: 3, type: 'ready' }));
        });

        const audio = new Float32Array(16_000);
        audio[0] = 0.25;
        dispatchWorkerMessage({ id: 4, type: 'transcribe', audio });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({
                id: 4,
                type: 'result',
                transcript: 'the stale smell of old beer',
                audioLengthSeconds: 1,
            }));
        });
        const ordinaryResult = postedMessages.find(message => message.id === 4 && message.type === 'result');
        expect(ordinaryResult).not.toHaveProperty('inputEvidence');

        dispatchWorkerMessage({ id: 5, type: 'transcribe', audio, captureEvidence: true });
        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({
                id: 5,
                type: 'result',
                inputEvidence: {
                    sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
                    samples: 16_000,
                    bytes: 64_000,
                },
            }));
        });

        expect(pipeline).toHaveBeenCalledWith(
            'automatic-speech-recognition',
            'whisper-base.en',
            expect.objectContaining({ quantized: true }),
        );
        expect(observedAudio).toBe(audio);
        expect(observedOptions).toMatchObject({
            chunk_length_s: 30,
            stride_length_s: 0,
            return_timestamps: true,
        });
    });

    it('contract: transcribe requests may override allowed decode options for A/B proofs', async () => {
        let observedOptions: Record<string, unknown> | null = null;
        const transcriber = vi.fn(async (_audio: Float32Array, options: Record<string, unknown>) => {
            observedOptions = options;
            return { text: 'ab proof transcript' };
        });
        const pipeline = vi.fn(async () => transcriber);
        vi.doMock('@xenova/transformers', () => ({
            env: {},
            pipeline,
        }));

        await loadWorkerModule();
        dispatchWorkerMessage({ id: 7, type: 'init', isE2E: false });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({ id: 7, type: 'ready' }));
        });

        dispatchWorkerMessage({
            id: 8,
            type: 'transcribe',
            audio: new Float32Array(16_000),
            decodeOptions: {
                condition_on_previous_text: false,
                compression_ratio_threshold: 2.4,
                no_repeat_ngram_size: 3,
            },
        });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual(expect.objectContaining({
                id: 8,
                type: 'result',
                transcript: 'ab proof transcript',
            }));
        });

        expect(observedOptions).toMatchObject({
            chunk_length_s: 30,
            stride_length_s: 0,
            return_timestamps: true,
            condition_on_previous_text: false,
            compression_ratio_threshold: 2.4,
            no_repeat_ngram_size: 3,
        });
    });

    it('contract: destroy clears the worker and acknowledges the request', async () => {
        await loadWorkerModule();

        dispatchWorkerMessage({ id: 5, type: 'destroy' });

        await vi.waitFor(() => {
            expect(postedMessages).toContainEqual({ id: 5, type: 'destroyed' });
        });
    });
});
