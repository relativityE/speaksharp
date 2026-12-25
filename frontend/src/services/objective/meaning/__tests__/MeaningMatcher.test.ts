import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeaningMatcher, peekMeaningMatcher, getMeaningMatcher, resetMeaningMatcherForTests } from '../MeaningMatcher';
import { MEANING_CONSENT_STORAGE_KEY, meaningConsentTerms, recordMeaningConsent } from '../meaningModelConsent';
import { MEANING_NOT_CACHED } from '../meaningWorkerProtocol';
import { createFakeMeaningWorker, memoryStore, type FakeMeaningWorker } from './fakeMeaningWorker';

const flush = () => new Promise((r) => setTimeout(r, 0));

async function readyMatcher(): Promise<{ matcher: MeaningMatcher; worker: FakeMeaningWorker }> {
    const worker = createFakeMeaningWorker();
    const matcher = new MeaningMatcher({ createWorker: () => worker, store: memoryStore(), origin: 'https://app.test' });
    const loading = matcher.ensureLoaded();
    worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1 });
    await loading;
    return { matcher, worker };
}

describe('MeaningMatcher', () => {
    afterEach(() => { resetMeaningMatcherForTests(null); vi.useRealTimers(); });

    it('constructing it creates no worker; the Stop path peeks and never creates one', () => {
        const createWorker = vi.fn();
        const m = new MeaningMatcher({ createWorker, store: memoryStore() });
        expect(createWorker).not.toHaveBeenCalled();
        expect(m.getStatus()).toEqual({ kind: 'absent' });
        expect(peekMeaningMatcher()).toBeNull();
        const created = getMeaningMatcher();
        expect(peekMeaningMatcher()).toBe(created);
    });

    it('match() when not ready resolves null without creating a worker', async () => {
        const createWorker = vi.fn();
        const m = new MeaningMatcher({ createWorker, store: memoryStore() });
        expect(await m.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 1 }], { timeoutMs: 3000 })).toBeNull();
        expect(createWorker).not.toHaveBeenCalled();
    });

    it('ensureLoaded records consent, asks the worker to DOWNLOAD the pinned files, and reports progress then ready', async () => {
        const worker = createFakeMeaningWorker();
        const store = memoryStore();
        const m = new MeaningMatcher({ createWorker: () => worker, store, origin: 'https://app.test' });
        const loading = m.ensureLoaded();
        expect(store.data.has(MEANING_CONSENT_STORAGE_KEY)).toBe(true);
        const load = worker.last('load');
        expect(load).toMatchObject({ mode: 'download', modelId: 'nli-deberta-v3-xsmall', scope: 'https://app.test/models/nli-deberta-v3-xsmall/' });
        expect(load.pins.length).toBeGreaterThan(0);
        worker.emit({ id: load.id, type: 'progress', pct: 37, downloading: true });
        expect(m.getStatus()).toEqual({ kind: 'downloading', pct: 37, fromCache: false });
        worker.emit({ id: load.id, type: 'loaded', loadTimeMs: 5 });
        await loading;
        expect(m.isReady()).toBe(true);
    });

    it('RED: ready with files the browser had no room to keep says so; kept files do not', async () => {
        const { matcher } = await readyMatcher();
        expect(matcher.getStatus()).toEqual({ kind: 'ready' });
        const worker = createFakeMeaningWorker();
        const m = new MeaningMatcher({ createWorker: () => worker, store: memoryStore(), origin: 'https://app.test' });
        const loading = m.ensureLoaded();
        worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1, notKept: true });
        await loading;
        expect(m.getStatus()).toEqual({ kind: 'ready', notKept: true });
        expect(m.isReady()).toBe(true);
    });

    it('RED: an Open Mic fetch that stopped for lack of room is no failure: Focus Points goes on to download for the visit', async () => {
        const m = new MeaningMatcher({ createWorker: createFakeMeaningWorker, store: memoryStore(), origin: 'https://app.test' });
        const files = (code: string | null) => ({ pct: () => 0, fromCache: () => true, subscribe: () => () => {}, done: Promise.resolve(code) });
        expect(await m.follow(files('MEANING_MODEL_STORAGE_FULL'))).toBe(true);
        expect(m.getStatus().kind).toBe('downloading');
        expect(await m.follow(files('MEANING_MODEL_LOAD_STALLED')), 'control').toBe(false);
        expect(m.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_MODEL_LOAD_STALLED' });
    });

    it('RED (PO 2026-12-24, Start waits for this model): a load that stops moving fails after the allowance, and Retry starts afresh', async () => {
        vi.useFakeTimers();
        const workers: FakeMeaningWorker[] = [];
        const m = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test' });
        const loading = m.ensureLoaded().catch((error: Error) => error.message);
        // Slow but moving: twelve minutes in all, never two without progress.
        for (let pct = 1; pct <= 7; pct += 1) {
            await vi.advanceTimersByTimeAsync(110_000);
            workers[0].emit({ id: workers[0].last('load').id, type: 'progress', pct, downloading: true });
        }
        expect(m.getStatus()).toEqual({ kind: 'downloading', pct: 7, fromCache: false });
        await vi.advanceTimersByTimeAsync(121_000);
        expect(m.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_MODEL_LOAD_STALLED' });
        expect(await loading).toBe('MEANING_MODEL_LOAD_STALLED');
        expect(workers[0].terminate).toHaveBeenCalled();
        const again = m.ensureLoaded();
        expect(workers).toHaveLength(2);
        workers[1].emit({ id: workers[1].last('load').id, type: 'loaded', loadTimeMs: 1 });
        await again;
        await vi.advanceTimersByTimeAsync(300_000);
        expect(m.isReady(), 'a finished load is no longer watched').toBe(true);
    });

    it('Codex #2306: a download slower than a whole percent per two minutes stays loading while bytes arrive; with no bytes it still stalls', async () => {
        vi.useFakeTimers();
        const workers: FakeMeaningWorker[] = [];
        const m = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test' });
        const loading = m.ensureLoaded().catch((error: Error) => error.message);
        const id = workers[0].last('load').id;
        workers[0].emit({ id, type: 'progress', pct: 1, downloading: true });
        // Ten minutes at 1%: no new percent at all, only the worker's word every minute that bytes are still arriving.
        for (let minute = 1; minute <= 10; minute += 1) {
            await vi.advanceTimersByTimeAsync(60_000);
            workers[0].emit({ id, type: 'receiving', bytes: 1_000_000 + minute * 1_000 });
        }
        expect(m.getStatus(), 'still loading, and the bar has not moved').toEqual({ kind: 'downloading', pct: 1, fromCache: false });
        expect(workers[0].terminate).not.toHaveBeenCalled();
        // Then nothing arrives: the same allowance ends it as stalled.
        await vi.advanceTimersByTimeAsync(119_000);
        expect(m.getStatus().kind).toBe('downloading');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(m.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_MODEL_LOAD_STALLED' });
        expect(await loading).toBe('MEANING_MODEL_LOAD_STALLED');
    });

    it('Codex #2306: one word that bytes arrived, then silence, still ends the load as stalled two minutes after that word', async () => {
        vi.useFakeTimers();
        const workers: FakeMeaningWorker[] = [];
        const m = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test' });
        const loading = m.ensureLoaded().catch((error: Error) => error.message);
        const id = workers[0].last('load').id;
        workers[0].emit({ id, type: 'progress', pct: 1, downloading: true });
        // The worker's flush of bytes that landed at up to 15 s: the last word there will be.
        await vi.advanceTimersByTimeAsync(15_000);
        workers[0].emit({ id, type: 'receiving', bytes: 100 });
        await vi.advanceTimersByTimeAsync(119_000);
        expect(m.getStatus().kind, 'at 134 s').toBe('downloading');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(m.getStatus(), 'at 135 s').toEqual({ kind: 'failed', code: 'MEANING_MODEL_LOAD_STALLED' });
        expect(await loading).toBe('MEANING_MODEL_LOAD_STALLED');
    });

    it('Codex #2306: a repeated or older byte count is no sign of life, so the load still stalls on time', async () => {
        vi.useFakeTimers();
        const workers: FakeMeaningWorker[] = [];
        const m = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test' });
        const loading = m.ensureLoaded().catch((error: Error) => error.message);
        const id = workers[0].last('load').id;
        workers[0].emit({ id, type: 'progress', pct: 1, downloading: true });
        await vi.advanceTimersByTimeAsync(60_000);
        workers[0].emit({ id, type: 'receiving', bytes: 5_000 }); // the last real growth: the allowance runs from here
        await vi.advanceTimersByTimeAsync(30_000);
        workers[0].emit({ id, type: 'receiving', bytes: 5_000 });
        await vi.advanceTimersByTimeAsync(30_000);
        workers[0].emit({ id, type: 'receiving', bytes: 4_000 });
        await vi.advanceTimersByTimeAsync(30_000);
        workers[0].emit({ id, type: 'receiving', bytes: 5_000 });
        await vi.advanceTimersByTimeAsync(29_000);
        expect(m.getStatus().kind).toBe('downloading');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(m.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_MODEL_LOAD_STALLED' });
        expect(await loading).toBe('MEANING_MODEL_LOAD_STALLED');
    });

    it('Codex #2306: activity from an earlier load or a replaced worker never restarts the current load’s allowance', async () => {
        vi.useFakeTimers();
        const workers: FakeMeaningWorker[] = [];
        const m = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test' });
        const first = m.ensureLoaded().catch((error: Error) => error.message);
        const oldId = workers[0].last('load').id;
        await vi.advanceTimersByTimeAsync(121_000);
        expect(await first).toBe('MEANING_MODEL_LOAD_STALLED');
        const again = m.ensureLoaded().catch((error: Error) => error.message);
        expect(workers).toHaveLength(2);
        const id = workers[1].last('load').id;
        expect(id).not.toBe(oldId);
        workers[1].emit({ id, type: 'progress', pct: 1, downloading: true });
        // Every 30 s, for five minutes: the replaced worker, and the earlier request's id on the new worker, report growing bytes.
        const kinds: string[] = [];
        for (let n = 1; n <= 10; n += 1) {
            await vi.advanceTimersByTimeAsync(30_000);
            workers[0].emit({ id, type: 'receiving', bytes: n * 1_000 });
            workers[1].emit({ id: oldId, type: 'receiving', bytes: n * 1_000 });
            kinds.push(m.getStatus().kind);
        }
        expect(kinds.slice(0, 3), 'still within the allowance').toEqual(['downloading', 'downloading', 'downloading']);
        expect(kinds[3], 'none of it counts: the allowance ran out at 120 s').toBe('failed');
        expect(await again).toBe('MEANING_MODEL_LOAD_STALLED');
    });

    it('review of #2010: a worker constructor that throws once does not strand the load — Retry creates a fresh worker and loads', async () => {
        const workers: FakeMeaningWorker[] = [];
        let calls = 0;
        const m = new MeaningMatcher({
            createWorker: () => { calls += 1; if (calls === 1) throw new Error('worker blocked'); const w = createFakeMeaningWorker(); workers.push(w); return w; },
            store: memoryStore(), origin: 'https://app.test',
        });
        await expect(m.ensureLoaded()).rejects.toThrow('worker blocked');
        expect(m.getStatus().kind).toBe('failed');
        const retry = m.ensureLoaded();
        expect(calls).toBe(2);
        expect(workers).toHaveLength(1);
        workers[0].emit({ id: workers[0].last('load').id, type: 'loaded', loadTimeMs: 1 });
        await retry;
        expect(m.isReady()).toBe(true);
    });

    it('warmFromCache uses cache-only and returns to consented on a cache miss (never downloads)', async () => {
        const worker = createFakeMeaningWorker();
        const store = memoryStore();
        recordMeaningConsent(meaningConsentTerms(), 'earlier', store);
        const m = new MeaningMatcher({ createWorker: () => worker, store });
        expect(m.getStatus()).toEqual({ kind: 'consented' });
        const warming = m.warmFromCache();
        expect(worker.sent.filter((x) => x.type === 'load').map((x) => (x as { mode: string }).mode)).toEqual(['cache-only']);
        worker.emit({ id: worker.last('load').id, type: 'error', code: MEANING_NOT_CACHED });
        await warming;
        expect(m.getStatus()).toEqual({ kind: 'consented' });
        expect(worker.sent.some((x) => x.type === 'load' && x.mode === 'download')).toBe(false);
    });

    it('warmFromCache without consent does nothing', async () => {
        const createWorker = vi.fn();
        const m = new MeaningMatcher({ createWorker, store: memoryStore() });
        await m.warmFromCache();
        expect(createWorker).not.toHaveBeenCalled();
    });

    it('a failed load is reported as failed and can be retried', async () => {
        const workers: FakeMeaningWorker[] = [];
        const m = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore() });
        const first = m.ensureLoaded();
        workers[0].emit({ id: workers[0].last('load').id, type: 'error', code: 'MEANING_MODEL_INTEGRITY_FAILED' });
        await expect(first).rejects.toThrow('MEANING_MODEL_INTEGRITY_FAILED');
        expect(m.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_MODEL_INTEGRITY_FAILED' });
        expect(workers[0].terminate).toHaveBeenCalled();
        const retry = m.ensureLoaded();
        workers[1].emit({ id: workers[1].last('load').id, type: 'loaded', loadTimeMs: 1 });
        await retry;
        expect(m.isReady()).toBe(true);
    });

    it('consent that cannot be persisted fails the opt-in and starts no download', async () => {
        const createWorker = vi.fn();
        const m = new MeaningMatcher({ createWorker, store: { getItem: () => null, setItem: () => undefined } });
        await expect(m.ensureLoaded()).rejects.toThrow(/MEANING_CONSENT_NOT_PERSISTED/);
        expect(createWorker).not.toHaveBeenCalled();
        expect(m.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_CONSENT_NOT_PERSISTED' });
    });

    it('match() answers through the worker and returns attributed coverage', async () => {
        const { matcher, worker } = await readyMatcher();
        const result = matcher.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 4 }], { timeoutMs: 3000 });
        // Answer every NLI question the rules ask, in order.
        for (let i = 0; i < 20; i++) {
            await flush();
            const pending = worker.sent.filter((m) => m.type === 'nli').slice(i, i + 1)[0];
            if (!pending) break;
            worker.emit({ id: pending.id, type: 'nli-result', entail: 0.9, contradict: 0.01 });
        }
        expect(await result).toEqual([{
            point: 'Launch in June', status: 'covered', matchRatio: 1, evidence: { quote: 'We launch in June.', timestampSec: 4 },
        }]);
    });

    it('match() resolves null on timeout and asks no further questions', async () => {
        const { matcher, worker } = await readyMatcher();
        vi.useFakeTimers();
        const result = matcher.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 4 }, { text: 'Thanks.', startSec: 9 }], { timeoutMs: 3000 });
        await vi.advanceTimersByTimeAsync(3001);
        expect(await result).toBeNull();
        const asked = worker.sent.filter((m) => m.type === 'nli').length;
        // Answer the in-flight question late: the cancelled run must not send another.
        const inflight = worker.sent.filter((m) => m.type === 'nli').pop();
        if (inflight) worker.emit({ id: inflight.id, type: 'nli-result', entail: 0.1, contradict: 0.1 });
        await vi.advanceTimersByTimeAsync(10);
        expect(worker.sent.filter((m) => m.type === 'nli').length).toBe(asked);
    });

    it('worker timeout recovery: a question still unanswered at the deadline retires that worker and reloads from cache only', async () => {
        const workers: FakeMeaningWorker[] = [];
        const matcher = new MeaningMatcher({ createWorker: () => { const w = createFakeMeaningWorker(); workers.push(w); return w; }, store: memoryStore(), origin: 'https://app.test' });
        const loading = matcher.ensureLoaded();
        workers[0].emit({ id: workers[0].last('load').id, type: 'loaded', loadTimeMs: 1 });
        await loading;
        vi.useFakeTimers();
        const first = matcher.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 4 }], { timeoutMs: 3000 });
        await vi.advanceTimersByTimeAsync(3001);
        expect(await first).toBeNull();
        // The busy worker is retired, not left "ready" behind a queue of abandoned questions.
        expect(workers[0].terminate).toHaveBeenCalled();
        expect(matcher.isReady()).toBe(false);
        // A fresh worker reloads from the cache only (never a new download), and the next take uses it.
        expect(workers).toHaveLength(2);
        expect(workers[1].last('load').mode).toBe('cache-only');
        workers[1].emit({ id: workers[1].last('load').id, type: 'loaded', loadTimeMs: 1 });
        await vi.advanceTimersByTimeAsync(1);
        expect(matcher.isReady()).toBe(true);
        const second = matcher.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 4 }], { timeoutMs: 3000 });
        for (let i = 0; i < 20; i++) {
            await vi.advanceTimersByTimeAsync(0);
            const pending = workers[1].sent.filter((m) => m.type === 'nli').slice(i, i + 1)[0];
            if (!pending) break;
            workers[1].emit({ id: pending.id, type: 'nli-result', entail: 0.9, contradict: 0.01 });
        }
        expect((await second)?.[0].status).toBe('covered');
        // A late answer from the retired worker changes nothing.
        expect(() => workers[0].emit({ id: 1, type: 'nli-result', entail: 0.9, contradict: 0.01 })).not.toThrow();
    });

    it('CONTROL: a run that finishes in time keeps its worker', async () => {
        const { matcher, worker } = await readyMatcher();
        const result = matcher.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 4 }], { timeoutMs: 3000 });
        for (let i = 0; i < 20; i++) {
            await flush();
            const pending = worker.sent.filter((m) => m.type === 'nli').slice(i, i + 1)[0];
            if (!pending) break;
            worker.emit({ id: pending.id, type: 'nli-result', entail: 0.9, contradict: 0.01 });
        }
        await result;
        expect(worker.terminate).not.toHaveBeenCalled();
        expect(matcher.isReady()).toBe(true);
    });

    it('RED: match() resolves null when the worker reports an error, and a model that cannot answer is no longer ready', async () => {
        const { matcher, worker } = await readyMatcher();
        const result = matcher.match(['Launch in June'], [{ text: 'We launch in June.', startSec: 4 }], { timeoutMs: 3000 });
        await flush();
        worker.emit({ id: worker.last('nli').id, type: 'error', code: 'MEANING_WORKER_ERROR' });
        expect(await result).toBeNull();
        expect(matcher.getStatus()).toEqual({ kind: 'failed', code: 'MEANING_WORKER_ERROR' });
        expect(worker.terminate).toHaveBeenCalledTimes(1);
    });
});
