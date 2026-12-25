// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createVerifiedAssetFetch, createVerifiedLibraryLoader, installVerifiedLibraryLoader, LIBRARY_MODEL_CACHE, VERIFIED_MODEL_CACHE } from '../verifiedAssetFetch';

/**
 * #2159: a pinned model file is buffered and verified before the library sees it, so the library cannot report
 * download progress during the transfer. The optional `onBytes` callback reports the transfer's real, increasing
 * byte count while the size and SHA-256 checks still run before anything is returned or cached.
 */
const URL_A = 'https://assets.example/models/pkg/onnx/encoder.onnx';
const SCOPE = ['https://assets.example/models/pkg/'];

const sha = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)))
    .map((n) => n.toString(16).padStart(2, '0')).join('');

function memoryCacheStorage() {
    const puts: string[] = [];
    const entries = new Map<string, Response>();
    const cache = { put: vi.fn(async (url: string, response: Response) => { puts.push(url); entries.set(url, response); }) };
    const storage = {
        match: vi.fn(async (url: string) => entries.get(url)?.clone()),
        open: vi.fn(async () => cache),
    } as unknown as CacheStorage;
    return { storage, puts, cache };
}

/** A response whose body arrives in the given chunks; `failAfter` errors the stream after that many chunks. */
function chunkedResponse(chunks: Uint8Array[], options: { failAfter?: number } = {}) {
    let index = 0;
    return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
            if (options.failAfter !== undefined && index === options.failAfter) {
                controller.error(new Error('network aborted'));
                return;
            }
            if (index < chunks.length) controller.enqueue(chunks[index++]);
            else controller.close();
        },
    }));
}

const bytesOf = (...sizes: number[]) => sizes.map((size, n) => new Uint8Array(size).fill(n + 1));
const joined = (chunks: Uint8Array[]) => {
    const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
    let offset = 0;
    for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
    return out;
};

describe('createVerifiedAssetFetch transfer progress (#2159)', () => {
    it('SLOW HEALTHY TRANSFER: reports each increase in received bytes, then returns and caches the verified body', async () => {
        const chunks = bytesOf(3, 0, 4, 5); // the empty chunk is not progress
        const body = joined(chunks);
        const { storage, puts } = memoryCacheStorage();
        const onBytes = vi.fn();
        const fetchVerified = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(body), bytes: body.byteLength }],
            SCOPE, (async () => chunkedResponse(chunks)) as typeof fetch, storage, onBytes);
        const response = await fetchVerified(URL_A);
        expect(onBytes.mock.calls).toEqual([[URL_A, 3], [URL_A, 7], [URL_A, 12]]);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(body);
        expect(puts).toEqual([URL_A]);
    });

    it('SIZE REJECTION: a body larger than its pin stops at the pinned size, is rejected and is never cached', async () => {
        const chunks = bytesOf(4, 4, 4);
        const pinnedBody = joined(chunks).slice(0, 6);
        const { storage, puts } = memoryCacheStorage();
        const onBytes = vi.fn();
        const fetchVerified = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(pinnedBody), bytes: 6 }],
            SCOPE, (async () => chunkedResponse(chunks)) as typeof fetch, storage, onBytes);
        await expect(fetchVerified(URL_A)).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        expect(Math.max(0, ...onBytes.mock.calls.map(([, loaded]) => loaded as number))).toBeLessThanOrEqual(6);
        expect(puts).toEqual([]);
    });

    it('DIGEST REJECTION: a complete body with the wrong SHA-256 is rejected and never cached, even with progress reported', async () => {
        const chunks = bytesOf(5, 5);
        const { storage, puts } = memoryCacheStorage();
        const onBytes = vi.fn();
        const fetchVerified = createVerifiedAssetFetch([{ url: URL_A, sha256: 'a'.repeat(64), bytes: 10 }],
            SCOPE, (async () => chunkedResponse(chunks)) as typeof fetch, storage, onBytes);
        await expect(fetchVerified(URL_A)).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        expect(onBytes.mock.calls).toEqual([[URL_A, 5], [URL_A, 10]]);
        expect(puts).toEqual([]);
    });

    it('CANCELLATION: a transfer that fails part-way rejects and leaves no partial cache entry', async () => {
        const chunks = bytesOf(5, 5, 5);
        const body = joined(chunks);
        const { storage, puts } = memoryCacheStorage();
        const onBytes = vi.fn();
        const fetchVerified = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(body), bytes: body.byteLength }],
            SCOPE, (async () => chunkedResponse(chunks, { failAfter: 2 })) as typeof fetch, storage, onBytes);
        await expect(fetchVerified(URL_A)).rejects.toThrow('network aborted');
        expect(onBytes.mock.calls).toEqual([[URL_A, 5], [URL_A, 10]]);
        expect(puts).toEqual([]);
        await expect(storage.match(URL_A)).resolves.toBeUndefined();
    });

    it('CONTROL: without a progress callback the body is still verified and cached exactly as before', async () => {
        const chunks = bytesOf(3, 4);
        const body = joined(chunks);
        const { storage, puts } = memoryCacheStorage();
        const fetchVerified = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(body), bytes: body.byteLength }],
            SCOPE, (async () => chunkedResponse(chunks)) as typeof fetch, storage);
        expect(new Uint8Array(await (await fetchVerified(URL_A)).arrayBuffer())).toEqual(body);
        expect(puts).toEqual([URL_A]);
        expect(VERIFIED_MODEL_CACHE).toBe('speaksharp-verified-model-v1');
    });
});

/** Real Cache Storage semantics for the calls used here: named caches, exact URLs, `match` limited by `cacheName`. */
function namedCaches(initial: Record<string, Record<string, Uint8Array>>) {
    const store = new Map(Object.entries(initial).map(([name, files]) => [name, new Map(Object.entries(files))]));
    const open = (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const files = store.get(name)!;
        const read = (url: string) => { const body = files.get(url); return body ? new Response(body.slice() as BodyInit) : undefined; };
        return {
            match: async (url: string) => read(url),
            put: async (url: string, response: Response) => { files.set(url, new Uint8Array(await response.arrayBuffer())); },
            delete: async (url: string) => files.delete(url),
        };
    };
    const storage = {
        has: async (name: string) => store.has(name),
        open: async (name: string) => open(name),
        match: async (url: string, options?: { cacheName?: string }) => {
            for (const name of options?.cacheName ? [options.cacheName] : store.keys()) {
                const hit = store.has(name) ? await open(name).match(url) : undefined;
                if (hit) return hit;
            }
            return undefined;
        },
    } as unknown as CacheStorage;
    return { storage, names: () => Object.fromEntries([...store].map(([name, files]) => [name, [...files.keys()].sort()])) };
}
const URL_B = 'https://assets.example/models/pkg/config.json';
const OTHER = 'https://assets.example/models/other/config.json';
const GOOD = new Uint8Array([1, 2, 3, 4]);
const DAMAGED = { truncated: GOOD.slice(0, 2), 'wrong bytes, same size': new Uint8Array([4, 3, 2, 1]) };

describe('CR-8: a damaged stored file repairs itself on the next try', () => {
    it.each(Object.entries(DAMAGED))('%s: refused and removed once, then only that file is fetched again', async (_name, bad) => {
        const { storage, names } = namedCaches({ [VERIFIED_MODEL_CACHE]: { [URL_A]: bad, [URL_B]: GOOD }, unrelated: { [URL_A]: bad } });
        const network = vi.fn(async () => new Response(GOOD.slice() as BodyInit));
        const pins = [{ url: URL_A, sha256: await sha(GOOD), bytes: 4 }, { url: URL_B, sha256: await sha(GOOD), bytes: 4 }];
        const get = createVerifiedAssetFetch(pins, SCOPE, network as unknown as typeof fetch, storage);
        await expect(get(URL_A)).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        expect(network).not.toHaveBeenCalled();
        expect(names()).toEqual({ [VERIFIED_MODEL_CACHE]: [URL_B], unrelated: [URL_A] });
        expect(new Uint8Array(await (await get(URL_A)).arrayBuffer())).toEqual(GOOD);
        expect(new Uint8Array(await (await get(URL_B)).arrayBuffer())).toEqual(GOOD);
        expect(network).toHaveBeenCalledTimes(1);
        expect(new Uint8Array(await (await get(URL_A)).arrayBuffer())).toEqual(GOOD);
        expect(network).toHaveBeenCalledTimes(1);
    });

    it.each(Object.entries({ ...DAMAGED, oversized: new Uint8Array([1, 2, 3, 4, 5]) }))('%s, with download progress reported: removed once, then fetched again', async (_name, bad) => {
        const { storage, names } = namedCaches({ [VERIFIED_MODEL_CACHE]: { [URL_A]: bad, [URL_B]: GOOD } });
        const network = vi.fn(async () => new Response(GOOD.slice() as BodyInit));
        const pins = [{ url: URL_A, sha256: await sha(GOOD), bytes: 4 }, { url: URL_B, sha256: await sha(GOOD), bytes: 4 }];
        const get = createVerifiedAssetFetch(pins, SCOPE, network as unknown as typeof fetch, storage, vi.fn());
        await expect(get(URL_A)).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        expect(network).not.toHaveBeenCalled();
        expect(names()).toEqual({ [VERIFIED_MODEL_CACHE]: [URL_B] });
        expect(new Uint8Array(await (await get(URL_A)).arrayBuffer())).toEqual(GOOD);
        expect(network).toHaveBeenCalledTimes(1);
    });

    it('a stored file that cannot be read or checked is refused and kept: it is not proven damaged', async () => {
        const { storage, names } = namedCaches({ [VERIFIED_MODEL_CACHE]: { [URL_A]: GOOD } });
        const get = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(GOOD), bytes: 4 }], SCOPE, vi.fn() as unknown as typeof fetch, storage, vi.fn());
        const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('digest unavailable'));
        await expect(get(URL_A)).rejects.toThrow('digest unavailable');
        digest.mockRestore();
        const match = storage.match.bind(storage);
        (storage as { match: unknown }).match = async () => chunkedResponse([GOOD.slice(0, 2)], { failAfter: 1 });
        await expect(get(URL_A)).rejects.toThrow('network aborted');
        (storage as { match: unknown }).match = match;
        expect(names()).toEqual({ [VERIFIED_MODEL_CACHE]: [URL_A] });
        expect(new Uint8Array(await (await get(URL_A)).arrayBuffer())).toEqual(GOOD);
    });

    it('a server that keeps sending the wrong file is refused every time and never stored', async () => {
        const { storage, names } = namedCaches({ [VERIFIED_MODEL_CACHE]: { [URL_A]: DAMAGED.truncated } });
        const network = vi.fn(async () => new Response(DAMAGED.truncated.slice() as BodyInit));
        const get = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(GOOD), bytes: 4 }], SCOPE, network as unknown as typeof fetch, storage);
        for (let n = 0; n < 3; n += 1) await expect(get(URL_A)).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        expect(names()).toEqual({ [VERIFIED_MODEL_CACHE]: [] });
        expect(network).toHaveBeenCalledTimes(2);
    });

    it('storage that refuses the removal still ends in the same integrity failure', async () => {
        const { storage } = namedCaches({ [VERIFIED_MODEL_CACHE]: { [URL_A]: DAMAGED.truncated } });
        (storage as { open: unknown }).open = async () => { throw new Error('SecurityError'); };
        const get = createVerifiedAssetFetch([{ url: URL_A, sha256: await sha(GOOD), bytes: 4 }], SCOPE, vi.fn() as unknown as typeof fetch, storage);
        await expect(get(URL_A)).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
    });
});

describe('CR-1: the library receives checked bytes only', () => {
    const pins = async () => [{ url: URL_A, sha256: await sha(GOOD), bytes: 4 }, { url: URL_B, sha256: await sha(GOOD), bytes: 4 }];
    const served = () => vi.fn(async () => new Response(GOOD.slice() as BodyInit));
    const loader = async (storage: CacheStorage | undefined, network = served()) =>
        createVerifiedLibraryLoader(await pins(), SCOPE, network as unknown as typeof fetch, undefined, storage);
    const body = async (response: Response | undefined) => new Uint8Array(await response!.arrayBuffer());
    // The library reads with a stream reader, which reports the refusal itself.
    const read = async (response: Response | undefined) => { const reader = response!.body!.getReader(); while (!(await reader.read()).done); };

    it.each(Object.entries(DAMAGED))('%s: refused and removed, and every other file, model and cache is left alone', async (_name, bad) => {
        const { storage, names } = namedCaches({ [LIBRARY_MODEL_CACHE]: { [URL_A]: bad, [URL_B]: GOOD, [OTHER]: bad }, [VERIFIED_MODEL_CACHE]: { [URL_A]: bad } });
        const { cache } = await loader(storage);
        await expect(read(await cache.match(URL_A))).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        expect(names()).toEqual({ [LIBRARY_MODEL_CACHE]: [OTHER, URL_B].sort(), [VERIFIED_MODEL_CACHE]: [URL_A] });
        expect(await body(await cache.match(URL_B))).toEqual(GOOD);
        expect(await cache.match(URL_A)).toBeUndefined();
    });

    it.each([500, 503, 403, 429])('an HTTP %i for a pinned file is refused, never read as the file', async (status) => {
        const { storage, names } = namedCaches({});
        const answer = new Response('{"error":"temporarily unavailable"}', { status, headers: { 'content-type': 'application/json' } });
        const { fetch, refusal } = await loader(storage, vi.fn(async () => answer));
        await expect(read(await fetch(URL_A))).rejects.toThrow('MODEL_RESPONSE_FAILED');
        expect(String(refusal())).toContain('MODEL_RESPONSE_FAILED');
        expect(Object.values(names()).flat()).toEqual([]);
    });

    it('an HTTP 404 is still handed over, because the library reads it as "no such file"', async () => {
        const { storage } = namedCaches({});
        const { fetch, refusal } = await loader(storage, vi.fn(async () => new Response('missing', { status: 404 })));
        expect((await fetch(URL_A)).status).toBe(404);
        expect(refusal()).toBeNull();
    });

    it('a stored file with no pin is never handed over, and nothing without a pin is stored', async () => {
        const { storage, names } = namedCaches({ [LIBRARY_MODEL_CACHE]: { [OTHER]: GOOD } });
        const { cache } = await loader(storage);
        expect(await cache.match(OTHER)).toBeUndefined();
        await cache.put('https://assets.example/models/pkg/extra.json', new Response('x'));
        await cache.put(URL_A, new Response(GOOD.slice() as BodyInit));
        expect(names()).toEqual({ [LIBRARY_MODEL_CACHE]: [OTHER, URL_A].sort() });
    });

    it('a wrong download cannot be skipped by the library, and an unknown file is simply not there', async () => {
        const { fetch } = await loader(undefined, vi.fn(async () => new Response(DAMAGED.truncated.slice() as BodyInit)));
        await expect(read(await fetch(URL_A))).rejects.toThrow('MODEL_RESPONSE_INTEGRITY_FAILED');
        await expect(fetch('https://assets.example/models/pkg/extra.json')).rejects.toThrow('UNPINNED_MODEL_RESPONSE');
    });

    it('two page loads that overlap leave the original fetch behind, whichever ends first', async () => {
        const network = served();
        vi.stubGlobal('fetch', network);
        const first = installVerifiedLibraryLoader(await pins(), SCOPE), second = installVerifiedLibraryLoader(await pins(), SCOPE);
        first.release();
        expect(await body(await globalThis.fetch(URL_A))).toEqual(GOOD);
        second.release();
        // The released first guard may stay installed, but it no longer decides anything.
        expect((await globalThis.fetch('https://assets.example/models/pkg/extra.json')).ok).toBe(true);
        vi.unstubAllGlobals();
    });
});
