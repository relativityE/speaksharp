// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createVerifiedAssetFetch, VERIFIED_MODEL_CACHE } from '../verifiedAssetFetch';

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
