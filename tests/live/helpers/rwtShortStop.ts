/**
 * J1.c (Sam, 21 Nov): a short Stop saves nothing. One Start, then Stop well inside the product's minimum take
 * (MIN_SESSION_DURATION_SECONDS, 5 s), on J1.a's account after J1.a's takes. The browser step that drives it is
 * `shortStopEvidence` in the shared runner (rwtJourney.ts); this file holds its in-page probe, its save tap, its row reader
 * and its row. The verdict is NOT re-implemented here: every observation is handed, as is, to the nightly oracle
 * `shortStopVerdict` (tools/cloud-test/nightly/oracles/payment-wall.cjs). An observation this step could not make is
 * passed as null, so the oracle holds it as "not observed" and never guesses it.
 *
 * Content-free: the row carries counts, booleans and one duration. Session ids stay in memory for the oracle only.
 *
 * Nightly audit Dec 23 (J1.c, finding #8): the oracle also judges what this step already observes — coaching requests, live
 * microphone tracks after Stop, `session_saved` events sent after the Start (from the journey's own analytics tap, no new wait),
 * and the page's persisted session id read at rest before Start and after the page settles (two same-page attribute reads).
 */
import { createRequire } from 'node:module';
import type { BrowserContext, Page, Request } from '@playwright/test';
import { isMicStartReadiness } from './coachingGenerationTap';
import { MIC_CONTROL_BY_STATUS } from '../../helpers/micControls';
import { SAVE_WRITE_URL, START_CONTROL } from './rwtHarnessParity';

/** The leg and the new row of the design this step proves (journey-plan.cjs NEW_ROWS). */
export const J1C_LEG = 'J1.c';
export const J1C_ROW = 'short-stop-no-save';
/**
 * The longest Start-click-to-Stop-click interval that still counts as a short Stop. The product judges the take from its own
 * start time, which is set only after the Start click, so this interval is an upper bound on the product's elapsed time; 4 s
 * leaves a full second inside the 5 s minimum for the Stop handler to run.
 *
 * PO 2026-12-26: a range, not one exact cutoff. Under it from the Start click is a clear short Stop. Over it, only because the app
 * was slow to start, still counts while the RECORDING itself is proven under it, and is recorded as `slow-start`. The product sets its
 * clock when it enters RECORDING or later, so the time since the page was last seen NOT recording can only overstate the take
 * (Sam 2026-12-26: the Stop button appearing is too late a mark). A missing or out-of-order mark proves nothing and is never short.
 */
export const SHORT_STOP_MAX_MS = 4_000;
/** The app states a Start passes through before RECORDING (SpeechRuntimeController RuntimeState). Any other, or an unread one, says nothing. */
export const NOT_YET_RECORDING: readonly string[] = Object.freeze(['IDLE', 'READY', 'INITIATING', 'ENGINE_INITIALIZING', 'DOWNLOAD_REQUIRED']);
/** How long the page has after Stop to stop recording, answer its save requests and tell the user. */
export const SHORT_STOP_SETTLE_MS = 30_000;
/** One bounded read of the account's session rows. */
export const SESSION_ROWS_READ_MS = 10_000;
const COACHING_URL = /\/functions\/v1\/get-ai-suggestions(?:\?|$)/;
const RECORDER_STOP_SELECTOR = '[data-testid="recorder-stop"]';
const RECORDER_BAR_SELECTOR = '[data-testid="recorder-bar"]';

export type SessionRow = { id: string; status: string | null };
/** One read of `html[data-session-persisted-id]`: `{ id }` (id null when the attribute is absent), or null when it could not be read. */
export type PersistedIdRead = { id: string | null } | null;
export type Verdict = 'PASS' | 'FAIL' | 'HOLD';
interface RowSink { row: (step: string, verdict: Verdict, detail: string, evidence?: Record<string, string | number | boolean | null>) => void }

/** What the short-Stop step saw. null = not observed (the oracle holds it). */
export interface ShortStopObservation {
    /** A Start press of this step reached the page (seen by the page's own click recorder). */
    startPressed: boolean | null;
    settled: boolean;
    rowsBefore: SessionRow[] | null;
    rowsAfter: SessionRow[] | null;
    acceptedCompletingSaves: number | null;
    acceptedFailedMarks: number | null;
    /** Accepted saves whose status could not be read: they may have completed the take, so the oracle counts them as completing. */
    acceptedUnreadableSaves: number | null;
    pendingSaves: number | null;
    stopPressedWhileRecording: boolean | null;
    startToStopMs: number | null;
    /** On the same page clock: Start click to the first sight of RECORDING, and the longest the take can have recorded before Stop. */
    startToRecordingMs?: number | null;
    recordedAtMostMs?: number | null;
    /** Where the Stop fell in the range: a clear short Stop, one after a slow start, too long a recording, or one whose length is not proven. */
    stopRange?: 'clear' | 'slow-start' | 'too-late' | 'unproven' | null;
    /** Stop was pressed on the recording recorder, but past the whole range: not a short Stop, and it says why. */
    stopTooLate?: boolean | null;
    savedConfirmationShown: boolean | null;
    notSavedShown: boolean | null;
    unsettledDiscardShown: boolean | null;
    coachingRequests: number | null;
    liveTracksAfterStop: number | null;
    /** `session_saved` events the page sent after this step's Start (a false success receipt for a discarded take). */
    sessionSavedSent: number | null;
    /** The page's persisted session id at rest before Start, and after the page settled. */
    persistedIdBefore: PersistedIdRead;
    persistedIdAfter: PersistedIdRead;
    /** Why the step ended early, in closed words; never a Playwright message (it can carry ids). */
    reason: string | null;
    /**
     * Review, 25 Dec: the page was still finalizing the take when the settle bound ended (its runtime not yet in a terminal
     * state), so a missing discard message is not yet a failure. null when not observed.
     */
    finalizing?: boolean | null;
    /** Review, 25 Dec: the last runtime state read that is one of the app's own ten words (no ids), so a HOLD says which. */
    runtimeState?: RuntimeStateWord | null;
}

export function emptyShortStopObservation(): ShortStopObservation {
    return {
        startPressed: null, settled: false, rowsBefore: null, rowsAfter: null, acceptedCompletingSaves: null, acceptedFailedMarks: null, acceptedUnreadableSaves: null,
        pendingSaves: null, stopPressedWhileRecording: null, startToStopMs: null, savedConfirmationShown: null, notSavedShown: null,
        unsettledDiscardShown: null, coachingRequests: null, liveTracksAfterStop: null, sessionSavedSent: null, persistedIdBefore: null,
        persistedIdAfter: null, reason: null, finalizing: null, runtimeState: null,
    };
}

/** The product's two too-short messages (useSessionLifecycle.ts), as the status bar renders them (leading emoji removed). */
export const SETTLED_DISCARD_TEXT = /Session too short \(\d+s\)\. Minimum \d+s required\./;
export const UNSETTLED_DISCARD_TEXT = /Session too short \(\d+s\)\. It wasn't saved, but we couldn't finish clearing it\./;

/** What the in-page probe recorded. Times are the page's own clock (performance.now), so both clicks share one clock. */
export interface ShortStopProbeState {
    startAt: number | null;
    /** After Start: the last moment the page was seen not yet RECORDING, and the first moment it was seen RECORDING (`data-runtime-state`). */
    notRecordingAt: number | null;
    recordingAt: number | null;
    /** The recorder's own timer at the Stop click, in whole seconds; null when it was not shown as m:ss. */
    timerSeconds: number | null;
    stopAt: number | null;
    stopWhileRecording: boolean | null;
    saved: boolean;
    settledMessage: boolean;
    unsettledMessage: boolean;
}

/**
 * Arm the probe in the CURRENT document, before Start. A capture-phase click listener runs before the product's own handlers,
 * so the Stop click's recording state is read at the click itself. After Stop, every DOM change re-reads the status bar, so a
 * message that is shown and then replaced is still seen.
 */
export async function armShortStopProbe(page: Page): Promise<void> {
    await page.evaluate(({ start, stop, bar, timer, notYet, settled, unsettled }) => {
        const settledRe = new RegExp(settled);
        const unsettledRe = new RegExp(unsettled);
        const state = { startAt: null as number | null, notRecordingAt: null as number | null, recordingAt: null as number | null,
            timerSeconds: null as number | null, stopAt: null as number | null, stopWhileRecording: null as boolean | null,
            saved: false, settledMessage: false, unsettledMessage: false };
        (window as unknown as { __rwtShortStop?: typeof state }).__rwtShortStop = state;
        const runtime = () => document.documentElement.getAttribute('data-runtime-state') ?? '';
        const inRecording = () => runtime() === 'RECORDING';
        const mark = () => {
            if (state.startAt === null || state.recordingAt !== null || state.stopAt !== null) return;
            if (inRecording()) state.recordingAt = performance.now(); else if (notYet.includes(runtime())) state.notRecordingAt = performance.now();
        };
        // Every frame until RECORDING is seen, so the last "not yet recording" is at most about a frame old.
        const everyFrame = () => { mark(); if (state.recordingAt === null && state.stopAt === null) requestAnimationFrame(everyFrame); };
        const scan = () => {
            mark();
            if (state.stopAt === null) return;
            const header = document.querySelector('[data-testid="live-session-header"]');
            if (header?.getAttribute('data-session-saved') === 'true') state.saved = true;
            const text = document.querySelector('[data-testid="status-message-text"]')?.textContent ?? '';
            if (settledRe.test(text)) state.settledMessage = true;
            if (unsettledRe.test(text)) state.unsettledMessage = true;
        };
        document.addEventListener('click', (e) => {
            const t = e.target as Element | null;
            if (!t || typeof t.closest !== 'function') return;
            if (state.startAt === null && t.closest(start)) {
                state.startAt = performance.now();
                mark();
                requestAnimationFrame(everyFrame);
            }
            const stopControl = t.closest(stop);
            if (stopControl && state.stopAt === null) {
                state.stopAt = performance.now();
                state.stopWhileRecording = !(stopControl as HTMLButtonElement).disabled && document.querySelector(bar) !== null && inRecording();
                const shown = /^(\d+):([0-5]\d)$/.exec(document.querySelector(timer)?.textContent?.trim() ?? '');
                state.timerSeconds = shown ? Number(shown[1]) * 60 + Number(shown[2]) : null;
                scan();
            }
        }, true);
        new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    }, { start: START_CONTROL, stop: RECORDER_STOP_SELECTOR, bar: RECORDER_BAR_SELECTOR, timer: '[data-testid="recorder-timer"]', notYet: [...NOT_YET_RECORDING], settled: SETTLED_DISCARD_TEXT.source, unsettled: UNSETTLED_DISCARD_TEXT.source });
}

export async function readShortStopProbe(page: Page): Promise<ShortStopProbeState | null> {
    const s = await page.evaluate(() => (window as unknown as { __rwtShortStop?: unknown }).__rwtShortStop ?? null).catch(() => null);
    return isProbeState(s) ? { ...s } : null;
}

function isProbeState(s: unknown): s is ShortStopProbeState {
    const o = s as Record<string, unknown> | null;
    const time = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));
    return !!o && typeof o === 'object' && time(o.startAt) && time(o.notRecordingAt) && time(o.recordingAt) && time(o.stopAt) && time(o.timerSeconds) && (o.stopWhileRecording === null || typeof o.stopWhileRecording === 'boolean')
        && typeof o.saved === 'boolean' && typeof o.settledMessage === 'boolean' && typeof o.unsettledMessage === 'boolean';
}

/**
 * Pure: the Stop facts from the probe. A short Stop needs both clicks on one clock, the Stop pressed while the recorder was
 * recording, and the interval inside the range at SHORT_STOP_MAX_MS. An unreadable probe is unknown (null), never true.
 */
export function stopFacts(probe: ShortStopProbeState | null): Pick<ShortStopObservation, 'startPressed' | 'stopPressedWhileRecording' | 'startToStopMs'
    | 'startToRecordingMs' | 'recordedAtMostMs' | 'stopRange' | 'stopTooLate'> {
    const untimed = { startToStopMs: null, startToRecordingMs: null, recordedAtMostMs: null, stopRange: null, stopTooLate: null };
    if (!probe) return { startPressed: null, stopPressedWhileRecording: null, ...untimed };
    const startPressed = probe.startAt !== null;
    if (probe.startAt === null || probe.stopAt === null) return { startPressed, stopPressedWhileRecording: false, ...untimed };
    const startToStopMs = Math.round(probe.stopAt - probe.startAt);
    const { startAt, notRecordingAt, recordingAt, stopAt, timerSeconds } = probe;
    // Both marks, in the order they must have happened; anything else proves nothing about how long the take recorded.
    const ordered = notRecordingAt !== null && recordingAt !== null && startAt <= notRecordingAt && notRecordingAt <= recordingAt && recordingAt <= stopAt;
    const recordedAtMostMs = ordered ? Math.ceil(stopAt - notRecordingAt) : null;
    const onRecorder = probe.stopWhileRecording === true && startAt <= stopAt;
    const shortTake = recordedAtMostMs !== null && recordedAtMostMs < SHORT_STOP_MAX_MS && timerSeconds !== null && Number.isInteger(timerSeconds) && timerSeconds >= 0 && timerSeconds * 1_000 <= recordedAtMostMs;
    const stopRange = !onRecorder ? null : startToStopMs < SHORT_STOP_MAX_MS ? 'clear' as const : shortTake ? 'slow-start' as const
        : recordedAtMostMs !== null && recordedAtMostMs >= SHORT_STOP_MAX_MS ? 'too-late' as const : 'unproven' as const;
    return { startPressed, startToStopMs, stopPressedWhileRecording: stopRange === 'clear' || stopRange === 'slow-start',
        startToRecordingMs: ordered ? Math.round(recordingAt - startAt) : null, recordedAtMostMs, stopRange, stopTooLate: stopRange === 'too-late' };
}

/**
 * Wait until the take is recording and its Stop can be pressed: the recorder shown, Stop usable, Start gone and the app's own
 * state RECORDING, checked inside the page on every frame. Nightly 52052101790: the shared
 * start check's polling and page snapshot, which no person makes, ran between recording and Stop, and the Stop came 4.5 s after Start. Never recording in time throws.
 */
export async function awaitStopUsable(page: Page, timeoutMs = 15_000): Promise<void> {
    await page.waitForFunction(({ stop, bar, start }) => {
        const button = document.querySelector<HTMLButtonElement>(stop);
        const recorder = document.querySelector(bar);
        return button !== null && !button.disabled && recorder !== null && recorder.getClientRects().length > 0
            && document.querySelector(start) === null && document.documentElement.getAttribute('data-runtime-state') === 'RECORDING';
    }, { stop: RECORDER_STOP_SELECTOR, bar: RECORDER_BAR_SELECTOR, start: `[data-testid="${MIC_CONTROL_BY_STATUS.ready}"]` }, { polling: 'raf', timeout: timeoutMs });
}

/** Pure: what the page told the user, from the probe (null when unreadable). */
export function shownFacts(probe: ShortStopProbeState | null): Pick<ShortStopObservation, 'savedConfirmationShown' | 'notSavedShown' | 'unsettledDiscardShown'> {
    if (!probe) return { savedConfirmationShown: null, notSavedShown: null, unsettledDiscardShown: null };
    return { savedConfirmationShown: probe.saved, notSavedShown: probe.settledMessage, unsettledDiscardShown: probe.unsettledMessage };
}

/**
 * The runtime states (SpeechRuntimeController.ts RuntimeState, the page's `data-runtime-state`) in which a stopped take has been
 * decided. RECORDING, STOPPING and the start-up states are still finalizing; an unread state is never terminal.
 */
export const TERMINAL_RUNTIME_STATES: ReadonlySet<string> = new Set(['READY', 'IDLE', 'TERMINATED', 'FAILED', 'FAILED_VISIBLE', 'DOWNLOAD_REQUIRED']);
/** The app's other four runtime states: the take is still being started or stopped. Any other string is not a state read. */
export const FINALIZING_RUNTIME_STATES: ReadonlySet<string> = new Set(['RECORDING', 'STOPPING', 'INITIATING', 'ENGINE_INITIALIZING']);
export type RuntimeStateWord = 'READY' | 'IDLE' | 'TERMINATED' | 'FAILED' | 'FAILED_VISIBLE' | 'DOWNLOAD_REQUIRED' | 'RECORDING' | 'STOPPING' | 'INITIATING' | 'ENGINE_INITIALIZING';
/** One of the ten words, else null (an unknown or unrecognized string is unread, never a finalizing state). */
export const runtimeStateWord = (state: unknown): RuntimeStateWord | null =>
    typeof state === 'string' && (TERMINAL_RUNTIME_STATES.has(state) || FINALIZING_RUNTIME_STATES.has(state)) ? state as RuntimeStateWord : null;

/**
 * Wait, bounded, for the page to settle after Stop: the recorder gone, no save request pending, the runtime in a terminal state,
 * and the page has said what happened (saved, not saved, or not cleared). A terminal page that says nothing by the bound, with
 * the recorder gone and nothing pending, has settled without telling the user: settled, and the oracle judges what it did not
 * say. Review, 25 Dec: a page whose runtime is still finalizing at the bound is NOT settled; it reports `finalizing`, an unproven
 * prerequisite, never a settled discard. The bound is not extended. An unreadable probe, or a runtime state never read, is never
 * settled, and an unread state is not reported as finalizing.
 */
export async function awaitShortStopSettled(io: {
    readProbe: () => Promise<ShortStopProbeState | null>;
    recorderGone: () => Promise<boolean>;
    pendingSaves: () => number;
    /** The page's `data-runtime-state` (null when unread). */
    runtimeState: () => Promise<string | null>;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}, boundMs = SHORT_STOP_SETTLE_MS, pollMs = 250): Promise<{ probe: ShortStopProbeState | null; settled: boolean; finalizing: boolean; runtimeState: RuntimeStateWord | null }> {
    const now = io.now ?? Date.now;
    const sleep = io.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const deadline = now() + boundMs;
    let last: RuntimeStateWord | null = null;
    for (;;) {
        const probe = await io.readProbe();
        const gone = await io.recorderGone().catch(() => false);
        const quiet = io.pendingSaves() === 0;
        // Review, 25 Dec: only the app's own ten words are a state read; anything else is unread, never proven finalizing.
        const state = runtimeStateWord(await io.runtimeState().catch(() => null));
        if (state) last = state;
        const terminal = state !== null && TERMINAL_RUNTIME_STATES.has(state);
        const told = !!probe && (probe.saved || probe.settledMessage || probe.unsettledMessage);
        if ((gone && quiet && terminal && told) || now() >= deadline) {
            // Finalizing only on a state read now and not terminal: an unread state is not known to be anything (page-not-settled).
            return { probe, settled: probe !== null && gone && quiet && terminal, finalizing: probe !== null && state !== null && !terminal, runtimeState: last };
        }
        await sleep(pollMs);
    }
}

/**
 * The product's one take-saving write (`complete_session_v2`) during the step, by its `p_status`: accepted (a 2xx answer) and
 * still pending. A failed request, a redirect or an error answer is not accepted; a request with no finish is pending.
 * Also counts coaching requests (J1.c's design sends none).
 */
export class ShortStopSaveTap {
    private readonly saves = new Map<Request, { status: string | null; accepted: boolean; finished: boolean }>();
    coachingRequests = 0;
    private context: BrowserContext | null = null;
    private readonly onRequest = (r: Request) => {
        if (r.method() !== 'POST') return;
        // The app's own recording-start check (coaching consent on) asks for no coaching; only that exact request is left out.
        if (COACHING_URL.test(r.url()) && !isMicStartReadiness(r)) this.coachingRequests += 1;
        if (!SAVE_WRITE_URL.test(r.url())) return;
        let status: unknown = null;
        try { status = (r.postDataJSON() as { p_status?: unknown } | null)?.p_status; } catch { status = null; }
        this.saves.set(r, { status: typeof status === 'string' ? status : null, accepted: false, finished: false });
    };
    private readonly onFinished = (r: Request) => {
        const s = this.saves.get(r);
        if (!s) return;
        void r.response().then((res) => {
            if (res && res.status() >= 200 && res.status() < 300) s.accepted = true;
            s.finished = true;
        }, () => { s.finished = true; });
    };
    private readonly onFailed = (r: Request) => { const s = this.saves.get(r); if (s) s.finished = true; };

    attach(context: BrowserContext): void {
        this.context = context;
        context.on('request', this.onRequest);
        context.on('requestfinished', this.onFinished);
        context.on('requestfailed', this.onFailed);
    }

    detach(): void {
        if (!this.context) return;
        this.context.off('request', this.onRequest);
        this.context.off('requestfinished', this.onFinished);
        this.context.off('requestfailed', this.onFailed);
        this.context = null;
    }

    get pending(): number { return [...this.saves.values()].filter((s) => !s.finished).length; }
    get acceptedCompletingSaves(): number { return [...this.saves.values()].filter((s) => s.accepted && s.status === 'completed').length; }
    get acceptedFailedMarks(): number { return [...this.saves.values()].filter((s) => s.accepted && s.status === 'failed').length; }
    /** An accepted save whose status could not be read: it might have completed the take, so it counts as completing. */
    get acceptedUnreadable(): number { return [...this.saves.values()].filter((s) => s.accepted && s.status !== 'completed' && s.status !== 'failed').length; }
}

/** The page's persisted session id, one bounded same-page read. Absent is `{ id: null }`; an unreadable page is null (not observed). */
export async function readPersistedId(page: Pick<Page, 'evaluate'>): Promise<PersistedIdRead> {
    try {
        const id: unknown = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
        // harness author W1-1: two returns, so `id` is narrowed to string by typeof in both tsconfigs (tsconfig.e2e.json is not strict, and
        // `id === null` alone does not narrow `unknown` there). Same results as before.
        if (id === null) return { id: null };
        return typeof id === 'string' && id.length > 0 ? { id } : null;
    } catch {
        return null;
    }
}

/** What this step needs of the journey's analytics tap (rwtJourney.ts `AnalyticsTap`), structurally: this file imports nothing from the runner. */
export interface SentEventsView {
    readonly events: ReadonlyArray<{ event: string; at: number; capturedAt?: number }>;
    readonly blindAt: readonly number[];
    readonly undecodable: number;
}
/** Where the step's telemetry window opens: just before its Start, with the tap's undecodable count at that moment. */
export type SentFrom = { at: number; undecodable: number };
export const sentFrom = (tap: SentEventsView, at: number): SentFrom => ({ at, undecodable: tap.undecodable });
/**
 * Pure: `session_saved` events the page captured after the step's Start. Unknown (null) when a body sent in the window could have
 * carried one unseen — a beacon whose body the browser hides, or an analytics body that did not decode — never a guessed zero.
 */
export function sessionSavedSince(tap: SentEventsView, from: SentFrom | null): number | null {
    if (!from || !Number.isFinite(from.at) || !Number.isInteger(from.undecodable)) return null;
    if (tap.blindAt.some((t) => t >= from.at) || tap.undecodable > from.undecodable) return null;
    return tap.events.filter((e) => e.event === 'session_saved' && (e.capturedAt ?? e.at) >= from.at).length;
}

type RowsAdmin = { from: (t: 'sessions') => { select: (c: string) => { eq: (k: string, v: string) => PromiseLike<{ data: unknown; error: unknown }> } } };

/**
 * A bounded reader of the account's session rows (id and status only), for the oracle's before/after comparison. Owner-bound by
 * the account's own id. Any error, timeout or malformed answer is null (not observed), never an empty list.
 */
export function sessionRowsReader(admin: RowsAdmin | null, userId: string, timeoutMs = SESSION_ROWS_READ_MS): () => Promise<SessionRow[] | null> {
    return async () => {
        if (!admin || !userId) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const read = Promise.resolve(admin.from('sessions').select('id,status').eq('user_id', userId));
            const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
            const answer = await Promise.race([read, timeout]);
            if (!answer || answer.error || !Array.isArray(answer.data)) return null;
            const rows = answer.data as unknown[];
            const ok = rows.every((r) => {
                const o = r as Record<string, unknown> | null;
                return !!o && typeof o.id === 'string' && o.id.length > 0 && (o.status === null || typeof o.status === 'string');
            });
            return ok ? (rows as Array<{ id: string; status: string | null }>).map(({ id, status }) => ({ id, status })) : null;
        } catch {
            return null;
        } finally {
            if (timer) clearTimeout(timer);
        }
    };
}

type Oracle = (r: Record<string, unknown>) => { outcome: Verdict; detail: string; codes?: readonly string[] };
const oracle = (): Oracle => (createRequire(import.meta.url)('../../../tools/cloud-test/nightly/oracles/payment-wall.cjs') as { shortStopVerdict: Oracle }).shortStopVerdict;

/**
 * Pure: the oracle's input, exactly as observed. An accepted save whose status is unreadable counts as completing the take
 * (fail closed). Nulls stay null, so the oracle reports them as not observed.
 */
export function shortStopInput(o: ShortStopObservation): Record<string, unknown> {
    return {
        settled: o.settled,
        finalizing: o.finalizing ?? null,
        rowsBefore: o.rowsBefore,
        rowsAfter: o.rowsAfter,
        acceptedCompletingSaves: o.acceptedCompletingSaves === null || o.acceptedUnreadableSaves === null ? null : o.acceptedCompletingSaves + o.acceptedUnreadableSaves,
        acceptedFailedMarks: o.acceptedFailedMarks,
        stopPressedWhileRecording: o.stopPressedWhileRecording,
        stopTooLate: o.stopTooLate ?? null,
        savedConfirmationShown: o.savedConfirmationShown,
        notSavedShown: o.notSavedShown,
        unsettledDiscardShown: o.unsettledDiscardShown,
        coachingRequests: o.coachingRequests,
        liveTracksAfterStop: o.liveTracksAfterStop,
        sessionSavedSent: o.sessionSavedSent,
        persistedIdBefore: o.persistedIdBefore,
        persistedIdAfter: o.persistedIdAfter,
    };
}

/** J1.c's row: the oracle's verdict on this step's observation, with counts and booleans only. */
export function shortStopRow(receipt: RowSink, o: ShortStopObservation, judge: Oracle = oracle()): Verdict {
    const v = judge(shortStopInput(o));
    const outcome: Verdict = v?.outcome === 'PASS' || v?.outcome === 'FAIL' ? v.outcome : 'HOLD';
    const detail = [typeof v?.detail === 'string' ? v.detail : 'the short-Stop oracle gave no verdict', o.reason].filter(Boolean).join('; ');
    // Run 51690450753: the oracle's own fixed codes for the predicates it decided on (never its sentences).
    const codes = Array.isArray(v?.codes) && v.codes.every((c) => typeof c === 'string' && /^[a-z][a-z-]{0,47}$/.test(c)) ? v.codes.join(',') : '';
    receipt.row(J1C_ROW, outcome, detail, {
        leg: J1C_LEG, codes, settled: o.settled, startPressed: o.startPressed, stopPressedWhileRecording: o.stopPressedWhileRecording,
        startToStopMs: o.startToStopMs, startToRecordingMs: o.startToRecordingMs ?? null, recordedAtMostMs: o.recordedAtMostMs ?? null, stopRange: o.stopRange ?? null, rowsBefore: o.rowsBefore?.length ?? null, rowsAfter: o.rowsAfter?.length ?? null,
        acceptedCompletingSaves: o.acceptedCompletingSaves, acceptedFailedMarks: o.acceptedFailedMarks, acceptedUnreadableSaves: o.acceptedUnreadableSaves,
        pendingSaves: o.pendingSaves, savedConfirmationShown: o.savedConfirmationShown, notSavedShown: o.notSavedShown,
        unsettledDiscardShown: o.unsettledDiscardShown, coachingRequests: o.coachingRequests, liveTracksAfterStop: o.liveTracksAfterStop,
        sessionSavedSent: o.sessionSavedSent,
        // Review, 25 Dec: one of the app's ten state words, or null; never another string.
        finalizing: o.finalizing ?? null, runtimeState: runtimeStateWord(o.runtimeState),
        // Booleans only: the ids themselves never reach the receipt.
        persistedIdBeforeSet: o.persistedIdBefore ? o.persistedIdBefore.id !== null : null,
        persistedIdAfterSet: o.persistedIdAfter ? o.persistedIdAfter.id !== null : null,
        persistedIdChanged: o.persistedIdBefore && o.persistedIdAfter ? o.persistedIdAfter.id !== o.persistedIdBefore.id : null,
    });
    return outcome;
}

/**
 * What J1.c's take means for AHT-01's probe-save-isolation row: a no-save probe only when the short Stop was exercised; no
 * take when this step pressed nothing; otherwise unknown (a slow Stop may have saved a normal take), which that row holds.
 */
export type ShortStopTake = 'probe' | 'not-started' | 'unknown';
export function shortStopTakeOf(o: ShortStopObservation | null): ShortStopTake {
    if (!o || o.startPressed === null) return 'unknown';
    if (!o.startPressed) return 'not-started';
    return o.stopPressedWhileRecording === true ? 'probe' : 'unknown';
}
