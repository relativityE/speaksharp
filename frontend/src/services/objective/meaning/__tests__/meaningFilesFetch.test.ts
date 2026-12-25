/** The background fetch's own edges. What it does for the person is in `SessionPage.meaningFilesInOpenMic.component.test.tsx`. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filesPercent, MEANING_LOAD_STALL_MS } from '../meaningFiles';
import { fetchMeaningFiles, meaningFilesUnderWay, resetMeaningFilesForTests } from '../meaningFilesFetch';
import { MEANING_MODEL_FILES, MEANING_MODEL_TOTAL_BYTES } from '../meaningAssetPins';
import { MEANING_CONSENT_STORAGE_KEY, readMeaningConsent } from '../meaningModelConsent';
import { registerMeaningMatcher } from '../meaningReadiness';
import type { MeaningMatcherStatus } from '../MeaningMatcher';

const [first] = MEANING_MODEL_FILES;
let requests: { url: string; signal: AbortSignal | null | undefined }[];
let answer: () => Promise<Response>;
const put = vi.fn();

beforeEach(() => {
    resetMeaningFilesForTests();
    localStorage.clear();
    put.mockReset();
    requests = [];
    vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, put, delete: async () => true }) });
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => { requests.push({ url, signal: init?.signal }); return answer(); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); registerMeaningMatcher(null); resetMeaningFilesForTests(); });

describe('the background fetch of the meaning files', () => {
    it('a connection that goes silent ends as a failure and is cancelled, so Focus Points is never left waiting on it', async () => {
        vi.useFakeTimers();
        answer = () => new Promise(() => {});
        fetchMeaningFiles();
        const { done } = meaningFilesUnderWay()!;
        await vi.advanceTimersByTimeAsync(MEANING_LOAD_STALL_MS - 1_000);
        expect(meaningFilesUnderWay()).not.toBeNull();
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(done).resolves.toBe('MEANING_MODEL_LOAD_STALLED');
        expect(requests).toHaveLength(1);
        expect(requests[0].signal?.aborted).toBe(true);
        expect(meaningFilesUnderWay()).toBeNull();
    });

    // Sam's review: an attempt given up while the cache was still answering went on to later files and started the clock again.
    it.each(['open', 'match'] as const)('RED: the cache’s %s answers only after the attempt was given up: no request, no write, no new clock', async (slow) => {
        vi.useFakeTimers();
        let late: () => void = () => {};
        const pending = new Promise<void>((resolve) => { late = resolve; });
        const match = vi.fn(async () => { if (slow === 'match') await pending; return undefined; });
        const cache = { match, put, delete: async () => true };
        vi.stubGlobal('caches', { open: async () => { if (slow === 'open') await pending; return cache; } });
        answer = async () => new Response(new Uint8Array(first.bytes));
        fetchMeaningFiles();
        const { done, pct } = meaningFilesUnderWay()!;
        await vi.advanceTimersByTimeAsync(MEANING_LOAD_STALL_MS);
        await expect(done).resolves.toBe('MEANING_MODEL_LOAD_STALLED');
        const asked = match.mock.calls.length;
        late();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(match).toHaveBeenCalledTimes(asked);
        expect(requests).toHaveLength(0);
        expect(put).not.toHaveBeenCalled();
        expect(pct()).toBe(0);
        expect(vi.getTimerCount(), 'no clock left running').toBe(0);
    });

    it('RED: the same when the file was already there: the late answer moves on to nothing', async () => {
        vi.useFakeTimers();
        let late: () => void = () => {};
        const pending = new Promise<void>((resolve) => { late = resolve; });
        const match = vi.fn(async () => { await pending; return new Response(new Uint8Array(1)); });
        vi.stubGlobal('caches', { open: async () => ({ match, put, delete: async () => true }) });
        fetchMeaningFiles();
        const { done, pct } = meaningFilesUnderWay()!;
        await vi.advanceTimersByTimeAsync(MEANING_LOAD_STALL_MS);
        await done;
        late();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(match).toHaveBeenCalledTimes(1);
        expect(pct()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
        ['goes silent', 1, 'MEANING_MODEL_LOAD_STALLED'],
        ['carries too many bytes', first.bytes + 1, 'MEANING_MODEL_INTEGRITY_FAILED'],
    ])('RED: a stream that %s is cancelled, so nothing goes on arriving', async (_, bytes, code) => {
        vi.useFakeTimers();
        const cancelled = vi.fn();
        answer = async () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array(bytes)); }, cancel: cancelled }));
        fetchMeaningFiles();
        const { done } = meaningFilesUnderWay()!;
        await vi.advanceTimersByTimeAsync(MEANING_LOAD_STALL_MS);
        await expect(done).resolves.toBe(code);
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(put).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('RED: no room for the files: nothing is downloaded ahead, since it could not be kept', async () => {
        vi.stubGlobal('navigator', { ...navigator, storage: { estimate: async () => ({ quota: 1_000, usage: 999 }) } });
        answer = async () => new Response(new Uint8Array(first.bytes));
        fetchMeaningFiles();
        await expect(meaningFilesUnderWay()!.done).resolves.toBe('MEANING_MODEL_STORAGE_FULL');
        expect(requests).toHaveLength(0);
        expect(put).not.toHaveBeenCalled();
    });

    it.each([
        ['there is room', async () => ({ quota: 10_000_000_000, usage: 0 })],
        ['the browser cannot say', async () => { throw new TypeError('not allowed'); }],
    ])('control: %s: the files are fetched', async (_, estimate) => {
        vi.stubGlobal('navigator', { ...navigator, storage: { estimate } });
        answer = async () => new Response(null, { status: 503 });
        fetchMeaningFiles();
        await expect(meaningFilesUnderWay()!.done).resolves.toBe('MEANING_MODEL_DOWNLOAD_FAILED');
        expect(requests).toHaveLength(1);
    });

    it('bytes still arriving never read 100%: only files that are verified and kept do', () => {
        expect(filesPercent(0, MEANING_MODEL_TOTAL_BYTES, MEANING_MODEL_TOTAL_BYTES)).toBe(99);
        expect(filesPercent(MEANING_MODEL_TOTAL_BYTES, 0, MEANING_MODEL_TOTAL_BYTES)).toBe(100);
    });

    it('RED: the receipt says the app prepared the files itself, keeps its first date on later page loads, and touches no other choice', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00Z') });
        vi.stubGlobal('caches', { open: async () => ({ match: async () => new Response(new Uint8Array(1)), put, delete: async () => true }) });
        for (const day of ['2026-12-24T10:00:00Z', '2026-12-25T10:00:00Z']) {
            vi.setSystemTime(new Date(day));
            resetMeaningFilesForTests();
            fetchMeaningFiles();
            await expect(meaningFilesUnderWay()!.done).resolves.toBeNull();
            expect(readMeaningConsent()).toMatchObject({ grantedAt: '2026-12-24T10:00:00.000Z', origin: 'open-mic-background' });
        }
        expect(Object.keys(localStorage)).toEqual([MEANING_CONSENT_STORAGE_KEY]);
        expect(requests).toHaveLength(0);
    });

    // Sam's review: a hit used to count as verified, so a corrupt last file showed 100% before anything had checked it.
    it('RED: files that are only found, not checked, claim no progress and no download', async () => {
        vi.stubGlobal('caches', { open: async () => ({ match: async () => new Response(new Uint8Array(1)), put, delete: async () => true }) });
        fetchMeaningFiles();
        const files = meaningFilesUnderWay()!;
        const told = vi.fn();
        files.subscribe(told);
        await expect(files.done).resolves.toBeNull();
        expect(files.pct()).toBe(0);
        expect(files.fromCache()).toBe(true);
        expect(told).not.toHaveBeenCalled();
        expect(requests).toHaveLength(0);
    });

    it('bytes that are not the pinned ones are never kept', async () => {
        answer = async () => new Response(new Uint8Array(first.bytes).fill(9));
        fetchMeaningFiles();
        await expect(meaningFilesUnderWay()!.done).resolves.toBe('MEANING_MODEL_INTEGRITY_FAILED');
        expect(put).not.toHaveBeenCalled();
    });

    it.each([
        ['no cache', () => { vi.stubGlobal('caches', undefined); }, 'MEANING_MODEL_CACHE_UNAVAILABLE'],
        ['no writable storage', () => { vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); }); }, 'MEANING_CONSENT_NOT_PERSISTED'],
    ])('with %s nothing is requested, because nothing could be kept for later', async (_, given, code) => {
        given();
        fetchMeaningFiles();
        await expect(meaningFilesUnderWay()!.done).resolves.toBe(code);
        expect(requests).toHaveLength(0);
    });

    it.each<MeaningMatcherStatus>([{ kind: 'downloading', pct: 3, fromCache: false }, { kind: 'ready' }, { kind: 'failed', code: 'X' }])(
        'leaves the files to Focus Points once its own load is $kind', (status) => {
            registerMeaningMatcher({ getStatus: () => status, subscribe: () => () => {} });
            fetchMeaningFiles();
            expect(meaningFilesUnderWay()).toBeNull();
            expect(requests).toHaveLength(0);
        });
});

describe('N2: the page never loads code for the background fetch while a take may be live', () => {
    it('the hook that starts it has the fetch already, so no code file can fail to load and reload the page', () => {
        const hook = readFileSync(resolve(__dirname, '../../../../hooks/useFocusMeaningSetup.ts'), 'utf8');
        expect(hook).toMatch(/^import \{ fetchMeaningFiles \} from '@\/services\/objective\/meaning\/meaningFilesFetch';$/m);
        expect(hook).not.toMatch(/\bimport\(\s*['"][^'"]*meaningFilesFetch/);
    });
});
