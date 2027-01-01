import { finishFirstFixtureCue, injectAlignedFixtureAudio, playFixtureAudioOnce, readFixturePlaybackState, resetFixtureAudioToStart, swapFixtureAudio } from './fixtureAudioStream';
/**
 * RWT Focus Points journey (PO script rows 8–12), shared by the two INDEPENDENT Focus Points specs — the PO corpus
 * (`rwt-focus-points-session.live.spec.ts`) and the partial Dev fixture (`rwt-focus-points-partial.live.spec.ts`).
 * Each spec owns its browser (the fake microphone file is a launch option), account, receipt and cleanup.
 */
import { endAtCheckpoint, stopAtCheckpoint } from './rwtCheckpointStop';
import { readdirSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { test } from './rwtProductionTest';
import { expect, type Page, type TestInfo } from '@playwright/test';
import {
    selectBenchmarkMode,
    preparePrivateModelIfPrompted,
    waitForPrivateEngineReady,
    startBenchmarkRecording,
    confirmBenchmarkStopped,
    waitForBenchmarkSaveCandidate,
    type StartActivationOptions,
} from './benchmark-utils';
import { MODEL_COMPARISON_AUTH_KEY } from './practiceLoopJourney';
import { MODEL_REUSE_DETAIL, trackModelReuse, shippedModelSite } from './modelReuseWitness';
import { DOWNLOAD_BAR_ROW, startBarRecorder, type BarRecorder } from './rwtDownloadBar';
import { bindReadbackJourneys, takeStartedAfter, practiceArrivalVerdict, feedbackOutcomeVerdict, detectedCountExpected, expectsLiveChange, focusPointMeetsExpectation, liveChangeFailures, persistedVerdictMismatches, newSetSourcePoints, newSetEditVerdicts, setupIsBlank, switchIsolationVerdict, shortSwitchTake, SENTENCE_HEARD_SHARE, switchSaveOffVerdicts, switchSavedFocusProduct, completingPageMarkersInPage, SWITCH_METRICS_ONLY_ROW, SWITCH_CARRY_OVER_TESTED_ROW, switchSourceState, railShowsExactFourPoints, labelHeardIn, focusBackReloadVerdict, focusIdentityObservation, firstTakeSavedExactlyOnceVerdict, type SwitchSourceSnapshot } from './rwtOracles';
import { cleanupRunOwnedAccount } from './runOwnedCleanup';
import { FINALIZE_SETTLE_MS, FinalizationSteps, OwnedCleanup, aliveReceipt, finalizeOwnedCleanup, armWatchdog, watchProfileFor, type JourneyFinalizer } from './rwtWatchdog';
import { meaningDecidedEveryPoint, savedFocusIdentityVerdict, withDecidedBy } from './rwtSavedFocusIdentity';
import { FIRST_TAKE_SAVED_BINDING_ROW, FOCUS_DETECTION_ENGINE_ROW, firstTakeSessionSavedVerdict, focusDetectionEngineVerdict, notDetectedTrueMissVerdict, readFocusDetectionInPage } from './rwtJ3Strengthen';
import { type AddFillersPage, armAddFillersWatch, focusAddFillersVerdict } from './rwtFocusAddFillers';
import { REPEAT_CHANGE_ROOT, readRepeatChange } from './rwtRepeatChange';
import { type FocusRepeatChange, J3B_REPEAT_ROW, J3_ACCEPTANCE_CONSENT_MODE, J3_SAVED_TIMING_ROW, armJ3bFailureObserver, averagePerPointVerdict, focusSavedTimingVerdict, fullyCoveredCountExpected, j3ConsentRowRecorder, paceBasisOf, type PaceShown, j3bFallbackStatus, j3bRepeatReopenVerdict, j3bUpstreamStatus, readJ3bFailureObserver, readJ3bSavedPanel, repeatReviewCard, type J3bPanelRow } from './rwtJ3Evidence';
import { loadedReviewSessionId } from './rwtJ1dJourney';
import { railSettled, readRailRowCount } from './rwtLiveTimedTake';
import { armTakeMonitor, awaitTakeOutcome, disposeTakeMonitor, holdMeasuredLiveTake, readTakeMonitor, stopMeasuredTake, stopMonitoredTake, takeEvidenceRows, type ArmedTakeMonitor, type TakeOutcome } from './rwtLiveTakeMonitor';
import { captureConsentGate, consentModeFrom, consentReadbackVerdict, settlePracticeConsent, type CaptureConsentGate, type ChoiceClient, type SavedSessionRead, type SettledConsent } from './rwtPracticeConsent';
import { FOCUS_COACHING_OFF_ROW, FOCUS_OFF_NO_COACHING_ROW, FOCUS_OFF_REPEAT_ROW, offNoCoachingVerdict, offRepeatVerdict, analyticsOffThroughActions, coachingOffVerdict, offAnalyticsRows, offBackReloadVerdict, readCoachingOffAfterStop, readOffRestoredView, reviewModeOf } from './rwtCoachingOff';
import { recordRunOwnedCleanup } from './rwtAcceptance';
import { HarnessParityTap, NUMERIC_NOT_COMPARABLE_META, numericComparisonRow, numericHoldReason, numericNotComparable, probeSaveIsolationRow, readRepeatEligibility, type NumericResult, type RepeatEligibility, type StartPressBudget } from './rwtHarnessParity';
import { focusCapturedTakes, focusDesignedSaves } from './rwtFocusSaveIsolation';
import { CoachingGenerationTap } from './coachingGenerationTap';
import { feedbackDiagnosticChainRow } from './coachingFeedbackAdapter';
import { coachingPromptBindingRow, coachingRequestBudgetRow, J3A_CLAUDE_FALLBACK_CAP, createCoachingTakeCapture } from './rwtCoachingCollector';
import { journeyDocument, journeyDocumentFence, openFreshSessionInJourneyDocument, readBoundReviewPairOnPage, routeInJourneyDocument, stillInJourneyDocumentOn, unchangedDocument } from './rwtOnePageReview';
import { UNAVAILABLE_HEADLINES, coachingTelemetryVerdict, failureTelemetryBinding, takeExchangeEvidence } from './coachingExternal';
import {
    AnalyticsTap,
    RwtReceipt,
    focusCoachingRows,
    railStateRows,
    type SavedCoaching,
    requireApprovedSurface,
    armCandidateSwitch,
    installMicAcquisitionCounter,
    loadRwtFixture,
    markRunOwnedAccountCanary,
    micAcquisitions,
    newDisposableEmail,
    nextStartEvidence,
    nextStartRows,
    stopIfNextTakeUnproven,
    practiceAgainEvidence,
    practiceAgainRows,
    productMarkerRows,
    modelIdentityRow,
    acquisitionTimingRow,
    shareFeedbackRows,
    openProductsMenuInPlace,
    feedbackRetentionAfterDeletionRow,
    RWT_ACCOUNT_PREFIX,
    analyticsRows,
    analyticsThroughActions,
    backFromProgressRestoresSession,
    reloadRestoredSession,
    waitForNewPersistedSession,
    performCandidateSwitch,
    readSttIdentity,
    readCpuRuntime,
    receiptContentLeaks,
    resolveRunTarget,
    rwtPreconditionFailures,
    sha256Hex,
    signUpDisposableAccount,
    suppressPageSnapshot,
    telemetryClassRows,
    canaryClaimRow,
    expectedReleaseSha,
    EntitlementTap,
    entitlementRow,
    runOwnedIdentityFailures,
    type FixtureKey,
    type RunTarget, readCoachingFailureReason,
    sentVerdict,
    sentDetail,
    readbackSettlement,
    exactCountVerdict,
    stopIfPageTornDown,
    JOURNEY_STOPPED_ROW,
    RwtJourneyStopped,
    stopOnPrivateModelStartFailure,
} from './rwtJourney';
import { openProductsItem, resolveProductsTrigger } from './productsMenu';
import { PACE_GUIDE_DEFAULT_SECONDS, parsePaceGuideSeconds } from './rwtPaceGuide';
import {
    LIVE_MARKER_MAX_AFTER_SECONDS, LIVE_MARKER_WATCH_SECONDS, armMarkerObserver, bindTakeAcquisition, classifyMarkerTiming, disposeMarkerObserver, freezeMarkerObserver,
    lateMarkerBands, markerReactions, markerSteps, markerTimingStatus, markerFallbackNote, pointCompleteAt, focusDeliverySignal, decodeTimingSignal, type FocusDetectCounters, type MarkerObserverSnapshot,
} from './rwtMarkerObserver';
import { ABSENT_ROW, MarkerTimeline, nextPointMarkedVerdict, sampleFocusRail } from './rwtFocusNextMarker';
import { JourneyFeedbackFence } from './feedbackFence';
import { currentRunBinding } from './runBinding';
import { FOCUS_TAKES_DIFFER_ROW, focusTakesDifferRow } from './rwtFocusTakesDiffer';
import { FOCUS_TO_OPEN_MIC_ROW, focusToOpenMicVerdict, openMicAfterFocus } from './rwtFocusToOpenMic';
import { FOCUS_EDIT_CANCEL_ROW, editCancelVerdict, type BriefSnapshot, type EditCancelObservation } from './rwtFocusEditCancel';
import { OPEN_MIC_ISOLATION_ROW, openMicIsolationVerdict, type FocusEvidenceSnapshot } from './rwtFocusOpenMicIsolation';
import { FOCUS_PRESENTATION_ROW, FOCUS_SIGN_IN_ROW, focusPresentationRow, focusSignInRow } from './rwtFocusPresentation';
import { DELIVERY_KEYS, deliverySaveConfirmed, focusDeliveryAfterSaveVerdict, savedDeliverySignals, type DeliveryKey, type MarkerRead, type SaveConfirmationRead } from './rwtDeliveryMarkers';
import { FOCUS_COACHING_HELPS_ROW, JUDGE_STEP_MS, REVIEW_ONLY_RUBRIC, coachingReviewMode, coachingReviewRecord, coachingRubricFor, focusCoachingJudgeRows, judgeFocusCoaching, scoreWithServedMeaningModel, writeCoachingReview, type FocusCoachingJudgeInput, type JudgeRow } from './rwtCoachingJudge';
import { passOnResponse } from './rwtCoachingConsistency';
import {
    FOCUS_SAME_TARGET_ROW, focusSameTargetVerdict, LOCAL_MEANING_LABEL, readCueInPage, readDeviceCheckInPage, readReviewStepInPage, readTargetInPage,
    type CueRead, type FocusSet, type SessionRow, type TargetRead,
} from './rwtFocusSameTarget';
import { NO_COMPARISON_ROW, PROGRESS_FORMULA, SHORT_TAKE_ROW, noComparisonPrerequisite, noComparisonVerdict, pressLinkage, readSettledPanel, shortTakeVerdict, type PanelReading } from './repeatMetricWording';
import { PARAPHRASED_POINT, armMeaningHold, briefPointsFor, focusDecidedPointReceipt, meaningReadyVerdict, paraphraseVerdict, quoteContradictions, type ParaphraseObservation, readMeaningHold, readTakeEngine, settleMeaningSetup } from './rwtFocusMeaning';
import { interruptedCoachingRequestOrigin } from './rwtInterruptedCoachingOrigin';
import { observeActive } from './rwtNumericActive';
// #14 (#2302 sends it): one ordered focus_points_decided event per take, bound to the take's attempt.
import { FOCUS_DECIDED_CONTRACT, FOCUS_DECIDED_ROW, focusDecidedDetail, focusDecidedEventVerdict, focusDecidedEvidence, savedVerdictsByPosition, type FocusDecidedInput } from './rwtFocusDecidedEvent';
import { savedFocusCoachingVerdicts } from './rwtShownNext';

/** Saved point rows, with what decided each one when the database records it. */
type SavedRowsRead = { data: Array<{ brief_point_id: string; verdict: string; coverage?: string | null; decided_by?: string | null }> | null; error: { code?: string } | null };

/** #1811: each fence step is two or three service-role RPCs; bounded tightly so the declared finalizer worst case stays in budget. */
const FEEDBACK_FENCE_STEP_MS = 10_000;
const JOURNEY = 'focus_points';
export const WEBGPU = process.env.RWT_WEBGPU === '1';
/** The pace guide the script sets (1:00 per point). The measured average must NOT simply echo it. */
const GUIDE_SECONDS = 60;
/** Tolerance on elapsed ÷ detected: the take's wall clock vs the product's own duration, in seconds. */
const AVERAGE_TOLERANCE_SECONDS = 4;
/**
 * The live-marker timing oracle (PM 2026-09-25): each marker change is placed against the point's waveform-pinned window —
 * while the point is spoken or at most 5 s after it ends; coalesced observations are allowed and definite reversals fail. A 1 s early allowance absorbs
 * capture-start jitter. #1593 case 3: the change time is the take-bound in-page observer's PAGE-SIDE OBSERVATION time, and
 * time zero is the take's one fresh granted getUserMedia INVOCATION (not proven sample onset) — see rwtMarkerObserver.ts.
 */

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
export const admin = SUPABASE_URL && SERVICE_ROLE
    ? createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;

type RailStatus = 'pending' | 'partial' | 'covered' | 'missing' | 'unverified';

const readRail = async (page: Page, count: number): Promise<{ statuses: (RailStatus | null)[]; next: number | null }> => {
    const statuses: (RailStatus | null)[] = [];
    let next: number | null = null;
    for (let i = 0; i < count; i += 1) {
        const row = page.getByTestId(`focus-point-${i}`);
        statuses.push((await row.getAttribute('data-status', { timeout: 1_000 }).catch(() => null)) as RailStatus | null);
        if (next === null && (await row.getByText('Still to cover', { exact: true }).count().catch(() => 0)) > 0) next = i;
    }
    return { statuses, next };
};

/**
 * #1882 diagnostic readout: how many Focus point rows are on screen, and whether they are exactly this set's four points in
 * order (`railShowsExactFourPoints`). It returns a count and a boolean only, never the labels (the receipt forbids them).
 */
const readRailRows = async (page: Page, points: readonly string[]): Promise<{ rows: number; exactFourPoints: boolean }> => {
    const labels = await page.locator('[data-testid^="focus-point-"]').evaluateAll((els) => els
        .filter((el) => /^focus-point-\d+$/.test(el.getAttribute('data-testid') ?? ''))
        .map((el) => el.querySelector('p')?.textContent?.trim() ?? null)).catch(() => null);
    if (labels === null) return { rows: -1, exactFourPoints: false };
    return { rows: labels.length, exactFourPoints: railShowsExactFourPoints(labels, points) };
};

const parseClock = (text: string): number | null => {
    const match = /(\d+):(\d{2})/.exec(text);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** Does the final rail state satisfy the fixture's expectation for this point? Exact (#1532 Codex P1 r4105978619). */
/** A setup field that cannot be read is never blank: this non-empty sentinel makes `setupIsBlank` false. */
const SETUP_FIELD_READ_FAILED = '(setup field read failed)';
const meetsExpectation = (expected: string, got: RailStatus | null): boolean => focusPointMeetsExpectation(expected, got);

/**
 * Harness parity (PO route 2026-11-10), from the journey's DESIGN (not a run's count). Each take is one Start press; the
 * first take presses `mic-download` on a cold first use (the one activation also starts the take), otherwise `mic-start`.
 * AHT-03 (partial fixture) — 4 presses:
 *   1. first take — row 10's preparePrivateModelIfPrompted call cold (`mic-download`, benchmark-utils.ts:609) or its
 *      startBenchmarkRecording call with `suite` warm (`mic-start`);
 *   2. Practice again's save take from Analytics — rwtJourney.ts:1657 (`mic-start`);
 *   3. the completed review's Retry this set — rwtJourney.ts:1719 (`focus-points-retry`);
 *   4. next Start without a hold — rwtJourney.ts:1390 (`mic-start`).
 * AHT-02 (PO corpus) — those 4 plus the full journey's three `mic-start` takes:
 *   5. the Open Mic take before the product switch — the startBenchmarkRecording call with `${suite}-switch-openmic`;
 *   6. the Focus take right after the switch — the startBenchmarkRecording call with `${suite}-switch-focus`;
 *   7. the take on the edited set — the startBenchmarkRecording call with `${suite}-edited`.
 * J3 consent gate (Sam, Nov 20; #1916 review hold): every one of these presses runs a fresh server readback of the owner's
 * choice INSIDE its activation path, after the waits, scroll, reflex pause and click guard and immediately before the actual
 * click (`atClick()` → `beforeClick`, or the `beforeCapture` hook the shared helpers pass through for presses 2-4); a
 * readback that is not exactly the run's choice clicks nothing. It is a database read, not a Start press, so the budget is
 * unchanged, and its own time is excluded from the press timings.
 * This file's presses are cited by call, not by line, so checks added around them cannot stale the citation; checks that only
 * read the rail or the database, or open and dismiss the Edit dialog, press no Start (tests/unit/rwtFocusStartPressBudget.test.ts).
 * The `mic-start` cap counts the warm first take too (one fewer when the first take downloads), `mic-download` at most 1,
 * `focus-points-retry` exactly the one Retry; no `mic-retry` and no `verdict-practice-again` press is designed.
 */
const AHT02_START_PRESS_BUDGET: StartPressBudget = { total: 7, perControl: { 'mic-start': 6, 'mic-download': 1, 'focus-points-retry': 1 } };
const AHT03_START_PRESS_BUDGET: StartPressBudget = { total: 4, perControl: { 'mic-start': 3, 'mic-download': 1, 'focus-points-retry': 1 } };
/** The page-close step's own bound: each page close is itself bounded at 15 s inside it. */
const PARITY_CLOSE_STEP_MS = 60_000;

/**
 * @param coachingMaximum #1593 (Sam 1792317800 §6): the selected whole-scenario browser coaching-request maximum for THIS
 *   suite — 7 for the full PO-corpus journey, 4 for the partial fixture. It bounds the `coaching request budget` row.
 */
export async function focusPointsJourney(page: Page, testInfo: TestInfo, fixtureKey: FixtureKey, suite: string, owner: { email: string; uid: string }, coachingMaximum: number, finalizer: JourneyFinalizer) {
    const preconditions = rwtPreconditionFailures();
    if (preconditions.length > 0) throw new Error(`HOLD preconditions: ${preconditions.join('; ')}`);
    const run: RunTarget = await resolveRunTarget(JOURNEY);
    const fixture = loadRwtFixture(fixtureKey);
    // Comparable repeat candidate, not eligibility proof: full fixture 129 words/56.3 s loop;
    // partial fixture only 58 words/34.2 s loop, so it needs a second loop (42 s is insufficient).
    // Adds 35/53 s within unchanged 2100/1500 s case budgets; live completion/cleanup reserve remains unproven.
    // Stored eligibility and the numeric adapter still decide PASS/FAIL/HOLD, never the timer.
    const saveTakeMs = fixtureKey === 'focus_points_partial_tts' ? 60_000 : 42_000;
    // The numeric adapter requires BOTH source and repeat eligible, so the partial source take runs to the same
    // candidate eligibility floor.
    // PO 2026-12-25: each fully made point is watched for 20 s after it ends, so a late mark gets its real time.
    const watchSeconds = Math.max(fixture.entry.speechSeconds + 4, ...(fixture.entry.pointAudioWindows ?? []).flatMap((w, i) =>
        (w && expectsLiveChange(fixture.entry.expectedFinal?.[i] ?? '') ? [w[1] + LIVE_MARKER_WATCH_SECONDS] : [])));
    const sourceTakeMs = fixtureKey === 'focus_points_partial_tts' ? 60_000 : Math.round(watchSeconds * 1000);
    const cueAligned = fixtureKey === 'focus_points_partial_tts';
    const firstCueOnce = fixtureKey === 'focus_points_tts';
    if (cueAligned || firstCueOnce) await injectAlignedFixtureAudio(page, fixture.path, { playback: firstCueOnce ? 'cue-once-first' : 'cue-loop' });
    const playAfterCue = async () => {
        const cue = page.getByTestId('live-session-header').getByText('Speak now', { exact: true });
        await expect(cue).toBeVisible({ timeout: 60_000 });
        const cueAtMs = await cue.evaluate(() => Date.now());
        const start = await playFixtureAudioOnce(page);
        await expect.poll(async () => (await readFixturePlaybackState(page)).onsetLatestMs,
            { timeout: 2_000 }).toEqual(expect.any(Number));
        const rendered = await readFixturePlaybackState(page);
        const lo = rendered.onsetEarliestMs;
        const hi = rendered.onsetLatestMs;
        if (rendered.generation !== start.generation || !Number.isFinite(lo) || !Number.isFinite(hi)
            || lo! < cueAtMs || hi! < lo! || hi! - lo! > 120) throw new Error('Focus fixture playback clock is not bounded');
        return { cueAtMs, lo: lo!, hi: hi! };
    };
    const topic = fixture.entry.topic ?? '';
    // J3.a types one point in other words than the recording uses; what was heard is still judged by the recorded wording.
    const recordedPoints = fixture.entry.points ?? [];
    const points = briefPointsFor(fixtureKey, recordedPoints);
    const expectedFinal = fixture.entry.expectedFinal ?? [];
    // J3.b: the Practice-again take plays its own recording, which finishes point 3 (the behaviour the first take's coaching
    // flags), so the two takes' saved evidence differs for a known reason. Every marker row stays on the first take.
    const repeatFixture = fixtureKey === 'focus_points_partial_tts' ? loadRwtFixture('focus_points_partial_repeat_tts') : null;
    const repeatExpectedFinal = repeatFixture ? repeatFixture.entry.expectedFinal ?? [] : expectedFinal;

    const receipt = new RwtReceipt(suite);
    receipt.forbid(SERVICE_ROLE, topic, ...points);
    receipt.forbid(...recordedPoints);
    let feedbackReportId: string | null = null;
    // #1811 (Sam, #1859 review): the full Focus journey's (AHT-02) feedback fence — confirmed open before its one feedback write,
    // closed at the final boundary, cleaned (fence-recorded reports only) after the account deletion and retention proof.
    let feedbackFence: JourneyFeedbackFence | null = null;
    receipt.meta.fixture = fixture.key;
    receipt.meta.fixtureKind = fixture.entry.kind;
    receipt.meta.fixtureSha256 = fixture.entry.sha256;
    receipt.meta.target = run.label;
    receipt.meta.webgpu = WEBGPU;
    receipt.meta.points = points.length;
    // J3.a's own witness that a selected run ended before its number check (rwtAcceptance.ts j3aNumericErrors).
    if (!repeatFixture) receipt.meta.numericEntered = false;
    receipt.row('base_q4 primary', 'HOLD', 'the one-run switch cannot select v4 base_q4 yet; this run is not base_q4 evidence');
    const tap = new AnalyticsTap();
    let modelReuse: Awaited<ReturnType<typeof trackModelReuse>> | null = null;
    // PO human test 24 Dec ("progress bar shows user download status till 100%"): the bars a person sees on this cold first use,
    // against the witness's bytes, from row 8 to the first take's start (rwtDownloadBar.ts). Reads only; adds no wait.
    let downloadBars: BarRecorder | null = null;
    tap.attach(page);
    // #1593 fail early: an unexpected failure, refusal or stall ends the journey in seconds, not at the timeout.
    const watch = armWatchdog({ page, tap, profile: watchProfileFor(suite), label: suite });
    const entitlement = new EntitlementTap();
    entitlement.attach(page);
    // #1258 (PM 6114590729): every coaching exchange at the request boundary, in memory only (diagnostic chain + artifact).
    const generations = new CoachingGenerationTap();
    generations.attach(page);
    await installMicAcquisitionCounter(page);
    // Harness parity (PO route 2026-11-10): Cloud STT requests and Start presses on every page of this journey's one context
    // (the main page and the review tabs it opens), attached before the first navigation.
    const parity = new HarnessParityTap();
    await parity.attach(page.context());
    const startPressBudget = fixtureKey === 'focus_points_tts' ? AHT02_START_PRESS_BUDGET : AHT03_START_PRESS_BUDGET;
    await armCandidateSwitch(page, run, MODEL_COMPARISON_AUTH_KEY);
    await suppressPageSnapshot(testInfo);
    // #1258: the coaching request as sent (its product marker only) and every coaching request of the journey —
    // Analytics must never request coaching again.
    // #1258 (PM 6173420642 §3): external proof comes only from the request-boundary tap's per-take exchange.
    const coaching: {
        product: string | null; status: number | null; requests: number; acceptedVersions: unknown; reason: string | null; reasonRead: Promise<void> | null;
        generations: CoachingGenerationTap;
        openPoints?: { labels: readonly string[]; statuses: readonly (string | null)[] };
        savedVerdicts?: () => Promise<readonly (string | null)[] | null>;
        savedByMeaning?: () => boolean | null;
        coachingJudge?: { record(input: FocusCoachingJudgeInput): void };
        coachingReview?: { record(input: FocusCoachingJudgeInput): void };
    } = { product: null, status: null, requests: 0, acceptedVersions: null, reason: null, reasonRead: null, generations };
    // J3.b (PO 2026-11-29): a fixture with a versioned rubric is judged by the bot from the served meaning model.
    // Exact-text review packets only for a checksum-verified SYNTHETIC fixture (review of #2015).
    const coachingRubric = fixture.entry.kind === 'synthetic' ? coachingRubricFor(fixtureKey) : null;
    const judged: { input: FocusCoachingJudgeInput | null; origin: string | null } = { input: null, origin: null };
    if (coachingRubric) {
        coaching.coachingJudge = { record: (input) => {
            judged.input = input; judged.origin = new URL(page.url()).origin;
            // Sam on 343a8696: the input and output go to the review artifact NOW, before any advisory scoring can stall.
            writeCoachingReview(process.env.RWT_COACHING_REVIEW_DIR, coachingReviewRecord({
                suite, release: expectedReleaseSha() || 'unknown', fixture: fixtureKey, rubric: coachingRubric, input,
                questions: { hold: 'advisory_pending' }, scores: null, rows: [], stage: 'base',
            }), (file, text) => writeFileSync(file, text, { mode: 0o600 }), undefined, receipt.meta);
        } };
    }
    if (coachingReviewMode({ key: fixture.key, kind: fixture.entry.kind, sha256: fixture.entry.sha256 }, coachingRubric) === 'review_only') {
        // No rubric, synthetic fixture (the full Focus take): the real input and output still go to the 1-day review artifact.
        coaching.coachingReview = { record: (input) => {
            writeCoachingReview(process.env.RWT_COACHING_REVIEW_DIR, coachingReviewRecord({
                suite, release: expectedReleaseSha() || 'unknown', fixture: fixtureKey, rubric: REVIEW_ONLY_RUBRIC, input,
                questions: { none: true }, scores: null, rows: [], stage: 'base',
            }), (file, text) => writeFileSync(file, text, { mode: 0o600 }), undefined, receipt.meta);
        } };
    }
    page.on('request', (request) => {
        if (!request.url().includes('/functions/v1/get-ai-suggestions') || request.method() !== 'POST') return;
        coaching.requests += 1;
        try {
            const body = request.postDataJSON() as { product?: string; accepted_coaching_versions?: unknown } | null;
            coaching.product = body?.product ?? null;
            coaching.acceptedVersions = body?.accepted_coaching_versions ?? null;
        } catch { coaching.product = null; coaching.acceptedVersions = null; }
    });
    page.on('response', (response) => {
        if (response.url().includes('/functions/v1/get-ai-suggestions') && response.request().method() === 'POST') {
            coaching.status = response.status();
            // #1258: a failed generation names its closed, content-free reason in the receipt.
            // #1258: a failed generation names its closed, content-free reason (the exchange log keeps the per-take tuple).
            if (response.status() >= 400) coaching.reasonRead = readCoachingFailureReason(response).then((r) => { coaching.reason = r; });
        }
    });
    let savedCoaching: SavedCoaching | null = null;

    let persistedId: string | null = null;
    /** #1258 (Browser PM 6093772463 item 3): the brief this journey set up, read right after Head to session, before any take. */
    let expectedBriefId: string | null = null;
    /** J3.b (#1904): the first take's objective session id, read at its Stop. */
    let firstObjectiveId: string | null = null;
    /** The first take's rail after Stop, in point order: the expected per-point verdicts for the saved-identity proof. */
    let firstTakeRail: (RailStatus | null)[] = [];
    /** Whether the first take's saved rows say the meaning check decided every point; null = not read. */
    let reopenedByMeaning: boolean | null = null;
    /** #14: the first take's saved result per point position (brief sort_order: covered | partial | missing); null until read. */
    let firstSavedVerdicts: (string | null)[] | null = null;
    // The take's own generation count, snapshotted before the Practice-again pass records more takes.
    let generationsForTake: number | null = null;
    // #1532 Codex P1 r4124290575: sent-stream windows around each take's Start, so the takes are identified by the Start the
    // page sent (takeStartedAfter), independently of whether their saves arrive.
    let firstTakeFrom = 0;
    let repeatWindow: [number, number] | null = null;
    let repeatSentFrom: number | null = null;
    // The Practice-again pass's saved take: the coaching evidence's repeat take.
    let repeatSessionId: string | null = null;
    // AHT-02 probe-save-isolation (Sam, #1811 RETURN on d1487bdb): the full journey's later saved takes, captured where each
    // take saved, so the isolation row can join every saved take to its own recording (rwtFocusSaveIsolation.ts).
    let switchOpenMicId: string | null = null;
    let switchFocusTakeId: string | null = null;
    let editedTakeId: string | null = null;
    // The reason the same-target row passed with; the no-comparison step needs it.
    let sameTargetReason: string | null = null;
    // #2055: the admitted page's ONE document, minted once at the Practice-again step. Every later read, route and press stays in
    // it (router moves, never goto/reload/a second tab); a change discards that read or refuses that press and stops the journey.
    let journeyDoc: string | null = null;
    // #2106 (Sam): the press fence — the last check inside each later press's readback, immediately before its click. A page
    // that no longer shows the journey's one document is never pressed: the stop is recorded once and the journey ends.
    const pressFence = (press: string): Promise<void> => journeyDocumentFence(page, journeyDoc, (where) => {
        receipt.row(JOURNEY_STOPPED_ROW, 'HOLD',
            `the journey's page became a new document before ${where}, so it was not pressed and the steps after it did not run`,
            { press: where, reason: 'journey_document_changed' });
        throw new RwtJourneyStopped(where);
    })(press);
    let coachingCapture: ReturnType<typeof createCoachingTakeCapture> | null = null;
    // AHT-02/03 same-target-repeat: owner-scoped, never-thrown reads (a failed read is 'error' and holds the row).
    // `ai_suggestions` is read only for the coaching-off and coaching-provenance rows; the same-target oracle never uses it.
    const readFocusSource = async (id: string): Promise<(SessionRow & { ai_suggestions?: unknown }) | null | 'error'> => {
        if (!admin) return 'error';
        const { data, error } = await admin.from('sessions').select('id,user_id,product,ai_suggestions,status,transcript_state')
            .eq('id', id).eq('user_id', owner.uid).maybeSingle().then((r) => r, () => ({ data: null, error: { code: 'threw' } }));
        return error ? 'error' : (data as (SessionRow & { ai_suggestions?: unknown }) | null) ?? null;
    };
    // The product's own Focus set for a saved take (savedFocusPointsCoverage.ts): newest objective session, its brief and points,
    // and (R3 #2187) each point's saved verdict, read here independently so the oracle derives the saved action itself.
    const readFocusSet = async (id: string, coachingLabels?: readonly string[]): Promise<(FocusSet & { coachingVerdicts: readonly (string | null)[] | null; byMeaning: boolean }) | null | 'error'> => {
        if (!admin) return 'error';
        try {
            const { data: os, error: osErr } = await admin.from('objective_session').select('id,brief_id').eq('source_session_id', id).eq('user_id', owner.uid)
                .order('created_at', { ascending: false }).limit(1).maybeSingle();
            if (osErr) return 'error';
            if (!os) return null;
            const briefId = os.brief_id as string;
            const [{ data: brief, error: bErr }, { data: pts, error: pErr }, { data: ev, error: eErr }] = await Promise.all([
                admin.from('objective_brief').select('project_id,event_goal').eq('id', briefId).eq('user_id', owner.uid).maybeSingle(),
                admin.from('objective_brief_point').select('id,label,sort_order').eq('brief_id', briefId).eq('user_id', owner.uid).order('sort_order', { ascending: true }),
                withDecidedBy('brief_point_id,verdict,coverage', (columns) =>
                    admin.from('objective_evidence').select(columns).eq('session_id', os.id as string).eq('user_id', owner.uid) as PromiseLike<SavedRowsRead>),
            ]);
            if (bErr || pErr || eErr || !brief || typeof brief.project_id !== 'string' || typeof brief.event_goal !== 'string') return 'error';
            const verdictOf = new Map((ev ?? []).map((r) => [r.brief_point_id as string, r.verdict as string]));
            return { briefId, projectId: brief.project_id, topic: brief.event_goal, labels: (pts ?? []).map((p) => p.label as string),
                verdicts: (pts ?? []).map((p) => verdictOf.get(p.id as string) ?? null),
                byMeaning: meaningDecidedEveryPoint(ev ?? [], (pts ?? []).length),
                coachingVerdicts: coachingLabels ? savedFocusCoachingVerdicts(
                    (pts ?? []).map(p => ({ id: p.id as string, label: p.label as string, sort_order: p.sort_order as number })),
                    (ev ?? []).map(r => ({ brief_point_id: r.brief_point_id as string, verdict: r.verdict as string, coverage: r.coverage as string | null })),
                    coachingLabels) : null };
        } catch { return 'error'; }
    };
    let claimed = false;
    // Codex r4199883470: step markers the finally-block "sent" rows read — a blind beacon sent before a step cannot carry
    // that step's events. Declared here because the rows run in `finally`, outside the steps' scope.
    let rowsStoppedAt = 0;
    // #1882 live timing (Sam, Nov 18 reset row 3): every Focus take is measured live on the page, bound to its own Stop and
    // saved row, and read back against this run's consent (settled on the first Practice visit, before any take).
    let consent: SettledConsent = { build: 'unknown', choice: null, mode: consentModeFrom(process.env.RWT_PRACTICE_CONSENT) };
    // J3 consent gate (Sam, Nov 20; the #1910/#1911 gate): the owner's choice is read back from the server immediately before
    // EVERY capture-capable press, not only once on the Practice page. Built in row 8 once the choice is settled; a press
    // reached without it stops instead of pressing.
    let consentGate: CaptureConsentGate | null = null;
    const captureGate = (): CaptureConsentGate => {
        if (!consentGate) throw new Error('HOLD practice consent: not_settled');
        return consentGate;
    };
    // #1916 review hold (Sam): the readback runs inside the Start helpers, immediately before the actual click. `spentMs` is
    // its own time, excluded from the press → live timing so that evidence measures what it did before.
    const atClick = (): StartActivationOptions & { spentMs(): number } => {
        let spent = 0;
        return {
            beforeClick: async () => { const t = Date.now(); try { await captureGate().confirm(); } finally { spent += Date.now() - t; } },
            spentMs: () => spent,
        };
    };
    const readSavedForConsent = async (id: string): Promise<SavedSessionRead | null> => {
        const { data, error } = await admin!.from('sessions').select('id,user_id,status,duration,transcript,transcript_state').eq('id', id).eq('user_id', owner.uid).maybeSingle();
        return error ? null : (data as SavedSessionRead | null);
    };
    const measuredTakeRows = async (name: string, monitor: ArmedTakeMonitor, liveSeconds: number, pressedAt: number | null, savedId: string | null) => {
        const snap = await readTakeMonitor(page, monitor.token);
        await disposeTakeMonitor(page, monitor.token);
        return takeEvidenceRows({ sink: receipt, name, snap, liveSeconds, pressedAt, savedId, readRow: readSavedForConsent,
            readback: (row, sessionId, liveSecondsAtStop) => consentReadbackVerdict({ build: consent.build, choice: consent.choice, row, ownerId: owner.uid,
                sessionId, minDurationSeconds: liveSecondsAtStop }) });
    };
    let focusInventoryFrom = 0;
    let rowsGenerationsAt = 0;
    // #1593 case 3: the take-bound marker observer, disposed (bounded, idempotent) by the one finalization.
    let markerToken: string | null = null;
    // #12: what the page showed for the reworded point; judged at the end, beside the first take's own decision event.
    let paraphraseSeen: Omit<ParaphraseObservation, 'receipt'> | null = null;
    const finish = finalizer.once(async () => {
        // Sam, #1662 RETURN: every step is bounded and isolated, so the account cleanup and the receipt always run.
        const steps = new FinalizationSteps();
        await steps.step('coaching capture disposed', () => coachingCapture?.dispose());
        // #9 (nightly audit Dec 23): the speech-model fetch tap stops inside the one finalization, so the body's finally stays
        // exactly `await finish();` (rwtWatchdog1593: every journey finalizes through ONE JourneyFinalizer).
        // #1258 R8/R9: wait (bounded) until the events the "sent" rows need are observed, before counting them.
        const observed = await steps.step('telemetry observed', () => tap.awaitObserved(page, { coverage_evaluation: 1, [FOCUS_DECIDED_CONTRACT.event]: 1 }));
        receipt.meta.finalTelemetryObserved = observed?.observed ?? false;
        // Codex P2 r4316425029: an event-specific wait returns at once when its events were decoded after the FIRST take,
        // so a lifecycle failure from the LAST take may still be queued — settle every attached page's own flush first.
        await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
        await steps.step('watchdog', () => watch.record(receipt));
        await steps.step('marker observer dispose', () => disposeMarkerObserver(page, markerToken));
        // #1593 (Sam 1792317800 §6): the WHOLE-SCENARIO coaching request count, from the same request-boundary tap after a
        // bounded settle of every sent exchange, so the campaign's budget admission reads an actual count. An unanswered or
        // unreadable exchange stays HOLD (never a zero or the planned maximum).
        await steps.step('coaching settle', () => generations.settle(), FINALIZE_SETTLE_MS);
        await steps.step('coaching budget', () => coachingRequestBudgetRow(receipt, generations, { maximum: coachingMaximum,
            ...(fixtureKey === 'focus_points_tts' ? { claudeFallbackCap: J3A_CLAUDE_FALLBACK_CAP } : {}) }));
        let userJourneys: string[] = [];
        await steps.step('telemetry rows', () => {
            ({ userJourneys } = telemetryClassRows(receipt, tap, claimed));
            const coverageSeen = tap.sent('coverage_evaluation').length > 0;
            const coverageReceivedBy = ['session_after_focus_points'] as const;
            receipt.row('coverage_evaluation sent', sentVerdict(coverageSeen, tap, rowsStoppedAt),
                sentDetail('the coverage evaluation left the page (sent, not yet received)', coverageSeen, tap, rowsStoppedAt, coverageReceivedBy),
                { sent: tap.sent('coverage_evaluation').length, blindBeacons: tap.blindBeacons, ...readbackSettlement(coverageReceivedBy, tap, rowsStoppedAt) });
            // #14: ONE focus_points_decided for the first take — its attempt, every point in order, the
            // deciding engine and the fallback reason, each result equal to the saved verdict. Kept beside 'coverage_evaluation sent':
            // that row's blind HOLD settles from the session_after_focus_points readback stage; no stage reads this event's values,
            // so a hidden body between Stop and the next take's Start HOLDs this row and nothing settles it.
            const decidedWindowEnd = repeatWindow ? (tap.events[repeatWindow[0]]?.at ?? Date.now()) : Date.now();
            const decidedInput: FocusDecidedInput = {
                events: tap.events,
                take: takeStartedAfter(tap.events, firstTakeFrom, repeatWindow?.[0] ?? tap.events.length),
                expectedPoints: points.length,
                savedVerdicts: firstSavedVerdicts,
                // Every J3 first take speaks its fixture, so the live legs never exercise the zero-word branch (unit-covered).
                words: fixture.entry.speechSeconds > 0 ? 'spoken' : 'none',
                blindInWindow: tap.blindAt.filter((t) => t >= rowsStoppedAt && t <= decidedWindowEnd).length,
            };
            const decided = focusDecidedEventVerdict(decidedInput);
            // #14 residual: a silent take (or a keyword take with every point missing) is a known telemetry limitation, said as such.
            receipt.row(FOCUS_DECIDED_ROW, decided.status, focusDecidedDetail(decided), { reason: decided.reason, ...focusDecidedEvidence(decidedInput) });
            if (paraphraseSeen) {
                const seen = { ...paraphraseSeen, receipt: focusDecidedPointReceipt(decidedInput, PARAPHRASED_POINT.index) };
                const said = paraphraseVerdict(seen);
                receipt.row('a point in other words is marked by meaning before Stop', said.verdict, said.detail, { reason: said.reason, point: PARAPHRASED_POINT.index + 1,
                    live: seen.liveStatus ?? 'none', timing: seen.timing ?? 'none', engine: seen.finalEngine ?? 'none', event: seen.receipt.reason });
            }
            // The Focus review's coaching receipts (the readback's Focus stage now requires the coaching card's rendered
            // receipt, not only the rail's) and the PM's inventory events. SENT here; RECEIVED = the PostHog readback.
            const focusTelemetry = {
                reviewRequested: tap.sent('practice_loop_review_requested').length,
                reviewRendered: tap.sent('practice_loop_review_rendered').length,
                productsMenuOpened: tap.sent('products_menu_opened').length,
                savedReviewRevisited: tap.sent('saved_review_revisited').length,
            };
            const focusCoachingSeen = focusTelemetry.reviewRendered > 0;
            // #1258 (PM 6171519534 §5): under a PROVED external outage the failure path must have left the page instead.
            const focusExternal = receipt.rows.some((r) => r.step === 'Focus coaching rendered' && r.verdict === 'EXTERNAL');
            // PM 6173420642 §2: bound to THIS take's request id — never whole-run counts a later take could satisfy.
            const focusBoundFailure = failureTelemetryBinding(tap.events,
                persistedId ? takeExchangeEvidence(generations.forSession(persistedId)).diagnosticRequestId : null);
            // Counted up to the Practice-again pass: that pass records its own take, which generates its own review.
            const generationsForFirstTake = generationsForTake ?? focusTelemetry.reviewRequested;
            const generationVerdict = exactCountVerdict(generationsForFirstTake, 1, tap, rowsStoppedAt, generationsForTake === null ? Date.now() : rowsGenerationsAt);
            const focusCoachingTelemetry = coachingTelemetryVerdict(
                { verdict: focusExternal ? 'EXTERNAL' : 'PASS', detail: '', external: focusExternal ? 'provider_5xx' : null },
                focusBoundFailure,
                sentVerdict(focusCoachingSeen, tap, rowsStoppedAt),
                sentDetail('the coaching review rendered receipt (practice_loop_review_rendered) left the page (sent; no readback stage requires this event)', focusCoachingSeen, tap, rowsStoppedAt),
                // Codex P1 r4277621594: the FIRST take's request proof, from the same first-take window as the generation row.
                generationVerdict);
            receipt.row('Focus coaching telemetry sent', focusCoachingTelemetry.verdict, focusCoachingTelemetry.detail,
                { ...focusTelemetry, boundFailureOutcome: focusBoundFailure, blindBeacons: tap.blindBeacons,
                    firstTakeRequestCount: generationsForFirstTake, firstTakeRequestProof: generationVerdict });
            receipt.row('revisit is not a generation', generationVerdict,
                generationVerdict === 'PASS' ? 'one generated review for the take; the Analytics revisits added none' : generationVerdict === 'HOLD' ? 'unproven: a PostHog beacon in the Stop-to-count window carried a body the browser does not expose (a second request could be hidden); no readback stage counts generation requests, so this row stays HOLD' : 'the generation count is not exactly one for this take',
                { reviewRequested: generationsForFirstTake, blindBeacons: tap.blindBeacons });
            const focusInventorySeen = focusTelemetry.productsMenuOpened > 0 && focusTelemetry.savedReviewRevisited > 0;
            const focusInventoryReceivedBy = ['analytics_inventory'] as const;
            receipt.row('inventory events sent', sentVerdict(focusInventorySeen, tap, focusInventoryFrom),
                sentDetail('products_menu_opened and saved_review_revisited left the page (sent; received is qualified in the recording journey by the analytics_inventory stage)', focusInventorySeen, tap, focusInventoryFrom, focusInventoryReceivedBy),
                { ...focusTelemetry, blindBeacons: tap.blindBeacons, ...readbackSettlement(focusInventoryReceivedBy, tap, focusInventoryFrom) });
            // #1258 (#1563, Codex r4197420116): Focus presses Practice again too, so it proves the same correlation Open Mic does —
            // each press reached its intended route (same boot + action_seq) — and, in the full run that shares feedback, each
            // attempt resolved (same boot + submit_seq). Sent here; received is the `practice_again` / `share_feedback` readback.
            // A Blob beacon can hide these events from the tap (Codex P1 4219466523); the readback stage that runs the same
            // correlation on RECEIVED events then settles the row at finalization.
            const practiceArrival = practiceArrivalVerdict(tap.events);
            const practiceArrivalReceivedBy = ['practice_again'] as const;
            receipt.row('Practice again press → arrival (sent)', practiceArrival.verdict, practiceArrival.detail,
                { ...practiceArrival.evidence, ...readbackSettlement(practiceArrivalReceivedBy, tap, rowsStoppedAt) });
            if (fixtureKey === 'focus_points_tts') {
                const feedbackOutcome = feedbackOutcomeVerdict(tap.events);
                const feedbackOutcomeReceivedBy = ['share_feedback'] as const;
                receipt.row('feedback outcome (sent)', feedbackOutcome.verdict, feedbackOutcome.detail,
                    { ...feedbackOutcome.evidence, ...readbackSettlement(feedbackOutcomeReceivedBy, tap, rowsStoppedAt) });
            }
            // v12 preflight: first-use model download vs engine setup, from the app's own acquisition receipt.
            acquisitionTimingRow(receipt, tap, tap.journeyIds());
        });
        // Harness parity rows (catalog AHT-02 / AHT-03: no-cloud-stt, start-press-budget, owned-pages-closed), before the account is
        // deleted. Bounded steps, rows only while each step is alive, and the page close in its own step so a slow row never skips it.
        await steps.step('harness parity counts', (alive) => {
            parity.noCloudSttRow(aliveReceipt(receipt, alive));
            parity.startPressRow(aliveReceipt(receipt, alive), startPressBudget);
        });
        // J3.b: the judged coaching rows, scored in an isolated context with the served model after every timing-sensitive step.
        // A take with no answer has only its failure packet (written at capture); there is nothing to judge.
        if (coachingRubric && judged.input && !judged.input.noOutputReason) {
            const input: FocusCoachingJudgeInput = judged.input;
            // PO 2026-12-27: the response was received, so the judge's findings are kept for the quality review and decide nothing.
            const asRow = (r: JudgeRow) => passOnResponse(input.well.trim() !== '' && input.next.trim() !== '', r);
            await steps.step('coaching judge (served meaning model)', async (alive) => {
                const browser = page.context().browser();
                const origin = judged.origin;
                const rows = await focusCoachingJudgeRows({
                    rubric: coachingRubric, input,
                    score: (questions, signal) => (browser && origin ? scoreWithServedMeaningModel(browser, origin, questions, signal) : Promise.resolve({ hold: 'judge_browser_unavailable' })),
                    // PO 2026-11-29: the exact judged input and output, to the restricted 1-day review artifact (synthetic fixture only).
                    onJudged: (judgedRun) => {
                        writeCoachingReview(process.env.RWT_COACHING_REVIEW_DIR, coachingReviewRecord({
                            suite, release: expectedReleaseSha() || 'unknown', fixture: fixtureKey, rubric: coachingRubric, input, ...judgedRun,
                        }), (file, text) => writeFileSync(file, text, { mode: 0o600 }), undefined, receipt.meta);
                    },
                });
                for (const r of rows.map(asRow)) aliveReceipt(receipt, alive).row(r.step, r.verdict, r.detail, r.evidence);
            }, JUDGE_STEP_MS);
            if (!receipt.rows.some((r) => r.step === FOCUS_COACHING_HELPS_ROW)) {
                for (const r of judgeFocusCoaching({ rubric: coachingRubric, input, questions: { hold: 'judge_step_timeout' }, scores: null }).map(asRow)) {
                    receipt.row(r.step, r.verdict, r.detail, r.evidence);
                }
            }
        }
        // probe-save-isolation (catalog AHT-02 / AHT-03), against #1812's helper with Focus's OWN design: two no-save probes, so
        // the helper's all-saved default is never used, and the captured ids are the saved takes in press order.
        await steps.step('probe saves isolated', async (alive) => {
            const designed = focusDesignedSaves(fixtureKey);
            const captured = focusCapturedTakes(fixtureKey, { first: persistedId, repeat: repeatSessionId, switchOpenMic: switchOpenMicId, switchFocus: switchFocusTakeId, edited: editedTakeId });
            if (admin && owner.uid) await probeSaveIsolationRow(aliveReceipt(receipt, alive), admin as never, owner.uid, captured, parity.takeBindings(), parity.leaseIds, designed.length, designed);
            else aliveReceipt(receipt, alive).row('probe saves isolated', 'HOLD', 'no server read is available in this run');
        });
        await steps.step('owned pages closed', (alive) => parity.ownedPagesClosedRow(aliveReceipt(receipt, alive)), PARITY_CLOSE_STEP_MS);
        // #1811: every owned page is closed, so no feedback write can still come from a page: close the fence (acknowledged).
        const fence = feedbackFence;
        if (fence) await steps.step('feedback fence close', async (alive) => { await fence.close(aliveReceipt(receipt, alive)); }, FEEDBACK_FENCE_STEP_MS);
        // Sam, #1662 RETURN on f527a033 (item 1): ONE owned deletion. The full run's retention proof and the partial run's own
        // cleanup verdict (#1532 Codex P1 r4126745141) both delete through it; the deletion's own settlement then decides —
        // a stalled readback never deletes again, and a body that ended early still has its account deleted, here only.
        if (owner.uid || owner.email) {
            const cleanup = new OwnedCleanup(() => cleanupRunOwnedAccount({ admin: admin as never, capturedUid: owner.uid, createdEmail: owner.email, runOwnedPrefix: RWT_ACCOUNT_PREFIX,
                stoppedTakes: { writersClosedAt: () => parity.ownedPagesClosedAt, unsettledSaves: () => parity.unsettledSaves } }));
            const report = feedbackReportId;
            const proof = fixtureKey === 'focus_points_tts' && report
                ? (alive: () => boolean) => feedbackRetentionAfterDeletionRow(aliveReceipt(receipt, alive), admin as never, report, () => cleanup.run())
                : fixtureKey === 'focus_points_partial_tts'
                    ? (alive: () => boolean) => recordRunOwnedCleanup((step, verdict, detail, evidence) => { if (alive()) receipt.row(step, verdict, detail, evidence); }, () => cleanup.run())
                    : undefined;
            if (await finalizeOwnedCleanup(steps, receipt, cleanup, proof) === 'deleted') { owner.uid = ''; owner.email = ''; }
        }
        // #1811: AFTER the retention proof, delete exactly the fence-recorded reports and verify zero independently.
        if (fence) await steps.step('feedback fence cleanup', async (alive) => { await fence.cleanRow(aliveReceipt(receipt, alive)); }, FEEDBACK_FENCE_STEP_MS);
        // Last, so it covers every row above, including cleanup.
        await steps.step('receipt content check', () => {
            // Point text and topic are the person's content: they must never reach the receipt.
            const leaks = receiptContentLeaks(receipt, [owner.email, SERVICE_ROLE, topic, ...points].filter(Boolean));
            receipt.row('receipt content-free', leaks.length === 0 ? 'PASS' : 'FAIL', leaks.length === 0 ? 'no point text, topic or credential in the receipt' : 'the receipt carried a forbidden value');
        });
        steps.report(receipt);
        // J3.b evidence only (Sam, Dec 20): what this run observed for the interrupted take's coaching request. No verdict.
        if (repeatWindow) {
            const seen = interruptedCoachingRequestOrigin(tap.events, repeatWindow, tap.undecodable === 0 && tap.blindBeacons === 0,
                repeatSentFrom === null ? null : generations.sentLog.slice(repeatSentFrom),
                repeatSessionId === null ? null : generations.exchanges
                    .filter((x) => x.sent.sessionId === repeatSessionId && typeof x.status === 'number' && x.status >= 200 && x.status < 300)
                    .map((x) => x.sent.requestId));
            receipt.meta.interruptedCoachingRequestOrigin = seen.origin;
            receipt.meta.interruptedCoachingProducerOrder = seen.producerOrder;
            receipt.meta.interruptedCoachingHttp = seen.http;
            receipt.meta.interruptedCoachingOwn = seen.counts.own;
            receipt.meta.interruptedCoachingOther = seen.counts.other;
            receipt.meta.interruptedCoachingBlank = seen.counts.blank;
            receipt.meta.interruptedCoachingOutOfScope = seen.counts.outOfScope;
            receipt.meta.interruptedCoachingOwnObservedAfterSave = seen.ownObservedAfterSave;
            receipt.meta.interruptedCoachingRequestCorrelation = seen.requestCorrelation;
            receipt.meta.interruptedCoachingOwnOriginJourney = seen.ownOriginJourney;
        }
        receipt.write(testInfo,
            bindReadbackJourneys(tap.events, {
                recording: ['session_during', 'session_after_focus_points', 'analytics_inventory'],
                // #1593 (Sam 15:51, same contract as Open Mic): the Focus repeat take is interrupted by the next take on purpose.
                repeatRecording: ['session_during', 'session_interrupted_repeat'],
                takes: {
                    first: takeStartedAfter(tap.events, firstTakeFrom, repeatWindow?.[0] ?? tap.events.length),
                    repeat: repeatWindow ? takeStartedAfter(tap.events, repeatWindow[0], repeatWindow[1]) : null,
                },
                feedback: fixtureKey === 'focus_points_tts',
                // #1258 (#1563, Codex r4197420116): the received press→arrival is required of Focus as of Open Mic.
                practiceAgain: true,
                actionBindings: tap.actionBindings,
                actionCaptures: tap.actionCaptures,
                expectedReleaseSha: expectedReleaseSha(), expectedRunId: process.env.GITHUB_RUN_ID,
                expectedRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
            }),
            tap.trafficTypes(), userJourneys);
    });
    try {
        await test.step('account — sign up, canary claim (if authorized), sign back in', async () => {
            await page.goto('/auth/signup');
            await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
            await requireApprovedSurface(page, receipt);
            // #9: listening before either model can load, or a later "nothing was downloaded" would prove nothing.
            modelReuse = await trackModelReuse(page, shippedModelSite(new URL(page.url()).origin));
            owner.email = newDisposableEmail('focus-points');
            receipt.forbid(owner.email);
            const account = await signUpDisposableAccount(page, owner.email);
            owner.uid = account.uid;
            const identity = await runOwnedIdentityFailures(admin as never, owner.uid, owner.email);
            if (identity.length > 0) throw new Error(`FAIL first-visit identity: ${identity.join('; ')}`);
            claimed = await markRunOwnedAccountCanary(admin as never, owner.uid, owner.email, { syntheticFixture: fixture.entry.kind === 'synthetic',
                ...(fixtureKey === 'focus_points_partial_tts' ? { claudeJourney: 'J3.b' as const } : {}) });
            receipt.meta.canaryClaim = claimed;
            const { signinMs } = await account.signOutAndSignIn();
            await canaryClaimRow(page, receipt, claimed);
            // AHT-02/03 owner-bound (review fix 9): signOutAndSignIn polls until the real form signs back in as THIS uid, so a
            // return here is a signed-in run-owned session; the row records it as AHT-01 does.
            const signIn = focusSignInRow({ signedIn: true, sameUid: true, signinMs });
            receipt.row(FOCUS_SIGN_IN_ROW, signIn.verdict, signIn.detail, signIn.evidence);
        });

        // ── Row 8 — Products → Focus Points ─────────────────────────────────────────────────────────────
        await test.step('row 8 — Products → Focus Points opens the setup', async () => {
            await page.goto('/practice');
            await expect(page.getByTestId('practice-root')).toBeVisible({ timeout: 60_000 });
            // From here Focus Points and its session are client-side moves, so the in-page recorder sees both downloads.
            downloadBars = await startBarRecorder(page, modelReuse, { mode: 'focus' });
            // #1835: a fresh owner is asked on this first Practice visit. Settled before any take; an unknown build stops here.
            const migrationFiles = (() => { try { return readdirSync(resolvePath(process.cwd(), 'backend/supabase/migrations')); } catch { return null; } })();
            // J3 consent gate (Sam, Nov 20): the required row is written exactly once, by the gate, at the FIRST capture-capable
            // press after a fresh readback. A stop here (unsettled prompt) or at any later press records it with its reason.
            const record = j3ConsentRowRecorder(receipt, () => consent);
            try {
                consent = await settlePracticeConsent({ page, client: admin as unknown as ChoiceClient, ownerId: owner.uid, migrationFiles, mode: consent.mode });
            } catch (error) {
                const reason = /^HOLD practice consent: ([a-z0-9_]+)/.exec(error instanceof Error ? error.message : '')?.[1] ?? 'not_settled';
                record('HOLD', `the Practice prompt was not settled for this run's account before capture (${reason})`, { reason, mode: consent.mode ?? 'none' });
                throw error;
            }
            // The gate's expected choice is the run's own mode. On a verified pre-#1835 build (no mode needed to settle) it
            // FAILS legacy_build at the first press, before anything is pressed.
            consentGate = captureConsentGate({ consent, client: admin as unknown as ChoiceClient, ownerId: owner.uid,
                mode: consent.mode ?? J3_ACCEPTANCE_CONSENT_MODE, record });
            const switched = await performCandidateSwitch(page, run, JOURNEY);
            receipt.meta.switchOutcome = switched;
            if (run.mode === 'switch' && switched !== 'ok') throw new Error(`HOLD candidate switch: ${switched}`);
            const { trigger, isDesktop } = await resolveProductsTrigger(page);
            await trigger.click();
            if (isDesktop) {
                await page.getByTestId('nav-products-focus-points').click();
            } else {
                await page.getByTestId('nav-mobile-products-focus-points').or(page.getByTestId('nav-mobile-focus-points-link')).first().click();
            }
            const opened = await page.getByTestId('objective-setup-dialog').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
            const mic = (await micAcquisitions(page)).length;
            receipt.row('Products → Focus Points', opened ? 'PASS' : 'FAIL', opened ? 'the setup opened' : 'the setup did not open');
            receipt.row('no mic on navigation', mic === 0 ? 'PASS' : 'FAIL', mic === 0 ? 'navigation opened no microphone' : 'the microphone opened on navigation', { acquisitions: mic });
            if (!opened) throw new Error('row 8 FAIL: Focus Points setup did not open');
        });

        // ── Row 9 — the brief ───────────────────────────────────────────────────────────────────────────
        await test.step('row 9 — topic, four points, pace 1:00, Head to session', async () => {
            await page.getByTestId('objective-goal-select').selectOption('other');
            await page.getByTestId('objective-goal-input').fill(topic);
            for (let i = 0; i < points.length; i += 1) {
                if ((await page.getByTestId(`objective-point-label-${i}`).count()) === 0) await page.getByTestId('objective-add-point').click();
                await page.getByTestId(`objective-point-label-${i}`).fill(points[i]);
            }
            // #1258 R5: the guide is minutes per point ("1 min"), compared as seconds; a missing guide is read, not awaited.
            const paceValue = page.getByTestId('objective-pace-value');
            const paceShown = (await paceValue.count()) > 0;
            const pace = paceShown ? parsePaceGuideSeconds(await paceValue.innerText({ timeout: 5_000 }).catch(() => null)) : null;
            receipt.row('pace guide', pace === PACE_GUIDE_DEFAULT_SECONDS ? 'PASS' : 'FAIL',
                pace === PACE_GUIDE_DEFAULT_SECONDS ? 'the default guide is 1 min per point'
                    : paceShown ? 'the guide is not 1 min per point' : 'no pace guide was shown',
                { paceSeconds: pace, paceShown });
            await page.getByTestId('objective-setup-submit').click();
            const arrived = await page.waitForURL(/\/session/, { timeout: 45_000 }).then(() => true).catch(() => false);
            const mic = (await micAcquisitions(page)).length;
            receipt.row('Head to session', arrived && mic === 0 ? 'PASS' : 'FAIL',
                arrived ? (mic === 0 ? 'the session opened with the microphone still off' : 'the microphone opened on Head to session') : 'the session did not open',
                { acquisitions: mic });
            if (!arrived) throw new Error('row 9 FAIL: Head to session did not navigate');
            // The brief this setup created (newest for this run-owned account), independent of what the take later saves.
            const { data: brief, error: briefErr } = await admin!.from('objective_brief').select('id').eq('user_id', owner.uid)
                .order('created_at', { ascending: false }).limit(1).maybeSingle();
            if (briefErr) throw new Error(`objective_brief read failed (fail closed): ${briefErr.code ?? 'unknown'}`);
            expectedBriefId = (brief?.id as string | undefined) ?? null;
        });

        await entitlementRow(receipt, entitlement, 120);

        // ── Row 10 — live markers ───────────────────────────────────────────────────────────────────────
        let startedAt = 0;
        // #12: the reworded point, as the sealed live window left it.
        let paraphraseLive: { sealed: boolean; status: string | null } = { sealed: false, status: null };
        let paraphraseTiming: string | null = null;
        let stoppedAt = 0;
        let firstTakeMonitor: ArmedTakeMonitor | null = null;
        /** Node time just before the journey's own Start press; null when the model setup started the take itself. */
        let firstPressedAt: number | null = null;
        const firstChange: Array<{ status: RailStatus; atSec: number; atMs: number } | null> = points.map(() => null);
        // AHT-02/03 `next point marked` (owner decision, Akin 2026-11-11): the live window as [ms, marked point, statuses] samples.
        const markerWindow = new MarkerTimeline();
        firstTakeFrom = tap.events.length;
        await test.step('row 10 — markers change while each point is spoken', async () => {
            await expect(page.getByTestId('focus-points-rail')).toBeVisible({ timeout: 45_000 });
            const before = await readRail(page, points.length);
            const neutral = before.statuses.every((s) => s === 'pending');
            receipt.row('rail before speaking', neutral ? 'PASS' : 'FAIL', neutral ? 'every point starts pending' : 'a point was marked before any speech',
                { rows: before.statuses.length });
            await railStateRows(page, receipt, points.length, 'before');
            // #10: before anything that may press Start.
            const meaningSetup = await settleMeaningSetup(page);
            const meaningReadAt = Date.now();
            // "Ready, then failed" (Elon, Dec 24): from this read on, the page latches any failure or keyword fallback shown after the
            // ready; the row is decided at the end of the live window, after the take's own matching ran (rwtFocusMeaning.ts).
            const meaningHoldArmed = await armMeaningHold(page);
            // #1593 case 3: arm BEFORE preparePrivateModelIfPrompted, which can itself start the take.
            const armed = await armMarkerObserver(page, points.length, true);
            markerToken = armed.token;

            const acquisitionStarted = Date.now();
            // #1882: armed before anything that may press Start (preparePrivateModelIfPrompted can start the take itself).
            firstTakeMonitor = await armTakeMonitor(page, suite);
            await selectBenchmarkMode(page, 'private');
            // J3 consent gate (#1916 hold): the cold model helper can itself start the take, so it reads consent back
            // immediately before its one cold click; if it did not click (warm cache), the ordinary Start reads it back
            // immediately before its click. PASS is recorded once capture began, only after a confirm at that click.
            const setup = await stopOnPrivateModelStartFailure(receipt, 'first take model acquisition', () => preparePrivateModelIfPrompted(page, 900_000, atClick()));
            if (setup.recordingAlreadyStarted) {
                captureGate().recordPass();
            } else {
                await waitForPrivateEngineReady(page, 600_000);
                const firstClick = atClick();
                firstPressedAt = Date.now();
                try { await startBenchmarkRecording(page, suite, undefined, firstClick); } finally { firstPressedAt += firstClick.spentMs(); }
                captureGate().recordPass();
            }
            const meaningStartedAt = Date.now();
            if (downloadBars) {
                const bars = await downloadBars.finish();
                downloadBars = null;
                receipt.row(DOWNLOAD_BAR_ROW, bars.verdict, bars.detail, bars.rowEvidence);
            }
            if (firstCueOnce) startedAt = Date.now(); // Preserve the original Start-to-Stop metrics boundary.
            const playback = cueAligned || firstCueOnce ? await playAfterCue() : null;
            if (!firstCueOnce) startedAt = Date.now();
            modelIdentityRow(receipt, run, await readSttIdentity(page), startedAt - acquisitionStarted, await readCpuRuntime(page));

            const markerStartedAt = firstCueOnce ? playback!.lo : startedAt;
            // Watched until Stop is due: a correct green at any moment before Stop counts (PO 2026-12-25).
            const until = (firstCueOnce ? playback!.hi : startedAt) + sourceTakeMs;
            while (Date.now() < until) {
                // One atomic read per sample: the statuses and the "Still to cover" marker come from the same evaluation.
                const now = await sampleFocusRail(page, points.length);
                const atMs = Date.now();
                markerWindow.record(atMs - markerStartedAt, now);
                (now?.statuses ?? []).forEach((status, i) => {
                    if (!firstChange[i] && status !== 'pending' && status !== 'unverified' && status !== 'none' && status !== ABSENT_ROW) {
                        firstChange[i] = { status: status as RailStatus, atSec: Math.round((atMs - markerStartedAt) / 1000), atMs };
                    }
                });
                await page.waitForTimeout(500);
            }
            // Closed before any verdict or Stop: the marker row judges only what the rail showed while the fixture was speaking.
            const nextMarker = nextPointMarkedVerdict(markerWindow.freeze());
            // #1593 case 3: drain and freeze the live window before any verdict or Stop; later callbacks cannot change it.
            const sealed: MarkerObserverSnapshot | null = armed.ok ? await freezeMarkerObserver(page, armed.token) : null;
            // #10 decided here: ready before the start, and still ready (no failure, no keyword fallback) through the live window.
            const meaningHold = meaningHoldArmed ? await readMeaningHold(page) : null;
            const meaningReady = meaningReadyVerdict({ state: meaningSetup, readAtMs: meaningReadAt, startedAtMs: meaningStartedAt, hold: meaningHold });
            receipt.row('meaning check ready before the recording starts', meaningReady.verdict, meaningReady.detail,
                { reason: meaningReady.reason, readyHeld: meaningHold ? !meaningHold.failedAfterReady && !meaningHold.keywordAfterReady && !meaningHold.failedNow : 'unread' });
            if (sealed) paraphraseLive = { sealed: true, status: sealed.observations.filter((o) => o.point === PARAPHRASED_POINT.index).slice(-1)[0]?.status ?? null };
            // J3.b overlap marker pass counters for this take (numbers only), so a Stop fallback is recorded, never silent.
            const focusDetect = await page.evaluate(() => (window as unknown as { __PRIVATE_FOCUS_DETECT__?: FocusDetectCounters }).__PRIVATE_FOCUS_DETECT__ ?? null)
                .catch(() => null) as FocusDetectCounters | null;
            const markTimes = await page.evaluate(() => (window as unknown as { __FOCUS_MARK_TIMING__?: unknown }).__FOCUS_MARK_TIMING__ ?? null).catch(() => null);
            const focusDetectEvidence = { markerPass: focusDetect ? `${focusDetect.runs} run, ${focusDetect.skipped} skipped, ${focusDetect.overruns ?? 0} overrun` : 'not reported' };
            // #1532 r4127572206, PO 2026-12-25: every point expected FULLY covered must turn green live (per point, not by count).
            const expectedLive = expectedFinal.filter(expectsLiveChange).length;
            const liveChanged = firstChange.filter(Boolean).length;
            const notLive = liveChangeFailures(expectedFinal, firstChange);
            receipt.row('live marker changes', notLive.length === 0 ? 'PASS' : 'FAIL',
                notLive.length === 0 ? 'every spoken point expected to be detected changed in the live pre-Stop window; order is judged by the sealed timing row' : 'a point expected to be detected did not change during speech (Stop-time-only detection fails this row)',
                { changedDuringSpeech: liveChanged, expected: expectedLive, notLive: notLive.map((i) => i + 1).join(','), firstChangeSec: firstChange.map((c) => (c ? `${c.status}@${c.atSec}` : 'none')).join(','),
                    ...focusDetectEvidence, markerFallback: markerFallbackNote(focusDetect, notLive.length === 0) });
            // Owner decision (Akin, 2026-11-11): the marker must always be on the FIRST pending point; it is NOT required to move
            // (movement is judged by `live marker changes` and `marker timing vs audio`). Mirrors the harness `markerVerdict`
            // (tools/cloud-test/harness/draft-adapters/focus-oracle.cjs); a window with no usable sample is HOLD, never PASS.
            receipt.row('next point marked', nextMarker.verdict, nextMarker.detail, nextMarker.evidence);
            // Time-anchored oracle (#1593 case 3): each point's first non-pending PAGE-SIDE OBSERVATION from the take-bound
            // observer, measured from the take's one fresh granted getUserMedia INVOCATION. Nothing is backdated; any binding
            // gap is a HOLD, never a PASS. The polled first-seen times are kept beside it to separate observer from product.
            const windows = fixture.entry.pointAudioWindows;
            // Only the acquisition copy sealed in the same token-validated evaluation as the window; no separate later reads.
            const binding = sealed ? bindTakeAcquisition(sealed.acquisitionLog, sealed.acquisitionMarks, sealed.acquisitionsAtArm) : null;
            const polledFirstSec = firstChange.map((c) => (c ? `${c.status}@${c.atSec}` : 'none')).join(',');
            if (!windows) {
                receipt.row('marker timing vs audio', 'HOLD', 'this fixture has no point audio windows');
            } else if (!armed.ok || !sealed) {
                receipt.row('marker timing vs audio', 'HOLD', 'the take-bound marker observer was not armed or its sealed window could not be read',
                    { observerArmed: armed.ok, observerReason: armed.reason ?? 'none', polledFirstSec });
            } else if (!sealed.initialAllPending) {
                receipt.row('marker timing vs audio', 'HOLD', 'a point was already marked when the observer armed, so the take has no clean baseline',
                    { initialStatuses: sealed.initialStatuses.map(String).join(','), polledFirstSec });
            } else if (!binding || !binding.ok || (playback && playback.cueAtMs < binding.invokedAtMs)) {
                receipt.row('marker timing vs audio', 'HOLD', 'the take could not be bound to exactly one fresh granted microphone acquisition',
                    { acquisition: binding && !binding.ok ? binding.reason : 'missing', acquisitionsAtArm: sealed.acquisitionsAtArm, polledFirstSec });
            } else {
                // The proof interval is widened by the render-clock bound, never shifted later to rescue a late marker.
                const origin = playback?.lo ?? binding.invokedAtMs;
                const timing = { windows, observations: sealed.observations, invokedAtMs: origin, completeAtSec: pointCompleteAt(fixtureKey, windows),
                    ...(playback ? { audioStartLatestMs: playback.hi } : {}),
                    ...(cueAligned ? { replayFromSec: fixture.entry.speechSeconds + fixture.entry.trailingSilenceSeconds } : {}),
                    expectsLive: points.map((_, i) => expectsLiveChange(expectedFinal[i])), pendingSeenAtMs: sealed.pendingSeenAtMs };
                const verdicts = classifyMarkerTiming(timing);
                paraphraseTiming = verdicts[PARAPHRASED_POINT.index] ?? null;
                const status = markerTimingStatus(verdicts);
                receipt.row('marker timing vs audio', status,
                    status === 'PASS' ? 'each fully made point turned green while recording, after its last needed detail was spoken; one that took more than 10 s is recorded as late, and one after the recording started again as after-replay'
                        : status === 'HOLD' ? 'a marker interval does not establish its timing'
                            : 'a fully made point was not green before Stop, or a marker changed before its point was fully said, though only partly made, or for an unspoken point',
                    { perPoint: verdicts.join(','), lateMarkers: lateMarkerBands(timing), reactionMs: markerReactions(timing, sealed.frozenAtMs), stepsMs: markerSteps(markTimes, windows, origin), maxAfterPointSec: LIVE_MARKER_MAX_AFTER_SECONDS, clock: playback ? 'page-side observation after cue-aligned actual render bound' : 'page-side observation after getUserMedia invocation',
                        ...(playback ? { micOpenToCueMs: Math.round(playback.cueAtMs - binding.invokedAtMs),
                            playbackWindowMs: Math.ceil(playback.hi - playback.lo) } : {}),
                        invokedAtMs: binding.invokedAtMs, armedAtMs: sealed.armedAtMs, frozenAtMs: sealed.frozenAtMs ?? 'none',
                        boundsMs: sealed.observations.map((o) => `${o.point}:${o.status}:${o.afterMs - origin}..${o.observedAtMs - origin}`).join(','),
                        observations: sealed.observations.length, railGenerations: sealed.railGenerations, rejected: sealed.rejected.length, polledFirstSec,
                        ...focusDetectEvidence, ...focusDeliverySignal(sealed, origin), ...decodeTimingSignal(sealed, origin), markerFallback: markerFallbackNote(focusDetect, status === 'PASS'),
                        pendingSeenMs: (sealed.pendingSeenAtMs ?? []).map((t) => (t === null ? 'none' : String(t - origin))).join(',') });
            }
            // Runbook v12: red "Not detected" is a FINAL, after-Stop verdict only — never during speech.
            const redDuring = await page.locator('[data-testid="focus-points-rail-list"] [data-marker="missed"]').count();
            receipt.row('no red before Stop', redDuring === 0 ? 'PASS' : 'FAIL',
                redDuring === 0 ? 'no point shows the final red verdict while speaking' : 'a point showed red "Not detected" during the take', { redDuring });
        });

        // ── Row 11 — Stop: verdicts, n/4, average ───────────────────────────────────────────────────────
        await test.step('row 11 — Stop: verdicts, count and average', async () => {
            // Marker evidence was already sealed in row 10; extra fixture speech cannot rewrite it.
            await page.waitForTimeout(Math.max(0, startedAt + sourceTakeMs - Date.now()));
            stoppedAt = Date.now();
            rowsStoppedAt = stoppedAt;
            // #1897 (Sam, f2bb1ae HOLD): the final take check and the Stop click run together in one page task, bound to the
            // take this monitor saw go live; a dropped, replaced or never-live take gets no click, and the journey stops here.
            const firstMonitor = firstTakeMonitor;
            // Nightly audit Dec 24 (M12, Sam's ruling; HOLDS-BARS §3): an in-page observer is armed BEFORE Stop, so an "Add your
            // filler words" shown for even one commit is seen; it is pressed at once and must open the own-word editor (nothing typed).
            const addFillers = await armAddFillersWatch(page as unknown as AddFillersPage);
            const firstStop = firstMonitor
                ? await stopMonitoredTake(page, firstMonitor, () => confirmBenchmarkStopped(page, suite, 180_000))
                : { pressed: false, reason: 'monitor_unreadable' as const };
            if (!firstStop.pressed) {
                if (firstMonitor) await measuredTakeRows('Focus first take', firstMonitor, fixture.entry.speechSeconds, firstPressedAt, null);
                throw new Error(`FOCUS_JOURNEY:first_take_not_stopped_${firstStop.reason}`);
            }
            // #1882: a discarded take is named at once instead of waiting out the save-candidate bound.
            const firstOutcome = firstMonitor ? await awaitTakeOutcome(page, firstMonitor.token, 180_000) : null;
            if (firstOutcome?.kind !== 'too_short') {
                await waitForBenchmarkSaveCandidate(page, suite, 180_000);
                await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 120_000 });
                persistedId = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
            }
            if (firstCueOnce) {
                if (!persistedId || firstOutcome?.kind !== 'saved' || firstOutcome.id !== persistedId) {
                    throw new Error('FOCUS_JOURNEY:first_cue_save_unproven');
                }
                await finishFirstFixtureCue(page);
            }
            // The first take must be live for the whole spoken fixture, measured from capture live (it is held past that).
            const firstRows = firstTakeMonitor ? await measuredTakeRows('Focus first take', firstTakeMonitor, fixture.entry.speechSeconds, firstPressedAt, persistedId) : null;
            // M3 (nightly audit Dec 23, PM-accepted): "session saved" no longer counts an id; it is the "Focus first take saved row
            // is this take" binding (the monitor's own persisted id equals the id the journey read), kept under its catalog name.
            // PM + the journey author's condition: the binding row itself is a required product row on both legs (rwtAcceptance FOCUS_PRODUCT_ROWS).
            const savedIsThisTake = firstTakeSessionSavedVerdict({ persistedId, binding: firstRows ? firstRows.binding : null });
            receipt.row('session saved', savedIsThisTake.status, savedIsThisTake.status === 'PASS' ? 'the take saved, and the saved row is this take\'s own'
                : savedIsThisTake.status === 'HOLD' ? 'the first take\'s monitor was not read, so the saved row is not proved to be this take\'s'
                    : savedIsThisTake.reason === 'no_persisted_id' ? 'no persisted session id' : 'the saved row is not bound to this take',
            { reason: savedIsThisTake.reason, merged: FIRST_TAKE_SAVED_BINDING_ROW });

            // The rail's after-state settles only with all four actual rows on screen, none pending (#1882: an empty rail reads
            // null statuses, and null is not 'pending', so "nothing pending" settled at once and graded four nulls).
            await expect.poll(async () => railSettled(await readRailRowCount(page), (await readRail(page, points.length)).statuses, points.length),
                { timeout: 60_000 }).toBe(true).catch(() => undefined);
            const addFillersSeen = await addFillers.stop();
            const final = (await readRail(page, points.length)).statuses;
            firstTakeRail = final;
            if (fixtureKey === PARAPHRASED_POINT.fixture) {
                const decided = await readTakeEngine(page);
                paraphraseSeen = { sealed: paraphraseLive.sealed, liveStatus: paraphraseLive.status, timing: paraphraseTiming,
                    finalStatus: final[PARAPHRASED_POINT.index] ?? null, finalEngine: decided.engine, fallbackShown: decided.fallbackShown };
            }
            const perPoint = final.map((s, i) => meetsExpectation(expectedFinal[i] ?? '', s));
            const quotes = await Promise.all(final.map((_s, i) => page.getByTestId(`focus-point-${i}-covered-at`).locator('span').first()
                .textContent({ timeout: 1_000 }).catch(() => null)));
            const contradicted = quoteContradictions(quotes, fixture.entry.pointSentences ?? recordedPoints);
            const endedRight = perPoint.every(Boolean);
            receipt.row('final point verdicts', endedRight && contradicted.length === 0 ? 'PASS' : 'FAIL',
                !endedRight ? 'a point ended differently from the fixture'
                    : contradicted.length > 0 ? 'a point\'s quote is plainly another point\'s sentence' : 'every point ended as the fixture expects',
                { final: final.join(','), expected: expectedFinal.join(','), quotedAnotherPoint: contradicted.join(',') || 'none' });
            // Nightly audit Dec 23 (J3.b): the explanation must carry the rail's own cause sentence, not merely exist (an empty or
            // reworded element passed the old testid count).
            // R5 (PM-accepted): written only where the fixture has a true miss (J3.b). J3.a's copy always passed (no missing point)
            // and is retired: its AHT-02 catalog home is archival (journey-plan.cjs) and the acceptance lists it as absent on J3.a.
            // Every point is read, tri-state: absent = null, a failed read = undefined (HOLD), more than one element = a FAIL text.
            if (expectedFinal.includes('missing')) {
                const explanations = await Promise.all(final.map(async (_s, i) => {
                    const el = page.getByTestId(`focus-point-${i}-not-detected`);
                    const n = await el.count().catch(() => -1);
                    if (n < 0) return undefined;
                    if (n === 0) return null;
                    if (n > 1) return '(more than one explanation)';
                    const text = await el.textContent().catch(() => undefined);
                    return text === undefined ? undefined : (text ?? '').trim();
                }));
                const explained = notDetectedTrueMissVerdict({ expectedFinal, statuses: final, explanations });
                receipt.row('not-detected explained', explained.status,
                    explained.status === 'PASS' ? 'the fixture\'s missed point shows as not detected with the rail\'s cause text, and no detected point carries one'
                        : explained.status === 'HOLD' ? 'the rail or a point\'s explanation was not read'
                            : 'the missed point is not shown with the rail\'s cause text, or a detected point carries a not-detected explanation', { reason: explained.reason });
            }
            await railStateRows(page, receipt, points.length, 'after');
            // #13 (nightly audit Dec 23): the detection note names the engine it shows, and never claims meaning for a keyword
            // verdict or beside the keyword fallback label. Read after Stop on the settled rail, both legs.
            const engineRow = focusDetectionEngineVerdict(await page.evaluate(readFocusDetectionInPage).catch(() => null));
            receipt.row(FOCUS_DETECTION_ENGINE_ROW, engineRow.status, engineRow.status === 'PASS'
                ? 'the detection note\'s words match the engine it names' : engineRow.status === 'HOLD'
                    ? 'the detection note was not read after Stop' : 'the detection note claims a different engine from the one it names',
            { reason: engineRow.reason });
            const addFillersRow = focusAddFillersVerdict(addFillersSeen);
            receipt.row('Focus review shows no dead filler-word control', addFillersRow.status, addFillersRow.detail, { reason: addFillersRow.reason,
                armed: addFillersSeen.armed, maxShown: addFillersSeen.maxShown, longestShownMs: addFillersSeen.longestShownMs, pressed: addFillersSeen.pressed ?? 'not needed' });

            const covered = Number(await page.getByTestId('coverage-pace-covered').innerText().catch(() => 'NaN'));
            const total = Number((await page.getByTestId('coverage-pace-total').innerText().catch(() => '')).replace('/', ''));
            // PO 2026-12-27: the card counts fully made points and names the partly made ones apart. Together they are the points the
            // product persists as detected (covered OR partial, #1532 Codex P1 r4105978619).
            const partlyShown = page.getByTestId('coverage-pace-partly');
            const partly = await partlyShown.count() === 0 ? 0 : Number.parseInt(await partlyShown.innerText().catch(() => 'NaN'), 10);
            const detectedExpected = detectedCountExpected(expectedFinal);
            const madeExpected = expectedFinal.filter((status) => status === 'covered').length;
            receipt.row('coverage count', covered === madeExpected && covered + partly === detectedExpected && total === points.length ? 'PASS' : 'FAIL',
                `${covered}/${total} made, ${partly} partly`, { covered, partly, total, expected: madeExpected, expectedPartly: detectedExpected - madeExpected });

            // M4 main half (nightly audit Dec 23): read tri-state, so a missing average on the saved take FAILs the saved-timing row
            // and only a failed read HOLDs it. More than one element is read as shown-but-not-one-average (FAIL).
            const perPointEl = page.getByTestId('coverage-pace-perpoint');
            // Bounded wait for it first (the old innerText waited too), so a late render is not read as absent.
            await perPointEl.first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => undefined);
            const perPointCount = await perPointEl.count().catch(() => -1);
            const perPointText = perPointCount === 1 ? await perPointEl.innerText().catch(() => undefined) : perPointCount === 0 || perPointCount > 1 ? '' : undefined;
            const averageRead: 'read' | 'absent' | 'unread' = perPointText === undefined ? 'unread' : perPointCount === 0 ? 'absent' : 'read';
            const average = parseClock(perPointText ?? '');
            // A02 (PM): pace is independent of the semantic result. The engine the detection note named above decides what the card
            // owes: a number when meaning verified a fully covered point, else "Unavailable" with its real reason. Read tri-state.
            const reasonEl = page.getByTestId('coverage-pace-unavailable-reason');
            const reasonCount = await reasonEl.count().catch(() => -1);
            const unavailableReason = reasonCount === 0 ? null : reasonCount > 1 ? '(more than one reason)'
                : reasonCount === 1 ? await reasonEl.innerText().then((t: string) => t.trim()).catch(() => undefined) : undefined;
            // Any point left "Meaning unverified" makes the page withhold the whole pace, so the rail is read beside it.
            const paceRail = (await readRail(page, points.length)).statuses;
            const pace: PaceShown = { basis: paceBasisOf(engineRow, paceRail), dialText: perPointText, unavailableReason };
            const elapsedSec = (stoppedAt - startedAt) / 1000;
            // #2302: the pace per point divides by the points meaning found FULLY covered (CoveragePace.tsx:54-56), from the
            // fixture: a partly made point (J3.b point 3) is detected but not covered, so it is not in the divisor.
            const coveredExpected = fullyCoveredCountExpected(expectedFinal);
            const expectedAverage = coveredExpected > 0 ? elapsedSec / coveredExpected : null;
            // journey author (Dec 24): the pure verdict, so the old covered + partial divisor has an executing negative (rwtJ3Evidence.test.ts).
            const averageRow = averagePerPointVerdict({ shownAverageSec: average, elapsedSec, coveredExpected, guideSec: GUIDE_SECONDS, toleranceSec: AVERAGE_TOLERANCE_SECONDS, pace });
            receipt.row('average per point', averageRow.status,
                averageRow.status === 'PASS' ? (averageRow.reason === 'elapsed_over_covered' ? 'average = elapsed ÷ points fully covered'
                    : averageRow.reason === 'unavailable_meaning_unverified' ? 'meaning did not verify every point, and the pace reads Unavailable for that reason'
                        : 'meaning verified every point and none is fully covered, and the pace reads Unavailable for that reason')
                    : averageRow.status === 'HOLD' ? 'the pace card or the engine that decided the take was not read'
                        : averageRow.reason === 'echoes_guide' ? 'the average echoes the 1:00 guide'
                            : averageRow.reason === 'number_without_verified_covered' || averageRow.reason.startsWith('reason_') || averageRow.reason === 'unavailable_not_shown'
                                ? 'the pace must be Unavailable (meaning did not verify every point, or verified none fully covered), but it shows a number or the wrong reason'
                                : 'the average does not match elapsed ÷ points fully covered',
                { averageSec: average, elapsedSec: Math.round(elapsedSec), expectedAverageSec: expectedAverage === null ? null : Math.round(expectedAverage), coveredExpected,
                    paceBasis: pace.basis ?? 'unread', reason: averageRow.reason });

            const timingRow = (v: { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string }, extra: Record<string, number | null> = {}) =>
                receipt.row(J3_SAVED_TIMING_ROW, v.status, v.status === 'PASS'
                    ? (v.reason === 'saved_timing' ? 'the saved duration is this take\'s Start to Stop, the shown average is that saved duration ÷ the points saved fully covered, and each saved detection is inside the take'
                        : 'the saved duration is this take\'s Start to Stop, each saved detection is inside the take, and the pace reads Unavailable for its real reason (meaning did not verify every point, or verified none fully covered)')
                    : 'the saved timing does not prove this take\'s measured timing', { reason: v.reason, elapsedSec: Math.round(elapsedSec), shownAverageSec: average, ...extra });
            if (!persistedId) { timingRow({ status: 'HOLD', reason: 'no_saved_take' }); return; }
            const { data: session, error } = await admin!.from('objective_session').select('id,actual_duration_seconds,time_budget_seconds')
                .eq('source_session_id', persistedId).eq('user_id', owner.uid).maybeSingle();
            if (error) throw new Error(`objective session read failed (fail closed): ${error.code ?? 'unknown'}`);
            if (!session) {
                receipt.row('persisted verdicts', 'FAIL', 'no objective session was persisted for this take');
                timingRow({ status: 'FAIL', reason: 'no_objective_session' });
                return;
            }
            // #1532 Codex P2 r4120338752: compared PER POINT (by brief_point_id -> sort_order), never by counts — a swapped
            // detected / not-detected pair keeps both counts.
            const { data: evidence, error: eErr } = await admin!.from('objective_evidence').select('brief_point_id,verdict,detected_at_seconds,coverage')
                .eq('session_id', session.id).eq('user_id', owner.uid);
            if (eErr) throw new Error(`objective evidence read failed (fail closed): ${eErr.code ?? 'unknown'}`);
            const pointIds = [...new Set((evidence ?? []).map((r) => r.brief_point_id as string))];
            const { data: briefPoints, error: pErr } = pointIds.length === 0 ? { data: [], error: null }
                : await admin!.from('objective_brief_point').select('id,sort_order,brief_id').in('id', pointIds).eq('user_id', owner.uid);
            if (pErr) throw new Error(`objective brief point read failed (fail closed): ${pErr.code ?? 'unknown'}`);
            const briefIds = new Set((briefPoints ?? []).map((p) => p.brief_id as string));
            const { data: allPoints, error: aErr } = briefIds.size !== 1 ? { data: briefPoints ?? [], error: null }
                : await admin!.from('objective_brief_point').select('id,sort_order').eq('brief_id', [...briefIds][0]).eq('user_id', owner.uid);
            if (aErr) throw new Error(`objective brief points read failed (fail closed): ${aErr.code ?? 'unknown'}`);
            const mismatches = persistedVerdictMismatches(final,
                (allPoints ?? []).map((p) => ({ id: p.id as string, sort_order: p.sort_order as number })),
                (evidence ?? []).map((r) => ({ brief_point_id: r.brief_point_id as string, verdict: r.verdict as string })));
            firstSavedVerdicts = briefIds.size === 1 ? savedVerdictsByPosition((allPoints ?? []).map((p) => ({ id: p.id as string, sort_order: p.sort_order as number })),
                (evidence ?? []).map((r) => ({ brief_point_id: r.brief_point_id as string, verdict: r.verdict as string, coverage: (r.coverage as string | null) ?? null }))) : null;
            receipt.row('persisted verdicts', mismatches.length === 0 && briefIds.size === 1 ? 'PASS' : 'FAIL',
                mismatches.length === 0 && briefIds.size === 1 ? 'each point\'s saved verdict matches what the rail showed for that point'
                    : 'a saved verdict differs from the rail for its point, or the evidence does not map to one brief',
                { rows: (evidence ?? []).length, mismatchedPoints: mismatches.join(','), briefs: briefIds.size, shown: covered,
                    budgetSec: session.time_budget_seconds as number | null, durationSec: session.actual_duration_seconds as number | null });
            // J3 step 3 (#1904): the measured timing on the exact saved take, from saved state.
            const savedDuration = typeof session.actual_duration_seconds === 'number' ? session.actual_duration_seconds as number : null;
            firstObjectiveId = session.id as string;
            timingRow(focusSavedTimingVerdict({ elapsedSec, savedDurationSec: savedDuration, shownAverageSec: average, averageRead, detectedExpected, coveredExpected,
                evidence: (evidence ?? []).map((r) => ({ verdict: r.verdict as string, detected_at_seconds: (r.detected_at_seconds as number | null) ?? null,
                    coverage: (r.coverage as string | null) ?? null })), pace }),
            { savedDurationSec: savedDuration });
        });

        // #17 (#2300's markers focus-delivery-<key> with data-state/data-value, reason text in focus-delivery-signals-reason):
        // the Focus review's delivery detail shows this take's three saved measures (pace, pauses, filler rate under the #38 rule),
        // or a reason for each unavailable one; never an empty panel, an invented number or a value that differs from the saved row
        // (read here as the service role, not from the page). Right after the save a complete all-zero pause snapshot may be
        // shown as 0.0 (the take's own detector heard audio) or as not known with a reason (savedTakeMetrics.ts resolveReviewPauses).
        await test.step('row 11 — Focus delivery signals (#17)', async () => {
            // A21: #2300 renders the signals only once this take's save is confirmed, so the read is tied to that confirmation (the
            // page's save marker for this take, set in the same callback as completedSessionId). One condition wait for it (returns at
            // once when it is already set, as it is after the Stop step's saved read); then the marker itself is read. Unconfirmed → HOLD, no
            // marker judged. Confirmed → one condition wait for the panel (absent 5 s after the confirmation → each marker FAILs
            // missing). No wait on the reason node: it exists only when a signal is unavailable. A failed read is unread (HOLD).
            if (persistedId) {
                await page.waitForFunction((id) => document.documentElement.getAttribute('data-session-persisted') === 'true'
                    && document.documentElement.getAttribute('data-session-persisted-id') === id, persistedId, { timeout: 5_000 }).catch(() => undefined);
            }
            const confirmation: SaveConfirmationRead | undefined = await page.evaluate(() => ({
                persisted: document.documentElement.getAttribute('data-session-persisted'),
                id: document.documentElement.getAttribute('data-session-persisted-id'),
            })).catch(() => undefined);
            if (deliverySaveConfirmed(confirmation, persistedId)) {
                await page.getByTestId('focus-delivery-signals').first().waitFor({ state: 'attached', timeout: 5_000 }).catch(() => undefined);
            }
            const reasonEl = page.getByTestId('focus-delivery-signals-reason');
            const reasonCount = await reasonEl.count().catch(() => -1);
            const reasonText: string | null | undefined = reasonCount < 0 ? undefined
                : reasonCount === 0 ? null : await reasonEl.first().textContent().then((t) => t, () => undefined);
            const marker = async (key: DeliveryKey): Promise<MarkerRead | null | undefined> => {
                const el = page.getByTestId(`focus-delivery-${key}`);
                const n = await el.count().catch(() => -1);
                if (n < 0) return undefined;
                if (n === 0) return null;
                if (n > 1) return { state: 'duplicated', value: null, reason: null, text: null };
                const read = await Promise.all([el.getAttribute('data-state'), el.getAttribute('data-value'), el.textContent()].map((p) => p.catch(() => undefined)));
                if (read.some((x) => x === undefined)) return undefined;
                if (read[0] === 'unavailable' && reasonText === undefined) return undefined;
                return { state: read[0] ?? null, value: read[1] ?? null, reason: read[0] === 'unavailable' ? reasonText ?? null : null, text: read[2] ?? null };
            };
            const markers = Object.fromEntries(await Promise.all(DELIVERY_KEYS.map(async (k) => [k, await marker(k)] as const))) as Record<DeliveryKey, MarkerRead | null | undefined>;
            const saved = persistedId && admin ? await admin.from('sessions').select('id,wpm,duration,filler_counts,pause_metrics')
                .eq('id', persistedId).eq('user_id', owner.uid).maybeSingle() : null;
            const v = focusDeliveryAfterSaveVerdict({ confirmation, persistedId, markers,
                saved: savedDeliverySignals(!saved || saved.error || !saved.data ? null : saved.data, { allZeroPauses: 'either', pace: 'rounded' }) });
            receipt.row('Focus delivery signals shown = saved', v.status, v.status === 'PASS'
                ? 'the review shows this take\'s saved pace, pauses and filler rate, or a reason for each unavailable one'
                : v.status === 'HOLD' ? (v.reason === 'save_unconfirmed' ? 'the page did not confirm this take\'s save, so its delivery signals were not judged'
                    : 'a delivery signal, the page\'s save marker or the saved take was not read')
                    : 'a delivery signal is missing, invented, hidden, or differs from the saved take', { reason: v.reason, ...v.perKey });
        });

        // ── Row 11 (continued) — the Focus Points coaching pair after Stop ─────────────────────────────────
        // AHT-02/03 focus-presentation-contract (review fix 9): the harness group() over its ten FOCUS_ROWS, applied to this journey's
        // own rows by name (per suite, R5). Every one of them is written by row 9 to row 11 above; a missing or repeated row holds the group.
        await test.step('Focus presentation contract', async () => {
            // R5: the group is this suite's own list (J3.a nine rows, J3.b all ten), each required exactly once.
            const group = focusPresentationRow(receipt.rows, suite);
            receipt.row(FOCUS_PRESENTATION_ROW, group.verdict, group.detail, group.evidence);
        });

        await test.step('row 11 — Focus Points coaching after Stop', async () => {
            // #1897 review 4 (Sam): with coaching off (or saving off) on a #1835 build, the evidence is that NO review was
            // requested, shown or saved, with the band for this choice; the coaching-on rows below could only hold or fail.
            const offMode = reviewModeOf(consent);
            if (offMode === 'coaching_off_saved' || offMode === 'saving_off') {
                if (!persistedId) { receipt.row(FOCUS_COACHING_OFF_ROW, 'HOLD', 'no saved session'); return; }
                const shown = await readCoachingOffAfterStop(page);
                const { data: savedRow, error: savedErr } = await admin!.from('sessions').select('ai_suggestions').eq('id', persistedId).eq('user_id', owner.uid).maybeSingle();
                const savedSuggestions = savedErr || !savedRow ? 'read_failed' as const
                    : (savedRow as { ai_suggestions?: unknown }).ai_suggestions === null || (savedRow as { ai_suggestions?: unknown }).ai_suggestions === undefined ? 'none' as const : 'present' as const;
                const off = coachingOffVerdict(offMode, { ...shown, coachingRequests: coaching.requests, savedSuggestions });
                receipt.row(FOCUS_COACHING_OFF_ROW, off.verdict, off.detail, { reason: off.reason, reviewMode: offMode, bandMode: shown.bandMode,
                    reviewState: shown.reviewState, reviewPhrasesShown: shown.reviewPhrasesShown, coachingRequests: coaching.requests, savedSuggestions });
                return;
            }
            if (!persistedId) { receipt.row('Focus coaching rendered', 'HOLD', 'no saved session'); return; }
            // focusCoachingRows settles the reason after its own terminal wait (Codex r4189408865).
            // #1258 R4: the rail's final statuses, so the advice can be checked against a point that is still open.
            coaching.openPoints = { labels: points, statuses: firstTakeRail };
            const coachedTake = persistedId;
            coaching.savedByMeaning = () => reopenedByMeaning;
            coaching.savedVerdicts = async () => {
                const saved = await readFocusSet(coachedTake, points);
                reopenedByMeaning = saved && saved !== 'error' ? saved.byMeaning : null;
                return saved && saved !== 'error' ? saved.coachingVerdicts : null;
            };
            savedCoaching = await focusCoachingRows(page, receipt, admin as never, persistedId, owner.uid, coaching);
        });

        // ── Row 12 — Analytics ──────────────────────────────────────────────────────────────────────────
        await test.step('Products menu opened on the session page (inventory, recording journey)', async () => {
            focusInventoryFrom = Date.now();
            // #1532 Codex P1 r4121232419: emitted inside the recording journey (a product route; nothing navigates), where the
            // analytics_inventory stage proves it was received.
            const opened = await openProductsMenuInPlace(page);
            receipt.row('Products menu opened in the session', opened ? 'PASS' : 'FAIL',
                opened ? 'the header Products menu opened and closed on the session page' : 'the header Products menu could not be opened on the session page');
        });

        // ── #1258 (Browser PM 6093772463) — Progress → browser Back → the SAME saved session → reload (existing take) ─────
        await test.step('Focus Points: Progress, Back to the saved session, then reload', async () => {
            if (!persistedId) { receipt.row('Focus Back from Progress and reload keep the saved session', 'HOLD', 'no saved session'); return; }
            // Saved identity, read fail closed: transcript digest and the point verdicts (compared in Node; only booleans leave).
            const savedIdentity = async (): Promise<{ digest: string; verdicts: string[] }> => {
                const { data: s, error: sErr } = await admin!.from('sessions').select('transcript').eq('id', persistedId!).eq('user_id', owner.uid).single();
                if (sErr) throw new Error(`session read failed (fail closed): ${sErr.code ?? 'unknown'}`);
                const { data: os, error: osErr } = await admin!.from('objective_session').select('id').eq('source_session_id', persistedId!).eq('user_id', owner.uid).maybeSingle();
                if (osErr) throw new Error(`objective_session read failed (fail closed): ${osErr.code ?? 'unknown'}`);
                const { data: ev, error: evErr } = os
                    ? await admin!.from('objective_evidence').select('brief_point_id,verdict').eq('session_id', os.id).eq('user_id', owner.uid)
                    : { data: [] as Array<{ brief_point_id: string; verdict: string }>, error: null };
                if (evErr) throw new Error(`objective_evidence read failed (fail closed): ${evErr.code ?? 'unknown'}`);
                return { digest: sha256Hex(s?.transcript), verdicts: (ev ?? []).map((r) => `${r.brief_point_id}:${r.verdict}`).sort() };
            };
            const before = await savedIdentity();
            const requestsBefore = coaching.requests;
            // #1897 review 4 (Sam): coaching off or saving off restores to that mode's band, transcript and saved results.
            const offMode = reviewModeOf(consent);
            if (offMode === 'coaching_off_saved' || offMode === 'saving_off') {
                const back = await backFromProgressRestoresSession(page, persistedId);
                const afterBack = back.restored ? await readOffRestoredView(page, before.digest) : null;
                const reload = back.restored ? await reloadRestoredSession(page, persistedId, before.digest)
                    : { restored: false, sameSession: false, idleShown: back.idleShown, liveTracks: null, transcriptMatches: false, review: 'missing' as const };
                const afterReload = reload.sameSession ? await readOffRestoredView(page, before.digest) : null;
                const after = await savedIdentity();
                const result = offBackReloadVerdict(offMode, {
                    leftForProgress: back.left, restoredAfterBack: back.restored, liveMicTracksAfterBack: back.liveTracks,
                    restoredAfterReload: reload.restored, sameSessionAfterReload: reload.sameSession,
                    idleRecorderShown: back.idleShown || reload.idleShown, liveMicTracks: reload.liveTracks, afterBack, afterReload,
                    firstTakeRail, verdictsBefore: before.verdicts, verdictsAfter: after.verdicts,
                    coachingRequestsBefore: requestsBefore, coachingRequestsAfter: coaching.requests,
                });
                receipt.row('Focus Back from Progress and reload keep the saved session', result.verdict, result.detail, {
                    reason: result.reason, reviewMode: offMode, left: back.left, restoredAfterBack: back.restored, liveTracksAfterBack: back.liveTracks,
                    restoredAfterReload: reload.restored, sameSession: reload.sameSession, idleShown: back.idleShown || reload.idleShown, liveTracks: reload.liveTracks,
                    reviewAfterBack: afterBack?.review ?? null, reviewAfterReload: afterReload?.review ?? null,
                    transcriptAfterBack: afterBack?.transcript ?? null, transcriptAfterReload: afterReload?.transcript ?? null,
                    focusAfterBack: afterBack?.focus?.join(',') ?? null, focusAfterReload: afterReload?.focus?.join(',') ?? null,
                    verdictsUnchanged: before.verdicts.length > 0 && before.verdicts.join(',') === after.verdicts.join(','),
                    coachingRequestsBefore: requestsBefore, coachingRequestsAfter: coaching.requests,
                });
                return;
            }
            const back = await backFromProgressRestoresSession(page, persistedId, savedCoaching ?? undefined);
            const reload = back.restored ? await reloadRestoredSession(page, persistedId, before.digest, savedCoaching ?? undefined)
                : { restored: false, sameSession: false, idleShown: back.idleShown, liveTracks: null, transcriptMatches: false, review: 'missing' as const };
            const after = await savedIdentity();
            const result = focusBackReloadVerdict({
                leftForProgress: back.left, restoredAfterBack: back.restored, liveMicTracksAfterBack: back.liveTracks,
                restoredAfterReload: reload.restored, sameSessionAfterReload: reload.sameSession,
                idleRecorderShown: back.idleShown || reload.idleShown, liveMicTracks: reload.liveTracks, transcriptMatchesSaved: reload.transcriptMatches,
                reviewAfterBack: back.review, reviewAfterReload: reload.review, coachingSaved: Boolean(savedCoaching),
                verdictsBefore: before.verdicts, verdictsAfter: after.verdicts,
                coachingRequestsBefore: requestsBefore, coachingRequestsAfter: coaching.requests,
            });
            receipt.row('Focus Back from Progress and reload keep the saved session', result.verdict, result.detail, {
                left: back.left, restoredAfterBack: back.restored, liveTracksAfterBack: back.liveTracks, restoredAfterReload: reload.restored, sameSession: reload.sameSession,
                idleShown: back.idleShown || reload.idleShown, liveTracks: reload.liveTracks, transcriptMatches: reload.transcriptMatches,
                reviewAfterBack: back.review, reviewAfterReload: reload.review, verdictsUnchanged: before.verdicts.length > 0 && before.verdicts.join(',') === after.verdicts.join(','),
                coachingRequestsBefore: requestsBefore, coachingRequestsAfter: coaching.requests,
            });
        });

        await test.step('row 12 — the saved session in Analytics', async () => {
            if (!persistedId) { receipt.row('analytics', 'HOLD', 'no saved session'); return; }
            const { data: row, error } = await admin!.from('sessions').select('transcript').eq('id', persistedId).eq('user_id', owner.uid).single();
            if (error) throw new Error(`session read failed (fail closed): ${error.code ?? 'unknown'}`);
            const digest = sha256Hex(row?.transcript);
            // Through the on-screen Analytics action the person clicks after Stop, then the session's own control.
            const requestsBefore = coaching.requests;
            // #1897 review 4 (Sam): coaching off or saving off: the transcript per mode, no AI suggestions, the saved results.
            const offMode = reviewModeOf(consent);
            if (offMode === 'coaching_off_saved' || offMode === 'saving_off') {
                const seen = await analyticsOffThroughActions(page, persistedId, digest);
                for (const r of offAnalyticsRows(offMode, seen, firstTakeRail)) receipt.row(r.step, r.verdict, r.detail, { ...r.evidence, reviewMode: offMode });
                receipt.row('Analytics generates no coaching', coaching.requests === requestsBefore ? 'PASS' : 'FAIL',
                    coaching.requests === requestsBefore ? 'opening and reloading Analytics requested no new review' : 'Analytics requested coaching while coaching is off',
                    { coachingRequestsBefore: requestsBefore, coachingRequestsAfter: coaching.requests });
                return;
            }
            // #1258 (PM 6175763509 §2): under a proved EXTERNAL outage `analyticsRows` writes every coaching-dependent row as
            // not exercised; otherwise a missing saved pair is the existing HOLD.
            const focusExternalCoaching = receipt.rows.some((r) => r.step === 'Focus coaching rendered' && r.verdict === 'EXTERNAL');
            if (!savedCoaching && !focusExternalCoaching) receipt.row('analytics detail shows both AI suggestions', 'HOLD', 'no saved coaching response to look for');
            // Focus Points evidence is the take's own results when its saved rows say meaning decided every point, else the neutral line.
            analyticsRows(receipt, await analyticsThroughActions(page, persistedId, digest, savedCoaching ?? undefined,
                reopenedByMeaning === true ? /^(Detected|Partly detected|Not detected): “/m : /Meaning unverified for this take’s points\./),
                focusExternalCoaching);
            receipt.row('Analytics generates no coaching', coaching.requests === requestsBefore ? 'PASS' : 'FAIL',
                coaching.requests === requestsBefore ? 'opening and reloading Analytics requested no new review' : 'Analytics requested coaching again (regeneration / quota)',
                { coachingRequestsBefore: requestsBefore, coachingRequestsAfter: coaching.requests });
            // #1258 (Browser PM 6093772463 item 3): point-level proof from the CURRENT saved-review evidence the person sees on
            // the Analytics detail (its results, or neutral: "Meaning unverified …"), bound to the saved point identity: the setup brief, each
            // saved point's id / order / label, exactly one evidence verdict per point, and the first take's rail. Replaces the
            // stale recording-rail / count-only check. Labels and ids stay local; the receipt gets ordinals and reasons only.
            if (!savedCoaching) {
                receipt.row('analytics point detail', 'HOLD', 'no saved coaching, so the saved review shows no point evidence to read');
            } else {
                const visibleEvidence = (await page.getByTestId('review-evidence').first().innerText().catch(() => '')).split('\n');
                const { data: os, error: osErr } = await admin!.from('objective_session').select('id,brief_id').eq('source_session_id', persistedId).eq('user_id', owner.uid).maybeSingle();
                if (osErr) throw new Error(`objective_session read failed (fail closed): ${osErr.code ?? 'unknown'}`);
                const { data: bp, error: bpErr } = os
                    ? await admin!.from('objective_brief_point').select('id,brief_id,sort_order,label').eq('brief_id', os.brief_id).eq('user_id', owner.uid)
                    : { data: [] as Array<{ id: string; brief_id: string; sort_order: number; label: string }>, error: null };
                if (bpErr) throw new Error(`objective_brief_point read failed (fail closed): ${bpErr.code ?? 'unknown'}`);
                const { data: ev, error: evErr } = os
                    ? await withDecidedBy('brief_point_id,verdict', (columns) =>
                        admin!.from('objective_evidence').select(columns).eq('session_id', os.id).eq('user_id', owner.uid) as PromiseLike<SavedRowsRead>)
                    : { data: [] as SavedRowsRead['data'], error: null };
                if (evErr) throw new Error(`objective_evidence read failed (fail closed): ${evErr.code ?? 'unknown'}`);
                const identity = savedFocusIdentityVerdict(focusIdentityObservation({
                    expectedBriefId, savedBriefId: (os?.brief_id as string | undefined) ?? null, labels: points, railStatuses: firstTakeRail,
                    savedPoints: (bp ?? []).map((p) => ({ id: p.id as string, brief_id: p.brief_id as string, sort_order: p.sort_order as number, label: p.label as string })),
                    evidence: ev ?? [],
                    visibleEvidence,
                }));
                receipt.row('analytics point detail', identity.verdict,
                    identity.verdict === 'PASS'
                        ? 'one saved result per point, bound to the setup brief, the saved order and labels and the take\'s rail; the reopened review shows those results when meaning decided every point, and otherwise claims no point'
                        : 'the visible saved-review evidence, the saved points / verdicts and the take\'s rail do not agree',
                    { decidedByMeaning: meaningDecidedEveryPoint(ev ?? [], points.length), mismatchedOrdinals: identity.mismatchedOrdinals.join(','), errors: identity.errors.join('; '), expectedBriefKnown: expectedBriefId !== null });
            }
        });

        // Share Feedback belongs to the full journey only; the partial fixture stays a coverage probe. It runs AFTER Analytics,
        // in the PO's manual v12 order (PM RETURN 5870036039): the Analytics reload minted a new journey, so feedback is bound
        // and qualified there for its own stages (share_feedback), never claimed for the recording journey.
        if (fixtureKey === 'focus_points_tts') {
            await test.step('share feedback', async () => {
                // #1811: no feedback write without a confirmed-open fence for this run-owned account.
                feedbackFence = new JourneyFeedbackFence(admin as never, 'AHT-02', 1);
                if (admin) await feedbackFence.open(owner.uid, currentRunBinding());
                feedbackFence.openRow(receipt);
                if (!feedbackFence.writable) {
                    receipt.row('feedback', 'HOLD', 'no confirmed feedback fence for this run, so no feedback was written');
                    return;
                }
                feedbackReportId = await shareFeedbackRows(page, receipt, admin as never, owner.uid, tap, persistedId);
            });
            await test.step('feedback diagnostic chain', async () => {
                await generations.settle();
                await feedbackDiagnosticChainRow({
                    receipt, admin: admin as never, userId: owner.uid, reportId: feedbackReportId, currentSessionId: persistedId,
                    exchanges: generations.exchanges, observedEvents: tap.events, product: 'focus_points',
                });
            });
        }

        // ── Practice again through the rendered controls: Analytics → the same set → the review's Retry (#1533) ──
        // #1407 / #1491 6180077610 (Codex P1 r4302807716): the first take is saved EXACTLY ONCE, and the one completed row is the
        // take the page bound. Read here — after the take has settled (coaching, Analytics, Back/reload) and BEFORE the first later
        // legitimate take (this Practice again, then any product switch) — so a duplicate or retry landing after the first save is
        // counted, and no later take is.
        await test.step('first take saved exactly once (settled, before the next take)', async () => {
            const { data: completed, error: completedErr } = await admin!.from('sessions').select('id')
                .eq('user_id', owner.uid).eq('status', 'completed');
            const once = firstTakeSavedExactlyOnceVerdict({
                persistedId,
                completedIds: completedErr ? null : (completed ?? []).map((r: { id: string }) => r.id),
            });
            receipt.row('saved exactly once', once.verdict, once.detail,
                { completedSessions: completedErr ? null : (completed ?? []).length, queryError: completedErr?.code ?? null });
        });

        let repeatFailureUi: ReturnType<typeof readJ3bFailureObserver> = null;
        stopAtCheckpoint(receipt, 'Practice again — Analytics action, then the completed review\'s Retry this set');
        await test.step('Practice again — Analytics action, then the completed review\'s Retry this set', async () => {
            generationsForTake = tap.sent('practice_loop_review_requested').length;
            rowsGenerationsAt = Date.now();
            // #2055 (#2106, Sam): the journey's ONE document identity, minted exactly once here (after the last designed reload)
            // and passed to every later read, route and press. No helper mints again, so a replacement at any later point is
            // seen: by the press fences before each Start/Repeat, by every route and read, and by the stop guard below.
            journeyDoc = await journeyDocument(page);
            if (!persistedId) {
                practiceAgainRows(receipt, 'focus_points', { analyticsActionOpened: null, sameSetPending: null, reviewReached: null, afterActionEnabledMs: null, holdSeen: false, afterStartMs: null, stopped: false, liveTracksAfterStop: null, reason: 'no saved session', savedSessionId: null, actionBefore: null, actionAfter: null, saveTakePersisted: null, saveTakeNewSession: null, startFailure: null, saveTakeFailedStep: null, saveTakeStartPressed: false, saveTakeStopPressed: false, saveTakeFailure: null, enabledWhileHolding: null, stopToSaveMs: null, saveToGateClearMs: null, pressToWarmupDoneMs: null, pressToRecordingMs: null });
                await productMarkerRows(receipt, admin as never, owner.uid, 'focus_points', []);
                receipt.row(FOCUS_SAME_TARGET_ROW, 'HOLD', 'no saved first take, so there is no saved target to practise', { reason: 'no-source' });
                return;
            }
            // AHT-02/03 same-target-repeat (review fix 4), harness phase `begin`: the first take's saved target and Focus set,
            // read before the Practice-again take can change or expire them. Never thrown: a failed read is 'error' and holds.
            const sameTargetSource = await readFocusSource(persistedId);
            const sameTargetSet = await readFocusSet(persistedId);
            const repeatFrom = tap.events.length;
            repeatSentFrom = generations.sentLog.length;
            let saveTakeEnd = -1;
            // Hosted run 46964120028 (Sam's preflight): the Practice-again take plays the repeat recording, so it is bound to that
            // recording's pinned name and hash, never to the first take's.
            coachingCapture = createCoachingTakeCapture({
                page, admin: admin as never, tap: generations,
                fixture: { key: fixture.key, kind: fixture.entry.kind, sha256: fixture.entry.sha256 },
                ...(repeatFixture ? { repeat: { firstSessionId: persistedId,
                    fixture: { key: repeatFixture.key, kind: repeatFixture.entry.kind, sha256: repeatFixture.entry.sha256 } } } : {}),
                suiteId: suite, product: 'focus_points', userId: owner.uid,
            });
            // Read the actual rendered A review BEFORE B can expire its saved inputs, in THIS page (#2055: a second tab is
            // refused), bound to A's exact card and routed in this document (a goto would mint a new instance and race its own
            // slot). practiceAgainEvidence then opens A's Analytics detail in the same document before the Repeat press.
            await coachingCapture.sample(persistedId, await readBoundReviewPairOnPage(page, persistedId, journeyDoc));
            // Passive B observation never delays the completed review's rapid Retry press or next Start.
            coachingCapture.start();
            // Harness phase `recording`: passive page reads while the Practice-again SAVE take records, stopped at its Stop. The
            // reads never press, wait on or delay anything in practiceAgainEvidence (shared helper, unchanged).
            const targetReads: TargetRead[] = [];
            let targetWatch = true;
            const targetWatcher = (async () => {
                const started = Date.now();
                while (targetWatch && Date.now() - started < 180_000 && !page.isClosed()) {
                    const read = await page.evaluate(readTargetInPage).catch(() => null);
                    if (read && targetReads.length < 400) targetReads.push(read);
                    await new Promise((resolve) => setTimeout(resolve, 250));
                }
            })();
            // Repeat B (PO 2026-12-23, item 7): the live review's own step, then what the recording it starts shows.
            let cueRead: CueRead | null = null;
            let again: Awaited<ReturnType<typeof practiceAgainEvidence>>;
            try {
                again = await practiceAgainEvidence(page, `${suite}-again`, persistedId, 'focus_points', points, () => { saveTakeEnd = tap.events.length; targetWatch = false; },
                    { saveTakeMs, openDetail: (route) => routeInJourneyDocument(page, route, journeyDoc), beforeCapture: async () => {
                        if (cueAligned) await resetFixtureAudioToStart(page);
                        if (repeatFixture) await swapFixtureAudio(page, repeatFixture.path);
                        await captureGate().confirm();
                        // Last, immediately before the click: the save take's Start and the review's Retry each press only in
                        // the journey's own document.
                        await pressFence('a Practice-again press');
                    }, beforeRepeatPress: async () => {
                        // The step appears with the on-device check, never waiting for coaching. Bounded: unsettled holds the row.
                        const until = Date.now() + 15_000;
                        let reviewStep: CueRead['reviewStep'] = 'unsettled';
                        // Before that check finishes the review also shows "no measured step", so wait for its own label too.
                        let checkedOnDevice: boolean | null = null;
                        while ((reviewStep === 'unsettled' || checkedOnDevice !== true) && Date.now() < until) {
                            checkedOnDevice = await page.evaluate(readDeviceCheckInPage, LOCAL_MEANING_LABEL).catch(() => null);
                            reviewStep = await page.evaluate(readReviewStepInPage).catch(() => 'unsettled' as const);
                            if (reviewStep === 'unsettled' || checkedOnDevice !== true) await new Promise((resolve) => setTimeout(resolve, 100));
                        }
                        cueRead = { reviewStep, checkedOnDevice, recording: null };
                    }, onRepeatRecording: async () => {
                        const target = await page.evaluate(readTargetInPage).catch(() => null);
                        const shown = await page.evaluate(readCueInPage).catch(() => null);
                        if (cueRead && target && shown) cueRead = { ...cueRead, recording: { ...shown, target } };
                    }, ...(cueAligned ? { onSaveTakeRecording: async () => {
                        // Install before the fixture plays; the observer records a terminal card without delaying the rapid Retry.
                        await page.evaluate(armJ3bFailureObserver, [...UNAVAILABLE_HEADLINES]).catch(() => undefined);
                        await playAfterCue();
                    } } : {}) });
            } finally {
                targetWatch = false;
                await targetWatcher;
            }
            // The window closes at the SAVE take's Stop, so the review's repeat Start can never stand in for it.
            repeatWindow = [repeatFrom, saveTakeEnd >= 0 ? saveTakeEnd : tap.events.length];
            practiceAgainRows(receipt, 'focus_points', again);
            repeatSessionId = again.savedSessionId;
            // #1258 / #1537: every session this journey saved (its take + the Practice-again take) is marked Focus Points.
            await productMarkerRows(receipt, admin as never, owner.uid, 'focus_points', [persistedId, again.savedSessionId]);
            // Judge: the shown target against the saved action derived from the first take's saved results, that action kept
            // after the repeat, and the repeat's Focus set.
            // R3 #2176 (Sam, #2187): the target is the take's saved action, so it applies with AI coaching off too. Only with
            // saving off is there no saved take to practise: then the repeat must show none and still save under the same set.
            const repeatMode = reviewModeOf(consent);
            if (repeatMode === 'saving_off') {
                const repeatFocus = repeatSessionId ? await readFocusSet(repeatSessionId).then((f) => f === 'error' || f === null ? f : { briefId: f.briefId, labels: f.labels }) : null;
                const offRepeat = offRepeatVerdict({ sourceId: persistedId, repeatSessionId, reads: targetReads,
                    sourceFocus: sameTargetSet === 'error' || sameTargetSet === null ? sameTargetSet : { briefId: sameTargetSet.briefId, labels: sameTargetSet.labels }, repeatFocus });
                receipt.row(FOCUS_OFF_REPEAT_ROW, offRepeat.verdict, offRepeat.detail, { reason: offRepeat.reason, reviewMode: repeatMode, reads: targetReads.length });
                return;
            }
            const sameTarget = focusSameTargetVerdict({
                ownerId: owner.uid, source: sameTargetSource, sourceFocus: sameTargetSet, reads: targetReads, cue: cueRead,
                sourceFocusAfter: await readFocusSet(persistedId), repeatSessionId, everyPointSpoken: fixtureKey === 'focus_points_tts',
                repeatFocus: repeatSessionId ? await readFocusSet(repeatSessionId) : null,
            });
            receipt.row(FOCUS_SAME_TARGET_ROW, sameTarget.verdict, sameTarget.detail, sameTarget.evidence);
            sameTargetReason = sameTarget.verdict === 'PASS' ? String(sameTarget.evidence.reason) : null;
        });

        await test.step('next Start without a hold', async () => {
            // J3.b run 45355779902: nextStartEvidence then opened /session as a NEW document (now a router move, #2106), which
            // cancelled any coaching request still in flight on this page. The repeat take's accepted request (superseded on this page, never aborted, by design) was
            // 10.6 s old and still unanswered when that navigation replaced the page, so its answer could never be observed and the
            // three repeat-coaching rows held. Let every sent coaching request reach its own bounded end first (answered, failed or
            // recorded unanswered at the Edge budget plus transport allowance). Nothing is sent or retried; the designed
            // same-page interruption above is unchanged, and the next Start's own measurement starts after this wait.
            await generations.settle();
            if (fixtureKey === 'focus_points_partial_tts' && repeatSessionId && repeatSessionId !== persistedId) {
                repeatFailureUi = await page.evaluate(readJ3bFailureObserver, repeatSessionId).catch(() => null);
            }
            // #2055 (#2106): /session by a router move in the journey's own document (a goto would be a new document and a new
            // app instance), and the Start is fenced to that document immediately before its click.
            const next = await nextStartEvidence(page, `${suite}-next`, async () => {
                await captureGate().confirm();
                await pressFence('the next Start');
            }, { openSession: () => openFreshSessionInJourneyDocument(page, journeyDoc) });
            nextStartRows(receipt, next);
            stopIfNextTakeUnproven(receipt, next, 'next Start without a hold');
        });

        // ── Real coaching provenance: prior positive saved/rendered witnesses, not late reads of expired inputs. ───
        await test.step('coaching prompt binding — restricted synthetic artifact', async () => {
            await generations.settle();
            await coachingCapture?.stop();
            // #1897 Codex P2 (ccca307): with coaching off or saving off neither take has coaching to bind or compare, so the
            // evidence is that neither take requested or saved any.
            const bindingMode = reviewModeOf(consent);
            if (bindingMode === 'coaching_off_saved' || bindingMode === 'saving_off') {
                const saved = async (id: string | null): Promise<'none' | 'present' | 'read_failed'> => {
                    if (!id) return 'read_failed';
                    const row = await readFocusSource(id);
                    if (row === 'error' || row === null) return 'read_failed';
                    return row.ai_suggestions === null || row.ai_suggestions === undefined ? 'none' : 'present';
                };
                const distinctRepeat = repeatSessionId && repeatSessionId !== persistedId ? repeatSessionId : null;
                const off = offNoCoachingVerdict({ coachingRequests: coaching.requests, firstSaved: await saved(persistedId),
                    repeatSaved: distinctRepeat ? await saved(distinctRepeat) : 'no_repeat' });
                receipt.row(FOCUS_OFF_NO_COACHING_ROW, off.verdict, off.detail, { reason: off.reason, reviewMode: bindingMode, coachingRequests: coaching.requests });
                return;
            }
            if (repeatSessionId) await coachingCapture?.sample(repeatSessionId);
            // Rapid Retry and next Start have already finished and every sent coaching request has settled. B's late saved
            // reply may never have appeared on this page. Reopen only B's positively identified saved-review card in THIS page
            // (#2055: a second tab is refused), and let the unchanged collector check its exchanges, ownership, saved inputs and authority.
            // Nightly 50909366995: J3.a's repeat had a successful generation, saved inputs and server authority, and was held only
            // because its pair never rendered on this page (repeat:rendered_pair_unavailable), so the comparison had one pair. The
            // same read now applies to both Focus fixtures; it can only add a witness through the collector's ordinary checks.
            if (coachingCapture && repeatSessionId && repeatSessionId !== persistedId) {
                const current = coachingCapture.get(repeatSessionId);
                if ('hold' in current && current.hold === 'rendered_pair_unavailable') {
                    const rendered = await readBoundReviewPairOnPage(page, repeatSessionId, journeyDoc, { loadMs: 15_000, pairMs: 15_000 });
                    if (rendered) await coachingCapture.sample(repeatSessionId, rendered);
                }
            }
            await coachingPromptBindingRow({
                receipt, page, admin: admin as never, exchanges: generations.exchanges,
                fixture: { key: fixture.key, kind: fixture.entry.kind, sha256: fixture.entry.sha256 },
                ...(repeatFixture ? { repeatFixture: { key: repeatFixture.key, kind: repeatFixture.entry.kind, sha256: repeatFixture.entry.sha256 } } : {}),
                suiteId: suite, product: 'focus_points', userId: owner.uid, firstSessionId: persistedId, repeatSessionId,
                firstRendered: null, releaseSha: expectedReleaseSha(), outputDirs: [testInfo.outputDir, testInfo.project.outputDir],
                captured: coachingCapture ?? undefined,
            });
            // AHT-02/03 grounded-coaching (review fix 5): the first take and the Practice-again take, whose saved evidence differs,
            // must not get the identical coaching pair — the shared `capturedTakesDifferVerdict` over the same witnesses.
            const differ = focusTakesDifferRow({ rows: receipt.rows, firstSessionId: persistedId, repeatSessionId,
                captured: coachingCapture, releaseSha: expectedReleaseSha() });
            receipt.row(FOCUS_TAKES_DIFFER_ROW, differ.verdict, differ.detail, differ.evidence);
        });

        // ── J3.b step 4 (#1904): the one repeat take on the same set, saved on its own, checked against the fixture and reopened. ──
        // Reads only: saved state through the service client, and the repeat's Analytics detail in THIS page (#2055: a second tab
        // is refused), opened only after both takes saved and every coaching request settled; no later step depends on this
        // page's route. The first take is re-read too: the repeat must not change it.
        if (fixtureKey === 'focus_points_partial_tts') {
            stopAtCheckpoint(receipt, 'J3.b — the repeat take saved and reopened against the fixture');
            await test.step('J3.b — the repeat take saved and reopened against the fixture', async () => {
                const fail = (where: string) => (e: { code?: string } | null) => { if (e) throw new Error(`${where} read failed (fail closed): ${e.code ?? 'unknown'}`); };
                let repeatObjective: { id: string; source_session_id: string; brief_id: string } | null | 'error' = 'error';
                let firstBriefId: string | null = null;
                let firstMismatchesAfter: number[] | null = null;
                let repeatCoachingSaved: boolean | null = null;
                let repeatIdentity: ReturnType<typeof savedFocusIdentityVerdict> | null = null;
                let repeatCardId: string | null = null;
                let repeatChange: FocusRepeatChange | null = null;
                let repeatPanelRead: string | null = null;
                // #2106 (Sam 0e933a05): the card's reads are awaited; a reload during them must never be judged as this card.
                let repeatReadHeld = true;
                const repeatExchanges = repeatSessionId && repeatSessionId !== persistedId ? generations.forSession(repeatSessionId) : [];
                const exchange = takeExchangeEvidence(repeatExchanges);
                const providerStatus = exchange.unique && repeatExchanges.every((e) => e.sent.product === 'focus_points')
                    ? j3bUpstreamStatus(exchange.evidence) : null;
                const fallback = j3bFallbackStatus(repeatFailureUi);
                const repeatFailure = repeatSessionId && providerStatus !== null
                    ? { takeId: repeatSessionId, providerStatus, fallback } : null;
                try {
                    if (persistedId && firstObjectiveId) {
                        const { data: firstOs, error: e1 } = await admin!.from('objective_session').select('brief_id').eq('id', firstObjectiveId).eq('user_id', owner.uid).maybeSingle();
                        fail('first objective_session')(e1);
                        firstBriefId = (firstOs?.brief_id as string | undefined) ?? null;
                        const [{ data: fp, error: e2 }, { data: fe, error: e3 }] = await Promise.all([
                            firstBriefId ? admin!.from('objective_brief_point').select('id,sort_order').eq('brief_id', firstBriefId).eq('user_id', owner.uid)
                                : Promise.resolve({ data: [], error: null }),
                            admin!.from('objective_evidence').select('brief_point_id,verdict').eq('session_id', firstObjectiveId).eq('user_id', owner.uid),
                        ]);
                        fail('first points')(e2); fail('first evidence')(e3);
                        firstMismatchesAfter = persistedVerdictMismatches(firstTakeRail,
                            (fp ?? []).map((p) => ({ id: p.id as string, sort_order: p.sort_order as number })),
                            (fe ?? []).map((r) => ({ brief_point_id: r.brief_point_id as string, verdict: r.verdict as string })));
                    }
                    if (repeatSessionId && repeatSessionId !== persistedId) {
                        const { data: ros, error: e4 } = await admin!.from('objective_session').select('id,source_session_id,brief_id')
                            .eq('source_session_id', repeatSessionId).eq('user_id', owner.uid);
                        fail('repeat objective_session')(e4);
                        // More than one scored result for one take is itself a substitution risk: none is chosen.
                        repeatObjective = (ros ?? []).length === 1 ? ros![0] as { id: string; source_session_id: string; brief_id: string } : (ros ?? []).length === 0 ? null : 'error';
                        const source = await readFocusSource(repeatSessionId);
                        repeatCoachingSaved = source === 'error' || source === null ? null : source.ai_suggestions !== null && source.ai_suggestions !== undefined;
                        if (repeatObjective && repeatObjective !== 'error' && (repeatCoachingSaved || repeatFailure)) {
                            const repeatId = repeatObjective.id;
                            const [{ data: rp, error: e5 }, { data: re, error: e6 }] = await Promise.all([
                                admin!.from('objective_brief_point').select('id,brief_id,sort_order,label').eq('brief_id', repeatObjective.brief_id).eq('user_id', owner.uid),
                                withDecidedBy('brief_point_id,verdict', (columns) => admin!.from('objective_evidence').select(columns)
                                    .eq('session_id', repeatId).eq('user_id', owner.uid) as PromiseLike<SavedRowsRead>),
                            ]);
                            fail('repeat points')(e5); fail('repeat evidence')(e6);
                            const tab = page; // #2055: the journey's one page
                            let visible: string[] = [];
                            let visiblePanel: J3bPanelRow[] | null = null;
                            try {
                                // #1718: `/progress/:sessionId` is the canonical detail route (`/analytics/:id` only redirects).
                                // #2055: a router move in the journey's own document, never a goto (new document, new instance).
                                const routed = await routeInJourneyDocument(tab, `/progress/${repeatSessionId}`, journeyDoc);
                                // J1.d pattern (Sam, Nov 19 on 947d357): wait for the card's own loaded id, and read evidence only
                                // from the card that carries the repeat's id; any other card (the first take's) is never read.
                                repeatCardId = routed ? await loadedReviewSessionId(tab) : null;
                                if (repeatCardId === repeatSessionId && !repeatCoachingSaved) {
                                    // This panel is a sibling of Saved Review. Bind both through the same loaded detail,
                                    // not by trying to find the coverage panel inside the coaching card.
                                    const panel = tab.getByTestId('saved-focus-points');
                                    const shown = await panel.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);
                                    const read = shown ? await tab.evaluate(readJ3bSavedPanel, repeatSessionId) : { refused: 'panel_not_visible' as const };
                                    if ('rows' in read) visiblePanel = read.rows;
                                    // The receipt names which step refused instead of reporting an empty list (run 46282594793).
                                    repeatPanelRead = 'rows' in read ? `rows:${read.rows.length}` : `refused:${read.refused}`;
                                } else if (repeatCardId === repeatSessionId) {
                                    const block = repeatReviewCard(tab, repeatSessionId).getByTestId('review-evidence').first();
                                    if (await block.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false)) {
                                        visible = (await block.innerText({ timeout: 10_000 }).catch(() => '')).split('\n');
                                    }
                                }
                                // PO 2027-01-01: the same reopened card's "What changed", and the link "Retry this set" made from this take's review.
                                if (repeatCardId === repeatSessionId) {
                                    const eligibility = (id: string) => readRepeatEligibility(admin as never, { sessionId: id, userId: owner.uid, formulaVersion: PROGRESS_FORMULA })
                                        .then((e) => e.state === 'observed' ? e.eligible : null);
                                    const { data: recs, error: e7 } = await admin!.from('progress_recommendations').select('id').eq('user_id', owner.uid).eq('source_session_id', repeatSessionId);
                                    const { data: retries, error: e8 } = e7 || !recs || recs.length === 0 ? { data: e7 ? null : [], error: e7 }
                                        : await admin!.from('progress_recommendation_attempts').select('id').eq('user_id', owner.uid).in('recommendation_id', recs.map((r) => r.id)).limit(3);
                                    repeatChange = { firstEligible: await eligibility(persistedId!), repeatEligible: await eligibility(repeatSessionId),
                                        retryAttempts: e8 || !retries ? null : retries.length, read: await readRepeatChange(tab as never, REPEAT_CHANGE_ROOT.saved),
                                        made: { before: firstTakeRail.filter((status) => status === 'covered').length, after: repeatExpectedFinal.filter((status) => status === 'covered').length, total: points.length } };
                                }
                            } finally { /* the journey's one page stays open */ }
                            // After every read, before the verdict: still the journey's document on the repeat's own card route.
                            repeatReadHeld = await stillInJourneyDocumentOn(tab, journeyDoc, `/progress/${repeatSessionId}`);
                            // The repeat recording's own statuses, never the repeat's rail or its saved result under test.
                            const savedObservation = focusIdentityObservation({
                                expectedBriefId: firstBriefId, savedBriefId: repeatObjective.brief_id, labels: points,
                                railStatuses: repeatExpectedFinal.map((e) => (e === 'covered' || e === 'partial' || e === 'missing' ? e : null)),
                                savedPoints: (rp ?? []).map((p) => ({ id: p.id as string, brief_id: p.brief_id as string, sort_order: p.sort_order as number, label: p.label as string })),
                                evidence: re ?? [],
                                visibleEvidence: visible,
                            });
                            repeatIdentity = savedFocusIdentityVerdict({ ...savedObservation,
                                ...(repeatCoachingSaved ? {} : { visiblePanel: visiblePanel ?? [] }),
                            });
                        }
                    } else repeatObjective = null;
                } catch { /* every unread part stays null / 'error' and holds */ }
                if (!repeatReadHeld) {
                    receipt.row(J3B_REPEAT_ROW, 'HOLD', 'the journey\'s page became a new document or left the repeat\'s card while it was read, so the read was discarded',
                        { reason: 'journey_document_changed' });
                    return;
                }
                const v = j3bRepeatReopenVerdict({ reviewMode: reviewModeOf(consent), firstSessionId: persistedId, repeatSessionId, firstObjectiveId,
                    repeatObjective, repeatCoachingSaved, firstBriefId, repeatIdentity, firstMismatchesAfter, repeatCardId, repeatFailure, repeatChange });
                const providerLimited = v.reason === 'repeat_saved_and_reopened_provider_limited';
                receipt.row(J3B_REPEAT_ROW, v.status, providerLimited
                    ? `repeat saved and reopened on the same set with its own points and Retry; Gemini ${providerStatus} (${providerStatus === 429 ? 'rate limit' : 'provider unavailable'}); successful repeat coaching not exercised`
                    : v.status === 'PASS'
                        ? 'the repeat on the same set saved on its own, its saved and reopened point results and "What changed" match the fixture (partial counts as detected), Retry this set is linked to it, and the first take is unchanged'
                        : 'the repeat take is not proved to be its own save matching the fixture, or it changed the first take',
                { reason: v.reason, providerStatus, repeatFallback: repeatFailure?.fallback ?? null, repeatCardMatches: repeatCardId === repeatSessionId,
                    repeatPanelRead, repeatFixture: repeatFixture ? `${repeatFixture.key}@${repeatFixture.entry.sha256.slice(0, 12)}` : null,
                    repeatExpected: repeatExpectedFinal.join(','),
                    retryAttempts: repeatChange?.retryAttempts ?? null, changeShown: repeatChange?.read ? repeatChange.read.comparisons : null,
                    mismatchedOrdinals: repeatIdentity?.mismatchedOrdinals.join(',') ?? null, errors: repeatIdentity?.errors.join('; ') ?? null });
            });
        }

        // ── AHT-02/03 same-target-repeat, its Progress part ──
        // A saved take that names no point has no target to compare: no comparison is stored or shown. One whose verified missed point was
        // practised has exactly one attempt, bound to that take and this repeat (Sam, nightly 51863138126). The panel is read in THIS page (#2055: a second tab is refused), after every take saved.
        const readTakePanel = async (takeId: string): Promise<Parameters<typeof noComparisonVerdict>[0]['page']> => {
            const route = `/progress/${takeId}`;
            // The panel on the page this read starts from, unless that is already this take's: it must be gone before any reading.
            const [oldPanel] = new URL(page.url()).pathname === route ? [] : await page.getByTestId('progress-panel').elementHandles();
            if (!(await routeInJourneyDocument(page, route, journeyDoc))) return null;
            const panel = page.getByTestId('progress-panel');
            const settledAs = {
                eligible: panel.getByTestId('progress-direction'),
                insufficient: panel.getByText('More evidence is needed before a reliable comparison is available.'),
                ineligible: panel.getByText('Comparison is unavailable for this session.'),
            } as const;
            const alert = panel.getByRole('alert');
            const visible = async (l: typeof alert): Promise<boolean> => await l.filter({ visible: true }).count() > 0;
            const reading = async (): Promise<PanelReading> => ({
                loading: await panel.getByTestId('progress-loading').count() > 0, alert: await visible(alert),
                eligible: await visible(settledAs.eligible), insufficient: await visible(settledAs.insufficient), ineligible: await visible(settledAs.ineligible),
                attemptLines: await panel.locator('[data-testid^="progress-attempt-"]').count(),
            });
            // Only this take's own panel counts: J3.b comes here from the repeat's page, which has a settled panel too.
            return readSettledPanel({ takeId, reading,
                shownTakeId: () => page.getByTestId('saved-review').first().getAttribute('data-session-id', { timeout: 1_000 }).catch(() => null),
                ownPanel: async () => !oldPanel || await oldPanel.evaluate((el) => !el.isConnected).catch(() => false),
                stillHere: () => stillInJourneyDocumentOn(page, journeyDoc, route), wait: (ms) => page.waitForTimeout(ms) });
        };
        stopAtCheckpoint(receipt, 'no repeat comparison is shown or stored without a target');
        await test.step('no repeat comparison is shown or stored without a target', async () => {
            try {
                const linkage = pressLinkage(repeatWindow ? tap.events.slice(repeatWindow[0], repeatWindow[1]) : []);
                let stored: { boundToRepeat: number; onSource: number; sameAttempt: boolean } | null = null;
                if (persistedId && repeatSessionId && persistedId !== repeatSessionId && owner.uid && admin) {
                    const { data: bound, error: boundErr } = await admin.from('progress_recommendation_attempts').select('id')
                        .eq('user_id', owner.uid).eq('practice_session_id', repeatSessionId).limit(2);
                    const { data: recs, error: recsErr } = await admin.from('progress_recommendations').select('id')
                        .eq('user_id', owner.uid).eq('source_session_id', persistedId);
                    const { data: onSource, error: sourceErr } = recsErr || !recs || recs.length === 0 ? { data: [], error: recsErr }
                        : await admin.from('progress_recommendation_attempts').select('id')
                            .eq('user_id', owner.uid).in('recommendation_id', recs.map((r) => r.id)).limit(2);
                    if (!boundErr && !recsErr && !sourceErr && bound && recs && onSource) stored = { boundToRepeat: bound.length, onSource: onSource.length,
                        sameAttempt: bound.length === 1 && onSource.length === 1 && bound[0].id === onSource[0].id };
                }
                const first = persistedId && owner.uid && admin
                    ? await readRepeatEligibility(admin as never, { sessionId: persistedId, userId: owner.uid, formulaVersion: PROGRESS_FORMULA }) : null;
                const firstTake = first?.state !== 'observed' ? 'unknown' as const : first.eligible ? 'eligible' as const : 'ineligible' as const;
                const input = { sameTargetReason, linkage, stored, firstTake };
                let panelRead: Parameters<typeof noComparisonVerdict>[0]['page'] = null;
                if (!noComparisonPrerequisite(input)) panelRead = await readTakePanel(persistedId!);
                const verdict = noComparisonVerdict({ ...input, page: panelRead });
                receipt.row(NO_COMPARISON_ROW, verdict.verdict, verdict.detail, verdict.evidence);
            } catch (error) {
                // A Playwright message can carry the route's session id: only the error class is recorded.
                const name = error instanceof Error && /^[A-Za-z]{1,40}Error$/.test(error.name) ? error.name : 'Error';
                receipt.row(NO_COMPARISON_ROW, 'HOLD', `the no-comparison observation failed (${name})`);
            }
        });
        // ── AHT-02/03 same-target-numeric ──
        // J3.b's first take leaves a point out and J3.a's makes every point; either way, when both takes are comparable and linked, Progress
        // shows that take's delivery number, before → after. Same G03 check as J1.b. J3.a's takes depend on what the recognizer finished: when they
        // are proven not comparable, the receipt says why, no row is written, and the check is not proven. Anything unread or unlinked holds the row.
        stopAtCheckpoint(receipt, 'saved and displayed comparison numbers match');
        await test.step('saved and displayed comparison numbers match', async () => {
            if (!repeatFixture) receipt.meta.numericEntered = true;
            let result: NumericResult | null = null;
            let repeatEligibility: RepeatEligibility = { state: 'unread' };
            let firstEligibility: RepeatEligibility = { state: 'unread' };
            let boundAttempts: readonly { id: string }[] | null = null;
            try {
                if (persistedId && repeatSessionId && owner.uid && admin) {
                    const notRun = () => Object.assign(new Error('journey document changed'), { code: 'NOT_RUN' });
                    firstEligibility = await readRepeatEligibility(admin as never, { sessionId: persistedId, userId: owner.uid, formulaVersion: PROGRESS_FORMULA });
                    repeatEligibility = await readRepeatEligibility(admin as never, { sessionId: repeatSessionId, userId: owner.uid, formulaVersion: PROGRESS_FORMULA });
                    // The attempt bound to THIS repeat: exactly one, owner-scoped; none or two leaves it unbound (HOLD).
                    const bound = await admin.from('progress_recommendation_attempts').select('id')
                        .eq('practice_session_id', repeatSessionId).eq('user_id', owner.uid).limit(2);
                    boundAttempts = !bound.error && bound.data ? bound.data as { id: string }[] : null;
                    const pair = { first: firstEligibility, repeat: repeatEligibility };
                    const held = numericHoldReason({ ...pair, bound: boundAttempts?.length ?? null });
                    if (!repeatFixture && numericNotComparable(pair)) result = null;
                    else if (held) result = { result: 'NOT RUN', facts: { reason: held } };
                    else {
                        const [{ id: boundAttemptId }] = boundAttempts!;
                        const panelRoute = `/progress/${persistedId}`;
                        if (!(await routeInJourneyDocument(page, panelRoute, journeyDoc))) throw notRun();
                        // The panel can first show what it loaded before the repeat was saved, so wait (bounded) for its values line. The check decides.
                        await page.getByTestId('progress-panel').getByTestId('progress-attempt-values').first().waitFor({ state: 'visible', timeout: 45_000 }).catch(() => undefined);
                        const served = await page.evaluate(() => (window as unknown as { __APP_RELEASE__?: string }).__APP_RELEASE__ ?? null).catch(() => null);
                        result = await observeActive({
                            page, db: admin, sourceSessionId: persistedId, repeatSessionId,
                            expectedAttemptId: boundAttemptId, product: 'focus_points',
                            caseConfig: { sourceSha: expectedReleaseSha(), servedSha: served, account: { id: owner.uid } },
                        });
                        // A read from a changed document is never judged.
                        if (!(await stillInJourneyDocumentOn(page, journeyDoc, panelRoute))) throw notRun();
                    }
                }
            } catch (e) {
                result = (e as { code?: string })?.code === 'NOT_RUN' ? { result: 'NOT RUN', facts: { reason: 'numeric-source-not-run' } } : null;
            }
            // J3.b's repeat must compare, so it always records the row. J3.a leaves it out only for a pair proven not comparable.
            const why = repeatFixture ? null : numericNotComparable({ first: firstEligibility, repeat: repeatEligibility, result });
            if (why) receipt.meta[NUMERIC_NOT_COMPARABLE_META] = why;
            else numericComparisonRow(receipt, result, repeatEligibility, saveTakeMs);
        });
        // #2055 negative control: the witness reads (A, B, the repeat card, the Progress panel) stayed in the admitted document,
        // so the next product step starts from it with its document-owned evidence (the persisted-id marker) intact.
        if (journeyDoc && !page.isClosed() && !(await unchangedDocument(page, journeyDoc))) {
            receipt.row(JOURNEY_STOPPED_ROW, 'HOLD',
                'the journey\'s page became a new document during the saved-review reads, so the next product step and the steps after it did not run',
                { afterStep: 'no repeat comparison is shown or stored without a target', reason: 'journey_document_changed' });
            throw new RwtJourneyStopped('no repeat comparison is shown or stored without a target');
        }

        // ── #1258 Focus-only: the product-switch take, then New Set / Edit from that take's completed review ──
        if (fixtureKey === 'focus_points_tts') {
            // Both steps drive the current page without navigating first: a page torn down by a failed Start stops here.
            stopIfPageTornDown(receipt, page, 'next Start without a hold', 'Open Mic take, then a Focus take right after the product switch');
            // The switch step's saved Focus take is the completed review New Set / Edit starts from (Browser PM 6097978379).
            let switchFocusId: string | null = null;
            // ── #1258 (Browser PM 6089889070) — Open Mic → Focus Points: the take right after the switch hears only itself ──
            stopAtCheckpoint(receipt, 'Open Mic take, then a Focus take right after the product switch');
            await test.step('Open Mic take, then a Focus take right after the product switch', async () => {
                // The transcript stays in Node (marker support only); the receipt gets the product, a digest and booleans.
                const unavailable = (state: 'missing' | 'query_error'): SwitchSourceSnapshot & { transcript: string } => ({ product: null, digest: null, transcript: '', state });
                const sessionRow = async (id: string): Promise<SwitchSourceSnapshot & { transcript: string }> => {
                    const { data, error } = await admin!.from('sessions').select('id,user_id,product,status,duration,transcript,transcript_state').eq('id', id).eq('user_id', owner.uid).maybeSingle();
                    if (error) return unavailable('query_error'); // fail closed: an unreadable row is never expiry.
                    if (!data) return unavailable('missing');
                    // #1882 / #1835: a saving-off row is metrics_only (completed, positive duration, no transcript), never 'malformed'.
                    const state = switchSourceState(data);
                    const available = state === 'available';
                    return { product: (data.product as string | null) ?? null, digest: available ? sha256Hex(data.transcript) : null,
                        transcript: available ? data.transcript as string : '', state, sessionId: data.id as string, userId: data.user_id as string };
                };
                const lastSaved = () => page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
                const openProduct = (item: 'open-mic' | 'focus-points') => openProductsItem(page, item);
                // AHT-02 open-mic-isolation (review fix 7; harness focus-controls.cjs `extendedFocus`): the Open Mic take gets no
                // objective_session, and the FIRST Focus take's saved evidence is unchanged across it. Read in Node, never thrown:
                // a failed read is 'error' / null and holds the row.
                const objectiveRowsFor = async (id: string): Promise<number | null> => {
                    const { data, error } = await admin!.from('objective_session').select('id').eq('source_session_id', id).eq('user_id', owner.uid);
                    return error ? null : (data ?? []).length; // fail closed: an unreadable count holds the row, never 0.
                };
                const firstFocusEvidence = async (): Promise<FocusEvidenceSnapshot> => {
                    if (!persistedId) return null;
                    const { data: os, error: osErr } = await admin!.from('objective_session').select('id,brief_id').eq('source_session_id', persistedId).eq('user_id', owner.uid).maybeSingle();
                    if (osErr) return 'error'; // fail closed: holds the row.
                    if (!os) return null;
                    const { data: ev, error: evErr } = await admin!.from('objective_evidence').select('brief_point_id,verdict').eq('session_id', os.id).eq('user_id', owner.uid);
                    if (evErr) return 'error'; // fail closed: holds the row.
                    const { data: bp, error: bpErr } = await admin!.from('objective_brief_point').select('id,label,sort_order').eq('brief_id', os.brief_id).eq('user_id', owner.uid);
                    if (bpErr) return 'error'; // fail closed: holds the row.
                    const verdictOf = new Map((ev ?? []).map((r) => [r.brief_point_id as string, r.verdict as string]));
                    return {
                        brief: os.brief_id as string,
                        verdicts: (ev ?? []).map((r) => `${r.brief_point_id}:${r.verdict}`).sort(),
                        ordered: [...(bp ?? [])].sort((a, b) => (a.sort_order as number) - (b.sort_order as number))
                            .map((p) => `${p.sort_order}:${p.label}:${verdictOf.get(p.id as string) ?? 'missing'}`),
                    };
                };
                const firstFocusBefore = await firstFocusEvidence();
                // 1. A full Open Mic take: the replayed Focus fixture speaks all four points into it.
                const before = await lastSaved();
                // #9: both models have served a take. Model bytes over the network from this switch on are a second download.
                modelReuse?.startReuse();
                await openProduct('open-mic');
                await page.waitForURL(/\/session/, { timeout: 45_000 });
                // #1897 (Sam, f2bb1ae HOLD): armed before the press so its Stop is the same atomic check-and-click, bound to
                // this Open Mic take; a dropped, replaced or never-live take gets no click and the switch step stops here.
                const openMicMonitor = await armTakeMonitor(page, `${suite}-switch-openmic`);
                await startBenchmarkRecording(page, `${suite}-switch-openmic`, undefined, atClick());
                modelReuse?.switched('open-mic', true);
                await page.waitForTimeout(Math.round((fixture.entry.speechSeconds + 4) * 1000));
                const openMicStop = await stopMonitoredTake(page, openMicMonitor,
                    () => confirmBenchmarkStopped(page, `${suite}-switch-openmic`, 180_000));
                await disposeTakeMonitor(page, openMicMonitor.token);
                if (!openMicStop.pressed) throw new Error(`FOCUS_JOURNEY:open_mic_take_not_stopped_${openMicStop.reason}`);
                await waitForBenchmarkSaveCandidate(page, `${suite}-switch-openmic`, 180_000);
                const openMicId = await waitForNewPersistedSession(page, before);
                const openMicBefore = openMicId && openMicId !== before ? await sessionRow(openMicId) : unavailable('missing');
                const savedOpenMicId = openMicId && openMicId !== before ? openMicId : null;
                switchOpenMicId = savedOpenMicId;
                const openMicObjectiveRowReads: Array<number | null> = savedOpenMicId ? [await objectiveRowsFor(savedOpenMicId)] : [];
                const firstFocusAfter = await firstFocusEvidence();
                // A point is a carry-over marker only if the Open Mic take actually recognised it (6090552875).
                // #1897 review 5 (Sam): with saving off there is no saved transcript, so the three markers are read as
                // content-free booleans from the Open Mic take's own bound completing page (the transcript never leaves the
                // page, and nothing is saved or logged). No reading leaves them empty, and isolation HOLDs.
                const switchSavingOff = Boolean(consent.choice && !consent.choice.transcriptSave);
                // The short take hears the first two points spoken; the other points are the markers, looked for by the sentence spoken.
                const switchPlan = shortSwitchTake(fixture.entry.pointAudioWindows ?? []);
                const heardPoints = switchPlan?.heardPoints ?? [];
                const spokenPoints = recordedPoints.map((label, i) => fixture.entry.pointSentences?.[i] ?? label);
                const markerSentences = spokenPoints.filter((_, i) => !heardPoints.includes(i));
                const pageMarkers = switchSavingOff && savedOpenMicId
                    ? await page.evaluate(completingPageMarkersInPage, { sessionId: savedOpenMicId, labels: markerSentences, minShare: SENTENCE_HEARD_SHARE }).catch(() => null) : null;
                const markerSupport = switchSavingOff ? (pageMarkers ?? []) : markerSentences.map((sentence) => labelHeardIn(sentence, openMicBefore.transcript, SENTENCE_HEARD_SHARE));

                // 2. Products → Focus Points, the fixture's four points, then a short take that hears only the first two points spoken.
                // Leaving /session aborts this take's own coaching request, so let every sent request reach its bounded end first
                // (nightly 50645721442). Nothing is sent or retried.
                await generations.settle();
                await openProduct('focus-points');
                await page.getByTestId('objective-setup-dialog').waitFor({ state: 'visible', timeout: 30_000 }).catch(() => undefined);
                await page.getByTestId('objective-goal-select').selectOption('other');
                await page.getByTestId('objective-goal-input').fill(topic);
                for (let i = 0; i < points.length; i += 1) {
                    if ((await page.getByTestId(`objective-point-label-${i}`).count()) === 0) await page.getByTestId('objective-add-point').click();
                    await page.getByTestId(`objective-point-label-${i}`).fill(points[i]);
                }
                await page.getByTestId('objective-setup-submit').click();
                await page.waitForURL(/\/session/, { timeout: 45_000 }).catch(() => undefined);
                await expect(page.getByTestId('focus-points-rail')).toBeVisible({ timeout: 45_000 }).catch(() => undefined);
                const railPendingBefore = (await readRail(page, points.length)).statuses.every((s) => s === 'pending');
                const meaningReadyAfterSwitch = await page.getByTestId('focus-meaning-ready').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
                // "Ready, then failed": a fresh latch for this visit; the switch counts as ready only if no failure showed through its take.
                const switchHoldArmed = meaningReadyAfterSwitch && await armMeaningHold(page, true);
                // Pre-Start boundary: no Focus review can exist yet, so any coaching pair here is the Open Mic take's.
                const staleCoachingBeforeStart = (await page.getByTestId('ai-suggestions-pair').count()) > 0;
                // Past the second point spoken (focus_points_tts: point 1, ends 11.92), short of the third (point 2, starts 17.89).
                const shortTakeSeconds = switchPlan?.seconds ?? 9;
                // #1882 diagnostic: was the rail on screen before Start, and what did the controller decide for this take?
                const railBeforeStart = await readRailRows(page, points);
                const switchTraceFrom = await page.evaluate(() => {
                    const w = window as unknown as { __NATIVE_BROWSER_TRACE__?: unknown[] };
                    w.__NATIVE_BROWSER_TRACE__ = w.__NATIVE_BROWSER_TRACE__ ?? [];
                    return performance.now();
                }).catch(() => null);
                // #1882: the page measures this take on its LIVE clock (re-based when capture goes live), so hold it for
                // shortTakeSeconds from the live moment, not from the Start click; a slow capture start otherwise leaves under five
                // live seconds and the take goes down the "too short" branch with no rail rows and no Start a new set.
                // #1882 (Sam, Nov 18): MEASURED, not claimed. The monitor is armed before the press and records every live edge,
                // the take's identity and the actual Stop press; the hold ends early if capture drops or the take changes.
                const switchMonitor = await armTakeMonitor(page, `${suite}-switch-focus`);
                const switchClick = atClick();
                const switchCalledAt = Date.now();
                await startBenchmarkRecording(page, `${suite}-switch-focus`, undefined, switchClick);
                const switchPressedAt = switchCalledAt + switchClick.spentMs();
                const switchHold = await holdMeasuredLiveTake(page, switchMonitor, shortTakeSeconds, { nodePressedAt: switchPressedAt });
                // #1897 review 2 (Sam): a hold that reports a drop or a replacement never presses Stop. Otherwise the final take
                // check and the click run together in one page task (f2bb1ae HOLD), so a replacement can never receive it.
                // Nothing is saved or read for a take that got no click; its rows record the break.
                const switchStop = await stopMeasuredTake(page, switchMonitor, switchHold,
                    () => confirmBenchmarkStopped(page, `${suite}-switch-focus`, 180_000));
                const switchOutcome: TakeOutcome = switchStop.pressed ? await awaitTakeOutcome(page, switchMonitor.token, 180_000) : { kind: 'unsettled' };
                if (switchStop.pressed && switchOutcome.kind !== 'too_short') await waitForBenchmarkSaveCandidate(page, `${suite}-switch-focus`, 180_000);
                const focusId = !switchStop.pressed || switchOutcome.kind === 'too_short' ? null : await waitForNewPersistedSession(page, openMicId);
                const switchTake = await measuredTakeRows('Focus switch take', switchMonitor, shortTakeSeconds, switchPressedAt,
                    focusId && focusId !== openMicId ? focusId : null);
                switchFocusId = focusId && focusId !== openMicId ? focusId : null;
                switchFocusTakeId = switchFocusId;
                // #1882: settled only with exactly four actual rail rows, none pending. An empty rail is never settled.
                await expect.poll(async () => railSettled(await readRailRowCount(page), (await readRail(page, points.length)).statuses, points.length),
                    { timeout: 60_000 }).toBe(true).catch(() => undefined);
                const railRowCount = await readRailRowCount(page);
                const finalStatuses = (await readRail(page, points.length)).statuses;
                const switchTrace = switchTraceFrom === null ? null : await page.evaluate((from) => {
                    const keep = new Set(['controller_progress_mode_snapshot', 'controller_progress_unresolved', 'controller_completed_brief',
                        'controller_progress_publication_refused', 'controller_brief_retirement_refused']);
                    const trace = (window as unknown as { __NATIVE_BROWSER_TRACE__?: Array<Record<string, unknown>> }).__NATIVE_BROWSER_TRACE__ ?? [];
                    return trace.filter((e) => typeof e.t === 'number' && e.t >= from && keep.has(String(e.event)))
                        .map((e) => [e.event, e.mode, e.pointCount, e.reason, e.published].filter((v) => v !== undefined && v !== null).join(':')).join('|');
                }, switchTraceFrom).catch(() => 'trace-read-failed');
                const railAfter = await readRailRows(page, points);
                const newSetVisibleAfterSwitch = await page.getByTestId('focus-points-new-set').isVisible().catch(() => false);
                const savedFocus = focusId && focusId !== openMicId ? await sessionRow(focusId) : unavailable('missing');
                // #1897 Codex P2 (eeab028): a saving-off Focus take is a metrics-only row; accept it only when saving is off, for
                // this exact take and owner. Saving on still needs a saved transcript.
                const savedProduct = switchSavedFocusProduct({ saved: savedFocus, focusId: focusId && focusId !== openMicId ? focusId : null,
                    ownerId: owner.uid, transcriptSaving: switchSavingOff ? 'off' : 'on' });
                const openMicAfter = openMicId && openMicId !== before ? await sessionRow(openMicId) : unavailable('missing');
                const iso = switchIsolationVerdict({
                    railPendingBefore, openMicId: openMicId !== before ? openMicId : null, focusId: focusId !== openMicId ? focusId : null,
                    savedProduct, finalStatuses, railRowCount, staleCoachingBeforeStart, markerSupport, heardPoints,
                    openMicBefore, openMicAfter, ownerId: owner.uid,
                    // #1835: saving off replaces the transcript assertions with metrics-only checks; a pre-#1835 build always saved.
                    transcriptSaving: consent.choice && !consent.choice.transcriptSave ? 'off' : 'on',
                });
                // #1897 review 5 (Sam): saving off keeps "stayed metrics-only" and "carry-over tested" as separate verdicts.
                if (switchSavingOff) {
                    const parts = switchSaveOffVerdicts({ openMicBefore, openMicAfter, markerSupport, heardPoints });
                    receipt.row(SWITCH_METRICS_ONLY_ROW, parts.metricsOnly.verdict, parts.metricsOnly.detail,
                        { openMicStateBefore: openMicBefore.state ?? 'unknown', openMicStateAfter: openMicAfter.state ?? 'unknown' });
                    receipt.row(SWITCH_CARRY_OVER_TESTED_ROW, parts.carryOverTested.verdict, parts.carryOverTested.detail,
                        { markerSource: 'completing_page', markersRead: pageMarkers !== null, markerSupport: markerSupport.join(',') });
                }
                const switchMeaning = switchHoldArmed ? await readMeaningHold(page) : null;
                modelReuse?.switched('focus-points', meaningReadyAfterSwitch && switchStop.pressed && !!switchMeaning?.readySeen && !switchMeaning.failedAfterReady && !switchMeaning.failedNow);
                const reuse = await modelReuse?.result();
                await modelReuse?.stop();
                receipt.row('switching products downloads no model again', reuse?.verdict ?? 'HOLD', MODEL_REUSE_DETAIL[reuse?.verdict ?? 'HOLD'], {
                    codes: reuse?.codes.join(',') ?? 'not-listening', notes: reuse?.notes.join(',') ?? '', switches: reuse?.switches ?? 0,
                    speechFirstBytes: reuse?.evidence.speech.first.networkBytes ?? null, runtimeAgainRequests: reuse?.evidence.runtime.reuse.requests ?? null, runtimeAgainBytes: reuse?.evidence.runtime.reuse.networkBytes ?? null, speechAgainRequests: reuse?.evidence.speech.reuse.requests ?? null, speechAgainBytes: reuse?.evidence.speech.reuse.networkBytes ?? null, speechFromCache: reuse?.evidence.speech.reuse.answeredFromCache ?? null,
                    meaningFirstBytes: reuse?.evidence.meaning.first.networkBytes ?? null, meaningAgainRequests: reuse?.evidence.meaning.reuse.requests ?? null, meaningAgainBytes: reuse?.evidence.meaning.reuse.networkBytes ?? null, meaningFromCache: reuse?.evidence.meaning.reuse.answeredFromCache ?? null,
                });
                receipt.row('take after switching products is clean', iso.verdict, iso.detail, {
                    ...(iso.reason ? { reason: iso.reason } : {}), heardPoints: heardPoints.map((p) => p + 1).join(','),
                    railPendingBefore, shortTakeSeconds, pressToLiveMs: switchTake.timing.pressToLiveMs, liveSecondsAtStop: switchTake.timing.liveSecondsAtStop,
                    liveTiming: switchTake.timing.reason, holdEnded: switchHold.ended, stopPressed: switchStop.pressed, switchOutcome: switchOutcome.kind,
                    railRowCount, final: finalStatuses.join(','), staleCoachingBeforeStart, markerSupport: markerSupport.join(','),
                    markerSource: switchSavingOff ? 'completing_page' : 'saved_transcript',
                    transcriptSaving: consent.choice && !consent.choice.transcriptSave ? 'off' : 'on', openMicState: openMicBefore.state ?? 'unknown',
                    openMicSaved: Boolean(openMicId && openMicId !== before), openMicUnchanged: openMicBefore.digest !== null && openMicBefore.digest === openMicAfter.digest,
                    openMicRetentionState: openMicAfter.state ?? 'unknown',
                    openMicExpiredAfterWitness: iso.verdict === 'PASS' && openMicAfter.state === 'expired',
                    railRowsBeforeStart: railBeforeStart.rows, railExactFourPointsBeforeStart: railBeforeStart.exactFourPoints,
                    afterRailRows: railAfter.rows, railExactFourPointsAfter: railAfter.exactFourPoints, newSetVisibleAfterSwitch, switchTrace: switchTrace ?? 'not-armed',
                });
                // Read again at the end of the step, so an objective row written late for the Open Mic take is still seen.
                if (savedOpenMicId) openMicObjectiveRowReads.push(await objectiveRowsFor(savedOpenMicId));
                const kept = openMicIsolationVerdict({
                    openMicId: savedOpenMicId, openMicProduct: openMicBefore.product, objectiveRowReads: openMicObjectiveRowReads,
                    firstBefore: firstFocusBefore, firstAfter: firstFocusAfter,
                });
                receipt.row(OPEN_MIC_ISOLATION_ROW, kept.verdict, kept.detail, kept.evidence);
            });

            // ── #1258 (Browser PM 6087216991, option B) — Start a new set, Edit it, and the next take is scored on the edit ──
            stopAtCheckpoint(receipt, 'Focus: Start a new set, Edit it, and the next take is scored on the edited set');
            await test.step('Focus: Start a new set, Edit it, and the next take is scored on the edited set', async () => {
                const source = newSetSourcePoints(expectedFinal);
                if (!persistedId || !source || !switchFocusId) {
                    const why = !persistedId ? 'no saved first take' : !source ? 'the fixture expects fewer than three covered points'
                        : 'no saved Focus take after the product switch, so no completed review offers Start a new set';
                    receipt.row('Focus New Set', 'HOLD', why);
                    receipt.row('Focus Edit', 'HOLD', why);
                    receipt.row(FOCUS_EDIT_CANCEL_ROW, 'HOLD', why);
                    return;
                }
                // Browser PM 6089313104: an infrastructure read failure is never turned into a product verdict.
                // Browser PM 6089313104 / 6093772463: every read fails closed, and the saved verdicts are bound to the brief's
                // points (label + sort order), not a bare id list.
                const savedFocus = async (sessionId: string): Promise<{ verdicts: string[]; brief: string | null; ordered: Array<{ label: string; verdict: string }> }> => {
                    const { data: os, error: osErr } = await admin!.from('objective_session').select('id,brief_id').eq('source_session_id', sessionId).eq('user_id', owner.uid).maybeSingle();
                    if (osErr) throw new Error(`objective_session read failed (fail closed): ${osErr.code ?? 'unknown'}`);
                    if (!os) return { verdicts: [], brief: null, ordered: [] };
                    const { data: ev, error: evErr } = await admin!.from('objective_evidence').select('brief_point_id,verdict').eq('session_id', os.id).eq('user_id', owner.uid);
                    if (evErr) throw new Error(`objective_evidence read failed (fail closed): ${evErr.code ?? 'unknown'}`);
                    const { data: bp, error: bpErr } = await admin!.from('objective_brief_point').select('id,label,sort_order').eq('brief_id', os.brief_id).eq('user_id', owner.uid);
                    if (bpErr) throw new Error(`objective_brief_point read failed (fail closed): ${bpErr.code ?? 'unknown'}`);
                    const verdictOf = new Map((ev ?? []).map((r) => [r.brief_point_id as string, r.verdict as string]));
                    const pointIds = new Set((bp ?? []).map((p) => p.id as string));
                    const outOfBrief = (ev ?? []).some((r) => !pointIds.has(r.brief_point_id as string));
                    const ordered = [...(bp ?? [])].sort((a, b) => (a.sort_order as number) - (b.sort_order as number))
                        .map((p) => ({ label: p.label as string, verdict: verdictOf.get(p.id as string) ?? 'missing' }));
                    return {
                        verdicts: (ev ?? []).map((r) => `${r.brief_point_id}:${r.verdict}`).sort(),
                        brief: outOfBrief ? null : (os.brief_id as string),
                        ordered: outOfBrief ? [] : ordered,
                    };
                };
                const takeA = await savedFocus(persistedId);
                const unspoken = 'A closing promise we never make';
                const newPoints = [points[source[0]], points[source[1]], unspoken];
                const edited = [points[source[0]], points[source[1]], points[source[2]]];

                // #1576 Codex P1 4237701739 / Browser PM 6097978379: Start a new set renders only in the LIVE completed review
                // (FocusPointsRail, sessionState 'after'); a reopened saved review (SavedSessionReturn) has no rail, and the
                // Practice-again Retry and next-Start probes both stop below the 5 s persist guard. So this step runs right after
                // the switch step's saved Focus take, from ITS completed review: no extra recording, no extra coaching request.
                const predecessor = switchFocusId;
                const onPredecessorReview = predecessor !== null
                    && (await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'))) === predecessor;
                const newSetButton = page.getByTestId('focus-points-new-set');
                const offered = onPredecessorReview && await newSetButton.waitFor({ state: 'visible', timeout: 60_000 }).then(() => true).catch(() => false);
                let newSetBlank = false;
                if (offered) {
                    await newSetButton.click();
                    // Blank = goal unchosen, topic empty, EVERY rendered point empty, no old-set label (6089313104).
                    const opened = await page.getByTestId('objective-setup-dialog').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
                    const topicInput = page.getByTestId('objective-goal-input');
                    newSetBlank = opened && setupIsBlank({
                        goal: await page.getByTestId('objective-goal-select').inputValue().catch(() => SETUP_FIELD_READ_FAILED),
                        topic: (await topicInput.count()) > 0 ? await topicInput.inputValue().catch(() => SETUP_FIELD_READ_FAILED) : null,
                        pointValues: await page.locator('[data-testid^="objective-point-label-"]').evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value)),
                        staleLabels: [topic, ...points],
                    });
                }
                let editSeeded = false;
                let railLabelsMatchEdit = false;
                let takeBId: string | null = null;
                let editedStopPressed: boolean | null = null;
                let railOrdered: Array<{ label: string; status: RailStatus | null }> = [];
                // AHT-02 focus-edit-cancel-save (review fix 6): the cancel half of Edit. Nothing here presses Start or requests coaching.
                const cancel: EditCancelObservation = { editOpened: false, editSeeded: false, changeTyped: false, focusedInDialog: false,
                    closed: false, railKept: null, reopened: false, preserved: false, briefBefore: null, briefAfter: null };
                // The newest saved brief and its point labels, compared in Node only; a failed read is 'error', never a verdict.
                const newestBrief = async (): Promise<BriefSnapshot> => {
                    const { data: b, error: bErr } = await admin!.from('objective_brief').select('id').eq('user_id', owner.uid)
                        .order('created_at', { ascending: false }).limit(1).maybeSingle();
                    if (bErr) return 'error';
                    if (!b) return null;
                    const { data: bp, error: bpErr } = await admin!.from('objective_brief_point').select('label,sort_order').eq('brief_id', b.id).eq('user_id', owner.uid);
                    if (bpErr) return 'error';
                    return { id: b.id as string, labels: [...(bp ?? [])].sort((x, y) => (x.sort_order as number) - (y.sort_order as number)).map((p) => p.label as string) };
                };
                if (newSetBlank) {
                    await page.getByTestId('objective-goal-select').selectOption('other');
                    await page.getByTestId('objective-goal-input').fill(topic);
                    for (let i = 0; i < newPoints.length; i += 1) {
                        if ((await page.getByTestId(`objective-point-label-${i}`).count()) === 0) await page.getByTestId('objective-add-point').click();
                        await page.getByTestId(`objective-point-label-${i}`).fill(newPoints[i]);
                    }
                    await page.getByTestId('objective-setup-submit').click();
                    await page.getByTestId('objective-setup-dialog').waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);

                    // Edit before the take opens the setup seeded with the new set; replace the unspoken point.
                    const edit = page.getByTestId('focus-points-edit');
                    const dialog = page.getByTestId('objective-setup-dialog');
                    const label2 = page.getByTestId('objective-point-label-2');
                    if (await edit.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false)) {
                        await edit.click();
                        cancel.editOpened = await dialog.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
                        editSeeded = (await label2.inputValue().catch(() => '')) === unspoken;
                        cancel.editSeeded = editSeeded;
                        // Cancel probe (harness focus-controls.cjs `cancelPreserved`): type the change, Escape, reopen Edit.
                        if (cancel.editOpened && editSeeded) {
                            cancel.briefBefore = await newestBrief();
                            await label2.fill(edited[2]).catch(() => undefined);
                            cancel.changeTyped = (await label2.inputValue().catch(() => '')) === edited[2];
                            // Same delivery as the harness closeFocus: Escape only once focus is inside the dialog.
                            cancel.focusedInDialog = await page.waitForFunction(
                                () => document.querySelector('[data-testid="objective-setup-dialog"]')?.contains(document.activeElement) ?? false,
                                undefined, { timeout: 15_000 }).then(() => true).catch(() => false);
                            if (cancel.changeTyped && cancel.focusedInDialog) {
                                await page.keyboard.press('Escape');
                                cancel.closed = await dialog.waitFor({ state: 'hidden', timeout: 10_000 }).then(() => true).catch(() => false);
                            }
                            if (cancel.closed) {
                                const railPoint = await page.getByTestId('focus-point-2').innerText().catch(() => null);
                                cancel.railKept = railPoint === null ? null : railPoint.includes(unspoken) && !railPoint.includes(edited[2]);
                                cancel.briefAfter = await newestBrief();
                                if (await edit.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false)) {
                                    await edit.click();
                                    cancel.reopened = await dialog.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
                                    cancel.preserved = cancel.reopened && (await label2.inputValue().catch(() => '')) === unspoken;
                                }
                            }
                        }
                        // The Save half, unchanged: only from an open Edit dialog (an unopened one leaves railLabelsMatchEdit false).
                        if (await dialog.isVisible().catch(() => false)) {
                            await label2.fill(edited[2]);
                            await page.getByTestId('objective-setup-submit').click();
                            await dialog.waitFor({ state: 'hidden', timeout: 30_000 }).catch(() => undefined);
                            const labels = await Promise.all(edited.map((_, i) => page.getByTestId(`focus-point-${i}`).innerText().catch(() => '')));
                            railLabelsMatchEdit = labels.every((text, i) => text.includes(edited[i])) && !(await page.getByTestId('focus-points-rail').innerText()).includes(unspoken);
                        }
                    }

                    // The next take, on the deployed engine with the same spoken fixture, is scored on the EDITED set.
                    if (railLabelsMatchEdit) {
                        // #1882: held from capture live (measured), not from the click; bound to its own Stop and saved row.
                        const editedMonitor = await armTakeMonitor(page, `${suite}-edited`);
                        const editedClick = atClick();
                        const editedCalledAt = Date.now();
                        await startBenchmarkRecording(page, `${suite}-edited`, undefined, editedClick);
                        const editedPressedAt = editedCalledAt + editedClick.spentMs();
                        const editedHold = await holdMeasuredLiveTake(page, editedMonitor, fixture.entry.speechSeconds + 10, { nodePressedAt: editedPressedAt });
                        // #1897 review 2 (Sam): no Stop after a hold that reports a drop or a replacement; otherwise one atomic
                        // check-and-click in the page, bound to this take (f2bb1ae HOLD).
                        const editedStop = await stopMeasuredTake(page, editedMonitor, editedHold,
                            () => confirmBenchmarkStopped(page, `${suite}-edited`, 180_000));
                        editedStopPressed = editedStop.pressed;
                        const editedOutcome: TakeOutcome = editedStop.pressed ? await awaitTakeOutcome(page, editedMonitor.token, 180_000) : { kind: 'unsettled' };
                        if (editedStop.pressed && editedOutcome.kind !== 'too_short') await waitForBenchmarkSaveCandidate(page, `${suite}-edited`, 180_000);
                        // Bound to its IMMEDIATE predecessor, the switch take whose review offered New Set.
                        takeBId = !editedStop.pressed || editedOutcome.kind === 'too_short' ? null : await waitForNewPersistedSession(page, predecessor);
                        await measuredTakeRows('Focus edited take', editedMonitor, fixture.entry.speechSeconds + 10, editedPressedAt,
                            takeBId && takeBId !== predecessor ? takeBId : null);
                        // #1882: settled only with the edited set's actual rows on screen, none pending; an empty rail is never settled.
                        await expect.poll(async () => railSettled(await readRailRowCount(page), (await readRail(page, edited.length)).statuses, edited.length),
                            { timeout: 60_000 }).toBe(true).catch(() => undefined);
                        const statuses = (await readRail(page, edited.length)).statuses;
                        railOrdered = await Promise.all(statuses.map(async (status, i) => ({
                            label: await page.getByTestId(`focus-point-${i}`).innerText().catch(() => ''), status,
                        })));
                    }
                }
                editedTakeId = takeBId && takeBId !== predecessor && takeBId !== persistedId ? takeBId : null;
                const takeB = takeBId && takeBId !== predecessor && takeBId !== persistedId ? await savedFocus(takeBId) : { verdicts: [], brief: null, ordered: [] };
                const takeAAfter = await savedFocus(persistedId);
                const v = newSetEditVerdicts({
                    newSetBlank, editSeeded, railLabelsMatchEdit, takeAId: persistedId, takeBId, briefA: takeA.brief, briefB: takeB.brief,
                    takeAVerdictsBefore: takeA.verdicts, takeAVerdictsAfter: takeAAfter.verdicts,
                    editedLabels: edited, railOrdered, takeBSavedOrdered: takeB.ordered,
                });
                const evidence = { onPredecessorReview, offered, newSetBlank, editSeeded, railLabelsMatchEdit, editedStopPressed, takeBSaved: takeBId !== null && takeBId !== predecessor && takeBId !== persistedId, final: railOrdered.map((r) => r.status).join(','), savedVerdicts: takeB.ordered.map((r) => r.verdict).join(',') };
                receipt.row('Focus New Set', v.newSet.verdict, v.newSet.detail, evidence);
                receipt.row('Focus Edit', v.edit.verdict, v.edit.detail, evidence);
                const cancelRow = editCancelVerdict(cancel);
                receipt.row(FOCUS_EDIT_CANCEL_ROW, cancelRow.verdict, cancelRow.detail, cancelRow.evidence);
            });
            stopAtCheckpoint(receipt, 'Products → Open Mic from the finished Focus Points review');
            await test.step('Products → Open Mic from the finished Focus Points review', async () => {
                await generations.settle(); // leaving the review aborts a coaching request still on its way
                const back = focusToOpenMicVerdict(await openMicAfterFocus(page, () => openProductsItem(page, 'open-mic')));
                receipt.row(FOCUS_TO_OPEN_MIC_ROW, back.status, back.detail, { reason: back.reason });
            });
            // The no-comparison control that never depends on the recording's fillers: a take of a few seconds is always too short to compare.
            // Last, because it opens that take's own Progress page and the steps above start from finished reviews. No recording, no request to the coach.
            stopAtCheckpoint(receipt, 'a take too short to compare shows no comparison');
            await test.step('a take too short to compare shows no comparison', async () => {
                let evaluation: RepeatEligibility = { state: 'unread' };
                let stored: { targets: number; attempts: number } | null = null;
                let shown: Parameters<typeof shortTakeVerdict>[0]['page'] = null;
                try {
                    if (switchFocusId && owner.uid && admin) {
                        evaluation = await readRepeatEligibility(admin as never, { sessionId: switchFocusId, userId: owner.uid, formulaVersion: PROGRESS_FORMULA });
                        const targets = await admin.from('progress_recommendations').select('id').eq('user_id', owner.uid).eq('source_session_id', switchFocusId).limit(2);
                        const attempts = await admin.from('progress_recommendation_attempts').select('id').eq('user_id', owner.uid).eq('practice_session_id', switchFocusId).limit(2);
                        if (!targets.error && !attempts.error && targets.data && attempts.data) stored = { targets: targets.data.length, attempts: attempts.data.length };
                        shown = await readTakePanel(switchFocusId);
                    }
                } catch { /* every unread part stays unread and holds */ }
                const short = shortTakeVerdict({ saved: switchFocusId !== null, evaluation, stored, page: shown });
                receipt.row(SHORT_TAKE_ROW, short.verdict, short.detail, short.evidence);
            });
        }
    } catch (error) {
        endAtCheckpoint(error);
    } finally {
        await finish();
    }
}
