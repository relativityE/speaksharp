/**
 * RWT R2 (row 16) — leaving a recording and coming back, and one account in two tabs, on the deployed product.
 *
 * Nothing is intercepted: these are the person's own actions on a real Private take.
 *  - navigate away: Products → Focus Points mid-recording, then back to Open Mic;
 *  - close the tab: the tab is closed mid-recording (the browser's "Leave site?" is answered Leave), then Open Mic is
 *    opened in a new tab of the same browser;
 *  - two tabs (#1476): tab B presses Start while tab A records, then presses Start again to take over.
 * Each return must leave no live microphone or stuck recording, tell the truth about the abandoned take, and let the
 * next take save only itself with no take left `active` on the server. Private never reaches Cloud STT. Receipts are
 * content-free. Preparation only: execution requires a fresh release-bound RWT authorization.
 */
import { readdirSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { BrowserContext, Dialog, Page, Request, TestInfo } from '@playwright/test';
import { test, expect } from './helpers/rwtProductionTest';
import { CheckpointReached, leaseGoneForCheckpoint, leftTakeSettledForCheckpoint, stopAtCheckpoint } from './helpers/rwtCheckpointStop';
import { cleanupRunOwnedAccount } from './helpers/runOwnedCleanup';
import { routeVercelBypass } from './helpers/deployedLiveTest';
import { applyRwtIdentity, rwtIdentityFor, rwtPageReady } from './helpers/rwtBrowserIdentity';
import { labelTestVisits } from './helpers/rwtTestVisit';
import {
    AnalyticsTap, RWT_ACCOUNT_PREFIX, RwtReceipt, installMicAcquisitionCounter, loadRwtFixture, micAcquisitions, rwtLaunchArgs,
    signOutThroughProduct, suppressPageSnapshot, telemetryClassRows,
    stopOnPrivateModelStartFailure,
} from './helpers/rwtJourney';
import { flatTabState, isRecording, observeCloudStt, persistedId, tabState } from './helpers/rwtPageState';
import { markBeforeLeave, waitForLeaveDestinationReady } from './helpers/rwtLeaveDestinationReady';
import { RECORDER_BAR } from '../helpers/micControls';
import { waitForAppVisibleReady } from '../e2e/helpers';
import { type RunOwner, prepareRunOwnedAccount } from './helpers/rwtDisposableAccount';
import { bindReadbackJourneys } from './helpers/rwtOracles';
import { CoachingGenerationTap } from './helpers/coachingGenerationTap';
import { coachingRequestBudgetRow } from './helpers/rwtCoachingCollector';
import { FINALIZE_SETTLE_MS, FinalizationSteps, OwnedCleanup, aliveReceipt, finalizeOwnedCleanup, JourneyFinalizer, armWatchdog, planPageClose, watchProfileFor } from './helpers/rwtWatchdog';
import { HarnessParityTap, type StartPressBudget } from './helpers/rwtHarnessParity';
import { openProductsItem } from './helpers/productsMenu';
import type { RecoveryRead } from './helpers/rwtRecoveryFence1593';
import {
    type FenceCaptures, type RecoveryDb, SessionCreateBinding, readBaselineRows, readRecording, readSnapshot, recoveryFenceRow,
} from './helpers/rwtRecoveryCapture';
import {
    preparePrivateModelIfPrompted, pressCaptureControl, selectBenchmarkMode, startBenchmarkRecording, stopBenchmarkRecording,
    waitForPrivateEngineReady,
} from './helpers/benchmark-utils';
import {
    ABANDON_SUITE, type AbandonVariant, BLOCKED_COPY, DISPLACED_COPY, type RowFacts, SAME_BROWSER_TAB_COPY,
    TWO_TAB_SUITE, answerLeaveDialog, classifyRecoveryClaim, leavePromptVerdict, leftTakeSavedOnce, newLeaveDialogs, newRowsSince, priorTakeSaved, noCloudVerdict, recoveryNoticeVerdict, releasedVerdict,
    LEASE_LIVENESS_MS, LEASE_RECOVERY_MARGIN_MS, type ReturnEntry, type ReturnEntryFacts, type StartRefusalCopy,
    type ClosedTabRecoveryFacts, type RecoveryCharge, type RecoveryRowFacts, COMPLETED_ONLY_FILTER, RECOVERY_ROW_COLUMNS, closedTabNoticeExact,
    type ClosedTabReplacementHistory, closedTabReplacementHistoryVerdict,
    closedTabRecoveryVerdict, emptyClosedTabRecoveryFacts, isStorageWrite, lateRetrySaveVerdict, leftTakeIdOf, type LeftTakeBinding, neverReturnVerdict, recoveryEnforcementOf, recoveryRowOf, recoveryRowsSince,
    type ColdTransition, coldFirstPressVerdict, leftTakeValuesVerdict, type ReturnControlProbe, returnControlProbeVerdict,
    worseVerdict, closeTabReleaseVerdict, MID_TAKE_CAP_MS, midTakeReached, liveDraftInPage, enabledCaptureControlInPage,
    CANCELLED_REPEAT_WATCH_MS, REPEAT_INTENT_KEY, type SilentStart, cancelledRepeatVerdict,
    SILENT_START_TEXT, SILENT_START_WATCH_MS, endSilentMicInPage, silenceMicInPage, silentStartSeenInPage, silentStartVerdict,
    INTERRUPTED_TOLD, INTERRUPTED_TOLD_LIMIT_MS, MUTED_CLEARED_LIMIT_MS, MUTED_SHOWN_LIMIT_MS, mutedMicVerdict, setMicMutedInPage, toldAtOnceVerdict,
    addCompletedTakeIds, installModelStatusHistory, leaseRefusalWindowVerdict, openObservationWindow, closeObservationWindow, armTakeoverGesture, measureRealmClock, crossRealmBoundary, type ObservationClose, refreshCompletedTakeIds, returnStartVerdict, takeOverRowsVerdict, takeOverVerdict, pressPrivateStartForLease,
} from './helpers/rwtAbandonTakeover';
import { type InterruptedItemRead, interruptedItemInPage, interruptedShownVerdict } from './helpers/rwtInterruptedShown';
import { type HomeResumeRead, homeResumeInPage, homeResumeVerdict } from './helpers/rwtHomeResume';
import { DISPLACED_FENCE_COLUMNS, type FenceRowRead, LOCAL_TAB_LOCK_COPY, displacedFenceVerdict, sameBrowserRefusedVerdict } from './helpers/rwtTwoPlaces';
import {
    ADMISSION_TEST_ID, AUTH_LOGOUT_PATH, AUTH_TOKEN_PATH, CLOSE_RPC, LAPSE_MARGIN_MS, OCCUPIED_COPY, SLOT_DEADLINE_MS, ONE_INSTANCE_META_KEY, ONE_INSTANCE_SUITE, OPEN_RPC,
    RENEW_RPC, SAME_BROWSER_COPY, type RefusalObservation, type RpcRead, type StartedObservation, type Verdict as OneInstanceVerdict,
    REQUEST_FAILED, REVOKED_SESSION_CODES, openLedger, type PriorLoginProbe, admittedAfterCloseVerdict, enforcementOf, readRpc, refusedAtBoundaryVerdict,
    requestInstance, sameBrowserTabVerdict, serverSignOutVerdict, staysSignedInVerdict, otherDeviceEntersAfterClose,
    type G0View, type G0ViewFacts, type InstanceCall, HANDOFF_RPC, g0Looks, INSTANCE_TRACE_CAP, RELEASE_RPC, type G0Wait, bodyTimedOut, captureG0Decision, newestOpen, settleG0Trace, settleWithin, requestHandoffTarget, requestLogin,
    type G0PageKind, g0PageKind, g0UnansweredLeave,
    otherWindowKeepsChoiceVerdict, signOutLanded,
} from './helpers/rwtOneInstance';
import { reopenSavedTake } from './helpers/rwtAdverseJourney';
import { clarityDetailInPage, legacyClarityDetailVerdict } from './helpers/rwtLegacyClarityDetail';
import { reviewReopenVerdict, savedTranscriptDigest } from './helpers/rwtAdverseRecovery';
import {
    type CardRowRead, type SavedRow, type StatRead, reviewCardRowsInPage, reviewShownValuesVerdict, savedRowForTake, savedStatCardsInPage, savedStatsShownVerdict,
} from './helpers/rwtSaveRetryAttempts';
import {
    ABANDON_TWO_PLACES_CONSENT_MODE, captureConsentGate, coachingMaximumForConsent, settleFixedConsentOnPractice, type CaptureConsentGate, type ChoiceClient, type ConsentRowRecorder,
    PRACTICE_PRIVACY_PROMPT, ownerChoiceStillRecorded,
} from './helpers/rwtPracticeConsent';

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = SUPABASE_URL && SERVICE_ROLE
    ? createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;
const fixture = loadRwtFixture('open_mic_tts');

/**
 * Audit Dec 23: J5.b/J5.c's former fixed 8 s mid-take wait ("long enough to pass the 5 s no-persist guard, short enough that the
 * take is still mid-speech when it is left"), as a condition — RECORDING, the live draft shows a word, and at least 5.5 s since
 * recording was seen (`midTakeReached`), polled every 250 ms up to `capMs`. Returns whether it was reached and when.
 */
async function waitForMidTake(page: Page, recordingSeenAt: number, capMs: number): Promise<{ reached: boolean; atMs: number }> {
    for (;;) {
        const read = await page.evaluate(liveDraftInPage).catch(() => null);
        const sinceRecordingMs = Date.now() - recordingSeenAt;
        if (read && midTakeReached({ ...read, sinceRecordingMs })) return { reached: true, atMs: sinceRecordingMs };
        if (sinceRecordingMs >= capMs) return { reached: false, atMs: sinceRecordingMs };
        await page.waitForTimeout(250);
    }
}

/** Audit Dec 23 (#8): the saved row's numbers and transcript, by id, kept in memory only (never in a receipt). */
async function readSavedValues(uid: string, id: string | null): Promise<SavedRow | null> {
    if (!admin || !uid || !id) return null;
    const { data, error } = await admin.from('sessions').select('id,user_id,status,duration,total_words,wpm,filler_counts,transcript,transcript_state')
        .eq('user_id', uid).eq('id', id);
    // the PM's review of set 2: bound on the row too (exactly one row, this id, this owner), not only by the query's filters.
    return error ? null : savedRowForTake(data as SavedRow[] | null, uid, id).row;
}

/** Audit Dec 23 (#8): the after-Stop review's ThisRunCard words and pace, polled up to 15 s for the card to render. */
async function readReviewCardRows(page: Page): Promise<{ words: CardRowRead; pace: CardRowRead }> {
    const shown = await page.getByTestId('this-run-card').waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
    if (!shown) return { words: { absent: true }, pace: { absent: true } };
    return page.evaluate(reviewCardRowsInPage).catch(() => ({ words: null, pace: null }));
}

test.use({
    permissions: ['microphone'], trace: 'off', video: 'off', screenshot: 'off',
    launchOptions: { args: rwtLaunchArgs(fixture, { webgpu: false }) },
});
test.describe.configure({ mode: 'serial' });

/** Which refusal the return Start showed: looked for together within 15 s, then each read on its own; none seen is `none`. */
async function startRefusalCopy(page: Page): Promise<StartRefusalCopy> {
    const lease = page.getByText(BLOCKED_COPY);
    const local = page.getByText(SAME_BROWSER_TAB_COPY);
    await lease.or(local).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    if (await lease.first().isVisible().catch(() => false)) return 'lease';
    if (await local.first().isVisible().catch(() => false)) return 'same_browser_tab';
    return 'none';
}

/**
 * J5.c (Sam, Dec 7 13:47 ET): what the reopened tab's entry shows, read in the page BEFORE any Open Mic or app-readiness
 * wait, since an occupied shell renders neither. The admitted app has its Products menu (inside both admission gates);
 * the account's admission screen renders Try again only once the server answered; this browser's tab lock has its own
 * wording. Classified in the page, never copied out. Nothing recognisable within the bound is `unknown`.
 */
async function readReturnEntry(page: Page, timeoutMs: number): Promise<ReturnEntry> {
    return page.waitForFunction(({ admissionId, sameBrowser }) => {
        if (document.querySelector('[data-testid="nav-products-button"], [data-testid="nav-mobile-products-button"]')) return 'admitted';
        const admission = document.querySelector(`[data-testid="${admissionId}"]`);
        if (admission?.querySelector('button')) {
            return /couldn.t confirm this is your only open instance/.test(admission.textContent ?? '') ? 'unavailable' : 'occupied';
        }
        if ((document.body?.innerText ?? '').includes(sameBrowser)) return 'same_browser_lock';
        return false;
    }, { admissionId: ADMISSION_TEST_ID, sameBrowser: SAME_BROWSER_COPY }, { timeout: timeoutMs, polling: 250 })
        .then((handle) => handle.jsonValue() as Promise<ReturnEntry>, () => 'unknown' as const);
}

/**
 * J5.c (Sam, Dec 7 13:47 and 14:02 ET): reopen after closing the tab mid-recording, and observe the entry before any app
 * wait. Admitted at once: go on. Otherwise the person follows the product's wording: wait until the closed tab's slot has
 * cleared at its own deadline (its last renewal is no later than the close), then ONE Try again (a reload when the screen
 * offers none), and look once more. No early release, no forced expiry, no take-over: the bound is the server's own.
 */
async function enterAfterClose(page: Page, leftAt: number): Promise<ReturnEntryFacts> {
    await page.goto('/practice');
    const first = await readReturnEntry(page, 30_000);
    const firstAtMs = Date.now() - leftAt;
    const occupiedCopyExact = first === 'occupied'
        ? await page.getByTestId(ADMISSION_TEST_ID).getByText(OCCUPIED_COPY, { exact: true }).isVisible().catch(() => false)
        : null;
    if (first === 'admitted') return { first, occupiedCopyExact, recovery: 'none', final: first, firstAtMs, finalAtMs: firstAtMs };
    const waitMs = leftAt + SLOT_DEADLINE_MS + LAPSE_MARGIN_MS - Date.now();
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    const tryAgain = page.getByTestId(ADMISSION_TEST_ID).getByRole('button', { name: 'Try again' });
    let recovery: ReturnEntryFacts['recovery'] = 'reload';
    if (await tryAgain.isVisible().catch(() => false)) {
        recovery = 'try_again';
        await tryAgain.click();
    } else {
        await page.reload();
    }
    const final = await readReturnEntry(page, 30_000);
    return { first, occupiedCopyExact, recovery, final, firstAtMs, finalAtMs: Date.now() - leftAt };
}
/** The entry's facts as content-free receipt evidence (none for navigate away, which never left the app). */
function entryEvidence(entry: ReturnEntryFacts | null): Record<string, string | number | boolean | null> {
    if (!entry) return {};
    return { entryFirst: entry.first, entryOccupiedCopyExact: entry.occupiedCopyExact, entryRecovery: entry.recovery,
        entryFinal: entry.final, entryFirstAtMs: entry.firstAtMs, entryFinalAtMs: entry.finalAtMs };
}
/**
 * AHT-11 same-browser-refused (front-run F3): which copy the refused same-browser tab shows — this browser's own tab-lock
 * wording (whole text), or the account lease's. Looked for together, then each read on its own; a failed look is `null`.
 */
async function sameBrowserRefusalCopy(page: Page): Promise<{ localCopyShown: boolean | null; leaseCopyShown: boolean | null }> {
    const local = page.getByText(LOCAL_TAB_LOCK_COPY);
    const lease = page.getByText(BLOCKED_COPY);
    await local.or(lease).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    const localCopyShown = await local.first().isVisible().catch(() => null);
    const leaseCopyShown = await lease.first().isVisible().catch(() => null);
    return { localCopyShown, leaseCopyShown };
}
/**
 * AHT-11 takeover-fences-old-owner (front-run F4): the displaced take's own session row, read by the service role after both
 * takes saved. Bounded at 30 s; no client, no id, an error or a timeout is `unreadable` (the verdict holds), never a pass.
 */
async function readDisplacedFence(id: string | null): Promise<FenceRowRead> {
    if (!admin) return { state: 'unreadable', reason: 'no service-role client' };
    if (!id) return { state: 'unreadable', reason: 'no displaced take bound' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), 30_000); });
    try {
        const read = Promise.resolve(admin.from('sessions').select(DISPLACED_FENCE_COLUMNS).eq('id', id));
        const settled = await Promise.race([read, timedOut]);
        if (settled === 'timeout') return { state: 'unreadable', reason: 'fence read timed out' };
        if (settled.error || !Array.isArray(settled.data)) return { state: 'unreadable', reason: `fence read failed: ${settled.error?.code ?? 'unreadable'}` };
        return { state: 'observed', rows: settled.data };
    } catch {
        return { state: 'unreadable', reason: 'fence read threw' };
    } finally {
        if (timer) clearTimeout(timer);
    }
}
async function readRows(uid: string): Promise<RowFacts[]> {
    const { data, error } = await admin!.from('sessions').select('id,status').eq('user_id', uid).order('created_at');
    if (error || !Array.isArray(data)) throw new Error(`session row read failed (fail closed): ${error?.code ?? 'unreadable'}`);
    return data.map((r) => ({ id: String(r.id), status: typeof r.status === 'string' ? r.status : null }));
}

/**
 * J5.c (PO, Dec 8 05:57Z): the account's rows as recovery facts, read by the service role. The transcript and the number
 * columns are reduced to booleans, keys and seconds at once; no text or id reaches a receipt.
 */
async function readRecoveryRows(uid: string): Promise<RecoveryRowFacts[]> {
    const { data, error } = await admin!.from('sessions').select(RECOVERY_ROW_COLUMNS).eq('user_id', uid).order('created_at');
    if (error || !Array.isArray(data)) throw new Error(`session row read failed (fail closed): ${error?.code ?? 'unreadable'}`);
    return data.map((r) => recoveryRowOf(r as unknown as Record<string, unknown>));
}
/**
 * J5.c (Sam, Dec 8 07:04Z): the take now recording, as its own Start's create exchange bound it (phase A), and whether the
 * server holds a checkpoint on THAT take's row, read once a second within the bound. The id stays in memory for every later
 * read; only match flags reach the receipt. `checkpoint` is false when every read of that row worked and none held one, and
 * null when the take was not bound or its row could not be read.
 */
async function waitForCheckpoint(uid: string, creations: Pick<SessionCreateBinding, 'binding'>, boundMs: number): Promise<{ take: LeftTakeBinding; checkpoint: boolean | null }> {
    const until = Date.now() + boundMs;
    let read = false;
    for (;;) {
        const take: LeftTakeBinding = creations.binding('A');
        if (take.state === 'contradiction') return { take, checkpoint: null };
        if (take.state === 'unavailable' && take.reason !== 'creation_unsettled') return { take, checkpoint: null };
        const id = leftTakeIdOf({ leftTake: take });
        if (admin && uid && id) {
            const row = await readRecoveryRows(uid).then((all) => all.find((r) => r.id === id) ?? null, () => undefined);
            if (row !== undefined) {
                read = true;
                if (row?.hasCheckpoint) return { take, checkpoint: true };
            }
        }
        if (Date.now() >= until) return { take, checkpoint: id && read ? false : null };
        await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
}
/** J5.c: the left take's own billing beats and the account's usage. Null when either read fails: never a guessed zero. */
async function readRecoveryCharge(uid: string, takeId: string): Promise<RecoveryCharge | null> {
    const [beats, profile] = await Promise.all([
        admin!.from('usage_checkpoints').select('incremental_seconds').eq('session_id', takeId),
        admin!.from('user_profiles').select('usage_seconds,daily_usage_seconds').eq('id', uid).maybeSingle(),
    ]);
    if (beats.error || !Array.isArray(beats.data) || profile.error || !profile.data) return null;
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const seconds = beats.data.map((b) => num((b as Record<string, unknown>).incremental_seconds));
    if (seconds.some((v) => v === null)) return null;
    const p = profile.data as Record<string, unknown>;
    return {
        takeBeats: seconds.length, takeSeconds: seconds.reduce<number>((sum, v) => sum + (v ?? 0), 0),
        usageSeconds: num(p.usage_seconds), dailyUsageSeconds: num(p.daily_usage_seconds),
    };
}
/** J5.c: the ids the product's completed-only reads (Progress, comparisons, export) return for the account, same filter. */
async function readCompletedOnlyIds(uid: string): Promise<string[]> {
    const { data, error } = await admin!.from('sessions').select('id').eq('user_id', uid).or(COMPLETED_ONLY_FILTER);
    if (error || !Array.isArray(data)) throw new Error(`completed-only read failed (fail closed): ${error?.code ?? 'unreadable'}`);
    return data.map((r) => String((r as Record<string, unknown>).id));
}
/** J5.c: every write to Storage a page sends (an upload). The product never writes there, so audio never leaves this way. */
function countStorageWrites(page: Page, storage: { writes: number }): void {
    page.on('request', (request) => { if (isStorageWrite(request.method(), request.url())) storage.writes += 1; });
}
/**
 * J5.c: History where the person reads it (Progress, opened from the app's own nav link, so no new document is opened):
 * the left take's Interrupted items, its saved-session items, and any control inside its item. Null when History did not
 * render its list, so nothing is judged from an empty page.
 */
async function readHistory(page: Page, leftId: string, replacementId: string | null): Promise<{
    abandoned: ClosedTabRecoveryFacts['history']; replacement: ClosedTabReplacementHistory | null; shown: InterruptedItemRead | null;
} | null> {
    const nav = page.getByTestId('nav-analytics-link').first();
    if (!(await nav.click({ timeout: 20_000 }).then(() => true, () => false))) return null;
    const arrived = await page.waitForURL((url) => /^\/(progress|analytics)\/?$/.test(url.pathname), { timeout: 30_000 }).then(() => true, () => false);
    if (!arrived) return null;
    const listed = await page.locator('[data-testid^="session-history-item-"], [data-testid="analytics-dashboard-empty-state"]').first()
        .waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
    if (!listed) return null;
    const item = page.getByTestId(`interrupted-take-item-${leftId}`);
    await item.first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
    const interruptedItems = await item.count();
    // Any other take shown as Interrupted: the recovery must be of the take that was left, by its id.
    const otherInterruptedItems = await page.locator('[data-testid^="interrupted-take-item-"]').count() - interruptedItems;
    const savedItems = await page.locator([
        `[data-testid="session-history-item-${leftId}"]`, `[data-testid="open-session-detail-${leftId}"]`, `[data-testid="open-session-detail-mobile-${leftId}"]`,
    ].join(', ')).count();
    const itemControls = interruptedItems > 0
        ? await item.locator('button, a, input, select, textarea, [role="button"], [role="link"], [role="checkbox"]').count()
        : 0;
    let replacement: ClosedTabReplacementHistory | null = null;
    if (replacementId) {
        const completed = page.getByTestId(`session-history-item-${replacementId}`);
        const visible = await completed.first().waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
        replacement = { distinct: leftId !== replacementId, visible, completed: await completed.count(),
            interrupted: await page.getByTestId(`interrupted-take-item-${replacementId}`).count() };
    }
    // Audit Dec 24 (M9): the item's own numbers and the header above the list, in one page read (no wait; the list is shown).
    const shown = await page.evaluate(interruptedItemInPage, leftId).catch(() => null);
    return { abandoned: { interruptedItems, otherInterruptedItems, savedItems, itemControls }, replacement, shown };
}
/** J5.c: the reopened tab whose recovery is judged at the end, and the left take's id as its own Start's creation bound it. */
type RecoveryProbe = { page: Page; leftId: string | null; admitted: boolean; replacementId: string | null; leftAt: number };
/** J5.c: the replay may wait out one closed slot (as on return) before it opens Open Mic again. */
const RECOVERY_REPLAY_STEP_MS = 300_000;
const RECOVERY_HISTORY_STEP_MS = 150_000;
/**
 * J5.c (PO, Dec 8 05:57Z): the left take's recovery, judged at the close-tab journey's end, before its account is deleted and
 * after the watchdog's window. Each read is its own bounded step and an unread fact stays null: HOLD, never PASS. The replay is
 * the person opening SpeakSharp again in the same tab (a new document settles again): it must add, change and charge nothing
 * and report no second recovery. History is read where the person reads it. The late Retry Save and the never-return take are
 * separate checks with their own receipts (BROWSER-CASES C1, C3): this journey exercises neither, so each is recorded with no
 * receipt, HOLD.
 */
async function judgeClosedTabRecovery(steps: FinalizationSteps, receipt: RwtReceipt, o: {
    facts: ClosedTabRecoveryFacts; probe: RecoveryProbe | null; uid: string; baseline: readonly RowFacts[] | null;
    generations: CoachingGenerationTap; storage: { writes: number };
}): Promise<void> {
    const f = o.facts;
    const probe = o.probe;
    const baseline = o.baseline;
    const leftId = probe?.leftId ?? null;
    const historyFacts: { replacement: ClosedTabReplacementHistory | null; shown: InterruptedItemRead | null; metrics: unknown } = { replacement: null, shown: null, metrics: null };
    if (admin && o.uid && baseline && probe && leftId) {
        if (probe.admitted) {
            await steps.step('closed-tab recovery replay', async (alive) => {
                const rowsBefore = recoveryRowsSince(baseline, await readRecoveryRows(o.uid));
                const chargeBefore = await readRecoveryCharge(o.uid, leftId);
                if (!chargeBefore) return;
                // Audit Dec 23: the slot wait counts from the ORIGINAL leave, never from now, so a replay whose first look is not
                // admitted no longer waits a fresh 100 s (an admitted first look still goes on at once).
                const entry = await enterAfterClose(probe.page, probe.leftAt);
                if (entry.final !== 'admitted') return;
                await openProductsItem(probe.page, 'open-mic');
                await probe.page.waitForURL(/\/session/, { timeout: 45_000 });
                await probe.page.locator('html[data-app-visible-ready="true"]').waitFor({ timeout: 60_000 });
                const noticeShown = await probe.page.getByTestId('session-closed-tab-saved')
                    .waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
                const rowsAfter = recoveryRowsSince(baseline, await readRecoveryRows(o.uid));
                const chargeAfter = await readRecoveryCharge(o.uid, leftId);
                if (chargeAfter && alive()) f.replay = { rowsBefore, rowsAfter, chargeBefore, chargeAfter, noticeShown };
            }, RECOVERY_REPLAY_STEP_MS);
        }
        await steps.step('closed-tab recovery end', async (alive) => {
            const rows = await readRecoveryRows(o.uid);
            const completedOnlyIds = await readCompletedOnlyIds(o.uid);
            const coachingRequests = (await o.generations.settledForSession(leftId)).length;
            if (!alive()) return;
            f.final = rows.find((r) => r.id === leftId) ?? 'gone';
            f.completedOnlyIds = completedOnlyIds;
            f.coachingRequests = coachingRequests;
        });
        if (probe.admitted) {
            await steps.step('closed-tab recovery history', async (alive) => {
                const history = await readHistory(probe.page, leftId, probe.replacementId);
                // Audit Dec 24 (M9): the left take's recovered numbers, as saved, for its Interrupted item (owner and id on the row).
                const { data: recovered, error: recoveredError } = await admin!.from('sessions').select('id,user_id,interrupted_metrics')
                    .eq('user_id', o.uid).eq('id', leftId);
                const recoveredRow = !recoveredError && Array.isArray(recovered) && recovered.length === 1
                    && recovered[0].id === leftId && recovered[0].user_id === o.uid ? recovered[0] : null;
                if (alive() && history) {
                    f.history = history.abandoned;
                    historyFacts.replacement = history.replacement;
                    historyFacts.shown = history.shown;
                    historyFacts.metrics = recoveredRow?.interrupted_metrics ?? null;
                }
            }, RECOVERY_HISTORY_STEP_MS);
        }
    }
    await steps.step('closed-tab recovery rows', (alive) => {
        const rows = aliveReceipt(receipt, alive);
        f.storageWrites = o.storage.writes;
        const outcome = closedTabRecoveryVerdict(f);
        rows.row('left take recovered once, as interrupted, after the tab closed', outcome.status, outcome.detail, outcome.evidence);
        const replacement = closedTabReplacementHistoryVerdict(historyFacts.replacement);
        rows.row('replacement take appears once as completed in History', replacement.status, replacement.detail, replacement.evidence);
        // Audit Dec 24 (M9, R1/R5): the Interrupted item shows the recovered words, pace and length, and the Progress header above it
        // counts only the completed takes (the product's completed-only read, taken at the journey's end). Numbers only.
        const shown = interruptedShownVerdict({ read: historyFacts.shown, metrics: historyFacts.metrics, completedTakes: f.completedOnlyIds?.length ?? null });
        rows.row('the interrupted take shows its recovered numbers in History and Progress leaves it out', shown.status, shown.detail, { reason: shown.reason });
        const late = lateRetrySaveVerdict(null);
        rows.row('late Retry Save after the keep saves its take once', late.status, late.detail, late.evidence);
        const never = neverReturnVerdict(null);
        rows.row('never-return take keeps nothing past its keep', never.status, never.detail, never.evidence);
    });
}

/** Every page of the scenario: analytics, coaching and the Cloud STT observer (request URLs and sockets, never bodies). */
function observe(page: Page, tap: AnalyticsTap, generations: CoachingGenerationTap, cloud: { requests: number }): void {
    tap.attach(page); generations.attach(page);
    observeCloudStt(page, cloud);
}

/**
 * #1835: saving and AI coaching stay off until the owner opts in, and an owner with no recorded choice is asked on the next
 * Practice visit. Only THIS run's fresh account answers, on its FIRST Practice visit and before any Start: Save: Yes,
 * Coaching: No (Sam, Nov 18). The app's default is untouched. The same helpers as J1.a (#1910): the prompt is settled here,
 * and a failure records the required `practice privacy choice` row as HOLD and stops on Practice. Success records nothing
 * yet: the returned gate reads the owner's own server row back immediately before each capture-capable press, and only the
 * first take's confirmed capture records the row PASS. A pre-#1835 build (no choice to read back), an unknown build, or a
 * missing, unreadable, foreign or different row records FAIL/HOLD and throws `HOLD practice consent: <reason>` before the
 * press, so no Start runs on unproven consent (Sam, Nov 20). Later visits (the reopened tab, the same-browser tab, the other
 * device) are the same owner with the choice recorded, so they are not asked; their presses are still confirmed first.
 */
async function settleRunConsent(page: Page, receipt: RwtReceipt, owner: RunOwner): Promise<CaptureConsentGate> {
    const migrationFiles = (() => { try { return readdirSync(resolvePath(process.cwd(), 'backend/supabase/migrations')); } catch { return null; } })();
    const client = admin as unknown as ChoiceClient;
    const record: ConsentRowRecorder = (status, detail, evidence) => receipt.row('practice privacy choice', status, detail, evidence);
    const consent = await settleFixedConsentOnPractice({ page, client, ownerId: owner.uid, migrationFiles, mode: ABANDON_TWO_PLACES_CONSENT_MODE, record });
    return captureConsentGate({ consent, client, ownerId: owner.uid, mode: ABANDON_TWO_PLACES_CONSENT_MODE, record });
}

/** The journey's gate; a capture-capable press before the first Practice visit settled it is refused. */
function requireGate(gate: CaptureConsentGate | null): CaptureConsentGate {
    if (!gate) throw new Error('HOLD practice consent: not_settled');
    return gate;
}

/** `firstVisit` runs on the Practice page before Products → Open Mic: only the account's first visit settles its consent. */
/**
 * J6 G0 (Sam, 12-18): the stable Open Mic view, two looks 1.5 s apart. Each look first passes the shared app readiness barrier
 * (`waitForAppVisibleReady`, AGENTS.md: app boot, the visible-ready marker, a shell with rendered text; bounded by its own 15 s
 * waits, and a miss is `appVisibleReady: false`, never a throw), then reads the page's facts every 250 ms for up to 15 s until
 * they are terminal (`ready` or `blocked`, classifyG0View); a transient `checking` admission shell keeps it reading, and whatever
 * it last saw (`checking` or `unknown`) stands at the bound, also when the page then stops answering (`g0Looks`). Facts are booleans only, never page text.
 */
async function readG0Views(page: Page, waits: Set<G0Wait>): Promise<G0View[] | null> {
    const read = (appVisibleReady: boolean): Promise<G0ViewFacts | null> => page.evaluate(({ admissionId, sameBrowser }) => {
        const shown = (el: Element | null) => !!el && (el as HTMLElement).getClientRects().length > 0;
        const admission = document.querySelector(`[data-testid="${admissionId}"]`);
        const control = document.querySelector('[data-testid="session-page"] :is([data-testid="mic-download"],[data-testid="mic-start"],[data-testid="mic-retry"])');
        return {
            onSession: location.pathname === '/session',
            sessionControl: shown(control),
            admission: !admission ? 'none' as const : admission.querySelector('button') ? 'terminal' as const : 'checking' as const,
            tabLock: (document.body?.innerText ?? '').includes(sameBrowser),
        };
    }, { admissionId: ADMISSION_TEST_ID, sameBrowser: SAME_BROWSER_COPY }).then((read) => ({ ...read, appVisibleReady }), () => null);
    return g0Looks({
        appReady: async () => await waitForAppVisibleReady(page, 15_000).then(() => true, () => false),
        read, pause: (ms) => page.waitForTimeout(ms),
    }, waits);
}

async function openOpenMic(page: Page, firstVisit?: () => Promise<void>): Promise<void> {
    await page.goto('/practice');
    if (firstVisit) await firstVisit();
    await openProductsItem(page, 'open-mic');
    await page.waitForURL(/\/session/, { timeout: 45_000 });
}

/** With the microphone silenced: whether the page says so, or records, first. */
async function silentStartSeen(page: Page, timeout: number): Promise<SilentStart['saw']> {
    return page.waitForFunction(silentStartSeenInPage, [SILENT_START_TEXT, RECORDER_BAR] as const, { timeout }).then((h) => h.jsonValue() as Promise<'notice' | 'recording'>).catch(() => 'neither' as const);
}

/**
 * PO 2027-01-01, J5.b's last step, after every other check has read its take: one press of the review's own repeat button with the
 * microphone silenced, then the person leaves. It must never record: no completed take and no coaching request can follow.
 */
async function cancelRepeatBeforeRecording(returned: Page, gate: CaptureConsentGate, receipt: RwtReceipt, uid: string) {
    const again = returned.getByTestId('verdict-practice-again');
    await expect(again).toBeEnabled({ timeout: 30_000 });
    const before = await readRows(uid);
    await gate.confirm();
    await returned.evaluate(silenceMicInPage);
    await again.click({ timeout: 15_000 });
    const saw = await silentStartSeen(returned, 60_000);
    const readIntent = () => returned.evaluate((key) => {
        const raw = sessionStorage.getItem(key);
        return raw ? String((JSON.parse(raw) as { attemptId?: unknown }).attemptId ?? '') : null;
    }, REPEAT_INTENT_KEY);
    const attemptId = await readIntent();
    if (attemptId) receipt.forbid(attemptId);
    const dialogs = newLeaveDialogs();
    const answerLeave = (d: Dialog) => { void (answerLeaveDialog(dialogs, { type: d.type(), message: d.message() }) === 'accept' ? d.accept() : d.dismiss()); };
    returned.on('dialog', answerLeave);
    let arrived = false;
    try {
        await openProductsItem(returned, 'focus-points');
        arrived = await returned.waitForURL(/\/practice\?product=focus-points/, { timeout: 45_000 }).then(() => true, () => false);
    } finally { returned.off('dialog', answerLeave); }
    await returned.evaluate(endSilentMicInPage); // sound returns: a start that survived the leave would record now
    await returned.waitForTimeout(CANCELLED_REPEAT_WATCH_MS);
    const after = await tabState(returned);
    const newCompletedTakes = await readRows(uid).then((rows) => newRowsSince(before, rows).filter((r) => r.status === 'completed').length, () => null);
    const attemptHasTake = attemptId === null ? false : await Promise.resolve(admin!.from('progress_recommendation_attempts')
        .select('registered_session_id').eq('id', attemptId).maybeSingle())
        .then(({ data, error }) => (error || !data ? null : (data as { registered_session_id: string | null }).registered_session_id !== null), () => null);
    const facts = { saw, linked: Boolean(attemptId), arrived, recordingAfter: after.runtimeState === 'RECORDING', liveTracksAfter: after.liveTracks,
        linkAfter: await readIntent() !== null, newCompletedTakes, attemptHasTake };
    const verdict = cancelledRepeatVerdict(facts);
    receipt.row('a repeat cancelled before recording records nothing and leaves no link', verdict.status, verdict.detail, { ...facts, leavePrompts: dialogs.prompts });
}

/**
 * The first take, with the #1835 final readback inside each capture-capable press, immediately before its click (as J1.a;
 * Sam, #1916): on a cold first use the model helper itself presses Download to start speaking, so it reads consent back at
 * that click; when it did not record (a warm cache presses nothing and reads nothing back), the ordinary Start reads it back
 * at its own click. The confirmed capture records the `practice privacy choice` row PASS.
 */
async function startFirstPrivateTake(receipt: RwtReceipt, page: Page, label: string, gate: CaptureConsentGate): Promise<void> {
    await selectBenchmarkMode(page, 'private');
    const setup = await stopOnPrivateModelStartFailure(receipt, 'model acquisition', () => preparePrivateModelIfPrompted(page, 900_000, { beforeClick: () => gate.confirm() }));
    if (setup.recordingAlreadyStarted) {
        gate.recordPass();
        return;
    }
    await waitForPrivateEngineReady(page, 600_000);
    await startBenchmarkRecording(page, label, undefined, { beforeClick: () => gate.confirm() });
    gate.recordPass();
}

/**
 * J5.b uses the actual enabled mic action, never a Private-mode selector or a readiness wait before Start.
 * Cold: one Download & start click must record automatically. Warm: one Start click must record.
 */
async function startJ5bFirstTake(page: Page, gate: CaptureConsentGate, receipt: RwtReceipt, beforePress: () => void) {
    const pressed = await pressCaptureControl(page, ['mic-download', 'mic-start'], {
        beforeClick: async () => { await gate.confirm(); await page.evaluate(silenceMicInPage); beforePress(); },
    });
    receipt.meta.firstMicControl = pressed;
    let coldTransition: ColdTransition = null;
    const deadline = performance.now() + (pressed === 'mic-download' ? 900_000 : 600_000);
    // Cold setup can be too fast to sample loading; distinguish that from an observed enabled mic while loading.
    if (pressed === 'mic-download') {
        const transition = await page.waitForFunction((recorder) => {
            if (document.documentElement.getAttribute('data-runtime-state') === 'RECORDING' &&
                document.querySelector(`[data-testid="${recorder}"]`)) return 'recording';
            if (document.documentElement.getAttribute('data-model-status') !== 'loading') return false;
            const control = document.querySelector<HTMLButtonElement>('[data-testid="mic-download"],[data-testid="mic-start"]');
            if (!control) return false;
            return control.disabled ? 'loading-disabled' : 'loading-enabled';
        }, RECORDER_BAR, { timeout: 30_000 }).then(h => h.jsonValue()).catch(() => null);
        receipt.meta.firstColdMicTransition = transition;
        coldTransition = transition as ColdTransition;
    }
    // Audit Dec 23 (#11): the cold-press check is its own row, so an enabled mic while loading is a named FAIL (and a warm or
    // unsampled first press a named HOLD), not only a throw recorded as "scenario execution".
    const cold = coldFirstPressVerdict({ pressed, transition: coldTransition });
    receipt.row('cold first press keeps the mic disabled while the model loads', cold.status, cold.detail, { pressed, transition: coldTransition });
    if (coldTransition === 'loading-enabled') throw new Error('J5.b: mic remained enabled during observed Private setup');
    // The same press, with a microphone that sends no sound yet: said on screen, nothing recorded, then it begins by itself.
    const notice = page.getByTestId('status-message-text').filter({ hasText: SILENT_START_TEXT });
    const saw = await silentStartSeen(page, Math.max(1, deadline - performance.now()));
    if (saw === 'notice') await page.waitForTimeout(SILENT_START_WATCH_MS);
    const recordedWhileSilent = await page.evaluate(silentStartSeenInPage, [SILENT_START_TEXT, RECORDER_BAR] as const) === 'recording';
    const silenced = await page.evaluate(endSilentMicInPage);
    const startedAfter = await isRecording(page, Math.max(30_000, deadline - performance.now()));
    const silentStart = { silenced, saw, recordedWhileSilent, startedAfter, noticeGone: startedAfter && await notice.count() === 0 };
    const silent = silentStartVerdict(silentStart);
    receipt.row('no sound before recording is said on screen, and recording starts when sound arrives', silent.status, silent.detail, silentStart);
    if (!startedAfter) throw new Error('J5.b: the single mic action did not begin recording');
    gate.recordPass();
}

/** #1593 (live case 12): the journey's finalization must survive a test timeout — see `JourneyFinalizer`. */
const finalizer = new JourneyFinalizer();

/**
 * Harness parity (PO route 2026-11-10), from each journey's DESIGN (not a run's count). A first Private take is ONE press:
 * `mic-download` on a cold model (benchmark-utils.ts:609, the one activation that downloads AND starts), otherwise `mic-start`
 * (startBenchmarkRecording, benchmark-utils.ts:862, after waitForPrivateEngineReady). Refusal-then-take-over presses count.
 * AHT-09 (navigate away) and AHT-10 (close the tab), the same path through `abandonAndReturn`:
 *   1. the first take — startFirstPrivateTake (this file:280): `mic-download` cold, else `mic-start`;
 *   2. the return Start — `mic-start` (pressCaptureControl, this file:401);
 *   3. only after the product's refusal copy, and only once the left take's lease window has passed (J5.c, Sam Dec 7), the
 *      person's one further press — `mic-start` (pressCaptureControl). The close-tab entry's Try again is no Start press.
 * So: 3 in all; `mic-start` at most 3, `mic-download` at most 1, no Retry press.
 * AHT-09 only, last (PO 2027-01-01): one `verdict-practice-again`, cancelled while the microphone sends no sound. It records nothing.
 */
const AHT09_START_PRESS_BUDGET: StartPressBudget = { total: 4, perControl: { 'mic-start': 3, 'mic-download': 1, 'verdict-practice-again': 1 } };
const AHT10_START_PRESS_BUDGET: StartPressBudget = { total: 3, perControl: { 'mic-start': 3, 'mic-download': 1 } };
/**
 * AHT-11 (one account, two places):
 *   1. tab A's first take — startFirstPrivateTake (this file:502): `mic-download` cold, else `mic-start`;
 *   2. the same-browser tab's Start — `mic-start` (pressCaptureControl, this file:518);
 *   3. the other device's first press — pressPrivateStartForLease (rwtAbandonTakeover.ts:67, through pressCaptureControl): `mic-download` cold, else `mic-start`;
 *   4. the explicit take-over press — `mic-start` or the still-cold `mic-download` (pressCaptureControl, this file:593).
 * So: 4 in all; `mic-start` at most 4, `mic-download` at most 3 (tab A, then both device-B presses, all cold), no Retry press.
 */
const AHT11_START_PRESS_BUDGET: StartPressBudget = { total: 4, perControl: { 'mic-start': 4, 'mic-download': 3 } };
/** The page-close step's own bound: each page close is itself bounded at 15 s inside it. */
const PARITY_CLOSE_STEP_MS = 60_000;
/** The next take's row is created just after recording is shown; the wait ends at the server's answer, never at this bound when it comes. */
const SUCCESSOR_CREATION_MS = 10_000;

/** J6 strict: A presses once to record (Download & start on a cold model, or Start); no other place may press at all. */
const ONE_INSTANCE_START_PRESS_BUDGET: StartPressBudget = { total: 1, perControl: { 'mic-start': 1, 'mic-download': 1 } };

/**
 * J6 strict: every `open_app_instance` / `close_app_instance` answer one page receives, stamped on arrival (readRpc), and
 * every such request that failed without an answer (unobserved, never a value). Bodies are the RPC's boolean/null only.
 */
/** J6 G0 (Sam, 12-18): tab A's ordered capture is bounded in memory; a capture that would exceed it is marked incomplete. */
const G0_ORDER_CAP = 2 * INSTANCE_TRACE_CAP;

function recordInstanceRpc(page: Page, options: { g0Trace?: boolean } = {}) {
    let tracing = options.g0Trace === true;
    let overflowed = false;
    const answeredOpens: Array<{ at: number; instance: string | null; read?: RpcRead }> = [];
    const failedOpens: RpcRead[] = [];
    const openRequests = openLedger<Request>();
    const waits = new Set<G0Wait>();
    // J6 G0 (Sam, 12-18): every instance call tab A SENT while tracing, until its answer or failure arrives. A call still
    // unanswered at G0 makes the capture incomplete; the set is bounded by the same cap (beyond it, also incomplete).
    const unanswered = new Map<Request, InstanceCall['op']>();
    // J6 G0 diagnostic (Sam, 20 Dec): how many main-frame document loads tab A had OBSERVED when each unanswered call was sent,
    // and each observed document's page kind (capped). A load that never reached domcontentloaded is not observed. Reported on a
    // non-passing G0 only; never part of completeness or admission.
    const sentOnDocument = new Map<Request, number>();
    // #2262 review item 4: each traced close's transport, kept only while it is unanswered.
    const closeTransport = new Map<Request, 'direct' | 'sdk'>();
    const documentKinds: G0PageKind[] = [];
    let documentsLoaded = 0;
    page.on('domcontentloaded', () => {
        if (!tracing) return;
        documentsLoaded += 1;
        if (documentKinds.length < G0_ORDER_CAP) documentKinds.push(g0PageKind(page.url()));
    });
    const g0Drains: Partial<Record<'first' | 'final', 'settled' | 'timeout'>> = {};
    const order = (slot: { op: InstanceCall['op']; login: string | null; read?: RpcRead }) => {
        if (!tracing) return;
        if (log.ordered.length >= G0_ORDER_CAP) { overflowed = true; return; }
        log.ordered.push(slot);
    };
    const log = {
        opens: [] as RpcRead[], renews: [] as RpcRead[], closes: [] as RpcRead[], logouts: [] as Array<{ status: number; scope: string | null }>,
        refreshes: [] as number[], pending: [] as Promise<unknown>[], releases: [] as RpcRead[], handoffs: [] as RpcRead[],
        ordered: [] as Array<{ op: InstanceCall['op']; login: string | null; read?: RpcRead }>,
        /** The project's auth base and public apikey as the page itself sent them; handed back only to this page's own probe. */
        auth: null as { base: string; apikey: string } | null,
    };
    const pathOf = (url: string): string | null => { try { return new URL(url).pathname; } catch { return null; } };
    const bucket = (url: string): RpcRead[] | null => {
        const path = pathOf(url);
        if (path === null) return null;
        return OPEN_RPC.test(path) ? log.opens : RENEW_RPC.test(path) ? log.renews : CLOSE_RPC.test(path) ? log.closes
            : RELEASE_RPC.test(path) ? log.releases : HANDOFF_RPC.test(path) ? log.handoffs : null;
    };
    // J6 G0 (Sam, 12-18): which call an answer belongs to, and the instance it names (a handoff names its target).
    const opOf = (into: RpcRead[]): InstanceCall['op'] => (into === log.opens ? 'open' : into === log.renews ? 'renew'
        : into === log.closes ? 'close' : into === log.releases ? 'release' : 'handoff');
    const instanceOf = (into: RpcRead[], postData: string | null): string | null =>
        (into === log.handoffs ? requestHandoffTarget(postData) : requestInstance(postData));
    page.on('response', (response) => {
        const path = pathOf(response.url()) ?? '';
        // Auth outcomes by status only: a sign-out's logout and a refresh-token grant. Bodies (tokens) are never read.
        if (AUTH_LOGOUT_PATH.test(path)) log.logouts.push({ status: response.status(), scope: new URL(response.url()).searchParams.get('scope') });
        if (AUTH_TOKEN_PATH.test(path) && new URL(response.url()).searchParams.get('grant_type') === 'refresh_token') log.refreshes.push(response.status());
        const into = bucket(response.url());
        if (into) {
            unanswered.delete(response.request());
            sentOnDocument.delete(response.request());
            closeTransport.delete(response.request());
            // J6 G0 (Sam, 12-18): the same answer, also kept in arrival order with its op and login (compared in memory only).
            const slot: { op: InstanceCall['op']; login: string | null; read?: RpcRead } = {
                op: opOf(into), login: requestLogin(response.request().headers()['authorization']),
            };
            order(slot);
            const answer: (typeof answeredOpens)[number] = { at: Date.now(), instance: instanceOf(into, response.request().postData()) };
            if (into === log.opens) answeredOpens.push(answer);
            log.pending.push(readRpc(response, () => answer.at, answer.instance).then((read) => {
                into.push(read); slot.read = read; answer.read = read;
                openRequests.answered(response.request(), read);
                if (bodyTimedOut(read)) waits.add('g0-body-timeout');
            }));
        }
    });
    page.on('request', (request) => {
        const path = pathOf(request.url()) ?? '';
        const at = path.indexOf('/auth/v1/');
        const apikey = request.headers()['apikey'];
        if (at >= 0 && apikey) log.auth = { base: new URL(request.url()).origin + path.slice(0, at), apikey };
        const into = bucket(request.url());
        if (into === log.opens) openRequests.sent(request, Date.now());
        if (tracing && into) {
            if (unanswered.size >= G0_ORDER_CAP) overflowed = true;
            else {
                unanswered.set(request, opOf(into)); sentOnDocument.set(request, documentsLoaded);
                // #2262 review item 4: the SDK sends X-Client-Info; the sign-out's direct keepalive close does not.
                if (into === log.closes) closeTransport.set(request, request.headers()['x-client-info'] ? 'sdk' : 'direct');
            }
        }
    });
    page.on('requestfailed', (request) => {
        const into = bucket(request.url());
        if (!into) return;
        unanswered.delete(request);
        sentOnDocument.delete(request);
        closeTransport.delete(request);
        const read: RpcRead = { state: 'unobserved', reason: REQUEST_FAILED, instance: instanceOf(into, request.postData()) };
        into.push(read);
        if (into === log.opens) failedOpens.push(read);
        openRequests.answered(request, read);
        order({ op: opOf(into), login: requestLogin(request.headers()['authorization']), read });
    });
    return {
        opens: log.opens, renews: log.renews, closes: log.closes, logouts: log.logouts, refreshes: log.refreshes,
        // Each handoff answer names the instance it moved the slot to (requestHandoffTarget); G4 binds A's current slot by it.
        handoffs: log.handoffs,
        openRequests,
        auth: () => log.auth,
        settle: async (phase?: 'first' | 'final') => {
            const settled = tracing
                ? await settleG0Trace(() => unanswered.size > 0 || log.ordered.some(c => c.read === undefined))
                : await settleWithin(log.pending);
            if (tracing && phase) g0Drains[phase] = settled ? 'settled' : 'timeout';
            if (!settled) waits.add('g0-settle-timeout');
        },
        traceGaps: () => {
            const unansweredByOp = { open: 0, renew: 0, close: 0, release: 0, handoff: 0 };
            for (const op of unanswered.values()) unansweredByOp[op]++;
            return {
                g0FirstDrain: g0Drains.first ?? null, g0FinalDrain: g0Drains.final ?? null,
                g0TraceOverflow: overflowed, g0UnreadBodies: log.ordered.filter(c => c.read === undefined).length,
                g0UnansweredOpen: unansweredByOp.open, g0UnansweredRenew: unansweredByOp.renew,
                g0UnansweredClose: unansweredByOp.close, g0UnansweredRelease: unansweredByOp.release,
                g0UnansweredHandoff: unansweredByOp.handoff,
                ...g0UnansweredLeave([...unanswered.keys()].map((r) => sentOnDocument.get(r) ?? documentsLoaded), documentsLoaded, documentKinds),
                // Every unanswered close is one or the other, so the two counts always sum to g0UnansweredClose.
                g0UnansweredCloseDirect: [...unanswered].filter(([r, op]) => op === 'close' && closeTransport.get(r) !== 'sdk').length,
                g0UnansweredCloseSdk: [...unanswered].filter(([r, op]) => op === 'close' && closeTransport.get(r) === 'sdk').length,
            };
        },
        waits,
        /** Tab A's G0 only: every answered call in arrival order (logins and instances stay in memory, never published). */
        calls: (): InstanceCall[] => log.ordered.flatMap((c) => (c.read ? [{ op: c.op, read: c.read, login: c.login }] : [])),
        /**
         * The capture holds every call since the page opened: none dropped at the cap, none sent but still unanswered (an
         * open/release/handoff in flight at G0's decision), and every answer's body read.
         */
        traceComplete: (): boolean => tracing && !overflowed && !waits.has('g0-settle-timeout') && unanswered.size === 0 && log.ordered.every((c) => c.read !== undefined),
        /** After G0: stop capturing and drop the held logins, instances and in-flight requests from memory. */
        endTrace: (): void => { tracing = false; log.ordered.length = 0; unanswered.clear(); sentOnDocument.clear(); closeTransport.clear(); documentKinds.length = 0; },
        latestOpen: (): RpcRead | null => newestOpen(answeredOpens, failedOpens),
    };
}

/**
 * G4b: make the other device's OWN auth client run one normal refresh. Only the stored session's `expires_at` is moved into
 * the past (no token is read out of the page), then the client's visibility handler recovers the session from storage and,
 * finding it expired, refreshes it with its stored refresh token. Returns whether the page could be prepared.
 */
async function forceNormalAuthRefresh(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k));
        if (!key) return false;
        const session = JSON.parse(localStorage.getItem(key) ?? 'null') as { expires_at?: number } | null;
        if (!session) return false;
        session.expires_at = Math.floor(Date.now() / 1000) - 60;
        localStorage.setItem(key, JSON.stringify(session));
        window.dispatchEvent(new Event('visibilitychange'));
        return true;
    }).catch(() => false);
}

/** Audit Dec 23: whether this page's stored session expires in the future (a refresh landed). Only a boolean leaves the page. */
const storedSessionLive = (page: Page): Promise<boolean> => page.evaluate(() => Object.keys(localStorage)
    .filter((k) => /^sb-.*-auth-token$/.test(k))
    .some((k) => {
        try { const v = JSON.parse(localStorage.getItem(k) ?? '{}') as { expires_at?: unknown }; return typeof v.expires_at === 'number' && v.expires_at > Date.now() / 1000; } catch { return false; }
    })).catch(() => false);

/** Audit Dec 23: the answered (2xx) lease heartbeats of one page, counted from now. */
function countLeaseHeartbeats(page: Page): { answered: number } {
    const seen = { answered: 0 };
    page.on('response', (r) => {
        try { if (/\/rest\/v1\/rpc\/heartbeat_recording_lease$/.test(new URL(r.url()).pathname) && r.status() >= 200 && r.status() < 300) seen.answered += 1; } catch { /* not a URL */ }
    });
    return seen;
}

/** Whether this page's stored session still belongs to the run's account (compared in the page; only a boolean leaves). */
const holdsSessionFor = (page: Page, uid: string): Promise<boolean | null> => page.evaluate((expected) => Object.keys(localStorage)
    .filter((k) => /^sb-.*-auth-token(-user)?$/.test(k))
    .some((k) => {
        try { const v = JSON.parse(localStorage.getItem(k) ?? '{}') as { user?: { id?: unknown } }; return v.user?.id === expected; } catch { return false; }
    }), uid).catch(() => null);

/**
 * G4c: keep this page's CURRENT refresh credential in page memory only (never returned to the test), so that after sign-out
 * the same page can ask the server whether that login was revoked. Returns whether a credential was kept.
 */
const keepPriorLogin = (page: Page): Promise<boolean> => page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k));
    const v = key ? JSON.parse(localStorage.getItem(key) ?? 'null') as { refresh_token?: unknown } | null : null;
    const w = window as unknown as { __rwtPriorLogin__?: string };
    if (typeof v?.refresh_token === 'string') w.__rwtPriorLogin__ = v.refresh_token;
    return typeof w.__rwtPriorLogin__ === 'string';
}).catch(() => false);

/**
 * G4c: replay the kept credential once from inside the page. Only the HTTP status and a CLOSED error code (one of the explicit
 * revoked-session codes, `other`, or `none`) leave the page; null when it cannot run or gets no answer (bounded at 15 s).
 */
const probePriorLogin = (page: Page, auth: { base: string; apikey: string } | null): Promise<PriorLoginProbe> => (auth
    ? page.evaluate(async ({ base, apikey, revoked }) => {
        const w = window as unknown as { __rwtPriorLogin__?: string };
        const token = w.__rwtPriorLogin__;
        delete w.__rwtPriorLogin__;
        if (!token) return null;
        try {
            const r = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
                method: 'POST', headers: { apikey, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: token }),
                signal: AbortSignal.timeout(15_000),
            });
            const body = await r.json().catch(() => null) as { error_code?: unknown } | null;
            const code = body?.error_code;
            return { status: r.status, code: code === undefined || code === null ? 'none' : revoked.includes(code as string) ? code as string : 'other' };
        } catch {
            return null;
        }
    }, { ...auth, revoked: [...REVOKED_SESSION_CODES] as string[] }).then((p) => p as PriorLoginProbe, () => null)
    : Promise.resolve(null));

/** Model-asset requests from one page (URLs only), counted from attach. */
function countModelRequests(page: Page): { count: number } {
    const seen = { count: 0 };
    page.on('request', (r) => { if (/\/models\//.test(r.url())) seen.count += 1; });
    return seen;
}

/** What a refused page started (nothing, if the rule holds) and how the first browser stands. Unreadable reads are null. */
async function startedObservation(page: Page, models: { count: number }, first: Page): Promise<StartedObservation> {
    const appContentShown = await page.locator(`[data-testid="mic-start"], [data-testid="mic-download"], [data-testid="${RECORDER_BAR}"]`)
        .count().then((n) => n > 0, () => null);
    const mics = await micAcquisitions(page).then((m) => m.length, () => null);
    const a = await tabState(first).then((s) => ({ recording: s.runtimeState === 'RECORDING' && s.recorderVisible, liveTracks: s.liveTracks }),
        () => ({ recording: null, liveTracks: null }));
    return { appContentShown, micAcquisitions: mics, modelRequests: models.count, a };
}

/** G2: the admission screen and its occupied wording after the server answered, and the answers to the opens sent since `from`. */
async function refusalObservation(page: Page, rpc: ReturnType<typeof recordInstanceRpc>, models: { count: number }, from: number, first: Page): Promise<RefusalObservation> {
    const occupied = page.getByTestId(ADMISSION_TEST_ID).getByText(OCCUPIED_COPY, { exact: true });
    await occupied.waitFor({ timeout: 30_000 }).catch(() => undefined);
    await rpc.settle();
    await expect.poll(() => rpc.openRequests.complete(from), { timeout: 15_000 }).toBe(true).catch(() => undefined);
    return {
        opens: rpc.openRequests.reads(from),
        admissionShown: await page.getByTestId(ADMISSION_TEST_ID).isVisible().catch(() => null),
        occupiedCopyShown: await occupied.isVisible().catch(() => null),
        ...await startedObservation(page, models, first),
    };
}

/**
 * G3: exactly one new row for the page-bound take, completed, with an available transcript; its trimmed digest for the
 * reopen comparison. Text is digested here and never leaves; a failed read is HOLD.
 */
async function readSavedTake(uid: string, baseline: readonly RowFacts[] | null, savedId: string | null): Promise<OneInstanceVerdict & { digest: string | null; evidence: Record<string, number | boolean> }> {
    if (!savedId) return { status: 'FAIL', detail: 'the first browser bound no saved take after Stop', digest: null, evidence: { newRows: -1 } };
    if (!admin || !baseline) return { status: 'HOLD', detail: 'no service-role read or baseline for the saved take', digest: null, evidence: { newRows: -1 } };
    const { data, error } = await admin.from('sessions').select('id,status,transcript_state,transcript').eq('user_id', uid);
    if (error || !Array.isArray(data)) return { status: 'HOLD', detail: `the saved take could not be read (${error?.code ?? 'unreadable'})`, digest: null, evidence: { newRows: -1 } };
    const before = new Set(baseline.map((r) => r.id));
    const fresh = data.filter((r) => !before.has(String(r.id)));
    const own = fresh.find((r) => String(r.id) === savedId);
    const evidence = { newRows: fresh.length, bound: Boolean(own), completed: own?.status === 'completed' };
    if (fresh.length !== 1 || !own) return { status: 'FAIL', detail: `expected exactly one new row for the bound take, found ${fresh.length}`, digest: null, evidence };
    if (own.status !== 'completed') return { status: 'FAIL', detail: 'the bound take was not completed', digest: null, evidence };
    const digest = savedTranscriptDigest(own);
    return digest
        ? { status: 'PASS', detail: 'the first browser\'s take saved once, completed, with a transcript', digest, evidence }
        : { status: 'HOLD', detail: 'the saved take has no available transcript to compare on reopen', digest: null, evidence };
}

async function finishJourney(receipt: RwtReceipt, testInfo: TestInfo, tap: AnalyticsTap, generations: CoachingGenerationTap,
    owner: RunOwner, claimed: boolean, cloud: { requests: number }, takes: string[], takeBaseline: readonly RowFacts[] | null,
    parity: { tap: HarnessParityTap; budget: StartPressBudget; oneContext?: true }, steps: FinalizationSteps, beforeReport?: () => Promise<void>): Promise<void> {
    await steps.step('no cloud row', () => {
        const cloudVerdict = noCloudVerdict(cloud.requests);
        receipt.row('no Cloud STT request', cloudVerdict.status, cloudVerdict.detail, { cloudRequests: cloud.requests });
    });
    await steps.step('coaching settle', () => generations.settle(), FINALIZE_SETTLE_MS);
    await steps.step('coaching budget', async () => {
        const sessionIdsVerified = await refreshCompletedTakeIds(takes, takeBaseline, () => readRows(owner.uid));
        // Audit Dec 23 (PM: Coaching No → zero expected product requests; any attempted request FAILs): J5.b, J5.c and J6 run
        // Save: Yes, Coaching: No (ABANDON_TWO_PLACES_CONSENT_MODE), so their ceiling is 0, not 2. The journey plan's separate
        // reservation (journey-plan.cjs coachingRequests) is a conservative cap and is unchanged.
        coachingRequestBudgetRow(receipt, generations, { maximum: coachingMaximumForConsent(ABANDON_TWO_PLACES_CONSENT_MODE, 2), oneRequestPerSession: takes, sessionIdsVerified });
    });
    // Harness parity rows (catalog: no-cloud-stt, start-press-budget, owned-pages-closed), before the account is deleted. The
    // journey's own 'no Cloud STT request' row above counts only the pages it observes; the harness's definition is every page
    // of every context the journey opened (context-level requests and per-page sockets), so its parity row is written too.
    // Rows only while each bounded step is alive; the page close in its own step so a slow read can never skip it.
    await steps.step('harness parity counts', (alive) => {
        parity.tap.noCloudSttRow(aliveReceipt(receipt, alive));
        parity.tap.startPressRow(aliveReceipt(receipt, alive), parity.budget);
    });
    await steps.step('owned pages closed', (alive) => parity.tap.ownedPagesClosedRow(aliveReceipt(receipt, alive)), PARITY_CLOSE_STEP_MS);
    // A signup that died before its uid was read is still found by its created email.
    if (owner.uid || owner.email) {
        // Sam, #1662 RETURN on f527a033 (item 1): ONE owned deletion; its own settlement decides the row.
        await finalizeOwnedCleanup(steps, receipt, new OwnedCleanup(
            () => cleanupRunOwnedAccount({ admin: admin as never, capturedUid: owner.uid, createdEmail: owner.email, runOwnedPrefix: RWT_ACCOUNT_PREFIX,
                // AHT-09/10 only: their one context is every writer. AHT-11's other devices close after this, so it never closes a take.
                stoppedTakes: parity.oneContext ? { writersClosedAt: () => parity.tap.ownedPagesClosedAt, unsettledSaves: () => parity.tap.unsettledSaves } : undefined })));
    }
    await steps.step('telemetry rows', () => telemetryClassRows(receipt, tap, claimed, false));
    // Codex P2 on 76a0bf6e: work that must be reported (closing extra devices) runs before the report seals the steps.
    if (beforeReport) await beforeReport();
    steps.report(receipt);
    receipt.write(testInfo, bindReadbackJourneys(tap.events, { recording: [], feedback: false }), tap.trafficTypes());
}

async function abandonAndReturn(page: Page, testInfo: TestInfo, variant: AbandonVariant): Promise<void> {
    const suite = `${ABANDON_SUITE}-${variant}`;
    const receipt = new RwtReceipt(`${ABANDON_SUITE}-${variant}`);
    const tap = new AnalyticsTap();
    const generations = new CoachingGenerationTap();
    const cloud = { requests: 0 };
    observe(page, tap, generations, cloud);
    // J5.c (PO, Dec 8 05:57Z): Storage writes on every page of the journey, and the left take's recovery facts (close-tab only),
    // gathered as the journey goes and judged once, in the finalization, before the account is deleted.
    const storage = { writes: 0 };
    countStorageWrites(page, storage);
    const recoveryFacts = emptyClosedTabRecoveryFacts();
    let recoveryProbe: RecoveryProbe | null = null;
    // Harness parity: Cloud STT and Start presses on every page of this journey's one context (the close-tab variant's reopened
    // tab is a page of the same context, so it is covered too). Attached in the body, before the first navigation.
    const parity = new HarnessParityTap();
    const parityBudget = variant === 'navigate-away' ? AHT09_START_PRESS_BUDGET : AHT10_START_PRESS_BUDGET;
    const owner: RunOwner = { email: '', uid: '' };
    // #1593 fail early: an unexpected failure, refusal or stall ends the journey in seconds, not at the 30-minute timeout.
    const watch = armWatchdog({ page, tap, profile: watchProfileFor(suite), label: suite });
    const takes: string[] = [];
    let claimed = false;
    let rowsBeforeFirst: RowFacts[] | null = null;
    // #1835: set on the account's first Practice visit; every capture-capable press is confirmed through it first.
    let consentGate: CaptureConsentGate | null = null;
    // #1593 case 10 (CLI's accepted oracle b6fab3a9 + receiving proposal 6272559858/6272635456): the displaced take is judged
    // by complete account-scoped reads at A (first take recording), B (successor recording) and C (saved), with each take's
    // identity bound passively from its own create_session_and_update_usage exchange (phase taken at REQUEST time).
    const recoveryRunId = `${process.env.GITHUB_RUN_ID ?? 'local'}-${process.env.GITHUB_RUN_ATTEMPT ?? '1'}-${variant}`;
    const recoveryDb = admin as unknown as RecoveryDb;
    const creations = new SessionCreateBinding((() => { try { return new URL(SUPABASE_URL).origin; } catch { return ''; } })(), () => owner.uid);
    creations.attach(page);
    const fence: FenceCaptures = {};
    let firstPressAt: number | null = null;
    let startObservationSettled = false;
    let startObservationArmed = false;
    const recordFirstSetup = async (alive: () => boolean) => {
        if (!startObservationArmed || startObservationSettled) return;
        const elapsed = firstPressAt === null ? null : Date.now() - firstPressAt;
        const model = await page.evaluate(() => {
            const root = document.documentElement;
            const statuses = new Set(['idle', 'download-required', 'loading', 'ready', 'init-failed', 'error', 'absent']);
            const raw = (window as unknown as { __rwtModelStatusHistory__?: string[] }).__rwtModelStatusHistory__;
            const clean = (value: string | null) => value !== null && statuses.has(value) ? value : 'unknown';
            const ready = root.getAttribute('data-stt-ready');
            const runtime = root.getAttribute('data-runtime-state');
            return {
                history: Array.isArray(raw) ? raw.slice(-16).map(clean).join('>') : null,
                status: clean(root.getAttribute('data-model-status')),
                engineReady: ready === 'true' ? true : ready === 'false' ? false : null,
                recording: runtime === null ? null : runtime === 'RECORDING',
            };
        }).catch(() => null);
        if (!alive()) return;
        startObservationSettled = true;
        receipt.meta.firstPrivateModelStatusHistory = model?.history ?? null;
        receipt.meta.firstPrivateModelStatus = model?.status ?? null;
        receipt.meta.firstPrivateEngineReady = model?.engineReady ?? null;
        receipt.meta.firstPrivateRecording = model?.recording ?? null;
        receipt.meta.firstPrivatePressElapsedMs = elapsed;
    };
    // #1593 (Sam, #1662 RETURN control 1): ONE owned finalization — the body's finally and the suite's afterEach
    // (which Playwright runs after a timeout) run this same memoized closure exactly once.
    const finish = finalizer.once(async () => {
        // Sam, #1662 RETURN: every step is bounded and isolated, so cleanup and the receipt always run.
        const steps = new FinalizationSteps();
        await steps.step('first Private model observation', recordFirstSetup, 1_500);
        // Case 10: passive listeners end with the journey; raw identities never reach a receipt.
        await steps.step('session binding detach', () => { creations.detach(); receipt.forbid(...creations.identities()); });
        // Codex P2 r4313846488: a failure still queued in PostHog reaches the tap BEFORE the watchdog's terminal scan
        // (bounded; page-independent, since a finalizer may run after its tabs closed).
        await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
        await steps.step('watchdog', () => watch.record(receipt));
        // J5.c: judged after the watchdog's window (its replay is the person opening SpeakSharp again, not part of the journey)
        // and before finishJourney closes the pages and deletes the account. Close-tab only; navigate away saves its take.
        if (variant === 'close-tab') {
            await judgeClosedTabRecovery(steps, receipt, { facts: recoveryFacts, probe: recoveryProbe, uid: owner.uid, baseline: rowsBeforeFirst, generations, storage });
        }
        await finishJourney(receipt, testInfo, tap, generations, owner, claimed, cloud, takes, rowsBeforeFirst, { tap: parity, budget: parityBudget, oneContext: true }, steps);
    });
    try {
        await parity.attach(page.context());
        await suppressPageSnapshot(testInfo);
        claimed = await prepareRunOwnedAccount(page, receipt, owner, `abandon-${variant}`, admin, SERVICE_ROLE);
        if (!claimed) return;
        await openOpenMic(page, async () => { consentGate = await settleRunConsent(page, receipt, owner); });
        // The account's rows before the first take: the baseline the left take's persistence is read against.
        rowsBeforeFirst = await readRows(owner.uid);
        // Case 10: the identity baseline before ANY possible Start, and phase A armed before it (cold setup may auto-start).
        fence.beforeFirst = await readBaselineRows(recoveryDb, owner.uid);
        creations.arm('A');
        if (variant === 'navigate-away') {
            startObservationArmed = await page.evaluate(installModelStatusHistory).then(() => true).catch(() => false);
        }
        if (variant === 'navigate-away') {
            await startJ5bFirstTake(page, requireGate(consentGate), receipt, () => { firstPressAt ??= Date.now(); });
        } else {
            await startFirstPrivateTake(receipt, page, `abandon-${variant}-1`, requireGate(consentGate));
        }
        // Audit Dec 23: the mid-take point counts from here, the moment the first take was seen recording (never from the
        // press, which on a cold model includes the download).
        const recordingSeenAt = Date.now();
        if (startObservationArmed) {
            const observation = new FinalizationSteps();
            await observation.step('first Private model observation', recordFirstSetup, 1_500);
        }
        // Audit Dec 23: was a fixed 8 s. Now RECORDING + a non-empty draft + at least 5.5 s since recording was seen (cap 30 s).
        const midTakeAt = await waitForMidTake(page, recordingSeenAt, MID_TAKE_CAP_MS);
        receipt.meta.midTakeReachedMs = midTakeAt.reached ? midTakeAt.atMs : null;
        const during = await tabState(page);
        // Case 10 A: the first take as it records — strict live-track read, complete rows and current authority.
        const firstRead = await readSnapshot(recoveryDb, recoveryRunId, owner.uid);
        fence.first = { recording: await readRecording(page), snapshot: firstRead.snapshot, duplicate: firstRead.duplicateIdentity };
        creations.arm(null);
        const midTake = during.runtimeState === 'RECORDING' && during.liveTracks > 0 && midTakeAt.reached;
        receipt.row('take is recording before leaving', midTake ? 'PASS' : 'HOLD', midTake
            ? 'a Private take was recording with a live microphone and a draft, past the 5 s floor, when the person left'
            : !midTakeAt.reached
                ? 'the take showed no recording with a draft past the 5 s floor within 30 s, so abandonment was not exercised'
                : 'the take was not recording when the person left, so abandonment was not exercised', { ...during, midTakeReached: midTakeAt.reached });
        if (!midTake) return;

        if (variant === 'navigate-away') {
            const notice = page.getByTestId('mic-silent-notice');
            const shownBefore = await notice.count() > 0;
            const mutedTracks = await page.evaluate(setMicMutedInPage, true);
            const shownWhileMuted = await notice.waitFor({ state: 'visible', timeout: MUTED_SHOWN_LIMIT_MS }).then(() => true, () => false);
            await page.evaluate(setMicMutedInPage, false);
            const clearedAfter = shownWhileMuted && await notice.waitFor({ state: 'detached', timeout: MUTED_CLEARED_LIMIT_MS }).then(() => true, () => false);
            const muted = mutedMicVerdict({ mutedTracks, shownBefore, shownWhileMuted, clearedAfter });
            receipt.row('a muted microphone is said on screen and clears when sound returns', muted.status, muted.detail, { mutedTracks, shownBefore, shownWhileMuted, clearedAfter });
        }

        let returned = page;
        // J5.c: the reopened page's open answers (close-tab only).
        let reopenedRpc: ReturnType<typeof recordInstanceRpc> | null = null;
        // J5.c: the moment the person left (its last lease heartbeat and slot renewal are no later), the base of every bound.
        let leftAt = Date.now();
        // J5.c: the reopened tab's entry, observed before any app wait (close-tab only).
        let entry: ReturnEntryFacts | null = null;
        // #1593 (Sam, #1662 RETURN control 3): the left take's lease and the truthful return refusal are expected from the
        // leave until the return Start has been judged; the next take is strict.
        watch.setFaultPhase(true);
        if (variant === 'navigate-away') {
            // #1258 run 38876623812: the product asks before leaving a live recording. Unanswered, Playwright dismisses it
            // (the person's Cancel) and the page rightly stays; a person leaving answers Leave. Only the first exact leave
            // confirm is accepted; every other dialog is dismissed and counted (Sam 6218709582). Counts only, no text stored.
            const dialogs = newLeaveDialogs();
            const answerLeave = (d: Dialog) => {
                void (answerLeaveDialog(dialogs, { type: d.type(), message: d.message() }) === 'accept' ? d.accept() : d.dismiss());
            };
            page.on('dialog', answerLeave);
            let arrived = false;
            try {
                // Sam #1811 RETURN item 2: record this navigation's readiness writes from here, so a stale `true` from /session
                // can never stand in for the destination's.
                await markBeforeLeave(page);
                leftAt = Date.now();
                await openProductsItem(page, 'focus-points');
                arrived = await page.waitForURL(/\/practice\?product=focus-points/, { timeout: 45_000 }).then(() => true, () => false);
            } finally { page.off('dialog', answerLeave); }
            const asked = leavePromptVerdict({ ...dialogs, arrived });
            receipt.row('leave prompt answered Leave', asked.status, asked.detail, { ...dialogs, arrived });
            if (asked.status !== 'PASS') return;
            // The leave destination must be ready FOR THIS NAVIGATION before its microphone state is read: the route readiness
            // App.tsx reset on the destination and set again there, and the Focus Points destination's own UI mounted
            // (helpers/rwtLeaveDestinationReady.ts). Bounded at 30 s; throws with its reason, never a silent pass.
            await waitForLeaveDestinationReady(page, 30_000);
            await page.waitForTimeout(3_000);
            const afterLeaving = await tabState(page);
            const left = releasedVerdict(afterLeaving, 'after leaving');
            receipt.row('leaving mid-recording releases the microphone', left.status, left.detail, { ...afterLeaving });
            // #1593 (live case 9, run 39167895568): Focus Points opens its setup as a MODAL over the header, which
            // intercepted the Products click for 20 s. A person closes it before using Products again — exactly as the
            // pending-start and returning-user journeys do — so the return below is reachable.
            const setupOpen = await page.getByTestId('objective-setup-dialog').waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);
            if (setupOpen) {
                await page.keyboard.press('Escape');
                await expect(page.getByTestId('objective-setup-dialog')).toHaveCount(0, { timeout: 10_000 });
            }
            await openProductsItem(page, 'open-mic');
            await page.waitForURL(/\/session/, { timeout: 45_000 });
        } else {
            // A person closing the tab sees the browser's "Leave site?" and chooses Leave.
            let leavePrompt = false;
            page.on('dialog', (d) => {
                if (d.type() === 'beforeunload') { leavePrompt = true; void d.accept(); } else { void d.dismiss(); }
            });
            const context = page.context();
            // J5.c (PO, Dec 8 05:57Z): recovery is judged for a take the server held a checkpoint of when it was left. The take
            // keeps recording until the server holds its first one, bounded at 30 s; none by then is the product's failure.
            // Sam (Dec 8 07:04Z): that take is the one its own Start created (phase A), kept by id for every later read.
            const preClose = await waitForCheckpoint(owner.uid, creations, 30_000);
            recoveryFacts.leftTake = preClose.take;
            recoveryFacts.checkpointBeforeLeave = preClose.checkpoint;
            const closed = page.waitForEvent('close', { timeout: 30_000 }).then(() => true).catch(() => false);
            // #2072: this close is planned, so a CDP detach that reports before Playwright's `close` is not a lost source.
            planPageClose(page);
            leftAt = Date.now();
            await page.close({ runBeforeUnload: true });
            const tabClosed = await closed;
            // Audit Dec 23: the close alone always passed; the product's own leave prompt is now required too.
            const release = closeTabReleaseVerdict({ tabClosed, leavePrompt });
            receipt.row('leaving mid-recording releases the microphone', release.status, release.detail, { leavePrompt, tabClosed });
            returned = await context.newPage();
            // #1593: its identity and proven document tracking are in place before its first navigation.
            await rwtPageReady(returned);
            watch.setPage(returned);
            observe(returned, tap, generations, cloud);
            countStorageWrites(returned, storage);
            // J5.c: the reopened page's own open answers decide the enforcement its recovery is judged under.
            const returnedRpc = recordInstanceRpc(returned);
            reopenedRpc = returnedRpc;
            creations.attach(returned);
            await installMicAcquisitionCounter(returned);
            // J5.c (Sam, Dec 7 13:47 ET): observe the occupied shell vs the admitted app BEFORE any Open Mic or app-ready wait;
            // only an admitted tab goes on to the recording lease, the microphone and the engine.
            entry = await enterAfterClose(returned, leftAt);
            if (entry.final !== 'admitted') {
                // Not admitted within the server's own bound: the left take's fate is still read and reported on its own row.
                const baseline = rowsBeforeFirst;
                await returnedRpc.settle();
                recoveryFacts.enforcement = recoveryEnforcementOf(returnedRpc.opens.map(enforcementOf));
                recoveryFacts.atReturn = await readRecoveryRows(owner.uid).then((rows) => recoveryRowsSince(baseline, rows), () => null);
                if (recoveryFacts.atReturn) addCompletedTakeIds(takes, recoveryFacts.atReturn);
                recoveryProbe = { page: returned, leftId: leftTakeIdOf(recoveryFacts), admitted: false, replacementId: null, leftAt };
                const refused = returnStartVerdict({ entry, firstPressRecorded: false, refusal: 'none', boundedPressRecorded: null });
                receipt.row('return Start is truthful', refused.status, refused.detail, entryEvidence(entry));
                return;
            }
            await openProductsItem(returned, 'open-mic');
            await returned.waitForURL(/\/session/, { timeout: 45_000 });
        }

        await returned.locator('html[data-app-visible-ready="true"]').waitFor({ timeout: 60_000 });
        const told = variant === 'close-tab'
            ? toldAtOnceVerdict(await returned.locator(INTERRUPTED_TOLD).first().waitFor({ state: 'visible', timeout: INTERRUPTED_TOLD_LIMIT_MS }).then(() => true, () => false))
            : null;
        await returned.waitForTimeout(3_000);
        const back = await tabState(returned);
        const noResume = releasedVerdict(back, 'after returning');
        receipt.row('return does not resume the abandoned take', noResume.status, noResume.detail, { ...back });
        const notice = returned.getByTestId('session-recovery-actions');
        const shown = await notice.count() > 0;
        const noticeText = shown ? await returned.getByTestId('session-recovery-message').innerText().catch(() => '') : '';
        // The left take's persistence as the server holds it, against the pre-first-Start baseline, read before the notice is
        // dismissed and before the next take; the next-take baseline is unchanged. Server truth judges the notice for BOTH
        // variants (Codex P1 r4296551963, Sam 6219377681 option a).
        const rowsAtReturn = await readRows(owner.uid);
        // Two distinct observations (Sam 6220514829): whether any transcript persisted (judges the notice), and whether the
        // left take was saved exactly once (the navigate-away idempotency gate). Both from the complete new-row set.
        const leftTakeSaved = priorTakeSaved(rowsBeforeFirst, rowsAtReturn);
        const leftTakeOnce = leftTakeSavedOnce(rowsBeforeFirst, rowsAtReturn);
        const leftTakeRows = newRowsSince(rowsBeforeFirst, rowsAtReturn);
        addCompletedTakeIds(takes, leftTakeRows);
        const leftTakeRowCounts = { newRows: leftTakeRows.length, newCompleted: leftTakeRows.filter((r) => r.status === 'completed').length };
        if (variant === 'navigate-away') {
            // Codex P1 r4296551953 / r4297070691: Leave is "Stop and save" — exactly one completed row for the left take.
            // Audit Dec 23 (#8): the one completed row also holds words and a duration within [5 s, first press → leave].
            const leftRow = leftTakeOnce ? await readSavedValues(owner.uid, leftTakeRows[0]?.id ?? null) : null;
            const pressToLeaveMs = firstPressAt === null ? null : leftAt - firstPressAt;
            const kept = leftTakeValuesVerdict({ savedOnce: leftTakeOnce, duration: leftRow?.duration, totalWords: leftRow?.total_words, pressToLeaveMs });
            receipt.row('leaving saved the left take', kept.status, kept.detail, { leftTakeOnce, leftTakeSaved, ...leftTakeRowCounts,
                valuesRead: leftRow !== null, pressToLeaveMs });
        } else {
            // J5.c (Sam, Dec 7 14:02 ET; PO, Dec 8 05:57Z): the take left by closing the tab, reported apart from whether the person
            // can record again. Read on return, before the next take; judged with the replay and History at the end. With
            // enforcement ON the reopened page decides at once (after the left take's lease lapses, a retry within 30 s).
            const baseline = rowsBeforeFirst;
            await reopenedRpc?.settle();
            recoveryFacts.enforcement = reopenedRpc ? recoveryEnforcementOf(reopenedRpc.opens.map(enforcementOf)) : null;
            const noticeShown = await returned.getByTestId('session-closed-tab-saved')
                .waitFor({ state: 'visible', timeout: recoveryFacts.enforcement === 'OFF' ? 5_000 : 35_000 }).then(() => true, () => false);
            const noticeText = noticeShown ? await returned.getByTestId('session-closed-tab-saved-message').innerText().catch(() => null) : null;
            recoveryFacts.atReturn = await readRecoveryRows(owner.uid).then((rows) => recoveryRowsSince(baseline, rows), () => null);
            // Sam (Dec 8 07:04Z): the row on return is the left take only by its bound id, never because it is the only new row.
            const leftId = leftTakeIdOf(recoveryFacts);
            const leftRow = leftId ? recoveryFacts.atReturn?.find((r) => r.id === leftId) ?? null : null;
            recoveryFacts.notice = {
                shown: noticeShown,
                exactCopy: noticeShown && noticeText !== null && leftRow?.recoveredSeconds != null
                    ? closedTabNoticeExact(noticeText, leftRow.recoveredSeconds) : null,
            };
            recoveryFacts.chargeAtReturn = leftRow ? await readRecoveryCharge(owner.uid, leftRow.id) : null;
            recoveryProbe = { page: returned, leftId, admitted: true, replacementId: null, leftAt };
        }
        const noticeClaim = recoveryNoticeVerdict({
            shown,
            state: shown ? await notice.getAttribute('data-recovery-state') : null,
            ...classifyRecoveryClaim(noticeText),
            priorTakeSaved: leftTakeSaved,
        });
        const recovery = told ? worseVerdict(noticeClaim, told) : noticeClaim;
        receipt.row('recovery notice is truthful', recovery.status, recovery.detail,
            { shown, leftTakeSaved, unresolvedBanner: await returned.getByTestId('session-unresolved-recovery').count() > 0 });
        if (shown) await returned.getByTestId('session-recovery-dismiss').click();
        // A selected nightly may end here (J5.b), only with the left take saved, nothing resumed, and the server's own answer that the take's lease
        // is released. Asked only when checks were picked, so a full nightly waits for nothing new.
        if (variant === 'navigate-away' && await leftTakeSettledForCheckpoint(receipt, noResume.status === 'PASS',
            () => creations.awaitRelease('A', LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS))) stopAtCheckpoint(receipt, 'the next take starts');

        // The next take: the person presses Start; if the product says why it refused, they wait as it says and press once more.
        const rowsBeforeNext = await readRows(owner.uid);
        // Case 10: the baseline before the successor's first possible Start, and phase B armed before that press.
        fence.beforeSuccessor = await readBaselineRows(recoveryDb, owner.uid);
        // Audit Dec 23 (#11): no readiness wait before the press. The first moment a capture control is enabled is caught with the
        // model status of that same page task: enabled while `loading` is a false ready (FAIL), judged on the return Start row.
        const returnProbe: ReturnControlProbe = await returned.waitForFunction(enabledCaptureControlInPage, undefined, { timeout: 600_000 })
            .then((h) => h.jsonValue() as Promise<ReturnControlProbe>).catch(() => null);
        const probeVerdict = returnControlProbeVerdict(returnProbe);
        if (probeVerdict.status !== 'PASS') {
            receipt.row('return Start is truthful', probeVerdict.status, probeVerdict.detail,
                { returnControl: returnProbe?.control ?? null, returnStatus: returnProbe?.status ?? null, ...entryEvidence(entry) });
            watch.setFaultPhase(false);
            return;
        }
        creations.arm('B');
        // #1835 (Sam, #1916): the owner's row is read back inside each later capture-capable press too, immediately before its click.
        await pressCaptureControl(returned, ['mic-start'], { waitMs: 600_000, beforeClick: () => requireGate(consentGate).confirm() });
        const firstPressRecorded = await isRecording(returned, 30_000);
        let refusal: StartRefusalCopy = 'none';
        let boundedPressRecorded: boolean | null = null;
        const timing: Record<string, number> = {};
        if (!firstPressRecorded) {
            refusal = await startRefusalCopy(returned);
            timing.refusalAtMs = Date.now() - leftAt;
            if (refusal !== 'none') {
                // J5.c (Sam, Dec 7 14:02 ET): a truthful refusal is diagnostic, never a pass. The person waits out the left take's
                // lease as the copy says, then presses ONCE; only a recording passes. No immediate re-press, no take-over.
                const waitMs = leftAt + LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS - Date.now();
                if (waitMs > 0) await returned.waitForTimeout(waitMs);
                // Codex P2 r4314462589: the expected first refusal is spent — the bounded retry is strict, as on the two-device
                // take-over: a refusal or an allowed lease failure of THIS press trips the watchdog at once.
                watch.setStartRefusedAllowed(false);
                watch.setFaultPhase(false);
                timing.boundedPressAtMs = Date.now() - leftAt;
                await pressCaptureControl(returned, ['mic-start'], { beforeClick: () => requireGate(consentGate).confirm() });
                boundedPressRecorded = await isRecording(returned, 60_000);
            }
        }
        const start = worseVerdict(returnStartVerdict({ entry, firstPressRecorded, refusal, boundedPressRecorded }), probeVerdict);
        receipt.row('return Start is truthful', start.status, start.detail,
            { firstPressRecorded, refusal, boundedPressRecorded, ...timing, ...entryEvidence(entry),
                returnControl: returnProbe?.control ?? null, returnStatus: returnProbe?.status ?? null });
        watch.setFaultPhase(false);
        if (start.status !== 'PASS') return;
        // Case 10 B: the successor as it records, BEFORE Stop — the displaced take's fence must already hold.
        // The app creates the take's row just after it shows RECORDING: wait for that answer, then read once, still recording.
        const successorCreated = await creations.awaitCreation('B', SUCCESSOR_CREATION_MS);
        const successorRead = await readSnapshot(recoveryDb, recoveryRunId, owner.uid);
        fence.successor = { recording: await readRecording(returned), snapshot: successorRead.snapshot, duplicate: successorRead.duplicateIdentity, created: successorCreated };
        creations.arm(null);
        await returned.waitForTimeout(Math.round((fixture.entry.speechSeconds + 4) * 1000));
        await stopBenchmarkRecording(returned, `abandon-${variant}-2`, 180_000);
        await expect(returned.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
        const nextId = await persistedId(returned);
        if (nextId) takes.push(nextId);
        // Audit Dec 23 (#8, J5.c): the successor's review as the person sees it right after Stop, read before anything navigates.
        const successorReview = variant === 'close-tab' ? await readReviewCardRows(returned) : null;
        // Case 10 C: the saved successor, the final rows and a successfully read absent authority; the displaced take must
        // remain permanently fenced (CLI's oracle b6fab3a9, replacing the zero-active rule that rejected it).
        // The app releases the take's lease just after it marks the take saved: wait for that answer, then read once.
        const successorReleased = await creations.awaitRelease('B', LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS);
        const afterSave = await readSnapshot(recoveryDb, recoveryRunId, owner.uid);
        const savedSessionId: RecoveryRead<string | null> = { state: 'observed', value: nextId };
        const only = recoveryFenceRow(creations, fence, afterSave, savedSessionId, recoveryRunId, owner.uid, successorReleased);
        receipt.row('next take saves only itself', only.status, only.detail, { ...only.evidence, rowsBefore: rowsBeforeNext.length });
        if (recoveryProbe && only.status === 'PASS' && nextId) recoveryProbe.replacementId = nextId;
        if (variant === 'navigate-away' && only.status === 'PASS') {
            watch.setFaultPhase(true); // the cancelled start's own failure is expected
            await cancelRepeatBeforeRecording(returned, requireGate(consentGate), receipt, owner.uid);
            watch.setFaultPhase(false);
        }
        if (variant === 'close-tab' && successorReview) {
            // Audit Dec 23 (#8, #36): the successor's review right after Stop shows the SAVED words and pace, and the take reopened
            // from Analytics by its id shows the saved transcript (digest, before and after a reload) and the saved pace and
            // um/uh/ah headline. The row is read by id; numbers and text stay in memory, only verdicts reach the receipt.
            const successorRow = await readSavedValues(owner.uid, nextId);
            const review = reviewShownValuesVerdict({ row: successorRow, ...successorReview });
            receipt.row('the review of the next take shows its saved words and pace', review.status, review.detail, { reason: review.reason, savedRowRead: successorRow !== null });
            const successorDigest = savedTranscriptDigest(successorRow);
            const seen = nextId && successorDigest ? await reopenSavedTake(returned, nextId)
                : { listed: false, detailShown: false, before: null, reloadShown: false, after: null };
            const statReads: { pace: StatRead; fillers: StatRead }[] = seen.reloadShown
                ? [await returned.evaluate(savedStatCardsInPage).catch(() => ({ pace: null, fillers: null }))] : [];
            const reopened = worseVerdict(reviewReopenVerdict({ ...seen, savedId: nextId, savedDigest: successorDigest }),
                savedStatsShownVerdict({ row: successorRow, reads: statReads }));
            receipt.row('the next take reopens with its saved transcript, pace and fillers', reopened.status, reopened.detail,
                { listed: seen.listed, detailShown: seen.detailShown, reloadShown: seen.reloadShown, statReads: statReads.length });
            // Nightly audit Dec 24 (M4, Sam's ruling): the same reloaded detail shows no legacy clarity score on this account's default
            // focus (only Custom may show it, labelled as the legacy diagnostic), and its Session improvement never names it. No wait.
            const clarityRead = seen.reloadShown ? await returned.evaluate(clarityDetailInPage, undefined).catch(() => null) : null;
            const clarityShown = legacyClarityDetailVerdict(clarityRead ? [clarityRead] : null);
            receipt.row('the next take reopens with no default clarity score', clarityShown.status, clarityShown.detail, { reason: clarityShown.reason, reloadShown: seen.reloadShown });
        }
    } catch (error) {
        // A reached checkpoint is the journey's normal end; no fault is expected any more, and `finish` below still settles and cleans up.
        if (error instanceof CheckpointReached) { watch.setFaultPhase(false); return; }
        receipt.row('scenario execution', 'FAIL', error instanceof Error ? error.name : 'scenario_error');
        throw error;
    } finally {
        await finish();
    }
}

test.describe('RWT — leaving a recording, and two tabs @live', () => {
    test.afterEach(async () => {
        await finalizer.drain();
    });

    test('navigate away mid-recording, return, and the next take saves only itself', async ({ page }, testInfo) => {
        test.setTimeout(1_800_000);
        await abandonAndReturn(page, testInfo, 'navigate-away');
    });

    test('close the tab mid-recording, reopen, and the next take saves only itself', async ({ page }, testInfo) => {
        test.setTimeout(1_800_000);
        await abandonAndReturn(page, testInfo, 'close-tab');
    });

    test('one account, two places: a same-browser tab is refused locally; another device is refused by the lease and takes over the one engine', async ({ page: tabA, browser, baseURL }, testInfo) => {
        test.setTimeout(1_800_000);
        const receipt = new RwtReceipt(TWO_TAB_SUITE);
        const tap = new AnalyticsTap();
        const generations = new CoachingGenerationTap();
        const cloud = { requests: 0 };
        observe(tabA, tap, generations, cloud);
        // Harness parity across BOTH places: tab A's context (and its same-browser tab) and the other device's context, each
        // attached before its first navigation.
        const parity = new HarnessParityTap();
        const owner: RunOwner = { email: '', uid: '' };
        const takes: string[] = [];
        let claimed = false;
        let rowsBeforeFirst: RowFacts[] | null = null;
        let sameBrowserTab: Page | null = null;
        let otherDevice: BrowserContext | null = null;
        // #1835: set on tab A's first Practice visit; every capture-capable press, in either place, is confirmed through it first.
        let consentGate: CaptureConsentGate | null = null;
        // #1593 fail early, across both places: tab A's context and the other device are closed together on a trip.
        const watch = armWatchdog({ page: tabA, tap, profile: watchProfileFor(TWO_TAB_SUITE), label: TWO_TAB_SUITE, contexts: () => [otherDevice] });
        // #1593 (Sam, #1662 RETURN control 1): ONE owned finalization — the body's finally and the suite's afterEach
        // (which Playwright runs after a timeout) run this same memoized closure exactly once.
        const finish = finalizer.once(async () => {
            // Sam, #1662 RETURN: every step is bounded and isolated, so cleanup and the receipt always run.
            const steps = new FinalizationSteps();
            // Codex P2 r4313846488: a failure still queued in PostHog reaches the tap BEFORE the watchdog's terminal scan
            // (bounded; page-independent, since a finalizer may run after its tabs closed).
            await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
            await steps.step('watchdog', () => watch.record(receipt));
            // Sam, #1662 RETURN on f527a033 (item 2): each close is its own bounded, isolated step — a hung first close can
            // neither block the drain nor skip the second close. Codex P2 on 76a0bf6e: they run after the coaching settle
            // and cleanup but BEFORE the report, so a failed or timed-out close is in the receipt.
            await finishJourney(receipt, testInfo, tap, generations, owner, claimed, cloud, takes, rowsBeforeFirst, { tap: parity, budget: AHT11_START_PRESS_BUDGET }, steps, async () => {
                await steps.step('same-browser tab close', () => sameBrowserTab?.close());
                await steps.step('other device close', () => otherDevice?.close());
            });
        });
        try {
            await parity.attach(tabA.context());
            await suppressPageSnapshot(testInfo);
            claimed = await prepareRunOwnedAccount(tabA, receipt, owner, 'two-tab', admin, SERVICE_ROLE);
            if (!claimed) return;
            rowsBeforeFirst = await readRows(owner.uid);
            await openOpenMic(tabA, async () => { consentGate = await settleRunConsent(tabA, receipt, owner); });
            await startFirstPrivateTake(receipt, tabA, 'two-tab-a', requireGate(consentGate));
            await tabA.waitForTimeout(3_000);

            // (1) SAME BROWSER (PM 6207105255): a second tab of this context meets this browser's own tab lock before any
            // server lease is involved. It must be refused truthfully and start no engine; A keeps recording.
            // #1593: from the second tab on, lease refusals and the displaced take are this journey's expected faults; the
            // take-over press itself is strict (setStartRefusedAllowed(false) below).
            watch.setFaultPhase(true);
            sameBrowserTab = await tabA.context().newPage();
            await rwtPageReady(sameBrowserTab);
            observe(sameBrowserTab, tap, generations, cloud);
            // Codex P1 r4309261415: the long waits of this phase run on the second tab, so its DOM is what can stall.
            watch.setPage(sameBrowserTab);
            await installMicAcquisitionCounter(sameBrowserTab);
            await openOpenMic(sameBrowserTab);
            await waitForPrivateEngineReady(sameBrowserTab, 600_000);
            await pressCaptureControl(sameBrowserTab, ['mic-start'], { beforeClick: () => requireGate(consentGate).confirm() });
            // Front-run F3: only this browser's own tab-lock copy refuses here; the account lease's copy on this tab is a FAIL.
            const localRefusal = await sameBrowserRefusalCopy(sameBrowserTab);
            await sameBrowserTab.waitForTimeout(2_000);
            const [refusedLocal, stillA] = [await tabState(sameBrowserTab), await tabState(tabA)];
            const local = sameBrowserRefusedVerdict({ ...localRefusal, tabB: refusedLocal, tabA: stillA });
            receipt.row('same-browser tab is refused', local.status, local.detail,
                { ...localRefusal, ...flatTabState('tabB', refusedLocal), ...flatTabState('tabA', stillA) });
            watch.setPage(tabA);
            await sameBrowserTab.close();
            sameBrowserTab = null;

            // (2) ANOTHER DEVICE: an isolated context, signed in normally to the SAME run-owned account. Only here does the
            // server's account lease decide: refused first, then the person's explicit second press takes over.
            otherDevice = await browser.newContext({ baseURL, permissions: ['microphone'] });
            // Harness parity: the other device's context, before its first page and navigation.
            await parity.attach(otherDevice);
            await routeVercelBypass(otherDevice, baseURL);
            const deviceB = await otherDevice.newPage();
            labelTestVisits(deviceB);
            // From here every long wait (sign-in, the cold press, the refusal, the take-over recording) runs on device B.
            watch.setPage(deviceB);
            // Sam, #1662 RETURN on f527a033 (item 7): the lease failure codes this phase expects are tab A's displacement only;
            // device B's own recording stays strict throughout the take-over (its expected first-press refusal is a refusal).
            watch.scopeFailureAllowance([tabA]);
            await applyRwtIdentity(otherDevice, deviceB, await rwtIdentityFor(browser));
            observe(deviceB, tap, generations, cloud);
            await installMicAcquisitionCounter(deviceB);
            if (!owner.signInOn) throw new Error('the run-owned account cannot sign in on another device');
            await owner.signInOn(deviceB);
            await openOpenMic(deviceB);
            await selectBenchmarkMode(deviceB, 'private');
            // #1593 (live case 11, run 39167899488): a fresh device has no model, and since #1415 the cold control is ONE
            // activation — consent, download AND start ("Download & start recording" = `onStart`). Under A's lease that
            // press is a Start the lease decides, so it is the person's first press here; the download-only setup helper
            // (which requires the status to leave `download-required`) asserted a control the product no longer has.
            // Sam, #1662 RETURN (lease-before-model): observe model work from BEFORE the first press through the refusal —
            // every model-asset request on device B, and every published model status (a final snapshot cannot prove no
            // prior work: loading → download-required would look clean).
            let modelRequestsB = 0;
            otherDevice.on('request', (r) => { if (/\/models\//.test(r.url())) modelRequestsB += 1; });
            // Case 11 window (Sam's 13:13 ACCEPT of PM 9fc69b51; RETURN on c8e5d59f): ONE continuous observation window in
            // each page, opened before the first press — A's runtime transitions and track continuity, B's model, microphone
            // and runtime history — closed by one synchronous read just before the take-over press. Bound to each page's
            // document by its token: a replaced document has no window, which is a lost observation, never zero activity.
            const windowToken = `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            let openedA = false;
            let openedB = false;
            const coldB = await pressPrivateStartForLease(deviceB, waitForPrivateEngineReady, async () => {
                // Do not count background idle→download-required availability as model work caused by Start.
                // Both windows still open before the actual first press and remain open through take-over.
                await deviceB.evaluate(installModelStatusHistory);
                openedA = await tabA.evaluate(openObservationWindow, { token: `${windowToken}-a`, recorderTestId: RECORDER_BAR }).catch(() => false);
                openedB = await deviceB.evaluate(openObservationWindow, { token: `${windowToken}-b`, recorderTestId: RECORDER_BAR }).catch(() => false);
                // #1835 (Sam, #1916): the owner's row is read back LAST, inside the press, immediately before its click.
                await requireGate(consentGate).confirm();
            }, (p, control, beforeClick) => pressCaptureControl(p, [control], { beforeClick, waitMs: 30_000, clickTimeoutMs: 30_000 }).then(() => undefined));
            // Sam, #1662 RETURN (lease-before-model): the lease decides BEFORE any engine or model work — the start handler
            // acquires it first (useSessionLifecycle acquireTakeLease). So the first press must be refused within a bounded
            // window, and on a cold device the model must still be `download-required` when it is: a refusal that only
            // arrives after model preparation began is a FAIL, never a slow PASS. Model work belongs to the take-over press.
            const refusalShownB = deviceB.getByText(BLOCKED_COPY).first();
            const refusedInTime = await refusalShownB.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
            const modelRequestsBeforeRefusal = modelRequestsB;
            // The hold the person waits. Sam (16:15 tail RETURN): both windows stay open THROUGH the take-over gesture — B marks
            // the end of its refusal window at the click itself, in its own realm; A is cut at B's gesture time — so nothing
            // between the last read and the gesture goes unobserved, and the take-over's own activity is never counted.
            await deviceB.waitForTimeout(2_000);
            const gestureArmed = await deviceB.evaluate(armTakeoverGesture, {}).catch(() => false);
            const modelRequestsBeforeGesture = modelRequestsB; // the take-over legitimately downloads the model afterwards

            // The person's explicit second press is the take-over — on whichever primary control the refused page renders
            // (still the cold `mic-download` when the lease refused before any download).
            // Codex P2 r4309303711: the expected refusal is spent — a refusal of THIS press trips the watchdog at once, and a
            // take-over that never records ends the scenario here instead of carrying on through the later waits.
            watch.setStartRefusedAllowed(false);
            await pressCaptureControl(deviceB, ['mic-start', 'mic-download'], { beforeClick: () => requireGate(consentGate).confirm() });
            const closedB = await deviceB.evaluate(closeObservationWindow, {}).catch(() => null);
            const gestureAt = closedB?.gestureAt ?? null;
            // B's gesture is in B's clock: map it into A's with MEASURED offsets and their actual uncertainty.
            const [clockA, clockB] = [await measureRealmClock(tabA), await measureRealmClock(deviceB)];
            const boundaryA = gestureAt !== null && clockA && clockB ? crossRealmBoundary(gestureAt, clockA, clockB) : null;
            const closedA = await tabA.evaluate(closeObservationWindow, boundaryA ?? {}).catch(() => null);
            const lost: ObservationClose = {
                token: null, boundary: 'none', boundaryUncertain: false, gestureAt: null, runtimeTransitions: [], runtimeNow: null, modelTransitions: [], modelNow: null,
                micAcquisitionsSinceOpen: null, tracksStoppedSinceOpen: 0, liveTracksAtOpen: 0, liveTracks: 0, recorderVisible: false,
            };
            const observedWindow = openedA && openedB && gestureArmed && boundaryA !== null && closedA?.token === `${windowToken}-a` && closedB?.token === `${windowToken}-b`;
            const refusal = leaseRefusalWindowVerdict({
                observed: observedWindow, refusalCopyShown: refusedInTime, cold: coldB, modelRequests: modelRequestsBeforeGesture, b: closedB ?? lost, a: closedA ?? lost,
            });
            receipt.row('another device is refused by the account lease', refusal.status, refusal.detail, {
                refusalCopyShown: refusedInTime, coldB, observedWindow, gestureMarked: gestureAt !== null, boundaryUncertainA: (closedA ?? lost).boundaryUncertain,
                clockMarginMs: boundaryA?.marginMs ?? -1,
                modelRequestsBeforeRefusal, modelRequestsBeforeGesture,
                modelTransitionsB: (closedB ?? lost).modelTransitions.length, micAcquisitionsB: (closedB ?? lost).micAcquisitionsSinceOpen ?? -1,
                runtimeTransitionsA: (closedA ?? lost).runtimeTransitions.length, tracksStoppedA: (closedA ?? lost).tracksStoppedSinceOpen,
                micAcquisitionsA: (closedA ?? lost).micAcquisitionsSinceOpen ?? -1,
                deviceBRuntimeAtGesture: (closedB ?? lost).runtimeNow, tabARuntimeAtGesture: (closedA ?? lost).runtimeNow,
            });
            if (!(await isRecording(deviceB, coldB ? 900_000 : 60_000))) throw new Error('the explicit take-over press did not start a recording');
            const displacedCopyShown = await tabA.getByText(DISPLACED_COPY).waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
            await expect.poll(async () => (await tabState(tabA)).liveTracks, { timeout: 20_000 }).toBe(0).catch(() => undefined);
            const [displacedA, takingB] = [await tabState(tabA), await tabState(deviceB)];
            const moved = takeOverVerdict({ tabA: displacedA, tabB: takingB, displacedCopyShown });
            receipt.row('take-over moves the one engine', moved.status, moved.detail,
                { displacedCopyShown, ...flatTabState('tabA', displacedA), ...flatTabState('deviceB', takingB) });
            // Codex P2 r4309443360: the displaced take's lease codes were the expected faults; from here device B's own
            // recording and save are strict — B failing with a lease code is never excused.
            watch.setFaultPhase(false);

            await deviceB.waitForTimeout(6_000);
            await stopBenchmarkRecording(deviceB, 'two-tab-b', 180_000);
            await expect(deviceB.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
            await expect(tabA.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
            const takeOverId = await persistedId(deviceB);
            const displacedId = await persistedId(tabA);
            for (const id of [displacedId, takeOverId]) if (id) takes.push(id);
            const rows = await readRows(owner.uid);
            const closed = takeOverRowsVerdict(rows, displacedId, takeOverId);
            receipt.row('both takes saved, none left active', closed.status, closed.detail,
                { rows: rows.length, activeAfter: rows.filter((r) => r.status === 'active').length, distinctTakes: displacedId !== takeOverId });
            // Front-run F4 (harness takeover-fences-old-owner): the old owner's take is fenced by the SERVER, permanently, as
            // displaced — read by the service role, after both takes saved (the stamp is never cleared). No ids in the receipt.
            const oldOwnerFence = displacedFenceVerdict({ read: await readDisplacedFence(displacedId), displacedId, takeOverId, ownerId: owner.uid });
            receipt.row('displaced take is permanently fenced', oldOwnerFence.status, oldOwnerFence.detail, { ...oldOwnerFence.evidence });
        } catch (error) {
            receipt.row('scenario execution', 'FAIL', error instanceof Error ? error.name : 'scenario_error');
            throw error;
        } finally {
            await finish();
        }
    });

    // J6 strict one-instance (PO 2026-12-06: "One-instance rule for MVP --- keeps strict refusal"; a login is valid until it is
    // closed). G0–G4 are judged by rwtOneInstance.ts; the receipt meta `oneInstance` is set ONLY from G0, and the runner passes
    // J6 only when it is STRICT_ENFORCED (regression-sequence.cjs requireMeta). Nothing here waits out a lapse: entry after a
    // timer is not a close.
    test('one account, one open app: a second tab and another device are refused until the first is closed', async ({ page: tabA, browser, baseURL }, testInfo) => {
        test.setTimeout(1_800_000);
        const receipt = new RwtReceipt(ONE_INSTANCE_SUITE);
        receipt.meta[ONE_INSTANCE_META_KEY] = 'UNVERIFIED';
        const tap = new AnalyticsTap();
        const generations = new CoachingGenerationTap();
        const cloud = { requests: 0 };
        observe(tabA, tap, generations, cloud);
        const parity = new HarnessParityTap();
        const owner: RunOwner = { email: '', uid: '' };
        const takes: string[] = [];
        let claimed = false;
        let rowsBeforeFirst: RowFacts[] | null = null;
        let sameBrowserTab: Page | null = null;
        let otherDevice: BrowserContext | null = null;
        let consentGate: CaptureConsentGate | null = null;
        const rpcA = recordInstanceRpc(tabA, { g0Trace: true });
        const watch = armWatchdog({ page: tabA, tap, profile: watchProfileFor(ONE_INSTANCE_SUITE), label: ONE_INSTANCE_SUITE, contexts: () => [otherDevice] });
        const finish = finalizer.once(async () => {
            const steps = new FinalizationSteps();
            await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
            await steps.step('watchdog', () => watch.record(receipt));
            await finishJourney(receipt, testInfo, tap, generations, owner, claimed, cloud, takes, rowsBeforeFirst, { tap: parity, budget: ONE_INSTANCE_START_PRESS_BUDGET }, steps, async () => {
                await steps.step('same-browser tab close', () => { if (!sameBrowserTab) return undefined; planPageClose(sameBrowserTab); return sameBrowserTab.close(); });
                await steps.step('other device close', () => otherDevice?.close());
            });
        });
        try {
            await parity.attach(tabA.context());
            await suppressPageSnapshot(testInfo);
            claimed = await prepareRunOwnedAccount(tabA, receipt, owner, 'one-instance', admin, SERVICE_ROLE);
            if (!claimed) return;
            rowsBeforeFirst = await readRows(owner.uid);
            await openOpenMic(tabA, async () => { consentGate = await settleRunConsent(tabA, receipt, owner); });

            // G0: the answer that admitted THIS page decides — the latest open A received before its take. Only an exact true
            // proves enforcement ON; the meta is written from this verdict alone.
            // Sam, 12-18: a refused open admits only through the strict same-login handoff plus the stable ready view.
            const { verdict: g0, evidence: proof } = await captureG0Decision(rpcA.settle, () => ({
                latestOpen: rpcA.latestOpen(), calls: rpcA.calls(), complete: rpcA.traceComplete(),
            }), () => readG0Views(tabA, rpcA.waits));
            receipt.meta[ONE_INSTANCE_META_KEY] = g0.mode;
            // On a non-passing G0 only, the capped content-free trace of A's calls, and on FAIL its one fixed class.
            receipt.row('one-instance enforcement is on for this run', g0.status, g0.detail, { mode: g0.mode, opensSeenA: rpcA.opens.length,
                admittedBy: g0.admittedBy, ...proof,
                ...(g0.status !== 'PASS' && !rpcA.traceComplete() ? rpcA.traceGaps() : {}),
                ...(rpcA.waits.size ? { g0Wait: [...rpcA.waits][0] } : {}) });
            rpcA.endTrace();
            if (g0.mode !== 'STRICT_ENFORCED') return; // OFF or unverified: the strict rule cannot be judged; the runner HOLDs J6.

            // Audit Dec 23: was a fixed 3 s. Now A is recording and its take's lease heartbeat has been answered (the app beats
            // every 5 s), cap 15 s; the G1/G2 reads below still judge whether A records.
            const beatsA = countLeaseHeartbeats(tabA);
            await startFirstPrivateTake(receipt, tabA, 'one-instance-a', requireGate(consentGate));
            const aSettledFrom = Date.now();
            const aRecording = await isRecording(tabA, 15_000);
            const aBeat = await expect.poll(() => beatsA.answered, { timeout: Math.max(1, aSettledFrom + 15_000 - Date.now()) })
                .toBeGreaterThan(0).then(() => true, () => false);
            receipt.meta.firstBrowserRecordingSettled = aRecording && aBeat;

            // G1: a second tab of the SAME browser. It loads the app and must stop at the admission screen.
            sameBrowserTab = await tabA.context().newPage();
            await rwtPageReady(sameBrowserTab);
            observe(sameBrowserTab, tap, generations, cloud);
            watch.setPage(sameBrowserTab);
            await installMicAcquisitionCounter(sameBrowserTab);
            const rpcTab = recordInstanceRpc(sameBrowserTab);
            const modelsTab = countModelRequests(sameBrowserTab);
            await sameBrowserTab.goto('/session', { waitUntil: 'domcontentloaded', timeout: 45_000 });
            await sameBrowserTab.getByText(SAME_BROWSER_COPY, { exact: true }).waitFor({ timeout: 30_000 }).catch(() => undefined);
            await sameBrowserTab.waitForTimeout(2_000);
            await rpcTab.settle();
            const g1 = sameBrowserTabVerdict({
                opens: rpcTab.opens, localCopyShown: await sameBrowserTab.getByText(SAME_BROWSER_COPY, { exact: true }).isVisible().catch(() => null),
                ...await startedObservation(sameBrowserTab, modelsTab, tabA),
            });
            receipt.row('a second tab of the same browser is refused at the app boundary', g1.status, g1.detail);
            watch.setPage(tabA);
            // Codex P2 on 856e5796: this close is planned, so a CDP detach that reports before Playwright's `close` is not a lost source.
            planPageClose(sameBrowserTab);
            await sameBrowserTab.close();
            sameBrowserTab = null;

            // G2: another device, signed in normally to the same account; then its explicit Try again while A still records.
            otherDevice = await browser.newContext({ baseURL, permissions: ['microphone'] });
            await parity.attach(otherDevice);
            await routeVercelBypass(otherDevice, baseURL);
            const deviceB = await otherDevice.newPage();
            labelTestVisits(deviceB);
            watch.setPage(deviceB);
            await applyRwtIdentity(otherDevice, deviceB, await rwtIdentityFor(browser));
            observe(deviceB, tap, generations, cloud);
            await installMicAcquisitionCounter(deviceB);
            const rpcB = recordInstanceRpc(deviceB);
            const modelsB = countModelRequests(deviceB);
            if (!owner.signInOn) throw new Error('the run-owned account cannot sign in on another device');
            await owner.signInOn(deviceB);
            // The page that sign-in lands on asks the server as well. Leaving it before that answer arrives loses the answer, and
            // both reads below then rightly HOLD (nightly 52581830652's likely cause). So its refusal is waited for first.
            await deviceB.getByTestId(ADMISSION_TEST_ID).getByText(OCCUPIED_COPY, { exact: true }).waitFor({ timeout: 30_000 }).catch(() => undefined);
            await rpcB.settle();
            await deviceB.goto('/session', { waitUntil: 'domcontentloaded', timeout: 45_000 });
            const g2 = refusedAtBoundaryVerdict('another device', await refusalObservation(deviceB, rpcB, modelsB, 0, tabA));
            receipt.row('another device is refused at the app boundary', g2.status, g2.detail, g2.reason ? { reason: g2.reason } : undefined);
            const retryAt = Date.now();
            await deviceB.getByTestId(ADMISSION_TEST_ID).getByRole('button', { name: 'Try again' }).click({ timeout: 15_000 });
            await deviceB.waitForTimeout(3_000);
            const g2b = refusedAtBoundaryVerdict('Try again while the first records', await refusalObservation(deviceB, rpcB, modelsB, retryAt, tabA));
            receipt.row('Try again while the first browser records is still refused', g2b.status, g2b.detail, g2b.reason ? { reason: g2b.reason } : undefined);
            watch.setPage(tabA);

            // G3: A stops; its take saves once and reopens by id.
            await stopBenchmarkRecording(tabA, 'one-instance-a', 180_000);
            await expect(tabA.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
            const savedId = await persistedId(tabA);
            if (savedId) takes.push(savedId);
            // Audit Dec 23 (#8): A's review right after Stop, read before anything navigates, against the saved row by id.
            const reviewA = await readReviewCardRows(tabA);
            const saved = await readSavedTake(owner.uid, rowsBeforeFirst, savedId);
            receipt.row('the first browser\'s take saved once', saved.status, saved.detail, saved.evidence);
            const savedRowA = await readSavedValues(owner.uid, savedId);
            const reviewValues = reviewShownValuesVerdict({ row: savedRowA, ...reviewA });
            receipt.row('the first browser\'s review shows its saved words and pace', reviewValues.status, reviewValues.detail, { reason: reviewValues.reason, savedRowRead: savedRowA !== null });
            const seen = savedId && saved.digest ? await reopenSavedTake(tabA, savedId)
                : { listed: false, detailShown: false, before: null, reloadShown: false, after: null };
            const reopen = reviewReopenVerdict({ ...seen, savedId, savedDigest: saved.digest });
            receipt.row('the first browser\'s take reopens by id', reopen.status, reopen.detail, { listed: seen.listed, detailShown: seen.detailShown, reloadShown: seen.reloadShown });

            // A selected nightly may end here (J6), before anything of G4: only with A's take saved once and the server holding no lease for the owner.
            if (saved.status === 'PASS' && await leaseGoneForCheckpoint(admin as never, owner.uid, LEASE_LIVENESS_MS + LEASE_RECOVERY_MARGIN_MS))
                stopAtCheckpoint(receipt, 'the first browser signs out');

            // G4: A signs out through the product (its close of its own instance is the release); only then does B enter, and
            // early enough that A's slot could not have lapsed by itself. B enters by its Try again, or by its own 15 s re-check
            // if that lands first. Hypothesis, not yet proven: in nightly 50909366995 the re-check won and the click timed out.
            const closedFrom = Date.now();
            const logoutsBefore = rpcA.logouts.length;
            const keptPriorLogin = await keepPriorLogin(tabA);
            await signOutThroughProduct(tabA as never);
            // Audit Dec 23: was a fixed 2 s. Now the close of A's instance (2xx) and the logout have been answered, cap 15 s.
            receipt.meta.signOutLanded = await expect.poll(() => signOutLanded({ closes: rpcA.closes, closedFrom, logoutsBefore, logoutsNow: rpcA.logouts.length }),
                { timeout: 15_000 }).toBe(true).then(() => true, () => false);
            await rpcA.settle();
            watch.setPage(deviceB);
            const entryPath = await otherDeviceEntersAfterClose(deviceB.getByTestId(ADMISSION_TEST_ID));
            const admitted = await deviceB.getByTestId(ADMISSION_TEST_ID).waitFor({ state: 'detached', timeout: 30_000 }).then(() => true, () => false);
            await rpcB.settle();
            const g4 = admittedAfterCloseVerdict({
                held: [...rpcA.opens, ...rpcA.renews],
                handoffs: rpcA.handoffs,
                closes: rpcA.closes.filter((r) => r.state !== 'observed' || r.at >= closedFrom),
                opens: rpcB.opens.filter((r) => r.state !== 'observed' || r.at >= retryAt),
                admitted,
            });
            receipt.row('the other device enters only after the first browser\'s close is confirmed', g4.status, g4.detail, { ...g4.evidence, entryPath });

            // G4c: A's sign-out revoked its login on the server, not only its app slot. Reported on its own.
            const logouts = rpcA.logouts.slice(logoutsBefore);
            const priorRefresh = keptPriorLogin ? await probePriorLogin(tabA, rpcA.auth()) : null;
            const g4c = serverSignOutVerdict({ logouts, priorRefresh });
            receipt.row('the first browser\'s login is revoked on the server, and only that login', g4c.status, g4c.detail, {
                logoutAnswers: logouts.length, localScoped: logouts.length > 0 && logouts.every((l) => l.scope === 'local'),
                keptPriorLogin, priorRefreshStatus: priorRefresh?.status ?? -1, priorRefreshCode: priorRefresh?.code ?? 'unobserved',
            });

            // G4b (Sam, 12-06): B's own client runs one normal refresh; B must stay signed in and still reach the app. Admission on
            // a cached access token alone does not pass. Reported apart from admission.
            const refreshFrom = rpcB.refreshes.length;
            const prepared = admitted && await forceNormalAuthRefresh(deviceB);
            if (prepared) await expect.poll(() => rpcB.refreshes.length, { timeout: 30_000 }).toBeGreaterThan(refreshFrom).catch(() => undefined);
            // Audit Dec 23: was a fixed 3 s. Now B's stored session has been renewed (expires in the future) and still belongs to
            // the account, cap 30 s; the reads below judge it as before.
            receipt.meta.otherDeviceRefreshLanded = prepared && await expect.poll(async () => (await storedSessionLive(deviceB)) && (await holdsSessionFor(deviceB, owner.uid)) === true,
                { timeout: 30_000 }).toBe(true).then(() => true, () => false);
            const appB = await deviceB.locator('[data-testid="mic-start"], [data-testid="mic-download"]').first()
                .waitFor({ timeout: 30_000 }).then(() => true, () => false);
            const g4b = staysSignedInVerdict({
                refreshes: prepared ? rpcB.refreshes.slice(refreshFrom) : null,
                signedIn: await holdsSessionFor(deviceB, owner.uid),
                reachesApp: appB && !(await deviceB.getByTestId(ADMISSION_TEST_ID).isVisible().catch(() => true)),
            });
            receipt.row('the other device stays signed in through a normal refresh', g4b.status, g4b.detail,
                { refreshAnswers: rpcB.refreshes.length - refreshFrom, prepared });

            // Audit Dec 23 (#34), no new take: the other device is a second window of the same account. Its Practice must not ask
            // the privacy choice again (5 s absence window), the owner's consent row must still read back as the run's choice, and
            // A's saved take must reopen there by id with the same digest.
            let promptShown: boolean | null = null;
            let homeB: HomeResumeRead | null = null;
            if (admitted) {
                await deviceB.goto('/practice', { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => undefined);
                const ready = await waitForAppVisibleReady(deviceB, 15_000).then(() => true, () => false);
                promptShown = ready ? await deviceB.getByTestId(PRACTICE_PRIVACY_PROMPT.root).waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false) : null;
                // Audit Dec 24 (M11): the same Practice page's "From your last session" band (bounded wait for it, then one read).
                if (ready) {
                    await deviceB.getByTestId('home-resume-band').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
                    homeB = await deviceB.evaluate(homeResumeInPage, undefined).catch(() => null);
                }
            }
            // Audit Dec 24 (M11, R6/R1): Coaching No, so A's take has no AI review to quote; the band names it with its saved length.
            const home = admitted ? homeResumeVerdict({ read: homeB, newest: savedRowA, aiReviewSaved: false })
                : { status: 'HOLD' as const, reason: 'not_admitted', detail: 'the other device was never admitted' };
            receipt.row('Home names the last take with its saved length and no borrowed advice', home.status, home.detail, { reason: home.reason });
            const choice = admin && owner.uid ? await ownerChoiceStillRecorded(admin as unknown as ChoiceClient, owner.uid, ABANDON_TWO_PLACES_CONSENT_MODE) : null;
            const seenB = admitted && savedId && saved.digest ? await reopenSavedTake(deviceB, savedId)
                : { listed: false, detailShown: false, before: null, reloadShown: false, after: null };
            const reopenB = reviewReopenVerdict({ ...seenB, savedId, savedDigest: saved.digest });
            const other = otherWindowKeepsChoiceVerdict({ promptShown, choice, reopen: admitted ? reopenB : { status: 'HOLD', detail: 'the other device was never admitted' } });
            receipt.row('another window keeps the privacy choice and the saved take', other.status, other.detail, { promptShown, choiceReason: choice?.reason ?? null,
                listed: seenB.listed, detailShown: seenB.detailShown, reloadShown: seenB.reloadShown });
            // Only here, after the last step: a throw records FAIL below and an early return records nothing.
            receipt.row('scenario execution', 'PASS', 'every step of this journey ran');
        } catch (error) {
            // A reached checkpoint is the journey's normal end: no `scenario execution` row, and `finish` below still settles and cleans up.
            if (error instanceof CheckpointReached) return;
            receipt.row('scenario execution', 'FAIL', error instanceof Error ? error.name : 'scenario_error');
            throw error;
        } finally {
            await finish();
        }
    });
});
