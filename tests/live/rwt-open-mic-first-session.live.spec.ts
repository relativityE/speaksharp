/**
 * RWT PRODUCT 1 — OPEN MIC, FIRST SESSION (PO script RWT_TWO_PRODUCT_USER_JOURNEY, rows 1–7; #1258).
 *
 * One new person's first Open Mic session on canonical Production, in the order they experience it:
 *   1. sign up (and sign back in through the real form);
 *   2. reach Open Mic without the microphone opening on navigation;
 *   3. first microphone use — the model the product actually acquires, and how long it takes;
 *   4. speak the pinned corpus — fillers seen vs saved vs the corpus's ground truth;
 *   5. Stop — the session saves and exactly two coaching phrases (about 8–10 words each: a soft target that is measured, not a validity rule) render on their own; they are
 *      distinct and equal the saved coaching response;
 *   6. the session in Analytics — same transcript (by digest) and both saved AI suggestions, before and after
 *      a reload; then Back to Dashboard and a PDF that carries the saved transcript (the PO's manual v12 order);
 *   7. Share feedback, after Analytics — acknowledged and stored once; the marked report is retained by product policy.
 * plus the next Start (no Progress hold) and the telemetry this journey sent, for the PostHog readback.
 *
 * INDEPENDENT of the Focus Points suite: own account, own fixture, own receipt, own cleanup.
 *
 * VERDICTS. Every row is PASS, FAIL or HOLD. A FAIL is a finding about the product and turns the test red. A HOLD
 * is an evidence state — something this run cannot establish (a synthetic "uh" no recognizer hears, speech
 * specificity that needs a human reader) — and is never a pass. (R3, nightly audit Dec 23: the base_q4 placeholder is receipt
 * meta, not a row; 'model identity' still FAILs when no model or a fallback engine ran.)
 * Coaching is never stubbed: if the #1473 path fails on Production, this suite fails visibly.
 *
 * DISPATCH (Production writes to one disposable account; needs PO authorization per run):
 *   rc-gates.yml  gate=gate-3-dast  diagnostic_dast_spec=tests/live/rwt-open-mic-first-session.live.spec.ts
 *                 rwt_writes_ack=RWT-DISPOSABLE-ACCOUNT-WRITES  [comparison_cell=v4:distil:q4/open_mic]
 * With no comparison cell the run records the deployed default and is labelled diagnostic.
 */
import { atCheckpoint, endAtCheckpoint, stopAtCheckpoint } from './helpers/rwtCheckpointStop';
import { createClient } from '@supabase/supabase-js';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { j1dRunnerAdmission } from './helpers/rwtJ1dJourney';
import { AFTER_STOP_ROW, afterStopVerdict, armAfterStopWatch } from './helpers/rwtAfterStop';
import { J1C_LEG, J1C_ROW, sessionRowsReader, shortStopRow, shortStopTakeOf, type ShortStopTake } from './helpers/rwtShortStop';
import { test } from './helpers/rwtProductionTest';
import { MainThreadTrace, TRACE_OP_TIMEOUT_MS, TRACE_START_WORST_CASE_MS, TRACE_STOP_WORST_CASE_MS, boundedStopWithTrace, withDeadline } from './helpers/rwtMainThreadTrace';
import { DiagnosticRecord, ProcessSampler, diagnosticWindowFor, requireWindowBudget, runBoundedWindow } from './helpers/rwtDiagnosticWindow';
import { readFillerBreakdown, readReviewFillerMarks, type BreakdownRead } from './helpers/rwtFillerBreakdown';
// Nightly audit Dec 24 (M2, #23): the review's own numbers and the "What went well" label, against the saved row.
import { pdfFileNameIsPlain } from './helpers/rwtPdfTruth';
import { type LiveReads, livePaceVerdict, liveReadInPage, readReviewNumbersInPage, type ReviewNumbersRead, reviewNumbersVerdict } from './helpers/rwtReviewNumbers';
import { praiseInPage, praiseSourceVerdict } from './helpers/rwtPraiseSource';
import { digest as improvementDigest, expectedSessionImprovement, outOf100Verdict, readAfterRecordingImprovement, transcriptPointsSaved } from './helpers/rwtSessionImprovementShown';
import { SCRIPT_RETENTION_ROW, pinnedScriptFor, reopenedTranscriptOf, scriptRetentionVerdict, type ReopenedTranscript } from './helpers/rwtScriptRetention';
import {
    REVIEW_HIGHLIGHT_ROW, REVIEW_WORD_COUNT_ROW, afterStatsWordsVerdict, fillerHeadlineVerdict, nextStepRuleVerdict, reviewHighlightsVerdict, worstOf,
    type CheckVerdict,
} from './helpers/rwtJ1aReviewChecks';
// J1 #2 and #6 over #2300's review markers (rwtPrAReviewChecks.ts, series patch 54).
import {
    PR_A_MARKERS, countedFillerTotal, fillerRateVerdict, runShapeLegendVerdict, savedPauseCount, savedRatePerMinute, thisRunPausesVerdict, worstDraft,
    type MarkerRead,
} from './helpers/rwtPrAReviewChecks';
import { savedPauseSeconds } from './helpers/rwtDeliveryMarkers';
import { expect, type Response } from '@playwright/test';
import {
    selectBenchmarkMode,
    preparePrivateModelIfPrompted,
    waitForPrivateEngineReady,
    startBenchmarkRecording,
    stopBenchmarkRecording,
    waitForBenchmarkSaveCandidate,
} from './helpers/benchmark-utils';
import { cleanupRunOwnedAccount } from './helpers/runOwnedCleanup';
import { trialGrantRow } from './helpers/rwtTrialGrant';
import { HarnessParityTap, numericComparisonRow, probeSaveIsolationRow, readRepeatEligibility, type NumericResult, type RepeatEligibility, type TakeSaveExpectation } from './helpers/rwtHarnessParity';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { FINALIZE_SETTLE_MS, FinalizationSteps, OwnedCleanup, aliveReceipt, finalizeOwnedCleanup, JourneyFinalizer, armWatchdog, watchProfileFor } from './helpers/rwtWatchdog';
import { fillerAdviceVerdict, passOnResponse } from './helpers/rwtCoachingConsistency';
import { coachingClipVerdict, cutShortOf, readCoachingClip } from './helpers/rwtCoachingClip';
import { INVENTED_DETAIL_ROWS, coachingReviewRecord, evidenceRunId, exchangeProvenance, inventedDetailVerdict, openMicAdvisoryRows, openMicReviewRubricFor, readDetailSources, readReviewEvidence, readTakeTranscript, writeCoachingReview, type CoachingProvenance, type CoachingRubric, type ReviewEvidence, type TranscriptReadStatus } from './helpers/rwtCoachingJudge';
import { transientPrivateDir } from './helpers/rwtTransientFile';
import { MODEL_COMPARISON_AUTH_KEY } from './helpers/practiceLoopJourney';
import { canonicalizeForLeakCheck, extractPdfText } from '../helpers/pdfText';
import {
    AnalyticsTap,
    RWT_ACCOUNT_PREFIX,
    RwtReceipt,
    requireApprovedSurface,
    armCandidateSwitch,
    countWords,
    installMicAcquisitionCounter,
    loadRwtFixture,
    markRunOwnedAccountCanary,
    micAcquisitions,
    micAcquisitionSources,
    newDisposableEmail,
    nextStartEvidence,
    shortStopEvidence,
    nextStartRows,
    stopIfNextTakeUnproven,
    practiceAgainEvidence,
    OPEN_MIC_COMPARABLE_SAVE_TAKE_MS,
    practiceAgainRows,
    productMarkerRows,
    modelIdentityRow,
    acquisitionTimingRow,
    shareFeedbackRows,
    openProductsMenuInPlace,
    feedbackRetentionAfterDeletionRow,
    analyticsRows,
    savedSignalOf,
    analyticsThroughActions,
    humanObservation,
    normalisePhraseText,
    performCandidateSwitch,
    readSttIdentity,
    readCpuRuntime,
    receiptContentLeaks,
    resolveRunTarget,
    rwtLaunchArgs,
    rwtPreconditionFailures,
    sha256Hex,
    signUpDisposableAccount,
    suppressPageSnapshot,
    telemetryClassRows,
    canaryClaimRow,
    EntitlementTap,
    expectedReleaseSha,
    entitlementRow,
    runOwnedIdentityFailures,
    type RunTarget, readCoachingFailureReason, readCoachingFailureUi, settleCoachingReason, COACHING_REASON_UNKNOWN,
    sentVerdict,
    sentDetail,
    readbackSettlement,
    exactCountVerdict,
    backFromProgressRestoresSession,
    backFromProgressRows,
    firstTakeSavedExactlyOnce,
    coachingWordsAbsent,
    readCoachingPhrase,
    openMicCoachingRenderedRow,
    JOURNEY_STOPPED_ROW,
    RwtJourneyStopped,
    stopOnPrivateModelStartFailure,
} from './helpers/rwtJourney';
import { JourneyFeedbackFence } from './helpers/feedbackFence';
import { currentRunBinding } from './helpers/runBinding';
import {
    classifySavedCoaching, coachingParentVerdict, failureTelemetryBinding, coachingRequestBindingRow, coachingTelemetryVerdict, successDependentRow, takeExchangeEvidence,
    type CoachingParentVerdict,
} from './helpers/coachingExternal';
import { bindReadbackJourneys, takeStartedAfter, practiceArrivalVerdict, feedbackOutcomeVerdict } from './helpers/rwtOracles';
import { productFillerCount } from './helpers/rwtFillerOracle';
import { corpusRows, fillerAnnotationsOf, hesitationTotals } from './helpers/rwtFillerReference';
import { CoachingGenerationTap } from './helpers/coachingGenerationTap';
import { armOneCoachingProviderBoundary, singleCoachingProof } from './helpers/rwtSingleCoachingProof';
import { feedbackDiagnosticChainRow } from './helpers/coachingFeedbackAdapter';
import { armRepeatMicSource, disarmRepeatMicSource, repeatAudioOf } from './helpers/rwtRepeatMicSource';
import { RETENTION_ROW, observeCompletions, observeRetention, paceChangeVerdict, retentionSuccessionVerdict, savedEndingHeard, type RetentionObservation, type SavedPace } from './helpers/rwtRetentionSuccession';
import { J1_REPEAT_HOLD_MAX_MS, REPEAT_HOLD_MAX_MS } from './helpers/rwtSaveHold';
import { coachingTakeContractVerdict } from './helpers/rwtCoachingEvidence';
import { coachingPromptBindingRow, coachingRequestBudgetRow, createCoachingTakeCapture } from './helpers/rwtCoachingCollector';
import type { SavedOpenMicTake } from '../../frontend/src/services/review/savedNextAction';
import { expectedOpenMicNext, nextStepShownFor, readShownNext, renderedCoachingOf, shownNextAgrees, type ExpectedNext, type ShownNext } from './helpers/rwtShownNext';
import { LATE_COACHING_ROW, answerOrder, deferredLateCoachingSink, latestAnsweredAt, ownerSessionReader } from './helpers/rwtLateCoaching';
import { coachingSaveTiming, combineInterruptedClaims, interruptedTimingClaim, interruptedVisibleClaim, type Claim, type TimingObservation } from './helpers/rwtInterruptedTakeClaims';
import { journeyDocument, journeyDocumentFence, openFreshSessionInJourneyDocument, routeInJourneyDocument, stillInJourneyDocumentOn, unchangedDocument } from './helpers/rwtOnePageReview';
import { observeActive } from './helpers/rwtNumericActive';
import { openProductsItem } from './helpers/productsMenu';
import { shippedModelSite, trackModelReuse } from './helpers/modelReuseWitness';
import { COLD_SWITCH_ROW, readOwnedBriefRows, runColdSwitch, signedInAs } from './helpers/rwtColdSwitch';
import { DOWNLOAD_BAR_ROW, startBarRecorder } from './helpers/rwtDownloadBar';
import { OPEN_MIC_FIRST_SESSION_CONSENT_MODE, captureConsentGate, settleFixedConsentOnPractice, type CaptureConsentGate, type ChoiceClient } from './helpers/rwtPracticeConsent';
import {
    LEGACY_PHRASE, PROGRESS_FORMULA, REPEAT_METRIC_ROW, pressLinkage, repeatMetricPrerequisites, repeatMetricWordingVerdict,
    type PanelObservation, type ServerEvidence,
} from './helpers/repeatMetricWording';

/** #1811: each fence step is two or three service-role RPCs; bounded tightly so the declared finalizer worst case stays in budget. */
const FEEDBACK_FENCE_STEP_MS = 10_000;
const SUITE = 'open-mic-first-session';
/** Smoke item 2 (run 38654466793): the first take's save-time families the readback held as never received. */
const FIRST_TAKE_SAVE_FAMILIES = ['session_saved', 'transcript_authority', 'filler_measurement', 'model_attribution_receipt'] as const;
/** #1258: Stop plus the saved-candidate wait have 180 s inside; the page itself must answer well before this bound. */
const STOP_BOUND_MS = 240_000;
/**
 * #1258 (run 36930648785): every live-page read has its own bound. The deployed-live config sets no action timeout, so
 * an unbounded read of an element the page no longer renders waited forever — that was the reproduced "freeze".
 */
const LIVE_READ_TIMEOUT_MS = 15_000;
/** The whole after-Stop FillerBreakdown read: visible wait (60 s) + bounded row and stats reads, under one deadline. */
const BREAKDOWN_READ_BOUND_MS = 120_000;
/**
 * #1258 follow-up (run 36863804680 hung after the take began and wrote nothing): a Node-side deadline around the WHOLE
 * traced take → Stop window — trace start, the speech wait, the live reads and Stop — that fires whether or not the page
 * or browser answers. Its wanted and minimum-useful bounds come from `diagnosticWindowFor` (both include the worst-case
 * trace start; the wanted bound also the worst-case trace stop after Stop), and it is always short of the outer test timeout.
 */
const windowBounds = (speechSeconds: number) => diagnosticWindowFor(speechSeconds, {
    stopBoundMs: STOP_BOUND_MS, traceStartWorstCaseMs: TRACE_START_WORST_CASE_MS, traceStopWorstCaseMs: TRACE_STOP_WORST_CASE_MS,
});
/** Bound on the deadline collection: the trace stop (end + complete + cleanup, 3 × op bound) plus the page fence. */
const DEADLINE_COLLECTION_MS = 3 * TRACE_OP_TIMEOUT_MS + 30_000;
/** Kept free before the outer timeout: the deadline collection, then the receipt `finally` and account cleanup. */
const WINDOW_RESERVE_MS = DEADLINE_COLLECTION_MS + 60_000;
/** External process/resource sampling interval (#1258 PM 5932271540: modest, not profiling). */
const PROC_SAMPLE_MS = 5_000;
const JOURNEY = 'open_mic';
/** PO 2026-10-02: about 8-10 words per phrase is a SOFT target (the Edge contract's `wordTarget`), measured — never a failure. */
const COACHING_WORD_TARGET = 10;
/** #1258 (Codex r4188372867): ABOUT 8-10 words — a shorter phrase is not within the target. */
const COACHING_WORD_TARGET_MIN = 8;
/** Same phrase, ignoring case, spacing and trailing punctuation. */
const samePhrase = (a: string, b: string): boolean =>
    normalisePhraseText(a) !== '' && normalisePhraseText(a) === normalisePhraseText(b);
/** The words checked per key: spoken form → persisted `filler_counts` key (contracts/fillerCounts.ts). */
const FILLER_KEY: Record<string, string> = { um: 'um', uh: 'uh', ah: 'ah', 'you know': 'you_know' };
/**
 * The coachable headline counts the TRUE filler tier only (fillerWordUtils.isCoachableFillerKey: um/uh/ah for an
 * account with no custom words). "you know" counts in the headline too (PO 2026-12-23).
 */
const COACHABLE_KEYS = ['um', 'uh', 'ah', 'you_know'] as const;
const normaliseKey = (word: string): string => word.trim().toLowerCase().replace(/\s+/g, '_');
/** WebGPU runs need a GPU-capable runner; GitHub's hosted Linux runners have none. Declared, never inferred. */
const WEBGPU = process.env.RWT_WEBGPU === '1';

const OPEN_MIC_FIXTURE_KEY = 'open_mic_tts';
type OpenMicReview = { well: string; next: string; transcript: string | null; transcriptStatus: TranscriptReadStatus; provenance: CoachingProvenance;
    review: ReviewEvidence | null; noOutputReason: string | null };
/** J1.b's review packet (1-day artifact, synthetic fixture): `base` = input and output only; `judged` adds the lexical advisory take. */
function writeOpenMicReview(rubric: CoachingRubric, review: OpenMicReview, stage: 'base' | 'judged', receiptMeta: Record<string, unknown>): void {
    const rows = stage === 'judged' ? openMicAdvisoryRows(rubric, review, [], null, 'lexical_only') : [];
    writeCoachingReview(process.env.RWT_COACHING_REVIEW_DIR, coachingReviewRecord({
        suite: SUITE, release: expectedReleaseSha() || 'unknown', fixture: OPEN_MIC_FIXTURE_KEY, rubric,
        input: { well: review.well, next: review.next, labels: [], statuses: [], omission: 'PASS', transcript: review.transcript, transcriptStatus: review.transcriptStatus,
            provenance: review.provenance, review: review.review, noOutputReason: review.noOutputReason },
        questions: [], scores: null, rows, stage,
    }), (file, text) => writeFileSync(file, text, { mode: 0o600 }), undefined, receiptMeta);
}
const fixture = loadRwtFixture(OPEN_MIC_FIXTURE_KEY);
// J1.b pace proof (PO 2026-12-22): the save take B hears a ~1.25x faster copy of A's recording (a fast baseline), and the
// review's repeat take C a ~0.85x slower copy of the filler-free repeat (inside 130-150 wpm); both checksum-gated like A's.
const baselineFixture = loadRwtFixture('open_mic_save_fast_tts');
const baselineCoachingFixture = { key: baselineFixture.key, kind: baselineFixture.entry.kind,
    sha256: baselineFixture.entry.kind === 'synthetic' ? baselineFixture.entry.sha256 : undefined };
const repeatFixture = loadRwtFixture('open_mic_repeat_slow_tts');
/** C's clip's own words, read only to check that C's saved transcript ends where the clip ends (a boolean). */
const repeatSpokenText = String((repeatFixture.entry as { spokenText?: unknown }).spokenText ?? '');
/** C records until this long after its start (its 48 s clip ends inside it), within the C-only 60 s cap. */
const J1_REPEAT_TARGET_MS = 51_000;
/** J1.b D2: the scripted repeat recording C plays, as the coaching collector names it (synthetic, pinned). */
const repeatCoachingFixture = { key: repeatFixture.key, kind: repeatFixture.entry.kind,
    sha256: repeatFixture.entry.kind === 'synthetic' ? repeatFixture.entry.sha256 : undefined };
const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = SUPABASE_URL && SERVICE_ROLE
    ? createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;

test.use({
    permissions: ['microphone'],
    // Signup types a password into the page and, afterwards, the DOM holds transcript and coaching text: no trace,
    // video or screenshot, ever (same rule as the practice-loop journey).
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    launchOptions: { args: rwtLaunchArgs(fixture, { webgpu: WEBGPU }) },
});

/**
 * Harness parity, from the journey's DESIGN (not a run's count). AHT-01 records five takes, each with one Start press:
 *   1. the first take — `mic-download` on a cold first use ("Download to start speaking"), otherwise `mic-start`;
 *   2. the Practice-again pass from Analytics — `mic-start`;
 *   3. the completed review's Practice again — `verdict-practice-again`;
 *   4. the next Start — `mic-start`;
 *   5. J1.c's short Stop (Sam, 21 Nov) — `mic-start`, stopped inside the 5 s minimum: a no-save probe.
 * So: 5 presses in all; `mic-start` at most 4 (3 when the first take downloads), `mic-download` at most 1, `verdict-practice-again`
 * at most 1, and no Retry press. One completed session per save take (takes 1–4), none for the probe. The journey captures the
 * session ids of takes 1 and 2 (the comparison pair); takes 3 and 4 are proven by their own lease and the recorder. Takes 3 and
 * 4 are held past the product's 5 s save minimum before their Stop (`holdPastSaveMinimum`; live run 44955832135 stopped them
 * at ~2 s and both were discarded); take 5 stays the deliberate short Stop.
 */
const AHT01_START_PRESS_BUDGET = { total: 5, perControl: { 'mic-start': 4, 'mic-download': 1, 'verdict-practice-again': 1 } } as const;
const AHT01_DESIGNED_TAKES = 5;
const AHT01_DESIGNED_SAVES: readonly TakeSaveExpectation[] = Object.freeze(['saved', 'saved', 'uncaptured', 'uncaptured', 'probe'] as const);
/** The page-close step's own bound: each page close is itself bounded at 15 s inside it. */
const PARITY_CLOSE_STEP_MS = 60_000;
/** #1593 (live case 12): the journey's finalization must survive a test timeout — see `JourneyFinalizer`. */
const finalizer = new JourneyFinalizer();

test.describe('RWT — Open Mic first session @live', () => {
    let activeSampler: ProcessSampler | null = null;
    let activeTap: AnalyticsTap | null = null;
    let createdEmail = '';
    let capturedUid = '';
    // J1.a (#1835): the final consent readback, taken immediately before the first take's capture-capable call.
    let consentGate: CaptureConsentGate | null = null;
    const captureGate = (): CaptureConsentGate => {
        if (!consentGate) throw new Error('HOLD practice consent: not_settled');
        return consentGate;
    };
    // Nightly audit Dec 23 (J1.a negative control): the microphone stays closed from navigation until the FIRST capture-capable
    // click, read inside that click's own hook immediately before it (cold Download or ordinary Start). Written once.
    let noMicRowWritten = false;
    const noMicBeforeFirstCapture = async (page: Parameters<typeof micAcquisitions>[0], receipt: RwtReceipt): Promise<void> => {
        if (noMicRowWritten) return;
        noMicRowWritten = true;
        const opened = await micAcquisitions(page).then((l) => l.length, () => null);
        receipt.row('no mic on navigation', opened === 0 ? 'PASS' : opened === null ? 'HOLD' : 'FAIL',
            opened === 0 ? 'from reaching Open Mic until the first capture-capable click, the microphone did not open'
                : opened === null ? 'the microphone acquisition counter could not be read before the first capture-capable click'
                    : 'the microphone opened before any consent or Start',
            { acquisitionsBeforeConsent: opened, readAt: 'first-capture-click' });
    };
    let feedbackReportId: string | null = null;
    // #1811 (Sam, #1859 review): the run's feedback fence — confirmed open before the one feedback write, closed at the final
    // boundary, cleaned (fence-recorded reports only) after the account deletion and its retention proof.
    let feedbackFence: JourneyFeedbackFence | null = null;

    test.afterEach(async () => {
        // #1593 (Sam, #1662 RETURN control 1): the journey's ONE owned finalization (rows, account cleanup, receipt) — the
        // same memoized run the body's finally starts, so a test timeout still deletes the account and writes the receipt.
        try {
            await finalizer.drain();
        } finally {
            // Process-resource backstops for a body that failed before its finalization was registered; idempotent.
            activeSampler?.stop();
            activeSampler = null;
            // Smoke item 2 (PM 6182647952 §2): transport capture closes on every exit, including a body that threw.
            activeTap?.detachTransport();
            activeTap = null;
        }
        createdEmail = '';
        capturedUid = '';
        feedbackReportId = null;
        feedbackFence = null;
        noMicRowWritten = false;
    });

    test('a new person completes a first Open Mic session end to end', async ({ page, browser }, testInfo) => {
        test.setTimeout(1_500_000); // cold model acquisition + a 60 s take + coaching + Analytics + feedback
        const testStartedAt = Date.now();

        const preconditions = rwtPreconditionFailures();
        if (preconditions.length > 0) throw new Error(`HOLD preconditions: ${preconditions.join('; ')}`);
        // Refused authorization is a named HOLD before any navigation — never a model or product finding.
        const run: RunTarget = await resolveRunTarget(JOURNEY);

        const oneCoachingRequest = process.env.RWT_ONE_SAVED_COACHING_DIAGNOSTIC === '1';
        const receipt = new RwtReceipt(SUITE);
        receipt.forbid(SERVICE_ROLE);
        if (oneCoachingRequest) receipt.meta.coachingProofMode = 'one-first-request-diagnostic';
        receipt.meta.fixture = fixture.key;
        receipt.meta.repeatEntered = false;
        receipt.meta.fixtureKind = fixture.entry.kind;
        receipt.meta.fixtureSha256 = fixture.entry.kind === 'human' ? '(private)' : fixture.entry.sha256;
        receipt.meta.target = run.label;
        receipt.meta.webgpu = WEBGPU;
        // #1258: durable, content-free diagnostic evidence, written now and on every update (file + job log), so a hang
        // that never reaches the receipt below still leaves its classification behind.
        const diag = new DiagnosticRecord(SUITE, { release: expectedReleaseSha() });
        diag.update({ diag_window: 'not_entered' });
        const sampler = new ProcessSampler(diag, { suite: SUITE });
        activeSampler = sampler;
        // R3 (nightly audit Dec 23): a placeholder, not a check — recorded as meta, never a row. The selected model and any fallback
        // stay gating in 'model identity' (modelIdentityRow, rwtJourney.ts).
        receipt.meta.baseQ4Primary = 'not-selectable';

        const tap = new AnalyticsTap();
        tap.attach(page);
        activeTap = tap;
        // #1593 fail early: an unexpected failure, refusal or stall ends the journey in seconds, not at the timeout.
        const watch = armWatchdog({ page, tap, profile: watchProfileFor(SUITE), label: SUITE });
        const entitlement = new EntitlementTap();
        entitlement.attach(page);
        // #1258 (PM 6114590729): every coaching exchange at the request boundary — the ids the page sent and the Edge
        // function's own answer — held in memory for the diagnostic chain and the restricted synthetic artifact only.
        const generations = new CoachingGenerationTap();
        generations.attach(page);
        let permitFirstCoaching = true;
        if (oneCoachingRequest) {
            await armOneCoachingProviderBoundary(page, generations, { permit: () => permitFirstCoaching });
        }
        await installMicAcquisitionCounter(page);
        // Harness parity (PO route 2026-11-10): Cloud STT requests and Start presses on every page of this journey's context.
        const parity = new HarnessParityTap();
        await parity.attach(page.context());
        await armCandidateSwitch(page, run, MODEL_COMPARISON_AUTH_KEY);
        const coaching: { status: number | null; requests: number; reason: string | null; reasonRead: Promise<void> | null } = { status: null, requests: 0, reason: null, reasonRead: null };
        page.on('response', (response: Response) => {
            if (response.url().includes('/functions/v1/get-ai-suggestions') && response.request().method() === 'POST') {
                coaching.status = response.status();
                // #1258: a failed generation names its closed, content-free reason in the receipt. External proof is NOT read
                // from here (PM 6173420642 §3): it comes only from `generations`, the per-take request/response tuple.
                if (response.status() >= 400) coaching.reasonRead = readCoachingFailureReason(response).then((r) => { coaching.reason = r; });
                coaching.requests += 1; // runbook v12: Analytics must never request coaching again
            }
        });

        await suppressPageSnapshot(testInfo);

        let persistedId: string | null = null;
        /** #1258 (PM 6171519534): the parent coaching verdict, so the telemetry row can judge the failure path under EXTERNAL. */
        let coachingParentOutcome: CoachingParentVerdict | null = null;
        /** The first take's own diagnostic request id (from its request body), for binding its failure telemetry. */
        let coachingTakeRequestId: string | null = null;
        // The take's own generation count, snapshotted before the Practice-again pass records more takes.
        let generationsForTake: number | null = null;
        // Codex r4200925124: when the generation count was snapshotted — the end of its blind-beacon window.
        let generationsAt = 0;
        // #1532 Codex P1 r4124290575: sent-stream windows around each take's Start, so the takes are identified by the Start the
        // page sent (takeStartedAfter), independently of whether their saves arrive.
        let firstTakeFrom = 0;
        // #2175: node monotonic upper bound, across the first Practice navigation and actual live capture.
        // The existing rendered recording state is gated on stable real mic frames; this is NOT exact first-frame time.
        let firstPracticeAt: number | null = null;
        receipt.meta.firstPracticeToSpeakNowUpperBoundMs = null;
        receipt.meta.firstPracticeToSaveAckMs = null;
        receipt.meta.firstPracticeNetworkProfile = process.env.GITHUB_ACTIONS === 'true' ? 'hosted-default-unshaped' : 'local-default-unshaped';
        const markFirstPracticeCapture = () => {
            if (firstPracticeAt !== null && receipt.meta.firstPracticeToSpeakNowUpperBoundMs === null) {
                const elapsed = Math.round(performance.now() - firstPracticeAt);
                receipt.meta.firstPracticeToSpeakNowUpperBoundMs = elapsed;
                receipt.meta.firstPracticeTwoMinuteTarget = elapsed <= 120_000 ? 'met-upper-bound' : 'upper-bound-exceeded';
            }
        };
        let repeatWindow: [number, number] | null = null;
        let stoppedAt = 0;
        // Codex r4199883470: where the inventory step starts — blind beacons before it cannot carry its events.
        let inventoryFrom = 0;
        let transcriptDigest = ''; // compared in Node only; never written to the receipt
        // #36 (nightly audit Dec 23): take A's saved transcript as saved (undefined = never read) and the reopened detail's proof.
        let scriptRetentionSaved: unknown;
        let scriptRetentionReopened: ReopenedTranscript = 'unread';
        let transcriptCanonical = ''; // in memory only, for the PDF match; never written anywhere
        let claimed = false;
        // Coaching text, in memory only for the visible/saved/after-reload comparisons; never written anywhere.
        let shownWell = '';
        let shownNextState: ShownNext = { kind: 'none' };
        // J1.b evaluation packet (synthetic fixture only; advisory; to the 1-day review artifact, never the receipt).
        const openMicReviewRubric = openMicReviewRubricFor(OPEN_MIC_FIXTURE_KEY);
        let openMicReview: OpenMicReview | null = null;
        let savedWell = '';
        let savedNext = '';
        /** The one next step this take's saved row gives; 'unread' until the row is read. */
        let savedNextStep: ExpectedNext = 'unread';
        // The Practice-again pass's saved take: the coaching evidence's repeat take.
        let repeatSessionId: string | null = null;
        // J1.b D2: the review's repeat take C (B is `repeatSessionId`, the save take, kept for its existing rows).
        let repeatTakeId: string | null = null;
        let repeatRecordingAt: number | null = null;
        // J1.b: the interrupted (save) take's coaching row, taken inside the repeat's recording window and written later.
        const lateCoaching = deferredLateCoachingSink(receipt);
        // #2055 (#2106): the interrupted take is proven by two distinct claims (rwtInterruptedTakeClaims.ts). Product evidence is
        // read AS THE SIGNED-IN ACCOUNT (its own session token + the public anon key), never admin; no second tab, no goto.
        const ownerReadFor = (id: string) => ownerSessionReader(page, {
            url: SUPABASE_URL, anonKey: process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY ?? '',
            expectedUid: capturedUid ?? '', sessionId: id,
        });
        // Claim 1 (in the repeat's recording window) and the take it is about; claim 2 runs after the Stop, in this document.
        let interruptedId: string | null = null;
        let interruptedTiming: TimingObservation | null = null;
        let interruptedSave: ReturnType<typeof coachingSaveTiming> = { coachingSavedWithinMs: null, observedBeforeShortStop: null };
        // The admitted page's ONE document, minted once at the Practice-again step (after row 6's designed reload): every later
        // read, route and press stays in it (router moves only), and no helper mints again.
        let journeyDoc: string | null = null;
        // #2106 (Sam): the press fence — the last check inside each later press's readback, immediately before its click. A page
        // that no longer shows the journey's one document is never pressed: the stop is recorded once and the journey ends.
        const pressFence = (press: string): Promise<void> => journeyDocumentFence(page, journeyDoc, (where) => {
            receipt.row(JOURNEY_STOPPED_ROW, 'HOLD',
                `the journey's page became a new document before ${where}, so it was not pressed and the steps after it did not run`,
                { press: where, reason: 'journey_document_changed' });
            throw new RwtJourneyStopped(where);
        })(press);
        /** The Practice-again save-take duration actually used (undefined until that step runs). */
        let saveTakeMs: number | undefined;
        let coachingCapture: ReturnType<typeof createCoachingTakeCapture> | null = null;
        // J1.b D2 (PO 2026-12-20): the first take's saved coachable filler total, and B's retention read before C's save.
        let retentionBefore: RetentionObservation | null = null;
        // G10 (Dec 25): J1.d no longer runs here. It runs on its own run-owned account in its own nightly job
        // (rwt-j1-own-account.live.spec.ts), so a J1.a stop cannot leave it unrun. The named runner's admission record is still
        // read for one thing only: the run-owned email the runner recorded for J1.a's create.
        const j1dAdmission = j1dRunnerAdmission(process.env, (f) => readFileSync(f, 'utf8'));
        let signInOnShownForm: (() => Promise<void>) | null = null;
        // J1.c: what its take means for probe-save-isolation (a no-save probe only when the short Stop was exercised).
        let shortStopTake: ShortStopTake = 'not-started';
        // #1 (nightly audit Dec 23): 1 when the first take's failed coaching was retried once (its only extra request).
        let firstCoachingRetries = 0;
        // F9 (PO human test 24 Dec): the model downloads on the page and every worker, from before the cold first load to the first
        // Products → Focus Points at the end of J1 (rwtColdSwitch.ts). Network only; never stops the journey.
        let modelReuse: Awaited<ReturnType<typeof trackModelReuse>> | null = null;
        const finish = finalizer.once(async () => {
            // Sam, #1662 RETURN: every step is bounded and isolated, so the account cleanup and the receipt always run.
            const steps = new FinalizationSteps();
            // Clear transient synthetic content and prevent late observer writes before owned-account cleanup.
            await steps.step('coaching capture disposed', () => coachingCapture?.dispose());
            // #1258 R8/R9: wait (bounded) until the events the "sent" rows need are observed, before counting them.
            const observed = await steps.step('telemetry observed', () => tap.awaitObserved(page, { session_saved: 1, feedback_submit: 1 }));
            receipt.meta.finalTelemetryObserved = observed?.observed ?? false;
            // Codex P2 r4316425029: an event-specific wait returns at once when its events were decoded after the FIRST take,
            // so a lifecycle failure from the LAST take may still be queued — settle every attached page's own flush first.
            await steps.step('telemetry settle', () => tap.settleEveryPage((ms) => new Promise((resolve) => setTimeout(resolve, ms))));
            await steps.step('watchdog', () => watch.record(receipt));
            // #1593 (Sam 1792317800 §6): the WHOLE-SCENARIO coaching request count (maximum 4), from the same request-boundary
            // tap after a bounded settle of every sent exchange. Unanswered or unreadable stays HOLD — never a zero or the max.
            await steps.step('coaching settle', () => generations.settle(), FINALIZE_SETTLE_MS);
            if (!oneCoachingRequest) {
                // #1: one more on the first-take Try again path only (the take's own Retry, no new recording).
                await steps.step('coaching budget', () => coachingRequestBudgetRow(receipt, generations, { maximum: 4 + firstCoachingRetries }));
            }
            // #1258: stop sampling and carry the diagnostic record (content-free by construction) into the receipt.
            sampler.stop();
            activeSampler = null;
            await steps.step('diagnostics', () => { Object.assign(receipt.meta, diag.snapshot()); });
            let userJourneys: string[] = [];
            await steps.step('telemetry rows', () => {
                // ── Telemetry sent by this journey, for the PostHog readback ────────────────────────────────
                ({ userJourneys } = telemetryClassRows(receipt, tap, claimed));
                const telemetrySeen = tap.sent('session_saved').length > 0 && tap.sent('feedback_submit').length > 0;
                // The journey's capture ends here: outcome listeners are removed and any request still pending is unobservable.
                tap.detachTransport();
                const telemetryReceivedBy = ['session_after_open_mic', 'share_feedback'] as const;
                receipt.row('telemetry sent', atCheckpoint(receipt, sentVerdict(telemetrySeen, tap, stoppedAt), [
                    { step: 'session saved', seen: tap.sent('session_saved').length > 0 }, { step: 'feedback', seen: tap.sent('feedback_submit').length > 0 }]),
                    sentDetail('session_saved and feedback_submit left the page (sent, not yet received)', telemetrySeen, tap, stoppedAt, telemetryReceivedBy),
                    { sessionSaved: tap.sent('session_saved').length, feedbackSubmit: tap.sent('feedback_submit').length, ...readbackSettlement(telemetryReceivedBy, tap, stoppedAt),
                        // Smoke item 2 (PM 6182446740): each family's decoded request(s) and their HTTP outcome — diagnostic only.
                        ...tap.transportEvidence(takeStartedAfter(tap.events, firstTakeFrom, repeatWindow?.[0] ?? tap.events.length), FIRST_TAKE_SAVE_FAMILIES) });
                // #1258 (#1563 closure): the outcome telemetry must CORRELATE, not merely be sent — each Practice-again press
                // reached its intended route (same action_seq), and each Share Feedback attempt resolved (same submit_seq).
                // Sent here; received is the deployed PostHog readback. Closed enums and integers only.
                // A Blob beacon can hide these events from the tap (Codex P1 4219466523); the readback stage that runs the same
                // correlation on RECEIVED events then settles the row at finalization.
                const practiceArrival = practiceArrivalVerdict(tap.events);
                const practiceArrivalReceivedBy = ['practice_again'] as const;
                receipt.row('Practice again press → arrival (sent)', practiceArrival.verdict, practiceArrival.detail,
                    { ...practiceArrival.evidence, ...readbackSettlement(practiceArrivalReceivedBy, tap, stoppedAt) });
                const feedbackOutcome = feedbackOutcomeVerdict(tap.events);
                const feedbackOutcomeReceivedBy = ['share_feedback'] as const;
                receipt.row('feedback outcome (sent)', feedbackOutcome.verdict, feedbackOutcome.detail,
                    { ...feedbackOutcome.evidence, ...readbackSettlement(feedbackOutcomeReceivedBy, tap, stoppedAt) });
                // Coaching telemetry the page SENT. RECEIVED is proven by the PostHog readback of the declared
                // session_after_open_mic stage: its post-Stop chain requires a received stage_latency "review_rendered", which
                // the app emits only once a validated two-phrase review is on screen.
                const reviewRendered = tap.sent('stage_latency').filter((e) => e.stage === 'review_rendered').length;
                const coachingEvents = {
                    requested: tap.sent('practice_loop_review_requested').length,
                    completed: tap.sent('practice_loop_review_completed').length,
                    persisted: tap.sent('practice_loop_review_persisted').length,
                    rendered: tap.sent('practice_loop_review_rendered').length,
                    failed: tap.sent('practice_loop_review_failed').length,
                    reviewRenderedStage: reviewRendered,
                };
                const coachingSent = coachingEvents.completed > 0 && coachingEvents.persisted > 0 && coachingEvents.rendered > 0 && reviewRendered > 0;
                // #1258 (PM 6171519534 §5): under a PROVED external outage the failure path (requested + failed) must have left
                // the page instead; success events are never assumed.
                // PM 6173420642 §2: the failure outcome bound to THIS take's request id — never whole-run counts.
                const boundFailure = failureTelemetryBinding(tap.events, coachingTakeRequestId);
                // Codex P1 r4277621594 (PM 6182054477): the FIRST take's request, counted in the existing first-take window (closed
                // before Practice-again generates its own request) under the existing blind-beacon policy.
                const firstTakeRequestCount = generationsForTake ?? tap.sent('practice_loop_review_requested').length;
                const firstTakeRequestProof = exactCountVerdict(firstTakeRequestCount, 1, tap, stoppedAt, generationsForTake === null ? Date.now() : generationsAt);
                const coachingTelemetry = coachingTelemetryVerdict(coachingParentOutcome ?? { verdict: 'FAIL', detail: '', external: null },
                    boundFailure, sentVerdict(coachingSent, tap, stoppedAt),
                    coachingSent ? 'review completed, persisted and rendered left the page (sent; received is the session_after_open_mic readback)'
                        : sentDetail('a coaching outcome event did not leave the page', coachingSent, tap, stoppedAt),
                    firstTakeRequestProof);
                receipt.row('coaching telemetry sent', coachingTelemetry.verdict, coachingTelemetry.detail,
                    { ...coachingEvents, boundFailureOutcome: boundFailure, blindBeacons: tap.blindBeacons, firstTakeRequestCount, firstTakeRequestProof });
                // PM 2026-09-25 inventory decisions: these controls now send their own content-free events. SENT here;
                // RECEIVED is the deployed PostHog readback for this journey.
                const inventory = {
                    productsMenuOpened: tap.sent('products_menu_opened').length,
                    pdfDownloaded: tap.sent('session_pdf_downloaded').length,
                    savedReviewRevisited: tap.sent('saved_review_revisited').length,
                    reviewGenerationsRequested: tap.sent('practice_loop_review_requested').length,
                };
                const inventorySeen = inventory.productsMenuOpened > 0 && inventory.pdfDownloaded > 0 && inventory.savedReviewRevisited > 0;
                const inventoryReceivedBy = ['analytics_inventory', 'session_pdf_export'] as const;
                receipt.row('inventory events sent', atCheckpoint(receipt, sentVerdict(inventorySeen, tap, inventoryFrom), [
                    { step: 'Products menu opened in the session', seen: inventory.productsMenuOpened > 0 },
                    { step: 'session PDF', seen: inventory.pdfDownloaded > 0 && inventory.savedReviewRevisited > 0 }]),
                    sentDetail('products_menu_opened, session_pdf_downloaded and saved_review_revisited left the page (sent; received is qualified by the analytics_inventory stage in the recording journey and the session_pdf_export stage in the journey the PDF landed in)', inventorySeen, tap, inventoryFrom, inventoryReceivedBy),
                    { ...inventory, blindBeacons: tap.blindBeacons, ...readbackSettlement(inventoryReceivedBy, tap, inventoryFrom) });
                // Counted up to the Practice-again pass: that pass records its own take, which generates its own review.
                const generationsForFirstTake = generationsForTake ?? inventory.reviewGenerationsRequested;
                const generationVerdict = exactCountVerdict(generationsForFirstTake, 1 + firstCoachingRetries, tap, stoppedAt, generationsForTake === null ? Date.now() : generationsAt);
                receipt.row('revisit is not a generation', generationVerdict,
                    generationVerdict === 'PASS' ? 'one generated review for the take; the Analytics revisits added none'
                        : generationVerdict === 'HOLD' ? 'unproven: a PostHog beacon in the Stop-to-count window carried a body the browser does not expose (a second request could be hidden); no readback stage counts generation requests, so this row stays HOLD'
                            : 'the generation count is not exactly one for this take', { reviewGenerationsRequested: generationsForFirstTake, blindBeacons: tap.blindBeacons });
                // Page reload has no click event by PM decision; it is proven by the persistence rows ("reopen after reload",
                // "analytics detail shows both AI suggestions").
                // v12 preflight: first-use model download vs engine setup, from the app's own acquisition receipt.
                acquisitionTimingRow(receipt, tap, tap.journeyIds());
            });
            // Idempotent: capture also closes when a row above threw before the rows' own detach.
            tap.detachTransport();
            // Harness parity rows (catalog AHT-01: no-cloud-stt, start-press-budget, probe-save-isolation, owned-pages-closed), before the
            // account is deleted (the isolation read needs it). Budget: the catalog's AHT-01 minimum of 4 Starts plus 2 presses of headroom.
            // Separate bounded steps, rows only while each step is alive (no row after its bound or the seal), and the page close in
            // its own step so a slow or failed read can never skip it.
            await steps.step('harness parity counts', (alive) => {
                parity.noCloudSttRow(aliveReceipt(receipt, alive));
                parity.startPressRow(aliveReceipt(receipt, alive), AHT01_START_PRESS_BUDGET);
            });
            // J1.b: the advisory grounding take (lexical: this speech's content words, nothing invented) and the packet, to the
            // 1-day review artifact. No model step: this spec's Gate 3 envelope has no room for one. Never a result row.
            const review = openMicReview;
            if (openMicReviewRubric && review) {
                await steps.step('coaching review packet', (alive) => { writeOpenMicReview(openMicReviewRubric, review, 'judged', aliveReceipt(receipt, alive).meta); }, 5_000);
            }
            await steps.step('probe saves isolated', async (alive) => {
                // Takes 1–4 use normal Stop, including the two rapid restart checks: each must save once under its own lease, not
                // a fabricated no-save outcome (run 43214173919). The first two remain the comparison pair. Take 5 is J1.c's short
                // Stop: a no-save probe, but only when it was exercised; a slow Stop may have saved a normal take, so that is held.
                if (!admin) aliveReceipt(receipt, alive).row('probe saves isolated', 'HOLD', 'no server read is available in this run');
                else if (shortStopTake === 'unknown') aliveReceipt(receipt, alive).row('probe saves isolated', 'HOLD', 'J1.c\'s short Stop was not exercised, so whether its take may save is unknown');
                else await probeSaveIsolationRow(aliveReceipt(receipt, alive), admin as never, capturedUid, [persistedId, repeatSessionId], parity.takeBindings(), parity.leaseIds, AHT01_DESIGNED_TAKES, AHT01_DESIGNED_SAVES);
            });
            await steps.step('owned pages closed', (alive) => parity.ownedPagesClosedRow(aliveReceipt(receipt, alive)), PARITY_CLOSE_STEP_MS);
            // #1811: every owned page is closed, so no feedback write can still come from a page: close the fence (acknowledged).
            const fence = feedbackFence;
            if (fence) await steps.step('feedback fence close', async (alive) => { await fence.close(aliveReceipt(receipt, alive)); }, FEEDBACK_FENCE_STEP_MS);
            // Only the run-owned account is deleted (PM contract #1258 §3). The feedback report is retained by product policy
            // (user_issue_reports.user_id is SET NULL on account deletion), so retention is proven only after the account is
            // deleted (#1532 Codex P1 r4105978630).
            // Sam, #1662 RETURN on f527a033 (item 1): ONE owned deletion. With a report, the retention proof deletes through it;
            // the deletion's own settlement then decides the row — a stalled readback never deletes again, and with no report
            // (the body ended before Share Feedback) the account is still deleted, here and only here.
            if (capturedUid || createdEmail) {
                const cleanup = new OwnedCleanup(() => cleanupRunOwnedAccount({ admin: admin as never, capturedUid, createdEmail, runOwnedPrefix: RWT_ACCOUNT_PREFIX }));
                const report = feedbackReportId;
                await finalizeOwnedCleanup(steps, receipt, cleanup, report
                    ? (alive) => feedbackRetentionAfterDeletionRow(aliveReceipt(receipt, alive), admin as never, report, () => cleanup.run())
                    : undefined);
            }
            // #1811: AFTER the retention proof, delete exactly the fence-recorded reports and verify zero independently.
            if (fence) await steps.step('feedback fence cleanup', async (alive) => { await fence.cleanRow(aliveReceipt(receipt, alive)); }, FEEDBACK_FENCE_STEP_MS);
            // Last, so it covers every row above, including cleanup.
            await steps.step('receipt content check', () => {
                const leaks = receiptContentLeaks(receipt, [createdEmail, SERVICE_ROLE, shownWell, savedWell, savedNext].filter(Boolean));
                receipt.row('receipt content-free', leaks.length === 0 ? 'PASS' : 'FAIL', leaks.length === 0 ? 'no credential, email or coaching text in the receipt' : 'the receipt carried a forbidden value');
            });
            steps.report(receipt);
            receipt.write(testInfo, bindReadbackJourneys(tap.events, {
                recording: ['session_during', 'session_after_open_mic', 'analytics_inventory'],
                // #1593 (Sam 15:51): the repeat take is deliberately interrupted by the next take (rapid-repeat stress), so it
                // proves save + request + explicit supersession + no stale render — never a full render it cannot reach.
                repeatRecording: ['session_during', 'session_interrupted_repeat'],
                takes: {
                    first: takeStartedAfter(tap.events, firstTakeFrom, repeatWindow?.[0] ?? tap.events.length),
                    repeat: repeatWindow ? takeStartedAfter(tap.events, repeatWindow[0], repeatWindow[1]) : null,
                },
                feedback: true, pdfExport: true, practiceAgain: true,
                actionBindings: tap.actionBindings,
                actionCaptures: tap.actionCaptures,
                expectedReleaseSha: expectedReleaseSha(), expectedRunId: process.env.GITHUB_RUN_ID,
                expectedRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
            }),
                tap.trafficTypes(), userJourneys);
        });
        try {
            // ── Row 1 — sign up, then sign back in through the real form ────────────────────────────────
            await test.step('row 1 — sign up and sign in', async () => {
                await page.goto('/auth/signup');
                // Sam ruling 1 (Dec 24): this config launches with the HTTP cache off; the witness turns it off itself and records it.
                modelReuse = await trackModelReuse(page, shippedModelSite(new URL(page.url()).origin), { httpCache: 'disabled' });
                await expect(page.getByTestId('auth-form')).toBeVisible({ timeout: 30_000 });
                await requireApprovedSurface(page, receipt);
                createdEmail = newDisposableEmail('open-mic');
                receipt.forbid(createdEmail);
                // With the named runner's admission, the email is the lookup reference it recorded for J1.a's create.
                if (j1dAdmission.admitted) { createdEmail = j1dAdmission.lookupRef; receipt.forbid(createdEmail); }
                const signupStartedAt = Date.now();
                const account = await signUpDisposableAccount(page, createdEmail);
                capturedUid = account.uid;
                signInOnShownForm = account.signInOnShownForm;
                const identity = await runOwnedIdentityFailures(admin as never, capturedUid, createdEmail);
                if (identity.length > 0) throw new Error(`FAIL first-visit identity: ${identity.join('; ')}`);
                receipt.row('signup', 'PASS', 'fresh account created through the real form; UID, email and profile verified', { signupMs: account.signupMs });
                // J1.a (Sam on run 45014809858): the receipt establishes the 30-day trial itself, not only that Start was allowed.
                await trialGrantRow(receipt, admin as never, capturedUid, signupStartedAt);
                claimed = await markRunOwnedAccountCanary(admin as never, capturedUid, createdEmail, { syntheticFixture: fixture.entry.kind === 'synthetic', claudeJourney: 'J1.b' });
                receipt.meta.canaryClaim = claimed;
                const { signinMs } = await account.signOutAndSignIn();
                await canaryClaimRow(page, receipt, claimed);
                receipt.row('sign-in', 'PASS', 'signed out and back in through the real form', { signinMs });
            });

            // ── Row 2 — Open Mic, and the microphone stays closed on navigation ─────────────────────────
            await test.step('row 2 — reach Open Mic; no microphone on navigation', async () => {
                firstPracticeAt = performance.now();
                await page.goto('/practice');
                await expect(page.getByTestId('practice-root')).toBeVisible({ timeout: 60_000 });
                // #1835: saving and coaching stay off until the owner opts in, and an owner with no recorded choice is asked on
                // Practice. J1 reviews the take's saved transcript and its AI coaching, so THIS run's own fresh account answers the
                // prompt (Save: Yes, Coaching: Yes) as a user would, before anything else on the page; a prompt that does not settle
                // stops here. The owner's server row is read back again immediately before the first capture-capable call (row 3/4).
                const migrationFiles = (() => { try { return readdirSync(resolvePath(process.cwd(), 'backend/supabase/migrations')); } catch { return null; } })();
                const recordConsent = (status: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence: Record<string, string>) =>
                    receipt.row('practice privacy choice', status, detail, evidence);
                consentGate = null;
                const consent = await settleFixedConsentOnPractice({ page, client: admin as unknown as ChoiceClient, ownerId: capturedUid, migrationFiles,
                    mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record: recordConsent });
                consentGate = captureConsentGate({ consent, client: admin as unknown as ChoiceClient, ownerId: capturedUid,
                    mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record: recordConsent });
                const switched = await performCandidateSwitch(page, run, JOURNEY);
                receipt.meta.switchOutcome = switched;
                if (run.mode === 'switch' && switched !== 'ok') throw new Error(`HOLD candidate switch: ${switched}`);
                // The runbook's path: the header's Products → Open Mic (a client-side navigation, so the one-run
                // switch made on this /practice document still governs the take).
                await openProductsItem(page, 'open-mic');
                const reached = await page.waitForURL(/\/session/, { timeout: 45_000 }).then(() => true).catch(() => false);
                receipt.row('Products → Open Mic', reached ? 'PASS' : 'FAIL', reached ? 'the header Products menu opened Open Mic' : 'Products → Open Mic did not reach the session');
                if (!reached) throw new Error('FAIL Products → Open Mic');
                // Nightly audit Dec 23 (J1.a): no fixed wait here. "no mic on navigation" is read just before the first
                // capture-capable click (noMicBeforeFirstCapture below), a longer window that also covers model setup.
            });

            // ── Row 3 — first microphone use: model identity and acquisition time ───────────────────────
            let takeAlreadyRunning = false;
            firstTakeFrom = tap.events.length;
            // Sampling runs from model acquisition through Stop, so growth before the take is visible too.
            sampler.start(PROC_SAMPLE_MS);
            diag.mark('row3_entered');
            await test.step('row 3 — first microphone use and model acquisition', async () => {
                const began = Date.now();
                // PO human test 24 Dec ("progress bar shows user download status till 100%"): the bar on this cold first press, against
                // the witness's bytes (rwtDownloadBar.ts). Reads only; judged after the existing wait below.
                const bars = await startBarRecorder(page, modelReuse, { mode: 'open-mic' });
                await selectBenchmarkMode(page, 'private');
                // #1835 final readback (Sam, #1916): on a cold first use this helper itself presses Download to start speaking, which
                // captures, so it reads consent back inside that press, immediately before the click. A warm cache presses nothing here
                // and reads nothing back: the ordinary Start below then reads it back at its own click.
                const setup = await stopOnPrivateModelStartFailure(receipt, 'row 3 — first microphone use and model acquisition', () => preparePrivateModelIfPrompted(page, 900_000, { beforeClick: async () => { await noMicBeforeFirstCapture(page, receipt); await captureGate().confirm(); } }));
                takeAlreadyRunning = setup.recordingAlreadyStarted;
                if (takeAlreadyRunning) { captureGate().recordPass(); markFirstPracticeCapture(); }
                if (!takeAlreadyRunning) await waitForPrivateEngineReady(page, 600_000);
                const acquisitionMs = Date.now() - began;
                modelIdentityRow(receipt, run, await readSttIdentity(page), acquisitionMs, await readCpuRuntime(page));
                const bar = await bars.finish();
                receipt.row(DOWNLOAD_BAR_ROW, bar.verdict, bar.detail, bar.rowEvidence);
            });

            // Entitlement as the page received it, before the take writes anything (one ~50 s take + next Start).
            await entitlementRow(receipt, entitlement, 120);

            // ── Row 4 — the take ────────────────────────────────────────────────────────────────────────
            const liveDisplay: Record<string, number> = {};   // the per-word counts the person sees (after Stop: FillerBreakdown)
            const liveMarks: Record<string, number> = {};     // the highlighted words in the live transcript
            let duringTakeMarks: number | null = null;          // their total, evidence for the after-Stop highlight row
            let reviewMarks: string[] | null = null;            // after Stop: the review transcript's highlighted words (memory only)
            let afterStop: Awaited<ReturnType<typeof armAfterStopWatch>> | null = null;   // the draft and the finalizing time, from Stop to the save
            let breakdownRead: BreakdownRead | null = null;     // after Stop: the whole FillerBreakdown read (#5, #8)
            // #2 #6 (#2300): one bounded page read of the review's markers after Stop (null = unread → HOLD).
            let prAMarkers: { fillerRate: MarkerRead | null; pauses: MarkerRead | null; pausesUnavailable: MarkerRead | null; pausesReason: string | null;
                legend: { fillerCount: string | null; markCount: string | null; text: string | null } | null } | null = null;
            // Nightly audit Dec 24 (M2): the review's Pace (wpm), Fillers (at least) and length, once the page confirmed this save.
            let reviewNumbersA: ReviewNumbersRead | null = null;
            let liveReads: LiveReads | null = null;             // the pace shown while speaking, part-way and at the end
            // #1258 Stop-stall diagnostic: one content-free browser-level trace across the take and Stop (summary → meta and
            // the diagnostic record). Recording it is idempotent and bounded, so every exit path below may ask for it.
            let mainThreadTrace: MainThreadTrace | null = null;
            const recordTrace = async () => {
                if (!mainThreadTrace) return;
                const summary = await mainThreadTrace.stop();
                Object.assign(receipt.meta, summary);
                diag.update(summary);
            };
            diag.mark('row3_done');
            // #1549 Codex P1 r4157529415: never longer than the test has left; too little left → durable HOLD-shaped exit now.
            const windowBoundMs = requireWindowBudget(diag, {
                ...windowBounds(fixture.entry.speechSeconds),
                remainingMs: testInfo.timeout - (Date.now() - testStartedAt),
                reserveMs: WINDOW_RESERVE_MS,
            });
            try {
                await runBoundedWindow({
                    boundMs: windowBoundMs,
                    record: diag,
                    body: async () => {
                        const started = await MainThreadTrace.start(browser);
                        mainThreadTrace = started.trace;
                        receipt.meta.trace_state = started.trace_state;
                        receipt.meta.trace_cleanup = started.trace_cleanup;
                        diag.update({ trace_state: started.trace_state, trace_cleanup: started.trace_cleanup });
                        diag.mark('trace_start_settled');
                        await test.step('row 4 — speak the corpus', async () => {
                            if (!takeAlreadyRunning) {
                                // #1835 final readback (Sam, #1916), inside the ordinary Start immediately before its click (the model
                                // helper did not record): after the control wait, the reflex pause and the click guard.
                                await startBenchmarkRecording(page, SUITE, undefined, { beforeClick: async () => { await noMicBeforeFirstCapture(page, receipt); await captureGate().confirm(); } });
                                captureGate().recordPass();
                                markFirstPracticeCapture();
                            }
                            diag.mark('row4_take_running');
                            // Stop inside the fixture's 15 s trailing silence: all speech, and never a second loop of it.
                            const speakMs = Math.round((fixture.entry.speechSeconds + 4) * 1000);
                            const midMs = Math.round(speakMs * 0.6);
                            await page.waitForTimeout(midMs);
                            const mid = await page.evaluate(liveReadInPage, undefined).catch(() => null);
                            await page.waitForTimeout(speakMs - midMs);
                            const end = await page.evaluate(liveReadInPage, undefined).catch(() => null);
                            if (mid && end) liveReads = { midPace: mid.pace, endPace: end.pace, silentNotice: mid.silentNotice || end.silentNotice };
                            diag.mark('row4_speech_wait_done');
                            for (const text of await page.getByTestId('live-filler').allInnerTexts()) {
                                const key = normaliseKey(text.replace(/[^a-z\s]/gi, ''));
                                liveMarks[key] = (liveMarks[key] ?? 0) + 1;
                            }
                            diag.mark('row4_live_fillers_read');
                            // #37 (nightly audit Dec 23): the during-take highlights are evidence only; the row's verdict is the
                            // review's highlights per key after Stop against the saved counts (the fillers step below).
                            duringTakeMarks = Object.values(liveMarks).reduce((a, b) => a + b, 0);
                            // #1258: the during-state shows fillers only as transcript highlights (above). The per-word counts
                            // and the filler headline are read after Stop from FillerBreakdown, where the person sees them — the
                            // during-state badges and `filler-count-value` belonged to the retired FillerWordsCard.
                            diag.mark('row4_done');
                        });

                        // ── Row 5 — Stop ────────────────────────────────────────────────────────────────────
                        await test.step('row 5 — Stop', async () => {
                            afterStop = await armAfterStopWatch(page as never);
                            stoppedAt = Date.now();
                            diag.mark('row5_stop_entered');
                            // Bounded: whether Stop succeeds, rejects or hangs, the trace is recorded before the step continues or fails.
                            await boundedStopWithTrace(() => stopBenchmarkRecording(page, SUITE, 180_000), STOP_BOUND_MS, recordTrace);
                            diag.mark('row5_stop_settled');
                        });
                    },
                    onDeadlineBoundMs: DEADLINE_COLLECTION_MS,
                    onDeadline: async () => {
                        await recordTrace();
                        // Fence the abandoned window: closing the page rejects every page operation it is still awaiting.
                        await withDeadline(() => page.close(), 15_000);
                    },
                });
            } finally {
                // A Row-4 failure never reached Stop's own recording; ask once more (idempotent, bounded).
                await withDeadline(recordTrace, TRACE_STOP_WORST_CASE_MS);
                // The negative control's window never closed on a capture click: unobserved, never a PASS.
                if (!noMicRowWritten) {
                    noMicRowWritten = true;
                    receipt.row('no mic on navigation', 'HOLD', 'no capture-capable click was reached, so the no-microphone window was not observed',
                        { acquisitionsBeforeConsent: null, readAt: 'not-reached' });
                }
                // #1549 Codex P1 r4158574092: the process peaks describe the first-take window only — never coaching, PDF
                // or the repeat recording. The outer finally and afterEach remain the backstop for an earlier failure.
                sampler.stop();
            }

            // ── Row 5 — save, and coaching that arrives on its own ─────────────────────────────────────
            await test.step('row 5 — save and two coaching phrases', async () => {
                await waitForBenchmarkSaveCandidate(page, SUITE, 180_000);
                await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout: 120_000 });
                persistedId = await page.evaluate(() => document.documentElement.getAttribute('data-session-persisted-id'));
                if (persistedId && firstPracticeAt !== null) receipt.meta.firstPracticeToSaveAckMs = Math.round(performance.now() - firstPracticeAt);
                const saveMs = Date.now() - stoppedAt;
                // The watch samples every 200 ms, so its last look may predate the save by one sample.
                await page.waitForTimeout(400);
                const waited = afterStopVerdict(await afterStop?.read() ?? null);
                receipt.row(AFTER_STOP_ROW, waited.status, waited.detail, { leg: 'J1.a', reason: waited.reason });
                receipt.row('session saved', persistedId ? 'PASS' : 'FAIL', persistedId ? 'the take saved' : 'no persisted session id', { saveMs });
                if (!persistedId) return;
                // Saved EXACTLY once: this new account must hold one completed session, not a duplicate save.
                const { count: saved, error: savedErr } = await admin!.from('sessions').select('id', { count: 'exact', head: true })
                    .eq('user_id', capturedUid).eq('status', 'completed');
                if (savedErr) throw new Error(`saved-session count failed (fail closed): ${savedErr.code ?? 'unknown'}`);
                receipt.row('saved exactly once', saved === 1 ? 'PASS' : 'FAIL',
                    saved === 1 ? 'one completed session exists for this take' : 'the take was not saved exactly once', { completedSessions: saved ?? null });

                // #1258: the per-word counts and the headline the person sees after Stop (FillerBreakdown). The whole read
                // runs inside one outer deadline (#1550 Codex P1 r4161811889): a missing or stalled display leaves them
                // unset, so the filler rows below FAIL visibly instead of waiting.
                const breakdown = await readFillerBreakdown(page, {
                    boundMs: BREAKDOWN_READ_BOUND_MS, visibleTimeoutMs: 60_000, readTimeoutMs: LIVE_READ_TIMEOUT_MS, normaliseKey,
                });
                receipt.meta.fillerBreakdownRead = breakdown.state;
                breakdownRead = breakdown;
                if (breakdown.state === 'read') Object.assign(liveDisplay, breakdown.perWord);
                // #37: the review transcript's highlights after Stop, read once the breakdown is on screen (bounded; text stays here).
                reviewMarks = await readReviewFillerMarks(page, { boundMs: LIVE_READ_TIMEOUT_MS });
                // #2 #6 (#2300): the review's filler rate, pauses and run-shape legend, attributes and visible text in ONE page
                // read (no wait added: the breakdown above is already on screen). Bounded; a failed read stays null (HOLD).
                prAMarkers = await withDeadline(() => page.evaluate((ids) => {
                    const one = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                    const marker = (id: string) => { const n = one(id); return n ? { state: n.getAttribute('data-state'), value: n.getAttribute('data-value'),
                        reason: n.getAttribute('data-reason'), text: n.innerText } : null; };
                    const legend = one(ids.runShapeLegend);
                    return {
                        fillerRate: marker(ids.thisRunFillerRate), pauses: marker(ids.thisRunPauses), pausesUnavailable: marker(ids.thisRunPausesUnavailable),
                        pausesReason: one(ids.thisRunPausesReason)?.innerText ?? null,
                        legend: legend ? { fillerCount: legend.getAttribute('data-filler-count'), markCount: legend.getAttribute('data-mark-count'), text: legend.innerText } : null,
                    };
                }, { thisRunFillerRate: PR_A_MARKERS.thisRunFillerRate, thisRunPauses: PR_A_MARKERS.thisRunPauses,
                    thisRunPausesUnavailable: PR_A_MARKERS.thisRunPausesUnavailable, thisRunPausesReason: PR_A_MARKERS.thisRunPausesReason,
                    runShapeLegend: PR_A_MARKERS.runShapeLegend }), LIVE_READ_TIMEOUT_MS).then((r) => (r.kind === 'ok' ? r.value : null), () => null);
                // M2: the page confirms THIS take's save (a condition, bounded; usually already true), then one read of the numbers.
                await expect(page.locator('html')).toHaveAttribute('data-session-persisted-id', persistedId ?? '', { timeout: 30_000 }).catch(() => undefined);
                reviewNumbersA = await page.evaluate(readReviewNumbersInPage, undefined).catch(() => null);

                const card = page.getByTestId('ai-suggestions-card');
                const terminal = await expect.poll(async () => card.getAttribute('data-review-state', { timeout: LIVE_READ_TIMEOUT_MS }).catch(() => null), { timeout: 180_000 })
                    .toMatch(/^(ready|error|blocked)$/).then(() => true).catch(() => false);
                const state = await card.getAttribute('data-review-state', { timeout: LIVE_READ_TIMEOUT_MS }).catch(() => null);
                const coachingMs = Date.now() - stoppedAt;
                // The text is held in memory for the Node-side comparisons below and never written to the receipt.
                shownWell = await readCoachingPhrase(card, 'review-what-went-well');
                // PO 2026-12-23 (#40): ONE next step is shown: this take's own saved action, or the "no measured next step"
                // sentence. Judged against the saved row below, never by its own markers.
                shownNextState = await readShownNext(card);
                receipt.forbid(shownWell, shownNextState.kind === 'saved_action' && shownNextState.source === 'ai' ? shownNextState.title : '');
                // The model's own next step, from the saved row (fail closed): the quality rows below judge what the model
                // wrote at full strength, whether or not it is on screen.
                let modelNext = '';
                if (nextStepShownFor(shownNextState, persistedId)) {
                    const { data: early, error: earlyErr } = await admin!.from('sessions').select('ai_suggestions')
                        .eq('id', persistedId).eq('user_id', capturedUid).single();
                    if (earlyErr) throw new Error(`saved coaching read failed (fail closed): ${earlyErr.code ?? 'unknown'}`);
                    const step = (early?.ai_suggestions as { what_to_try_next?: unknown } | null)?.what_to_try_next;
                    modelNext = typeof step === 'string' ? step.trim() : '';
                    if (modelNext) receipt.forbid(modelNext);
                }
                const well = shownWell ? countWords(shownWell) : null;
                const next = modelNext ? countWords(modelNext) : null;
                const twoPhrases = state === 'ready' && well !== null && nextStepShownFor(shownNextState, persistedId) && next !== null;
                const inTarget = (n: number) => n >= COACHING_WORD_TARGET_MIN && n <= COACHING_WORD_TARGET;
                const withinTarget = twoPhrases && inTarget(well!) && inTarget(next!);
                // The reason is read before its row is written; a read still pending at the bound is UNKNOWN, never `null`.
                if (!(await settleCoachingReason(coaching.reasonRead))) coaching.reason = COACHING_REASON_UNKNOWN;
                // PM 6173420642 §3: THIS take's own exchange from the request-boundary tap, after a bounded wait for its body.
                // #1474 (Codex r4305107827, Sam 6243698211): read through the tap's own bounded settle; a 5 s cap read early.
                const takeExchanges = await generations.settledForSession(persistedId);
                const take = takeExchangeEvidence(takeExchanges);
                coachingTakeRequestId = take.diagnosticRequestId;
                // #1258 (PO 2026-10-14, PM 6171519534): a PROVED provider outage the app handled gracefully is EXTERNAL —
                // non-blocking, never PASS.
                const rendered = terminal && twoPhrases;
                const ui = rendered ? { unavailableShown: false, retryEnabled: false } : await readCoachingFailureUi(card);
                // Codex P1 r4277350691 (PM 6180758593): the save proof is re-read HERE, after the filler and coaching waits —
                // not the save-time count. This fresh run-owned account must hold exactly one completed session and it must be
                // this take's own row (the first take: Practice-again comes later). Missing/error/null/wrong id/duplicate can
                // never authorize EXTERNAL.
                const firstSave = rendered || !persistedId ? null : await firstTakeSavedExactlyOnce(admin! as never, capturedUid, persistedId);
                const coachingParent = coachingParentVerdict({
                    rendered,
                    evidence: take.evidence,
                    graceful: { savedTakeProven: firstSave?.proven ?? false, reviewState: state, ...ui, requestBoundToSession: take.unique },
                });
                coachingParentOutcome = coachingParent;
                openMicCoachingRenderedRow(receipt, { state, coaching, take, parent: coachingParent, rendered, ui, firstSave, coachingMs });
                // #1 (nightly audit Dec 23): when the first take's coaching settled on its error state for a cause NOT proved external
                // ('coaching rendered' is already FAIL above and stays FAIL), press that take's own Try again ONCE (no new recording)
                // and require ready + visible = saved. A proved provider outage (EXTERNAL) is never retried: the PO's rule keeps it
                // non-blocking, and its proof needs exactly one first-take request. Only this path may add one coaching request.
                if (!oneCoachingRequest && coachingParent.verdict === 'FAIL' && state === 'error' && ui.retryEnabled) {
                    firstCoachingRetries = 1;
                    const pressed = await card.getByTestId('ai-suggestions-retry').first().click({ timeout: LIVE_READ_TIMEOUT_MS }).then(() => true, () => false);
                    const ready = pressed && await expect.poll(async () => card.getAttribute('data-review-state', { timeout: LIVE_READ_TIMEOUT_MS }).catch(() => null), { timeout: 180_000 })
                        .toBe('ready').then(() => true, () => false);
                    const retryWell = ready ? await readCoachingPhrase(card, 'review-what-went-well') : '';
                    const retryNextState = ready ? await readShownNext(card) : ({ kind: 'none' } as ShownNext);
                    const { data: retrySaved, error: retrySavedErr } = await admin!.from('sessions').select('ai_suggestions,next_action_signal,wpm,duration,pause_metrics')
                        .eq('id', persistedId).eq('user_id', capturedUid).single();
                    const retryPair = retrySavedErr ? null : classifySavedCoaching(retrySaved?.ai_suggestions ?? null);
                    if (retryPair?.state === 'pair') receipt.forbid(retryPair.well, retryPair.next);
                    receipt.forbid(retryWell, retryNextState.kind === 'saved_action' && retryNextState.source === 'ai' ? retryNextState.title : '');
                    // #2300: the one step shown is this take's own saved action (or the "no measured next step" sentence), as on
                    // the first read; the AI's saved tip is shown only when it names the same saved target.
                    const retryExpected = retrySavedErr ? 'unread' as const : expectedOpenMicNext(retrySaved as SavedOpenMicTake | null);
                    const retryMatches = ready && retryPair?.state === 'pair' && samePhrase(retryWell, retryPair.well)
                        && shownNextAgrees(retryNextState, persistedId, retryPair.next, retryExpected);
                    receipt.row('first-take coaching Try again recovers', retryMatches ? 'PASS' : 'FAIL',
                        retryMatches ? 'after one Try again, the take\'s coaching rendered and both visible phrases equal the saved response'
                            : !pressed ? 'Try again could not be pressed on the first take\'s failed coaching'
                                : !ready ? 'one Try again did not bring the first take\'s coaching to ready'
                                    : 'after Try again, a visible phrase differs from the saved coaching response (or none was saved)',
                        { leg: 'J1.a', pressed, ready, savedPair: retryPair?.state ?? null });
                }
                // PO 2026-11-29 ("i need the same data for j1.b"): capture this first take's evaluation packet NOW (its transcript
                // expires when a later take saves), judged advisory-only after the timing-sensitive steps. Never a receipt row.
                // Review of #2015 (privacy): exact-text review packets only for the checksum-verified SYNTHETIC fixture.
                if (openMicReviewRubric && fixture.entry.kind === 'synthetic' && admin && persistedId) {
                    // Bounded and aborted (Sam on 343a8696); an unavailable transcript keeps the phrases and provenance (advisory HOLD).
                    // PR 2: a take with NO answer still leaves its packet (inputs, attempts, timing, "no output" with why).
                    const { transcript, status: transcriptStatus } = await readTakeTranscript(admin as never, persistedId, capturedUid);
                    const provenance = exchangeProvenance(takeExchanges, take);
                    openMicReview = { well: rendered ? shownWell : '', next: rendered ? modelNext : '', transcript, transcriptStatus, provenance, review: null,
                        noOutputReason: rendered ? null : take.unique ? (take.evidence.reason ?? `http_${take.evidence.httpStatus ?? 'unknown'}`) : `review_state_${state}` };
                    // Base packet first (review of #2015); the enrichment below can only add to it.
                    writeOpenMicReview(openMicReviewRubric, openMicReview, 'base', receipt.meta);
                    openMicReview = { ...openMicReview, review: await readReviewEvidence(admin as never, { userId: capturedUid, sessionId: persistedId, product: 'open_mic', runId: evidenceRunId(), provenance }) };
                    // The input and output are written NOW, before the advisory take (finalization overwrites with the judged copy).
                    writeOpenMicReview(openMicReviewRubric, openMicReview, 'base', receipt.meta);
                }
                // PM 6171519534 §4: request provenance is its own row on every path — never waived by an external outcome.
                const binding = coachingRequestBindingRow(generations, persistedId);
                receipt.row('coaching request bound to this take', binding.verdict, binding.detail, { requestBoundToSession: binding.bound });
                const distinct = twoPhrases && samePhrase(shownWell, modelNext) === false;
                // PO 2026-12-27: once a response is received, what it says is reviewed for quality and never fails or holds a row.
                const distinctRow = successDependentRow(coachingParent, passOnResponse(twoPhrases, {
                    verdict: distinct ? 'PASS' : twoPhrases ? 'FAIL' : 'HOLD',
                    detail: distinct ? 'the two phrases are different suggestions' : twoPhrases ? 'both headings show the same phrase' : 'no phrases to compare',
                }));
                receipt.row('coaching phrases distinct', distinctRow.verdict, distinctRow.detail);
                // M1/M2 (nightly audit Dec 23, PM): "coaching length" (a soft target that never FAILs) and "coaching within the
                // character ceiling" merge into "coaching visible = saved" below, which also proves each phrase is shown whole. The
                // hard 240-character ceiling stays the server's (get-ai-suggestions/index.test.ts); the soft target is evidence only.

                // The visible text must BE the saved coaching response, field for field (compared in Node only), and the ONE next
                // step must be the one this take's saved pace cue gives; the AI's own step is never shown by itself.
                const { data: savedRow, error: savedAiErr } = await admin!.from('sessions').select('ai_suggestions,next_action_signal,wpm,duration,pause_metrics')
                    .eq('id', persistedId).eq('user_id', capturedUid).single();
                if (savedAiErr) throw new Error(`saved coaching read failed (fail closed): ${savedAiErr.code ?? 'unknown'}`);
                const savedAi = (savedRow?.ai_suggestions ?? null) as { what_worked?: unknown; what_to_try_next?: unknown } | null;
                savedWell = typeof savedAi?.what_worked === 'string' ? savedAi.what_worked.trim() : '';
                savedNext = typeof savedAi?.what_to_try_next === 'string' ? savedAi.what_to_try_next.trim() : '';
                receipt.forbid(savedWell, savedNext);
                const wellMatches = savedWell !== '' && samePhrase(shownWell, savedWell);
                savedNextStep = expectedOpenMicNext(savedRow as SavedOpenMicTake | null);
                const nextMatches = savedNext !== '' && shownNextAgrees(shownNextState, persistedId, savedNext, savedNextStep);
                // Under EXTERNAL a saved coaching response must still be ABSENT: a pair saved for a failed request is ours, not
                // the provider's, so it is never waived (successDependentRow only replaces a row with no answer to compare).
                // Codex P1 r4276817126: only a NULL column is a confirmed absence; a malformed value is present (an app defect).
                const savedPresent = classifySavedCoaching(savedRow?.ai_suggestions ?? null).state !== 'absent';
                // Codex P1 r4277621600 (PM 6182054477): under EXTERNAL, nothing may be SHOWN either — read as a bounded tri-state
                // from the shared review-pair nodes; an unreadable read is never a confirmed absence.
                const visibleCoachingAbsent = coachingParent.verdict === 'EXTERNAL'
                    ? await coachingWordsAbsent(card)
                    : null;
                // M1/M2: each phrase is shown WHOLE — its text equals the saved phrase (above; a phrase cut short in its text FAILs)
                // and no phrase node is clipped on screen (innerText returns CSS-hidden text, so the box itself is read). #2300: the
                // AI's own step is never shown, so What went well is the one coaching phrase node; the one step shown is checked
                // for a cut-short AI tip only when it is the saved tip itself.
                const clip = coachingParent.verdict === 'EXTERNAL' ? null : coachingClipVerdict(await readCoachingClip(card), 1);
                const shownAiTip = shownNextState.kind === 'saved_action' && shownNextState.source === 'ai' ? shownNextState.title : '';
                const cutShort = (savedWell !== '' && cutShortOf(shownWell, savedWell, normalisePhraseText))
                    || (savedNext !== '' && shownAiTip !== '' && cutShortOf(shownAiTip, savedNext, normalisePhraseText));
                const textRow = coachingParent.verdict === 'EXTERNAL' && savedPresent
                    ? { verdict: 'FAIL' as const, detail: 'a coaching response was saved for a request whose provider was unavailable' }
                    : coachingParent.verdict === 'EXTERNAL' && visibleCoachingAbsent === false
                        ? { verdict: 'FAIL' as const, detail: 'a coaching phrase is visible but no coaching was saved for this take' }
                        : coachingParent.verdict === 'EXTERNAL' && visibleCoachingAbsent === null
                            ? { verdict: 'HOLD' as const, detail: 'whether a coaching phrase is visible could not be read, so its absence is unproven' }
                            : successDependentRow(coachingParent, {
                        verdict: wellMatches && nextMatches ? 'PASS' : twoPhrases ? 'FAIL' : 'HOLD',
                        detail: wellMatches && nextMatches ? `What went well equals the saved coaching response, and the one next step is ${savedNextStep === null ? 'the "no measured next step" sentence, as this take saved no measured action' : 'this take\'s own saved action'}`
                            : savedWell === '' || savedNext === '' ? 'the session row holds no complete saved coaching response'
                                : cutShort ? 'a visible phrase is cut short of the saved coaching response'
                                    : 'What went well differs from the saved response, or the next step shown is not the one this take\'s saved row gives',
                    });
                // Text equal and not EXTERNAL: the on-screen read decides. A clipped phrase FAILs; an unread box is HOLD, never PASS.
                const visibleRow = textRow.verdict !== 'PASS' || clip === null ? textRow
                    : clip.verdict === 'FAIL' ? { verdict: 'FAIL' as const, detail: 'a visible phrase equals the saved one but is clipped on screen (not shown whole)' }
                        : clip.verdict === 'HOLD' ? { verdict: 'HOLD' as const, detail: 'the visible coaching equals the saved response, but whether it is shown whole could not be read' }
                            : { verdict: 'PASS' as const, detail: `${textRow.detail}, shown whole` };
                receipt.row('coaching visible = saved', visibleRow.verdict, visibleRow.detail,
                    { wellMatchesSaved: wellMatches, nextMatchesSaved: nextMatches, savedResponsePresent: savedWell !== '' && savedNext !== '',
                        // The read above fails closed, so this is a CONFIRMED absence (Codex P1 r4276518654).
                        savedCoachingAbsent: !savedPresent, visibleCoachingAbsent,
                        // M1/M2 evidence: cut-short text, the on-screen clip read, the lengths and the soft 8-10-word target (never a verdict).
                        cutShort, shownWhole: clip ? clip.reason : null, phraseNodes: clip?.evidence.phraseNodes ?? null, clippedNodes: clip?.evidence.clippedNodes ?? null,
                        wellChars: (shownWell ?? '').length, nextChars: (modelNext ?? '').length, wellWords: well, nextWords: next, withinWordTarget: withinTarget });
                // #23 (R5): "What went well" carries the "AI coaching" label exactly when it shows the saved AI text (Open Mic: always
                // when one is saved). Same settled review, one page read; under EXTERNAL nothing AI is saved, so no label may show.
                const praise = praiseSourceVerdict({ read: await page.evaluate(praiseInPage, undefined).catch(() => null), savedAiWell: savedWell === '' ? null : savedWell, aiExpected: true });
                receipt.row('"What went well" is labelled AI coaching only for AI text', praise.status, praise.detail, { leg: 'J1.a', reason: praise.reason });
                // The same settled review and the same coaching answer: no further request is made.
                const improvementAdmin = admin as never;
                const of100 = outOf100Verdict({ takeDigest: persistedId ? improvementDigest(persistedId) : null, ownerDigest: capturedUid ? improvementDigest(capturedUid) : null,
                    after: await readAfterRecordingImprovement(page as never, { admin: improvementAdmin, takeId: persistedId, ownerUid: capturedUid }).catch(() => null),
                    pointsSaved: await transcriptPointsSaved(improvementAdmin, persistedId, capturedUid), expected: await expectedSessionImprovement(improvementAdmin, persistedId, capturedUid) });
                const of100Row = successDependentRow(coachingParent, { verdict: of100.status, detail: of100.detail });
                receipt.row('a coached take shows its score out of 100', of100Row.verdict, of100Row.detail, { leg: 'J1.a', reason: of100.reason });
                humanObservation(receipt, 'open_mic_coaching_relevant', 'Product 1 row 5', 'coaching is about this speech',
                    'each phrase relates to what was said in this take — not generic advice');

                const { data: authority, error } = await admin!.from('ai_suggestion_authority_receipts')
                    .select('session_id,provider_request_made').eq('session_id', persistedId).eq('user_id', capturedUid).maybeSingle();
                if (error) throw new Error(`coaching receipt query failed (fail closed): ${error.code ?? 'unknown'}`);
                // The success authority (written only when a pair is persisted) is inapplicable under EXTERNAL.
                const authorityRow = successDependentRow(coachingParent, {
                    verdict: authority?.provider_request_made ? 'PASS' : twoPhrases ? 'FAIL' : 'HOLD',
                    detail: authority ? 'the server recorded the provider request for this session' : 'no server receipt for this session',
                });
                receipt.row('coaching server receipt', authorityRow.verdict, authorityRow.detail);
            });

            // ── Row 4 (continued) — fillers: seen vs saved vs the corpus ────────────────────────────────
            stopAtCheckpoint(receipt, 'row 4 — fillers against the saved row and the corpus');
            await test.step('row 4 — fillers against the saved row and the corpus', async () => {
                if (!persistedId) { receipt.row('fillers', 'HOLD', 'no saved session to compare'); return; }
                const { data: row, error } = await admin!.from('sessions').select('filler_counts,transcript,total_words,duration,pause_metrics,wpm')
                    .eq('id', persistedId).eq('user_id', capturedUid).single();
                if (error) throw new Error(`session read failed (fail closed): ${error.code ?? 'unknown'}`);
                const counts = (row?.filler_counts ?? {}) as Record<string, number>;
                const transcript = String(row?.transcript ?? '');
                receipt.meta.transcriptWords = countWords(transcript);
                transcriptDigest = sha256Hex(transcript);
                transcriptCanonical = canonicalizeForLeakCheck(transcript);

                // Per word: what the transcript contains, what the live display showed, what was saved.
                for (const [spoken, key] of Object.entries(FILLER_KEY)) {
                    // #1258 F2: the product's own definition (variants included), the same recount the saved row came from.
                    const inTranscript = productFillerCount(transcript, key);
                    const marked = liveMarks[key] ?? 0;
                    const saved = counts[key] ?? 0;
                    // #1550 Codex P1 r4161436378: the review (FillerBreakdown) renders only COACHABLE keys. A discourse
                    // marker outside that set is counted and saved per key but never displayed there by design, so its
                    // display is not compared; transcript vs saved still is.
                    const rendered = (COACHABLE_KEYS as readonly string[]).includes(key);
                    const shown = rendered ? liveDisplay[key] ?? 0 : null;
                    const consistent = (!rendered || shown === saved) && saved === inTranscript;
                    receipt.row(`filler "${spoken}": transcript / display / saved`, consistent ? 'PASS' : 'FAIL',
                        consistent
                            ? rendered ? 'the transcript, the displayed breakdown and the saved count agree'
                                : 'the transcript and the saved count agree (a discourse marker: tracked, not shown in the review by design)'
                            : rendered && shown !== saved ? 'the count the person saw differs from the count saved (misleading display)'
                                : 'the saved count differs from the words in the saved transcript',
                        { transcript: inTranscript, liveHighlighted: marked, displayed: rendered ? shown : null, displayRendered: rendered, saved });
                }
                // Keys displayed that the saved row does not carry (or vice versa) are also a misleading display.
                const shownOnly = Object.keys(liveDisplay).filter((k) => (counts[k] ?? 0) !== liveDisplay[k]);
                receipt.row('filler display matches saved (all words)', shownOnly.length === 0 ? 'PASS' : 'FAIL',
                    shownOnly.length === 0 ? 'every displayed word count equals its saved count' : 'a displayed word count differs from its saved count',
                    { mismatchedWords: shownOnly.length });

                // The headline is every counted word: um + uh + ah + "you know" (PO 2026-12-23; COACHABLE_KEYS). #5 (nightly audit
                // Dec 23): the headline is the after-stats number alone; an empty state shown for a take that saved fillers is an
                // unverified zero (FAIL), read from its own data-evidence, never turned into 0.
                const coachable = COACHABLE_KEYS.reduce((sum, k) => sum + (counts[k] ?? 0), 0);
                const read = breakdownRead as BreakdownRead | null;
                const headline = fillerHeadlineVerdict({
                    read: read?.state === 'read' ? { headline: read.headline, emptyShown: read.emptyShown, emptyEvidence: read.emptyEvidence } : null,
                    coachable,
                    countRan: COACHABLE_KEYS.every((k) => k in counts),
                });
                // #2300's diagnostic, kept as evidence: the headline left out "you know", which is counted.
                const omitsYouKnow = read?.state === 'read' && (counts.you_know ?? 0) > 0 && read.headline === coachable - (counts.you_know ?? 0);
                receipt.row('coachable filler headline', headline.verdict, headline.detail,
                    { ...headline.evidence, reason: headline.reason, youKnowTracked: counts.you_know ?? 0, omitsYouKnow });
                // #8: the review's after-stats "N words" equals the saved total_words.
                const words = afterStatsWordsVerdict({ stats: read?.state === 'read' ? read.stats : null, savedTotalWords: row?.total_words });
                receipt.row(REVIEW_WORD_COUNT_ROW, words.verdict, words.detail, { ...words.evidence, reason: words.reason, leg: 'J1.a' });
                // #37: after Stop, the review transcript's highlights per key equal the saved um, uh, ah and "you know" counts; the
                // during-take highlights stay evidence.
                const highlights = reviewHighlightsVerdict({ marks: reviewMarks, savedFillerCounts: row?.filler_counts ?? null, duringTakeMarks });
                receipt.row(REVIEW_HIGHLIGHT_ROW, highlights.verdict, highlights.detail, { ...highlights.evidence, reason: highlights.reason, liveFillerMarks: duringTakeMarks });
                // #1258 R4: the advice never contradicts the saved count — no "cut your fillers" for a take with none. #40 (nightly
                // audit Dec 23): and, by the Edge prompt's own rule, neither the saved AI tip nor the one step shown is filler advice
                // (#2300's shownNextAgrees already proves the shown step is this take's own action).
                const fillerAdvice = fillerAdviceVerdict({ next: savedNext, savedFillerTotal: coachable });
                const shownStepText = shownNextState.kind === 'saved_action' ? shownNextState.title : '';
                const aNextStep = nextStepRuleVerdict({ take: 'A', steps: [shownStepText, savedNext], actionCode: null, paceRequired: false });
                // The step on screen is the app's own, so filler advice there still FAILs; the AI tip is reviewed for quality.
                const received = savedWell !== '' && savedNext !== '';
                const appStep = nextStepRuleVerdict({ take: 'A', steps: [shownStepText], actionCode: null, paceRequired: false });
                const aConsistent = passOnResponse(received && appStep.verdict !== 'FAIL', fillerAdvice.status === 'FAIL' || aNextStep.verdict === 'FAIL'
                    ? { verdict: 'FAIL' as const, detail: fillerAdvice.status === 'FAIL' ? fillerAdvice.detail : aNextStep.detail }
                    : fillerAdvice.status === 'HOLD' || aNextStep.verdict === 'HOLD'
                        ? { verdict: 'HOLD' as const, detail: fillerAdvice.status === 'HOLD' ? fillerAdvice.detail : aNextStep.detail }
                        : { verdict: 'PASS' as const, detail: 'the next step is not filler advice and is consistent with the saved count' });
                const fillerAdviceRow = coachingParentOutcome
                    ? successDependentRow(coachingParentOutcome, aConsistent)
                    : { verdict: 'HOLD' as const, detail: 'the coaching step did not settle' };
                receipt.row('coaching consistent with saved fillers', fillerAdviceRow.verdict, fillerAdviceRow.detail,
                    { savedCoachable: coachable, nextStepRule: aNextStep.reason });
                // Whether either phrase names something the speech does not hold is recorded for the quality review.
                const invented = passOnResponse(received, inventedDetailVerdict({ well: savedWell, next: savedNext,
                    sources: capturedUid ? await readDetailSources(admin as never, { userId: capturedUid, sessionId: persistedId, product: 'open_mic' }) : null }));
                const inventedRow = coachingParentOutcome ? successDependentRow(coachingParentOutcome, invented)
                    : { verdict: 'HOLD' as const, detail: 'the coaching step did not settle' };
                receipt.row(INVENTED_DETAIL_ROWS.first, inventedRow.verdict, inventedRow.detail, { leg: 'J1.a', ...invented.evidence });

                // #36 (nightly audit Dec 23): the saved transcript, as saved, for "known script retained" (written after the reopened
                // detail below, so a saved/reopened mismatch FAILs it too). A non-string is an unavailable transcript (HOLD).
                scriptRetentionSaved = typeof row?.transcript === 'string' ? row.transcript : null;

                // ── #2 (#2300) the review's filler rate and pauses = the saved row (visible = saved at #2300's one decimal; unknown
                // shows a reason or no row, never 0); #6 the run-shape legend's counts = the saved counted fillers (count only). ──
                {
                    const mk = prAMarkers as typeof prAMarkers;
                    const savedCounted = countedFillerTotal(row?.filler_counts ?? null, COACHABLE_KEYS);
                    // #2300 (SessionOverhaulView.tsx reviewFillerCount): a rate only for a claimable count (a 0 only when the count ran),
                    // over the SAVED duration (calculateRatePerMinute, one decimal).
                    const savedRate = savedRatePerMinute(savedCounted, row?.duration);
                    // #2300 (resolveReviewPauses): transition + extended pauses from a complete snapshot, per minute of the part
                    // of the take they were measured over.
                    const pauses = savedPauseCount(row?.pause_metrics ?? null);
                    const savedPauses = pauses.kind === 'all_zero' ? 'all_zero' as const
                        : pauses.kind === 'measured' ? savedRatePerMinute(pauses.count, savedPauseSeconds(row?.pause_metrics ?? null, row?.duration)?.seconds) : null;
                    const measures = worstDraft([
                        fillerRateVerdict({ cardRead: mk !== null, marker: mk?.fillerRate ?? null, saved: savedRate }),
                        thisRunPausesVerdict({ read: mk !== null, measured: mk?.pauses ?? null, unavailable: mk?.pausesUnavailable ?? null,
                            reasonText: mk?.pausesReason ?? null, saved: savedPauses }),
                    ]);
                    receipt.row('review measures = saved', measures.verdict,
                        measures.verdict === 'PASS' ? 'the review\'s filler rate and pauses equal the saved row as shown; unknown values show a reason or no rate'
                            : `a review measure is not the saved value (${measures.reason})`, { leg: 'J1.a', reason: measures.reason });
                    const legend = runShapeLegendVerdict({ read: mk !== null, fillerCount: mk?.legend?.fillerCount ?? null, markCount: mk?.legend?.markCount ?? null,
                        text: mk?.legend?.text ?? null, savedCounted });
                    // M2 (R1): Pace = round(saved wpm), Fillers (at least) = the saved four-key count, length = formatTimer(saved duration).
                    const reviewed = reviewNumbersVerdict({ read: reviewNumbersA, savedId: persistedId, saved: row });
                    // The pace shown while speaking is judged against the same saved pace.
                    const numbersA = reviewed.status === 'PASS' ? livePaceVerdict({ live: liveReads as LiveReads | null, savedWpm: row?.wpm }) : reviewed;
                    receipt.row('review pace, fillers and length = saved', numbersA.status, numbersA.status === 'PASS'
                        ? 'the review shows the saved pace, counted fillers and length, and the pace shown while speaking agreed' : `a review number is not the saved value (${numbersA.reason})`,
                        { leg: 'J1.a', reason: numbersA.reason });
                    receipt.row('run shape legend = saved fillers', legend.verdict,
                        legend.verdict === 'PASS' ? 'the run-shape legend counts each saved counted filler once, and marks each once'
                            : `the run-shape legend is not the saved fillers (${legend.reason})`, { leg: 'J1.a', ...legend.evidence, reason: legend.reason });
                }

                // Against the corpus (APP-G1h, Sam 1792982426.848739 / 1792984801.229109). The independent reference aligns each
                // scripted hesitation to its unique anchor, over every declared key (expected 0 where the corpus has none). PO
                // 2026-11-11: no exemptions for um, uh or ah. Every word, "uh" included, gets a row; a substitution, omission or
                // insertion FAILs; a missing, repeated or contested anchor HOLDs. The human "uh" observation stays as a separate
                // named row. Rows carry classes and counts only; the hesitation total is informational and never sets a verdict.
                const corpus = fixture.entry.groundTruthFillers ?? {};
                const totals = hesitationTotals(transcript, corpus);
                if (fixture.entry.kind === 'synthetic' && corpus.uh !== undefined) {
                    // Synthetic audio cannot prove "uh"; the human-spoken take is the acceptance check (runbook row 4).
                    humanObservation(receipt, 'open_mic_uh_detected', 'Product 1 row 4', 'spoken "uh" detected and saved (human speech)',
                        `every spoken "uh" (${corpus.uh}) is marked live and saved`);
                }
                for (const row of corpusRows(corpus, transcript, fillerAnnotationsOf(fixture.entry), fixture.entry.kind)) {
                    receipt.row(`filler "${row.word}" vs corpus`, row.verdict, row.detail,
                        { ...row.evidence, leg: 'J1.a', hesitationTotalExpected: totals.expected, hesitationTotalTranscript: totals.transcript });
                }
                // R2 (nightly audit Dec 23): "filler count reference vs product" is two pure functions from the test checkout, so it
                // is a unit test (tests/unit/rwtFillerReference1258.test.ts, FAILs on counter drift), not a live row. The live
                // displayed-vs-saved count rows above ("transcript / display / saved", "filler display matches saved") stay.
            });

            stopAtCheckpoint(receipt, 'Products menu opened on the session page (inventory, recording journey)');
            await test.step('Products menu opened on the session page (inventory, recording journey)', async () => {
                inventoryFrom = Date.now();
                // #1532 Codex P1 r4121232419: emitted inside the recording journey (a product route; nothing navigates), where the
                // analytics_inventory stage proves it was received.
                const opened = await openProductsMenuInPlace(page);
                receipt.row('Products menu opened in the session', opened ? 'PASS' : 'FAIL',
                    opened ? 'the header Products menu opened and closed on the session page' : 'the header Products menu could not be opened on the session page');
            });

            // ── #1258 D1 (PO 2026-10-09) — Progress → browser Back restores THIS saved session, with its review ─────────────
            stopAtCheckpoint(receipt, 'Back from Progress restores the saved session');
            await test.step('Back from Progress restores the saved session', async () => {
                if (!persistedId) { receipt.row('Back from Progress restores the session', 'HOLD', 'no saved session'); return; }
                const savedCoaching = savedWell !== '' && savedNext !== '' ? { well: savedWell, next: savedNext, nextStep: savedNextStep } : undefined;
                const before = coaching.requests;
                const back = await backFromProgressRestoresSession(page, persistedId, savedCoaching);
                backFromProgressRows(receipt, back, savedCoaching !== undefined, before, coaching.requests);
            });

            // ── Row 6 — Analytics through the on-screen action; a PDF that carries the saved transcript ─
            stopAtCheckpoint(receipt, 'row 6 — Analytics action, PDF, session detail and reload');
            await test.step('row 6 — Analytics action, PDF, session detail and reload', async () => {
                if (!persistedId) { receipt.row('analytics', 'HOLD', 'no saved session'); return; }
                // With a complete saved response, the detail must also show both suggestions before and after its reload.
                const savedCoaching = savedWell !== '' && savedNext !== '' ? { well: savedWell, next: savedNext, nextStep: savedNextStep } : undefined;
                // #1258 (PM 6175763509 §2): under a proved EXTERNAL outage `analyticsRows` writes every coaching-dependent row as
                // not exercised; otherwise a missing saved pair is the existing HOLD.
                const externalCoaching = coachingParentOutcome?.verdict === 'EXTERNAL';
                if (!savedCoaching && !externalCoaching) receipt.row('analytics detail shows both AI suggestions', 'HOLD', 'no saved coaching response to look for');
                let pdfAttempted = false;
                const downloadPdf = async (): Promise<void> => {
                    pdfAttempted = true;
                    // v12 row 6 order (PM RETURN 5870036039): after the detail's reload, the person returns with the detail's own
                    // "Back to Dashboard" control and downloads THIS session's PDF from the list. The reload minted a new journey;
                    // the session_pdf_export stage is bound to wherever session_pdf_downloaded actually lands (pdfExport binding).
                    const back = page.getByRole('link', { name: 'Back to Dashboard' });
                    // #1548: "Back to Dashboard" lands on exactly the canonical /progress list.
                    const returned = await back.click({ timeout: 20_000 }).then(() => page.waitForURL((url) => url.pathname === '/progress', { timeout: 30_000 }))
                        .then(() => true).catch(() => false);
                    if (!returned) { receipt.row('session PDF', 'FAIL', 'the detail\'s Back to Dashboard control did not return to the Analytics list'); return; }
                    const button = page.getByTestId(`download-pdf-btn-${persistedId}`).or(page.getByTestId(`download-pdf-btn-mobile-${persistedId}`)).first();
                    const offered = await button.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true).catch(() => false);
                    if (!offered) { receipt.row('session PDF', 'FAIL', 'no PDF download offered for this session'); return; }
                    await tap.captureActionBindingSettled(page, 'session_pdf_export', expectedReleaseSha(), process.env.GITHUB_RUN_ID ?? '', process.env.GITHUB_RUN_ATTEMPT ?? '');
                    // Outside every uploaded path (#1532 Codex P1 r4126003354): a killed run skips `finally`.
                    const transient = transientPrivateDir('pdf');
                    const file = transient.file('rwt-session.pdf');
                    try {
                        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button.click()]);
                        await download.saveAs(file);
                        const text = await extractPdfText(file).catch(() => '');
                        // The saved transcript, canonicalized (case, spacing, punctuation, split text runs), must be in the
                        // PDF. Compared in Node only; neither text reaches the receipt or any artifact.
                        const carries = transcriptCanonical !== '' && canonicalizeForLeakCheck(text).includes(transcriptCanonical);
                        const plainName = pdfFileNameIsPlain(download.suggestedFilename());
                        receipt.row('session PDF', carries && plainName ? 'PASS' : 'FAIL',
                            carries && !plainName ? 'the PDF file name is not the plain numbered one' : carries ? 'the exported PDF contains the saved session transcript' : text.trim() ? 'the PDF does not contain the saved transcript' : 'the PDF did not open or has no text',
                            { pdfWords: countWords(text) });
                    } finally {
                        transient.remove(); // holds transcript text; removed on success and failure
                    }
                };
                const requestsBeforeAnalytics = coaching.requests;
                // Open Mic evidence is the stored delivery measurement ("6.2 filler words a minute, above your target").
                const analytics = await analyticsThroughActions(page, persistedId, transcriptDigest, savedCoaching, /\ba minute\b/i, downloadPdf);
                scriptRetentionReopened = reopenedTranscriptOf(analytics);
                const savedSignal = admin && persistedId && capturedUid
                    ? await Promise.resolve(admin.from('sessions').select('next_action_signal').eq('id', persistedId).eq('user_id', capturedUid).maybeSingle()).catch(() => null) : null;
                analyticsRows(receipt, analytics, externalCoaching, savedSignalOf(savedSignal));
                receipt.row('Analytics generates no coaching', coaching.requests === requestsBeforeAnalytics ? 'PASS' : 'FAIL',
                    coaching.requests === requestsBeforeAnalytics ? 'opening and reloading Analytics requested no new review'
                        : 'Analytics requested coaching again (regeneration / quota)',
                    { coachingRequestsBefore: requestsBeforeAnalytics, coachingRequestsAfter: coaching.requests });
                // Fail closed: the PDF is attempted only after the detail and its reload; never reaching them is a FAIL row, not a missing one.
                if (!pdfAttempted) receipt.row('session PDF', 'FAIL', 'the saved session was not reached in Analytics, so no PDF was attempted');
            });

            // ── #36 (nightly audit Dec 23) — known script retained: take A's saved transcript against the pinned OPEN_MIC script ─
            // (the PM's rule: LCS retention >= 0.90 of the non-filler words, opening/middle/tail anchors, no duplicate credit or padding,
            // and the reopened detail equal to the saved text). Counts only; HOLD only without a pinned script or a saved transcript.
            stopAtCheckpoint(receipt, 'row 4 (continued) — known script retained, saved and reopened');
            await test.step('row 4 (continued) — known script retained, saved and reopened', async () => {
                const retained = scriptRetentionVerdict(pinnedScriptFor(fixture.entry), scriptRetentionSaved, scriptRetentionReopened);
                const e = retained.evidence;
                receipt.row(SCRIPT_RETENTION_ROW, retained.verdict,
                    retained.verdict === 'PASS' ? `the saved transcript keeps ${e.retained} of the pinned script's words in order, with its opening, middle and tail`
                        : retained.reason === 'saved-reopened-mismatch' ? 'the reopened transcript differs from the saved one'
                            : retained.reason === 'anchor-missing' ? `a known segment of the pinned script is missing from the saved transcript (${e.retained} kept)`
                                : retained.reason === 'duplicated-segment' ? `a stretch of the pinned script is repeated in the saved transcript (${e.retained} kept)`
                                    : retained.reason === 'too-few-words-kept' ? `the saved transcript keeps only ${e.retained} of the pinned script's words (minimum 90%)`
                                        : retained.reason === 'no-pinned-script' ? 'this fixture has no pinned script to compare' : 'the saved transcript was not available',
                    { ...e, reason: retained.reason, leg: 'J1.a' });
            });

            // ── Row 7 — Share feedback — AFTER Analytics, in the PO's manual v12 order (PM RETURN 5870036039). The row-6 reload
            // minted a new journey, so feedback is bound and qualified there for its own stages (share_feedback); the recording
            // journey keeps the take, the Products menu and the first saved-review revisit; the PDF binds where it lands. ───────────────────────────
            stopAtCheckpoint(receipt, 'row 7 — share feedback');
            await test.step('row 7 — share feedback', async () => {
                // #1811: no feedback write without a confirmed-open fence for this run-owned account.
                feedbackFence = new JourneyFeedbackFence(admin as never, 'AHT-01', 1);
                if (admin) await feedbackFence.open(capturedUid, currentRunBinding());
                feedbackFence.openRow(receipt);
                if (!feedbackFence.writable) {
                    receipt.row('feedback', 'HOLD', 'no confirmed feedback fence for this run, so no feedback was written');
                    return;
                }
                feedbackReportId = await shareFeedbackRows(page, receipt, admin as never, capturedUid, tap, persistedId);
            });

            // ── Row 7 (continued) — the stored report resolves to the exact coaching request (#1589 → #1590, PM 6114590729).
            // The request → session binding is the request the page SENT for the saved take; the stored link is the report's
            // metadata.coaching_diagnostic_ref. Closed reason codes only leave this step. ─────────────────────────────────
            stopAtCheckpoint(receipt, 'row 7 — feedback diagnostic chain');
            await test.step('row 7 — feedback diagnostic chain', async () => {
                await generations.settle();
                await feedbackDiagnosticChainRow({
                    receipt, admin: admin as never, userId: capturedUid, reportId: feedbackReportId, currentSessionId: persistedId,
                    exchanges: generations.exchanges, observedEvents: tap.events, product: 'open_mic',
                });
            });

            // ── The next Start is not held behind the Progress evaluation (#1471) ───────────────────────
            // ── Progress: the saved session was evaluated and owes nothing (#1471 / #1521) ─────────────
            stopAtCheckpoint(receipt, 'Progress evaluation recorded; nothing owed');
            await test.step('Progress evaluation recorded; nothing owed', async () => {
                if (!persistedId) { receipt.row('Progress evaluation', 'HOLD', 'no saved session'); return; }
                // Recorded at save or by the page's bounded retry; before #1521 a current-shape save failed with 23502.
                const evaluated = await expect.poll(async () => {
                    const { count, error } = await admin!.from('session_progress_evaluations')
                        .select('session_id', { count: 'exact', head: true })
                        .eq('session_id', persistedId).eq('user_id', capturedUid);
                    if (error) throw new Error(`evaluation query failed (fail closed): ${error.code ?? 'unknown'}`);
                    return count ?? 0;
                }, { timeout: 90_000 }).toBe(1).then(() => true).catch(() => false);
                receipt.row('Progress evaluation', evaluated ? 'PASS' : 'FAIL',
                    evaluated ? 'the saved session has exactly one Progress evaluation' : 'the saved session was not evaluated');
                // The same predicate get_progress_obligations uses: a completed session of this account with no evaluation.
                const { data: completed, error: cErr } = await admin!.from('sessions').select('id')
                    .eq('user_id', capturedUid).eq('status', 'completed');
                if (cErr) throw new Error(`completed-session query failed (fail closed): ${cErr.code ?? 'unknown'}`);
                const { data: rows, error: eErr } = await admin!.from('session_progress_evaluations').select('session_id')
                    .eq('user_id', capturedUid);
                if (eErr) throw new Error(`evaluation list failed (fail closed): ${eErr.code ?? 'unknown'}`);
                const done = new Set((rows ?? []).map((r) => r.session_id as string));
                const owed = (completed ?? []).filter((r) => !done.has(r.id as string)).length;
                receipt.row('Progress debt', owed === 0 ? 'PASS' : 'FAIL',
                    owed === 0 ? 'no completed session is still owed an evaluation' : 'a completed session is still owed an evaluation', { owed });
            });

            if (oneCoachingRequest) {
                // The first take has traversed the normal application, prompt, save, Back and Analytics controls.
                // Keep the real practice/save/Stop path below. Later coaching POSTs are blocked before network.
                // This diagnostic is not a substitute for the current required legacy receipt.
                await generations.settle();
                const proof = singleCoachingProof({ takeId: persistedId, product: 'open_mic',
                    browserPosts: generations.sentCount, exchanges: generations.exchanges });
                const passes = (step: string) => receipt.rows.some((row) => row.step === step && row.verdict === 'PASS');
                const appOwned = ['session saved', 'saved exactly once', 'coaching request bound to this take',
                    'Back requests no coaching', 'Analytics generates no coaching'].every(passes);
                receipt.row('J1.b single first-take provider proof', proof.status !== 'PASS' ? proof.status : !appOwned ? 'HOLD' : 'PASS',
                    !appOwned ? 'the exact take, save-once or no-extra-generation app evidence was incomplete'
                        : 'the app-owned proof and one exact take-bound provider exchange were observed; coaching outcome is judged separately',
                    { reason: proof.reason, browserPosts: proof.browserPosts, pendingPosts: proof.pendingPosts, providerAttempts: proof.providerAttempts });
                permitFirstCoaching = false;
            }

            // ── Practice again through the rendered controls: Analytics → take → the review's own repeat (#1533) ───
            stopAtCheckpoint(receipt, 'Practice again — Analytics action, then the completed review\'s repeat action');
            // From here J1.b has begun. A selected nightly reads this, never a missing row, to say that J1.b was not entered.
            receipt.meta.repeatEntered = true;
            await test.step('Practice again — Analytics action, then the completed review\'s repeat action', async () => {
                generationsForTake = tap.sent('practice_loop_review_requested').length;
                generationsAt = Date.now();
                journeyDoc = await journeyDocument(page);
                if (!persistedId) {
                    practiceAgainRows(receipt, 'open_mic', { analyticsActionOpened: null, sameSetPending: null, reviewReached: null, afterActionEnabledMs: null, holdSeen: false, afterStartMs: null, stopped: false, liveTracksAfterStop: null, reason: 'no saved session', savedSessionId: null, actionBefore: null, actionAfter: null, saveTakePersisted: null, saveTakeNewSession: null, startFailure: null, saveTakeFailedStep: null, saveTakeStartPressed: false, saveTakeStopPressed: false, saveTakeFailure: null, enabledWhileHolding: null, stopToSaveMs: null, saveToGateClearMs: null, pressToWarmupDoneMs: null, pressToRecordingMs: null });
                    await productMarkerRows(receipt, admin as never, capturedUid, 'open_mic', []);
                    receipt.row(RETENTION_ROW, 'HOLD', 'no saved first take, so no save take or repeat to order', { leg: 'J1.b', reason: 'takes-not-identified' });
                    return;
                }
                const repeatFrom = tap.events.length;
                // J1.b D2: every completion POST from here on (B's and C's), with its own response; ids only, in memory.
                const completions = observeCompletions(page);
                // Pace proof: B alone hears the fast baseline (armed in B's own Start hook, disarmed before C's press), and C alone
                // hears the slower repeat (armed in the repeat press's own capture hook, after B's Stop).
                let saveTakeStopped = false;
                let baselineArmed = false;
                let sourcesAtBaselineArm: string[] | null = null;
                let baselineAudio: ReturnType<typeof repeatAudioOf> = 'unknown';
                let baselinePace: SavedPace | null = null;
                let repeatArmed = false;
                let sourcesAtArm: string[] | null = null;
                let saveTakeEnd = -1;
                // Sam (6cd2a664): C alone is bound to the scripted repeat recording, and only once its source is proven; A and B keep
                // A's recording; any other session has no proven audio (HOLD). Never "every take but A".
                let repeatAudioProof: ReturnType<typeof repeatAudioOf> = 'unknown';
                coachingCapture = createCoachingTakeCapture({
                    page, admin: admin as never, tap: generations,
                    fixture: { key: fixture.key, kind: fixture.entry.kind, sha256: fixture.entry.kind === 'synthetic' ? fixture.entry.sha256 : undefined },
                    // A alone plays A's recording; B and C are each bound to their own recording only once its source is proven.
                    exactRepeat: { fixture: repeatCoachingFixture, sessionId: () => repeatTakeId, sourceProven: () => repeatAudioProof === 'fixture',
                        firstAudio: () => [persistedId],
                        baseline: { fixture: baselineCoachingFixture, sessionId: () => interruptedId, sourceProven: () => baselineAudio === 'fixture' } },
                    suiteId: SUITE, product: 'open_mic', userId: capturedUid,
                });
                // Witness A while its saved inputs still exist. B is observed passively during the unchanged rapid
                // Repeat flow; the observer never waits for coaching ahead of that press and never substitutes C.
                await coachingCapture.sample(persistedId, renderedCoachingOf('gemini_coaching_v1', shownWell, shownNextState, persistedId, 'live'));
                coachingCapture.start();
                // A candidate comparable save take (run 43065574631: the 7 s take was below progress eligibility by construction).
                // Its time budget is not proven here (see OPEN_MIC_COMPARABLE_SAVE_TAKE_MS).
                saveTakeMs = OPEN_MIC_COMPARABLE_SAVE_TAKE_MS;
                // #1835 later presses (Sam, Nov 21; kept apart from #1917): the save take's Start and the review's Practice again
                // each read the owner's choice back inside the press, immediately before its click, as J3 does. A refusal
                // clicks nothing and stops the journey with its HOLD.
                // Claim 1 only, inside the repeat's recording window: the repeat records until it settles (45 s at most). Never opens a page.
                // Pace proof: one take's saved pace and saved next action, owner-bound by id and user; null when unread.
                const savedPaceOf = async (id: string): Promise<SavedPace | null> => {
                    if (!capturedUid) return null;
                    const { data, error } = await admin!.from('sessions').select('id,wpm,next_action_signal').eq('id', id).eq('user_id', capturedUid).maybeSingle();
                    if (error || !data || data.id !== id) return null;
                    const action = (data.next_action_signal ?? null) as { actionCode?: unknown } | null;
                    return { id, wpm: typeof data.wpm === 'number' ? data.wpm : null,
                        actionCode: typeof action?.actionCode === 'string' ? action.actionCode : null };
                };
                const timingWitness = async ({ savedSessionId, closesAt, saveTakeStoppedAt }: { savedSessionId: string | null; closesAt: number; saveTakeStoppedAt: number | null }) => {
                    interruptedId = savedSessionId && savedSessionId !== persistedId && capturedUid ? savedSessionId : null;
                    interruptedTiming = await interruptedTimingClaim({
                        sessionId: interruptedId, expectedUid: capturedUid ?? '', readSaved: ownerReadFor(interruptedId ?? ''), closesAt,
                        requirePair: !oneCoachingRequest, forbid: (...values) => lateCoaching.sink.forbid(...values),
                    });
                    interruptedSave = coachingSaveTiming({ timing: interruptedTiming, settledAt: Date.now(), stoppedAt: saveTakeStoppedAt, closesAt });
                    // Condition 1, before: B on an owner-bound read inside C's recording window (C has not stopped, so C's save
                    // has not begun; the verdict also orders it against C's first completion POST). Stamped when it RESOLVED.
                    if (interruptedId && capturedUid && Date.now() < closesAt) {
                        const read = await ownerReadFor(interruptedId)().catch(() => ({ ok: false as const }));
                        retentionBefore = observeRetention(read, { sessionId: interruptedId, uid: capturedUid }, Date.now());
                    }
                    // Pace proof: B's saved pace and next action, owner-bound, inside C's window (C's save, which retires B, has not begun).
                    if (interruptedId && capturedUid && Date.now() < closesAt) baselinePace = await savedPaceOf(interruptedId);
                    // C keeps recording until its whole clip has played (PO 2026-12-22: C-only cap J1_REPEAT_HOLD_MAX_MS).
                    const cTarget = closesAt - REPEAT_HOLD_MAX_MS + J1_REPEAT_TARGET_MS;
                    while (!oneCoachingRequest && Date.now() < cTarget) await page.waitForTimeout(Math.min(500, cTarget - Date.now()));
                };
                // Pace proof: B alone hears the fast baseline, armed once in B's own Start hook (before its consent readback). A failed
                // arm leaves the device in place; the differs row then HOLDs on unproven baseline audio, never PASSes.
                const armBaselineSource = async () => {
                    if (saveTakeStopped || baselineArmed || oneCoachingRequest) return;
                    baselineArmed = true;
                    sourcesAtBaselineArm = await micAcquisitionSources(page);
                    await armRepeatMicSource(page, baselineFixture.path).catch(() => { sourcesAtBaselineArm = null; });
                };
                // J1.b condition 2: only the repeat (after B's Stop) hears C's scripted source, armed once, before its press. A failed
                // arm leaves the device in place; the differs row then HOLDs on unproven repeat audio, never PASSes.
                const armRepeatSource = async () => {
                    if (!saveTakeStopped || repeatArmed || oneCoachingRequest) return;
                    // B's source ends before C's: its proof is the counter's own log between B's arm and this disarm.
                    if (baselineArmed && sourcesAtBaselineArm) {
                        const servedB = await disarmRepeatMicSource(page);
                        baselineAudio = repeatAudioOf(sourcesAtBaselineArm, await micAcquisitionSources(page), servedB);
                    }
                    repeatArmed = true;
                    sourcesAtArm = await micAcquisitionSources(page);
                    await armRepeatMicSource(page, repeatFixture.path).catch(() => { sourcesAtArm = null; });
                };
                const again = await practiceAgainEvidence(page, `${SUITE}-again`, persistedId, 'open_mic', [], () => { saveTakeEnd = tap.events.length; saveTakeStopped = true; },
                    // Option B (Sam, 21 Nov): take 3 is a SAVE take, so it records past the product's 5 s minimum before its Stop.
                    { saveTakeMs, openDetail: (route) => routeInJourneyDocument(page, route, journeyDoc),
                        // Last, immediately before the click: the save take's Start and the review's repeat press only in this document.
                        beforeCapture: async () => { await armBaselineSource(); await captureGate().confirm(); await pressFence('a Practice-again press'); }, holdRepeatPastSaveMinimum: true,
                        repeatHoldMaxMs: J1_REPEAT_HOLD_MAX_MS,
                        // J1.b (Sam, 22 Nov; #2106): the save take's owner-bound timing claim, inside the repeat's recording window. PO
                        // 12-20: the repeat records until that claim settles, 45 s at most; its visible claim follows the next take's Stop.
                        duringRepeatHold: timingWitness,
                        beforeRepeatPress: armRepeatSource });
                // The window closes at the SAVE take's Stop, so the review's repeat Start can never stand in for it.
                repeatWindow = [repeatFrom, saveTakeEnd >= 0 ? saveTakeEnd : tap.events.length];
                practiceAgainRows(receipt, 'open_mic', again);
                repeatSessionId = again.savedSessionId;
                repeatRecordingAt = again.repeatRecordingAt ?? null;
                // J1.b condition 2: C's audio, from the acquisition counter's own source log between arm and disarm.
                const served = repeatArmed && sourcesAtArm ? await disarmRepeatMicSource(page) : null;
                const repeatAudio = repeatArmed && sourcesAtArm ? repeatAudioOf(sourcesAtArm, await micAcquisitionSources(page), served) : 'unknown';
                repeatAudioProof = repeatAudio;
                // C: the repeat take's own persisted id, a NEW session (not A, not B), read once C's save lands.
                repeatTakeId = again.stopped && interruptedId
                    ? await page.waitForFunction(([a, b]) => {
                        const id = document.documentElement.getAttribute('data-session-persisted-id');
                        return document.documentElement.getAttribute('data-session-persisted') === 'true' && id && id !== a && id !== b ? id : null;
                    }, [persistedId, interruptedId] as const, { timeout: 60_000 }).then((h) => h.jsonValue() as Promise<string>).catch(() => null)
                    : null;
                // Condition 1: C's save acknowledged by its OWN successful completion response (bounded), then the first B read.
                const ackDeadline = Date.now() + 30_000;
                const ackOf = () => completions.exchanges().find((c) => c.sessionId === repeatTakeId && c.respondedAt !== null && c.httpStatus !== null && c.httpStatus >= 200 && c.httpStatus < 300);
                while (repeatTakeId && !ackOf() && Date.now() < ackDeadline) await page.waitForTimeout(250);
                let retentionAfter: RetentionObservation | null = null;
                if (repeatTakeId && ackOf() && interruptedId && capturedUid) {
                    const startedAt = Date.now();
                    const read = await ownerReadFor(interruptedId)().catch(() => ({ ok: false as const }));
                    retentionAfter = observeRetention(read, { sessionId: interruptedId, uid: capturedUid }, startedAt);
                }
                const retention = retentionSuccessionVerdict({ predecessorId: interruptedId, persistedSuccessorId: repeatTakeId,
                    before: retentionBefore, completions: completions.exchanges(), after: retentionAfter });
                completions.dispose();
                receipt.row(RETENTION_ROW, retention.verdict,
                    retention.verdict === 'PASS' ? 'the save take was retained after its own save and before the repeat\'s save began, and expired on this witness\'s own first read after the repeat\'s save was acknowledged (other readers may read in between): newest-only retention as designed'
                        : retention.verdict === 'FAIL' ? (retention.reason === 'deleted-before-successor-save'
                            ? 'the save take was already expired before the repeat\'s save began, losing a take the user still had'
                            : 'the save take was still retained after the repeat\'s save was acknowledged')
                            : 'the retention order of the save take and the repeat could not be proven',
                    { leg: 'J1.b', reason: retention.reason, ...retention.evidence });
                // #1258 R4 / PO D2: "differs" compares the takes the design keeps long enough to be SHOWN: A and the repeat C, each
                // witnessed by its own rendered pair bound to its own saved inputs, C before take 4's save retires it.
                await generations.settle();
                const witnessDeadline = Date.now() + 90_000;
                const cWitnessed = () => repeatTakeId !== null && coachingCapture !== null && !('hold' in coachingCapture.get(repeatTakeId));
                while (!oneCoachingRequest && repeatTakeId && !cWitnessed() && Date.now() < witnessDeadline) {
                    await coachingCapture.sample(repeatTakeId, undefined, { closesAt: witnessDeadline, now: Date.now });
                    if (!cWitnessed()) await page.waitForTimeout(500);
                }
                await coachingCapture.stop();
                // Finding 51 (G10, Dec 25): C's after-recording Session improvement is now read and judged by J1.d on its own
                // account and its own repeat take (helpers/rwtJ1OwnAccount.ts), not here.
                const repeatCaptured = coachingCapture.get(repeatTakeId);
                // Pace proof (PO 2026-12-22): B (fast baseline) → C (in band). C's saved pace, action and whole-clip ending are read once
                // C's save is acknowledged; B's were read inside C's window. Pairs: B's saved pair from its owner-bound timing claim,
                // C's from its own bound rendered witness. Only a boolean ever leaves memory for C's ending.
                let repeatPace: SavedPace | null = null;
                let repeatEndingSaved: boolean | null = null;
                let repeatSources: Awaited<ReturnType<typeof readDetailSources>> = null;
                if (repeatTakeId && capturedUid) {
                    repeatPace = await savedPaceOf(repeatTakeId);
                    const { data: cRow, error: cErr } = await admin!.from('sessions').select('transcript').eq('id', repeatTakeId).eq('user_id', capturedUid).maybeSingle();
                    repeatEndingSaved = cErr || !cRow ? null : savedEndingHeard(typeof cRow.transcript === 'string' ? cRow.transcript : null, repeatSpokenText);
                    repeatSources = await readDetailSources(admin as never, { userId: capturedUid, sessionId: repeatTakeId, product: 'open_mic' });
                }
                const bTiming = interruptedTiming as TimingObservation | null;
                const baselinePair = bTiming?.claim.verdict === 'PASS' && bTiming.pair ? { well: bTiming.pair.what_worked, next: bTiming.pair.what_to_try_next } : null;
                const repeatPair = 'take' in repeatCaptured
                    ? { well: repeatCaptured.take.authorityReceipt.ai_suggestions.what_worked, next: repeatCaptured.take.authorityReceipt.ai_suggestions.what_to_try_next } : null;
                // Assigned inside C's window callback, so TypeScript's flow analysis cannot see it (same as interruptedTiming).
                const bPace = baselinePace as SavedPace | null;
                const pace = paceChangeVerdict({ baselineAudio: baselineAudio as ReturnType<typeof repeatAudioOf>, repeatAudio, baseline: bPace, repeat: repeatPace, baselinePair, repeatPair, repeatEndingSaved });
                // Codex P2 on #2282: C's captured coaching must pass its full take contract (saved pair = rendered, identity,
                // saved-input generation binding) before this row can PASS; a captured B that fails its contract FAILs too.
                // B's compared pair is its owner-bound saved read, so an unproven B capture is not a contradiction.
                const releaseSha = expectedReleaseSha();
                const contractOf = (c: ReturnType<NonNullable<typeof coachingCapture>['get']>) =>
                    'fail' in c ? { verdict: 'FAIL' as const, reason: 'take-identity-failed' }
                        : 'take' in c ? coachingTakeContractVerdict(c.take, releaseSha) : { verdict: 'HOLD' as const, reason: 'not-captured' };
                const cContract = contractOf(repeatCaptured);
                const bContract = contractOf(coachingCapture.get(interruptedId));
                const contractFail = cContract.verdict === 'FAIL' || bContract.verdict === 'FAIL';
                const differ = contractFail
                    ? { status: 'FAIL' as const, detail: 'a captured take failed its saved-input generation binding' }
                    : cContract.verdict !== 'PASS'
                        ? { status: 'HOLD' as const, detail: 'a captured take lacks proven saved-input generation binding' }
                        : pace.verdict === 'PASS'
                    ? { status: 'PASS' as const, detail: 'the user slowed from above 150 wpm to 130-150 wpm, the saved next step moved from slow down to maintain, and each take\'s own coaching differs' }
                    : pace.verdict === 'FAIL'
                        ? { status: 'FAIL' as const, detail: 'a saved next step contradicts its own saved pace' }
                        // Both responses were received for their own takes; saying the same thing twice is quality.
                        : pace.reason === 'pairs-identical'
                            ? { status: 'PASS' as const, detail: 'the user slowed into 130-150 wpm and each take received its own response; for the quality review, not a result: the two responses are the same' }
                        : { status: 'HOLD' as const, detail: 'the repeat\'s change in coached behaviour was not proven' };
                // #40 (nightly audit Dec 23): B's and C's saved next steps follow the coaching rules: never filler advice, and never
                // against their own saved pace action (B is SLOW_DOWN: no "speed up"; C is MAINTAIN: neither "slow down" nor "speed up").
                const nextSteps: CheckVerdict = worstOf([
                    nextStepRuleVerdict({ take: 'B', steps: baselinePair ? [baselinePair.next] : [], actionCode: bPace?.actionCode ?? null, paceRequired: true }),
                    nextStepRuleVerdict({ take: 'C', steps: repeatPair ? [repeatPair.next] : [], actionCode: repeatPace?.actionCode ?? null, paceRequired: true }),
                ]);
                // PO 2026-12-27: those rules judge the AI's wording, so with both responses received they are recorded and decide nothing.
                const differWithSteps = differ.status === 'PASS' && nextSteps.verdict !== 'PASS'
                    ? passOnResponse(true, { verdict: nextSteps.verdict, detail: nextSteps.detail }) : { verdict: differ.status, detail: differ.detail };
                const differRow = coachingParentOutcome
                    ? successDependentRow(coachingParentOutcome, differWithSteps)
                    : { verdict: 'HOLD' as const, detail: 'the coaching step did not settle' };
                receipt.row('coaching differs between takes', oneCoachingRequest ? 'HOLD' : differRow.verdict,
                    oneCoachingRequest ? 'later provider sends were withheld; distinct saved replies are checked in controlled CI' : differRow.detail,
                    { leg: 'J1.b', compared: 'save-take-and-repeat', bothPairsBound: baselinePair !== null && repeatPair !== null,
                        scripted: pace.reason, baselineAudio, repeatAudio, repeatEndingSaved, repeatContract: cContract.reason, baselineContract: bContract.reason,
                        baselineWpm: bPace?.wpm ?? null, repeatWpm: repeatPace?.wpm ?? null,
                        baselineAction: bPace?.actionCode ?? null, repeatAction: repeatPace?.actionCode ?? null, nextStepRule: nextSteps.reason });
                // The repeat's coaching too, for the quality review. The save take's own transcript has expired by design (the retention row above).
                const repeatInvented = passOnResponse(Boolean(repeatPair?.well.trim() && repeatPair.next.trim()),
                    inventedDetailVerdict({ well: repeatPair?.well ?? '', next: repeatPair?.next ?? '', sources: repeatSources }));
                const repeatInventedRow = coachingParentOutcome ? successDependentRow(coachingParentOutcome, repeatInvented)
                    : { verdict: 'HOLD' as const, detail: 'the coaching step did not settle' };
                receipt.row(INVENTED_DETAIL_ROWS.repeat, repeatInventedRow.verdict, repeatInventedRow.detail, { leg: 'J1.b', ...repeatInvented.evidence });
                // #1258 / #1537: every session this journey saved (its take, the save take and the repeat) is marked Open Mic.
                await productMarkerRows(receipt, admin as never, capturedUid, 'open_mic', [persistedId, again.savedSessionId, ...(repeatTakeId ? [repeatTakeId] : [])]);
            });

            await test.step('next Start without a hold', async () => {
                // #1835: the next Start reads the choice back inside its press too.
                // Option B: take 4 is a SAVE take too, held past the 5 s minimum (live run 44955832135 stopped it at ~2 s: discarded).
                // #2055 (#2106): /session by a router move in the journey's own document, the Start fenced to it before its click.
                const next = await nextStartEvidence(page, `${SUITE}-next`, async () => { await captureGate().confirm(); await pressFence('the next Start'); },
                    { holdPastSaveMinimum: true, openSession: () => openFreshSessionInJourneyDocument(page, journeyDoc) });
                nextStartRows(receipt, next);
                stopIfNextTakeUnproven(receipt, next, 'next Start without a hold');
            });

            // ── PO Option 1, item 2 (2026-11-10): the interrupted take's late coaching is never lost ─────────────────────
            // The save take is interrupted by the review's repeat. Its coaching must be saved to its own session and shown by its
            // own saved review (Analytics detail, separate page; the journey page is untouched). Sam (22 Nov, run 45014809858
            // `target-expired`): the repeat now SAVES and newest-one retention then expires the save take's text, so the row was
            // taken INSIDE the repeat's recording window (see the Practice-again step) and is written here, with the order recorded.
            await test.step('interrupted take coaching saved and shown in its saved review', async () => {
                // #2106 claim 2: the exact saved card, in the journey's own document, after the Stop. The account's read is made
                // after the page renders; a retention-expired take passes only the app-only claim (its pair can no longer show).
                const timing: Claim = (interruptedTiming as TimingObservation | null)?.claim ?? { verdict: 'HOLD', reason: 'window-not-observed' };
                // The reopen window is isolated: every coaching request sent so far reaches its bounded end first, so the
                // window opens with nothing in flight and counts, at the request event, every send from its own start.
                await generations.settle();
                const visible = interruptedId && capturedUid
                    ? await interruptedVisibleClaim({
                        page, sessionId: interruptedId, expectedUid: capturedUid, readSaved: ownerReadFor(interruptedId), token: journeyDoc,
                        coachingSent: () => generations.sentLog, coachingInFlight: () => generations.inFlight().length,
                        requirePairShown: !oneCoachingRequest, timingPair: (interruptedTiming as TimingObservation | null)?.pair ?? null, same: samePhrase,
                    }).catch(() => ({ claim: { verdict: 'HOLD' as const, reason: 'visible-claim-failed' }, shownPair: null }))
                    : { claim: { verdict: 'HOLD' as const, reason: 'no-session' }, shownPair: null };
                const both = combineInterruptedClaims(timing, visible.claim);
                if (oneCoachingRequest) {
                    receipt.row('interrupted take reopened without coaching', both.verdict,
                        'app-owned proof only: saved in the repeat window (account read), then its exact card in this document after the Stop, without a new coaching send',
                        both.evidence);
                    receipt.row('interrupted take coaching saved and shown in its saved review', 'HOLD',
                        'later provider sends were withheld; controlled CI covers server persistence, not the browser late-answer reopen');
                    return;
                }
                // J1.b: only the page's own shown pair may witness B; the in-window API read never populates it.
                if (visible.shownPair && coachingCapture && interruptedId) {
                    await coachingCapture.sample(interruptedId, visible.shownPair).catch(() => undefined);
                }
                lateCoaching.sink.row(LATE_COACHING_ROW, both.verdict,
                    both.verdict === 'PASS' ? (visible.claim.reason === 'expired-after-saved-pair'
                        ? 'the interrupted take\'s coaching was saved to its own session in the repeat window; retention then expired it, and its exact saved review reopened in this document truthfully expired, with no new coaching send'
                        : 'the interrupted take\'s coaching was saved to its own session in the repeat window and its exact saved review in this document shows exactly that pair')
                        : both.verdict === 'FAIL' ? 'the interrupted take\'s saved coaching or its saved review contradicted the take'
                            : 'the interrupted take\'s saved coaching or its visible saved review was not proven',
                    { ...both.evidence, ...interruptedSave });
                const id = repeatSessionId && capturedUid ? repeatSessionId : null;
                // Read through the bounded settle (#1474 contract): an in-flight answer is waited for, never missed.
                const aExchanges = id ? await generations.settledForSession(id) : [];
                // Recorded, not judged: browser-observed A answer time vs B observed RECORDING (PO 2026-11-11).
                lateCoaching.flush(answerOrder(latestAnsweredAt(aExchanges), repeatRecordingAt));
            });

            // ── Real coaching provenance: the restricted synthetic artifact (PM 6114451615 / 6114547673) ──────────────
            // Both takes' coaching is bound to their saved prompt inputs and the server generation receipt. The artifact
            // goes ONLY to the explicitly configured private directory outside every checkout/output/upload tree; the
            // receipt carries closed codes, the per-take binding verdicts and the artifact SHA-256.
            await test.step('coaching prompt binding — restricted synthetic artifact', async () => {
                await generations.settle();
                await coachingPromptBindingRow({
                    receipt, page, admin: admin as never, exchanges: generations.exchanges,
                    fixture: { key: fixture.key, kind: fixture.entry.kind, sha256: fixture.entry.kind === 'synthetic' ? fixture.entry.sha256 : undefined },
                    repeatFixture: repeatCoachingFixture,
                    suiteId: SUITE, product: 'open_mic', userId: capturedUid, firstSessionId: persistedId, repeatSessionId: repeatTakeId,
                    firstRendered: persistedId ? renderedCoachingOf('gemini_coaching_v1', shownWell, shownNextState, persistedId, 'live') : null,
                    releaseSha: expectedReleaseSha(), outputDirs: [testInfo.outputDir, testInfo.project.outputDir],
                    captured: coachingCapture ?? undefined,
                });
            });

            // ── G03 (#1548 A2, APP-G4): the repeat result names the measured delivery metric ─────────────────────────────
            // Server oracle first, bound to this journey's first session and its saved repeat take; the page is opened only
            // when those bindings hold (`loadSessionProgress` can reconcile). Read-only otherwise; closed codes in the row.
            stopAtCheckpoint(receipt, 'the repeat result names the measured metric');
            await test.step('the repeat result names the measured metric', async () => {
                try {
                    const linkage = pressLinkage(repeatWindow ? tap.events.slice(repeatWindow[0], repeatWindow[1]) : []);
                    let server: ServerEvidence = { kind: 'read_failed' };
                    if (persistedId && repeatSessionId && capturedUid) {
                        const { data: rec, error: recErr } = await admin!.from('progress_recommendations')
                            .select('id,target_metric,target_direction,target_value,target_units')
                            .eq('source_session_id', persistedId).eq('formula_version', PROGRESS_FORMULA).eq('user_id', capturedUid).maybeSingle();
                        // Two separate reads: this repeat's bound attempts (no schema uniqueness; limit 2 detects a duplicate
                        // anywhere), and the newest two by accepted_at (the row the panel shows, and its tie check).
                        const { data: bound, error: boundErr } = rec && !recErr
                            ? await admin!.from('progress_recommendation_attempts').select('id')
                                .eq('recommendation_id', rec.id).eq('user_id', capturedUid).eq('practice_session_id', repeatSessionId).limit(2)
                            : { data: [], error: null };
                        const { data: newest, error: newestErr } = rec && !recErr
                            ? await admin!.from('progress_recommendation_attempts').select('id,lifecycle,outcome,accepted_at,practice_session_id')
                                .eq('recommendation_id', rec.id).eq('user_id', capturedUid).order('accepted_at', { ascending: false }).limit(2)
                            : { data: [], error: null };
                        if (!recErr && !boundErr && !newestErr) {
                            server = {
                                kind: 'read',
                                recommendation: rec ? { targetMetric: rec.target_metric, targetDirection: rec.target_direction, targetValue: rec.target_value, targetUnits: rec.target_units } : null,
                                newest: (newest ?? []).map((a) => ({
                                    id: a.id, lifecycle: a.lifecycle, outcome: a.outcome, acceptedAt: a.accepted_at, isThisRepeat: a.practice_session_id === repeatSessionId,
                                })),
                                boundCount: (bound ?? []).length,
                                boundId: bound?.length === 1 ? bound[0].id : null,
                            };
                        }
                    }
                    const prerequisite = repeatMetricPrerequisites(server, linkage);
                    if (!prerequisite.observe) {
                        receipt.row(REPEAT_METRIC_ROW, 'HOLD', prerequisite.detail, { reason: prerequisite.reason, linkage: linkage.kind });
                        return;
                    }
                    const route = `/progress/${persistedId}`;
                    // #2055 (#2106): a router move in the journey's own document, never a goto (new document, new instance).
                    if (!(await routeInJourneyDocument(page, route, journeyDoc))) {
                        receipt.row(REPEAT_METRIC_ROW, 'HOLD', 'the Progress panel was not opened in the journey\'s own document', { reason: 'journey_document_changed' });
                        return;
                    }
                    const panel = page.getByTestId('progress-panel');
                    // One bounded wait for any terminal panel state, then which one it is.
                    const terminal = {
                        eligible: panel.getByTestId('progress-direction'),
                        error: panel.getByRole('alert'),
                        insufficient: panel.getByText('More evidence is needed before a reliable comparison is available.'),
                        ineligible: panel.getByText('Comparison is unavailable for this session.'),
                    } as const;
                    const reached = await terminal.eligible.or(terminal.error).or(terminal.insufficient).or(terminal.ineligible).first()
                        .waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
                    let settled: PanelObservation['state'] = 'not_settled';
                    if (reached) {
                        for (const state of ['eligible', 'error', 'insufficient', 'ineligible'] as const) {
                            if (await terminal[state].first().isVisible().catch(() => false)) { settled = state; break; }
                        }
                    }
                    // Each read is text, absent (count 0) or failed; a failed read is never taken as a missing line.
                    let readFailed = false;
                    const line = async (id: string): Promise<string | null> => {
                        const el = panel.getByTestId(id);
                        const present = await el.count().then((n) => n > 0, () => { readFailed = true; return false; });
                        if (!present) return null;
                        return el.first().innerText({ timeout: 5_000 }).then((t) => t, () => { readFailed = true; return null; });
                    };
                    const stillEligible = async () => !page.isClosed() && new URL(page.url()).pathname === route
                        && await terminal.eligible.first().isVisible().catch(() => false)
                        && await panel.getByTestId('progress-loading').count().then((n) => n === 0, () => false);
                    const onRoute = !page.isClosed() && new URL(page.url()).pathname === route;
                    const state: PanelObservation['state'] = page.isClosed() ? 'closed' : !onRoute ? 'wrong_route'
                        : settled === 'eligible' && !await stillEligible() ? 'not_settled' : settled;
                    const target = state === 'eligible' ? await line('progress-attempt-target') : null;
                    const outcome = state === 'eligible' ? await line('progress-attempt-outcome') : null;
                    const scope = state === 'eligible' ? await line('progress-attempt-scope') : null;
                    const panelText = state === 'eligible' ? await panel.innerText({ timeout: 5_000 }).then((t) => t, () => { readFailed = true; return ''; }) : '';
                    // Re-checked after the reads: a page that closed, moved or left its eligible state meanwhile is unreadable.
                    const readsStable = state === 'eligible' && !readFailed && await stillEligible();
                    // #2106 (Sam 0e933a05): after every read, before the verdict — the journey's document, still on the panel's route.
                    if (!(await stillInJourneyDocumentOn(page, journeyDoc, route))) {
                        receipt.row(REPEAT_METRIC_ROW, 'HOLD', 'the journey\'s page became a new document or left the Progress panel while it was read', { reason: 'journey_document_changed' });
                        return;
                    }
                    const observation: PanelObservation = {
                        state, target, outcome, scope, legacyPhrase: panelText.includes(LEGACY_PHRASE), readsStable,
                    };
                    const verdict = repeatMetricWordingVerdict(prerequisite.expected, observation);
                    receipt.row(REPEAT_METRIC_ROW, verdict.verdict, verdict.detail, { ...verdict.evidence, linkage: linkage.kind });
                } catch (error) {
                    // A Playwright message can carry the route's session id: only the error class is recorded.
                    const name = error instanceof Error && /^[A-Za-z]{1,40}Error$/.test(error.name) ? error.name : 'Error';
                    receipt.row(REPEAT_METRIC_ROW, 'HOLD', `the repeat-metric observation failed (${name})`);
                }
            });

            // ── same-target-numeric (catalog AHT-01): the harness's own numeric check, run on this journey's saved takes ──────────
            // G03 ACTIVE check (PO Option A, 2026-11-22): tests/live/helpers/rwtNumericActive.ts, parity-pinned to the sealed harness
            // check. The served release's four consumer files must equal one complete sealed set (git bytes, no trusted SHA), both
            // saved sessions must be this owner's open_mic sessions, and the attempt must be the single one bound to this repeat;
            // otherwise NOT RUN (HOLD here), never a pass. No navigation of its own: it reads
            // the panel the repeat-result step opened (that step navigates only once its server bindings hold); otherwise NOT RUN.
            stopAtCheckpoint(receipt, 'saved and displayed comparison numbers match');
            await test.step('saved and displayed comparison numbers match', async () => {
                let result: NumericResult | null = null;
                // Diagnostic: the repeat take's own stored evaluation (bounded, fail-closed, formula-bound). Never sets the verdict.
                let repeatEligibility: RepeatEligibility = { state: 'unread' };
                try {
                    if (repeatSessionId && capturedUid && admin) {
                        // Bound to the numeric adapter's OWN formula version (the evaluation is unique per session + version).
                        const pure = createRequire(import.meta.url)(fileURLToPath(new URL('../../tools/cloud-test/progress-numeric/progressNumericSelected.cjs', import.meta.url))) as {
                            PROGRESS_FORMULA_VERSION: string;
                        };
                        repeatEligibility = await readRepeatEligibility(admin as never, {
                            sessionId: repeatSessionId, userId: capturedUid, formulaVersion: pure.PROGRESS_FORMULA_VERSION,
                        });
                    }
                    if (persistedId && repeatSessionId && capturedUid && admin) {
                        // #2106 (Sam 0e933a05): the panel the step above proved, in the journey's document, before and after the read.
                        const panelRoute = `/progress/${persistedId}`;
                        const notRun = () => Object.assign(new Error('journey document changed'), { code: 'NOT_RUN' });
                        if (!(await stillInJourneyDocumentOn(page, journeyDoc, panelRoute))) throw notRun();
                        const served = await page.evaluate(() => (window as unknown as { __APP_RELEASE__?: string }).__APP_RELEASE__ ?? null).catch(() => null);
                        // The attempt bound to THIS repeat: exactly one, owner-scoped; none or two leaves it unbound (HOLD).
                        const bound = await admin.from('progress_recommendation_attempts').select('id')
                            .eq('practice_session_id', repeatSessionId).eq('user_id', capturedUid).limit(2);
                        const boundAttemptId = !bound.error && bound.data?.length === 1 ? (bound.data[0] as { id: string }).id : null;
                        result = await observeActive({
                            page, db: admin, sourceSessionId: persistedId, repeatSessionId,
                            expectedAttemptId: boundAttemptId, product: 'open_mic',
                            caseConfig: { sourceSha: expectedReleaseSha(), servedSha: served, account: { id: capturedUid } },
                        });
                        // A NOT RUN thrown here replaces the result in the catch below: a read from a changed document is never judged.
                        if (!(await stillInJourneyDocumentOn(page, journeyDoc, panelRoute))) throw notRun();
                    }
                } catch (e) {
                    result = (e as { code?: string })?.code === 'NOT_RUN' ? { result: 'NOT RUN', facts: { reason: 'numeric-source-not-run' } } : null;
                }
                numericComparisonRow(receipt, result, repeatEligibility, saveTakeMs);
            });

            // #2055 (#2106) negative control: the witness moves (A → Repeat, the interrupted take's card, the Progress panel) stayed
            // in the admitted document, so the next product step starts from it with its document-owned evidence intact.
            if (journeyDoc && !page.isClosed() && !(await unchangedDocument(page, journeyDoc))) {
                receipt.row(JOURNEY_STOPPED_ROW, 'HOLD',
                    'the journey\'s page became a new document during the saved-review reads, so the next product step and the steps after it did not run',
                    { afterStep: 'saved and displayed comparison numbers match', reason: 'journey_document_changed' });
                throw new RwtJourneyStopped('saved and displayed comparison numbers match');
            }

            // ── J1.c (Sam, 21 Nov): a short Stop saves nothing — its own step and row, on this account, after J1.a's takes ─────
            // The shared runner's short-Stop substep observes; the nightly oracle (shortStopVerdict) judges. A failure here is
            // J1.c's own HOLD and never stops J1.a's rows. Only the error class leaves the step (a message can carry ids).
            // G10 (Dec 25): this short Stop stays here as AHT-01's designed take 5 (J1.a's probe-save-isolation row needs it); J1.c's
            // LEG verdict now comes from its own run-owned account (rwt-j1-own-account.live.spec.ts), so a J1.a stop no longer stops it.
            // #1835: its Start reads the privacy choice back inside the press, like every later press. A changed choice is the
            // run's own stop (the gate has written its row), so it is rethrown after J1.c records its HOLD.
            stopAtCheckpoint(receipt, 'J1.c — a short Stop saves nothing');
            await test.step('J1.c — a short Stop saves nothing', async () => {
                try {
                    const obs = await shortStopEvidence(page, `${SUITE}-short-stop`, sessionRowsReader(admin as never, capturedUid),
                        () => captureGate().confirm(), tap);
                    shortStopTake = shortStopTakeOf(obs);
                    shortStopRow(receipt, obs);
                } catch (error) {
                    shortStopTake = 'unknown';
                    const name = error instanceof Error && /^[A-Za-z]{1,40}Error$/.test(error.name) ? error.name : 'Error';
                    receipt.row(J1C_ROW, 'HOLD', `the J1.c short Stop did not complete (${name})`, { leg: J1C_LEG });
                    if (error instanceof Error && error.message.startsWith('HOLD practice consent:')) throw error;
                }
            });

            // ── F9 (PO human test 24 Dec): a cold Open Mic start, then the first Products → Focus Points, downloads no model again ──
            // Last step of J1, same page and account (after J1.c; if the page is signed out it signs back in on the shown form). Both models
            // must be verified in Cache Storage before the switch, and nothing downloads after it (rwtColdSwitch.ts, Sam's rules).
            // Leaving /session aborts an unsettled coaching request, so every sent request reaches its bounded end first.
            stopAtCheckpoint(receipt, 'J1.a — Products → Focus Points after a cold Open Mic start');
            await test.step('J1.a — Products → Focus Points after a cold Open Mic start', async () => {
                await generations.settle();
                // Sam ruling 2 (Dec 24): exactly one run-owned project and brief, read by this account's uid before and after the press.
                const coldSwitch = await runColdSwitch(page, modelReuse, { signInOnShownForm, signedIn: () => signedInAs(page, capturedUid),
                    ownedBriefRows: () => readOwnedBriefRows(admin as never, capturedUid) });
                receipt.row(COLD_SWITCH_ROW, coldSwitch.verdict, coldSwitch.detail, coldSwitch.rowEvidence);
            });
        } catch (error) {
            endAtCheckpoint(error);
        } finally {
            await finish();
        }
    });
});
