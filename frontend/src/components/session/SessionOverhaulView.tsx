import React from 'react';
import { SessionBeforeState } from './SessionBeforeState';
import type { RepeatPracticeTargetView } from '@/services/progress/repeatPracticeTarget';
import { SessionDuringState } from './SessionDuringState';
import { SessionAfterState } from './SessionAfterState';
import { resolveSessionState } from '@/utils/sessionStateMachine';
import { liveWordsPerMinute } from '@/utils/sessionFormat';
import { livePaceSeconds } from '@/contracts/paceMethod';
import { advanceHeard, micSilent, noWordsYet, nothingHeardYet } from '@/utils/micSilence';
import type { ReviewPace, ReviewPauses, ReviewTotals } from '@/services/review/savedTakeMetrics';

const LIVE_PACE: ReviewPace = { kind: 'live' };
const LIVE_PAUSES: ReviewPauses = { kind: 'live' };
const LIVE_TOTALS: ReviewTotals = { kind: 'live' };
/** 2026-12-23 (#8, A5): the stated reason when a saved take has no pace authority. */
export const SAVED_PACE_UNAVAILABLE_REASON = "Pace wasn't saved with this take, so it isn't shown.";
/** The same, when none of a saved take's numbers can be read. */
export const SAVED_NUMBERS_UNAVAILABLE_REASON = "This take's saved numbers aren't available, so they aren't shown.";
/** 2026-12-24 (J3 row 11): why a Focus take shows "—" for its filler rate. No filler written down is not proof of none said. */
export const FILLER_RATE_UNAVAILABLE_REASON = "Fillers couldn't be confirmed for this take, so no filler rate is shown.";
/** A count with no saved length has no per-minute rate. */
export const RATE_LENGTH_UNAVAILABLE_REASON = "This take has no saved length, so its pause and filler rates aren't shown.";
import { useSessionStore } from '@/stores/useSessionStore';
import { progressGateNotice } from '@/services/progress/progressStartGate';
import { usePromptOfferDismissed } from '@/hooks/usePromptOfferDismissed';
import { useHeldTip } from '@/hooks/useHeldTip';
import { ThisRunRail } from './ThisRunRail';
import { OnDeviceCountsContext } from './onDeviceCounts';
import { ThisRunCard } from './ThisRunCard';
import { AfterTakeImprovement } from '@/components/progress/AfterTakeImprovement';
import { AfterTakeRepeat } from '@/components/progress/RepeatOriginSection';
import { getNextPrompt, getNextSample } from '@/services/practice/practiceOnramp';
import { TrackedFillerWordsCard } from './TrackedFillerWordsCard';
import { SessionVerdict } from './SessionVerdict';
import { ConfidencePostCard, ConfidencePreCard, ConfidenceYouSaid } from './ConfidenceCheck';
import { isConfidenceCheckPilotEnabled } from '@/config/confidenceCheckPilot';
import {
    answerFeel, answerPost, answerPre, clearConfidencePilot, confidencePilotSnapshot, noteSessionPhase, noteTakeStart, pilotFor, revealReview, startLoop,
    subscribeConfidencePilot,
} from '@/services/confidenceCheck/pilotState';
import { type CoverageRailPoint } from './CoverageRail';
import { CoveragePace } from './CoveragePace';
import { FocusPointsRail } from './FocusPointsRail';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import type { ObjectiveCoverageDetection } from '@/stores/useSessionStore';
import { useFocusNudge } from '@/hooks/useFocusNudge';
import { useLiveFocusMeaning, useMeaningReady } from '@/hooks/useLiveFocusMeaning';
import { FocusDeliveryStrip } from './FocusDeliveryStrip';
import { fillerCountClaimable, fillerEvidenceKind, type FillerEvidenceKind } from '@/contracts/fillerEvidence';
import { applyFinalizedCoverageAuthority, deriveFocusCoverage, latchDetectionCoverage, markCoveredTokens, mergeDetectionLatch, summarizeVerifiedFocus, type FocusCoverage, type FocusCoverageRow } from '@/utils/focusCoverage';
import type { PracticeFocus } from '@/constants/practiceFocus';
import { tokensFromTranscript, waveformFromLevels } from '@/utils/transcriptTokens';
import { liveTipFromMetrics, type TwoTakeaways } from '@/utils/liveCoaching';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import { pauseDenominatorSeconds } from '@/contracts/pauseMethod';
import { calculateRatePerMinute, selectReviewFillerSnapshot } from '@/utils/sessionAnalysis';
import { FillerBreakdown } from './FillerBreakdown';
import { isCountedFillerText } from '@/utils/fillerTiers';
import { plural } from '@/lib/displayFormat';
import type { PracticeSession } from '@/types/session';
import type { SttStatus } from '@/types/transcription';
import { emitJourneyStep } from '@/services/telemetry/journeyStep';
import { emitPracticeLoop, COUNT_NOT_APPLICABLE } from '@/services/telemetry/practiceLoopTelemetry';
import { markCompletionStage } from '@/services/telemetry/completionStages';
import { emitMicObservability } from '@/services/telemetry/micObservation';
import { emitTranscriptAuthority } from '@/services/telemetry/transcriptAuthority';
import type { TranscriptView } from '@/lib/storage';
import { ReviewTranscriptNotice } from './ReviewTranscriptNotice';
import { useOpenShareFeedback } from '@/contexts/feedbackOpener';

/** #1258 — how long a settled review may wait for its saved transcript before reporting it as not shown. */
const REVIEW_RECEIPT_UNBOUND_SETTLE_MS = 2_000;

/** Source envelope resolution: finer than any track needs (a 1920px track holds 480 lines at the 4px pitch). */
const WAVEFORM_SOURCE_LEVELS = 480;

/** Meaning-based detection (on by default behind `config/focusMeaningMatcher.ts`): its own chunk, loaded only when shown. */
/** #12: shown under the live points while keywords stand in for the meaning model. */
const LIVE_KEYWORD_NOTE = 'Keyword-based for now: meaning-based detection isn’t ready.';
/** The model is ready and has not judged any words yet, so no point has a result and none is keyword-based. */
const LIVE_READY_NOTE = 'Points are checked by meaning as you speak.';

const FocusMeaningOptInLazy = React.lazy(() => import('./FocusMeaningOptIn'));
const hearFocusCutAgain = (cutId: number) => {
    void import('@/services/SpeechRuntimeController').then(({ speechRuntimeController }) => speechRuntimeController.requestFocusReread(cutId)).catch(() => undefined);
};

/**
 * #1222 S11 — the session-overhaul VIEW: maps the live session runtime onto the fixed shell + the three
 * state compositions. SessionPage always renders it; there is no other session page and no switch.
 *
 * Wiring reality (honest, per the PO decision 2026-08-08):
 *  - The live waveform is sampled from the app's scalar `micLevel` (the engine exposes no spectrum).
 *  - Transcript highlights reuse the app's own filler tokenizer.
 *  - **after** is TRANSCRIPT-ONLY (the app retains no audio): the review shows a static captured amplitude
 *    envelope. Open Mic may mark filler positions; Focus Points stays amplitude-only. No seek/playback
 *    affordance is rendered because there is no retained audio or implemented transcript navigation.
 *  - The live coaching tip source and the verdict/next-fix generator are not yet wired — slot D shows the
 *    honest coaching placeholder until those land (tracked as follow-ups).
 *
 * All values come from `useSessionLifecycle` (passed in by SessionPage) so this stays a pure view.
 */
export interface SessionOverhaulViewProps {
    practiceTarget?: RepeatPracticeTargetView;
    /** Focus Points: the last review's on-device suggestion, for the one recording Practice again started. */
    practiceCue?: string | null;
    authUserId: string | null;
    /** #51: the finished take once its save is confirmed, and its owner; `reviewed` once its coaching is on screen. Null until then: no improvement is shown. */
    improvementTake?: { sessionId: string; ownerId: string; reviewed?: boolean; coachingUnavailable?: boolean } | null;
    /** PO 2026-12-23 (#8, A6): the take's pace authority, resolved by the parent (`resolveReviewPace`). `saved`
     *  = the owned snapshot or the same-take/owner persisted row; `unavailable` = confirmed save with neither; `live`
     *  (default) = a genuinely unsaved take, the only case that may compute pace from the timer. */
    reviewPace?: ReviewPace;
    /** #2/#17 (A6): where the take's words, duration and fillers may come from; a confirmed save never reads the page's. */
    reviewTotals?: ReviewTotals;
    /** PO 2026-12-23: the saved take's pauses (see `resolveReviewPauses`). */
    reviewPauses?: ReviewPauses;
    isListening: boolean;
    sttStatus: SttStatus;
    elapsedTime: number;
    /** #1256 P1 — the finished take's scoring duration, used for the after-state ONLY. The live
     *  `elapsedTime` normalizes back to 0 once idle/ready, which would render the snapshot-only Focus
     *  Points review (coverage pace + per-point timestamps) as 0:00. Defaults to `elapsedTime`. */
    scoringElapsedSeconds?: number;
    micLevel: number;
    /** Sound at speaking level right now (useVocalAnalysis). */
    hasSpeechActivity?: boolean;
    transcriptContent: string;
    /**
     * #1416 F-05 — the AFTER-state transcript, resolved from the retained authority.
     *
     * `transcriptContent` is working memory, and `purgeTranscriptWorkingMemory` empties it at
     * finalization by contract. Rendering the review from it shows the user an empty transcript at
     * the moment they are told the session was saved. #1306's own purge docstring says clearing the
     * raw text "never affects the save, a Retry Save, or the review reader" — this is that reader.
     */
    reviewTranscript?: TranscriptView;
    /** Consent-off text stays in this page's transcript panel, off the saved review and telemetry paths. */
    localReviewText?: string | null;
    /**
     * True while the retained read has not settled — finalization still running, or the fetch in
     * flight. Distinct from `isFinalizing`, which describes the TRANSCRIPT lifecycle: a settled
     * session whose row is still loading is not finalizing, and must not be told its transcript
     * failed to load.
     */
    reviewStillSettling?: boolean;
    onRetryReviewTranscript?: (() => void) | null;
    /** #1306 Option A: FINAL metric snapshot for the terminal review (the transcript/chunks are purged there,
     *  and the live fillerData is zeroed by the useFillerWords sync — so the review reads these instead). */
    finalizedWordCount?: number | null;
    /** The finished take's final decode ran out of time (see the store). */
    transcriptIncomplete?: boolean;
    finalizedFillerData?: FillerCounts | null;
    showAnalyticsPrompt: boolean;
    metricsFillerCount: number;
    onStartStop: () => void;
    /**
     * PO 2026-11-30 — the Open Mic review's "Practice this again" (and its review mic) REPEATS Open Mic: the page
     * selects Open Mic explicitly before Start, so a Focus Points choice queued during the take cannot ride into it.
     * Absent, it falls back to `onStartStop`.
     */
    onPracticeAgain?: () => void;
    /** Practice history. Callers pass it, but the view has not read it since the rail lost its pre-take score (2026-12-24). */
    history: PracticeSession[];
    /** #1222 S12a — Private model lifecycle so a first-time user can download + start on the new page. */
    privateModelStatus?: string;
    /** PO 2026-12-23 option A: the reviewed take's own STT mode (finalized, take-bound), so an unconfirmed zero states why. */
    reviewEngine?: string | null;
    modelLoadingProgress?: number | null;
    onDownloadModel?: () => void;
    isButtonDisabled?: boolean;
    /** #1222 S12b — live coaching (during) + verdict (after) sources. */
    fillerData?: FillerCounts | null;
    /** The saved session's two takeaways (after-state verdict); null → honest deterministic fallback. */
    /**
     * #1422 — RETIRED AND UNREAD. The coaching prose this carried is retired (#1306) and the after-state
     * no longer manufactures a verdict from it. The prop stays in the type so existing callers keep
     * compiling, but nothing consumes it; feeding it would not put coaching back on screen.
     */
    aiSuggestions?: TwoTakeaways | null;
    /** Completed-session Practice Loop review. SessionPage owns its persistence-ready/session-id gate. */
    practiceLoopReview?: React.ReactNode;
    /** A press on either repeat button is linking the next take to this one; it reads `Starting…` like a start. */
    repeatLinking?: boolean;
    /** The link failed, so nothing was recorded: said beside the button. */
    repeatError?: string | null;
    onSeeAllSessions?: () => void;
    /** #1231 R1 — live-updating tail (rendered muted/settling) + post-Stop finalizing banner. */
    interimTranscript?: string;
    isFinalizing?: boolean;
    /**
     * Return during save (Sam, Dec 14): why Start waits when nothing on this page holds it — the take the person left is
     * still saving. Shown on the before-state mic card in place of the Progress gate's notice. Null: no such wait.
     */
    startBlockedNotice?: string | null;
    /** Focus Points: the meaning model holds Start (`isButtonDisabled` already includes it). Its panel, with Try again, is shown. */
    focusStartHeld?: boolean;
    /** Why, for the control itself. Null while the speech model has its own status to show there. */
    focusStartNotice?: { label: string; reason: string } | null;
    /** PO 2026-12-27: the words on screen when Stop was pressed. Shown, dimmed, until the finished transcript replaces them. */
    draftAtStop?: string | null;
    /**
     * #1046 Focus Points — when a Focus Points brief is active this is the declared point labels; slot D then
     * becomes the points plan (before/during) instead of the coaching card, and the resolved coverage rail
     * (after) instead of the verdict. null/empty ⇒ an Open Mic session (unchanged coaching path).
     */
    objectivePoints?: string[] | null;
    /** #1046 G6/G7 — the Focus Points topic (the `goal`), shown above the points in slot D and NEVER scored
     *  as one. null ⇒ Open Mic, or a set saved before the topic was threaded. */
    objectiveTopic?: string | null;
    /** #1046 G6/G7 §2 — the pace guide (seconds/point); null when skipped → no pace UI, no pace nudge. */
    objectivePaceGuideSecPerPoint?: number | null;
    /**
     * #1046 G6/G7 — the SNAPSHOT of the just-finished brief, used ONLY by the after-state. On a successful
     * save the live brief (objectivePoints) is intentionally cleared so it can never attach to the next
     * (Open Mic) recording — but that also strips the FP after-state (coverage card, delivery strip,
     * highlights). These carry the finished brief forward for the review screen only; they are ignored in
     * before/during, and are cleared when the next recording starts, so isolation is preserved.
     */
    completedObjectivePoints?: string[] | null;
    /**
     * PO 2026-11-30 — when true, the after-state is bound ONLY to `completedObjective*` (the recorded take's brief);
     * the live `objective*` props then describe the next take and never reach the review.
     */
    reviewBoundToRecordedTake?: boolean;
    completedObjectiveTopic?: string | null;
    completedObjectivePaceGuideSecPerPoint?: number | null;
    /** #1046 Focus Points — per-point coverage resolved at stop (same shape as the rail); null until then.
     *  Retained for the SessionPage contract; the view now derives its own live+final coverage from the
     *  transcript (see focusCoverage) so slot C, slot D, and the highlights share one source. */
    objectiveCoverage?: CoverageRailPoint[] | null;
    /**
     * #1258 — the finished take's Focus Points check ENDED without results. Without it, a null `objectiveCoverage`
     * with an available transcript is still being finalized (results are written after the save) — "Checking",
     * never "couldn't check".
     */
    objectiveCoverageFailed?: boolean;
    /** Default-off meaning matcher: which engine produced `objectiveCoverage` (null/absent = keyword, as today). */
    objectiveCoverageDetection?: ObjectiveCoverageDetection | null;
    /** #1046 Focus Points slot-D actions. Edit → point editor (before); Retry → same set again (after);
     *  New set → fresh brief (after). Retry falls back to a plain restart when no handler is supplied. */
    onEditPoints?: () => void;
    onRetryPoints?: () => void;
    onNewSet?: () => void;
    /** #1264 — the optional Open Mic Practice Focus + setter. Open Mic only; display-only intention. */
    practiceFocus?: PracticeFocus | null;
    onSelectFocus?: (focus: PracticeFocus) => void;
}

/**
 * The ONE Start-gate predicate, shared by the rendered controls and the after-session handlers' live read: Start is
 * blocked until the Progress question is answered for THIS owner, and while any gate is published.
 */
const gateBlocksStartFor = (
    gate: unknown,
    resolvedFor: string | null | undefined,
    authUserId: string | null | undefined,
): boolean => resolvedFor !== (authUserId ?? '') || gate !== null;

export const SessionOverhaulView: React.FC<SessionOverhaulViewProps> = ({
    practiceTarget,
    practiceCue = null,
    authUserId,
    improvementTake = null,
    reviewPace = LIVE_PACE,
    reviewTotals = LIVE_TOTALS,
    reviewPauses = LIVE_PAUSES,
    isListening,
    sttStatus,
    elapsedTime,
    scoringElapsedSeconds,
    micLevel,
    hasSpeechActivity = false,
    transcriptContent,
    reviewTranscript,
    localReviewText,
    reviewStillSettling = false,
    onRetryReviewTranscript = null,
    finalizedWordCount,
    transcriptIncomplete = false,
    finalizedFillerData,
    showAnalyticsPrompt,
    metricsFillerCount,
    onStartStop,
    onPracticeAgain,
    privateModelStatus,
    reviewEngine,
    modelLoadingProgress,
    onDownloadModel,
    isButtonDisabled,
    fillerData,
    /*
     * #1422 P1 `3994409733`: unused here again. The generated-review receipt moved to `AISuggestions`,
     * which owns the validated result, so this view no longer reads the prop production never passes.
     */
    aiSuggestions: _aiSuggestions,
    practiceLoopReview,
    onSeeAllSessions,
    interimTranscript,
    isFinalizing,
    startBlockedNotice = null,
    focusStartHeld = false,
    focusStartNotice = null,
    repeatLinking = false,
    repeatError = null,
    draftAtStop,
    objectivePoints,
    objectiveTopic,
    objectivePaceGuideSecPerPoint,
    completedObjectivePoints,
    reviewBoundToRecordedTake = false,
    completedObjectiveTopic,
    completedObjectivePaceGuideSecPerPoint,
    objectiveCoverage,
    objectiveCoverageFailed = false,
    objectiveCoverageDetection = null,
    onEditPoints,
    onRetryPoints,
    onNewSet,
}) => {
    // #1474 — the owner-scoped opener for the Navigation-owned Share Feedback dialog ("Count look wrong?" in THIS RUN).
    const openShareFeedback = useOpenShareFeedback(authUserId);
    /*
     * #1258 RWT round 2 C (Codex P1 r4300891532, Sam 6228507737) — an `error` is a failed START only when it can belong to
     * one. While the page reviews a RECOVERED save, an error written afterwards (a queued engine-policy rejection applied when
     * the recovery unlocked) belongs to no start and must not drop the saved take's review back to `before`; the error stays
     * on screen in the status bar. The licence retires at the next admitted Start, so a newer failed start (a denied
     * microphone) keeps its priority. Nothing else changes in `resolveSessionState`.
     */
    const recoveredSaveSessionId = useSessionStore((st) => st.recoveredSaveSessionId);
    const reviewingRecoveredSave = showAnalyticsPrompt && recoveredSaveSessionId !== null;
    const permissionError = sttStatus.type === 'error' && !reviewingRecoveredSave;
    const captureLiveForState = useSessionStore((st) => st.captureLive);
    // J3.b: this take's live text may miss words; latched in the store for the take only.
    const liveTextIncomplete = useSessionStore((st) => st.liveTextIncomplete === true);
    const liveHeardSeconds = useSessionStore((st) => st.liveHeardSeconds ?? null);
    /** The speech this take's own detector measured; null before any, and never an earlier take's. */
    const measuredSpeech = useSessionStore((st) => (st.pauseMeasuredTake !== null && st.pauseMeasuredTake === st.pauseTake ? st.pauseMetrics : null));
    // J3.b overlap marker pass: this take's detection texts, for the live Focus markers only (never rendered).
    const focusDetectionTexts = useSessionStore((st) => st.focusDetectionTexts);
    const focusCuts = useSessionStore((st) => st.focusCuts);
    const sessionState = resolveSessionState({
        // #1258 C10 — ONE definition of "recording begins": the take is live only when capture is live on real microphone
        // frames (`captureLive`), not merely when the runtime entered RECORDING. Until then the page stays in its start
        // state (`Starting…`, `Getting your mic ready…`) and shows no live indicator.
        firstAudioFrameReceived: isListening && captureLiveForState,
        // PO 2026-08-10: the post-Stop FINALIZING window (decode still running, save/analytics not yet
        // fired) must resolve to `after`, not `before`. Without `isFinalizing` here the transcript card
        // briefly reverted to the "Not sure what to say?" prompt offer during finalizing, and the
        // "Finalizing… ~Ns" banner never showed (it lives on the after-state).
        stopped: (showAnalyticsPrompt || Boolean(isFinalizing)) && !isListening,
        permissionError,
    });

    // #1046 G6/G7 — the after-state falls back to the finished-brief SNAPSHOT when the live brief has been
    // cleared on save (so the review screen keeps its coverage card, delivery strip, and highlights). Before
    // and during use ONLY the live brief, so a stale snapshot can never make a fresh Open Mic session look
    // like Focus Points (the isolation invariant that motivated clearing the live brief in the first place).
    const inAfter = sessionState === 'after';
    // Confidence check pilot (flag default OFF): read here so the after-state receipts below can wait for the reveal.
    const confidencePilotOn = isConfidenceCheckPilotEnabled();
    const confidenceSnapshot = React.useSyncExternalStore(subscribeConfidencePilot, confidencePilotSnapshot, () => null);
    const confidencePilot = confidencePilotOn ? pilotFor(confidenceSnapshot, authUserId) : null;
    // The repeat's review is hidden behind the post questions until answered or skipped. A recorded pending repeat counts
    // from its FIRST after render (the phase effect sets `askPost` one commit later), so neither the review nor its
    // receipts can appear for a frame before the questions.
    const confidencePostPending = inAfter
        && Boolean(confidencePilot?.askPost || (confidencePilot?.repeatPending && confidencePilot.repeatRecorded));

    // #1259 P1 — WHICH REVIEW THIS IS, derived before anything describes it.
    //
    // The receipts below were written as if there were one review. There are two: Raw Takes shows the
    // coaching verdict, Focus Points replaces it with the points rail (`objectiveAfterSlotD`) and is
    // never passed `aiSuggestions` in production at all. Both facts have to be known before the effects
    // run, so the same derivation the render uses is hoisted here rather than recomputed differently.
    // PO 2026-11-30 — mutually exclusive products: when the page binds the review to the recorded take
    // (`reviewBoundToRecordedTake`), the after-state reads ONLY that take's brief (`completedObjective*`). The active
    // brief then belongs to the next take once a queued choice has applied, and must never relabel this review.
    const afterUsesRecordedTake = inAfter && reviewBoundToRecordedTake;
    const objectivePointsForSurface = afterUsesRecordedTake ? completedObjectivePoints ?? null
        : objectivePoints ?? (inAfter ? completedObjectivePoints ?? null : null);
    const isObjectiveSurface = Array.isArray(objectivePointsForSurface) && objectivePointsForSurface.length > 0;

    /**
     * #1259 F08 — WHAT THE FINISHED SESSION ACTUALLY OFFERED.
     *
     * The finding is that a user who finishes has nowhere obvious to go. That is a claim about
     * ABSENCE, and absence cannot be evidenced by an event that does not fire — so this emits the
     * offering with its real contents, including an EMPTY list when nothing is on offer. An empty
     * list is a measurement; silence is indistinguishable from telemetry that was never wired.
     *
     * The options are derived from the handlers that genuinely exist on this screen, not from a list
     * of what we intend to build: `onPracticeAgain` and `onSeeAllSessions` are wired into the verdict
     * card below, and nothing else is. If a future change adds a destination without adding it here,
     * the recorded offering understates what the user saw — which fails in the safe direction for a
     * finding about there being too few.
     */
    React.useEffect(() => {
        // Nothing is offered while the confidence pilot hides the review; it reports when the user reveals it.
        if (!inAfter || confidencePostPending) return;
        // The Focus Points rail offers "Retry this set" and "Start a new set" — not Practice again and
        // See recent sessions. Reporting the coaching review's menu for it described a screen that was
        // never rendered, which is the one thing an "options offered" receipt must not do.
        const offered: string[] = isObjectiveSurface
            ? ['retry_points', ...(onNewSet ? ['new_set'] : [])]
            : ['practice_next', ...(onSeeAllSessions ? ['view_analytics'] : [])];
        emitJourneyStep({ step: 'post_session_options', optionsShown: offered });
    }, [inAfter, onSeeAllSessions, isObjectiveSurface, onNewSet, confidencePostPending]);

    /**
     * #1259 F07 — WHAT THE REVIEW ACTUALLY SHOWED, and where it came from.
     *
     * `verdictFromSuggestions` never returns nothing: with no AI suggestions it substitutes
     * "Session saved — nice work." and a generic fix. The screen therefore looks the same whether a
     * practice loop was generated or not, which is why "I did not see the improvement cycle" and "the
     * loop was bland" are indistinguishable in every artifact we have. The SOURCE of each half is the
     * fact that separates them, and it is only knowable here, where the suggestions are still in hand.
     */
    /**
     * SETTLED, not merely `after`.
     *
     * `resolveSessionState` returns `after` as soon as Stop flips the view to `isFinalizing && !isListening`,
     * which is BEFORE the transcript, the evaluation and the save complete. Marking the review stages then
     * dated them to the start of finalization — and `markCompletionStage` deduplicates permanently, so the
     * real review could never correct them. Every decoded receipt carried finalization time attributed to
     * stages the user had not reached, and `practice_loop` reported a review that was still being made.
     */
    const reviewSettled = inAfter && !isFinalizing;

    /**
     * #1466 PM RETURN 5673020845 (Codex P1 4010908720) — A BURIED RESULT IS BROUGHT INTO VIEW, ONCE.
     *
     * The review sits in slot B, directly under the recorder, so a user at the top of the page sees the saved
     * confirmation and the review together (proven at scrollY 0 on desktop and mobile). One who scrolled down
     * through the recording UI and stopped there does not: browsers keep that lower viewport.
     *
     * Once the take has settled (not while the transcript is still finalizing), a page that is not at its top
     * returns there, one time. The page's position is the test, not whether the review heading is visible: with
     * the recorder between the confirmation and slot B, the heading can be on screen while the confirmation has
     * scrolled away, and the contract is both. A top-of-page user is never moved. The flag resets only when the
     * view leaves `after`, so loading → rendered → failed transitions and rerenders never jump the page again;
     * the next take may reveal once.
     *
     * #1258 RWT (PM: VALID P2) — MOMENTUM. On a phone, Stop tapped during a fling leaves the momentum scroll running,
     * and it carried the page past this reveal to the bottom (the saved confirmation ~757 px off screen). So when the
     * reveal moves the page, it arms a bounded re-check: when scrolling comes to rest (150 ms idle), reveal the
     * confirmation if it is obscured, at most 3 times. A clamped or paused fling may resume, so a small shift that
     * leaves the confirmation fully visible must not spend a correction. Resting AT the top does not end the check
     * (Codex P2 r4112253576): the correction's own scrollTo(0) emits a
     * scroll event, and a fling that pauses >150 ms and then resumes must still be caught. It ends only at the first
     * touch, wheel, key or pointer input from the person (their own scrolling is never fought), after 3 corrections,
     * after 3 s, or when the view leaves `after`/unmounts. A finger that went down BEFORE the guard armed only sends
     * move events afterwards (Codex P2 r4112400154), so `touchmove` and a pointer move WITH a pressed contact also count;
     * hover (no button/contact) does not, so it cannot silently disable the guard. Momentum itself sends neither.
     */
    const practiceLoopBandRef = React.useRef<HTMLDivElement | null>(null);
    const practiceLoopRevealedRef = React.useRef(false);
    const momentumGuardRef = React.useRef<(() => void) | null>(null);
    const endMomentumGuard = React.useCallback(() => {
        momentumGuardRef.current?.();
        momentumGuardRef.current = null;
    }, []);
    React.useEffect(() => endMomentumGuard, [endMomentumGuard]);
    React.useEffect(() => {
        if (!inAfter) {
            practiceLoopRevealedRef.current = false;
            endMomentumGuard();
            return;
        }
        if (!reviewSettled || !practiceLoopBandRef.current || practiceLoopRevealedRef.current) return;
        practiceLoopRevealedRef.current = true;
        if (window.scrollY <= 0) return;
        window.scrollTo({ top: 0, behavior: 'auto' });

        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        let corrections = 0;
        const MAX_CORRECTIONS = 3;
        const USER_INPUT = ['touchstart', 'touchmove', 'wheel', 'keydown', 'pointerdown'] as const;
        // A pointer that is MOVING with a pressed contact (touch, pen or held mouse) is the person scrolling; hover is not.
        const onPointerMove = (event: PointerEvent) => { if (event.buttons !== 0) endMomentumGuard(); };
        const onScroll = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                if (window.scrollY <= 0) return; // stay armed for a resumed fling
                const confirmation = document.querySelector('[data-post-save-confirmation="true"]')
                    ?.getBoundingClientRect();
                if (confirmation && confirmation.height > 0 && confirmation.top >= 0
                    && confirmation.bottom <= window.innerHeight) return;
                if (corrections >= MAX_CORRECTIONS) {
                    endMomentumGuard();
                    return;
                }
                corrections += 1;
                window.scrollTo({ top: 0, behavior: 'auto' });
            }, 150);
        };
        const deadline = setTimeout(endMomentumGuard, 3000);
        window.addEventListener('scroll', onScroll, { passive: true });
        USER_INPUT.forEach((type) => window.addEventListener(type, endMomentumGuard, { capture: true, passive: true }));
        window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
        momentumGuardRef.current = () => {
            clearTimeout(idleTimer);
            clearTimeout(deadline);
            window.removeEventListener('scroll', onScroll);
            USER_INPUT.forEach((type) => window.removeEventListener(type, endMomentumGuard, { capture: true }));
            window.removeEventListener('pointermove', onPointerMove, { capture: true });
        };
    }, [inAfter, reviewSettled, practiceLoopReview, endMomentumGuard]);

    /**
     * #1259 — WHICH option the user chose, not only which were offered.
     *
     * `post_session_options` recorded the menu and nothing recorded the pick: `option_selected` existed in
     * the schema and the helper and was emitted by no production caller at all. Practice again need not
     * change route, so in decoded receipts choosing it and abandoning the review were the same thing —
     * a review that no one acted on and a review someone acted on immediately looked identical.
     *
     * Emitted BEFORE delegating, so a handler that navigates or throws cannot swallow the fact.
     */
    /**
     * #1533 Codex P2 #3 (PM FIX NOW) — the after-session Start entry points are fenced by the SAME live same-owner
     * Progress gate as the mic. While a gate is published the actions are disabled, and a stale click or keyboard
     * activation that still arrives does nothing: no choice receipt, no brief rebind, no controller Start, and so no
     * second refusal that could outlive the gate's settlement and replace the completed review. The handlers read the
     * STORE at activation, not a value from the last render: a gate published after that render but before React
     * re-renders must still stop a click that lands in between (PM RETURN on 121d0f9a6).
     */
    const liveGateBlocksStart = React.useCallback(() => {
        const st = useSessionStore.getState();
        return gateBlocksStartFor(st.progressGate, st.progressGateResolvedFor, authUserId);
    }, [authUserId]);
    /*
     * Practice confidence check pilot (spec Revision 1; flag `VITE_CONFIDENCE_CHECK_PILOT_ENABLED`, default OFF). Session-only:
     * answers live in `pilotState` memory and are never sent anywhere. With the flag off none of this renders or records.
     */
    const linkedRepeatPending = practiceTarget !== undefined && practiceTarget.kind !== 'none';
    const noteConfidenceTakeStart = React.useCallback((kind: 'first' | 'repeat' | 'linked') => {
        if (confidencePilotOn && authUserId) noteTakeStart(authUserId, kind);
    }, [confidencePilotOn, authUserId]);
    React.useEffect(() => {
        if (confidencePilotOn && authUserId) noteSessionPhase(authUserId, sessionState);
    }, [confidencePilotOn, authUserId, sessionState]);
    // Signing out drops this tab's answers (they were only ever in memory).
    React.useEffect(() => { if (!authUserId) clearConfidencePilot(); }, [authUserId]);
    // Progress and History are never gated: leaving this page (or the after screen) before answering counts as a skip.
    React.useEffect(() => {
        if (!confidencePilotOn || !authUserId || !inAfter) return undefined;
        return () => { revealReview(authUserId); };
    }, [confidencePilotOn, authUserId, inAfter]);
    // Before the first take: a linked repeat (Practice again from a saved review) gets no invented baseline.
    const startFromBefore = React.useCallback(() => {
        noteConfidenceTakeStart(linkedRepeatPending ? 'linked' : 'first');
        onStartStop();
    }, [noteConfidenceTakeStart, linkedRepeatPending, onStartStop]);

    const choosePracticeAgain = React.useCallback(() => {
        if (liveGateBlocksStart()) return;
        noteConfidenceTakeStart('repeat');
        emitJourneyStep({ step: 'option_selected', optionSelected: 'practice_next' });
        (onPracticeAgain ?? onStartStop)();
    }, [liveGateBlocksStart, onPracticeAgain, onStartStop, noteConfidenceTakeStart]);

    // The rail's two actions were passed through unwrapped, so the Focus Points review recorded which
    // options were offered and never which one was taken — the same gap `option_selected` was added to
    // close for the coaching review. Emitted before delegating, so a handler that navigates or throws
    // cannot swallow the fact.
    const chooseRetryPoints = React.useCallback(() => {
        if (liveGateBlocksStart()) return;
        noteConfidenceTakeStart('repeat');
        emitJourneyStep({ step: 'option_selected', optionSelected: 'retry_points' });
        (onRetryPoints ?? onStartStop)();
    }, [liveGateBlocksStart, onRetryPoints, onStartStop, noteConfidenceTakeStart]);

    const chooseNewSet = React.useCallback(() => {
        emitJourneyStep({ step: 'option_selected', optionSelected: 'new_set' });
        onNewSet?.();
    }, [onNewSet]);

    const chooseSeeAllSessions = React.useCallback(() => {
        emitJourneyStep({ step: 'option_selected', optionSelected: 'view_analytics' });
        onSeeAllSessions?.();
    }, [onSeeAllSessions]);

    /**
     * #1422 Codex P1 `3994409733` (PM RETURN `5642224586`, option (b)) — THE OPEN MIC RECEIPT LEFT THIS FILE.
     *
     * This effect used to emit the generated-review receipt for BOTH surfaces and mark
     * `practice_loop_ready` / `review_rendered` unconditionally, from the `aiSuggestions` prop. Production
     * leaves that prop undefined — `SessionPage` passes `undefined` and the real result is owned by
     * `AISuggestions` — so every Open Mic completion claimed a zero-takeaway `no_suggestions` review and
     * marked both stages before the review existed, or even when generation failed.
     *
     * The Open Mic receipt and those two stage publications now live in `AISuggestions`, which owns the
     * validated result. What stays here is what this component genuinely observes:
     *
     *   - the FOCUS POINTS receipt and its completion stages, because the rail that renders is this
     *     component's own — the readback requires the chain for that product too;
     *   - the mic-observability summary, which is drawn from the envelope this view already keeps.
     */
    React.useEffect(() => {
        // The rail receipt describes a rail the user SAW: while the confidence pilot hides it, nothing is reported.
        if (!reviewSettled || confidencePostPending) {
            return;
        }
        if (isObjectiveSurface) {
            // #1259 P1 — DESCRIBE THE SURFACE THAT RENDERED. On Focus Points the coaching verdict is
            // replaced by the rail and no suggestions are ever passed, so a count of 0 would say the rail
            // tried to show a phrase and had none.
            emitPracticeLoop({
                phase: 'rendered',
                reviewSurface: 'focus_points_rail',
                // Not applicable, not zero.
                whatWentWellCount: COUNT_NOT_APPLICABLE,
                whatToImproveCount: COUNT_NOT_APPLICABLE,
                suggestionsPresent: false,
                whatWentWellSource: 'not_applicable',
                whatToImproveSource: 'not_applicable',
                rendered: true,
                // The rail's own two handlers are this screen's next action.
                nextActionPersisted: Boolean(onRetryPoints || onNewSet),
                suppressionReason: 'objective_rail',
            });
            // #1259 F16 — the rail IS the Focus Points review, so its completion chain is published here.
            markCompletionStage('practice_loop_ready');
            markCompletionStage('review_rendered');
        }
    }, [reviewSettled, onRetryPoints, onNewSet, isObjectiveSurface, confidencePostPending]);
    React.useEffect(() => {
        if (!reviewSettled) return;
        // #1259 F02 — summarised HERE, from the envelope this view already keeps to draw the
        // after-state waveform. No per-frame hook is needed and none is added: streaming levels is
        // both forbidden and would drown every other signal. (Not a visibility receipt: never gated.)
        emitMicObservability(levelsRef.current, stopControlRenderedRef.current);
    }, [reviewSettled]);
    const effObjectivePoints = afterUsesRecordedTake ? completedObjectivePoints ?? null : objectivePoints ?? (inAfter ? completedObjectivePoints ?? null : null);
    const effObjectiveTopic = afterUsesRecordedTake ? completedObjectiveTopic ?? null : objectiveTopic ?? (inAfter ? completedObjectiveTopic ?? null : null);
    const effObjectivePaceGuideSecPerPoint = afterUsesRecordedTake ? completedObjectivePaceGuideSecPerPoint ?? null : objectivePaceGuideSecPerPoint ?? (inAfter ? completedObjectivePaceGuideSecPerPoint ?? null : null);
    // #1256 P1 — the after-state scores the FINISHED take, whose duration lives in `scoringElapsedSeconds`
    // (live `elapsedTime` has already normalized to 0). Before/during keep the live timer.
    const effElapsed = inAfter ? (scoringElapsedSeconds ?? elapsedTime) : elapsedTime;
    // In the AFTER state the retained authority decides what is readable; working memory has been
    // purged and is not a fallback. Falling back to it would reintroduce exactly the empty review
    // this fixes, only intermittently — which is worse, because it would look like flakiness.
    // An absent authority is PENDING, not permission to read working memory. Without this, a parent
    // that has not been migrated silently keeps the old behaviour — and since finalization empties
    // the buffer, "the old behaviour" is the blank review this fixes. Defaulting to pending makes an
    // unwired parent visible instead of quietly wrong.
    const effectiveReview: TranscriptView = inAfter
        ? (reviewTranscript ?? { kind: 'unavailable' })
        : { kind: 'unavailable' };
    /** The count comes from the finished transcript. Until that has arrived or failed, fillers are "not counted yet", never "unavailable". */
    const countPending = inAfter && (Boolean(isFinalizing) || (reviewStillSettling && effectiveReview.kind !== 'available'));
    const reviewText = inAfter && effectiveReview.kind === 'available' ? effectiveReview.text : null;
    /**
     * ONE source of transcript truth for the whole state, and every derivation reads it.
     *
     * The after state must never consult `transcriptContent`: finalization purges that buffer, so anything
     * computed from it after terminal is computed from an empty string. Routing only the RENDERED tokens
     * through the retained authority — and leaving coverage on the purged buffer — produced a review that
     * showed the user's saved words while reporting every focus point as missed, with no highlights. That is
     * the same defect as F-05 one layer down: a confident, wrong answer about what someone said.
     */
    const transcriptSource = inAfter ? (reviewText ?? '') : transcriptContent;

    // #1306 Option A: in the terminal review the transcript/chunks have been purged (and the live fillerData
    // zeroed by the useFillerWords sync), so the review's word count + filler breakdown + headline come from the
    // FINAL snapshot captured at the terminal transition; before/during still read the live values.
    const savedTotals = inAfter && reviewTotals.kind === 'saved' ? reviewTotals : null;
    const savedTotalsUnavailable = inAfter && reviewTotals.kind === 'unavailable';
    const pageTotalsAllowed = !savedTotals && !savedTotalsUnavailable;
    const reviewWordCount = inAfter && typeof finalizedWordCount === 'number' ? finalizedWordCount : wordCount(transcriptSource);
    // In the post-Stop finalizing window the view is already `after`, but neither the finalized snapshot nor the
    // retained transcript exists yet, so `reviewWordCount` is a count of the empty string. A count derived from
    // nothing is withheld (null), never shown as `0 words` for a recording that contains words.
    const reviewWordsKnown = !inAfter || typeof finalizedWordCount === 'number' || reviewText !== null;
    // A per-minute rate divides by the SAVED duration, exactly as the reopened take does.
    const reviewSeconds: number | null = pageTotalsAllowed ? effElapsed : savedTotals?.durationSeconds ?? null;
    const shownReviewWords = pageTotalsAllowed ? (reviewWordsKnown ? reviewWordCount : null) : savedTotals?.words ?? null;
    // Before that save, pace counts the speech measured so far, as the save will.
    const paceSeconds = livePaceSeconds(measuredSpeech, null);
    // PO 2026-12-23 (#8, A6): after a confirmed save the take's pace is the SAVED value, rounded once, never a second
    // computation from the page timer (that produced 66 in the evidence block and 67 in This run for one take).
    const reviewWpm = inAfter && reviewPace.kind === 'saved' ? reviewPace.wpm
        : inAfter && reviewPace.kind === 'unavailable' ? null
            : (shownReviewWords === null || paceSeconds === null ? null : liveWordsPerMinute(shownReviewWords, paceSeconds));
    // #1314 C3: ONE validated snapshot feeds every filler element. The displayed total is derived from the
    // SAME chip map the breakdown renders, so the sentence total and the chips can never disagree. An
    // unavailable snapshot (SQL NULL) makes no numeric claim; `{}` is a zero count whose claim #1472 decides below.
    const reviewFillerSnapshot = selectReviewFillerSnapshot({
        inAfter, finalizedFillerData: pageTotalsAllowed ? finalizedFillerData : savedTotals?.fillerCounts ?? null, liveFillerData: fillerData,
    });
    const reviewFillerData = reviewFillerSnapshot.counts;
    // #1472 (Browser PM 6101465442 / 6102096434) — the completed take's filler claim comes from THE rule every persisted
    // surface uses (`fillerEvidenceKind`, contracts/fillerEvidence): a positive count is observed; otherwise the retained
    // word count decides — no words → no_speech; a count that ran over the words and found none → a best-effort zero, worded
    // "0 detected (best effort)"; no sign that a count ran → unobservable; an unknown word count or an unavailable snapshot → withheld, never a zero claim. Before/during keep
    // the live count, a running tally rather than a verdict.
    const reviewFillerEvidence: FillerEvidenceKind = inAfter
        ? fillerEvidenceKind({ available: reviewFillerSnapshot.available, total: reviewFillerSnapshot.total, words: shownReviewWords, countRan: reviewFillerSnapshot.countRan })
        : (reviewFillerSnapshot.available ? 'observed' : 'unavailable');
    const reviewFillerCountClaimable = fillerCountClaimable(reviewFillerEvidence) || (!inAfter && reviewFillerSnapshot.available);
    const reviewFillerCount = reviewFillerSnapshot.available && reviewFillerCountClaimable ? reviewFillerSnapshot.total : null;
    // PO 2026-12-23: pace, pauses and fillers per minute after recording, each over the SAVED length, exactly as Progress shows.
    const perMinute = (count: number | null) => count !== null && reviewSeconds !== null && reviewSeconds > 0
        ? calculateRatePerMinute(count, reviewSeconds, 1) : null;
    // Criterion 6: pauses are measured from the first speech to the last, so their rate is over that; older takes stay over the whole length.
    const pauseSeconds = inAfter && reviewPauses.kind === 'measured' ? pauseDenominatorSeconds(reviewPauses.measurements, reviewSeconds) : null;
    const reviewPauseRate = reviewPauses.kind === 'measured' && pauseSeconds !== null ? calculateRatePerMinute(reviewPauses.count, pauseSeconds, 1) : null;
    const reviewPauseReason = inAfter && reviewPauses.kind === 'unavailable' ? reviewPauses.reason : null;
    const reviewFillerRate = perMinute(reviewFillerCount);
    // Every "—" in the Focus delivery strip states its own reason, so a missing filler rate is never left unexplained.
    const reviewRatesUnavailable = [
        reviewPace.kind === 'unavailable' ? SAVED_PACE_UNAVAILABLE_REASON : null,
        reviewPauseReason,
        reviewFillerCount === null ? FILLER_RATE_UNAVAILABLE_REASON : null,
        (reviewPauses.kind === 'measured' && reviewPauseRate === null) || (reviewFillerCount !== null && reviewFillerRate === null)
            ? RATE_LENGTH_UNAVAILABLE_REASON : null,
    ].filter((reason): reason is string => reason !== null).join(' ') || null;
    // Every word-count surface reads the withheld value: an unknown count is omitted, never printed as 0.
    const wordsPart = shownReviewWords === null ? null : `${shownReviewWords} ${shownReviewWords === 1 ? 'word' : 'words'}`;
    const fillerStatsLine = [reviewFillerCount === null ? null : `${reviewFillerCount} ${reviewFillerCount === 1 ? 'filler' : 'fillers'}`, wordsPart]
        .filter((part): part is string => part !== null)
        .join(' · ');

    const offer = usePromptOfferDismissed(authUserId);

    // #1222 G1 prompt/sample bug fix: "Give me a prompt" / "Read a sample" must SHOW the text in the
    // transcript frame — the user reads it, THEN presses the mic. They must NOT start recording. The chosen
    // text stays visible in the before-state transcript (TranscriptCard renders `chosenPrompt` in place) and
    // is re-rollable via ↻ (re-invokes the last kind).
    const [chosenPrompt, setChosenPrompt] = React.useState<string | null>(null);
    // #1116 — a read-aloud SAMPLE also carries a title + attribution (author/source) so the reader gets
    // full credit and can identify the passage; a generated speaking prompt has neither.
    const [chosenPromptTitle, setChosenPromptTitle] = React.useState<string | null>(null);
    const [chosenPromptAttribution, setChosenPromptAttribution] = React.useState<string | null>(null);
    const [promptIdx, setPromptIdx] = React.useState<number | null>(null);
    const [sampleIdx, setSampleIdx] = React.useState<number | null>(null);
    const [lastKind, setLastKind] = React.useState<'prompt' | 'sample' | null>(null);
    // Sample-overlay split lifespan (PO Option 1): a generated PROMPT is a starter you glance at then
    // speak — it auto-hides the instant your own words start, with a "Need a prompt?" chip to bring it
    // back. A read-aloud SAMPLE is something you read the whole way through — it persists (shrunk) until
    // you dismiss it with ✕ or Stop. These two flags carry the per-take manual overrides.
    const [samplePinDismissed, setSamplePinDismissed] = React.useState(false);
    const [promptReopened, setPromptReopened] = React.useState(false);

    const takePrompt = React.useCallback(() => {
        const { index, prompt } = getNextPrompt(promptIdx);
        setPromptIdx(index);
        setChosenPrompt(prompt.text);
        setChosenPromptTitle(null);
        setChosenPromptAttribution(null);
        setLastKind('prompt');
        setSamplePinDismissed(false);
        setPromptReopened(false);
    }, [promptIdx]);

    const readSample = React.useCallback(() => {
        const { index, sample } = getNextSample(sampleIdx);
        setSampleIdx(index);
        setChosenPrompt(sample.text);
        setChosenPromptTitle(sample.title);
        setChosenPromptAttribution(sample.attribution);
        setSamplePinDismissed(false);
        setPromptReopened(false);
        setLastKind('sample');
    }, [sampleIdx]);

    const reRoll = React.useCallback(() => {
        if (lastKind === 'sample') readSample();
        else takePrompt();
    }, [lastKind, readSample, takePrompt]);

    // #1222 S12b — one live coaching tip (during), held ≥8s (useHeldTip). Candidate is null when idle.
    // Live text arrives seconds after it is spoken, so pace divides by the speech in the audio those words were heard in, never by the
    // take's clock. The quiet before the first word doesn't count (criterion 6).
    // Once live words are known to be missing, a pace worked out from them reads slow and would coach a normal speaker to speed up.
    const livePace = isListening && !liveTextIncomplete ? liveWordsPerMinute(wordCount(transcriptContent), livePaceSeconds(measuredSpeech, liveHeardSeconds) ?? 0) : null;
    const tipCandidate = isListening ? liveTipFromMetrics({ fillerData, wpm: livePace, elapsedSeconds: elapsedTime, isReadingSample: lastKind === 'sample' }) : null;
    const lastTip = useHeldTip(tipCandidate);
    // A held tip outlives its reading, so a pace tip already on screen has to go too.
    const heldTip = liveTextIncomplete && lastTip?.id.startsWith('pace:') ? null : lastTip;

    // Sample the scalar mic level into a rolling buffer while recording; the captured envelope must SURVIVE
    // into the after-state so the playback scrubber can draw the recorded waveform. Reset ONLY on a fresh
    // `before` (a new session). This is load-bearingly coupled to the finalizing→`after` fix above: when
    // finalizing wrongly resolved to `before`, this branch wiped the envelope mid-finalize and the
    // after-state waveform rendered flat. Keep finalizing OUT of `before` or the bars go blank again.
    const levelsRef = React.useRef<number[]>([]);
    // #1259 F02 — whether a stop affordance was ever on screen during this take. Recorded as it
    // happens: by the time the review renders the control is gone, so asking afterwards always
    // answers "no" and would report every session as missing its Stop button.
    const stopControlRenderedRef = React.useRef(false);
    /**
     * #1421 P1 `3979074340` — EACH ATTEMPT OBSERVES ITS OWN MICROPHONE.
     *
     * The level buffer reset only on a fresh `before`, and the Stop-affordance latch never reset at all. A direct
     * Retry goes `after` → `during` without passing `before`, so the retry's F02 receipt summarised the FIRST
     * take's samples and Stop state: a silent or disconnected retry could report signal because the take before
     * it had one. Entering `during` from any other state is a new attempt — a first take from `before`, or a
     * Retry from `after` — so both observations start empty there, before this render samples or latches.
     */
    const heardRef = React.useRef(nothingHeardYet);
    const previousMicObservationState = React.useRef(sessionState);
    if (sessionState === 'during' && previousMicObservationState.current !== 'during') {
        levelsRef.current = [];
        stopControlRenderedRef.current = false;
        heardRef.current = nothingHeardYet;
    }
    previousMicObservationState.current = sessionState;
    if (isListening) stopControlRenderedRef.current = true;
    if (isListening) {
        heardRef.current = advanceHeard(heardRef.current, { elapsedSec: elapsedTime, soundActive: hasSpeechActivity, words: `${transcriptContent} ${interimTranscript ?? ''}` });
    }
    if (isListening) {
        // Keep the FULL recording envelope (capped generously) so the after-state waveform can peak-
        // downsample the WHOLE take to its track — not just the most recent samples (which showed only the tail).
        levelsRef.current = [...levelsRef.current, micLevel].slice(-12000);
    }
    // No reset on `before`. Stop can drop `isListening` one render before `isFinalizing`/`showAnalyticsPrompt`
    // rise, so that render resolves to `before` — and a reset there erased the take the after-state is about to
    // draw. Each attempt already starts empty on entry to `during` (above), which is the only reset needed.
    // The source envelope is resolved finer than any track needs (a 1920px track holds 480 lines at the 4px
    // pitch); `Waveform` peak-downsamples it to its own measured width, so the density is never capped here.
    const { amplitudes, recordedCount } = waveformFromLevels(levelsRef.current, WAVEFORM_SOURCE_LEVELS);
    // `after` draws the whole take and nothing else: only the recorded levels, never the unrecorded tail
    // stretched out as fake silence.
    const takeAmplitudes = amplitudes.slice(0, recordedCount);

    // #1258 D4 (PO: true fillers only): a token is highlighted — and marked on the timeline — exactly when the counting
    // tier counts it, so highlights, marks and the THIS RUN count can never disagree.
    const tokens = tokensFromTranscript(transcriptSource)
        .map((t) => (t.filler && !isCountedFillerText(t.text) ? { ...t, filler: false } : t));
    // during: the live-updating tail renders as muted "interim" tokens so re-writes read as intentional. The page's
    // transcript already ends with that tail, so it is marked where it stands: adding it again showed the first sentence twice.
    const draft = interimTranscript?.trim() ?? '';
    const withDraftTail = (base: typeof tokens, showFillers: boolean): typeof tokens => {
        if (!draft) return base;
        const tail = tokensFromTranscript(draft).map((t) => ({ ...t, filler: showFillers && t.filler && isCountedFillerText(t.text), interim: true }));
        if (!transcriptSource.trim().endsWith(draft)) return [...base, ...tail];
        const settled = Math.max(0, base.length - tail.length);
        return base.map((t, i) => (i < settled ? t : { ...t, interim: true }));
    };
    const duringTokens = withDraftTail(tokens, true);
    // Filler positions as indices into the take's envelope, placed by where they fall in the transcript.
    const fillerBars = tokens
        .map((t, i) => (t.filler
            ? Math.round((i / Math.max(1, tokens.length - 1)) * Math.max(0, takeAmplitudes.length - 1))
            : -1))
        .filter((n) => n >= 0);

    // #1046 Focus Points: a brief is active when we were handed declared point labels. This is a distinct
    // product on the shared shell (spec: "slots are shared; semantics are not"). Slot C becomes coverage,
    // slot D becomes the points, filler chrome is gone, and the transcript highlights mean coverage.
    const isObjective = Array.isArray(effObjectivePoints) && effObjectivePoints.length > 0;

    // Live coverage, derived from the growing transcript via the local keyword matcher (nothing leaves the
    /**
     * RESOLVED IN FAVOUR OF `main` (#1427's shipped latch). #1431 merge.
     *
     * Both sides fix the same defect — a retry goes after-state -> during without passing through
     * `before`, so the previous take's latched indices survived and the pace card read the old N/N
     * from the retry's first frame. This branch latched a Set of indices; `main` latches a Map of
     * the strongest observed status (missing < partial < covered), which additionally stops a
     * transcript rewrite erasing a partial match or turning a prior full match amber.
     *
     * `main`'s is the shipped behaviour and strictly the stronger of the two, so it wins outright
     * rather than being blended: keeping this branch's Set alongside it would reintroduce the
     * weaker guarantee under a second name.
     */
    // device). The latch retains the strongest observed status (missing < partial < covered), so transcript
    // rewrites cannot erase a partial match or turn a prior full match amber. It resets on a fresh session.
    const coveredLatch = React.useRef<Map<number, FocusCoverageRow>>(new Map());
    const detectionLatch = React.useRef<Map<number, FocusCoverageRow>>(new Map());
    const detectionConsumed = React.useRef(0);
    const previousCoverageState = React.useRef(sessionState);
    // A retry can transition straight from after→during when React batches the rebind and Start updates;
    // there is no guaranteed `before` render. Reset on every entry into `during` as well as `before`, or
    // the prior take's detected indices stay latched and the retry starts with a fabricated count.
    if (isObjective && (sessionState === 'before'
        || (sessionState === 'during' && previousCoverageState.current !== 'during'))) {
        coveredLatch.current = new Map();
        detectionLatch.current = new Map();
        detectionConsumed.current = 0;
    }
    previousCoverageState.current = sessionState;
    // J3.b overlap marker pass: a status-only latch fed by the engine's detection texts. It raises a marker during the take
    // and nothing else: its rows carry no quote or time, it is never written into `coveredLatch`, and After never reads it.
    const detectionTexts = focusDetectionTexts ?? [];
    if (detectionTexts.length < detectionConsumed.current) { detectionLatch.current = new Map(); detectionConsumed.current = 0; }
    if (isObjective && sessionState === 'during') {
        detectionConsumed.current = latchDetectionCoverage(effObjectivePoints ?? [], detectionTexts, detectionConsumed.current, detectionLatch.current);
    }
    // Ordinarily a terminal result accompanies a retained transcript. Treating a pending/failed read
    // as an empty transcript turns "we cannot read it" into the confident false result 0/N + every point
    // "Not detected". Before/during still derive from working memory; after derives only from the retained
    // authority and withholds the entire transcript-derived result until that authority is available.
    // SessionPage always supplies `objectiveCoverage` (array after a successful stop seam, null while the
    // verdict is unavailable). `undefined` is retained only for older pure-view callers/tests. In the real
    // terminal journey, a retained transcript alone cannot license a verdict: it lacks the timestamped
    // segments and configured cues evaluated by finalization.
    const terminalAuthorityExpected = inAfter && objectiveCoverage !== undefined;
    const canDeriveCoverage = isObjective
        && (!inAfter || effectiveReview.kind === 'available')
        && (!terminalAuthorityExpected || objectiveCoverage !== null);
    let coverage: FocusCoverage | null = null;
    // During a take: the quotes to highlight, taken from the transcript only (see below). null ⇒ use coverage's own.
    let transcriptHighlightQuotes: string[] | null = null;
    // SessionPage only supplies this handoff for the owning take after confirmed metrics-only
    // completion (never for a reopened/expired take). Use its existence to display the separate
    // finalized Focus verdicts, not its text to score, quote, highlight, or report a saved transcript.
    if (isObjective && reviewSettled && localReviewText
        && (effectiveReview.kind === 'not_captured' || effectiveReview.kind === 'unavailable')) {
        if (!objectiveCoverageFailed) {
            coverage = applyFinalizedCoverageAuthority(null, effObjectivePoints ?? [], objectiveCoverage ?? null);
        }
    } else if (canDeriveCoverage) {
        /**
         * MERGE (#1421 x #1427/#1423): BOTH the settled-emission gate and the finalized authority.
         *
         * #1421's correction is the `reviewSettled` argument. `resolveSessionState` returns `after` the
         * moment Stop flips the view to `isFinalizing && !isListening` — before the transcript, the
         * evaluation and the save finish — so on the broader `inAfter` condition this emitted the
         * coverage verdict and marked `evaluation_complete` early. That mark deduplicates permanently,
         * so the real evaluation could never correct it, and the rows could describe a pre-final
         * transcript. `canDeriveCoverage` decides whether a verdict may be computed at all;
         * `reviewSettled` decides whether it is the FINAL one worth reporting.
         *
         * `main` brings the terminal authority — a finalized verdict supersedes the local derivation —
         * and the Map latch that retains the strongest observed status. Both are kept: the authority
         * decides WHAT the verdict is, `reviewSettled` decides WHETHER it is reported, and the two are
         * orthogonal. Dropping either would restore a separate defect.
         */
        const liveLatch = inAfter ? coveredLatch.current : mergeDetectionLatch(coveredLatch.current, detectionLatch.current);
        const derived = deriveFocusCoverage(
            effObjectivePoints ?? [], transcriptSource, effElapsed, liveLatch, reviewSettled,
            terminalAuthorityExpected ? objectiveCoverage : undefined,
        );
        coverage = terminalAuthorityExpected
            ? applyFinalizedCoverageAuthority(derived, effObjectivePoints ?? [], objectiveCoverage ?? null)
            : derived;
        if (!inAfter) {
            // The transcript latch and the purple highlights come from the visible transcript alone. A detection row
            // (marker only, no quote) can raise a row's status above, but it must never replace the transcript's own
            // match: otherwise a marker update would erase a partial match's highlight while the transcript is unchanged.
            // With no detection rows the merged latch equals the transcript latch, so `derived` already is that evaluation.
            const transcriptOnly = detectionLatch.current.size > 0
                ? deriveFocusCoverage(effObjectivePoints ?? [], transcriptSource, effElapsed, coveredLatch.current)
                : derived;
            transcriptOnly.rows.forEach((row, index) => {
                if (row.status !== 'missing') coveredLatch.current.set(index, row);
            });
            transcriptHighlightQuotes = transcriptOnly.coveredQuotes;
        }
    }
    // #12: what the meaning model has judged so far replaces the keyword rows, so the marks, count, pace and highlights all come
    // from one result. Until it has judged anything, the keyword rows stand and are labelled as keyword-based.
    const liveMeaning = useLiveFocusMeaning({
        recording: isObjective && sessionState === 'during', points: effObjectivePoints ?? [], transcript: transcriptContent,
        elapsedSeconds: elapsedTime, detectionTexts, cuts: focusCuts, hearAgain: hearFocusCutAgain,
    });
    const meaningReady = useMeaningReady(isObjective && sessionState === 'during');
    const liveByMeaning = sessionState === 'during' && coverage !== null && liveMeaning?.length === coverage.rows.length;
    if (liveByMeaning && coverage && liveMeaning) {
        const rows = liveMeaning;
        const next = rows.findIndex((row) => !row.covered);
        const coveredQuotes = rows.map((row) => row.quote).filter((quote): quote is string => Boolean(quote));
        coverage = {
            rows, total: rows.length, coveredCount: rows.filter((row) => row.covered).length,
            ...summarizeVerifiedFocus(rows), nextIndex: next === -1 ? null : next, coveredQuotes,
        };
        transcriptHighlightQuotes = coveredQuotes;
    }
    /** Fully covered points for the pace reading: a number only when the model judged every point, otherwise unknown. */
    const paceCoveredCount = coverage?.verifiedDetected == null ? null : coverage.verifiedCovered ?? 0;
    const pendingObjectiveRows: FocusCoverageRow[] = (effObjectivePoints ?? []).map((label) => ({
        label,
        status: 'missing',
        covered: false,
        coveredAtSec: null,
        quote: null,
    }));

    // For Focus Points the transcript highlights mean COVERAGE (purple during / green after), never
    // fillers — mark the covering spans on the base tokens (fillers cleared) and re-append the live tail.
    const fpTokens = isObjective && coverage ? markCoveredTokens(tokens, transcriptHighlightQuotes ?? coverage.coveredQuotes) : null;
    const fpDuringTokens = fpTokens
        ? withDraftTail(fpTokens, false)
        : duringTokens;

    /**
     * #1421 P1 `3984043479` — THE REVIEW RECEIPT, FROM THE REVIEW THE USER ACTUALLY SEES (PM decision `5638627982`).
     *
     * `transcript_authority { stage: 'review_rendered' }` had exactly one emitter, in `LiveTranscriptPanel`,
     * which no production surface mounts. The After stages therefore had no receipt at all for the screen that
     * renders the review, and requiring one would have held every honest run.
     *
     * Same gate as the settled-review effect above (`reviewSettled = inAfter && !isFinalizing`), declared here
     * only because the rendered tokens do not exist until this point. The render below reads the SAME
     * `renderedReviewTokens`, so the receipt describes what is on screen rather than a parallel derivation.
     * Both sides go through the renderer's own tokenizer: it separates fillers from adjacent punctuation and
     * the card joins tokens with single spaces, so comparing raw text would call honest reviews "different".
     * A mismatch here means different WORDS on screen. An unsettled or unmounted review emits nothing, and
     * `emitTranscriptAuthority` drops repeats, so re-renders send nothing new. Counts and verdicts only.
     */
    const renderedReviewTokens = isObjective && fpTokens ? fpTokens : tokens;
    const renderedReviewText = renderedReviewTokens.map((t) => t.text).join(' ');
    // #1258 (run 38790238983, PM 6200367845) — a settled review whose saved transcript is not YET bound (`unavailable`, the
    // default before the authority arrives) emitted a blank receipt one render before the real one. The three resolved
    // states report at once; `unavailable` reports only if it is STILL unavailable after a bounded settle, so a persisted
    // take whose transcript never arrives still produces its honest failing receipt — never hidden, never faked.
    const reviewKind = effectiveReview.kind;
    React.useEffect(() => {
        if (!reviewSettled) return;
        const emit = () => emitTranscriptAuthority({
            stage: 'review_rendered',
            authoritative: reviewText === null ? null : tokensFromTranscript(reviewText).map((t) => t.text).join(' '),
            rendered: renderedReviewText,
        });
        if (reviewKind !== 'unavailable') { emit(); return; }
        const timer = setTimeout(emit, REVIEW_RECEIPT_UNBOUND_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [reviewSettled, reviewKind, reviewText, renderedReviewText]);

    // §2 nudge — the live coaching for Focus Points, computed here (hook called unconditionally) and rendered
    // INSIDE the Coverage & pace card. Silent unless the pace ratio breaks (or the no-guide coverage fallback).
    const guideSecPerPoint = isObjective ? (effObjectivePaceGuideSecPerPoint ?? null) : null;
    const nudge = useFocusNudge({
        sessionState,
        elapsedSec: effElapsed,
        coveredCount: coverage?.coveredCount ?? 0,
        totalPoints: coverage?.total ?? 0,
        guideSecPerPoint,
        // Never tell someone to bring in a point on keyword evidence alone: they may have just made it in other words.
        nextPointNumber: paceCoveredCount !== null && coverage?.nextIndex != null ? coverage.nextIndex + 1 : null,
    });
    // §2 Slot C — Coverage & pace, in the fixed Slot C across all three states (#1255). before is guide-only
    // (`0/N points covered` + the configured guide, no measured pace); during carries the live nudge; after
    // freezes the bar and shows `actual`.
    const objectiveBeforeSlotC = coverage
        ? <CoveragePace covered={0} total={coverage.total} elapsedSec={0} guideSecPerPoint={guideSecPerPoint} sessionState="before" onEditPace={onEditPoints} />
        : undefined;
    const objectiveDuringSlotC = coverage
        ? <CoveragePace covered={coverage.coveredCount} verifiedCovered={paceCoveredCount} total={coverage.total} elapsedSec={elapsedTime} guideSecPerPoint={guideSecPerPoint} sessionState="during" />
        : undefined;
    // #1258 (Codex P2 r4111548230): a Focus check that has ENDED without results (`objectiveCoverageFailed`) is terminal
    // whether or not the saved transcript can be read — it must never promise that coverage will appear later.
    const focusCheckEnded = isObjective && objectiveCoverage === null && objectiveCoverageFailed;
    const coverageMayBecomeAvailable = effectiveReview.kind === 'unavailable' && !focusCheckEnded;
    /**
     * #1427 P1, shipped and corrected here — EVERY terminal state routes to the honest slot.
     *
     * This required `kind === 'available'`, and `coverageMayBecomeAvailable` above requires
     * `kind === 'unavailable'`. `TranscriptView.kind` is `available | expired | not_captured |
     * unavailable`, so for a Focus Points take whose transcript is terminally `expired` or
     * `not_captured` with no coverage, BOTH predicates were false. `objectiveAfterSlotC` fell through
     * to `undefined` and `SessionAfterState` rendered the generic Open Mic progress card —
     * a different product's summary presented as this take's result, with the `coverage-unavailable`
     * notice sitting three lines below, unreachable for exactly the two states that need it.
     *
     * Listed explicitly rather than written as `!== 'unavailable'`: a kind added to the union later
     * must not be silently swept into "terminal" by a negation. `unavailable` is the only kind that
     * may still resolve, and it keeps the pending copy.
     */
    /**
     * A TERMINAL TRANSCRIPT IS UNAVAILABLE WHETHER OR NOT A STALE COVERAGE ARRAY SURVIVED.
     *
     * This also required `objectiveCoverage === null`. A Focus Points save can compute and publish
     * `objectiveCoverageResult` and THEN fail transcript retention, leaving the row `expired` or
     * `not_captured` while the coverage array is still non-null. `canDeriveCoverage` correctly leaves
     * `coverage` null in that state — but this predicate then went false, `objectiveAfterSlotC` became
     * undefined, and `SessionAfterState` fell back to the generic Open Mic card showing a fabricated
     * "+0% fewer fillers" for a take whose transcript is gone.
     *
     * The transcript's terminal state is the authority here. A coverage array that outlived the
     * transcript it described is stale by definition and cannot make the result available.
     */
    // #1354 CASE 4/6 — the rendered gate. Open Mic and Focus Points render through THIS component and
    // this single `mic.disabled`, so both entry points inherit the identical gate by construction rather
    // than by two copies kept in step by hand.
    //
    // `!progressGateResolved` is deliberate: a null gate means both "nothing owed" and "not looked yet",
    // and on reload we have not looked until the durable queue has been read. Disabling during that
    // window is what removes the enabled frame. The button is a CUE, never the gate — `startRecording`
    // re-reads the durable queue on every attempt regardless of what is rendered.
    const progressGate = useSessionStore((st) => st.progressGate);
    // #1258 C10 — a Start is in progress (accepted press → capture live on real frames).
    const startupWaiting = useSessionStore((st) => st.startupWaitStartedAt !== null && !st.captureLive);
    const progressGateResolvedFor = useSessionStore((st) => st.progressGateResolvedFor);
    // Owner-scoped: an answer determined for a DIFFERENT account is not an answer for this one, so an
    // account transition reverts to "not determined" immediately rather than inheriting an enabled
    // Start from the previous owner.
    const gateResolvedForViewer = progressGateResolvedFor === (authUserId ?? '');
    const gateBlocksStart = gateBlocksStartFor(progressGate, progressGateResolvedFor, authUserId);
    // #1258 R1 (runs 38298685079 / 38304068207): the review's repeat actions used only the Progress gate, so they were
    // live while the take was still STOPPING / finalizing — when the mic beside them was already disabled — and a press
    // 87–97 ms after Stop was taken as a second Stop. They now share the mic's own gate.
    const repeatActionDisabled = Boolean(isButtonDisabled) || gateBlocksStart;
    const gateNotice = progressGateNotice(progressGate, gateResolvedForViewer);

    const reviewIsTerminal = effectiveReview.kind === 'expired' || effectiveReview.kind === 'not_captured';
    // #1258 (PM review of c1fb43379): a null result is terminal only when the check has ENDED without results
    // (`objectiveCoverageFailed`). Otherwise it is the normal window while the point results are still saving.
    const coverageTerminallyUnavailable = isObjective
        && terminalAuthorityExpected
        && (reviewIsTerminal || focusCheckEnded);
    const coverageStillChecking = isObjective
        && terminalAuthorityExpected
        && effectiveReview.kind === 'available'
        && objectiveCoverage === null
        && !objectiveCoverageFailed;
    const objectiveAfterSlotC = coverage
        ? <CoveragePace covered={coverage.coveredCount} verifiedCovered={paceCoveredCount} total={coverage.total} elapsedSec={reviewSeconds} guideSecPerPoint={guideSecPerPoint} sessionState="after" />
        : isObjective && coverageMayBecomeAvailable
            ? <section data-testid="coverage-awaiting-transcript" role="status" className="rounded-2xl border border-[hsl(var(--border-strong))] bg-card p-5 text-[14px] font-semibold text-neutral-secondary">Coverage will appear when your transcript is available.</section>
            : coverageStillChecking
                // Never undefined here: an empty slot C falls back to the Open Mic card (#1427).
                ? <section data-testid="coverage-checking" role="status" className="rounded-2xl border border-[hsl(var(--border-strong))] bg-card p-5 text-[14px] font-semibold text-neutral-secondary">Checking your points…</section>
            : coverageTerminallyUnavailable
                ? <section data-testid="coverage-unavailable" role="status" className="rounded-2xl border border-[hsl(var(--border-strong))] bg-card p-5 text-[14px] font-semibold text-neutral-secondary">Focus Points detection is unavailable for this take.</section>
            : undefined;
    // Meaning matcher: its set-up control is lazy-loaded and rendered ONLY when the flag is on, so a
    // flag-off build never requests its chunk, creates a worker, or shows consent UI.
    const meaningOptIn = isObjective && isFocusMeaningMatcherEnabled()
        ? <React.Suspense fallback={null}><FocusMeaningOptInLazy /></React.Suspense>
        : null;
    const objectivePlanSlotD = coverage
        ? <><FocusPointsRail rows={coverage.rows} topic={effObjectiveTopic ?? null} sessionState="before" onEdit={onEditPoints} />{meaningOptIn}</>
        : undefined;
    const objectiveDuringSlotD = coverage
        ? <FocusPointsRail rows={coverage.rows} topic={effObjectiveTopic ?? null} sessionState="during" nextIndex={coverage.nextIndex}
            detection={liveByMeaning ? { engine: 'nli' } : meaningReady ? { engine: 'nli', unavailableReason: LIVE_READY_NOTE } : { engine: 'keyword', fallback: isFocusMeaningMatcherEnabled(), unavailableReason: LIVE_KEYWORD_NOTE }} />
        : undefined;
    const objectiveAfterRail = coverage
        ? <FocusPointsRail rows={coverage.rows} topic={effObjectiveTopic ?? null} sessionState="after" onRetry={chooseRetryPoints} onNewSet={onNewSet ? chooseNewSet : undefined}
            detection={objectiveCoverageDetection ?? undefined}
            retryDisabled={repeatActionDisabled} retryStarting={startupWaiting || repeatLinking} retryError={repeatError} retryDescribedBy={gateBlocksStart || focusStartNotice ? 'run-shape-blocked-reason' : undefined} />
        : isObjective
            ? <FocusPointsRail
                rows={pendingObjectiveRows}
                topic={effObjectiveTopic ?? null}
                sessionState="after"
                coveragePending
                // G20 B3 only when the check truly cannot happen: the transcript is gone, or the check ended without
                // results. While results are still saving, the rail keeps saying "Checking…".
                checkUnavailable={coverageTerminallyUnavailable}
                onRetry={chooseRetryPoints}
                retryDisabled={repeatActionDisabled}
                retryStarting={startupWaiting || repeatLinking}
                retryError={repeatError}
                retryDescribedBy={gateBlocksStart || focusStartNotice ? 'run-shape-blocked-reason' : undefined}
                onNewSet={onNewSet ? chooseNewSet : undefined}
            />
            : undefined;
    // `Retry` needs the model too, so when it is not ready the review shows its progress, or its Try again, beside the points.
    const objectiveAfterSlotD = objectiveAfterRail && focusStartHeld ? <>{objectiveAfterRail}{meaningOptIn}</> : objectiveAfterRail;


    if (sessionState === 'before') {
        // Slot D. Focus Points stacks its plan above its points (F-1); Open Mic states its baseline in one
        // plain line (S-5). A Focus Points brief whose coverage is not derived yet keeps an empty rail.
        const beforeRail = isObjective
            ? (objectiveBeforeSlotC || objectivePlanSlotD ? <>{objectiveBeforeSlotC}{objectivePlanSlotD}</> : null)
            : (
                // PO/Sam 2026-12-24: the legacy clarity comparison left this rail and no other score replaces it. What
                // changed since last time is shown after a take and on Progress.
                <TrackedFillerWordsCard />
            );
        const confidencePre = confidencePilotOn && authUserId && !linkedRepeatPending
            // A loop whose take already finished is over: a new set (or any return here) offers a fresh, explicit start.
            ? <ConfidencePreCard loopStarted={Boolean(confidencePilot?.loopStarted && !confidencePilot.tookTake)}
                pre={confidencePilot?.loopStarted && !confidencePilot.tookTake ? confidencePilot.pre : null}
                onStartLoop={() => startLoop(authUserId)} onAnswer={(answer) => answerPre(authUserId, answer)} />
            : null;
        return (
            <SessionBeforeState
                practiceTarget={practiceTarget}
                mic={{
                    onStart: confidencePilotOn ? startFromBefore : onStartStop,
                    error: permissionError ? sttStatus.message : null,
                    privateModelStatus,
                    modelLoadingProgress,
                    onDownloadModel,
                    disabled: isButtonDisabled || gateBlocksStart,
                    blockedReason: startBlockedNotice ?? gateNotice ?? focusStartNotice?.reason,
                    blockedLabel: startBlockedNotice ?? gateNotice ? undefined : focusStartNotice?.label,
                    starting: startupWaiting,
                }}
                transcript={{
                    offerDismissed: offer.dismissed,
                    onRestoreOffer: offer.restore,
                    onTakePrompt: takePrompt,
                    onReadSample: readSample,
                    chosenPrompt,
                    chosenPromptTitle,
                    chosenPromptAttribution,
                    onRerollPrompt: reRoll,
                    // #1046 PO 2026-08-10: Focus Points is its own product — the "Not sure what to say?"
                    // prompt/sample offer is an Open Mic concept and doesn't belong here; the speaker's
                    // "what to say" IS their declared points (shown in the rail).
                    hidePromptOffer: isObjective,
                    // S-4: the settings strip that sat under the shell is now a header link. Filler words are
                    // an Open Mic concept, so Focus Points carries no link (#1046).
                    // G16 D3: the filler-word control moved to its own rail card, so Open Mic's header carries no
                    // link; the header is the LIVE TRANSCRIPT eyebrow with the word count (Focus Points unchanged).
                    headerAction: undefined,
                    beforeLayout: !isObjective,
                    headerMeta: isObjective ? undefined : '0 words',
                }}
                rail={confidencePre ? <>{confidencePre}{beforeRail}</> : beforeRail}
            />
        );
    }

    if (sessionState === 'during') {
        // Sample-overlay split lifespan (Open Mic only; Focus Points has no prompt/sample). A prompt
        // auto-hides the moment your own words begin (with a reopen chip); a sample persists until ✕/Stop.
        const words = wordCount(transcriptContent);
        const isSampleKind = lastKind === 'sample';
        const promptAutoHidden = lastKind === 'prompt' && words > 0 && !promptReopened;
        const pinVisible = !isObjective && Boolean(chosenPrompt) && !(isSampleKind ? samplePinDismissed : promptAutoHidden);
        const showReopenChip = !isObjective && promptAutoHidden;
        return (
            <SessionDuringState
                practiceTarget={practiceTarget}
                practiceCue={practiceCue}
                recorder={{ elapsedSeconds: elapsedTime, amplitudes, recordedCount, onStop: onStartStop }}
                transcript={{
                    tokens: isObjective ? fpDuringTokens : duringTokens,
                    words,
                    fillersPerMin: liveFillersPerMin(metricsFillerCount, elapsedTime),
                    chosenPrompt: pinVisible ? chosenPrompt : null,
                    chosenPromptTitle,
                    chosenPromptAttribution,
                    promptKind: lastKind ?? undefined,
                    onDismissPin: () => (isSampleKind ? setSamplePinDismissed(true) : setPromptReopened(false)),
                    showReopenChip,
                    onReopenPin: () => setPromptReopened(true),
                    // #1046 Focus Points: no filler chrome; the transcript footer speaks to coverage instead.
                    hideFillers: isObjective,
                    footer: isObjective ? 'Highlighted spans are where a point landed.' : undefined,
                    coverageMode: isObjective ? 'during' : undefined,
                    liveTextIncomplete,
                    micSilent: isListening && micSilent(heardRef.current, elapsedTime),
                    noWordsYet: isListening && noWordsYet(heardRef.current, elapsedTime),
                }}
                rail={objectiveDuringSlotC || objectiveDuringSlotD
                    ? <>{objectiveDuringSlotC}{objectiveDuringSlotD}</>
                    : (
                        <ThisRunRail
                            fillerCount={metricsFillerCount}
                            wordsPerMinute={livePace}
                            tip={heldTip?.headline ?? null}
                        />
                    )}
                // Slot B carries Focus Points' coverage nudge (F-1). PM ruling (#1498): Open Mic's held live tip has
                // ONE home, the THIS RUN rail (S-10), so slot B keeps its resting line rather than repeating it.
                nudge={isObjective ? nudge : null}
            />
        );
    }

    // after — transcript-only review (no retained audio).
    /*
     * Slot B — THE PRACTICE LOOP REVIEW, directly under the recorder, on ink (Design Correction Brief S-12).
     *
     * #1466 put the review first by rendering it as a band ABOVE the whole shell, because the old shell
     * had no full-width slot under the recorder for it to occupy. The shared slot map has one, so the
     * review now grows into the slot the coaching line already held in `before` and `during`, and no
     * state reorders anything. The wrapper keeps its test identity and its ref.
     *
     * #1422 P1 — Open Mic keeps its actions under the review. `Practice this again` is the only desktop
     * control wired to start the next take (`MobileActionBar` is hidden at `md`), so it must never be
     * replaced by the review. The handlers are `main`'s telemetry-wrapped `choosePracticeAgain` /
     * `chooseSeeAllSessions`, which emit `option_selected` before delegating. There is no fabricated
     * verdict: `verdictLine` and `fix` stay null (#1422). Focus Points' next action is `Retry this set`,
     * which lives with its points in the rail.
     */
    const afterReview = (
        <>
            {confidencePilot && !confidencePilot.askPost && <ConfidenceYouSaid state={confidencePilot} />}
            {practiceLoopReview && (
                <div
                    ref={practiceLoopBandRef}
                    data-testid={isObjective ? 'focus-practice-loop-review' : 'open-mic-practice-loop-review'}
                >
                    {practiceLoopReview}
                </div>
            )}
            {!isObjective && (
                <div className={practiceLoopReview ? 'mt-4' : undefined}>
                    <SessionVerdict verdictLine={null} fix={null} onPracticeAgain={choosePracticeAgain} onSeeAllSessions={chooseSeeAllSessions}
                        practiceAgainDisabled={repeatActionDisabled} practiceAgainDescribedBy={gateBlocksStart ? 'run-shape-blocked-reason' : undefined}
                        practiceAgainStarting={startupWaiting || repeatLinking} practiceAgainError={repeatError} />
                </div>
            )}
        </>
    );
    // Slot D. Focus Points stacks its outcome above its points; Open Mic keeps its interim card until the
    // during/after rail is rebuilt (S-10, Phase 5).
    const afterRail = isObjective && (objectiveAfterSlotC || objectiveAfterSlotD)
        ? <>{objectiveAfterSlotC}{objectiveAfterSlotD}</>
        : (
            <ThisRunCard
                // #1474 — "Count look wrong?" opens the existing Share Feedback dialog for this signed-in user.
                onCountLookWrong={openShareFeedback ?? undefined}
                fillers={reviewFillerCount}
                fillersPerMinute={reviewFillerCount !== null && reviewSeconds !== null && reviewSeconds > 0
                    ? (reviewFillerCount / reviewSeconds) * 60
                    : null}
                wordsPerMinute={reviewWpm}
                numbersUnavailableReason={savedTotalsUnavailable ? SAVED_NUMBERS_UNAVAILABLE_REASON : null}
                paceUnavailableReason={inAfter && reviewPace.kind === 'unavailable' ? SAVED_PACE_UNAVAILABLE_REASON : null}
                pausesPerMinute={reviewPauseRate}
                pausesUnavailableReason={reviewPauseReason}
                words={shownReviewWords}
            />
        );

    // S-14: the one owner of these numbers publishes them to the review card, so the still-coming state
    // shows exactly what the rail shows — never a second computation of the same run.
    const onDeviceCounts = {
        fillers: reviewFillerCount,
        wordsPerMinute: reviewWpm,
    };

    return (
        <OnDeviceCountsContext.Provider value={onDeviceCounts}>
            <SessionAfterState
                runShape={{
                    // The FINISHED take's duration: live `elapsedTime` has already normalized to 0 by now.
                    durationSeconds: reviewSeconds,
                    amplitudes: takeAmplitudes,
                    // Focus Points keeps an amplitude-only envelope; Open Mic marks its filler positions.
                    // Neither exposes a transport — there is no audio to play (S-11).
                    fillerBars: isObjective || confidencePostPending ? [] : fillerBars,
                    fillerCount: confidencePostPending ? null : reviewFillerCount,
                    counting: countPending,
                    showFillerLegend: !isObjective,
                    // The mic starts the next run of the SAME product through its telemetry-wrapped handler:
                    // Focus Points rebinds the completed brief (raw start would open Open Mic), and Open Mic
                    // records `option_selected` exactly as its "Practice again" does.
                    onStart: isObjective ? chooseRetryPoints : choosePracticeAgain,
                    // The before-state mic's gate, verbatim: a press here must be possible exactly when it is there.
                    disabled: Boolean(isButtonDisabled) || gateBlocksStart,
                    // #1533 (Codex P2, PM FIX NOW): the same owner-scoped reason the `before` mic shows. The refusal
                    // copy in the recorder status is removed once the gate is published, so without this the held
                    // after-session mic had no visible explanation on desktop.
                    blockedReason: gateBlocksStart ? gateNotice : focusStartNotice?.reason ?? null,
                    blockedLabel: gateBlocksStart ? undefined : focusStartNotice?.label,
                }}
                transcript={{
                    tokens: confidencePostPending ? renderedReviewTokens.map((t) => ({ text: t.text })) : renderedReviewTokens,
                    // Honest copy: the app retains no audio (transcript-only review), so highlights mark
                    // where each point landed rather than being audio-seek targets.
                    // §Duplication: the coverage FRACTION appears exactly once, in the rail — never repeated
                    // here. The FP header speaks to the highlights, not a second `n of m` scoreboard.
                    headerMeta: isObjective
                        ? (!confidencePostPending && coverage && coverage.coveredQuotes.length > 0
                            ? [wordsPart, 'highlights mark where each point landed'].filter(Boolean).join(' · ')
                            : (wordsPart ?? ''))
                        : (shownReviewWords === null ? '' : plural(shownReviewWords, 'word', 'words')),
                    stats: confidencePostPending ? '' : fillerStatsLine,
                    coverageMode: !confidencePostPending && isObjective && coverage && coverage.coveredQuotes.length > 0 ? 'after' : undefined,
                }}
                review={confidencePostPending && confidencePilot && authUserId
                    ? <ConfidencePostCard
                        post={confidencePilot.post}
                        feel={confidencePilot.feel}
                        // Fixed at Start: the target hook goes to `none` once the linked attempt resolves during save.
                        targetLabel={confidencePilot.linkedRepeat
                            ? 'How did your practice target feel this time?'
                            : isObjective ? 'Compared with your last take, making your points felt:' : 'Compared with your last take, this take felt:'}
                        onRate={(answer) => answerPost(authUserId, answer)}
                        onFeel={(answer) => answerFeel(authUserId, answer)}
                        onReveal={() => revealReview(authUserId)}
                    />
                    : afterReview}
                // Until the post questions are answered or skipped, nothing measured is shown (rail, highlights, counts).
                rail={confidencePostPending ? null : <>{afterRail}{inAfter && improvementTake && <>
                    <AfterTakeImprovement {...improvementTake} />
                    <AfterTakeRepeat sessionId={improvementTake.sessionId} ownerId={improvementTake.ownerId} />
                </>}</>}
                finalizing={isFinalizing}
                // #1046 Focus Points: highlights mean coverage here, not fillers — the footer says so, and
                // the filler breakdown is deferred to the delivery strip below (spec §4/§5).
                transcriptIncomplete={inAfter && transcriptIncomplete}
                slotBNotice={inAfter && effectiveReview.kind !== 'available'
                    ? localReviewText
                        ? <div data-testid="local-review-transcript" data-sentry-block className="space-y-2">
                            <p className="text-sm text-neutral-secondary">This transcript isn’t saved. You can read it until you leave.</p>
                            <p className="whitespace-pre-wrap break-words">{localReviewText}</p>
                        </div>
                        : effectiveReview.kind === 'unavailable' && isFinalizing && draftAtStop
                        ? <p data-testid="transcript-draft-at-stop" data-sentry-block className="whitespace-pre-wrap break-words text-neutral-secondary">{draftAtStop}</p>
                        : <ReviewTranscriptNotice view={effectiveReview} isFinalizing={reviewStillSettling} onRetry={onRetryReviewTranscript} />
                    : undefined}
                fillerFooter={confidencePostPending || (countPending && !isObjective) ? null : isObjective
                    ? (coverage && coverage.coveredQuotes.length > 0
                        ? <span data-testid="coverage-footer">Highlights show where each point landed.</span>
                        : null)
                    : <FillerBreakdown fillerData={reviewFillerData} stats={fillerStatsLine} evidence={reviewFillerEvidence} engine={reviewEngine} ownWords={savedTotals?.ownWordCounts} />}
            />
            {/*
                The delivery strip is gated on `coverage` (from #1423): with no retained authority there is
                no verdict to summarise, and a strip built from an absent evaluation would state a filler
                story about a session we cannot read.
            */}
            {isObjective && coverage && !confidencePostPending && (
                <FocusDeliveryStrip
                    fillerCount={reviewFillerCount ?? 0}
                    fillerData={reviewFillerData}
                    evidence={reviewFillerEvidence}
                    engine={reviewEngine}
                    ownWords={savedTotals?.ownWordCounts}
                    // Only a finished meaning check can say a point was not made.
                    hasMissedPoint={typeof coverage.verifiedDetected === 'number' && coverage.verifiedDetected < coverage.total}
                    signals={inAfter && reviewPauses.kind !== 'live' ? {
                        pace: reviewWpm === null ? null : String(Math.round(reviewWpm)),
                        pauses: reviewPauseRate,
                        fillers: reviewFillerRate,
                        reason: savedTotalsUnavailable ? SAVED_NUMBERS_UNAVAILABLE_REASON : reviewRatesUnavailable,
                    } : null}
                />
            )}
        </OnDeviceCountsContext.Provider>
    );
};

function wordCount(text: string): number {
    return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function liveFillersPerMin(fillerCount: number, elapsedSeconds: number): number {
    return elapsedSeconds > 0 ? Math.round((fillerCount / elapsedSeconds) * 60 * 10) / 10 : 0;
}
