/**
 * #1593 ledger case 3 (run 39180659914): the Focus Points marker-timing oracle sampled the rail every 500 ms and stamped a
 * change with the Node clock AFTER sequential row reads, so a transition at 8.90 s and one at 9.10 s could both be first
 * seen at 9.40 s — the original FAIL (9.40 against a 9.02 deadline) could not distinguish a late marker from a late read.
 *
 * This is the take-bound in-page observer (Browser PM handoff 5a86205c §5, Sam's measurement contract): a MutationObserver
 * armed on the rail BEFORE the take can start. Its stamp is PAGE-SIDE OBSERVATION time — when the callback ran, on the same
 * page clock as the microphone log — never the exact mutation time. Nothing is backdated and no latency is subtracted: a
 * delayed callback can only make a marker look later, never earlier, so a delay can never manufacture a PASS.
 *
 * The in-page functions are self-contained (serialised by `page.evaluate`) and are exercised directly under jsdom.
 */
import type { Page } from '@playwright/test';

/**
 * One status a point's row showed, in delivery order; transient statuses inside one batch are kept. The change happened in
 * the conservative interval (afterMs, observedAtMs]: a MutationObserver delivery takes EVERY record queued since the previous
 * delivery, so a change in this batch happened after that delivery and no later than this callback. No exact time is invented.
 */
export interface MarkerObservation {
    point: number;
    status: string;
    /** The previous delivery (or arm): the change happened AFTER this. */
    afterMs: number;
    /** Page `Date.now()` when this callback (or the freeze drain) ran: OBSERVATION time, the latest the change can have been. */
    observedAtMs: number;
    seq: number;
    /** 1 = the rail present at arm; incremented when an expected re-render replaces it. */
    railGeneration: number;
}

export interface MarkerObserverSnapshot {
    token: string;
    armedAtMs: number;
    /** Every row read `pending` at arm (a take that already marked a point is not this take's evidence). */
    initialAllPending: boolean;
    initialStatuses: (string | null)[];
    observations: MarkerObservation[];
    /** Records refused as stale (changed after their row/rail was removed), out of range, or arriving after the freeze. */
    rejected: { reason: 'detached' | 'out-of-range' | 'after-freeze'; point: number | null }[];
    railGenerations: number;
    /** Microphone acquisitions already logged at arm: only a later acquisition can be this take's. */
    acquisitionsAtArm: number;
    /** The microphone log and its invocation stamps, copied in the SAME token-validated evaluation that froze the window. */
    acquisitionLog: { id: number; outcome: string }[];
    acquisitionMarks: number[];
    frozen: boolean;
    frozenAtMs: number | null;
    /**
     * J3.b (Sam, 22 Nov, option 1): per point, the latest page time at which a heartbeat READ the row still `pending`, taken
     * only before that point's first observed change. The stamp is taken BEFORE the read, so the row was pending at some time
     * at or after it: the change happened after it. Never backdated; null when never sampled.
     */
    pendingSeenAtMs: (number | null)[];
    /** Optional diagnostic only. These are controller arrivals, not accepted store updates or point matches. */
    focusArrivals?: { observedAtMs: number[]; truncated: boolean };
    /** Optional diagnostic only: one entry per decode asked of the speech worker; `ms` stays null without its own reply. */
    decodes?: { startedAtMs: number; ms: number | null }[];
}

interface ObserverState {
    snapshot: MarkerObserverSnapshot;
    observer: MutationObserver | null;
    rail: Element | null;
    last: (string | null)[];
    lastDeliveryAtMs: number;
    heartbeat: ReturnType<typeof setInterval> | null;
    releaseFocusTrace?: () => void;
    releaseDecodeTiming?: () => void;
}

/** In-page: arm the observer on the current rail. Refuses a second live observer and a missing rail. */
export function armMarkerObserverInPage(args: { token: string; count: number; railTestId: string; rowPrefix: string; sampleMs?: number; captureFocusArrivals?: boolean }): { ok: boolean; reason?: string } {
    const w = window as unknown as Record<string, unknown>;
    const existing = w['__rwtMarkerObserver__'] as ObserverState | undefined;
    if (existing && !existing.snapshot.frozen) return { ok: false, reason: existing.snapshot.token === args.token ? 'already-armed' : 'another-observer-active' };
    const rail = document.querySelector(`[data-testid="${args.railTestId}"]`);
    if (!rail) return { ok: false, reason: 'rail-missing' };
    const rowOf = (el: Element): number | null => {
        const id = el.getAttribute('data-testid') ?? '';
        if (!id.startsWith(args.rowPrefix)) return null;
        const n = Number(id.slice(args.rowPrefix.length));
        return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const readStatuses = (container: Element): (string | null)[] => Array.from({ length: args.count }, (_, i) =>
        container.querySelector(`[data-testid="${args.rowPrefix}${i}"]`)?.getAttribute('data-status') ?? null);
    const initial = readStatuses(rail);
    const log = (w['__rwtMicAcquisitionLog__'] as unknown[] | undefined) ?? [];
    const armedAtMs = Date.now();
    const state: ObserverState = {
        snapshot: {
            token: args.token, armedAtMs, initialAllPending: initial.length > 0 && initial.every((s) => s === 'pending' || s === 'unverified'),
            initialStatuses: initial, observations: [], rejected: [], railGenerations: 1, acquisitionsAtArm: log.length,
            acquisitionLog: [], acquisitionMarks: [], frozen: false, frozenAtMs: null,
            pendingSeenAtMs: Array.from({ length: args.count }, () => null),
        },
        observer: null,
        rail,
        last: initial.slice(),
        lastDeliveryAtMs: armedAtMs,
        heartbeat: null,
    };
    const s = state.snapshot;
    const record = (point: number, status: string | null, afterMs: number, at: number, railGeneration: number) => {
        if (status === null || status === state.last[point]) return;
        state.last[point] = status;
        s.observations.push({ point, status, afterMs, observedAtMs: at, seq: s.observations.length, railGeneration });
    };
    // An expected re-render may replace the rail: adopt the connected replacement as a new generation.
    const currentRail = (): Element | null => {
        if (state.rail && state.rail.isConnected) return state.rail;
        const next = document.querySelector(`[data-testid="${args.railTestId}"]`);
        if (next && next !== state.rail) {
            state.rail = next;
            s.railGenerations += 1;
        }
        return state.rail && state.rail.isConnected ? state.rail : null;
    };
    const handle = (records: MutationRecord[], at: number) => {
        const afterMs = state.lastDeliveryAtMs;
        state.lastDeliveryAtMs = at;
        if (s.frozen) {
            for (const r of records) s.rejected.push({ reason: 'after-freeze', point: r.target instanceof Element ? rowOf(r.target) : null });
            return;
        }
        // The value an attribute record set is the next record's oldValue for the same row (or the current attribute for
        // the last), so transients inside one batch survive.
        const perRow = new Map<Element, MutationRecord[]>();
        for (const r of records) {
            if (r.type !== 'attributes' || !(r.target instanceof Element)) continue;
            perRow.set(r.target, [...(perRow.get(r.target) ?? []), r]);
        }
        const railAtStart = state.rail;
        const generationAtStart = s.railGenerations;
        const rail = currentRail();
        // Records in DELIVERY ORDER: a row change recorded before its rail's removal is eligible evidence of that rail's
        // generation (the change happened while it was attached); a change recorded after the removal is stale.
        const removed: Node[] = [];
        let structural = false;
        for (const r of records) {
            if (r.type === 'childList') {
                structural = true;
                r.removedNodes.forEach((n) => removed.push(n));
                continue;
            }
            if (r.type !== 'attributes' || !(r.target instanceof Element)) continue;
            const el = r.target;
            const point = rowOf(el);
            if (point === null) continue;
            if (point >= args.count) { s.rejected.push({ reason: 'out-of-range', point }); continue; }
            if (removed.some((n) => n === el || n.contains(el))) { s.rejected.push({ reason: 'detached', point }); continue; }
            const list = perRow.get(el) ?? [r];
            const k = list.indexOf(r);
            // A detached row's current attribute may carry a write made after its removal, so the value its last
            // pre-removal record set is not established: record 'unknown' (never a PASS) rather than guess.
            const value = k + 1 < list.length ? list[k + 1].oldValue : el.isConnected ? el.getAttribute('data-status') : 'unknown';
            if (railAtStart && railAtStart.contains(el)) record(point, value, afterMs, at, generationAtStart);
            else if (rail && el.isConnected && rail.contains(el)) record(point, value, afterMs, at, s.railGenerations);
            // Detached at delivery, yet NOT preceded by its removal in this batch: the change was recorded while the row was
            // attached, but its rail membership is unproved (the observer sees the whole document, and a same-id row
            // outside the rail can be removed too). Kept as evidence that is ALWAYS 'unknown', never a recovered value:
            // status knowledge is not membership proof, so it can never PASS.
            else if (!el.isConnected) record(point, 'unknown', afterMs, at, generationAtStart);
            else s.rejected.push({ reason: 'detached', point });
        }
        if (structural && rail) readStatuses(rail).forEach((status, i) => record(i, status, afterMs, at, s.railGenerations));
    };
    // J3.b (Sam, 22 Nov, option 1): a page-side heartbeat. Each tick stamps the page clock FIRST, then reads the rail; a row
    // still `pending` proves its change came after that stamp. Only until the point's first observed change, only while not
    // frozen. A stalled page samples nothing, so the lower bound simply stays where it was (an inconclusive interval HOLDs).
    const sample = () => {
        if (s.frozen) return;
        const t0 = Date.now();
        const r = currentRail();
        if (!r) return;
        readStatuses(r).forEach((status, i) => {
            if (status !== 'pending' && status !== 'unverified') return;
            if (s.observations.some((o) => o.point === i && o.status !== 'pending' && o.status !== 'unverified')) return;
            const prev = s.pendingSeenAtMs[i];
            if (prev === null || t0 > prev) s.pendingSeenAtMs[i] = t0;
        });
    };
    // page.evaluate sends this function as source text, so it may name nothing from this module (Codex P2 on #1950): the caller
    // passes MARKER_SAMPLE_MS, and the fallback is the same value written out (a unit test pins the two equal).
    state.heartbeat = setInterval(sample, Number.isFinite(args.sampleMs) && (args.sampleMs as number) > 0 ? args.sampleMs as number : 100);
    const observer = new MutationObserver((records) => handle(records, Date.now()));
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status'], attributeOldValue: true });
    state.observer = observer;
    (state as unknown as { drain: () => void }).drain = () => handle(observer.takeRecords(), Date.now());
    if (args.captureFocusArrivals && !Object.prototype.hasOwnProperty.call(w, '__NATIVE_BROWSER_TRACE__')) {
        const arrivals = { observedAtMs: [] as number[], truncated: false };
        s.focusArrivals = arrivals;
        // Keep no trace entries, transcript text, ids, or other payload fields. Do not replace another recorder.
        const sink: unknown[] = [];
        sink.push = (...entries: unknown[]) => {
            if (s.frozen) return 0;
            for (const item of entries) {
                const e = item as { event?: unknown; detectionLength?: unknown } | null;
                if (e?.event !== 'store_focus_detection' || typeof e.detectionLength !== 'number' || !Number.isFinite(e.detectionLength) || e.detectionLength <= 0) continue;
                if (arrivals.observedAtMs.length >= 32) arrivals.truncated = true;
                else arrivals.observedAtMs.push(Date.now());
            }
            return 0;
        };
        w['__NATIVE_BROWSER_TRACE__'] = sink;
        state.releaseFocusTrace = () => {
            if (w['__NATIVE_BROWSER_TRACE__'] === sink) delete w['__NATIVE_BROWSER_TRACE__'];
            else delete s.focusArrivals;
        };
    }
    // How long each live decode takes: the request and its own reply, matched by the id the app already gives them. Reads only
    // the message type and id; never the audio or the text. The app's call goes through unchanged.
    if (args.captureFocusArrivals && typeof Worker !== 'undefined') {
        const decodes: { startedAtMs: number; ms: number | null }[] = [];
        s.decodes = decodes;
        type Open = Map<number, { from: number; entry: { startedAtMs: number; ms: number | null } }>;
        const waiting = new WeakMap<Worker, Open>();
        const send = Worker.prototype.postMessage;
        const timed = function (this: Worker, ...call: unknown[]): void {
            const message = call[0] as { type?: unknown; id?: unknown } | null;
            if (!s.frozen && message?.type === 'transcribe' && typeof message.id === 'number') {
                let open = waiting.get(this);
                if (!open) {
                    const mine: Open = new Map();
                    waiting.set(this, open = mine);
                    this.addEventListener('message', (event) => {
                        const reply = (event as MessageEvent).data as { type?: unknown; id?: unknown } | null;
                        const asked = !s.frozen && reply?.type === 'result' && typeof reply.id === 'number' ? mine.get(reply.id) : undefined;
                        if (!asked) return;
                        asked.entry.ms = performance.now() - asked.from;
                        mine.delete(reply!.id as number);
                    });
                }
                const entry = { startedAtMs: Date.now(), ms: null };
                decodes.push(entry);
                open.set(message.id, { from: performance.now(), entry });
            }
            return Reflect.apply(send, this, call) as void;
        };
        Worker.prototype.postMessage = timed as typeof send;
        state.releaseDecodeTiming = () => { if (Worker.prototype.postMessage === timed) Worker.prototype.postMessage = send; };
    }
    w['__rwtMarkerObserver__'] = state;
    return { ok: true };
}

/**
 * In-page: validate the token, drain undelivered records, freeze the live window, disconnect, and copy the microphone log
 * and its stamps in this same evaluation. Idempotent; a sealed window (and its acquisition copy) never changes.
 */
export function freezeMarkerObserverInPage(token: string): MarkerObserverSnapshot | null {
    const w = window as unknown as Record<string, unknown>;
    const state = w['__rwtMarkerObserver__'] as (ObserverState & { drain?: () => void }) | undefined;
    if (!state || state.snapshot.token !== token) return null;
    if (!state.snapshot.frozen) {
        state.drain?.();
        if (state.heartbeat !== null) { clearInterval(state.heartbeat); state.heartbeat = null; }
        state.snapshot.frozen = true;
        state.releaseFocusTrace?.();
        state.releaseFocusTrace = undefined;
        state.releaseDecodeTiming?.();
        state.releaseDecodeTiming = undefined;
        state.snapshot.frozenAtMs = Date.now();
        state.observer?.disconnect();
        state.observer = null;
        const log = (w['__rwtMicAcquisitionLog__'] as { id: number; outcome: string }[] | undefined) ?? [];
        state.snapshot.acquisitionLog = log.map((a) => ({ id: a.id, outcome: a.outcome }));
        state.snapshot.acquisitionMarks = ((w['__rwtMicAcquisitions__'] as number[] | undefined) ?? []).slice();
    }
    return JSON.parse(JSON.stringify(state.snapshot)) as MarkerObserverSnapshot;
}

/** In-page: disconnect and remove. Idempotent; returns whether this token's observer was present. */
export function disposeMarkerObserverInPage(token: string): boolean {
    const w = window as unknown as Record<string, unknown>;
    const state = w['__rwtMarkerObserver__'] as ObserverState | undefined;
    if (!state || state.snapshot.token !== token) return false;
    if (state.heartbeat) { clearInterval(state.heartbeat); state.heartbeat = null; }
    state.observer?.disconnect();
    state.observer = null;
    state.snapshot.frozen = true;
    state.releaseFocusTrace?.();
    state.releaseDecodeTiming?.();
    delete w['__rwtMarkerObserver__'];
    return true;
}

export const MARKER_RAIL_TEST_ID = 'focus-points-rail';
/** The heartbeat period (page-side). A slower or stalled page only widens the interval toward HOLD, never toward PASS. */
export const MARKER_SAMPLE_MS = 100;
export const MARKER_ROW_PREFIX = 'focus-point-';

/** Node: arm before anything can start the take. A failure is recorded by the caller as a HOLD, never retried silently. */
export async function armMarkerObserver(page: Page, count: number, captureFocusArrivals = false): Promise<{ token: string; ok: boolean; reason?: string }> {
    const token = `mo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const result = await page.evaluate(armMarkerObserverInPage, { token, count, railTestId: MARKER_RAIL_TEST_ID, rowPrefix: MARKER_ROW_PREFIX, sampleMs: MARKER_SAMPLE_MS, captureFocusArrivals })
        .catch(() => ({ ok: false, reason: 'evaluate-failed' }));
    return { token, ...result };
}

const bounded = <T>(work: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([work.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

/** Node: freeze before Stop. Null when the document was replaced, the token is foreign, or the page did not answer in time. */
export function freezeMarkerObserver(page: Page, token: string, timeoutMs = 5_000): Promise<MarkerObserverSnapshot | null> {
    return bounded(page.evaluate(freezeMarkerObserverInPage, token), timeoutMs, null);
}

/** Node: bounded, idempotent disposal for the journey's finalizer; a closed or hung page cannot stall finalization. */
export function disposeMarkerObserver(page: Page, token: string | null, timeoutMs = 3_000): Promise<boolean> {
    if (!token) return Promise.resolve(false);
    return bounded(page.evaluate(disposeMarkerObserverInPage, token), timeoutMs, false);
}

export type AcquisitionBinding =
    | { ok: true; id: number; invokedAtMs: number }
    | { ok: false; reason: 'missing' | 'ambiguous' | 'denied' | 'unsettled' | 'unstamped' };

/**
 * Bind the take to ONE fresh granted microphone acquisition: logged after the observer armed, exactly one, and granted.
 * Its stamp is the getUserMedia INVOCATION on the page clock — not proven sample onset — and is labelled so by callers.
 */
export function bindTakeAcquisition(log: readonly { id: number; outcome: string }[], marks: readonly number[], acquisitionsAtArm: number): AcquisitionBinding {
    const fresh = log.filter((a) => a.id >= acquisitionsAtArm);
    if (fresh.length === 0) return { ok: false, reason: 'missing' };
    if (fresh.length > 1) return { ok: false, reason: 'ambiguous' };
    const [only] = fresh;
    if (only.outcome === 'pending') return { ok: false, reason: 'unsettled' };
    if (only.outcome !== 'granted') return { ok: false, reason: 'denied' };
    const at = marks[only.id];
    if (typeof at !== 'number' || !Number.isFinite(at)) return { ok: false, reason: 'unstamped' };
    return { ok: true, id: only.id, invokedAtMs: at };
}

/**
 * When the last detail a point needs has been spoken, where that is before its sentence ends; seconds from audio start, by fixture and point index.
 * Measured by giving the shipped meaning model each recording word by word: a point is complete at the word where it first counts,
 * and that word's end comes from offline whisper-base.en word timestamps. Full take: "...spread over too many tools | and keep getting lost",
 * "...for two weeks | before anyone else uses it", "...how much time | goes into asking for status". Every other point ends its window.
 */
const LAST_DETAIL_ENDS_AT: Readonly<Record<string, Readonly<Record<number, number>>>> = {
    focus_points_tts: { 0: 10.46, 2: 5.32, 3: 30.64 }, focus_points_partial_tts: { 0: 12.68 },
};
export const pointCompleteAt = (fixtureKey: string, windows: MarkerTimingInput['windows']): (number | null)[] =>
    windows.map((w, i) => (w === null ? null : LAST_DETAIL_ENDS_AT[fixtureKey]?.[i] ?? w[1]));
/** PO 2026-12-25: a green later than 10 s after its point's end is slow. It is recorded as late; a correct late green still passes. */
export const LIVE_MARKER_MAX_AFTER_SECONDS = 10;
/** PO 2026-12-25: each point is watched for 4 times the original 5 s, so a late mark gets its real time. A point not green by then is not marked live. */
export const LIVE_MARKER_WATCH_SECONDS = 20;

export interface MarkerTimingInput {
    windows: readonly ([number, number] | null)[];
    observations: readonly MarkerObservation[];
    invokedAtMs: number;
    /** When each point's last needed detail has been spoken (`pointCompleteAt`); absent = the end of its window. */
    completeAtSec?: readonly (number | null)[];
    /** Latest possible render start for the cued fixture. For a point clock the endpoints are identical. */
    audioStartLatestMs?: number;
    /** When a looping recording starts again; from then on a green may answer the repeated words. Absent = it plays once. */
    replayFromSec?: number;
    expectsLive: readonly boolean[];
    /** The heartbeat's last observed-pending time per point (snapshot.pendingSeenAtMs); absent = the delivery bound only. */
    pendingSeenAtMs?: readonly (number | null)[];
}

/**
 * "Meaning unverified" (PO 2026-12-23) is no mark, like pending: a take shows it until its first meaning check finishes, and
 * for as long as only keywords could be checked. The in-page observer writes the same rule out, since it can name nothing here.
 */
const isMark = (o: MarkerObservation): boolean => o.status !== 'pending' && o.status !== 'unverified';

/** The LATER of the previous delivery and the last heartbeat that read this row still pending: the change happened after it. */
const changeLowerBoundMs = (change: MarkerObservation, seen: number | null): number =>
    seen !== null && Number.isFinite(seen) ? Math.max(change.afterMs, seen) : change.afterMs;

/**
 * Per-point timing verdict: a spoken point's first non-pending change must land after the last detail it needs was
 * spoken (`completeAtSec`), whatever its order or delay; a never-spoken point must never be marked (a transient counts). PO 2026-12-25: a correct green passes however long the
 * app took and in whatever order the points turned green, because the app may still be working out the words. More than 10 s is
 * `ok-late`, maybe more than 10 s is `ok-near-limit`, and a definite reversal is `ok-reordered`: recorded, never a failure.
 * A green that may come after the recording started again is `ok-after-replay`: correct, but which telling it answers is unknown.
 * The only mark while recording is `covered` (PO 2026-12-25), so any live `partial` is a violation, and so is any mark on a point its fixture makes only in part. Times are page-clock ms after the take's getUserMedia INVOCATION. The change is only
 * known to lie in (afterMs, observedAtMs]: PASS needs the WHOLE interval after that moment, an interval wholly before it is a
 * FAIL, and an interval that crosses it is `uncertain-early` (non-PASS). Verdicts carry exact ms bounds as seconds.
 */
export function classifyMarkerTiming(input: MarkerTimingInput): string[] {
    const latest = input.audioStartLatestMs ?? input.invokedAtMs;
    if (!Number.isFinite(latest) || latest < input.invokedAtMs) return input.expectsLive.map(() => 'uncertain-audio-origin');
    const first = (i: number) => input.observations.find((o) => o.point === i && isMark(o)) ?? null;
    let previous: { loMs: number; hiMs: number } | null = null;
    // Judged in the order the points are SPOKEN, so `ok-reordered` means the app reversed the speaker, not that the speaker did.
    const startOf = (i: number) => input.windows[i]?.[0] ?? Infinity;
    const spoken = input.expectsLive.map((_, i) => i).sort((a, b) => (startOf(a) === startOf(b) ? a - b : startOf(a) - startOf(b)));
    const verdicts: string[] = [];
    for (const i of spoken) verdicts[i] = judge(input.expectsLive[i], i);
    return verdicts;

    function judge(expectsLive: boolean, i: number): string {
        const window = input.windows[i] ?? null;
        const change = first(i);
        const seen = input.pendingSeenAtMs?.[i] ?? null;
        const loMs = change ? changeLowerBoundMs(change, seen) : 0;
        const lo = change ? (loMs - latest) / 1000 : 0;
        const hi = change ? (change.observedAtMs - input.invokedAtMs) / 1000 : 0;
        const bounds = `${lo.toFixed(3)}..${hi.toFixed(3)}`;
        // A pre-removal change whose resulting value is not established is evidence of a write, not of a marker: non-PASS.
        if (window === null) return change ? (change.status === 'unknown' ? `uncertain-unspoken-change@${bounds}` : 'marked-though-never-spoken') : 'ok-unspoken';
        if (!change) return expectsLive ? 'no-live-change' : 'ok-no-change';
        if (change.status === 'unknown') return `uncertain-unknown@${bounds}`;
        if (change.status !== 'covered' || !expectsLive) return 'marked-though-not-fully-made';
        // A pending read at or after the change's own observation contradicts the record: sampling anomaly, never decided.
        if (seen !== null && seen >= change.observedAtMs) return `uncertain-sampling@${bounds}`;
        const complete = input.completeAtSec?.[i] ?? window[1];
        const deadline = window[1] + LIVE_MARKER_MAX_AFTER_SECONDS;
        if (hi < complete) return `early@${bounds}`;
        if (lo < complete) return `uncertain-early@${bounds}`;
        // The observer batches mutations: shared or overlapping observations are compatible with speaking order. Only a definite reversal is named.
        const prior = previous;
        previous = { loMs, hiMs: change.observedAtMs };
        if (input.replayFromSec !== undefined && hi > input.replayFromSec) return `ok-after-replay@${bounds}`;
        // The interval is open below: a prior delivery AT the deadline puts every possible change after it (Codex P2 r4362921631).
        if (lo >= deadline) return `ok-late@${bounds}`;
        if (hi > deadline) return `ok-near-limit@${bounds}`;
        return prior && change.observedAtMs <= prior.loMs && change.observedAtMs < prior.hiMs ? `ok-reordered@${bounds}` : `ok@${bounds}`;
    }
}

/**
 * How long after its end each point turned green, in ms: `point:from-to` (the change lies in that interval), or why there is no time.
 * Evidence only; it never changes a verdict. `not-observed-before-stop`: the take was sealed before the point's 20 s were over.
 */
export function markerReactions(input: MarkerTimingInput, frozenAtMs: number | null): string {
    const latest = input.audioStartLatestMs ?? input.invokedAtMs;
    return input.windows.flatMap((window, i) => {
        if (window === null || !input.expectsLive[i]) return [];
        const endMs = window[1] * 1000;
        const change = input.observations.find((o) => o.point === i && o.status === 'covered');
        const from = change ? Math.round(changeLowerBoundMs(change, input.pendingSeenAtMs?.[i] ?? null) - latest - endMs) : 0;
        const to = change ? Math.round(change.observedAtMs - input.invokedAtMs - endMs) : 0;
        if (change && from <= LIVE_MARKER_WATCH_SECONDS * 1000) return [`${i + 1}:${from}-${to}`];
        const watched = frozenAtMs !== null && frozenAtMs - latest >= endMs + LIVE_MARKER_WATCH_SECONDS * 1000;
        return [`${i + 1}:${watched || change ? 'not-observed-within-20s' : 'not-observed-before-stop'}`];
    }).join(',') || 'none';
}

/** The app's own steps for each green mark (`window.__FOCUS_MARK_TIMING__`): ms after the point's end. `text` is the last
 * change of the text that check read, not the point's own last word; `onpage` is React's commit, not the paint. Numbers and positions only. */
export function markerSteps(marks: unknown, windows: MarkerTimingInput['windows'], originMs: number): string {
    if (!Array.isArray(marks)) return 'unread';
    return marks.slice(0, 8).flatMap((raw: unknown) => {
        const m = (raw ?? {}) as Record<string, unknown>;
        const window = typeof m.point === 'number' ? windows[m.point] : null;
        const at = [m.textAtMs, m.askedAtMs, m.answeredAtMs, m.committedAtMs];
        if (!window || !at.every((t): t is number => typeof t === 'number' && Number.isFinite(t))) return [];
        const [text, asked, answered, onpage] = at.map((t) => Math.round(t - originMs - window[1] * 1000));
        return [`${Number(m.point) + 1}:text ${text} asked ${asked} answered ${answered} onpage ${onpage}`];
    }).join(',') || 'none';
}

/** Row status: any definite violation FAILs; otherwise any uncertainty is a HOLD; PASS only when every point is ok. */
export function markerTimingStatus(verdicts: readonly string[]): 'PASS' | 'FAIL' | 'HOLD' {
    if (verdicts.some((v) => !v.startsWith('ok') && !v.startsWith('uncertain-'))) return 'FAIL';
    if (verdicts.some((v) => v.startsWith('uncertain-'))) return 'HOLD';
    return 'PASS';
}

/**
 * Which points were PROVEN late, and roughly by how much: `point:band` pairs, or `none`. Diagnostic only; it never changes a verdict.
 * The excess is the exact lower bound, measured from the latest possible audio start, minus the point's own limit: the least the
 * marker can have been late. A bound exactly AT the limit is already late (the interval is open below), so it is `under-1s`.
 */
export function lateMarkerBands(input: MarkerTimingInput): string {
    const latest = input.audioStartLatestMs ?? input.invokedAtMs;
    const pairs = classifyMarkerTiming(input).flatMap((verdict, i) => {
        const change = input.observations.find((o) => o.point === i && isMark(o));
        const window = input.windows[i] ?? null;
        if (!verdict.startsWith('ok-late@') || !change || window === null) return [];
        const overMs = changeLowerBoundMs(change, input.pendingSeenAtMs?.[i] ?? null) - latest - (window[1] + LIVE_MARKER_MAX_AFTER_SECONDS) * 1000;
        if (!Number.isFinite(overMs)) return [];
        return [`${i + 1}:${overMs < 1000 ? 'under-1s' : overMs < 3000 ? '1-to-3s' : overMs <= 10_000 ? '3-to-10s' : 'over-10s'}`];
    });
    return pairs.length > 0 ? pairs.join(',') : 'none';
}

/** J3.b overlap marker pass counters from the page (numbers only). */
export interface FocusDetectCounters { runs: number; skipped: number; skippedWouldDelay: number; overruns?: number; skippedAfterOverrun?: number }

/**
 * J3.b: never silent. When a live marker row is not PASS and the engine skipped its extra marker decode to protect the
 * transcript, the receipt says the marker fell back to Stop. Unreadable counters say so; they never imply a clean pass.
 */
export function markerFallbackNote(counters: FocusDetectCounters | null, rowPassed: boolean): string {
    if (!counters || typeof counters.skipped !== 'number' || typeof counters.runs !== 'number') return 'marker pass counters unreadable';
    if (!rowPassed && counters.skipped > 0) return `marker fell back to Stop (${counters.skipped} marker decodes skipped to protect the live transcript)`;
    return 'none';
}

/** Diagnostic only. The trace is not point-specific and does not prove the store or view accepted an individual update. */
export function focusDeliverySignal(snapshot: MarkerObserverSnapshot, originMs: number): Record<string, number | boolean | null> {
    const { focusArrivals, frozenAtMs } = snapshot;
    if (!snapshot.frozen || !focusArrivals || frozenAtMs === null || !Number.isFinite(originMs) ||
        originMs < snapshot.armedAtMs || originMs > frozenAtMs) return {};
    const samples = focusArrivals.observedAtMs.filter((t) => Number.isFinite(t) && t >= originMs && t <= frozenAtMs);
    const point3 = snapshot.observations.find((o) => o.point === 2 && (o.status === 'partial' || o.status === 'covered') &&
        o.observedAtMs >= originMs && o.observedAtMs <= frozenAtMs);
    const last = samples[samples.length - 1];
    return {
        focusControllerArrivalSamples: samples.length,
        focusControllerArrivalFirstMs: samples[0] === undefined ? null : samples[0] - originMs,
        focusControllerArrivalLastMs: last === undefined ? null : last - originMs,
        focusControllerArrivalTruncated: focusArrivals.truncated,
        focusPoint3ObservedMs: point3 ? point3.observedAtMs - originMs : null,
        focusPoint3ControllerArrivalsBeforeObservation: point3 ? samples.filter((t) => t <= point3.observedAtMs).length : null,
    };
}

/**
 * How long this take's live decodes took, as numbers only. Evidence for a late marker; it never changes a verdict. A decode
 * whose own reply never came (failed, or still running when the window closed) is counted, not guessed. A low median does not
 * rule out one slow decode just before the late marker, so the maximum is published beside it.
 */
export function decodeTimingSignal(snapshot: MarkerObserverSnapshot, originMs: number): Record<string, number | null> {
    if (!snapshot.frozen || !snapshot.decodes || !Number.isFinite(originMs)) return {};
    const mine = snapshot.decodes.filter((d) => d.startedAtMs >= originMs);
    const ms = mine.flatMap((d) => (d.ms === null ? [] : [d.ms])).sort((a, b) => a - b);
    const mid = ms.length >> 1;
    return {
        liveDecodesCompleted: ms.length,
        liveDecodeMedianMs: ms.length ? Math.round(ms.length % 2 ? ms[mid] : (ms[mid - 1] + ms[mid]) / 2) : null,
        liveDecodeMaxMs: ms.length ? Math.round(ms[ms.length - 1]) : null,
        liveDecodesUnmatched: mine.length - ms.length,
    };
}
