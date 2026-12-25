/**
 * PO 2026-12-24: both Focus Points models are "stored in the same place, both cached for reuse". Runs the REAL meaning worker
 * over small stand-in files: what it downloads, where it keeps it, and that a later load, in a new worker, downloads nothing.
 * Storage is the browser's Cache Storage, where the speech model is kept too, each under its own name, so either can be
 * replaced or cleared without the other. Only the model library is a stand-in.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VERIFIED_MODEL_CACHE } from '@/services/transcription/verifiedAssetFetch';
import { MEANING_MODEL_CACHE } from '../meaningAssetPins';
import type { MeaningLoadMode, MeaningWorkerRequest, MeaningWorkerResponse } from '../meaningWorkerProtocol';

// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@xenova/transformers', () => ({
    env: {},
    AutoTokenizer: { from_pretrained: async () => async () => ({}) },
    AutoModelForSequenceClassification: {
        from_pretrained: async () => Object.assign(async () => ({ logits: { data: [0, 0, 0] } }), { config: { id2label: { 0: 'contradiction', 1: 'entailment', 2: 'neutral' } } }),
    },
}));

const SCOPE = 'https://app.test/models/stand-in/';
const FILES: Record<string, Uint8Array> = {
    [`${SCOPE}config.json`]: new TextEncoder().encode('{"stand":"in"}'),
    [`${SCOPE}onnx/model.onnx`]: new Uint8Array(4096).fill(7),
};
const PINS = Object.entries(FILES).map(([url, bytes]) => ({ url, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }));
const MODEL = `${SCOPE}onnx/model.onnx`;

/** Cache Storage as the browser gives it: named caches, each URL → bytes. It outlives any worker. */
let stored: Map<string, Map<string, Uint8Array>>;
const cacheStorage = {
    open: async (name: string) => {
        if (!stored.has(name)) stored.set(name, new Map());
        const cache = stored.get(name)!;
        return {
            match: async (url: string) => (cache.has(url) ? new Response(cache.get(url)!.slice()) : undefined),
            put: async (url: string, response: Response) => { if (noRoom) throw noRoom; cache.set(url, new Uint8Array(await response.arrayBuffer())); },
            delete: async (url: string) => cache.delete(url),
        };
    },
};
let fetched: string[];
let failing: string | null;
/** What the browser answers when asked to keep a file, when it will not. */
let noRoom: Error | null;

/** A fresh worker, as after a reload: nothing in memory, only what storage holds. */
async function load(mode: MeaningLoadMode): Promise<MeaningWorkerResponse> {
    vi.resetModules();
    let finish: (response: MeaningWorkerResponse) => void = () => {};
    const done = new Promise<MeaningWorkerResponse>((resolve) => { finish = resolve; });
    const worker = { location: { href: 'https://app.test/' }, onmessage: null as ((event: { data: MeaningWorkerRequest }) => void) | null,
        postMessage: (response: MeaningWorkerResponse) => { if (response.type !== 'progress') finish(response); } };
    vi.stubGlobal('self', worker);
    await import('../meaning.worker');
    worker.onmessage!({ data: { id: 1, type: 'load', mode, modelId: 'stand-in', pins: PINS, scope: SCOPE } });
    return done;
}

beforeEach(() => {
    stored = new Map([[VERIFIED_MODEL_CACHE, new Map([['https://app.test/models/speech.onnx', new Uint8Array([1])]])]]);
    fetched = [];
    failing = null;
    noRoom = null;
    vi.stubGlobal('caches', cacheStorage);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        fetched.push(url);
        if (url === failing) throw new TypeError('network lost');
        return new Response(FILES[url].slice());
    });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the meaning model is downloaded once and reused', () => {
    it('cold: downloads each file once into its own named cache, beside the speech model’s', async () => {
        expect(await load('download')).toMatchObject({ type: 'loaded' });
        expect(fetched).toEqual(Object.keys(FILES));
        expect([...stored.keys()].sort()).toEqual([MEANING_MODEL_CACHE, VERIFIED_MODEL_CACHE].sort());
        expect(stored.get(VERIFIED_MODEL_CACHE)!.size, 'the speech model’s files are untouched').toBe(1);
    });

    it.each<MeaningLoadMode>(['cache-only', 'download'])('warm (%s): a new worker loads it from storage with no request at all', async (mode) => {
        await load('download');
        fetched = [];
        expect(await load(mode)).toMatchObject({ type: 'loaded' });
        expect(fetched).toEqual([]);
    });

    it('a download cut off part-way keeps the files that finished and fetches only the rest', async () => {
        failing = MODEL;
        expect(await load('download')).toMatchObject({ type: 'error' });
        failing = null;
        fetched = [];
        expect(await load('download')).toMatchObject({ type: 'loaded' });
        expect(fetched).toEqual([MODEL]);
    });

    it('storage that was cleared is reported as not cached, never as ready', async () => {
        await load('download');
        stored.delete(MEANING_MODEL_CACHE);
        fetched = [];
        expect(await load('cache-only')).toMatchObject({ type: 'error', code: 'MEANING_MODEL_NOT_CACHED' });
        expect(fetched).toEqual([]);
    });
});

describe('no room to keep the files (PO 2026-12-24: use them for that visit, and say the next one downloads again)', () => {
    const outOfSpace = () => new DOMException('no space left', 'QuotaExceededError');

    it('RED: the model still loads, from the downloaded files, and says they were not kept; the next visit downloads them again', async () => {
        noRoom = outOfSpace();
        expect(await load('download')).toMatchObject({ type: 'loaded', notKept: true });
        expect(fetched, 'each file once').toEqual(Object.keys(FILES));
        expect(stored.get(MEANING_MODEL_CACHE)!.size).toBe(0);
        fetched = [];
        expect(await load('cache-only')).toMatchObject({ type: 'error', code: 'MEANING_MODEL_NOT_CACHED' });
        noRoom = null; // room again: the next download is kept, and nothing is said
        expect(await load('download')).not.toHaveProperty('notKept');
        expect(fetched).toEqual(Object.keys(FILES));
    });

    it('control: files that were kept say nothing', async () => {
        expect(await load('download')).not.toHaveProperty('notKept');
    });

    it('control: no room never lets wrong bytes through', async () => {
        noRoom = outOfSpace();
        vi.stubGlobal('fetch', async (input: RequestInfo | URL) => new Response(new Uint8Array(FILES[String(input)].byteLength).fill(1)));
        expect(await load('download')).toMatchObject({ type: 'error', code: 'MEANING_MODEL_INTEGRITY_FAILED' });
    });

    it('control: any other failure to keep a file is still a failure', async () => {
        noRoom = new TypeError('storage broke');
        expect(await load('download')).toMatchObject({ type: 'error' });
    });
});

describe('a slow download keeps saying it is alive (Codex #2306)', () => {
    afterEach(() => { vi.useRealTimers(); });

    /** The real worker downloading one 1 MB file from a stream the test feeds, on a fake clock. 1% is 10,000 bytes. */
    async function slowLoad() {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const url = `${SCOPE}onnx/slow.onnx`;
        const size = 1_000_000;
        const pin = { url, bytes: size, sha256: createHash('sha256').update(new Uint8Array(size)).digest('hex') };
        let source!: ReadableStreamDefaultController<Uint8Array>;
        vi.stubGlobal('fetch', async () => new Response(new ReadableStream<Uint8Array>({ start(c) { source = c; } })));
        vi.resetModules();
        const said: { at: number; response: MeaningWorkerResponse }[] = [];
        const start = Date.now();
        const worker = { location: { href: 'https://app.test/' }, onmessage: null as ((event: { data: MeaningWorkerRequest }) => void) | null,
            postMessage: (response: MeaningWorkerResponse) => { said.push({ at: Date.now() - start, response }); } };
        vi.stubGlobal('self', worker);
        await import('../meaning.worker');
        const settle = async () => { for (let n = 0; n < 5; n += 1) await new Promise((resolve) => { setImmediate(resolve); }); };
        /** Move the clock on to `ms` after the start, firing whatever the worker set for that time. */
        const at = async (ms: number) => { await vi.advanceTimersByTimeAsync(start + ms - Date.now()); await settle(); };
        let sent = 0;
        /** Hand the worker a chunk and wait, on the same fake instant, until it has read it (the queue is empty again). */
        const bytes = async (n: number) => {
            source.enqueue(new Uint8Array(n)); sent += n;
            for (let k = 0; k < 100 && (source.desiredSize ?? 1) < 1; k += 1) await new Promise((resolve) => { setImmediate(resolve); });
            await settle();
        };
        const finish = async () => {
            source.enqueue(new Uint8Array(size - sent)); source.close();
            for (let n = 0; n < 500 && !said.some((s) => s.response.type === 'loaded'); n += 1) await settle();
        };
        worker.onmessage!({ data: { id: 1, type: 'load', mode: 'download', modelId: 'stand-in', pins: [pin], scope: SCOPE } });
        await settle();
        return { said, source, at, bytes, finish, settle, types: () => said.map((s) => s.response.type) };
    }
    const receiving = (said: { at: number; response: MeaningWorkerResponse }[]) =>
        said.filter((s) => s.response.type === 'receiving').map((s) => ({ at: s.at, bytes: (s.response as { bytes: number }).bytes }));
    /** A word said at `ms` on the fake clock. The worker reads a chunk on the clock's next turn, up to a few tens of ms late. */
    const saidAt = (ms: number) => expect.toSatisfy((at: number) => at >= ms && at <= ms + 100);

    it('bytes arriving below a whole percent per two minutes are reported every 15 s, never as a new percent; no bytes, no word', async () => {
        const load = await slowLoad();
        // Five minutes at 100 bytes every 5 s: 0.06% in all, so the whole percent never moves.
        for (let t = 5_000; t <= 300_000; t += 5_000) { await load.at(t); await load.bytes(100); }
        expect(load.types().filter((t) => t === 'progress'), 'only the download starting').toHaveLength(1);
        expect(load.types().filter((t) => t === 'receiving')).toHaveLength(20);
        const alive = [0, ...load.said.map((s) => s.at)];
        expect(Math.max(...alive.slice(1).map((at, i) => at - alive[i])), 'never two minutes without a word: at most the 15 s throttle plus one 5 s chunk').toBeLessThanOrEqual(20_000);
        // A real stall: five minutes with no bytes. The last chunk's bytes, held back by the throttle, are said once 15 s later
        // (so the page's allowance runs from then: it ends the load at most 135 s after the last bytes); then nothing at all.
        const before = load.said.length;
        await load.at(600_000);
        expect(receiving(load.said.slice(before))).toEqual([{ at: saidAt(315_000), bytes: 6_000 }]);
        const afterStall = load.said.length;
        // Nor do empty reads, every 5 s for five more minutes: the received total has not grown, so it is no sign of life.
        for (let t = 605_000; t <= 900_000; t += 5_000) { await load.at(t); await load.bytes(0); }
        await load.at(930_000);
        expect(load.said.slice(afterStall).map((s) => s.response.type), 'empty reads say nothing').toEqual([]);
        // Each word that was said carries a received total that grew.
        const totals = receiving(load.said).map((r) => r.bytes);
        expect(totals.every((b, i) => i === 0 || b > totals[i - 1])).toBe(true);
        // The rest arrives, is verified and loads; the bar reaches 100.
        await load.finish();
        expect(load.said[load.said.length - 1].response).toMatchObject({ type: 'loaded' });
        const bars = load.said.filter((s) => s.response.type === 'progress');
        expect(bars[bars.length - 1].response).toMatchObject({ pct: 100 });
    });

    it('a sparse burst inside the throttle is still said, at the 15 s boundary, so the next bytes at 125 s find the load alive', async () => {
        const load = await slowLoad();
        await load.at(14_000);
        await load.bytes(100); // 1 s before the throttle allows a word
        await load.at(125_000);
        // Said once at 15 s: the page's two-minute allowance now runs to 135 s, past the next bytes at 125 s.
        expect(receiving(load.said)).toEqual([{ at: saidAt(15_000), bytes: 100 }]);
        await load.bytes(100);
        expect(receiving(load.said)).toEqual([{ at: saidAt(15_000), bytes: 100 }, { at: saidAt(125_000), bytes: 200 }]);
    });

    it('nothing held back is said after the load has loaded', async () => {
        const loaded = await slowLoad();
        await loaded.at(5_000);
        await loaded.bytes(100); // held for the 15 s boundary
        await loaded.at(6_000);
        await loaded.finish();
        expect(loaded.types().slice(-1)).toEqual(['loaded']);
        const done = loaded.said.length;
        await loaded.at(60_000);
        expect(loaded.said.slice(done), 'after loaded').toEqual([]);
    });

    it('nothing held back is said after the load has failed', async () => {
        const failed = await slowLoad();
        await failed.at(5_000);
        await failed.bytes(100); // held for the 15 s boundary
        await failed.at(6_000);
        failed.source.error(new TypeError('network lost'));
        for (let n = 0; n < 100 && !failed.types().includes('error'); n += 1) await failed.settle();
        expect(failed.types().slice(-1)).toEqual(['error']);
        const ended = failed.said.length;
        await failed.at(60_000);
        expect(failed.said.slice(ended), 'after the error').toEqual([]);
    });
});
