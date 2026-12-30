import type { SpokenPauses } from '@/services/objective/meaning/spokenPauses';
import type { FocusCut } from '@/services/transcription/utils/focusDetectionPass';
import { create } from 'zustand';
import { FillerCounts } from '@/utils/fillerWordUtils';
import type { FinalizedFillerReconciliation } from '@/utils/finalizedSessionAnalysis';
import logger from '@/lib/logger';
import type { TranscriptionMode } from '@/services/transcription/TranscriptionPolicy';
import type { CoverageStatus } from '@/services/rehearsal/outcomeScorecard';
import { SttStatus, HistorySegment } from '@/types/transcription';
import type { FinalizeEngineKey } from '@/services/transcription/finalizeRateStore';
import type { PauseMetrics } from '@/services/audio/pauseDetector';
import { ENV } from '@/config/TestFlags';
import type { PracticeFocus } from '@/constants/practiceFocus';
import { isPracticeFocus } from '@/constants/practiceFocus';
import { syncForensicAnchors } from '@/lib/forensicAnchors';

/**
 * One Focus Points rail row: the point's brief id, the label to display, and its resolved coverage
 * status. Structurally matches the CoverageRail component's `CoverageRailPoint` prop (kept independent
 * so the store never imports a component), so a stored array can be passed straight to the rail.
 */
export interface ObjectiveCoverageRow {
    id: string;
    label: string;
    status: CoverageStatus;
}

/**
 * Default-off meaning matcher (`VITE_FOCUS_MEANING_MATCHER_ENABLED`): which engine produced the published
 * Focus Points verdict, and whether it is keyword-based only because the meaning matcher could not be used.
 * null = not reported (flag off, or nothing published) — the rail then reads as today's keyword detector.
 */
export interface ObjectiveCoverageDetection {
    engine: 'keyword' | 'nli';
    fallback: boolean;
}

interface TranscriptState {
    transcript: string;
    partial: string;
}

// SttStatus imported from '@/types/transcription'

import { RuntimeState } from '@/services/SpeechRuntimeController';
import { emitTranscriptAuthority } from '@/services/telemetry/transcriptAuthority';
import { noteTranscriptUpdate, emitTranscriptStability } from '@/services/telemetry/transcriptStability';
import { markCompletionStage } from '@/services/telemetry/completionStages';

export type NativeFormattingUiStatus = 'idle' | 'pending' | 'complete' | 'failed';

export interface NativeFormattingUiState {
    status: NativeFormattingUiStatus;
    /** Epoch ms when post-stop formatting began; null when idle/terminal. Drives the
     *  threshold-only "tidying up punctuation…" notice (shown only if pending > ~1.5s). */
    startedAt: number | null;
}

/**
 * Published by the controller AFTER a session is persisted (Track 1 finalized reconciliation).
 * Drives the consolidated status bar's mode-aware copy, the Analytics cue (session-scoped via
 * `sessionId`), and the one-shot completion toast. Persisted total == canonical live (#944).
 */
export interface FinalizedAnalysisState {
    sessionId: string;
    /** Engine that finalized this session ('native' | 'private' | 'cloud' | ...). */
    mode: string;
    reconciliation: FinalizedFillerReconciliation;
    /** Persisted / user-facing filler total (== canonical live). */
    persistedTotal: number;
}

/**
 * PO 2026-12-23 (A5/A6): the saved take's FINAL numbers — the same snapshot the save sent — so the review, the
 * saved row and `session_saved` agree. Published by the stop that owns the take AT THE SAVE ACKNOWLEDGMENT (with the
 * completed session id), never at the optional reconciliation, which can fail or be late after a successful save.
 * Null = unavailable: readers fail closed (no live fallback) and must match `sessionId` and `ownerId` to their take.
 */
export interface SavedTakeSnapshot {
    sessionId: string;
    ownerId: string;
    metrics: FinalTakeMetrics;
}

export interface FinalTakeMetrics {
    /** Rounded saved duration (the denominator of every per-minute rate). */
    durationSeconds: number;
    wordCount: number;
    wpm: number | null;
    /** Observed true-filler total, or null when fillers were not measured. */
    fillerCount: number | null;
    /** The per-word map exactly as sent with this save, or null when it could not be read. The total alone never names the words. */
    fillerCounts: Readonly<Record<string, number>> | null;
    /**
     * The person's own tracked words heard in this take. In memory for this review only: they are never saved, sent, or
     * counted as fillers, so a reopened take has none.
     */
    ownWordCounts?: Readonly<Record<string, number>>;
    fillerEvidenceKind: 'observed' | 'zero_detected' | 'unobservable' | 'no_speech' | 'unavailable';
    clarityScore: number | null;
    /** The pause numbers exactly as sent; read them only when `pauseEvidence` is `measured`. */
    pauseMetrics: Record<string, number>;
    /** `measured` includes a true zero: this take's detector heard usable audio. An unwitnessed all-zero is `unavailable`. */
    pauseEvidence: 'measured' | 'unavailable';
}

export interface SessionState {
    runtimeState: RuntimeState;
    /** #1033 Part-2b: TRUE while the STT engine selection is locked (Start intent, recording lifecycle,
     *  a pending save/attribution resolution, or a started-but-unresolved recording). Published by the
     *  controller so the selector UI can never disagree with the runtime about whether it may change. */
    engineSelectionLocked: boolean;
    /** #1033 Part-2b: which recovery the user can act on, or null. Drives Retry Save / Discard UI. */
    pendingResolutionKind: 'initial_save' | 'full_save' | 'attribution' | 'discard' | null;
    /** Return during save (Sam, Dec 21): TRUE while a take the person left is still saving past the retirement's bound.
     *  Start waits for that answer (then Retry Save on failure, or free). Published with the lock, by the controller. */
    leftTakeSaving: boolean;
    isLockHeldByOther: boolean;
    isListening: boolean;
    /**
     * #1258 C10 — when the person pressed Start (or `Practice again?`) for the start now in progress; null when no
     * start is pending. Set at the accepted press, cleared on refusal/failure or once capture is live on real
     * microphone frames. The honest-wait UI (`Starting…`, `Getting your mic ready…`, the 10 s notice) reads it.
     */
    startupWaitStartedAt: number | null;
    /**
     * #1258 C10 — ONE definition of "recording begins": capture is live on real microphone frames (silence counts).
     * Private sets it from the engine's real-frame readiness (`PrivateWhisper` stable frames → `recording`), never
     * from the FSM entering RECORDING; other modes capture from the RECORDING transition itself. Every live
     * indicator (`Speak now`, the timer, `● RECORDING`, the waveform, `Recording active`) reads this.
     */
    captureLive: boolean;
    isInitiating: boolean;
    isReady: boolean;
    transcript: TranscriptState;
    /** J3.b: this take's live text may miss words (Private live decoding dropped audio). Latched for the take; the
     *  next take, a session reset and a new objective set clear it. The final transcript is unaffected. Absent means
     *  false. Written by the controller through setState, the same way as sessionSaved. */
    liveTextIncomplete?: boolean;
    /** Seconds of audio this take's live text was heard in (live pace's divisor). Null until the engine reports it; cleared with the take. */
    liveHeardSeconds?: number | null;
    /** J3.b overlap marker pass: this take's re-decoded live pieces, read ONLY by the Focus rail's live matcher. Never
     *  transcript text: not shown, saved, quoted, scored or sent to coaching. Cleared with the take, like liveTextIncomplete. */
    focusDetectionTexts?: string[];
    /** The latest live cut made mid-speech, read ONLY by the live meaning check, on the same terms. */
    focusCut?: FocusCut | null;
    fillerData: FillerCounts;
    elapsedTime: number;
    startTime: number | null;
    sttStatus: SttStatus;
    sttMode: TranscriptionMode | null;
    modelLoadingProgress: number | null;
    activeEngine: TranscriptionMode | 'none' | null;
    // #34 resolved finalize-rate key for the active engine (private_v2/private_v4/native/cloud),
    // used to drive an engine-aware, self-correcting finalize-time estimate.
    activeEngineVersion: FinalizeEngineKey | null;
    history: Array<HistorySegment>;
    /** `pauses`: where the speaker paused in a finished Focus Points transcript, for the meaning check after Stop. */
    chunks: Array<{ transcript: string; timestamp: number; isFinal: boolean; pauses?: SpokenPauses }>;
    frozenTranscriptAtStop: string | null;
    isTranscriptFinalizing: boolean;
    /** The exact take the last accepted Stop is finishing. True only while finalizing or STOPPING; read it with those. */
    finishingTake: { sessionId: string; ownerId: string } | null;
    /**
     * #1089: set once when the engine's hard capture backstop is reached. Non-null means the engine has
     * stopped accepting audio, so the app MUST perform a controlled stop and finalize what was captured.
     * Carries only durations — no transcript, no audio, no identity.
     */
    captureLimitReached: { bufferedSeconds: number; limitSeconds: number } | null;
    /** This take's microphone disconnected, so no more speech can arrive: the app stops and saves what was said. */
    microphoneLost: boolean;
    /** Why the app stopped the last saved take by itself; the saved screen shows it. Its own field, because the runtime resets `sttStatus` after a stop. */
    automaticStopReason: string | null;
    /**
     * #1089: the SPOKEN length of the most recently completed recording (start -> stop), published by
     * the controller at stop entry from the same value that is persisted to the DB.
     *
     * This exists because `elapsedTime` has two conflicting jobs: it is the LIVE timer for the NEXT
     * recording (which must read 00:00 on the Ready surface) and it was also the denominator every
     * post-save surface used for the take that just finished. Zeroing it for the first job silently
     * broke the second — WPM, pace and the coaching score all divide by it. They now read this
     * snapshot instead, so Ready can honestly show 00:00 while the review of the completed session
     * keeps the correct duration. Cleared when a new recording starts.
     */
    completedSessionDurationSeconds: number | null;
    /**
     * #1422 — THE SAVED SESSION'S ID, INDEPENDENT OF OPTIONAL ANALYSIS.
     *
     * The review reader derived its id from `finalizedAnalysis`, which is published only when the
     * finalized reconciliation ALSO succeeded. That reconciliation is explicitly optional — its failure
     * is caught and logged as non-fatal — so a session could persist perfectly, reach the after-state,
     * and still leave the reader with no id: the query stayed disabled, and the settling expression
     * stayed true forever, so the saved transcript was replaced indefinitely by "Loading your
     * transcript…" for a session that had finished saving.
     *
     * Persistence and analysis are different facts. This one is set when the row is written, so an
     * optional extra failing can no longer take the user's transcript away.
     */
    completedSessionId: string | null;
    /**
     * #1258 RWT round 2 C — the session a Retry Save has just RECOVERED, published only by the controller's
     * owner-fenced full-save settlement. It is the page's one licence to enter the saved-take review after a
     * failed Stop: a successful Stop enters it directly, but a recovered save arrives later, outside the Stop
     * handler. A no-op or superseded retry never sets it. Retired with the take's other after-state identity.
     */
    recoveredSaveSessionId: string | null;
    /**
     * #1046 slice 3b-ii: the Focus Points brief the CURRENT recording is being made against, or null for
     * a freeform (Open Mic) recording. Set at objective-session entry (slice 5); read at the stop seam
     * to finalize per-point coverage; CONSUMED (set null) immediately after finalize fires, so a stale
     * brief can never leak an Open Mic recording into Focus Points scoring (the isolation invariant).
     */
    activeObjectiveBrief: { projectId: string; briefId: string; points?: string[]; topic?: string; paceGuideSecPerPoint?: number | null } | null;
    /**
     * #1264 — the optional Open Mic "Practice Focus" intention (or null). Unlike the objective brief, this
     * is NOT cleared on recording start: it persists so a "Practice this next" repeat keeps the same
     * intention. It is display-only — never a score, never part of the persisted session analysis, and it
     * never changes transcript truth or engine policy.
     */
    practiceFocus: PracticeFocus | null;
    /**
     * #1046 G6/G7 — a SNAPSHOT of the brief captured at save, when `activeObjectiveBrief` is cleared to
     * preserve the isolation invariant. The after-state (review screen) reads this so its Focus Points
     * coverage card, delivery strip, and highlights survive the save. Cleared when the next recording
     * starts, so it can never make a fresh Open Mic session render as Focus Points.
     */
    completedObjectiveBrief: { projectId: string; briefId: string; points?: string[]; topic?: string; paceGuideSecPerPoint?: number | null } | null;
    /**
     * PO 2026-11-30 — a product choice (Open Mic or Focus Points) made while a take is in flight. It never
     * relabels the running take; `practiceProductSelection` applies it when the controller releases its lock.
     */
    /**
     * PO 2026-11-30 — the product the most recent take was RECORDED as, published by the controller at the same
     * RECORDING boundary where it locks the take's mode. The displayed review reads this, never the next take's
     * active brief, so a Focus choice queued during an Open Mic take cannot relabel that take's review.
     * Null until a take starts in this page lifetime (e.g. a restored read-only review).
     */
    reviewedTakeProduct: 'open_mic' | 'focus_points' | null;
    pendingProductSelection: { product: 'open_mic' } | { product: 'focus_points'; brief: { projectId: string; briefId: string; points?: string[]; topic?: string; paceGuideSecPerPoint?: number | null } } | null;
    /**
     * #1354 — the previous session's Progress evidence is not yet terminal, so a new recording must not
     * start. Content-free by construction: a session id and a discriminant, never transcript or error
     * text. `queued` is actionable (a durable retry exists); `unresolved` is fail-closed.
     *
     * This exists in the STORE as well as the controller because disabling the button alone is not a
     * gate — the controller's Start entry enforces it independently, and this drives the visible state.
     */
    progressGate: { sessionId: string; ownerId: string | null; state: 'resolving' | 'queued' | 'unresolved' } | null;
    /**
     * #1354 CASE 4 — WHICH OWNER the gate has been determined for. `null` = not determined yet;
     * `''` = determined for an anonymous (signed-out) visitor; otherwise the user id.
     *
     * `progressGate: null` is ambiguous on its own: it means both "nothing is owed" and "we have not
     * looked yet". On reload we have not looked until the durable queue has been read, and rendering an
     * enabled Start during that window is exactly the flash this prevents.
     *
     * It stores the OWNER rather than a boolean so an ACCOUNT TRANSITION invalidates the answer
     * immediately: debt is owner-scoped, and a `true` inherited from the previous account would render
     * an enabled Start for the new one before their queue had ever been read.
     */
    progressGateResolvedFor: string | null;
    /**
     * #1046 slice 5a: per-point Focus Points coverage for the settled Session page, or null when the
     * completed recording was not a Focus Points session. Mirrors {@link finalizedAnalysis}'s lifecycle
     * exactly — null until an objective session finalizes, SET at the stop seam after coverage is
     * computed, and CLEARED at the start of every new recording so a prior brief's rail can never
     * linger onto a later Open Mic session (the isolation invariant, at the UI layer).
     */
    objectiveCoverageResult: ObjectiveCoverageRow[] | null;
    /**
     * #1258 — the finished take's Focus Points check ENDED without results (finalization failed). Distinguishes
     * "still checking" from "will not arrive", so coaching that needs those results is reported truthfully instead of
     * waiting forever. Any published or reset result clears it.
     */
    objectiveCoverageFailed: boolean;
    /** Which engine produced `objectiveCoverageResult`; null unless the default-off meaning matcher reported one. */
    objectiveCoverageDetection: ObjectiveCoverageDetection | null;
    pauseMetrics: PauseMetrics;
    /** A6: a counter naming the current take's pause measurement; each new recording begins the next one. */
    pauseTake: number;
    /** A6: the take whose detector heard usable audio for `pauseMetrics`; null = these numbers are the default. */
    pauseMeasuredTake: number | null;
    sessionSaved: boolean;
    nativeFormatting: NativeFormattingUiState;
    /** Post-persistence finalized reconciliation for the settled Session page; null until a save. */
    finalizedAnalysis: FinalizedAnalysisState | null;
    /** The saved take's final numbers, from the save acknowledgment (see SavedTakeSnapshot). */
    savedTakeSnapshot: SavedTakeSnapshot | null;
    /** #1306 Option A: the FINAL metric snapshot captured at the terminal transition, BEFORE the transcript is
     *  purged, so the metrics-only review shows the true word count + filler breakdown WITHOUT recounting or
     *  retaining the transcript. `finalizedFillerData` is deliberately SEPARATE from the live `fillerData` (which
     *  the live useFillerWords sync overwrites to `{}` once the chunks are purged). */
    finalizedWordCount: number | null;
    finalizedFillerData: FillerCounts | null;
    finalizedFillerCount: number | null;
    /** The finished take's final decode ran out of time, so its text may be missing words. Only the review shown right after that
     *  recording says so: this is page memory, not saved with the session, so a session reopened later carries no such note. */
    finalizedTranscriptIncomplete: boolean;
    isBooting: boolean;
}

interface SessionActions {
    setRuntimeState: (state: RuntimeState) => void;
    setStartupWaitStartedAt: (startedAt: number | null) => void;
    setCaptureLive: (captureLive: boolean) => void;
    setEngineSelectionLock: (locked: boolean, pendingResolutionKind: 'initial_save' | 'full_save' | 'attribution' | 'discard' | null, leftTakeSaving?: boolean) => void;
    startSession: () => void;
    stopSession: () => void;
    setReady: (ready: boolean) => void;
    updateTranscript: (transcript: string, partial?: string) => void;
    updateFillerData: (data: FillerCounts) => void;
    updateElapsedTime: (time: number) => void;
    setSTTStatus: (status: SttStatus) => void;
    setSTTMode: (mode: TranscriptionMode | null) => void;
    setActiveEngine: (engine: TranscriptionMode | 'none' | null) => void;
    setActiveEngineVersion: (key: FinalizeEngineKey | null) => void;
    setModelLoadingProgress: (progress: number | null) => void;
    setStartTime: (time: number | null) => void;
    tick: () => void;
    setElapsedTime: (seconds: number) => void;
    addHistorySegment: (segment: HistorySegment) => void;
    setHistory: (history: Array<HistorySegment>) => void;
    resetSession: () => void;
    /**
     * #1407 — clear the finished take and its review so a NEW Focus Points set starts clean, WITHOUT
     * touching app-global authoritative state.
     *
     * `resetSession()` is whole-store and takes `progressGate` / `progressGateResolvedFor` with it. The
     * rendered safety gate then blocks Start, and the reconciliation effect that would resolve it does
     * not rerun because the authenticated user has not changed — leaving the user unable to start the
     * set they just created until a reload. Take state is the only thing a new set should discard.
     */
    resetForNewObjectiveSet: () => void;
    addChunk: (chunk: { transcript: string; timestamp: number; isFinal: boolean }) => void;
    appendChunk: (chunk: { transcript: string; timestamp: number; isFinal: boolean; isCorrection?: boolean }) => void;
    setChunks: (chunks: Array<{ transcript: string; timestamp: number; isFinal: boolean; isCorrection?: boolean; pauses?: SpokenPauses }>) => void;
    freezeTranscriptAtStop: (transcript: string | null) => void;
    setTranscriptFinalizing: (finalizing: boolean) => void;
    setCaptureLimitReached: (info: { bufferedSeconds: number; limitSeconds: number } | null) => void;
    setMicrophoneLost: (microphoneLost: boolean) => void;
    setAutomaticStopReason: (reason: string | null) => void;
    setCompletedSessionDuration: (seconds: number | null) => void;
    setActiveObjectiveBrief: (brief: { projectId: string; briefId: string; points?: string[]; topic?: string; paceGuideSecPerPoint?: number | null } | null) => void;
    setPracticeFocus: (focus: PracticeFocus | null) => void;
    setCompletedObjectiveBrief: (brief: { projectId: string; briefId: string; points?: string[]; topic?: string; paceGuideSecPerPoint?: number | null } | null) => void;
    setReviewedTakeProduct: (product: 'open_mic' | 'focus_points' | null) => void;
    setPendingProductSelection: (selection: { product: 'open_mic' } | { product: 'focus_points'; brief: { projectId: string; briefId: string; points?: string[]; topic?: string; paceGuideSecPerPoint?: number | null } } | null) => void;
    setProgressGate: (gate: { sessionId: string; ownerId: string | null; state: 'resolving' | 'queued' | 'unresolved' } | null) => void;
    setProgressGateResolvedFor: (ownerId: string | null) => void;
    setObjectiveCoverageResult: (rows: ObjectiveCoverageRow[] | null, detection?: ObjectiveCoverageDetection | null) => void;
    setObjectiveCoverageFailed: () => void;
    setPauseMetrics: (metrics: PauseMetrics, measuredTake?: number | null) => void;
    /** A new recording starts with no pause measurement, and a late value from an earlier take is refused. */
    beginPauseTake: () => void;
    setLockHeldByOther: (held: boolean) => void;
    setSessionSaved: (saved: boolean) => void;
    setNativeFormatting: (formatting: NativeFormattingUiState) => void;
    setFinalizedAnalysis: (analysis: FinalizedAnalysisState | null) => void;
    setSavedTakeSnapshot: (snapshot: SavedTakeSnapshot | null) => void;
    setCompletedSessionId: (sessionId: string | null) => void;
    setRecoveredSaveSessionId: (sessionId: string | null) => void;
    setFinalizedWordCount: (wordCount: number | null) => void;
    setFinalizedFillerData: (data: FillerCounts | null) => void;
    setFinalizedFillerCount: (count: number | null) => void;
    setFinalizedTranscriptIncomplete: (incomplete: boolean) => void;
    setIsBooting: (isBooting: boolean) => void;
}

export type SessionStore = SessionState & SessionActions;

// #1264 — Practice Focus persists in sessionStorage so a "Practice this next" repeat (even one that
// re-navigates or reloads within the tab) keeps the chosen intention. Session-scoped: it clears when the
// tab closes, which is the right lifetime for a per-practice-session intention. Fails open (best-effort).
const PRACTICE_FOCUS_KEY = 'speaksharp_practice_focus_v1';
const readPracticeFocus = (): PracticeFocus | null => {
  try {
    const v = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(PRACTICE_FOCUS_KEY) : null;
    return isPracticeFocus(v) ? v : null;
  } catch { return null; }
};
const writePracticeFocus = (v: PracticeFocus | null): void => {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (v) sessionStorage.setItem(PRACTICE_FOCUS_KEY, v);
    else sessionStorage.removeItem(PRACTICE_FOCUS_KEY);
  } catch { /* best-effort */ }
};

const initialState: SessionState = {
    runtimeState: 'IDLE',
    engineSelectionLocked: false,
    pendingResolutionKind: null,
    leftTakeSaving: false,
    isLockHeldByOther: false,
    isListening: false,
    startupWaitStartedAt: null,
    captureLive: false,
    isInitiating: false,
    isReady: false,
    transcript: {
        transcript: '',
        partial: '',
    },
    liveTextIncomplete: false,
    liveHeardSeconds: null,
    focusDetectionTexts: [],
    focusCut: null,
    fillerData: {},
    elapsedTime: 0,
    startTime: null,
    sttStatus: { type: 'idle', message: 'Ready to record' },
    sttMode: null,
    modelLoadingProgress: null,
    activeEngine: null,
    activeEngineVersion: null,
    history: [],
    chunks: [],
    frozenTranscriptAtStop: null,
    isTranscriptFinalizing: false,
    finishingTake: null,
    captureLimitReached: null,
    microphoneLost: false,
    automaticStopReason: null,
    completedSessionDurationSeconds: null,
    completedSessionId: null,
    recoveredSaveSessionId: null,
    activeObjectiveBrief: null,
    practiceFocus: readPracticeFocus(),
    completedObjectiveBrief: null,
    pendingProductSelection: null,
    reviewedTakeProduct: null,
    progressGate: null,
    progressGateResolvedFor: null,
    objectiveCoverageResult: null,
    objectiveCoverageFailed: false,
    objectiveCoverageDetection: null,
    pauseMetrics: {
        totalPauses: 0,
        averagePauseDuration: 0,
        longestPause: 0,
        pausesPerMinute: 0,
        silencePercentage: 0,
        transitionPauses: 0,
        extendedPauses: 0,
    },
    pauseTake: 0,
    pauseMeasuredTake: null,
    sessionSaved: false,
    nativeFormatting: { status: 'idle', startedAt: null },
    finalizedAnalysis: null,
    savedTakeSnapshot: null,
    finalizedWordCount: null,
    finalizedFillerData: null,
    finalizedFillerCount: null,
    finalizedTranscriptIncomplete: false,
    isBooting: false,
};

/** Always a percent. A value of 1 used to be read as a finished fraction, so a download at 1% showed 100%. */
const normalizeModelLoadingProgress = (progress: number | null): number | null => {
    if (progress === null || !Number.isFinite(progress)) return null;
    return Math.max(0, Math.min(100, Math.round(progress)));
};

const sentenceCaseStart = (text: string): string => {
    const firstLetterIndex = text.search(/[A-Za-z]/);
    if (firstLetterIndex === -1) return text;
    return `${text.slice(0, firstLetterIndex)}${text.charAt(firstLetterIndex).toUpperCase()}${text.slice(firstLetterIndex + 1)}`;
};

export const useSessionStore = create<SessionStore>((set, get) => {
    const instanceId = Math.random().toString(36).substring(7);
    if (typeof window !== 'undefined') {
        (window as unknown as { __LAST_STORE_ID__: string }).__LAST_STORE_ID__ = instanceId;
        // Diagnostic identity marker. Runs at STORE CREATION (module init), so it must
        // not assume a fully-shaped logger — tests that mock `logger` without `.debug`
        // would otherwise crash on import. Keep it dev-only behind the env gate (the
        // original guard) so it never executes in test/prod; the instance id is also
        // always available on window.__LAST_STORE_ID__.
        if (import.meta.env.DEV) {
            logger.debug(`[STORE-IDENTITY] SessionStore Instance Created: [${instanceId}]`);
        }
    }

    return {
    ...initialState,

    setEngineSelectionLock: (engineSelectionLocked, pendingResolutionKind, leftTakeSaving = false) => {
        set((state) => (
            state.engineSelectionLocked === engineSelectionLocked && state.pendingResolutionKind === pendingResolutionKind
                && state.leftTakeSaving === leftTakeSaving
                ? state
                : { ...state, engineSelectionLocked, pendingResolutionKind, leftTakeSaving }
        ));
    },
    setStartupWaitStartedAt: (startupWaitStartedAt) => set({ startupWaitStartedAt }),
    // #1258 C10 (Codex r4290831299): the session clock starts at the ONE live moment, not at FSM RECORDING. When a listening
    // take's capture goes live (false → true), the clock is re-based, so the timer, pace and the ten-minute cap never
    // include the time the page said recording had not begun. `isListening` (Stop, persistence, ownership) is untouched.
    setCaptureLive: (captureLive) => set((state) => (captureLive && !state.captureLive && state.isListening
        ? { captureLive, startTime: Date.now(), elapsedTime: 0 }
        : { captureLive })),
    setRuntimeState: (runtimeState) => {
        logger.debug({ runtimeState }, '[useSessionStore] setRuntimeState');
        set((state) => {
            const next = {
                runtimeState,
                isListening: runtimeState === 'RECORDING',
                isInitiating: runtimeState === 'INITIATING',
                isReady: runtimeState === 'READY',
            };
            if (
                state.runtimeState === next.runtimeState &&
                state.isListening === next.isListening &&
                state.isInitiating === next.isInitiating &&
                state.isReady === next.isReady
            ) {
                return state;
            }
            return next;
        });
    },

    startSession: () => {
        // Master Invariant: startSession is a side-effect of FSM transition
        set((state) => ({
            isListening: true,
            startTime: state.startTime || Date.now(),
        }));
    },

    stopSession: () => {
        // Master Invariant: stopSession is a side-effect of FSM transition
        set({
            isListening: false,
            startTime: null,
            activeEngine: null,
            activeEngineVersion: null,
            modelLoadingProgress: null,
            sttStatus: { type: 'idle', message: 'Ready to record' },
        });
    },

    setReady: (ready) =>
        set({
            isReady: ready,
        }),

    updateTranscript: (transcriptText, partial = '') => {
        const committed = sentenceCaseStart(transcriptText);
        const provisional = sentenceCaseStart(partial);
        // #1259 F04 — counted here, on every update, and reported ONCE at finalization. This is the
        // single place both halves of the transcript change, and an event per update would be the
        // per-frame stream the contract forbids.
        noteTranscriptUpdate(committed, provisional);
        set({ transcript: { transcript: committed, partial: provisional } });
    },

    updateFillerData: (data) =>
        set({
            fillerData: data,
        }),

    updateElapsedTime: (time) =>
        set({
            elapsedTime: time,
        }),

    setSTTStatus: (status) => {
        logger.debug({ type: status.type, message: status.message, timestamp: Date.now() }, '[STORE UPDATE]');
        set((state) => {
            // #1089 STALE TIMER (Ready/Idle invariant): "Ready to record" / "idle" with a non-zero elapsed
            // timer is a contradiction — Ready asserts that no recording is in progress. The visible timer
            // was only ever reset inside setSTTMode, which skips the reset once sessionSaved is true, so a
            // prior take's elapsed value could survive into the Ready surface (the observed 00:09 while
            // Ready). We MUST enforce this on EVERY route into Ready/Idle. Compute it FIRST, before the
            // duplicate-status no-op below — otherwise republishing the SAME Ready status (a common
            // re-render/re-subscribe path) returns early and preserves the stale timer. Guarded on
            // runtimeState so a live recording is never zeroed from under itself. This zeroes ONLY the LIVE
            // timer (elapsedTime/startTime); completedSessionDurationSeconds, transcript, saved-session
            // identity and recovery state are deliberately untouched — the just-finished session's review
            // still needs its real duration.
            const violatesReadyTimerInvariant =
                (status.type === 'ready' || status.type === 'idle') &&
                state.runtimeState !== 'RECORDING' &&
                (state.elapsedTime !== 0 || state.startTime !== null);

            const isDuplicateStatus =
                state.sttStatus.type === status.type &&
                state.sttStatus.message === status.message &&
                state.sttStatus.progress === status.progress &&
                state.sttStatus.isFrozen === status.isFrozen;

            if (isDuplicateStatus) {
                // A genuine no-op UNLESS the stale-timer invariant is violated; if so, normalize only the
                // LIVE timer while leaving the (unchanged) status and all completed/saved/recovery state.
                return violatesReadyTimerInvariant ? { elapsedTime: 0, startTime: null } : state;
            }
            // Guard active recordings, but allow recovery once runtime has left RECORDING.
            if (
                state.runtimeState === 'RECORDING' &&
                state.sttStatus.type === 'recording' &&
                (status.type === 'idle' || status.type === 'ready')
            ) {
                logger.warn({ status, currentState: state.sttStatus.type }, '[Store] ⚠️ Attempted to overwrite recording state');
                return state;
            }
            if (violatesReadyTimerInvariant) {
                return { sttStatus: status, elapsedTime: 0, startTime: null };
            }
            return { sttStatus: status };
        });
    },

    setSTTMode: (mode) => {
        set((state) => {
            if (state.sttMode === mode) {
                syncForensicAnchors(state.runtimeState, mode);
                return state;
            }
            const resetVisibleSession =
                state.runtimeState !== 'RECORDING' &&
                !state.isTranscriptFinalizing &&
                !state.frozenTranscriptAtStop &&
                // Preserve a just-saved transcript across any post-save internal mode normalization.
                // The next recording resets visible state via resetAnalysisStateForNewRecording.
                !state.sessionSaved;
            const next = {
                ...state,
                sttMode: mode,
                ...(resetVisibleSession ? {
                    transcript: { transcript: '', partial: '' },
                    liveTextIncomplete: false,
                    liveHeardSeconds: null,
                    focusDetectionTexts: [],
                    focusCut: null,
                    chunks: [],
                    fillerData: {},
                    elapsedTime: 0,
                    startTime: null,
                    activeEngine: null,
                    activeEngineVersion: null,
                    sessionSaved: false,
                    pauseMetrics: initialState.pauseMetrics,
                    pauseMeasuredTake: null,
                    sttStatus: { type: 'ready', message: 'Ready to record' } as SttStatus,
                } : {}),
            };
            // Immediate intent signal using next-state snapshot (Invariant I2)
            syncForensicAnchors(next.runtimeState, mode);
            return next;
        });
    },

    setActiveEngine: (engine) =>
        set((state) => {
            if (state.activeEngine === engine) return state;
            return { activeEngine: engine };
        }),

    setActiveEngineVersion: (key) =>
        set((state) => {
            if (state.activeEngineVersion === key) return state;
            return { activeEngineVersion: key };
        }),

    setModelLoadingProgress: (progress) => {
        const normalized = normalizeModelLoadingProgress(progress);
        set((state) => {
            if (state.modelLoadingProgress === normalized) return state;
            return { modelLoadingProgress: normalized };
        });
    },

    setStartTime: (startTime) =>
        set({
            startTime,
        }),

    tick: () => set((state) => {
        if (!state.startTime) return state;
        return { elapsedTime: Math.floor((Date.now() - state.startTime) / 1000) };
    }),

    setElapsedTime: (seconds) =>
        set({
            elapsedTime: seconds,
        }),

    addHistorySegment: (segment) =>
        set((state) => ({
            history: [...state.history, segment],
        })),

    setHistory: (history) =>
        set({
            history,
        }),

    resetSession: () =>
        set(initialState),

    resetForNewObjectiveSet: () =>
        set({
            // The finished take and everything measured from it.
            transcript: { transcript: '', partial: '' },
            liveTextIncomplete: false,
            liveHeardSeconds: null,
            focusDetectionTexts: [],
            focusCut: null,
            chunks: [],
            fillerData: {},
            elapsedTime: 0,
            startTime: null,
            frozenTranscriptAtStop: null,
            isTranscriptFinalizing: false,
            finishingTake: null,
            captureLimitReached: null,
            microphoneLost: false,
            automaticStopReason: null,
            completedSessionDurationSeconds: null,
            completedSessionId: null,
            recoveredSaveSessionId: null,
            sessionSaved: false,
            pauseMetrics: initialState.pauseMetrics,
            pauseMeasuredTake: null,
            finalizedAnalysis: null,
            savedTakeSnapshot: null,
            finalizedWordCount: null,
            finalizedFillerData: null,
            finalizedFillerCount: null,
            finalizedTranscriptIncomplete: false,
            nativeFormatting: initialState.nativeFormatting,
            sttStatus: { type: 'ready', message: 'Ready to record' },
            // The reviewed brief and its coverage: keeping either would show the previous take's results
            // beside a set they were never measured against.
            completedObjectiveBrief: null,
            reviewedTakeProduct: null,
            objectiveCoverageResult: null,
            objectiveCoverageFailed: false,
            objectiveCoverageDetection: null,
            activeObjectiveBrief: null,
            // DELIBERATELY PRESERVED — app-global authority, not take state:
            //   progressGate / progressGateResolvedFor  (clearing them re-blocks Start with no rerun)
            //   history, practiceFocus, sttMode, isProUser-adjacent flags, runtime/engine identity
        }),

    setNativeFormatting: (nativeFormatting) =>
        set({ nativeFormatting }),

    setSavedTakeSnapshot: (savedTakeSnapshot) =>
        set({ savedTakeSnapshot }),
    setFinalizedAnalysis: (finalizedAnalysis) =>
        set({ finalizedAnalysis }),
    setFinalizedWordCount: (finalizedWordCount) =>
        set({ finalizedWordCount }),
    setFinalizedFillerData: (finalizedFillerData) =>
        set({ finalizedFillerData }),
    setFinalizedFillerCount: (finalizedFillerCount) =>
        set({ finalizedFillerCount }),
    setFinalizedTranscriptIncomplete: (finalizedTranscriptIncomplete) =>
        set({ finalizedTranscriptIncomplete }),

    addChunk: (chunk) =>
        set((state) => ({
            chunks: [...state.chunks, chunk],
        })),

    appendChunk: (chunk) =>
        set((state) => ({
            chunks: [...state.chunks, chunk],
        })),

    setChunks: (chunks) =>
        set({
            chunks,
        }),

    freezeTranscriptAtStop: (frozenTranscriptAtStop) =>
        set({
            frozenTranscriptAtStop,
        }),

    setCaptureLimitReached: (captureLimitReached) => set({ captureLimitReached }),
    setMicrophoneLost: (microphoneLost) => set({ microphoneLost }),
    setAutomaticStopReason: (automaticStopReason) => set({ automaticStopReason }),

    setCompletedSessionDuration: (completedSessionDurationSeconds) => set({ completedSessionDurationSeconds }),
    setCompletedSessionId: (completedSessionId) => set({ completedSessionId }),
    setRecoveredSaveSessionId: (recoveredSaveSessionId) => set({ recoveredSaveSessionId }),
    setActiveObjectiveBrief: (activeObjectiveBrief) => set({ activeObjectiveBrief }),
    setPracticeFocus: (practiceFocus) => { writePracticeFocus(practiceFocus); set({ practiceFocus }); },
    setCompletedObjectiveBrief: (completedObjectiveBrief) => set({ completedObjectiveBrief }),
    setPendingProductSelection: (pendingProductSelection) => set({ pendingProductSelection }),
    setReviewedTakeProduct: (reviewedTakeProduct) => set({ reviewedTakeProduct }),
    setProgressGate: (progressGate) => set({ progressGate }),
    setProgressGateResolvedFor: (progressGateResolvedFor) => set({ progressGateResolvedFor }),
    setObjectiveCoverageResult: (objectiveCoverageResult, detection) => set({
        objectiveCoverageResult, objectiveCoverageFailed: false, objectiveCoverageDetection: detection ?? null,
    }),
    setObjectiveCoverageFailed: () => set({ objectiveCoverageFailed: true }),

    setTranscriptFinalizing: (isTranscriptFinalizing) => {
        // #1259 F05 — FINALIZATION ENDS HERE, and only here. The controller flips this flag false from
        // nine different exit paths; instrumenting those would drift the moment a tenth appears, and
        // would miss whichever one actually ran during the failure we are trying to see.
        const wasFinalizing = get().isTranscriptFinalizing;
        set({ isTranscriptFinalizing });
        if (wasFinalizing && !isTranscriptFinalizing) {
            const state = get();
            // #1259 F16 — the decode has settled. Time spent here is a MODEL problem, and separating
            // it from save and render is the whole point of the chain.
            markCompletionStage('final_transcript');
            // #1259 F04 — the churn summary belongs at the same moment: finalization is when the
            // motion stops, and it is the only point where "how much did it move" has a final answer.
            emitTranscriptStability(state.transcript.transcript, state.transcript.partial);
            emitTranscriptAuthority({
                stage: 'finalize',
                // The COMMITTED text, not the partial. A partial is still in flux by definition, and
                // F05 asks what the authority settled on.
                authoritative: state.transcript.transcript,
                // `finalizedAnalysis` is published only after persistence, so its presence at
                // finalization time is itself informative: absent here is the normal case.
                sessionIdPresent: Boolean(state.finalizedAnalysis?.sessionId),
                persisted: state.sessionSaved,
            });
        }
    },

    setPauseMetrics: (pauseMetrics, measuredTake = null) =>
        set((state) => measuredTake !== null && measuredTake !== state.pauseTake
            ? {}
            : { pauseMetrics, pauseMeasuredTake: measuredTake }),

    beginPauseTake: () =>
        set((state) => ({ pauseMetrics: initialState.pauseMetrics, pauseMeasuredTake: null, pauseTake: state.pauseTake + 1 })),

    setLockHeldByOther: (held: boolean) =>
        set({
            isLockHeldByOther: held,
        }),

        setSessionSaved: (saved: boolean) =>
        set({
            sessionSaved: saved,
        }),

    setIsBooting: (isBooting) =>
        set({
            isBooting,
        }),
    };
});


// Expose store to window only in test/dev for E2E diagnostics (Strict Zero)
if (process.env.NODE_ENV !== 'production' || ENV.isE2E) {
    if (typeof window !== 'undefined') {
        (window as unknown as { useSessionStore: unknown }).useSessionStore = useSessionStore;
        (window as unknown as { __SESSION_STORE_API__: unknown }).__SESSION_STORE_API__ = useSessionStore;
    }
}
