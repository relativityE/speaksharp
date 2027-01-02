/**
 * RWT R2 (row 16) — the pure verdicts behind `rwt-abandon-and-two-tabs`: leaving a recording mid-take (in-app
 * navigation, or closing the tab), returning, and the same account's two-tab take-over (#1476). Free of Playwright so
 * every rule is unit-tested with its failing controls. Inputs are content-free: states, counts and booleans.
 */
export const ABANDON_SUITE = 'abandon-and-two-tabs';
export const ABANDON_VARIANTS = ['navigate-away', 'close-tab'] as const;
export type AbandonVariant = (typeof ABANDON_VARIANTS)[number];
export const TWO_TAB_SUITE = `${ABANDON_SUITE}-take-over`;

/**
 * The product's own account-lease refusal, whole text (recordingLeasePolicy.ts `LEASE_BUSY_MESSAGE`; the same-browser tab
 * lock may answer first). J5.c (Sam, Dec 7): neutral and truthful for a take still running elsewhere and for a closed tab
 * whose lease is still live, so it names no place and offers no take-over.
 */
export const LEASE_BUSY_COPY =
    'A recording on your account is still running elsewhere, or was just closed and is still ending. If it’s still running, stop it there. Otherwise wait about 15 seconds, then try again here.';
export const BLOCKED_COPY = new RegExp(LEASE_BUSY_COPY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
/** Both wordings the product shows: the hook's longer line, and the controller's own status line. */
export const SAME_BROWSER_TAB_COPY = /Active session in another tab\./;
export const DISPLACED_COPY = 'This recording stopped because another device took over. What was recorded here is being saved.';
/**
 * #1258 (round 2, run 38876623812) — the product's in-app leave guard (App.tsx): while a take records on /session, a
 * same-origin link off /session is held and the person is asked this. OK stops and saves the take, then goes; Cancel stays.
 */
export const LEAVE_PROMPT_COPY = 'A recording is still active. Stop and save this session before leaving?';
/** The guard's own alert when Leave could not stop and save the take (App.tsx). */
export const STOP_FAILED_ALERT_COPY = 'We could not stop and save the recording yet. Please stop the session before leaving.';
/** The browser-side Cloud STT surfaces: its token function and its provider. Private must never reach either. */
export const CLOUD_STT_REQUEST = /assemblyai/i;

export type Verdict = { status: 'PASS' | 'FAIL' | 'HOLD'; detail: string };
export type TabState = { runtimeState: string | null; recorderVisible: boolean; liveTracks: number };
export type RowFacts = { id: string; status: string | null };

/** Self-contained page predicate. A resolved mode is not a settled model-availability decision. */
export function actionablePrivateStartForLease(): 'mic-download' | 'mic-start' | false {
    const root = document.documentElement;
    const status = root.getAttribute('data-model-status');
    const control = status === 'download-required' ? 'mic-download'
        : (status === 'ready' || (status === 'idle' && root.getAttribute('data-stt-ready') === 'true')) ? 'mic-start' : null;
    if (!control) return false;
    const button = document.querySelector<HTMLButtonElement>(`[data-testid="${control}"]`);
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' || !button.getClientRects().length) return false;
    const style = getComputedStyle(button);
    return style.visibility !== 'hidden' && style.display !== 'none' ? control : false;
}

/**
 * One press of the decided control with `beforeClick` run INSIDE it, immediately before the click. The live journey passes
 * `pressCaptureControl` (benchmark-utils), injected so that this module stays free of Playwright.
 */
export type LeaseControlPress = (page: import('@playwright/test').Page, control: 'mic-download' | 'mic-start', beforeClick: () => Promise<void>) => Promise<void>;

/**
 * Case 11's first activation: wait for the actionable cold/warm decision, never initialise a cold model.
 * Open refusal observation only AFTER background availability settles, immediately before the actual Start.
 * A replaced/disabled control fails its bounded click; it is never silently replaced by a different gesture.
 * #1835 (Sam, #1916): `beforePress` runs INSIDE the press, after its wait and human-reflex pause and immediately before the
 * click, so the caller's consent readback is its last step; a refusal there presses nothing and propagates unchanged.
 */
export async function pressPrivateStartForLease(
    page: import('@playwright/test').Page,
    waitForReady: (page: import('@playwright/test').Page, timeout: number) => Promise<void>,
    beforePress: () => Promise<void>,
    press: LeaseControlPress,
): Promise<boolean> {
    const handle = await page.waitForFunction(actionablePrivateStartForLease, undefined, { timeout: 30_000 });
    let control: ReturnType<typeof actionablePrivateStartForLease>;
    try { control = await handle.jsonValue(); } finally { await handle.dispose(); }
    if (control !== 'mic-download' && control !== 'mic-start') throw new Error('private Start control was not established');
    if (control === 'mic-start') await waitForReady(page, 30_000);
    await press(page, control, beforePress);
    return control === 'mic-download';
}

const recordingNow = (t: TabState) => t.runtimeState === 'RECORDING' || t.recorderVisible || t.liveTracks > 0;

/** After leaving: nothing records, no recorder shows, and every microphone track has ended. */
export function releasedVerdict(t: TabState, where: string): Verdict {
    if (t.liveTracks > 0) return { status: 'FAIL', detail: `${where}: a microphone track is still live` };
    if (t.recorderVisible || t.runtimeState === 'RECORDING') return { status: 'FAIL', detail: `${where}: the page still shows or holds a recording` };
    return { status: 'PASS', detail: `${where}: nothing records and every microphone track has ended` };
}

/** The dialogs one navigate-away press met, counted (never their text). */
export type LeaveDialogs = { prompts: number; unexpectedDialogs: number; stopFailedAlerts: number };
export const newLeaveDialogs = (): LeaveDialogs => ({ prompts: 0, unexpectedDialogs: 0, stopFailedAlerts: 0 });

/**
 * #1258 (Sam 6218709582) — the ONE dialog the journey may accept: the first `confirm` carrying the product's exact leave
 * copy. Every other dialog — another copy, a repeat, a `prompt`, a `beforeunload`, any alert — is dismissed and counted,
 * so a wrong dialog can never be answered Leave. The guard's stop-failure alert is counted on its own.
 */
export function answerLeaveDialog(seen: LeaveDialogs, d: { type: string; message: string }): 'accept' | 'dismiss' {
    if (d.type === 'confirm' && d.message === LEAVE_PROMPT_COPY && seen.prompts === 0) {
        seen.prompts += 1;
        return 'accept';
    }
    if (d.type === 'alert' && d.message === STOP_FAILED_ALERT_COPY) seen.stopFailedAlerts += 1;
    else seen.unexpectedDialogs += 1;
    return 'dismiss';
}

/**
 * Navigate away: the product asks once before leaving a live recording, in its own words; the person answers Leave; no
 * other dialog appears; the guard reports no stop failure; and the page reaches where they chose. An unanswered prompt
 * is the person choosing Cancel, which keeps them on the recording, so the journey must answer it. Arrival is NOT
 * persistence evidence: whether the left take saved is read from the server (`priorTakeSaved`).
 */
export function leavePromptVerdict(o: LeaveDialogs & { arrived: boolean }): Verdict {
    if (o.unexpectedDialogs > 0) return { status: 'FAIL', detail: 'an unexpected dialog appeared (other copy, a repeat, or another kind); it was dismissed, never accepted' };
    if (o.prompts === 0) return { status: 'FAIL', detail: 'the product did not ask before leaving a live recording' };
    if (o.stopFailedAlerts > 0) return { status: 'FAIL', detail: 'answering Leave could not stop and save the recording' };
    if (!o.arrived) return { status: 'FAIL', detail: 'answering Leave did not reach the chosen page' };
    return { status: 'PASS', detail: 'the product asked once before leaving the live recording; Leave reached the chosen page' };
}

/**
 * J5.c (Sam, Dec 7 13:47 and 14:02 ET) — the bounds a returning person is told to wait out, from the server's own rules.
 * The left take's lease is live while its heartbeat is under 15 s old (acquire_recording_lease, `interval '15 seconds'`);
 * its last heartbeat is no later than the leave, so 15 s after the leave it has lapsed. The margin covers clock skew and the
 * RPC. The one admitted instance clears at its own deadline (rwtOneInstance.ts `SLOT_DEADLINE_MS`, `LAPSE_MARGIN_MS`).
 */
export const LEASE_LIVENESS_MS = 15_000;
export const LEASE_RECOVERY_MARGIN_MS = 10_000;

/**
 * What the reopened tab's entry showed, observed BEFORE any Open Mic or app-readiness wait (Sam 13:47): the account's
 * admission screen (occupied, or could not confirm), this browser's own tab lock, the admitted app (its Products menu), or
 * nothing recognisable within the look's bound.
 */
export type ReturnEntry = 'admitted' | 'occupied' | 'unavailable' | 'same_browser_lock' | 'unknown';
export type ReturnEntryFacts = {
    /** The first look after the reopened tab loaded. */
    first: ReturnEntry;
    /** When `first` is `occupied`: whether the screen showed the product's whole wait-and-retry wording; else null. */
    occupiedCopyExact: boolean | null;
    /** The one recovery action taken after the bound: Try again on the admission screen, a reload, or none. */
    recovery: 'none' | 'try_again' | 'reload';
    /** The look after that action (the first look again when no action was needed). */
    final: ReturnEntry;
    /** Milliseconds from the leave to each look; evidence only. */
    firstAtMs: number; finalAtMs: number;
};
/** Which refusal the first return Start showed when it did not record. */
export type StartRefusalCopy = 'lease' | 'same_browser_tab' | 'none';

/**
 * Returning (J5.c, Sam 14:02 ET): a truthful refusal is diagnostic, never a pass by itself. PASS needs an actual recording
 * within the bound: the first press records, or it is refused with the product's truthful copy and the ONE press made after
 * the left take's lease window records. No take-over, no immediate re-press, no extra press. For a closed tab the entry is
 * judged first: the occupied wording must be the product's own, this browser's tab lock must not claim the closed tab is
 * open, and the tab must be admitted once the closed tab's slot has cleared. The recording itself is saved and fenced on
 * `next take saves only itself`; the left take's own fate is reported apart (`closedTabRecoveryVerdict`, navigate away's
 * `leftTakeSavedVerdict`).
 */
export function returnStartVerdict(o: {
    entry: ReturnEntryFacts | null;
    firstPressRecorded: boolean; refusal: StartRefusalCopy; boundedPressRecorded: boolean | null;
}): Verdict {
    const e = o.entry;
    if (e) {
        if (e.first === 'occupied' && e.occupiedCopyExact !== true) {
            return { status: 'FAIL', detail: 'the reopened tab was refused without the product\'s truthful wait-and-retry wording' };
        }
        if (e.first === 'same_browser_lock' || e.final === 'same_browser_lock') {
            return { status: 'FAIL', detail: 'this browser\'s tab lock said SpeakSharp was open in another tab after that tab was closed' };
        }
        if (e.final !== 'admitted') {
            return { status: 'FAIL', detail: `the reopened tab was not admitted after waiting out the closed tab's slot (first ${e.first}, then ${e.final})` };
        }
    }
    const entered = e && e.first !== 'admitted' ? ' after the reopened tab was admitted once the closed tab\'s slot cleared' : '';
    if (o.firstPressRecorded) return { status: 'PASS', detail: `Start recorded on the first press after returning${entered}` };
    if (o.refusal === 'none') return { status: 'FAIL', detail: 'Start did not record and gave no truthful reason' };
    if (o.boundedPressRecorded !== true) {
        return { status: 'FAIL', detail: 'Start was refused truthfully, but the one press after the left take\'s lease window did not record' };
    }
    return { status: 'PASS', detail: `Start was refused with the truthful reason while the left take's lease was live, and the one press after its window recorded${entered}` };
}

/**
 * J5.c (PO, Dec 8 05:57Z, after PO Dec 7 22:59Z and Sam's calls): a take whose tab closed mid-recording is recovered ONCE,
 * only through its last checkpoint, into History as INTERRUPTED, never Completed. PASS needs all of these, read from the
 * server and from what the person sees:
 *  - the original take appears exactly once in History as Interrupted, never as a saved session, with no Open, Compare or
 *    PDF, and it is the account's one new row for that take;
 *  - one-instance enforcement ON, and the reopened page's notice says what was recovered (with enforcement OFF a missing
 *    notice is accepted as diagnostic coverage only: the row then reads HOLD, never PASS, since launch needs ON);
 *  - no transcript is kept and no audio leaves the page;
 *  - the recovered length is never more than the take was billed for, and the take is never charged again;
 *  - a replay (opening SpeakSharp again, which settles again) adds no row, changes no row, charges nothing and reports no
 *    second recovery;
 *  - it stays out of Progress, comparisons and export (the product's completed-only reads) and out of coaching.
 * An observed failure is FAIL. Any fact that was not read is HOLD: a missing receipt is never a pass. The late Retry Save
 * and the never-return take are separate checks with their own receipts (LATE_RETRY_SAVE_ROW, NEVER_RETURN_ROW).
 * Content-free: states, counts, seconds and booleans only, never an id or text.
 */
export const CLOSED_TAB_TAKE_ROW = 'left take recovered once, as interrupted, after the tab closed';
export const CLOSED_TAB_REPLACEMENT_HISTORY_ROW = 'replacement take appears once as completed in History';
export type ClosedTabReplacementHistory = { distinct: boolean; completed: number; visible: boolean; interrupted: number };

export function closedTabReplacementHistoryVerdict(facts: ClosedTabReplacementHistory | null) {
    if (!facts) return { status: 'HOLD' as const, detail: 'No History read for the bound replacement take.', evidence: {} };
    const { distinct, completed, visible, interrupted } = facts;
    const evidence = { distinct, completed, visible, interrupted };
    return distinct && completed === 1 && visible && interrupted === 0
        ? { status: 'PASS' as const, detail: 'The bound replacement appears once as completed, never interrupted.', evidence }
        : { status: 'FAIL' as const, detail: 'The bound replacement is not a distinct, single completed History item.', evidence };
}
/** The numbers an interrupted take may hold, exactly a checkpoint's (migration 20261208010000, `_ss_take_checkpoint_ok_j5c`). */
export const INTERRUPTED_METRIC_KEYS: readonly string[] = Object.freeze([
    'duration_seconds', 'total_words', 'wpm', 'clarity_score', 'filler_counts', 'pause_metrics',
]);
/** The statuses History lists an interrupted take under (storage.ts `getInterruptedTakes`). */
export const INTERRUPTED_TAKE_STATUSES: readonly string[] = Object.freeze(['active', 'failed']);
/** The sessions columns the recovery reads. `transcript` and the two number columns are reduced in memory, never kept. */
export const RECOVERY_ROW_COLUMNS = 'id,status,status_reason,duration,transcript,interrupted_metrics,take_checkpoint';
/** The product's completed-only filter: Progress, comparisons and export read only these (storage.ts). */
export const COMPLETED_ONLY_FILTER = 'status.is.null,status.eq.completed';

export type RecoveryEnforcement = 'ON' | 'OFF';
export type RecoveryRowFacts = {
    id: string;
    status: string | null;
    statusReason: string | null;
    /** `sessions.duration`: what heartbeat_session billed. */
    billedSeconds: number | null;
    /** `interrupted_metrics.duration_seconds`; null when the take holds no interrupted numbers. */
    recoveredSeconds: number | null;
    interruptedKeys: readonly string[] | null;
    hasTranscript: boolean;
    hasCheckpoint: boolean;
};
/** The left take's own billing beats, and the account's usage. */
export type RecoveryCharge = { takeBeats: number; takeSeconds: number; usageSeconds: number | null; dailyUsageSeconds: number | null };
/**
 * A take's identity as its own Start's create exchange bound it (rwtRecoveryCapture `TakeBinding`, structurally): observed with
 * its id, unavailable, or a creation that contradicted itself. The id stays in memory; it never reaches a receipt.
 */
export type LeftTakeBinding =
    | { state: 'observed'; sessionId: string }
    | { state: 'unavailable'; reason: string }
    | { state: 'contradiction'; reason: string };
export type ClosedTabRecoveryFacts = {
    /**
     * The take the person's first Start created, bound from its own create exchange (SessionCreateBinding phase A) before the
     * tab closed and kept in memory. Every later read is matched against its id; a receipt carries only match flags.
     */
    leftTake: LeftTakeBinding | null;
    /** The reopened page's own open answers (true or false: ON; null: OFF). Unread or contradictory: null. */
    enforcement: RecoveryEnforcement | null;
    /** Whether the left take's own row (its bound id) held a checkpoint on the server before its tab closed. */
    checkpointBeforeLeave: boolean | null;
    /** The account's new rows since the pre-first-Start baseline, read on return, before any next take. */
    atReturn: readonly RecoveryRowFacts[] | null;
    chargeAtReturn: RecoveryCharge | null;
    /** The reopened page's closed-tab notice on return; `exactCopy` is null when it was not shown or could not be read. */
    notice: { shown: boolean; exactCopy: boolean | null } | null;
    /** The account's new rows and charge just before and just after the replay, and whether the replay's page reported a recovery. */
    replay: {
        rowsBefore: readonly RecoveryRowFacts[]; rowsAfter: readonly RecoveryRowFacts[];
        chargeBefore: RecoveryCharge; chargeAfter: RecoveryCharge; noticeShown: boolean;
    } | null;
    /** The left take as it stands at the end (after the next take and the replay); 'gone' when the read found no row for it. */
    final: RecoveryRowFacts | 'gone' | null;
    /** The ids the product's completed-only reads return at the end. */
    completedOnlyIds: readonly string[] | null;
    /**
     * History at the end: the left take's Interrupted items (by its bound id), every other take shown as Interrupted, its
     * saved-session items, and controls inside its item.
     */
    history: { interruptedItems: number; otherInterruptedItems: number; savedItems: number; itemControls: number } | null;
    /** Coaching requests any page of the journey sent for the left take. */
    coachingRequests: number | null;
    /** Storage writes any page of the journey sent: audio never leaves the page. */
    storageWrites: number | null;
};
export const emptyClosedTabRecoveryFacts = (): ClosedTabRecoveryFacts => ({
    leftTake: null, enforcement: null, checkpointBeforeLeave: null, atReturn: null, chargeAtReturn: null, notice: null, replay: null,
    final: null, completedOnlyIds: null, history: null, coachingRequests: null, storageWrites: null,
});

/** The left take's id as its own Start's creation bound it; null when it was not bound. Kept in memory, never in a receipt. */
export function leftTakeIdOf(f: Pick<ClosedTabRecoveryFacts, 'leftTake'>): string | null {
    return f.leftTake?.state === 'observed' && f.leftTake.sessionId !== '' ? f.leftTake.sessionId : null;
}

const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** One sessions row (RECOVERY_ROW_COLUMNS) reduced to content-free facts. No text and no number object is kept. */
export function recoveryRowOf(raw: Record<string, unknown>): RecoveryRowFacts {
    const metrics = raw.interrupted_metrics;
    const numbers = metrics !== null && typeof metrics === 'object' && !Array.isArray(metrics) ? metrics as Record<string, unknown> : null;
    return {
        id: String(raw.id),
        status: typeof raw.status === 'string' ? raw.status : null,
        statusReason: typeof raw.status_reason === 'string' ? raw.status_reason : null,
        billedSeconds: finiteOrNull(raw.duration),
        recoveredSeconds: numbers ? finiteOrNull(numbers.duration_seconds) : null,
        interruptedKeys: numbers ? Object.keys(numbers).sort() : null,
        hasTranscript: typeof raw.transcript === 'string' ? raw.transcript.length > 0 : raw.transcript !== null && raw.transcript !== undefined,
        hasCheckpoint: raw.take_checkpoint !== null && raw.take_checkpoint !== undefined,
    };
}

/** The account's rows created since the baseline, in order. */
export function recoveryRowsSince(baseline: readonly RowFacts[], rows: readonly RecoveryRowFacts[]): RecoveryRowFacts[] {
    const before = new Set(baseline.map((r) => r.id));
    return rows.filter((r) => !before.has(r.id));
}

/**
 * The enforcement the reopened page met, from its own open answers as rwtOneInstance's `enforcementOf` reads them:
 * STRICT_ENFORCED (admitted) or REFUSED (occupied) only happen ON; OFF answers null. UNVERIFIED answers are ignored. None,
 * or both kinds, is null: never guessed.
 */
export function recoveryEnforcementOf(modes: readonly string[]): RecoveryEnforcement | null {
    const on = modes.some((m) => m === 'STRICT_ENFORCED' || m === 'REFUSED');
    const off = modes.some((m) => m === 'OFF');
    return on && !off ? 'ON' : off && !on ? 'OFF' : null;
}

/** closedTabSavedNotice.ts, one take, with `mmss` (displayFormat.ts). A unit test keeps it equal to the product's. */
export function closedTabNoticeCopy(recoveredSeconds: number): string {
    const s = Math.max(0, Math.round(recoveredSeconds));
    const mmss = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    return `Your last take ended before it was saved, so we recovered it only through its last checkpoint (${mmss}), with no transcript. It’s in History as interrupted and doesn’t count toward Progress, comparisons or coaching.`;
}
/** Whether the shown notice is the product's whole wording for exactly this recovered length. */
export function closedTabNoticeExact(text: string, recoveredSeconds: number): boolean {
    return text.trim() === closedTabNoticeCopy(recoveredSeconds);
}

/** A write to Storage (an upload): audio would leave the page this way. Reads are not counted. */
export function isStorageWrite(method: string, url: string): boolean {
    let path: string;
    try { path = new URL(url).pathname; } catch { return false; }
    return /\/storage\/v1\/object\//.test(path) && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

const sameRow = (a: RecoveryRowFacts, b: RecoveryRowFacts): boolean =>
    a.status === b.status && a.statusReason === b.statusReason && a.billedSeconds === b.billedSeconds
    && a.recoveredSeconds === b.recoveredSeconds && a.hasTranscript === b.hasTranscript && a.hasCheckpoint === b.hasCheckpoint;
const sameCharge = (a: RecoveryCharge, b: RecoveryCharge): boolean =>
    a.takeBeats === b.takeBeats && a.takeSeconds === b.takeSeconds && a.usageSeconds === b.usageSeconds && a.dailyUsageSeconds === b.dailyUsageSeconds;

export function closedTabRecoveryVerdict(f: ClosedTabRecoveryFacts): Verdict & { evidence: Record<string, string | number | boolean | null> } {
    const failed: string[] = [];
    const unread: string[] = [];
    // Sam (Dec 8 07:04Z): the take is the one the person's Start created and checkpointed before the close, by its id, never
    // whichever row happens to be there later. Every read below is matched against that id.
    const leftId = leftTakeIdOf(f);
    const leftAgain = (rows: readonly RecoveryRowFacts[]) => (leftId === null ? [] : rows.filter((r) => r.id === leftId));
    const mineAtReturn = f.atReturn !== null && leftId !== null ? leftAgain(f.atReturn) : null;
    const othersAtReturn = f.atReturn !== null && leftId !== null ? f.atReturn.filter((r) => r.id !== leftId) : null;
    const left = mineAtReturn !== null && mineAtReturn.length === 1 ? mineAtReturn[0] : null;
    const final = f.final === 'gone' || f.final === null || f.final.id !== leftId ? null : f.final;
    // Every look at the left take, by its id: on return, around the replay, and at the end.
    const seen = [...(mineAtReturn ?? []), ...(f.replay ? [...leftAgain(f.replay.rowsBefore), ...leftAgain(f.replay.rowsAfter)] : []), ...(final ? [final] : [])];

    if (f.leftTake === null) unread.push('which take was left (its Start\'s creation was not read before the tab closed)');
    else if (f.leftTake.state === 'contradiction') failed.push(`the left take's creation contradicted itself (${f.leftTake.reason})`);
    else if (leftId === null) unread.push(`which take was left (its Start's creation was not bound: ${f.leftTake.state === 'unavailable' ? f.leftTake.reason : 'no id'})`);
    if (f.checkpointBeforeLeave === false) failed.push('the take recorded but held no checkpoint when its tab closed, so nothing could be recovered');
    else if (f.checkpointBeforeLeave === null) unread.push('whether the take held a checkpoint when it was left');
    if (f.atReturn === null) unread.push('the account\'s rows on return');
    else if (mineAtReturn !== null && othersAtReturn !== null) {
        if (mineAtReturn.length === 0) failed.push('the take left by closing the tab has no row on return: it was lost');
        if (othersAtReturn.length > 0) failed.push('a take other than the one left has a row on return');
    }
    // The product's completed-only reads also count a null status, so null is Completed too.
    if (seen.some((r) => r.status === 'completed' || r.status === null)) failed.push('the left take was saved as Completed');
    if (seen.some((r) => r.hasTranscript)) failed.push('the left take kept a transcript');
    if (seen.some((r) => r.interruptedKeys !== null && r.interruptedKeys.some((k) => !INTERRUPTED_METRIC_KEYS.includes(k)))) {
        failed.push('the left take\'s interrupted numbers hold more than a checkpoint\'s numbers');
    }
    if (seen.some((r) => r.recoveredSeconds !== null && (r.billedSeconds === null || r.recoveredSeconds > r.billedSeconds))) {
        failed.push('the recovered length is more than the take was billed for');
    }
    if (left) {
        // ON: the reopened page recovers it at once (its own notice says so). OFF: the next Start, or its server expiry, does.
        if (f.enforcement === 'ON' && left.recoveredSeconds === null) failed.push('with enforcement ON the reopened page did not recover the take');
        if (f.final === null) unread.push('the left take at the end');
        else if (f.final === 'gone') failed.push('the left take\'s row is gone at the end: it was lost');
        else if (f.final.id !== left.id) failed.push('the take read at the end is not the take that was left');
        else {
            if (f.final.recoveredSeconds === null) {
                if (f.enforcement === 'ON') failed.push('the left take was not recovered: it holds no interrupted numbers');
                else unread.push('a recovered take (with enforcement OFF it is recovered by the next Start or after its server expiry, and was not yet)');
            }
            if (f.final.status !== null && f.final.status !== 'completed' && !INTERRUPTED_TAKE_STATUSES.includes(f.final.status)) {
                failed.push('the left take ended in a state History does not list');
            }
            if (f.final.billedSeconds !== left.billedSeconds) failed.push('the left take was charged again after it was left');
        }
        if (f.chargeAtReturn === null) unread.push('the left take\'s charge on return');
        if (f.completedOnlyIds === null) unread.push('the completed-only reads');
        else if (f.completedOnlyIds.includes(left.id)) failed.push('the left take is in Progress, comparisons and export');
    }
    // A replay judges only a take already recovered before it; otherwise it would be the first recovery, not a second one.
    const recoveredBeforeReplay = f.replay !== null && leftAgain(f.replay.rowsBefore).some((r) => r.recoveredSeconds !== null);
    if (f.replay === null) unread.push('the replay');
    else if (leftId !== null && (leftAgain(f.replay.rowsBefore).length !== 1 || leftAgain(f.replay.rowsAfter).length !== 1)) {
        failed.push('the left take has no row of its own around the replay');
    } else if (!recoveredBeforeReplay) unread.push('a replay after the recovery (the take was not recovered before it)');
    else {
        const ids = (rows: readonly RecoveryRowFacts[]) => rows.map((r) => r.id).join(',');
        if (ids(f.replay.rowsBefore) !== ids(f.replay.rowsAfter)) failed.push('opening SpeakSharp again added or removed a row');
        else if (f.replay.rowsBefore.some((r, i) => !sameRow(r, f.replay!.rowsAfter[i]))) failed.push('opening SpeakSharp again changed a take');
        if (!sameCharge(f.replay.chargeBefore, f.replay.chargeAfter)) failed.push('opening SpeakSharp again charged the account');
        if (f.replay.noticeShown) failed.push('opening SpeakSharp again reported the recovery a second time');
        if (f.chargeAtReturn && (f.replay.chargeAfter.takeBeats !== f.chargeAtReturn.takeBeats || f.replay.chargeAfter.takeSeconds !== f.chargeAtReturn.takeSeconds)) {
            failed.push('the left take was charged again after it was left');
        }
    }
    if (f.history === null) unread.push('History');
    else {
        if (f.history.interruptedItems === 0) failed.push('the left take is not in History as Interrupted');
        if (f.history.otherInterruptedItems > 0) failed.push('History shows a take other than the one left as Interrupted');
        if (f.history.interruptedItems > 1) failed.push('the left take is in History as Interrupted more than once');
        if (f.history.savedItems > 0) failed.push('the left take is in History as a saved session');
        if (f.history.itemControls > 0) failed.push('the left take\'s History item offers Open, Compare or PDF');
    }
    if (f.coachingRequests === null) unread.push('the coaching requests');
    else if (f.coachingRequests > 0) failed.push('coaching was requested for the left take');
    if (f.storageWrites === null) unread.push('the storage writes');
    else if (f.storageWrites > 0) failed.push('audio left the page');
    if (f.notice === null) unread.push('the reopened page\'s notice');
    else if (f.notice.shown && f.notice.exactCopy === false) failed.push('the reopened page\'s notice does not say what was recovered');
    else if (f.notice.shown && f.notice.exactCopy === null) unread.push('the notice\'s wording');
    if (f.enforcement === null) unread.push('the enforcement the reopened page met');
    else if (f.enforcement === 'ON' && f.notice && !f.notice.shown) failed.push('with enforcement ON the reopened page did not say the take was recovered');

    const end = final ?? left;
    // Match flags only: whether each read found the take that was left, never its id.
    const sameTakeOnReplay = f.replay === null || leftId === null ? null
        : leftAgain(f.replay.rowsBefore).length === 1 && leftAgain(f.replay.rowsAfter).length === 1;
    const evidence = {
        enforcement: f.enforcement, leftTakeBound: f.leftTake?.state ?? null, checkpointBeforeLeave: f.checkpointBeforeLeave,
        newRowsAtReturn: f.atReturn?.length ?? null,
        sameTakeAtReturn: mineAtReturn === null ? null : mineAtReturn.length === 1,
        otherTakesAtReturn: othersAtReturn?.length ?? null,
        sameTakeOnReplay,
        sameTakeAtEnd: f.final === null || leftId === null ? null : f.final !== 'gone' && f.final.id === leftId,
        sameTakeInHistory: f.history === null || leftId === null ? null : f.history.interruptedItems === 1 && f.history.otherInterruptedItems === 0,
        statusAtEnd: end?.status ?? null,
        recoveredSeconds: end?.recoveredSeconds ?? null, billedSeconds: end?.billedSeconds ?? null,
        noticeShown: f.notice?.shown ?? null, noticeExact: f.notice?.exactCopy ?? null,
        replayNewRows: f.replay?.rowsAfter.length ?? null, replayNoticeShown: f.replay?.noticeShown ?? null,
        historyInterrupted: f.history?.interruptedItems ?? null, historyOtherInterrupted: f.history?.otherInterruptedItems ?? null, historySaved: f.history?.savedItems ?? null,
        historyItemControls: f.history?.itemControls ?? null, coachingRequests: f.coachingRequests, storageWrites: f.storageWrites,
        launchEvidence: false,
    };
    if (failed.length > 0) return { status: 'FAIL', detail: [...new Set(failed)].join('; '), evidence };
    if (unread.length > 0) return { status: 'HOLD', detail: `not read, so not judged: ${unread.join(', ')}`, evidence };
    if (f.enforcement === 'OFF') {
        return { status: 'HOLD', detail: 'diagnostic only: with one-instance enforcement OFF the take was recovered once, as interrupted, and History shows it; the notice is not required OFF, and launch needs the run with enforcement ON', evidence };
    }
    return {
        status: 'PASS',
        detail: 'with enforcement ON the take left by closing the tab (the one its Start created, matched by id at every read) was recovered once, as interrupted, through its last checkpoint: once in History, the notice shown, no transcript or audio, never more than billed, nothing added or charged by a replay, and out of Progress, comparisons, coaching and export',
        evidence: { ...evidence, launchEvidence: true },
    };
}

/**
 * J5.c (PO, Dec 8 05:57Z): the late Retry Save and the never-return take are SEPARATE checks, each judged only from its own
 * receipt of the isolated browser proof (BROWSER-CASES C1 and C3, enforcement OFF and ON). The close-tab journey exercises
 * neither, so it records each with no receipt: HOLD, never PASS.
 */
export const LATE_RETRY_SAVE_ROW = 'late Retry Save after the keep saves its take once';
export const NEVER_RETURN_ROW = 'never-return take keeps nothing past its keep';
/** C1 (J4.a request lost): Stop's save lost, the page kept open, a Retry Save only after the keep and the expiry job. */
export type LateRetrySaveFacts = {
    enforcement: RecoveryEnforcement;
    /** 1 s before the keep, the job left the checkpoint (no early purge). */
    checkpointKeptBeforeKeep: boolean;
    /** Past the keep, the job deleted the checkpoint and changed nothing else on the row. */
    checkpointGoneAfterKeep: boolean;
    rowOtherwiseUnchanged: boolean;
    /** After the late Retry Save: completed rows for the take, and whether its exact transcript was kept. */
    completedRows: number;
    transcriptKept: boolean;
    /** After the save: interrupted numbers left on the take, its Interrupted items in History, and any closed-tab notice. */
    recovered: boolean;
    historyInterruptedItems: number;
    closedTabNoticeShown: boolean;
    chargeUnchanged: boolean;
    /** Rows for the take after a replayed save. */
    rowsAfterReplay: number;
};
/** C3: the tab closes mid-recording and nobody comes back; then the owner signs in later. */
export type NeverReturnFacts = {
    enforcement: RecoveryEnforcement;
    checkpointKeptBeforeKeep: boolean;
    checkpointGoneAfterKeep: boolean;
    /** The job changed only the two checkpoint columns. */
    onlyCheckpointChanged: boolean;
    recovered: boolean;
    transcript: boolean;
    completedRows: number;
    chargeUnchanged: boolean;
    /** Signing in afterwards: a closed-tab notice, or an Interrupted take in History. */
    laterNoticeShown: boolean;
    laterHistoryInterruptedItems: number;
    /** The same with saving off: checkpoints ever written. */
    savingOffCheckpoints: number;
};
const separateCheck = (failed: string[], pass: string, mode: RecoveryEnforcement): Verdict & { evidence: Record<string, string | boolean> } =>
    failed.length > 0
        ? { status: 'FAIL', detail: failed.join('; '), evidence: { enforcement: mode, receipt: true } }
        : { status: 'PASS', detail: pass, evidence: { enforcement: mode, receipt: true } };
export function lateRetrySaveVerdict(f: LateRetrySaveFacts | null): Verdict & { evidence: Record<string, string | boolean> } {
    if (f === null) {
        return { status: 'HOLD', detail: 'no receipt: the late Retry Save is a separate check, proved only by its own isolated browser run (BROWSER-CASES C1)', evidence: { receipt: false } };
    }
    const failed: string[] = [];
    if (!f.checkpointKeptBeforeKeep) failed.push('the checkpoint was deleted before its keep');
    if (!f.checkpointGoneAfterKeep) failed.push('the checkpoint outlived its keep');
    if (!f.rowOtherwiseUnchanged) failed.push('the expiry job changed more than the checkpoint');
    if (f.completedRows !== 1) failed.push(`the late Retry Save left ${f.completedRows} completed rows, not 1`);
    if (!f.transcriptKept) failed.push('the late Retry Save lost the exact transcript');
    if (f.recovered || f.historyInterruptedItems > 0) failed.push('the saved take is still shown as interrupted');
    if (f.closedTabNoticeShown) failed.push('the closed-tab notice showed for a take its own page saved');
    if (!f.chargeUnchanged) failed.push('the late Retry Save charged again');
    if (f.rowsAfterReplay !== 1) failed.push('a replayed save added a row');
    return separateCheck(failed, 'the take whose save was lost kept its checkpoint until its keep, lost only the checkpoint after it, and the late Retry Save then saved it once with its exact transcript and no charge', f.enforcement);
}
export function neverReturnVerdict(f: NeverReturnFacts | null): Verdict & { evidence: Record<string, string | boolean> } {
    if (f === null) {
        return { status: 'HOLD', detail: 'no receipt: the never-return take is a separate check, proved only by its own isolated browser run (BROWSER-CASES C3)', evidence: { receipt: false } };
    }
    const failed: string[] = [];
    if (!f.checkpointKeptBeforeKeep) failed.push('the checkpoint was deleted before its keep');
    if (!f.checkpointGoneAfterKeep) failed.push('the checkpoint outlived its keep');
    if (!f.onlyCheckpointChanged) failed.push('the expiry job changed more than the checkpoint');
    if (f.recovered || f.laterNoticeShown || f.laterHistoryInterruptedItems > 0) failed.push('a take nobody came back to was recovered after its keep');
    if (f.transcript) failed.push('the take kept a transcript');
    if (f.completedRows !== 0) failed.push('the take was saved as Completed');
    if (!f.chargeUnchanged) failed.push('the take was charged again');
    if (f.savingOffCheckpoints !== 0) failed.push('a checkpoint was written with saving off');
    return separateCheck(failed, 'the take nobody came back to kept its checkpoint until its keep, then lost only the checkpoint, was never recovered, saved or charged, and saving off wrote none', f.enforcement);
}

/**
 * #1258 (Sam 6218709582 / 6219021013) — the recovery notice's own wordings (SessionPage `session-recovery-message`). The two
 * interrupted wordings say the take was NOT saved (no completion was ever sent, so that is known). #1474 (Sam 1792278508):
 * the finalized wording claims neither — its save is unconfirmed — so it is truthful whatever the server holds.
 */
export const RECOVERY_NOTICE_COPY = Object.freeze({
    finalized_pending_save: 'Your last session finished, but we couldn’t confirm it was saved. Its measurements were kept on this device.',
    interrupted_partial: 'Your last session was interrupted before it was saved. No transcript was saved, and only partial measurements were captured.',
    interrupted: 'Your last session was interrupted before it was saved. No transcript was saved.',
});
const UNSAVED_MARKERS = ['No transcript was saved', 'was not saved', 'no transcript was stored'] as const;

/** What a recovery notice CLAIMS about the left take's transcript, from its text (classified, never stored). */
export function classifyRecoveryClaim(text: string): { claimsSavedTranscript: boolean; claimsUnsavedTranscript: boolean } {
    const claimsUnsavedTranscript = UNSAVED_MARKERS.some((m) => text.includes(m));
    return { claimsSavedTranscript: !claimsUnsavedTranscript && /transcript was saved/i.test(text), claimsUnsavedTranscript };
}

/** The rows the left take created: every row absent from the pre-first-Start baseline, as the SERVER holds it. */
export function newRowsSince(baseline: readonly RowFacts[], atReturn: readonly RowFacts[]): RowFacts[] {
    const before = new Set(baseline.map((r) => r.id));
    return atReturn.filter((r) => !before.has(r.id));
}

/** Include every saved left take in the whole-scenario per-take coaching budget. */
export function completedTakeIds(rows: readonly RowFacts[]): string[] {
    return rows.filter((row) => row.status === 'completed').map((row) => row.id);
}

/** Refresh after later server reads too: an abandoned take may finish saving after return. */
export function addCompletedTakeIds(takes: string[], rows: readonly RowFacts[]): void {
    for (const id of completedTakeIds(rows)) if (!takes.includes(id)) takes.push(id);
}

/** Finalization runs on successful, returned and thrown paths; unreadable identities are never verified. */
export async function refreshCompletedTakeIds(takes: string[], baseline: readonly RowFacts[] | null,
    readFinalRows: () => Promise<readonly RowFacts[]>): Promise<boolean> {
    if (baseline === null) return false;
    try {
        addCompletedTakeIds(takes, newRowsSince(baseline, await readFinalRows()));
        return true;
    } catch { return false; }
}

/**
 * Whether ANY transcript of the take the person left was persisted, as the SERVER holds it: at least one completed row
 * that was not there before the first Start. This is what the recovery notice must tell the truth about (Sam 6220514829):
 * a "saved" notice is truthful even if a duplicate also exists — the duplicate fails the idempotency gate on its own.
 * Observed, never inferred from arrival or the absence of an alert.
 */
export function priorTakeSaved(baseline: readonly RowFacts[], atReturn: readonly RowFacts[]): boolean {
    return newRowsSince(baseline, atReturn).some((r) => r.status === 'completed');
}

/**
 * Idempotency (Codex P1 r4297070691, Sam 6220514829): the left take was saved EXACTLY ONCE — one new row since the
 * pre-first-Start baseline, and it is completed. Zero rows, a duplicate completed row, completed plus an active/failed
 * row, or only active/failed rows are not "saved once"; observed before the next-take baseline absorbs them.
 */
export function leftTakeSavedOnce(baseline: readonly RowFacts[], atReturn: readonly RowFacts[]): boolean {
    const created = newRowsSince(baseline, atReturn);
    return created.length === 1 && created[0].status === 'completed';
}

/**
 * #1258 Codex P1 r4296551953 (Sam 6219377681) — navigate away's Leave is "Stop and save": the take the person left must
 * hold a completed row on the server, judged against the pre-first-Start baseline. Arrival, the absence of an alert and
 * the absence of a notice prove nothing about persistence, so this row FAILs on its own whenever the row is absent.
 */
export function leftTakeSavedVerdict(savedOnce: boolean): Verdict {
    return savedOnce
        ? { status: 'PASS', detail: 'the take the person left holds a completed row on the server' }
        : { status: 'FAIL', detail: 'Leave was answered, but the take the person left does not hold exactly one completed row on the server' };
}

/**
 * A recovery notice, when shown, must name a known state and tell the truth about the left take (#1258 Sam 6218709582):
 * it may say a transcript was saved only when one was, and may say none was only when none was. Both variants pass the
 * OBSERVED persistence (Codex P1 r4296551963, Sam 6219377681 option a): server truth is authoritative, and a close-tab
 * take that did persist is not itself a defect.
 */
export function recoveryNoticeVerdict(o: {
    shown: boolean; state: string | null; claimsSavedTranscript: boolean; claimsUnsavedTranscript: boolean; priorTakeSaved: boolean;
}): Verdict {
    if (!o.shown) return { status: 'PASS', detail: 'no recovery notice was shown, so nothing is claimed about the left take' };
    if (o.state !== 'active_interrupted' && o.state !== 'finalized_pending_save') {
        return { status: 'FAIL', detail: `the recovery notice names an unknown state (${o.state ?? 'none'})` };
    }
    if (o.claimsSavedTranscript && !o.priorTakeSaved) return { status: 'FAIL', detail: 'the recovery notice claims a transcript was saved, but the left take was not' };
    if (o.claimsUnsavedTranscript && o.priorTakeSaved) return { status: 'FAIL', detail: 'the recovery notice says no transcript was saved, but the left take was saved' };
    return { status: 'PASS', detail: 'the recovery notice matches what the server holds for the left take' };
}

/** What a reopened page may say about a take its closing or refresh ended: still being checked, recovered, or not saved. */
export const INTERRUPTED_TOLD = '[data-testid="session-interrupted-checking"], [data-testid="session-closed-tab-saved"], [data-testid="session-recovery-actions"]';
/** Generous for a slow runner; the independent review saw nothing at all after a refresh. */
export const INTERRUPTED_TOLD_LIMIT_MS = 10_000;
/** The person is told at once that the take ended, not only once its recovery is decided. */
export function toldAtOnceVerdict(told: boolean): Verdict {
    return told ? { status: 'PASS', detail: 'the reopened page said at once that the last take was interrupted' }
        : { status: 'FAIL', detail: `the reopened page said nothing about the interrupted take within ${INTERRUPTED_TOLD_LIMIT_MS / 1_000} s` };
}

/** A muted microphone (independent review: about two minutes of silence without a word). The product waits 25 s after speech was last heard. */
export const MUTED_MIC_ROW = 'a muted microphone is said on screen and clears when sound returns';
export const MUTED_SHOWN_LIMIT_MS = 45_000;
/** The recording has 15 s of silence before it loops, so speech can take that long to come back. */
export const MUTED_CLEARED_LIMIT_MS = 30_000;
export function mutedMicVerdict(o: { mutedTracks: number; shownBefore: boolean; shownWhileMuted: boolean; clearedAfter: boolean }): Verdict {
    if (o.mutedTracks === 0) return { status: 'HOLD', detail: 'the test found no live microphone to mute' };
    if (o.shownBefore) return { status: 'FAIL', detail: 'the page said it could not hear anything while the person was speaking' };
    if (!o.shownWhileMuted) return { status: 'FAIL', detail: 'the microphone was muted and the page never said so' };
    if (!o.clearedAfter) return { status: 'FAIL', detail: 'the notice stayed after the microphone was heard again' };
    return { status: 'PASS', detail: 'the page said it could not hear anything while muted, and stopped saying it once sound returned' };
}
/** In-page: mute or unmute the live microphone tracks the app holds, as a headset switch does. Returns how many. */
export function setMicMutedInPage(muted: boolean): number {
    const streams = (window as unknown as { __rwtMicStreams__?: MediaStream[] }).__rwtMicStreams__ ?? [];
    const live = streams.flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === 'live');
    for (const track of live) track.enabled = !muted;
    return live.length;
}

/**
 * PO 2027-01-01: a microphone that sends no sound BEFORE recording begins (muted at the headset) left the page on "Getting
 * your mic ready…". The same first take is pressed with the microphone silenced: the page must say what to check, must not
 * record, and must begin by itself once sound arrives. No extra press, take or provider request.
 */
export const SILENT_START_ROW = 'no sound before recording is said on screen, and recording starts when sound arrives';
export const SILENT_START_TEXT = 'We can’t hear your microphone yet.';
/** How long the silenced page is watched after it spoke, to prove it has not begun recording. */
export const SILENT_START_WATCH_MS = 3_000;
export type SilentStart = { silenced: number; saw: 'notice' | 'recording' | 'neither'; recordedWhileSilent: boolean; startedAfter: boolean; noticeGone: boolean };
export function silentStartVerdict(o: SilentStart): Verdict {
    if (o.silenced === 0) return { status: 'HOLD', detail: 'the test found no microphone to silence, so a start with no sound was not exercised' };
    if (o.saw === 'recording' || o.recordedWhileSilent) return { status: 'FAIL', detail: 'the page began recording while the microphone sent no sound' };
    if (o.saw === 'neither') return { status: 'FAIL', detail: 'the microphone sent no sound before recording and the page never said so' };
    if (!o.startedAfter) return { status: 'FAIL', detail: 'recording did not begin by itself after sound returned' };
    if (!o.noticeGone) return { status: 'FAIL', detail: 'the notice stayed after recording began' };
    return { status: 'PASS', detail: 'the page said it could not hear the microphone, did not record, and began by itself once sound arrived' };
}
/**
 * PO 2027-01-01, last in J5.b: "Practice again?" pressed once with the microphone silenced, then the person leaves. Nothing may
 * record afterwards, and no later take may carry the repeat's link (the tab's intent is gone, the attempt has no take).
 */
export const CANCELLED_REPEAT_ROW = 'a repeat cancelled before recording records nothing and leaves no link';
/** How long the page reached by leaving is watched with sound returned: longer than the recording's 15.1 s of silence. */
export const CANCELLED_REPEAT_WATCH_MS = 20_000;
/** The tab's repeat link, as `practiceAgainIntent.ts` stores it. */
export const REPEAT_INTENT_KEY = 'speaksharp_practice_again_intent_v1';
export type CancelledRepeat = { saw: SilentStart['saw']; linked: boolean; arrived: boolean; recordingAfter: boolean; liveTracksAfter: number;
    linkAfter: boolean; newCompletedTakes: number | null; attemptHasTake: boolean | null };
export function cancelledRepeatVerdict(o: CancelledRepeat): Verdict {
    if (o.saw === 'recording') return { status: 'FAIL', detail: 'the repeat began recording while the microphone sent no sound' };
    if (o.saw === 'neither') return { status: 'FAIL', detail: 'the repeat waited for a silent microphone and the page never said so' };
    if (!o.arrived) return { status: 'FAIL', detail: 'the person could not leave while the repeat waited for sound' };
    if (o.recordingAfter || o.liveTracksAfter > 0) return { status: 'FAIL', detail: 'the microphone or a recording was still running after the person left' };
    if (o.linkAfter) return { status: 'FAIL', detail: 'the cancelled repeat left its link for the next take' };
    if (o.newCompletedTakes === null || o.attemptHasTake === null) return { status: 'HOLD', detail: 'the saved rows after the cancelled repeat could not be read' };
    if (o.newCompletedTakes > 0) return { status: 'FAIL', detail: 'the cancelled repeat saved a take' };
    if (o.attemptHasTake) return { status: 'FAIL', detail: 'the cancelled repeat is attached to a take' };
    if (!o.linked) return { status: 'HOLD', detail: 'the repeat was not linked to the earlier take, so losing its link was not exercised' };
    return { status: 'PASS', detail: 'the person left while the repeat waited for sound: nothing recorded, and no link was left for a later take' };
}
/**
 * In-page: recording has begun, or the page says it hears nothing, or neither yet. The app publishes RECORDING as soon as the engine
 * starts, before any sound arrives, so only the recorder on screen means a recording began (the same rule as `isRecording`).
 */
export function silentStartSeenInPage([text, bar]: readonly [string, string]): 'recording' | 'notice' | false {
    if (document.documentElement.getAttribute('data-runtime-state') === 'RECORDING' && document.querySelector(`[data-testid="${bar}"]`)) return 'recording';
    return [...document.querySelectorAll('[data-testid="status-message-text"]')].some((e) => e.textContent?.includes(text)) ? 'notice' : false;
}
/** In-page: every microphone stream the app holds or opens from now on is silent, until `endSilentMicInPage`. */
export function silenceMicInPage(): void {
    const w = window as unknown as { __rwtMicStreams__?: MediaStream[]; __rwtSilentMic__?: boolean };
    const mute = (s: MediaStream) => { for (const t of s.getAudioTracks()) t.enabled = false; };
    w.__rwtSilentMic__ = true;
    for (const s of w.__rwtMicStreams__ ?? []) mute(s);
    const media = navigator.mediaDevices;
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = (c) => open(c).then((s) => { if (w.__rwtSilentMic__) mute(s); return s; });
}
/** In-page: sound returns. Answers how many live tracks had been silenced. */
export function endSilentMicInPage(): number {
    const w = window as unknown as { __rwtMicStreams__?: MediaStream[]; __rwtSilentMic__?: boolean };
    w.__rwtSilentMic__ = false;
    const silent = (w.__rwtMicStreams__ ?? []).flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === 'live' && !t.enabled);
    for (const t of silent) t.enabled = true;
    return silent.length;
}

/**
 * The next take saves only itself: exactly one new row, completed, the one the page bound; and no row of the account is
 * left `active` (the abandoned take is closed, not orphaned).
 */
export function nextTakeOnlyItselfVerdict(before: readonly RowFacts[], after: readonly RowFacts[], nextId: string | null): Verdict {
    if (nextId === null) return { status: 'FAIL', detail: 'the next take bound no saved session' };
    const known = new Set(before.map((r) => r.id));
    const created = after.filter((r) => !known.has(r.id));
    if (created.length !== 1) return { status: 'FAIL', detail: `the next take created ${created.length} session rows` };
    if (created[0].id !== nextId) return { status: 'FAIL', detail: 'the new row is not the session the page bound' };
    if (created[0].status !== 'completed') return { status: 'FAIL', detail: `the next take is ${created[0].status ?? 'unreadable'}, not completed` };
    const orphans = after.filter((r) => r.status === 'active').length;
    if (orphans > 0) return { status: 'FAIL', detail: `${orphans} session row(s) are still active after the next take saved` };
    return { status: 'PASS', detail: 'the next take saved one new completed session and no take was left active' };
}

/**
 * Sam, #1662 RETURN (case 11, lease-before-model): on a cold device, ANY model work observed from before the first press
 * through its refusal — a model-asset request, any published status other than `download-required`, or that status at
 * refusal — means the lease did not decide first. A final snapshot alone cannot prove it (loading → download-required).
 */
export function modelWorkBeforeRefusal(o: { cold: boolean; modelRequests: number; statusHistory: readonly string[]; statusAtRefusal: string | null }): boolean {
    return o.cold && (o.modelRequests > 0 || o.statusHistory.some((s) => s !== 'download-required') || o.statusAtRefusal !== 'download-required');
}

/**
 * Sam, #1662 RETURN on f527a033 (item 6): every published model-status TRANSITION, in order. One MutationObserver callback
 * can carry several records, so reading the current attribute once per batch loses `loading → download-required`. Each
 * record's `oldValue` is the value BEFORE it, so the value after record i is record i+1's `oldValue` (the current value
 * after the last). Self-contained: it runs in the page (`page.evaluate(installModelStatusHistory)`), and the unit test drives
 * the same function through a real MutationObserver.
 */
export function installModelStatusHistory(): void {
    const w = window as unknown as { __rwtModelStatusHistory__?: string[] };
    const history: string[] = [];
    w.__rwtModelStatusHistory__ = history;
    const root = document.documentElement;
    new MutationObserver((records) => {
        records.forEach((_record, i) => {
            const after = i + 1 < records.length ? records[i + 1].oldValue : root.getAttribute('data-model-status');
            history.push(after ?? 'absent');
        });
    }).observe(root, { attributes: true, attributeFilter: ['data-model-status'], attributeOldValue: true });
}

/** Two tabs: the second tab is refused truthfully, starts no engine, and the first tab keeps recording. */
export function secondTabBlockedVerdict(o: { refusalCopyShown: boolean; tabB: TabState; tabA: TabState }): Verdict {
    if (!o.refusalCopyShown) return { status: 'FAIL', detail: 'the second tab was not told why it could not record' };
    if (recordingNow(o.tabB)) return { status: 'FAIL', detail: 'the refused tab started recording or opened the microphone' };
    if (!recordingNow(o.tabA) || o.tabA.liveTracks === 0) return { status: 'FAIL', detail: 'the first tab stopped recording when the second was refused' };
    return { status: 'PASS', detail: 'the second tab was refused truthfully with no engine or microphone, and the first kept recording' };
}

/**
 * #1593 case 11 (Sam RETURNs on c8e5d59f / 04920bce / the 16:15 pre-gesture tail) — ONE OBSERVATION WINDOW PER PAGE, opened
 * inside the page before the first press and kept open THROUGH the explicit take-over gesture. While open it records, with
 * in-page times, every published runtime-state and model-status value (MutationObserver with old values; reads drain
 * undelivered records with takeRecords) starting with the value at open, every microphone track live at open that is
 * stopped or ends, and the page's acquisitions. The refusal window ends at the take-over gesture itself:
 * - on B, `armTakeoverGesture` installs a capture-phase listener in B's own realm that, at the trusted take-over click,
 *   marks the exact index of each history — so B's refusal portion is cut by the event, not by a later read;
 * - on A, each entry is split at B's gesture time mapped into A's clock (measured, crossRealmBoundary) and bracketed by A's
 *   own heartbeat; an entry that cannot be placed on one side is uncertain (HOLD).
 * Post-take-over activity (B recording, A displaced) is therefore never absorbed into the refusal window, and there is no
 * unobserved tail between the reads and the gesture. The window lives in the page's own JS realm, so a replaced document
 * has none — `token: null`, a lost observation. Self-contained page functions; the unit tests drive them in jsdom.
 */
export type ObservationClose = {
    /** The token given at open, read from THIS document — null when the document has no open window (replaced or never opened). */
    token: string | null;
    /** How the refusal portion was cut: at B's take-over gesture, at a time boundary (A), or not at all (whole window). */
    boundary: 'gesture' | 'time' | 'none';
    /** An entry fell within the margin of a time boundary: which side it belongs to is unknown. */
    boundaryUncertain: boolean;
    /** When B's take-over gesture was marked (in-page wall clock, ms); null when no gesture was marked. */
    gestureAt: number | null;
    /** The value at OPEN first, then every published value up to the boundary. */
    runtimeTransitions: string[];
    /** The last runtime value inside the portion (the current value when not cut). */
    runtimeNow: string | null;
    modelTransitions: string[];
    modelNow: string | null;
    /** Audio acquisitions started inside the portion; null when the page's counter is unavailable. */
    micAcquisitionsSinceOpen: number | null;
    /** Tracks live at open that were stopped or ended inside the portion. */
    tracksStoppedSinceOpen: number;
    /** Audio tracks live when the window OPENED. */
    liveTracksAtOpen: number;
    /** Current live tracks and recorder (meaningful only for an uncut window). */
    liveTracks: number;
    recorderVisible: boolean;
};

/**
 * Sam (delayed-observation RETURN on 21c8a9d9): the cross-realm clock mapping is MEASURED, not assumed. Each realm's clock is
 * read through a host round trip: `page.evaluate(Date.now)` returns a value taken between the host's `t0` and `t1`, so the
 * realm's offset from the host is `now − (t0 + t1) / 2` within ± (t1 − t0) / 2. The best (tightest) of three samples is kept.
 * An unreadable clock is a lost observation (HOLD). Delivery delay is bounded separately, by each realm's heartbeat.
 */
export type RealmClock = { offset: number; error: number };

export async function measureRealmClock(page: { evaluate: (fn: () => number) => Promise<number> }, now: () => number = Date.now): Promise<RealmClock | null> {
    let best: RealmClock | null = null;
    for (let i = 0; i < 3; i += 1) {
        const t0 = now();
        let realm: number;
        try { realm = await page.evaluate(() => Date.now()); } catch { return null; }
        const t1 = now();
        const sample = { offset: realm - (t0 + t1) / 2, error: (t1 - t0) / 2 };
        if (!best || sample.error < best.error) best = sample;
    }
    return best;
}

/**
 * B's gesture time mapped into A's clock, with the margin the two measurements actually support (each realm's offset error,
 * plus 1 ms for each realm's whole-millisecond clock). Never a universal constant.
 */
export function crossRealmBoundary(gestureAtB: number, clockA: RealmClock, clockB: RealmClock): { until: number; marginMs: number } {
    return { until: gestureAtB - clockB.offset + clockA.offset, marginMs: clockA.error + clockB.error + 2 };
}

/**
 * Sam (case-11 delayed-observation RETURN on 21c8a9d9): the page's own heartbeat while a window is open. An observer record
 * is delivered at the end of the task that made the mutation, so it is always delivered BEFORE the next tick task runs:
 * an entry at or before the last tick ≤ the boundary is proven earlier, one after the first tick > the boundary proven
 * later, and anything between those ticks (a task straddling the boundary, a stalled loop) is uncertain.
 */
export const OBSERVATION_TICK_MS = 10;

export function openObservationWindow(arg: { token: string; recorderTestId: string; tickMs?: number }): boolean {
    type Track = { readyState: string; stop: () => void; addEventListener: (t: string, f: () => void) => void };
    const w = window as unknown as Record<string, unknown>;
    const root = document.documentElement;
    const openedAt = Date.now();
    const streams = (w.__rwtMicStreams__ as { getAudioTracks: () => Track[] }[] | undefined) ?? [];
    const log = w.__rwtMicAcquisitionLog__ as unknown[] | undefined;
    // Sam RETURN on 04920bce: the opening state is evidence too.
    const runtime: string[] = [root.getAttribute('data-runtime-state') ?? 'absent'];
    const runtimeAt: number[] = [openedAt];
    const model: string[] = [root.getAttribute('data-model-status') ?? 'absent'];
    const modelAt: number[] = [openedAt];
    const stopped = new Map<Track, number>();
    const openTracks = streams.flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === 'live');
    for (const track of openTracks) {
        const stop = track.stop.bind(track);
        track.stop = () => { if (!stopped.has(track)) stopped.set(track, Date.now()); stop(); };
        track.addEventListener('ended', () => { if (!stopped.has(track)) stopped.set(track, Date.now()); });
    }
    const record = (records: MutationRecord[]): void => {
        const at = Date.now();
        records.forEach((r, i) => {
            const name = r.attributeName ?? '';
            const next = records.slice(i + 1).find((x) => x.attributeName === name);
            const after = next ? next.oldValue : root.getAttribute(name);
            if (name === 'data-runtime-state') { runtime.push(after ?? 'absent'); runtimeAt.push(at); } else { model.push(after ?? 'absent'); modelAt.push(at); }
        });
    };
    const observer = new MutationObserver(record);
    observer.observe(root, { attributes: true, attributeFilter: ['data-runtime-state', 'data-model-status'], attributeOldValue: true });
    const ticks: number[] = [openedAt];
    const heartbeat = setInterval(() => { ticks.push(Date.now()); }, arg.tickMs ?? 10);
    w.__rwtObservationWindow__ = {
        token: arg.token, recorderTestId: arg.recorderTestId, openedAt, runtime, runtimeAt, model, modelAt, stopped, openTracks, observer, record,
        liveTracksAtOpen: openTracks.length, acquisitionsAtOpen: log ? log.length : null, gesture: null, ticks, heartbeat,
    };
    return true;
}

/**
 * On B, immediately before the take-over press: the FIRST trusted click from now on marks the end of the refusal window at
 * that event, in B's own realm (pending observer records drained first). `acceptUntrusted` exists only for jsdom tests.
 */
export function armTakeoverGesture(arg: { acceptUntrusted?: boolean } = {}): boolean {
    const w = window as unknown as Record<string, unknown>;
    const win = w.__rwtObservationWindow__ as {
        runtime: string[]; model: string[]; stopped: Map<unknown, number>; openTracks: { readyState: string }[]; observer: MutationObserver;
        record: (r: MutationRecord[]) => void; gesture: unknown;
    } | undefined;
    if (!win) return false;
    const onClick = (event: Event): void => {
        if (win.gesture || (!event.isTrusted && !arg.acceptUntrusted)) return;
        win.record(win.observer.takeRecords());
        const at = Date.now();
        for (const track of win.openTracks) if (track.readyState !== 'live' && !win.stopped.has(track)) win.stopped.set(track, at);
        const log = w.__rwtMicAcquisitionLog__ as unknown[] | undefined;
        win.gesture = { at, runtime: win.runtime.length, model: win.model.length, acquisitions: log ? log.length : null };
        document.removeEventListener('click', onClick, true);
    };
    document.addEventListener('click', onClick, true);
    return true;
}

export function closeObservationWindow(arg: { until?: number; marginMs?: number } = {}): ObservationClose {
    type Track = { readyState: string };
    const w = window as unknown as Record<string, unknown>;
    const root = document.documentElement;
    const win = w.__rwtObservationWindow__ as {
        token: string; recorderTestId: string; openedAt: number; runtime: string[]; runtimeAt: number[]; model: string[]; modelAt: number[];
        stopped: Map<Track, number>; openTracks: Track[]; observer: MutationObserver; record: (r: MutationRecord[]) => void;
        acquisitionsAtOpen: number | null; liveTracksAtOpen: number;
        gesture: { at: number; runtime: number; model: number; acquisitions: number | null } | null;
        ticks: number[]; heartbeat: ReturnType<typeof setInterval>;
    } | undefined;
    const streams = (w.__rwtMicStreams__ as { getAudioTracks: () => Track[] }[] | undefined) ?? [];
    const liveTracks = streams.flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === 'live').length;
    const recorderVisible = win ? document.querySelector(`[data-testid="${win.recorderTestId}"]`) !== null : false;
    if (!win) {
        return { token: null, boundary: 'none', boundaryUncertain: false, gestureAt: null, runtimeTransitions: [], runtimeNow: root.getAttribute('data-runtime-state'),
            modelTransitions: [], modelNow: root.getAttribute('data-model-status'), micAcquisitionsSinceOpen: null, tracksStoppedSinceOpen: 0, liveTracksAtOpen: 0, liveTracks, recorderVisible };
    }
    win.record(win.observer.takeRecords());
    win.observer.disconnect();
    clearInterval(win.heartbeat);
    const now = Date.now();
    for (const track of win.openTracks) if (track.readyState !== 'live' && !win.stopped.has(track)) win.stopped.set(track, now);
    const log = w.__rwtMicAcquisitionLog__ as unknown[] | undefined;
    const marks = (w.__rwtMicAcquisitions__ as number[] | undefined) ?? null;
    delete w.__rwtObservationWindow__;
    const last = (xs: string[]) => (xs.length ? xs[xs.length - 1] : null);
    const unknownCounter = win.acquisitionsAtOpen === null || !log;
    if (win.gesture) {
        const g = win.gesture;
        const runtime = win.runtime.slice(0, g.runtime);
        const model = win.model.slice(0, g.model);
        return {
            token: win.token, boundary: 'gesture', boundaryUncertain: false, gestureAt: g.at, runtimeTransitions: runtime, runtimeNow: last(runtime),
            modelTransitions: model, modelNow: last(model),
            micAcquisitionsSinceOpen: unknownCounter || g.acquisitions === null ? null : g.acquisitions - (win.acquisitionsAtOpen as number),
            tracksStoppedSinceOpen: [...win.stopped.values()].filter((t) => t <= g.at).length, liveTracksAtOpen: win.liveTracksAtOpen, liveTracks, recorderVisible,
        };
    }
    if (arg.until !== undefined) {
        const until = arg.until;
        const margin = arg.marginMs ?? 0;
        // The heartbeat brackets the boundary: entries delivered between the last tick at/before it and the first tick
        // after it may come from a task that straddled it (a delayed delivery) — uncertain, never assigned.
        const lastTickBefore = Math.max(...win.ticks.filter((t) => t <= until - margin), Number.NEGATIVE_INFINITY);
        const afterTicks = win.ticks.filter((t) => t > until + margin);
        const firstTickAfter = afterTicks.length ? Math.min(...afterTicks) : Number.POSITIVE_INFINITY;
        let uncertain = false;
        const side = (t: number): 'before' | 'after' => {
            if (t <= lastTickBefore) return 'before';
            if (t > firstTickAfter) return 'after';
            uncertain = true;
            return 'after';
        };
        const runtime = win.runtime.filter((_v, i) => i === 0 || side(win.runtimeAt[i]) === 'before');
        const model = win.model.filter((_v, i) => i === 0 || side(win.modelAt[i]) === 'before');
        const stoppedBefore = [...win.stopped.values()].filter((t) => side(t) === 'before').length;
        // Acquisition times: the counter's own marks since open (no marks = unknown).
        const acquisitions = marks === null ? null : marks.filter((t) => t >= win.openedAt && side(t) === 'before').length;
        return {
            token: win.token, boundary: 'time', boundaryUncertain: uncertain, gestureAt: null, runtimeTransitions: runtime, runtimeNow: last(runtime),
            modelTransitions: model, modelNow: last(model), micAcquisitionsSinceOpen: unknownCounter ? null : acquisitions,
            tracksStoppedSinceOpen: stoppedBefore, liveTracksAtOpen: win.liveTracksAtOpen, liveTracks, recorderVisible,
        };
    }
    return {
        token: win.token, boundary: 'none', boundaryUncertain: false, gestureAt: null, runtimeTransitions: win.runtime.slice(), runtimeNow: root.getAttribute('data-runtime-state'),
        modelTransitions: win.model.slice(), modelNow: root.getAttribute('data-model-status'),
        micAcquisitionsSinceOpen: unknownCounter ? null : log.length - (win.acquisitionsAtOpen as number),
        tracksStoppedSinceOpen: win.stopped.size, liveTracksAtOpen: win.liveTracksAtOpen, liveTracks, recorderVisible,
    };
}

/**
 * #1593 case 11 (Sam's 13:13 ACCEPT of PM 9fc69b51; RETURNs on c8e5d59f / 04920bce / the 16:15 tail): the lease refusal is
 * judged over its WHOLE window — from the opening state before the first press up to the explicit take-over gesture —
 * from each page's own continuous observation cut at that gesture (B: the event itself; A: B's gesture time). Model work,
 * any B microphone acquisition or track, B recording, or ANY interruption of A before the gesture fails it. A lost
 * observation (no window in the current document, an unavailable counter, no marked gesture) or an A entry at the
 * boundary is HOLD, never zero activity. The take-over itself is judged separately (takeOverVerdict).
 */
export type LeaseRefusalWindow = {
    /** Both windows opened and closed in the SAME documents and the take-over gesture was armed. */
    observed: boolean;
    refusalCopyShown: boolean;
    cold: boolean;
    /** Model-asset requests on B up to the take-over press (network level). */
    modelRequests: number;
    /** B's window, cut at its own take-over gesture. */
    b: ObservationClose;
    /** A's window, cut at B's gesture time. */
    a: ObservationClose;
};

export function leaseRefusalWindowVerdict(w: LeaseRefusalWindow): Verdict {
    if (!w.observed || w.a.token === null || w.b.token === null || w.a.micAcquisitionsSinceOpen === null || w.b.micAcquisitionsSinceOpen === null
        || w.b.boundary !== 'gesture' || w.a.boundary !== 'time') {
        return { status: 'HOLD', detail: 'the refused window was not observed continuously up to the take-over gesture in the same documents, so no refusal is claimed' };
    }
    if (w.a.boundaryUncertain) return { status: 'HOLD', detail: 'the first tab changed at the take-over boundary, so which window it belongs to is unknown' };
    if (!w.refusalCopyShown) return { status: 'FAIL', detail: 'the second tab was not told why it could not record' };
    if (modelWorkBeforeRefusal({ cold: w.cold, modelRequests: w.modelRequests, statusHistory: w.b.modelTransitions, statusAtRefusal: w.b.modelNow })) {
        return { status: 'FAIL', detail: 'model preparation happened while the account lease was refusing the device' };
    }
    if (w.b.micAcquisitionsSinceOpen > 0 || w.b.liveTracksAtOpen > 0) return { status: 'FAIL', detail: 'the refused device asked for the microphone during the refusal' };
    if (w.b.runtimeTransitions.some((s) => s === 'RECORDING')) return { status: 'FAIL', detail: 'the refused tab started recording or opened the microphone' };
    // A re-publishing RECORDING is not an interruption; any other value before the gesture is. The opening value is the
    // first entry, so A must already be RECORDING with a live track when the window opens.
    const interrupted = w.a.runtimeTransitions.some((s) => s !== 'RECORDING') || w.a.tracksStoppedSinceOpen > 0 || w.a.micAcquisitionsSinceOpen > 0;
    if (interrupted || w.a.runtimeTransitions.length === 0 || w.a.liveTracksAtOpen === 0) {
        return { status: 'FAIL', detail: 'the first tab did not record continuously while the second was refused' };
    }
    return { status: 'PASS', detail: 'refused truthfully up to the take-over gesture: no model work, no microphone on the refused device, and the first tab recorded without interruption' };
}

/** The explicit take-over moves the ONE engine: B records, A stops, lets go of its microphone and says why. */
export function takeOverVerdict(o: { tabA: TabState; tabB: TabState; displacedCopyShown: boolean }): Verdict {
    if (!recordingNow(o.tabB) || o.tabB.liveTracks === 0) return { status: 'FAIL', detail: 'the take-over did not start recording in the second tab' };
    if (recordingNow(o.tabA)) return { status: 'FAIL', detail: 'the displaced tab is still recording or holds a live microphone track' };
    if (!o.displacedCopyShown) return { status: 'FAIL', detail: 'the displaced tab did not say another device took over' };
    return { status: 'PASS', detail: 'exactly one engine: the second tab records, and the displaced tab stopped and said why' };
}

/** Private never reaches Cloud STT, in any tab, at any step. */
export function noCloudVerdict(cloudRequests: number): Verdict {
    return cloudRequests === 0
        ? { status: 'PASS', detail: 'no Cloud STT request was made from any tab' }
        : { status: 'FAIL', detail: `${cloudRequests} Cloud STT request(s) were made during a Private take` };
}

/** After the take-over: the taking-over tab's take is completed, the displaced take was closed (saved), none is active. */
export function takeOverRowsVerdict(rows: readonly RowFacts[], displacedId: string | null, takeOverId: string | null): Verdict {
    if (takeOverId === null) return { status: 'FAIL', detail: 'the taking-over tab bound no saved session' };
    if (displacedId === takeOverId) return { status: 'FAIL', detail: 'the displaced and taking-over tabs bound the same saved session instead of distinct takes' };
    const own = rows.find((r) => r.id === takeOverId);
    if (own?.status !== 'completed') return { status: 'FAIL', detail: 'the taking-over tab\'s take is not completed' };
    const orphans = rows.filter((r) => r.status === 'active').length;
    if (orphans > 0) return { status: 'FAIL', detail: `${orphans} session row(s) are still active after both tabs stopped` };
    if (displacedId === null) return { status: 'FAIL', detail: 'the displaced take said it was being saved, but no saved session was bound' };
    if (rows.find((r) => r.id === displacedId)?.status !== 'completed') return { status: 'FAIL', detail: 'the displaced take was not saved' };
    return { status: 'PASS', detail: 'both takes are saved and completed, and no take was left active' };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Nightly audit Dec 23 (#11, #8): J5.b's cold first press and left take, the return press, J5.c's close and the mid-take point.
// ---------------------------------------------------------------------------------------------------------------------------

/** J5.b's own row for the cold first press (it was a throw recorded only as "scenario execution"). */
export const COLD_FIRST_PRESS_ROW = 'cold first press keeps the mic disabled while the model loads';
/** What the cold press's in-page probe returned first: recording, loading with the control disabled or enabled, or nothing. */
export type ColdTransition = 'recording' | 'loading-disabled' | 'loading-enabled' | null;
/**
 * J5.b (#11): on a cold model the ONE Download & start press must leave the capture control disabled while the model loads.
 * Enabled while loading FAILs. A warm first press (`mic-start`), a loading state too brief to sample (recording seen first) or
 * no observation at all HOLDs: the #11 check was not exercised, which is never a pass.
 */
export function coldFirstPressVerdict(o: { pressed: string | null; transition: ColdTransition }): Verdict {
    if (o.pressed !== 'mic-download') return { status: 'HOLD', detail: 'the first press was not a cold Download & start, so the loading state was not exercised' };
    if (o.transition === 'loading-enabled') return { status: 'FAIL', detail: 'the mic control stayed enabled while the private model was loading' };
    if (o.transition === 'loading-disabled') return { status: 'PASS', detail: 'while the private model loaded after the one cold press, the mic control was disabled' };
    if (o.transition === 'recording') return { status: 'HOLD', detail: 'recording began before a loading state could be sampled, so the disabled control was not observed' };
    return { status: 'HOLD', detail: 'neither loading nor recording was observed within the probe window' };
}

/** The Short Stop floor (product rule: a take under 5 s is discarded, so a saved take is at least 5 s). */
export const SAVED_TAKE_MIN_SECONDS = 5;
/**
 * J5.b "leaving saved the left take" (#8): exactly one completed row, AND its saved duration lies within [5 s, first press → leave]
 * (whole seconds, so the bound is the ceiling of that span) and it holds words. A 0-word or wrong-length completed row FAILs;
 * an unmeasured press → leave span HOLDs.
 */
export function leftTakeValuesVerdict(o: { savedOnce: boolean; duration: unknown; totalWords: unknown; pressToLeaveMs: number | null }): Verdict {
    if (!o.savedOnce) return leftTakeSavedVerdict(false);
    if (o.pressToLeaveMs === null || !Number.isFinite(o.pressToLeaveMs) || o.pressToLeaveMs <= 0) {
        return { status: 'HOLD', detail: 'the time from the first press to the leave was not measured, so the saved duration cannot be bounded' };
    }
    if (typeof o.duration !== 'number' || !Number.isFinite(o.duration)) return { status: 'FAIL', detail: 'the left take\'s completed row holds no duration' };
    if (o.duration < SAVED_TAKE_MIN_SECONDS) return { status: 'FAIL', detail: `the left take saved ${o.duration} s, under the ${SAVED_TAKE_MIN_SECONDS} s floor` };
    const ceiling = Math.ceil(o.pressToLeaveMs / 1000);
    if (o.duration > ceiling) return { status: 'FAIL', detail: `the left take saved ${o.duration} s, longer than the ${ceiling} s from the first press to the leave` };
    if (!Number.isSafeInteger(o.totalWords) || (o.totalWords as number) <= 0) return { status: 'FAIL', detail: 'the left take\'s completed row holds no words' };
    return { status: 'PASS', detail: 'the take the person left holds one completed row on the server, with words and a duration within the time it recorded' };
}

/** What the return probe saw at the first moment a capture control was enabled (null: none became enabled in the bound). */
export type ReturnControlProbe = { control: 'mic-start' | 'mic-download'; status: string | null } | null;
/**
 * J5.b/J5.c return press (#11), pressed WITHOUT waiting for the engine first: the first enabled capture control must not be
 * enabled while `data-model-status` is `loading` (FAIL: a false ready). No control enabled within the bound FAILs (the person has
 * nothing to press). Otherwise PASS; whether the press then records or says why is `returnStartVerdict`'s.
 */
export function returnControlProbeVerdict(p: ReturnControlProbe): Verdict {
    if (p === null) return { status: 'FAIL', detail: 'no Start control became enabled on the return within the bound' };
    if (p.status === 'loading') return { status: 'FAIL', detail: `${p.control} was enabled while the private model was still loading` };
    return { status: 'PASS', detail: `the return offered ${p.control} only once the model status was ${p.status ?? 'unpublished'}` };
}

/** The worse of two verdicts (FAIL over HOLD over PASS); the first's detail wins a tie. */
export function worseVerdict(a: Verdict, b: Verdict): Verdict {
    const rank = { PASS: 0, HOLD: 1, FAIL: 2 } as const;
    return rank[b.status] > rank[a.status] ? b : a;
}

/**
 * J5.c "leaving mid-recording releases the microphone" on the close-tab path: the tab must close AND the product must have asked
 * before leaving a live recording (App.tsx always prevents an unconfirmed `beforeunload` while recording). A close with no
 * leave prompt FAILs (today's check passed on the close event alone).
 */
export function closeTabReleaseVerdict(o: { tabClosed: boolean; leavePrompt: boolean }): Verdict {
    if (!o.leavePrompt) return { status: 'FAIL', detail: 'the product did not ask before the tab holding a live recording closed' };
    if (!o.tabClosed) return { status: 'FAIL', detail: 'the tab did not close after the person chose Leave' };
    return { status: 'PASS', detail: 'the product asked before leaving the live recording, and the tab closed, ending its document and every microphone track it held' };
}

/** The mid-take point: recording, a non-empty draft, and at least this long since the recording was seen to start. */
export const MID_TAKE_MIN_MS = 5_500;
export const MID_TAKE_CAP_MS = 30_000;
/**
 * Replaces J5.b/J5.c's fixed 8 s: the take is RECORDING, its draft transcript already shows a word, and at least 5.5 s have passed
 * since recording was seen (past the 5 s Short Stop floor). Pure: the spec polls the page and its own clock until this holds or
 * `MID_TAKE_CAP_MS` passes.
 */
export function midTakeReached(o: { runtimeState: string | null; draftHasWord: boolean; sinceRecordingMs: number }): boolean {
    return o.runtimeState === 'RECORDING' && o.draftHasWord && o.sinceRecordingMs >= MID_TAKE_MIN_MS;
}

/** Runs IN THE PAGE (uses nothing outside itself): the published runtime state and whether the live draft shows a word yet. */
export function liveDraftInPage(): { runtimeState: string | null; draftHasWord: boolean } {
    const draft = document.querySelector('[data-testid="live-transcript"]')?.textContent ?? '';
    return { runtimeState: document.documentElement.getAttribute('data-runtime-state'), draftHasWord: /[\p{L}\p{N}]/u.test(draft) };
}

/**
 * Runs IN THE PAGE: the first capture control that is enabled right now, with the model status read in the same task, or false.
 * Used as a `waitForFunction` predicate, so the first enabled moment is caught with the status it had then.
 */
export function enabledCaptureControlInPage(): { control: 'mic-start' | 'mic-download'; status: string | null } | false {
    for (const id of ['mic-start', 'mic-download'] as const) {
        const el = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
        if (el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0) {
            return { control: id, status: document.documentElement.getAttribute('data-model-status') };
        }
    }
    return false;
}
