import { beginStartAttempt, currentStartAttempt, isRetryCancelled } from '@/services/startAttemptRegistry';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import * as Sentry from '@sentry/react';
import logger from '../lib/logger';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthProvider } from '../contexts/AuthProvider';
import { useProfile } from './useProfile';
import { useSessionStore, type SavedTakeSnapshot } from '@/stores/useSessionStore';
import { savedReceiptNumbers } from '@/services/review/savedTakeMetrics';
import { isTestVisit } from '@/services/acquisition';
import { publishTelemetry } from '@/services/telemetry/sessionTelemetryBus';
import { toTelemetryMode, isShadowMetricsEngineEnabled } from '@/services/telemetry/shadowMetricsEngine';
import { useSpeechRecognition } from './useSpeechRecognition';
import { pushE2EEvent } from '@/lib/e2eProbe';
import { sanitizeStartError } from '@/lib/sanitizeStartError';
import { MIC_ACCESS_MESSAGES, MIC_BLOCKED_MESSAGE, micAccessIssue } from '@/lib/micAccessErrors';
import { useSessionMetrics } from './useSessionMetrics';
import { useUsageLimit, type UsageLimitCheck } from './useUsageLimit';
import { useStreak } from './useStreak';
import { useUserFillerWords } from './useUserFillerWords';
import { getEffectiveSubscriptionStatus, isPro } from '@/constants/subscriptionTiers';
import { useTranscriptionContext } from '@/providers/useTranscriptionContext';
import { speechRuntimeController,
    StartRefusedFinalizationError,
    type StopRecordingOptions,
    type StopTakeOutcome,
} from '@/services/SpeechRuntimeController';
import { MIN_SESSION_DURATION_SECONDS } from '@/config/env';
import { PRIV_STT } from '@/services/transcription/sttConstants';
import { buildPolicyForUser, type TranscriptionMode } from '@/services/transcription/TranscriptionPolicy';
import { focusStartBlock } from '@/services/objective/meaning/meaningReadiness';
import { focusChoiceChanged } from '@/services/practiceProductSelection';
import { prepareFocusTake } from '@/services/objective/meaning/prepareFocusMeaning';
import { isPrivateModelBlockingStart, isPrivateModelCold } from '@/services/transcription/privateModelStartBlock';
import { lastPageModelAvailabilityAnswer, pageModelStatus, publishPageModelStatus } from '@/services/transcription/pageModelStatus';
import { presentPrivateModelStatus } from '@/services/transcription/privateAvailability';
import type { FillerCounts } from '@/utils/fillerWordUtils';
import type { SttStatus } from '@/types/transcription';
import { ENV } from '@/config/TestFlags';
import { analyticsBuffer } from '@/services/AnalyticsBuffer';
import {
    modelComparisonSessionBindingSha256,
    modelComparisonTakeNonce,
    modelComparisonTakeTelemetry,
} from '@/services/transcription/modelComparisonAuthorization';
import { emitRecordingIntent } from '@/services/telemetry/journeyEvents';
import { beginRecordingAttempt, endRecordingAttempt } from '@/services/telemetry/journeyIdentity';
import { applyRecordingFailureContext, captureRecordingFailureContext, type RecordingFailureContext } from '@/services/telemetry/recordingFailureContext';
import { clearFeedbackStartFailure, rememberFeedbackStartFailure } from '@/services/telemetry/feedbackTrace';
import { authEpoch, currentOwnerId } from '@/services/loginSessionLog';
import { markCompletionStage } from '@/services/telemetry/completionStages';
import { emitTranscriptAuthority } from '@/services/telemetry/transcriptAuthority';
import { emitRetentionObservation } from '@/services/telemetry/retentionObservation';
import { hasReadableTranscript } from '@/constants/transcriptState';
import { checkClientFreshness, canRecord, blockedMessage } from '@/services/staleClientGuard';
import { acquireTakeLease, confirmTakeLease, currentTakeLeaseId, releaseTakeLease, startLeaseHeartbeat } from '@/services/recordingLease';
import { LEASE_NOT_HELD_MESSAGE, LEASE_REVOKED_MESSAGE, LEASE_UNCONFIRMED_MESSAGE } from '@/services/recordingLeasePolicy';
import { toast } from '@/lib/toast';
import { hydrateServerProgressObligations } from '@/services/progress/serverProgressObligations';
import { reconstructGateFromQueue } from '@/services/progress/progressStartGate';
import { getSessionCoachingExperimentProperties } from '@/services/sessionCoachingExperiment';
import {
    captureCoachingConsent, coachingConsentStillHolds, practicePrivacyAnswered, practicePrivacyKnown,
    usePracticePrivacyStore,
} from '@/services/practicePrivacy';
import { PRIVACY_UNAVAILABLE_COPY } from '@/components/privacy/privacyCopy';
import { startMicCoachingCheck } from '@/services/micStartCoachingCheck';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { accessRefusalCopy, accessRefusalFor } from '@/services/accessRefusal';
import {
    beginSessionReviewLatency,
    beginSessionSaveLatency,
    beginSessionStartLatency,
    type SessionLatencyMeasurement,
    type SessionReviewOutcome,
} from '@/services/sessionLatencyTelemetry';

const getStartFailureMessage = (error: unknown, mode: TranscriptionMode): string => {
    const err = error as { name?: string; message?: string; cause?: { name?: unknown } } | null;
    const rawMessage = typeof err?.message === 'string' ? err.message.trim() : '';
    // A denied, missing or busy microphone gets its own actionable copy. The controller retains the
    // sanitized engine error as the canonical wrapper's cause; only its closed name (and the closed
    // getUserMedia marker) is read, never arbitrary cause prose.
    const micIssue = micAccessIssue(error);
    if (micIssue) return MIC_ACCESS_MESSAGES[micIssue];
    const micPermissionError = (!err?.name || err.name === 'Error')
        && /^(?:mic_stream_unavailable|NotAllowedError(?::.*)?|PermissionDeniedError(?::.*)?)$/.test(rawMessage);

    if (micPermissionError) {
        return MIC_BLOCKED_MESSAGE;
    }

    if (mode === 'private') {
        return 'Private transcription could not finish setup. Check your internet connection, microphone permission and browser storage, then retry setup. Your audio stays on your machine.';
    }

    return rawMessage || 'Recording could not start. Try again.';
};

/**
 * #1258: decide whether a foreground return should trigger exactly one explicit STT reload. Pure so the
 * reclaim→return→reload contract is unit-testable without mounting the whole hook. Reload ONLY when the page
 * is visible, the profile is STT-ready, a mode is selected, we are not recording, and the engine was reclaimed
 * to a clean idle/needs-load state (never mid-record, never for a still-ready foreground-preserved engine).
 */

/** #1476: the most a Start waits for the server's per-session obligations before failing closed. */
const START_OBLIGATIONS_TIMEOUT_MS = 5_000;
/** #1476: a server-confirmed Progress obligation could not be stored on this device (quota or blocked storage). */
const UNPERSISTED_OBLIGATIONS_MESSAGE =
    'Your earlier session still needs its Progress saved, and this browser could not store it (storage is full or blocked). Free up space or allow site storage, then press Start again.';
/** #1476 Codex P1 on 0200e7829: the obligation check outlasted the Start's wait; it keeps running and reports back. */
export const OBLIGATIONS_SLOW_MESSAGE =
    'Checking your saved sessions is taking longer than usual. Press Start again in a moment.';
/** The slow check later failed: the person can simply try again. */
const OBLIGATIONS_FAILED_MESSAGE = 'Could not check your saved sessions. Please try again.';
/** #1476: how long an ended take waits for its engine to be confirmed off before keeping the lease instead. */
const FAILED_TEARDOWN_CONFIRM_MS = 20_000;
/** #1476: how long a Start waits to prove a previous, unconfirmed engine is off before refusing. */
const START_PRIOR_ENGINE_CONFIRM_MS = 5_000;
/** #1476: shown when the page went away and this tab could not confirm its recording engine stopped. */
export const ENGINE_RETIRE_UNCONFIRMED_MESSAGE =
    'SpeakSharp could not confirm the last recording stopped, so this tab still holds your account\'s recording. Reload or close this tab, then try again.';

/**
 * #1643 Codex P2s on 3c9de91 / b9f36b4 — RECORDING HISTORY IS BOUND TO THE LEASE.
 *
 * A take can reach RECORDING and then fail before its placeholder row exists (the save rejects). The server cannot tell
 * that from a Start that never recorded, so only the client can keep it from being abandoned. Every lease whose take was
 * ever seen in RECORDING — or that a Start could not watch — is remembered here, and every settlement path (a failed or
 * refused Start, a later proof, leaving the page) releases such a lease the ordinary way, keeping its save obligation.
 */
const leasesThatMayHaveRecorded = new Set<string>();
function markLeaseMayHaveRecorded(lease: string | null): void {
    if (lease !== null) leasesThatMayHaveRecorded.add(lease);
}
function mayAbandonLease(lease: string | null): lease is string {
    return lease !== null && !leasesThatMayHaveRecorded.has(lease);
}
/** Test seam: lease ids repeat across isolated test cases, so the remembered history is cleared between them. */
export function resetLeaseRecordingHistoryForTests(): void {
    leasesThatMayHaveRecorded.clear();
}

/**
 * #1476 PM RETURN on 54576db9 and PM pre-push review — RELEASE ONLY WHEN THE ENGINE IS ACTUALLY TERMINAL. Unmounting the
 * session page retires the engine through the controller's bounded, explicit route (a Start still preparing never
 * becomes a recording; a live engine is stopped and saved, and if that fails, destroyed — the Retry Save is kept).
 * Only a confirmed `terminal` releases the account's lease. Otherwise it remains held and the unresolved state is reported.
 */
export async function releaseTakeLeaseOnUnmount(wasListening: boolean): Promise<boolean> {
    // #1476 Codex P1 on 1414f0c89: bound to the retiring take's lease. A remounted page may acquire a new take's lease
    // while this retirement is still settling; that lease is never released (or reported as unresolved) from here.
    const leaseOfTake = currentTakeLeaseId();
    // #1643 missing-Start: leaving while a Start is still preparing (nothing recording) settles that exact lease as an
    // abandoned Start once the engine is proven off. The server refuses that, and the lease is released as before,
    // whenever a take exists for it, so a stopped take that is still saving keeps its save. A lease whose take ever
    // recorded is never abandoned here, even when nothing is listening now (Codex P2 on b9f36b4).
    const release = () => (!wasListening && mayAbandonLease(leaseOfTake)
        ? releaseTakeLease({ startFailed: leaseOfTake })
        : releaseTakeLease());
    // #1593 case 4: a retirement that timed out and LATER proved the engine off releases this take's lease then — still
    // only while this take owns it — and withdraws its own "could not confirm" status, never a newer one.
    const onLateTerminal = () => {
        if (currentTakeLeaseId() !== leaseOfTake) return;
        void release();
        const store = useSessionStore.getState();
        if (store.sttStatus.message === ENGINE_RETIRE_UNCONFIRMED_MESSAGE) store.setSTTStatus({ type: 'idle', message: 'Ready to record' });
    };
    const outcome = await speechRuntimeController.retireEngineForUnmount(undefined, onLateTerminal);
    if (currentTakeLeaseId() !== leaseOfTake) return false; // a newer take owns the lease now
    if (outcome === 'terminal') {
        await release();
        return true;
    }
    logger.warn('[useSessionLifecycle] engine termination not confirmed on unmount; keeping the recording lease');
    useSessionStore.getState().setSTTStatus({ type: 'error', message: ENGINE_RETIRE_UNCONFIRMED_MESSAGE });
    return false;
}

/**
 * #1476 Codex P1s on c4fd77b2 / 56cc5ad3 — RELEASE THE ACCOUNT LEASE ONLY ON PROOF THE ENGINE IS OFF. Every path that
 * ends a take with an engine that may have started (a stop, a failed stop, a failure, a Start that failed or was refused
 * after engine work began) goes through here: release when TranscriptionService's registry proves no engine is running,
 * after the controller's bounded attempt to prove it; otherwise KEEP the lease (other devices stay blocked; this tab's
 * next Start refuses until it is proven) and say so. Bound to the lease held when called — a newer take's lease is never
 * released by an older take's proof.
 */
export async function releaseTakeLeaseOnProof(opts: { startFailed?: boolean } = {}): Promise<boolean> {
    const leaseOfTake = currentTakeLeaseId();
    // #1643 missing-Start: a Start that failed or was refused settles its exact lease as abandoned, once the engine is
    // proven off. The server refuses that (and the lease is released as before) whenever a take exists for it. A lease
    // whose take ever recorded is never abandoned, whichever path settles it.
    const release = () => (opts.startFailed === true && mayAbandonLease(leaseOfTake)
        ? releaseTakeLease({ startFailed: leaseOfTake })
        : releaseTakeLease());
    if (speechRuntimeController.isEngineTerminal()) { await release(); return true; }
    const outcome = await speechRuntimeController.confirmEngineShutdown(FAILED_TEARDOWN_CONFIRM_MS);
    if (currentTakeLeaseId() !== leaseOfTake) return false; // a newer take owns the lease now
    if (outcome === 'terminal') { await release(); return true; }
    logger.warn('[useSessionLifecycle] engine not confirmed off; keeping the recording lease');
    useSessionStore.getState().setSTTStatus({ type: 'error', message: ENGINE_RETIRE_UNCONFIRMED_MESSAGE });
    return false;
}

export function shouldReloadSttOnForegroundReturn(params: {
    visibilityState: DocumentVisibilityState;
    profileReadyForStt: boolean;
    effectiveMode: TranscriptionMode | null;
    isListening: boolean;
    shouldPromoteNativeDefaultToPrivate: boolean;
    hasPendingReclamation: boolean;
}): boolean {
    const { visibilityState, profileReadyForStt, effectiveMode, isListening, shouldPromoteNativeDefaultToPrivate, hasPendingReclamation } = params;
    if (visibilityState !== 'visible') return false;
    // Reload ONLY in response to an ACTUAL controller-owned idle reclamation (a change in its reclamation
    // token) — never on a generic IDLE state, a fresh mount, or a quick tab switch that reclaimed nothing.
    if (!hasPendingReclamation) return false;
    // Key off the EFFECTIVE mode (Private-only resolves `sttMode ?? 'private'`), NOT the raw store `sttMode`:
    // the real production condition is `sttMode === null`, so gating on it would refuse to reload exactly when
    // the canary needs it after a background reclamation.
    if (!profileReadyForStt || !effectiveMode || isListening) return false;
    if (shouldPromoteNativeDefaultToPrivate) return false;
    return true;
}

interface SessionLifecycleReview {
    beginLocalTranscriptReview?: () => StopRecordingOptions['onLocalTranscriptReview'];
    clearLocalTranscriptReview?: () => void;
}

export const useSessionLifecycle = ({
    beginLocalTranscriptReview,
    clearLocalTranscriptReview,
}: SessionLifecycleReview = {}) => {
    const { session, user } = useAuthProvider();
    const { profile, isVerified } = useProfile();
    const queryClient = useQueryClient();
    const tick = useSessionStore(state => state.tick);
    const elapsedTime = useSessionStore(state => state.elapsedTime);
    const isLockHeldByOther = useSessionStore(state => state.isLockHeldByOther);
    const e2eDeps = (typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>).__E2E_DEPS__ : null) as { fetchUsageLimit?: () => Promise<UsageLimitCheck> } | null;
    const { data: usageLimit } = useUsageLimit(e2eDeps || undefined);
    const { updateStreak } = useStreak();
    const { userFillerWords } = useUserFillerWords();
    const activeEngine = useSessionStore(state => state.activeEngine);
    const interimTranscript = useSessionStore(state => state.transcript.partial);
    const { runtimeState } = useTranscriptionContext();

    const effectiveSubscriptionStatus = getEffectiveSubscriptionStatus(usageLimit?.subscription_status, profile);
    const isProUser = isPro(effectiveSubscriptionStatus);
    // Private is the only customer STT for active-trial and paid accounts. Access timing comes from the
    // server's can_start result; accumulated usage never changes the engine or auto-stops a recording.
    const canUsePrivateStt = true;
    const canUseCloudStt = false;
    // #1320: Native/Web-Speech is retired — there is no force-native path and no Native engine. Any
    // residually-persisted legacy 'native' store value is migrated to Private below (and the policy layer
    // independently collapses it for the engine), so product users always get Private.
    const profileReadyForStt = isVerified && !!profile?.id && typeof profile?.subscription_status === 'string';

    const sttStatus = useSessionStore(state => state.sttStatus);
    const setSTTStatus = useSessionStore(state => state.setSTTStatus);
    const sttMode = useSessionStore(state => state.sttMode);
    const setSTTMode = useSessionStore(state => state.setSTTMode);
    // Private is the only customer engine, so every customer session resolves to it unconditionally.
    // Private implementation variants remain internal policy, never customer entitlements.
    const defaultMode: TranscriptionMode = 'private';
    const effectiveMode: TranscriptionMode = sttMode ?? defaultMode;
    const [privateModelStatus, setPrivateModelStatus] = useState<string>(() => {
        if (typeof document === 'undefined') return 'idle';
        return document.documentElement.getAttribute('data-model-status') || 'idle';
    });
    // J5.b: the last status that answered Private availability, and whether this page's availability check (the warm-up
    // pulse below) has finished. The control is presented from these (`privateAvailability`); `privateModelStatus` stays
    // the published value. The check itself bounds the wait: no separate timer.
    const [privateAvailabilityAnswer, setPrivateAvailabilityAnswer] = useState<string | null>(() => lastPageModelAvailabilityAnswer());
    const [privateAvailabilityCheckSettled, setPrivateAvailabilityCheckSettled] = useState(false);
    const presentedPrivateModelStatus = effectiveMode === 'private'
        ? presentPrivateModelStatus(privateModelStatus, privateAvailabilityAnswer, privateAvailabilityCheckSettled)
        : privateModelStatus;
    // #1306: the list lives in `privateModelStartBlock`, beside the reasoning for what is and is not on
    // it. `download-required` is deliberately absent — the cold press IS the start, and disabling it
    // sealed every first-run account into a state whose only exit is that press.
    const isPrivateStartBlockedByModelState = isPrivateModelBlockingStart(effectiveMode, presentedPrivateModelStatus);

    const [showAnalyticsPrompt, setShowAnalyticsPrompt] = useState(false);
    // Return during save (Sam, Dec 14): whether a Start was accepted on THIS page. A page the person returns to while the
    // take they left is still saving has accepted none, so that take's STOPPING/finalizing state is not its own take's.
    const [startedATakeHere, setStartedATakeHere] = useState(false);
    const isProcessingRef = useRef(false);
    /** #1476: set once the current take reaches RECORDING, so the lease is released when that take ends by any path. */
    const takeReachedRecordingRef = useRef(false);
    const isMounted = useRef(false);
    // #1476 Codex P1 on 4ceaccf44 (PM RETURN on 0200e7829): a Start still in its pre-engine checks when the person leaves
    // is CANCELLED — on unmount (the generation bumps) or as soon as the URL changes. Every pre-engine await re-checks it.
    const startGenerationRef = useRef(0);
    const reviewLatencyRef = useRef<SessionLatencyMeasurement<SessionReviewOutcome> | null>(null);

    // Pure Projection from FSM (Source of Truth)
    // We drive the "recording" visual strictly from the authoritative runtimeState.
    const isRecordingIntent = ['RECORDING', 'STOPPING'].includes(runtimeState);

    // Stable ref for handleStartStop to prevent dependency loops
    const handleStartStopRef = useRef<((options?: { skipRedirect?: boolean; stopReason?: string; startOnly?: boolean }) => Promise<void>) | null>(null);

    // Guards to prevent double stops in the same session
    const hasAutoStoppedRef = useRef(false);
    const hasVADStoppedRef = useRef(false);
    const modeSourceRef = useRef<'default' | 'user' | null>(null);

    const speechConfig = useMemo(() => ({
        userWords: userFillerWords,
        userVocabulary: userFillerWords,
        session,
        profile,
        profileLoading: false // Guaranteed by ProfileGuard
    }), [userFillerWords, session, profile]);

    const isListening = useSessionStore(state => state.isListening);
    // #1258 C10: the session clock's start (re-based at the live moment); the 1 Hz heartbeat restarts when it moves.
    const sessionStartTime = useSessionStore(state => state.startTime);
    // #1089: post-Stop finalization is authoritative and OUTLIVES runtimeState leaving STOPPING.
    // The record control must stay non-interactive for its whole duration (see isButtonDisabled).
    const isTranscriptFinalizing = useSessionStore(state => state.isTranscriptFinalizing);
    const captureLimitReached = useSessionStore(state => state.captureLimitReached);
    const setCaptureLimitReached = useSessionStore(state => state.setCaptureLimitReached);
    const microphoneLost = useSessionStore(state => state.microphoneLost);
    const setMicrophoneLost = useSessionStore(state => state.setMicrophoneLost);
    const setCompletedSessionDuration = useSessionStore(state => state.setCompletedSessionDuration);
    const completedSessionDurationSeconds = useSessionStore(state => state.completedSessionDurationSeconds);
    const history = useSessionStore(state => state.history);
    // #1184: Private is the only engine, so a session that still carries the legacy 'native' default (not an
    // explicit user choice) is promoted to Private. Never when Native is force-pinned for a deterministic E2E
    // probe, and never over an explicit user choice (modeSourceRef==='user'). A fresh (unset) session is
    // handled by the `!sttMode` default path. (The #1120 flag no longer gates this — there is no Browser to
    // stay on; the flag is reserved for the future v2↔v4 variant selection.)
    // Migration only: a legacy persisted 'native' value (never an explicit user choice) is promoted to
    // Private. `sttMode` is typed 'private' | 'mock', but a stale stored string can still arrive at runtime,
    // so the check is against the raw value. This routes AWAY from Native — it can never select a Native engine.
    const shouldPromoteNativeDefaultToPrivate =
        (sttMode as string) === 'native' &&
        modeSourceRef.current !== 'user';

    const speechRecognition = useSpeechRecognition(speechConfig);
    const {
        transcript,
        chunks,
        fillerData,
        isReady,
        modelLoadingProgress,
        mode: activeMode,
        pauseMetrics,
        micLevel,
        hasSpeechActivity
    } = speechRecognition;

    // ✅ STABLE REFS for cleanup effects - defined AFTER speechRecognition
    const isListeningRef = useRef(isListening);
    useEffect(() => {
        isListeningRef.current = isListening;
    }, [isListening]);

    /**
     * #1258 RWT round 2 C — A RECOVERED SAVE ENTERS THE SAME REVIEW AS A SUCCESSFUL STOP.
     *
     * The Stop handler is the only writer of the after-state flag, and a Stop whose save failed ends in its catch, so a
     * later successful Retry Save left the page outside its review: no saved-take review and no `Practice this again`.
     * The controller publishes `recoveredSaveSessionId` only from its owner-fenced full-save settlement — never for a
     * no-op, failed or superseded retry — and retires it when the next take begins, so it licenses exactly this.
     */
    const recoveredSaveSessionId = useSessionStore(state => state.recoveredSaveSessionId);
    useEffect(() => {
        if (recoveredSaveSessionId && !isListeningRef.current) setShowAnalyticsPrompt(true);
    }, [recoveredSaveSessionId]);

    const metrics = useSessionMetrics({
        transcript: transcript.transcript,
        chunks: chunks as unknown as Array<{ transcript: string; timestamp: number }>, // Cast to structural match to avoid strict Chunk mismatch
        fillerData: fillerData as FillerCounts,
        elapsedTime,
        // #1089: after a stop the live timer resets to 00:00 for the next take, but the take under
        // review must keep dividing by its own spoken length. Null while recording (they are the same).
        scoringDurationSeconds: completedSessionDurationSeconds ?? undefined,
        userWords: userFillerWords, // accepted for compat; live filler count is canonical (no recount source-routing)
    });

    const handleStartStop = useCallback(async (options?: { skipRedirect?: boolean; stopReason?: string; startOnly?: boolean; practiceCue?: string }) => {
        const startGeneration = startGenerationRef.current;
        // The person LEFT when the URL is no longer the page the Start was pressed on — checked directly, because the leaving
        // page stays mounted through its exit transition, and a late server answer in that window must not start the mic.
        const startPath = typeof window !== 'undefined' ? window.location.pathname : null;
        // An account change cancels it too: what this Start was allowed under belongs to the login that pressed it.
        const startLoginEpoch = authEpoch();
        const startCancelled = () => startGenerationRef.current !== startGeneration
            || authEpoch() !== startLoginEpoch
            || (startPath !== null && window.location.pathname !== startPath);
        const latestSessionState = useSessionStore.getState();
        const latestRuntimeState = latestSessionState.runtimeState;
        const shouldStop = latestSessionState.isListening || latestRuntimeState === 'RECORDING' || latestRuntimeState === 'STOPPING';
        // #1258 C10 (PM 6207105255): a Start-only caller (`Try again`'s replacement) never toggles a recording off.
        if (options?.startOnly && shouldStop) return;

        // #1259 F01 — the intent is the fact. Every path below returns before recording begins, and
        // until now every one of them was silent to analytics: a refused click and a click never made
        // produced identical telemetry (none).
        const modelReadyAtIntent = latestRuntimeState === 'READY' || latestRuntimeState === 'RECORDING';
        const reportIntent = (outcome: Parameters<typeof emitRecordingIntent>[0]['outcome']) =>
            emitRecordingIntent({
                kind: shouldStop ? 'stop' : 'start',
                outcome,
                runtimeState: latestRuntimeState ?? null,
                modelReady: modelReadyAtIntent,
            });

        // #1258 R1 (runs 38298685079 / 38304068207): a Stop while the take is already STOPPING is the same Stop pressed
        // again — the review's repeat action landed 87–97 ms after Stop. Taken as a second Stop it queued behind the
        // first and, being "too short", replaced the status the user sees. The controller now ignores a second Stop for
        // the same recording; the hook reports the click and leaves the take and its status alone.
        if (shouldStop && latestRuntimeState === 'STOPPING') {
            reportIntent('suppressed_finalizing');
            return;
        }
        if (isProcessingRef.current && !shouldStop) {
            // A SECOND CLICK WHILE THE FIRST IS IN FLIGHT. This returned with no log and no event, so
            // "two clicks required" and "one click, silent wait" were indistinguishable in the data —
            // which is exactly the distinction F01 asks for.
            reportIntent('suppressed_in_flight');
            return;
        }
        // #1089 STRAY RECORDING: after an automatic stop the runtime FSM returns to READY while the
        // whole-utterance decode is still running, so the record control was briefly live and labelled
        // "Start". A user reaching for Stop then began a SECOND recording (the observed stray 9-second
        // session). Finalization is the authoritative gate: refuse to start a new recording until it
        // completes. This is a guard, not UI polish — never rely on the disabled button alone.
        if (!shouldStop && useSessionStore.getState().isTranscriptFinalizing) {
            logger.warn('[useSessionLifecycle] ⛔ Start ignored: previous recording is still finalizing');
            reportIntent('suppressed_finalizing');
            return;
        }
        isProcessingRef.current = true;

        if (shouldStop) {
            // #1259 F16 — the chain starts at the USER'S Stop, not the runtime's. Everything
            // experienced as "waiting after I finished" is measured from here.
            markCompletionStage('stop_intent');
            // The accepted STOP, emitted BEFORE the await for the same reason the start path does it:
            // a stop that hangs must still be visible. Only starts reported `accepted`, so the schema
            // supported `intent_kind: 'stop'` while Production never produced one — and the user action
            // that anchors the whole post-Stop latency chain was absent from every decoded receipt.
            reportIntent('accepted');
            // #1428 F-16 — Stop intent -> terminal review/save decision. The timer begins immediately before
            // the controller authority receives Stop, and settles only after its awaited result tells this
            // caller whether review is ready, the take was discarded, or finalization/save failed.
            const saveLatency = beginSessionSaveLatency(effectiveMode);
            const reviewLatency = beginSessionReviewLatency(effectiveMode);
            reviewLatencyRef.current = reviewLatency;
            // ✅ Master Invariant: stopRecording() is now handled 
            // by SpeechRuntimeController. It performs cleanup and DB ops.

            // Bypass minimum duration check if there is an external stop reason (e.g. tier limits)
            // #1258 C10: measured NOW from the live clock (startTime), not from the last 1 Hz tick or a render-time value,
            // which can trail the re-based clock by up to a second and refuse a take that did reach the minimum.
            const liveStart = useSessionStore.getState().startTime;
            const elapsedAtStop = liveStart ? Math.floor((Date.now() - liveStart) / 1000) : elapsedTime;
            if (elapsedAtStop < MIN_SESSION_DURATION_SECONDS && !options?.stopReason) {
                let discardSettled = false;
                // The take whose unsettled discard THIS stop armed, if any; the warning below is registered only for it.
                let armedDiscardSessionId: string | null = null;
                // G5 (#1880, queued Stop): what actually happened to this take, whichever accepted Stop resolved it.
                let takeOutcome = 'unknown' as StopTakeOutcome; // written by the callback; `as` keeps it from narrowing
                try {
                    // G5 (#1861): this take is reported as too short below, so the controller must discard it, not
                    // complete it. An ordinary Stop here saved a completed session the user was told was not saved.
                    await speechRuntimeController.stopRecording({
                        belowMinimumDuration: true,
                        onUnsettledDiscard: (id: string) => { armedDiscardSessionId = id; },
                        onTakeOutcome: (outcome: StopTakeOutcome) => { takeOutcome = outcome; },
                    });
                    if (takeOutcome === 'completed') {
                        // G5 (#1880): an earlier queued Stop (a lease revoke, a page leave) reached its save decision
                        // before this one and completed the take. It was saved, so it must not be reported too short
                        // or discarded; the review it produced is left as that stop published it.
                        saveLatency.settle('saved');
                        reviewLatency.settle('unavailable');
                        reviewLatencyRef.current = null;
                        isProcessingRef.current = false;
                        return;
                    }
                    // G5 (Sam on 3a91a20): the discard counts only once its `failed` mark was confirmed. Otherwise the
                    // controller keeps the take unresolved and the page offers Try again; it is not reported discarded.
                    discardSettled = speechRuntimeController.hasUnsettledDiscard?.() !== true;
                    saveLatency.settle(discardSettled ? 'discarded' : 'failed');
                    reviewLatency.settle('unavailable');
                    reviewLatencyRef.current = null;
                } catch (error) {
                    saveLatency.settle('failed');
                    reviewLatency.settle('unavailable');
                    reviewLatencyRef.current = null;
                    // A failed stop must not leave the control refusing every later press.
                    isProcessingRef.current = false;
                    throw error;
                }
                setShowAnalyticsPrompt(false);
                const tooShortStatus: SttStatus = {
                    type: 'info',
                    message: `⚠️ Session too short (${elapsedAtStop}s). Minimum ${MIN_SESSION_DURATION_SECONDS}s required.`
                };
                if (discardSettled) {
                    setSTTStatus(tooShortStatus);
                } else {
                    setSTTStatus({
                        type: 'warning',
                        message: `⚠️ Session too short (${elapsedAtStop}s). It wasn't saved, but we couldn't finish clearing it.`,
                        detail: 'Use Try again to finish.',
                    });
                    // A confirmed Try again later replaces this warning with the too-short message (Codex P2 on a58a348).
                    if (armedDiscardSessionId) {
                        speechRuntimeController.noteUnsettledDiscardWarning?.(tooShortStatus, armedDiscardSessionId);
                    }
                }
                isProcessingRef.current = false;
                return;
            }

            try {
                // SpeechRuntimeController.stopRecording() handles enriched finalization,
                // metrics, streak updates, and optimistic usage sync atomically.
                const onLocalTranscriptReview = beginLocalTranscriptReview?.();
                // #8: the take THIS stop saved, handed over at its save acknowledgment. The receipt below reads only this:
                // the controller's active session id and the store's snapshot may already belong to a newer take.
                const stopped: { saved: SavedTakeSnapshot | null } = { saved: null };
                const stopEpoch = authEpoch();
                const stopResult = await speechRuntimeController.stopRecording({
                    ...(onLocalTranscriptReview ? { onLocalTranscriptReview } : {}),
                    onTakeSaved: (saved) => { stopped.saved = saved; },
                });

                if (!stopResult) {
                    // G5: a no-speech discard whose `failed` mark was not confirmed is not a discard yet.
                    saveLatency.settle(speechRuntimeController.hasUnsettledDiscard?.() === true ? 'failed' : 'discarded');
                    reviewLatency.settle('unavailable');
                    reviewLatencyRef.current = null;
                    setShowAnalyticsPrompt(false);
                    return;
                }

                const streakResult = updateStreak(); // UI layer still needs streak for display
                // Only an AUTHORIZED comparison take has a session binding to compute. An ordinary save must not
                // reach into the comparison surface at all: on main the save path never did, and a controller
                // without it (main's #1259 F01 harness) threw here, inside the stop path's catch, which silently
                // dropped the retention observation that follows.
                const comparisonSessionBinding = modelComparisonTakeNonce()
                    ? await modelComparisonSessionBindingSha256(stopped.saved?.sessionId ?? null)
                    : null;
                // Asked after the last wait: the take's owner is this page's person and is still signed in, with no sign-in change
                // since Stop (the epoch also moves on A→B→A). Otherwise neither the binding nor the numbers are reported.
                const reportable = stopped.saved && authEpoch() === stopEpoch
                    && stopped.saved.ownerId === user?.id && stopped.saved.ownerId === currentOwnerId() ? stopped.saved : null;
                analyticsBuffer.push('session_saved', {
                    mode: effectiveMode,
                    ...modelComparisonTakeTelemetry(),
                    comparison_session_binding_sha256: reportable ? comparisonSessionBinding : null,
                    // #8: the numbers this take's save was acknowledged with, never this page's live counters.
                    ...savedReceiptNumbers(reportable?.metrics ?? null),
                    test_visit: isTestVisit(),
                    is_new_streak_day: streakResult.isNewDay,
                    streak_count: streakResult.currentStreak,
                    ...getSessionCoachingExperimentProperties(),
                }, 'HIGH');
                // #1259 F16 — persistence returned. Time spent reaching here is a DATABASE problem,
                // and separating it from decode and render is the whole point of the chain.
                markCompletionStage('session_saved');
                // #1259 F05 — the count above and the transcript are two DIFFERENT facts, and only the
                // count was ever recorded. `word_count: 88` beside an empty panel and `word_count: 88`
                // beside 88 visible words were the same event. This records what the authority holds at
                // the moment persistence returned, so the review stage has something to disagree with.
                // #1259 F10 — the counts the client can actually SEE, observed rather than asserted.
                // The PO found two readable transcripts under copy claiming otherwise; whether that is
                // a policy not applied, a policy applied with stale copy, or a policy keeping two on
                // purpose is unanswerable from `session_saved` alone. Reporting the INTENDED policy
                // would agree with the copy and hide exactly that disagreement.
                // Read from the store at SAVE time rather than closing over the render-time value:
                // adding `history` to this callback's dependencies would change when the handler is
                // recreated, and the count that matters is the one at the moment of the save anyway.
                // #1259 F-retention — count SAVED SESSIONS, not transcript chunks.
                //
                // This read `useSessionStore.getState().history`, which is `HistorySegment[]` — the
                // transcript segments of the recording just finished, `{ mode, text, timestamp }`. Those
                // carry no `transcript_state`, so `hasReadableTranscript(undefined)` was false for every
                // element and `transcript_bearing_before` was **always 0**, for every user, on every
                // receipt. With `after` hard-coded null, `expired_count` was always null too. The event
                // could not answer the one question it exists for: did retention remove anything?
                //
                // The saved sessions live in the `['sessionHistory']` query cache. Read generically so a
                // keyed variant (user id, page) still resolves, and report null — never 0 — when the cache
                // holds nothing, because "we did not observe" must not read as "nothing expired".
                //
                // Wrapped, because READING FOR TELEMETRY MUST NOT BE ABLE TO BREAK A STOP. This calls into
                // the query cache, and a client that does not implement the accessor throws synchronously —
                // which unwinds the rest of the stop handling, so the user's saved-session copy and the
                // analytics prompt never appear and their session looks like it failed. An existing
                // auto-stop test caught precisely that. Unknown is null; it is never an exception.
                //
                // SCOPED TO THE ACTIVE ACCOUNT. `usePracticeHistory` keys as
                // `['sessionHistory', user?.id, paginationOptions]`, and a bare prefix lookup matches EVERY
                // cached account. After an auth-driven account switch that does not run the explicit
                // `signOut()` path, the previous account's query stays cached — and taking "the first
                // array" could hand this account's retention receipt the PREVIOUS user's counts and
                // transcript states. A receipt attributed to the wrong person is worse than a missing one,
                // because it looks like data.
                // The SAME value `usePracticeHistory` builds its key from — `user?.id` out of
                // `useAuthProvider` — so the comparison cannot drift from the key it is matching.
                const activeUserId = user?.id ?? null;
                //
                // AND TO THE ACTIVE PAGINATION ENTRY, not merely to a same-account one. The key is
                // `['sessionHistory', id, paginationOptions]`, so one account can hold several entries at
                // once — a `{limit: ...}` variant left behind by a previous visit to Analytics alongside
                // the Session page's own. Taking "the first account-matching array" took whichever React
                // Query happened to have inserted first, and insertion order is visit order, not
                // relevance. The prefix invalidation above refetches ACTIVE queries, so the stale
                // Analytics entry keeps its pre-save contents — and the receipt then reports unchanged
                // counts and a null transcript state for a save that plainly succeeded.
                //
                // `type: 'active'` is the discriminator that actually means "the entry this page is
                // reading": a query is active when a mounted component observes it. Anything else is a
                // leftover.
                const readSavedSessions = (): Array<{ transcript_state?: string | null }> | null => {
                    // No separate signed-out guard: the key comparison below already excludes every entry
                    // when there is no active account, and a redundant branch no test can reach is a line
                    // that can rot without anything noticing.
                    try {
                        const entries = queryClient.getQueriesData?.<unknown>({
                            queryKey: ['sessionHistory'],
                            type: 'active',
                        });
                        const mine = (entries ?? []).filter(
                            // The account id is the second segment of the key. Anything else is a different
                            // person's cache, or a key shape we do not recognise — both are refusals.
                            ([key, data]) => Array.isArray(key) && key[1] === activeUserId && Array.isArray(data),
                        );
                        // Exactly one, or nothing. Two active entries for one account means we cannot tell
                        // which one this page is reading, and picking either would be a guess presented as
                        // an observation — the same failure as reading the stale one, minus the excuse.
                        if (mine.length !== 1) return null;
                        return mine[0][1] as Array<{ transcript_state?: string | null }>;
                    } catch {
                        return null;
                    }
                    return null;
                };
                const bearing = (rows: Array<{ transcript_state?: string | null }> | null) =>
                    rows === null ? null : rows.filter((row) => hasReadableTranscript(row.transcript_state)).length;

                const savedBefore = readSavedSessions();
                const bearingBefore = bearing(savedBefore);

                emitTranscriptAuthority({
                    stage: 'save',
                    authoritative: useSessionStore.getState().transcript.transcript,
                    persisted: true,
                    sessionIdPresent: Boolean(useSessionStore.getState().finalizedAnalysis?.sessionId),
                });
                // NOT closed here.
                //
                // Closing at stop looked right and broke the review: `setShowAnalyticsPrompt(true)` renders
                // the practice loop AFTER this line, so `currentAttemptId()` was already null when
                // `practice_loop` emitted. Two successive reviews with identical properties then shared the
                // signature `[null, props]` and the second receipt was suppressed — the very defect the
                // attempt-scoped dedupe was introduced to fix.
                //
                // The attempt is retired where the NEXT one begins instead. Everything after Stop — save,
                // retention, the rendered review — genuinely belongs to the take that produced it, and a
                // take that is never followed by another simply stays the last one. See the accepted-start
                // path below.
                // P1: read the controller's current terminal status FIRST. If it left a warning/error (e.g.
                // filler/metrics persistence failed → guardedStopStatus), preserve it — apply NEITHER the
                // stopReason NOR the ordinary success/streak copy. This holds for auto-stops (which carry a
                // stopReason) as well as manual stops. The controller owns the terminal status when
                // persistence is degraded; overwriting it would hide the failure.
                const controllerStatusType = useSessionStore.getState().sttStatus?.type;
                if (controllerStatusType === 'warning' || controllerStatusType === 'error') {
                    // preserve — no stopReason, no success copy
                } else if (options?.stopReason) {
                    setSTTStatus({ type: 'info', message: options.stopReason });
                    useSessionStore.getState().setAutomaticStopReason(options.stopReason);
                } else {
                    const finalMsg = streakResult.isNewDay
                        ? ` 🔥 ${streakResult.currentStreak} Day Streak! Session saved.`
                        : '✓ Great practice! Session saved.';
                    setSTTStatus({ type: 'info', message: finalMsg });
                }

                void queryClient.invalidateQueries({ queryKey: ['usageLimit'] });
                // Observe retention AFTER the refresh resolves — that is the only moment the post-sweep
                // state is knowable. Emitting at save time could only ever report the before-count twice.
                // Promise.resolve + catch, because an OBSERVER MUST NOT BE ABLE TO BREAK THE STOP.
                // Chaining directly off `invalidateQueries` assumes it returns a thenable; where it does
                // not, the throw unwinds the remaining stop handling — the saved-status copy, the analytics
                // prompt — and the user's session appears to fail because a telemetry event wanted a
                // number. An existing auto-stop test caught exactly that.
                void Promise.resolve(queryClient.invalidateQueries({ queryKey: ['sessionHistory'] })).then(() => {
                    const savedAfter = readSavedSessions();
                    const savedRow = savedAfter?.find(
                        (row) => (row as { id?: string }).id === useSessionStore.getState().finalizedAnalysis?.sessionId,
                    );
                    emitRetentionObservation({
                        transcriptBearingBefore: bearingBefore,
                        transcriptBearingAfter: bearing(savedAfter),
                        // NULL, not 0. Zero asserts "this user has no saved sessions", which is a
                        // measurement; an unavailable cache means we did not observe, which is not. The
                        // rest of this event already refuses to guess and this field was contradicting it.
                        contentFreeHistoryCount: savedAfter === null ? null : savedAfter.length,
                        // The server's state for the row just written, or null when the refreshed list does
                        // not contain it. A guess here would be a claim about someone's transcript.
                        savedTranscriptState: savedRow?.transcript_state ?? null,
                    });
                }).catch(() => {
                    // Observation is best-effort. A refresh that never resolves means we do not know what
                    // retention did — and saying nothing is the honest outcome, not a guessed receipt.
                });
                // Single-session detail cache: useSession(sessionId) keys on ['session', id]
                // with a 5-min staleTime and is read by the analytics detail view. Without
                // this invalidation it keeps serving the record-start placeholder transcript
                // (' '), so the detail transcript renders empty even though complete_session
                // wrote the real transcript. Mode-agnostic (affects Native + Private).
                void queryClient.invalidateQueries({ queryKey: ['session'] });
                void queryClient.invalidateQueries({ queryKey: ['sessionCount'] });
                setShowAnalyticsPrompt(true);
                // End boundary: the controller is terminal and this state transition licenses the saved review.
                saveLatency.settle('saved');

            } catch (error) {
                saveLatency.settle('failed');
                reviewLatency.settle('unavailable');
                reviewLatencyRef.current = null;
                logger.error({ err: error }, '[useSessionLifecycle] Error stopping recording');
            } finally {
                hasAutoStoppedRef.current = false;
                setCaptureLimitReached(null); // #1089: the backstop signal is per-recording
                setMicrophoneLost(false);
                hasVADStoppedRef.current = false;
                isProcessingRef.current = false;
            }
        } else {
            // ✅ Starting: Reset guards FIRST (Robust synchronous reset)
            hasAutoStoppedRef.current = false;
            setCaptureLimitReached(null); // #1089: the backstop signal is per-recording
            setMicrophoneLost(false);
            // #1089: the PREVIOUS take's duration snapshot stops being current the moment a new
            // recording begins. Cleared here (start), never on stop — the post-save review needs it.
            setCompletedSessionDuration(null);
            hasVADStoppedRef.current = false;
            // #1046 G6/G7: drop the finished-brief snapshot the moment a NEW recording begins, so an Open Mic
            // (or a fresh Focus Points) session's after-state can never inherit the prior brief's coverage.
            useSessionStore.getState().setCompletedObjectiveBrief(null);
            useSessionStore.getState().setAutomaticStopReason(null);
            lastActivityTimeRef.current = Date.now();

            // J1.e/J9: the server refused this account's recording access during this page's life. The cached answer
            // above may still say "allowed" until its refresh lands; the refusal decides first. (The controller
            // enforces the same refusal at its own Start entry, before any engine opens.)
            const refusedAccess = accessRefusalFor(user?.id ?? null);
            if (refusedAccess) {
                setSTTStatus({ type: 'error', message: accessRefusalCopy(refusedAccess.reason).message });
                void queryClient.invalidateQueries({ queryKey: ['usageLimit'] });
                reportIntent('blocked_usage_limit');
                isProcessingRef.current = false;
                return;
            }

            if (usageLimit && !usageLimit.can_start) {
                // #1282 — a fail-closed expired trial returns the raw code 'trial_expired'; show a
                // human message instead. Recording is closed once the 30-day trial ends and the account
                // is unpaid; existing sessions, export and account management remain available.
                const rawError = usageLimit.error || 'Recording access is unavailable. Refresh and try again.';
                const errorMsg = rawError === 'trial_expired'
                    ? 'Your 30-day free trial has ended. Upgrade to keep recording — your saved sessions and exports stay available.'
                    : rawError;
                const prefix = errorMsg.startsWith('⚠️') || errorMsg.startsWith('⛔') ? '' : '⛔ ';
                setSTTStatus({ type: 'error', message: `${prefix}${errorMsg}` });
                reportIntent('blocked_usage_limit');
                isProcessingRef.current = false;
                return;
            }

            // #1258 C10 — the honest wait begins at the accepted press, before any lease check or engine work, so the
            // `Starting…` label and the 10 s notice count from the press itself. Cleared below on any refusal/failure;
            // once the take is RECORDING it stays until capture is live on real frames (SessionPage clears it then).
            // #1258 C10 (PM 6207105255): this press's own identity; settled only when THIS invocation returns (finally).
            const { attempt: startAttempt, settle: settleStartAttempt } = beginStartAttempt();
            setStartedATakeHere(true);
            let failureContext: RecordingFailureContext | null = null;
            let failureLoginEpoch = authEpoch();
            useSessionStore.getState().setStartupWaitStartedAt(Date.now());
            try {
                setSTTStatus({ type: 'idle', message: 'Ready to record' });

                // Mutex Check: Use the reactive store state updated by SpeechRuntimeController
                if (isLockHeldByOther) {
                    setSTTStatus({
                        type: 'error',
                        message: '⛔ Active session in another tab. Switch to that tab to continue.'
                    });
                    reportIntent('blocked_lock_held');
                    return;
                }

                // Expert Diagnostic
                if (ENV.isTest) {
                    logger.info({
                        isListening,
                        isProUser,
                        isLockHeldByOther,
                        canStart: usageLimit?.can_start,
                    }, '[SESSION_DIAG]');
                }

                if (typeof document !== 'undefined' && import.meta.env.DEV) {
                    if (!import.meta.env.PROD) {
                        document.body.setAttribute('data-user-tier', isProUser ? 'pro' : 'free');
                    }
                }

                // #1314 launch bar (0 silent stale-client execution): a tab that has been open across a deploy
                // keeps running its old bundle against a contract that has since changed — that is exactly how
                // the 2026-08-19 run reached the retained legacy completion overload and saved a session with no
                // next action and no filler metrics. Refuse to START rather than corrupt a recording, and say so
                // in the UI instead of leaving the user to guess or an agent to suggest a reload.
                // FAIL-CLOSED (PO ruling): a confirmed mismatch blocks, AND so does a production build we could
                // not verify after bounded retries — while the legacy transcript-writing RPC overload is still
                // callable, letting an unverifiable client record recreates the exact hazard. Only a local/dev
                // build (no real release id, nothing to compare against) proceeds unverified.
                const freshness = await checkClientFreshness();
                if (startCancelled()) return; // the page went away: publish nothing
                if (!canRecord(freshness.status)) {
                    analyticsBuffer.push('recording_blocked_stale_client', {
                        status: freshness.status,
                        running_release: freshness.running,
                        deployed_release: freshness.deployed,
                        attempts: freshness.attempts,
                    });
                    setSTTStatus({ type: 'error', message: blockedMessage(freshness.status) ?? '' });
                    reportIntent('blocked_stale_client');
                    return;
                }

                // No take begins under a privacy choice nobody has seen. Checked before the lease and any model download,
                // and only for a Start: a take already running is never interrupted by a failed read.
                if (user?.id && !(await practicePrivacyAnswered(user.id))) {
                    if (startCancelled()) return;
                    setSTTStatus({ type: 'error', message: PRIVACY_UNAVAILABLE_COPY.startRefused });
                    reportIntent('blocked_privacy_unread');
                    return;
                }
                if (startCancelled()) return;

                // PO 2026-12-24: a Focus Points take starts only when BOTH models are ready. Checked before the lease, so a
                // download never holds the account's lease. On a device without the speech model this press is its download
                // consent, so both are prepared together and the take then starts by itself, as in Open Mic. Any other
                // press made before the meaning model is ready is refused; the page already says why Start waits.
                const chosen = useSessionStore.getState().activeObjectiveBrief;
                const focusBlock = focusStartBlock(Boolean(chosen));
                // A Focus Points press stands only for the points it was made for, from here to the capture (the controller asks on).
                const focusPressDropped = (state = useSessionStore.getState()): boolean => Boolean(chosen && focusChoiceChanged(chosen, state));
                if (focusBlock !== null) {
                    const speechIsCold = isPrivateModelCold(
                        presentPrivateModelStatus(pageModelStatus(), lastPageModelAvailabilityAnswer(), true));
                    let prepared: Awaited<ReturnType<typeof prepareFocusTake>> = 'failed';
                    if (focusBlock === 'preparing' && speechIsCold) {
                        useSessionStore.getState().setStartupWaitStartedAt(null); // the page shows each model's own progress
                        prepared = await prepareFocusTake({
                            prepareSpeech: async () => {
                                await speechRuntimeController.initiateModelDownload('private');
                                return pageModelStatus() === 'ready';
                            },
                            onChoiceChanged: (changed) => useSessionStore.subscribe((state) => {
                                if (focusPressDropped(state)) changed();
                            }),
                        });
                        if (startCancelled() || prepared === 'changed') return;
                    }
                    if (prepared !== 'ready') {
                        reportIntent('blocked_focus_models');
                        return;
                    }
                    useSessionStore.getState().setStartupWaitStartedAt(Date.now());
                }

                // #1476 — ONE ACCOUNT, ONE AUTHORIZED ENGINE. Acquire the account-wide lease BEFORE any engine
                // preparation (a cold Start downloads first, and the controller resumes the held take afterwards).
                // A blocked Start never arms takeover. An unanswerable authority fails closed.
                // #1476 Codex P1 on 56cc5ad3: a lease this tab KEPT because its previous engine could not be proven off must
                // not be released by a new acquire (acquireTakeLease first releases this device's own lease). Refuse the
                // Start — keeping that lease — until the prior engine is proven stopped.
                const priorEngineOff = speechRuntimeController.isEngineTerminal()
                    || await speechRuntimeController.confirmEngineShutdown(START_PRIOR_ENGINE_CONFIRM_MS) === 'terminal';
                if (startCancelled()) return;
                if (!priorEngineOff) {
                    setSTTStatus({ type: 'error', message: ENGINE_RETIRE_UNCONFIRMED_MESSAGE });
                    reportIntent('blocked_lock_held');
                    return;
                }
                const lease = await acquireTakeLease();
                // The lease this Start acquired, captured synchronously. A cancelled Start releases exactly this lease (and
                // with it the heartbeat) — never a newer take's.
                const acquiredLeaseId = lease.action === 'start' ? currentTakeLeaseId() : null;
                // Codex P1 on 4227a82: once this Start's saved-session scan has run, it may have queued real debt. A Start
                // that is then cancelled still rebuilds the gate from the durable queue for that owner (store state, not
                // page copy), so the bounded retry runs and the person returns to a truthful, recovering page.
                let scannedOwner: string | null = null;
                const abandonStart = () => {
                    // #1643 missing-Start: no engine of this Start ran, so no take exists for its lease. Settle exactly
                    // that lease as abandoned (the server proves it and fences it), including when the unmount already
                    // released it (a release never settles it). A newer take's lease is never touched.
                    const heldNow = currentTakeLeaseId();
                    if (acquiredLeaseId !== null && (heldNow === acquiredLeaseId || heldNow === null)) void releaseTakeLease({ startFailed: acquiredLeaseId });
                    if (scannedOwner !== null) {
                        const resolvedFor = useSessionStore.getState().progressGateResolvedFor;
                        if (resolvedFor === null || resolvedFor === scannedOwner) {
                            useSessionStore.getState().setProgressGate(reconstructGateFromQueue(scannedOwner));
                        }
                    }
                };
                if (startCancelled()) { abandonStart(); return; }
                if (lease.action !== 'start') {
                    setSTTStatus({ type: 'error', message: lease.message });
                    reportIntent('blocked_lock_held');
                    return;
                }
                // #1476 Codex P1 on 040da46a: heartbeat FROM THE MOMENT THE LEASE IS HELD — anything awaited before the
                // first beat (the obligation load below can be slow) would let the lease go stale and another device take
                // it while this tab walks into engine preparation. A revocation that arrives before the engine starts
                // aborts the Start here; one that arrives later stops and saves the take like a normal Stop.
                let revokedBeforeEngine = false;
                let engineStarting = false;
                startLeaseHeartbeat(() => {
                    if (!engineStarting) { revokedBeforeEngine = true; return; }
                    setSTTStatus({ type: 'info', message: LEASE_REVOKED_MESSAGE });
                    // Displaced (PM directive on dae853fb): the server no longer lets this take RECORD, but it accepts its
                    // save — so stop and save exactly like a normal Stop. A failed save keeps the normal Retry Save.
                    // PM disposition on 039043877 (two-tab journey): once the take stops, the page shows the stop's own
                    // outcome in place of the status line, so the user saw their take end with no reason. The same
                    // approved notice is also raised where it survives the stop.
                    toast.info(LEASE_REVOKED_MESSAGE, { id: 'recording-lease-revoked-1476', duration: 10_000 });
                    void speechRuntimeController.stopRecording();
                });
                // #1476 Codex P1 on dae853fb: the SERVER owns per-session Progress debt. Load it now, so the controller's
                // durable-queue check at Start sees debt recorded on another device (or since this tab loaded). Bounded:
                // an unanswerable or slow server fails closed; a server that predates the migration is a reported gap.
                if (user?.id) {
                    const ownerId = user.id;
                    // #1476 Codex P1 on 0200e7829: the scan belongs to the signed-in OWNER, not to this Start. When the
                    // Start's wait runs out, the scan keeps going; when it lands — success or failure — the gate is rebuilt
                    // from the durable queue (so any debt it queued gets its bounded retry) and the timeout's message is
                    // replaced by the real outcome. If the owner changes first, a late answer writes nothing.
                    const ownerStillCurrent = () => {
                        const resolvedFor = useSessionStore.getState().progressGateResolvedFor;
                        return resolvedFor === null || resolvedFor === ownerId;
                    };
                    const scan = hydrateServerProgressObligations(ownerId, new Date().toISOString(), undefined, { isLive: ownerStillCurrent });
                    let obligationsTimer: ReturnType<typeof setTimeout> | undefined;
                    const TIMED_OUT = { timedOut: true } as const;
                    const obligations = await Promise.race([
                        scan,
                        new Promise<typeof TIMED_OUT>((resolve) => { obligationsTimer = setTimeout(() => resolve(TIMED_OUT), START_OBLIGATIONS_TIMEOUT_MS); }),
                    ]).finally(() => clearTimeout(obligationsTimer));
                    if (!('timedOut' in obligations)) scannedOwner = ownerId;
                    if (startCancelled()) { abandonStart(); return; }
                    if ('timedOut' in obligations) {
                        abandonStart();
                        useSessionStore.getState().setProgressGate(reconstructGateFromQueue(ownerId));
                        setSTTStatus({ type: 'error', message: OBLIGATIONS_SLOW_MESSAGE });
                        reportIntent('blocked_lock_held');
                        void scan.then((late) => {
                            if (!ownerStillCurrent()) return;
                            const store = useSessionStore.getState();
                            const gate = reconstructGateFromQueue(ownerId);
                            store.setProgressGate(gate);
                            // Replace our own timeout copy only — never a newer message from something else — and only while
                            // this page is still here to show it.
                            if (startCancelled() || store.sttStatus.message !== OBLIGATIONS_SLOW_MESSAGE) return;
                            // Nothing owed: back to the at-rest page (its mic card says the mic is ready; Start works).
                            if (late.ok && gate === null) setSTTStatus({ type: 'idle', message: 'Ready to record' });
                            else if (!late.ok) setSTTStatus({ type: 'error', message: late.failure === 'unpersisted' ? UNPERSISTED_OBLIGATIONS_MESSAGE : OBLIGATIONS_FAILED_MESSAGE });
                            // Debt found: the gate's Progress notice now explains the wait, and its bounded retry is running.
                        }, () => undefined);
                        return;
                    }
                    // Canary 36142201470: a successful scan that QUEUED debt must publish the gate too. The controller would
                    // refuse this Start from the durable queue, but with the store gate left empty the page's bounded retry
                    // (keyed on a `queued` gate) never ran, so "this will retry automatically" was untrue and the refusal copy
                    // stayed on screen until a reload. Publishing from the durable queue starts that retry; nothing owed
                    // publishes null and changes nothing.
                    if (obligations.ok) useSessionStore.getState().setProgressGate(reconstructGateFromQueue(ownerId));
                    if (!obligations.ok) {
                        abandonStart();
                        useSessionStore.getState().setProgressGate(reconstructGateFromQueue(ownerId));
                        // PM RETURN on 040da46a: a server-confirmed obligation this device could not store keeps Start
                        // blocked with a truthful, retryable reason; an unanswered server says so instead.
                        setSTTStatus({
                            type: 'error',
                            message: obligations.failure === 'unpersisted' ? UNPERSISTED_OBLIGATIONS_MESSAGE : OBLIGATIONS_FAILED_MESSAGE,
                        });
                        reportIntent('blocked_lock_held');
                        return;
                    }
                }
                // #1476 Codex P1 on 1414f0c89: wait out an operation already in flight BEFORE the ownership check. A
                // lease loss during this wait marks the Start revoked (no engine of this take is starting yet), and the
                // check below then refuses it — nothing is awaited between that check and startRecording().
                const currentRuntimeState = useSessionStore.getState().runtimeState;
                if (currentRuntimeState === 'ENGINE_INITIALIZING' || currentRuntimeState === 'INITIATING') {
                    await speechRuntimeController.whenStable();
                    if (startCancelled()) { abandonStart(); return; }
                }
                // PM RETURN on 040da46a: revalidate ownership immediately before any model preparation.
                // PM RETURN on 54576db9: ADMISSION FAILS CLOSED — only a server-confirmed `held` begins engine work.
                const confirmation = revokedBeforeEngine ? 'revoked' : await confirmTakeLease();
                if (startCancelled()) { abandonStart(); return; }
                if (confirmation === 'revoked' || revokedBeforeEngine) {
                    // Lease was lost while this Start was still checking. Nothing was recorded here.
                    // #1643 missing-Start: the displaced lease is no longer held here, but its identity is still open
                    // save debt on the server. Settle exactly that identity as abandoned (never the other device's lease).
                    if (acquiredLeaseId !== null && currentTakeLeaseId() === null) void releaseTakeLease({ startFailed: acquiredLeaseId });
                    setSTTStatus({ type: 'error', message: LEASE_NOT_HELD_MESSAGE });
                    reportIntent('blocked_lock_held');
                    return;
                }
                if (confirmation !== 'held') {
                    // #1643 missing-Start: no engine of this Start ran; settle its exact lease as abandoned.
                    void releaseTakeLease(acquiredLeaseId !== null ? { startFailed: acquiredLeaseId } : {});
                    setSTTStatus({ type: 'error', message: LEASE_UNCONFIRMED_MESSAGE });
                    reportIntent('blocked_lock_held');
                    return;
                }
                // The choice was known when this Start was accepted, but the checks above took time. Asked again here, with
                // nothing awaited between this and startRecording(), so the engine never starts under an older answer.
                if (user?.id && !practicePrivacyKnown(user.id)) {
                    abandonStart();
                    setSTTStatus({ type: 'error', message: PRIVACY_UNAVAILABLE_COPY.startRefused });
                    reportIntent('blocked_privacy_unread');
                    return;
                }
                if (focusPressDropped()) { abandonStart(); return; } // switched while the checks above ran
                engineStarting = true;
                clearLocalTranscriptReview?.();

                // SpeechRuntimeController.startRecording() handles FSM, Service Init, and DB Session
                const requestedMode = useSessionStore.getState().sttMode ?? defaultMode;
                const latestMode = requestedMode;
                const selectedPolicy = buildPolicyForUser(canUsePrivateStt, latestMode);
                /*
                 * MERGE (#1421 x #1428): both features land on this line and neither supersedes the
                 * other. #1421 retires the previous take, opens this one and reports the accepted
                 * intent BEFORE the await, so a hung start is visible and attributable. #1428 wraps
                 * the same await in a latency timer that settles on refused / started / failed.
                 *
                 * Ordered HEAD-first deliberately: the attempt must be opened before the intent is
                 * reported, or the intent carries the previous take's id — and both must precede the
                 * await, or a start that never resolves records nothing at all.
                 */
                // Emitted BEFORE the await. `session_started` is pushed only after startRecording
                // RESOLVES — so a start that hangs (the 113s and 126s waits Production already shows)
                // records nothing at all today. The accepted intent is what makes the hang visible.
                // RETIRE THE PREVIOUS TAKE, THEN OPEN THIS ONE.
                //
                // This is the only point where a new attempt genuinely starts, so it is the honest place to
                // end the previous one. Doing both here fixes two things at once: the next accepted Start
                // can no longer inherit the previous recording's id (it is closed first), and a take that
                // never saved — a stop under the five-second minimum, which returns without any close and
                // leaves the controller at READY — cannot have its id and ordinal silently reused by the
                // user's immediate retry.
                //
                // Opened BEFORE `reportIntent('accepted')` so the intent carries the id of the take it
                // starts, and still before the await, so a hung start is both visible and attributable.
                endRecordingAttempt();
                beginRecordingAttempt();
                clearFeedbackStartFailure();
                failureContext = captureRecordingFailureContext();
                failureLoginEpoch = authEpoch();
                reportIntent('accepted');
                // #1428 F-15 — controller Start -> authoritative RECORDING. `startRecording` deliberately
                // remains pending across cold model preparation, so this captures the delay the user experiences
                // without guessing from intermediate statuses or encoding a performance target.
                const startLatency = beginSessionStartLatency(
                    latestMode,
                    latestMode === 'private'
                        // `idle` is the normal post-session state after the service releases its mic;
                        // the model remains cached and the next take is immediately startable. Only
                        // states that represent preparation or absence are cold.
                        ? (['ready', 'idle'].includes(privateModelStatus) ? 'cached' : 'cold')
                        : 'not_applicable',
                );
                /**
                 * #1593 (live RWT case 4; Browser PM navigation counterexamples) — A RETIRED START THIS MOUNT NO LONGER OWNS
                 * IS A CANCELLATION, NOT A SETUP FAILURE. Leaving the page (or a newer Start) retires the pending intent with
                 * `RECORDING_INTENT_RETIRED:*`. Only the Try-again cancel was recognised, so a navigation fell through to a
                 * failure: `recording_start_failed`, an error status and `reset('start_failed')` — written into whatever
                 * attempt owns the page by then — and a lease proof that could query a successor's lease. The departed
                 * attempt now reports nothing and touches nothing; the unmount path owns its engine and lease. A retirement
                 * of the CURRENT, still-mounted attempt, and every genuine setup error, keep the failure path unchanged.
                 */
                const cancelledRetirement = (failure: unknown): boolean => {
                    const message = (failure as { message?: unknown } | null)?.message;
                    return typeof message === 'string' && message.startsWith('RECORDING_INTENT_RETIRED:')
                        && (isRetryCancelled(startAttempt.id) || startCancelled() || currentStartAttempt()?.id !== startAttempt.id);
                };
                /**
                 * #1643 Codex P2 on 3c9de91 — ONLY A START THAT NEVER RECORDED IS ABANDONED.
                 *
                 * The controller publishes RECORDING before the placeholder save, so a Start can fail after it recorded
                 * (the save rejects) with no session row and an unbound journal entry: the server cannot tell that from a
                 * Start that never recorded. The runtime state is watched for the whole Start, synchronously, and any sight
                 * of RECORDING keeps the ordinary release and its save obligation. Without a way to watch, the Start is
                 * treated as possibly recorded, so uncertainty never abandons.
                 */
                const leaseOfStart = acquiredLeaseId ?? currentTakeLeaseId();
                let probeDecided = false;
                const scheduleReadiness = () => {
                    if (probeDecided || currentStartAttempt()?.id !== startAttempt.id) return;
                    probeDecided = true;
                    // Read the checkbox at the first confirmed RECORDING state, not at the initial click.
                    const choice = captureCoachingConsent();
                    if (!choice || choice.ownerId !== user?.id || !leaseOfStart) return;
                    startMicCoachingCheck({
                        enabled: import.meta.env.VITE_COACHING_MODEL_READINESS_ENABLED === 'true',
                        recordingConfirmed: true,
                        consentStillHolds: () => currentStartAttempt()?.id === startAttempt.id
                            && useSessionStore.getState().runtimeState === 'RECORDING'
                            && currentTakeLeaseId() === leaseOfStart
                            && coachingConsentStillHolds(choice),
                    }, () => getSupabaseClient().functions.invoke('get-ai-suggestions', {
                        body: { operation: 'mic_start_readiness', leaseId: leaseOfStart, consentRevision: choice.revision },
                    }));
                };
                let startSawRecording = useSessionStore.getState().runtimeState === 'RECORDING';
                const stopWatchingRecording = typeof useSessionStore.subscribe === 'function'
                    ? useSessionStore.subscribe((state) => {
                        if (state.runtimeState !== 'RECORDING') return;
                        startSawRecording = true;
                        markLeaseMayHaveRecorded(leaseOfStart);
                        scheduleReadiness();
                    })
                    : null;
                if (startSawRecording || stopWatchingRecording === null) markLeaseMayHaveRecorded(leaseOfStart);
                const settleStartLease = () => {
                    stopWatchingRecording?.();
                    const neverRecorded = stopWatchingRecording !== null && !startSawRecording;
                    void releaseTakeLeaseOnProof(neverRecorded ? { startFailed: true } : {});
                };
                try {
                    await (options?.practiceCue
                        ? speechRuntimeController.startRecording(selectedPolicy, userFillerWords, false, undefined, options.practiceCue)
                        : speechRuntimeController.startRecording(selectedPolicy, userFillerWords));
                    if (speechRuntimeController.getState() !== 'RECORDING') {
                        startLatency.settle('refused');
                        // #1476 Codex P1 on 56cc5ad3: engine work may have begun before the refusal — release on proof.
                        // #1643: abandoned only if this Start never recorded; the server also refuses if a take exists.
                        settleStartLease();
                        return;
                    }
                    stopWatchingRecording?.();
                    scheduleReadiness();
                    startLatency.settle('recording_started');
                } catch (error) {
                    // A cancellation settles no outcome and leaves the lease to the unmount/successor that owns it.
                    if (cancelledRetirement(error)) { stopWatchingRecording?.(); throw error; }
                    startLatency.settle('failed');
                    // #1476 Codex P1 on 56cc5ad3: a Start can fail after the engine reached RECORDING (e.g. the placeholder
                    // save rejects), and the start_failed reset does not await its destroy — release only on proof.
                    // #1643: abandoned only if this Start never recorded; the server also refuses if a take exists.
                    settleStartLease();
                    throw error;
                }
                analyticsBuffer.push('session_started', {
                    mode: latestMode,
                    requested_mode: requestedMode,
                    user_tier: effectiveSubscriptionStatus,
                    ...modelComparisonTakeTelemetry(),
                    ...getSessionCoachingExperimentProperties(),
                });
            } catch (error) {
                const err = error as Error;
                /**
                 * #1431 P1 — A CONTROLLED REFUSAL IS NOT A FAILED START, AND MUST NOT RESET THE OWNER.
                 *
                 * Everything below treats a rejection as an engine-acquisition failure: failure
                 * telemetry, an error status, and `reset('start_failed')`, which hard-resets and
                 * DETACHES the current service. When the controller's owner fence refuses a Start
                 * because a stop is still finalizing, that service belongs to the finalizing take — so
                 * the fence added to preserve its transcript would have destroyed it here instead, by a
                 * longer route.
                 *
                 * Return without publishing anything. The refusal already rejected the caller's promise
                 * and its carried settlement, so nothing is silently reported as success; the owning
                 * stop keeps its service, its latch and its frozen transcript, and the record control
                 * stays disabled until that stop releases them.
                 */
                /**
                 * `instanceof` OR the name, deliberately both.
                 *
                 * `instanceof` is the strong check and is what casualty R6 pins at the controller. But
                 * it compares constructor identity, so it fails whenever the controller module is
                 * evaluated twice — a duplicated bundle, or a test that mocks the module — and failing
                 * it here falls through to `reset('start_failed')`, which detaches the finalizing
                 * take's service. A guard whose failure mode is the destructive path must not depend on
                 * module identity alone.
                 */
                if (err instanceof StartRefusedFinalizationError
                    || err?.name === 'StartRefusedFinalizationError') {
                    isProcessingRef.current = false;
                    return;
                }
                // #1258 C10 — the user chose `Try again`, which cancels this start with a confirmed release before ONE
                // new start. Its retired intent is that deliberate cancel, not an engine failure: no failure telemetry,
                // no error status, no reset (the cancel already tore the engine down and proved it off).
                // #1593: likewise a retirement this mount no longer owns (the page was left, or a newer attempt is current).
                if (typeof err?.message === 'string' && err.message.startsWith('RECORDING_INTENT_RETIRED:')
                    && (isRetryCancelled(startAttempt.id) || startCancelled() || currentStartAttempt()?.id !== startAttempt.id)) {
                    isProcessingRef.current = false;
                    return;
                }
                const requestedMode = useSessionStore.getState().sttMode ?? defaultMode;
                const latestMode = requestedMode;
                const message = getStartFailureMessage(err, latestMode);
                // #P1-observability: compute the sanitized engine-start leaf ONCE so both the Sentry
                // scope AND the PostHog recording_start_failed event carry the root-cause name. This
                // co-locates failure count + cause in analytics (Decision 1C) instead of leaving the
                // leaf only in Sentry. Name only — a DOMException type (e.g. NotReadableError); the
                // sanitizer never lets message/stack/url ride along.
                const startLeaf = sanitizeStartError((err as { cause?: unknown })?.cause);
                logger.error({ error: err, stack: err?.stack, mode: latestMode }, '[useSessionLifecycle] Failed to start recording');
                Sentry.withScope((scope) => {
                    applyRecordingFailureContext(scope, failureContext);
                    // #P1-observability: surface the engine-start LEAF (mic / AudioWorklet / engine-init),
                    // not just the generic TRANSCRIPTION_START_DID_NOT_RECORD wrapper. The controller
                    // attaches the raw leaf as err.cause (Sentry links it in the exception chain); we ALSO
                    // add a sanitized, PII-scrubbed context/tag so it is filterable without info-level traces.
                    const wrapperMessage = err?.message ?? '';
                    const serviceState = wrapperMessage.startsWith('TRANSCRIPTION_START_DID_NOT_RECORD:')
                        ? wrapperMessage.slice('TRANSCRIPTION_START_DID_NOT_RECORD:'.length) || null
                        : null;
                    scope.setTag('surface', 'recording_start');
                    scope.setTag('failure_phase', 'recording_start');
                    scope.setTag('stt_mode', latestMode);
                    if (startLeaf) scope.setTag('start_leaf_name', startLeaf.name);
                    if (startLeaf) {
                        scope.setContext('start_leaf', {
                            name: startLeaf.name,
                            message: startLeaf.message,
                            frames: startLeaf.frames,
                        });
                    }
                    scope.setContext('recording_start', {
                        requestedMode,
                        latestMode,
                        canUseCloudStt,
                        canUsePrivateStt,
                        runtimeState,
                        service_state: serviceState,
                        userTier: effectiveSubscriptionStatus,
                    });
                    Sentry.captureException(err);
                });
                reportIntent('failed');
                rememberFeedbackStartFailure(user?.id, failureContext, failureLoginEpoch);
                analyticsBuffer.push('recording_start_failed', {
                    mode: latestMode,
                    requested_mode: requestedMode,
                    runtime_state: runtimeState,
                    user_tier: effectiveSubscriptionStatus,
                    error_name: err?.name || 'Error',
                    error_message: err?.message || 'Unknown',
                    // #P1-observability (Decision 1C): root-cause leaf name co-located with the failure
                    // event so recording_start_failed is self-diagnosing without Sentry. Name only.
                    start_leaf_name: startLeaf?.name ?? null,
                    ...getSessionCoachingExperimentProperties(),
                });
                try {
                    await speechRuntimeController.reset('start_failed');
                } catch (resetError) {
                    logger.warn({ err: resetError }, '[useSessionLifecycle] Failed to reset after start error');
                }
                setSTTStatus({ type: 'error', message: `⚠️ ${message}` });
            } finally {
                isProcessingRef.current = false;
                // #1258 C10 — a start that did not reach RECORDING (refused, failed, cancelled) is no longer waiting. Only
                // while it is still the CURRENT attempt: an older invocation never clears a successor's wait.
                if (currentStartAttempt()?.id === startAttempt.id && useSessionStore.getState().runtimeState !== 'RECORDING') {
                    useSessionStore.getState().setStartupWaitStartedAt(null);
                }
                settleStartAttempt(); // also ends THIS attempt's own `Try again` cancellation mark, if any
            }
        }
    }, [
        // The active account, because the retention read compares against it. Omitting it would let this
        // callback close over a STALE id after an account switch and match the previous user's cached
        // history — reintroducing the cross-account bleed this scoping exists to prevent, by a closure
        // instead of a key.
        user?.id,
        beginLocalTranscriptReview,
        clearLocalTranscriptReview,
        isListening,
        elapsedTime,
        setCaptureLimitReached,
        setMicrophoneLost,
        setCompletedSessionDuration,
        updateStreak,
        queryClient,
        isProUser,
        canUsePrivateStt,
        canUseCloudStt,
        usageLimit,
        defaultMode,
        effectiveMode,
        isLockHeldByOther,
        setSTTStatus,
        userFillerWords,
        runtimeState,
        effectiveSubscriptionStatus,
        privateModelStatus,
    ]);

    // ✅ Keep the stable ref up to date with the latest callback
    handleStartStopRef.current = handleStartStop;

    // The refusal above is true only until the choices load. Once they have, take down our own message and no other.
    const privacyAnswered = usePracticePrivacyStore((state) => state.status === 'chosen' || state.status === 'unknown');
    useEffect(() => {
        if (!privacyAnswered) return;
        if (useSessionStore.getState().sttStatus?.message !== PRIVACY_UNAVAILABLE_COPY.startRefused) return;
        setSTTStatus({ type: 'idle', message: 'Ready to record' });
    }, [privacyAnswered, setSTTStatus]);
    const settleReviewLatency = useCallback((outcome: SessionReviewOutcome) => {
        reviewLatencyRef.current?.settle(outcome);
        reviewLatencyRef.current = null;
    }, []);

    // ✅ isMounted logic
    useEffect(() => {
        isMounted.current = true;
        return () => {
            isMounted.current = false;
        };
    }, []);

    // Timer logic: Heartbeat for the store's tick
    useEffect(() => {
        if (isListening) {
            const interval = setInterval(() => {
                tick();
                // #891 Phase 5.6 (SHADOW, PASSIVE): after the real tick, publish the authoritative session
                // clock so the shadow pace/clarity/score derivers share the legacy elapsedTime basis. Gated
                // OFF in production (zero cost) and error-swallowed; runs on this heartbeat, never on the
                // transcription/audio path.
                if (isShadowMetricsEngineEnabled()) {
                    const st = useSessionStore.getState();
                    const mode = toTelemetryMode(st.activeEngine ?? st.sttMode);
                    if (mode) publishTelemetry({ type: 'session.tick', mode, t: performance.now(), elapsedSeconds: st.elapsedTime });
                }
            }, 1000);
            return () => clearInterval(interval);
        }
        // #1258 C10: the clock is re-based at the live moment (setCaptureLive), so the heartbeat restarts with it — its
        // ticks stay aligned to whole seconds of LIVE capture instead of lagging one second behind for the whole take.
    }, [isListening, tick, sessionStartTime]);

    useEffect(() => {
        if (typeof document === 'undefined') return;

        const root = document.documentElement;
        const syncModelStatus = () => {
            setPrivateModelStatus(root.getAttribute('data-model-status') || 'idle');
            setPrivateAvailabilityAnswer(lastPageModelAvailabilityAnswer());
        };
        syncModelStatus();

        const observer = new MutationObserver(syncModelStatus);
        observer.observe(root, { attributes: true, attributeFilter: ['data-model-status'] });
        return () => observer.disconnect();
    }, []);


    // #1089 CAPTURE BACKSTOP (data integrity). MAX_UTTERANCE_SECONDS is a hard memory ceiling that sits
    // STRICTLY ABOVE the recording cap, so a normal take never reaches it. If it IS reached — clock drift,
    // pause/resume, or a cap regression — the engine has already stopped accepting audio. Previously it
    // did so silently and the UI kept showing "Recording" while everything spoken past the guard was
    // discarded. Now we stop immediately, which finalizes and saves every sample captured BEFORE the
    // guard, and we tell the user plainly rather than pretending the recording continued.
    useEffect(() => {
        if (!captureLimitReached) return;
        // handleStartStop is a TOGGLE. A backstop event that arrives when nothing is recording — a late
        // frame during teardown, or any future producer — would fall into its START branch and create
        // exactly the stray recording this issue exists to eliminate. A system-generated stop must only
        // ever stop: if there is no live recording the event is stale, so clear it and do nothing.
        const live = useSessionStore.getState();
        const isRecordingNow = live.isListening || live.runtimeState === 'RECORDING';
        if (!isRecordingNow) {
            logger.warn(captureLimitReached, '[useSessionLifecycle] Stale capture-backstop event while not recording — cleared, no toggle');
            setCaptureLimitReached(null);
            return;
        }
        if (hasAutoStoppedRef.current) return;
        hasAutoStoppedRef.current = true;
        logger.warn(captureLimitReached, '[useSessionLifecycle] ⚠️ AUTO-STOPPING: capture backstop reached');
        void handleStartStopRef.current?.({
            stopReason: 'We reached the maximum recording length and stopped. Everything recorded up to that point was saved.',
        });
    }, [captureLimitReached, setCaptureLimitReached]);

    // The microphone disconnected mid-take: stop now and save what was said, instead of recording silence. Like the backstop above it may
    // only ever stop, so the live state decides, not this render's. While the take is starting or stopping it waits: recording beginning
    // stops it, and the Start or Stop clears it. With no take left it is stale.
    useEffect(() => {
        if (!microphoneLost) return;
        const live = useSessionStore.getState();
        if (!live.isListening && live.runtimeState !== 'RECORDING') {
            const settling = isProcessingRef.current || ['INITIATING', 'ENGINE_INITIALIZING', 'STOPPING'].includes(live.runtimeState);
            if (!settling) setMicrophoneLost(false);
            return;
        }
        if (hasAutoStoppedRef.current) return;
        hasAutoStoppedRef.current = true;
        logger.warn('[useSessionLifecycle] AUTO-STOPPING: the microphone disconnected');
        void handleStartStopRef.current?.({
            stopReason: 'Your microphone disconnected, so we stopped. Everything you said before that was saved.',
        });
    }, [microphoneLost, isListening, runtimeState, setMicrophoneLost]);

    // #891 beta recording length: a single Private take may run the full cap
    // (MAX_PRIVATE_RECORDING_SECONDS, now 600s = 10 min). This fires on WALL-CLOCK elapsedTime, so it
    // cannot early-fire from any duration over-count. It is a per-recording technical safety bound,
    // not an accumulated entitlement quota, and a new recording may start after finalization.
    // Warns 20s before the cap. The Stop→final decode wait is shown honestly via the Finalizing… state.
    useEffect(() => {
        if (effectiveMode !== 'private' || !isListening) return;
        const capRemaining = PRIV_STT.MAX_PRIVATE_RECORDING_SECONDS - elapsedTime;

        if (capRemaining <= 0) {
            if (hasAutoStoppedRef.current) return;
            hasAutoStoppedRef.current = true;
            logger.warn({ elapsedTime }, '[useSessionLifecycle] ⚠️ AUTO-STOPPING: Private per-recording cap reached');
            void handleStartStopRef.current?.({
                stopReason: 'Private recordings are capped at 10 minutes during beta. We stopped and saved your session.',
            });
        } else if (capRemaining <= PRIV_STT.PRIVATE_RECORDING_CAP_WARNING_SECONDS) {
            const warningMsg = `${Math.ceil(capRemaining)}s left — Private recordings are capped at 10 minutes during beta. We’ll stop and save automatically.`;
            if (sttStatus.message !== warningMsg) {
                setSTTStatus({ type: 'info', message: warningMsg });
            }
        }
    }, [effectiveMode, isListening, elapsedTime, sttStatus.message, setSTTStatus]);

    // VAD Auto-Pause Logic: 5 minutes of silence detected via transcript inactivity
    const lastTranscriptRef = useRef(transcript.transcript);
    const lastActivityTimeRef = useRef(Date.now());

    useEffect(() => {
        if (!isListening) {
            lastActivityTimeRef.current = Date.now();
            return;
        }

        lastActivityTimeRef.current = Date.now();

        if (transcript.transcript !== lastTranscriptRef.current) {
            lastTranscriptRef.current = transcript.transcript;
            lastActivityTimeRef.current = Date.now();
        }

        const inactivityLimit = 300 * 1000; // 5 minutes
        const checkInactivity = setInterval(() => {
            const now = Date.now();
            if (now - lastActivityTimeRef.current > inactivityLimit) {
                if (hasVADStoppedRef.current) return;
                hasVADStoppedRef.current = true;

                logger.warn({
                    now,
                    lastActivity: lastActivityTimeRef.current,
                    diff: now - lastActivityTimeRef.current
                }, '[useSessionLifecycle] 🔇 VAD AUTO-STOP: 5 minutes of silence detected');

                void handleStartStopRef.current?.({
                    stopReason: '🔇 Auto-paused due to 5 minutes of inactivity.'
                });
            }
        }, 1000);

        return () => clearInterval(checkInactivity);
    }, [isListening, transcript.transcript]);

    // Mode sync: follow the profile-derived default until the user explicitly
    // chooses a mode. This prevents a pre-profile native default from latching
    // for entitled users after profile hydration.
    useEffect(() => {
        if (!profileReadyForStt) return;

        if (
            isVerified &&
            !isListening &&
            (
                !sttMode || shouldPromoteNativeDefaultToPrivate
            )
        ) {
            modeSourceRef.current = 'default';
            setSTTMode(defaultMode);
        }
    }, [profileReadyForStt, isVerified, isListening, sttMode, defaultMode, shouldPromoteNativeDefaultToPrivate, setSTTMode]);

    useEffect(() => {
        if (isListening && activeEngine && activeEngine !== 'none' && activeEngine !== effectiveMode) {
            setSTTMode(activeEngine as TranscriptionMode);
        }
    }, [isListening, activeEngine, effectiveMode, setSTTMode]);

    const warmUpTriggered = useRef<string | null>(null);

    // Engine Warm-up: Pre-initialize engines when mode is selected
    useEffect(() => {
        pushE2EEvent('SESSION_LIFECYCLE_RENDER', { sttMode: effectiveMode, isListening });

        if (!profileReadyForStt) return;
        if (shouldPromoteNativeDefaultToPrivate) return;

        if (sttMode && !isListening && warmUpTriggered.current !== sttMode) {
            warmUpTriggered.current = sttMode;
            pushE2EEvent('SESSION_LIFECYCLE_WARMUP', { mode: sttMode });
            logger.info(`[useSessionLifecycle] Mode set to ${sttMode} - triggering warm-up`);
            // J5.b: this pulse IS the availability check. Once it has finished, an availability still unanswered is
            // presented as the conditional cold control instead of waiting on an answer that will not come.
            void Promise.resolve(speechRuntimeController.warmUp(sttMode))
                .catch(() => undefined)
                .finally(() => setPrivateAvailabilityCheckSettled(true));
        }
    }, [effectiveMode, sttMode, isListening, profileReadyForStt, shouldPromoteNativeDefaultToPrivate]);

    useEffect(() => {
        return () => {
            // Reset trigger on unmount so navigation back re-triggers warm-up
            warmUpTriggered.current = null;
        };
    }, []);

    // #1258: after a BACKGROUND idle reclamation the engine is torn down to a clean idle state and is NOT
    // auto-reloaded (the `warmUpTriggered` guard above stays set, so no reclaim→reload loop). When the user
    // RETURNS (page becomes visible) and the engine was reclaimed to idle, perform exactly ONE explicit reload
    // so the mic becomes usable again, with the normal truthful download/loading UI. A still-ready (foreground-
    // preserved) or actively-recording engine is left untouched.
    // Tracks the reclamation token we have already reloaded for. Initialized (lazily, on first visibility
    // handling) to the controller's current token so we only ever react to reclamations that happen AFTER mount.
    const handledReclamationGen = useRef<number | null>(null);
    useEffect(() => {
        if (handledReclamationGen.current === null) {
            handledReclamationGen.current = speechRuntimeController.getIdleReclamationGeneration();
        }
        const onVisibilityChange = () => {
            if (document.visibilityState !== 'visible') return;
            const gen = speechRuntimeController.getIdleReclamationGeneration();
            // A CHANGE in the controller-owned token is the only thing that authorizes a reload — this is what
            // distinguishes "the engine was actually reclaimed while I was away" from "I just switched tabs".
            const hasPendingReclamation = gen !== (handledReclamationGen.current ?? gen);
            if (!shouldReloadSttOnForegroundReturn({
                visibilityState: document.visibilityState,
                profileReadyForStt,
                effectiveMode,
                isListening,
                shouldPromoteNativeDefaultToPrivate,
                hasPendingReclamation,
            })) return;
            // Consume this reclamation BEFORE issuing the reload → exactly one reload per reclamation and no
            // automatic looping even if the reload fails (the token will not re-authorize until a NEW reclamation).
            handledReclamationGen.current = gen;
            warmUpTriggered.current = effectiveMode;
            logger.info('[useSessionLifecycle] Page returned to foreground after a real reclamation — one explicit reload');
            speechRuntimeController.warmUp(effectiveMode).catch((err) => {
                // A failed reload must NOT be swallowed. Drive the DOM-derived model status to `init-failed` so
                // the recording controls (MicCard / MobileActionBar) render an ENABLED "Retry Private setup"
                // action routed to the setup entry point — the consumed token guarantees we do not silently loop.
                logger.warn({ err }, '[useSessionLifecycle] foreground-return reload failed — surfacing Private setup retry');
                publishPageModelStatus('init-failed'); // J7.a: application state; the attribute is its projection
                setSTTStatus({ type: 'init-failed', message: 'Private transcription setup did not complete.', detail: 'Retry the local model setup. Your audio stays on your machine.' });
            });
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }, [profileReadyForStt, effectiveMode, isListening, shouldPromoteNativeDefaultToPrivate, setSTTStatus]);

    /*
     * #1476 — a take that reached RECORDING releases the account's lease when it ends by ANY path: Stop and its save,
     * a too-short discard, an engine or microphone failure, teardown. Releasing marks the take as ended normally, so its
     * save or Retry Save is still accepted after another device starts. STOPPING is still the take.
     */
    // Codex P1 on c4fd77b2 + PM RETURNs: a take's end — a normal stop, a stop whose engine failed to stop, or a failure —
    // is not proof its engine is off. Release only when the engine is PROVEN stopped (TranscriptionService's registry), after
    // the controller's bounded attempt to confirm it; otherwise keep the lease (other devices stay blocked; the unmount
    // retirement or the next take's own acquire resolve it) and say so. Bound to the lease the take held.
    const leaseRuntimeState = useSessionStore((state) => state.runtimeState);
    useEffect(() => {
        if (leaseRuntimeState === 'RECORDING') {
            takeReachedRecordingRef.current = true;
            markLeaseMayHaveRecorded(currentTakeLeaseId());
            return;
        }
        if (!takeReachedRecordingRef.current || leaseRuntimeState === 'STOPPING') return;
        takeReachedRecordingRef.current = false;
        void releaseTakeLeaseOnProof();
    }, [leaseRuntimeState]);

    // UI Cleanup on unmount
    // We ONLY detach listeners (subscriber_unmount) to handle React remounts.
    // Hard termination is handled at the Route level.
    useEffect(() => {
        return () => {
            logger.debug('[useSessionLifecycle] Component unmounting - Detaching listeners');
            startGenerationRef.current += 1; // cancel any Start still in its pre-engine checks
            // #1476 Codex P1s on dae853fb / 040da46a: the state-watching release effect is gone before an async stop
            // leaves STOPPING, so release explicitly — but only AFTER the engine has stopped. Releasing while the queued
            // stop is still running would let a second device start while this engine records or finalizes; until then
            // the heartbeat keeps the account's lease live. Releasing marks the take ended normally, so its save lands.
            // PM RETURN on 54576db9 + pre-push review: retire the engine explicitly (recording, preparing, or a stop that
            // rejected) and release the lease only when it is confirmed terminal.
            if (isListeningRef.current) logger.info('[useSessionLifecycle] Session active on unmount - stopping recording');
            void releaseTakeLeaseOnUnmount(isListeningRef.current);
            // Explicitly detach to prevent listener accumulation (Invariant #3)
            void speechRuntimeController.reset('subscriber_unmount');
        };
    }, []);

    return {
        isListening,
        isReady,
        metrics,
        sttStatus,
        modelLoadingProgress,
        // J5.b: what the Start control may claim (Private availability presented); the published value stays internal.
        privateModelStatus: presentedPrivateModelStatus,
        activeMode,
        mode: effectiveMode,
        setMode: (m: TranscriptionMode) => {
            const safeMode = m;
            // #1033 (A): route EVERY engine change through the controller's single authoritative decision.
            // While a recording is locked/unresolved the change is rejected BEFORE the store is touched, so the
            // UI store mode, the controller policy, and the service policy all stay on the active engine — the
            // producer can never be swapped or restored mid-recording. Capture the prior mode first so the
            // transcript-clear decision below is not confused by requestModeChange having set the new mode.
            const store = useSessionStore.getState();
            const prevMode = store.sttMode;
            const prevSaved = store.sessionSaved;
            const nextPolicy = buildPolicyForUser(canUsePrivateStt, safeMode);
            const result = speechRuntimeController.requestModeChange(safeMode, nextPolicy);
            if (!result.accepted) {
                setSTTStatus({ type: 'info', message: 'Finish or discard your current recording before switching the transcription engine.' });
                return;
            }
            modeSourceRef.current = 'user';
            // Opt 2 (#772-safe, PR 1a): a MANUAL mode switch starts a fresh context. setSTTMode (called inside
            // requestModeChange) intentionally preserves a just-saved transcript during internal normalization,
            // so on a user-initiated test-mode switch we clear the
            // prior visible transcript here so stale text does not carry into the new mode.
            if (prevSaved && prevMode !== safeMode) {
                const s = useSessionStore.getState();
                s.updateTranscript('', '');
                s.setChunks([]);
            }
            speechRuntimeController.syncForensicState();
        },
        recordingIntent: isRecordingIntent,
        elapsedTime,
        handleStartStop,
        startedATakeHere,
        showAnalyticsPrompt,
        setShowAnalyticsPrompt,
        settleReviewLatency,
        sessionFeedbackMessage: sttStatus.message,
        pauseMetrics,
        micLevel,
        hasSpeechActivity,
        transcriptContent: transcript.transcript,
        interimTranscript,
        fillerData,
        isProUser,
        canUsePrivateStt,
        canUseCloudStt,
        activeEngine,
        // #1089: runtimeState alone is NOT sufficient — it returns to READY while finalization is still
        // running, which is exactly the window that produced the stray recording. Ready means genuinely
        // ready, so finalization keeps the control non-interactive.
        isButtonDisabled: !['IDLE', 'READY', 'RECORDING', 'FAILED', 'FAILED_VISIBLE', 'TERMINATED'].includes(runtimeState)
            || isTranscriptFinalizing
            || isPrivateStartBlockedByModelState,
        usageLimit,
        history,
        profileLoading: false,
        profileError: null
    };
};
