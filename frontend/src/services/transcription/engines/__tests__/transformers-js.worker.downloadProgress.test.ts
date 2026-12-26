// @vitest-environment node
/**
 * PO 2026-12-24: "progress bar shows user download status till 100%". Runs the real worker. The library is a stand-in that
 * reports in the order the real one was measured to: the small files first, and the two model files, 97% of the bytes, only
 * after `config.json` is in.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CANDIDATES } from '../../candidateRegistry';
import { ENGINE_FILE_BYTES } from '../engineFileArrival';
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/', TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

const SMALL = { 'tokenizer.json': 2_128_494, 'tokenizer_config.json': 835, 'preprocessor_config.json': 339, 'config.json': 2_202 };
const MODEL = { 'onnx/encoder_model_quantized.onnx': 23_200_856, 'onnx/decoder_model_merged_quantized.onnx': 53_707_027, 'generation_config.json': 1_500 };
const TOTAL = [...Object.values(SMALL), ...Object.values(MODEL), ENGINE_FILE_BYTES].reduce((a, b) => a + b, 0);
/** What the runtime fetches here: one thread, because the test page is not isolated. */
const ENGINE_URL = 'http://localhost:3000/test-wasm/ort-wasm-simd.wasm';
let posted: { type: string; progress?: number }[];
/** The browser's record of finished downloads, played by hand. */
let finished: (name: string, responseStatus?: number | null, startTime?: number) => void;

beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('onmessage', null);
    vi.stubGlobal('location', new URL('http://localhost:3000/'));
    posted = [];
    vi.stubGlobal('postMessage', (message: { type: string }) => { posted.push(message); });
    const watching = new Set<(list: object) => void>();
    vi.stubGlobal('PerformanceObserver', class {
        constructor(private readonly tell: (list: object) => void) {}
        observe() { watching.add(this.tell); }
        disconnect() { watching.delete(this.tell); }
    });
    // `null` plays a browser that does not say how the download ended.
    finished = (name, responseStatus = 200, startTime = performance.now()) => [...watching].forEach((tell) =>
        tell({ getEntries: () => [{ name, startTime, ...(responseStatus === null ? {} : { responseStatus }) }] }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('@xenova/transformers'); });

type Report = (event: object) => void;
const { execution, model } = CANDIDATES['v2:base.en'];
const setupFileBytes = { ...SMALL, ...MODEL };

/** One load. `files` plays the library: it reports, and tells `count` how many bytes have really arrived. */
async function load(files: (report: Report, count: (bytes: number) => void) => Promise<void> | void, more: object = {}) {
    const shown: { real: number; percent: number }[] = [];
    let received = 0;
    let read = 0;
    posted = [];
    const note = () => {
        posted.slice(read).filter((m) => m.type === 'progress').forEach((m) => shown.push({ real: (received / TOTAL) * 100, percent: m.progress! }));
        read = posted.length;
    };
    vi.resetModules();
    vi.doMock('@xenova/transformers', () => ({ env: { backends: { onnx: { wasm: {} } } }, pipeline: async (_task: string, _model: string, { progress_callback }: { progress_callback: Report }) => {
        await files((event) => { progress_callback(event); note(); }, (bytes) => { received += bytes; });
        note();
        return async () => ({ text: '' });
    } }));
    await import('../transformers-js.worker');
    (self.onmessage as unknown as (e: { data: object }) => void)({ data: { id: 1, type: 'init', isE2E: false, setupFiles: execution.cacheFiles, setupFileBytes,
        model: { key: execution.localModelId, localId: execution.localModelId, remoteId: model.id }, ...more } });
    await vi.waitFor(() => expect(posted.some((m) => ['ready', 'loaded', 'error'].includes(m.type))).toBe(true));
    return { shown, percents: shown.map((s) => s.percent) };
}
/** Every percent the page was sent. */
const progress = () => posted.filter((m) => m.type === 'progress').map((m) => m.progress!);
const truthful = (shown: { real: number; percent: number }[]) => {
    const percents = shown.map((s) => s.percent);
    expect(percents.length).toBeGreaterThan(0);
    expect(percents, 'never goes back').toEqual([...percents].sort((a, b) => a - b));
    expect(shown.filter((s) => s.percent > s.real), 'shown ahead of the bytes').toEqual([]);
};
const inSteps = (files: Record<string, number>, steps: number, report: Report, count: (bytes: number) => void, without = '') => {
    for (const [file, total] of Object.entries(files)) for (let step = 1; step <= steps; step += 1) {
        const loaded = Math.floor((total * step) / steps);
        count(loaded - Math.floor((total * (step - 1)) / steps));
        report({ status: 'progress', name: 'whisper-base.en', file, progress: (loaded / total) * 100, loaded, total });
        if (step === steps && file !== without) report({ status: 'done', name: 'whisper-base.en', file });
    }
};

/** The engine file, fetched by the library itself while it opens the first model file. */
const engineArrives = (count: (bytes: number) => void) => { count(ENGINE_FILE_BYTES); finished(ENGINE_URL); };

it('RED: the first speech download never shows more than has really arrived, never goes back, and ends at 100%', async () => {
    const { shown, percents } = await load((report, count) => { inSteps(SMALL, 20, report, count); inSteps(MODEL, 40, report, count); engineArrives(count); });
    truthful(shown);
    expect(percents.length, 'moves all the way').toBeGreaterThan(40);
    expect(percents[percents.length - 1]).toBe(100);
});

it('RED: every byte is here but the last file is not yet put away: it holds at 99%, never 100%', async () => {
    const { shown, percents } = await load((report, count) => { inSteps(SMALL, 5, report, count); engineArrives(count); inSteps(MODEL, 20, report, count, 'generation_config.json'); throw new Error('cache write refused'); });
    truthful(shown);
    expect(Math.max(...percents)).toBe(99);
});

it('speech already on the device: every file is reported at once, and it still ends at 100% only with the last one', async () => {
    const { shown, percents } = await load((report, count) => { inSteps(SMALL, 1, report, count); inSteps(MODEL, 1, report, count); engineArrives(count); });
    truthful(shown);
    expect(percents[percents.length - 1]).toBe(100);
});

it('RED: a download that fails half-way never showed 100%, and the retry counts what was kept, then goes on to 100%', async () => {
    const encoder = { 'onnx/encoder_model_quantized.onnx': MODEL['onnx/encoder_model_quantized.onnx'] };
    const failed = await load((report, count) => { inSteps(SMALL, 5, report, count); inSteps(encoder, 20, report, count); throw new Error('network lost'); });
    truthful(failed.shown);
    expect(Math.max(...failed.percents)).toBe(28);
    const retried = await load((report, count) => { inSteps(SMALL, 1, report, count); inSteps(encoder, 1, report, count);
        inSteps({ 'onnx/decoder_model_merged_quantized.onnx': MODEL['onnx/decoder_model_merged_quantized.onnx'], 'generation_config.json': MODEL['generation_config.json'] }, 20, report, count); engineArrives(count); });
    truthful(retried.shown);
    expect(retried.percents).toContain(28);
    expect(retried.percents[retried.percents.length - 1]).toBe(100);
});

it('RED: every model file is here but the engine file is still downloading: 88%, and 100% only when it has arrived', async () => {
    let before: number[] = [];
    const { shown, percents } = await load((report, count) => {
        inSteps(SMALL, 5, report, count); inSteps(MODEL, 20, report, count);
        before = progress();
        engineArrives(count);
        expect(progress().pop()).toBe(100);
    });
    expect(Math.max(...before)).toBe(88);
    truthful(shown);
    expect(percents[percents.length - 1]).toBe(100);
});

it('the engine file arrives while the speech files are still downloading: it counts at once, and 100% waits for the last file', async () => {
    const { shown, percents } = await load((report, count) => { inSteps(SMALL, 5, report, count); engineArrives(count); report({ status: 'progress', file: 'config.json', loaded: 2_202 }); inSteps(MODEL, 20, report, count); });
    truthful(shown);
    expect(percents).toContain(13);
    expect(percents[percents.length - 1]).toBe(100);
});

it('a refused engine download, another file, or a load that then fails never shows 100%', async () => {
    const { percents } = await load((report, count) => {
        inSteps(SMALL, 5, report, count); inSteps(MODEL, 20, report, count);
        finished(ENGINE_URL, 404); finished('http://localhost:3000/test-wasm/ort-wasm.js'); finished('http://localhost:3000/other/ort-wasm.wasm');
        throw new Error('no engine');
    });
    expect(Math.max(...percents)).toBe(88);
    finished(ENGINE_URL);
    expect(Math.max(...progress()), 'late, after the load ended').toBe(88);
});

it("only this load's own engine file, confirmed as received, counts early: an earlier try's, another variant or an unknown ending waits for the model to open", async () => {
    const earlier = performance.now() - 1;
    for (const play of [() => finished(ENGINE_URL, 200, earlier), () => finished('http://localhost:3000/test-wasm/ort-wasm-simd-threaded.wasm'),
        () => finished('http://localhost:3000/test-wasm/ort-wasm.wasm'), () => finished(ENGINE_URL, 0), () => finished(ENGINE_URL, null), () => finished(ENGINE_URL, 304)]) {
        let before: number[] = [];
        await load((report, count) => { inSteps(SMALL, 5, report, count); inSteps(MODEL, 20, report, count); play(); before = progress(); });
        expect(Math.max(...before), `${play}`).toBe(88);
        expect(progress().pop(), 'the opened model proves the engine is here').toBe(100);
    }
});

it('a browser that keeps no record of downloads still ends at 100%, once the model has opened', async () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    const { percents } = await load((report, count) => { inSteps(SMALL, 5, report, count); inSteps(MODEL, 20, report, count); });
    expect(Math.max(...percents)).toBe(88);
    const last = posted.filter((m) => m.type === 'progress' || m.type === 'loaded').slice(-2);
    expect(last).toMatchObject([{ type: 'progress', progress: 100 }, { type: 'loaded' }]);
});
