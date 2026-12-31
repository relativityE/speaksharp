/**
 * RWT R3 (row 17): the adverse-state journey shared by `rwt-adverse-mic-model.live.spec.ts` (download fails, offline
 * mid-download) and `rwt-adverse-mic-denied.live.spec.ts` (mic denied). Moved verbatim from the former single spec: the
 * mic-denied variant needs its own file-level `launchOptions` (`=deny`), which Playwright refuses inside a describe group.
 */
import { readdirSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { expect } from './rwtProductionTest';
import { cleanupRunOwnedAccount, SAVE_JOURNAL_COUNT_FN } from './runOwnedCleanup';
import {
    AnalyticsTap, RWT_ACCOUNT_PREFIX, RwtReceipt, installMicAcquisitionCounter, loadRwtFixture, micAcquisitionLog,
    suppressPageSnapshot, telemetryClassRows,
} from './rwtJourney';
import { type RunOwner, prepareRunOwnedAccount } from './rwtDisposableAccount';
import {
    adverseConsentMode, captureConsentGate, coachingMaximumForConsent, CONSENT_MODES, settleFixedConsentOnPractice, type CaptureConsentGate, type ChoiceClient, type ConsentRowRecorder,
} from './rwtPracticeConsent';
import { isRecording, observeCloudStt, persistedId, tabState } from './rwtPageState';
import { bindReadbackJourneys } from './rwtOracles';
import { CoachingGenerationTap } from './coachingGenerationTap';
import { coachingRequestBudgetRow } from './rwtCoachingCollector';
import { openProductsItem } from './productsMenu';
import { pressCaptureControl, selectBenchmarkMode, stopBenchmarkRecording } from './benchmark-utils';
import { noCloudVerdict } from './rwtAbandonTakeover';
import { FINALIZE_SETTLE_MS, FinalizationSteps, OwnedCleanup, aliveReceipt, finalizeOwnedCleanup, JourneyFinalizer, armWatchdog, watchProfileFor } from './rwtWatchdog';
import { HarnessParityTap, type StartPressBudget } from './rwtHarnessParity';
import {
    ADVERSE_SUITE, type AdverseVariant, MIC_BLOCKED_COPY, MODEL_ASSETS, MODEL_FAILED_STATES, downloadFailureVerdict, armModelStatusLog, readModelStatusLog, AttemptFaultCounter,
    armRuntimeStateLog, readPendingStartSnapshot, readRuntimeStateLog, ModelTransferTracker, BetweenFilesHold,
    deniedAfterPress, micDeniedVerdict,
    NO_TAKE_SAVED_ROW, type AccountSessionRead, noTakeSavedAfterDenialVerdict,
} from './rwtAdverse';
import {
    MIC_RECOVERY_CONTROLS, MIC_RECOVERY_SAVED_ROW, type BrowserGrantProbe, type DocumentRead, type MicRecoveryControl, type OfferedControl,
    type RecoveryAcquisition, micRecoveryPlan, micRecoverySavedVerdict, recoveryAcquisition, samePageRecoveryState, sameDocument,
} from './rwtMicRecovery';
import type { SessionRowFacts } from './rwtSaveRetry';
import { type SavedRow, type ShownTranscript, savedRowForTake, savedTranscriptForTake, shownReviewTranscriptInPage, shownTranscriptVerdict } from './rwtSaveRetryAttempts';
import { readReviewNumbersInPage, REVIEW_NUMBERS_ROW_J7, type ReviewNumbersRead, reviewNumbersVerdict } from './rwtReviewNumbers';
import { COACHING_OFF_LINK_ROW_J7B, coachingOffLinkVerdict, type PrivacyCardRead, readPrivacyCard } from './rwtCoachingOffLink';
import { type MicControlsRead, micControlsInPage } from './rwtPendingStartRecovery';
import { CheckpointReached, leaseGoneForCheckpoint, stopAtCheckpoint } from './rwtCheckpointStop';
import { APP_UNSETTLED_LEASE_RECORD_PREFIX, awaitParentTakeWitness, recoveryMayStart, requestLeaseId, startLeaseDigest } from './rwtParentWitness';
import {
    type ModelBytesRead, type RecoveryAttempt, type RecoveryControl, type ReopenObservation, RECOVERY_CONTROLS, isRecoveryControl,
    type AttemptPhase, type BetweenFilesSnapshot, type ShownFailure, attemptPhase, coldTakeSettledVerdict, betweenFilesFailureVerdict,
    betweenFilesGate, faultUnprovenRecoveryVerdict, offlineNotExercisedVerdict, phaseAcrossPendingStart, runBetweenFilesFault, shownFailureVerdict, unprovenRestoreVerdict,
    worstVerdict, NOT_SUPPORTED_WORDING, pollShownFailure, shownToastTexts,
    recoverySavedVerdict, retrySetupOutcome, reopenProgressTake, reviewReopenVerdict, savedTranscriptDigest, waitForColdStartDebtZero, guardColdStartCleanup, coldStartDebtSettled,
    falseReadyRead,
} from './rwtAdverseRecovery';

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = SUPABASE_URL && SERVICE_ROLE
    ? createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;
export const fixture = loadRwtFixture('open_mic_tts');
/** The page's offered control settles within this bound once its model status is known (the harness's `primary` bound). */
const RECOVERY_OFFER_MS = 120_000;
/** Retry re-runs the Private setup, including the model download: the bound for that setup to publish `ready`. */
const RETRY_READY_MS = 600_000;
/** After `ready`, the rendered Start becomes enabled within this bound. */
const START_ENABLED_MS = 60_000;
/** A press that records (cold Download & start, or Start) reaches RECORDING within this bound (unchanged from before). */
const RECORDING_MS = 600_000;
/** J7.c: the next model file of the cold download is held within this bound (one file has finished, the next has started). */
const NEXT_FILE_MS = 300_000;
/** J7.c: the page states the failed setup (its toast included) within this bound, on the same failed attempt. */
const SHOWN_FAILURE_MS = 5_000;
/** J7.a: the bound for the site's microphone permission to read the value just set (probes: applied within about a second). */
const PERMISSION_SETTLE_MS = 5_000;
/** J7.a same-page recovery: the bound for the page's own Start control to be offered, enabled, after the allow. */
const RECOVERY_CONTROL_MS = 60_000;

/**
 * The site's microphone setting, changed the way a person's site setting does: CDP `Browser.setPermission` with the W3C
 * `microphone` PermissionDescriptor (`audioCapture` is the distinct `Browser.grantPermissions` type, which Chrome rejects here:
 * run 38876633963), through ONE browser CDP session kept open for the journey. Local probes (Playwright 1.57, Chromium 143,
 * 2026-12-05): a session detached right after each call left the setting one call behind; one open session applied each call,
 * and block → allow → block → allow each took effect on the same page. Closed by the journey's finalizer.
 */
interface SitePermissionSession { origin: string; set(setting: 'denied' | 'granted'): Promise<string | null>; close(): Promise<void> }
/**
 * Opens the session for the page's own origin. A browser/permission SETUP error never throws into the journey: open returns
 * `{ session: null, error }` and `set` returns its error text (null on success). The permission read that follows then does not
 * read the value just set, so the denial row and the recovery are HOLD (setup error), never a product FAIL (Sam, 2026-12-05).
 */
async function openSitePermissionSession(page: Page, browser: Browser): Promise<{ session: SitePermissionSession | null; error: string | null }> {
    try {
        const pageSession = await page.context().newCDPSession(page);
        const { targetInfo } = await pageSession.send('Target.getTargetInfo');
        await pageSession.detach();
        const browserSession = await browser.newBrowserCDPSession();
        const origin = new URL(page.url()).origin;
        return {
            error: null,
            session: {
                origin,
                set: (setting) => browserSession.send('Browser.setPermission', {
                    permission: { name: 'microphone' }, setting, origin, browserContextId: targetInfo.browserContextId,
                }).then(() => null, (e: unknown) => setupErrorName(e)),
                close: () => browserSession.detach().catch(() => undefined),
            },
        };
    } catch (e) {
        return { session: null, error: setupErrorName(e) };
    }
}
/** Content-free: the error's class name only, never its message (which can carry URLs or ids). */
const setupErrorName = (e: unknown): string => (e instanceof Error ? e.name : 'unknown');
/** J7.a: blocks the site's microphone. Block-only: allowing is a separate helper, used only by the same-page recovery. */
async function blockSiteMicrophone(site: SitePermissionSession | null): Promise<string | null> {
    return site ? site.set('denied') : 'no-session';
}
/** J7.a same-page recovery only (PO 2026-12-05): allows the site's microphone, after both denial rows are written. */
async function allowSiteMicrophone(site: SitePermissionSession | null): Promise<string | null> {
    return site ? site.set('granted') : 'no-session';
}

/**
 * J7.a document binding (Sam, 2026-12-05): a token armed in the page right before the block. Every J7.a read returns it and the
 * page's origin FROM THE SAME evaluate as its value, so a read from a reloaded or replaced document (no token) binds nothing.
 */
const micDocumentToken = `j7a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const armMicDocument = (page: Page, token: string) => page.evaluate((t: string) => {
    (window as unknown as { __rwtJ7aDocument__?: string }).__rwtJ7aDocument__ = t;
    return true;
}, token).catch(() => false);
type Bound<T> = DocumentRead & { value: T };
const UNBOUND = { token: null, origin: null };
/** The site's microphone permission, bound to the document. */
const boundMicPermission = (page: Page): Promise<Bound<string | null>> => page.evaluate(async () => {
    const value = await navigator.permissions.query({ name: 'microphone' as PermissionName }).then((r) => r.state as string, () => null);
    return { value, token: (window as unknown as { __rwtJ7aDocument__?: string }).__rwtJ7aDocument__ ?? null, origin: location.origin };
}).catch(() => ({ value: null, ...UNBOUND }));
/** The site's microphone permission once it reads `expected`, polled within a bound; the last read (or an unbound null) otherwise. */
async function settledMicPermission(page: Page, expected: 'denied' | 'granted'): Promise<Bound<string | null>> {
    const deadline = Date.now() + PERMISSION_SETTLE_MS;
    for (;;) {
        const read = await boundMicPermission(page);
        if (read.value === expected || Date.now() >= deadline) return read;
        await page.waitForTimeout(250);
    }
}
/** The page's acquisition log bound to the document, `value` null when it cannot be read (never an empty log for an unreadable one). */
const boundAcquisitionLog = (page: Page): Promise<Bound<{ id: number; outcome: string }[] | null>> => page.evaluate(() => {
    const w = window as unknown as { __rwtMicAcquisitionLog__?: { id: number; outcome: string }[]; __rwtJ7aDocument__?: string };
    const log = w.__rwtMicAcquisitionLog__;
    return { value: log ? log.map((a) => ({ id: a.id, outcome: a.outcome })) : null, token: w.__rwtJ7aDocument__ ?? null, origin: location.origin };
}).catch(() => ({ value: null, ...UNBOUND }));
/**
 * J7.a: the browser's own answer, after the allow, to ONE microphone request made by the TEST in the same document (its tracks
 * stopped at once, so it never feeds the app). Made through the page's acquisition boundary, so it takes the next log id; the
 * recovery press's own acquisition is read only after it. Anything but `granted` is a browser/permission setup error (HOLD).
 */
const browserGrantProbe = (page: Page): Promise<Bound<BrowserGrantProbe>> => page.evaluate(async () => {
    const bind = { token: (window as unknown as { __rwtJ7aDocument__?: string }).__rwtJ7aDocument__ ?? null, origin: location.origin };
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        return { value: 'granted' as const, ...bind };
    } catch (e) {
        return { value: ((e as { name?: unknown } | null)?.name === 'NotAllowedError' ? 'refused' : 'failed') as 'refused' | 'failed', ...bind };
    }
}).catch(() => ({ value: 'unreadable' as const, ...UNBOUND }));
/** Live audio tracks the page acquired (`__rwtMicStreams__`, references only), bound to the document; null when unreadable. */
const boundLiveMicTracks = (page: Page): Promise<Bound<number | null>> => page.evaluate(() => {
    const w = window as unknown as { __rwtMicStreams__?: MediaStream[]; __rwtJ7aDocument__?: string };
    const value = w.__rwtMicStreams__ ? w.__rwtMicStreams__.flatMap((s) => s.getAudioTracks()).filter((t) => t.readyState === 'live').length : null;
    return { value, token: w.__rwtJ7aDocument__ ?? null, origin: location.origin };
}).catch(() => ({ value: null, ...UNBOUND }));

/**
 * J7.a same-page recovery: the Start control the page itself offers after the denial (visible; `mic-start`, or `mic-download`
 * on a cold model), read within a bound until it is enabled. A page that cannot be read is `unreadable`, kept apart from a
 * readable page that shows no control (`none`) or a disabled one.
 */
async function offeredMicRecoveryControl(page: Page): Promise<OfferedControl> {
    const deadline = Date.now() + RECOVERY_CONTROL_MS;
    for (;;) {
        const read = await page.evaluate((ids: string[]) => {
            for (const id of ids) {
                const el = document.querySelector(`[data-testid="${id}"]`);
                if (el instanceof HTMLButtonElement && el.getClientRects().length > 0) {
                    return { id, enabled: !el.disabled && el.getAttribute('aria-disabled') !== 'true' };
                }
            }
            return null;
        }, [...MIC_RECOVERY_CONTROLS] as string[]).then((r) => ({ ok: true as const, r }), () => ({ ok: false as const, r: null }));
        const offered: OfferedControl = !read.ok ? { kind: 'unreadable' } : read.r === null ? { kind: 'none' }
            : { kind: read.r.enabled ? 'enabled' : 'disabled', id: read.r.id as MicRecoveryControl };
        if (offered.kind === 'enabled' || Date.now() >= deadline) return offered;
        await page.waitForTimeout(500);
    }
}

/** The recovery press's own acquisition (`recoveryAcquisition`), polled until it settles or the bound ends; with its document read. */
async function settledRecoveryAcquisition(page: Page, acquisitionsBeforePress: number | null): Promise<Bound<RecoveryAcquisition>> {
    const deadline = Date.now() + RECORDING_MS;
    for (;;) {
        const read = await boundAcquisitionLog(page);
        const value = recoveryAcquisition(read.value, acquisitionsBeforePress);
        if ((value !== 'none' && value !== 'pending') || Date.now() >= deadline) return { value, token: read.token, origin: read.origin };
        await page.waitForTimeout(500);
    }
}

/**
 * Sam's ACCEPT of PM 731eb5c0: the COMPLETE published model-status history (rwtAdverse `armModelStatusLog`), bound to the
 * page's document by a token. `observed` false (no log in this document) is a lost observation, never "never ready".
 */
const modelStatusToken = `ms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
/** The runtime-state log's document token (rwtAdverse `armRuntimeStateLog`), armed beside the model-status log. */
const runtimeStateToken = `rs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const modelStatuses = async (page: Page): Promise<{ observed: boolean; statuses: string[] }> => {
    const log = await page.evaluate(readModelStatusLog).catch(() => ({ token: null, statuses: [] as string[] }));
    return { observed: log.token === modelStatusToken, statuses: log.statuses };
};
const modelStatus = (page: Page) => page.locator('html').getAttribute('data-model-status');
const sttMode = (page: Page) => page.locator('html').getAttribute('data-stt-mode');
const failedState = (page: Page, timeout: number) => page.waitForFunction(
    (states: string[]) => states.includes(document.documentElement.getAttribute('data-model-status') ?? ''),
    [...MODEL_FAILED_STATES] as string[], { timeout }).then(() => true).catch(() => false);

/**
 * The control the page offers once its model status is settled (MicCard.tsx's own mapping: `download-required` → mic-download,
 * a failed setup → mic-retry, `ready`/`idle` → mic-start), visible. Read from the status, never by racing three locators, so a
 * control that is re-rendered under another id while the status resolves is never pressed. Null when none settles in time.
 */
async function offeredRecoveryControl(page: Page): Promise<RecoveryControl | null> {
    const handle = await page.waitForFunction(() => {
        const s = document.documentElement.getAttribute('data-model-status') ?? '';
        const id = s === 'download-required' ? 'mic-download' : (s === 'error' || s === 'init-failed') ? 'mic-retry'
            : (s === 'ready' || s === 'idle') ? 'mic-start' : null;
        const el = id ? document.querySelector(`[data-testid="${id}"]`) : null;
        return el && el.getClientRects().length > 0 ? id : false;
    }, undefined, { timeout: RECOVERY_OFFER_MS }).catch(() => null);
    if (!handle) return null;
    const id = await handle.jsonValue().catch(() => null);
    await handle.dispose().catch(() => undefined);
    return isRecoveryControl(id) ? id : null;
}

/** One immediate read of the published runtime state, model status and byte percent. */
const readModelBytes = (page: Page): Promise<ModelBytesRead | null> => page.evaluate(() => {
    const pct = Number.parseInt(document.querySelector('[data-testid="mic-progress"]')?.textContent ?? '', 10);
    const root = document.documentElement;
    return { pct: Number.isFinite(pct) ? pct : null, status: root.getAttribute('data-model-status'), runtimeState: root.getAttribute('data-runtime-state') };
}).catch(() => null);

/** This attempt's phase, from the complete runtime-state log from the index read at its press (`attemptPhase`). */
const attemptPhaseOf = async (page: Page, fromIndex: number): Promise<AttemptPhase> => {
    const log = await page.evaluate(readRuntimeStateLog).catch(() => ({ token: null, states: [] as string[] }));
    return attemptPhase({ observed: log.token === runtimeStateToken, states: log.states }, fromIndex);
};

/**
 * J7.c (Sam, 2026-11-22): what the person sees on the failed attempt, read on that attempt, offline, before anything is pressed.
 * Read for the whole SHOWN_FAILURE_MS window (Sam, 2026-11-23: a late "not supported" toast is still read; only a read off the
 * attempt or showing "not supported" ends it early). Each read takes the mic card's text, the text of each toast actually shown
 * (`shownToastTexts`, never one queued at opacity 0) and Retry's state, bound to the attempt by its own log (still this attempt's
 * setup failure, in this document). `shownFailureVerdict` judges the read the poll returns; the telemetry code is never read.
 */
async function readShownFailure(page: Page, fromIndex: number): Promise<ShownFailure> {
    return pollShownFailure(async () => {
        const sameAttempt = (await attemptPhaseOf(page, fromIndex)) === 'setup-failed';
        const cardText = await page.getByTestId('mic-card').innerText({ timeout: 2_000 }).catch(() => null);
        const toastTexts = await page.locator('[data-sonner-toast]').evaluateAll(shownToastTexts).catch(() => null);
        const retry = page.getByTestId('mic-retry');
        const retryVisible = await retry.isVisible().catch(() => null);
        const retryEnabled = retryVisible ? await retry.isEnabled().catch(() => null) : false;
        // Re-bound after the reads: a log that moved on while they ran (a new setup, a recording) never binds them.
        const bound = sameAttempt && (await attemptPhaseOf(page, fromIndex)) === 'setup-failed';
        return { sameAttempt: bound, cardText, toastTexts, retryVisible, retryEnabled };
    }, { budgetMs: SHOWN_FAILURE_MS, sleep: (ms) => page.waitForTimeout(ms) });
}

/**
 * Sam, 2026-11-15 (run 43740031821; #1868 HOLD on f62e94c3): when no mid-download fault was exercised, the cold `Download & start
 * recording` press goes on to record. That take is stopped through the product's own Stop (the same bounded stop and persisted
 * wait as a recovery take; no Start press), so the account never keeps a recorded take with no saved row. Whether it recorded
 * comes from the attempt's COMPLETE log, never the current state: a take that recorded and then FAILED is recorded (and unsaved:
 * FAIL), and an unobserved attempt is unknown (FAIL). Only a setup failure bound to this attempt skips the wait for a recording.
 */
async function settleColdTake(page: Page, label: string, takes: string[], fromIndex: number): Promise<{ recorded: boolean | null; savedId: string | null }> {
    const phase = await attemptPhaseOf(page, fromIndex);
    if (phase === 'unobserved' || phase === 'unattributed-failure') return { recorded: null, savedId: null };
    // Only a setup failure bound to this attempt (FAILED from its own ENGINE_INITIALIZING, never READY) skips the wait.
    const recordingNow = phase !== 'setup-failed' && await isRecording(page, phase === 'recorded' ? 5_000 : RECORDING_MS);
    if (!recordingNow) {
        const final = await attemptPhaseOf(page, fromIndex);
        if (final === 'unobserved' || final === 'unattributed-failure') return { recorded: null, savedId: null };
        return { recorded: final === 'recorded', savedId: null };
    }
    const recorded = true;
    await page.waitForTimeout(Math.round((fixture.entry.speechSeconds + 4) * 1000));
    await stopBenchmarkRecording(page, label, 180_000);
    await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
    const savedId = await persistedId(page);
    if (savedId) takes.push(savedId);
    return { recorded, savedId };
}

/**
 * Retry's setup outcome from the complete model-status history published after the Retry press (`retrySetupOutcome`), polled
 * until it is decided or the bound ends. `statusesBefore` is the history's length at the press (null: not observed).
 */
async function waitForRetrySetup(page: Page, statusesBefore: number | null, seen: { falseReady: boolean; reads: number }): Promise<RecoveryAttempt['retry']> {
    if (statusesBefore === null) return 'unobserved';
    const deadline = Date.now() + RETRY_READY_MS;
    for (;;) {
        // Audit Dec 23 (#11): inside the same poll, one atomic page read of the model status and both capture controls; any read
        // with Start or Download enabled while the status is not `ready` is a false ready (judged by recoverySavedVerdict).
        const controls: MicControlsRead = await page.evaluate(micControlsInPage).catch(() => null);
        if (controls) { seen.reads += 1; if (falseReadyRead(controls)) seen.falseReady = true; }
        const log = await modelStatuses(page);
        const outcome = retrySetupOutcome(log.observed ? log.statuses.slice(statusesBefore) : null);
        if (outcome !== 'pending' || Date.now() >= deadline) return outcome;
        await page.waitForTimeout(500);
    }
}

/**
 * Audit Dec 23 (#7): the review the person sees right after the recovered take saved, polled up to 15 s for a transcript surface.
 * The text stays in memory and is compared as words with the saved row (`shownTranscriptVerdict`); it never reaches a receipt.
 */
async function readImmediateReview(page: Page): Promise<ShownTranscript> {
    const until = Date.now() + 15_000;
    for (;;) {
        const read = await page.evaluate(shownReviewTranscriptInPage).catch(() => null);
        if ((read && read.surface !== null) || Date.now() >= until) return read;
        await page.waitForTimeout(250);
    }
}

/**
 * The recovery's Start presses, by design (each one is counted in START_PRESS_BUDGET below). The page's offered control must be
 * the variant's designed one (`RECOVERY_CONTROLS`); otherwise nothing is pressed and the verdict decides.
 *  - AHT-12: none. J7.a (PO and Sam, 2026-11-19) covers the denial only; the microphone is never allowed, nothing recovers.
 *  - AHT-13/14 (the failed page): `mic-retry`, then WAIT for the model to publish `ready` (Retry only re-runs setup and never
 *    records — MicCard.tsx), then ONE press of `mic-start`. A Retry that fails again, or never reaches ready, presses nothing more.
 * Each press reads consent back (`gate.confirm()`) inside the press, immediately before its click (Sam, #1916:
 * `pressCaptureControl`); a choice that no longer reads back stops it with nothing pressed.
 */
async function pressRecovery(page: Page, variant: AdverseVariant, gate: CaptureConsentGate, noteRetryAdmission?: () => void): Promise<RecoveryAttempt> {
    const attempt: RecoveryAttempt = { offered: await offeredRecoveryControl(page), retry: 'not-pressed', startEnabled: null, recorded: false };
    if (attempt.offered === null || !RECOVERY_CONTROLS[variant].includes(attempt.offered)) return attempt;
    // Only AHT-13/14 recover, through Retry. Any other offer is never pressed: the verdict decides.
    if (attempt.offered !== 'mic-retry') return attempt;
    const before = await modelStatuses(page);
    await pressCaptureControl(page, ['mic-retry'], { beforeClick: () => gate.confirm().then(() => noteRetryAdmission?.()) });
    const seen = { falseReady: false, reads: 0 };
    attempt.retry = await waitForRetrySetup(page, before.observed ? before.statuses.length : null, seen);
    attempt.falseReady = seen.falseReady;
    if (attempt.retry !== 'ready') return attempt;
    const start = page.getByTestId('mic-start');
    attempt.startEnabled = await expect(start).toBeEnabled({ timeout: START_ENABLED_MS }).then(() => true, () => false);
    if (!attempt.startEnabled) return attempt;
    await pressCaptureControl(page, ['mic-start'], { beforeClick: () => gate.confirm() });
    attempt.recorded = await isRecording(page, RECORDING_MS);
    return attempt;
}

/** The run-owned account's session ids before the journey's first press (the harness's per-case baseline). */
async function readSessionIds(uid: string): Promise<string[]> {
    const { data, error } = await admin!.from('sessions').select('id').eq('user_id', uid);
    if (error || !Array.isArray(data)) throw new Error(`session baseline read failed (fail closed): ${error?.code ?? 'unreadable'}`);
    return data.map((row) => String(row.id));
}

/** J7.a: after the blocked Start, the settle wait before the account is read the second time. */
const NO_TAKE_SETTLE_MS = 10_000;
/** J7.a: one re-read of the account's session ids, bound to that account; null (HOLD, never PASS) when the read fails. */
async function readAccountSessions(uid: string): Promise<AccountSessionRead | null> {
    return readSessionIds(uid).then((ids) => ({ uid, ids }), () => null);
}

/** Audit Dec 24 (M15): the off band's link on the review, pressed once (bounded condition waits), and the page it opened. */
type OffLinkObservation = { link: string | null; pressed: boolean; card: PrivacyCardRead | null };
async function pressCoachingOffLink(page: Page): Promise<OffLinkObservation> {
    const link = page.getByTestId('ai-suggestions-privacy-link').first();
    const shown = await link.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
    const text = shown ? ((await link.textContent({ timeout: 5_000 }).catch(() => null)) ?? '').trim() || null : null;
    if (!text) return { link: null, pressed: false, card: null };
    const pressed = await link.click({ timeout: 5_000 }).then(() => true, () => false);
    if (!pressed) return { link: text, pressed, card: null };
    await page.waitForURL((u) => u.pathname === '/account', { timeout: 15_000 }).catch(() => undefined);
    const card = page.getByTestId('privacy-settings').first();
    await card.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
    await expect.poll(() => card.getAttribute('data-status', { timeout: 2_000 }).catch(() => null), { timeout: 10_000 }).not.toBe('loading').catch(() => undefined);
    return { link: text, pressed, card: await readPrivacyCard(page) };
}

/**
 * The account's rows written since the baseline, as content-free facts, and the saved transcript's trimmed SHA-256 per row. The
 * transcript text is read here and digested at once; only states, lengths and digests leave this function.
 */
async function readNewTakeRows(uid: string, baseline: readonly string[]): Promise<{ rows: SessionRowFacts[]; digests: Map<string, string | null>; saved: readonly SavedRow[] }> {
    const { data, error } = await admin!.from('sessions')
        .select('id,user_id,status,idempotency_key,transcript_state,transcript,created_at,wpm,duration,filler_counts').eq('user_id', uid).order('created_at');
    if (error || !Array.isArray(data)) throw new Error(`session row read failed (fail closed): ${error?.code ?? 'unreadable'}`);
    const fresh = data.filter((row) => !baseline.includes(String(row.id)));
    const digests = new Map(fresh.map((row) => [String(row.id), savedTranscriptDigest(row)] as const));
    // Audit Dec 23 (#7): the saved rows, in memory only; the immediate review binds owner + take on the row (savedTranscriptForTake).
    const saved: readonly SavedRow[] = fresh;
    const rows = fresh.map((row) => ({
        id: String(row.id),
        status: typeof row.status === 'string' ? row.status : null,
        hasIdempotencyKey: typeof row.idempotency_key === 'string' && row.idempotency_key.length > 0,
        transcriptState: typeof row.transcript_state === 'string' ? row.transcript_state : null,
        transcriptLength: typeof row.transcript === 'string' ? row.transcript.length : 0,
    }));
    return { rows, digests, saved };
}

/**
 * The recovery take, judged at the harness's `ownSaved` bar (`recoverySavedVerdict`): the designed presses, a recording, and
 * exactly one new row for the take — the page-bound id, completed, idempotency key, transcript available and non-empty.
 */
async function saveRecoveredTake(page: Page, variant: AdverseVariant, preconditionEstablished: boolean,
    owner: { uid: string; baseline: readonly string[] }, label: string, takes: string[], gate: CaptureConsentGate, noteRetryAdmission?: () => void) {
    const attempt = await pressRecovery(page, variant, gate, noteRetryAdmission);
    let savedId: string | null = null;
    let read: Awaited<ReturnType<typeof readNewTakeRows>> = { rows: [], digests: new Map(), saved: [] };
    let shown: ShownTranscript = null;
    let numbers: ReviewNumbersRead | null = null;
    let offLink: OffLinkObservation | null = null;
    if (attempt.recorded) {
        await page.waitForTimeout(Math.round((fixture.entry.speechSeconds + 4) * 1000));
        await stopBenchmarkRecording(page, label, 180_000);
        await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
        savedId = await persistedId(page);
        if (savedId) takes.push(savedId);
        shown = await readImmediateReview(page);
        // Audit Dec 24 (M2): the same review's Pace, Fillers (at least) and length, one page read, no wait.
        numbers = await page.evaluate(readReviewNumbersInPage, undefined).catch(() => null);
        // Audit Dec 24 (M15): J7.b only (one Coaching No leg is enough): press the off band's link and read where it lands. The
        // reopen below starts from its own /analytics navigation, so leaving the review here changes nothing it reads.
        if (variant === 'download-fails') offLink = await pressCoachingOffLink(page);
        read = await readNewTakeRows(owner.uid, owner.baseline);
    }
    const verdict = recoverySavedVerdict({ variant, preconditionEstablished, attempt, savedId, rows: read.rows });
    const evidence = {
        recoveryControl: attempt.offered, retrySetup: attempt.retry, startEnabled: attempt.startEnabled, recorded: attempt.recorded,
        newSessionRows: read.rows.length, falseReadyAfterRetry: attempt.falseReady ?? null,
    };
    return { verdict, evidence, savedId, savedDigest: savedId ? read.digests.get(savedId) ?? null : null,
        immediate: { shown, saved: savedTranscriptForTake(read.saved, owner.uid, savedId), numbers, savedRow: savedRowForTake(read.saved, owner.uid, savedId).row },
        ...(variant === 'download-fails' ? { offLink } : {}) };
}

/**
 * SHA-256 of the rendered `session-detail-transcript`'s trimmed text, computed IN THE PAGE (the harness's `fingerprint`): only the
 * digest leaves the browser. Null when the element is unreadable.
 */
const detailTranscriptDigest = (page: Page): Promise<string | null> => page.getByTestId('session-detail-transcript').evaluate(async (el) => {
    const bytes = new TextEncoder().encode((el as HTMLElement).innerText.trim());
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
}, undefined, { timeout: 15_000 }).catch(() => null);

/**
 * review-reopen, as the harness does it (browser-actions.cjs `reopen`): open `/analytics`, open THIS take through its own
 * `open-session-detail-<id>` control, digest the detail's transcript, reload, digest again. Case-local: rwtJourney.ts's
 * `analyticsThroughActions` starts from the post-save action and digests untrimmed text, so it is not reused here.
 */
export async function reopenSavedTake(page: Page, sessionId: string): Promise<ReopenObservation> {
    const seen: ReopenObservation = { listed: false, detailShown: false, before: null, reloadShown: false, after: null };
    const detail = page.getByTestId('session-detail-transcript');
    await page.goto('/analytics', { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const open = page.getByTestId(`open-session-detail-${sessionId}`).or(page.getByTestId(`open-session-detail-mobile-${sessionId}`)).first();
    seen.listed = await open.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
    if (!seen.listed) return seen;
    await open.click();
    seen.detailShown = await detail.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
    if (seen.detailShown) seen.before = await detailTranscriptDigest(page);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45_000 });
    seen.reloadShown = await detail.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
    if (seen.reloadShown) seen.after = await detailTranscriptDigest(page);
    return seen;
}

/** The review-reopen row for the recovery take; HOLD without navigating when there is no saved take or saved transcript. */
/** Audit Dec 23 (#7): the immediate review of the recovered take, judged on its own row in every J7 variant. */
export const IMMEDIATE_REVIEW_ROW = "the recovered take's review shows its saved transcript";
type ImmediateReview = { shown: ShownTranscript; saved: { state: unknown; text: unknown } | null;
    /** Audit Dec 24 (M2): the review's numbers read right after the save, and the owner's bound saved row (null: not bound). */
    numbers?: ReviewNumbersRead | null; savedRow?: SavedRow | null };

async function reopenRow(receipt: RwtReceipt, page: Page,
    recovered: { savedId: string | null; savedDigest: string | null; immediate?: ImmediateReview; offLink?: OffLinkObservation | null },
    useProgressAction = false): Promise<void> {
    // Audit Dec 23 (#7): written first, on every path (no saved take: HOLD), before the reopen navigates away from the review.
    const immediate = recovered.immediate;
    const review = immediate && recovered.savedId
        ? shownTranscriptVerdict({ savedState: immediate.saved?.state, savedText: immediate.saved?.text, shown: immediate.shown, where: 'the review right after the recovered take saved' })
        : { status: 'HOLD' as const, reason: 'no_saved_take', detail: 'no recovered take was saved, so its review was not judged' };
    receipt.row(IMMEDIATE_REVIEW_ROW, review.status, review.detail, { reason: review.reason, surface: immediate?.shown?.surface ?? null });
    // Audit Dec 24 (M2, R1): the same review's Pace (wpm), Fillers (at least) and length = the saved row, on every path (no take: HOLD).
    const numbers = reviewNumbersVerdict({ read: immediate?.numbers, savedId: recovered.savedId, saved: immediate?.savedRow });
    receipt.row(REVIEW_NUMBERS_ROW_J7, numbers.status, numbers.status === 'PASS'
        ? 'the review right after the recovered take saved shows its saved pace, counted fillers and length'
        : `the recovered take's review numbers are not proven equal to the saved row (${numbers.reason})`, { reason: numbers.reason });
    // Audit Dec 24 (M15, R7/R8): J7.b's own row, on every J7.b path ('offLink' present, null when no take recorded): the off band's
    // link opens Privacy & data showing the run's fixed, read-back choice. No switch is pressed.
    if (recovered.offLink !== undefined) {
        const off = recovered.offLink === null
            ? { status: 'HOLD' as const, reason: 'no_recovered_review', detail: 'no recovered take reached its review, so its coaching-off link was not pressed' }
            : coachingOffLinkVerdict({ ...recovered.offLink, saved: CONSENT_MODES[adverseConsentMode('download-fails')] });
        receipt.row(COACHING_OFF_LINK_ROW_J7B, off.status, off.detail, { reason: off.reason });
    }
    const seen = recovered.savedId && recovered.savedDigest
        ? await (useProgressAction ? reopenMicRecoveryTake : reopenSavedTake)(page, recovered.savedId)
        : { listed: false, detailShown: false, before: null, reloadShown: false, after: null };
    const verdict = reviewReopenVerdict({ ...seen, savedId: recovered.savedId, savedDigest: recovered.savedDigest });
    receipt.row('the recovered take reopens from Analytics', verdict.status, verdict.detail, {
        listed: seen.listed, detailShown: seen.detailShown, reloadShown: seen.reloadShown,
        reopenedMatchesSaved: seen.before !== null && seen.before === recovered.savedDigest,
        reloadedMatchesSaved: seen.after !== null && seen.after === recovered.savedDigest,
    });
}

/**
 * Harness parity (PO route 2026-11-10), from the journey's DESIGN (not a run's count). Start presses are counted by control
 * test id (mic-start, mic-download, mic-retry, verdict-practice-again). Every variant presses once to meet its adverse state;
 * the recovery (`pressRecovery`) then presses only its variant's designed control (`RECOVERY_CONTROLS`), never in a loop, and
 * presses nothing when the page offers anything else. Each press, by its line:
 *  AHT-12 mic denied (J7.a; same-page recovery PO 2026-12-05) — at most 2, on the same page:
 *   1. the denied press, `mic-download` or `mic-start` (whichever is offered) (rwtAdverseJourney.ts:697);
 *   2. after the allow, ONE press of the control the page offers, `mic-start` or `mic-download` (rwtAdverseJourney.ts:757). No
 *   third press, reload or new tab; a recovery that is not attempted (`micRecoveryPlan`) presses nothing. `mic-retry`
 *   none. The app asks for the microphone before it downloads, so a cold page offers `mic-download` for both presses. The catalog's
 *   minimumStarts 3 (denial → grant → Retry) is unchanged.
 *  AHT-13 download fails — exactly 3:
 *   1. `mic-download` with the model route aborted (rwtAdverseJourney.ts:821);
 *   2. `mic-retry` once the cause is removed (rwtAdverseJourney.ts:354);
 *   3. `mic-start` only after Retry's setup published `ready` (rwtAdverseJourney.ts:362).
 *  AHT-14 offline between model files — exactly 3: `mic-download` (rwtAdverseJourney.ts:851), then the same `mic-retry` and
 *   `mic-start` as AHT-13 (rwtAdverseJourney.ts:354, :362).
 * #1835 (Sam, Nov 20; #1916): every press above runs `gate.confirm()` inside the press, immediately before its click
 * (`pressCaptureControl`), which reads this run's own saved privacy choice back from the server and stops the journey with
 * nothing pressed unless it is exactly the variant's fixed choice (`adverseConsentMode`: J7.a Save No; J7.b/c Save Yes, Coaching No).
 */
const AHT12_START_PRESS_BUDGET: StartPressBudget = { total: 2, perControl: { 'mic-download': 2, 'mic-start': 2 } };
const AHT13_START_PRESS_BUDGET: StartPressBudget = { total: 3, perControl: { 'mic-download': 1, 'mic-retry': 1, 'mic-start': 1 } };
const AHT14_START_PRESS_BUDGET: StartPressBudget = { total: 3, perControl: { 'mic-download': 1, 'mic-retry': 1, 'mic-start': 1 } };
const START_PRESS_BUDGET: Record<AdverseVariant, StartPressBudget> = {
    'mic-denied': AHT12_START_PRESS_BUDGET, 'download-fails': AHT13_START_PRESS_BUDGET, 'offline-mid-download': AHT14_START_PRESS_BUDGET,
};
/** The page-close step's own bound: each page close is itself bounded at 15 s inside it. */
const PARITY_CLOSE_STEP_MS = 60_000;
/** The longest a selected stop waits for the owner's recording lease to be gone: the lease's own 15 s life and 10 s of margin. */
const CHECKPOINT_LEASE_MS = 25_000;
/** J7.b/c final parent witness step: above the helper's 40 s wait (rwtParentWitness.ts PARENT_WITNESS_POLL_MS). */
const PARENT_WITNESS_STEP_MS = 45_000;

/** #1593 (live case 12): the journey's finalization must survive a test timeout — see `JourneyFinalizer`. */
export const finalizer = new JourneyFinalizer();

export async function runVariant(page: Page, browser: Browser, testInfo: TestInfo, variant: AdverseVariant): Promise<void> {
    const suite = `${ADVERSE_SUITE}-${variant}`;
    const receipt = new RwtReceipt(`${ADVERSE_SUITE}-${variant}`);
    const tap = new AnalyticsTap();
    const generations = new CoachingGenerationTap();
    const cloud = { requests: 0 };
    tap.attach(page); generations.attach(page); observeCloudStt(page, cloud);
    // Harness parity: Cloud STT (HTTP and WebSocket) and Start presses on every page of BOTH browser contexts the journey opens.
    const parity = new HarnessParityTap();
    const owner: RunOwner = { email: '', uid: '' };
    const takes: string[] = [];
    let claimed = false;
    let failedColdOwner: string | null = null, verifiedRecoveryId: string | null = null;
    let failedColdZeroSeen = false;
    const readColdStartDebtZero = async (uid: string, savedId: string | null): Promise<boolean | null> => {
        if (!admin || !uid) return null;
        const leases = await admin.from('active_recording_lease').select('lease_id', { count: 'exact', head: true }).eq('user_id', uid);
        if (leases.error || typeof leases.count !== 'number' || !Number.isSafeInteger(leases.count) || leases.count < 0) return null;
        if (leases.count !== 0) return false;
        const journal = await admin.rpc(SAVE_JOURNAL_COUNT_FN, { p_user_id: uid });
        if (journal.error || typeof journal.data !== 'number' || !Number.isSafeInteger(journal.data) || journal.data < 0) return null;
        const saved = savedId !== null && journal.data === 1
            ? await admin.from('sessions').select('id,user_id,status').eq('user_id', uid).eq('id', savedId).maybeSingle() : null;
        return saved?.error ? null : coldStartDebtSettled({ leases: leases.count, journal: journal.data, owner: uid, savedId, saved: saved?.data });
    };
    const context = page.context();
    // J7.c option B: the next model file of the cold download, held at its start until the browser is offline (offline variant only).
    const hold = new BetweenFilesHold<object>();
    // J7.a: the one browser CDP session that blocks and then allows the site's microphone (closed by the finalizer).
    let site: SitePermissionSession | null = null;
    // #1593 fail early: an unexpected failure, refusal or stall ends the journey in seconds, not at the 30-minute timeout.
    const watch = armWatchdog({ page, tap, profile: watchProfileFor(suite), label: suite });
    // #1593 (Sam, #1662 RETURN control 1): ONE owned finalization — the body's finally and the suite's afterEach
    // (which Playwright runs after a timeout) run this same memoized closure exactly once.
    const finish = finalizer.once(async () => {
        // Sam, #1662 RETURN: every step is bounded and isolated, so cleanup and the receipt always run.
        const steps = new FinalizationSteps();
        // Codex P2 r4313846488: a failure still queued in PostHog reaches the tap BEFORE the watchdog's terminal scan
        // (bounded; page-independent, since a finalizer may run after its tabs closed).
        await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
        await steps.step('watchdog', () => watch.record(receipt));
        await steps.step('offline restore', () => context.setOffline(false));
        await steps.step('held model file release', () => hold.releaseAll());
        await steps.step('model route restore', () => context.unroute(MODEL_ASSETS));
        // Once a J7.c cold Start reaches the offline fault, abandonment may be queued even if the verdict is unproven.
        // Leave that same page alive long enough to prove settlement; never retry Start here.
        const failedOwner = failedColdOwner, savedId = verifiedRecoveryId;
        const readZero = (uid: string) => readColdStartDebtZero(uid, savedId);
        if (failedOwner !== null) await steps.step('failed cold Start settlement', async (alive) => {
            await waitForColdStartDebtZero({ readZero: () => readZero(failedOwner), alive });
            if (alive()) failedColdZeroSeen = true;
        }, 11_000);
        await steps.step('site permission session', async () => { await site?.close(); });
        await steps.step('no cloud row', () => {
            const cloudVerdict = noCloudVerdict(cloud.requests);
            receipt.row('no Cloud STT request', cloudVerdict.status, cloudVerdict.detail, { cloudRequests: cloud.requests });
        });
        await steps.step('coaching settle', () => generations.settle(), FINALIZE_SETTLE_MS);
        // Every J7 variant's consent is Coaching: No (adverseConsentMode), so no variant may send a coaching request: J7.b/c's
        // former 1 let a request made with coaching off PASS (audit Dec 23 #B1). The ceiling follows the consent.
        await steps.step('coaching budget', () => coachingRequestBudgetRow(receipt, generations,
            { maximum: coachingMaximumForConsent(adverseConsentMode(variant), variant === 'mic-denied' ? 0 : 1), oneRequestPerSession: takes }));
        // Harness parity rows (catalog: no-cloud-stt, start-press-budget, owned-pages-closed), before the account is deleted. The
        // 'no Cloud STT request' row above counts only the journey's own pages; this one is the harness's context-wide definition.
        await steps.step('harness parity counts', (alive) => {
            parity.noCloudSttRow(aliveReceipt(receipt, alive));
            parity.startPressRow(aliveReceipt(receipt, alive), START_PRESS_BUDGET[variant]);
        });
        await steps.step('owned pages closed', (alive) => parity.ownedPagesClosedRow(aliveReceipt(receipt, alive)), PARITY_CLOSE_STEP_MS);
        // J7.b/c nightly take witness (Sam, 15 Dec: exactly one take after recovery): every owned page is closed and the account
        // still exists, so the parent may look at it for itself. Bounded, writes no row; the owned cleanup below is unchanged.
        if (variant !== 'mic-denied') await steps.step('J7 parent witness', (alive) => awaitParentTakeWitness({ alive }), PARENT_WITNESS_STEP_MS);
        // A signup that died before its uid was read is still found by its created email.
        if (owner.uid || owner.email) {
            // Sam, #1662 RETURN on f527a033 (item 1): ONE owned deletion; its own settlement decides the row. Writers: the journey's pages.
            await finalizeOwnedCleanup(steps, receipt, new OwnedCleanup(
                () => guardColdStartCleanup({
                    expectedOwner: failedOwner, cleanupOwner: owner.uid, observedZero: failedColdZeroSeen, readZero,
                    cleanup: () => cleanupRunOwnedAccount({ admin: admin as never, capturedUid: owner.uid, createdEmail: owner.email, runOwnedPrefix: RWT_ACCOUNT_PREFIX,
                        stoppedTakes: { writersClosedAt: () => parity.ownedPagesClosedAt, unsettledSaves: () => parity.unsettledSaves } }),
                })));
        }
        await steps.step('telemetry rows', () => telemetryClassRows(receipt, tap, claimed, false));
        steps.report(receipt);
        receipt.write(testInfo, bindReadbackJourneys(tap.events, { recording: [], feedback: false }), tap.trafficTypes());
    });
    try {
        // Before the first navigation (signup): the Start-press recorder runs in every later document of this context.
        await parity.attach(context);
        await suppressPageSnapshot(testInfo);
        claimed = await prepareRunOwnedAccount(page, receipt, owner, `adverse-${variant}`, admin, SERVICE_ROLE);
        if (!claimed) return;
        // The harness's per-case baseline: rows already on the account before the first press are never the recovery take's.
        const accountRows = { uid: owner.uid, baseline: await readSessionIds(owner.uid) };
        // The acquisition boundary's own outcomes (grants and NotAllowedError) are observed from the first page load.
        await installMicAcquisitionCounter(page);
        await page.goto('/practice');
        // #1835 (Sam, 2026-11-19): a fresh owner is asked its privacy choice on the first Practice visit. Only THIS run's
        // disposable account answers it, with the variant's FIXED choice, before any press; the product default is untouched.
        // J7.a (denial only, no take) chooses Save: No; J7.b/c (a recovered take judged by its saved transcript) choose Save: Yes,
        // so a Save No read back before their first press stops them (Sam, Nov 20). #1910's shared helpers do it: a pre-#1835
        // build, an unknown build, or a choice that is not recorded stops here on Practice with the required row as FAIL or HOLD.
        // The row's PASS belongs to the readback `gate.confirm()` takes inside each Start-control press below, immediately before
        // its click, so no press happens without a verified choice.
        const migrationFiles = (() => { try { return readdirSync(resolvePath(process.cwd(), 'backend/supabase/migrations')); } catch { return null; } })();
        const client = admin as unknown as ChoiceClient;
        const record: ConsentRowRecorder = (status, detail, evidence) => receipt.row('practice privacy choice', status, detail, evidence);
        const consentMode = adverseConsentMode(variant);
        const consent = await settleFixedConsentOnPractice({ page, client, ownerId: owner.uid, migrationFiles, mode: consentMode, record });
        const gate = captureConsentGate({ consent, client, ownerId: owner.uid, mode: consentMode, record });
        await openProductsItem(page, 'open-mic');
        await page.waitForURL(/\/session/, { timeout: 45_000 });
        await selectBenchmarkMode(page, 'private');
        await page.evaluate(armModelStatusLog, modelStatusToken);
        await page.evaluate(armRuntimeStateLog, runtimeStateToken);

        if (variant === 'mic-denied') {
            // Sam (2026-12-05): the denial and the recovery are judged only in ONE document of ONE origin, armed before the block.
            const documentArmed = await armMicDocument(page, micDocumentToken);
            const opened = await openSitePermissionSession(page, browser);
            site = opened.session;
            const expectedDocument = { token: micDocumentToken, origin: site?.origin ?? '' };
            const blockError = opened.error ?? await blockSiteMicrophone(site);
            // The block is attributed to the site setting only when it reads `denied` (`micDeniedVerdict` siteSetting); a setup
            // error leaves it unread as denied, so the denial row is HOLD, never a product FAIL.
            const permissionRead = await settledMicPermission(page, 'denied');
            const permissionQuery = permissionRead.value;
            // Live case 12: with the microphone denied, a RECORDING transition is the failure itself — stop there. Armed
            // whether or not the denial reads as applied: a recording here is never this scenario's truthful outcome.
            watch.setForbidRecording(true);
            // #1593 (Sam, #1662 RETURN control 3): the denial's own failed Start is expected only in this step.
            watch.setFaultPhase(true);
            // Sam, #1662 RETURN: only THIS press's acquisition outcome counts — an earlier rejection on the page cannot
            // qualify a later Start that failed for another reason.
            const acquisitionsBeforePress = (await micAcquisitionLog(page)).length;
            await pressCaptureControl(page, ['mic-download', 'mic-start'], { beforeClick: () => gate.confirm() });
            gate.recordPass();
            // The model downloads first on a fresh account; the blocked microphone is met at the recording boundary.
            const blockedCopyShown = await page.getByText(MIC_BLOCKED_COPY).first().waitFor({ timeout: 900_000 }).then(() => true).catch(() => false);
            // J7.a (PO and PM, 2026-11-19): no take is saved for THIS account. The account is read right after the blocked
            // copy and again after NO_TAKE_SETTLE_MS, with the page left open, nothing pressed, and recording still forbidden.
            // M7 (audit Dec 23, pending PM): the tab's state is read after that same settle (it was read after a separate 2 s
            // sleep), so the denial row sees the page after a 10 s absence window instead of 2 s.
            const reads = [await readAccountSessions(owner.uid)];
            await page.waitForTimeout(NO_TAKE_SETTLE_MS);
            const state = await tabState(page);
            const deniedLog = await boundAcquisitionLog(page);
            const acquisitions = deniedLog.value ?? [];
            const deniedAtAcquisition = deniedAfterPress(acquisitions, acquisitionsBeforePress);
            const rejections = acquisitions.filter((a) => a.id >= acquisitionsBeforePress && a.outcome !== 'granted' && a.outcome !== 'pending');
            const denied = micDeniedVerdict({ deniedAtAcquisition, blockedCopyShown, tab: state, siteSetting: permissionQuery });
            receipt.row('blocked microphone is stated truthfully', denied.status, denied.detail,
                { deniedAtAcquisition, acquisitionRejections: rejections.length, permissionQuery, blockedCopyShown, ...state, mode: await sttMode(page), setupError: blockError });
            reads.push(await readAccountSessions(owner.uid));
            const noTake = noTakeSavedAfterDenialVerdict({ deniedAtAcquisition, uid: owner.uid, baseline: accountRows.baseline, reads });
            receipt.row(NO_TAKE_SAVED_ROW, noTake.status, noTake.detail, {
                baselineRows: accountRows.baseline.length, reads: reads.filter((r) => r !== null).length,
                rowsAfter: reads[reads.length - 1]?.ids.length ?? null, settleMs: NO_TAKE_SETTLE_MS,
            });
            watch.setForbidRecording(false);
            watch.setFaultPhase(false);
            // A selected nightly may end here (J7.a), before the microphone is allowed: only with the denial stated, no take saved, and the server
            // holding no lease for the owner. `samePageRecovery` stays unset, so the leg itself can never pass from a stopped journey.
            if (denied.status === 'PASS' && noTake.status === 'PASS' && await leaseGoneForCheckpoint(admin as never, owner.uid, CHECKPOINT_LEASE_MS))
                stopAtCheckpoint(receipt, 'the microphone is allowed and a take saves');
            // Same-page recovery (PO 2026-12-05; Sam's review), only after both denial rows are written: allow the site's
            // microphone, then ONE press of the page's own offered Start on this same page (no reload, new tab or third press).
            // G1 (denial established) and G2 (allow reads granted) gate the press; the verdict keeps denial and recovery apart.
            const allowError = await allowSiteMicrophone(site);
            const allowRead = await settledMicPermission(page, 'granted');
            const permissionAfterAllow = allowRead.value;
            const gatesBeforeProbe = denied.status === 'PASS' && noTake.status === 'PASS' && permissionAfterAllow === 'granted';
            const probe: Bound<BrowserGrantProbe> | null = gatesBeforeProbe ? await browserGrantProbe(page) : null;
            const boundBeforePress = documentArmed && sameDocument(expectedDocument, [permissionRead, deniedLog, allowRead, probe]);
            const offered: OfferedControl = gatesBeforeProbe && boundBeforePress && probe?.value === 'granted'
                ? await offeredMicRecoveryControl(page) : { kind: 'unreadable' };
            const plan = micRecoveryPlan({
                deniedRow: denied.status, noTakeRow: noTake.status, permissionAfterAllow, boundBeforePress, browserProbe: probe?.value ?? null, offered,
            });
            let acquisition: RecoveryAcquisition | null = null;
            let pressedControl: string | null = null;
            let modeBefore: string | null = null;
            let modeAfter: string | null = null;
            let recorded = false;
            let liveTrack: Bound<number | null> | null = null;
            let recoveryRead: Bound<RecoveryAcquisition> | null = null;
            let savedId: string | null = null;
            let fresh: Awaited<ReturnType<typeof readNewTakeRows>> = { rows: [], digests: new Map(), saved: [] };
            let immediateShown: ShownTranscript = null;
            let immediateNumbers: ReviewNumbersRead | null = null;
            if (plan.press) {
                modeBefore = await sttMode(page);
                // G3: the press's OWN acquisition is the first one invoked after this index.
                const acquisitionsBeforeRecovery = (await boundAcquisitionLog(page)).value?.length ?? null;
                // The page's own offered control (`plan.control`, read enabled above); the same literal pair as the denied press.
                pressedControl = await pressCaptureControl(page, ['mic-download', 'mic-start'], { beforeClick: () => gate.confirm() });
                recoveryRead = await settledRecoveryAcquisition(page, acquisitionsBeforeRecovery);
                acquisition = recoveryRead.value;
                if (acquisition === 'granted') {
                    recorded = await isRecording(page, RECORDING_MS);
                    if (recorded) {
                        // The recovered take's live microphone track, read in the same document while it records.
                        liveTrack = await boundLiveMicTracks(page);
                        await page.waitForTimeout(Math.round((fixture.entry.speechSeconds + 4) * 1000));
                        await stopBenchmarkRecording(page, 'adverse-mic-denied-recovery', 180_000);
                        await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 180_000 }).catch(() => undefined);
                        savedId = await persistedId(page);
                        if (savedId) takes.push(savedId);
                        immediateShown = await readImmediateReview(page);
                        immediateNumbers = await page.evaluate(readReviewNumbersInPage, undefined).catch(() => null);
                    }
                    // G4 reads the account whether or not a take recorded: a row with no recording is still a second row.
                    fresh = await readNewTakeRows(owner.uid, accountRows.baseline);
                }
                modeAfter = await sttMode(page);
            }
            // The recovery's own acquisition, and its live track once it records, in the denial's document and origin.
            const boundAfterPress = recoveryRead !== null && sameDocument(expectedDocument, liveTrack ? [recoveryRead, liveTrack] : [recoveryRead]);
            const recovery = micRecoverySavedVerdict({
                plan, acquisition, boundAfterPress, modeBefore, modeAfter, recorded, liveTrack: liveTrack === null ? null : (liveTrack.value ?? 0) > 0, savedId, rows: fresh.rows,
            });
            receipt.row(MIC_RECOVERY_SAVED_ROW, recovery.status, recovery.detail, {
                permissionAfterAllow, setupError: allowError, browserProbe: probe?.value ?? null, documentArmed, boundBeforePress, boundAfterPress,
                offered: offered.kind, recoveryControl: plan.press ? plan.control : null, pressedControl, acquisition,
                modeBefore, modeAfter, recorded, liveTracks: liveTrack?.value ?? null, newSessionRows: fresh.rows.length,
            });
            // G6: the recovered take reopens from Analytics by its own saved id (HOLD without navigating when nothing saved).
            await reopenRow(receipt, page, { savedId, savedDigest: savedId ? fresh.digests.get(savedId) ?? null : null,
                immediate: { shown: immediateShown, saved: savedTranscriptForTake(fresh.saved, owner.uid, savedId),
                    numbers: immediateNumbers, savedRow: savedRowForTake(fresh.saved, owner.uid, savedId).row } }, true);
            // G7: EXERCISED (the press's own acquisition was granted after a verified allow) is recorded apart from PASS.
            receipt.meta.samePageRecovery = samePageRecoveryState({ pressed: plan.press, acquisition, boundAfterPress });
            if (receipt.meta.samePageRecovery === 'NOT_EXERCISED') receipt.meta.samePageRecoveryReason = recovery.detail;
        } else {
            // Sam's ACCEPT of PM 731eb5c0: only this download attempt's model-WEIGHT failures while the fault is armed count,
            // and the fault is armed BEFORE it is induced (a failure delivered during the awaited injection still counts).
            const fault = new AttemptFaultCounter<object>();
            context.on('request', (r) => fault.onRequest(r, r.url()));
            context.on('requestfailed', (r) => fault.onFailed(r));
            let injected = false;
            // J7.c option B only: the page and this attempt's model files at the gate (one file finished, the next held at its start).
            let gateRead: ModelBytesRead | null = null;
            let gateFiles: BetweenFilesSnapshot | null = null;
            // J7.c option B only: what the person saw on the failed attempt, read on that attempt before the network returns.
            let shown: ShownFailure | null = null;
            // The runtime-state log index read at the cold press (AHT-14: every phase of this attempt is read from it; AHT-13: the
            // shown failure is bound to it, audit Dec 23).
            let pressIndex = 0;
            const startAcquires: Array<string | null> = [];
            if (variant === 'download-fails') {
                // Codex P1 r on f527a033: the phase opens BEFORE the fault is injected, so a failure the injection causes is
                // always captured inside it (events are judged by their own capture time).
                watch.setFaultPhase(true); // the injected model fault is expected only until the cause is removed
                fault.armFault();
                injected = await context.route(MODEL_ASSETS, (route) => route.abort('failed')).then(() => true, () => false);
                // Audit Dec 23: the runtime-state log index at this press, so the shown failure is bound to THIS attempt (as J7.c).
                const coldLog = await page.evaluate(readRuntimeStateLog).catch(() => ({ token: null, states: [] as string[] }));
                pressIndex = coldLog.states.length;
                fault.startAttempt();
                await pressCaptureControl(page, ['mic-download'], { beforeClick: () => gate.confirm() });
                gate.recordPass();
                await failedState(page, 300_000);
                // Audit Dec 23: J7.b never read what the person sees. The same read as J7.c: exact setup-failed copy, an enabled
                // Retry, nothing calling it "not supported", within the same 5 s window.
                shown = await readShownFailure(page, pressIndex);
            } else {
                // J7.c option B (PO, 2026-11-22; Sam, Chromium offline lets a streaming body finish): the network drops BETWEEN
                // model files. Every model request of this attempt is tracked from the network; the first model file requested after
                // one has finished is held at its start (before any byte is sent), the browser goes offline, and only then is the
                // held request let go, so it meets the dropped network and fails like a person's next file would.
                const transfer = new ModelTransferTracker<object>();
                context.on('request', (r) => transfer.onRequest(r, r.url()));
                context.on('requestfinished', (r) => transfer.onFinished(r));
                context.on('requestfailed', (r) => transfer.onFailed(r));
                await context.route(MODEL_ASSETS, (route) =>
                    hold.onRoute(route.request(), route.request().url(), transfer.snapshot().finished, () => route.continue()));
                const files = (): BetweenFilesSnapshot => {
                    const held = hold.held();
                    return { ...transfer.snapshot(), held: held === null ? 'none' : (transfer.stateOf(held) === 'none' ? 'unseen' : transfer.stateOf(held)) };
                };
                pressIndex = (await page.evaluate(readRuntimeStateLog).catch(() => ({ token: null, states: [] as string[] }))).states.length;
                fault.startAttempt();
                transfer.startAttempt();
                hold.startAttempt();
                // J7.c (PO/Sam, 12-18): every lease acquire this Start sends, read from its request body before the press; kept in
                // memory only, so the parent can match the one held lease to this exact Start. Two or more acquires bind nothing.
                page.on('request', (r) => {
                    if (/\/rest\/v1\/rpc\/acquire_recording_lease$/.test(new URL(r.url()).pathname)) startAcquires.push(requestLeaseId(r.postData()));
                });
                await pressCaptureControl(page, ['mic-download'], { beforeClick: () => gate.confirm() });
                gate.recordPass();
                // Sam, 2026-11-15 (#1868 HOLD on f62e94c3): every phase of this attempt is read from its log index at the press.
                const run = await runBetweenFilesFault({
                    setOffline: (offline) => context.setOffline(offline).then(() => true, () => false),
                    phase: () => attemptPhaseOf(page, pressIndex),
                    // J7.c :194: one snapshot of the log and the mic control, so the same pending Start's transient IDLE is not an exit.
                    phaseAcrossPendingStart: async () => {
                        // ONE snapshot: the log and the control from the same browser task, never an old IDLE paired with a newer control.
                        const snap = await page.evaluate(readPendingStartSnapshot).catch(() => null);
                        if (!snap) return phaseAcrossPendingStart(null, pressIndex, null);
                        return phaseAcrossPendingStart({ observed: snap.token === runtimeStateToken, states: snap.states }, pressIndex, snap.control);
                    },
                    files,
                    read: () => readModelBytes(page),
                    release: () => hold.release(),
                    isOnline: () => page.evaluate(() => navigator.onLine).catch(() => null),
                    armFault: () => {
                        failedColdOwner = owner.uid; // Bind before attempting the network cut; verdicts cannot disarm cleanup.
                        watch.setFaultPhase(true); fault.armFault(); transfer.armFault();
                    },
                    disarmFault: () => { transfer.disarm(); fault.disarm(); watch.setFaultPhase(false); },
                    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                    now: () => Date.now(),
                }, { holdBoundMs: NEXT_FILE_MS, boundMs: 300_000, pollMs: 50 });
                const offlineOutcome = run.outcome;
                gateRead = run.gateRead;
                gateFiles = run.gateFiles;
                injected = offlineOutcome.kind === 'exercised';
                if (offlineOutcome.kind !== 'exercised') {
                    // No fault reached a next model file: never PASS. The cold take is stopped and saved, or FAILs.
                    const failure = offlineNotExercisedVerdict(offlineOutcome);
                    receipt.row('model download failure is stated truthfully', failure.status, failure.detail, {
                        faultInjected: false, offlineOutcome: offlineOutcome.kind, restoredOnline: offlineOutcome.restored,
                        gatePassed: betweenFilesGate(gateRead, gateFiles).inject, filesFinishedAtGate: gateFiles?.finished ?? null,
                        heldAtGate: gateFiles?.held ?? null, progressAtGate: gateRead?.pct ?? null,
                        statusAtGate: gateRead?.status ?? null, runtimeStateAtGate: gateRead?.runtimeState ?? null,
                    });
                    if (!offlineOutcome.restored) {
                        // Sam, 2026-11-15 on 481ae722: no Stop/save while the page has not reported itself online.
                        const stopped = unprovenRestoreVerdict('stop-and-save');
                        receipt.row('Retry downloads the model and a take saves', stopped.status, stopped.detail, { faultExercised: false, restoredOnline: false });
                        await reopenRow(receipt, page, { savedId: null, savedDigest: null });
                        return;
                    }
                    const cold = await settleColdTake(page, `adverse-${variant}-cold`, takes, pressIndex);
                    const settled = coldTakeSettledVerdict(cold);
                    receipt.row('Retry downloads the model and a take saves', settled.status, settled.detail,
                        { faultExercised: false, coldTakeRecorded: cold.recorded, coldTakeSaved: cold.savedId !== null, mode: await sttMode(page) });
                    await reopenRow(receipt, page, { savedId: null, savedDigest: null });
                    return;
                }
                // J7.c (PO): the visible error and an enabled Retry on the SAME failed attempt, read while still offline, before any
                // press. The telemetry code is never read: what the person sees is the verdict.
                shown = await readShownFailure(page, pressIndex);
            }
            const history = await modelStatuses(page);
            const failureFacts = {
                exercised: injected && fault.failures > 0,
                observed: history.observed,
                statuses: history.statuses,
                finalStatus: await modelStatus(page),
                retryOffered: await page.getByTestId('mic-retry').isVisible().catch(() => false),
                mode: await sttMode(page),
            };
            // J7.c: "dropped between model files" is the gate itself (counted bytes, one file finished, the next held), never the percent.
            const droppedBetweenFiles = betweenFilesGate(gateRead, gateFiles).inject;
            const failure = variant === 'offline-mid-download'
                ? worstVerdict(betweenFilesFailureVerdict({ ...failureFacts, droppedBetweenFiles }), shownFailureVerdict(shown))
                : worstVerdict(downloadFailureVerdict(failureFacts), shownFailureVerdict(shown));
            const toastText = shown?.toastTexts?.join(' | ') ?? null;
            const midDownload: Record<string, string | number | boolean | null> = variant === 'offline-mid-download'
                ? { droppedBetweenFiles, filesFinishedAtGate: gateFiles?.finished ?? null, heldAtGate: gateFiles?.held ?? null,
                    progressAtGate: gateRead?.pct ?? null, statusAtGate: gateRead?.status ?? null, runtimeStateAtGate: gateRead?.runtimeState ?? null,
                    shownOnSameAttempt: shown?.sameAttempt ?? null, retryEnabled: shown?.retryEnabled ?? null,
                    toastCount: shown?.toastTexts?.length ?? null, toastText: toastText === null ? null : toastText.slice(0, 200),
                    notSupportedShown: shown === null ? null : [shown.cardText ?? '', ...(shown.toastTexts ?? [])].some((t) => NOT_SUPPORTED_WORDING.test(t)) }
                : { shownOnSameAttempt: shown?.sameAttempt ?? null, retryEnabled: shown?.retryEnabled ?? null, toastCount: shown?.toastTexts?.length ?? null,
                    notSupportedShown: shown === null ? null : [shown.cardText ?? '', ...(shown.toastTexts ?? [])].some((t) => NOT_SUPPORTED_WORDING.test(t)) };
            receipt.row('model download failure is stated truthfully', failure.status, failure.detail,
                { faultInjected: injected, modelWeightFailuresAfterFault: fault.failures, statusesObserved: history.observed, statusChanges: history.statuses.length,
                    finalStatus: await modelStatus(page), mode: await sttMode(page), ...midDownload, ...(await tabState(page)) });
            // J7.b/c (Sam, 15 Dec): a server-side, run-owned zero before recovery may start. While the download is still blocked, the
            // parent reads this run's account for itself: no take, no lease. Outside the nightly leg nothing is asked. If the nightly
            // asked and the parent did not answer, recovery is not started, so no recovered take is claimed without that zero.
            // J7.c (Sam, 12-18): offline, the parent's claim is no take and exactly the one lease this Start reserved before the download.
            const blockedLook = await awaitParentTakeWitness(variant === 'offline-mid-download'
                ? { phase: 'blocked', leaseDigest: startLeaseDigest(startAcquires) } : { phase: 'blocked' });
            if (!recoveryMayStart(blockedLook)) {
                receipt.row('Retry downloads the model and a take saves', 'HOLD', blockedLook === 'refused'
                    ? 'the parent\'s look while the download was blocked did not verify its claim (no take; no lease, or offline exactly the held one), so recovery was not started'
                    : 'the parent\'s look while the download was blocked was not answered, so recovery was not started',
                    { parentBlockedLook: blockedLook });
                await reopenRow(receipt, page, { savedId: null, savedDigest: null, ...(variant === 'download-fails' ? { offLink: null } : {}) });
                return;
            }
            // Remove the cause the way it ends for a person: the asset host answers again, or the network comes back.
            if (variant === 'download-fails') await context.unroute(MODEL_ASSETS);
            else await context.setOffline(false);
            fault.disarm();
            watch.setFaultPhase(false);
            // Sam, 2026-11-15 on 481ae722: AHT-14 presses no recovery control until the page itself reports it is online again.
            if (variant === 'offline-mid-download' && (await page.evaluate(() => navigator.onLine).catch(() => null)) !== true) {
                const stopped = unprovenRestoreVerdict('recovery-press');
                receipt.row('Retry downloads the model and a take saves', stopped.status, stopped.detail, { restoredOnline: false });
                await reopenRow(receipt, page, { savedId: null, savedDigest: null });
                return;
            }
            // J7.c (Sam, 12-18): before Retry, the recording slot held while offline must clear. The gate is the parent's own
            // look only: no lease row and no take. The app's local release record is waited for (bounded) so the look is not
            // taken too early, and its outcome is reported as a diagnostic only; it never passes or holds anything. Unanswered
            // or refused look: Retry is not pressed, so the recovery stays unproven (HOLD).
            if (variant === 'offline-mid-download') {
                const recordsSettled = await page.waitForFunction((prefix) => !Object.keys(localStorage).some((k) => k.startsWith(prefix)),
                    APP_UNSETTLED_LEASE_RECORD_PREFIX, { timeout: 15_000 }).then(() => true, () => false);
                const reconnectLook = await awaitParentTakeWitness({ phase: 'reconnected' });
                if (!recoveryMayStart(reconnectLook)) {
                    receipt.row('Retry downloads the model and a take saves', 'HOLD', reconnectLook === 'refused'
                        ? 'after reconnect the parent did not see the held lease cleared with no take, so Retry was not pressed'
                        : 'the parent\'s look after reconnect was not answered, so Retry was not pressed',
                        { parentReconnectLook: reconnectLook, appLeaseRecordsSettled: recordsSettled });
                    await reopenRow(receipt, page, { savedId: null, savedDigest: null });
                    return;
                }
            }
            // Sam, 2026-11-15 on f326a7b0: AHT-14 presses Retry ONLY after the fault is proven (the failure row PASSed). Otherwise no
            // recovery control is pressed; a take the cold press may still record is stopped and saved through Stop, or FAILs.
            if (variant === 'offline-mid-download' && failure.status !== 'PASS') {
                const cold = await settleColdTake(page, `adverse-${variant}-cold`, takes, pressIndex);
                const unproven = faultUnprovenRecoveryVerdict(cold);
                receipt.row('Retry downloads the model and a take saves', unproven.status, unproven.detail,
                    { faultProven: false, coldTakeRecorded: cold.recorded, coldTakeSaved: cold.savedId !== null, mode: await sttMode(page) });
                await reopenRow(receipt, page, { savedId: null, savedDigest: null });
                return;
            }
            // Retry is judged only after a failed download was stated with Retry; otherwise there is nothing to recover from.
            const recovered = await saveRecoveredTake(page, variant, failure.status === 'PASS', accountRows, `adverse-${variant}`, takes, gate,
                variant === 'offline-mid-download' ? () => watch.noteRetryAdmission() : undefined);
            if (variant === 'offline-mid-download' && recovered.verdict.status === 'PASS') verifiedRecoveryId = recovered.savedId;
            const after = await modelStatuses(page);
            receipt.row('Retry downloads the model and a take saves', recovered.verdict.status, recovered.verdict.detail,
                { ...recovered.evidence, sawReadyAfterRetry: after.observed && after.statuses.includes('ready'), statusesObserved: after.observed,
                    mode: await sttMode(page) });
            await reopenRow(receipt, page, recovered);
        }
    } catch (error) {
        // A reached checkpoint is the journey's normal end; `finish` below still settles, cleans up and writes the receipt.
        if (error instanceof CheckpointReached) return;
        receipt.row('scenario execution', 'FAIL', error instanceof Error ? error.name : 'scenario_error');
        throw error;
    } finally {
        await finish();
    }
}

/** Follow the same post-save Progress affordance as the normal journey, with no direct-route fallback. */
async function reopenMicRecoveryTake(page: Page, sessionId: string): Promise<ReopenObservation> {
    const progress = page.getByTestId('post-save-review-session-link').or(page.getByTestId('saved-session-return-see-all')).first();
    const open = page.getByTestId(`open-session-detail-${sessionId}`).or(page.getByTestId(`open-session-detail-mobile-${sessionId}`)).first();
    const detail = page.getByTestId('session-detail-transcript');
    return reopenProgressTake(sessionId, {
        clickProgress: () => progress.click({ timeout: 45_000 }).then(() => true, () => false),
        waitRoute: matches => page.waitForURL(url => matches(url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname), { timeout: 30_000 }).then(() => true, () => false),
        clickSavedRow: async () => {
            if (!await open.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false)) return false;
            await open.click();
            return true;
        },
        readDetail: async () => {
            const shown = await detail.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
            return { shown, digest: shown ? await detailTranscriptDigest(page) : null };
        },
        reload: async () => { await page.reload({ waitUntil: 'domcontentloaded', timeout: 45_000 }); },
    });
}
