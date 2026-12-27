import { create } from 'zustand';
import type { SessionStore, SessionState } from '@/stores/useSessionStore';
import { vi } from 'vitest';

const initialState: SessionState = {
    isListening: false,
    startupWaitStartedAt: null,
    captureLive: false,
    isReady: false,
    transcript: {
        transcript: '',
        partial: '',
    },
    fillerData: {},
    elapsedTime: 0,
    startTime: null,
    sttStatus: { type: 'idle', message: 'Ready to record' },
    sttMode: null,
    modelLoadingProgress: null,
    activeEngine: null,
    activeEngineVersion: null,
    isInitiating: false,
    runtimeState: 'IDLE',
    isLockHeldByOther: false,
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
    practiceFocus: null,
    completedObjectiveBrief: null,
    pendingProductSelection: null,
    reviewedTakeProduct: null,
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
    engineSelectionLocked: false,
    pendingResolutionKind: null,
    leftTakeSaving: false,
    progressGate: null,
    progressGateResolvedFor: null,
};

/**
 * Industry Pattern: Test Factory
 * Creates REAL Zustand store instances with mocked actions for test deterministic testing.
 */
export function createTestSessionStore(
    overrides?: Partial<SessionState>
) {
    return create<SessionStore>((set) => ({
        ...initialState,
        ...overrides,

        startSession: vi.fn(() =>
            set({
                isListening: true,
                startTime: Date.now(),
            })),

        stopSession: vi.fn(() =>
            set({
                isListening: false,
                startTime: null,
            })),

        setReady: vi.fn((ready) =>
            set({
                isReady: ready,
            })),

        updateTranscript: vi.fn((transcript, partial = '') =>
            set({
                transcript: {
                    transcript,
                    partial,
                },
            })),

        updateFillerData: vi.fn((data) =>
            set({
                fillerData: data,
            })),

        updateElapsedTime: vi.fn((time) =>
            set({
                elapsedTime: time,
            })),

        setSTTStatus: vi.fn((status) =>
            set({
                sttStatus: status,
            })),

        setSTTMode: vi.fn((mode) =>
            set({
                sttMode: mode,
            })),

        setModelLoadingProgress: vi.fn((progress) =>
            set({
                modelLoadingProgress: progress,
            })),

        tick: vi.fn(() => set((state) => {
            if (!state.isListening || !state.startTime) return state;
            return { elapsedTime: Math.floor((Date.now() - state.startTime) / 1000) };
        })),

        setActiveEngine: vi.fn((engine) =>
            set({
                activeEngine: engine,
            })),

        setActiveEngineVersion: vi.fn((key) =>
            set({
                activeEngineVersion: key,
            })),

        setElapsedTime: vi.fn((seconds) =>
            set({
                elapsedTime: seconds,
            })),

        addHistorySegment: vi.fn((segment) =>
            set((state) => ({
                history: [...state.history, segment],
            }))),

        setHistory: vi.fn((history) =>
            set({
                history,
            })),

        setEngineSelectionLock: vi.fn(),
        setStartupWaitStartedAt: vi.fn((startupWaitStartedAt) => set({ startupWaitStartedAt })),
        setCaptureLive: vi.fn((captureLive) => set({ captureLive })),
        setRuntimeState: vi.fn((state) =>
            set({
                runtimeState: state,
            })),

        setStartTime: vi.fn((time) =>
            set({
                startTime: time,
            })),

        setLockHeldByOther: vi.fn((held) =>
            set({
                isLockHeldByOther: held,
            })),

        setSessionSaved: vi.fn((saved) =>
            set({
                sessionSaved: saved,
            })),

        setNativeFormatting: vi.fn((nativeFormatting) =>
            set({
                nativeFormatting,
            })),

        setSavedTakeSnapshot: vi.fn((savedTakeSnapshot) =>
            set({
                savedTakeSnapshot,
            })),

        setFinalizedAnalysis: vi.fn((finalizedAnalysis) =>
            set({
                finalizedAnalysis,
            })),

        setFinalizedWordCount: vi.fn((finalizedWordCount) =>
            set({
                finalizedWordCount,
            })),

        setFinalizedFillerData: vi.fn((finalizedFillerData) =>
            set({
                finalizedFillerData,
            })),

        setFinalizedFillerCount: vi.fn((finalizedFillerCount) =>
            set({
                finalizedFillerCount,
            })),

        setFinalizedTranscriptIncomplete: vi.fn((finalizedTranscriptIncomplete) =>
            set({
                finalizedTranscriptIncomplete,
            })),

        resetSession: vi.fn(() =>
            set(initialState)),

        // #1407: scoped new-take reset. The double mirrors the real action so a caller under test can be
        // observed choosing the SCOPED reset over the whole-store one.
        resetForNewObjectiveSet: vi.fn(),

        addChunk: vi.fn((chunk) =>
            set((state: any) => ({
                chunks: [...state.chunks, chunk],
            }))),

        appendChunk: vi.fn((chunk) =>
            set((state: any) => ({
                chunks: [...state.chunks, chunk],
            }))),

        setChunks: vi.fn((chunks) =>
            set({
                chunks,
            })),

        freezeTranscriptAtStop: vi.fn((frozenTranscriptAtStop) =>
            set({
                frozenTranscriptAtStop,
            })),

        setCaptureLimitReached: vi.fn((captureLimitReached) => set({ captureLimitReached })),
        setMicrophoneLost: vi.fn((microphoneLost) => set({ microphoneLost })),
        setAutomaticStopReason: vi.fn((automaticStopReason: string | null) => set({ automaticStopReason })),
        setCompletedSessionDuration: vi.fn((completedSessionDurationSeconds) => set({ completedSessionDurationSeconds })),
        setCompletedSessionId: vi.fn((completedSessionId) => set({ completedSessionId })),
        setRecoveredSaveSessionId: vi.fn((recoveredSaveSessionId) => set({ recoveredSaveSessionId })),
        setActiveObjectiveBrief: vi.fn((activeObjectiveBrief) => set({ activeObjectiveBrief })),
        setPracticeFocus: vi.fn((practiceFocus) => set({ practiceFocus })),
        setCompletedObjectiveBrief: vi.fn((completedObjectiveBrief) => set({ completedObjectiveBrief })),
        setPendingProductSelection: vi.fn((pendingProductSelection) => set({ pendingProductSelection })),
        setReviewedTakeProduct: vi.fn((reviewedTakeProduct) => set({ reviewedTakeProduct })),
        setProgressGate: vi.fn((progressGate) => set({ progressGate })),
        setProgressGateResolvedFor: vi.fn((progressGateResolvedFor) => set({ progressGateResolvedFor })),
        setObjectiveCoverageResult: vi.fn((objectiveCoverageResult, detection) => set({
            objectiveCoverageResult, objectiveCoverageFailed: false, objectiveCoverageDetection: detection ?? null,
        })),
        setObjectiveCoverageFailed: vi.fn(() => set({ objectiveCoverageFailed: true })),
        setTranscriptFinalizing: vi.fn((isTranscriptFinalizing) =>
            set({
                isTranscriptFinalizing,
            })),

        setPauseMetrics: vi.fn((pauseMetrics, measuredTake = null) =>
            set((state) => measuredTake !== null && measuredTake !== state.pauseTake ? {} : { pauseMetrics, pauseMeasuredTake: measuredTake })),

        beginPauseTake: vi.fn(() =>
            set((state) => ({ pauseMeasuredTake: null, pauseTake: state.pauseTake + 1 }))),
            
        setIsBooting: vi.fn((isBooting) =>
            set({
                isBooting,
            })),
    }));
}
