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
            put: async (url: string, response: Response) => { cache.set(url, new Uint8Array(await response.arrayBuffer())); },
            delete: async (url: string) => cache.delete(url),
        };
    },
};
let fetched: string[];
let failing: string | null;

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
