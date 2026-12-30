/**
 * Focus Points meaning matcher — main-thread engine (default-off; see `config/focusMeaningMatcher.ts`).
 *
 * Lifecycle (status):
 *   absent       — no consent recorded for the shipped pins; nothing will be fetched.
 *   consented    — consent recorded, model not loaded in this page (it may or may not be in the cache).
 *   downloading  — the worker is acquiring/loading; `pct` is verified bytes over the pinned total. `fromCache`
 *                  says nothing has been requested from the network so far. Sign-out clears the consent but not the files, so
 *                  only what the worker finds decides this, never whether a consent was on record.
 *   ready        — the worker has the model in memory; `match()` may use it. `notKept`: the browser had no room to keep its
 *                  files, so the next visit downloads them again.
 *   failed       — the last load failed, or a ready model broke; the user may retry.
 *
 * Who may start what:
 *   - `ensureLoaded()` records consent and may DOWNLOAD. It is called only from the user's explicit opt-in.
 *   - `warmFromCache()` loads a previously consented model from the verified cache and NEVER touches the network
 *     for model files; a cache miss returns the status to `consented`.
 *   - `match()` never loads anything. If the model is not ready it resolves null and the caller keeps the keyword
 *     verdict. The Stop/finalize path therefore cannot start a download.
 *
 * Constructing this class creates no worker and fetches nothing.
 */
import logger from '@/lib/logger';
import { emitMeaningSetup } from '@/services/telemetry/focusMeaningTelemetry';
import type { TalkingPointCoverage, TranscriptSegment } from '@/services/rehearsal/outcomeScorecard';
import { computeMeaningCoverage, mayCrossCut, type LiveCoverage, type NliScores } from './meaningCoverage';
import { MEANING_MODEL_ID, meaningModelResponsePins, meaningModelScope } from './meaningAssetPins';
import {
    keepMeaningReceipt,
    meaningConsentTerms,
    meaningReceiptCovers,
    readMeaningConsent,
} from './meaningModelConsent';
import { MEANING_LOAD_STALL_MS, MEANING_STORAGE_FULL } from './meaningFiles';
import type { MeaningFilesFetch } from './meaningFilesFetch';
import { registerMeaningMatcher } from './meaningReadiness';
import {
    MEANING_NOT_CACHED,
    type MeaningLoadMode,
    type MeaningWorkerRequest,
    type MeaningWorkerResponse,
} from './meaningWorkerProtocol';
import meaningWorkerUrl from './meaning.worker.ts?worker&url';

export type MeaningMatcherStatus =
    | { kind: 'absent' }
    | { kind: 'consented' }
    | { kind: 'downloading'; pct: number; fromCache: boolean }
    | { kind: 'ready'; notKept?: true }
    | { kind: 'failed'; code: string };

/**
 * A load that receives nothing for this long is stopped as failed. Start waits for this model, so a stalled connection must
 * end in a failure the person can retry, never in a wait without end. It counts from the last progress, not from the start,
 * so a slow download that keeps moving is never cut off; the same allowance covers starting the model once the bytes are in.
 */
export { MEANING_LOAD_STALL_MS } from './meaningFiles';

/** The minimal Worker surface used here, so tests can supply a fake. */
export interface MeaningWorkerLike {
    postMessage(message: MeaningWorkerRequest): void;
    terminate(): void;
    onmessage: ((event: MessageEvent<MeaningWorkerResponse>) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export interface MeaningMatcherDeps {
    createWorker?: () => MeaningWorkerLike;
    store?: Store | null;
    origin?: string;
    now?: () => Date;
}

interface Pending {
    resolve: (response: MeaningWorkerResponse) => void;
    reject: (error: Error) => void;
}

const defaultCreateWorker = (): MeaningWorkerLike =>
    new Worker(meaningWorkerUrl, { type: 'module' }) as unknown as MeaningWorkerLike;

const defaultOrigin = (): string => (typeof window === 'undefined' ? 'http://localhost' : window.location.origin);

export class MeaningMatcher {
    private status: MeaningMatcherStatus;
    private readonly listeners = new Set<() => void>();
    private worker: MeaningWorkerLike | null = null;
    private readonly pending = new Map<number, Pending>();
    private nextId = 1;
    private loading: Promise<void> | null = null;
    /** Identifies the load `loading` belongs to, so a load that settles synchronously never leaves a stale promise behind. */
    private loadingToken: object | null = null;
    private readonly deps: Required<Omit<MeaningMatcherDeps, 'store'>> & { store: Store | null | undefined };

    constructor(deps: MeaningMatcherDeps = {}) {
        this.deps = {
            createWorker: deps.createWorker ?? defaultCreateWorker,
            store: deps.store,
            origin: deps.origin ?? defaultOrigin(),
            now: deps.now ?? (() => new Date()),
        };
        this.status = this.hasConsent() ? { kind: 'consented' } : { kind: 'absent' };
    }

    getStatus(): MeaningMatcherStatus { return this.status; }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    isReady(): boolean { return this.status.kind === 'ready'; }

    private setStatus(next: MeaningMatcherStatus): void {
        this.status = next;
        this.listeners.forEach((l) => l());
    }

    private hasConsent(): boolean {
        const receipt = this.deps.store === undefined ? readMeaningConsent() : readMeaningConsent(this.deps.store);
        return meaningReceiptCovers(receipt, meaningConsentTerms());
    }

    /**
     * The user pressed "Enable". Record consent (read back), then download + load with truthful progress.
     * Rejects — and leaves status `failed` — if consent cannot be persisted or the load fails.
     */
    async ensureLoaded(): Promise<void> {
        if (this.status.kind === 'ready') return;
        if (this.loading) return this.loading;
        try {
            keepMeaningReceipt('focus-points', this.deps.now().toISOString(), this.deps.store);
        } catch (err) {
            this.setStatus({ kind: 'failed', code: 'MEANING_CONSENT_NOT_PERSISTED' });
            emitMeaningSetup({ stage: 'failed', source: 'download', failureCode: 'MEANING_CONSENT_NOT_PERSISTED' });
            throw err;
        }
        return this.load('download');
    }

    /** Make a previously consented model ready from the cache only. Never downloads; never throws. */
    async warmFromCache(): Promise<void> {
        if (this.status.kind === 'ready' || this.loading) return;
        if (!this.hasConsent()) return;
        try {
            await this.load('cache-only');
        } catch {
            // Status already reflects the outcome (consented on a cache miss, failed otherwise).
        }
    }

    /**
     * Focus Points was opened while Open Mic was still fetching these files: show that fetch's progress and wait for it, so
     * nothing is requested twice. True once every file is kept, or when there is no room to keep them: this load then downloads them
     * for the visit. False, with status `failed`, when it failed.
     */
    async follow(files: MeaningFilesFetch): Promise<boolean> {
        const show = () => { this.setStatus({ kind: 'downloading', pct: files.pct(), fromCache: files.fromCache() }); };
        show();
        const stop = files.subscribe(show);
        const code = await files.done;
        stop();
        if (code === null || code === MEANING_STORAGE_FULL) return true;
        this.setStatus({ kind: 'failed', code });
        emitMeaningSetup({ stage: 'failed', source: 'download', failureCode: code });
        return false;
    }

    private load(mode: MeaningLoadMode): Promise<void> {
        // After a fetch Focus Points waited for, reading those files back is no second download: its bar stays where it is.
        const followed = this.status.kind === 'downloading' ? this.status : null;
        const show = (pct: number, downloading = false) => {
            this.setStatus({ kind: 'downloading', pct: Math.max(pct, followed?.pct ?? 0), fromCache: !downloading && (followed?.fromCache ?? true) });
        };
        show(0);
        const source = mode === 'cache-only' ? 'cache' : 'download';
        const startedAt = performance.now();
        emitMeaningSetup({ stage: 'started', source });
        // Review of #2010: if creating the worker throws synchronously, this whole body (finally included) runs before
        // `run` exists. The token lets that finally clear the slot, so a later Retry starts a fresh load instead of
        // reusing the rejected promise forever.
        const token = {};
        this.loadingToken = token;
        const run = (async () => {
            let stall: ReturnType<typeof setTimeout> | undefined;
            try {
                const worker = this.ensureWorker();
                const id = this.nextId++;
                const notKept = await new Promise<boolean>((resolve, reject) => {
                    const watch = () => {
                        clearTimeout(stall);
                        stall = setTimeout(() => { this.pending.get(id)?.reject(new Error('MEANING_MODEL_LOAD_STALLED')); }, MEANING_LOAD_STALL_MS);
                    };
                    watch();
                    let receivedBytes = 0;
                    this.pending.set(id, {
                        resolve: (response) => {
                            if (response.type === 'progress') {
                                watch();
                                show(response.pct, response.downloading);
                                return;
                            }
                            // New bytes below the next whole percent: the allowance starts again and the bar stays. Only this load's
                            // own request reaches here (another id, or a replaced worker, is never routed to it), and only a total
                            // that grew counts: a repeated or older count restarts nothing.
                            if (response.type === 'receiving') {
                                if (response.bytes > receivedBytes) { receivedBytes = response.bytes; watch(); }
                                return;
                            }
                            this.pending.delete(id);
                            if (response.type === 'loaded') resolve(response.notKept === true);
                            else if (response.type === 'error') reject(new Error(response.code));
                            else reject(new Error('MEANING_WORKER_PROTOCOL'));
                        },
                        reject: (error) => { this.pending.delete(id); reject(error); },
                    });
                    worker.postMessage({
                        id,
                        type: 'load',
                        mode,
                        modelId: MEANING_MODEL_ID,
                        pins: meaningModelResponsePins(this.deps.origin),
                        scope: meaningModelScope(this.deps.origin),
                    });
                });
                this.setStatus({ kind: 'ready', ...(notKept ? { notKept } : {}) });
                emitMeaningSetup({ stage: 'ready', source, elapsedMs: performance.now() - startedAt });
            } catch (err) {
                const code = err instanceof Error ? err.message : 'MEANING_WORKER_ERROR';
                this.disposeWorker();
                const notCached = mode === 'cache-only' && code === MEANING_NOT_CACHED;
                this.setStatus(notCached ? { kind: 'consented' } : { kind: 'failed', code });
                emitMeaningSetup({
                    stage: notCached ? 'not_cached' : 'failed', source, elapsedMs: performance.now() - startedAt,
                    ...(notCached ? {} : { failureCode: code }),
                });
                logger.warn({ code, mode }, '[MeaningMatcher] model load did not complete');
                throw err;
            } finally {
                clearTimeout(stall);
                if (this.loadingToken === token) { this.loading = null; this.loadingToken = null; }
            }
        })();
        if (this.loadingToken === token) this.loading = run;
        return run;
    }

    private ensureWorker(): MeaningWorkerLike {
        if (this.worker) return this.worker;
        const worker = this.deps.createWorker();
        worker.onmessage = (event) => {
            if (this.worker !== worker) return;
            this.pending.get(event.data.id)?.resolve(event.data);
        };
        worker.onerror = () => {
            if (this.worker === worker) this.lose('MEANING_WORKER_ERROR');
        };
        this.worker = worker;
        return worker;
    }

    /**
     * The model broke: its worker crashed, or it answered a question with an error. Drop it and everything it was asked. If it
     * was ready it no longer is, so Start closes and the page offers Try again. A load under way reports its own failure.
     */
    private lose(code: string): void {
        [...this.pending.values()].forEach((p) => p.reject(new Error(code)));
        this.pending.clear();
        this.disposeWorker();
        if (this.status.kind === 'ready') this.setStatus({ kind: 'failed', code });
    }

    private disposeWorker(): void {
        const worker = this.worker;
        this.worker = null;
        if (worker) {
            try { worker.terminate(); } catch { /* already gone */ }
        }
    }

    /**
     * Worker timeout recovery (pre-enable gate on #1995). A question still unanswered at the deadline means the worker is
     * busy with abandoned work: the next take would queue behind it, or find no worker while the status still says ready.
     * Retire that worker, drop its questions, and reload the model into a fresh worker from the CACHE ONLY (never a new
     * download). Until it is ready again, `match()` returns null and the caller keeps the keyword verdict.
     */
    private recoverAfterTimeout(): void {
        if (this.pending.size === 0) return;
        const error = new Error('MEANING_MATCH_TIMEOUT');
        [...this.pending.values()].forEach((p) => p.reject(error));
        this.pending.clear();
        this.disposeWorker();
        this.setStatus(this.hasConsent() ? { kind: 'consented' } : { kind: 'absent' });
        void this.warmFromCache();
    }

    private ask(premise: string, hypothesis: string): Promise<NliScores> {
        const worker = this.worker;
        if (!worker || this.status.kind !== 'ready') return Promise.reject(new Error('MEANING_MODEL_NOT_READY'));
        const id = this.nextId++;
        return new Promise<NliScores>((resolve, reject) => {
            this.pending.set(id, {
                resolve: (response) => {
                    this.pending.delete(id);
                    if (response.type === 'nli-result') resolve({ entail: response.entail, contradict: response.contradict });
                    else if (response.type === 'error') { reject(new Error(response.code)); this.lose(response.code); }
                    else reject(new Error('MEANING_WORKER_PROTOCOL'));
                },
                reject: (error) => { this.pending.delete(id); reject(error); },
            });
            worker.postMessage({ id, type: 'nli', premise, hypothesis });
        });
    }

    /**
     * Meaning-based coverage for each point, or null when it cannot be produced in time (not ready, timeout,
     * error). Never loads or downloads. On timeout no further questions are sent for this run.
     */
    async match(
        points: string[],
        segments: TranscriptSegment[],
        { timeoutMs }: { timeoutMs: number },
    ): Promise<TalkingPointCoverage[] | null> {
        if (!this.isReady()) return null;
        let cancelled = false;
        const nli = (premise: string, hypothesis: string): Promise<NliScores> => (cancelled
            ? Promise.reject(new Error('MEANING_MATCH_CANCELLED'))
            : this.ask(premise, hypothesis));
        let timer: ReturnType<typeof setTimeout> | undefined;
        let timedOut = false;
        const timeout = new Promise<null>((resolve) => {
            timer = setTimeout(() => { cancelled = true; timedOut = true; resolve(null); }, timeoutMs);
        });
        try {
            const result = await Promise.race([computeMeaningCoverage(points, segments, nli), timeout]);
            if (timedOut) this.recoverAfterTimeout();
            return result;
        } catch (err) {
            logger.warn({ code: err instanceof Error ? err.message : 'unknown' }, '[MeaningMatcher] match failed');
            return null;
        } finally {
            cancelled = true;
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    /**
     * #12: the same check during a recording. It asks one question at a time and stops asking once `cancelled()` is true, so at
     * most one live question can be ahead of the saved check. It has no deadline and never retires the worker: a slow live pass
     * must not cost the take its saved result. `known` keeps answers for the caller's take. Null when it could not finish.
     */
    async matchLive(
        points: string[],
        segments: TranscriptSegment[],
        { known, cancelled }: { known: Map<string, NliScores>; cancelled: () => boolean },
    ): Promise<LiveCoverage[] | null> {
        if (!this.isReady() || cancelled()) return null;
        try {
            return await computeMeaningCoverage(points, segments, this.remembering(known, cancelled), { live: true });
        } catch {
            return null;
        }
    }

    /** Whether one of these points may lie across a cut in the live speech, on the same terms as `matchLive`. False when it could not finish. */
    async mayCrossCut(points: string[], cut: { before: string; after: string },
        { known, cancelled }: { known: Map<string, NliScores>; cancelled: () => boolean }): Promise<boolean> {
        if (!this.isReady() || cancelled()) return false;
        try {
            return await mayCrossCut(points, cut.before, cut.after, this.remembering(known, cancelled));
        } catch {
            return false;
        }
    }

    private remembering(known: Map<string, NliScores>, cancelled: () => boolean) {
        return async (premise: string, hypothesis: string): Promise<NliScores> => {
            if (cancelled()) throw new Error('MEANING_MATCH_CANCELLED');
            const key = `${premise}\u0000${hypothesis}`;
            const answered = known.get(key);
            if (answered) return answered;
            const scores = await this.ask(premise, hypothesis);
            known.set(key, scores);
            return scores;
        };
    }
}

let singleton: MeaningMatcher | null = null;

/** The page's matcher, created on first use (the opt-in control). Creating it starts nothing. */
export function getMeaningMatcher(): MeaningMatcher {
    if (!singleton) {
        singleton = new MeaningMatcher();
        registerMeaningMatcher(singleton);
    }
    return singleton;
}

/** The page's matcher only if something already created it. The Stop path uses this, so it never creates one. */
export function peekMeaningMatcher(): MeaningMatcher | null {
    return singleton;
}

/** Test seam. */
export function resetMeaningMatcherForTests(next: MeaningMatcher | null = null): void {
    singleton = next;
    registerMeaningMatcher(next);
}
