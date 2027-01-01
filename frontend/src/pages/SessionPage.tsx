import React, { useRef, useEffect } from 'react';
// ... existing imports ...
import { ENGINE_RETIRE_UNCONFIRMED_MESSAGE, useSessionLifecycle } from '@/hooks/useSessionLifecycle';
import { cancelStartupAndRetry } from '@/services/startupRetry';
import { clearRetryCancelled, currentStartAttempt, markRetryCancelled } from '@/services/startAttemptRegistry';
import { useUnresolvedRecovery } from '@/hooks/useUnresolvedRecovery';
import { resolveReviewPace, resolveReviewPauses, resolveReviewTotals, selectSavedTakeMetrics } from '@/services/review/savedTakeMetrics';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { Button } from '@/components/ui/button';
import { closedTabSavedNotice } from '@/lib/closedTabSavedNotice';
import { SessionPageSkeleton } from '@/components/session/SessionPageSkeleton';
import { PrivacyUnavailableNotice } from '@/components/privacy/PrivacyUnavailableNotice';
import { UnresolvedRecoveryBanner } from '@/components/session/UnresolvedRecoveryBanner';
import { MobileActionBar } from '@/components/session/MobileActionBar';
import { useTakeMeaning } from '@/hooks/useTakeMeaning';
import { focusMeaningBarStatus, useFocusMeaningSetup, useMeaningFilesForLater } from '@/hooks/useFocusMeaningSetup';
import { useFocusStartBlock } from '@/hooks/useFocusStartBlock';
import { FOCUS_START_COPY } from '@/services/objective/meaning/meaningReadiness';
import { isPrivateModelBlockingStart, isPrivateModelCold } from '@/services/transcription/privateModelStartBlock';
import { StatusNotificationBar } from '@/components/session/StatusNotificationBar';
import { FreeformHelpOverlay } from '@/components/session/FreeformHelpOverlay';
import { SttStatus } from '@/types/transcription';
import { SessionOverhaulView } from '@/components/session/SessionOverhaulView';
import { isConfidenceCheckPilotEnabled } from '@/config/confidenceCheckPilot';
import { noteTakeStart } from '@/services/confidenceCheck/pilotState';
import { TrialCountdownChip } from '@/components/session/TrialCountdownChip';
import { TrialEndedPanel } from '@/components/session/TrialEndedPanel';
import { isTrialExpiredRefusal, trialCountdown } from '@/components/session/trialStatus';
import { arePaymentsEnabled } from '@/config/appRuntimeConfig';
import { SavedSessionReturn } from '@/components/session/SavedSessionReturn';
import { restorableSession, restoreRefused } from '@/components/session/restorableSession';
import { ObjectiveSetupDialog } from '@/components/practice/ObjectiveSetupDialog';
import { chooseFocusPoints, chooseOpenMic, isTakeInFlight } from '@/services/practiceProductSelection';
import { usePracticeHistory } from '@/hooks/usePracticeHistory';
import { useTranscriptionContext } from '@/providers/useTranscriptionContext';
import { useSessionStore } from '@/stores/useSessionStore';
import { reconciliationStatusCopy } from '@/utils/finalizedSessionAnalysis';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import AISuggestions from '@/components/session/AISuggestions';
import { FINISHING_LAST_SESSION, progressGateNotice } from '@/services/progress/progressStartGate';
import { useSession } from '@/hooks/useSession';
import { useQueryClient } from '@tanstack/react-query';
import { resolveTranscriptView } from '@/lib/storage';
import { coachingReadsFirstPartOnly } from '@/services/review/coachingReach';
import { useRepeatPracticeTarget } from '@/services/progress/repeatPracticeTarget';
import { MIC_NO_SOUND_YET, MIC_NO_SOUND_YET_DETAIL } from '@/utils/micSilence';
import { useInPageRepeat } from '@/hooks/useInPageRepeat';
import { armPracticeCue, dropUnusedPracticeCue, usePracticeCue } from '@/services/progress/practiceCue';
import type { LocalTranscriptReview } from '@/services/SpeechRuntimeController';

/**
 * #1258 PR 4: a `?review=` value is read only when it has a session id's shape (a UUID in production; the E2E double
 * mints `session-…` ids). Anything else is dropped at once; a well-shaped id that is not this user's row reads as no
 * row (RLS) or a failed read, and is dropped the same way.
 */
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** #1258 C10 — the long-wait notice threshold, counted from the press (spec row 3). An escalation, not a target. */
const STARTUP_SLOW_NOTICE_MS = 10_000;
/** How long Try again waits for the cancelled attempt to unwind before giving up (it then starts nothing). */
const STARTUP_RETRY_SETTLE_MS = 5_000;
/** #1258 C10: the live slot's copy at the real-frame boundary, replacing the controller's generic RECORDING message. */
const SPEAK_NOW_MESSAGE = 'Speak now';
const RECORDING_ACTIVE_MESSAGE = 'Recording active';

/**
 * ARCHITECTURE:
 * SessionPage is now a "Thin View" component.
 * All complex state orchestration, timer logic, and persistence flows 
 * have been extracted into useSessionLifecycle.
 */

export const SessionPage: React.FC = () => {
    // #1222: the session overhaul is the ONLY session page (PO 2026-08-08). The legacy two-column body was
    // retained behind a never-true flag pending this test-migration ticket (#1231); it and its now-unused
    // imports have been removed. The live trial-unavailable notice it used to host was relocated into the
    // live chrome below (never silently dropped).
    const { session: authSession, signedOutByUser } = useAuthProvider();
    // #1033 A5/A6: the resolved authenticated owner. Recovery reads/rehydration are scoped to it and
    // fail closed while it is unresolved — never an unscoped read.
    const authUserId = authSession?.user?.id ?? null;
    // C10 Try again re-reads the CURRENT owner at its destructive boundary, not the one captured when it rendered.
    const authUserIdRef = useRef(authUserId);
    useEffect(() => { authUserIdRef.current = authUserId; }, [authUserId]);
    // ...and whether this page is still the one on screen (a left page never restarts a take).
    const mountedRef = useRef(true);
    useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
    // #1415 — the SAME gate reason the desktop mic card renders, derived from the same authority.
    // Mobile previously had no access to it at all, so a blocked cold press on a phone was a dead
    // control with no explanation available even in principle.
    const progressGate = useSessionStore((st) => st.progressGate);
    const progressGateResolvedFor = useSessionStore((st) => st.progressGateResolvedFor);
    const mobileStartBlockedReason = progressGateNotice(
        progressGate,
        progressGateResolvedFor === (authUserId ?? ''),
    );
    const { runtimeState } = useTranscriptionContext();
    const transcriptContainerRef = useRef<HTMLDivElement>(null);
    const previousTranscriptScrollHeightRef = useRef(0);
    // #1222: real session history feeds the overhaul's Progress card (slot C, aggregate).
    const { data: practiceHistory } = usePracticeHistory();
    // #1033 Part-2b: authoritative engine-selection lock + pending recovery, published by the controller.
    const engineSelectionLocked = useSessionStore(state => state.engineSelectionLocked);
    const pendingResolutionKind = useSessionStore(state => state.pendingResolutionKind);
    const leftTakeSaving = useSessionStore(state => state.leftTakeSaving);
    const automaticStopReason = useSessionStore(state => state.automaticStopReason);
    const sessionSaved = useSessionStore(state => state.sessionSaved);
    const isTranscriptFinalizing = useSessionStore(state => state.isTranscriptFinalizing);
    const draftAtStop = useSessionStore(state => state.frozenTranscriptAtStop);
    // #1089: the duration of the session under review. Falls back to the live timer while recording
    // (the snapshot is only published at stop); after a stop the live timer is 0 but this is not.
    const completedSessionDurationSeconds = useSessionStore(state => state.completedSessionDurationSeconds);
    const finalizedAnalysis = useSessionStore(state => state.finalizedAnalysis);
    const completedSessionId = useSessionStore(state => state.completedSessionId);
    const location = useLocation();
    const [localTranscriptReview, setLocalTranscriptReview] = React.useState<
        (LocalTranscriptReview & { locationKey: string }) | null
    >(null);
    const localReviewGeneration = useRef(0);
    const previousReviewScope = useRef({ owner: authUserId, key: location.key });
    const ownReviewReplace = useRef<{ marker: string; fromKey: string; pathname: string; search: string } | null>(null);
    const locationState: unknown = location.state;
    const navigationState = locationState && typeof locationState === 'object'
        && Object.getPrototypeOf(locationState) === Object.prototype
        ? locationState as Record<string, unknown> : null;
    const clearLocalTranscriptReview = React.useCallback(() => {
        localReviewGeneration.current += 1;
        ownReviewReplace.current = null;
        setLocalTranscriptReview(null);
    }, []);
    // <Routes location={location}> supplies POP even for a real replace. Only our in-flight
    // replace carries this one-use marker; URL, owner and history-entry boundaries still apply.
    const fromOwnReviewReplace = Boolean(
        ownReviewReplace.current && navigationState?.practiceLocalReviewReplace === ownReviewReplace.current.marker
        && ownReviewReplace.current.fromKey === previousReviewScope.current.key
        && ownReviewReplace.current.fromKey !== location.key
        && ownReviewReplace.current.pathname === location.pathname
        && ownReviewReplace.current.search === location.search && location.hash === '',
    );
    React.useLayoutEffect(() => {
        const previous = previousReviewScope.current;
        previousReviewScope.current = { owner: authUserId, key: location.key };
        if (signedOutByUser || previous.owner !== authUserId || (previous.key !== location.key && !fromOwnReviewReplace)) {
            clearLocalTranscriptReview();
        } else if (fromOwnReviewReplace) {
            ownReviewReplace.current = null;
            setLocalTranscriptReview(review => review?.locationKey === previous.key
                ? { ...review, locationKey: location.key } : null);
        }
    }, [authUserId, signedOutByUser, location.key, fromOwnReviewReplace, clearLocalTranscriptReview]);
    React.useLayoutEffect(() => () => { localReviewGeneration.current += 1; }, []);
    useEffect(() => {
        // A document can leave without React unmounting (the browser Back/Forward cache).
        const restoredFromCache = (event: PageTransitionEvent) => {
            if (event.persisted) clearLocalTranscriptReview();
        };
        window.addEventListener('pagehide', clearLocalTranscriptReview);
        window.addEventListener('pageshow', restoredFromCache);
        return () => {
            window.removeEventListener('pagehide', clearLocalTranscriptReview);
            window.removeEventListener('pageshow', restoredFromCache);
        };
    }, [clearLocalTranscriptReview]);
    const beginLocalTranscriptReview = React.useCallback(() => {
        if (!authUserId || signedOutByUser) return undefined;
        const generation = localReviewGeneration.current;
        const startUrl = typeof window !== 'undefined' ? window.location.href : null;
        return (review: LocalTranscriptReview) => {
            if (review.ownerId !== authUserId || !review.recordingId
                || localReviewGeneration.current !== generation
                || (startUrl !== null && startUrl !== window.location.href)) return;
            setLocalTranscriptReview({ ...review, locationKey: location.key });
        };
    }, [authUserId, signedOutByUser, location.key]);
    // #1258 RWT round 2 C — the recovered take's review licence (see useSessionLifecycle / SessionOverhaulView).
    const recoveredSaveSessionId = useSessionStore(state => state.recoveredSaveSessionId);
    // #1306 Option A: the terminal review's word count + filler breakdown come from the FINAL snapshot (captured
    // before the transcript/chunks were purged), never from the now-empty live transcript or the live fillerData
    // (which the useFillerWords sync zeroes once the chunks are purged).
    const finalizedWordCount = useSessionStore(state => state.finalizedWordCount);
    const finalizedTranscriptIncomplete = useSessionStore(state => state.finalizedTranscriptIncomplete);
    const finalizedFillerData = useSessionStore(state => state.finalizedFillerData);
    // #1258 C10 — the honest wait: from the accepted press until capture is live on real frames.
    const startupWaitStartedAt = useSessionStore(state => state.startupWaitStartedAt);
    const captureLive = useSessionStore(state => state.captureLive);
    const micNoSound = useSessionStore(state => state.micNoSound);
    const startupWaiting = startupWaitStartedAt !== null && !captureLive;
    const [startupSlow, setStartupSlow] = React.useState(false);
    const [startupRetryPending, setStartupRetryPending] = React.useState(false);
    React.useEffect(() => {
        // Live capture ends the wait; the press time is never carried into the next take.
        if (captureLive && startupWaitStartedAt !== null) useSessionStore.getState().setStartupWaitStartedAt(null);
    }, [captureLive, startupWaitStartedAt]);
    React.useEffect(() => {
        if (!startupWaiting || startupWaitStartedAt === null) { setStartupSlow(false); return; }
        // 10 s counted from the PRESS (a joined attempt keeps its original clock; a replacement sets a new one).
        const remaining = STARTUP_SLOW_NOTICE_MS - (Date.now() - startupWaitStartedAt);
        if (remaining <= 0) { setStartupSlow(true); return; }
        setStartupSlow(false);
        const timer = setTimeout(() => setStartupSlow(true), remaining);
        return () => clearTimeout(timer);
    }, [startupWaiting, startupWaitStartedAt]);
    // #1046 slice 5a: per-point Focus Points coverage, published by the stop seam after an objective
    // session finalizes; null for Open Mic sessions (and cleared at the next recording start).
    const objectiveCoverageResult = useSessionStore(state => state.objectiveCoverageResult);
    const objectiveCoverageFailed = useSessionStore(state => state.objectiveCoverageFailed);
    const objectiveCoverageDetection = useSessionStore(state => state.objectiveCoverageDetection);
    // #1046 Focus Points: a bound brief means this is a Focus Points session — slot D shows the declared
    // points (before/during) then their resolved coverage (after), and the header help reads "How Focus
    // Points works". null ⇒ an Open Mic session (unchanged).
    const activeObjectiveBrief = useSessionStore(state => state.activeObjectiveBrief);
    const practiceTarget = useRepeatPracticeTarget(authUserId, activeObjectiveBrief, signedOutByUser);
    // #1264 — the optional Open Mic Practice Focus (persists through a "Practice this next" repeat).
    const practiceFocus = useSessionStore(state => state.practiceFocus);
    // #1046 G6/G7 — the finished-brief snapshot, so the after-state review keeps its Focus Points coverage
    // after the live brief is cleared on save (see SpeechRuntimeController / SessionOverhaulView).
    const completedObjectiveBrief = useSessionStore(state => state.completedObjectiveBrief);
    // The product the latest take was RECORDED as (see `reviewIsFocusPoints`).
    const reviewedTakeProduct = useSessionStore(state => state.reviewedTakeProduct);
    const isObjectiveSession = Boolean(activeObjectiveBrief);
    /**
     * #1407 — which points-setup flow is open, if any.
     *
     * 'edit' seeds the form from the ACTIVE brief; 'new' opens it blank. Both were unreachable before:
     * SessionOverhaulView accepted `onEditPoints` and `onNewSet` and forwarded them to FocusPointsRail,
     * but SessionPage never passed either, so both buttons were permanently `undefined` and never
     * rendered. `onRetry` had a `?? onStartStop` fallback, which is why only Retry worked.
     */
    const [pointsSetupMode, setPointsSetupMode] = React.useState<null | 'edit' | 'new'>(null);
    /**
     * #1409s — CANCELLATION IS AUTHORITATIVE.
     *
     * `startObjectiveBrief` is awaited inside the form, and `onReady` fires when it resolves — whether or
     * not the dialog is still open. A user who pressed Save, changed their mind and closed the dialog
     * could therefore have the completed request bind a brief, clear their completed review and reset the
     * session afterwards: the app acting on an instruction the user had visibly withdrawn.
     *
     * Each opening gets a token. Closing the dialog retires it, so a late completion carrying a retired
     * token changes nothing. A ref, not state, because the guard must read the value as it is when the
     * promise settles — a closure over state would see whatever was current when the dialog rendered.
     */
    const setupTokenRef = React.useRef(0);
    const openSetup = React.useCallback((mode: 'edit' | 'new') => {
        // Deliberately does NOT mint a token: every path that ENDS an opening retires it, so a fresh
        // mint here was unreachable. No mutation could kill it, which is how that was found.
        setPointsSetupMode(mode);
    }, []);
    /**
     * Ends an opening and retires whatever it started. Used by cancel AND by a successful save, so a
     * second settlement from the same opening — a double-pressed Save — cannot act after the dialog has
     * gone. Retiring happens first, because the ending is the user's decision and anything still running
     * was begun before it.
     */
    const closeSetup = React.useCallback(() => {
        setupTokenRef.current += 1;
        setPointsSetupMode(null);
    }, []);
    /**
     * #1409s RETURN — LEAVING THE PAGE ENDS THE OPENING TOO.
     *
     * Closing the dialog retires its token, but navigating away does not go through that path: the
     * component simply unmounts. A save still in flight then settled against a page the user had left
     * and mutated the GLOBAL session store — binding a brief, clearing a review, resetting the session
     * — with no surface on screen to show it happening. Unmount is as final a withdrawal as pressing
     * Escape, so it retires the opening the same way.
     */
    React.useEffect(() => () => { setupTokenRef.current += 1; }, []);
    // #891 — engine-specific finalize RTF (self-corrects from real decodes) for the "Finalizing… ~Ns"
    // countdown; the estimate itself is computed below once the recording duration is in scope.

    const {
        isListening,
        metrics,
        sttStatus,
        modelLoadingProgress,
        privateModelStatus,
        mode,
        elapsedTime,
        handleStartStop,
        startedATakeHere,
        showAnalyticsPrompt,
        // #1407 P1: the terminal analytics prompt is LIFECYCLE-owned, not store state, so clearing the
        // store left the page in its `after` projection and showed a brand-new brief through
        // completed-review semantics. Leaving that state is part of starting a new set.
        setShowAnalyticsPrompt,
        settleReviewLatency,
        sessionFeedbackMessage,
        micLevel,
        hasSpeechActivity,
        transcriptContent,
        interimTranscript,
        canUsePrivateStt,
        isButtonDisabled,
        usageLimit,
    } = useSessionLifecycle({ beginLocalTranscriptReview, clearLocalTranscriptReview });
    useEffect(() => {
        if (isListening) clearLocalTranscriptReview();
    }, [isListening, clearLocalTranscriptReview]);

    // #1033 Part-2b (A5/A6): all owner-scoped recovery orchestration lives in this hook —
    // owner-scoped read, fail-closed on unresolved auth, same-user rehydrate-once, account-change
    // isolation, and scoped (never destructive no-arg) draft deletion.
    const { recoveryDraft, checkingInterrupted, dismissRecoveryDraft, closedTabSaved, dismissClosedTabSaved } = useUnresolvedRecovery({
        authUserId,
        isListening,
        sessionSaved,
        transcriptContent,
    });

    // Keep live transcript pinned only while the user is already reading the latest text.
    useEffect(() => {
        const container = transcriptContainerRef.current;
        if (container && transcriptContent) {
            const previousScrollHeight = previousTranscriptScrollHeightRef.current;
            const previousDistanceFromBottom = previousScrollHeight - container.clientHeight - container.scrollTop;
            const wasAtBottom = previousScrollHeight <= container.clientHeight || previousDistanceFromBottom <= 48;

            if (wasAtBottom) {
                container.scrollTop = container.scrollHeight;
            }

            previousTranscriptScrollHeightRef.current = container.scrollHeight;
        }
    }, [transcriptContent, interimTranscript]);

    const navigate = useNavigate();

    // #1416 F-05 — THE REVIEW READER THE PURGE DOCSTRING ALREADY ASSUMED.
    //
    // `purgeTranscriptWorkingMemory` empties the live transcript at finalization by contract, and its
    // own comment says clearing it "never affects the save, a Retry Save, or the review reader".
    // That reader was never built, so the after-state kept rendering the emptied buffer and the user
    // watched their words vanish at the moment they were told the session was saved.
    //
    // Nothing new is introduced here: `useSession` already fetches the saved row and
    // `resolveTranscriptView` is documented as "the ONE place that decides whether a session's
    // transcript may be shown", shared with the PDF so the two cannot drift. This connects them.
    // #1422 — the ID COMES FROM PERSISTENCE, not from the optional analysis that usually accompanies it.
    //
    // `finalizedAnalysis` is published only when the finalized reconciliation ALSO succeeded, and that
    // reconciliation's failure is explicitly caught as non-fatal. A session could therefore save
    // perfectly, show the after-state, and leave this reader with no id at all — the query never
    // enabled, the settling expression never false, and the saved transcript replaced indefinitely by
    // "Loading your transcript…" for a session that had finished saving. Preferring the analysis id
    // keeps existing behaviour wherever it exists; falling back to the persisted id is what makes an
    // optional extra unable to take the user's transcript away.
    const reviewSessionId = finalizedAnalysis?.sessionId ?? completedSessionId ?? null;
    // PO 2026-12-23 (#8, A6): the controller-published saved-take numbers, used only for THIS take and THIS owner.
    const savedTakeSnapshot = useSessionStore(state => state.savedTakeSnapshot);
    const savedTakeMetrics = selectSavedTakeMetrics(savedTakeSnapshot, reviewSessionId, authUserId);
    const queryClient = useQueryClient();
    // J5.c: a take recovered, as interrupted, on return shows in History at once (History's list is otherwise cached).
    React.useEffect(() => {
        if (closedTabSaved) void queryClient.invalidateQueries({ queryKey: ['interruptedTakes'] });
    }, [closedTabSaved, queryClient]);
    const {
        data: savedSession, isFetching: reviewFetching,
        // How many times the query layer has failed and retried THIS read. It is progress, not noise:
        // see the bound below.
        failureCount: reviewFailureCount,
    } = useSession(reviewSessionId ?? undefined);
    // 2026-12-23: a confirmed save (completedSessionId is this take) never shows a timer pace; it shows the owned
    // snapshot, else the same-take/owner persisted row, else unavailable.
    const savedTakeInput = {
        snapshotMetrics: savedTakeMetrics, savedRow: savedSession ?? null, reviewSessionId, authUserId,
        saveConfirmed: completedSessionId !== null && completedSessionId === reviewSessionId,
    };
    const reviewPace = resolveReviewPace(savedTakeInput);
    const reviewTotals = resolveReviewTotals(savedTakeInput);
    const reviewPauses = resolveReviewPauses(savedTakeInput);
    // Server state decides. `isFinalizing` only separates "still settling" from "we could not load
    // it" — two readings of `unavailable` that need different sentences and that a saved-row resolver
    // cannot tell apart, because finalization is a client lifecycle.
    const reviewTranscript = resolveTranscriptView(savedSession ?? null);
    // This is a display-only exception for the live page, not a saved transcript or a coaching input.
    const localReviewText = showAnalyticsPrompt && !isListening && !signedOutByUser
        && localTranscriptReview?.ownerId === authUserId
        && localTranscriptReview.sessionId === completedSessionId && localTranscriptReview.sessionId === reviewSessionId
        && (localTranscriptReview.locationKey === location.key || fromOwnReviewReplace)
        && (reviewTranscript.kind === 'not_captured' || reviewTranscript.kind === 'unavailable')
        ? localTranscriptReview.text : null;

    /**
     * #1422 — A STALLED READ MUST SETTLE, NOT SPIN FOREVER — AND MUST BE ABANDONED, NOT JUST IGNORED.
     *
     * `reviewStillSettling` reported "still loading" for as long as `reviewFetching` was true, and a
     * request that never answers keeps that true indefinitely. The notice then renders "Loading your
     * transcript…" permanently, with no Retry — because Retry belongs to the FAILED reading, not the
     * pending one. The user is left on a spinner for a session that saved perfectly well, with nothing
     * to press.
     *
     * Bounding the wait converts "we are still asking" into "we could not load it", which is the honest
     * statement once we have stopped expecting an answer — and it is the reading that offers recovery.
     *
     * The bound also CANCELS the read. Deciding to stop believing a request while letting it run is not
     * a bound, it is a leak: the abandoned request can still resolve and publish its row into the query
     * cache under `['session', id]` after this reader is gone or has moved to another session, so the
     * next reader inherits an answer nobody asked for. `cancelQueries` makes React Query DISCARD that
     * answer instead of adopting it. The request itself is left to finish and be thrown away — see
     * `useSession` for why aborting it at the wire is not an option here.
     *
     * Because cancelling settles the query, `reviewFetching` goes false as a CONSEQUENCE of the timeout.
     * The verdict therefore cannot be reset on that transition — doing so would erase the very state the
     * cancellation just established, and the UI would fall back to "still settling" forever. It is reset
     * where a genuinely new read begins: a change of session, or an explicit Retry.
     *
     * Fail-closed is preserved: a timed-out read leaves `reviewTranscript.kind` un-`available`, so the
     * automatic Gemini request still cannot fire. A stall must never become a doomed request.
     */
    /**
     * STALLED MEANS "NO PROGRESS", NOT "TAKING A WHILE".
     *
     * Measuring the bound against wall-clock alone was wrong, and CI proved it three times. React Query
     * retries a failed read on its own with exponential backoff, and that ladder plus the requests
     * themselves can run most of fifteen seconds — so a read that was recovering normally looked
     * identical to one that had died. While the bound only changed what the UI said, that mistake was
     * invisible. Once the bound also CANCELS, it started killing recoveries that used to succeed, and
     * saved sessions stopped rendering their transcript.
     *
     * The timer is therefore restarted on every retry (`reviewFailureCount` is in the effect's
     * dependencies), so the bound means fifteen seconds during which the query layer made no attempt at
     * all. That is what being stuck actually looks like.
     */
    const REVIEW_READ_TIMEOUT_MS = 15_000;
    /**
     * ABANDONING A READ MUST NOT MEAN GIVING UP ON IT.
     *
     * Cancelling on the first bound and stopping there was a REGRESSION, and CI caught it: the Focus
     * Points after-state derives its coverage card from this transcript, so a first read that merely ran
     * long lost the user their coverage permanently, with no request left in flight to recover it. The
     * previous behaviour hid that by letting the abandoned request publish late — which is the leak, not
     * a feature, but it was doing real work.
     *
     * So the bound cancels the obsolete request AND starts one fresh read. The obsolete answer can no
     * longer land in the cache, and the user still gets their transcript without pressing anything. The
     * second bound is the end of it: two stalled reads is a stall, and that is when the honest
     * `unavailable` reading with a Retry belongs on screen. Bounded, so this can never become a
     * self-renewing request loop against a server that is already struggling.
     */
    const REVIEW_READ_MAX_ATTEMPTS = 2;
    /**
     * ONE piece of state, because the budget and the verdict are the same fact.
     *
     * A separate boolean derived from `reviewFetching` could not express this. Cancelling settles the
     * query, so `reviewFetching` goes FALSE for the moment between abandoning one read and starting the
     * next — and during that moment a `reviewFetching`-derived verdict said "we could not load it" and
     * offered Retry, while a fresh request was already on its way. A recovery that flashes failure at
     * the user first is not a recovery.
     */
    const [reviewReadAttempt, setReviewReadAttempt] = React.useState(0);
    const [reviewShownFor, setReviewShownFor] = React.useState<string | null>(null);
    const [reviewUnavailableFor, setReviewUnavailableFor] = React.useState<string | null>(null);
    const reviewReadTimedOut = reviewReadAttempt >= REVIEW_READ_MAX_ATTEMPTS;
    // NOTE: an extra "recovering between attempts" flag was added here and then REMOVED as redundant.
    // Mutating it away left the casualty that asserts the surface still reads `pending` after the first
    // bound still passing, because `resetQueries` marks the query fetching in the same update that spends
    // the attempt — so `reviewFetching` already covers the window. The requirement is pinned by that
    // casualty rather than by a second flag no test can distinguish.

    // A verdict belongs to the session it was reached for. A new session starts unjudged, and its
    // budget starts over — a previous session's exhausted attempts must not condemn this one's first read.
    React.useEffect(() => {
        setReviewReadAttempt(0);
    }, [reviewSessionId]);

    React.useEffect(() => {
        if (!reviewFetching || reviewReadTimedOut) return;
        const timer = setTimeout(() => {
            // Cancel the QUERY, not the request. React Query discards a cancelled query's result rather
            // than publishing it under its key, which is the leak this finding is about. Aborting the
            // request itself was tried twice and killed reads that were going to succeed.
            void queryClient.cancelQueries({ queryKey: ['session', reviewSessionId] }).then(() => {
                setReviewReadAttempt((spent) => {
                    if (spent + 1 < REVIEW_READ_MAX_ATTEMPTS) {
                        // `resetQueries` on an ACTIVE query already starts its replacement read, so
                        // chaining `refetchReview()` after it does not "make sure" a read happens — it
                        // adds a second one. Measured: with the chain, the two-attempt budget issued
                        // THREE reads, the extra one landing at the second bound, after the surface had
                        // settled and stopped accounting for it.
                        void queryClient.resetQueries({ queryKey: ['session', reviewSessionId] });
                    }
                    return spent + 1;
                });
            });
        }, REVIEW_READ_TIMEOUT_MS);
        return () => clearTimeout(timer);
        // `reviewReadAttempt` is a dependency, not an incidental one: spending an attempt is what must
        // restart the timer for the NEXT one. Without it, nothing in this list changes when the first
        // bound fires, so the effect never re-runs, no second timer is ever armed, and a read that
        // stalls again after its automatic retry spins forever — the original defect, restored one
        // layer down. It went unnoticed because the real query's state churns across the cancel and
        // happened to re-run the effect for unrelated reasons.
    }, [reviewFetching, reviewFailureCount, reviewReadAttempt, reviewReadTimedOut, reviewSessionId,
        queryClient]);

    /**
     * #1422 P2 — CANCEL THE EXACT KEY AS THE OBSERVER RETIRES.
     *
     * I previously argued this was unfalsifiable, and I was wrong about the observable rather than
     * about the mechanism. My casualty asked whether a retired read could change the CURRENT surface —
     * it cannot, because the retired read lands under its own key. The reachable harm is a LATER
     * observer: `useSession` sets `staleTime` to five minutes, so A's late answer sits fresh under
     * `['session', A]`, and a user who navigates back to A within that window is served a transcript
     * that B's save has since expired. The wire request is deliberately never aborted here, so that
     * late answer really does arrive.
     *
     * Cancelling the exact captured key on retirement discards it instead. Scoped with `exact` so a
     * sibling key is untouched, and captured in the closure so the cancel names the RETIRING id rather
     * than whatever is current by the time the cleanup runs.
     */
    React.useEffect(() => {
        if (!reviewSessionId) return;
        const retiringId = reviewSessionId;
        return () => {
            void queryClient.cancelQueries({ queryKey: ['session', retiringId], exact: true });
        };
    }, [reviewSessionId, queryClient]);

    // WHAT THE EARLIER "PROVED REDUNDANT" NOTE GOT WRONG, kept because the reasoning error is the
    // useful part: it asked whether a retired read could change the CURRENT surface, which it cannot,
    // and concluded no cancel was needed. The question the finding was actually about is what a LATER
    // observer of the same key is served. Two casualties now pin both halves — `a read RETIRED by a
    // session change cannot publish under its old identity`, and the stale-cache one above it.

    const reviewStillSettling = !reviewReadTimedOut
        // `finalizedAnalysis` is deliberately NOT part of this. It is optional, so waiting on it meant a
        // reconciliation failure left the surface claiming to be loading for the rest of the session.
        // What we are actually waiting for is a saved session to read and a read to settle.
        && (isTranscriptFinalizing || reviewFetching || !(showAnalyticsPrompt && !!reviewSessionId));

    /**
     * #1428's review-latency measurement, re-applied on top of #1422's settling predicate.
     *
     * Both changes landed on this line: #1428 added the measurement, #1422 rewrote what
     * `reviewStillSettling` MEANS — it no longer waits on the optional `finalizedAnalysis`, and it
     * goes false when a stalled read is abandoned. The effect reads only the flag, so it needs no
     * change, and the new predicate makes the measurement strictly better: a read that times out now
     * settles as `unavailable` instead of never being measured at all.
     */
    useEffect(() => {
        if (!reviewStillSettling && showAnalyticsPrompt) {
            settleReviewLatency(reviewTranscript.kind === 'available' ? 'available' : 'unavailable');
        }
    }, [reviewStillSettling, reviewTranscript.kind, settleReviewLatency, showAnalyticsPrompt]);

    // ── #1258 PR 4 (Rev 2 §4, D1): Back to the completed session ─────────────────────────────────────────────────────
    // The after-state flag (`showAnalyticsPrompt`) is lifecycle state, so a remount — browser Back from Progress, a
    // reload — reset the page to `before` while the saved session still existed (Production run 37706942773). The
    // confirmed save therefore names the session in the URL, and a page that re-enters on that URL restores it
    // read-only from its saved row. It never starts a recording and never requests coaching.
    // Same idle condition as `beforeState` below, computed here because hooks must run before the skeleton return.
    const idleState = !isListening && !showAnalyticsPrompt && !isTranscriptFinalizing;
    const [searchParams, setSearchParams] = useSearchParams();
    const reviewParam = searchParams.get('review');
    const setReviewParam = React.useCallback((id: string | null, state = locationState) => {
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            if (id) next.set('review', id); else next.delete('review');
            return next;
        }, { replace: true, state }); // the save must not add a history entry (§4.1)
    }, [setSearchParams, locationState]);
    // The history entry the review on screen was named on.
    const reviewEntry = useRef<{ sessionId: string; key: string } | null>(null);
    // §4.1: the confirmed save puts the saved session's id in the URL.
    useEffect(() => {
        if (showAnalyticsPrompt && completedSessionId && reviewParam === completedSessionId) {
            reviewEntry.current = { sessionId: completedSessionId, key: location.key };
        }
        if (showAnalyticsPrompt && completedSessionId && reviewParam !== completedSessionId) {
            // PO human test 2026-12-27: choosing Open Mic in the product menu over a finished Focus Points take opened plain
            // `/session`, and naming the review again put it straight back, so the menu looked dead. A new entry without the
            // review, once it was named, is the person leaving it: the page returns to its start, as for a new set. Back
            // still reopens the saved session. Never over a take that is still settling; its product choice waits too.
            if (reviewParam === null && reviewEntry.current?.sessionId === completedSessionId
                && reviewEntry.current.key !== location.key && !isTakeInFlight()) {
                reviewEntry.current = null;
                useSessionStore.getState().resetForNewObjectiveSet();
                setShowAnalyticsPrompt(false);
                return;
            }
            if (localTranscriptReview?.sessionId === completedSessionId && localTranscriptReview.locationKey === location.key) {
                if (ownReviewReplace.current?.fromKey === location.key) return;
                // Do not reshape non-record state. No secure marker or mergeable state means no handoff.
                const marker = (locationState == null || navigationState) ? globalThis.crypto?.randomUUID?.() : undefined;
                if (marker) {
                    const next = new URLSearchParams(location.search);
                    next.set('review', completedSessionId);
                    ownReviewReplace.current = { marker, fromKey: location.key, pathname: location.pathname, search: `?${next}` };
                    setReviewParam(completedSessionId, { ...navigationState, practiceLocalReviewReplace: marker });
                    return;
                }
            }
            setReviewParam(completedSessionId);
        }
    }, [showAnalyticsPrompt, setShowAnalyticsPrompt, completedSessionId, reviewParam, setReviewParam, localTranscriptReview, location, locationState, navigationState]);
    // The in-memory after state wins: only a page that never showed it (Back, reload) restores from the URL. Leaving the
    // live after state in place ("Practice again?", a new set) is a fresh take, so it drops the parameter.
    const sawAfterStateRef = useRef(false);
    const wasAfterStateRef = useRef(false);
    if (showAnalyticsPrompt) sawAfterStateRef.current = true;
    useEffect(() => {
        if (wasAfterStateRef.current && !showAnalyticsPrompt) {
            clearLocalTranscriptReview();
            if (reviewParam !== null) setReviewParam(null);
            else sawAfterStateRef.current = false; // left by navigation: Back may restore it from its URL
        }
        wasAfterStateRef.current = showAnalyticsPrompt;
    }, [showAnalyticsPrompt, reviewParam, setReviewParam, clearLocalTranscriptReview]);
    // A new take clears the parameter before it records (§4.2).
    useEffect(() => {
        if (isListening && reviewParam !== null) setReviewParam(null);
    }, [isListening, reviewParam, setReviewParam]);
    const restoreId = !sawAfterStateRef.current && idleState && reviewParam !== null && SESSION_ID_RE.test(reviewParam) ? reviewParam : null;
    const restored = useSession(restoreId ?? undefined, { revalidateOnMount: true });
    // #1573 Codex P1 4222489737: only a read made for THIS visit counts. A cached row may still hold transcript text the
    // server has since expired (newest-one retention), so it is never rendered, owner-checked or refused on.
    // #1573 Codex P1 4223029898 / P2 4223017352: a FAILED refetch also sets isFetchedAfterMount while React Query keeps
    // the cached data, so a row is supplied only from a SUCCESSFUL fresh read; a failed one is refused (falls back).
    const restoredFresh = restored.isFetchedAfterMount;
    const restoredFreshSuccess = restoredFresh && restored.isSuccess && !restored.isError;
    // Not a session id, not found, not this user's (RLS on a fresh read; the owner check on a cached one) or a failed read:
    // plain `/session`, no error UI. Nothing from a row is shown unless its owner is the signed-in user.
    useEffect(() => {
        if (reviewParam === null || sawAfterStateRef.current || !idleState) return;
        const invalid = !SESSION_ID_RE.test(reviewParam);
        const refused = restoreId !== null && restoredFresh
            && (restored.isError || (restored.isSuccess && restoreRefused(restored.data, restoreId, authUserId)));
        if (invalid || refused) setReviewParam(null);
    }, [reviewParam, idleState, restoreId, restoredFresh, restored.isError, restored.isSuccess, restored.data, authUserId, setReviewParam]);
    const restoredSession = restorableSession(restoredFreshSuccess ? restored.data : undefined, restoreId, authUserId);

    // #1258 PR A — prepare the NEXT take's fresh engine while this review is on screen, so `Practice again?` does not pay
    // the engine build inside the press. Only once this take is fully done: save + finalization published, Progress gate
    // clear, no Retry Save/attribution recovery pending, runtime READY, page visible. The controller enforces
    // destroy-before-create and stands down on any change; a Start joins it.
    const progressGateClear = progressGate === null;
    // The review's own repeat buttons link the next take to this one first, as the saved review does ("What changed" needs it).
    // The Progress gate clears only once this take's evaluation is saved.
    const inPageRepeat = useInPageRepeat(showAnalyticsPrompt && progressGateClear ? reviewSessionId ?? '' : '');
    const nextTakeEligible = showAnalyticsPrompt && !!finalizedAnalysis; // == postSaveReady, computed before the early return
    // Codex r4291244687: visibility is STATE, so a review that became eligible while the tab was hidden prewarms on return.
    const [pageVisible, setPageVisible] = React.useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const onVisibility = () => setPageVisible(document.visibilityState === 'visible');
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, []);
    useEffect(() => {
        if (!nextTakeEligible || !progressGateClear || pendingResolutionKind !== null || runtimeState !== 'READY') return;
        if (!pageVisible) return;
        if (mode !== 'private') return;
        void import('@/services/SpeechRuntimeController').then(({ speechRuntimeController }) =>
            speechRuntimeController.prepareNextTake(mode)).catch(() => undefined);
    }, [nextTakeEligible, progressGateClear, pendingResolutionKind, runtimeState, mode, pageVisible]);

    // #1258 — the reviewed take is Focus Points exactly when the session view shows the Focus rail (the same brief
    // points it reads). Its coaching must be ABOUT those points, so the request waits for the finalized point
    // results (`objectiveCoverageResult`), which are written after the save; asking earlier would find none.
    // PO 2026-11-30 — mutually exclusive products: the review's product is the one its take was RECORDED as
    // (`reviewedTakeProduct`, published at the locked RECORDING boundary). A Focus choice queued during an Open
    // Mic take and applied at unlock binds the NEXT take's brief; it must not turn this review into Focus Points.
    // When no take has started in this page lifetime (a recovered save), the legacy fallback is tied to the SAVED
    // take's own snapshot (`completedObjectiveBrief`), never to the active brief, which is the next take's draft.
    const reviewIsFocusPoints = reviewedTakeProduct !== null
        ? reviewedTakeProduct === 'focus_points'
        : (completedObjectiveBrief?.points?.length ?? 0) > 0;
    // #10: a page that is on Focus Points loads the meaning model, whichever screen it opened on. That includes the review of
    // a Focus Points take, whose `Retry` starts the next one.
    const focusPointsOnScreen = isObjectiveSession || (showAnalyticsPrompt && reviewIsFocusPoints);
    const focusMeaningStatus = useFocusMeaningSetup(focusPointsOnScreen);
    // `idle` is presented only on a device whose speech model already answered `ready`.
    useMeaningFilesForLater(!focusPointsOnScreen && ['ready', 'idle'].includes(privateModelStatus ?? ''));
    // PO 2026-12-24: no Focus Points take starts until both models are ready. With no speech model on this device the press
    // stays available while the meaning model loads, because that press is what downloads the speech model; the take then
    // starts once both are ready (`useSessionLifecycle`). Never while recording: this control is Stop then.
    const focusBlock = useFocusStartBlock(focusPointsOnScreen);
    const focusHoldsStart = !isListening && focusBlock !== null
        && !(focusBlock === 'preparing' && isPrivateModelCold(privateModelStatus));
    // While the speech model is itself loading or failed, the mic card keeps saying that; the points panel shows this one.
    const focusStartNotice = focusHoldsStart && focusBlock && !isPrivateModelBlockingStart(mode, privateModelStatus)
        ? FOCUS_START_COPY[focusBlock] : null;
    // The brief the REVIEW is bound to. An Open Mic take has none, whatever the next take's choice is. A Focus Points
    // take uses its saved snapshot; until the controller publishes it the take still owns the active brief (a queued
    // choice cannot apply while the take holds its lock). Without a recorded product only the saved snapshot counts.
    const reviewSurfaceBrief = reviewedTakeProduct === 'open_mic' ? null
        : reviewedTakeProduct === 'focus_points' ? completedObjectiveBrief ?? activeObjectiveBrief
            : completedObjectiveBrief;
    // Item 7: the rail, the action and "What went well" all read one result, the meaning check that finished on this device
    // for exactly this take and the words still readable here. Without it the points stay, but as unverified.
    const practiceCue = usePracticeCue(authUserId, activeObjectiveBrief, isListening);
    const takeMeaning = useTakeMeaning({
        sessionId: reviewIsFocusPoints && showAnalyticsPrompt && !isListening ? reviewSessionId : null,
        ownerId: signedOutByUser ? null : authUserId ?? null,
        points: reviewIsFocusPoints && Array.isArray(objectiveCoverageResult) ? objectiveCoverageResult : null,
        transcript: reviewTranscript.kind === 'available' ? reviewTranscript.text : localReviewText,
        engine: objectiveCoverageDetection?.engine ?? null,
    });
    const shownCoverage = React.useMemo(() => {
        if (takeMeaning.evaluation) return takeMeaning.evaluation.points.map((p) => ({ ...p, meaningVerified: true }));
        // Any other result is unverified, including while the saved words are still loading: nothing has matched it to them yet.
        return objectiveCoverageResult && objectiveCoverageResult.map(({ id, label, status }) => ({ id, label, status }));
    }, [takeMeaning.evaluation, objectiveCoverageResult]);

    if (!metrics) return <SessionPageSkeleton />;

    // Dual-State Status Derivation (FSM + Service State)
    // We no longer choose between "Recording" OR "Downloading".
    // We pass "Recording" as the primary state, and "Downloading" as the secondary state (via progress).

    // 1. Determine Primary Status (Session State)
    const isActiveStt = sttStatus.type === 'initializing' || sttStatus.type === 'downloading' || sttStatus.type === 'fallback' || isListening;
    // #1042 PR2: the "How Rough Drafts works" help overlay is available only when the session is idle
    // (before recording / after a successful save). It is disabled during starting, initializing, recording,
    // stopping, finalizing/saving, or an unresolved recovery. This is derived ENTIRELY from the existing
    // authoritative projection (runtime FSM + isActiveStt + finalizing + pendingResolutionKind) — no second
    // lock model. The controller's recording lifecycle is INITIATING/ENGINE_INITIALIZING/RECORDING/STOPPING.
    const scoringDurationSeconds = completedSessionDurationSeconds ?? elapsedTime;

    const helpOverlayAvailable = !(
        // engineSelectionLocked is set synchronously on Start INTENT (before the FSM reaches INITIATING),
        // so it closes the start-intent window where runtimeState/isListening/sttStatus are still idle —
        // the same authoritative lock the mode selector uses; no separate lock model. When it flips true
        // the overlay's own effect also auto-closes an already-open guide.
        engineSelectionLocked ||
        isActiveStt ||
        isTranscriptFinalizing ||
        pendingResolutionKind !== null ||
        runtimeState === 'INITIATING' ||
        runtimeState === 'ENGINE_INITIALIZING' ||
        runtimeState === 'RECORDING' ||
        runtimeState === 'STOPPING'
    );

    // The post-save UI (settled copy, Analytics action, toast) is shown only once
    // finalization is TERMINAL — the controller publishes finalizedAnalysis after persistence +
    // reconciliation + formatting reaches complete/failed and the final text is applied. Until
    // then the transcript keeps its finalizing/tidying treatment and no settled/ready claim is made.
    const postSaveReady = showAnalyticsPrompt && !!finalizedAnalysis;

    /**
     * #1422 — REVIEW readiness is not COPY readiness.
     *
     * `postSaveReady` gates the settled copy and the reconciliation sentence, which genuinely describe
     * the finalized analysis and should wait for it. The REVIEW does not: it needs a saved session and a
     * readable transcript, both of which exist when the optional reconciliation fails.
     *
     * Reusing `postSaveReady` for the review was the third gate on that same optional value — after the
     * reader's id and `AISuggestions`' own prop — so moving only the first two left the suppression
     * exactly where it was. The review now depends on what the review actually needs.
     */
    const reviewReadyForRequest = showAnalyticsPrompt && !!reviewSessionId;
    const focusResultsReady = !reviewIsFocusPoints || Array.isArray(objectiveCoverageResult);
    // A check that ENDED without results will not become ready: say so once, never wait or retry forever.
    const focusCoachingBlocked = reviewIsFocusPoints && !Array.isArray(objectiveCoverageResult) && objectiveCoverageFailed;


    // Mode-aware reconciliation status copy for the consolidated status bar's left side.
    const reconciliationCopy = finalizedAnalysis
        ? reconciliationStatusCopy(finalizedAnalysis.reconciliation, { mode: finalizedAnalysis.mode })
        : null;
    // #1222 G1: the title block (heading + dynamic subtitle + help entry) renders ONLY in the before-state
    // (idle: not recording, not finalizing, no post-save prompt). During/after it recedes so the live
    // workflow owns the frame — matching the PO's G1 mockup.
    const beforeState = !isListening && !showAnalyticsPrompt && !isTranscriptFinalizing;
    /**
     * Return during save (Sam, Dec 14). The person left this page while a take recorded and came back while that take is
     * still saving: the runtime is STOPPING with the take's finalization latch armed, and Start is disabled. This page
     * never started that take, yet the latch put it in the after-state, showing the review of a take it does not hold
     * ("Finalizing your transcript locally…", "Practice again?") over no Start and no reason. While that save runs, the
     * page stays in its before-state and says why Start waits; once it lands the page is ready, and if it fails the
     * controller's Retry Save shows (pendingResolutionKind). Only for a page that has not accepted a Start of its own
     * (`=== false`: a lifecycle that does not report it keeps today's behaviour).
     */
    // Past the retirement's bound the runtime reads IDLE while that save is still out (Sam, Dec 21): the controller says so.
    const leftTakeStillSaving = !isListening && !showAnalyticsPrompt && (leftTakeSaving
        || (startedATakeHere === false && (isTranscriptFinalizing || runtimeState === 'STOPPING')));
    const leftTakeNotice = leftTakeStillSaving ? FINISHING_LAST_SESSION : null;
    // Trial time and the trial-ended screen come ONLY from the server's check_usage_limit answer (the same one
    // the start gate reads), never from the browser clock. The ended screen replaces the recorder only in the
    // at-rest before state: a take that is starting, recording, finalizing or showing its review keeps its
    // surface even if the trial runs out underneath it, and a restored saved session is always readable.
    const trialTime = trialCountdown(usageLimit);
    const trialEnded = isTrialExpiredRefusal(usageLimit) && beforeState && !startupWaiting && !restoreId;
    // Dynamic subtitle from REAL history. practiceHistory is newest-first, so the oldest (baseline) is last.
    const completedSessions = practiceHistory?.length ?? 0;
    // #1046 Focus Points: the subtitle names the SET, not the session history — "baseline" is an Open-Floor
    // concept. A Focus Points run reads "Focus Points · N points" (attempt-of-a-set numbering is deferred
    // with the same-set retry comparison).
    const objectivePointCount = activeObjectiveBrief?.points?.length ?? 0;
    const sessionSubtitle = isObjectiveSession
        ? `Focus Points · ${objectivePointCount} point${objectivePointCount === 1 ? '' : 's'}`
        : `Session ${completedSessions + 1}`;

    // Status resolution logic
    const getBaseStatus = (): SttStatus => {
        // 1. High Priority: FSM Failure Hold (Controller Lock)
        // If the controller is in a failure sequence, we DO NOT permit 
        // sessionFeedbackMessage or analytics to overwrite the error.
        if (runtimeState === 'FAILED' || runtimeState === 'FAILED_VISIBLE') {
            return sttStatus as SttStatus;
        }

        // 2. Medium Priority: Download Required (Pre-session)
        if (sttStatus.type === 'download-required') {
            return sttStatus as SttStatus;
        }

        // 2a. #1258 C10 — a start in progress owns the bar from the press until capture is live, so no earlier take's
        // copy (`Session saved.`, `Finalizing your transcript…`) can show during the new take. FAILED/download stay above.
        if (startupWaiting) {
            return {
                type: 'initializing',
                message: micNoSound ? MIC_NO_SOUND_YET : 'Getting your mic ready…',
                ...(micNoSound ? { detail: MIC_NO_SOUND_YET_DETAIL } : startupSlow ? { detail: 'This is taking longer than usual.' } : {}),
            } as SttStatus;
        }

        // 2a-bis. #1258 RWT round 2 C (Codex P1 r4300891532, Sam RETURN 6228898440) — while a RECOVERED save is under review,
        // an error that belongs to no start (a queued engine-policy rejection applied when the recovery unlocked) stays in
        // this bar. The review keeps the take's own surface (SessionOverhaulView no longer reads it as a failed start), so the
        // bar is the error's one visible home, and it must not depend on the failure hold (FAILED) above, which expires on its
        // own. A newer Start retires the licence, and a start in progress (2a) still owns the bar first. Without an error the
        // bar says the take is saved: a recovered save never publishes `finalizedAnalysis`, so the pre-terminal branch (2d)
        // would otherwise claim "Finalizing your transcript…" over a saved take for as long as the review stays open.
        if (showAnalyticsPrompt && recoveredSaveSessionId !== null) {
            return (sttStatus as SttStatus).type === 'error'
                ? sttStatus as SttStatus
                : { type: 'info', message: '✓ Session saved.' } as SttStatus;
        }
        // Live capture of a NEW take: its own status, never the previous take's post-save copy (C10 row 4). PM 6205858358:
        // `Speak now` takes the live slot at the one real-frame boundary, in place of the generic `Recording active`.
        if (captureLive && runtimeState === 'RECORDING') {
            const live = sttStatus as SttStatus;
            return live.type === 'recording' && live.message && live.message !== RECORDING_ACTIVE_MESSAGE
                ? live
                : { type: 'recording', message: SPEAK_NOW_MESSAGE } as SttStatus;
        }

        // 2b. Post-save (TERMINAL success only): the mode-aware reconciliation copy is the authoritative
        // left-side status once BOTH finalization tracks succeed (finalizedAnalysis published). It
        // supersedes the generic save-feedback message but NOT the FAILED/download guards above.
        if (postSaveReady && reconciliationCopy) {
            // A take the app stopped by itself also says why; the saved line alone would leave the person guessing.
            return { type: 'ready', message: reconciliationCopy, ...(automaticStopReason ? { detail: automaticStopReason } : {}) } as SttStatus;
        }

        // 2c. Persistence-degraded: the controller set a warning (e.g. filler/metrics persistence failed).
        // Preserve it — never let a "saved/ready" claim or the finalizing status overwrite a real warning.
        if ((sttStatus as SttStatus).type === 'warning') {
            return sttStatus as SttStatus;
        }

        // 2d. P2 — pre-terminal: persisted, but the finalized signal has NOT published yet (native formatter
        // still tidying, or reconciliation/persistence not yet joined). Show an EXPLICIT finalizing status;
        // never a "Session saved / Review in Analytics" ready claim while showAnalyticsPrompt && !postSaveReady.
        if (showAnalyticsPrompt && !postSaveReady) {
            return { type: 'initializing', message: 'Finalizing your transcript…' } as SttStatus;
        }

        // 3. User Feedback (Transient messages like "Session saved")
        if (sessionFeedbackMessage) {
            const isError = sessionFeedbackMessage.startsWith('⚠️') || sessionFeedbackMessage.startsWith('⛔');
            return {
                type: isError ? 'error' : 'ready',
                message: sessionFeedbackMessage
            } as SttStatus;
        }

        // 4. Default: Current STT state (Recording, Ready, etc.)
        if (isActiveStt && (sttStatus as SttStatus).type !== 'idle') {
            return sttStatus as SttStatus;
        }
        if (showAnalyticsPrompt) {
            return {
                type: 'ready',
                message: reconciliationCopy ?? '✓ Session saved. Review it in Analytics when you are ready.'
            } as SttStatus;
        }
        return sttStatus as SttStatus;
    };

    const baseStatus = getBaseStatus();
    const visibleModelLoadingProgress =
        canUsePrivateStt && mode === 'private' ? modelLoadingProgress : null;
    // 2. Compose Final Status (Attach active Private model progress only)
    const displayStatus: SttStatus = {
        ...baseStatus,
        detail: baseStatus.detail,
        progress: visibleModelLoadingProgress ?? undefined
    };
    // The bar is hidden at rest. #10: only then may the meaning model use it, so it never covers a recording, a save or an error.
    const statusBarAtRest = (displayStatus.type === 'ready' || displayStatus.type === 'idle') && !postSaveReady && !isListening;
    const barStatus = statusBarAtRest ? focusMeaningBarStatus(focusMeaningStatus) : displayStatus;
    return (
        <div
            aria-label="Practice Session" 
            data-testid="session-page" 
            className="min-h-screen bg-background pt-20"
        >
            {/* Page Header (#1222 G1).
                The title block renders ONLY in the before-state. It is a ROW: heading + dynamic subtitle on
                the left, the "How Rough Drafts works" help entry aligned top-right. The subtitle is derived
                from real history (session number + baseline date), so the page states its progress up front.
                During/after this block is gone and the live workflow owns the frame. */}
            {(beforeState || leftTakeStillSaving) && !restoreId && (
                <div className="px-6 pt-4 max-w-7xl mx-auto">
                    <div className="mb-[34px] flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4" data-testid="session-title-block">
                        <div>
                            <h1 className="mb-1 text-3xl font-extrabold tracking-tight text-foreground">Practice Session</h1>
                            <p className="text-sm text-muted-foreground" data-testid="session-subtitle">{sessionSubtitle}</p>
                            {trialTime && <TrialCountdownChip countdown={trialTime} className="mt-2" />}
                        </div>
                        <FreeformHelpOverlay available={helpOverlayAvailable} className="shrink-0" variant={isObjectiveSession ? 'objective' : 'freeform'} />
                    </div>
                </div>
            )}

            {/* Status Bar - Spans full width of the main content area.
                Post-save, this ONE bar carries the reconciliation copy and Analytics action. There is no separate post-save
                surface — so a deployed state never contains two Analytics actions. */}
            <div className="max-w-7xl mx-auto px-4 sm:px-6 mb-0">
                {/* #1042 PR2's help affordance moved UP into the title block (#1047) — see the header above. */}
                {/* #1046 E (slice 0): the quiet "Mic ready" green bar said the same thing three times — it
                    duplicated the recorder pill AND the "Ready on this device" card label. Suppress it ONLY
                    in the TRULY at-rest state: ready/idle, NOT recording, no post-save actions. The bar
                    STILL renders for every state it uniquely owns — attention (warming/recording/
                    downloading/error/warning) and the single post-save surface (Analytics + Private CTA).
                    The `!isListening` guard is load-bearing: `displayStatus` can read 'ready'/'idle' during
                    an active recording, and the bar carries `session-status-indicator` (with `data-engine`)
                    that the recording-signal contract relies on — so it must never be unmounted mid-record.
                    (Unmounting/remounting it across start also created a slow-CI race where the freshly
                    mounted indicator briefly reported engine 'none'.) */}
                {barStatus && (
                    <StatusNotificationBar
                        // #1047: the page owns the gap below the status bar, not the shared component.
                        // #1474: 12px below md, where the fixed mobile bar leaves no room for the full prescription.
                        className="mb-3 md:mb-[26px]"
                        status={barStatus}
                        analyticsAction={postSaveReady && !startupWaiting ? { cueKey: finalizedAnalysis?.sessionId } : undefined}
                        startupRetry={startupWaiting && startupSlow ? {
                            pending: startupRetryPending,
                            onRetry: () => {
                                // Bound to the ONE accepted start attempt pressed for (PM 6207105255), not to the UI wait.
                                // A settled hook call can still be waiting for real frames (PM 6207494433): the wait decides.
                                const attempt = currentStartAttempt();
                                if (startupRetryPending || !attempt || useSessionStore.getState().startupWaitStartedAt === null) return;
                                setStartupRetryPending(true);
                                const ownerAtRender = authUserId;
                                void import('@/services/SpeechRuntimeController').then(async ({ speechRuntimeController }) => {
                                    const store = useSessionStore.getState;
                                    await cancelStartupAndRetry({
                                        attemptId: attempt.id,
                                        ownerAtRender,
                                        read: () => {
                                            const latest = currentStartAttempt();
                                            return {
                                                attemptId: latest?.id ?? null,
                                                attemptSettled: latest?.id === attempt.id ? attempt.isSettled() : true,
                                                waitPending: store().startupWaitStartedAt !== null,
                                                captureLive: store().captureLive,
                                                runtimeState: store().runtimeState,
                                                owner: authUserIdRef.current,
                                                mounted: mountedRef.current,
                                            };
                                        },
                                        waitForSettled: (ms) => Promise.race([
                                            attempt.settled.then(() => true),
                                            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
                                        ]),
                                        controller: speechRuntimeController,
                                        markCancelled: () => markRetryCancelled(attempt.id),
                                        clearCancelled: () => clearRetryCancelled(attempt.id),
                                        clearWait: () => store().setStartupWaitStartedAt(null),
                                        reportFailure: (message) => store().setSTTStatus({ type: 'error', message: `⚠️ ${message}` }),
                                        unconfirmedMessage: ENGINE_RETIRE_UNCONFIRMED_MESSAGE,
                                        restartStartOnly: () => handleStartStop({ startOnly: true }),
                                        settleMs: STARTUP_RETRY_SETTLE_MS,
                                    }).catch(() => undefined).finally(() => { if (mountedRef.current) setStartupRetryPending(false); });
                                });
                            },
                        } : undefined}
                    />
                )}
                {/* A take in progress or under review is never interrupted: this only concerns the next Start. */}
                {!isListening && !restoreId && !trialEnded && <PrivacyUnavailableNotice className="mb-3" />}
                {/* #1033 Part-2b (A3/A4): unresolved-recording recovery. Driven by the controller's
                    pendingResolutionKind — NOT by local UI guesses — so what we offer always matches what
                    the runtime will actually do. Discard is two-step confirmed and reports honestly when
                    persistence could not be reconciled (outcome 'retryable'), instead of claiming success. */}
                <UnresolvedRecoveryBanner
                    pendingResolutionKind={pendingResolutionKind}
                    // #1360: transcript claims rest ONLY on transcript TEXT. The draft is content-free,
                    // so its numeric `totalWords` can never license "Your words are still here" — that
                    // is what it used to do, and a count of words is not words.
                    hasTranscriptText={Boolean((transcriptContent ?? '').trim())}
                    hasMeasurementsOnly={Boolean(
                        !(transcriptContent ?? '').trim() && (recoveryDraft?.metrics?.totalWords ?? 0) > 0
                    )}
                    onRetry={() => import('@/services/SpeechRuntimeController')
                        .then(m => m.speechRuntimeController.retryRecordingSave())}
                    onDiscard={() => import('@/services/SpeechRuntimeController')
                        .then(m => m.speechRuntimeController.discardUnresolvedRecording())}
                />
                {/* #1360 — TRUTHFUL RECOVERY COPY.
                    This surface used to promise "A locally saved transcript draft is available" and offer
                    "Restore draft". Both were false: the recovery draft is CONTENT-FREE by construction
                    (`sessionRecoveryDraft.ts` whitelists numeric fields and refuses any legacy
                    transcript-bearing draft), and the handler cleared the draft rather than restoring
                    anything. A user pressing "Restore draft" got a cleared draft and a status message.

                    It is also suppressed while `UnresolvedRecoveryBanner` is showing: that banner owns
                    the retry/discard contract for finalized pending-save work, and a second panel beside
                    it offering a different action for the same session is a contradiction, not a choice. */}
                {/* Whether a refreshed take was recovered can take a while to answer. Say at once what happened, and that its words are gone. */}
                {checkingInterrupted && !isListening && !pendingResolutionKind && (
                    <div className="mt-3 rounded-md border border-neutral-border bg-neutral-band p-3 text-sm font-medium text-foreground/80 shadow-sm"
                        data-testid="session-interrupted-checking" role="status">
                        Your last take stopped when the page closed or refreshed. Its words weren’t saved, because we never store them mid-take. We’re checking what else we can recover.
                    </div>
                )}
                {recoveryDraft && !isListening && !pendingResolutionKind && (
                    <div
                        className="mt-3 flex flex-col gap-2 rounded-md border border-neutral-border bg-neutral-band p-3 text-sm shadow-sm sm:flex-row sm:items-center sm:justify-between"
                        data-testid="session-recovery-actions"
                        data-recovery-state={recoveryDraft.recoveryState}
                    >
                        <span className="font-medium text-foreground/80" data-testid="session-recovery-message">
                            {/* #1474 (Sam 1792278508): a finalized take's save is UNCONFIRMED (its answer may have been lost after the
                                server committed), so no definite "not saved"/"no transcript was stored". An interrupted take sent no
                                completion at all, so its "not saved" stays definite and true. */}
                            {recoveryDraft.recoveryState === 'finalized_pending_save'
                                ? 'Your last session finished, but we couldn’t confirm it was saved. Its measurements were kept on this device.'
                                : (recoveryDraft.metrics?.totalWords ?? 0) > 0
                                    ? 'Your last session was interrupted before it was saved. No transcript was saved, and only partial measurements were captured.'
                                    : 'Your last session was interrupted before it was saved. No transcript was saved.'}
                        </span>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            {/* ONE action, and it does exactly what it says. There is no content to put
                                back, so there is no restore affordance to offer. */}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => dismissRecoveryDraft(recoveryDraft)}
                                data-testid="session-recovery-dismiss"
                            >
                                Dismiss
                            </Button>
                        </div>
                    </div>
                )}
                {/* J5.c (PO, Dec 7 22:59Z; Sam, Dec 8): a take that ended mid-recording was recovered on return, as INTERRUPTED,
                    from its last checkpoint. The notice says exactly that: recovered only through its last checkpoint
                    (whatever came after it is lost), with no transcript; History only, never Progress, comparisons or
                    coaching. */}
                {closedTabSaved && !isListening && (
                    <div
                        className="mt-3 flex flex-col gap-2 rounded-md border border-neutral-border bg-neutral-band p-3 text-sm shadow-sm sm:flex-row sm:items-center sm:justify-between"
                        data-testid="session-closed-tab-saved"
                        role="status"
                    >
                        <span className="font-medium text-foreground/80" data-testid="session-closed-tab-saved-message">
                            {closedTabSavedNotice(closedTabSaved)}
                        </span>
                        <Button type="button" variant="outline" size="sm" onClick={dismissClosedTabSaved}
                            data-testid="session-closed-tab-saved-dismiss">
                            Dismiss
                        </Button>
                    </div>
                )}
                {/* The separate post-save-review-actions surface was removed and its actions folded into
                    the single StatusNotificationBar above (atomic with this removal). */}
            </div>

            {/* Main Content — one live workflow: controls, transcript + coach, evidence band. */}
            <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-36 md:pb-6 mt-0">
                {/* #1222: the session page is the fixed 4-slot overhaul shell driven by the live runtime
                    (before/during/after). The surrounding chrome — header, status bar, recovery banner,
                    access modals, mobile action bar — wraps it. This is the only session page. */}
                {trialEnded ? (
                    <TrialEndedPanel paymentsEnabled={arePaymentsEnabled()} />
                ) : restoreId ? (
                    restoredSession
                        ? <SavedSessionReturn session={restoredSession} onSeeAllSessions={() => { void navigate('/progress'); }} ownerId={authUserId} />
                        : <div className="h-40 animate-pulse rounded-2xl bg-muted/60" aria-hidden="true" data-testid="saved-session-return-loading" />
                ) : (
                <SessionOverhaulView
                    practiceTarget={practiceTarget}
                    practiceCue={practiceCue}
                    authUserId={authUserId}
                    reviewPace={reviewPace}
                    reviewTotals={reviewTotals}
                    reviewPauses={reviewPauses}
                    improvementTake={savedTakeInput.saveConfirmed && reviewSessionId && authUserId && !signedOutByUser
                        ? { sessionId: reviewSessionId, ownerId: authUserId, reviewed: reviewShownFor === reviewSessionId, coachingUnavailable: reviewUnavailableFor === reviewSessionId } : null}
                    isListening={isListening}
                    sttStatus={sttStatus}
                    elapsedTime={elapsedTime}
                    scoringElapsedSeconds={scoringDurationSeconds}
                    micLevel={micLevel}
                    hasSpeechActivity={hasSpeechActivity}
                    transcriptContent={transcriptContent}
                    finalizedWordCount={finalizedWordCount}
                    transcriptIncomplete={finalizedTranscriptIncomplete}
                    finalizedFillerData={finalizedFillerData}
                    showAnalyticsPrompt={showAnalyticsPrompt}
                    metricsFillerCount={metrics.fillerCount}
                    onStartStop={() => { void handleStartStop(); }}
                    // Repeat means the SAME product: select Open Mic before Start, so a queued Focus choice cannot ride in.
                    onPracticeAgain={() => inPageRepeat.repeat(() => { if (chooseOpenMic() === 'deferred') return; void handleStartStop({ startOnly: true }); })}
                    repeatLinking={inPageRepeat.linking}
                    repeatError={inPageRepeat.error}
                    history={practiceHistory ?? []}
                    privateModelStatus={privateModelStatus}
                    reviewEngine={finalizedAnalysis?.mode ?? null}
                    modelLoadingProgress={visibleModelLoadingProgress}
                    onDownloadModel={() => {
                        void import('@/services/SpeechRuntimeController').then(m => m.speechRuntimeController.initiateModelDownload('private'));
                    }}
                    isButtonDisabled={isButtonDisabled || leftTakeStillSaving || focusHoldsStart || inPageRepeat.linking}
                    focusStartHeld={focusHoldsStart}
                    focusStartNotice={focusStartNotice}
                    fillerData={metrics.fillerData}
                    practiceLoopReview={(
                        <AISuggestions
                            /**
                             * #1422 — THE SAME ID THE READER USES.
                             *
                             * This took `finalizedAnalysis?.sessionId` while the reader above had already
                             * been moved onto the persisted id, so the two disagreed in exactly the state
                             * the persistence fallback exists for: when the optional reconciliation fails,
                             * the saved transcript loads and this stayed undefined — no automatic review,
                             * and a Retry control that could not fire either. Half a fix is its own defect.
                             */
                            sessionId={reviewSessionId ?? undefined}
                            /**
                             * #1422 P2/P5 — READINESS IS THE SERVER'S TRANSCRIPT STATE, not a word count.
                             *
                             * This required `finalizedWordCount > 0`, which is computed LOCALLY at the
                             * recording boundary. `complete_session_v2` can save the session and still
                             * report `transcript_outcome: 'retention_failed'`, and the controller
                             * publishes `finalizedAnalysis` regardless — so the local count stayed
                             * positive while the row held no readable transcript. The review then looked
                             * ready, and with P2-4 firing automatically it sent a request that
                             * `get-ai-suggestions` MUST reject: that function requires
                             * `transcript_state === 'available'` and answers 409.
                             *
                             * A doomed request is not a neutral cost. It spends one of the user's ten
                             * daily generations, and it lands the user on an error for a session that
                             * saved perfectly well.
                             *
                             * `reviewTranscript` is the authority #1423 put on main — the server's state,
                             * resolved by the one place allowed to decide whether a transcript may be
                             * shown. Gating on `available` makes the automatic request (P5) fire on
                             * exactly the same evidence the review renders from (P2), so the two can
                             * never disagree. When it is not available the review stays unavailable WITH
                             * recovery: the notice states which case it is, and
                             * `onRetryReviewTranscript` re-reads rather than re-generating.
                             */
                            canReview={Boolean(
                                // Readiness follows the COMPLETED SAVE and the server's transcript state,
                                // not the optional analysis — see `reviewReadyForRequest`.
                                reviewReadyForRequest
                                && reviewTranscript?.kind === 'available'
                                && focusResultsReady
                            )}
                            // #2187 (Codex P2): the take's saved next action needs only the completed save (and, for Focus
                            // Points, its written point results), never a saved transcript.
                            savedSessionReady={reviewReadyForRequest && focusResultsReady}
                            onReviewShown={setReviewShownFor}
                            onReviewUnavailable={setReviewUnavailableFor}
                            firstPartOnly={coachingReadsFirstPartOnly(reviewTranscript)}
                            product={reviewIsFocusPoints ? 'focus_points' : 'open_mic'}
                            takeMeaning={takeMeaning}
                            blockedReason={focusCoachingBlocked
                                ? 'Coaching uses your Focus Points results, and we couldn\u2019t check them for this take. Your session is saved.'
                                : null}
                        />
                    )}
                    aiSuggestions={undefined} /* #1306: coaching prose retired; next action replaces it */
                    reviewTranscript={reviewTranscript}
                    localReviewText={localReviewText}
                    reviewStillSettling={reviewStillSettling}
                    /**
                     * RESET, then re-read.
                     *
                     * `refetch()` alone is inert here, and the casualty proved it: react-query will not
                     * start a second fetch while the first is still in flight, and the stalled read that
                     * caused this notice IS still in flight. So the Retry the timeout makes reachable
                     * would have been a button that does nothing — worse than the spinner, because it
                     * looks like recovery.
                     *
                     * `resetQueries` discards the stuck query's state so the next read genuinely starts.
                     */
                    onRetryReviewTranscript={() => {
                        // Clearing the verdict is what makes this a NEW read rather than a repaint of the
                        // failed one; without it the surface stays "unavailable" while a fresh request runs.
                        // The budget resets too: the user asking again is a new decision, not a
                        // continuation of the automatic attempts that preceded it.
                        setReviewReadAttempt(0);
                        // Same reason as the automatic bound: resetting an active query begins the
                        // replacement read by itself, and the chained refetch was a second request.
                        void queryClient.resetQueries({ queryKey: ['session', reviewSessionId] });
                    }}
                    onSeeAllSessions={() => { void navigate('/progress'); }}
                    interimTranscript={interimTranscript}
                    isFinalizing={isTranscriptFinalizing && !leftTakeStillSaving}
                    startBlockedNotice={leftTakeNotice}
                    draftAtStop={draftAtStop}
                    objectivePoints={activeObjectiveBrief?.points ?? null}
                    objectiveTopic={activeObjectiveBrief?.topic ?? null}
                    objectivePaceGuideSecPerPoint={activeObjectiveBrief?.paceGuideSecPerPoint ?? null}
                    completedObjectivePoints={reviewSurfaceBrief?.points ?? null}
                    reviewBoundToRecordedTake
                    completedObjectiveTopic={reviewSurfaceBrief?.topic ?? null}
                    completedObjectivePaceGuideSecPerPoint={reviewSurfaceBrief?.paceGuideSecPerPoint ?? null}
                    objectiveCoverage={shownCoverage}
                    objectiveCoverageFailed={objectiveCoverageFailed}
                    objectiveCoverageDetection={takeMeaning.evaluation ? { engine: 'nli', fallback: false } : objectiveCoverageDetection}
                    practiceFocus={practiceFocus}
                    onSelectFocus={(focus) => useSessionStore.getState().setPracticeFocus(focus)}
                    // #1256 P1 — "Retry these points" must REBIND the finished brief before starting, or the
                    // retry becomes an Open Mic take (the live brief was cleared on save) and can never
                    // finalize the saved point set. Rebinding restores it as the active Focus Points brief.
                    onRetryPoints={() => inPageRepeat.repeat(() => {
                        // Never start a take as one product while the choice of another is still pending.
                        if (completedObjectiveBrief && chooseFocusPoints(completedObjectiveBrief) === 'deferred') return;
                        // Item 7: this one recording repeats the sentence the review shows now; a start that never records drops it.
                        const cue = armPracticeCue(takeMeaning.evaluation, completedObjectiveBrief);
                        void Promise.resolve(handleStartStop({ startOnly: true, ...(cue ? { practiceCue: cue } : {}) })).finally(() => dropUnusedPracticeCue(cue));
                    })}
                    // #1407 — neither of these starts recording and neither changes product. They open the
                    // EXISTING setup form; the user still presses Start when they are ready.
                    onEditPoints={() => openSetup('edit')}
                    onNewSet={() => openSetup('new')}
                />
                )}
                <ObjectiveSetupDialog
                    open={pointsSetupMode !== null}
                    // Cancel/Escape closes without touching the bound brief, so the existing points survive.
                    onOpenChange={(next) => { if (!next) closeSetup(); }}
                    // Edit seeds from the ACTIVE brief; 'new' passes nothing, so the form opens blank.
                    initial={pointsSetupMode === 'edit' && activeObjectiveBrief
                        ? {
                            topic: activeObjectiveBrief.topic ?? null,
                            points: activeObjectiveBrief.points ?? null,
                            paceGuideSecPerPoint: activeObjectiveBrief.paceGuideSecPerPoint ?? null,
                        }
                        : undefined}
                    onReady={(() => {
                        // Captured when the dialog is rendered for THIS opening; compared against the
                        // live ref when the request finally settles.
                        const token = setupTokenRef.current;
                        return ({ briefId, projectId, points, topic, paceGuideSecPerPoint }: {
                            briefId: string; projectId: string; points: string[]; topic: string;
                            paceGuideSecPerPoint: number | null;
                        }) => {
                        // A retired token means the user closed the dialog while this was in flight.
                        // Bind nothing, clear nothing, reset nothing, and leave the prompt untouched.
                        if (token !== setupTokenRef.current) return;
                        const store = useSessionStore.getState();
                        if (pointsSetupMode === 'new') {
                            // A NEW set must inherit nothing from the take just reviewed — not the previous
                            // points, pace or topic, and not its coverage, transcript or take state. Clearing
                            // only the brief would leave the finished take's results on screen beside a set
                            // they were never measured against.
                            //
                            // SCOPED, not whole-store: `resetSession()` also cleared `progressGate` and
                            // `progressGateResolvedFor`, and the reconciliation effect that resolves them
                            // does not rerun while the authenticated user is unchanged — so the safety gate
                            // blocked Start on the set the user had just created, until a reload.
                            store.resetForNewObjectiveSet();
                            // The prompt lives in the lifecycle hook, so the store reset above cannot reach
                            // it. Without this the page stays in `after` and renders the new brief as a
                            // completed review.
                            setShowAnalyticsPrompt(false);
                        }
                        chooseFocusPoints({ projectId, briefId, points, topic, paceGuideSecPerPoint });
                        closeSetup();
                        // Deliberately no handleStartStop() and no navigation: the user returns to Focus
                        // Points with the new brief bound and starts speaking when they choose.
                        };
                    })()}
                />
            </div>

            {/* Mobile Sticky Action Bar — not on the restored read-only session (#1258 PR 4): it has no Start. */}
            {!restoreId && !trialEnded && <MobileActionBar
                isListening={isListening}
                starting={startupWaiting}
                // After a review this bar starts Open Mic, which never waits for the meaning model.
                isButtonDisabled={isButtonDisabled || leftTakeStillSaving || inPageRepeat.linking || (isObjectiveSession && focusHoldsStart)}
                modelLoadingProgress={visibleModelLoadingProgress}
                onStartStop={() => {
                    // Confidence check pilot (flag default OFF, session-only): the mobile bar starts takes without the
                    // view's wrapped handlers, so record here whether this Start is an in-session repeat (from the review), a
                    // linked repeat from a saved review (its own loop), or a loop's first take. Stop presses record nothing.
                    if (isConfidenceCheckPilotEnabled() && authUserId && !isListening) {
                        noteTakeStart(authUserId, (showAnalyticsPrompt || isTranscriptFinalizing) ? 'repeat'
                            : practiceTarget.kind !== 'none' ? 'linked' : 'first');
                    }
                    void handleStartStop();
                }}
                mode={mode}
                privateModelStatus={privateModelStatus}
                onDownloadModel={() => { void import('@/services/SpeechRuntimeController').then(m => m.speechRuntimeController.initiateModelDownload('private')); }}
                blockedReason={leftTakeNotice ?? mobileStartBlockedReason ?? (isObjectiveSession ? focusStartNotice?.reason : null)}
            />}

        </div>
    );
};

export default SessionPage;
