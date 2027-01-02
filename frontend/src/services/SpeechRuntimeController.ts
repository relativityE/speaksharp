import { LEASE_NOT_HELD_MESSAGE, LEASE_UNCONFIRMED_MESSAGE } from './recordingLeasePolicy';
import { engineFailureCode, recordingFailureCode, withFailureCode } from './recordingFailureCode';
import { pausesAfterTidying, splitAtPauses, type PausedSegment } from './objective/meaning/spokenPauses';
import { clearLocalMeaning, judgedByMeaning, localMeaningGeneration, publishLocalMeaning, transcriptIdentity, witnessFinishedTake } from './objective/localMeaningEvaluation';
import { acceptPracticeCue } from './progress/practiceCue';
import { authEpoch, currentLogin, currentOwnerId, publishConfirmedSave, recordSavedSessionFor, subscribeToIdentityChange, type LoginIdentity } from './loginSessionLog';
import { confirmTakeLease, currentTakeLeaseId } from './recordingLease';
import { analyticsBuffer } from './AnalyticsBuffer';
import { captureRecordingSubject, sanitizeRecordingSubject, type RecordingSubject } from './telemetry/recordingSubject';
import { noteSavedTake } from './telemetry/savedTakeTarget';
import logger from '@/lib/logger';
import { syncSTTReady, syncSTTIdentity, syncForensicAnchors as syncRuntimeState, syncEngineReady, syncSessionPersisted, syncNegotiatorDecision, syncProfileReady } from '@/lib/forensicAnchors';
import {
    emitRecordingState, emitStageLatency, markRuntimeReady, clearRuntimeReady, msSinceIntent, msSinceReady,
} from '@/services/telemetry/journeyEvents';
import {
    mintRecordingIntent, claimRecordingIntent, retireRecordingIntent, isCurrentIntent,
    pendingRecordingIntent, type IntentSettlement,
} from '@/services/recordingIntent';
import {
    ensureRecordingAttempt, endRecordingAttempt,
} from '@/services/telemetry/journeyIdentity';
import { emitTranscriptAuthority } from '@/services/telemetry/transcriptAuthority';
import { emitFillerMeasurement } from '@/services/telemetry/fillerMeasurement';
import { noteEngineReady, noteEngineTeardown } from '@/services/telemetry/reinitObservation';
import { resetTranscriptStability } from '@/services/telemetry/transcriptStability';
import { markCompletionStage, resetCompletionChain } from '@/services/telemetry/completionStages';
import { emitFocusPointsDecided } from '@/services/telemetry/focusMeaningTelemetry';
import { emitFinalizeBreakdown, readFinalizeTakeSeq, readPrivateTimingSummary } from '@/services/telemetry/finalizeBreakdown';
import { resolvedEngine } from '@/services/telemetry/runtimeAttribution';
import { countWords } from '@/lib/contentDigest';
import type { SessionPersistStatus } from '@/lib/forensicAnchors';
import { safeLocalStorageGet, safeLocalStorageSet } from '@/lib/safeStorage';
import { toSanitizedCause } from '@/lib/sanitizeStartError';
import { MIC_ACCESS_MESSAGES, MIC_BLOCKED_MESSAGE, isMicAccessMessage, micAccessIssue } from '@/lib/micAccessErrors';
import TranscriptionService, { getTranscriptionService, hasEngineNotConfirmedStopped } from '@/services/transcription/TranscriptionService';
import type { TranscriptionPolicy } from '@/services/transcription/TranscriptionPolicy';
import { getV4FlagState } from '@/services/transcription/privateV4Flags';
import type { MetricsEngine } from '@/services/telemetry/MetricsEngine';
import { createShadowMetricsEngine, toTelemetryMode, isShadowMetricsEngineEnabled } from '@/services/telemetry/shadowMetricsEngine';
import { safeResetSessionTelemetry } from '@/services/telemetry/sessionTelemetryBus';
import { computeLegacyMetrics, compareSnapshotToLegacy, type ParityReport } from '@/services/telemetry/metricsParity';
import { measureFillerDivergence, cloneFillerCounts, buildSanitizedFillerArtifact, type FillerDivergenceReport, type SanitizedFillerArtifact } from '@/services/telemetry/fillerDivergence';
import {
    PRIVATE_TELEMETRY_EVENTS,
    emitPrivateTelemetry,
    resolvePrivateAssignment,
    setPrivateTelemetryContext,
    clearPrivateRecordingIdentity,
    buildPrivateEnvProps,
    buildEngineVersion,
    type EngineVariant,
} from '@/services/transcription/privateTelemetry';
import { ATTRIBUTION_STATUS, type AttributionStatus } from '@/constants/attributionStatus';
import { useReadinessStore } from '@/stores/useReadinessStore';
import { saveSession, completeSession, deleteUnsavedSession, heartbeatSession, checkpointSession, type CompleteSessionOptions, type SaveSessionResult } from '@/lib/storage';
import { buildTakeCheckpoint, getMeasuringTake, setMeasuringTake, TAKE_CHECKPOINT_INTERVAL_MS } from '@/utils/takeCheckpoint';
import { transcriptSaveAllowed } from '@/services/practicePrivacy';
import { flattenToFillerCounts, deriveNextActionSignal } from '@/utils/nextAction';
import { PRIV_STT } from './transcription/sttConstants';
import { useSessionStore, type FinalTakeMetrics, type SavedTakeSnapshot } from '@/stores/useSessionStore';
import { hasValidPauseEvidence, PAUSES_MEASURED, PAUSES_MEASURED_KEY } from '@/contracts/pauseEvidence';
import { isSpeechSpan, SPEECH_SPAN_KEY } from '@/contracts/pauseMethod';
import { paceSecondsFor } from '@/contracts/paceMethod';
import { countedFillerTotal } from '@/utils/fillerTiers';
import { fillerCountClaimable, fillerCountRan, fillerEvidenceKind } from '@/contracts/fillerEvidence';
import { readPersistedFillerCounts } from '@/contracts/fillerCounts';
import { FILLER_PASS_KEY, savedFromFinalDecode } from '@/contracts/fillerMethod';
import { getSupabaseClient } from '../lib/supabaseClient';
import type { UserProfile } from '@/types/user';
import type { TranscriptUpdate, HistorySegment, SttStatus } from '@/types/transcription';
import { clearUnsettledDiscardRecord, getUnsettledDiscardRecordForUser, saveUnsettledDiscardRecord } from './unsettledDiscardRecord';
import type { TranscriptionMode } from '@/services/transcription/TranscriptionPolicy';
import { isModeAllowed } from '@/services/transcription/TranscriptionPolicy';
import { emitEngineRequestCollapsedToPrivate, isRetiredEngineRequest } from '@/services/transcription/sttExclusivityTelemetry';
import { Session } from '@supabase/supabase-js';
import { NavigateFunction } from 'react-router-dom';
import { STT_CONFIG } from '@/config';
import { Result } from '@/services/transcription/modes/types';
import { ENV } from '@/config/TestFlags';
import { sessionManager } from '@/services/transcription/SessionManager';
import type { TranscriptionServiceOptions } from '@/services/transcription/TranscriptionService';
import { pushE2EEvent } from '@/lib/e2eProbe';
import { DistributedLock } from '@/lib/DistributedLock';
import { validateEngine, STTEngine } from '@/contracts/STTEngine';
import { FillerCounts, countFillerWords, ownWordCounts } from '@/utils/fillerWordUtils';
import { calculateCoreSessionMetrics, getFillerTotal, isUsableFillerCounts } from '@/utils/sessionAnalysis';
import { detectRepetitionRisk } from '@/utils/repetitionRisk';
import { updateSession } from '@/lib/storage';
import { reconcileFinalizedFillers } from '@/utils/finalizedSessionAnalysis';
import { shouldPublishFinalized } from '@/services/transcription/finalizeGate';
// #1033 (2): the controller deliberately imports ONLY the owner-scoped reader — the unscoped
// getSessionRecoveryDraft() must never be reachable from a recovery path.
import { clearSessionRecoveryDraft, getRecoverableDraftForUser, saveSessionRecoveryDraft } from '@/services/sessionRecoveryDraft';
import {
    wireProgressEvaluationOnSave, progressOutcomeAllowsNextRecording,
    type ProgressEvaluationOutcome,
} from '@/services/progress/recordProgress';
import { evaluateStartGate, startGateMessage } from '@/services/progress/progressStartGate';
import { installSttEvidenceCollector } from '@/services/transcription/sttEvidenceCollector';
import { installSttIdentityAccessor } from '@/services/transcription/sttIdentity';
import { evaluateRuntimeCandidateTakeGate } from '@/services/transcription/runtimeCandidateTakeGate';
import { accessRefusalCopy, accessRefusalFor, noteAccessRefused, noteTrialEndedSaveRefused, refusedTakeStatus, usageRefusalReason } from '@/services/accessRefusal';
import { FOCUS_START_COPY, focusStartBlock } from '@/services/objective/meaning/meaningReadiness';
import { CaptureWithheldError } from '@/services/transcription/captureWithheld';
import { focusChoiceChanged } from '@/services/practiceProductSelection';

/** Why a Focus Points start was dropped, for the log only: the person chose something else, so nothing is shown. */
const FOCUS_CHOICE_CHANGED = 'FOCUS_CHOICE_CHANGED';

declare global {
    interface Window {
        __E2E_UNHANDLED_REJECTIONS__?: unknown[];
        __TRANSCRIPTION_SERVICE__?: SpeechRuntimeController;
        __SpeechRuntimeController__?: typeof SpeechRuntimeController;
        __SPEECH_RUNTIME_DEBUG__?: () => Record<string, unknown>;
        STTEngine?: typeof STTEngine;
        Result?: typeof Result;
        __PRIVATE_TRANSCRIPT_TRACE__?: boolean;
        __NATIVE_BROWSER_TRACE__?: Array<Record<string, unknown>>;
        __SS_TRANSCRIPT_TRACE__?: Array<Record<string, unknown>>;
        __SS_TRANSCRIPT_TRACE_SEQ__?: number;
        __PRIVATE_OBJECTIVE_PUBLICATIONS_ENABLED__?: boolean;
        __PRIVATE_OBJECTIVE_PUBLICATIONS__?: { read: () => Promise<Array<Record<string, unknown>>> };
    }
}

const isPrivateTranscriptTraceEnabled = () =>
    typeof window !== 'undefined' && Boolean(window.__PRIVATE_TRANSCRIPT_TRACE__);

const pushNativeRuntimeTrace = (event: string, payload: Record<string, unknown> = {}) => {
    if (typeof window === 'undefined' || !window.__NATIVE_BROWSER_TRACE__) return;
    window.__NATIVE_BROWSER_TRACE__.push({
        t: Number(performance.now().toFixed(1)),
        event,
        ...payload,
    });
};

// #1306 P1: transcript-text keys that must NEVER appear in a PRODUCTION diagnostic trace (lengths only there).
const TRANSCRIPT_TRACE_TEXT_KEYS = ['preview', 'text', 'transcript', 'partial', 'final', 'finalTranscript', 'currentTranscript', 'newFullText', 'frozenAtStop'];
const pushTranscriptLifecycleTrace = (stage: string, payload: Record<string, unknown> = {}) => {
    if (typeof window === 'undefined') return;
    window.__SS_TRANSCRIPT_TRACE__ = window.__SS_TRANSCRIPT_TRACE__ ?? [];
    window.__SS_TRANSCRIPT_TRACE_SEQ__ = (window.__SS_TRANSCRIPT_TRACE_SEQ__ ?? 0) + 1;
    // #1306 P1: diagnostics retain only codes/numbers/lengths/timestamps — NEVER transcript text, in any build
    // (test/E2E/real-device artifacts are inside the privacy boundary too). Strip any text keys a caller passed.
    const safePayload: Record<string, unknown> = { ...payload };
    for (const k of TRANSCRIPT_TRACE_TEXT_KEYS) if (k in safePayload) delete safePayload[k];
    window.__SS_TRANSCRIPT_TRACE__.push({
        sequence: window.__SS_TRANSCRIPT_TRACE_SEQ__,
        t: Number(performance.now().toFixed(1)),
        stage,
        timestamp: Date.now(),
        ...safePayload,
    });
    if (window.__SS_TRANSCRIPT_TRACE__.length > 1000) {
        window.__SS_TRANSCRIPT_TRACE__.shift();
    }
};

type ObjectivePublicationStatus = 'covered' | 'partial' | 'missing';
type ObjectivePublicationWitness = {
    schema: 'speaksharp.objective-publication.v1';
    sequence: number;
    createdAtMs: number;
    sessionSha256: string;
    statusChainSha256: string;
    pointCount: number;
    coveredCount: number;
    partialCount: number;
    missingCount: number;
};
const objectivePublicationWitnesses: ObjectivePublicationWitness[] = [];
type PendingObjectivePublicationWitness = { sequence: number; active: boolean; job: Promise<void> };
const pendingObjectivePublicationWitnesses = new Map<number, PendingObjectivePublicationWitness>();
const OBJECTIVE_PUBLICATION_PENDING_LIMIT = 2;
const OBJECTIVE_PUBLICATION_READ_DEADLINE_MS = 100;
let objectivePublicationSequence = 0;
const objectiveWitnessSha256 = async (value: string): Promise<string> => {
    const bytes = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};
const recordObjectivePublicationWitness = (
    sessionId: string,
    coverage: Array<{ status: ObjectivePublicationStatus }>,
): void => {
    if (typeof window === 'undefined' || window.__PRIVATE_OBJECTIVE_PUBLICATIONS_ENABLED__ !== true) return;
    const statuses = coverage.map((row) => row.status);
    if (!sessionId || !statuses.length || statuses.some((status) => !['covered', 'partial', 'missing'].includes(status))) return;
    window.__PRIVATE_OBJECTIVE_PUBLICATIONS__ = {
        read: async () => {
            await Promise.race([
                Promise.all([...pendingObjectivePublicationWitnesses.values()].map((entry) => entry.job)),
                new Promise<void>((resolve) => setTimeout(resolve, OBJECTIVE_PUBLICATION_READ_DEADLINE_MS)),
            ]);
            return objectivePublicationWitnesses
                .slice()
                .sort((a, b) => a.sequence - b.sequence)
                .map((row) => ({ ...row }));
        },
    };
    // Promise metadata is not cancellation. Count every unresolved digest until it actually settles;
    // when the bound is full, invalidate the oldest result but start NO additional hash work.
    if (pendingObjectivePublicationWitnesses.size >= OBJECTIVE_PUBLICATION_PENDING_LIMIT) {
        const oldestActive = [...pendingObjectivePublicationWitnesses.values()]
            .filter((entry) => entry.active)
            .sort((a, b) => a.sequence - b.sequence)[0];
        if (oldestActive) oldestActive.active = false;
        pushNativeRuntimeTrace('controller_objective_publication_witness_unavailable', { reason: 'hash_capacity' });
        return;
    }
    // Publication identity is assigned synchronously at the owned store write. Hash completion may
    // arrive out of order; it must never redefine publication order or the observed publication time.
    const sequence = ++objectivePublicationSequence;
    const createdAtMs = performance.now();
    const entry: PendingObjectivePublicationWitness = { sequence, active: true, job: Promise.resolve() };
    const job = Promise.all([
        objectiveWitnessSha256(sessionId),
        objectiveWitnessSha256(JSON.stringify(['speaksharp.objective-publication.statuses.v1', statuses])),
    ]).then(([sessionSha256, statusChainSha256]) => {
        if (!entry.active) return;
        const witness: ObjectivePublicationWitness = {
            schema: 'speaksharp.objective-publication.v1',
            sequence,
            createdAtMs,
            sessionSha256,
            statusChainSha256,
            pointCount: statuses.length,
            coveredCount: statuses.filter((status) => status === 'covered').length,
            partialCount: statuses.filter((status) => status === 'partial').length,
            missingCount: statuses.filter((status) => status === 'missing').length,
        };
        objectivePublicationWitnesses.push(witness);
        objectivePublicationWitnesses.sort((a, b) => a.sequence - b.sequence);
        while (objectivePublicationWitnesses.length > 2) objectivePublicationWitnesses.shift();
    }).catch(() => {
        pushNativeRuntimeTrace('controller_objective_publication_witness_unavailable');
    }).finally(() => {
        if (pendingObjectivePublicationWitnesses.get(sequence) === entry) {
            pendingObjectivePublicationWitnesses.delete(sequence);
        }
    });
    entry.job = job;
    pendingObjectivePublicationWitnesses.set(sequence, entry);
};

const getVisibleTranscriptText = (transcript: { transcript: string; partial: string }): string =>
    [transcript.transcript.trim(), transcript.partial.trim()]
        .filter(Boolean)
        .join(' ')
        .trim();

const hasMeaningfulTranscriptText = (text: string): boolean => {
    const normalized = text
        .toLowerCase()
        .replace(/[^a-z0-9'\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized) return false;
    if (NATIVE_NOISE_TRANSCRIPTS.has(normalized)) return false;
    return normalized.split(' ').filter(Boolean).length >= 2;
};

type ObjectiveBriefSnapshot = {
    projectId: string;
    briefId: string;
    points?: string[];
    topic?: string;
    paceGuideSecPerPoint?: number | null;
};

type RecordingProgressMode =
    | { mode: 'open_mic' }
    | { mode: 'focus_points'; brief: ObjectiveBriefSnapshot }
    | { mode: 'unknown' };

/**
 * #1258 — the durable session product marker written at creation. It comes ONLY from the mode locked at the recording
 * boundary (never re-read from a live store): `unknown` sends nothing, so the row is created with NULL rather than a
 * guess. A server without the marker migration ignores the key.
 */
const productMarkerFor = (m: { mode: 'open_mic' | 'focus_points' | 'unknown' }): { product?: 'open_mic' | 'focus_points' } =>
    m.mode === 'unknown' ? {} : { product: m.mode };

type ProgressCompletionContext =
    | { mode: 'open_mic' }
    | {
        mode: 'focus_points';
        brief: ObjectiveBriefSnapshot;
        segments: PausedSegment[];
        durationSeconds: number;
    }
    | { mode: 'unknown' };

type RichMetricsPayload = Parameters<typeof updateSession>[1];
/** The take identity a finalization latch is armed with; the only fields `releaseFinalizingIfOwner` compares. */
type LatchOwner = Pick<StopAuthority, 'lifecycleVersion' | 'serviceGeneration' | 'service'>;
/** What an engine retirement captured at detach: lifecycle version, service generation and accepted-Start count. */
type RetirementOwnership = { version: number; generation: number; starts: number };
/** Names the already-retired attempt to a retirement's TERMINATED, so it retires no successor's pending intent. */
const RETIRED_ATTEMPT_INTENT = 'retired-engine-attempt';
type ProgressMetricsState = {
    /** Exact immutable payload calculated for this recording, or null when recovery cannot prove it. */
    payload: RichMetricsPayload | null;
    /** Actual result of the rich-metrics write. Never inferred from transcript completion or attribution. */
    persisted: boolean;
};

const normalizeTranscriptPrefix = (text: string): string =>
    text
        .toLowerCase()
        .replace(/[^\w\s']/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const hasProviderFullTranscriptPrefix = (currentTranscript: string, finalTranscript: string): boolean => {
    const normalizedCurrent = normalizeTranscriptPrefix(currentTranscript);
    const normalizedFinal = normalizeTranscriptPrefix(finalTranscript);
    return Boolean(normalizedCurrent && normalizedFinal.startsWith(normalizedCurrent));
};

const TERMINAL_PUNCTUATION_RE = /[.!?]["')\]]?$/;

const sentenceCaseStart = (text: string): string => {
    const firstLetterIndex = text.search(/[A-Za-z]/);
    if (firstLetterIndex === -1) return text;
    return `${text.slice(0, firstLetterIndex)}${text.charAt(firstLetterIndex).toUpperCase()}${text.slice(firstLetterIndex + 1)}`;
};

const normalizeStandaloneFirstPerson = (text: string): string =>
    text.replace(/\bi\b/g, 'I');

const addConservativeCommas = (text: string): string =>
    text
        .replace(/^(Today|First|Next|Finally|However|Meanwhile|Overall|Eventually)\s+/i, '$1, ')
        .replace(/^(For example|For instance|In short|Most importantly|By the way)\s+/i, '$1, ');

const ensureTerminalPunctuation = (text: string): string => {
    const trimmed = text.trim();
    if (!trimmed) return trimmed;
    const sentenceCased = addConservativeCommas(normalizeStandaloneFirstPerson(sentenceCaseStart(trimmed)));
    if (TERMINAL_PUNCTUATION_RE.test(sentenceCased)) return sentenceCased;
    if (/[,:;]$/.test(sentenceCased)) return `${sentenceCased.slice(0, -1)}.`;
    return `${sentenceCased}.`;
};

const appendFinalTranscriptText = (currentTranscript: string, finalTranscript: string): string => {
    const finalWithPunctuation = ensureTerminalPunctuation(finalTranscript);
    if (!currentTranscript.trim()) return finalWithPunctuation;
    return `${ensureTerminalPunctuation(currentTranscript)} ${finalWithPunctuation}`;
};

const createControllerOwnedServiceCallbacks = (
    callbacks: Partial<TranscriptionServiceOptions>,
    handlers: Required<Pick<
        TranscriptionServiceOptions,
        | 'onTranscriptUpdate'
        | 'onModelLoadProgress'
        | 'onReady'
        | 'onAudioData'
        | 'onModeChange'
        | 'onStatusChange'
        | 'onError'
    >> & Pick<TranscriptionServiceOptions, 'onHistoryUpdate' | 'onCaptureLimitReached' | 'onMicrophoneLost'>
): Partial<TranscriptionServiceOptions> => ({
    ...callbacks,
    onTranscriptUpdate: handlers.onTranscriptUpdate,
    onHistoryUpdate: handlers.onHistoryUpdate,
    onError: handlers.onError,
    onStatusChange: handlers.onStatusChange,
    onCaptureLimitReached: handlers.onCaptureLimitReached,
    onMicrophoneLost: handlers.onMicrophoneLost,
    onModelLoadProgress: handlers.onModelLoadProgress,
    onReady: handlers.onReady,
    onAudioData: handlers.onAudioData,
    onModeChange: handlers.onModeChange,
});

const NATIVE_NOISE_TRANSCRIPTS = new Set([
    'stop',
    'start',
    'test',
    'testing',
    'hello',
    'the',
    'on the',
]);

/** Distinguishes "the soft path handled it" from "there was no service to destroy". */
const SOFT_RESET = Symbol('soft-reset');

/**
 * The model each arm loads when metadata has not surfaced one yet.
 *
 * `private_moonshine` is deliberately ABSENT rather than mapped to a plausible id: its model is chosen
 * by the registry per candidate, so any constant here would be a guess, and a guessed model id is
 * indistinguishable from a measured one once it is on a saved row.
 */
const DEFAULT_MODEL_FOR_ARM: Partial<Record<EngineVariant, () => string>> = {
    private_v4: () => 'base_q4',
    // `private_v2` is deliberately ABSENT (turn-key, PO + coordinator 2026-12-01): the v2 arm runs whichever candidate
    // the one config line selects, and a safety kill can change it, so before the engine reports its loaded model the
    // honest value is unknown — never the configured model presented as the one that ran.
};

/**
 * Save metadata when the service has no take-bound runtime metadata (turn-key, PO + coordinator 2026-12-01).
 * The selection is an INTENTION, so it is never stored as the observed model: model and engine are omitted, the save RPC
 * stores NULL (`p_model_name TEXT DEFAULT NULL`), and attribution resolves to `unverified`. No schema change.
 */
export function unknownEngineSaveMetadata(): { engineVersion?: string; modelName?: string; deviceType: string } {
    return { deviceType: 'browser' };
}

export type RuntimeState =
    | 'IDLE'
    | 'INITIATING'
    | 'ENGINE_INITIALIZING'
    | 'DOWNLOAD_REQUIRED'
    | 'READY'
    | 'RECORDING'
    | 'STOPPING'
    | 'FAILED'
    | 'FAILED_VISIBLE'
    | 'TERMINATED';

/**
 * G5 (#1861) — options for `stopRecording()`.
 *
 * `belowMinimumDuration`: the caller measured the take on the live clock the user sees, found it under the
 * minimum and told the user it is too short. The controller then resolves the take by discard (its row,
 * created at Start or late at Stop like any take, is marked failed, which also settles the lease's save
 * obligation) instead of completing it. The page owns the user-facing message. Callers that stop for an
 * external reason (tier limit, maximum length, inactivity, page leave) do not set it.
 */
export interface StopRecordingOptions {
    belowMinimumDuration?: boolean;
    /** A one-shot handoff to the mounted caller, never stored in the controller or session store. */
    onLocalTranscriptReview?: (review: LocalTranscriptReview) => void;
    /**
     * #8: called at the save acknowledgment with the exact take THIS stop saved: its id, owner and frozen numbers. Not called
     * when the save did not land, the stop no longer owns the page, or the recorder is no longer signed in. A caller that
     * reports on the take uses this, never the controller's active session id, which a newer take may already have replaced.
     */
    onTakeSaved?: (saved: SavedTakeSnapshot) => void;
    /** G5: called with the session id when THIS stop arms Try again for its unsettled discard. */
    onUnsettledDiscard?: (sessionId: string) => void;
    /**
     * G5 (#1880, queued Stop): called once this call's queued turn has run, with what happened to the take that was
     * recording when the call was made, whichever accepted Stop resolved it. An earlier queued Stop (a lease revoke, a
     * page leave) may have resolved it already; the page reports a discard only when the take was in fact discarded.
     */
    onTakeOutcome?: (outcome: StopTakeOutcome) => void;
}

export interface LocalTranscriptReview {
    recordingId: string;
    sessionId: string;
    ownerId: string;
    text: string;
}

/**
 * G5 (#1880): how the accepted Stop resolved a take. `unknown` means no accepted Stop recorded an outcome for that take
 * (nothing was recording, the stop was superseded, or it failed before deciding).
 */
export type StopTakeOutcome = 'discarded' | 'discard_unsettled' | 'completed' | 'unknown';

export interface LifecycleToken {
    version: number;
    cancelled: boolean;
}

type TranscriptLifecycleSource =
    | 'service_result'
    | 'committed_final'
    | 'visible_snapshot'
    | 'best_meaningful_partial'
    | 'store_visible_snapshot'
    | 'empty';

interface TranscriptLifecycleState {
    committedFinal: string;
    currentPartial: string;
    bestMeaningfulPartial: string;
    visibleTranscript: string;
    lastVisibleTranscriptAtStop: string | null;
    selectedTranscriptForSave: string | null;
    selectedTranscriptSource: TranscriptLifecycleSource | null;
}

/** #1431 P1 — see `captureStopAuthority`. Identities only; never transcript text. */
interface StopAuthority {
    tokenVersion: number;
    lifecycleVersion: number;
    serviceGeneration: number;
    service: TranscriptionService | null;
    sessionId: string | null;
    recordingId: string | null;
    intentToken: string | null;
}

const createEmptyTranscriptLifecycleState = (): TranscriptLifecycleState => ({
    committedFinal: '',
    currentPartial: '',
    bestMeaningfulPartial: '',
    visibleTranscript: '',
    lastVisibleTranscriptAtStop: null,
    selectedTranscriptForSave: null,
    selectedTranscriptSource: null,
});

/**
 * LIFECYCLE CONTRACT (v2 — Emission Control)
 * Any async work via enqueue() may be aborted if lifecycleVersion changes.
 * No side-effects are guaranteed after cancellation.
 * Tests must use whenStable() — never vi.waitFor() for side-effects.
 * @see LifecycleToken
 */
/**
 * #1089: post-Stop finalization exceeded PRIV_STT.FINALIZE_HARD_TIMEOUT_MS. Distinct from a decode
 * ERROR: the engine never answered at all, so the failure is a hang, and the user-facing recovery
 * copy differs. Routed through the normal stop-error path so it reuses the existing FAILED +
 * recovery-draft architecture rather than inventing a second one.
 */
/**
 * #1431 P1 — A CONTROLLED REFUSAL IS NOT AN ACQUISITION FAILURE.
 *
 * The owner fence rejects, because a Start that never began must not resolve as success. But
 * `useSessionLifecycle`'s start catch treats EVERY rejection as an engine-acquisition failure: it
 * emits failure telemetry, overwrites the status, and calls `reset('start_failed')` — which hard-
 * resets and DETACHES the service whose stop is still finalizing. The fence meant to preserve that
 * work would have destroyed it, by a longer route.
 *
 * A distinct type is what lets the hook tell the two apart. The refusal still reaches the caller —
 * the promise rejects and a resumed settlement is rejected — while the hook returns without touching
 * the owner.
 */
export class StartRefusedFinalizationError extends Error {
    constructor() {
        super('START_REFUSED_FINALIZATION_IN_PROGRESS');
        this.name = 'StartRefusedFinalizationError';
    }
}

export class FinalizationTimeoutError extends Error {
    readonly timeoutMs: number;
    constructor(timeoutMs: number) {
        super(`Finalization exceeded ${timeoutMs}ms`);
        this.name = 'FinalizationTimeoutError';
        this.timeoutMs = timeoutMs;
    }
}

// The save acknowledgement has its own budget after decode. 30s gives the single
// completion RPC time on a slow connection without leaving the page stuck indefinitely.
// This isn't a decode limit, database cancellation, or a measured user latency target.
const SAVE_CONFIRMATION_TIMEOUT_MS = 30_000;
const ATTRIBUTION_CONFIRMATION_TIMEOUT_MS = 8_000;
class SaveConfirmationUncertainError extends Error {
    constructor(timedOut = true) {
        super(timedOut ? 'SESSION_SAVE_CONFIRMATION_TIMEOUT' : 'SESSION_COMPLETION_FAILED');
        this.name = 'SaveConfirmationUncertainError';
    }
}

async function completeSessionWithinConfirmationBudget(
    sessionId: string,
    options: CompleteSessionOptions,
): Promise<Awaited<ReturnType<typeof completeSession>> | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), SAVE_CONFIRMATION_TIMEOUT_MS);
    });
    try {
        // A timeout says nothing about commit. The late promise has no controller continuation;
        // Retry Save replays the same session's idempotent completion, not a new recording.
        return await Promise.race([
            completeSession(sessionId, options).catch((): Awaited<ReturnType<typeof completeSession>> => ({ success: false })),
            deadline,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * #1161 runtime evidence posted to the trusted server producer (attest-session-engine). Advisory input only —
 * the server re-validates it and is the sole writer of the attribution authority. `provider` selects the class:
 * `transformers-js[-v4]` → Private, `web-speech` → Browser.
 */
export interface RuntimeEvidence {
    provider: string;
    engine: string;
    engine_version?: string;
    model_id?: string;
    resolved_device?: string;
    fallback_occurred: boolean;
    cloud_used: boolean;
}

export class SpeechRuntimeController {
    private static instance: SpeechRuntimeController | null = null;
    private readonly HEARTBEAT_THRESHOLD_MS =
        import.meta.env.VITE_E2E_MODE ? 60000 : 30000;
    private lifecycleVersion: number = 0;
    // Monotonic stop counter. The finalized-analysis signal (toast/cue/settled copy) is published only
    // at the TERMINAL of a stop (persist → reconcile → native formatter complete/failed → final display).
    // A newer stop bumps this so a stale async formatter result can never publish over a newer session.
    private finalizeSequence: number = 0;
    /**
     * #1431 — WHICH TAKE OWNS THE `isTranscriptFinalizing` LATCH.
     *
     * The latch is a single global boolean with no owner, and it is the authoritative start guard in
     * `useSessionLifecycle`: while it is true the record control is disabled. So "clear it" is not the
     * harmless withdrawal of one take's claim that it looks like — a superseded take A clearing it while
     * successor B is still saving would admit take C into a session B has not finished writing.
     *
     * Recording the lifecycle version that set the latch gives it the owner the boolean lacks. A stale
     * continuation may withdraw only its OWN claim; if the latch has since been re-armed by a newer
     * take, it belongs to that take and A must leave it alone.
     */
    private finalizingOwnerVersion: number | null = null;
    /**
     * #1431 P1 — WHO armed the finalizing latch, in full.
     *
     * The lifecycle version alone does not identify a take: a service can be replaced WITHIN the same
     * lifecycle, and a stale take then matched the successor's latch and switched off its
     * "Finalizing…" and discarded its frozen transcript. These are the same three terms
     * `stopStillOwnsSharedState` already uses, for the same reason.
     */
    private finalizingOwner: { lifecycleVersion: number; serviceGeneration: number; service: TranscriptionService | null } | null = null;

    /**
     * #1431 P1 — the authority a STOPPING take carries through its own suspensions.
     *
     * `stopTranscription()`, `saveSession`, `completeSession`, the attestation and the Progress write
     * are all real suspension points. A successor can be accepted during ANY of them. Before this,
     * the post-stop path noticed drift and only LOGGED it, then continued through shared controller
     * state, store publications and resolution — so a stale take could overwrite the successor's
     * session id, saved marker, finalized analysis and runtime state, or resolve it.
     *
     * A stale take may still finish its OWN persistence using the identities captured here — that
     * work belongs to it and its row must not be abandoned half-written. What it must never do is
     * touch anything shared.
     */
    /**
     * #1431 P1 — releases the finalizing latch and the frozen transcript ONLY when this take still
     * owns them.
     *
     * The stop's early-exit paths cleared both unconditionally. On the superseded path that is a
     * stale take switching off the successor's "Finalizing…" and discarding the successor's frozen
     * transcript — which is the same class of defect as the post-stop publications, reached earlier
     * and by a shorter route. `finalizingOwnerVersion` already recorded who armed the latch; nothing
     * was reading it here.
     */
    private releaseFinalizingIfOwner(
        reason: string,
        capturedOwnerVersion: number | null = null,
        capturedOwner: LatchOwner | null = null,
    ): boolean {
        /**
         * THE COMPARISON IS AGAINST THE CAPTURED OWNER, NOT THE LIVE LIFECYCLE.
         *
         * My first version compared `finalizingOwnerVersion` to `this.lifecycleVersion`, which is a
         * regression on the NORMAL path: the terminal advances the lifecycle itself (fencing its own
         * destroyed service) BEFORE releasing, so the rightful owner no longer matched its own latch
         * and refused to release it. "Finalizing…" would have stuck forever with the record control
         * disabled — the exact unrecoverable lockout #1089 exists to prevent, reintroduced by a guard
         * meant to protect the successor.
         *
         * Callers that hold a stop authority pass the version captured at stop ENTRY, which is the
         * same value that armed the latch. A superseded take still fails the comparison, because its
         * captured version is not the one that armed the latch B is now using.
         */
        /**
         * #1431 P1 — THE LIFECYCLE VERSION ALONE DOES NOT IDENTIFY A TAKE.
         *
         * A service can be replaced WITHIN the same lifecycle version. A stale take then matched the
         * successor's latch on version alone and switched off B's "Finalizing…" and discarded B's
         * frozen transcript — the successor's own stop then had no latch to release and the user saw
         * the control re-enable mid-save. The generation and service identity are the terms that
         * separate those takes, and they are exactly what `stopStillOwnsSharedState` already compares.
         */
        const armedByFull = this.finalizingOwner;
        /**
         * #1431 P1 — STRICT IDENTITY IS NOT OPTIONAL.
         *
         * This was `if (armedByFull && capturedOwner)`, so a call arriving WITHOUT a captured
         * authority skipped the full-identity comparison entirely and fell through to the
         * version-only check below, which defaults `owner` to the LIVE lifecycle version. That is
         * exactly the comparison this correction exists to replace: a take that supplies nothing gets
         * a weaker test than one that supplies its authority. Every stop path already passes its
         * captured `StopAuthority`, so requiring it costs nothing and removes the soft path.
         */
        if (armedByFull && !capturedOwner) {
            pushNativeRuntimeTrace('controller_finalizing_release_refused', {
                reason,
                cause: 'no_captured_authority',
                armedByLifecycle: armedByFull.lifecycleVersion,
                live: this.lifecycleVersion,
            });
            return false;
        }
        if (armedByFull && capturedOwner) {
            const sameTake = armedByFull.lifecycleVersion === capturedOwner.lifecycleVersion
                && armedByFull.serviceGeneration === capturedOwner.serviceGeneration
                // STRICT identity. Treating `null` as a wildcard on either side made the term
                // vacuous exactly when it was needed: a detached take carries a null service, which is
                // the state a superseded take is most often in.
                && armedByFull.service === capturedOwner.service;
            if (!sameTake) {
                pushNativeRuntimeTrace('controller_finalizing_release_refused', {
                    reason,
                    armedByLifecycle: armedByFull.lifecycleVersion,
                    ownerLifecycle: capturedOwner.lifecycleVersion,
                    armedByGeneration: armedByFull.serviceGeneration,
                    ownerGeneration: capturedOwner.serviceGeneration,
                    live: this.lifecycleVersion,
                });
                return false;
            }
        }

        const armedBy = this.finalizingOwnerVersion;
        const owner = capturedOwnerVersion ?? this.lifecycleVersion;
        if (armedBy !== null && armedBy !== owner) {
            pushNativeRuntimeTrace('controller_finalizing_release_refused', {
                reason,
                armedBy,
                owner,
                live: this.lifecycleVersion,
            });
            return false;
        }
        useSessionStore.getState().setTranscriptFinalizing(false);
        this.finalizingOwnerVersion = null;
        this.finalizingOwner = null;
        useSessionStore.getState().freezeTranscriptAtStop(null);
        return true;
    }

    private captureStopAuthority(tokenVersion: number, service: TranscriptionService | null, sessionId: string | null): StopAuthority {
        return {
            tokenVersion,
            lifecycleVersion: this.lifecycleVersion,
            serviceGeneration: this.serviceGeneration,
            service,
            sessionId,
            recordingId: this.acceptedAttempt?.recordingId ?? null,
            intentToken: this.acceptedAttempt?.intentToken ?? null,
        };
    }

    /**
     * True only while this stop still owns the SHARED surfaces: controller fields, the session store,
     * and resolution. Every term is load-bearing — the lifecycle version alone was what the old
     * warn-and-continue checked, and it does not catch a successor that reused the same version with
     * a new service generation.
     */
    /** True only when the sole thing that fenced this take's stop is the unmount retirement that outlasted it (see leaveFence). */
    private onlyLeaveFenced(recordingId: string | null): boolean {
        const fence = this.leaveFence;
        return fence !== null && recordingId !== null && fence.recordingId === recordingId
            && fence.lifecycleVersion === this.lifecycleVersion
            && fence.startAcceptanceGeneration === this.startAcceptanceGeneration
            && fence.authEpoch === authEpoch();
    }

    /**
     * Return during save, Start before the answer (Sam, Dec 21): the take the person left is still saving past the
     * retirement's bound. The runtime reads IDLE, but a Start now would advance the start generation and void the fence
     * that lets that save's late failure arm Retry Save, and the take would be lost. So until that stop settles, Start is
     * refused and the lock holds. Self-limiting: the fence clears when the stop settles, and any hard reset, account change
     * or other lifecycle advance stops it matching, so Start is never left disabled by a stale fence.
     */
    private leftTakeSaveOutstanding(): boolean {
        const recordingId = this.leaveFence?.recordingId ?? null;
        // Only while that take's completion is actually awaiting its answer, which the save-confirmation deadline bounds.
        // A left stop stuck before its save (an engine stop that never returns) holds nothing: Start is never left dead.
        return recordingId !== null && this.saveAwaitingConfirmationFor === recordingId && this.onlyLeaveFenced(recordingId);
    }

    private stopStillOwnsSharedState(authority: StopAuthority, token: { cancelled: boolean; version: number }): boolean {
        if (token.cancelled) return false;
        if (token.version !== this.lifecycleVersion) return false;
        if (authority.lifecycleVersion !== this.lifecycleVersion) return false;
        if (authority.serviceGeneration !== this.serviceGeneration) return false;
        if (this.service !== null && authority.service !== null && this.service !== authority.service) return false;
        return true;
    }

    /** A6: a saved take's numbers, only within the login that recorded it: another account, a sign-out or a new sign-in gets none. */
    private savedTakeSnapshotFor(
        sessionId: string | null | undefined,
        savedTake: Readonly<{ ownerId: string; epoch: number; metrics: Readonly<FinalTakeMetrics> }> | null | undefined,
    ): SavedTakeSnapshot | null {
        if (!sessionId || !savedTake || currentOwnerId() !== savedTake.ownerId || authEpoch() !== savedTake.epoch) return null;
        return Object.freeze({ sessionId, ownerId: savedTake.ownerId, metrics: savedTake.metrics });
    }

    /**
     * Applies a SHARED publication only while this stop still owns it, and records the refusal
     * content-free when it does not. Returning a boolean rather than throwing keeps the stale take on
     * its own path: it stops publishing, it does not fail.
     */
    private publishIfStopOwner(
        authority: StopAuthority,
        token: { cancelled: boolean; version: number },
        label: string,
        apply: () => void,
    ): boolean {
        if (!this.stopStillOwnsSharedState(authority, token)) {
            pushNativeRuntimeTrace('controller_stop_publication_refused', {
                label,
                capturedLifecycle: authority.lifecycleVersion,
                liveLifecycle: this.lifecycleVersion,
                capturedGeneration: authority.serviceGeneration,
                liveGeneration: this.serviceGeneration,
                tokenCancelled: token.cancelled,
            });
            return false;
        }
        apply();
        return true;
    }
    private state: RuntimeState = 'IDLE';
    private initialized: boolean = false;
    public service: TranscriptionService | null = null;
    private serviceUnsubscribe: (() => void) | null = null;
    private commandQueue: Promise<void> = Promise.resolve();
    private activeTasks: Set<LifecycleToken> = new Set();
    private sessionId: string | null = null;
    /** #891 Phase 5.6: shadow MetricsEngine (dev/test only; null in production). */
    private shadowEngine: MetricsEngine | null = null;
    /** #891 Phase 5.8 precursor: live filler counts snapshotted at STOP-entry, before finalize corrects the store. */
    private liveFillerDataAtStop: FillerCounts | null = null;

    /**
     * #1258 (PO 2026-10-02): the filler data the SAVED value is counted from: the finalized transcript, or the
     * stop-entry live snapshot only when no finalized text exists. One selection, used by the save path AND by
     * `filler_measurement.reported_fillers`, so the reported count cannot drift from the saved one (#1558 P1).
     */
    private finalizedFillerData(finalTranscript: string): FillerCounts | undefined {
        if (finalTranscript.trim()) return countFillerWords(finalTranscript, this.userWords);
        return isUsableFillerCounts(this.liveFillerDataAtStop) ? (this.liveFillerDataAtStop as FillerCounts) : undefined;
    }

    /** The headline count the save path reports for this finalized take; null when there is no filler evidence. */
    private reportedFinalizedFillerCount(finalTranscript: string, durationSeconds: number): number | null {
        const fillerData = this.finalizedFillerData(finalTranscript);
        if (!fillerData) return null;
        return calculateCoreSessionMetrics({
            transcript: finalTranscript, durationSeconds, fillerData, userWords: this.userWords,
        }).fillerCount;
    }
    /** #891 Phase 5.8 precursor: filler divergence computed at finalization (over the selected save transcript), cached so it survives shadow-engine disposal. */
    private lastFillerDivergenceReport: FillerDivergenceReport | null = null;
    /** #891 Phase 5.8 Step 1: sanitized numbers-only artifact for the owner known-script take (custom words anonymized, no transcript text). */
    private lastFillerArtifact: SanitizedFillerArtifact | null = null;
    private heartbeatInterval: NodeJS.Timeout | null = null;
    /** J5.c: the live take's content-free checkpoint timer; started and stopped with the billing heartbeat. */
    private checkpointTimer: ReturnType<typeof setInterval> | null = null;
    /** J5.c: the take this controller registered as measuring, so it clears only its own registration. */
    private measuringTakeId: string | null = null;
    private readonly HEARTBEAT_PERIOD_MS = STT_CONFIG.HEARTBEAT_TIMEOUT_MS;
    private readonly MAX_HEARTBEAT_FAILURES = 3;

    // Cancellation tracking for startRecording
    private currentRecordingId: string | null = null;
    /**
     * #1258 R1 — the recording whose Stop was already accepted. A second Stop for the SAME recording is a no-op, however
     * late its queued turn runs. Alpha runs 38298685079 / 38304068207: a Stop pressed while the take was STOPPING queued
     * behind the first; when that save failed (FAILED_VISIBLE, Retry Save armed), the queued Stop ran on the failed take
     * and moved it to READY — the failure vanished from the page while the unsaved take still refused the next Start.
     */
    private stopAcceptedForRecordingId: string | null = null;
    /**
     * G5 (#1880, queued Stop) — the recording the user's own short Stop judged too short, registered SYNCHRONOUSLY when
     * that Stop is called, before its queued turn. An earlier queued Stop for the same take (lease revoke, page leave)
     * that has not yet reached its save decision honours it, so the take the page calls too short is discarded rather
     * than completed. Recording ids are unique per take, so a stale id never matches a later take.
     */
    private shortStopVerdictRecordingId: string | null = null;
    /** G5 (#1880): how the accepted Stop resolved the most recent take, reported to every Stop call made for it. */
    private lastStopOutcome: {
        recordingId: string;
        outcome: Exclude<StopTakeOutcome, 'unknown'>;
        /** The session whose unsettled discard this take armed for Try again, whichever accepted Stop armed it. */
        armedDiscardSessionId?: string;
    } | null = null;
    /** #1421 Option A: the attempt this take belongs to, snapshotted when the take enters RECORDING. */
    private currentRecordingSubject: RecordingSubject | null = null;
    /**
     * #1431 — THE ACCEPTED ATTEMPT: who is allowed to publish RECORDING after the intent is claimed.
     *
     * `isCurrentIntent` is the right authority BEFORE the claim — nothing else yet distinguishes this
     * attempt from a successor click. It is the wrong authority after, because claiming is what makes an
     * intent stop being pending. The runtime trace showed the consequence: on a warm retry the service
     * FSM reached RECORDING while the controller silently refused its own transition, so the engine was
     * capturing audio while the product still showed INITIATING — no truthful recording state and no
     * Stop control.
     *
     * Removing the intent check would restore the stale-attempt race this branch exists to prevent. So
     * the handoff is made explicit instead: at the moment an attempt is accepted, the tuple that
     * identifies it is recorded, and only that exact tuple may publish RECORDING afterwards.
     */
    private acceptedAttempt: {
        intentToken: string;
        lifecycleVersion: number;
        recordingId: string;
        serviceGeneration: number;
        service: TranscriptionService;
    } | null = null;
    private capturedUserId: string | null = null;

    // Session Lock (Tab Mutex)
    private lock: DistributedLock;
    private watchdogInterval: NodeJS.Timeout | null = null;
    private watchdogVersion = 0;
    private heartbeatVersion = 0;
    private idleTimeout: NodeJS.Timeout | null = null;
    private readonly IDLE_RECLAMATION_MS = 5 * 60 * 1000;
    // #1258: monotonically increments ONLY when an actual idle reclamation tears the engine down. Consumers
    // (the foreground-return reload) key their one-shot reload off a CHANGE in this token, so a tab switch or a
    // generic IDLE state never triggers a reload — only a real reclamation does.
    private idleReclamationGeneration = 0;
    private readonly WATCHDOG_PERIOD_MS = 5000;

    private readonly FAILURE_HOLD_DURATION_MS = STT_CONFIG.FAILURE_HOLD_DURATION_MS;
    private readonly VISIBLE_HOLD_DURATION_MS = STT_CONFIG.VISIBLE_HOLD_DURATION_MS;

    private readyPromise: Promise<void> | null = null;
    private warmUpRequestId = 0;

    // FSM Invariants
    private isEngineReady: boolean = false;
    private lockWatchdogInterval: NodeJS.Timeout | null = null;
    private isSubscriberReady: boolean = false;
    private isEmissionsSafe: boolean = false;
    private transcriptEmissionSequence = 0;
    private transcriptLifecycle: TranscriptLifecycleState = createEmptyTranscriptLifecycleState();
    // Authoritative save-candidate decision from the last Stop (debug-only; surfaced
    // via window.__SPEECH_RUNTIME_DEBUG__().saveCandidate so proofs read ground truth
    // instead of scraping status/placeholder banners out of the transcript DOM).
    private lastSaveCandidateDebug: Record<string, unknown> | null = null;

    // Segmented Emission Queue
    private emissionQueue: TranscriptUpdate[] = [];
    private historyQueue: HistorySegment[][] = [];
    private subscriberCallbacks: Partial<TranscriptionServiceOptions> = {};
    private serviceCallbacks: Partial<TranscriptionServiceOptions>;
    /**
     * The UNWRAPPED callbacks, kept so each generation wraps these rather than the previous
     * generation's wrappers. Wrapping a wrapper compounds the guards: generation 2's callbacks would
     * sit inside generation 1's check, which is false the moment 2 exists, and every callback for
     * every service after the first would be silently dropped. Found while writing the casualty.
     */
    private readonly baseServiceCallbacks: Partial<TranscriptionServiceOptions>;
    /**
     * Identifies the service instance whose callbacks may mutate controller/store state.
     * A destroyed or replaced service can still deliver a queued error; its captured
     * generation must not be allowed to fail the replacement lifecycle.
     */
    private serviceGeneration = 0;
    /**
     * Codex P2 r4320680220 (Sam 1792462026): counts ACCEPTED Starts. A Start takes the engine-selection lock and mints its
     * intent synchronously, before any queued work attaches a service. A retirement captures this at detach: once it has
     * moved, the retired take has no lease authority left — even if that successor later settles or cancels.
     */
    private startAcceptanceGeneration = 0;
    /**
     * Codex P2 r4320680220: a retirement that detached its service and has not settled yet (its in-bound bound, or its late
     * completion after a timed-out destroy). A Start accepted meanwhile waits on this — bounded — instead of being absorbed
     * by the retired take's stale state, and nothing is launched before the old engine is affirmatively off.
     */
    private pendingRetirement: Promise<void> | null = null;
    /** How long an accepted Start waits for a pending retirement before refusing truthfully (retryable). */
    private retirementAdmissionWaitMs = 10_000;
    /**
     * Sam SOURCE RETURN 1792464541 on bfbb1ed2: a retirement that SETTLED without affirmative proof (a rejected destroy, or
     * one that resolved while the retired service never confirmed termination). The runtime is left detached in the retired
     * take's stale state; this debt is kept — across repeated unmount cleanups, whose lifecycle churn does not discharge it —
     * until an explicit hard reset, so a Start meanwhile is refused truthfully rather than absorbed or given a replacement.
     */
    private unresolvedRetirement: { retired: TranscriptionService | null; retirement: RetirementOwnership } | null = null;
    /**
     * Lost-take fix (Jay, Dec 21): the take whose Stop and save outlasted an unmount retirement's bound. That retirement
     * fences the stop (cancels its token, advances the lifecycle), so a late, uncertain save failure would otherwise
     * throw without arming Retry Save, and the take would be lost silently. Only THIS fence, with nothing after it
     * (same lifecycle, no new Start, same auth epoch), lets the stop still hold its own take for Retry Save.
     */
    private leaveFence: { recordingId: string; lifecycleVersion: number; startAcceptanceGeneration: number; authEpoch: number } | null = null;
    /** The take whose `completeSession` is awaiting its answer right now (bounded by SAVE_CONFIRMATION_TIMEOUT_MS), or null. */
    private saveAwaitingConfirmationFor: string | null = null;
    /**
     * #1258 — services that have been admitted to a take. A service runs ONE take: the next Start never
     * reuses one, whatever path left it attached (see `startRecording`). Weak, so a retired service is not
     * kept alive by being remembered.
     */
    private readonly servicesThatRecorded = new WeakSet<TranscriptionService>();
    /** #9: the unused, ready engine that outlived a page change, until it is used, reclaimed or the identity changes. */
    private keptAcrossPages: TranscriptionService | null = null;
    /** #1258 PR A — the in-flight preparation of the next take's fresh service; a Start joins it, never races it. */
    private nextTakePreparation: Promise<void> | null = null;
    /** #1258 C10 — the engine reported real microphone frames for the current start (reset at INITIATING). */
    private engineReportedRealFrames = false;
    private policy: TranscriptionPolicy | null = null;
    private userWords: string[] = [];

    // Runtime rehydration fields (Fix 2)
    private navigate?: NavigateFunction;
    private session: Session | null = null;
    private getAssemblyAIToken?: () => Promise<string | null>;

    private constructor() {
        this.lock = new DistributedLock();
        // A held Retry Save belongs to one identity; retire it when the identity changes.
        subscribeToIdentityChange(() => this.retireFullSaveRetryFromAnotherIdentity());
        subscribeToIdentityChange(() => this.dropEngineKeptForAnotherIdentity());

        // Authoritative Signal Reset
        syncSTTReady(false);

        this.serviceCallbacks = {
            onTranscriptUpdate: this.handleTranscriptUpdate.bind(this),
            onStatusChange: this.handleStatusChange.bind(this),
            // #1089: the engine hit its hard capture backstop and has stopped accepting audio. Publish it
            // so the session layer performs a CONTROLLED stop (preserving + finalizing everything captured
            // before the guard) instead of the old behaviour: silently discarding audio while the UI still
            // said "Recording". Durations only — no transcript, no audio, no identity.
            onCaptureLimitReached: (info) => {
                logger.warn(info, '[Controller] ⚠️ Capture backstop reached — stopping and finalizing');
                useSessionStore.getState().setCaptureLimitReached(info);
            },
            onMicrophoneLost: () => { useSessionStore.getState().setMicrophoneLost(true); },
            onModelLoadProgress: this.handleModelLoadProgress.bind(this),
            onReady: this.handleReady.bind(this),
            onHistoryUpdate: this.handleHistoryUpdate.bind(this),
            onModeChange: this.handleModeChange.bind(this),
            onAudioData: this.handleAudioData.bind(this),
            onError: (error) => this.handleError(error, 0),
        };
        this.baseServiceCallbacks = { ...this.serviceCallbacks };

        // E2E HOOK: Sanctioned Mocks
        if (typeof window !== 'undefined') {
            window.STTEngine = STTEngine;
            window.Result = Result;
            window.__TRANSCRIPTION_SERVICE__ = this;
            window.__SpeechRuntimeController__ = SpeechRuntimeController;
            window.__SPEECH_RUNTIME_DEBUG__ = () => ({
                controllerState: this.state,
                policy: this.policy,
                controllerPreferredMode: this.policy?.preferredMode ?? null,
                serviceMode: this.service?.getMode?.() ?? null,
                serviceState: this.service?.getState?.() ?? null,
                sessionId: this.sessionId,
                lifecycleVersion: this.lifecycleVersion,
                transcriptLength: this.getStoreTranscriptLength(),
                // Authoritative save-candidate decision from the last Stop, so proofs
                // can distinguish a real empty save from DOM-banner extraction noise.
                saveCandidate: this.lastSaveCandidateDebug,
                // #1306 P1: diagnostics expose only the LENGTH — NEVER the transcript text. Test/E2E/real-device
                // artifacts are inside the privacy boundary too, so this is unconditional (no ENV.isTest escape).
                selectedTranscriptForSaveLength: (this.transcriptLifecycle.selectedTranscriptForSave ?? '').length,
                selectedTranscriptSource: this.transcriptLifecycle.selectedTranscriptSource ?? null,
                // #891 Phase 5.8 Step 1: DEV/TEST-ONLY numbers-only filler artifact for the known-script take.
                // The getter self-gates (null in production); custom words anonymized; no transcript text.
                ...(isShadowMetricsEngineEnabled() ? { fillerDivergence: this.getSanitizedFillerArtifact() } : {}),
            });

            // STT-EVIDENCE-SCHEMA step 2: read-only proof accessor. window.__STT_EVIDENCE__(overrides?)
            // aggregates the existing diagnostic globals into the normalized SttEvidence schema
            // (PASS/FAIL/INVALID/BLOCKED). Diagnostic only — never gates product behavior.
            installSttEvidenceCollector(window);
            // STT-IDENTITY-DIAG: read-only window.__STT_IDENTITY__() — consolidated engine/model
            // identity for the dev/test badge + proof artifacts (also folded into __STT_EVIDENCE__().identity).
            installSttIdentityAccessor(window);

            // Fix 1 Correction: Programmatic Mode Switch — TEST-ONLY write hook. It MUST NOT ship to the
            // production bundle: the mock-free production proof (#1151) rejects any __E2E_/__MOCK_ injection
            // surface, and a mode setter in prod is an engine-hierarchy nudge vector. ENV.isTest is false in
            // the real production build (import.meta.env.MODE === 'production') and true in unit/e2e, so the
            // read-only proof accessors above stay while this writer is gated out of production.
            if (ENV.isTest) {
                (window as unknown as Record<string, unknown>).__E2E_SET_MODE__ = (mode: TranscriptionMode) => {
                    this.updatePolicy({ ...this.policy!, preferredMode: mode });
                };
            }
        }
    }

    /**
     * Bind callbacks to one newly-created/adopted service generation.
     *
     * #1431 — EVERY CALLBACK THAT MUTATES SHARED STATE IS BOUND, NOT ONLY `onError`.
     *
     * The spread previously carried the transcript, history, readiness, status, mode, audio and
     * capture-limit callbacks through UNGUARDED, so only errors were generation-checked. A queued
     * callback from replaced service A could therefore still append A's transcript to B's session, and
     * an A `ready` could move B out of DOWNLOAD_REQUIRED, claim B's intent and resume it before B was
     * actually ready. Guarding one of eight paths is not guarding the state; it is guarding the path
     * that happened to be noticed.
     *
     * A stale callback is DROPPED, not deferred: it describes a service that no longer exists, so
     * there is nothing for it to be correct about later.
     */
    private callbacksForNewService(
        callbacks?: Partial<TranscriptionServiceOptions>,
    ): Partial<TranscriptionServiceOptions> {
        const generation = ++this.serviceGeneration;
        /** True only while `generation` is still the live service. */
        const owns = () => this.serviceGeneration === generation;
        /**
         * Wrap one callback so a superseded generation cannot deliver into shared state.
         * Typed through the callback's own signature, so a wrapped callback stays exactly as
         * callable as the one it replaces.
         */
        const bound = <A extends unknown[]>(
            fn: ((...args: A) => void) | undefined,
            name: string,
        ) => (...args: A): void => {
            if (!owns()) {
                logger.debug({ callback: name, generation, live: this.serviceGeneration },
                    '[controller] dropped a callback from a superseded service generation');
                return;
            }
            fn?.(...args);
        };
        // From the UNWRAPPED originals, never from the previous generation's wrappers — see
        // `baseServiceCallbacks`.
        const base = this.baseServiceCallbacks;
        this.serviceCallbacks = {
            ...this.serviceCallbacks,
            onTranscriptUpdate: bound(base.onTranscriptUpdate, 'onTranscriptUpdate'),
            onStatusChange: bound(base.onStatusChange, 'onStatusChange'),
            onCaptureLimitReached: bound(base.onCaptureLimitReached, 'onCaptureLimitReached'),
            onMicrophoneLost: bound(base.onMicrophoneLost, 'onMicrophoneLost'),
            onModelLoadProgress: bound(base.onModelLoadProgress, 'onModelLoadProgress'),
            onReady: bound(base.onReady, 'onReady'),
            onHistoryUpdate: bound(base.onHistoryUpdate, 'onHistoryUpdate'),
            onModeChange: bound(base.onModeChange, 'onModeChange'),
            onAudioData: bound(base.onAudioData, 'onAudioData'),
            // `handleError` already takes the generation and decides for itself; it must still run for
            // a superseded generation so a late failure can be recorded without failing the successor.
            onError: (error) => this.handleError(error, generation),
        };
        return callbacks
            ? createControllerOwnedServiceCallbacks(
                callbacks,
                this.serviceCallbacks as Required<typeof this.serviceCallbacks>,
            )
            : this.serviceCallbacks;
    }

    /**
     * Detach only the expected service and invalidate its callbacks synchronously.
     * The identity check prevents a late cleanup from detaching a newer service.
     */
    private detachService(expected?: TranscriptionService | null): TranscriptionService | null {
        const current = this.service;
        if (expected && current !== expected) return null;
        this.service = null;
        this.serviceGeneration += 1;
        // #1258 C10 — a detached service's readiness can never vouch for its successor (ownership loss / replacement).
        this.engineReportedRealFrames = false;
        // The accepted attempt named this service. With it detached the tuple can no longer be
        // satisfied, and leaving it in place would keep a dead attempt nominally able to publish.
        if (this.acceptedAttempt && (!expected || this.acceptedAttempt.service === expected)) {
            this.acceptedAttempt = null;
        }
        return current;
    }

    /**
     * #1258 — retire a service that already ran a take, on behalf of a Start that is about to need one.
     * Detaches it (killing every binding it holds), then AWAITS its destruction, because the factory keeps
     * handing it back until it is TERMINATED. Returns whether that Start may continue.
     *
     * The await is a suspension. A hard reset may cut the lifecycle meanwhile, or the user may press Start
     * again — a newer intent, a newer recording id. Either way this Start no longer owns anything: it stands
     * down without touching the service or the newer owner's lock, and the newer owner retires the service
     * for itself (destruction is idempotent, so it joins the same termination).
     */
    private async retireSpentServiceForStart(
        spentService: TranscriptionService,
        intentToken: string,
        recordingId: string,
        token: LifecycleToken,
    ): Promise<boolean> {
        const spent = this.detachService(spentService);
        pushNativeRuntimeTrace('controller_start_retire_spent_service');
        try {
            await spent?.destroy();
        } catch (destroyError: unknown) {
            logger.warn({ code: destroyError instanceof Error ? destroyError.name : 'unknown' },
                '[controller] destroying the previous take\'s service failed');
        }
        if (token.cancelled || token.version !== this.lifecycleVersion
            || this.currentRecordingId !== recordingId || !isCurrentIntent(intentToken)) {
            pushNativeRuntimeTrace('controller_start_superseded_while_retiring');
            retireRecordingIntent('superseded', intentToken);
            this.releaseRefusedStartLock();
            return false;
        }
        if (spent && !spent.isServiceDestroyed()) {
            this.refuseStartOnSpentService(intentToken);
            return false;
        }
        return true;
    }

    /**
     * #1258 PR A — PREPARE THE NEXT TAKE WHILE THE REVIEW IS ON SCREEN.
     *
     * Every take after the first runs on a FRESH service (the cross-take contamination guard), and that service was only
     * built inside the next Start — about 5.8 s of the user's wait in Production (run 38790238983). Once the take has
     * reached its normal stop terminal, its save is confirmed and the Progress gate is clear, this retires the spent
     * service and warms exactly one fresh service, so a later Start finds it ready.
     *
     * Invariants (PM 6201047197): destroy-before-create — the spent service is detached and its destruction AWAITED,
     * and a service that is not proven destroyed stops here (nothing is created; the next Start's own guard refuses it).
     * Never reuses the spent service, never opens the microphone or starts a recording, takes no lease, changes no model
     * or mode. A Start, reset, owner or mode change during either await makes this stand down without publishing; a
     * Start JOINS this promise instead of racing it. No Start intent or recording id is fabricated.
     */
    public prepareNextTake(mode: TranscriptionMode): Promise<void> {
        if (this.nextTakePreparation) return this.nextTakePreparation;
        // The normal stop terminal has usually detached and destroyed the take's service already (`this.service` null);
        // a failed-save path can leave a SPENT one attached. Anything else — an unused, already-fresh service — is ready.
        const spent = this.service && this.servicesThatRecorded.has(this.service) ? this.service : null;
        // A pending Start owns the next engine: no preparation begins beside it (the Start joins one already running).
        if (this.state !== 'READY' || (this.service && !spent) || pendingRecordingIntent()) return Promise.resolve();
        const lifecycleAtStart = this.lifecycleVersion;
        const ownerAtStart = this.capturedUserId ?? null;
        const stillCurrent = () => this.lifecycleVersion === lifecycleAtStart && this.state === 'READY'
            && (this.capturedUserId ?? null) === ownerAtStart && !pendingRecordingIntent();
        const run = async () => {
            pushNativeRuntimeTrace('controller_next_take_prepare_start', { mode });
            if (spent) {
                const detached = this.detachService(spent);
                if (!detached) return; // a newer owner already replaced it
                try {
                    await detached.destroy();
                } catch (destroyError: unknown) {
                    logger.warn({ code: destroyError instanceof Error ? destroyError.name : 'unknown' },
                        '[controller] next-take preparation: destroying the spent service failed');
                }
                if (!detached.isServiceDestroyed()) {
                    pushNativeRuntimeTrace('controller_next_take_prepare_spent_not_destroyed');
                    return; // fail closed: no replacement over a possibly-live engine
                }
            }
            // Destroy-before-create also covers the normal path: the previous take's engine must be PROVEN off (not merely
            // detached) before a fresh one is built. Unconfirmed → build nothing; the next Start keeps today's behaviour.
            if (await this.confirmEngineShutdown(10_000) !== 'terminal') {
                pushNativeRuntimeTrace('controller_next_take_prepare_engine_unconfirmed');
                return;
            }
            if (!stillCurrent() || this.service) {
                pushNativeRuntimeTrace('controller_next_take_prepare_superseded');
                return;
            }
            pushNativeRuntimeTrace('controller_start_create_service');
            this.service = getTranscriptionService(this.callbacksForNewService(this.subscriberCallbacks), this.lock);
            // #1258 RWT round 2 finding A — this warm-up is the controller's, not the user's: it must not reach the page
            // (it disabled Start as "Downloading…" for a cached model). The Start that claims the service publishes it.
            this.service.setBackgroundPreparation?.(true);
            await this.warmUp(mode);
            pushNativeRuntimeTrace('controller_next_take_prepare_done', { mode });
        };
        this.nextTakePreparation = run().finally(() => { this.nextTakePreparation = null; });
        return this.nextTakePreparation;
    }

    /**
     * #1258 RWT round 2 finding A — end a background next-take preparation: the service publishes from now on, starting
     * with its genuine current state. Returns true when that state is a FAILED preparation (PM 6216298226), so the claiming
     * Start can answer with it instead of recording on a service its own failure is about to tear down.
     */
    private claimPreparedService(): boolean {
        const service = this.service;
        if (!service?.isBackgroundPreparation?.()) return false;
        pushNativeRuntimeTrace('controller_next_take_prepared_service_claimed');
        service.setBackgroundPreparation(false);
        const state = service.getState?.();
        return state === 'FAILED' || state === 'INIT_FAILED';
    }

    /**
     * #9 (PO 2026-12-23, item 4: "the model cache is reused across products in one session"). Leaving the session page used to
     * destroy even an engine that was ready and had never recorded, so every product switch loaded the speech model into memory
     * again. That one engine is kept, and only it: Private, READY, never used by a take, nothing pending, unresolved or
     * recording, every earlier engine proven off, and the exact service the caller is about to destroy. Anything else keeps
     * the existing teardown. A kept engine holds no words or audio; idle reclamation still frees it in the background, and an
     * identity change drops it.
     */
    public keepIdleEngineAcrossPages(service: TranscriptionService | null): boolean {
        this.keptAcrossPages = service !== null && this.isUnusedReadyEngine(service) ? service : null;
        if (this.keptAcrossPages) pushNativeRuntimeTrace('controller_idle_engine_kept_across_pages');
        return this.keptAcrossPages !== null;
    }

    private isUnusedReadyEngine(service: TranscriptionService): boolean {
        // The service's own state, not the page's readiness: an engine prepared behind the review publishes nothing yet.
        return service === this.service && this.state === 'READY' && !service.isServiceDestroyed()
            && service.getMode() === 'private' && service.getState() === 'READY' && service.getStrategy() !== null
            && !this.servicesThatRecorded.has(service) && this.nextTakePreparation === null
            && !this.isEngineSelectionLocked() && !hasEngineNotConfirmedStopped();
    }

    private dropEngineKeptForAnotherIdentity(): void {
        const kept = this.keptAcrossPages;
        this.keptAcrossPages = null;
        if (kept && this.isUnusedReadyEngine(kept)) this.reset('identity_change');
    }

    /**
     * PO 2026-12-24 — the meaning model was lost, or the product changed, between the press and the capture. Nothing was recorded, so this ends as a
     * refused Start, not a failed one: the microphone and engine are closed first (the caller releases the account lease on that
     * proof), the last take's review stays, and the page is at rest with the reason shown.
     */
    private async settleWithheldCapture(
        refusal: CaptureWithheldError, service: TranscriptionService, intent: { token: string; settlement?: IntentSettlement }, token: LifecycleToken,
    ): Promise<void> {
        logger.warn('[controller] startRecording stopped before capture: the meaning model was lost or the product was changed');
        this.setEngineReady(false);
        this.detachService(service);
        try {
            await service.destroy();
        } catch (destroyError: unknown) {
            logger.warn({ code: destroyError instanceof Error ? destroyError.name : 'unknown' }, '[controller] closing the withheld take\'s service failed');
        }
        // A reset or a newer Start took over while it closed: that one owns the page, the lock and the status.
        if (token.cancelled || token.version !== this.lifecycleVersion || !isCurrentIntent(intent.token)) return;
        this.pendingInitialSaveContext = null;
        // Settled before READY, which would otherwise resume this intent. Resolved, not rejected: the caller reads the state.
        intent.settlement?.resolve();
        retireRecordingIntent('superseded', intent.token);
        await this.transition('READY', refusal, token);
        // Someone who chose something else sees no error; releasing the lock applies the choice the menu had deferred.
        if (refusal.message !== FOCUS_CHOICE_CHANGED) useSessionStore.getState().setSTTStatus({ type: 'error', message: refusal.message });
        this.releaseRefusedStartLock();
    }

    /** #1258 — a previous take's service would not terminate: refuse rather than run this take on it. */
    private refuseStartOnSpentService(intentToken: string): void {
        pushNativeRuntimeTrace('controller_start_spent_service_not_retired');
        retireRecordingIntent('acquisition_failed', intentToken, new Error('PREVIOUS_TAKE_SERVICE_NOT_RETIRED'));
        // Aborting before INITIATING — release the Start-intent lock, as the other pre-INITIATING exits do.
        this.releaseRefusedStartLock();
    }

    /**
     * ✅ Authoritative Reset Hook for E2E Tests
     * Purges the singleton instance and all internal execution state.
     */
    public static __resetForTests(): void {
        if (SpeechRuntimeController.instance) {
            SpeechRuntimeController.instance.fullReset();
            SpeechRuntimeController.instance = null;
        }
    }

    /**
     * Exhaustive State Purge:
     * Clears engine, strategy, and readiness bits to prevent state leakage.
     */
    public fullReset(): void {
        this.reset();
        syncNegotiatorDecision('none', false);
        this.setEngineReady(false);
        useSessionStore.getState().setRuntimeState('IDLE');
        this.updateSessionPersisted(false);
        syncProfileReady(false);
    }

    /**
     * Singleton instance accessor with global stabilization (v0.6.4).
     * Ensures only one controller instance exists in the runtime context.
     */
    public static getInstance(): SpeechRuntimeController {
        if (!SpeechRuntimeController.instance) {
            SpeechRuntimeController.instance = new SpeechRuntimeController();
        }
        return SpeechRuntimeController.instance;
    }

    /**
     * Internal store accessor for state management and testing.
     */
    public getStore() {
        return useSessionStore;
    }

    /** Active DB session id (null when no session is persisted). */
    public getSessionId(): string | null {
        return this.sessionId;
    }

    /** Resolved transcription engine type of the active service strategy, or null. */
    public getResolvedEngineType(): string | null {
        return this.service?.getEngineType?.() ?? null;
    }

    /**
     * Set content-free Private engine telemetry context and capture the durable engine version.
     */
    public applyPrivateTelemetryContext(): void {
        try {
            const flags = getV4FlagState();
            const assignment = resolvePrivateAssignment({
                resolvedEngineType: this.getResolvedEngineType(),
                // No engine-override channel exists any more, so this is constant.
                overrideActive: false,
                allowlisted: flags.allowlisted,
                rolloutEnabled: flags.v4Enabled,
            });
            const meta = this.service?.getMetadata?.();
            // Fall back to the variant's default model id if metadata hasn't surfaced one yet, so
            // the durable engine_version is always private_v2:<model> / private_v4:<model>.
            // NO WHISPER FALLBACK FOR A NON-WHISPER ARM. The `else` here named `whisper-base.en`, so a
            // Moonshine session whose metadata had not surfaced yet was persisted under Whisper's model
            // name — a guess that is indistinguishable downstream from a measurement. Where the arm's
            // default is not known, the model is left absent and `buildEngineVersion` records the arm
            // alone, which is honest about what we do and do not know.
            const model = meta?.modelName ?? DEFAULT_MODEL_FOR_ARM[assignment.engine_variant]?.() ?? null;
            const release = typeof window !== 'undefined' ? (window.__APP_RELEASE__ ?? null) : null;
            setPrivateTelemetryContext({
                session_id: this.sessionId,
                engine_variant: assignment.engine_variant,
                assignment_source: assignment.assignment_source,
                posthog_flag_key: assignment.posthog_flag_key,
                posthog_flag_value: assignment.posthog_flag_value,
                model,
                release_sha: release,
            });
            // Capture the resolved arm now (engine is resolved here) for durable persistence at
            // stop — independent of the telemetry context's clear timing.
            this.resolvedPrivateEngineVersion = buildEngineVersion(assignment.engine_variant, model);
            this.resolvedPrivateEngineSessionId = this.sessionId; // scope the arm to THIS recording (#1033)
        } catch {
            /* telemetry context must never break the recording pipeline */
        }
    }

    // Private setup telemetry, driven by the engine status stream so it fires regardless
    // of how the model load was triggered (warmUp / auto-init on mode select / explicit download).
    private privateSetupStartedAt: number | null = null;
    private privateSetupResolved = false;
    /** Resolved Private arm (private_v2:<model> / private_v4:<model>), captured at engine-resolve
     *  for durable persistence to sessions.engine_version at stop. */
    private resolvedPrivateEngineVersion: string | null = null;
    /** The recording/session the resolved Private arm belongs to, so it can never verify a different recording. */
    private resolvedPrivateEngineSessionId: string | null = null;
    /** #1033: last recording whose durable attribution write failed — stashed so Retry Save can promote it
     *  pending→verified via UPDATE (never a duplicate session). Null when nothing is awaiting retry. */
    private pendingAttributionRetry: {
        sessionId: string;
        evidence: RuntimeEvidence | null;
        progressContext: ProgressCompletionContext;
        progressMetrics: ProgressMetricsState;
        /** #1421 Option A: the take this verdict belongs to, never the attempt current when it settles. */
        subject?: RecordingSubject | null;
    } | null = null;
    /** #1033 (item 2/3): last recording whose durable FULL SAVE (completeSession) failed — a strictly worse
     *  failure than an attribution-only miss (the transcript row itself is not persisted). Stashed so Retry
     *  Save re-runs the ACTUAL failed op — completeSession THEN the attribution write — for the SAME session,
     *  never a duplicate. Distinct from pendingAttributionRetry so each resolution retries only what failed. */
    /** #1476: the owner whose durable draft armed the current recovery (null when it came from this page's own take). */
    private rehydratedFor: string | null = null;
    private pendingFullSaveRetry: {
        /** null when the session ROW DOES NOT EXIST YET (pre-session window) — see `initialSave`. */
        sessionId: string | null;
        /** #1033 (1): present when the placeholder row was never created. Retry must CREATE the row first,
         *  using this recording's idempotency identity so a retry can never produce a duplicate session. */
        initialSave?: { userId: string; recordingId: string; mode: string; admittedLeaseId?: string | null; engineVersion?: string; modelName?: string; deviceType?: string };
        // A live retry replays the exact completion payload. A rehydrated retry has no transcript.
        completeArgs: CompleteSessionOptions & { status: 'completed' };
        /** A6 — the take's owner and its acknowledged numbers, frozen with `completeArgs`. Absent on a rehydrated retry: none is published. */
        savedTake?: Readonly<{ ownerId: string; epoch: number; metrics: Readonly<FinalTakeMetrics> }>;
        /** A draft from before drafts named their product (#1541) may name a row older than the #1476 write fence. */
        mayPredateWriteFence?: true;
        /** The identity (`authEpoch`) this retry was armed under. It is retired when that identity is no longer current. */
        authEpoch: number;
        // The original Stop page's receiver, never a new page attached on Retry. It owns its own
        // lifetime fence. No transcript copy is kept here, and durable recovery never gets a receiver.
        localReview?: {
            recordingId: string;
            ownerId: string;
            receive: NonNullable<StopRecordingOptions['onLocalTranscriptReview']>;
        };
        attributionEvidence: RuntimeEvidence | null;
        progressContext: ProgressCompletionContext;
        progressMetrics: ProgressMetricsState;
        /** #1421 Option A: the take this verdict belongs to, never the attempt current when it settles. */
        subject?: RecordingSubject | null;
    } | null = null;
    /**
     * G5 (#1861, Sam on 3a91a20) — A DISCARD THAT DID NOT SETTLE IS NOT A DISCARD.
     *
     * A discarded take (no meaningful speech, or stopped under the minimum duration) is closed by marking its row
     * `failed`, which is also what settles the lease's save obligation. Storage reports `{ success: false }` on an RPC
     * error or an invalid response; a throw is the same. In that case the take was not saved, but the row and its
     * obligation are NOT confirmed settled (an unsettled obligation blocks account deletion, and lease release or
     * expiry never settles it). The take stays unresolved and locked, and the page offers Try again, which re-runs the
     * same `failed` mark for the same row. Never a duplicate row, never a completion.
     */
    private pendingDiscardSettlement: {
        sessionId: string;
        reason: string;
        /** The take's owner, whose durable record (unsettledDiscardRecord) is cleared once the mark is confirmed. */
        ownerId: string | null;
        /**
         * The warning this take left on screen (the exact stored status object) and the status a settled discard would
         * have shown. When the `failed` mark is later confirmed, `shown` is replaced by `settled` — only while it is
         * still the one on screen, so anything published since is left alone (Codex P2 on a58a348).
         */
        warning: { shown: SttStatus; settled: SttStatus } | null;
    } | null = null;
    /**
     * #1258 RWT round 2 C — the EXACT status object a failed Stop left on screen for the session whose full save
     * it armed for Retry Save. A recovered save settles that status and nothing else: identity, not wording, so a
     * later status (a microphone error, a new take's copy) is never cleared by an old recovery.
     */
    private recoverableSaveFailureStatus: { sessionId: string; status: SttStatus } | null = null;

    /** #1265: immutable practice-mode snapshot captured when this recording enters RECORDING. Retry paths
     *  must never infer mode from a later live store or default missing context to Open Mic. */
    private recordingProgressMode: RecordingProgressMode = { mode: 'unknown' };
    /** #1541: the product a rehydrated Retry Save belongs to, for the Share feedback list only (null = legacy / unknown). */
    private rehydratedSelectorProduct: 'open_mic' | 'focus_points' | null = null;
    /** #1541 Codex P1 r4127289522: the login this recording belongs to, captured at the recording boundary (or at a
     *  same-owner rehydration) — the Share feedback list records a completed save against it, never against the login
     *  that happens to be current when an in-flight save finishes after an account switch. */
    private recordingLogin: LoginIdentity | null = null;

    /** #1033 (1): owner + idempotency identity for the window between RECORDING and the initial save. Set
     *  once the authenticated owner is known (before speech), cleared once the row exists or at resolution.
     *  #1161 (finding 6): also carries the engine provenance so an initial-save retry recreates identical rows. */
    private pendingInitialSaveContext: { userId: string; recordingId: string; mode: string; admittedLeaseId?: string | null; engineVersion?: string; modelName?: string; deviceType?: string } | null = null;

    /** #1033 (5): a producer-affecting policy change (entitlement/profile sync) that arrived while the engine
     *  was locked. It is NOT applied to the live recording; it is queued and applied at the next recording's
     *  start boundary, so entitlement changes are never lost and never swap the in-flight producer. */
    private queuedProducerPolicy: TranscriptionPolicy | null = null;

    /** #1033 (3): in-flight transactional application of `queuedProducerPolicy` (awaitable — the service is
     *  the authority on whether the new policy actually took effect). */
    private queuedPolicyApplication: Promise<void> | null = null;

    /** #1033 (4): the IMMUTABLE producing engine for the in-flight recording, latched the moment the service
     *  confirms it reached RECORDING. While set, no service callback may report a different mode, and final
     *  attribution must match it. Cleared only on durable save, confirmed discard, or a new recording's start
     *  boundary (a PRE-start failure never latches, so it needs no clearing). */
    private recordingEngineMode: TranscriptionMode | null = null;

    /** #1033 (2): set when the service reported an engine different from the latch — the transcript may mix
     *  producers, so this recording can NEVER be marked `verified`. Cleared at the recording boundary. */
    private producerIntegrityCompromised = false;

    /** #1033 (2): in-flight producer-integrity teardown, so duplicate/stale callbacks chain onto the same
     *  teardown rather than starting a second one (and so it can be awaited deterministically). */
    private producerIntegrityTeardown: Promise<void> | null = null;

    /** Recording-lifecycle states during which the STT engine selection is locked (one engine per recording). */
    private static readonly RECORDING_LIFECYCLE_STATES: ReadonlySet<RuntimeState> = new Set<RuntimeState>(['INITIATING', 'ENGINE_INITIALIZING', 'RECORDING', 'STOPPING']);
    /** #1033: set SYNCHRONOUSLY the instant Start is invoked (before the enqueued work reaches INITIATING),
     *  so the lock cannot lose a race to a rapid engine change right after Start. Released by transition()
     *  once a real state (INITIATING/…/terminal) is reached, where the lifecycle/pending predicates take over. */
    private engineSelectionIntentLocked = false;
    /**
     * #1433 RETURN `5636795476` — ONE SETTLEMENT PER UNRESOLVED TAKE.
     *
     * Retry Save now keeps its slot until Progress settles, so a second click during that await would find the
     * slot still set and complete, attest and evaluate the same recording again. A retry requested while a
     * settlement is in flight for the same lifecycle joins it; after a reset or service replacement (a new
     * lifecycle or generation) a retry starts its own.
     */
    private retrySettlement: { owner: string; attempt: Promise<boolean> } | null = null;

    private joinRetrySettlement(run: () => Promise<boolean>): Promise<boolean> {
        const owner = `${this.lifecycleVersion}:${this.serviceGeneration}`;
        if (this.retrySettlement && this.retrySettlement.owner === owner) return this.retrySettlement.attempt;
        const attempt: Promise<boolean> = run().finally(() => {
            if (this.retrySettlement?.attempt === attempt) this.retrySettlement = null;
        });
        this.retrySettlement = { owner, attempt };
        return attempt;
    }
    /** #1033: TRUE once a recording has actually BEGUN (transition to RECORDING) and has NOT yet reached a
     *  terminal resolution — durable save + attribution success, an approved discard, or successful Retry Save.
     *  This keeps the lock through POST-START failures (heartbeat/STT/runtime/stop/finalization/attribution),
     *  which land in non-locked states (FAILED/FAILED_VISIBLE/TERMINATED/READY/IDLE). A PRE-recording failure
     *  never sets it, so it correctly unlocks. Preserves the transcript/recovery-draft window. */
    private recordingStartedUnresolved = false;
    /**
     * #1258 (Codex P1 r4273828969): when each take's RECORDING began, by its session id — the boundary a "Practice this
     * next" acceptance is compared with at its Progress seam (which runs after the save, and on retries much later).
     * Bounded to the most recent takes; a take with no entry falls back to its seam stamp.
     */
    private takeStartedAtBySession: Map<string, string> | undefined;
    private rememberTakeStart(sessionId: string, startedAtIso: string): void {
        const starts = (this.takeStartedAtBySession ??= new Map<string, string>());
        starts.set(sessionId, startedAtIso);
        while (starts.size > 16) {
            const oldest = starts.keys().next().value;
            if (oldest === undefined) break;
            starts.delete(oldest);
        }
    }
    /** #1033: engine selection is locked while (a) Start intent, (b) the recording lifecycle, (c) a pending
     *  attribution retry, OR (d) a started recording has not yet durably resolved (post-start failure window).
     *  THE single authoritative predicate — consumed by the UI selector AND enforced in the controller. */
    public isEngineSelectionLocked(): boolean {
        return this.engineSelectionIntentLocked
            // #1415 P1 — A PENDING INTENT HOLDS THE LOCK THROUGH PREPARATION.
            //
            // `transition()` clears `engineSelectionIntentLocked` on every transition, and preparation
            // is a transition (to DOWNLOAD_REQUIRED, then to READY). So a click that parked for a model
            // download released the lock for the whole download — and a mode or policy change during
            // that window would have the recording resume on an engine the user never asked for, with
            // the policy the intent was minted under silently replaced.
            //
            // The lock now lasts exactly as long as the wish: from mint until the attempt records,
            // fails, or is cancelled. `RECORDING_LIFECYCLE_STATES` covers the recording itself; this
            // covers the gap before it that preparation opened.
            || pendingRecordingIntent() !== null
            || SpeechRuntimeController.RECORDING_LIFECYCLE_STATES.has(this.state)
            || this.pendingAttributionRetry !== null
            || this.pendingFullSaveRetry !== null
            || this.pendingDiscardSettlement !== null
            || this.recordingStartedUnresolved
            || this.leftTakeSaveOutstanding();
    }
    /** G5 (#1861): true while a discarded take's `failed` mark is unconfirmed and awaits Try again — whatever else is pending. */
    public hasUnsettledDiscard(): boolean {
        return this.pendingDiscardSettlement !== null;
    }
    /**
     * G5 (#1861): the page published its own "couldn't finish clearing it" warning for the unsettled discard. Record the
     * status now on screen as that warning, with the status to show once the discard is settled, so a later confirmed
     * settlement retires it. No-op when no discard is pending.
     */
    public noteUnsettledDiscardWarning(settled: SttStatus, sessionId?: string): void {
        if (!this.pendingDiscardSettlement) return;
        // The page names the take whose warning it showed, so it never attaches to another take's slot (review on b41b52b).
        if (sessionId !== undefined && this.pendingDiscardSettlement.sessionId !== sessionId) return;
        this.pendingDiscardSettlement.warning = { shown: useSessionStore.getState().sttStatus, settled };
    }
    /** Replaces a settled discard's own warning, and only that exact status object, with its settled status. */
    private retireDiscardWarning(slot: NonNullable<SpeechRuntimeController['pendingDiscardSettlement']>): void {
        const warning = slot.warning;
        if (warning && useSessionStore.getState().sttStatus === warning.shown) {
            useSessionStore.getState().setSTTStatus(warning.settled);
        }
    }
    /** #1033: true while a completed recording's attribution write OR full save is awaiting Retry Save. */
    public hasPendingAttribution(): boolean {
        return this.pendingAttributionRetry !== null || this.pendingFullSaveRetry !== null;
    }
    /** #1033 (item 2): what the current Retry Save would re-attempt — the ACTUAL failed op, or none. A full
     *  save failure outranks an attribution failure (it is the more severe, less-persisted state). */
    public pendingResolutionKind(): 'initial_save' | 'full_save' | 'attribution' | 'discard' | null {
        if (this.pendingFullSaveRetry) {
            return this.pendingFullSaveRetry.initialSave && !this.pendingFullSaveRetry.sessionId
                ? 'initial_save'
                : 'full_save';
        }
        if (this.pendingAttributionRetry) return 'attribution';
        if (this.pendingDiscardSettlement) return 'discard';
        return null;
    }

    /**
     * #1033 Retry Save — re-attempt the durable attribution write for the last recording whose write
     * failed. Updates the SAME row by session id (never creates a duplicate session). On success the row
     * moves pending→verified/unverified; on failure it stays pending and remains retryable. Idempotent
     * (returns true when nothing is pending).
     */
    public retryPendingAttribution(): Promise<boolean> {
        return this.joinRetrySettlement(() => this.settlePendingAttribution());
    }

    private async settlePendingAttribution(): Promise<boolean> {
        const pending = this.pendingAttributionRetry;
        if (!pending) return true;
        const targetSessionId = pending.sessionId;
        /**
         * #1431 P1 — RETRY IS NOT EXEMPT FROM OWNERSHIP, AND SAYING SO DID NOT MAKE IT TRUE.
         *
         * `attestSessionEngine()` below is a real suspension point. This path used to assert
         * `canPublishShared: () => true` with the reasoning that Retry Save is user-initiated and is
         * therefore "the current take by definition". Being user-initiated says who STARTED it, not who
         * owns the lifecycle when it RESUMES: nothing freezes the app while the attestation is in
         * flight, so the user can begin take B in that window. A then unlocked B's recording latch,
         * published A's persistence identity into B's DOM state, and wrote A's Progress, brief and
         * coverage over B's — with an explicit authority argument vouching for it.
         *
         * The compare-and-clear below does not cover this. It asks whether the RETRY SLOT still holds
         * the session just promoted, which is a different question from whether the lifecycle still
         * belongs to this work.
         *
         * Captured BEFORE the await and revalidated after it, using the same predicate the stop path
         * uses, so there is one definition of "still ours" rather than a second, softer one here.
         */
        const retryAuthority = this.captureStopAuthority(this.lifecycleVersion, this.service, targetSessionId);
        const retryToken = { cancelled: false, version: retryAuthority.lifecycleVersion };
        const retryStillOwnsSharedState = () => this.stopStillOwnsSharedState(retryAuthority, retryToken);
        try {
            // #1161: re-post evidence to the trusted server producer. null = transient failure → stay retryable.
            const res = await this.attestSessionEngine(pending.sessionId, pending.evidence);
            if (res === null) return false;
            // #1421 P1 `3984043475` — the terminal verdict names the take it settled, as soon as it exists.
            this.emitAttributionReceipt(pending.subject, res.attributed, 'retry_attribution');
            const progressContext = pending.progressContext ?? { mode: 'unknown' as const };
            await this.completeProgressForRecording(
                progressContext,
                targetSessionId,
                res.attributed ? ATTRIBUTION_STATUS.VERIFIED : ATTRIBUTION_STATUS.UNVERIFIED,
                pending.progressMetrics?.persisted ?? false,
                // #1431 P1 — the real authority, re-evaluated at each shared write inside. This was
                // `() => true`; see the note at the top of this method for why being user-initiated is
                // not ownership.
                retryStillOwnsSharedState,
            );
            this.retireObjectiveBriefAfterSettlement(progressContext, retryStillOwnsSharedState);
            // #1433 RETURN `5636795476` — SETTLE FIRST, THEN RESOLVE. The slot and the lock stay authoritative through
            // the awaited Progress evaluation and the owner-fenced brief retirement above; only then is the slot
            // cleared, the saved marker published and the recording unlocked. Unlocking first let Navigation apply
            // a deferred Open Mic while the objective evaluation was still suspended.
            // compare-and-clear: clear ONLY if the slot still holds the session we just promoted — if it
            // changed to another session while the update was in flight, leave that one intact (#1033).
            if (this.pendingAttributionRetry?.sessionId === targetSessionId) {
                // The slot is A's own bookkeeping and is cleared either way; only the SHARED
                // publications below are fenced, so a superseded retry still finishes its own work.
                this.pendingAttributionRetry = null;
                this.publishIfStopOwner(retryAuthority, retryToken, 'retry_attribution_settlement', () => {
                this.markRecordingResolved(); // Retry Save succeeded → recording fully resolved → unlock
                // #1403 RETURN: REPUBLISH THE RECEIPT. Clearing the retry slot changed what the save marker
                // is entitled to claim, and nothing was saying so. The DOM kept reporting
                // `saved-attribution-pending` — the state at the moment of the original failure — while the
                // database had since become terminally attributed, so a successfully RECOVERED take was
                // indistinguishable from an unrecovered one and the observer HELD it.
                //
                // Published INSIDE the compare-and-clear, deliberately: if the slot moved to another session
                // while the attestation was in flight, this settlement is stale and must not overwrite that
                // newer session's marker. The clear happens first, so the status derives as `saved`.
                this.updateSessionPersisted(true, {
                    sessionId: targetSessionId,
                    mode: pending.progressContext?.mode ?? null,
                });
                });
            }
            return true;
        } catch {
            return false;
        }
    }

    /**
     * #1033 (item 2/3) unified Retry Save — re-runs the ACTUAL failed op for the last unresolved recording:
     *  - a FULL-SAVE failure re-runs completeSession THEN the attribution write (the original save was not confirmed);
     *    only when BOTH succeed is the recording resolved and the lock released.
     *  - an ATTRIBUTION-only failure re-runs just the attribution write (transcript already persisted).
     * Same session id throughout (never a duplicate). Idempotent: returns true when nothing is pending.
     * Session-safe compare-and-clear: only clears the slot it actually resolved.
     */
    public retryRecordingSave(): Promise<boolean> {
        return this.joinRetrySettlement(() => this.settleRecordingSave());
    }

    /**
     * The expired payment wall may retry only the one take this page admitted during the trial, for the same account, login and
     * attempt: a take whose row was never created, under its original admission (#2079), or one whose row Start created and whose
     * completion failed. The server decides whether that row may still be completed (_ss_take_admitted_in_trial_1900).
     */
    public retryExpiredTrialInitialSave(ownerId: string, attemptId: string): Promise<boolean> {
        const slot = this.pendingFullSaveRetry;
        if (!slot || currentOwnerId() !== ownerId || slot.authEpoch !== authEpoch()
            || slot.subject?.subject_attempt_id !== attemptId) return Promise.resolve(false);
        const ownedByTake = slot.initialSave
            ? Boolean(slot.initialSave.admittedLeaseId) && slot.initialSave.userId === ownerId
            : Boolean(slot.sessionId) && slot.savedTake?.ownerId === ownerId;
        if (!ownedByTake) return Promise.resolve(false);
        return this.retryRecordingSave();
    }

    private async settleRecordingSave(): Promise<boolean> {
        // G5: an unsettled discard retries exactly what failed — the `failed` mark on the same row — and nothing else.
        const discard = this.pendingDiscardSettlement;
        if (discard && !this.pendingFullSaveRetry && !this.pendingAttributionRetry) {
            let settled = false;
            try {
                const res = await completeSession(discard.sessionId, { status: 'failed', reason: discard.reason });
                settled = Boolean(res?.success);
            } catch (e) {
                logger.warn({ e, sessionId: discard.sessionId }, '[controller] discard settlement retry threw (G5)');
            }
            if (!settled) return false; // still unsettled; stays locked and retryable
            clearUnsettledDiscardRecord(discard.ownerId, discard.sessionId); // the row is settled, whoever holds the slot now
            if (this.pendingDiscardSettlement === discard) {
                this.pendingDiscardSettlement = null;
                // Retire this take's own warning before unlocking, so no successor's status can be on screen yet.
                this.retireDiscardWarning(discard);
                this.markRecordingResolved();
            }
            logger.info({ sessionId: discard.sessionId }, '[controller] discarded take settled on retry → unlocked (G5)');
            return true;
        }
        // Only a retry armed under the current identity is ever sent.
        this.retireFullSaveRetryFromAnotherIdentity();
        const fullSave = this.pendingFullSaveRetry;
        if (fullSave) {
            let targetSessionId = fullSave.sessionId;
            /**
             * #1431 P1 — same correction as `retryPendingAttribution`, and for the same reason.
             *
             * This path awaits a row creation, `completeSession()` and `attestSessionEngine()` before it
             * publishes anything shared. Each is a window in which the user can start take B. Captured
             * before the first await; every shared write below is fenced against it.
             */
            const retryAuthority = this.captureStopAuthority(this.lifecycleVersion, this.service, targetSessionId);
            const retryToken = { cancelled: false, version: retryAuthority.lifecycleVersion };
            const retryStillOwnsSharedState = () => this.stopStillOwnsSharedState(retryAuthority, retryToken);
            // N1: the account this slot was armed for, read before the first await. A refusal that arrives later is
            // this recording's own, never the account signed in by then; with no provable owner it is not recorded.
            const retryOwnerId = fullSave.savedTake?.ownerId ?? fullSave.initialSave?.userId ?? null;
            try {
                // #2079: for a recovered admitted take, validate the actual session, not only the
                // asynchronously updated owner store. Never write while auth is unavailable or changed.
                const admission = fullSave.initialSave;
                if (admission?.admittedLeaseId) {
                    const { data: { session } } = await getSupabaseClient().auth.getSession()
                        .catch(() => ({ data: { session: null } }));
                    if (session?.user?.id !== admission.userId || currentOwnerId() !== admission.userId
                        || fullSave.authEpoch !== authEpoch() || this.pendingFullSaveRetry !== fullSave
                        || !retryStillOwnsSharedState()) return false;
                }
                // #1033 (1): INITIAL SAVE — the row never existed (failure landed between RECORDING and the
                // placeholder save). Create it with THIS recording's idempotency key so a retry can never
                // create a duplicate, then complete it and write the (unverified) attribution.
                if (!targetSessionId) {
                    const ctx = fullSave.initialSave;
                    if (!ctx) return false; // no owner/identity → cannot safely persist; stay retryable
                    // #1476 PM RETURN on 039043877 (F2): this recording already happened. Ask the server for a SAVE-ONLY
                    // row — it takes no active lease and no recording slot (so another device recording now cannot block it),
                    // can never record, and bills the recording's own duration once, under its own identity.
                    const created = await saveSession(
                        {
                            user_id: ctx.userId,
                            title: `Session ${new Date().toISOString()}`,
                            duration: fullSave.completeArgs.duration ?? 0,
                            total_words: 0,
                            engine: ctx.mode,
                            save_only: true,
                            ...(ctx.admittedLeaseId ? { lease_id: ctx.admittedLeaseId } : {}),
                            // #1258: the Retry Save carries the product captured at recording time, not a later value.
                            ...productMarkerFor(fullSave.progressContext ?? { mode: 'unknown' }),
                        },
                        { id: ctx.userId } as UserProfile,
                        ctx.mode as TranscriptionMode,
                        ctx.admittedLeaseId ?? ctx.recordingId, // #2079: fixed save identity from this take, never the current lease
                        // #1161 (finding 6): carry the SAME engine provenance so the recovered row is not
                        // recreated with a blank engine identity.
                        { engineVersion: ctx.engineVersion, modelName: ctx.modelName, deviceType: ctx.deviceType },
                    );
                    if (created.status !== 'saved') return false; // still retryable; nothing destroyed
                    const createdId = created.session.id;
                    targetSessionId = createdId;
                    // Adopt the row so a subsequent retry resumes as a normal full-save.
                    if (this.pendingFullSaveRetry === fullSave) {
                        this.pendingFullSaveRetry = { ...fullSave, sessionId: createdId };
                    }
                    /**
                     * #1431 P1 — A'S CREATED ROW IS A'S, AND MUST NOT BE INSTALLED INTO B.
                     *
                     * `saveSession()` above is a real suspension point. A hard reset can start
                     * successor B while it is unresolved, and B begins with NO session row — so
                     * `!this.sessionId` is true and A resumed by assigning its own created id, plus its
                     * telemetry context, to B. B then persisted into A's row: two takes, one row, and
                     * the user's second recording written over the first's identity.
                     *
                     * The retry-local bookkeeping above stays unfenced — the slot and `targetSessionId`
                     * are A's own, and A must still finish its work. Only the SHARED installs are
                     * gated, on the same authority captured before the first await.
                     */
                    if (retryStillOwnsSharedState()) {
                        if (!this.sessionId) this.sessionId = createdId;
                        this.applyPrivateTelemetryContext();
                    } else {
                        pushNativeRuntimeTrace('controller_retry_created_id_adoption_refused', {
                            capturedLifecycle: retryAuthority.lifecycleVersion,
                            liveLifecycle: this.lifecycleVersion,
                            capturedGeneration: retryAuthority.serviceGeneration,
                            liveGeneration: this.serviceGeneration,
                        });
                    }
                }
                const completion = await completeSessionWithinConfirmationBudget(targetSessionId, fullSave.completeArgs);
                if (!completion?.success) {
                    if (completion?.trialExpired === true) noteTrialEndedSaveRefused(retryOwnerId, fullSave.subject?.subject_attempt_id);
                    return false;
                }
                // #1161: attribution via the trusted server producer. null = transient → stay retryable.
                const attrRes = await this.attestSessionEngine(targetSessionId, fullSave.attributionEvidence);
                if (attrRes !== null) {
                    this.emitAttributionReceipt(fullSave.subject, attrRes.attributed, 'retry_full_save');
                }
                // #1306 Step 3: the retry's separate metrics PATCH is REMOVED for the same reason as the
                // normal path — v2 wrote every retained metric in the SAME transaction as the transcript and
                // retention, so its acceptance above already proves they landed. #1265's concern (a completed
                // recording with no Progress evaluation) is now structurally impossible rather than repaired
                // by a second write: there is no state where completion succeeded but metrics did not.
                // The retry replays fullSave.completeArgs UNCHANGED, so the same immutable payload — including
                // the same transcript — is sent; a divergent payload conflicts server-side rather than writing.
                const metricsPersisted = true;
                // Full save + attribution both durable → recording resolved. Compare-and-clear (the slot may
                // have been re-pointed to another session mid-flight, though the single-unresolved invariant
                // makes that near-impossible); never clear a different session's unresolved work.
                if (this.pendingFullSaveRetry?.sessionId === targetSessionId) {
                    const progressContext = fullSave.progressContext ?? { mode: 'unknown' as const };
                    if (attrRes !== null) {
                        await this.completeProgressForRecording(
                            progressContext,
                            targetSessionId,
                            attrRes.attributed ? ATTRIBUTION_STATUS.VERIFIED : ATTRIBUTION_STATUS.UNVERIFIED,
                            metricsPersisted,
                            retryStillOwnsSharedState,
                        );
                        this.retireObjectiveBriefAfterSettlement(progressContext, retryStillOwnsSharedState);
                    } else {
                        // The completion succeeded. Further retries must only verify the same take.
                        if (this.pendingAttributionRetry && this.pendingAttributionRetry.sessionId !== targetSessionId) return false;
                        this.pendingAttributionRetry = {
                            sessionId: targetSessionId,
                            evidence: fullSave.attributionEvidence,
                            subject: fullSave.subject,
                            progressContext,
                            progressMetrics: { payload: fullSave.progressMetrics?.payload ?? null, persisted: metricsPersisted },
                        };
                    }
                    // #1433 RETURN `5636795476` — SETTLE FIRST, THEN RESOLVE. The slot and the lock stay authoritative through
                    // the awaited Progress evaluation and the owner-fenced brief retirement above; only then is the slot
                    // cleared, the saved marker published and the recording unlocked. Unlocking first let Navigation apply
                    // a deferred Open Mic while the objective evaluation was still suspended.
                    // Re-checked after the await: a confirmed Discard during settlement already resolved this take.
                    if (this.pendingFullSaveRetry?.sessionId === targetSessionId) {
                        // Slots are this retry's own bookkeeping and clear either way; only the SHARED
                        // publications are fenced, so a superseded retry still finishes its own work.
                        this.pendingFullSaveRetry = null;
                        if (attrRes !== null && this.pendingAttributionRetry?.sessionId === targetSessionId) this.pendingAttributionRetry = null;
                        // #1258 RWT round 2 C — the take is saved, so its finalized recovery draft is spent, exactly as a
                        // first-pass save clears it. Left behind, it told the person "Your last session finished but was
                        // not saved" over the very review of the take that had just been saved. Scoped to THIS session's
                        // own draft — bookkeeping, like the slots above, so it is not behind the shared-publication fence.
                        // BEST-EFFORT (Codex P2 r4301349174, Sam 6229616411): the save has already succeeded and the slot is
                        // cleared, so storage that cannot be read (disabled by browser policy) must not turn this into a
                        // reported failure with no review and no retry. Unreadable → nothing is deleted (the exact-session
                        // comparison inside is kept; there is no unconditional fallback) and settlement continues.
                        try {
                            clearSessionRecoveryDraft(targetSessionId);
                        } catch (cleanupError) {
                            logger.warn({ sessionId: targetSessionId, errorName: (cleanupError as Error)?.name ?? 'unknown' },
                                '[controller] recovered save: recovery draft could not be read for cleanup — kept, settlement continues (#1258)');
                        }
                        this.publishIfStopOwner(retryAuthority, retryToken, 'retry_full_save_settlement', () => {
                        if (attrRes !== null) this.markRecordingResolved();
                        else this.publishLockState(); // Still locked, but only verification may be retried.
                        // A confirmed completion is saved even while attribution remains pending.
                        this.updateSessionPersisted(true, {
                            sessionId: targetSessionId,
                            mode: fullSave.progressContext?.mode ?? null,
                        });
                        /**
                         * #1422 — A RECOVERED SAVE ENTERS THE SAME REVIEW STATE AS A FIRST-PASS SAVE.
                         *
                         * Publishing only the persistence marker made the recovered take *saved* without making it *readable*:
                         * `completedSessionId` stayed null, so the review query was disabled, the after-state had no session to
                         * read, and the automatic review never ran. Published inside the compare-and-clear for the same reason
                         * the marker is: if the slot moved to another session while the completion was in flight, this identity
                         * is stale and must not overwrite that newer take's.
                         */
                        // AHT-01 Option 1: the review card names the take that saved this session, not the ambient one.
                        noteSavedTake(targetSessionId, fullSave.subject);
                        const review = fullSave.localReview;
                        const text = fullSave.completeArgs.finalTranscript;
                        if (review && targetSessionId && text?.trim() && completion.transcriptOutcome === 'not_provided'
                            && this.currentRecordingId === review.recordingId && this.capturedUserId === review.ownerId) {
                            try {
                                review.receive({ recordingId: review.recordingId, ownerId: review.ownerId, sessionId: targetSessionId, text });
                            } catch {
                                // A page-only review must not change the outcome of a successful save.
                            }
                        }
                        useSessionStore.getState().setCompletedSessionId(targetSessionId);
                        // A6 — the recovered take's own frozen numbers; a retry without them publishes none (unavailable).
                        useSessionStore.getState().setSavedTakeSnapshot(this.savedTakeSnapshotFor(targetSessionId, fullSave.savedTake));
                        /**
                         * #1258 RWT round 2 C — AND THE PAGE ENTERS THAT REVIEW. Only a successful Stop enters the
                         * saved-take review, so a recovered save left the page on its failed Stop: no review, no
                         * `Practice this again`. This owner-fenced publication is the page's licence to enter it; a
                         * no-op, failed or superseded retry never reaches here. The failed Stop's own status is
                         * settled — by identity, so any status written since (a microphone error) is left alone.
                         */
                        const failedStatus = this.recoverableSaveFailureStatus;
                        if (failedStatus?.sessionId === targetSessionId) {
                            this.recoverableSaveFailureStatus = null;
                            if (useSessionStore.getState().sttStatus === failedStatus.status) {
                                useSessionStore.getState().setSTTStatus({ type: 'info', message: '✓ Session saved.' });
                            }
                        }
                        useSessionStore.getState().setRecoveredSaveSessionId(targetSessionId);
                        });
                    }
                }
                return true;
            } catch {
                return false;
            }
        }
        // No full-save failure outstanding → fall back to the attribution-only retry.
        return this.settlePendingAttribution();
    }

    /**
     * #1033 (B) — INVARIANT enforcer. Whenever a recording that BEGAN becomes unresolved via a post-start
     * failure (heartbeat / engine death / runtime error / a stop that failed before completeSession) WITHOUT
     * a specific retry op already stashed, guarantee an actionable resolution so the user is never locked with
     * no recovery route:
     *  - recoverable unsaved transcript (durable recovery draft for this session, or the live store) → stash a
     *    FULL-SAVE retry (the durable save never happened). Identity can't be verified after a mid-recording
     *    failure, so attribution is 'unverified' — honest, never fabricated.
     *  - nothing recoverable to save → the recording is resolved by discard → unlock.
     * Post-condition (asserted by tests): recordingStartedUnresolved ⟹ pendingResolutionKind() !== null.
     */
    /**
     * #1033 (4) — the single place a recording becomes RESOLVED: durably saved, successfully retried, or
     * explicitly discarded. Releases the post-start lock AND the immutable producer latch together, so the
     * latch can never outlive its recording (and a stale latch can never reject the next recording's engine).
     */
    /**
     * #1033 (3) — the ONE valid next engine under a policy. The requested `preferredMode` wins only if that
     * engine is still allowed by the policy; otherwise fall back to an allowed engine. A stale UI selection
     * (e.g. Cloud/Private chosen before entitlement was revoked) can never override a newly restricted policy.
     */
    private resolveEntitledMode(p: TranscriptionPolicy): TranscriptionMode {
        // #1320: mode admissibility is decided ONLY by the authoritative policy helper (private→allowPrivate,
        // mock→always, everything else→false). `allowNative` is inert and MUST NOT influence selection — the
        // old ad-hoc `m === 'private' ? allowPrivate : allowNative` let allowNative gate mock and even a stale
        // native preference; a controller-boundary guard test locks this.
        if (p.preferredMode && isModeAllowed(p.preferredMode, p)) return p.preferredMode;
        // Private is the only customer engine — the fallback chain no longer includes Native/Web-Speech.
        const fallback: TranscriptionMode[] = ['private'];
        return fallback.find((m) => isModeAllowed(m, p)) ?? 'private';
    }

    /**
     * #1033 (3) — apply the queued producer policy as a TRANSACTIONAL state transition across the session
     * store, the controller policy, and the SERVICE. The previous coherent state is captured first; the
     * service's `updatePolicy` is **awaited** (it is the authority — a synchronous controller assignment
     * proves nothing). The queue is cleared ONLY after the service confirms. On failure the prior coherent
     * state is restored, the queue is retained for retry, and a retryable configuration error is surfaced —
     * so store / controller / service / queue can never disagree.
     */
    private async applyQueuedProducerPolicy(): Promise<void> {
        const queued = this.queuedProducerPolicy;
        if (!queued) return;
        const store = useSessionStore.getState();
        const prevPolicy = this.policy;
        const prevMode = store.sttMode;
        // ONE valid next mode: a stale Cloud/Private selection cannot survive a revoked entitlement.
        const nextMode = this.resolveEntitledMode(queued);
        const coherent: TranscriptionPolicy = { ...queued, preferredMode: nextMode };
        try {
            store.setSTTMode(nextMode);
            this.policy = coherent;
            if (this.service) {
                // Route through the command queue so this lands AFTER any service policy write already
                // enqueued by an earlier updatePolicy — otherwise a stale in-flight policy could resolve
                // last and leave the service configured for the engine we just replaced.
                await this.enqueue(async (token) => {
                    if (token.cancelled || token.version !== this.lifecycleVersion) return;
                    const svc = this.service;
                    if (!svc) return;
                    await svc.updatePolicy(coherent); // the SERVICE confirms, or this throws
                });
            }
            this.queuedProducerPolicy = null; // cleared only on confirmed application
            logger.info({ nextMode }, '[controller] queued producer policy applied + confirmed by service (#1033 3)');
        } catch (e) {
            // Roll back to the previous coherent state and KEEP the queue so it can be retried.
            this.policy = prevPolicy;
            useSessionStore.getState().setSTTMode(prevMode);
            this.queuedProducerPolicy = queued;
            logger.error({ e, nextMode }, '[controller] queued producer policy REJECTED by service — restored prior state, queue retained (#1033 3)');
            useSessionStore.getState().setSTTStatus({
                type: 'error',
                message: 'Could not update your transcription settings.',
                detail: 'Your previous transcription method is still in effect. Please try again.',
            });
        }
    }

    private snapshotProgressModeAtRecordingBoundary(): RecordingProgressMode {
        const brief = useSessionStore.getState().activeObjectiveBrief;
        // #1882 diagnostic: which product the take is recorded as, decided here at Start.
        pushNativeRuntimeTrace('controller_progress_mode_snapshot', { mode: brief ? 'focus_points' : 'open_mic', pointCount: brief?.points?.length ?? 0 });
        if (!brief) return { mode: 'open_mic' };
        return {
            mode: 'focus_points',
            brief: {
                ...brief,
                ...(brief.points ? { points: [...brief.points] } : {}),
            },
        };
    }

    private buildProgressCompletionContext(durationSeconds?: number): ProgressCompletionContext {
        if (this.recordingProgressMode.mode !== 'focus_points') return this.recordingProgressMode;
        const store = useSessionStore.getState();
        return {
            mode: 'focus_points',
            brief: this.recordingProgressMode.brief,
            segments: store.chunks
                .filter((chunk) => chunk.isFinal)
                .map((chunk) => ({ text: chunk.transcript, startSec: chunk.timestamp, ...(chunk.pauses ? { pauses: chunk.pauses } : {}) })),
            durationSeconds: durationSeconds ?? store.completedSessionDurationSeconds ?? 0,
        };
    }

    /**
     * #1258 RWT round 2 C — A RECOVERABLE SAVE IS NOT A FAILED TAKE.
     *
     * The server closes a leased take for good once it is `failed` (#1476: a failed take "cannot be revived"),
     * so a `failed` marker written onto a session whose full save is still pending turns its Retry Save into a
     * request the server will always refuse. Only a confirmed Discard closes such a take. Every automatic
     * `failed` marker asks this first.
     */
    private holdsRecoverableSave(sessionId: string | null | undefined): boolean {
        return !!sessionId && this.pendingFullSaveRetry?.sessionId === sessionId;
    }

    private markRecordingResolved(): void {
        this.recordingStartedUnresolved = false;
        this.recordingEngineMode = null;
        this.pendingInitialSaveContext = null;
        // #1033 Part-2b: republish so SessionPage's banner disappears + the selector unlocks after a
        // successful retry/discard resolves the recording (no FSM transition fires here otherwise).
        this.publishLockState();
        // #1033 (5): a producer-affecting policy change (e.g. an entitlement/profile sync) that was rejected
        // while locked is applied NOW, at the resolution boundary — the change is never lost, and it never
        // touched the recording that was in flight. Applied only once the lock has actually released.
        if (this.queuedProducerPolicy && !this.isEngineSelectionLocked()) {
            this.queuedPolicyApplication = this.applyQueuedProducerPolicy();
        }
    }

    private ensurePostStartFailureIsActionable(): void {
        if (!this.recordingStartedUnresolved) return;
        // A specific retry already exists (G5: including an unsettled discard's Try again).
        if (this.pendingFullSaveRetry || this.pendingAttributionRetry || this.pendingDiscardSettlement) return;

        // #1033 (2): resolve recovery ONLY by the CURRENT session id + the authenticated owner. Never read
        // the unscoped global draft — without both identities we could otherwise consume a stale draft that
        // belongs to a different account. Missing identity fails CLOSED: no foreign draft is ever loaded.
        const sessionId = this.sessionId;
        const userId = this.capturedUserId;
        const ownedDraft = sessionId && userId ? getRecoverableDraftForUser(userId) : null;
        const draftForThisSession = ownedDraft && ownedDraft.sessionId === sessionId ? ownedDraft : null;

        // #1306: ONLY a FINALIZED draft (exact final metrics + the next action already derived at a clean stop)
        // can complete on retry. A post-start failure with only live/partial state must NEVER be turned into a
        // completed session from fabricated metrics — it resolves by discard instead.
        if (draftForThisSession?.recoveryState === 'finalized_pending_save' && (sessionId || this.pendingInitialSaveContext)) {
            const dur = Math.round(draftForThisSession.durationSeconds || 0);
            const initialSave = sessionId ? undefined : (this.pendingInitialSaveContext ?? undefined);
            this.pendingFullSaveRetry = {
                sessionId,
                authEpoch: authEpoch(),
                ...(initialSave ? { initialSave } : {}),
                completeArgs: {
                    status: 'completed',
                    duration: dur,
                    nextActionSignal: draftForThisSession.nextActionSignal ?? null,
                    metrics: {
                        totalWords: draftForThisSession.metrics.totalWords ?? null,
                        clarityScore: draftForThisSession.metrics.clarityScore ?? null,
                        wpm: draftForThisSession.metrics.wpm ?? null,
                        fillerCounts: draftForThisSession.metrics.fillerCounts ?? null,
                        pauseMetrics: draftForThisSession.metrics.pauseMetrics ?? null,
                    },
                },
                attributionEvidence: null,  // #1161: mid-recording failure has no trusted identity → no authority
                subject: draftForThisSession.subject ?? null,
                progressContext: this.buildProgressCompletionContext(dur),
                progressMetrics: { payload: null, persisted: false },
            };
            logger.warn({ sessionId, kind: this.pendingResolutionKind(), state: this.state }, '[controller] post-start failure with a FINALIZED draft → save retry armed (#1306/#1033 1/B)');
            this.publishLockState();
            return;
        }
        // No finalized metrics to save (only partial/interrupted state) → resolve by discard; never fabricate a
        // completion. The interrupted snapshot (if any) remains an explicitly incomplete, non-Progress record.
        this.markRecordingResolved();
        logger.info({ state: this.state, hasSession: Boolean(sessionId), hasOwner: Boolean(userId), interrupted: draftForThisSession?.recoveryState === 'active_interrupted' }, '[controller] post-start failure with no finalized work → resolved (unlocked) (#1306/#1033 B)');
    }

    /**
     * #1033 (B/6) — explicit, user-CONFIRMED discard of an unresolved recording. The UI MUST warn that unsaved
     * work will be lost before calling this.
     *
     * HONEST PERSISTENCE. Explicit discard authorizes losing the TRANSCRIPT — it does not authorize leaving the
     * database inconsistent while destroying the only recovery copy. Three distinct outcomes:
     *  - `discarded` — no database row exists (nothing to mark). Local state cleared; unlocked.
     *  - `discarded` — an existing row was successfully marked failed. Local draft cleared; unlocked.
     *  - `retryable` — an existing row could NOT be marked failed. The recovery draft is KEPT and the recording
     *    stays locked/retryable, so we never claim a clean discard over an active/pending row. The caller
     *    should surface the failure and offer retry.
     */
    public async discardUnresolvedRecording(): Promise<{ outcome: 'discarded' | 'retryable'; sessionId: string | null }> {
        const sessionId = this.pendingFullSaveRetry?.sessionId ?? this.pendingAttributionRetry?.sessionId
            ?? this.pendingDiscardSettlement?.sessionId ?? this.sessionId ?? null;
        // An unconfirmed save may still reach the server. The database decides the race (#1476 write fence): once this
        // `failed` mark lands, a late completion is refused; if the completion landed first, the mark is refused below.
        // While a retry is still creating the take's row there is nothing to mark, so Discard waits for its answer.
        if (this.retrySettlement && this.pendingFullSaveRetry && !sessionId) return { outcome: 'retryable', sessionId };
        // #1433 RETURN `5636795476` item 1 — a confirmed discard is the terminal settlement of the take whose Focus
        // Points brief was kept through recovery. The context and authority are captured before the await and the
        // retirement is fenced after it, like every other shared write.
        const recoveryContext = this.pendingFullSaveRetry?.progressContext ?? this.pendingAttributionRetry?.progressContext ?? null;
        const discardSlot = this.pendingDiscardSettlement;
        const discardAuthority = this.captureStopAuthority(this.lifecycleVersion, this.service, sessionId);
        const discardToken = { cancelled: false, version: discardAuthority.lifecycleVersion };
        // The account can change while the server answers, and that retires or replaces the slots below. What this take
        // needs, and whose it is, are therefore fixed here, before the first await.
        const mayPredateWriteFence = this.pendingFullSaveRetry?.mayPredateWriteFence === true;
        const epoch = authEpoch();
        const rehydratedFor = this.rehydratedFor;
        const ownerUnchanged = () => authEpoch() === epoch && this.rehydratedFor === rehydratedFor;
        // Under another login the server cannot see this row, so its "not found" would prove nothing.
        if (mayPredateWriteFence && currentOwnerId() !== rehydratedFor) return { outcome: 'retryable', sessionId };

        if (sessionId) {
            let marked = false;
            try {
                const res = await completeSession(sessionId, {
                    status: 'failed',
                    reason: 'User discarded an unsaved recording after a save/attribution failure.',
                });
                marked = Boolean(res?.success);
                // Nothing refuses a late save of a row older than the fence, even after a reload. Deleting the unsaved row
                // does; a row whose save landed first is kept and stays retryable.
                if (mayPredateWriteFence) {
                    marked = marked ? await deleteUnsavedSession(sessionId) : res?.sessionNotFound === true && ownerUnchanged();
                }
            } catch (e) {
                logger.warn({ e, sessionId }, '[controller] discard: marking the session failed threw (#1033 6)');
                marked = false;
            }
            if (!marked) {
                // The row exists but could not be marked failed. Do NOT destroy the sole recovery copy and do
                // NOT claim success — remain locked + retryable so the state stays honest and recoverable.
                logger.error({ sessionId }, '[controller] discard NOT completed — row could not be marked failed; keeping draft + staying locked (#1033 6)');
                return { outcome: 'retryable', sessionId };
            }
            clearSessionRecoveryDraft(sessionId);
        } else {
            // No database row was ever created — there is nothing to reconcile; clear local state only.
            clearSessionRecoveryDraft();
        }

        if (discardSlot && sessionId === discardSlot.sessionId) clearUnsettledDiscardRecord(discardSlot.ownerId, discardSlot.sessionId);
        // This take is settled on the server. The shared state now belongs to another account or take: leave it alone.
        const heldByAnotherTake = [this.pendingFullSaveRetry, this.pendingAttributionRetry, this.pendingDiscardSettlement]
            .some(slot => slot && slot.sessionId !== sessionId);
        if (!ownerUnchanged() || heldByAnotherTake) return { outcome: 'discarded', sessionId };
        this.pendingFullSaveRetry = null;
        this.pendingAttributionRetry = null;
        if (discardSlot && this.pendingDiscardSettlement === discardSlot) this.retireDiscardWarning(discardSlot);
        this.pendingDiscardSettlement = null;
        this.retireObjectiveBriefAfterSettlement(recoveryContext, () => this.stopStillOwnsSharedState(discardAuthority, discardToken));
        this.markRecordingResolved();
        logger.info({ sessionId, state: this.state }, '[controller] unresolved recording discarded → unlocked (#1033 B)');
        return { outcome: 'discarded', sessionId };
    }

    /**
     * #1033 (C) — same-user reload rehydration. Reads the recovery draft ONLY if it belongs to `userId`
     * (account-boundary safe — never exposes one user's unsaved work to another), and if present re-arms the
     * unresolved-recording lock + a full-save retry so the user can Retry Save or Discard after a reload.
     * Returns true when a draft for this user was rehydrated. No-op (returns false) when there is none for them.
     */
    public rehydrateUnresolvedRecording(userId: string | null | undefined): boolean {
        this.releaseOtherOwnersDiscard(userId);
        const draft = getRecoverableDraftForUser(userId);
        // #1306: only a FINALIZED draft can be re-armed for completion. An active_interrupted draft has no final
        // metrics and must never rehydrate into a completable save.
        if (!draft || draft.recoveryState !== 'finalized_pending_save') return this.rehydrateUnsettledDiscard(userId);
        this.sessionId = draft.sessionId;
        this.recordingStartedUnresolved = true;
        this.pendingFullSaveRetry = {
            sessionId: draft.sessionId,
            authEpoch: authEpoch(),
            completeArgs: {
                status: 'completed',
                duration: Math.round(draft.durationSeconds),
                nextActionSignal: draft.nextActionSignal ?? null,
                metrics: {
                    totalWords: draft.metrics.totalWords ?? null,
                    clarityScore: draft.metrics.clarityScore ?? null,
                    wpm: draft.metrics.wpm ?? null,
                    fillerCounts: draft.metrics.fillerCounts ?? null,
                    pauseMetrics: draft.metrics.pauseMetrics ?? null,
                },
            },
            ...(draft.product ? {} : { mayPredateWriteFence: true as const }),
            attributionEvidence: null,  // #1161: rehydrated recording has no trusted identity → no authority
            subject: draft.subject ?? null,
            // The recovery draft carries no objective brief linkage. Missing mode context fails closed instead
            // of being guessed as Open Mic after reload.
            progressContext: { mode: 'unknown' },
            // Progress must remain unavailable rather than writing an immutable partial evaluation.
            progressMetrics: { payload: null, persisted: false },
        };
        this.rehydratedFor = userId ?? null;
        // Selector labelling only; progressContext above stays unknown so Progress keeps failing closed.
        this.rehydratedSelectorProduct = draft.product ?? null;
        // The draft's owner was verified above; its save belongs to the current login only if that login IS this owner's.
        const login = currentLogin();
        this.recordingLogin = login && userId && login.ownerId === userId ? login : null;
        this.publishLockState();
        logger.info({ sessionId: draft.sessionId }, '[controller] rehydrated FINALIZED unresolved recording for same user (#1306/#1033 C)');
        return true;
    }

    /**
     * A HELD RETRY SAVE BELONGS TO ONE IDENTITY. The in-memory slot is kept only while the identity it was armed under is
     * current; otherwise it is retired: not offered, not locking Start, never sent. The content-free durable draft is
     * untouched, so the same identity returning rehydrates it, as `retireRehydratedRecoveryFor` does.
     */
    private retireFullSaveRetryFromAnotherIdentity(): void {
        const slot = this.pendingFullSaveRetry;
        // Every production arm site sets `authEpoch` (the field is required); only a recorded, different identity retires.
        if (!slot || typeof slot.authEpoch !== 'number' || slot.authEpoch === authEpoch()) return;
        this.pendingFullSaveRetry = null;
        // A take still in its own lifecycle keeps its session fields; only the other identity's retry is dropped.
        if (!SpeechRuntimeController.RECORDING_LIFECYCLE_STATES.has(this.state)
            && !this.pendingAttributionRetry && !this.pendingDiscardSettlement) {
            this.recordingStartedUnresolved = false;
            this.sessionId = null;
        }
        this.publishLockState();
        logger.info('[controller] retired a held Retry Save on identity change; it is never offered to another account');
    }

    /**
     * #1476 Codex P1 on 4a5f0798 — OWNER FENCE for rehydrated recovery. The controller is a singleton: account A's
     * rehydrated Retry Save kept it locked after the page switched to account B, and B could neither record nor resolve
     * A's session under owner-scoped persistence. On an account change the departing owner's IN-MEMORY recovery state is
     * retired here; A's DURABLE draft is untouched, so A returning rehydrates it again. A take that is recording or
     * stopping is never touched, and a different owner's state never is.
     */
    public retireRehydratedRecoveryFor(userId: string | null | undefined): void {
        if (!userId || this.rehydratedFor !== userId) return;
        if (SpeechRuntimeController.RECORDING_LIFECYCLE_STATES.has(this.state)) return;
        // G5: the departing owner's unsettled discard too; its durable record stays for their return.
        if (this.pendingDiscardSettlement?.ownerId === userId) this.pendingDiscardSettlement = null;
        this.rehydratedFor = null;
        this.rehydratedSelectorProduct = null;
        this.pendingFullSaveRetry = null;
        this.recordingStartedUnresolved = false;
        this.sessionId = null;
        this.publishLockState();
        logger.info('[controller] retired the previous owner\'s rehydrated recovery on account change (#1476)');
    }

    /**
     * G5 (#1861, Sam on a58a348) — same-owner return for an unsettled discard. A reload, hard reset or sign-out dropped
     * the in-memory slot while the row and its save obligation stayed unsettled; the owner's durable record re-arms the
     * same slot, so the take is locked again and Try again re-runs the same `failed` mark on the same row. Never for
     * another account, never over a recording, and never over a slot already held.
     */
    /**
     * G5 (review on a95ca10, 07d3af5) — a live unsettled-discard slot left by ANOTHER account (a sign-out remounts the
     * page without a reload, so nothing retired it) must not lock the account now signed in. It is released exactly as a
     * reload would drop it: the departing owner's record is written first (best effort), so that owner gets Try again
     * back on return where the record holds, and the take's unresolved lock goes with the slot, so the new account is
     * neither locked nor left without a banner. Never while a take is recording, never for the same owner, and never
     * for an ownerless slot.
     */
    private releaseOtherOwnersDiscard(userId: string | null | undefined): void {
        const slot = this.pendingDiscardSettlement;
        if (!userId || !slot?.ownerId || slot.ownerId === userId) return;
        if (SpeechRuntimeController.RECORDING_LIFECYCLE_STATES.has(this.state)) return;
        saveUnsettledDiscardRecord({ sessionId: slot.sessionId, userId: slot.ownerId, reason: slot.reason });
        this.pendingDiscardSettlement = null;
        if (this.rehydratedFor === slot.ownerId) this.rehydratedFor = null;
        if (this.sessionId === slot.sessionId) this.sessionId = null;
        logger.info('[controller] released another account\'s unsettled discard on sign-in; its record stays for that owner where it holds (G5)');
        if (!this.pendingFullSaveRetry && !this.pendingAttributionRetry) this.markRecordingResolved();
        else this.publishLockState();
    }

    private rehydrateUnsettledDiscard(userId: string | null | undefined): boolean {
        const record = getUnsettledDiscardRecordForUser(userId);
        if (!record || !userId) return false;
        if (SpeechRuntimeController.RECORDING_LIFECYCLE_STATES.has(this.state)) return false;
        if (this.pendingDiscardSettlement || this.pendingFullSaveRetry || this.pendingAttributionRetry) return false;
        this.pendingDiscardSettlement = { sessionId: record.sessionId, reason: record.reason, ownerId: userId, warning: null };
        this.rehydratedFor = userId;
        this.publishLockState();
        logger.info({ sessionId: record.sessionId }, '[controller] rehydrated an unsettled discard for its owner (G5)');
        return true;
    }

    /** Closed allowlist of engine tokens eligible for a VERIFIED attribution. Anything else → unverified. */
    private static readonly VERIFIABLE_ENGINES: ReadonlySet<string> = new Set(['private']);

    /**
     * #1033 — Snapshot the finalizing engine's durable identity from the LIVE engine.
     * MUST be called BEFORE `service.stopTranscription()` (which can mutate/destroy engine metadata).
     * One recording = one engine (the selector is locked while recording — Part 2), so `producerMode`
     * is authoritative.
     *
     * VERIFIED requires ALL of: a known engine token (closed allowlist), real live `getMetadata()`
     * (no fabricated/default fallback), and non-blank engine_version/model_name/device_type. For Private
     * the resolved arm is used only when it belongs to THE CURRENT recording/session. Anything unconfirmable
     * — unknown engine, missing/throwing metadata, incomplete/blank tuple — yields `{ attribution_status:
     * 'unverified' }` and does NOT overwrite the placeholder identity. Never invents a token.
     */
    private captureFinalizingIdentity(
        service: { getMetadata?: () => { engineVersion?: string | null; modelName?: string | null; deviceType?: string | null } | null } | null,
        producerMode: string | null,
    ): { engine?: string; engine_version?: string; model_name?: string; device_type?: string; attribution_status: AttributionStatus } {
        const unverified = { attribution_status: ATTRIBUTION_STATUS.UNVERIFIED } as const;
        const nonBlank = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
        try {
            if (!producerMode || !SpeechRuntimeController.VERIFIABLE_ENGINES.has(producerMode)) return unverified;
            // #1033 (2): the service reported a second engine during this recording — the transcript may mix
            // producers, so it can NEVER be marked verified regardless of what metadata now reports.
            if (this.producerIntegrityCompromised) {
                logger.error({ sessionId: this.sessionId, producerMode }, '[controller] producer integrity compromised → unverified (#1033 2)');
                return unverified;
            }
            // #1033 (4): final attribution MUST match the engine latched when this recording started. If the
            // finalizing mode disagrees with the latch, the producer identity is not trustworthy → unverified
            // (fail closed; never attribute a recording to an engine it did not demonstrably start on).
            if (this.recordingEngineMode && producerMode !== this.recordingEngineMode) {
                logger.error({ latched: this.recordingEngineMode, producerMode, sessionId: this.sessionId }, '[controller] finalizing mode ≠ latched producer → unverified (#1033 4)');
                return unverified;
            }
            const meta = service?.getMetadata?.();
            if (!meta) return unverified; // verified requires the real engine's metadata — never guess
            const armForThisRecording = (
                producerMode === 'private'
                && nonBlank(this.resolvedPrivateEngineVersion)
                && this.resolvedPrivateEngineSessionId === this.sessionId
            ) ? this.resolvedPrivateEngineVersion : null;
            const engineVersion = armForThisRecording ?? meta.engineVersion;
            if (!nonBlank(engineVersion) || !nonBlank(meta.modelName) || !nonBlank(meta.deviceType)) return unverified;
            return {
                engine: producerMode,
                engine_version: engineVersion,
                model_name: meta.modelName,
                device_type: meta.deviceType,
                attribution_status: ATTRIBUTION_STATUS.VERIFIED,
            };
        } catch {
            return unverified;
        }
    }

    /**
     * #1161: derive the server attestation evidence from the locally-gated finalizing identity. Returns null
     * when there is NO trusted local identity to attest — an unverified identity (fail-closed local gate), or a
     * Cloud producer (no trusted local identity; the server would reject it anyway). Only the two attestable
     * classes map to a provider: Private (on-device transformers-js) and Browser (browser/OS Web Speech, which is
     * externally processed — not on-device). The server (attest-session-engine → attest_session_engine_v1)
     * re-validates and is the SOLE writer — this is advisory input, never trusted for the verdict, which records a
     * client DECLARATION, not proof of which engine executed.
     */
    private static evidenceFromIdentity(
        identity: { engine?: string; engine_version?: string; model_name?: string; device_type?: string; attribution_status: AttributionStatus },
    ): RuntimeEvidence | null {
        if (identity.attribution_status !== ATTRIBUTION_STATUS.VERIFIED || !identity.engine) return null;
        const provider = identity.engine === 'private' ? 'transformers-js'
            : null;   // retired 'native'/'cloud' (or anything else) → no trusted local identity → do not attest
        if (!provider) return null;
        return {
            provider,
            engine: identity.engine,
            engine_version: identity.engine_version,
            model_id: identity.model_name,
            resolved_device: identity.device_type,
            fallback_occurred: false,   // captureFinalizingIdentity already proved a clean, latch-matched run
            cloud_used: false,
        };
    }

    /**
     * #1161: the SOLE client entry point to the trusted server producer. The client can no longer write the
     * locked attribution columns; it posts runtime evidence (or, for a definitive no-evidence run, a resolve
     * request) and the Edge Function classifies + writes the terminal verdict. Contract:
     *  - null evidence  → DEFINITIVE no trusted local identity (Cloud / unverifiable / rehydrated). This is NOT a
     *    no-op: it posts `op:'resolve'` so the server writes the terminal `session_attribution_unattributed`
     *    marker, letting #1045 Progress + #1117 retention CONVERGE instead of deferring forever. 2xx → terminal
     *    { attributed: false }; 5xx/network → null (TRANSIENT; caller retries) — never silently pending (P1).
     *  - present evidence, 2xx → { attributed: <server verdict> } (terminal).
     *  - present evidence, 4xx (server rejected the evidence) → { attributed: false } (terminal; not retryable).
     *  - either op, 5xx / network error → null (TRANSIENT; caller stashes for Retry Save).
     */
    /**
     * #1421 Option A — one receipt per TERMINAL attribution verdict, naming the take it settled.
     *
     * Called only after a non-null attestation result, so a transient failure emits nothing and its
     * retry emits instead. A take with no valid subject (restored from a draft written before subjects
     * existed, or one that fails validation) emits nothing rather than borrowing
     * whichever attempt happens to be current. Telemetry must never affect attribution.
     */
    private emitAttributionReceipt(
        subject: RecordingSubject | null | undefined,
        attributed: boolean,
        receiptPath: 'first_try' | 'retry_attribution' | 'retry_full_save',
    ): void {
        const take = sanitizeRecordingSubject(subject);
        if (!take) return;
        try {
            // HIGH, like the `session_saved` it attributes. `modelAttributionVerified = false`: a Retry Save can
            // settle while the tab runs another model, so the envelope must not stamp the CURRENT model onto
            // this take's verdict. The receipt's model binding is its subject join and nothing else.
            analyticsBuffer.push('model_attribution_receipt', {
                ...take,
                attribution_status: attributed ? 'verified' : 'unverified',
                receipt_path: receiptPath,
            }, 'HIGH', false);
        } catch {
            // Telemetry is diagnostic; the verdict above is already durable.
        }
    }

    private async attestSessionEngine(
        sessionId: string, evidence: RuntimeEvidence | null,
    ): Promise<{ attributed: boolean } | null> {
        // Definitive no-local-evidence still reaches a SERVER terminal-unattributed resolution (P1) — only
        // network/5xx stays transient. Present evidence → the normal attest path.
        const body = evidence
            ? { sessionId, runtimeEvidence: evidence }
            : { op: 'resolve_unattributed', sessionId };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), ATTRIBUTION_CONFIRMATION_TIMEOUT_MS);
        });
        try {
            const result = await Promise.race([
                getSupabaseClient().functions.invoke('attest-session-engine', { body }),
                deadline,
            ]);
            // A missing verification response does not undo the acknowledged save.
            // No continuation from a late response may mutate this controller.
            if (result === null) return null;
            const { data, error } = result;
            if (error) {
                const status = (error as { context?: { status?: number } })?.context?.status;
                // 4xx = the server definitively rejected this request → terminal, not retryable.
                if (typeof status === 'number' && status >= 400 && status < 500) return { attributed: false };
                return null;   // 5xx / network (incl. resolve's not-yet-completed 503) → transient → retryable
            }
            return { attributed: Boolean((data as { attributed?: boolean } | null)?.attributed) };
        } catch {
            return null;   // network failure → retryable
        } finally {
            clearTimeout(timer);
        }
    }

    private emitPrivateSetupStatus(type: string): void {
        try {
            if ((this.service?.getMode?.() ?? null) !== 'private') return;
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (type === 'download-required' || type === 'downloading' || type === 'initializing') {
                // (re)arm a setup cycle; emit started once per cycle
                if (this.privateSetupStartedAt == null || this.privateSetupResolved) {
                    this.privateSetupStartedAt = now;
                    this.privateSetupResolved = false;
                    emitPrivateTelemetry(PRIVATE_TELEMETRY_EVENTS.SETUP_STARTED, { ...buildPrivateEnvProps() });
                }
            } else if (type === 'ready' && !this.privateSetupResolved) {
                this.privateSetupResolved = true;
                this.applyPrivateTelemetryContext();
                emitPrivateTelemetry(PRIVATE_TELEMETRY_EVENTS.SETUP_SUCCEEDED, {
                    setup_duration_ms: this.privateSetupStartedAt != null ? Math.round(now - this.privateSetupStartedAt) : null,
                    ...buildPrivateEnvProps(),
                });
            } else if (type === 'error' && !this.privateSetupResolved && this.privateSetupStartedAt != null) {
                this.privateSetupResolved = true;
                this.applyPrivateTelemetryContext();
                emitPrivateTelemetry(PRIVATE_TELEMETRY_EVENTS.SETUP_FAILED, { error_code: 'SetupError', ...buildPrivateEnvProps() });
            }
        } catch {
            /* telemetry must never break the recording pipeline */
        }
    }

    /** The signed-in take this page is recording right now, or null. Read only. */
    public takeBeingRecorded(): { owner: string; sessionId: string } | null {
        return this.state === 'RECORDING' && this.sessionId && this.capturedUserId
            ? { owner: this.capturedUserId, sessionId: this.sessionId } : null;
    }

    /**
     * UX-NAV-1: synchronously persist the in-progress transcript as a recovery draft.
     *
     * Called from the App-level hard-navigation/unload guard (`beforeunload`/`pagehide`),
     * where the normal async stop→decode→save path cannot run to completion before the
     * page is torn down. `localStorage.setItem` is synchronous, so the draft is durably
     * written before unload; `SessionPage`'s recovery effect restores it on next load via
     * `getSessionRecoveryDraft()`. The draft is cleared on a successful stop+save
     * (`clearSessionRecoveryDraft`), so this never resurrects an already-saved session.
     *
     * No-op unless actively RECORDING with a known sessionId and non-empty transcript.
     */
    public persistActiveRecoveryDraft(): void {
        if (this.state !== 'RECORDING') return;
        const sessionId = this.sessionId;
        if (!sessionId) return;
        // #1033 (1): a persisted session row only exists for an AUTHENTICATED user, so the draft MUST carry
        // that owner. Writing an ownerless draft here would make the user's own work unrecoverable (the
        // owner-scoped reader requires an exact match) AND would leave an unattributable draft in shared
        // browser storage. If the owner is somehow unknown, fail CLOSED — never write an ownerless draft.
        const userId = this.capturedUserId;
        if (!userId) {
            logger.warn({ sessionId }, '[controller] persistActiveRecoveryDraft skipped: no captured user id — refusing to write an ownerless draft (#1033)');
            return;
        }

        const store = useSessionStore.getState();
        // #1306: read the live transcript TRANSIENTLY only to decide whether anything was said — NEVER persist
        // it. The snapshot itself is content-free.
        const liveTranscript = this.collectRecoverableTranscript();
        if (!liveTranscript) return;
        const partialWordCount = liveTranscript.split(/\s+/).filter(Boolean).length;

        const startTime = store.startTime;
        const durationSeconds = startTime ? Math.max(0, Math.round((Date.now() - startTime) / 1000)) : 0;

        // CONTENT-FREE, INTERRUPTED snapshot: partial synchronous counters only. It can NEVER become a completed
        // session or enter Progress comparisons — it carries no final metrics and no next action.
        saveSessionRecoveryDraft({
            sessionId,
            userId,
            recoveryState: 'active_interrupted',
            durationSeconds,
            mode: this.service?.getMode?.() ?? store.sttMode ?? 'unknown',
            metrics: { totalWords: partialWordCount },
        });
    }

    /**
     * Synchronously syncs the current FSM state to the DOM forensic anchors.
     * Use this when UI state changes (like mode selection) need immediate 
     * visibility for E2E infrastructure before async transitions complete.
     */
    public syncForensicState(): void {
        this.syncProvider(this.lifecycleVersion);
    }

    /**
     * Initializes the controller/service shell without selecting or warming an
     * STT engine. Provider mount uses this for readiness handshakes; route-level
     * session lifecycle owns modeful warm-up after tier/profile resolution.
     */
    public async initializeInfrastructure(): Promise<void> {
        if (!this.readyPromise) {
            this.readyPromise = this.enqueue(async (token) => {
                await this.initInternal(token);
            });
        }
        await this.readyPromise;
    }


    /**
     * Warm-up Logic (Clean Pipeline Entry Point):
     * This method ensures the STT engine is ready for use, returning a promise 
     * that resolves when the service is instantiated and the engine is initialized.
     */
    public async warmUp(mode: TranscriptionMode = 'private'): Promise<void> {
        // #1184 NOTE: warm-up still honors the requested `mode` and its lock-rejection contract (below). It is
        // NOT a resolution/collapse point — the Private-only funnel is the policy layer (resolveMode /
        // buildPolicyForUser / requestModeChange). Warming a retired engine directly is a residual layer-2
        // leak (engine-code removal) tracked on #1165/#1184, not a "collapsed to Private" event.
        // Phase 1: Ensure Service Genesis (Once per session)
        await this.initializeInfrastructure();
        const requestId = ++this.warmUpRequestId;

        if (this.service) {
            // #1033: while engine selection is locked, warm-up must not switch the ACTIVE engine (it writes
            // this.policy.preferredMode directly, bypassing updatePolicy). Warming the already-selected engine
            // is fine; warming a DIFFERENT one is rejected so one recording keeps one engine.
            if (this.isEngineSelectionLocked() && this.policy && mode !== this.policy.preferredMode) {
                logger.warn({ mode, active: this.policy.preferredMode, state: this.state }, '[SpeechRuntimeController] warmUp: engine change rejected — engine selection locked (#1033)');
                return;
            }
            const selectedMode = useSessionStore.getState().sttMode;
            if (selectedMode && selectedMode !== mode) {
                logger.info({
                    mode,
                    selectedMode,
                }, '[SpeechRuntimeController] Skipping stale warm-up request');
                return;
            }

            const nextPolicy = this.policy
                ? { ...this.policy, preferredMode: mode }
                : {
                    allowNative: false,
                    allowPrivate: mode === 'private',
                    preferredMode: mode,
                    allowFallback: false,
                    executionIntent: `warmup-${mode}`,
                };

            await this.service.updatePolicy(nextPolicy);
            if (requestId !== this.warmUpRequestId) {
                logger.info({
                    mode,
                    requestId,
                    currentRequestId: this.warmUpRequestId,
                }, '[SpeechRuntimeController] Ignoring completed stale warm-up');
                return;
            }
            this.policy = nextPolicy;
            // #9: the engine kept from the last page is already loaded. The page that warms it owns it: publish it, load nothing.
            const kept = this.service === this.keptAcrossPages ? this.service : null;
            this.keptAcrossPages = null;
            if (kept && kept.isBackgroundPreparation() && this.isUnusedReadyEngine(kept)) {
                await this.syncServiceSubscription();
                if (this.service === kept) this.claimPreparedService();
                return;
            }
            await this.service.warmUp(mode);
        }

        await this.syncServiceSubscription();
    }

    /**
     * User-initiated model download. Delegates to service's initiateDownload
     * which handles FSM reset internally.
     */
    public async initiateModelDownload(mode: TranscriptionMode = 'private'): Promise<void> {
        if (!this.service) {
            await this.ensureReady({ skipIfDownloadPending: false });
        }
        this.claimPreparedService(); // #1258 A — an explicit download is the user's: it is published
        // Setup telemetry is emitted from handleStatusChange (path-agnostic: covers warmUp /
        // auto-init / explicit download alike), not here — initiateModelDownload is only ONE of
        // the model-load entry points and is skipped when the model auto-loads on mode select.
        await this.service!.initiateDownload(mode);
    }

    /**
     * Synchronizes the controller's internal state callbacks with the transcription service.
     */
    public async syncServiceSubscription(): Promise<void> {
        // Prevent re-subscription during booting to avoid state fragmentation
        // SANCTIONED: Top-level guard (S4.1)
        if (useSessionStore.getState().isBooting) {
            pushE2EEvent('SYNC_SUBSCRIPTION_SKIP', { reason: 'is_booting' });
            return;
        }

        pushE2EEvent('SYNC_SUBSCRIPTION_START', { source: 'SpeechRuntimeController' });
        try {
            await this.enqueue(async (_token) => {
                if (!this.service) {
                    pushE2EEvent('SYNC_SUBSCRIPTION_SKIP', { reason: 'no_service' });
                    return;
                }

                // #893: never subscribe to an already-terminated service. During the login→/session
                // transition an enqueued sync can run against a service that was terminated in between;
                // subscribe() would throw ENGINE_ALREADY_TERMINATED (a benign transition race) and surface
                // as a GLOBAL UNHANDLED REJECTION. Skip + drop the stale ref so the next init recreates a
                // fresh service (mirrors the isServiceDestroyed() guard already used on the init paths).
                if (this.service.isServiceDestroyed()) {
                    pushE2EEvent('SYNC_SUBSCRIPTION_SKIP', { reason: 'service_destroyed' });
                    // #893: invalidate the cached STT readiness BEFORE dropping the dead reference. Otherwise
                    // the terminated service's already-resolved `readyPromise` survives, and a subsequent
                    // warmUp()/ensureReady() would short-circuit (`if (!this.readyPromise)` false), find
                    // `this.service` null, and resolve WITHOUT creating/warming a replacement — leaving the
                    // session reporting readiness with no live service. Clearing it (mirrors the teardown
                    // pattern) forces the next readiness path back through initInternal to rebuild a fresh one.
                    this.readyPromise = null;
                    this.resetEphemeralState('service_destroyed_in_sync');
                    this.detachService(this.service);
                    return;
                }

                if (this.serviceUnsubscribe) {
                    pushE2EEvent('SYNC_SUBSCRIPTION_CLEANUP', { source: 'SpeechRuntimeController' });
                    this.serviceUnsubscribe();
                    this.serviceUnsubscribe = null;
                }

                pushE2EEvent('SYNC_SUBSCRIPTION_EXECUTE', { source: 'SpeechRuntimeController' });
                this.serviceUnsubscribe = this.service.subscribe(
                    this.serviceCallbacks,
                    'SpeechRuntimeController'
                );
            });
        } finally {
            // Handled in enqueue
        }
    }

    private async initInternal(token: LifecycleToken): Promise<void> {
        try {
            const readiness = useReadinessStore.getState();
            readiness.setAppState('BOOTING');
            useSessionStore.getState().setIsBooting(true);

            logger.info('[SpeechRuntimeController] \u{1F3C1} Infrastructure initialization started');

            if (!this.service) {
                this.service = sessionManager.getOrCreateService(this.callbacksForNewService(), this.lock);
            }

            readiness.setAppState('SERVICE_READY');
            this.initialized = true;

            // Phase 3.3: Ensure DOM is synced before the async transition starts
            this.syncForensicState();
            syncSTTIdentity('none', ENV.isE2E);

            await this.transition('READY', undefined, token);

            readiness.setReady('stt');

            this.startLockWatchdog();
            logger.info('[SpeechRuntimeController] Infrastructure ready (Lazy)');
        } catch (error) {
            this.readyPromise = null;
            throw error;
        } finally {
            useSessionStore.getState().setIsBooting(false);
        }
    }

    /**
     * Updates the UI callbacks that the controller should proxy to. 
     */
    public setSubscriberCallbacks(callbacks: Partial<TranscriptionServiceOptions>): void {
        this.subscriberCallbacks = callbacks;

        if (callbacks.navigate) this.navigate = callbacks.navigate;
        if (callbacks.session) this.session = callbacks.session;
        if (callbacks.getAssemblyAIToken) this.getAssemblyAIToken = callbacks.getAssemblyAIToken;

        if (this.service) {
            this.service.updateCallbacks(
                createControllerOwnedServiceCallbacks(callbacks, this.serviceCallbacks as Required<typeof this.serviceCallbacks>)
            );
        }
    }

    /**
     * #1033 (A): the SINGLE authoritative engine-selection change. Returns accepted/rejected. While engine
     * selection is locked it rejects BEFORE any mutation — the UI store mode, the controller preferredMode,
     * and the service policy all stay unchanged, so nothing (not even Cloud-preservation) can restore the
     * rejected engine. Callers (UI setMode) must NOT mutate the store on a rejection. When accepted, the store
     * mode is set FIRST (Cloud-preservation reads it) and then the policy is applied.
     */
    public requestModeChange(nextMode: TranscriptionMode, nextPolicy: TranscriptionPolicy): { accepted: boolean; reason?: string } {
        if (this.isEngineSelectionLocked()) {
            logger.warn({ to: nextMode, state: this.state, kind: this.pendingResolutionKind() }, '[controller] requestModeChange rejected — engine selection locked (#1033)');
            return { accepted: false, reason: 'engine_selection_locked' };
        }
        // #1184 STT exclusivity: the store must reference the RESOLVED engine of the applied policy, not the
        // raw requested mode — so a request for a non-Private engine cannot leave the store (a layer) on an
        // engine the policy won't run. Under Private-only this collapses any request to 'private' (fail-closed);
        // under the legacy multi-engine policy it is a no-op (preferredMode === the requested mode).
        if (isRetiredEngineRequest(nextMode)) {
            emitEngineRequestCollapsedToPrivate({ source: 'requestModeChange', requestedMode: nextMode });
        }
        const resolvedMode = nextPolicy.preferredMode ?? nextMode;
        useSessionStore.getState().setSTTMode(resolvedMode);
        this.updatePolicy(nextPolicy);
        return { accepted: true };
    }

    /**
     * #1033 (A/5): does this policy change anything that can determine WHICH ENGINE PRODUCES SPEECH —
     * the preferred engine, any engine allow-flag, or `allowFallback`? Fallback policy decides which engine
     * takes over after a failure, so under the one-engine contract it is producer-affecting, not cosmetic.
     */
    private wouldChangeActiveProducer(p: TranscriptionPolicy): boolean {
        const cur = this.policy;
        if (!cur) return false;
        return p.preferredMode !== cur.preferredMode
            || p.allowNative !== cur.allowNative
            || p.allowPrivate !== cur.allowPrivate
            || p.allowFallback !== cur.allowFallback;
    }

    public updatePolicy(policy: TranscriptionPolicy): void {
        // #1033 (A): single authoritative gate. Normalize FIRST (Cloud-preservation etc.), then enforce the
        // lock LAST so no normalization step can restore a rejected engine while locked. While engine selection
        // is locked (Start intent, recording lifecycle, a pending resolution, or an unresolved recording), NO
        // path (UI setMode, profile/entitlement sync, __E2E_SET_MODE__, warm-up, native selection, Cloud-
        // preservation) may change the ACTIVE PRODUCER. EVERY producer-affecting field is frozen — the engine,
        // all three allow-flags, AND `allowFallback` (which decides who produces speech after a failure).
        // Only non-producer metadata (executionIntent) from the incoming policy passes through. A rejected
        // entitlement/profile change is QUEUED and applied at the next recording's start boundary.
        const normalized = policy;
        let effectivePolicy = normalized;
        if (this.isEngineSelectionLocked() && this.policy && this.wouldChangeActiveProducer(normalized)) {
            logger.warn({ from: this.policy.preferredMode, to: normalized.preferredMode, state: this.state }, '[controller] updatePolicy: producer change rejected — engine selection locked (#1033)');
            this.queuedProducerPolicy = normalized; // apply at the next recording boundary
            effectivePolicy = {
                ...normalized,
                preferredMode: this.policy.preferredMode,
                allowNative: this.policy.allowNative,
                allowPrivate: this.policy.allowPrivate,
                allowFallback: this.policy.allowFallback,
            };
        }
        this.policy = effectivePolicy;
        if (this.service) {
            // #1033: this write is intentionally fire-and-forget, but its rejection MUST still be handled —
            // an unhandled promise rejection here would surface as a process-level error (and in strict
            // runtimes could terminate it) whenever the service refuses a policy. Callers that need the
            // service to CONFIRM the policy use applyQueuedProducerPolicy(), which awaits it transactionally.
            void this.enqueue(async (token) => {
                // Token check FIRST
                if (token.cancelled || token.version !== this.lifecycleVersion) return;

                const service = this.service; // Capture reference
                if (!service) return;         // Explicit null check

                await service.updatePolicy(effectivePolicy);

                // Re-check after await
                if (token.cancelled || token.version !== this.lifecycleVersion) return;
            }).catch((e) => {
                logger.warn({ e, preferredMode: effectivePolicy.preferredMode }, '[SpeechRuntimeController] service policy update failed (non-fatal; policy retained)');
            });
        }
    }


    public startLockWatchdog(): void {
        if (typeof window === 'undefined') return;
        this.stopLockWatchdog();

        const checkHost = () => {
            const store = useSessionStore.getState();
            const heldByOther = this.lock.isHeldByOther();
            if (store.isLockHeldByOther !== heldByOther) {
                store.setLockHeldByOther(heldByOther);
            }
        };

        window.addEventListener('storage', (e) => {
            if (e.key === 'speaksharp_active_session_lock') checkHost();
        });

        this.lockWatchdogInterval = setInterval(checkHost, 3000);
        checkHost();
    }

    public stopLockWatchdog(): void {
        if (this.lockWatchdogInterval) {
            clearInterval(this.lockWatchdogInterval);
            this.lockWatchdogInterval = null;
        }
    }

    private updateStreakInternal(): { currentStreak: number; isNewDay: boolean } {
        if (typeof window === 'undefined') return { currentStreak: 0, isNewDay: false };

        const saved = safeLocalStorageGet('speaksharp-streak');
        const now = new Date();
        const today = now.toISOString().split('T')[0];

        const current = saved ? JSON.parse(saved) : { currentStreak: 0, lastPracticeDate: '' };
        let newStreak = current.currentStreak;
        let isNewDay = false;

        if (current.lastPracticeDate !== today) {
            isNewDay = true;
            const yesterday = new Date(now);
            yesterday.setDate(now.getDate() - 1);
            const yesterdayStr = yesterday.toISOString().split('T')[0];

            if (current.lastPracticeDate === yesterdayStr || current.lastPracticeDate === '') {
                newStreak += 1;
            } else {
                newStreak = 1;
            }

            const updated = { currentStreak: newStreak, lastPracticeDate: today };
            safeLocalStorageSet('speaksharp-streak', JSON.stringify(updated));
        }

        return { currentStreak: newStreak, isNewDay };
    }

    private async enqueue<T>(task: (token: LifecycleToken) => Promise<T>): Promise<T> {
        const token: LifecycleToken = { version: this.lifecycleVersion, cancelled: false };
        this.activeTasks.add(token);

        const wrapped = async (): Promise<T> => {
            try {
                // If we're already cancelled before we start
                if (token.cancelled || token.version !== this.lifecycleVersion) {
                    return undefined as unknown as T;
                }
                return await task(token);
            } finally {
                this.activeTasks.delete(token);
            }
        };

        const next = this.commandQueue.then(wrapped);
        this.commandQueue = next.then(() => { }, () => { });
        return next;
    }

    /** The live meaning check may lie across this cut: hear its audio once more. */
    public requestFocusReread(cutId: number): void {
        if (this.state === 'RECORDING') this.service?.requestFocusReread?.(cutId);
    }

    public getState(): RuntimeState {
        return this.state;
    }

    /** #1258: token that increments on each actual idle reclamation. A change since a consumer last observed it
     *  means the engine was genuinely reclaimed (not merely idle / not a tab switch). */
    public getIdleReclamationGeneration(): number {
        return this.idleReclamationGeneration;
    }

    private updateSessionPersisted(
        persisted: boolean,
        details?: { sessionId?: string | null; mode?: string | null },
    ): void {
        useSessionStore.getState().setSessionSaved(persisted);
        // Share feedback's session selector offers only sessions whose save COMPLETED in this login — this is the one
        // boundary every completed save passes through, so an unfinished recording is never offered.
        // Share feedback's session list (FEEDBACK_SESSION_SELECTOR_SPEC §5.2): the ONE point every confirmed save passes through
        // (after completeSession returned the saved row) — never Start, Stop, an attempted or a failed/discarded save.
        // A rehydrated Retry Save has no live mode; it uses the product its draft carried (#1541 r4126402525). A legacy
        // draft without one is not listed rather than guessed.
        const product = this.recordingProgressMode.mode !== 'unknown' ? this.recordingProgressMode.mode : this.rehydratedSelectorProduct;
        if (persisted && details?.sessionId) {
            // Against the recording's own login, and only while it is still current (#1541 Codex P1 r4127289522).
            if (product) recordSavedSessionFor(this.recordingLogin, { key: details.sessionId, product, savedAt: Date.now() });
            publishConfirmedSave(this.recordingLogin, details.sessionId);
        }
        if (persisted) this.rehydratedSelectorProduct = null;
        if (useSessionStore.getState().sessionSaved !== persisted) {
            useSessionStore.setState({ sessionSaved: persisted });
        }
        // #1403: publish the STATUS of the save alongside the fact of it. The status is derived HERE, in
        // the one method every save-boundary call site already goes through, rather than at each of the
        // three call sites -- three chances to forget is three ways for the marker to say more than the
        // database can support.
        //
        // A stashed attribution retry for THIS session is the controller's own record that the
        // attribution write did not land: the row is real, the identity it was recorded under is not yet
        // established. Anything else at a true save is a fully attributed save.
        const sessionId = details?.sessionId ?? null;
        const status: SessionPersistStatus | null = !persisted
            ? null
            : (sessionId !== null && this.pendingAttributionRetry?.sessionId === sessionId)
                ? 'saved-attribution-pending'
                : 'saved';
        syncSessionPersisted(persisted, { ...(details ?? {}), status });
    }

    /**
     * Returns a promise that resolves when the current command queue
     * is fully drained. Use in tests instead of vi.waitFor() polling.
     *
     * @example
     * await controller.startRecording();
     * await controller.whenStable(); // FSM is now RECORDING
     * await waitFor(() => expect(store.getState().sessionId).toBeDefined()); // Wait for projection
     */
    public async whenStable(): Promise<void> {
        await this.commandQueue;
        pushE2EEvent('WHEN_STABLE_RESOLVED');
    }

    private handleStrategyReady(): void {
        void this.enqueue(async (token) => {
            try {
                await this.transition('READY', undefined, token);
            } catch (err) {
                logger.error({ err }, '[SpeechRuntimeController] Failed to transition to READY');
            }
            this.syncProvider(token.version);
        });
    }

    private handleModelProgress(_progress: number): void {
        this.syncProvider(this.lifecycleVersion);
    }

    private setEngineReady(ready: boolean): void {
        this.isEngineReady = ready;
        syncEngineReady(ready);
    }

    private getStoreTranscriptLength(): number {
        const store = useSessionStore.getState();
        const chunkTranscript = store.chunks.map(chunk => chunk.transcript).join(' ').trim();
        const storeTranscript = store.transcript.transcript.trim();
        return Math.max(chunkTranscript.length, storeTranscript.length);
    }

    /**
     * #1033 (3) — the CANONICAL recoverable-transcript selection, mirroring the finalization candidate
     * chain (service_result is unavailable at failure time). Considers EVERY source finalization would:
     * committed final, chunks, committed store text, the visible/frozen-at-stop snapshot, the best
     * meaningful partial, the raw partial, and the combined visible snapshot. Quality-preferring like
     * finalization (`??` chain), but NEVER returns empty while any recoverable speech text exists — a
     * recording with only partial text or only chunks must never be classified as "nothing to recover".
     */
    private collectRecoverableTranscript(): string {
        this.syncTranscriptLifecycleFromStore();
        const store = useSessionStore.getState();
        const chunkTranscript = store.chunks.map(chunk => chunk.transcript).join(' ').trim();
        const storeTranscript = store.transcript.transcript.trim();
        const storePartialTranscript = store.transcript.partial.trim();
        const visibleStoreTranscript = [storeTranscript, storePartialTranscript].filter(Boolean).join(' ').trim();
        const frozenStopTranscript = store.frozenTranscriptAtStop?.trim() || '';

        const candidates = [
            this.transcriptLifecycle.committedFinal || chunkTranscript || storeTranscript,
            this.transcriptLifecycle.lastVisibleTranscriptAtStop || frozenStopTranscript,
            this.transcriptLifecycle.bestMeaningfulPartial || storePartialTranscript,
            visibleStoreTranscript,
            chunkTranscript,
            storePartialTranscript,
        ]
            .map(text => (text ?? '').trim())
            .filter(Boolean);
        if (candidates.length === 0) return '';

        // RECOVERY maximizes preservation: among candidates, prefer the MEANINGFUL ones and take the most
        // complete (longest) — so a committed body plus its in-progress partial tail is kept whole rather than
        // truncated to the committed text alone. If nothing qualifies as meaningful, still keep the longest
        // non-empty text rather than discarding the user's words.
        const longest = (texts: string[]) => texts.reduce((a, b) => (b.length > a.length ? b : a));
        const meaningful = candidates.filter(text => hasMeaningfulTranscriptText(text));
        return meaningful.length > 0 ? longest(meaningful) : longest(candidates);
    }

    private isActionableStartError(status?: SttStatus): boolean {
        if (!status || status.type !== 'error') {
            return false;
        }

        return /microphone|mic|permission|recording could not start/i.test(status.message);
    }

    /**
     * #1419 — `intentToken` names the ATTEMPT this transition belongs to.
     *
     * Without it, a transition reaching here from a stale attempt acts on whatever intent happens to
     * be pending — which is how attempt A's late failure retired successor B, and how A reaching
     * RECORDING settled B's promise. Every start-path call site passes the token it owns; call sites
     * that are genuinely attempt-agnostic (a hard teardown, a heartbeat failure) pass nothing and
     * keep the unscoped behaviour, because there a pending intent SHOULD be retired whoever owns it.
     */
    private async transition(newState: RuntimeState, error?: Error, token?: LifecycleToken, intentToken?: string): Promise<void> {
        // #1431 — a lifecycle token is an ownership proof, not merely queue metadata. A hard reset
        // invalidates it synchronously; anything arriving afterwards must return before touching the
        // controller, lock, shared store, intent settlement, or recovery state.
        if (token && (token.cancelled || token.version !== this.lifecycleVersion)) {
            /**
             * EXCEPT: A SUPERSEDED CONTINUATION MAY STILL WITHDRAW ITS OWN CLAIM.
             *
             * `isTranscriptFinalizing` is cleared in exactly one place — the resting-state branch below —
             * so returning here for a stale token would leave the banner latched for the rest of the
             * session.
             *
             * RECORD CORRECTION: this was originally written up as the cause of the Focus Points Retry
             * failure. The runtime trace disproved that. Finalization COMPLETES normally — the logs show
             * `transition READY starting` / `STOPPING -> READY` / `transition READY done` — and the retry
             * defect was successor ADMISSION: the service FSM reached RECORDING while the controller
             * refused its own transition. That is fixed by the accepted-attempt tuple, not by this
             * branch. The withdrawal below is kept because it is correct on its own terms, not as an
             * explanation of that failure.
             *
             * Ownership is the right rule for state a stale continuation would CORRUPT. It is the wrong
             * rule for RELEASING a user-visible claim: "we are finalizing" was asserted by this take, and
             * withdrawing it asserts nothing about anyone else's. Refusing that leaves the product wedged
             * on a promise nobody is keeping.
             *
             * Narrow deliberately: only for a terminal target, and only to clear — never to set. It
             * cannot resurrect a superseded take, publish state, settle an intent, or touch the lock.
             */
            const isRestingTarget = newState === 'READY' || newState === 'IDLE'
                || newState === 'TERMINATED' || newState === 'FAILED' || newState === 'FAILED_VISIBLE';
            // ...AND ONLY ITS OWN. The latch is one global boolean and it is the start guard in
            // `useSessionLifecycle`: while it is true the record control is disabled. If a newer take has
            // since armed it, clearing it here would admit a third take into a session the successor has
            // not finished saving — a far worse defect than the stale banner this branch exists to
            // prevent. `token.version` identifies the take that is speaking; it may withdraw the claim
            // only while that claim is still its own.
            /**
             * #1431 P1 — THIS BRANCH NO LONGER RELEASES THE LATCH AT ALL.
             *
             * It cleared on `finalizingOwnerVersion === token.version`. A service can be replaced WITHIN
             * one lifecycle version, so when A was cancelled while successor B armed the latch, A's
             * stale terminal transition matched on version and switched off B's "Finalizing…" and
             * discarded B's frozen transcript — bypassing `releaseFinalizingIfOwner()` entirely and
             * reproducing the exact failure the full-owner correction was meant to close.
             *
             * It cannot be repaired in place. Full validation needs the authority captured by the take
             * that is speaking, and this branch has only a lifecycle token; when A and B share a
             * lifecycle version, nothing here distinguishes "the latch I armed" from "the latch B
             * armed". A guard that cannot tell those apart is not a guard.
             *
             * Release is therefore left to `releaseFinalizingIfOwner()`, which every stop path calls
             * with its captured `StopAuthority` — lifecycle version, service generation and service
             * identity. The withdrawal this branch used to perform is redundant for those paths and
             * unsafe for every other.
             */
            /**
             * #1431 P1 — THIS BRANCH NO LONGER RELEASES THE LATCH OR THE FROZEN TRANSCRIPT.
             *
             * It cleared on `finalizingOwnerVersion === token.version`. A service can be replaced WITHIN
             * one lifecycle version, so when A was cancelled while successor B armed the latch, A's
             * stale terminal transition matched on version and switched off B's "Finalizing…" and
             * discarded B's frozen transcript — bypassing `releaseFinalizingIfOwner()` entirely.
             *
             * It cannot be repaired in place. A stale transition does not carry sufficient ownership
             * authority: it has a lifecycle token and nothing else, and when A and B share a lifecycle
             * version nothing here distinguishes "the latch I armed" from "the latch B armed". A guard
             * that cannot tell those apart is not a guard.
             *
             * Release therefore belongs solely to `releaseFinalizingIfOwner()`, which every stop path
             * calls with its captured `StopAuthority` — lifecycle version, service generation and
             * service identity, all strict. A stale direct transition has no finalization-release side
             * effect at all.
             */
            if (isRestingTarget) {
                pushNativeRuntimeTrace('controller_stale_terminal_latch_release_skipped', {
                    tokenVersion: token.version,
                    armedByVersion: this.finalizingOwnerVersion,
                });
            }
            return;
        }

        // #1033: release the Start-intent BRIDGE once a real state is reached — the lifecycle-state set,
        // the pending-retry, and recordingStartedUnresolved now govern isEngineSelectionLocked(). Once a
        // recording has actually begun, mark it unresolved so a POST-start failure (which lands in a
        // non-locked state) keeps engine selection locked until durable save/retry/approved-discard.
        //
        // #1419 — the release is DEFERRED to the end of this method, not done here.
        //
        // Clearing it up front released the lock on the FIRST transition of a cold start, so the whole
        // preparation interval — INITIATING, ENGINE_INITIALIZING, DOWNLOAD_REQUIRED — ran unlocked. The
        // user could switch engines while a download they had already consented to was still running
        // and a start intent was still pending, and the attempt would then complete against an engine
        // the user never agreed to download. The lock now follows the attempt: it is held while an
        // intent is pending and released when that intent settles.
        if (newState === 'RECORDING') {
            // #1431 — readiness is necessary but not sufficient. The transition must name the
            // CURRENT pending intent before any RECORDING-owned state is mutated. A stale attempt's
            // late success therefore cannot start audio under, or resolve, its successor's click.
            if (!this.mayPublishRecording(intentToken)) {
                return;
            }
            // Recording confirmed to begin → keep engine selection locked until durable save/retry/discard,
            // even if a later failure lands in a non-locked state (FAILED/TERMINATED/READY/IDLE).
            this.recordingStartedUnresolved = true;
        }

        const previousState = this.state;
        this.state = newState;

        // INTEGRATION NOTE (#1259 onto #1419): both blocks below run on the same transition and do
        // not overlap. The first OBSERVES the state change; the second decides which ATTEMPT the
        // change belongs to. Neither can be dropped for the other — telemetry without the scoping
        // would report attempts that the runtime no longer honours, and the scoping without
        // telemetry is the blind state this work exists to end.
        // #1259 F01/F16 — THE TRANSITION IS THE EVENT. Emitted here, at the one place the state
        // actually changes, so no caller can report a state the machine did not reach. A transition to
        // the SAME state is not reported: repeated identical state is the polling noise this replaces.
        if (previousState !== newState) {
            try {
                if (newState === 'READY') {
                    // How long acquisition took, as its OWN stage. `private_setup_succeeded` already
                    // carries a setup duration, but only for the Private path; this covers the state
                    // machine's own view and survives an engine that reports nothing.
                    if (previousState === 'ENGINE_INITIALIZING' || previousState === 'DOWNLOAD_REQUIRED') {
                        const acquisition = msSinceIntent();
                        if (acquisition !== null) emitStageLatency('model_acquisition', acquisition);
                    }
                    // Dates the user's wait. Production shows 113s and 126s between this moment and the
                    // start event; without the mark, that wait cannot be attached to the click.
                    markRuntimeReady();
                    // #1259 F15 — and dates the NEXT acquisition, so a re-init one second after
                    // readiness is distinguishable from an idle reclamation minutes later.
                    noteEngineReady();
                } else if (newState === 'TERMINATED' || newState === 'IDLE') {
                    // A torn-down engine's readiness must not date the NEXT intent as though the user
                    // had been waiting since before the teardown.
                    clearRuntimeReady();
                    endRecordingAttempt();
                    // The reason the engine went away, carried into whatever initialises next.
                    noteEngineTeardown(error?.name ?? newState);
                    // #1259 F05 — the PO watched a finalized transcript vanish. Whatever the authority
                    // holds AFTER teardown is the fact that distinguishes "purged" from "still there but
                    // not rendered", and the two have completely different fixes.
                    const store = useSessionStore.getState();
                    emitTranscriptAuthority({
                        stage: 'teardown',
                        authoritative: store.transcript.transcript,
                        persisted: store.sessionSaved,
                        sessionIdPresent: Boolean(store.finalizedAnalysis?.sessionId),
                        teardownState: newState,
                    });
                } else if (newState === 'RECORDING') {
                    // ENSURE, not begin. The accepted Start intent already opened this attempt so that it
                    // could carry the id it initiated; minting a second one here would give the recording a
                    // different id from the intent that caused it, which is the join this exists to make.
                    ensureRecordingAttempt();
                    // #1421 Option A — BIND THIS TAKE TO ITS ATTEMPT. Only a take that records can be stopped,
                    // and an attempt is guaranteed open here, so every stoppable take has a subject. Every
                    // later verdict for it, including a Retry Save that settles while another take is
                    // current, names this snapshot rather than whatever attempt is current then.
                    this.currentRecordingSubject = captureRecordingSubject();
                    // #1259 F04 — churn is measured PER TAKE. Resetting here rather than inside the
                    // identity module keeps the dependency one-way: the store's transcript setter
                    // already reaches the telemetry layer, and importing it back would close a cycle
                    // through the envelope.
                    resetTranscriptStability();
                    // A new take starts a new chain; without this the second take would measure from
                    // the first take's Stop.
                    resetCompletionChain();
                    // The two halves of the wait, kept apart. `ready_to_intent` is how long the user sat
                    // looking at a ready control; `intent_to_recording` is how long the click took to
                    // become a recording. One total cannot tell those apart, and they have different fixes.
                    const readyWait = msSinceReady();
                    if (readyWait !== null) emitStageLatency('ready_to_intent', readyWait);
                    const startWait = msSinceIntent();
                    if (startWait !== null) emitStageLatency('intent_to_recording', startWait);
                } else if (newState === 'STOPPING' && previousState === 'RECORDING') {
                    const stopWait = msSinceIntent();
                    /*
                     * INTENT TIMING STAYS HERE. The user's Stop is what anchors the post-Stop chain, and
                     * `RECORDING -> STOPPING` is exactly when the runtime accepted it. This measurement is
                     * about the intent, not about teardown, so it is unaffected by the correction below.
                     */
                    if (stopWait !== null) emitStageLatency('recording_to_stop_intent', stopWait);
                    /*
                     * #1421 P1 — `recording_terminated` IS NOT MARKED HERE ANY MORE.
                     *
                     * This branch is the PRELIMINARY state transition: the controller enters `STOPPING`
                     * and only afterwards calls and awaits `service.stopTranscription()`. Marking
                     * termination here claimed "recording has actually stopped" at the moment the stop
                     * was merely accepted, so every Stop-to-termination interval was short by the entire
                     * real teardown — which is the part that feels unresponsive and the whole reason F16
                     * measures it.
                     *
                     * The mark now happens where teardown truth is known: after the awaited
                     * `stopTranscription()` resolves. A finalization timeout throws instead, and that is
                     * the correct outcome — recording did not cleanly terminate, so nothing is claimed.
                     */
                }
                emitRecordingState(previousState, newState, error?.name ?? null,
                    newState === 'FAILED' ? recordingFailureCode(error) : null);
            } catch {
                /* telemetry must never affect the state machine */
            }
        }

        // #1415 — READY AFTER PREPARATION RESUMES THE CLICK.
        //
        // The intent is CLAIMED, not read: claiming removes it, so a duplicate READY transition, a
        // late callback from a superseded attempt, or a retry that re-reaches READY all find nothing
        // and start nothing. Exactly-once is a property of the claim, not of this call site's care.
        //
        // Only a transition OUT OF PREPARATION resumes. Reaching READY from IDLE is an ordinary warm
        // runtime settling, and auto-starting there would make page navigation begin a recording —
        // which the contract forbids outright.
        const resumingFromPreparation = newState === 'READY' && previousState !== newState && (
            previousState === 'DOWNLOAD_REQUIRED' || previousState === 'ENGINE_INITIALIZING'
        );

        // A terminal state retires the wish — but WHOSE wish depends on who got here.
        //
        // #1419: this comment used to read "any terminal or torn-down state retires the wish", and
        // the code matched it. That is exactly what correction 4 forbids for a failure: attempt A
        // failing must not retire successor B. The distinction is carried by `intentToken`:
        //
        //   token present  → an ATTEMPT ended. Retire that attempt only; a newer one is untouched.
        //   token absent   → a genuine RUNTIME teardown (hard reset, route exit, logout). Retiring
        //                    whatever is pending is correct there, because the engine is going away
        //                    and no attempt can survive it.
        //
        // So `TERMINATED` and the failure states can keep sharing this expression: the semantics are
        // not carried by the state name, they are carried by whether a caller claimed ownership.
        if (newState === 'TERMINATED' || newState === 'FAILED' || newState === 'FAILED_VISIBLE') {
            // Rejects the original caller through the intent's settlement, so a resumed permission,
            // init or start failure surfaces where the click was made instead of vanishing.
            //
            // #1419 — SCOPED TO THE FAILING ATTEMPT. Unscoped, a FAILED arriving late from attempt A
            // retired whichever intent was current — cancelling successor B, which the user had just
            // asked for, with no visible cause. `retireRecordingIntent` already refuses a token that
            // is not the pending one; the defect was this call site declining to name one.
            retireRecordingIntent(
                newState === 'TERMINATED' ? 'teardown' : 'acquisition_failed',
                intentToken,
            );
        } else if (newState === 'RECORDING') {
            // THE RECORDING AUTHORITY. This is the only place the caller's promise resolves, so
            // `session_started` cannot be pushed before a recording genuinely exists. Retiring here
            // also covers the WARM path, where the intent is minted and recording begins without ever
            // passing through preparation.
            //
            // #1419 — A SUCCESS SETTLES ITS OWN ATTEMPT AND NO OTHER. This read `pendingRecordingIntent()`
            // — whatever was pending — so if A finally reached RECORDING after B had superseded it,
            // A's success resolved B's promise and stamped B's attribution onto A's audio. The caller
            // that gets told "your recording started" must be the caller whose click started it.
            const honoured = pendingRecordingIntent();
            const ownsThisTransition = honoured !== null
                && (intentToken === undefined || honoured.token === intentToken);
            if (honoured && ownsThisTransition) {
                retireRecordingIntent('started', honoured.token);
                honoured.settlement?.resolve();
            }
        }

        this.syncProvider(this.lifecycleVersion);

        // #1033 (B): a terminal failure of a recording that BEGAN must never leave the user locked with no
        // recovery. Guarantee an actionable resolution (arm a full-save retry from recoverable work, or unlock
        // if there is nothing to save). Runs for FAILED/FAILED_VISIBLE/TERMINATED; a no-op when a specific
        // retry op is already stashed or the recording never began.
        if (newState === 'FAILED' || newState === 'FAILED_VISIBLE' || newState === 'TERMINATED') {
            this.ensurePostStartFailureIsActionable();
        }

        // #1419 — THE ENGINE STAYS LOCKED FOR AS LONG AS AN ATTEMPT OWNS IT.
        //
        // Evaluated here, AFTER the retire/claim above, so it reads the settled truth: an intent still
        // pending means an attempt is mid-flight — including the whole cold preparation interval,
        // which is exactly when the old unconditional release opened the window. Once the attempt
        // settles (claimed into RECORDING, or retired for any reason) nothing owns the engine and the
        // lock lifts on its own. No separate unlock path can now drift from the lock path, because
        // there is only one expression.
        this.engineSelectionIntentLocked = pendingRecordingIntent() !== null;
        // `syncProvider` runs before the post-transition attempt ownership above is reconciled. Republish
        // the settled predicate so a pre-recording failure cannot leave the UI locked merely because the
        // synchronous Start bridge was still true during the earlier projection.
        this.publishLockState();

        logger.info({ from: previousState, to: newState }, '[SpeechRuntimeController] ⚡ Transition');
        const store = useSessionStore.getState();
        if (newState === 'FAILED_VISIBLE') {
            logger.warn({
                source: 'SpeechRuntimeController',
                from: previousState,
                to: 'FAILED_VISIBLE',
                reason: error?.message ?? null,
                mode: this.service?.getMode?.() ?? this.policy?.preferredMode ?? null,
                hasService: Boolean(this.service),
                serviceState: this.service?.getState?.() ?? null,
                sessionId: this.sessionId,
                transcriptLength: this.getStoreTranscriptLength(),
                lifecycleVersion: this.lifecycleVersion,
                tokenVersion: token?.version ?? null,
            }, '[RECORDING_LIFECYCLE_FAIL]');
        }

        const isExitTransition =
            newState === 'IDLE' ||
            newState === 'READY' ||
            newState === 'TERMINATED';

        const wasActive =
            previousState === 'RECORDING' ||
            previousState === 'ENGINE_INITIALIZING' ||
            previousState === 'INITIATING' ||
            previousState === 'STOPPING' ||
            previousState === 'FAILED' ||
            previousState === 'FAILED_VISIBLE';

        this.lock.updateState(newState);

        /**
         * #1314 C6's legacy clear, NOW OWNER-SCOPED. #1431 P1.
         *
         * C6 exists because no stop path may leave `isTranscriptFinalizing` latched true after the
         * controller rests — the stale-banner "stuck session" defect. It achieved that by clearing
         * UNCONDITIONALLY here, with no owner check at all, and that unconditional clear is itself a
         * defect once a latch has an owner.
         *
         * `isTranscriptFinalizing` is the authoritative start guard in `useSessionLifecycle`: while it
         * is true the record control is disabled. Any unscoped terminal transition reaching this line
         * while an owning stop is still persisting switched off that guard and admitted the next
         * recording, which then discarded the owner's frozen transcript. Two separate producers of an
         * unscoped `transition('FAILED')` have now been found — a late heartbeat failure and a
         * producer-integrity teardown — and each was closed at its own call site while this line went on
         * accepting the next one. It is the single point they all pass through, so the rule belongs here.
         *
         * WHAT IS PRESERVED: with NO finalizing owner, behaviour is exactly C6's — the latch is cleared
         * and ordinary no-owner failure recovery is untouched. That is the case C6 was written for.
         *
         * WHAT CHANGES: while an owner EXISTS, release belongs solely to `releaseFinalizingIfOwner()`,
         * which every stop path already calls with its captured `StopAuthority` — lifecycle version,
         * service generation and service identity, all strict. A transition arriving here carries no
         * such authority and cannot prove it is the owner, so it does not get to release one. The
         * 4-minute finalization safety timeout remains the backstop, unchanged.
         */
        if (
            newState === 'READY' ||
            newState === 'IDLE' ||
            newState === 'TERMINATED' ||
            newState === 'FAILED' ||
            newState === 'FAILED_VISIBLE'
        ) {
            if (this.finalizingOwner === null) {
                if (store.isTranscriptFinalizing) store.setTranscriptFinalizing(false);
                this.finalizingOwnerVersion = null;
            } else {
                // The owner is still persisting. Leaving the latch armed keeps the record control
                // disabled, which is what stops a successor from clearing the owner's frozen transcript.
                pushNativeRuntimeTrace('controller_terminal_latch_release_deferred_to_owner', {
                    newState,
                    armedByVersion: this.finalizingOwnerVersion,
                });
            }
        }

        if (isExitTransition) {
            const currentStatus = store.sttStatus;
            const shouldPreserveActionableError =
                newState === 'TERMINATED' &&
                this.isActionableStartError(currentStatus);

            store.setActiveEngine(null);
            if (!shouldPreserveActionableError) {
                store.setSTTStatus({ type: 'idle', message: 'Ready to record' });
            }

            if (wasActive) {
                store.stopSession();
                if (shouldPreserveActionableError) {
                    store.setSTTStatus(currentStatus);
                }
                if (newState === 'TERMINATED') {
                    await this.service?.destroy();
                    this.sessionId = null;
                }
            }
        }

        if (newState === 'RECORDING') {
            store.setSTTStatus({ type: 'recording', message: 'Recording active' });
            // #1258 C10 (PM 6205858358) — capture is live only on the CURRENT Private engine's own real-frame readiness, which
            // can arrive before this transition (remembered in `engineReportedRealFrames`) or after it (`handleStatusChange`).
            // An FSM state is not proof of capture: a missing, unknown or non-Private service stays NOT live.
            store.setCaptureLive(this.service?.getMode() === 'private' && this.engineReportedRealFrames);
        } else {
            // Leaving RECORDING (or entering any start/stop phase) ends live capture for this take.
            store.setCaptureLive(false);
            // The latch survives ONLY across ENGINE_INITIALIZING, where a same-attempt real-frame signal may legitimately
            // arrive before RECORDING. Every other state — a new Start (INITIATING), Stop, failure, reset, idle — clears it.
            if (newState !== 'ENGINE_INITIALIZING') { this.engineReportedRealFrames = false; useSessionStore.setState({ micNoSound: false }); }
            // A take that has stopped, failed or been torn down is no longer starting: the honest wait never outlives it.
            if (newState === 'STOPPING' || newState === 'FAILED' || newState === 'FAILED_VISIBLE' || newState === 'TERMINATED') {
                store.setStartupWaitStartedAt(null);
            }
        }

        if (newState === 'RECORDING' || newState === 'ENGINE_INITIALIZING' || newState === 'INITIATING') {
            this.stopIdleTimer();
        } else if (newState === 'IDLE' || newState === 'READY') {
            this.startIdleTimer();
        }

        store.setRuntimeState(newState);

        if (resumingFromPreparation) {
            const resumed = claimRecordingIntent();
            if (resumed) {
                pushNativeRuntimeTrace('controller_start_resumed_after_preparation', {
                    recordingId: resumed.recordingId, intentToken: resumed.token,
                });
                // Deliberately not awaited: `transition` is called from inside the lifecycle queue,
                // and `startRecording` enqueues. Awaiting here would deadlock the queue behind itself.
                // #1476 PM RETURN on 040da46a: a cold download can outlast the account lease window, and another device
                // may have taken over meanwhile. Revalidate the lease BEFORE resuming the held Start; a lost lease
                // refuses the resume with its truthful reason instead of starting a second engine.
                // PM RETURN on 54576db9: fail closed — a lease the server cannot confirm refuses the resume too.
                void (async () => {
                    const confirmation = await confirmTakeLease();
                    if (confirmation !== 'held') {
                        const message = confirmation === 'revoked' ? LEASE_NOT_HELD_MESSAGE : LEASE_UNCONFIRMED_MESSAGE;
                        pushNativeRuntimeTrace('controller_resume_refused_lease_lost', {
                            recordingId: resumed.recordingId, intentToken: resumed.token, confirmation,
                        });
                        // Same end as every other refused resumed start: truthful status, the click settled, and the
                        // engine-selection lock released so nothing stays locked behind a take that will not happen.
                        useSessionStore.getState().setSTTStatus({ type: 'error', message });
                        resumed.settlement?.reject(new Error(message));
                        this.releaseRefusedStartLock();
                        return;
                    }
                    void this.startRecording(resumed.policy ?? undefined, [...resumed.userWords], true, resumed.settlement, resumed.practiceCue);
                })();
            }
        }

        if (newState === 'FAILED') {
            this.commandQueue = Promise.resolve();
            if (error) {
                const rawMessage = error.message || '';
                const micIssue = micAccessIssue(error);
                const isMicPermissionError = /permission|not-allowed|service-not-allowed|microphone|mic/i.test(rawMessage);
                // Copy handleError already chose (a missing or busy mic mentions "microphone") is kept as it is.
                const displayMessage = micIssue ? MIC_ACCESS_MESSAGES[micIssue]
                    : isMicAccessMessage(rawMessage) ? rawMessage
                    : isMicPermissionError ? MIC_BLOCKED_MESSAGE
                    : rawMessage;
                // A server usage refusal is shown in words, never as the internal "Usage limit exceeded: <code>".
                const refusedReason = usageRefusalReason(error);
                store.setSTTStatus(refusedReason !== null
                    ? { type: 'error', ...refusedTakeStatus(refusedReason) }
                    : { type: 'error', message: displayMessage });
            }
            // #1258: never close a take whose full save is still recoverable (see holdsRecoverableSave).
            if (this.sessionId && !this.holdsRecoverableSave(this.sessionId)) {
                // Ensure this is properly tracked or caught
                completeSession(this.sessionId, {
                    status: 'failed',
                    duration: 0,
                    reason: 'Controller transitioned to FAILED state'
                }).catch((completeError) => {
                    logger.warn({
                        completeError,
                        sessionId: this.sessionId,
                        state: this.state,
                    }, '[SpeechRuntimeController] Failed to mark session failed after FAILED transition');
                });
            }
            // #1419 — THE ESCALATION BELONGS TO THE SAME ATTEMPT.
            //
            // `transition()` re-enters itself here, and this call forwarded no intent token. So a
            // correctly-scoped FAILED for attempt A immediately escalated to FAILED_VISIBLE as an
            // ANONYMOUS transition, which then retired whichever intent was pending — successor B.
            // Scoping the first hop and not the second scopes nothing: the second hop is where the
            // damage landed, and it looked like a defect on an unnamed path.
            await this.transition('FAILED_VISIBLE', error, token, intentToken);
        }

        if (newState === 'FAILED_VISIBLE') {
            setTimeout(() => {
                void this.enqueue(async (t) => {
                    if (this.state === 'FAILED_VISIBLE' || this.state === 'FAILED') {
                        // Same reasoning: this teardown is the tail of ONE attempt's failure, not a
                        // runtime-wide teardown, so it retires that attempt and no other.
                        await this.transition('TERMINATED', undefined, t, intentToken);
                    }
                });
            }, this.VISIBLE_HOLD_DURATION_MS);
        }

        if (newState === 'RECORDING' && previousState !== 'RECORDING') {
            this.recordingProgressMode = this.snapshotProgressModeAtRecordingBoundary();
            this.recordingLogin = currentLogin();
            store.startSession();
            // PO 2026-11-30 — the review of this take is labelled by the mode locked HERE, never by whatever the
            // user chooses for the next take (Focus Points requires points, as the review always has).
            const lockedMode = this.recordingProgressMode;
            store.setReviewedTakeProduct(lockedMode.mode === 'focus_points' && (lockedMode.brief.points?.length ?? 0) > 0 ? 'focus_points' : 'open_mic');
        }

        this.syncProvider(this.lifecycleVersion);
    }

    private canTransitionToRecording(): boolean {
        return this.isEngineReady && this.isEmissionsSafe;
    }

    /**
     * #1431 — may THIS caller publish the controller's RECORDING state?
     *
     * Two legitimate authorities, one for each side of the intent handoff, and nothing else:
     *
     *   BEFORE the claim — the token is the current pending intent. No attempt has been accepted yet, so
     *   the pending intent is the only thing that separates this click from a successor's.
     *
     *   AFTER the claim — the token is the accepted owner of the CURRENT attempt, and every other term
     *   of that attempt still holds: same lifecycle, same recording, same service generation, and the
     *   service itself confirming RECORDING. A superseded attempt fails at least one of these, so it
     *   cannot transition, resolve, or start anything belonging to its successor.
     *
     * The service-state term is what makes a false success impossible: a `startTranscription` that
     * returns without the service entering RECORDING cannot publish a recording that is not happening.
     */
    private mayPublishRecording(intentToken?: string): boolean {
        if (!intentToken) return false;
        if (!this.canTransitionToRecording()) return false;

        /**
         * THE SERVICE MUST CONFIRM, ON EVERY ROUTE INTO THIS DECISION.
         *
         * `checkRecordingInvariant` is reachable from `handleReady()` as well as from the start path, and
         * on a warm take `isEngineReady` and `isEmissionsSafe` are still true from the previous
         * recording. Gating only the start-path call therefore established nothing: a callback could
         * still publish RECORDING, resolve the Start intent and open the store session while the
         * controller was merely INITIATING, and a later start failure cannot retract a success already
         * reported. Publishing RECORDING is a claim about the SERVICE, so the service is asked here —
         * once, for both authorities below.
         */
        const confirmsRecording = (candidate: TranscriptionService | null): boolean => {
            if (!candidate) return false;
            const state = typeof candidate.getState === 'function'
                ? candidate.getState()
                : (candidate.fsm?.is('RECORDING') ? 'RECORDING' : 'UNKNOWN');
            return state === 'RECORDING';
        };

        // Before the claim: the pending intent is the only thing separating this click from a
        // successor's — but it still may not speak for a service that is not recording.
        if (isCurrentIntent(intentToken)) return confirmsRecording(this.service);

        // After the claim: the accepted attempt tuple, in full.
        const accepted = this.acceptedAttempt;
        if (!accepted) return false;
        if (accepted.intentToken !== intentToken) return false;
        if (accepted.lifecycleVersion !== this.lifecycleVersion) return false;
        if (accepted.recordingId !== this.currentRecordingId) return false;
        if (accepted.serviceGeneration !== this.serviceGeneration) return false;
        if (accepted.service !== this.service) return false;
        return confirmsRecording(accepted.service);
    }

    public confirmSubscriberHandshake(): void {
        const readiness = useReadinessStore.getState();
        this.isSubscriberReady = true;

        if (this.isEngineReady) {
            readiness.setAppState('READY');
            syncSTTReady(true);
        }

        this.flushQueues();

        if (ENV.isE2E) {
            setTimeout(() => {
                if (this.emissionQueue.length > 0) {
                    this.flushQueues();
                }
            }, 100);
        }

        void this.checkRecordingInvariant();
    }

    private async checkRecordingInvariant(
        token?: LifecycleToken,
        intentToken: string | undefined = pendingRecordingIntent()?.token,
    ) {
        if (this.canTransitionToRecording() && (this.state === 'INITIATING' || this.state === 'ENGINE_INITIALIZING')) {
            await this.transition('RECORDING', undefined, token, intentToken);
        }
    }

    private handleTranscriptUpdate(data: TranscriptUpdate) {
        pushTranscriptLifecycleTrace('controller:receive', {
            type: data.transcript.final ? 'final' : 'partial',
            textLength: (data.transcript.final || data.transcript.partial || '').length,
            preview: (data.transcript.final || data.transcript.partial || '').slice(0, 80),
        });
        // Keep the visible transcript store current even if the React subscriber
        // temporarily detaches/remounts during long idle or recognition restart
        // windows. Callback delivery can wait; user-visible text should not.
        this.pushTranscriptToStore(data);
        // J3.b: a flag-only update (the engine's live-text gap with no text) only latches the take's notice through
        // the guarded store path above. It carries no transcript, so subscribers and the transcript pulse never see it.
        if (!data.transcript.final && !data.transcript.partial && data.transcript.liveTextIncomplete === true) return;
        // J3.b overlap marker pass: the store keeps it apart for the Focus rail; subscribers, the pulse and every
        // transcript consumer never see it.
        if (!data.transcript.final && !data.transcript.partial && (typeof data.transcript.focusDetectionText === 'string' || data.transcript.focusCut)) return;

        if (this.isSubscriberReady) {
            this.subscriberCallbacks.onTranscriptUpdate?.(data);
            this.emitTranscriptPulse(data);
        } else {
            this.emissionQueue.push(data);
        }
    }

    private handleHistoryUpdate(history: HistorySegment[]) {
        if (this.isSubscriberReady) {
            queueMicrotask(() => {
                useSessionStore.getState().setHistory(history);
                this.subscriberCallbacks.onHistoryUpdate?.(history);
            });
        } else {
            this.historyQueue.push(history);
        }
    }

    private handleError(error: Error, sourceGeneration: number = this.serviceGeneration): void {
        // #1431 — callbacks outlive services. Ignore a queued error from a destroyed/replaced service
        // before it can overwrite the replacement generation's status or lifecycle state.
        if (sourceGeneration !== this.serviceGeneration) return;

        const store = useSessionStore.getState();
        const rawMessage = error.message || '';
        const isMicPermissionError = /permission|not-allowed|service-not-allowed|microphone|mic/i.test(rawMessage);
        const micIssue = micAccessIssue(error);
        const displayMessage = micIssue ? MIC_ACCESS_MESSAGES[micIssue]
            : isMicPermissionError ? MIC_BLOCKED_MESSAGE
            : rawMessage;

        if (store.sttStatus?.type === 'recording' && !isMicPermissionError) {
            logger.warn({ error: error.message }, '[SpeechRuntimeController] handleError suppressed — recording is active');
            return; // fallback recovery in progress — don't overwrite
        }

        syncSTTReady(false);
        store.setSTTStatus({ type: 'error', message: displayMessage });

        void this.enqueue(async (token) => {
            // #1258: an engine-reported message is not authored text, so the code is tagged here, at its source — from the
            // engine's own error (its browser name, then a strict permission vocabulary), not the display heuristic above.
            await this.transition('FAILED', withFailureCode(new Error(displayMessage), engineFailureCode(error)), token);
        });
    }

    /**
     * #1431 P2 — a LATE `onReady` must not arm a watchdog for a take that is finishing or gone.
     *
     * The stop captures the watchdog version it owns at stop entry and clears exactly that one. That
     * is correct only while the captured version stays the newest thing A can produce — and it did
     * not: A's engine can emit `onReady` during STOPPING, arming a NEW watchdog with a NEW version
     * after the capture. The scoped clear then misses it, so A's watchdog outlives A and can fire
     * recovery against whatever take is current.
     *
     * Readiness is therefore bound to the accepted take: no arming while STOPPING, and none from a
     * service or generation that is no longer current. `setEngineReady` still runs, because engine
     * readiness is a fact about the engine and the successor's start path reads it.
     *
     * WHICH CHECK DOES THE WORK: the STOPPING one. A stale GENERATION is already refused upstream by
     * the generation-bound callback wrapper, so `onReady` from a detached service never arrives here
     * at all — but during A's OWN stop A's generation is still current (it bumps at detach, in the
     * terminal), so the wrapper passes it through and only the state check stops the rearm. The
     * generation/service terms are kept for the direct callers, and because a wrapper that stops
     * refusing should not silently re-open this.
     */
    private handleReady(sourceGeneration: number = this.serviceGeneration, sourceService: TranscriptionService | null = this.service) {
        this.setEngineReady(true);
        const stale = sourceGeneration !== this.serviceGeneration
            || (sourceService !== null && this.service !== null && sourceService !== this.service);
        const finishing = this.state === 'STOPPING' || this.state === 'TERMINATED';
        if (this.service && !stale && !finishing) {
            this.startWatchdog(this.service);
        } else if (stale || finishing) {
            pushNativeRuntimeTrace('controller_ready_watchdog_refused', {
                sourceGeneration,
                liveGeneration: this.serviceGeneration,
                state: this.state,
            });
        }
        void this.checkRecordingInvariant();
    }

    private pendingModelProgress: number | null = null;
    /** Which service generation last wrote `pendingModelProgress`. The slot is shared; the value is not. */
    private pendingModelProgressGeneration: number | null = null;
    private modelProgressFlushScheduled = false;

    // Coalesce model-load PROGRESS events. A large base.en download — amplified by multiple
    // worker progress streams during init — fires a rapid burst; pushing each one straight to
    // the store floods React with synchronous re-renders and trips "Maximum update depth
    // exceeded" during DOWNLOAD_REQUIRED->ENGINE_INITIALIZING. We keep only the LATEST value and
    // flush at most once per animation frame, so a burst can never storm the renderer.
    // (SELFHOST-MODELS-MAXDEPTH — fixes the progress-flood render storm.)
    private handleModelLoadProgress(progress: number | null) {
        this.pendingModelProgress = progress;
        this.pendingModelProgressGeneration = this.serviceGeneration;
        if (this.modelProgressFlushScheduled) return;
        this.modelProgressFlushScheduled = true;

        /**
         * #1431 P2 — the generation wrapper ends when the callback returns, and this flush runs a
         * frame LATER. A's queued progress could therefore land after B was accepted, writing A's
         * download percentage into B's store and calling B's subscriber with it — the user watching a
         * fresh take see a stale bar move.
         *
         * Captured at SCHEDULE time and rechecked inside the flush, because that is the only pair of
         * points where the difference is observable.
         */
        const scheduledGeneration = this.serviceGeneration;
        const scheduledService = this.service;

        const flush = () => {
            this.modelProgressFlushScheduled = false;
            if (scheduledGeneration !== this.serviceGeneration
                || (scheduledService !== null && this.service !== null && scheduledService !== this.service)) {
                pushNativeRuntimeTrace('controller_model_progress_flush_refused', {
                    scheduledGeneration,
                    liveGeneration: this.serviceGeneration,
                });
                /**
                 * REFUSING IS NOT ENOUGH, AND NEITHER IS BLINDLY RE-SCHEDULING.
                 *
                 * `pendingModelProgress` and the scheduled flag are shared; the VALUE in the slot is
                 * not. Two different things can be true when a stale flush arrives:
                 *
                 *   - the slot still holds A's percentage. Re-scheduling would publish A's number
                 *     into B's store a frame later — the same leak, one hop removed. Discard it.
                 *   - B has since written its own percentage into the slot, and was refused a flush of
                 *     its own because one was already scheduled. Returning here would clear the flag
                 *     and throw away the only flush B was going to get, so B's download bar stops
                 *     moving. Re-schedule that one.
                 *
                 * The generation that wrote the slot is what tells them apart.
                 */
                if (this.pendingModelProgressGeneration === this.serviceGeneration) {
                    this.scheduleModelProgressFlush();
                } else {
                    this.pendingModelProgress = null;
                    this.pendingModelProgressGeneration = null;
                }
                return;
            }
            const value = this.pendingModelProgress;
            useSessionStore.getState().setModelLoadingProgress(value);
            this.subscriberCallbacks.onModelLoadProgress?.(value);
        };

        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(flush);
        } else {
            setTimeout(flush, 0);
        }
    }

    /** Re-arms a coalesced flush for the CURRENT owner's own pending value after a stale one was refused. */
    private scheduleModelProgressFlush(): void {
        const pending = this.pendingModelProgress;
        this.modelProgressFlushScheduled = false;
        this.handleModelLoadProgress(pending);
    }

    private isModeAllowedByCurrentPolicy(mode: TranscriptionMode | null): boolean {
        if (!mode || !this.policy) {
            return true;
        }
        // #1320: defer to the authoritative policy helper — never read `allowNative` for a mode decision.
        return isModeAllowed(mode, this.policy);
    }

    /**
     * #1033 (2) — PRODUCER-INTEGRITY FAILURE. The service reported an engine different from the one latched
     * for this recording, so the transcript may already mix two producers. Fail closed and honestly:
     *  1. mark the producer as compromised so finalization can NEVER mark this row `verified`;
     *  2. stop the engine safely (best-effort) and leave the recording UNRESOLVED so it stays locked;
     *  3. preserve the recoverable transcript and arm the correct recovery op (initial-save or full-save)
     *     with `attribution_status = 'unverified'`;
     *  4. surface an actionable error — never keep claiming the latched engine is still producing.
     */
    /**
     * #1431 — THE TEARDOWN IS ASYNCHRONOUS, SO ITS OWNERSHIP MUST BE RECHECKED.
     *
     * The callback that reaches here is generation-bound at entry, which only establishes that A was
     * current when it was CALLED. `stopTranscription()` below is a real suspension point, and a reset can
     * replace A while it is pending — after which the remaining lines mark `recordingStartedUnresolved`,
     * arm recovery, and perform an UNSCOPED transition to FAILED. All three would land on successor B:
     * B's take marked unresolved and failed because A's engine changed identity.
     *
     * The generation and lifecycle are captured at entry and asked again after the await. Everything
     * before the await is A's own bookkeeping and its own status message, which is correct to run
     * regardless — it is the shared mutations afterwards that must belong to us.
     */
    private async failProducerIntegrity(reportedMode: TranscriptionMode | null): Promise<void> {
        const generation = this.serviceGeneration;
        const lifecycle = this.lifecycleVersion;
        const stillOurs = () => this.serviceGeneration === generation && this.lifecycleVersion === lifecycle;

        this.producerIntegrityCompromised = true;
        pushNativeRuntimeTrace('controller_producer_integrity_failure', {
            latched: this.recordingEngineMode,
            reported: reportedMode ?? null,
        });
        useSessionStore.getState().setSTTStatus({
            type: 'error',
            message: 'Recording stopped: the transcription engine changed unexpectedly.',
            detail: 'Your transcript was kept and can be saved, but its engine could not be verified.',
        });
        // Stop the engine so it cannot keep producing under a second identity. Best-effort: teardown failure
        // must not prevent the recovery arming below.
        try {
            await this.service?.stopTranscription?.();
        } catch (e) {
            logger.warn({ e }, '[controller] producer-integrity stop failed (continuing to arm recovery) (#1033 2)');
        }
        // A successor took over while the stop was pending: the recording this teardown belongs to is no
        // longer the one on screen. Marking unresolved, arming recovery or transitioning FAILED now would
        // apply A's failure to B's take.
        if (!stillOurs()) {
            pushNativeRuntimeTrace('controller_producer_integrity_superseded', { reported: reportedMode ?? null });
            return;
        }
        // The recording BEGAN, so it stays unresolved/locked; arm the actionable recovery for its transcript.
        this.recordingStartedUnresolved = true;
        this.ensurePostStartFailureIsActionable();
        await this.transition('FAILED', new Error('PRODUCER_INTEGRITY_ENGINE_CHANGED'));
    }

    private handleModeChange(mode: TranscriptionMode | null) {
        const store = useSessionStore.getState();
        const isActiveSessionTransition = ['INITIATING', 'RECORDING', 'STOPPING'].includes(this.state);

        if (!isActiveSessionTransition && mode !== store.sttMode) {
            logger.info({
                mode,
                selectedMode: store.sttMode,
                controllerState: this.state,
            }, '[SpeechRuntimeController] Ignoring idle warm-up mode callback');
            return;
        }

        // #1033 (2/4): one recording = one engine. Once the producer is LATCHED, a service callback reporting a
        // DIFFERENT mode means the SERVICE MAY ACTUALLY HAVE SWITCHED ENGINES — the transcript could already
        // contain two producers. Merely ignoring the callback and repainting the old label would leave the UI
        // claiming an engine that is no longer producing. This is a FATAL producer-integrity event: terminate
        // the recording safely, preserve the recoverable transcript, arm the correct recovery, and force the
        // attribution to `unverified` (a mixed-engine row can NEVER be marked verified).
        // #1033 (2): once this recording is already compromised/terminal, further mismatched callbacks are
        // STALE — ignore them entirely (no second teardown, no state mutation, no DB action).
        if (this.producerIntegrityCompromised) {
            logger.warn({ reportedMode: mode, state: this.state }, '[SpeechRuntimeController] Ignoring stale mode callback after producer-integrity failure (#1033 2)');
            return;
        }

        if (this.recordingEngineMode && mode !== this.recordingEngineMode) {
            logger.error({
                reportedMode: mode,
                latchedMode: this.recordingEngineMode,
                controllerState: this.state,
                sessionId: this.sessionId,
            }, '[SpeechRuntimeController] PRODUCER INTEGRITY FAILURE — service reported a different engine mid-recording (#1033 2)');
            // Start the teardown ONCE. Repeated/concurrent duplicate callbacks reuse the SAME promise and
            // perform no second stop, transition, recovery mutation, or DB action. The handle is retained
            // (not cleared here) so post-completion stale callbacks are inert too; it is cleared only at the
            // next recording boundary.
            if (!this.producerIntegrityTeardown) {
                this.producerIntegrityTeardown = this.failProducerIntegrity(mode)
                    .catch((e) => { logger.warn({ e }, '[controller] producer-integrity teardown error (#1033 2)'); });
            }
            return;
        }

        if (!this.isModeAllowedByCurrentPolicy(mode)) {
            const fallbackMode = this.policy?.preferredMode ?? 'private';
            logger.warn({
                mode,
                fallbackMode,
                policy: this.policy?.executionIntent,
            }, '[SpeechRuntimeController] Ignoring stale disallowed mode callback');
            store.setSTTMode(fallbackMode);
            this.subscriberCallbacks.onModeChange?.(fallbackMode);
            return;
        }

        store.setSTTMode(mode);
        this.subscriberCallbacks.onModeChange?.(mode);
    }

    private handleStatusChange(status: SttStatus) {
        // The no-sound notice is about a take that has not begun: it never takes a live recording back.
        if (status.type === 'warming' && status.noSound && this.engineReportedRealFrames) return;
        // #1258 C10 — the Private engine's real-frame readiness, per #891: `warming` until stable microphone frames arrive,
        // then `recording`. Published so every live indicator waits for real capture, not for the FSM state.
        if (status.type === 'warming') {
            this.engineReportedRealFrames = false;
            useSessionStore.getState().setCaptureLive(false);
            useSessionStore.setState({ micNoSound: status.noSound === true });
        }
        if (status.type === 'recording' && this.service?.getMode() === 'private') {
            this.engineReportedRealFrames = true;
            if (this.state === 'RECORDING') useSessionStore.getState().setCaptureLive(true);
            useSessionStore.setState({ micNoSound: false });
        }
        if (status.type === 'initializing') {
            this.setEngineReady(false);
        }
        if (status.type === 'ready') {
            this.setEngineReady(true);
            // #1415 — PREPARATION HAS COMPLETED, AND NOTHING USED TO SAY SO.
            //
            // The controller parks itself in DOWNLOAD_REQUIRED while the model downloads. The engine
            // reporting `ready` is the completion authority Production already uses — but this handler
            // only ever set a FLAG, so the controller's own state never left DOWNLOAD_REQUIRED and the
            // retained intent waited on a transition that never came. That is the second half of the
            // same defect: the intent survived, and nothing ever resumed it.
            //
            // Gated on a pending intent so a user who merely downloaded the model — the existing
            // download button, with no recording asked for — is unaffected. Readiness on its own must
            // never begin a recording.
            if (this.state === 'DOWNLOAD_REQUIRED' && pendingRecordingIntent()) {
                void this.transition('READY');
            }
        }
        this.emitPrivateSetupStatus(status.type);
        // P0.2: surface engine-originated local finalization status to the store so
        // the UI shows "Processing speech locally…" during STOPPING instead of the
        // stale "Recording active". Scoped to informational status while a session
        // is stopping/active; engine ready/recording/error remain owned by the
        // lifecycle transitions, so this does not disturb the status machine.
        if (status.type === 'info' && (this.state === 'STOPPING' || this.state === 'RECORDING')) {
            useSessionStore.getState().setSTTStatus(status);
        }
        this.subscriberCallbacks.onStatusChange?.(status);
    }

    private handleAudioData(data: Float32Array) {
        this.subscriberCallbacks.onAudioData?.(data);
    }

    private resetAnalysisStateForNewRecording(): void {
        const store = useSessionStore.getState();
        // #1033: drop the resolved Private arm at the recording boundary so a prior Private recording
        // can never verify a later Browser/Cloud/Private row (re-latched on the next Private resolve).
        this.resolvedPrivateEngineVersion = null;
        this.resolvedPrivateEngineSessionId = null;
        // #1033 (4): a NEW recording is starting — drop the previous recording's producer latch so it cannot
        // leak across recordings. The new latch is set only once this start actually reaches RECORDING.
        // The integrity flag is cleared HERE (a recording boundary), never at resolution, so it survives
        // through finalization and keeps a compromised recording from ever being marked verified.
        this.recordingEngineMode = null;
        this.producerIntegrityCompromised = false;
        this.producerIntegrityTeardown = null;
        this.resetTranscriptLifecycle();
        store.updateTranscript('', '');
        // J3.b: the live-text-incomplete notice belongs to one take; a new recording starts without it.
        useSessionStore.setState({ liveTextIncomplete: false, liveHeardSeconds: null, focusDetectionTexts: [], focusCuts: [] });
        /**
         * #1431 P1 — THE THIRD WRITER. A NEW RECORDING MAY NOT REAP A LIVE OWNER'S STATE.
         *
         * `isTranscriptFinalizing` has three writers of `false`: `releaseFinalizingIfOwner()`, the
         * terminal reducer branch, and this one. Owner-scoping the first two left this one clearing
         * BOTH the latch and the frozen transcript unconditionally, with no owner check — so the claim
         * in those two comments, that release belongs solely to `releaseFinalizingIfOwner()`, was still
         * untrue. This is the third time on this lane that I closed the door that was named and left
         * another open.
         *
         * The reachable path is not hypothetical and does not need a race with an outside caller:
         * `transition()` fires `void this.startRecording(...)` on the `resumingFromPreparation` branch
         * about fifty lines after the reducer above deferred the latch release to its owner, and
         * `startRecording()` calls this reset before any fence. Only command-queue ordering separated
         * the deferral from the reap.
         *
         * It also left the two halves inconsistent: clearing the latch without clearing
         * `this.finalizingOwner` leaves an owner recorded for a latch that is already down, and every
         * later terminal transition then defers to an owner that will never release — the stuck banner,
         * reintroduced from the other side.
         *
         * So while an owner exists, this reset touches neither. The owning stop still holds both, and
         * `releaseFinalizingIfOwner()` remains the only path that hands them back.
         */
        if (this.finalizingOwner === null) {
            store.freezeTranscriptAtStop(null);
            store.setTranscriptFinalizing(false);
        } else {
            pushNativeRuntimeTrace('controller_new_recording_reset_preserved_owned_finalization', {
                armedByVersion: this.finalizingOwnerVersion,
                live: this.lifecycleVersion,
            });
        }
        store.updateFillerData({});
        // #1306 Option A: drop the prior take's terminal metric snapshot so it never lingers onto a new session.
        store.setFinalizedWordCount(null);
        store.setFinalizedFillerData(null);
        store.setFinalizedFillerCount(null);
        store.setFinalizedTranscriptIncomplete(false);
        store.setChunks([]);
        store.beginPauseTake();
        store.setElapsedTime(0);
        store.setSessionSaved(false);
    }

    private flushQueues() {
        while (this.emissionQueue.length > 0) {
            const data = this.emissionQueue.shift();
            if (data) {
                this.subscriberCallbacks.onTranscriptUpdate?.(data);
                this.emitTranscriptPulse(data);
            }
        }
        while (this.historyQueue.length > 0) {
            const history = this.historyQueue.shift();
            if (history) {
                queueMicrotask(() => {
                    useSessionStore.getState().setHistory(history);
                    this.subscriberCallbacks.onHistoryUpdate?.(history);
                });
            }
        }
    }

    private syncTranscriptLifecycleFromStore(): void {
        const { transcript } = useSessionStore.getState();
        const committedFinal = transcript.transcript.trim();
        const currentPartial = transcript.partial.trim();
        const visibleTranscript = getVisibleTranscriptText(transcript);

        this.transcriptLifecycle.committedFinal = committedFinal;
        this.transcriptLifecycle.currentPartial = currentPartial;
        this.transcriptLifecycle.visibleTranscript = visibleTranscript;
        if (hasMeaningfulTranscriptText(currentPartial)) {
            this.transcriptLifecycle.bestMeaningfulPartial = currentPartial;
        }
    }

    private resetTranscriptLifecycle(): void {
        this.transcriptLifecycle = createEmptyTranscriptLifecycleState();
    }

    /**
     * #1306 P1: purge the ephemeral live transcript from working-memory surfaces once metrics have been derived
     * and the session finalized. The live transcript is working memory ONLY; after finalization it must not
     * linger in the session store or the controller's transcript lifecycle (incl. selectedTranscriptForSave).
     * Metrics (fillerCounts / next_action / clarity) are held separately (finalizedAnalysis + the metrics-only
     * save payload), so clearing the raw text here never affects the save, a Retry Save, or the review reader.
     * Production diagnostics already carry lengths only (see pushNativeStoreTrace + the debug object), so the
     * dev/proof trace ring is intentionally left intact for test harnesses.
     */
    private purgeTranscriptWorkingMemory(): void {
        try {
            const store = useSessionStore.getState();
            store.updateTranscript('', '');
            store.setChunks([]);
        } catch { /* store may be torn down mid-teardown; best-effort */ }
        this.resetTranscriptLifecycle();
    }

    /** Names the take whose save is in flight, so only ITS recovery draft waits for the answer. */
    private publishFinishingTake(sessionId: string | null, ownerId: string | null): void {
        useSessionStore.setState({ finishingTake: sessionId && ownerId ? { sessionId, ownerId } : null });
    }

    private freezeTranscriptLifecycleAtStop(): string {
        this.syncTranscriptLifecycleFromStore();
        const frozen =
            this.transcriptLifecycle.visibleTranscript ||
            this.transcriptLifecycle.bestMeaningfulPartial ||
            this.transcriptLifecycle.currentPartial ||
            this.transcriptLifecycle.committedFinal;

        this.transcriptLifecycle.lastVisibleTranscriptAtStop = frozen || null;
        const store = useSessionStore.getState();
        store.freezeTranscriptAtStop(frozen || null);
        this.publishFinishingTake(this.sessionId, this.capturedUserId);
        store.setTranscriptFinalizing(true);
        // The take arming the latch owns it until it is cleared. See `finalizingOwnerVersion`.
        this.finalizingOwnerVersion = this.lifecycleVersion;
        this.finalizingOwner = {
            lifecycleVersion: this.lifecycleVersion,
            serviceGeneration: this.serviceGeneration,
            service: this.service,
        };
        return frozen;
    }

    private pushTranscriptToStore(data: TranscriptUpdate): void {
        const store = useSessionStore.getState();
        const currentTranscript = store.transcript.transcript;

        const pushNativeStoreTrace = (event: string, payload: Record<string, unknown> = {}) => {
            if (typeof window === 'undefined' || !window.__NATIVE_BROWSER_TRACE__) return;
            // #1306 P1: diagnostics retain only codes/numbers/LENGTHS — NEVER transcript text, in ANY build
            // (test/E2E/real-device artifacts are inside the privacy boundary too). The base carries lengths; any
            // transcript-bearing key (base + any passed in `payload`) is stripped below so no spoken prose ever
            // lands in the retained trace ring.
            const entry: Record<string, unknown> = {
                t: Number(performance.now().toFixed(1)),
                event,
                currentTranscriptLength: currentTranscript.length,
                partialLength: (data.transcript.partial ?? '').length,
                finalLength: (data.transcript.final ?? '').length,
                chunkCount: store.chunks.length,
                ...payload,
            };
            // #1306 P1: NEVER retain transcript text in a diagnostic trace, in any build — strip every
            // transcript-bearing key (base + any passed in `payload`). Lengths above are the only text signal.
            for (const k of ['currentTranscript', 'partial', 'final', 'preview', 'finalTranscript', 'newFullText', 'text', 'frozenAtStop']) {
                if (k in entry) delete entry[k];
            }
            window.__NATIVE_BROWSER_TRACE__.push(entry);
        };

        // 🛡️ USER_ID EMISSION GUARD: Ensure transcripts belong to the session starter
        const currentUserId = this.session?.user?.id;
        if (this.capturedUserId && currentUserId && currentUserId !== this.capturedUserId) {
            pushNativeStoreTrace('store_guard_user_mismatch', {
                expected: this.capturedUserId,
                actual: currentUserId,
            });
            logger.warn({
                expected: this.capturedUserId,
                actual: currentUserId
            }, '[SpeechRuntimeController] ABORTING EMISSION: userId mismatch');
            return;
        }

        pushNativeStoreTrace('store_received_update', {
            hasFinal: Boolean(data.transcript.final),
            hasPartial: Boolean(data.transcript.partial),
        });

        // J3.b: latch the live-text gap for the current take only. Updates outside RECORDING (a late update from a
        // stopped take, or one arriving before the next take's reset) never set it; only the reset clears it.
        if (data.transcript.liveTextIncomplete === true && this.state === 'RECORDING') {
            if (store.liveTextIncomplete !== true) useSessionStore.setState({ liveTextIncomplete: true });
        }
        if (typeof data.transcript.heardSeconds === 'number' && this.state === 'RECORDING') {
            useSessionStore.setState({ liveHeardSeconds: data.transcript.heardSeconds });
        }
        // J3.b overlap marker pass: the current take's detection texts, for the Focus rail's matcher only. Never
        // merged into the transcript or chunks; outside RECORDING it is dropped; the take reset clears it.
        if (!data.transcript.final && !data.transcript.partial && typeof data.transcript.focusDetectionText === 'string') {
            const text = data.transcript.focusDetectionText.trim();
            if (text && this.state === 'RECORDING') {
                useSessionStore.setState({ focusDetectionTexts: [...(store.focusDetectionTexts ?? []), text] });
            }
            pushNativeStoreTrace('store_focus_detection', { detectionLength: text.length });
            return;
        }

        // The two latest cuts, for the live meaning check only. A meaning pass can still be busy when both arrive.
        // The engine alone decides whether each audio cut is still fresh enough to reread when asked.
        if (!data.transcript.final && !data.transcript.partial && data.transcript.focusCut) {
            const cut = data.transcript.focusCut;
            const latest = store.focusCuts?.slice(-1)[0];
            if (this.state === 'RECORDING' && (latest === undefined || cut.id > latest.id)) {
                useSessionStore.setState({ focusCuts: latest ? [latest, cut] : [cut] });
            }
            return;
        }

        if (data.transcript.final) {
            this.transcriptEmissionSequence += 1;
            const rawFinalTranscript = data.transcript.final.trim();
            const finalTranscript = ensureTerminalPunctuation(rawFinalTranscript);
            const currentTrimmed = currentTranscript.trim();
            const currentNormalized = normalizeTranscriptPrefix(currentTrimmed);
            const finalNormalized = normalizeTranscriptPrefix(finalTranscript);
            if (!rawFinalTranscript) {
                pushNativeStoreTrace('store_skip_empty_final');
                return;
            }

            // AUTHORITATIVE whole-utterance re-transcription (Private post-Stop): REPLACE the rolling
            // transcript + chunks instead of running the prefix/append heuristics below. Without this
            // the clean final decode is appended onto the garbled streaming preview (it is not a forward
            // prefix) → duplicated/inflated saved transcript. Regression guard for #87/#88. A blank final
            // is already rejected above, so this never wipes text to empty.
            if (data.transcript.replacesRollingTranscript) {
                store.updateTranscript(finalTranscript, data.transcript.partial || '');
                const pauses = pausesAfterTidying(data.transcript.pauses, data.transcript.final, finalTranscript);
                store.setChunks([{ transcript: finalTranscript, timestamp: Date.now(), isFinal: true, ...(pauses ? { pauses } : {}) }]);
                this.syncTranscriptLifecycleFromStore();
                pushNativeStoreTrace('store_replace_rolling_with_whole_utterance', { finalTranscript });
                pushTranscriptLifecycleTrace('store:update', {
                    type: 'final_replace_whole_utterance',
                    committedLength: useSessionStore.getState().transcript.transcript.length,
                    partialLength: useSessionStore.getState().transcript.partial.length,
                    preview: finalTranscript.slice(0, 80),
                });
                return;
            }

            const lastChunk = store.chunks[store.chunks.length - 1];
            if (lastChunk?.isFinal && normalizeTranscriptPrefix(lastChunk.transcript) === finalNormalized) {
                pushNativeStoreTrace('store_skip_duplicate_last_chunk', {
                    finalTranscript,
                });
                store.updateTranscript(currentTranscript || finalTranscript, data.transcript.partial || '');
                this.syncTranscriptLifecycleFromStore();
                pushTranscriptLifecycleTrace('store:update', {
                    type: 'final_duplicate',
                    committedLength: useSessionStore.getState().transcript.transcript.length,
                    partialLength: useSessionStore.getState().transcript.partial.length,
                });
                return;
            }
            if (isPrivateTranscriptTraceEnabled()) {
                logger.info({
                    currentLength: currentTranscript.length,
                    finalLength: finalTranscript.length,
                    chunkCount: store.chunks.length,
                }, '[PRIVATE_TRACE] store_final_transcript_apply');
            }

            if (currentNormalized === finalNormalized || currentNormalized.endsWith(finalNormalized)) {
                pushNativeStoreTrace('store_skip_final_already_present', {
                    currentTrimmed,
                    finalTranscript,
                });
                store.updateTranscript(currentTranscript || finalTranscript, data.transcript.partial || '');
                this.syncTranscriptLifecycleFromStore();
                pushTranscriptLifecycleTrace('store:update', {
                    type: 'final_already_present',
                    committedLength: useSessionStore.getState().transcript.transcript.length,
                    partialLength: useSessionStore.getState().transcript.partial.length,
                });
                return;
            }

            if (currentTrimmed && hasProviderFullTranscriptPrefix(currentTrimmed, rawFinalTranscript)) {
                const suffix = ensureTerminalPunctuation(rawFinalTranscript.slice(currentTrimmed.length).trim());
                pushNativeStoreTrace('store_replace_with_provider_full_final', {
                    suffix,
                    finalTranscript,
                    normalizedPrefixMatch: true,
                });
                store.updateTranscript(finalTranscript, data.transcript.partial || '');
                this.syncTranscriptLifecycleFromStore();
                pushTranscriptLifecycleTrace('store:update', {
                    type: 'final_replace',
                    committedLength: useSessionStore.getState().transcript.transcript.length,
                    partialLength: useSessionStore.getState().transcript.partial.length,
                    preview: finalTranscript.slice(0, 80),
                });
                if (suffix) {
                    store.addChunk({
                        transcript: suffix,
                        timestamp: Date.now(),
                        isFinal: true
                    });
                }
                return;
            }

            const newFullText = appendFinalTranscriptText(currentTranscript, finalTranscript);
            pushNativeStoreTrace('store_apply_final', {
                finalTranscript,
                newFullText,
            });
            store.updateTranscript(newFullText, data.transcript.partial || '');
            this.syncTranscriptLifecycleFromStore();
            pushTranscriptLifecycleTrace('store:update', {
                type: 'final',
                committedLength: useSessionStore.getState().transcript.transcript.length,
                partialLength: useSessionStore.getState().transcript.partial.length,
                preview: newFullText.slice(0, 80),
            });
            store.addChunk({
                transcript: finalTranscript,
                timestamp: Date.now(),
                isFinal: true
            });
        } else if (data.transcript.partial && !data.transcript.partial.startsWith('Downloading model')) {
            const partialSequence = this.transcriptEmissionSequence;
            if (isPrivateTranscriptTraceEnabled()) {
                logger.info({
                    currentLength: currentTranscript.length,
                    partialLength: data.transcript.partial.length,
                }, '[PRIVATE_TRACE] store_partial_transcript_apply');
            }
            pushNativeStoreTrace('store_apply_partial', {
                partialTranscript: data.transcript.partial,
                partialSequence,
            });
            if (partialSequence === this.transcriptEmissionSequence) {
                store.updateTranscript(currentTranscript, data.transcript.partial);
                this.syncTranscriptLifecycleFromStore();
                pushTranscriptLifecycleTrace('store:update', {
                    type: 'partial',
                    committedLength: useSessionStore.getState().transcript.transcript.length,
                    partialLength: useSessionStore.getState().transcript.partial.length,
                    preview: data.transcript.partial.slice(0, 80),
                });
            } else {
                pushNativeStoreTrace('store_skip_stale_partial', {
                    partialTranscript: data.transcript.partial,
                    partialSequence,
                    currentSequence: this.transcriptEmissionSequence,
                });
            }
        } else {
            pushNativeStoreTrace('store_skip_no_final_or_partial');
        }
    }

    private emitTranscriptPulse(data: TranscriptUpdate): void {
        pushE2EEvent('TRANSCRIPT_PULSE', {
            isFinal: Boolean(data.transcript.final),
            hasPartial: Boolean(data.transcript.partial),
            textLength: (data.transcript.final || data.transcript.partial || '').length,
        });
    }

    private syncProvider(expectedVersion: number) {
        if (expectedVersion !== this.lifecycleVersion) return;
        const mode = this.policy?.preferredMode ?? null;
        syncRuntimeState(this.state, mode);
        this.publishLockState();
    }

    /**
     * #1033 Part-2b: publish the authoritative lock + recovery state so the selector UI and the
     * Retry/Discard surfaces read the SAME truth the controller enforces — never their own guess.
     * `syncProvider` fires only on FSM transitions, but the recovery operations (retry / discard /
     * rehydrate / resolution) mutate the lock WITHOUT a transition — they must republish, or the banner
     * would linger and the selector stay locked after a successful retry/discard (and not appear after
     * a reload rehydration).
     */
    /**
     * #1433 P1 `3979053079` — A REFUSED RESUMED START RELEASES THE LOCK ITS CLICK TOOK.
     *
     * Start intent publishes the engine-selection lock synchronously, and the intent is claimed when
     * preparation resumes. A resumed start that is then refused ends the take without another
     * `transition()`, which is otherwise where the lock is recomputed, so the selector and navigation
     * stayed locked behind a start that will never happen. Every refusal of a resumed start calls this.
     */
    private releaseRefusedStartLock(): void {
        this.engineSelectionIntentLocked = pendingRecordingIntent() !== null;
        this.publishLockState();
    }

    private publishLockState(): void {
        useSessionStore.getState().setEngineSelectionLock(this.isEngineSelectionLocked(), this.pendingResolutionKind(), this.leftTakeSaveOutstanding());
    }

    /**
     * #891 Phase 5.6 (SHADOW): stand up the shadow MetricsEngine for a session. No-op in production
     * (createShadowMetricsEngine returns null). Wrapped so shadow telemetry can NEVER affect recording.
     */
    private startShadowMetricsEngine(sessionId: string, mode: string | null): void {
        try {
            this.disposeShadowMetricsEngine();
            this.liveFillerDataAtStop = null;
            this.lastFillerDivergenceReport = null;
            this.lastFillerArtifact = null;
            const tmode = toTelemetryMode(mode);
            if (!tmode) return;
            safeResetSessionTelemetry(sessionId);
            this.shadowEngine = createShadowMetricsEngine(sessionId, tmode, {
                userWords: this.userWords,
                sessionStartT: performance.now(),
            });
        } catch {
            /* shadow telemetry must never affect the recording path */
        }
    }

    /**
     * #891 Phase 5.7: confirm the ACTUAL negotiated/service mode on the provisional shadow engine and
     * activate mode filtering — everything captured while provisional (incl. early fallback-mode events)
     * is preserved. Prefer the live service mode; fall back to the requested mode only if unavailable.
     */
    private bindShadowMode(mode: string | null): void {
        try {
            if (!this.shadowEngine) return;
            const tmode = toTelemetryMode(this.service?.getMode?.() ?? mode);
            if (tmode) this.shadowEngine.bindMode(tmode);
        } catch {
            /* shadow telemetry must never affect the recording path */
        }
    }

    /**
     * #891 Phase 5.7: bind the real DB session id into an already-running shadow engine WITHOUT resetting —
     * everything captured since the early (provisional-id) start is preserved — and confirm the actual mode.
     */
    private rebindShadowSession(sessionId: string, mode: string | null): void {
        try {
            if (!this.shadowEngine) return;
            this.shadowEngine.setSessionId(sessionId);
            this.bindShadowMode(mode);
        } catch {
            /* shadow telemetry must never affect the recording path */
        }
    }

    private disposeShadowMetricsEngine(): void {
        try {
            this.shadowEngine?.dispose();
        } catch {
            /* ignore */
        }
        this.shadowEngine = null;
    }

    /** #891 Phase 5.6: diagnostics/tests only — the shadow snapshot is NOT consumed by any product surface. */
    public getShadowMetricsSnapshot(): ReturnType<MetricsEngine['getSnapshot']> | null {
        return this.shadowEngine?.getSnapshot() ?? null;
    }

    /**
     * #891 Phase 5.7 (SHADOW): compare the shadow snapshot against the legacy product metrics computed
     * from the same raw store inputs. Diagnostics/tests only — the parity report (numbers only, no
     * transcript text) is NOT consumed by any product surface and drives no cutover.
     */
    public getShadowParityReport(): ParityReport | null {
        const snapshot = this.shadowEngine?.getSnapshot();
        if (!snapshot) return null;
        const st = useSessionStore.getState();
        const legacy = computeLegacyMetrics({
            transcript: st.transcript.transcript,
            elapsedSeconds: st.elapsedTime,
            fillerData: st.fillerData,
            pauseMetrics: st.pauseMetrics,
            engine: snapshot.mode,
            userWords: this.userWords,
        });
        return compareSnapshotToLegacy(snapshot, legacy);
    }

    /**
     * #891 Phase 5.8 PRECURSOR (SHADOW): the filler divergence report computed AT FINALIZATION over the
     * save-selected finalTranscript (live counter snapshotted before the finalize store-correction). Cached,
     * so it does NOT depend on the shadow engine still being alive after stop. Numbers only — no transcript
     * text. Diagnostics/tests only; drives no cutover and changes no product behavior.
     */
    public getFillerDivergenceReport(): FillerDivergenceReport | null {
        return this.lastFillerDivergenceReport;
    }

    /**
     * #891 Phase 5.8 Step 1 — DEV/TEST-ONLY sanitized filler artifact for the owner known-script take.
     * Returns null in production (gated on isShadowMetricsEngineEnabled). Numbers-only: custom words are
     * anonymized (custom_N) and no transcript text is present. Diagnostics only; no product behavior.
     */
    public getSanitizedFillerArtifact(): SanitizedFillerArtifact | null {
        if (!isShadowMetricsEngineEnabled()) return null;
        return this.lastFillerArtifact;
    }

    private logShadowParity(): void {
        try {
            const report = this.getShadowParityReport();
            if (!report) return;
            logger.info(
                { allEqual: report.allEqual, divergentCount: report.divergentCount, fields: report.fields },
                '[SHADOW_PARITY] snapshot vs legacy (numbers only)',
            );
        } catch {
            /* diagnostics must never affect the stop path */
        }
    }

    public async startRecording(
        policy?: TranscriptionPolicy,
        userWords: string[] = [],
        resumedFromPreparation = false,
        /**
         * #1415 — the ORIGINAL caller's settlement, carried into a resumed attempt.
         *
         * A resume is the SAME wish continuing, not a new one. Minting a fresh settlement here would
         * leave the click that started it all waiting on a promise nothing ever settles — the caller
         * hangs forever while a recording runs perfectly well in front of them.
         */
        carriedSettlement?: IntentSettlement,
        /** Item 7: set only when Practice again asked for this recording; no other start can take its cue. */
        practiceCue?: string,
    ): Promise<void> {
        /**
         * #1431 P1 — THE CONTROLLER ENTRY FENCE. NO START OVER A LIVE FINALIZATION OWNER.
         *
         * `isTranscriptFinalizing` is the start guard in `useSessionLifecycle`, but only ONE of the
         * five non-test callers of this method goes through that hook. The one that matters is inside
         * `transition()` itself: the `resumingFromPreparation` branch fires `void this.startRecording(…)`
         * about fifty lines after the terminal reducer deferred the latch release to its owner. Only
         * command-queue ordering separated the deferral from the new take.
         *
         * Fencing `resetAnalysisStateForNewRecording()` alone was not enough and is not what this
         * replaces. That would preserve the owner's TEXT while still admitting an overlapping take —
         * two recordings live against one session, which is the condition the latch exists to prevent.
         * The refusal has to be here, at the first controller entry boundary.
         *
         * BEFORE ANY SHARED MUTATION, deliberately: ahead of the candidate-identity gate below, which
         * emits governed telemetry and writes `sttStatus`. A refused start must leave no trace on the
         * owner's session — no telemetry, no reset, no service, no lock, no store write.
         *
         * A resumed attempt REJECTS its carried settlement rather than resolving: the original click
         * did not get a recording, and resolving would report success for a take that never began. A
         * fresh direct caller throws for the same reason. Neither is the no-op that a double-click on
         * an already-running recording legitimately is.
         */
        /**
         * KEYED ON THE LIVE LATCH, NOT THE RECORDED OWNER ALONE.
         *
         * `finalizingOwner` is cleared in exactly one place — `releaseFinalizingIfOwner()`. A stop that
         * ends without reaching it therefore leaves the record set forever, and a fence reading only
         * that record would refuse EVERY subsequent Start for the life of the tab: the record control
         * disabled with no way back, which is the unrecoverable lockout #1089 exists to prevent. My
         * first version of this fence did exactly that, and the Progress suites caught it.
         *
         * What must be protected is a finalization that is actually in flight, and that is the LATCH.
         * An owner recorded while the latch is already down is bookkeeping residue, not a live stop —
         * it is cleared here so the inconsistency cannot accumulate, and the Start proceeds.
         */
        const finalizationInFlight = this.finalizingOwner !== null
            && useSessionStore.getState().isTranscriptFinalizing === true;
        if (this.finalizingOwner !== null && !finalizationInFlight) {
            pushNativeRuntimeTrace('controller_start_cleared_stale_finalizing_owner', {
                armedByVersion: this.finalizingOwnerVersion,
                live: this.lifecycleVersion,
            });
            this.finalizingOwner = null;
            this.finalizingOwnerVersion = null;
        }
        if (finalizationInFlight) {
            pushNativeRuntimeTrace('controller_start_refused_finalization_owner_live', {
                resumedFromPreparation,
                armedByVersion: this.finalizingOwnerVersion,
                live: this.lifecycleVersion,
            });
            const refusal = new StartRefusedFinalizationError();
            if (resumedFromPreparation) {
                carriedSettlement?.reject(refusal);
                this.releaseRefusedStartLock();
                return;
            }
            throw refusal;
        }

        /**
         * #1258 RWT round 2 C (Codex P1 r4300891532, Sam 6228507737) — A NEWER START OUTRANKS A RECOVERED REVIEW.
         *
         * `recoveredSaveSessionId` lets the page keep a recovered take's review over a later, unrelated error. That licence
         * belongs to the recovered take only until the person asks for another one: from this admitted Start on, a failure
         * (a denied microphone before any audio) is the new take's, and must show its own failed start, not A's review.
         * Retired here, after the entry fence above (a refused Start leaves no trace) and before any start step can fail.
         */
        useSessionStore.getState().setRecoveredSaveSessionId(null);

        // #1426 — THE SWITCH'S SUCCESS IS NOT THE TAKE'S AUTHORITY.
        //
        // A scored model-comparison take is admitted only after recomputing requested === observed ===
        // expected here, at the recording authority. This runs before service creation, locks, auth,
        // attestation, microphone acquisition, or transcription. A mismatch therefore produces an
        // explicit refusal and a content-free governed signal, never a wrongly labelled recording.
        if ((policy?.preferredMode ?? 'private') === 'private') {
            const candidateGate = evaluateRuntimeCandidateTakeGate();
            if (candidateGate.enabled && !candidateGate.allowed) {
                emitPrivateTelemetry(PRIVATE_TELEMETRY_EVENTS.ERROR, {
                    error_code: 'RuntimeCandidateIdentityMismatch',
                    fallback_reason: candidateGate.refusal,
                    model_attribution_verified: false,
                });
                const message = 'Model comparison identity could not be verified. Switch the model again before recording.';
                useSessionStore.getState().setSTTStatus({ type: 'error', message });
                const refusal = new Error(`RUNTIME_CANDIDATE_IDENTITY_MISMATCH:${candidateGate.refusal}`);
                // #1433 Codex P1 `3990876675` — a RESUMED start is fired unawaited by `transition()`, so a throw here
                // reaches nobody. Settle the click that is still waiting and release the lock its Start intent
                // published, exactly as the finalization fence above does.
                if (resumedFromPreparation) {
                    carriedSettlement?.reject(refusal);
                    this.releaseRefusedStartLock();
                    return;
                }
                throw refusal;
            }
        }

        // #1033: do not start a new recording while a prior recording is unresolved — a pending attribution
        // retry, OR a recording that began and failed post-start without a durable save. Its identity must be
        // resolved (Retry Save) or explicitly discarded first. This bounds the system to AT MOST ONE
        // unresolved recording, so the single retry slot / unresolved signal can never be clobbered.
        // #1354: the previous session's Progress evidence is not terminal. Enforced HERE, at the real
        // Start entry, before any model or recording lifecycle begins — the UI's disabled button is a
        // visible cue, not the gate.
        //
        // The DURABLE QUEUE is read FRESH on every attempt. The store gate is per-tab and can be stale:
        // a second already-open tab never sees debt another tab queued, because browser `storage` events
        // notify other tabs and never the writer. Enforcement must not depend on event delivery.
        //
        // #1419 — A GATE THAT CLOSES DURING PREPARATION MUST SETTLE THE WAITING CALLER.
        //
        // These gates are re-evaluated on the RESUMED start, which is the correct place: a model
        // download can take minutes, and a gate that was open at the click may be shut by the time
        // readiness arrives — another tab queued Progress debt, or a prior recording became
        // unresolved. But a bare `return` here abandons the promise the original click is awaiting.
        // The caller waits forever on a start that has already been decided against, the processing
        // guard is never released, and the user sees a status message with no way to act on it.
        //
        // Rejecting through the carried settlement puts the refusal where the click was made. The
        // reason is the gate's own message, so the caller is told what actually stopped it rather
        // than a generic failure.
        const refuseStart = (reason: string): void => {
            useSessionStore.getState().setSTTStatus({ type: 'error', message: reason });
            // Only a RESUMED start carries someone else's promise; a fresh click's own promise is
            // settled by its normal path below.
            carriedSettlement?.reject(new Error(`RECORDING_START_GATE_CLOSED:${reason}`));
            this.releaseRefusedStartLock();
            // There is no separate processing guard to release: start attempts are serialised through
            // `enqueue`, which releases on return. I looked for one before writing this, because the
            // directive names releasing it — the guard it refers to is the intent itself, and that is
            // retired by the terminal transition this refusal produces.
        };

        // #1476/#1450: scope the gate to the SIGNED-IN owner. `capturedUserId` belongs to the previous recording and is
        // only re-resolved later in this pipeline, so after a reload it is still null and after an account switch it
        // is still the previous account. The app-global reconciliation hook publishes the signed-in owner
        // synchronously (`''` = signed out); only while that is still undetermined does the captured owner apply.
        const resolvedOwner = useSessionStore.getState().progressGateResolvedFor;
        const gateOwner = resolvedOwner === null ? this.capturedUserId : (resolvedOwner || null);
        const startGate = evaluateStartGate(gateOwner, useSessionStore.getState().progressGate);
        if (!startGate.allowed) {
            logger.warn({ reason: startGate.reason }, '[controller] startRecording blocked on Progress evidence (#1354)');
            refuseStart(startGateMessage(startGate) ?? 'Recording is unavailable right now.');
            return;
        }
        // J1.e/J9: the server refused this account's recording access during this page's life. The cached usage answer
        // can still say "allowed" until its refresh lands, so the refusal itself is the gate: no engine, no microphone.
        // Cleared only by a usage answer fetched after the refusal that allows recording (see accessRefusal.ts).
        const refusedAccess = accessRefusalFor(gateOwner);
        if (refusedAccess) {
            logger.warn({ reason: refusedAccess.reason }, '[controller] startRecording blocked: server refused recording access');
            refuseStart(accessRefusalCopy(refusedAccess.reason).message);
            return;
        }
        // PO 2026-12-24: no Focus Points take starts until both models are ready. The page holds Start; this is the gate, and
        // it also covers a held Start that resumes after the speech download when the meaning model was lost meanwhile.
        const focusBrief = useSessionStore.getState().activeObjectiveBrief;
        const focusBlock = focusStartBlock(Boolean(focusBrief));
        if (focusBlock !== null) {
            logger.warn({ focusBlock }, '[controller] startRecording blocked: the Focus Points meaning model is not ready');
            refuseStart(FOCUS_START_COPY[focusBlock].reason);
            return;
        }
        if (this.pendingAttributionRetry || this.pendingFullSaveRetry || this.pendingDiscardSettlement || this.recordingStartedUnresolved
            || this.leftTakeSaveOutstanding()) {
            logger.warn({ pendingSession: (this.pendingFullSaveRetry ?? this.pendingAttributionRetry ?? this.pendingDiscardSettlement)?.sessionId ?? null, kind: this.pendingResolutionKind(), unresolved: this.recordingStartedUnresolved, leftTakeSaving: this.leftTakeSaveOutstanding() }, '[controller] startRecording blocked: prior recording unresolved (#1033)');
            refuseStart('Finish saving your previous recording before starting a new one.');
            return;
        }
        // #1033: lock engine selection SYNCHRONOUSLY at Start intent — before any async enqueue reaches
        // INITIATING — so a rapid engine change right after Start cannot win the race. Released in transition().
        this.engineSelectionIntentLocked = true;
        this.startAcceptanceGeneration++;
        // Publish in the same synchronous turn as the click. Navigation and the engine selector consume
        // this projection; waiting for the queued INITIATING transition leaves a same-turn window in which
        // the controller is locked but the UI still believes the take is settled.
        this.publishLockState();
        // This take has no persisted row yet. Clear the previous take synchronously so a report opened
        // during setup/start cannot inherit stale session correlation.
        clearPrivateRecordingIdentity();
        this.policy = policy || null;
        this.userWords = userWords;
        // A new recording supersedes any prior stop's pending finalization: bump the finalize token so a
        // still-in-flight formatter/metrics callback from the previous session cannot publish or mutate
        // this one, and clear the prior finalized signal so its settled UI (toast/cue/copy) does not linger.
        this.finalizeSequence++;
        /**
         * #1422 — THE PRIOR AFTER-STATE IS NOT CLEARED HERE. NOT ANY OF IT.
         *
         * The finalize token is still bumped, because that only fences a still-in-flight formatter or metrics
         * callback from publishing into this take — it destroys nothing the user can read.
         *
         * But `finalizedAnalysis`, `objectiveCoverageResult` and `completedSessionId` are the previous take's
         * REVIEW: its settled 1+1 coaching, its N/N Focus Points result, and the identity that makes its
         * transcript addressable. Clearing them at the start BOUNDARY assumed the start would succeed. Every
         * remaining refusal — the distributed lock, auth, microphone permission, model acquisition, the engine's
         * own start — happens after this point, so a denied microphone left the user with no take at all.
         *
         * Clearing only some of them was worse: keeping the identity while dropping the analysis and coverage
         * leaves half an after-state on screen. All three now retire TOGETHER, once, at confirmed RECORDING
         * admission, and only while this start still owns the accepted attempt. See the retirement below.
         */
        const recordingId = crypto.randomUUID();
        this.currentRecordingId = recordingId;
        // #1415 — THE USER ASKED TO RECORD. Minted here, before any model work, because preparation
        // is exactly when the wish used to be lost: a cold visit threw
        // TRANSCRIPTION_START_BLOCKED_STATE and nothing remembered that a click had happened.
        // A second click replaces this intent rather than queueing a second recording.
        // #1415 P1 — THE CALLER'S PROMISE BELONGS TO THE WHOLE ATTEMPT, NOT TO THE FIRST LEG.
        //
        // This used to resolve the moment the preparation branch returned, so `useSessionLifecycle`
        // believed the start had succeeded and pushed `session_started` while nothing was recording —
        // and a resumed failure had no caller left to reject, becoming an unhandled rejection inside a
        // void'd promise. The settlement rides the intent so it survives preparation, and so a
        // superseded attempt cannot settle its successor's caller.
        let settleStart: (() => void) | null = null;
        let failStart: ((e: Error) => void) | null = null;
        const started = carriedSettlement
            ? Promise.resolve()          // the original caller is already awaiting; see below
            : new Promise<void>((resolve, reject) => {
                settleStart = resolve;
                failStart = reject;
            });
        const settlement: IntentSettlement = carriedSettlement ?? {
            resolve: () => settleStart?.(),
            reject: (e: Error) => failStart?.(e),
        };
        const intent = mintRecordingIntent({
            recordingId, policy: policy ?? null, userWords,
            resumed: resumedFromPreparation, settlement, practiceCue,
        });
        pushNativeRuntimeTrace('controller_start_requested', {
            recordingId,
            state: this.state,
            policyMode: policy?.preferredMode ?? null,
            lifecycleVersion: this.lifecycleVersion,
        });

        // #1258 PR A (PM 6205858358 P1) — JOIN THE NEXT-TAKE PREPARATION OUTSIDE THE COMMAND QUEUE. The preparation's
        // warm-up ends by queueing its subscription sync; a Start that waited for it INSIDE its own queue slot held that
        // sync behind itself, and neither could finish. The Start now takes its slot only once the preparation settled,
        // and re-checks, first thing in the slot, that the lifecycle, the owner and its own intent are unchanged. With no
        // preparation in flight it is enqueued exactly as before.
        const joinedPreparation = this.nextTakePreparation;
        const lifecycleAtIntent = this.lifecycleVersion;
        const ownerAtIntent = this.capturedUserId ?? null;
        const enqueueStart = (task: (token: LifecycleToken) => Promise<void>): Promise<void> => {
            if (!joinedPreparation) return this.enqueue(task);
            pushNativeRuntimeTrace('controller_start_join_next_take_preparation');
            return joinedPreparation.catch(() => undefined).then(() => this.enqueue(task));
        };
        void enqueueStart(async (_token) => {
            pushNativeRuntimeTrace('controller_start_queue_enter', {
                recordingId,
                state: this.state,
                tokenVersion: _token.version,
                lifecycleVersion: this.lifecycleVersion,
                currentRecordingId: this.currentRecordingId,
            });
            if (joinedPreparation && (this.lifecycleVersion !== lifecycleAtIntent || (this.capturedUserId ?? null) !== ownerAtIntent
                || this.currentRecordingId !== recordingId || !isCurrentIntent(intent.token))) {
                pushNativeRuntimeTrace('controller_start_superseded_while_joining');
                retireRecordingIntent('superseded', intent.token);
                this.releaseRefusedStartLock();
                return;
            }
            // #1258 A — the Start claims a background-prepared service: from here it publishes, starting with its truthful
            // current state (ready, or a genuine preparation failure).
            if (this.claimPreparedService()) {
                // PM 6216298226 — the preparation FAILED. That failure is now this Start's answer: it ends here, rejected with
                // the genuine cause, and nothing records on the failed service (a recording begun here would be overridden by
                // the failure the claim just delivered). The failed service is retired so the person's next Start builds a
                // fresh engine.
                pushNativeRuntimeTrace('controller_start_prepared_service_failed');
                const failed = this.service;
                if (failed) {
                    // Sam 6216630105 — until it is TERMINATED the service factory still hands this instance back, so an
                    // immediate retry could reattach the discarded, still-terminating service. Marking it spent puts it under
                    // the existing guard: the next Start awaits its retirement and then asks for a fresh service.
                    this.servicesThatRecorded.add(failed);
                    this.detachService(failed);
                    // A discarded service no longer owns the page: its teardown must not overwrite the genuine failure the
                    // claim just published (reset()'s UI sync would write idle "Ready" over it).
                    failed.setBackgroundPreparation(true);
                    void failed.destroy().catch(() => undefined);
                }
                retireRecordingIntent('acquisition_failed', intent.token, new Error('PREPARED_SERVICE_FAILED'));
                this.releaseRefusedStartLock();
                return;
            }
            if (this.currentRecordingId !== recordingId) {
                pushNativeRuntimeTrace('controller_start_skip_superseded_recording', {
                    recordingId,
                    currentRecordingId: this.currentRecordingId,
                });
                // #1415 — a superseded attempt still owes its caller an answer.
                retireRecordingIntent('superseded', intent.token);
                return;
            }

            // Codex P2 r4320680220 (Sam 1792462026) — AN ACCEPTED START IS NOT ABSORBED BY A RETIRED ENGINE'S STALE STATE.
            // While a retirement that detached the service is still settling, the runtime can still show the retired take's
            // preparation or active state with NO service. The no-op branch below exists for a double click during a LIVE
            // take; here nothing is running, so absorbing would make an accepted click vanish. Wait for that retirement —
            // bounded, and not through the command queue (the retirement transitions directly) — then either proceed from
            // the truthful state it settled to, or refuse THIS intent truthfully and retryably. Nothing is launched before
            // the old engine is affirmatively off. A live service, or no pending retirement, keeps the existing behaviour.
            const retiring = this.pendingRetirement;
            if (retiring && this.service === null && this.state !== 'READY' && this.state !== 'IDLE') {
                pushNativeRuntimeTrace('controller_start_waits_for_retirement', { state: this.state });
                let timer: ReturnType<typeof setTimeout> | undefined;
                const waited = await Promise.race([
                    retiring.then(() => 'settled' as const),
                    new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), this.retirementAdmissionWaitMs); }),
                ]);
                if (timer !== undefined) clearTimeout(timer);
                if (this.currentRecordingId !== recordingId || !isCurrentIntent(intent.token)) {
                    // Superseded while waiting (a newer Start, or a reset that already answered this intent): settle only this one.
                    pushNativeRuntimeTrace('controller_start_superseded_while_waiting_for_retirement');
                    retireRecordingIntent('superseded', intent.token);
                    // Its own lock only: a newer Start (different recording id) keeps the lock it took.
                    if (this.currentRecordingId === recordingId) this.releaseRefusedStartLock();
                    return;
                }
                if (waited === 'timeout') {
                    this.refuseStartOnSpentService(intent.token);
                    return;
                }
            }
            // Sam SOURCE RETURN 1792464541 — A RETIREMENT THAT SETTLED WITHOUT PROOF IS NOT A RETIRED ENGINE. It left the runtime
            // detached in the retired take's stale state; the no-op branch below would absorb this accepted click, and a FAILED
            // state would let it build a replacement beside an engine never proven off. Refuse truthfully and retryably. The
            // in-tree service has no later-proof path once its termination failed (`destroy()` is memoized and nulls the
            // strategy), so the recovery is the existing one: a hard reset (reload), which ends this retirement's ownership.
            // Only an explicit hard reset discharges it (Sam 1792467541): lifecycle churn from another cleanup does not.
            if (this.unresolvedRetirement && this.service === null && this.getState() !== 'READY' && this.getState() !== 'IDLE') {
                this.refuseStartOnSpentService(intent.token);
                return;
            }

            if (this.state === 'FAILED_VISIBLE' || this.state === 'TERMINATED') {
                this.resetEphemeralState('retry_after_start_failure');
                this.state = 'IDLE';
                this.lock.updateState('IDLE');
                useSessionStore.getState().setRuntimeState('IDLE');
            }

            if (this.state !== 'READY' && this.state !== 'IDLE' && this.state !== 'FAILED') {
                pushNativeRuntimeTrace('controller_start_skip_bad_state', {
                    state: this.state,
                });
                // #1415 — RESOLVED, not rejected. A Start refused because a recording is already
                // running is a NO-OP, and it always has been: the caller returned normally and the
                // active recording continued. Rejecting would surface an error toast for a double
                // click that the product deliberately absorbs. The intent is still retired, so it can
                // never auto-start later.
                intent.settlement?.resolve();
                retireRecordingIntent('superseded', intent.token);
                // #1033 item 4: this Start is aborting before any transition (no INITIATING → no lifecycle-state
                // lock yet). Release the synchronous Start-intent lock so it can't leak. If another recording is
                // genuinely active it stays locked via RECORDING_LIFECYCLE_STATES; a stale/double Start does not.
                this.engineSelectionIntentLocked = false;
                this.publishLockState();
                return;
            }

            if (this.state === 'FAILED') {
                this.resetEphemeralState();
            }

            const version = this.lifecycleVersion;
            if (version !== this.lifecycleVersion) {
                pushNativeRuntimeTrace('controller_start_skip_version_changed_before_service', {
                    version,
                    lifecycleVersion: this.lifecycleVersion,
                });
                retireRecordingIntent('superseded', intent.token);
                // #1033 item 4: aborting before the INITIATING transition — release the Start-intent lock.
                this.engineSelectionIntentLocked = false;
                this.publishLockState();
                return;
            }

            if (this.service?.isServiceDestroyed()) {
                pushNativeRuntimeTrace('controller_start_service_destroyed_reset');
                this.detachService(this.service);
            }

            /**
             * #1258 — A SERVICE THAT RAN A TAKE IS NEVER THE NEXT TAKE'S SERVICE.
             *
             * Only the normal stop terminal detaches and destroys the service. A Stop whose engine stopped but
             * whose save failed ends in FAILED with the take's service still attached — undestroyed, strategy
             * kept, FSM back in READY — and nothing between there and here retires it. Reusing it skipped the
             * new callback binding, so the service generation never moved and the previous take's callbacks
             * were indistinguishable from this take's: its engine's emissions landed in this transcript.
             *
             * Detaching moves the generation synchronously, so the old binding is dead from this point on.
             * That is not enough by itself: the service factory hands back its cached service until that
             * service is TERMINATED, rebinding the new take's callbacks onto the old engine. Destruction is
             * therefore AWAITED, and a service that is still not terminal afterwards refuses this Start rather
             * than letting the new take run on it. The engine is already stopped — the page proves the prior
             * engine off before Start — so destruction only releases what the old service still holds.
             */
            if (this.service && this.servicesThatRecorded.has(this.service)) {
                if (!await this.retireSpentServiceForStart(this.service, intent.token, recordingId, _token)) return;
            }

            if (!this.service) {
                pushNativeRuntimeTrace('controller_start_create_service');
                this.service = getTranscriptionService(
                    this.callbacksForNewService(this.subscriberCallbacks),
                    this.lock
                );
                /**
                 * #1258 — THE FACTORY CAN STILL HAND BACK A SPENT SERVICE.
                 *
                 * A hard reset detaches the service without waiting for it, and it resets the command queue, so a
                 * Start can reach this line while the previous take's service is still terminating. Until it is
                 * TERMINATED the factory returns it — with this take's callbacks just rebound onto it. Retire it
                 * exactly as above (detaching kills that binding), then ask for a service once more.
                 */
                if (this.servicesThatRecorded.has(this.service)) {
                    if (!await this.retireSpentServiceForStart(this.service, intent.token, recordingId, _token)) return;
                    this.service = getTranscriptionService(
                        this.callbacksForNewService(this.subscriberCallbacks),
                        this.lock
                    );
                    if (this.servicesThatRecorded.has(this.service)) {
                        this.detachService(this.service);
                        this.refuseStartOnSpentService(intent.token);
                        return;
                    }
                }
            }

            pushE2EEvent('SR_START_ENTER');
            const acquired = this.lock.acquire('INITIATING');
            pushNativeRuntimeTrace('controller_lock_acquire_result', {
                acquired,
                state: this.state,
            });
            pushE2EEvent('SR_LOCK_ACQUIRED');
            if (!acquired) {
                useSessionStore.getState().setSTTStatus({
                    type: 'error',
                    message: '⛔ Active session in another tab.'
                });
                // #1258 (Codex P2 4261513195, PM 6150665406): the FAILED transition carries a closed `failure_code`
                // (start_gate_closed) instead of none. A FAILED error's message becomes the status line, so the error
                // keeps the exact display text above and the code travels as a tag; only the code leaves the device.
                await this.transition('FAILED', withFailureCode(new Error('⛔ Active session in another tab.'), 'start_gate_closed'), _token);
                return;
            }

            this.resetAnalysisStateForNewRecording();

            await this.transition('INITIATING', undefined, _token);
            pushNativeRuntimeTrace('controller_transition_initiating_done', {
                tokenCancelled: _token.cancelled,
                tokenVersion: _token.version,
                lifecycleVersion: this.lifecycleVersion,
            });
            pushE2EEvent('SR_AFTER_INITIATING');
            if (_token.cancelled || _token.version !== this.lifecycleVersion) {
                pushNativeRuntimeTrace('controller_start_abort_after_initiating', {
                    tokenCancelled: _token.cancelled,
                    tokenVersion: _token.version,
                    lifecycleVersion: this.lifecycleVersion,
                });
                await this.transition('READY', undefined, _token);
                return;
            }

            const mode = this.policy?.preferredMode || 'private';
            if (this.service) {
                pushNativeRuntimeTrace('controller_warmup_start', { mode });
                // #1258 C10 — TEST-ONLY engine-setup delay, so the honest-wait UI can be exercised without a real engine.
                // `import.meta.env.MODE !== 'production'` folds to false in the production build, removing this block; it
                // also requires an active E2E harness. It only delays: it never fakes real-frame readiness or capture.
                if (import.meta.env.MODE !== 'production' && ENV.isE2E) {
                    const delayMs = (window as unknown as { __SS_E2E_ENGINE_SETUP_DELAY_MS__?: unknown }).__SS_E2E_ENGINE_SETUP_DELAY_MS__;
                    if (typeof delayMs === 'number' && delayMs > 0 && delayMs <= 60_000) {
                        await new Promise((resolve) => setTimeout(resolve, delayMs));
                    }
                }
                await this.service.warmUp(mode);
                pushNativeRuntimeTrace('controller_warmup_done', { mode });
                pushE2EEvent('SR_AFTER_WARMUP');
                pushE2EEvent('SR_TOKEN_CHECK', {
                    cancelled: _token.cancelled,
                    tokenVersion: _token.version,
                    lifecycleVersion: this.lifecycleVersion
                });
                if (_token.cancelled || _token.version !== this.lifecycleVersion) {
                    pushE2EEvent('SR_ABORT_TOKEN');
                    pushNativeRuntimeTrace('controller_start_abort_after_warmup', {
                        tokenCancelled: _token.cancelled,
                        tokenVersion: _token.version,
                        lifecycleVersion: this.lifecycleVersion,
                    });
                    await this.transition('READY', undefined, _token);
                    return;
                }

                const strategy = this.service.getStrategy();
                if (strategy && 'start' in strategy && 'stop' in strategy) {
                    validateEngine(strategy as unknown as STTEngine);
                }
            }

            const service = this.service;
            if (!service) throw new Error('SERVICE_MISSING');

            // #1033 (1): resolve the authenticated OWNER and arm the initial-save recovery context BEFORE
            // `startTranscription()` — i.e. before the engine/microphone can produce a single transcript
            // callback. Moving this after startTranscription (or merely before the RECORDING transition) would
            // leave a window in which speech is produced with no owner to bind a recovery draft/retry to.
            // `getSession()` reads the local session, so this does not delay the mic meaningfully.
            const supabase = getSupabaseClient();
            pushNativeRuntimeTrace('controller_supabase_session_start');
            const { data: { session: authSession } } = await supabase.auth.getSession();
            pushNativeRuntimeTrace('controller_supabase_session_done', {
                hasUser: Boolean(authSession?.user?.id),
            });
            if (_token.cancelled || _token.version !== this.lifecycleVersion) {
                await this.transition('READY', undefined, _token);
                return;
            }
            const userId = authSession?.user?.id;
            this.capturedUserId = userId || null;
            // #2079: the account lease was admitted before this capture. Its UUID is the save identity on
            // all of this take's creates and attribution register/bind, independently of the UI intent id.
            // Freeze it before engine preparation; a retry after release must never borrow another lease.
            const admittedLeaseId = currentTakeLeaseId();
            const saveIdentity = admittedLeaseId ?? recordingId;
            // Owner-bound recovery contract for the pre-session window (row does not exist yet). Carries this
            // recording's idempotency identity so a later initial-save retry can never create a duplicate row.
            this.pendingInitialSaveContext = userId
                ? { userId, recordingId, admittedLeaseId, mode: this.policy?.preferredMode ?? mode }
                : null;

            pushE2EEvent('SR_BEFORE_ENGINE_INIT');
            pushNativeRuntimeTrace('controller_transition_engine_initializing_start');
            await this.transition('ENGINE_INITIALIZING', undefined, _token);
            pushNativeRuntimeTrace('controller_transition_engine_initializing_done');
            pushE2EEvent('SR_AFTER_ENGINE_INIT');

            try {
                pushE2EEvent('SR_BEFORE_START_TRANSCRIPTION');
                pushNativeRuntimeTrace('controller_service_startTranscription_start', {
                    mode: policy?.preferredMode ?? null,
                });
                // #891 Phase 5.7 (SHADOW): stand up the shadow engine BEFORE the strategy starts, using a
                // provisional id (recordingId) + the preferred mode, so no early transcript/audio/lifecycle
                // event is missed. The real DB id + negotiated mode are rebound below WITHOUT resetting the
                // captured state. No-op in production.
                this.startShadowMetricsEngine(recordingId, mode);

                // #1161 (Option 2 — pre-session intent): record the client-DECLARED engine mode + model as an
                // immutable, server-RECORDED intent BEFORE the producing engine can start or capture a sample.
                // This is a DECLARATION, not proof of execution (Private and Browser both run client-side; Browser
                // is externally processed, never an on-device claim). It registers a pre-session INTENT keyed on
                // the recording id — it creates NO session row, so a recording that never reaches RECORDING
                // persists nothing (the #1033 discard safeguard is preserved). The session is created only AFTER
                // RECORDING is confirmed (below), where the intent is atomically BOUND to it. AWAITED so capture
                // cannot begin before the declaration is recorded; errors are surfaced (logged), never discarded —
                // fail-closed ⇒ the session resolves definitively unattributed later, recording unaffected. The
                // class/model come from the REQUESTED mode; attest checks the reported runtime for CONSISTENCY, so
                // a divergent runtime resolves unattributed. Cloud registers no intent.
                if (userId && mode === 'private') {
                    try {
                        const reg = await getSupabaseClient().functions.invoke('attest-session-engine', {
                            // Engine type travels in the authenticated request HEADER, never the (client-controlled)
                            // payload — the Edge rejects a payload override. Private is the primary path; Browser is
                            // the secondary, containment-only class.
                            headers: { 'X-SpeakSharp-Engine-Type': mode === 'private' ? 'private' : 'browser' },
                            body: {
                                op: 'register',
                                recordingKey: saveIdentity,
                                // Bind this take to the service already warmed and captured above. The
                                // config default can differ from an internal comparison selection.
                                // Missing metadata stays unattributed; never substitute the Whisper default.
                                // Turn-key: the declared (expected) model is intention; saved provenance stays runtime-only.
                                expectedModel: (service.getDeclaredModel?.() ?? service.getMetadata?.()?.modelName)?.trim() || null,
                            },
                        });
                        if (reg?.error) logger.warn({ err: reg.error, recordingId }, '[controller] pre-recording attribution intent failed — session will be unattributed');
                    } catch (e) {
                        logger.warn({ e, recordingId }, '[controller] pre-recording attribution intent threw — session will be unattributed');
                    }
                }

                /**
                 * #1431 — THE OWNERSHIP QUESTION, ASKED IDENTICALLY AT EVERY SUSPENSION POINT.
                 *
                 * Four conditions, all of which must still hold for this continuation to be allowed to
                 * touch shared state: our lifecycle token is live, the lifecycle has not been bumped, the
                 * current recording is still ours, and our intent is still the current one. Written once
                 * so the later checks cannot drift into asking a weaker question than the first — the
                 * check after `saveSession` tested only two of the four, which is how A's database id
                 * could be written into `this.sessionId` while B was recording.
                 */
                /**
                 * AFTER the take is established, ownership is the RECORDING, not the intent.
                 *
                 * The intent is consumed the moment it becomes a recording, so `isCurrentIntent` is false
                 * for every legitimate continuation past that point — including the save. Asking it there
                 * rejected the take's own `saveSession` result and left `sessionId` null, which the STT
                 * safeguards suite caught immediately. What still identifies us is the recording id and
                 * the lifecycle: those are what a hard reset changes.
                 */
                const stillOurs = () => !_token.cancelled
                    && _token.version === this.lifecycleVersion
                    && this.currentRecordingId === recordingId;

                /**
                 * BEFORE the take is established, the intent is exactly the right question: nothing else
                 * yet distinguishes this attempt from a successor click.
                 */
                const stillOursBeforeRecording = () => stillOurs() && isCurrentIntent(intent.token);

                // J3.b: only a Focus Points take with points runs the overlap marker pass. Same rule as the take's
                // locked product at RECORDING (`setReviewedTakeProduct`), read from the same brief at this Start.
                const focusDetection = (useSessionStore.getState().activeObjectiveBrief?.points?.length ?? 0) > 0;
                // During the waits above (engine, sign-in, attestation) and the microphone prompt the meaning model can be lost, or
                // the person can choose Open Mic or other points, which the menu defers. The service asks again where the capture
                // really begins, so this start stands only for the points it was pressed for.
                service.setCaptureGuard?.(!focusBrief ? null : () => {
                    if (focusChoiceChanged(focusBrief)) return FOCUS_CHOICE_CHANGED;
                    const block = focusStartBlock(true);
                    return block && FOCUS_START_COPY[block].reason;
                });
                try {
                    await service.startTranscription(policy, userWords, { focusDetection });
                } finally {
                    service.setCaptureGuard?.(null);
                }
                // #1431 — `startTranscription` is a real suspension point. A hard reset can advance
                // the lifecycle, detach/destroy this service, and establish a successor recording
                // while this await is unresolved. Reject the obsolete continuation before it binds
                // shadow state, latches a producer, enables emissions, saves a row, or transitions
                // the successor. The detached service is owned by the reset that invalidated us.
                //
                // AND IT IS NOT THE ONLY SUSPENSION POINT. `stillOurs()` is defined once, above, and
                // asked again after every later await, because a guard that covers the first await
                // only moves the race later rather than removing it.
                if (!stillOursBeforeRecording()) return;

                // #1431 — DRIVE THE INVARIANT WITH THE INTENT THIS START OWNS.
                //
                // `transition('RECORDING')` refuses silently when it is handed no intent token, and
                // `checkRecordingInvariant()` defaults that token to whatever is still PENDING. Those two
                // defaults meet badly on the second take of a session: the start path has already claimed
                // its intent, so nothing is pending, and a `ready` arriving after the claim — which is the
                // ordinary case once the model is warm, i.e. every retry — produces `intentToken:
                // undefined` and a refusal. The runtime then sits in INITIATING with the user looking at a
                // button they already pressed.
                //
                // The first take hides it: preparation is still running when readiness arrives, so the
                // intent is genuinely pending and the default happens to be right.
                //
                // Passing `intent.token` asks the question this start can actually answer — "is MY intent
                // still the current one?" — rather than depending on it not yet having been claimed.
                //
                // CALLED BELOW, AFTER THE SERVICE HAS CONFIRMED IT IS RECORDING — not here. Placing it
                // here published RECORDING, resolved the caller's intent and started the session before
                // the service-state check a few lines down could discover that `startTranscription`
                // returned through one of its non-recording early exits. On a warm retry `isEngineReady`
                // and `isEmissionsSafe` are still true from the previous take, so nothing else would have
                // caught it, and the failure that follows cannot un-resolve an already-resolved caller:
                // telemetry and UI would report a successful start for a take that never captured audio.
                // A claim that the recording began must come after the evidence that it did.

                // #891 Phase 5.7 (SHADOW): the negotiated/actual mode is now settled — bind it so the shadow
                // engine filters by the REAL mode (not the requested one), keeping the early events it
                // captured while provisional. rebindShadowSession re-confirms it at the DB-id step below.
                this.bindShadowMode(mode);
                pushNativeRuntimeTrace('controller_service_startTranscription_done');
                pushE2EEvent('SR_AFTER_START_TRANSCRIPTION');
                const serviceState = typeof service.getState === 'function'
                    ? service.getState()
                    : (service.fsm?.is('RECORDING') ? 'RECORDING' : 'UNKNOWN');
                if (serviceState !== 'RECORDING') {
                    // #P1-observability: surface the underlying engine-start leaf (mic / AudioWorklet /
                    // engine-init) as the wrapper's `cause` so the app-layer Sentry capture
                    // (useSessionLifecycle) shows the ROOT cause, not only this generic wrapper.
                    //
                    // PRIVACY: attach ONLY a REDACTED clone. The raw leaf must never become the cause —
                    // Sentry serializes Error.cause as a linked exception, which would ship the raw
                    // message/stack and bypass sanitizeStartError. toSanitizedCause() scrubs
                    // name/message/stack first. `.cause` is set as a property (not the ctor option) to
                    // stay ES2020-safe. The raw leaf stays inside TranscriptionService (getStartError).
                    const wrapper = new Error(`TRANSCRIPTION_START_DID_NOT_RECORD:${serviceState}`);
                    const rawLeaf = (service as { getStartError?: () => Error | null }).getStartError?.();
                    const safeCause = toSanitizedCause(rawLeaf);
                    if (safeCause) (wrapper as Error & { cause?: unknown }).cause = safeCause;
                    throw wrapper;
                }
                // #1033 (4): the service has CONFIRMED it is recording — latch the producing engine now. This
                // is the immutable identity of this recording: later service callbacks reporting another mode
                // are rejected, and final attribution must match it. Cleared on save / confirmed discard / the
                // next recording's start boundary.
                this.recordingEngineMode = (service.getMode?.() as TranscriptionMode | null | undefined) ?? mode;
                pushNativeRuntimeTrace('controller_producer_latched', { latchedMode: this.recordingEngineMode });

                // #1431 — THE ATTEMPT IS ACCEPTED HERE, and only here: the service has confirmed RECORDING,
                // the producer is latched, and this start still owns the lifecycle and the recording. From
                // this moment the intent is no longer pending but is still the rightful owner, so the
                // tuple below is what authorises the RECORDING publish. Recorded BEFORE the invariant
                // runs, because the invariant is what consults it.
                this.acceptedAttempt = {
                    intentToken: intent.token,
                    lifecycleVersion: this.lifecycleVersion,
                    recordingId,
                    serviceGeneration: this.serviceGeneration,
                    service,
                };
                this.servicesThatRecorded.add(service);

                // NOW the invariant may run: the service has confirmed RECORDING, so publishing the state
                // is a report of something that happened rather than a prediction. See the note above the
                // shadow bind for why it cannot run before this point.
                await this.checkRecordingInvariant(_token, intent.token);

                this.isEmissionsSafe = true;
                if (_token.cancelled || _token.version !== this.lifecycleVersion) {
                    await this.transition('READY', undefined, _token);
                    return;
                }

                /**
                 * #1422 — THE PREVIOUS TAKE'S AFTER-STATE RETIRES HERE, ATOMICALLY, AND NOT BEFORE.
                 *
                 * Two earlier placements were wrong: the START BOUNDARY assumes the start succeeds (lock, auth,
                 * microphone, acquisition and engine start can all still refuse, which stranded the previous review at
                 * a permanent "Loading…"), and immediately after the producer latch is before this ownership check, so
                 * a superseded start returning RECORDING late could clear the SUCCESSOR's identity on its way out.
                 *
                 * Here the service has confirmed RECORDING and this start has just proven it still owns the lifecycle
                 * and the token. `acceptedAttempt` is re-read rather than assumed, so a successor accepted in between
                 * owns it and this take retires nothing. All three retire TOGETHER: retiring only the identity left A's
                 * settled analysis and N/N coverage on screen beside a transcript that was no longer addressable.
                 */
                const acceptedHere = this.acceptedAttempt;
                if (acceptedHere
                    && acceptedHere.intentToken === intent.token
                    && acceptedHere.recordingId === recordingId
                    && acceptedHere.serviceGeneration === this.serviceGeneration) {
                    const store = useSessionStore.getState();
                    store.setCompletedSessionId(null);
                    store.setSavedTakeSnapshot(null);
                    store.setRecoveredSaveSessionId(null);
                    this.recoverableSaveFailureStatus = null;
                    store.setFinalizedAnalysis(null);
                    store.setObjectiveCoverageResult(null);
                    clearLocalMeaning(); // #16: a new take; nothing still checking the last one may publish.
                    acceptPracticeCue(recordingId, store.activeObjectiveBrief, intent.practiceCue); // Only the take Practice again asked for keeps its cue.
                } else {
                    pushNativeRuntimeTrace('controller_prior_after_state_retirement_refused', {
                        hasAccepted: Boolean(acceptedHere),
                    });
                }

                if (service && service.fsm?.is('DOWNLOAD_REQUIRED')) {
                    // #1415 — the same preparation path as the catch branch, reached when the service
                    // reports DOWNLOAD_REQUIRED without throwing. Transitioning straight to READY here
                    // would resume the intent against a model that is still absent; going through
                    // DOWNLOAD_REQUIRED drives the download first, exactly as a click should.
                    this.setEngineReady(false);
                    this.detachService(service);
                    if (isCurrentIntent(intent.token) && !intent.resumed) {
                        await this.transition('DOWNLOAD_REQUIRED', undefined, _token);
                        void Promise.resolve()
                            .then(() => this.initiateModelDownload(this.policy?.preferredMode ?? 'private'))
                            .catch((downloadErr: unknown) => {
                                retireRecordingIntent('acquisition_failed', intent.token,
                                    downloadErr instanceof Error ? downloadErr : undefined);
                            });
                        return;
                    }
                    retireRecordingIntent('acquisition_failed', intent.token,
                        new Error('RECORDING_START_MODEL_UNAVAILABLE'));
                    await this.transition('READY', undefined, _token);
                    return;
                }
                this.setEngineReady(true);
                this.isEmissionsSafe = true;
                // (Owner + initial-save recovery context were established BEFORE startTranscription — #1033 (1).)
                pushNativeRuntimeTrace('controller_recording_invariant_start');
                await this.checkRecordingInvariant(_token, intent.token);
                pushNativeRuntimeTrace('controller_recording_invariant_done');

                if (userId) {
                    // #1033 / #1161 (Option 2): the session is persisted ONLY here — after RECORDING is CONFIRMED
                    // (past the not-recording throw + DOWNLOAD_REQUIRED early-return above) — so a start that never
                    // reaches recording creates no session. The negotiated/actual mode is now settled.
                    const negMode = service.getMode() || 'unknown';
                    const idempotencyKey = saveIdentity;
                    // #1320: Private is the only customer engine — the metadata fallback reflects it (no Web-Speech).
                    const metadata = service.getMetadata?.() || unknownEngineSaveMetadata();

                    // #1161 (finding 6): enrich the initial-save recovery context with the SAME engine provenance
                    // this save uses, so an initial-save RETRY recreates the row with identical engine identity.
                    if (this.pendingInitialSaveContext && this.pendingInitialSaveContext.userId === userId) {
                        this.pendingInitialSaveContext = {
                            ...this.pendingInitialSaveContext, mode: negMode,
                            engineVersion: metadata.engineVersion, modelName: metadata.modelName, deviceType: metadata.deviceType,
                        };
                    }

                    this.updateSessionPersisted(false);
                    pushNativeRuntimeTrace('controller_placeholder_save_start', { mode: negMode });
                    // #1258 (Codex P1 r4273828969, r4275389946): the take began when the SERVICE confirmed recording — its own
                    // stamp at ENGINE_STARTED, taken before the invariant check and this save, so an acceptance made in that gap
                    // still sorts after this take. An unknown start is not remembered, so the binding fails closed.
                    const serviceStartedAtMs = service.getStartTime();
                    const takeStartedAtIso = serviceStartedAtMs ? new Date(serviceStartedAtMs).toISOString() : null;
                    const saveResult = await saveSession(
                        { user_id: userId, title: `Session ${new Date().toISOString()}`, duration: 0, total_words: 0, engine: negMode, ...(admittedLeaseId ? { lease_id: admittedLeaseId } : {}), ...productMarkerFor(this.recordingProgressMode) },
                        { id: userId } as UserProfile, negMode, idempotencyKey, metadata);
                    pushNativeRuntimeTrace('controller_placeholder_save_done', { status: saveResult.status });
                    if (saveResult.status === 'usage_exceeded') {
                        noteAccessRefused(userId ?? null, saveResult.error ?? 'usage_exceeded');
                        throw new Error(`Usage limit exceeded${saveResult.error ? `: ${saveResult.error}` : ''}`);
                    }
                    if (saveResult.status === 'failed') {
                        // #2079: the server already admitted this recording. An uncertain transport failure
                        // creating its placeholder must not interrupt the microphone; retain its original
                        // admission and finish normally at Stop. Explicit server refusals still fail closed.
                        if (saveResult.reason === 'rpc_error' && saveResult.uncertain === true && admittedLeaseId && stillOurs()) {
                            logger.warn('[controller] admitted take placeholder unconfirmed; retaining same-take save context');
                            return;
                        }
                        throw new Error(saveResult.reason === 'lease_not_held' ? LEASE_NOT_HELD_MESSAGE : 'Session save failed');
                    }
                    const dbSession = saveResult.session;

                    // `saveSession` is the second real suspension point, and the mutations below are the
                    // damaging ones: writing our database id into `this.sessionId`, marking the store
                    // persisted, and rebinding shadow state. A hard reset during this await can start B,
                    // and A resolving afterwards would attribute A's row to B's recording — a saved
                    // session belonging to the wrong take, which is exactly the corruption this branch
                    // exists to prevent. The row itself is already written and is not lost; it is simply
                    // no longer ours to bind.
                    if (!stillOurs()) {
                        pushNativeRuntimeTrace('controller_save_superseded', { recordingId });
                        return;
                    }

                    if (dbSession) {
                        this.sessionId = dbSession.id;
                        if (takeStartedAtIso) this.rememberTakeStart(dbSession.id, takeStartedAtIso);
                        this.applyPrivateTelemetryContext();
                        // #1161 (Option 2): ATOMICALLY bind the pre-session intent (registered before start) to the
                        // session this recording just produced. AWAITED; a bind failure/miss ⇒ the session resolves
                        // definitively unattributed later (no authority); recording unaffected. Only local trusted
                        // engines registered an intent, so only they bind. Cloud never binds.
                        if (negMode === 'private') {
                            try {
                                const bind = await getSupabaseClient().functions.invoke('attest-session-engine', {
                                    body: { op: 'bind', sessionId: dbSession.id, recordingKey: saveIdentity },
                                });
                                if (bind?.error) logger.warn({ err: bind.error, sessionId: dbSession.id }, '[controller] attribution intent bind failed — session will be unattributed');
                            } catch (e) {
                                logger.warn({ e, sessionId: dbSession.id }, '[controller] attribution intent bind threw — session will be unattributed');
                            }
                        }
                        // The bind above is awaited too, so ownership is asked once more before the
                        // shadow rebind — the last shared mutation on this path.
                        if (!stillOurs()) {
                            pushNativeRuntimeTrace('controller_bind_superseded', { recordingId });
                            return;
                        }
                        // #1033 (1): the row now EXISTS — the pre-session initial-save window is closed.
                        this.pendingInitialSaveContext = null;
                        // #891 Phase 5.7 (SHADOW): bind the real DB id + negotiated mode into the already-running
                        // shadow engine WITHOUT resetting — events captured since the early start are preserved.
                        this.rebindShadowSession(this.sessionId, negMode);
                    }

                    if (!stillOurs()) {
                        // Only transition when the LIFECYCLE is still ours; if a successor owns it,
                        // moving it to READY would settle B's recording from A's continuation.
                        if (!_token.cancelled && _token.version === this.lifecycleVersion) {
                            await this.transition('READY', undefined, _token);
                        }
                        return;
                    }

                    const currentState = this.getState();
                    if (dbSession && service && (
                        currentState === 'RECORDING' ||
                        currentState === 'ENGINE_INITIALIZING' ||
                        currentState === 'STOPPING'
                    )) {
                        service.setSessionId?.(dbSession.id);
                        this.startHeartbeat(dbSession.id, service);
                    }
                }
            } catch (err: unknown) {
                this.isEmissionsSafe = false;
                if (err instanceof CaptureWithheldError) {
                    await this.settleWithheldCapture(err, service, intent, _token);
                    return;
                }
                // #1415 — PREPARATION IS NOT FAILURE.
                //
                // `executeStrategy` refuses to start from any state but READY and throws
                // TRANSCRIPTION_START_BLOCKED_STATE. On a cold first visit that state is
                // DOWNLOAD_REQUIRED — the expected first-visit path, not a fault — and treating it as
                // one is what put the runtime in FAILED_VISIBLE with the user's intent discarded.
                //
                // The intent is KEPT, preparation is shown, and the download is driven. When the
                // runtime reaches READY the intent is claimed exactly once and the recording starts,
                // with no second click.
                if (this.isPreparationRequiredError(err) && isCurrentIntent(intent.token) && !intent.resumed) {
                    pushNativeRuntimeTrace('controller_start_awaiting_preparation', {
                        recordingId, intentToken: intent.token,
                    });
                    // Drop the service that just refused. Its FSM is parked in DOWNLOAD_REQUIRED, and
                    // reusing it means the resumed start is refused for the SAME reason without the
                    // engine ever being re-initialised — the resume fires, fails identically, and the
                    // user is back in FAILED_VISIBLE having gained nothing. This mirrors what the
                    // existing DOWNLOAD_REQUIRED branch on the success path already does.
                    this.setEngineReady(false);
                    this.detachService(service);
                    await this.transition('DOWNLOAD_REQUIRED', undefined, _token);
                    // Drive the preparation the user's click implicitly asked for. Failure to even
                    // begin it retires the intent, so a click can never wait forever on nothing.
                    // Wrapped rather than called bare: a SYNCHRONOUS throw from the download entry
                    // would otherwise escape this catch and leave the intent pending with no
                    // preparation running — a click waiting forever on nothing, which is the failure
                    // mode this whole branch exists to remove.
                    void Promise.resolve()
                        .then(() => this.initiateModelDownload(this.policy?.preferredMode ?? 'private'))
                        .catch((downloadErr: unknown) => {
                            // TOKEN-SCOPED. This handler is asynchronous and can fire long after its
                            // attempt stopped being current: the user clicks again, a newer intent is
                            // minted, and THEN the old download rejects. Unscoped, that stale failure
                            // retires the newer intent and silently cancels a recording the user is
                            // actively asking for — the precise scenario `recordingIntent`'s token
                            // scoping exists to prevent, defeated by its own caller.
                            //
                            // The real cause travels too, so the caller is rejected with the failure
                            // that happened rather than a generic retirement message.
                            retireRecordingIntent('acquisition_failed', intent.token,
                                downloadErr instanceof Error ? downloadErr : undefined);
                            logger.warn({ downloadErr }, '[controller] #1415 preparation could not start; intent retired');
                        });
                    return;
                }
                // Any other start failure retires the intent: a wish the system could not honour must
                // not be honoured later, silently, when something unrelated reaches READY.
                retireRecordingIntent('acquisition_failed', intent.token, err as Error);
                await this.transition('FAILED', err as Error, _token, intent?.token);
                throw err;
            }
        }).catch((queueErr: unknown) => {
            // BACKSTOP. The inner catch settles the failures it knows about, but a throw from the
            // queue itself — or from anything before that catch is reached — would otherwise leave the
            // caller awaiting a promise nothing ever settles. A hung Start is worse than a failed one:
            // the user sees no error and no recording, which is the shape of the original defect.
            //
            // Retiring by TOKEN means this is a no-op once the attempt has already settled, so a
            // successful start is never retroactively reported as a failure.
            retireRecordingIntent('acquisition_failed', intent.token,
                queueErr instanceof Error ? queueErr : new Error('RECORDING_START_FAILED'));
        });

        // #1415 — the caller awaits the RECORDING authority, not the first leg of the attempt.
        return started;
    }

    /**
     * #1415 — is this start refusal "the model is not ready yet" rather than "the start failed"?
     *
     * Matched on the service's own blocked-state contract and the PREPARATION states only. A refusal
     * from INIT_FAILED or FAILED is a genuine failure and must keep its visible error: retrying it
     * automatically would loop a broken engine forever while the user watches a preparing spinner.
     */
    private isPreparationRequiredError(err: unknown): boolean {
        const message = (err as { message?: string } | null)?.message ?? '';
        if (!message.startsWith('TRANSCRIPTION_START_BLOCKED_STATE:')) return false;
        const blockedState = message.slice('TRANSCRIPTION_START_BLOCKED_STATE:'.length);
        return blockedState === 'DOWNLOAD_REQUIRED'
            || blockedState === 'DOWNLOADING'
            || blockedState === 'DOWNLOAD_COMPLETE'
            || blockedState === 'ENGINE_INITIALIZING';
    }

    /**
     * ✅ HARD RESET (Synchronous Barrier)
     * 1. version++, 2. Cancel tokens, 3. Clear activeTasks, 4. Clear Queue
     */
    /**
     * The synchronous half of a hard reset, shared by `reset()` and `hardResetAwaited()` so the two can
     * never drift. Returns the detached service for the caller to destroy, or SOFT_RESET when the soft
     * path already handled it.
     */
    private applyHardResetState(reason: string): TranscriptionService | null | typeof SOFT_RESET {
        if (reason === 'subscriber_unmount') {
            logger.debug('[SpeechRuntimeController] Soft reset: Detaching subscriber (preserving engine)');
            if (this.serviceUnsubscribe) {
                this.serviceUnsubscribe();
                this.serviceUnsubscribe = null;
            }
            return SOFT_RESET;
        }

        logger.warn({ reason, state: this.state }, '[SpeechRuntimeController] HARD RESET triggered');
        // Sam 1792467541: an explicit hard reset (reload, take-over, sign-out) is the recovery for an unproven retirement.
        // Nothing else — not another unmount's lifecycle churn — may discharge that debt.
        this.unresolvedRetirement = null;

        // 1. Monotonic Boundary Cut (FIRST)
        this.lifecycleVersion++;

        // #1033: a HARD reset (navigation/logout/account change/manual) must clear the engine-selection lock
        // and any unresolved-attribution retry so state cannot leak across users/sessions. (The soft
        // 'subscriber_unmount' reset returns earlier and PRESERVES an in-flight recovery.)
        this.engineSelectionIntentLocked = false;
        this.markRecordingResolved();
        this.pendingAttributionRetry = null;
        this.pendingFullSaveRetry = null;
        // A hard reset retires the left take for good (never re-armed): its fence goes too, so it cannot hold Start.
        this.leaveFence = null;
        this.pendingDiscardSettlement = null;
        // #1258 R1: a hard reset drops queued commands and starts a new lifecycle; no earlier Stop carries over.
        this.stopAcceptedForRecordingId = null;
        // G5 (#1880): a hard reset retires the take; its verdict does not carry over. A recorded outcome stays true.
        this.shortStopVerdictRecordingId = null;
        this.recordingProgressMode = { mode: 'unknown' };
        this.recordingLogin = null;

        // 2. Cancel tokens & Clear registry
        this.activeTasks.forEach(t => t.cancelled = true);
        this.activeTasks.clear();

        // 3. Reset Queue
        this.commandQueue = Promise.resolve();

        // 4. Detach the service. DESTRUCTION IS THE CALLER'S CHOICE: `reset()` keeps the historical
        //    fire-and-forget behaviour, `hardResetAwaited()` waits for it.
        const svc = this.detachService();
        if (svc) {
            this.stopWatchdog();
            this.stopHeartbeat();
        }

        this.serviceUnsubscribe = null;
        this.setEngineReady(false);
        this.resetTranscriptLifecycle();
        syncRuntimeState('IDLE', null);
        useSessionStore.getState().setRuntimeState('IDLE');
        this.updateSessionPersisted(false);
        syncProfileReady(false);
        this.initialized = false;
        this.readyPromise = null;
        this.isSubscriberReady = false;
        this.resetEphemeralState(reason);

        return svc;
    }

    /**
     * Hard reset, FIRE AND FORGET. Historical behaviour, unchanged: state is cleared synchronously and
     * destruction plus the transitions run unawaited.
     */
    public reset(reason: string = 'manual'): void {
        const svc = this.applyHardResetState(reason);
        if (svc === SOFT_RESET) return;
        if (svc) {
            svc.destroy().catch((destroyError) => {
                logger.warn({ destroyError, reason, state: this.state, lifecycleVersion: this.lifecycleVersion },
                    '[SpeechRuntimeController] Service destroy failed during hard reset');
            });
        }
        void this.transition('TERMINATED');
        void this.transition('IDLE');
    }

    /**
     * THE SAME hard reset, AWAITED. Resolves only once the old service is destroyed and the lifecycle
     * has transitioned.
     *
     * WHY THIS EXISTS. `reset()` clears state synchronously and leaves destruction and both transitions
     * running unawaited, so a caller cannot tell when the previous engine is actually gone. Polling the
     * published state is not a substitute: at the moment a model switch begins the state is already
     * READY — that is why the switch was permitted — so a settled-state check passes on its first read,
     * before the reset has changed anything. Two engines could then briefly share one worker.
     *
     * Ownership sits here, with the controller that owns the lifecycle, rather than in the caller.
     */
    public async hardResetAwaited(reason: string): Promise<void> {
        const svc = this.applyHardResetState(reason);
        if (svc === SOFT_RESET) return;
        if (svc) {
            // A REJECTED DESTROY PROPAGATES. It was previously logged and stepped over, which is the
            // dangerous reading: "detached" is a fact about our reference, not about the worker. If
            // destruction failed, the old engine may still hold the worker and the microphone, and
            // starting the next one on top is precisely the two-engines-one-worker state this awaited
            // path exists to prevent. Refusing the switch is recoverable; a silent overlap is not.
            try {
                await svc.destroy();
            } catch (destroyError) {
                logger.warn({ destroyError, reason, state: this.state, lifecycleVersion: this.lifecycleVersion },
                    '[SpeechRuntimeController] Service destroy FAILED during awaited hard reset');
                await this.transition('TERMINATED');
                await this.transition('IDLE');
                throw destroyError instanceof Error ? destroyError : new Error(String(destroyError));
            }
        }
        await this.transition('TERMINATED');
        await this.transition('IDLE');
    }

    /**
     * #1476 PM RETURN — TRY TO PROVE THE ENGINE IS OFF, WITHOUT DISTURBING THE TAKE'S OUTCOME. Used after a take has ended
     * (a normal stop, a stop whose engine failed to stop, or a failure) when an engine is not yet confirmed stopped: run the
     * existing bounded destroy on the attached service if it is the unconfirmed one, then wait (bounded) for the proof.
     * It changes no runtime state and never touches `pendingFullSaveRetry` / `pendingAttributionRetry`, so Retry Save and
     * the visible outcome are preserved. `terminal` only when proven; otherwise `unconfirmed` — keep the account lease.
     */
    public async confirmEngineShutdown(boundMs: number = 10_000): Promise<'terminal' | 'unconfirmed'> {
        if (!hasEngineNotConfirmedStopped()) return 'terminal';
        const deadline = Date.now() + boundMs;
        const svc = this.service;
        if (svc && !svc.isServiceDestroyed()) {
            this.detachService(svc);
            this.stopWatchdog();
            this.stopHeartbeat();
            this.setEngineReady(false);
            const settled = await new Promise<boolean>((resolve) => {
                const timer = setTimeout(() => resolve(false), boundMs);
                svc.destroy().then(() => { clearTimeout(timer); resolve(true); }, () => { clearTimeout(timer); resolve(true); });
            });
            if (!settled) return 'unconfirmed';
        }
        while (hasEngineNotConfirmedStopped()) {
            if (Date.now() >= deadline) return 'unconfirmed';
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return 'terminal';
    }

    /**
     * #1476 Codex P1 on c4fd77b2 — IS THIS TAB'S ENGINE CONFIRMED OFF? Read-only. True only when no engine in this tab
     * awaits a proven stop (TranscriptionService's registry). A failure transition (RECORDING → FAILED) does not stop the engine by
     * itself — the heartbeat-failure path destroys the service only after that transition — so the account lease must
     * not be released on the state change alone.
     */
    public isEngineTerminal(): boolean {
        // PM RETURN: not the FSM (destroy() enters TERMINATED before termination finishes) and not attachment (services
        // are detached before they are destroyed) — only a PROVEN stop, tracked by the service itself.
        return !hasEngineNotConfirmedStopped();
    }

    /**
     * #1476 PM pre-push review of the 54576db9 correction — RETIRE THE ENGINE WHEN THE SESSION PAGE GOES AWAY.
     *
     * The page's unmount reset is deliberately SOFT (it only detaches the subscriber), so without this a Start still
     * preparing on an unmounted page can begin recording when its model lands, and a stop that rejected before shutdown
     * leaves the engine live. Bounded, explicit, and it preserves recoverable work:
     *  1. the pending Start intent is retired (`navigated`), so preparation can never become a recording;
     *  2. a recording, or a failure still holding the engine, goes through the normal stop-and-save path (bounded);
     *  3. whatever is not then at rest is cut: in-flight tasks cancelled, the service detached and DESTROYED (the
     *     microphone stops and the engine is terminated), awaited within the bound.
     * Unlike a hard reset it does NOT clear `pendingFullSaveRetry`, `pendingAttributionRetry` or the unresolved-recording
     * flag: the durable Retry Save survives. Returns `terminal` only when no engine can still run here; `unconfirmed`
     * when destruction was rejected or did not complete in time — the caller must then keep the account's lease and say so.
     */
    public async retireEngineForUnmount(boundMs: number = 10_000, onLateTerminal?: () => void): Promise<'terminal' | 'unconfirmed'> {
        // PM pre-push RETURN 2: success, rejection and timeout are different answers. A rejected stop is survivable (the
        // engine is then destroyed); a rejected DESTROY is not confirmation the engine is off.
        const within = <T,>(p: Promise<T>): Promise<'ok' | 'rejected' | 'timeout'> => new Promise((resolve) => {
            const timer = setTimeout(() => resolve('timeout'), boundMs);
            p.then(() => { clearTimeout(timer); resolve('ok'); }, () => { clearTimeout(timer); resolve('rejected'); });
        });
        retireRecordingIntent('navigated');
        this.releaseRefusedStartLock();

        let stopOutlastedBound: string | null = null;
        let outlastingStopSettled = false;
        if (this.state === 'RECORDING' || this.state === 'STOPPING' || this.state === 'FAILED' || this.state === 'FAILED_VISIBLE') {
            const stopping = this.stopRecording();
            // Return during save (Sam, Dec 14): past the bound this retirement fences the stop's publications (the lifecycle
            // bump below), but the save it started is still out. If that save then fails, the stop arms Retry Save where
            // nothing tells the page: Start stays enabled and is refused ("Finish saving your previous recording…") with no
            // Retry Save on screen. When that stop settles, publish the lock the controller holds: its own lock predicate
            // and resolution kind, and nothing of the stop's (no status, runtime or latch).
            if (await within(stopping) === 'timeout') {
                stopOutlastedBound = this.stopAcceptedForRecordingId;
                const leftRecordingId = stopOutlastedBound;
                // Settled: the save has answered. Its own path has already armed Retry Save on failure (the fence let it),
                // so the fence's job is done; drop it so Start is held by Retry Save alone, or freed when the save landed.
                const publishHeldRetry = (): void => {
                    outlastingStopSettled = true;
                    const fenceWasThisTake = this.leaveFence?.recordingId === leftRecordingId;
                    if (fenceWasThisTake) this.leaveFence = null;
                    if (fenceWasThisTake || this.pendingFullSaveRetry || this.pendingAttributionRetry) this.publishLockState();
                };
                void stopping.then(publishHeldRetry, publishHeldRetry);
            }
        }
        // Sam 1792467541: an earlier retirement whose engine was never proven off is still outstanding. A repeated cleanup with
        // nothing attached has nothing of its own to retire, so it must not churn the lifecycle (which would make that debt
        // look superseded) or report 'terminal' — the caller keeps the lease and says so, as for the first cleanup.
        // Sam 1792468869 — the IN-FLIGHT variant: an earlier retirement's destroy is still pending (its bounded return already
        // said 'unconfirmed'; its late completion is armed). Nothing attached is not "nothing to do" — JOIN that obligation,
        // within this call's own bound, rather than churn the lifecycle (which would void its owner-fenced completion). Still
        // pending at the bound: a bounded 'unconfirmed', and the earlier retirement completes — once — when it can.
        const inFlight = this.pendingRetirement;
        if (inFlight && this.service === null) {
            const joined = await within(inFlight);
            if (joined !== 'ok' || this.pendingRetirement !== null) {
                pushNativeRuntimeTrace('controller_unmount_retire_joined_pending', { state: this.state, joined });
                return 'unconfirmed';
            }
        }
        if (this.unresolvedRetirement && this.service === null) {
            pushNativeRuntimeTrace('controller_unmount_retire_unresolved_outstanding', { state: this.state });
            return 'unconfirmed';
        }
        const atRest = (): boolean => this.state === 'IDLE' || this.state === 'READY' || this.state === 'TERMINATED' || this.state === 'DOWNLOAD_REQUIRED';
        const preparing = this.state === 'INITIATING' || this.state === 'ENGINE_INITIALIZING' || this.state === 'DOWNLOAD_REQUIRED';
        if (atRest() && !preparing && !hasEngineNotConfirmedStopped()) return 'terminal';

        logger.warn({ state: this.state }, '[SpeechRuntimeController] retiring the engine for unmount');
        this.lifecycleVersion++;
        // Only while that stop is still out: one that settled meanwhile has already armed (or not needed) Retry Save.
        this.leaveFence = stopOutlastedBound && !outlastingStopSettled
            ? { recordingId: stopOutlastedBound, lifecycleVersion: this.lifecycleVersion, startAcceptanceGeneration: this.startAcceptanceGeneration, authEpoch: authEpoch() }
            : null;
        if (this.leaveFence) this.publishLockState();
        this.activeTasks.forEach((t) => { t.cancelled = true; });
        this.activeTasks.clear();
        this.commandQueue = Promise.resolve();
        const svc = this.detachService();
        // #1593 (Sam 1792445123): the destroy below is awaited for up to its bound, and a hard reset or a successor Start
        // can take the runtime in that window. This retirement owns the runtime only while nothing replaced it since the
        // detach; once superseded it publishes nothing, and its receipt speaks only for ITS OWN engine.
        const retirement = { version: this.lifecycleVersion, generation: this.serviceGeneration, starts: this.startAcceptanceGeneration };
        // The retired take's finalization latch, if its stop armed one: a cancelled stop never reaches its own release, so
        // the retirement releases EXACTLY that latch when it completes — never one a newer take armed (strict identity).
        const retiredLatch = this.finalizingOwner;
        const superseded = (): boolean => !this.ownsRetirement(retirement);
        const ownReceipt = (): 'terminal' | 'unconfirmed' => (svc
            ? (svc.didConfirmTermination() ? 'terminal' : 'unconfirmed')
            : (hasEngineNotConfirmedStopped() ? 'unconfirmed' : 'terminal'));
        // Codex P2 r4320680220: published until this retirement settles, so a Start accepted meanwhile waits for it.
        let settleRetirement!: () => void;
        const settled = new Promise<void>((resolve) => { settleRetirement = resolve; });
        this.pendingRetirement = settled;
        // Settled WITHOUT reaching its own IDLE while it still owns the runtime: keep that as an unresolved retirement, so a
        // later Start refuses truthfully (or recovers on later proof) instead of being absorbed by the stale state.
        const finish = (completed: boolean): void => {
            if (this.pendingRetirement === settled) this.pendingRetirement = null;
            // The OLDEST outstanding debt is kept: a later retirement never replaces it.
            if (!completed && this.ownsRetirement(retirement) && !this.unresolvedRetirement) this.unresolvedRetirement = { retired: svc, retirement };
            settleRetirement();
        };
        let lateArmed = false;
        let completed = false;
        try {
            if (svc) {
                this.stopWatchdog();
                this.stopHeartbeat();
                const destroying = svc.destroy();
                const destroyed = await within(destroying);
                // A destroy() that RESOLVED can still hide a termination that threw (it is caught and logged inside), and a
                // preparing engine is not in the live-engine registry: only the service's own affirmative result proves it off.
                if (destroyed !== 'ok' || hasEngineNotConfirmedStopped() || !svc.didConfirmTermination()) {
                    pushNativeRuntimeTrace('controller_unmount_retire_unconfirmed', { state: this.state, destroy: destroyed });
                    // Only a TIMEOUT can still end well: finish this retirement if its destruction later succeeds. It stays
                    // pending until then, so an accepted Start keeps waiting for it rather than for this bounded return.
                    if (destroyed === 'timeout') {
                        lateArmed = true;
                        void destroying
                            .then(() => this.completeLateRetirement(retirement, svc, onLateTerminal, retiredLatch), () => false)
                            .then((done) => finish(done), () => finish(false));
                    }
                    return 'unconfirmed';
                }
            }
            if (superseded()) {
                pushNativeRuntimeTrace('controller_unmount_retire_superseded', { state: this.state, phase: 'after_destroy' });
                return ownReceipt();
            }
            this.setEngineReady(false);
            // Codex P2 r4320680220: SCOPED to the retired attempt (its intent was retired at the top, `navigated`), so it can
            // never retire an accepted successor's intent — the same rule as the late path.
            await this.transition('TERMINATED', undefined, undefined, RETIRED_ATTEMPT_INTENT);
            if (superseded()) {
                pushNativeRuntimeTrace('controller_unmount_retire_superseded', { state: this.state, phase: 'after_terminated' });
                return ownReceipt();
            }
            await this.transition('IDLE');
            completed = true;
            this.releaseRetiredLatch(retiredLatch);
            return hasEngineNotConfirmedStopped() || this.unresolvedRetirement ? 'unconfirmed' : 'terminal';
        } finally {
            if (!lateArmed) finish(completed);
        }
    }

    /**
     * #1593 case 4 (CLI 0ae7573b) — A RETIREMENT THAT TIMED OUT, THEN SUCCEEDED. The bounded wait returned `unconfirmed`
     * before its TERMINATED/IDLE transitions, and nothing ever completed them: the runtime stayed ENGINE_INITIALIZING or
     * DOWNLOAD_REQUIRED with no service, so Start stayed disabled after the engine was off. Completed here only for THIS
     * retirement and only on proof: no hard reset or new lifecycle since (version), no service attached or replaced since
     * (generation), the retiring service's OWN termination affirmatively confirmed (Sam RETURN on 77780845: a caught rejection
     * and an empty registry are not proof), and the runtime still the preparation it retired. A rejected or still-hung
     * termination completes nothing, and a successor's runtime, finalization or lease is never touched.
     */
    /** Resolves true only when THIS retirement reached its own IDLE; false when it published nothing or stood down. */
    private async completeLateRetirement(retirement: RetirementOwnership, retired: TranscriptionService, onLateTerminal?: () => void, retiredLatch: LatchOwner | null = null): Promise<boolean> {
        if (!this.ownsRetirement(retirement)) return false;
        // Affirmative proof from the retiring service itself: its termination resolved (a caught rejection is not proof).
        if (!retired.didConfirmTermination() || hasEngineNotConfirmedStopped()) return false;
        // Codex P1 r4320483450: a retirement that began from RECORDING/STOPPING/FAILED is left there when its bounded stop
        // also timed out (the lifecycle bump cancels that stop's continuation), so those states are completed too — exactly
        // the states the in-bound path completes. The ownership tuple above, not the state, proves no successor took over.
        const retiredStates: ReadonlyArray<string> = ['INITIATING', 'ENGINE_INITIALIZING', 'DOWNLOAD_REQUIRED', 'RECORDING', 'STOPPING', 'FAILED', 'FAILED_VISIBLE'];
        if (!retiredStates.includes(this.state)) return false;
        pushNativeRuntimeTrace('controller_unmount_retire_late_terminal', { state: this.state });
        this.setEngineReady(false);
        // Codex P2 r4320680220 (Sam SOURCE RETURN 1792461197): a successor Start is ACCEPTED synchronously — selection lock
        // and intent minted — before any queued work attaches a service, so the tuple above cannot see it. The retired
        // take's own intent was already retired at detach (`navigated`), so this TERMINATED is SCOPED to that retired attempt
        // and can never retire a successor's pending intent. The runtime still finalizes: the old engine is proven off and
        // nothing is attached, so IDLE is the truthful state — and the one an accepted successor's queued Start proceeds from,
        // instead of being absorbed by the retired take's stale preparation state.
        await this.transition('TERMINATED', undefined, undefined, RETIRED_ATTEMPT_INTENT);
        // Codex P2 r4317105661: transition() awaits, so a hard reset or a successor that attached a service in that window
        // owns the runtime now — recheck this retirement's tuple before publishing anything else. (A Start accepted in that
        // window resets TERMINATED → IDLE and attaches its service in the same synchronous run, so the generation check
        // covers it.)
        if (!this.ownsRetirement(retirement)) return false;
        await this.transition('IDLE');
        if (this.ownsRetirement(retirement)) this.releaseRetiredLatch(retiredLatch);
        // Codex P2 r4320680220 (Sam 1792462080): lease authority is COUNT-based, not pending-based. Once any Start has been
        // accepted since the detach, the retired take never regains it — not even after that successor settles or cancels.
        if (this.ownsRetirement(retirement) && this.startAcceptanceGeneration === retirement.starts
            && this.getState() === 'IDLE' && !hasEngineNotConfirmedStopped()) onLateTerminal?.();
        return true;
    }

    /**
     * Found 2026-10-20 03:01 UTC, Sam 1792465458: a retirement that COMPLETED on affirmative proof (its own IDLE, ownership
     * unchanged) releases the retired take's finalization latch. The retirement's lifecycle bump fenced that take's stop
     * continuation, so only its hung-stop timeout would ever release it; until then every Start was refused as "finalization
     * in progress" while the runtime already reported IDLE. Released only through the strict captured-owner identity, so a
     * latch any other take armed is never touched; an UNPROVEN retirement releases nothing. Durable recovery state and the
     * unsaved-recording guard are not touched.
     */
    private releaseRetiredLatch(retiredLatch: LatchOwner | null): void {
        if (!retiredLatch || this.finalizingOwner !== retiredLatch) return;
        this.releaseFinalizingIfOwner('engine_retirement_completed', retiredLatch.lifecycleVersion, retiredLatch);
    }

    /** The retirement still owns the runtime: no hard reset or new lifecycle (version), no service attached or replaced (generation, service). */
    private ownsRetirement(retirement: RetirementOwnership): boolean {
        return this.lifecycleVersion === retirement.version && this.serviceGeneration === retirement.generation
            && this.service === null;
    }

    private resetEphemeralState(reason: string = 'unknown'): void {
        if (!(ENV.isE2E && reason === 'subscriber_unmount')) {
            this.emissionQueue = [];
        }
        this.historyQueue = [];
        this.isEmissionsSafe = false;
        this.isSubscriberReady = false;
        useReadinessStore.getState().resetRouterReady();
    }

    public async stopRecording(options?: StopRecordingOptions): Promise<unknown> {
        // G5 (#1861): the caller already told the user this take is too short to save, so it must not be completed.
        const belowMinimumDuration = options?.belowMinimumDuration === true;
        // G5 (#1880): the take this call is about, fixed now, before any queued turn runs.
        const callRecordingId = this.currentRecordingId;
        if (belowMinimumDuration && callRecordingId !== null) {
            this.shortStopVerdictRecordingId = callRecordingId;
        }
        // G5 (#1880, Codex P2 on 0610880d): whether THIS call was told which take it armed for Try again.
        let toldArmedDiscard = false;
        const callerOnUnsettledDiscard = options?.onUnsettledDiscard;
        const runOptions: StopRecordingOptions | undefined = callerOnUnsettledDiscard
            ? { ...options, onUnsettledDiscard: (sessionId: string) => { toldArmedDiscard = true; callerOnUnsettledDiscard(sessionId); } }
            : options;
        const result = await this.runStop(runOptions, belowMinimumDuration);
        const takeResult = callRecordingId !== null && this.lastStopOutcome?.recordingId === callRecordingId
            ? this.lastStopOutcome
            : null;
        // An earlier queued Stop for the same take may have armed the discard slot on this call's verdict; this call
        // was then a no-op and never saw it. Tell the caller about that take's own slot, so its warning is registered
        // and a confirmed Try again retires it. Only that take's session, and only while its slot is still armed.
        if (callerOnUnsettledDiscard && !toldArmedDiscard && takeResult?.outcome === 'discard_unsettled'
            && takeResult.armedDiscardSessionId !== undefined
            && this.pendingDiscardSettlement?.sessionId === takeResult.armedDiscardSessionId) {
            try {
                callerOnUnsettledDiscard(takeResult.armedDiscardSessionId);
            } catch {
                /* the caller's note is best effort */
            }
        }
        if (options?.onTakeOutcome) {
            const outcome: StopTakeOutcome = takeResult ? takeResult.outcome : 'unknown';
            try {
                options.onTakeOutcome(outcome);
            } catch {
                /* the caller's note is best effort */
            }
        }
        return result;
    }

    /** G5 (#1880): records how the accepted Stop resolved its take. */
    private recordStopOutcome(
        recordingId: string | null,
        outcome: Exclude<StopTakeOutcome, 'unknown'>,
        armedDiscardSessionId?: string,
    ) {
        if (recordingId === null) return;
        this.lastStopOutcome = armedDiscardSessionId !== undefined
            ? { recordingId, outcome, armedDiscardSessionId }
            : { recordingId, outcome };
        // The take is decided; its verdict has done its job and must not outlive it.
        if (this.shortStopVerdictRecordingId === recordingId) this.shortStopVerdictRecordingId = null;
    }

    private async runStop(options: StopRecordingOptions | undefined, belowMinimumDuration: boolean): Promise<unknown> {
        // #891 Phase 5.7: the shadow engine is torn down AFTER finalize (see below), not here, so its
        // snapshot includes the committed final transcript before parity is measured. A leftover engine
        // is always disposed by the next startShadowMetricsEngine.
        return this.enqueue(async (token) => {
            const stopEntryMode = this.service?.getMode?.() ?? this.policy?.preferredMode ?? null;
            // #1535 (Codex P2 r4116626845): the STOPPED take's product, captured before any suspension. `sessions.product`
            // is immutable, and a hard reset or a successor recording rewrites the shared `recordingProgressMode` while
            // stopTranscription() is pending — the late-create fallback below must never write theirs.
            const stopProductMarker = productMarkerFor(this.recordingProgressMode);

            const canStop =
                this.state === 'RECORDING' ||
                this.state === 'ENGINE_INITIALIZING' ||
                this.state === 'INITIATING' ||
                this.state === 'FAILED' ||
                this.state === 'FAILED_VISIBLE';

            if (!canStop) {
                return null;
            }
            if (this.currentRecordingId !== null && this.stopAcceptedForRecordingId === this.currentRecordingId) {
                pushNativeRuntimeTrace('controller_stop_duplicate_ignored', { state: this.state });
                return null;
            }
            this.stopAcceptedForRecordingId = this.currentRecordingId;
            // G5 (#1880): the take THIS accepted stop resolves; its outcome is recorded against it.
            const stopRecordingId = this.currentRecordingId;
            const stopOwnerId = this.capturedUserId;
            // #2079: in the no-row Stop path, retain the same initial-save identity before any await.
            const initialAtStop = this.pendingInitialSaveContext;
            const stopLeaseId = initialAtStop && initialAtStop.recordingId === stopRecordingId && initialAtStop.userId === stopOwnerId
                ? initialAtStop.admittedLeaseId ?? null : null;
            const stopSaveIdentity = stopLeaseId ?? stopRecordingId;
            // The identity this take's save belongs to, for any Retry Save it leaves held.
            const stopAuthEpoch = authEpoch();
            const stopSnapshotStore = useSessionStore.getState();
            const frozenAtStop = this.freezeTranscriptLifecycleAtStop();
            pushTranscriptLifecycleTrace('lifecycle:stop', {
                mode: stopEntryMode,
                visibleAtStopLength: frozenAtStop.length,
                committedLength: stopSnapshotStore.transcript.transcript.length,
                partialLength: stopSnapshotStore.transcript.partial.length,
                preview: frozenAtStop.slice(0, 80),
            });
            const wasRecording = this.state === 'RECORDING';
            /**
             * #1431 — CAPTURED HERE, AT THE START OF THE STOP, and not at the terminal.
             *
             * This records the watchdog THIS take armed. Capturing it at terminal entry instead was wrong
             * and its own casualty caught it: by then a successor may already have armed its own, so the
             * "scoped" stop would have disarmed exactly the watchdog it was meant to protect. The value
             * has to be taken before any suspension the successor could arrive during.
             */
            const ownedWatchdogVersion = this.watchdogVersion;
            /**
             * #1431 P1 — captured at the SAME point, and for the same reason: everything below this
             * line contains suspensions a successor can arrive during. `stopAuthority` is what makes
             * "may this stop still publish?" answerable after each one, instead of a warn-and-continue.
             */
            const stopAuthority = this.captureStopAuthority(token.version, this.service, this.sessionId);
            // G5 (review on a95ca10): the owner of THIS take, captured with its authority. A successor's Start rewrites
            // `capturedUserId` during the awaits below, and an unsettled discard must never be recorded for that account.
            const stopOwner = this.capturedUserId ?? null;
            /**
             * #1431 P1 — set ONLY when the rightful owner performs its own terminal lifecycle advance.
             *
             * From that point `stopAuthority`/`token` are stale by design and would classify the owner
             * as superseded. Null until then, so the pre-advance paths keep using the authority that is
             * still correct for them.
             */
            let terminalTuple: { lifecycleVersion: number; serviceGeneration: number; service: TranscriptionService } | null = null;
            // #1089: this sits OUTSIDE the try below, and setTranscriptFinalizing(true) has already run.
            // A throw here would leave finalization latched true forever — and finalization now disables
            // the record control, so that is an unrecoverable lockout rather than a cosmetic flag leak.
            try {
                await this.transition('STOPPING', undefined, token);
            } catch (transitionError) {
                this.releaseFinalizingIfOwner('stopping_transition_failed', stopAuthority.lifecycleVersion, stopAuthority);
                throw transitionError;
            }
            if (token.cancelled || token.version !== this.lifecycleVersion) {
                this.releaseFinalizingIfOwner('superseded_before_stop', stopAuthority.lifecycleVersion, stopAuthority);
                return null;
            }
            // Work point 2, D5: declared outside the try so the catch knows the save already succeeded (a failure
            // after it, such as the owner's destroy() rejecting, must not report the transcript as not saved).
            let sessionCompleted = false;
            try {
                this.stopHeartbeat();
                this.stopWatchdog();
                const service = this.service;
                if (!service) {
                    await this.transition('READY', undefined, token);
                    this.releaseFinalizingIfOwner('no_service', stopAuthority.lifecycleVersion, stopAuthority);
                    return null;
                }

                let result = null;
                let transcriptIncomplete = false;
                let finalDecodeFailed = false;
                let guardedStopStatus: SttStatus | null = null;
                // Identity-bearing persisted-session marker (blocker #5): captured on
                // successful completion so the post-READY persistence write can carry
                // the exact session id + mode for proofs (data-session-persisted-id).
                let persistedSessionMarker: { sessionId: string; mode: string | null } | null = null;
                // A completed Focus Points brief is retired only after the controller publishes the
                // clean READY settlement. Keeping this local to the stop prevents a later attempt or
                // retry from consuming another recording's brief.
                let completedProgressContext: ProgressCompletionContext | null = null;
                logger.info({ wasRecording, state: this.state, sessionId: this.sessionId }, '[DEBUG-STOP] state-check');
                if (wasRecording) {
                    let sessionId = this.sessionId;
                    const startTime = service.getStartTime();
                    // #891 Phase 5.8 precursor (SHADOW): snapshot the LIVE filler counts NOW, before
                    // stopTranscription()'s committed final can re-correct/normalize the store transcript
                    // (and any downstream filler recompute). This is the "live counter" side of the divergence.
                    // DEFENSIVE DEEP COPY: the store may later mutate/replace fillerData in place, so clone the
                    // counts — the snapshot must not drift afterward.
                    this.liveFillerDataAtStop = cloneFillerCounts(useSessionStore.getState().fillerData) ?? null;
                    // #metrics-duration: the persisted/scored session duration must be the SPOKEN
                    // recording length (start → stop), captured NOW — BEFORE the post-Stop finalize
                    // decode below, which can take tens of seconds on Private. Computing duration at
                    // save time (after the await) folds the finalize wait into the session length, so
                    // pace/WPM divide by an inflated denominator and misclassify the user (a 5:00 take
                    // showed 6:28 / 132 WPM instead of ~169). The finalize wall-clock stays separate
                    // (telemetry / __PRIVATE_TIMING__ / proof) and is NOT a session-length input.
                    const recordingStoppedAt = Date.now();
                    // Words spoken while the engine was still starting are saved too, so their time counts (`getTakeSeconds`).
                    let recordingDurationSeconds = service.getTakeSeconds?.(recordingStoppedAt)
                        ?? (startTime ? Math.max(0, (recordingStoppedAt - startTime) / 1000) : 0);
                    // #1089: publish the SAME authoritative spoken length the DB receives, so every post-save
                    // surface (WPM, pace, coaching score, the review header) has a durable denominator that
                    // survives the live timer being reset to 00:00 for the next recording.
                    useSessionStore.getState().setCompletedSessionDuration(Math.round(recordingDurationSeconds));
                    // #1033: snapshot the producing-engine identity from the LIVE engine, BEFORE
                    // stopTranscription() can mutate/destroy engine metadata. Used for durable attribution.
                    const finalizingIdentity = this.captureFinalizingIdentity(service, service.getMode?.() ?? stopEntryMode);
                    // #1161: derive the server attestation evidence NOW (before stopTranscription destroys engine
                    // metadata). null ⇒ no trusted local identity (unverified/Cloud) ⇒ no authority is produced.
                    const attestationEvidence = SpeechRuntimeController.evidenceFromIdentity(finalizingIdentity);
                    // #1421 Option A: fixed alongside the evidence, so every path this take's verdict can
                    // settle on (first try, either retry, reload) names the same take.
                    const takeSubject = this.currentRecordingSubject;
                    // #1089 BOUNDED FINALIZATION. stopTranscription() runs the whole-utterance decode and
                    // has no internal ceiling; the watchdog was stopped just above. Because Finalizing…
                    // now disables the record control, a hang here means the user cannot start, stop or
                    // recover without reloading the page — and the 300s -> 600s cap doubled the exposure.
                    // On expiry we throw into the EXISTING catch, which transitions to FAILED, clears the
                    // finalizing latch and surfaces the recovery draft the user already spoke.
                    let finalizeTimer: ReturnType<typeof setTimeout> | undefined;
                    // #1848: which take this stop finalizes, read before stopTranscription() can move on.
                    const finalizeStop = {
                        entryPerfMs: typeof performance !== 'undefined' ? performance.now() : null,
                        takeSeq: readFinalizeTakeSeq(service),
                    };
                    try {
                        result = await Promise.race([
                            service.stopTranscription(),
                            new Promise<never>((_, reject) => {
                                finalizeTimer = setTimeout(
                                    () => reject(new FinalizationTimeoutError(PRIV_STT.FINALIZE_HARD_TIMEOUT_MS)),
                                    PRIV_STT.FINALIZE_HARD_TIMEOUT_MS,
                                );
                            }),
                        ]);
                        transcriptIncomplete = result?.transcriptIncomplete === true;
                        finalDecodeFailed = result?.finalDecodeFailed === true;
                        // Audio still on its way at Stop is in the saved words, so its time counts too. Measured in audio, never the finalize wait.
                        if ((result?.keptSpeechSeconds ?? 0) > recordingDurationSeconds) {
                            recordingDurationSeconds = result!.keptSpeechSeconds!;
                            this.publishIfStopOwner(stopAuthority, token, 'final_take_length', () => {
                                useSessionStore.getState().setCompletedSessionDuration(Math.round(recordingDurationSeconds));
                            });
                        }
                    } finally {
                        if (finalizeTimer !== undefined) clearTimeout(finalizeTimer);
                    }
                    /*
                     * #1421 P1 — TEARDOWN TRUTH IS KNOWN HERE, AND ONLY HERE.
                     *
                     * Reached only when the race resolved: the service stopped and returned its final
                     * result. A `FinalizationTimeoutError` throws out of the try above into the existing
                     * catch, so a hung teardown records no termination rather than a false one — an
                     * absent mark is a readable gap, a premature mark is a wrong number nothing
                     * downstream can detect.
                     */
                    markCompletionStage('recording_terminated');
                    // Only while this stop still owns the shared surfaces: a superseded stop must not put
                    // its rows (or its successor's summary) into the successor's journey (#1431).
                    if (this.stopStillOwnsSharedState(stopAuthority, token)) {
                        emitFinalizeBreakdown(readPrivateTimingSummary(), finalizeStop, service.getMode?.() ?? stopEntryMode);
                    }
                    logger.info({
                        mode: service.getMode?.() ?? stopEntryMode,
                        sessionId,
                        hasResult: Boolean(result),
                        resultSuccess: result?.success ?? null,
                        resultTranscriptLength: result?.transcript?.length ?? 0,
                        resultTotalWords: result?.stats?.total_words ?? null,
                        resultAccuracy: result?.stats?.accuracy ?? null,
                        storeTranscriptLength: this.getStoreTranscriptLength(),
                        storePartialLength: useSessionStore.getState().transcript.partial.length,
                        chunkCount: useSessionStore.getState().chunks.length,
                        controllerState: this.state,
                        serviceState: service.getState?.() ?? null,
                    }, '[DEBUG-STOP] after service.stopTranscription');

                    // #891 Phase 5.7 (SHADOW, dev-only): the committed final has now flowed through the
                    // choke point into the shadow engine, so its snapshot is complete. Measure shadow↔legacy
                    // parity (NUMBERS ONLY — no transcript text) and dispose. Fully wrapped; never affects stop.
                    this.logShadowParity();
                    this.disposeShadowMetricsEngine();

                    /**
                     * #1431 P1 — THE FENCE. `stopTranscription()` is the longest suspension in the
                     * whole path, so this is where a successor most often arrives.
                     *
                     * This used to warn and continue, which read as deliberate but meant a stale take
                     * went on to write the successor's session id, saved marker, finalized analysis and
                     * runtime state. Continuing its OWN persistence is right — the row it started must
                     * not be left half-written — but every SHARED publication below is now fenced by
                     * `publishIfStopOwner`, re-evaluated after each further suspension rather than
                     * decided once here.
                     */
                    if (!this.stopStillOwnsSharedState(stopAuthority, token)) {
                        logger.warn({
                            mode: service.getMode?.() ?? stopEntryMode,
                            sessionId,
                            tokenCancelled: token.cancelled,
                            tokenVersion: token.version,
                            lifecycleVersion: this.lifecycleVersion,
                            capturedGeneration: stopAuthority.serviceGeneration,
                            liveGeneration: this.serviceGeneration,
                            resultSuccess: result?.success ?? null,
                            resultTranscriptLength: result?.transcript?.length ?? 0,
                            storeTranscriptLength: this.getStoreTranscriptLength(),
                        }, '[DEBUG-STOP] SUPERSEDED after stop result — finishing own persistence only, publishing nothing shared');
                        pushNativeRuntimeTrace('controller_stop_superseded_after_result', {
                            capturedLifecycle: stopAuthority.lifecycleVersion,
                            liveLifecycle: this.lifecycleVersion,
                        });
                    }

                    // G5: a take below the minimum still gets its row here when it has none, so the lease's save
                    // obligation is settled when the row is marked failed below (as for the no-speech discard).
                    let missingRowRetry = false;
                    if (result && !sessionId) {
                        const supabase = getSupabaseClient();
                        const { data: { session } } = await supabase.auth.getSession()
                            .catch(error => { if (!stopLeaseId) throw error; return { data: { session: null } }; });
                        const userId = session?.user?.id || this.capturedUserId;
                        // No session due to an offline refresh is not a new owner. A changed owner/epoch is.
                        // Never issue an unauthenticated create: retain the original completion for retry instead.
                        if (stopLeaseId && ((session?.user?.id && session.user.id !== stopOwnerId)
                            || currentOwnerId() !== stopOwnerId || authEpoch() !== stopAuthEpoch)) {
                            throw new Error('Original recording owner no longer signed in');
                        }

                        if (userId) {
                            const mode = service.getMode() || stopEntryMode || 'unknown';
                            const duration = recordingDurationSeconds; // spoken recording length — excludes post-Stop finalize (see recordingStoppedAt above)
                            // #1320: Private is the only customer engine — the metadata fallback reflects it (no Web-Speech).
                            const metadata = service.getMetadata?.() || unknownEngineSaveMetadata();
                            this.syncTranscriptLifecycleFromStore();
                            const fallbackTranscript =
                                result.transcript?.trim() ||
                                this.transcriptLifecycle.lastVisibleTranscriptAtStop ||
                                this.transcriptLifecycle.visibleTranscript ||
                                this.transcriptLifecycle.bestMeaningfulPartial ||
                                ' ';
                            const fallbackSessionData = {
                                user_id: userId,
                                title: `Session ${new Date().toISOString()}`,
                                duration: Math.round(duration),
                                transcript: fallbackTranscript,
                                total_words: 0,
                                engine: mode,
                                ...(stopLeaseId ? { lease_id: stopLeaseId } : {}),
                                ...stopProductMarker,
                            };
                            // #2087: the take's recording identity, as the placeholder save and the save-only Retry Save
                            // send it. Without it a repeated create (a resent request, or a Retry Save after the answer was
                            // lost) found nothing to replay and saved and counted the same take a second time.
                            const saveResult: SaveSessionResult = !session && stopLeaseId
                                ? { status: 'failed', reason: 'rpc_error', uncertain: true }
                                : await saveSession(
                                fallbackSessionData,
                                { id: userId } as UserProfile,
                                mode,
                                stopSaveIdentity ?? undefined,
                                metadata
                            );

                            if (saveResult.status !== 'saved') {
                                if (saveResult.status === 'usage_exceeded') {
                                    noteAccessRefused(userId, saveResult.error ?? 'usage_exceeded');
                                }
                                // Only an owned, already-admitted take can retain a missing-row retry.
                                // Do not infer admission from the current lease or an expired account.
                                // Unlike Start, Stop already finalized the take; retain it after any RPC
                                // error. Retry still must obtain the server's separate same-take permission.
                                const mayRecover = initialAtStop && stopLeaseId && userId === stopOwnerId
                                    && currentOwnerId() === stopOwnerId && authEpoch() === stopAuthEpoch
                                    && this.stopStillOwnsSharedState(stopAuthority, token)
                                    && (saveResult.status === 'failed' && (saveResult.reason === 'lease_not_held'
                                        || saveResult.reason === 'rpc_error')
                                        || saveResult.status === 'usage_exceeded' && saveResult.error === 'trial_expired');
                                if (!mayRecover) {
                                    if (saveResult.status === 'usage_exceeded') throw new Error(`Usage limit exceeded${saveResult.error ? `: ${saveResult.error}` : ''}`);
                                    throw new Error(saveResult.reason === 'lease_not_held' ? LEASE_NOT_HELD_MESSAGE : 'Session save failed');
                                }
                                missingRowRetry = true;
                            } else {
                                sessionId = saveResult.session.id;
                                // #1258: the late row still began at the original recording start.
                                if (startTime) this.rememberTakeStart(sessionId, new Date(startTime).toISOString());
                                this.publishIfStopOwner(stopAuthority, token, 'late_session_id', () => {
                                    this.sessionId = sessionId;
                                    this.publishFinishingTake(sessionId, stopOwnerId);
                                    this.applyPrivateTelemetryContext();
                                });
                                service.setSessionId?.(sessionId);
                                logger.warn({ sessionId, mode }, '[DEBUG-STOP] Recovered missing sessionId with late session create');
                            }
                        }
                    }

                    logger.info({
                        mode: service.getMode?.() ?? stopEntryMode,
                        sessionId,
                        hasResult: Boolean(result),
                        willEnterFinalizationBranch: Boolean(result && sessionId),
                        reasonIfNot: !result ? 'missing_stop_result' : !sessionId ? 'missing_session_id' : null,
                    }, '[DEBUG-STOP] before result/session branch');

                    if (result && (sessionId || missingRowRetry)) {
                        const duration = recordingDurationSeconds; // spoken recording length — excludes post-Stop finalize (see recordingStoppedAt above)
                        this.syncTranscriptLifecycleFromStore();
                        const store = useSessionStore.getState();
                        const chunkTranscript = store.chunks.map(chunk => chunk.transcript).join(' ').trim();
                        const storeTranscript = store.transcript.transcript.trim();
                        const storePartialTranscript = store.transcript.partial.trim();
                        const visibleStoreTranscript = [storeTranscript, storePartialTranscript]
                            .filter(Boolean)
                            .join(' ')
                            .trim();
                        const frozenStopTranscript = store.frozenTranscriptAtStop?.trim() || '';
                        const resultTranscript = result.transcript?.trim() || '';
                        const modeForFinalization = service.getMode?.() ?? stopEntryMode;
                        const candidates: Array<{ source: TranscriptLifecycleSource; text: string }> = [
                            { source: 'service_result', text: resultTranscript },
                            { source: 'committed_final', text: this.transcriptLifecycle.committedFinal || chunkTranscript || storeTranscript },
                            { source: 'visible_snapshot', text: this.transcriptLifecycle.lastVisibleTranscriptAtStop || frozenStopTranscript },
                            { source: 'best_meaningful_partial', text: this.transcriptLifecycle.bestMeaningfulPartial || storePartialTranscript },
                            { source: 'store_visible_snapshot', text: visibleStoreTranscript },
                        ];
                        const preparedCandidates = candidates
                            .map(candidate => ({ ...candidate, text: candidate.text.trim() }))
                            .filter(candidate => Boolean(candidate.text));
                        // #1320: Native/Web-Speech is retired, so the Native-only save-quality gate is gone —
                        // Private candidate selection is purely "has meaningful transcript text".
                        const selectedCandidate =
                            preparedCandidates.find(candidate => hasMeaningfulTranscriptText(candidate.text)) ??
                            preparedCandidates[0] ??
                            { source: 'empty' as const, text: '' };
                        const finalTranscript = selectedCandidate.text
                            ? ensureTerminalPunctuation(selectedCandidate.text)
                            : '';
                        const saveCandidateReason = selectedCandidate.source;
                        this.transcriptLifecycle.selectedTranscriptForSave = finalTranscript || null;
                        this.transcriptLifecycle.selectedTranscriptSource = saveCandidateReason;
                        // #891 Phase 5.8 precursor (SHADOW, dev-only): measure the LIVE filler counter
                        // (snapshotted at stop-entry) vs the RECOUNT over the SAVE-SELECTED finalTranscript —
                        // the exact transcript + duration the save/scoring path uses — and CACHE it so the
                        // report survives shadow-engine disposal. Numbers only; no transcript text; no cutover.
                        // #1259 F13 — emitted OUTSIDE the shadow-metrics flag on purpose. The
                        // divergence block below is gated behind `isShadowMetricsEngineEnabled()`, so in
                        // Production it may not run at all — and a measurement that exists only when a
                        // diagnostic flag is on is unavailable exactly when it is needed. This carries
                        // the detector's INPUT, which is the half Production has never had: it already
                        // reports `filler_count: 0`, and cannot say whether the transcript could have
                        // evidenced a filler at all.
                        try {
                            const recount = countFillerWords(finalTranscript, this.userWords);
                            // `total` already is the sum the product reports; adding the words again counted each filler twice.
                            const recountTotal = recount.total?.count ?? 0;
                            emitFillerMeasurement({
                                candidateId: resolvedEngine()?.candidateId ?? null,
                                /*
                                 * #1421 P1 — `pending`, ALWAYS, FROM HERE.
                                 *
                                 * This runs inside `stopRecording()` before the first
                                 * `completeSession()` and well before `attestSessionEngine()`, so the
                                 * candidate above is the one the engine resolved, not one persistence
                                 * has confirmed. A take whose completion or attribution later fails has
                                 * already published this row; `pending` is what stops that row being
                                 * read as confirmed attribution.
                                 */
                                attributionState: 'pending',
                                detectorInputWords: countWords(finalTranscript),
                                detectorInputFillers: recountTotal,
                                // #1558 (Codex P1 r4186339473): the count the product REPORTS is the finalized one the
                                // save path below computes, from the same selection, not the stop-entry snapshot.
                                reportedFillers: this.reportedFinalizedFillerCount(finalTranscript, duration),
                                clarityScore: null,
                                durationSeconds: Math.round(duration),
                            });
                        } catch {
                            /* telemetry must never affect the save path */
                        }

                        if (isShadowMetricsEngineEnabled()) {
                            try {
                                const fillerReport = measureFillerDivergence({
                                    transcript: finalTranscript,
                                    elapsedSeconds: duration,
                                    liveFillerData: this.liveFillerDataAtStop,
                                    engine: modeForFinalization ?? undefined,
                                    userWords: this.userWords,
                                    selectedSource: saveCandidateReason,
                                });
                                this.lastFillerDivergenceReport = fillerReport;
                                // #891 Phase 5.8 Step 1: sanitized numbers-only artifact for the owner known-script
                                // take. The recount detail is derived from finalTranscript TRANSIENTLY (only counts
                                // are kept); custom words are anonymized to custom_N; no transcript text is stored.
                                this.lastFillerArtifact = buildSanitizedFillerArtifact({
                                    report: fillerReport,
                                    liveFillerData: this.liveFillerDataAtStop,
                                    recountFillerData: countFillerWords(finalTranscript, this.userWords),
                                    userWords: this.userWords,
                                });
                            } catch {
                                /* diagnostics must never affect the save path */
                            }
                        }
                        const meaningfulTranscript = finalTranscript
                            .replace(/\[(inaudible|blank_audio|music|applause|laughter|noise|mumbles)\]/gi, '')
                            .trim();
                        const meaningfulWordCount = meaningfulTranscript.split(/\s+/).filter(Boolean).length;
                        logger.info({
                            sessionId,
                            mode: service.getMode?.() ?? stopEntryMode,
                            duration,
                            resultSuccess: result.success ?? null,
                            resultTranscriptLength: resultTranscript.length,
                            chunkTranscriptLength: chunkTranscript.length,
                            storeTranscriptLength: storeTranscript.length,
                            storePartialTranscriptLength: storePartialTranscript.length,
                            visibleStoreTranscriptLength: visibleStoreTranscript.length,
                            frozenStopTranscriptLength: frozenStopTranscript.length,
                            saveCandidateReason,
                            finalTranscriptLength: finalTranscript.length,
                            finalWordCount: finalTranscript.split(/\s+/).filter(Boolean).length,
                            meaningfulWordCount,
                            fillerCount: getFillerTotal(store.fillerData),
                            userWordsCount: this.userWords.length,
                        }, '[DEBUG-STOP] finalization transcript decision');
                        // Expose the AUTHORITATIVE save-candidate decision so proof
                        // harnesses read ground truth instead of scraping the
                        // transcript-container DOM (which includes status/placeholder
                        // banners like "Processing speech locally…" / "Listening...").
                        // Surfaced via window.__SPEECH_RUNTIME_DEBUG__().saveCandidate.
                        // A+ repetition-risk DETECTOR (non-mutating): Whisper can loop phrases on
                        // short/ambiguous audio. Per the team's data-integrity decision we do NOT
                        // delete possibly-genuine repeats — we only FLAG the risk here for evidence/
                        // telemetry. The saved transcript is the raw model output, unaltered. The
                        // principled fix for the loops (VAD/segmentation) is a queued STT lane.
                        const repetitionRisk = detectRepetitionRisk(finalTranscript);
                        if (repetitionRisk.repetitionRisk) {
                            logger.warn({
                                sessionId,
                                mode: service.getMode?.() ?? stopEntryMode,
                                repetitionRiskReason: repetitionRisk.repetitionRiskReason,
                                repeatedSpanSummary: repetitionRisk.repeatedSpanSummary,
                            }, '[REPETITION_RISK] saved transcript shows a repetition-loop signature (flagged, not altered)');
                        }
                        this.lastSaveCandidateDebug = {
                            sessionId,
                            saveCandidateReason,
                            // #1306 P1: length only — the transcript text is NEVER placed in a diagnostic, in any
                            // build (test/E2E/real-device artifacts are inside the privacy boundary too).
                            selectedForSaveLength: finalTranscript.length,
                            finalWordCount: finalTranscript.split(/\s+/).filter(Boolean).length,
                            meaningfulWordCount,
                            resultTranscriptLength: resultTranscript.length,
                            chunkTranscriptLength: chunkTranscript.length,
                            storeTranscriptLength: storeTranscript.length,
                            storePartialTranscriptLength: storePartialTranscript.length,
                            visibleStoreTranscriptLength: visibleStoreTranscript.length,
                            frozenStopTranscriptLength: frozenStopTranscript.length,
                            candidateLengths: preparedCandidates.map((c) => ({ source: c.source, length: c.text.length })),
                            // Evidence-only repetition flags (never mutate saved text):
                            repetitionRisk: repetitionRisk.repetitionRisk,
                            repetitionRiskReason: repetitionRisk.repetitionRiskReason,
                            repeatedSpanSummary: repetitionRisk.repeatedSpanSummary,
                            capturedAt: Date.now(),
                        };
                        pushTranscriptLifecycleTrace('save:candidate', {
                            mode: service.getMode?.() ?? stopEntryMode,
                            selectedLength: finalTranscript.length,
                            reason: saveCandidateReason,
                            preview: finalTranscript.slice(0, 80),
                        });

                        // G5 (#1880, queued Stop): read at the decision, not at stop entry. The user's short Stop may have
                        // been pressed while this earlier queued Stop was finalizing; its verdict still decides this take.
                        const takeBelowMinimum = belowMinimumDuration
                            || (stopRecordingId !== null && this.shortStopVerdictRecordingId === stopRecordingId);
                        if (meaningfulWordCount === 0 || takeBelowMinimum) {
                            if (!sessionId) throw new Error('No completed recording to recover');
                            logger.warn({
                                sessionId,
                                transcriptLength: finalTranscript.length,
                                duration,
                                mode: modeForFinalization,
                                meaningfulWordCount,
                                belowMinimumDuration: takeBelowMinimum,
                            }, takeBelowMinimum
                                ? '[SESSION_SAVE_GUARD] Session below the minimum duration discarded'
                                : '[SESSION_SAVE_GUARD] Empty or non-speech session discarded');

                            logger.info({
                                sessionId,
                                finalTranscriptLength: finalTranscript.length,
                                meaningfulWordCount,
                            }, '[DEBUG-STOP] completeSession failed-status starting');
                            const discardReason = takeBelowMinimum
                                ? 'Session was shorter than the minimum duration; session was not saved to history.'
                                : transcriptIncomplete ? 'The final transcript ran out of time with no words; session was not saved to history.'
                                : finalDecodeFailed ? 'The final transcript failed with no words; session was not saved to history.'
                                    : 'No meaningful speech detected; session was not saved to history.';
                            // G5 (Sam on 3a91a20): the discard is settled only when the `failed` mark is CONFIRMED.
                            // `{ success: false }` (RPC error, invalid response) or a throw leaves the row and its
                            // lease obligation unsettled: arm Try again and keep the take unresolved.
                            let discardSettled = false;
                            // The session this stop armed for Try again, if it did (#1880, Codex P2 on 0610880d).
                            let armedDiscardSessionId: string | undefined;
                            const discardOwner = stopOwner; // the take's owner from stop entry, never a successor's
                            // Sam on a58a348: the slot is memory only, so the unsettled row is recorded for its owner.
                            // A reload, hard reset or sign-out drops the slot; the same owner returning re-arms Try again
                            // for this row (rehydrateUnresolvedRecording). Recorded even when the stop is superseded,
                            // because the row stays unsettled either way and only its owner sees it.
                            // Recovery successor to #1880 (page-leave): written BEFORE the mark is sent, because a page
                            // closed or reloaded while the mark is in flight never runs the code after the await, and the
                            // row would be left unsettled with no Try again. Cleared once the mark is confirmed. If the lost
                            // mark did land, the replayed mark is an idempotent no-op on complete_session_v2.
                            saveUnsettledDiscardRecord({ sessionId, userId: discardOwner, reason: discardReason });
                            try {
                                const discardMark = await completeSession(sessionId, { status: 'failed', reason: discardReason });
                                discardSettled = Boolean(discardMark?.success);
                            } catch (discardError) {
                                logger.warn({ discardError, sessionId }, '[DEBUG-STOP] completeSession failed-status threw');
                            }
                            if (discardSettled) clearUnsettledDiscardRecord(discardOwner, sessionId);
                            if (!discardSettled) {
                                // Only the stop that still owns the runtime may arm Try again. A hard reset or account
                                // switch during the awaited mark already retired this take; arming afterwards would lock
                                // the next owner behind a row it cannot settle (reviewer on 523e682).
                                if (!this.stopStillOwnsSharedState(stopAuthority, token)) {
                                    logger.error({ sessionId }, '[SESSION_SAVE_GUARD] discard NOT settled and the stop was superseded — not arming Try again for the successor (G5)');
                                } else if (!this.pendingDiscardSettlement || this.pendingDiscardSettlement.sessionId === sessionId) {
                                    this.pendingDiscardSettlement = { sessionId, reason: discardReason, ownerId: discardOwner, warning: null };
                                    armedDiscardSessionId = sessionId;
                                    try {
                                        options?.onUnsettledDiscard?.(sessionId);
                                    } catch {
                                        /* the caller's note is best effort; the slot is armed either way */
                                    }
                                } else {
                                    logger.error({ existing: this.pendingDiscardSettlement.sessionId, sessionId }, '[controller] discard settlement slot held by another session — failing closed, not overwriting (G5)');
                                }
                                logger.error({ sessionId, belowMinimumDuration: takeBelowMinimum }, '[SESSION_SAVE_GUARD] discard NOT settled — row could not be marked failed; take stays unresolved for Try again (G5)');
                            }
                            logger.info({ sessionId, discardSettled }, '[DEBUG-STOP] completeSession failed-status done');
                            this.recordStopOutcome(stopRecordingId, discardSettled ? 'discarded' : 'discard_unsettled', armedDiscardSessionId);
                            if (token.cancelled) {
                                logger.warn({
                                    mode: service.getMode?.() ?? stopEntryMode,
                                    sessionId,
                                }, '[DEBUG-STOP] Stop token cancelled after failed-session completion; preserving warning state');
                            }
                            if (token.version !== this.lifecycleVersion) {
                                logger.warn({
                                    mode: service.getMode?.() ?? stopEntryMode,
                                    sessionId,
                                    tokenVersion: token.version,
                                    lifecycleVersion: this.lifecycleVersion,
                                }, '[DEBUG-STOP] Lifecycle changed after failed-session completion; preserving user-facing warning');
                            }

                            // CR-2: out of time with no words is our delay, and a failed final decode our failure: neither is the speaker's silence, and must not be called that.
                            const nothingToSave = transcriptIncomplete
                                ? { message: "We ran out of time turning this recording into text, so it wasn't saved.", unsettled: "We ran out of time turning this recording into text, and couldn't finish clearing it.", detail: 'Try recording again. A shorter session finishes faster.' }
                                : finalDecodeFailed
                                ? { message: "We couldn't turn this recording into text, so it wasn't saved.", unsettled: "We couldn't turn this recording into text, and couldn't finish clearing it.", detail: 'Try recording again. If it happens again, reload the page.' }
                                : { message: "We didn't detect enough speech to save this session.", unsettled: "We didn't detect enough speech to save this session, and couldn't finish clearing it.", detail: 'Try recording again and speak for at least a few seconds.' };
                            // G5: a too-short take's message is the page's own (it measured the take and says so).
                            if (!discardSettled && !takeBelowMinimum) {
                                // Its message differs from the settled one on purpose: the store ignores a status that
                                // changes only its detail, so Try again could not otherwise replace it.
                                guardedStopStatus = {
                                    type: 'warning',
                                    message: nothingToSave.unsettled,
                                    detail: 'Use Try again to finish.',
                                };
                                store.setSTTStatus(guardedStopStatus);
                                if (this.pendingDiscardSettlement?.sessionId === sessionId) {
                                    this.noteUnsettledDiscardWarning({
                                        type: 'warning',
                                        message: nothingToSave.message,
                                        detail: nothingToSave.detail,
                                    });
                                }
                            } else if (!takeBelowMinimum) {
                                guardedStopStatus = {
                                    type: 'warning',
                                    message: nothingToSave.message,
                                    detail: nothingToSave.detail,
                                };
                                store.setSTTStatus(guardedStopStatus);
                            }
                            this.publishIfStopOwner(stopAuthority, token, 'discard_markers', () => {
                                this.updateSessionPersisted(false);
                                store.setSessionSaved(false);
                            });
                            // #1033 (item 3): a no-speech / low-quality recording is RESOLVED by discard (nothing
                            // to Retry Save). The post-start lock is released uniformly at the normal stop terminal
                            // (transition READY below) for every non-error terminal, so no per-branch clear here.
                            result = null;
                        } else {
                            // #1258 (PO 2026-10-02): the saved filler count is FINALIZED exactly like the transcript.
                            // The live counter is a preview, snapshotted at stop-entry; the engine keeps decoding
                            // during finalizing and the saved transcript is the finalized text. Reporting the
                            // stop-entry snapshot as the final value saved um=3 beside a saved transcript with 4
                            // (RWT run 36955422629). So the final value is counted from `finalTranscript`, the text
                            // that is saved and shown; the live snapshot is used only when no finalized text exists.
                            // (Supersedes the 2026-07-09 live-canonical rule, #944, for the SAVED value.)
                            const finalizedFillers = this.finalizedFillerData(finalTranscript);
                            // Criterion 6: pace is measured over the speech, not its quiet ends; null = not measured, and no pace is saved.
                            const clockSeconds = startTime ? (recordingStoppedAt - startTime) / 1000 : duration;
                            const paceSeconds = paceSecondsFor(store.pauseMetrics, duration, duration - clockSeconds);
                            const sessionMetrics = calculateCoreSessionMetrics({
                                transcript: finalTranscript,
                                durationSeconds: duration,
                                paceSeconds,
                                // The finalized filler data → filler count/data + clarity.
                                fillerData: finalizedFillers ?? undefined,
                                userWords: this.userWords,
                            });
                            const fillerWords = sessionMetrics.fillerData;
                            /**
                             * THE HEADLINE TOTAL. `sessionMetrics.fillerCount` is the TRUE-FILLER TIER —
                             * the number the user is actually shown, and the same tier
                             * `selectReviewFillerSnapshot` renders.
                             *
                             * `fillerWords.total.count` is a DIFFERENT number: the comprehensive sum of the
                             * per-key breakdown, which by design keeps every tracked word (discourse markers
                             * included) so history can be re-tiered. Reading it where the headline is meant
                             * reports a count the user never saw — 4 against a displayed 3 on
                             * `um so uh … um`. Both totals are legitimate; only one is the headline.
                             */
                            const headlineFillerCount = sessionMetrics.fillerCount;
                            const wordCount = sessionMetrics.wordCount;
                            const wpm = paceSeconds === null ? null : sessionMetrics.wpm;
                            const accuracy = result.stats.accuracy;
                            const clarityScore = sessionMetrics.clarityScore;
                            const currentStoreTranscript = useSessionStore.getState().transcript.transcript.trim();

                            if (store.chunks.length === 0) {
                                store.setChunks([{
                                    transcript: finalTranscript,
                                    timestamp: startTime || Date.now(),
                                    isFinal: true
                                }]);
                            } else if (finalTranscript && finalTranscript.length > store.transcript.transcript.length) {
                                const currentTranscript = store.transcript.transcript.trim();
                                const correctionSuffix = currentTranscript && finalTranscript.startsWith(currentTranscript)
                                    ? finalTranscript.slice(currentTranscript.length).trim()
                                    : '';

                                if (correctionSuffix) {
                                    store.appendChunk({
                                        transcript: correctionSuffix,
                                        timestamp: Date.now(),
                                        isFinal: true,
                                        isCorrection: true
                                    });
                                }
                            }
                            if (finalTranscript && finalTranscript !== currentStoreTranscript) {
                                store.updateTranscript(finalTranscript, '');
                                this.syncTranscriptLifecycleFromStore();
                                pushTranscriptLifecycleTrace('store:update', {
                                    type: 'selected_for_save',
                                    committedLength: useSessionStore.getState().transcript.transcript.length,
                                    partialLength: useSessionStore.getState().transcript.partial.length,
                                    preview: finalTranscript.slice(0, 80),
                                });
                            }
                            /**
                             * #1593 (live RWT cases 2/3; CLI packet f804f396) — THE TAKE'S FINAL TRANSCRIPT IS SETTLED HERE.
                             *
                             * The final decode has returned and this take's final text is selected and published to
                             * the working store, BEFORE completion and the Focus evaluation. `final_transcript` was
                             * marked only when the finalizing latch released (useSessionStore), which on the normal
                             * Stop path happens after `completeProgressForRecording` had already marked
                             * `evaluation_complete` — so every Focus take emitted the chain reversed. Marked here,
                             * once per take (`markCompletionStage` ignores the latch's later mark), only while this
                             * stop still owns the shared surfaces. The Start-blocking latch, the Progress gate and
                             * the evaluation itself are not moved; a hung or failed decode never reaches this line.
                             */
                            if (this.stopStillOwnsSharedState(stopAuthority, token)) markCompletionStage('final_transcript');

                            const supabase = getSupabaseClient();
                            const { data: { session } } = await supabase.auth.getSession()
                                .catch(error => { if (!missingRowRetry) throw error; return { data: { session: null } }; });
                            const userId = session?.user?.id;

                            logger.info({
                                sessionId,
                                finalTranscriptLength: finalTranscript.length,
                                wordCount,
                                fillerCount: headlineFillerCount,
                                wpm,
                                clarityScore,
                                accuracy,
                            }, '[DEBUG-STOP] completeSession completed-status starting');
                            // #1306 metrics-only: derive the CONTENT-FREE final payload from the in-memory
                            // transcript, then never persist the transcript itself. filler_counts is the strict
                            // flat standard-key map; next_action_signal is the one structured action.
                            const finalFillerCounts = flattenToFillerCounts(fillerWords);
                            // #1306 Option A: capture the FINAL validated metric snapshot (filler breakdown +
                            // headline count + word count) into DEDICATED store fields BEFORE the transcript is
                            // purged, so the terminal review reads THIS snapshot and never recounts (or retains)
                            // the transcript. These fields are separate from the live `fillerData` (which the live
                            // useFillerWords→store sync overwrites to `{}` once the chunks are purged). `fillerWords`
                            // (== sessionMetrics.fillerData) is the canonical nested per-key shape the review
                            // consumes; `sessionMetrics.fillerCount` is the true-filler headline.
                            this.publishIfStopOwner(stopAuthority, token, 'finalized_metrics', () => {
                                useSessionStore.getState().setFinalizedWordCount(wordCount);
                                useSessionStore.getState().setFinalizedFillerData(fillerWords);
                                useSessionStore.getState().setFinalizedFillerCount(sessionMetrics.fillerCount);
                                useSessionStore.getState().setFinalizedTranscriptIncomplete(transcriptIncomplete);
                            });
                            const PAUSE_KEYS = ['totalPauses', 'averagePauseDuration', 'longestPause', 'pausesPerMinute', 'silencePercentage', 'transitionPauses', 'extendedPauses'] as const;
                            const finalPauseMetrics = store.pauseMetrics
                                ? PAUSE_KEYS.reduce<Record<string, number>>((acc, k) => {
                                    const v = (store.pauseMetrics as unknown as Record<string, unknown>)[k];
                                    if (typeof v === 'number' && Number.isFinite(v)) acc[k] = v;
                                    return acc;
                                }, {})
                                : {};
                            // Zeros this take's own detector measured are marked, so the saved row can be told from "nothing was heard".
                            const pausesMeasured = store.pauseMeasuredTake !== null && store.pauseMeasuredTake === store.pauseTake;
                            if (!hasValidPauseEvidence(finalPauseMetrics) && hasValidPauseEvidence(finalPauseMetrics, pausesMeasured)) finalPauseMetrics[PAUSES_MEASURED_KEY] = PAUSES_MEASURED;
                            // Criterion 6: these pauses were measured from the first speech to the last, for this many seconds.
                            const speechSpan = store.pauseMetrics?.speechSpanSeconds;
                            if (isSpeechSpan(speechSpan)) finalPauseMetrics[SPEECH_SPAN_KEY] = speechSpan;
                            // #1818: `finalFillerCounts` was counted on `finalTranscript`; say which way that text was decoded.
                            if (result.countedTranscript && savedFromFinalDecode(finalTranscript, result.countedTranscript.text)) finalPauseMetrics[FILLER_PASS_KEY] = result.countedTranscript.mark;
                            const finalMetrics = {
                                totalWords: wordCount,
                                clarityScore,
                                ...(wpm === null ? {} : { wpm }),
                                fillerCounts: finalFillerCounts,
                                pauseMetrics: finalPauseMetrics,
                            };
                            // #38: what the saved row counts (um, uh, ah, "you know"). `headlineFillerCount` also counts the person's
                            // own tracked words, which are never saved, so the take's saved numbers can't be built from it.
                            const savedFillerCount = countedFillerTotal(finalFillerCounts) ?? 0;
                            const finalNextAction = deriveNextActionSignal({
                                durationSeconds: Math.round(duration),
                                wordCount,
                                wpm,
                                countedFillerTotal: savedFillerCount,
                                clarityScore,
                            });

                            // CONTENT-FREE recovery draft: exact final metrics + the next action, NO transcript.
                            if (sessionId) saveSessionRecoveryDraft({
                                sessionId,
                                userId,
                                recoveryState: 'finalized_pending_save',
                                durationSeconds: Math.round(duration),
                                mode: modeForFinalization ?? 'unknown',
                                metrics: finalMetrics,
                                nextActionSignal: finalNextAction,
                                subject: takeSubject,
                                product: stopProductMarker.product ?? null,
                            });

                            // #1306 Step 3: the EXACT finalized transcript selected at the recording boundary is
                            // bound into the IMMUTABLE completion payload here, before any terminal purge. Retry
                            // Save replays this identical object, so a retry can never send a different
                            // transcript (which the server would reject as a conflict rather than partially write).
                            // This value lives only in recording-owned memory — it is deliberately NOT written to
                            // the recovery draft below, diagnostics, telemetry, or logs.
                            // A6 (#2/#8/#17) — the numbers this save sends, frozen once, so the review, the receipt and a Retry
                            // Save can only ever show what the row holds: never the live counters, never a later take's.
                            // The filler claim uses the review's rule (`fillerEvidenceKind`) on the headline tier; the count is a
                            // number for observed evidence or a best-effort zero. `wpm` is the canonical value sent to the server, never recomputed.
                            const savedFillerMap = readPersistedFillerCounts(finalFillerCounts);
                            const savedFillerKind = fillerEvidenceKind({
                                available: savedFillerMap !== null,
                                total: savedFillerCount,
                                words: wordCount,
                                countRan: fillerCountRan(savedFillerMap),
                            });
                            const finite = (n: number | null) => (Number.isFinite(n) ? n : null);
                            // The account this take was recorded by and the one saving it must agree where both are known.
                            const savedTakeOwner = stopOwnerId && userId && stopOwnerId !== userId ? null : stopOwnerId ?? userId ?? null;
                            const savedTake: Readonly<{ ownerId: string; epoch: number; metrics: Readonly<FinalTakeMetrics> }> | null = savedTakeOwner
                                ? Object.freeze({
                                    ownerId: savedTakeOwner,
                                    epoch: stopAuthEpoch,
                                    metrics: Object.freeze({
                                        durationSeconds: Math.round(duration),
                                        wordCount,
                                        wpm: finite(wpm),
                                        fillerCount: fillerCountClaimable(savedFillerKind) ? savedFillerCount : null,
                                        fillerCounts: savedFillerMap === null ? null : Object.freeze({ ...savedFillerMap }) as Readonly<Record<string, number>>,
                                        ownWordCounts: Object.freeze(ownWordCounts(fillerWords, this.userWords)),
                                        fillerEvidenceKind: savedFillerKind,
                                        clarityScore: finite(clarityScore),
                                        // Only the pause measures that were measured; {} = absent, never zero-filled.
                                        pauseMetrics: Object.freeze({ ...finalPauseMetrics }),
                                        pauseEvidence: hasValidPauseEvidence(finalPauseMetrics, pausesMeasured)
                                            ? 'measured' : 'unavailable',
                                    }),
                                })
                                : null;
                            const completeArgs: CompleteSessionOptions & { status: 'completed' } = {
                                status: 'completed',
                                duration: Math.round(duration),
                                nextActionSignal: finalNextAction,
                                metrics: finalMetrics,
                                finalTranscript,
                            };
                            const progressContext = this.buildProgressCompletionContext(Math.round(duration));
                            // Capture the exact rich-metrics write before either persistence step can fail.
                            // A full-save retry replays this immutable payload; an attribution retry carries
                            // the actual result of the original write. Recovery paths without this payload
                            // fail closed and never create an immutable incomplete Progress evaluation.
                            // #1306 metrics-only: the rich-metrics write is content-free — flat filler_counts, no
                            // custom_words, no per-session accuracy. Reuses the same derived values sent to the RPC.
                            const richMetricsPayload: RichMetricsPayload = {
                                total_words: wordCount,
                                filler_counts: finalFillerCounts,
                                pause_metrics: finalPauseMetrics,
                                ...(wpm === null ? {} : { wpm }),
                                clarity_score: clarityScore,
                                next_action_signal: finalNextAction,
                            };
                            // #2079: the clean Stop has selected the exact final transcript and metrics.
                            // With no row, retain this completion in memory only; the normal Retry Save
                            // path creates and completes precisely this admitted take. Never publish saved.
                            if (!sessionId) {
                                if (!missingRowRetry || !initialAtStop || !stopLeaseId || !savedTake
                                    || this.pendingFullSaveRetry || currentOwnerId() !== stopOwnerId
                                    || authEpoch() !== stopAuthEpoch || !this.stopStillOwnsSharedState(stopAuthority, token)) {
                                    throw new Error('Session save failed');
                                }
                                this.pendingFullSaveRetry = {
                                    sessionId: null,
                                    initialSave: initialAtStop,
                                    authEpoch: stopAuthEpoch,
                                    completeArgs,
                                    savedTake,
                                    // Offline auth can be temporarily absent; the original owner and epoch above
                                    // still bind this take, and retry rechecks authenticated identity before saving.
                                    localReview: options?.onLocalTranscriptReview && stopRecordingId && stopOwnerId
                                        && (userId == null || userId === stopOwnerId)
                                        ? { recordingId: stopRecordingId, ownerId: stopOwnerId, receive: options.onLocalTranscriptReview }
                                        : undefined,
                                    attributionEvidence: attestationEvidence,
                                    subject: takeSubject,
                                    progressContext,
                                    progressMetrics: { payload: richMetricsPayload, persisted: false },
                                };
                                this.publishLockState();
                                throw new SaveConfirmationUncertainError(true);
                            }
                            // Return during save (Sam, Dec 21): while a LEFT take's completion awaits its answer, Start waits
                            // for it (leftTakeSaveOutstanding). Published on both edges so the page shows and clears the notice.
                            const awaitingFor = stopRecordingId ?? null;
                            this.saveAwaitingConfirmationFor = awaitingFor;
                            if (awaitingFor !== null && this.leaveFence?.recordingId === awaitingFor) this.publishLockState();
                            let completion: Awaited<ReturnType<typeof completeSessionWithinConfirmationBudget>>;
                            try {
                                completion = await completeSessionWithinConfirmationBudget(sessionId, completeArgs);
                            } finally {
                                if (this.saveAwaitingConfirmationFor === awaitingFor) this.saveAwaitingConfirmationFor = null;
                            }
                            if (!completion?.success) {
                                // #1033 (item 2/3): durable FULL SAVE is not confirmed. It may already
                                // have committed if the response was lost or unusable. Keep the
                                // recording locked (recordingStartedUnresolved stays true from RECORDING) and
                                // stash a FULL-SAVE retry so Retry Save re-runs the ACTUAL failed op
                                // (completeSession + attribution), not just the attribution write. The recovery
                                // draft remains content-free. Never overwrite a different session's retry.
                                const uncertain = completion?.completionNotSent !== true;
                                // N1: the server's own trial-ended refusal is final for this take. Recorded before the
                                // ended take is published, so the payment wall never offers a retry that cannot work.
                                if (completion?.trialExpired === true) noteTrialEndedSaveRefused(stopOwnerId, takeSubject?.subject_attempt_id);
                                if (uncertain && !this.stopStillOwnsSharedState(stopAuthority, token) && !this.onlyLeaveFenced(stopRecordingId)) {
                                    // The old operation can settle server-side; do not re-arm a recovery
                                    // slot after reset or write failed over the unconfirmed completion.
                                    throw new SaveConfirmationUncertainError(completion === null);
                                }
                                if (!this.pendingFullSaveRetry || this.pendingFullSaveRetry.sessionId === sessionId) {
                                    this.pendingFullSaveRetry = {
                                        sessionId,
                                        authEpoch: stopAuthEpoch,
                                        completeArgs,
                                        ...(savedTake ? { savedTake } : {}),
                                        localReview: options?.onLocalTranscriptReview && stopRecordingId && stopOwnerId
                                            && userId === stopOwnerId
                                            ? { recordingId: stopRecordingId, ownerId: stopOwnerId, receive: options.onLocalTranscriptReview }
                                            : undefined,
                                        attributionEvidence: attestationEvidence,
                                        subject: takeSubject,
                                        progressContext,
                                        progressMetrics: { payload: richMetricsPayload, persisted: false },
                                    };
                                    // Armed after the account already changed (a save outliving sign-out): retire it at once.
                                    this.retireFullSaveRetryFromAnotherIdentity();
                                    // Published before the take ends as FAILED, so the page never sees an ended take with no retry.
                                    this.publishLockState();
                                } else {
                                    logger.error({ existing: this.pendingFullSaveRetry.sessionId, sessionId }, '[controller] full-save retry slot held by another session — failing closed, not overwriting (#1033)');
                                }
                                throw uncertain ? new SaveConfirmationUncertainError(completion === null) : new Error('SESSION_COMPLETION_FAILED');
                            }
                            // The left take's save landed: Start no longer waits on it, so tell the page now, not at settle.
                            if (awaitingFor !== null && this.leaveFence?.recordingId === awaitingFor) this.publishLockState();
                            // #1033: persist the finalizing engine identity + attribution_status in ONE
                            // atomic update. The row was created 'pending' (DB default); a VERIFIED tuple
                            // (engine/engine_version/model_name/device_type) or an 'unverified' status is
                            // written from the identity captured before teardown. The engine cannot have
                            // changed mid-recording (selector locked), so this is never a mis-attribution.
                            // On write failure the row simply stays 'pending' (transcript preserved), so a
                            // later retry can promote it to verified. Engine-specific evidence uses only
                            // attribution_status = 'verified' (no engine_version string heuristics).
                            // #1045: the attribution_status actually persisted for this row once the write
                            // below succeeds ('verified' or 'unverified'). Stays undefined (row is 'pending')
                            // on failure, so the Progress seam defers rather than record a premature row.
                            let attributionTerminalStatus: string | undefined;
                            try {
                                // #1161: the client can no longer write the locked attribution columns — post
                                // evidence to the trusted server producer. null result = TRANSIENT failure → throw
                                // into the catch to stash for Retry Save (transcript already persisted, row pending).
                                const attestResult = await this.attestSessionEngine(sessionId, attestationEvidence);
                                if (attestResult === null) throw new Error('attestation failed (transient — retryable)');
                                this.emitAttributionReceipt(takeSubject, attestResult.attributed, 'first_try');
                                attributionTerminalStatus = attestResult.attributed
                                    ? ATTRIBUTION_STATUS.VERIFIED : ATTRIBUTION_STATUS.UNVERIFIED;
                                // Clear the pending-retry ONLY if it belongs to THIS recording — a later
                                // recording must never clear an earlier session's unresolved pending retry (#1033).
                                if (!this.pendingAttributionRetry || this.pendingAttributionRetry.sessionId === sessionId) {
                                    this.pendingAttributionRetry = null;
                                }
                                // A clean save for this session also clears any stale full-save retry it held.
                                if (this.pendingFullSaveRetry?.sessionId === sessionId) {
                                    this.pendingFullSaveRetry = null;
                                }
                                // #1033: durable save + attribution succeeded → this recording is fully resolved;
                                // release the post-start lock (engine selection can change for the next recording).
                                this.markRecordingResolved();
                            } catch (attributionError) {
                                // #1033: transcript is already persisted (completeSession). The row stays 'pending'
                                // (DB default); stash the patch so Retry Save can promote it pending→verified via
                                // UPDATE (no duplicate session, no transcript loss). Session-safe: NEVER overwrite a
                                // DIFFERENT session's unresolved pending retry — fail closed if one impossibly exists.
                                if (!this.pendingAttributionRetry || this.pendingAttributionRetry.sessionId === sessionId) {
                                    this.pendingAttributionRetry = {
                                        sessionId,
                                        evidence: attestationEvidence,
                                        subject: takeSubject,
                                        progressContext,
                                        // The result is filled after the ordinary rich-metrics write below.
                                        // Until then a concurrent retry fails closed rather than guessing.
                                        progressMetrics: { payload: richMetricsPayload, persisted: false },
                                    };
                                } else {
                                    logger.error({ existing: this.pendingAttributionRetry.sessionId, sessionId }, '[controller] attribution retry slot held by another session — failing closed, not overwriting (#1033)');
                                }
                                logger.warn({ attributionError, sessionId }, '[controller] attribution persist failed — row stays pending; retry available');
                            }
                            logger.info({ sessionId }, '[DEBUG-STOP] completeSession completed-status done');
                            sessionCompleted = true;
                            this.recordStopOutcome(stopRecordingId, 'completed');
                            persistedSessionMarker = sessionId
                                ? { sessionId, mode: modeForFinalization ?? stopEntryMode }
                                : null;
                            this.publishIfStopOwner(stopAuthority, token, 'saved_marker', () => {
                                this.updateSessionPersisted(true, persistedSessionMarker ?? undefined);
                                useSessionStore.getState().setSessionSaved(true);
                                // #1431 fence + #1422 publish: the row EXISTS, so its id is published here, where persistence is the
                                // fact being reported — but only while this stop still owns the shared surfaces. Everything below is
                                // optional analysis whose failure is non-fatal, and the review reader used to depend on it: a
                                // reconciliation failure meant no id, a disabled query, and a saved session stuck on "Loading…".
                                // AHT-01 Option 1: the review card names the take that saved this session, not the ambient one.
                                noteSavedTake(sessionId, takeSubject);
                                if (options?.onLocalTranscriptReview && stopRecordingId && stopOwnerId
                                    && userId === stopOwnerId && this.currentRecordingId === stopRecordingId
                                    && completion.transcriptOutcome === 'not_provided' && finalTranscript.trim()) {
                                    try {
                                        options.onLocalTranscriptReview({
                                            recordingId: stopRecordingId, sessionId, ownerId: stopOwnerId, text: finalTranscript,
                                        });
                                    } catch {
                                        // A page-only review must not change the outcome of a successful save.
                                    }
                                }
                                useSessionStore.getState().setCompletedSessionId(sessionId ?? null);
                                // A6 — published with the identity, before any optional reconciliation or formatter gate.
                                const savedSnapshot = this.savedTakeSnapshotFor(sessionId, savedTake);
                                useSessionStore.getState().setSavedTakeSnapshot(savedSnapshot);
                                if (savedSnapshot) {
                                    try {
                                        options?.onTakeSaved?.(savedSnapshot);
                                    } catch {
                                        // The caller's report must not change the outcome of a successful save.
                                    }
                                }
                            });

                            // Track 1 finalized reconciliation (disclosure-only). Computed against the
                            // PERSISTED filler counts (`fillerWords` — exactly what was written to the DB,
                            // canonical live under #944; word-preserving formatting never changes the count).
                            // PUBLISHED only at the TERMINAL of finalization so the toast / Analytics cue /
                            // settled status never fire while the transcript is still being tidied.
                            let finalizedReconciliation: ReturnType<typeof reconcileFinalizedFillers> | null = null;
                            try {
                                finalizedReconciliation = reconcileFinalizedFillers(
                                    finalTranscript, fillerWords as unknown as FillerCounts, this.userWords,
                                );
                            } catch (reconErr) {
                                logger.warn({ reconErr, sessionId }, '[controller] finalized reconciliation compute failed (non-fatal)');
                            }
                            const finalizedMode = modeForFinalization ?? stopEntryMode ?? 'unknown';
                            const finalizedPersistedTotal = headlineFillerCount;
                            const finalizeToken = ++this.finalizeSequence;
                            const isFinalizeTokenValid = () => this.finalizeSequence === finalizeToken;

                            // TWO-TRACK terminal join. The finalized-ready signal publishes ONLY when BOTH
                            // the transcript track (formatterDone) AND the analysis-persistence track
                            // (metricsDone && metricsOk) are terminal, and the finalize token is still current.
                            // Metrics-persistence failure keeps the warning status and shows no success UI.
                            let formatterDone = false;
                            let metricsDone = false;
                            let metricsOk = false;
                            const maybePublishFinalized = () => {
                                if (!sessionId || !finalizedReconciliation) return;
                                if (!shouldPublishFinalized({ formatterDone, metricsDone, metricsOk, tokenValid: isFinalizeTokenValid() })) return;
                                // The finalized signal is what drives the after-state review. A stale
                                // take publishing it here is precisely how B's review became A's.
                                if (!this.stopStillOwnsSharedState(stopAuthority, token)) {
                                    pushNativeRuntimeTrace('controller_stop_publication_refused', { label: 'finalized_analysis' });
                                    return;
                                }
                                useSessionStore.getState().setFinalizedAnalysis({
                                    sessionId,
                                    mode: finalizedMode,
                                    reconciliation: finalizedReconciliation,
                                    persistedTotal: finalizedPersistedTotal,
                                });
                            };

                            // #1320: Native/Web-Speech (RAW-FIRST background formatting) is retired. Private's
                            // transcript track is already terminal here — no async formatter, so publish directly.
                            formatterDone = true;
                            maybePublishFinalized(); // waits for the metrics track below
                            if (token.cancelled) {
                                logger.warn({
                                    mode: service.getMode?.() ?? stopEntryMode,
                                    sessionId,
                                    transcriptLength: finalTranscript.length,
                                }, '[DEBUG-STOP] Stop token cancelled after session completion; continuing terminal publish (metrics already committed by v2)');
                            }
                            if (token.version !== this.lifecycleVersion) {
                                logger.warn({
                                    mode: service.getMode?.() ?? stopEntryMode,
                                    sessionId,
                                    tokenVersion: token.version,
                                    lifecycleVersion: this.lifecycleVersion,
                                    transcriptLength: finalTranscript.length,
                                }, '[DEBUG-STOP] Lifecycle changed after session completion; continuing terminal publish (metrics already committed by v2)');
                            }

                            // #1306 Step 3: the redundant post-completion metrics PATCH is REMOVED. v2 persisted
                            // every retained metric and the next action inside the SAME transaction that wrote the
                            // transcript and ran retention, so a second write could only introduce a divergent
                            // authority and a "completed but metrics missing" window. The v2 acceptance above IS
                            // the durable metrics result; attribution remains its own separately trusted path.
                            metricsDone = true;
                            metricsOk = true;
                            // Attribution may still be pending, but its eventual retry must use this exact
                            // result — transcript completion alone never implies rich metrics persisted.
                            if (this.pendingAttributionRetry?.sessionId === sessionId) {
                                this.pendingAttributionRetry = {
                                    ...this.pendingAttributionRetry,
                                    progressMetrics: { payload: richMetricsPayload, persisted: metricsOk },
                                };
                            }
                            maybePublishFinalized();

                            // Normal completion and both retry completions share this one immutable
                            // mode-aware seam. It uses the recording-boundary snapshot above, never the current
                            // live brief, so a later Focus Points selection cannot attach to this take.
                            // #1354: AWAITED. This was `void`-dispatched — the normal completion path
                            // returned the recorder to a startable state while the evaluation was still
                            // in flight, which is precisely what attempt 9 caught: the third completion
                            // reached retention while session 1's Progress evidence was still pending,
                            // and the server refused to retain the new transcript under strict
                            // newest-two. The gate is published inside this call before Start reopens.
                            await this.completeProgressForRecording(
                                progressContext,
                                sessionId,
                                attributionTerminalStatus,
                                metricsOk,
                                () => this.stopStillOwnsSharedState(stopAuthority, token),
                            );
                            completedProgressContext = progressContext;

                            clearSessionRecoveryDraft(sessionId);

                            this.updateStreakInternal();

                            if (typeof window !== 'undefined') {
                                logger.info('[DEBUG-STOP] pushing ANALYTICS_COMPLETE');
                                const { pushE2EEvent } = await import('../lib/e2eProbe');
                                pushE2EEvent('ANALYSIS_COMPLETE', {
                                    sessionId,
                                    fillerCount: headlineFillerCount,
                                    wpm,
                                    accuracy
                                });
                                logger.info('[DEBUG-STOP] pushed ANALYTICS_COMPLETE');
                            }

                            logger.info('[DEBUG-STOP] calling updateSessionPersisted(true)');
                            this.publishIfStopOwner(stopAuthority, token, 'saved_marker_native', () => {
                                this.updateSessionPersisted(true, persistedSessionMarker ?? undefined);
                                useSessionStore.getState().setSessionSaved(true);
                            });
                            // The finalized signal (finalizedAnalysis) is published by publishFinalized() at
                            // the formatter terminal above — NOT here — so the settled UI waits for the final
                            // text. Non-native published synchronously in the else-branch above.
                        }
                    }
                }

                /**
                 * #1431 — OWNERSHIP IS REVALIDATED BEFORE THE TERMINAL TEARDOWN, NOT ONLY INSIDE
                 * `transition()`.
                 *
                 * Everything below this point mutates state that belongs to whichever take is CURRENT,
                 * and none of it was guarded: a stale stop A continuing across a hard reset would bump
                 * the lifecycle again — invalidating successor B's — then clear B's finalizing latch,
                 * purge B's transcript from working memory, and transition B to READY through a
                 * `transition()` call that passes no token and so cannot be refused.
                 *
                 * `detachService(service)` already returns null and detaches nothing when the current
                 * service is B's, but that result was ignored, so it protected only the service handle
                 * and nothing else. Guarding the latch inside `transition()` was likewise insufficient,
                 * because this path does not go through the tokened route at all.
                 *
                 * A superseded stop still performs its OWN cleanup — its watchdog, its service — because
                 * that is A's to finish and leaving A's engine running would be worse. It then stops.
                 * Captured BEFORE the bump, so the owning stop's ordering is unchanged.
                 */
                const entersTerminalAsOwner = !token.cancelled && token.version === this.lifecycleVersion;
                if (!entersTerminalAsOwner) {
                    // Superseded before the teardown even began. Finish destroying our OWN service —
                    // leaving A's engine running would be worse — and touch nothing shared. The watchdog
                    // stop is version-scoped: the global one would disarm the successor's heartbeat.
                    this.stopWatchdogIfCurrent(ownedWatchdogVersion);
                    /**
                     * #1431 P1 — A'S TEARDOWN FAILURE IS A'S, AND MUST NOT REACH B.
                     *
                     * `service.destroy()` is A's engine and can reject — a worker that never
                     * acknowledges, an already-torn-down port. Unhandled, it escaped to the common
                     * catch below, which belongs to whichever take is CURRENT: it would transition B to
                     * FAILED, clear B's finalizing latch and frozen transcript, and purge B's working
                     * state. A recording that is going perfectly well would die because a stale take
                     * failed to clean up after itself.
                     *
                     * Contained here instead: the failure is recorded as A-owned, only A's service is
                     * detached (and `detachService` already refuses when the current service is B's),
                     * and the path returns without entering the common catch.
                     */
                    try {
                        await service.destroy();
                    } catch (destroyError: unknown) {
                        logger.warn({
                            capturedLifecycle: stopAuthority.lifecycleVersion,
                            liveLifecycle: this.lifecycleVersion,
                            code: destroyError instanceof Error ? destroyError.name : 'unknown',
                        }, '[DEBUG-STOP] superseded stale service destroy FAILED — contained, successor untouched');
                        pushNativeRuntimeTrace('controller_stale_destroy_failed', {
                            capturedLifecycle: stopAuthority.lifecycleVersion,
                            liveLifecycle: this.lifecycleVersion,
                        });
                    }
                    this.detachService(service);
                    pushNativeRuntimeTrace('controller_stop_terminal_superseded', { at: 'entry' });
                    return;
                }

                /**
                 * A'S OWN ADVANCE IS NOT A LOSS OF OWNERSHIP, AND CAPTURING BEFORE THE AWAIT IS NOT A
                 * CHECK.
                 *
                 * The stop fences its destroyed service by bumping the lifecycle itself, so after that
                 * bump `token.version` no longer equals `this.lifecycleVersion` for the rightful owner —
                 * a naive comparison after the await would reject every normal stop. Equally, evaluating
                 * ownership BEFORE `service.destroy()` and trusting the result afterwards is not a
                 * revalidation at all: that is what my first attempt did, and its own casualty caught it
                 * clobbering the successor.
                 *
                 * So A records the version its own advance produced. Anything that changes it after that
                 * is somebody else, and the difference between "A moved the lifecycle on" and "B took
                 * over" is exactly what this value expresses.
                 */
                this.lifecycleVersion++;
                const terminalOwnerVersion = this.lifecycleVersion;
                /**
                 * #1431 P1 — PUBLISHED TO THE CATCH, because after this line `stopAuthority` is stale
                 * BY DESIGN. The rightful owner advanced the lifecycle itself to fence its own
                 * destroyed service, so `stopStillOwnsSharedState(stopAuthority, token)` compares a
                 * PRE-increment token against a POST-increment lifecycle and necessarily fails for the
                 * owner. A destroy rejection therefore reached the catch, was classified stale, skipped
                 * FAILED/recovery publication entirely, and left the controller sitting in STOPPING —
                 * no error, no recovery draft, no way back for the user.
                 */
                terminalTuple = {
                    lifecycleVersion: terminalOwnerVersion,
                    serviceGeneration: this.serviceGeneration,
                    service,
                };
                // Scoped here too, for one expression of the rule rather than two. On this path it is
                // equivalent to the unconditional stop — ownership was just established and there is no
                // await between — so a mutant swapping it survives. Noted rather than presented as
                // covered: the scoping is load-bearing only on the superseded path above.
                this.stopWatchdogIfCurrent(ownedWatchdogVersion);
                /**
                 * CONTAINED ON THIS PATH TOO, but only once a successor has actually taken over.
                 *
                 * A's teardown failing while A is still the owner IS A's failure and belongs in the
                 * common catch — that is how the user gets FAILED, the recovery draft and an honest
                 * message. But if B took over DURING `destroy()`, the same rejection would reach a
                 * catch that now belongs to B and would fail a recording that is going fine. The
                 * decision therefore has to be made after the suspension, not before it.
                 */
                const terminalOwnerGeneration = this.serviceGeneration;
                let ownerDestroyError: unknown = null;
                try {
                    await service.destroy();
                } catch (destroyError: unknown) {
                    ownerDestroyError = destroyError;
                }
                /**
                 * THE TERMINAL TUPLE, NOT THE LIFECYCLE ALONE.
                 *
                 * Comparing only `lifecycleVersion` assumes every takeover bumps it. A successor that
                 * replaces the service and its generation WITHOUT moving the lifecycle — a swap inside
                 * the same lifecycle, which is exactly what the candidate switch does — would leave
                 * this check satisfied, and A's teardown rejection would then be rethrown into a catch
                 * that belongs to B: B transitioned to FAILED, B's latch cleared, B's working state
                 * purged, for a recording that is going fine.
                 *
                 * Ownership at this point is lifecycle AND generation AND service identity. A rethrows
                 * only while it still holds all three; if any term moved, the rejection is A's to
                 * absorb and B is left alone.
                 */
                const stillOwnsTerminal = this.lifecycleVersion === terminalOwnerVersion
                    && this.serviceGeneration === terminalOwnerGeneration
                    && (this.service === null || this.service === service);
                if (ownerDestroyError !== null && !stillOwnsTerminal) {
                    logger.warn({
                        terminalOwnerVersion,
                        lifecycleVersion: this.lifecycleVersion,
                        terminalOwnerGeneration,
                        liveGeneration: this.serviceGeneration,
                        serviceReplaced: this.service !== null && this.service !== service,
                        code: ownerDestroyError instanceof Error ? ownerDestroyError.name : 'unknown',
                    }, '[DEBUG-STOP] destroy FAILED after successor takeover — contained, successor untouched');
                    pushNativeRuntimeTrace('controller_stale_destroy_failed', { at: 'owner_path' });
                    this.detachService(service);
                    return;
                }
                if (ownerDestroyError !== null) throw ownerDestroyError;

                // REVALIDATED AFTER THE SUSPENSION. A hard reset or a successor take during
                // `destroy()` moves the lifecycle past A's own advance.
                if (this.lifecycleVersion !== terminalOwnerVersion) {
                    this.detachService(service);   // refuses if the current service is no longer ours
                    pushNativeRuntimeTrace('controller_stop_terminal_superseded', {
                        terminalOwnerVersion,
                        lifecycleVersion: this.lifecycleVersion,
                    });
                    logger.warn({
                        terminalOwnerVersion,
                        lifecycleVersion: this.lifecycleVersion,
                    }, '[DEBUG-STOP] terminal teardown SUPERSEDED after destroy — successor left untouched');
                    return;
                }

                /**
                 * `detachService(expected)` returning null IS an ownership failure, not a no-op. It means
                 * the live service is somebody else's, so every shared mutation below would land on that
                 * successor. Ignoring this result is what let a stale stop clear another take's latch.
                 */
                if (this.detachService(service) === null) {
                    pushNativeRuntimeTrace('controller_stop_terminal_superseded', { at: 'detach' });
                    logger.warn({ terminalOwnerVersion }, '[DEBUG-STOP] terminal teardown SUPERSEDED at detach — successor left untouched');
                    return;
                }

                this.releaseFinalizingIfOwner('normal_terminal', stopAuthority.lifecycleVersion, stopAuthority);
                // #1306 P1: metrics are derived and the session is finalized here — purge the ephemeral live
                // transcript from working memory (store + lifecycle) so no spoken text survives finalization. A
                // still-pending Native background formatter can't re-populate it: its writeback is guarded on the
                // store still holding this session's raw final, which is now cleared.
                this.purgeTranscriptWorkingMemory();

                /**
                 * #1433 Codex P1 `3990521393` — THE AUTHORITY FOR RETIRING THE BRIEF, CAPTURED HERE.
                 *
                 * Not `terminalTuple`: the owner's own `detachService(service)` above bumped the service
                 * generation after that tuple was recorded, so it would refuse the rightful owner. Every
                 * ownership check above has just passed and there is no suspension since, so this is the
                 * owner's state exactly. `transition('READY')` is the suspension a successor can be accepted
                 * during, and this tuple is what tells the retirement whether one was.
                 */
                const settledTuple = {
                    lifecycleVersion: this.lifecycleVersion,
                    serviceGeneration: this.serviceGeneration,
                    service: this.service,
                };
                logger.info('[DEBUG-STOP] transition READY starting');
                await this.transition('READY');
                // #1433 RETURN `5636795476` item 1 — NOT WHILE RECOVERY IS PENDING. An attestation or save that failed on
                // this otherwise clean stop leaves a retry slot holding the take and the lock held for Retry Save /
                // Discard. The brief belongs to that unresolved take until recovery is terminal; the slot already
                // carries this recording-boundary context for exactly that retirement.
                if (!this.pendingFullSaveRetry && !this.pendingAttributionRetry) {
                    this.retireObjectiveBriefAfterSettlement(completedProgressContext, () => this.ownsAfterTerminalAdvance(settledTuple));
                }
                // #1033 (item 3): the stop path reached its NORMAL terminal — the recording was saved, discarded
                // as no-speech/low-quality, or had nothing to persist. Unless a durable retry was stashed (a
                // full-save or attribution failure, which keeps the lock for Retry Save), the recording is fully
                // resolved, so release the post-start engine-selection lock. Covers EVERY non-error stop terminal
                // uniformly; the error path (catch below) transitions to FAILED and deliberately stays locked so
                // the recovery draft can be saved. This is the single authoritative unlock for a completed stop.
                if (!this.pendingFullSaveRetry && !this.pendingAttributionRetry && !this.pendingDiscardSettlement) {
                    this.markRecordingResolved();
                }
                if (sessionCompleted) {
                    this.updateSessionPersisted(true, persistedSessionMarker ?? undefined);
                    useSessionStore.getState().setSessionSaved(true);
                }
                if (guardedStopStatus) {
                    useSessionStore.getState().setSTTStatus(guardedStopStatus);
                }
                logger.info('[DEBUG-STOP] transition READY done');
                return result;
            } catch (err: unknown) {
                logger.error({ err }, '[DEBUG-STOP] ERROR caught');

                /**
                 * #1431 P1 — A STALE STOP'S FAILURE IS A'S, AND MUST NOT FAIL THE SUCCESSOR.
                 *
                 * Every line below this point reads or writes whatever take is CURRENT, and none of it
                 * was guarded. When stale stop A's persistence work rejected after a reset had handed
                 * the lifecycle to B, this catch:
                 *
                 *   - read `this.sessionId` LIVE and called `completeSession(status: 'failed')` on it,
                 *     marking B'S DATABASE ROW failed because A could not finish;
                 *   - measured the recovery-draft signal from B's store;
                 *   - transitioned to FAILED and wrote an error status over B's UI;
                 *   - called `purgeTranscriptWorkingMemory()`, destroying B's live transcript.
                 *
                 * The user's visible outcome was a recording they were still making being torn down and
                 * reported as failed, because a take they had already abandoned lost a race.
                 *
                 * A superseded stop still settles its OWN record — its session is genuinely failed and
                 * saying so is A's to do — addressed by the id CAPTURED at stop entry, never the live
                 * one. It then rethrows, so its caller still sees the failure, and touches nothing else.
                 */
                /**
                 * #1431 P1 — CLASSIFY WITH THE TUPLE THAT IS ACTUALLY CURRENT.
                 *
                 * Before the rightful owner's own terminal lifecycle advance, `stopAuthority` + `token`
                 * is the right authority. After it, that pair is stale BY CONSTRUCTION — the owner
                 * incremented the lifecycle itself to fence its destroyed service — so
                 * `stopStillOwnsSharedState` compares a PRE-increment token against a POST-increment
                 * lifecycle and necessarily fails for the owner. A `destroy()` rejection therefore
                 * reached here, was classified stale, skipped FAILED/recovery publication entirely, and
                 * left the controller sitting in STOPPING: no error, no recovery draft, no way back.
                 *
                 * `terminalTuple` is set only by that advance, so its presence is exactly the signal
                 * for which comparison applies. Every term stays load-bearing — lifecycle version,
                 * service generation and strict service identity. A successor that swaps the service
                 * WITHIN one lifecycle, which is what the candidate switch does, changes the
                 * generation, so A still contains its own failure and leaves B untouched.
                 */
                const ownsAfterTerminalAdvance = this.ownsAfterTerminalAdvance(terminalTuple);
                const stillOwnsForPublication = terminalTuple !== null
                    ? ownsAfterTerminalAdvance
                    : this.stopStillOwnsSharedState(stopAuthority, token);
                if (!stillOwnsForPublication) {
                    pushNativeRuntimeTrace('controller_stop_error_publication_refused', {
                        capturedLifecycle: stopAuthority.lifecycleVersion,
                        liveLifecycle: this.lifecycleVersion,
                        capturedGeneration: stopAuthority.serviceGeneration,
                        liveGeneration: this.serviceGeneration,
                        tokenCancelled: token.cancelled,
                    });
                    if (!(err instanceof SaveConfirmationUncertainError)
                        && stopAuthority.sessionId && !this.holdsRecoverableSave(stopAuthority.sessionId)) {
                        completeSession(stopAuthority.sessionId, {
                            status: 'failed',
                            reason: `Stop recording failed: ${(err as Error).message}`,
                        }).catch((completeError) => {
                            logger.warn({ completeError }, '[SpeechRuntimeController] superseded stop could not mark its own session failed');
                        });
                    }
                    // Owner-scoped already: releases only if A still holds the latch it took.
                    this.releaseFinalizingIfOwner('stop_failed_superseded', stopAuthority.lifecycleVersion, stopAuthority);
                    throw err;
                }

                const hasRecoveryDraftSignal = this.getStoreTranscriptLength() > 0;
                // #1258: marking a recoverable or unconfirmed save failed would close it for good.
                if (!(err instanceof SaveConfirmationUncertainError)
                    && this.sessionId && !this.holdsRecoverableSave(this.sessionId)) {
                    completeSession(this.sessionId, {
                        status: 'failed',
                        reason: `Stop recording failed: ${(err as Error).message}`
                    }).catch((completeError) => {
                        logger.warn({
                            completeError,
                            sessionId: this.sessionId,
                            state: this.state,
                        }, '[SpeechRuntimeController] Failed to mark session failed after stopRecording error');
                    });
                }
                /**
                 * #1431 P1 — NOT THE STALE TOKEN. `token.version` is pre-increment, so passing it here
                 * after the owner's own advance sends the transition down the stale-token branch, which
                 * returns before publishing anything. The owner would have been refused its own FAILED
                 * state. After a terminal advance the tuple check above IS the revalidation, so the
                 * transition runs unscoped; before one, the token is still current and is still used.
                 */
                await this.transition('FAILED', err as Error, terminalTuple !== null ? undefined : token);
                this.releaseFinalizingIfOwner('stop_failed', stopAuthority.lifecycleVersion, stopAuthority);
                if (sessionCompleted) {
                    // Work point 2, D5: the session row was already completed with its transcript; only the teardown
                    // after it failed. The server refuses to re-complete a completed row with a different status, so
                    // the `failed` mark above cannot undo the save.
                    useSessionStore.getState().setSTTStatus({
                        type: 'warning',
                        message: 'Your session was saved.',
                        detail: 'The recorder did not shut down cleanly afterwards.',
                    });
                } else if (err instanceof FinalizationTimeoutError) {
                    // #1089: name the real failure instead of hanging on Finalizing… forever. The control
                    // is usable again (FAILED clears the finalizing latch).
                    // Work point 2, D1: say only what is true. The transcript working memory is purged below
                    // (#1306) and the recovery draft is content-free, so no transcript text is kept here.
                    useSessionStore.getState().setSTTStatus({
                        type: 'error',
                        message: 'We could not finish processing this recording.',
                        detail: hasRecoveryDraftSignal
                            ? 'The transcript from this recording was not saved. You can record again.'
                            : 'You can record again.',
                    });
                } else if (err instanceof SaveConfirmationUncertainError) {
                    useSessionStore.getState().setSTTStatus({
                        type: 'warning',
                        message: 'We couldn’t confirm your session was saved.',
                        detail: (this.holdsRecoverableSave(this.sessionId) || this.pendingResolutionKind() === 'initial_save')
                            ? 'Use Retry Save to confirm this recording.'
                            : undefined,
                    });
                } else if (hasRecoveryDraftSignal && this.holdsRecoverableSave(this.sessionId)) {
                    // A save really failed: a finalized draft and Retry Save exist for this session.
                    useSessionStore.getState().setSTTStatus({
                        type: 'warning',
                        message: 'Session was not saved yet.',
                        detail: 'A local recovery draft was kept in this browser after a save issue.',
                    });
                } else if (hasRecoveryDraftSignal) {
                    // Work point 2, D5: the stop itself failed (for example, the final decode threw). No save was
                    // attempted and none will follow, the recording is unlocked, and the transcript is purged below.
                    // Saying "not saved yet … after a save issue" promised a save that will never come.
                    useSessionStore.getState().setSTTStatus({
                        type: 'error',
                        message: 'We could not finish processing this recording.',
                        detail: 'The transcript from this recording was not saved. You can record again.',
                    });
                }
                // #1306 P1: the FAILED terminal is also a terminal stop — transcript-derived processing is done
                // (the content-free recovery draft, if any, was already written by persistActiveRecoveryDraft and
                // the recovery-signal length was captured above). Purge the ephemeral transcript so no spoken
                // text survives a failed finalization either.
                // #1258 C: remember the exact status this failed save left, so its recovery settles only that.
                if (this.sessionId && this.holdsRecoverableSave(this.sessionId)) {
                    this.recoverableSaveFailureStatus = { sessionId: this.sessionId, status: useSessionStore.getState().sttStatus };
                }
                this.purgeTranscriptWorkingMemory();
                throw err;
            }
        });
    }

    /**
     * #1265: the only completion seam allowed to invoke Progress for a recording. Normal completion,
     * attribution retry, and full-save retry all arrive here with the immutable recording-boundary mode.
     * Unknown/legacy retry context fails closed. Open Mic evaluates immediately. Focus Points evaluates
     * only after its original brief is explicitly registered; registration failure or ambiguity writes no
     * evaluation. Later objective-stage failure after confirmed registration still evaluates.
     */
    /**
     * @param canPublishShared #1431 P1 — whether the CALLER still owns the SHARED surfaces.
     *
     * REQUIRED, not defaulted. It began as an optional parameter defaulting to `() => true` so the
     * retry-save callers would be unaffected, which is a fail-OPEN default on a guard: any future
     * caller that forgot it would silently get permission to publish into whatever take is current.
     * Every caller now states its authority. The retry-save paths passed `() => true` on the reasoning
     * that user-initiated recovery is "the current take by definition"; that was wrong and is fixed —
     * being user-initiated says who STARTED the work, not who owns the lifecycle when it RESUMES after
     * its attestation/completion awaits. They now pass a real revalidating predicate.
     *
     * This fences MORE than the coverage rail. `beginProgressGate`, `applyProgressGate` and the
     * completed/active Focus Points briefs are all shared UI and controller state, and a stale take
     * reaching them blocks the successor's Start, replaces the successor's brief, or publishes a
     * verdict about a take the user has already moved on from. Only the durable evaluation itself is
     * A's to finish.
     */
    private async completeProgressForRecording(
        context: ProgressCompletionContext,
        sessionId: string,
        attributionStatus: string | undefined,
        metricsPersisted: boolean,
        canPublishShared: () => boolean,
    ): Promise<ProgressEvaluationOutcome> {
        /** Applies a SHARED write only while the caller still owns it. */
        const publishIfCurrent = (apply: () => void): boolean => {
            if (!canPublishShared()) {
                pushNativeRuntimeTrace('controller_progress_publication_refused', { sessionId });
                return false;
            }
            apply();
            return true;
        };
        // #1354 CASE 6: these fail-closed returns must PUBLISH THE GATE, not just report an outcome.
        // They previously returned before `beginProgressGate`, so the most fail-closed paths in the whole
        // seam were the only ones that left Start open — an `unresolved` result the user never saw and
        // the recorder never honoured. Routed through `applyProgressGate` so the verdict is visible and
        // enforced exactly like every other blocking outcome.
        //
        // Unknown/legacy retry context fails closed — it cannot prove evidence is terminal.
        if (context.mode === 'unknown') {
            pushNativeRuntimeTrace('controller_progress_unresolved', { mode: context.mode, reason: 'unknown_mode' });
            const unresolved: ProgressEvaluationOutcome = { kind: 'unresolved', reason: 'metrics_not_persisted' };
            return publishIfCurrent(() => { this.applyProgressGate(sessionId, unresolved); }) ? unresolved : unresolved;
        }
        // Both practice modes require actual durable delivery metrics. This guard sits before Open Mic's
        // immediate path and Focus Points registration so neither can create an immutable partial evaluation.
        if (!metricsPersisted) {
            // #1882 diagnostic: a Focus take that returns here never publishes its completed brief.
            pushNativeRuntimeTrace('controller_progress_unresolved', { mode: context.mode, reason: 'metrics_not_persisted' });
            const unresolved: ProgressEvaluationOutcome = { kind: 'unresolved', reason: 'metrics_not_persisted' };
            return publishIfCurrent(() => { this.applyProgressGate(sessionId, unresolved); }) ? unresolved : unresolved;
        }

        // #1354: AWAITED and its result returned. This was `void wireProgressEvaluationOnSave(...)` —
        // fire-and-forget — so the recorder returned to a startable state before the evaluation was
        // known durable. On a rapid three-session journey the third completion then reached retention
        // while the oldest outgoing session still lacked terminal evidence, and the server correctly
        // refused to retain the new transcript under strict newest-two.
        const runProgressEval = async (): Promise<ProgressEvaluationOutcome> => {
            try {
                return await wireProgressEvaluationOnSave({
                    sessionId,
                    status: 'completed',
                    attributionStatus,
                    metricsPersisted,
                    userId: this.capturedUserId,
                    takeStartedAtIso: this.takeStartedAtBySession?.get(sessionId) ?? null,
                });
            } catch (progressErr) {
                // A throw is NOT durability. Fail closed rather than inferring success from silence.
                logger.warn({ progressErr, sessionId }, '[controller] progress recording threw');
                return { kind: 'unresolved', reason: 'queue_unavailable' };
            }
        };

        // #1354: block Start for the WHOLE window, not just after the outcome is known. The state table
        // requires "evaluation currently resolving -> disabled"; publishing the gate only after the await
        // would leave the in-flight window open, which is the very window that caused attempt 9.
        // Blocking Start belongs to the take being evaluated. A stale take opening this gate disables
        // the successor's recorder for a verdict about a session the user has already left behind.
        publishIfCurrent(() => { this.beginProgressGate(sessionId); });

        if (context.mode === 'open_mic') {
            const outcome = await runProgressEval();
            publishIfCurrent(() => { this.applyProgressGate(sessionId, outcome); });
            return outcome;
        }

        // The completed/active briefs are what the Focus Points surfaces render. A stale take writing
        // them replaces the successor's set with its own — the same defect as the coverage rail, one
        // field earlier.
        const store = useSessionStore.getState();
        /*
         * #1431 + #1433 INTEGRATION. The owner fence is #1431's and it stays: a stale take must not
         * replace the successor's completed brief.
         *
         * The ACTIVE brief is deliberately NOT retired here. `main` retired it inline at this point,
         * which fires while the objective evaluation is still running — and #1433's contract is that
         * Focus Points stay active until evaluation settles and READY publishes. Retiring early blanks
         * the rail mid-evaluation, which is the defect #1433 exists to fix.
         *
         * `retireObjectiveBriefAfterSettlement()` already does it at the right moment, immediately after
         * `transition('READY')` on the clean-stop path and after the awaited completion seam on the retry
         * paths. It applies the same owner comparison, so nothing is lost by removing the inline copy —
         * only the timing changes, which is the whole point.
         */
        const completedBriefPublished = publishIfCurrent(() => { store.setCompletedObjectiveBrief(context.brief); });
        // #1882 diagnostic: the after rail renders only from this brief once the active one retires.
        pushNativeRuntimeTrace('controller_completed_brief', { published: completedBriefPublished });
        const objectiveOutcome = await this.finalizeObjectiveAndGateProgress(
            { projectId: context.brief.projectId, briefId: context.brief.briefId },
            sessionId,
            context.segments,
            context.durationSeconds,
            runProgressEval,
            canPublishShared,
        );
        publishIfCurrent(() => { this.applyProgressGate(sessionId, objectiveOutcome); });
        return objectiveOutcome;
    }

    /**
     * #1431 P1 — whether the take that performed its OWN terminal lifecycle advance still owns shared state.
     *
     * After that advance `stopAuthority` + `token` are stale by construction, so the tuple the advance
     * recorded is the authority: lifecycle version, service generation and strict service identity. A
     * successor that swaps the service within one lifecycle changes the generation, so it is caught too.
     */
    private ownsAfterTerminalAdvance(
        tuple: { lifecycleVersion: number; serviceGeneration: number; service: TranscriptionService | null } | null,
    ): boolean {
        return tuple !== null
            && this.lifecycleVersion === tuple.lifecycleVersion
            && this.serviceGeneration === tuple.serviceGeneration
            && (this.service === null || this.service === tuple.service);
    }

    /**
     * Retire only the brief that owned the completed take, and only after its asynchronous Progress work
     * has settled. The normal stop path calls this after READY; retry paths call it after their awaited
     * completion seam. A later brief selected for another take is never cleared by stale completion work.
     *
     * #1433 Codex P1 `3990521393` — AND ONLY WHILE THE CALLER STILL OWNS SHARED STATE. The id comparison
     * cannot tell two takes apart when B started with the same brief A used, so a stale A resuming after a
     * hard reset or candidate switch relabelled B as Open Mic. Clearing the live brief is a shared write, so
     * it takes the same revalidated authority as every other shared publication, and no-ops without it.
     */
    private retireObjectiveBriefAfterSettlement(
        context: ProgressCompletionContext | null,
        ownsSharedState: () => boolean,
    ): void {
        if (!context || context.mode !== 'focus_points') return;
        if (!ownsSharedState()) {
            pushNativeRuntimeTrace('controller_brief_retirement_refused', {
                lifecycleVersion: this.lifecycleVersion,
                serviceGeneration: this.serviceGeneration,
            });
            return;
        }
        const store = useSessionStore.getState();
        const liveBrief = store.activeObjectiveBrief;
        if (liveBrief?.projectId === context.brief.projectId && liveBrief.briefId === context.brief.briefId) {
            store.setActiveObjectiveBrief(null);
        }
    }

    /**
     * #1354 — publish the recorder gate from the Progress outcome.
     *
     * Only a DURABLE terminal result unlocks. `queued` is durable but not terminal, so it blocks with an
     * actionable retry; `unresolved` blocks fail-closed. The gate is stored so the UI can render it AND
     * so `startRecording` can enforce it independently — a disabled button is not a gate.
     */
    /** Mark this session's Progress evidence as IN FLIGHT. Start stays blocked until it is terminal. */
    private beginProgressGate(sessionId: string): void {
        useSessionStore.getState().setProgressGate({
            sessionId, ownerId: this.capturedUserId ?? null, state: 'resolving',
        });
    }

    private applyProgressGate(sessionId: string, outcome: ProgressEvaluationOutcome): ProgressEvaluationOutcome {
        const store = useSessionStore.getState();
        const owner = this.capturedUserId ?? null;
        const gate = store.progressGate;
        // A result carries OWNER and SESSION context. A late result from a previous account or a
        // different session must not clear the current gate — switching accounts mid-flight would
        // otherwise unlock the new owner on the former owner's evidence.
        const isOurs = gate && gate.sessionId === sessionId && gate.ownerId === owner;
        if (progressOutcomeAllowsNextRecording(outcome)) {
            if (isOurs) store.setProgressGate(null);
            return outcome;
        }
        if (gate && !isOurs) return outcome; // stale owner/session — never overwrite the live gate
        store.setProgressGate({ sessionId, ownerId: owner, state: outcome.kind === 'queued' ? 'queued' : 'unresolved' });
        logger.warn({ sessionId, outcome: outcome.kind }, '[controller] next recording gated on Progress evidence');
        return outcome;
    }

    /**
     * #1265: finalize a Focus Points recording's objective evidence, publish its per-point coverage rail,
     * and gate the session's Progress evaluation on DURABLE objective registration. Extracted so the
     * cohort-safety invariant is DIRECTLY testable:
     *   • register failure (registered=false)  -> NO Progress evaluation (never cohorted 'freeform');
     *   • later objective-stage failure but registered=true -> evaluation STILL runs (the recording is a
     *     confirmed Focus Points source, so its Progress belongs to the 'objective' cohort);
     *   • ambiguous throw (finalize rejects)    -> NO evaluation (registration state is unknown → fail closed).
     * There is no registration retry — a failed registration means Progress is unavailable for this take.
     * Open Mic (no brief) never reaches here; it evaluates immediately at the call site.
     * The seam is strictly non-fatal: any objective failure is logged and swallowed, never breaking save.
     */
    private async finalizeObjectiveAndGateProgress(
        brief: { projectId: string; briefId: string },
        sessionId: string,
        segments: PausedSegment[],
        durationSeconds: number,
        runProgressEval: () => Promise<ProgressEvaluationOutcome>,
        /** #1431 P1 — REQUIRED. See `completeProgressForRecording`; the coverage rail is shared state. */
        canPublishShared: () => boolean,
    ): Promise<ProgressEvaluationOutcome> {
        const meaning = { startedAtGeneration: localMeaningGeneration(), ownerId: currentOwnerId(), epoch: authEpoch() };
        try {
            const { finalizeObjectiveSessionOnSave } = await import('@/services/objective/finalizeObjectiveSessionOnSave');
            const objResult = await finalizeObjectiveSessionOnSave({
                projectId: brief.projectId,
                briefId: brief.briefId,
                sourceSessionId: sessionId,
                idempotencyKey: sessionId,
                segments,
                durationSeconds,
            });
            // Publish per-point coverage ONLY on a fully-successful finalize carrying coverage; any failed
            // stage leaves objectiveCoverageResult null, so a broken session shows no rail (never fabricated).
            if (objResult.ok && objResult.coverage) {
                // #1431 P1 — the coverage RAIL is shared state. A new recording clears it at the
                // accepted-start boundary; a stale take finishing afterwards would put its own N/N
                // straight back, and the user pressing Retry would see the previous take's coverage
                // instead of a fresh 0/N.
                if (canPublishShared()) {
                    // #18: only a completed meaning evaluation verifies a point. A keyword verdict, or a fallback to one, never does.
                    const nothingToJudge = transcriptIdentity(segments) === null;
                    const byMeaning = judgedByMeaning(objResult, segments);
                    const rows = objResult.coverage.map((c) => ({
                        id: c.briefPointId, label: c.point, status: c.status, ...(byMeaning ? { meaningVerified: true } : {}),
                    }));
                    // Default-off meaning matcher: `engine` is present only when the flag is on, so the flag-off
                    // publication is exactly the call it was.
                    if (objResult.engine) {
                        useSessionStore.getState().setObjectiveCoverageResult(rows, {
                            engine: objResult.engine, fallback: objResult.engineFallback !== undefined,
                        });
                    } else {
                        useSessionStore.getState().setObjectiveCoverageResult(rows);
                    }
                    // Item 7: the same result, in memory for this take's review only.
                    witnessFinishedTake({ ...meaning, sessionId, points: rows, pauses: segments.length === 1 ? segments[0].pauses : undefined });
                    publishLocalMeaning({
                        ...meaning, sessionId, judged: splitAtPauses(segments),
                        engine: objResult.engine, fallbackReason: objResult.engineFallback, points: rows,
                    });
                    // #14: what decided this take's saved points, and every point's result, in one event.
                    emitFocusPointsDecided({
                        engine: objResult.engine, fallbackReason: objResult.engineFallback, verdicts: objResult.coverage.map((c) => c.status),
                        nothingToJudge: objResult.engine === 'nli' && nothingToJudge,
                    });
                    // R5 diagnostic: content-free proof that this owned take published this exact
                    // terminal status chain. Disabled in normal sessions and never delays save/finalization.
                    recordObjectivePublicationWitness(sessionId, objResult.coverage);
                    // #1258 item 5 (PM 6216341052) — `evaluation_complete` is produced HERE: the take's successful, settled
                    // Focus evaluation, still owned by this take (`canPublishShared`). Stop awaits this before it resolves,
                    // and the hook marks `session_saved` only after Stop resolves, so the chain order holds without
                    // waiting on React or backdating. A failed, unknown or stale finalization never marks it (HOLD).
                    markCompletionStage('evaluation_complete');
                } else {
                    pushNativeRuntimeTrace('controller_stop_publication_refused', { label: 'objective_coverage' });
                }
            } else if (canPublishShared()) {
                // #1258: the check ended without results. Say so, rather than leaving "still checking" forever.
                useSessionStore.getState().setObjectiveCoverageFailed();
            }
            // #1354 CASE 5 — `registered: false` has TWO origins and only ONE of them is terminal.
            //
            // A DEFINITIVE registration refusal (the server answered, `stage: 'register'`) is proven
            // durable exclusion: nothing was written, nothing is owed, and no evaluation will ever
            // arrive. That is an accepted terminal reason and it unlocks.
            //
            // A THROW before registration ALSO reports `registered: false`, but the state is UNKNOWN —
            // the write may well have reached the server (this type's own contract notes that a throw
            // loses the stage). Relabelling that `not_completed` claims an exclusion nobody proved, and
            // unlocks the recorder on an assumption. Pending / missing / unknown stay blocked.
            if (!objResult.registered) {
                if (objResult.stage === 'register') return { kind: 'not_applicable', reason: 'not_completed' };
                return { kind: 'unresolved', reason: 'queue_unavailable' };
            }
            return await runProgressEval();
        } catch (objErr) {
            // Ambiguous throw: registration state is UNKNOWN. Fail closed — we cannot claim the take
            // owes nothing, and we cannot claim evidence is durable.
            logger.warn({ objErr, sessionId }, '[controller] objective finalization failed (non-fatal)');
            if (canPublishShared()) useSessionStore.getState().setObjectiveCoverageFailed();
            return { kind: 'unresolved', reason: 'queue_unavailable' };
        }
    }

    public async ensureReady(options: { skipIfDownloadPending?: boolean } = {}): Promise<void> {
        // Lifecycle guard — prevent stale execution after unmount
        const version = this.lifecycleVersion;

        if (this.service?.isServiceDestroyed()) {
            this.detachService(this.service);
        }

        if (!this.service) {
            this.service = getTranscriptionService(
                this.callbacksForNewService({
                    navigate: this.navigate,
                    session: this.session,
                    getAssemblyAIToken: this.getAssemblyAIToken,
                    userWords: this.userWords
                }),
                this.lock
            );
        }

        if (options.skipIfDownloadPending && this.service.fsm?.is('DOWNLOAD_REQUIRED')) {
            return;
        }

        const mode = this.service.getMode() || 'private';
        await this.service.warmUp(mode);

        // Lifecycle check after async warmUp — abort if unmounted
        if (version !== this.lifecycleVersion) return;

        if (options.skipIfDownloadPending && this.service.fsm?.is('DOWNLOAD_REQUIRED')) {
            return;
        }

        const strategy = this.service.getStrategy();
        if (!strategy) {
            if (options.skipIfDownloadPending) {
                logger.debug({ mode }, '[SpeechRuntimeController] Warm-up completed without an active strategy; recording start remains the strict boundary.');
                return;
            }
            throw new Error('STT_STRATEGY_MISSING_AFTER_ENSURE_READY');
        }
    }

    private startHeartbeat(sessionId: string, service: TranscriptionService): void {
        this.stopHeartbeat();
        const version = ++this.heartbeatVersion;
        let consecutiveFailures = 0;
        const scheduleNext = (immediate = false) => {
            const delay = immediate ? 0 : this.HEARTBEAT_PERIOD_MS;
            this.heartbeatInterval = setTimeout(() => {
                if (version !== this.heartbeatVersion) return;
                void (async () => {
                    try {
                        const currentState = service.getState();
                        if (!sessionId || (currentState !== 'RECORDING' && currentState !== 'ENGINE_INITIALIZING')) return;
                        const beat = await heartbeatSession(sessionId, Math.round(this.HEARTBEAT_PERIOD_MS / 1000));
                        if (version !== this.heartbeatVersion) return;
                        if (!beat.success) {
                            // A definitive lease refusal ends the take at once.
                            if (beat.error === 'session_not_active' || beat.error === 'session_not_found') {
                                this.stopHeartbeat();
                                await this.transition('FAILED', withFailureCode(new Error(beat.error), 'heartbeat_failure'));
                                return;
                            }
                            // The server refused this take's usage (a paid lapse; an admitted trial take gets success),
                            // so it cannot save: stop now and say so truthfully.
                            if (beat.error === 'trial_expired') {
                                // Recorded before the transition, so an immediate second Start is refused before
                                // any engine opens, whatever the cached usage answer still says.
                                noteAccessRefused(this.capturedUserId, beat.error);
                                this.stopHeartbeat();
                                await this.transition('FAILED', new Error('Usage limit exceeded: trial_expired'));
                                useSessionStore.getState().setSTTStatus({
                                    type: 'error',
                                    message: 'Your access has ended.',
                                    detail: 'This recording was not saved.',
                                });
                                return;
                            }
                            // Anything else is transient and counts toward the existing limit.
                            throw new Error(beat.error ?? 'HEARTBEAT_FAILURE');
                        }
                        consecutiveFailures = 0; // Reset on success
                        scheduleNext();
                    } catch (error: unknown) {
                        if (version !== this.heartbeatVersion) return;
                        consecutiveFailures++;

                        if (consecutiveFailures >= this.MAX_HEARTBEAT_FAILURES) {
                            logger.error({ sessionId, consecutiveFailures }, '[Heartbeat] Max failures reached — terminating session');
                            pushE2EEvent('HEARTBEAT_FAILURE_THRESHOLD_REACHED', { sessionId, consecutiveFailures });

                            this.stopHeartbeat(); // Kill interval before transition
                            // #1258 (Codex P2 4265721146): the caught error is whatever the network threw — a `TypeError`
                            // or `TimeoutError` names no heartbeat — so it is tagged here. Same object, same message.
                            await this.transition('FAILED', withFailureCode(
                                error instanceof Error ? error : new Error('HEARTBEAT_FAILURE'), 'heartbeat_failure'));
                            return;
                        }

                        logger.warn({ sessionId, consecutiveFailures, error }, '[Heartbeat] Failure pulse recorded');
                        scheduleNext();
                    }
                })();
            }, delay);
        };
        scheduleNext(true);
        this.startTakeCheckpoints(sessionId, service, version);
    }

    /**
     * J5.c (Sam, Dec 7: "The lost original take gates J5.c"). A tab closed mid-recording leaves nothing: Stop never runs,
     * so the take's numbers are never computed. Every 5 s while RECORDING, and only while the person has saving on
     * (#1835), this writes the numbers the take has reached (never text, never a next action: PO, Dec 7 22:59Z) onto the
     * take's row. The reopened page saves the take from them, as INTERRUPTED, once the take's lease has lapsed.
     * Saving off: nothing is sent, and once the server says saving is off nothing more is sent for this take.
     * Best effort: a failed, refused or offline checkpoint never fails, slows or ends the take, one request is in flight
     * at most, and nothing about it is logged beyond the server's error code.
     */
    private startTakeCheckpoints(sessionId: string, service: TranscriptionService, version: number): void {
        let inFlight = false;
        let stopped = false;
        this.measuringTakeId = sessionId || null;
        setMeasuringTake(this.measuringTakeId);
        this.checkpointTimer = setInterval(() => {
            if (stopped || version !== this.heartbeatVersion || inFlight || !sessionId) return;
            if (!transcriptSaveAllowed()) return;
            if (service.getState() !== 'RECORDING') return;
            const startTime = service.getStartTime();
            if (!startTime) return;
            const store = useSessionStore.getState();
            const checkpoint = buildTakeCheckpoint({
                transcript: store.transcript.transcript,
                durationSeconds: service.getTakeSeconds?.(Date.now()) ?? (Date.now() - startTime) / 1000,
                userWords: this.userWords,
                pauseMetrics: store.pauseMetrics,
            });
            if (!checkpoint) return;
            inFlight = true;
            void checkpointSession(sessionId, checkpoint)
                .then((r) => {
                    if (r.error === 'saving_not_opted_in') stopped = true;
                    else if (!r.success) logger.debug({ code: r.error ?? 'unknown' }, '[J5.c] take checkpoint not kept');
                })
                .catch(() => undefined)
                .finally(() => { inFlight = false; });
        }, TAKE_CHECKPOINT_INTERVAL_MS);
    }

    /**
     * #1431 P1 — STOPPING THE HEARTBEAT INVALIDATES ITS IN-FLIGHT REQUEST TOO.
     *
     * This cleared the timer but left `heartbeatVersion` untouched, so a request already in flight
     * still matched at every `version !== this.heartbeatVersion` guard. When Stop armed finalization
     * while such a request was outstanding, its late failure could reach the threshold and perform an
     * UNSCOPED `transition('FAILED')` — which clears `isTranscriptFinalizing` in the reducer with no
     * owner check at all, re-enabling Record while the stop was still persisting, and the next start
     * then discarded the frozen transcript.
     *
     * That bypass is why "release belongs solely to `releaseFinalizingIfOwner()`" was not yet true.
     * Advancing the generation here makes it true: a continuation from the stopped heartbeat is stale
     * at its next guard and returns before it can transition anything.
     */
    private stopHeartbeat(): void {
        this.heartbeatVersion += 1;
        if (this.heartbeatInterval) {
            clearTimeout(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
        if (this.checkpointTimer) {
            clearInterval(this.checkpointTimer);
            this.checkpointTimer = null;
        }
        // J5.c: this page no longer records the take (a finalized draft names it from here on, by its own id).
        if (this.measuringTakeId && getMeasuringTake() === this.measuringTakeId) setMeasuringTake(null);
        this.measuringTakeId = null;
    }

    private startWatchdog(service: TranscriptionService): void {
        const version = ++this.watchdogVersion;
        const watchdogStartedAt = Date.now();
        this.stopWatchdog();
        this.watchdogInterval = setInterval(() => {
            if (version !== this.watchdogVersion) {
                clearInterval(this.watchdogInterval!);
                return;
            }
            const strategy = service.getStrategy();
            if (!strategy || !this.isEngineReady) return;
            if (this.state !== 'INITIATING' && this.state !== 'ENGINE_INITIALIZING' && this.state !== 'RECORDING') return;
            const now = Date.now();
            const lastHeartbeat = service.getLastHeartbeatTimestamp();
            const hasValidHeartbeat =
                Number.isFinite(lastHeartbeat) &&
                lastHeartbeat > 0 &&
                lastHeartbeat <= now + 1000;
            // Some private/browser engines can briefly report a zero/invalid inner
            // heartbeat while a ready cached model is being rebound to a fresh mic
            // start. Treat that as "no pulse yet" for one normal heartbeat window,
            // not as a dead worker. If it never produces a valid pulse, the same
            // threshold still trips from watchdog start.
            const effectiveLastHeartbeat = hasValidHeartbeat
                ? Math.min(lastHeartbeat, now)
                : watchdogStartedAt;
            const drift = now - effectiveLastHeartbeat;
            if (drift > this.HEARTBEAT_THRESHOLD_MS) {
                this.handleHeartbeatFailure(new Error(`STT_HEARTBEAT_FAILURE: ${drift}ms`));
            }
        }, this.WATCHDOG_PERIOD_MS);
    }

    private stopWatchdog(): void {
        if (this.watchdogInterval) {
            clearInterval(this.watchdogInterval);
            this.watchdogInterval = null;
        }
    }

    /**
     * #1431 — STOP ONLY THE WATCHDOG THIS TAKE STARTED.
     *
     * `stopWatchdog()` is controller-wide: it clears the single `watchdogInterval` whoever owns it. A
     * superseded stop calling it would silently disarm the SUCCESSOR's heartbeat monitoring, so a take
     * that later stalled would never be noticed — a failure mode with no symptom until a user is sitting
     * in front of a dead recording.
     *
     * `startWatchdog` already mints a version per take. Comparing it is the difference between "stop my
     * watchdog" and "stop the watchdog", and only the first is ever a superseded take's business.
     */
    private stopWatchdogIfCurrent(version: number): void {
        if (this.watchdogVersion !== version) return;
        this.stopWatchdog();
    }

    // --- Idle Reclamation ---

    private startIdleTimer(): void {
        this.stopIdleTimer();
        this.idleTimeout = setTimeout(() => {
            if (this.state === 'IDLE' || this.state === 'READY') {
                // #1258: while the session page is FOREGROUND, a READY Private engine must NEVER be reclaimed
                // out from under a user who is waiting to record. Reclaiming it forces a full model
                // re-download/re-init; on a cold device that reload cannot finish before the next idle tick, so
                // the recorder returns to "loading" and `mic-start` never stabilizes to enabled (the deployed
                // active-trial canary's exact failure). Preserve based on the ACTUAL running engine — service
                // mode + engine-ready — NOT the nullable store `sttMode` (post-#1184 the store mode is
                // frequently `null` while the running engine is a ready Private engine; the old
                // `sttMode === 'private'` check failed open and reclaimed it).
                // BUT still reclaim after genuine long BACKGROUND inactivity: when the page is hidden, the model
                // is not in front of a waiting user, so freeing its memory is correct. Re-arm on preserve so a
                // later background transition is still reclaimed.
                const serviceMode = this.service?.getMode();
                const pageForeground = typeof document === 'undefined' || document.visibilityState !== 'hidden';
                const shouldPreserveReadyPrivateEngine =
                    this.state === 'READY' &&
                    this.isEngineReady &&
                    serviceMode === 'private' &&
                    pageForeground;

                // AN UNSAVED TAKE OUTRANKS RECLAIMED MEMORY (#1033 Retry Save × #1258 reclamation).
                //
                // `reset('idle_reclamation')` runs `applyHardResetState`, whose clearing is scoped by its own
                // comment to "navigation/logout/account change/manual": it nulls both retry handles and resets
                // the transcript lifecycle. On a TIMER that discards the only handle Retry Save has, for a page
                // the user merely left in the background — and nothing re-arms it in place, because
                // `useUnresolvedRecovery` rehydrates once per MOUNT and the durable draft it would rehydrate
                // from is content-free by design. The take's text would simply be gone, silently, five minutes
                // after a tab switch.
                //
                // So a pending recovery DEFERS reclamation rather than disabling it: the timer re-arms, and the
                // engine is freed as soon as the retry resolves (or the page navigates, which still takes the
                // hard path deliberately).
                // The predicate is `isEngineSelectionLocked()`, not `hasPendingAttribution()`. The hard reset
                // ALSO calls `markRecordingResolved()`, clearing `recordingStartedUnresolved` and
                // `pendingInitialSaveContext` — the post-start failure window that finalization, STT, stop and
                // heartbeat failures land in. Those never reach a save, so they set NO retry handle:
                // `hasPendingAttribution()` is false for exactly the cases whose recovery window this reset
                // closes, and they land in `IDLE`/`READY`, which the preserve rule below does not cover in the
                // foreground either. `isEngineSelectionLocked()` is the codebase's existing answer to "is a
                // recording in flight or unresolved?" and already covers all five states the reset destroys.
                if (this.isEngineSelectionLocked()) {
                    logger.info({
                        state: this.state,
                        pendingResolution: this.pendingResolutionKind(),
                        recordingUnresolved: this.recordingStartedUnresolved,
                    }, '[SpeechRuntimeController] Deferring idle reclamation: a recording is in flight or unresolved');
                    this.startIdleTimer();
                    return;
                }

                if (shouldPreserveReadyPrivateEngine) {
                    logger.info({
                        state: this.state,
                        serviceMode,
                    }, '[SpeechRuntimeController] Skipping idle reclamation for ready foreground Private engine');
                    this.startIdleTimer(); // re-arm: reclaim later if the page is backgrounded
                    return;
                }
                // Reclaim the engine, then advance the reload token ONLY AFTER the (synchronous) reset completes.
                // A reset that throws must NOT mint a reload token — otherwise a foreground return would reload
                // against a reclamation that never completed. The token is the authorization for exactly one
                // foreground-return reload tied to THIS reclamation.
                try {
                    this.reset('idle_reclamation');
                    this.idleReclamationGeneration += 1;
                } catch (err) {
                    logger.warn({ err }, '[SpeechRuntimeController] idle reclamation reset failed; reload token not advanced');
                }
            }
        }, this.IDLE_RECLAMATION_MS);
    }

    private stopIdleTimer(): void {
        if (this.idleTimeout) {
            clearTimeout(this.idleTimeout);
            this.idleTimeout = null;
        }
    }

    private handleHeartbeatFailure(error: Error): void {
        void this.enqueue(async (token) => {
            this.stopWatchdog();
            this.stopHeartbeat();
            if (this.sessionId && !this.holdsRecoverableSave(this.sessionId)) {
                completeSession(this.sessionId, { status: 'failed', reason: error.message }).catch((completeError) => {
                    logger.warn({
                        completeError,
                        sessionId: this.sessionId,
                        heartbeatError: error,
                        state: this.state,
                    }, '[SpeechRuntimeController] Failed to mark session failed after heartbeat failure');
                });
            }
            await this.transition('FAILED', error, token);
            const failedService = this.service;
            if (failedService) {
                this.lifecycleVersion++;
                failedService.handleHeartbeatFailure(error);
                await failedService.destroy();
                this.detachService(failedService);
            }
        });
    }

}

export const speechRuntimeController = SpeechRuntimeController.getInstance();
