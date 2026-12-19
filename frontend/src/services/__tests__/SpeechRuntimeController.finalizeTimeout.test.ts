// @vitest-environment jsdom
/**
 * #1089 hung-finalization recovery.
 *
 * Finalization now disables the record control for its entire duration — which is correct, because a
 * click during finalization used to create a stray recording. But `stopTranscription()` has no internal
 * ceiling and the watchdog is stopped just before it, so a decode that never returns would strand the
 * user with a permanently disabled control and no escape but a page reload. Raising the recording cap
 * from 300s to 600s roughly doubled that exposure.
 *
 * The contract asserted here: finalization is BOUNDED, and expiry lands in the existing recovery
 * architecture rather than hanging — FAILED state, finalizing latch cleared (so the control is usable
 * again), and an honest error message that does not claim the purged transcript was kept (work point 2, D1).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SpeechRuntimeController, FinalizationTimeoutError } from '../SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';
import { completeSession } from '../../lib/storage';
import { PRIV_STT } from '../transcription/sttConstants';
import { ITranscriptionService } from '../../hooks/useSpeechRecognition/useTranscriptionService';

// This controller suite injects its decoder. Do not load unused WASM URL assets
// from the linked dependencies outside the isolated test-evidence checkout.
vi.mock('../transcription/engines/transformersV2WasmAssets', () => {
    const prefix = '/test-private-v2/';
    const files = ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm', 'ort-wasm-simd-threaded.wasm'];
    return {
        TRANSFORMERS_V2_WASM_PATH_PREFIX: prefix,
        TRANSFORMERS_V2_WASM_ASSET_URLS: Object.fromEntries(files.map(file => [file, prefix + file])),
    };
});

vi.mock('../../lib/logger', () => ({
    default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 'test-sess' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn().mockResolvedValue({ success: true, transcriptOutcome: 'retained' }),
}));

const { attestInvoke } = vi.hoisted(() => ({ attestInvoke: vi.fn() }));

vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'test-user' } } } }) },
        functions: { invoke: attestInvoke },
    })),
}));

describe('#1089 bounded finalization', () => {
    let controller: SpeechRuntimeController;

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        controller = SpeechRuntimeController.getInstance();

        (controller as unknown as { state: string }).state = 'RECORDING';
        (controller as unknown as { initialized: boolean }).initialized = true;
        (controller as unknown as { isEngineReady: boolean }).isEngineReady = true;
        (controller as unknown as { isEmissionsSafe: boolean }).isEmissionsSafe = true;
        (controller as unknown as { sessionId: string | null }).sessionId = 'test-sess';

        useSessionStore.getState().resetSession();
        useSessionStore.getState().setRuntimeState('RECORDING');
        // A real recording in progress: there IS captured speech to protect.
        useSessionStore.getState().updateTranscript('the transcript captured before the hang', '');

        vi.clearAllMocks();
        attestInvoke.mockReset().mockResolvedValue({ data: { attributed: false }, error: null });
        vi.mocked(completeSession).mockResolvedValue({ success: true, transcriptOutcome: 'retained' });
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it('bounds a hung decode and recovers instead of leaving Finalizing… latched forever', async () => {
        // A decode that never resolves — the hang this timeout exists for.
        const hungService = {
            getMode: vi.fn().mockReturnValue('private'),
            getStartTime: vi.fn().mockReturnValue(Date.now() - 300_000),
            stopTranscription: vi.fn(() => new Promise(() => { /* never settles */ })),
            destroy: vi.fn().mockResolvedValue(undefined),
            isServiceDestroyed: () => false,
            getState: vi.fn().mockReturnValue('RECORDING'),
            subscribe: vi.fn(() => vi.fn()),
            fsm: { is: vi.fn().mockReturnValue(false) },
        } as unknown as ITranscriptionService;
        (controller as unknown as { service: unknown }).service = hungService;

        const stopPromise = controller.stopRecording().catch((e: unknown) => e);

        // Let the synchronous stop entry run, then confirm we are genuinely latched in finalization.
        await vi.advanceTimersByTimeAsync(0);
        expect(useSessionStore.getState().isTranscriptFinalizing).toBe(true);

        // Just BEFORE the ceiling: still finalizing. A slow-but-working device must not be cut off.
        await vi.advanceTimersByTimeAsync(PRIV_STT.FINALIZE_HARD_TIMEOUT_MS - 1000);
        expect(useSessionStore.getState().isTranscriptFinalizing).toBe(true);

        // Cross the ceiling.
        await vi.advanceTimersByTimeAsync(2000);
        const outcome = await stopPromise;

        expect(outcome).toBeInstanceOf(FinalizationTimeoutError);

        const state = useSessionStore.getState();
        // The control is usable again — this is the whole point of bounding it.
        expect(state.isTranscriptFinalizing).toBe(false);
        // Honest failure, not a silent reset and not a fake success.
        expect(state.sttStatus.type).toBe('error');
        expect(state.sttStatus.message).toContain('could not finish processing');
        // Work point 2, D1: the copy must say what was actually kept. The FAILED path purges the transcript
        // working memory (#1306), and the recovery draft is content-free, so no transcript text survives in
        // this browser. The copy used to claim "What we transcribed so far was kept in this browser".
        expect(state.transcript.transcript).toBe('');
        expect(state.sttStatus.detail).not.toMatch(/kept in this browser/i);
        expect(state.sttStatus.detail).toBe('The transcript from this recording was not saved. You can record again.');
        expect(state.sessionSaved).toBe(false);
    });

    /**
     * Work point 2, D5: a stop failure that is NOT a timeout (e.g. the final decode throws) used to show "Session was
     * not saved yet. A local recovery draft was kept in this browser after a save issue." whenever transcript text
     * existed. No save was attempted and none will follow: there is no finalized draft and no Retry Save, the
     * recording is unlocked, and the transcript is purged. The copy must say what is true.
     */
    const failingService = (error: Error) => ({
        getMode: vi.fn().mockReturnValue('private'),
        getStartTime: vi.fn().mockReturnValue(Date.now() - 60_000),
        stopTranscription: vi.fn().mockRejectedValue(error),
        destroy: vi.fn().mockResolvedValue(undefined),
        isServiceDestroyed: () => false,
        getState: vi.fn().mockReturnValue('RECORDING'),
        subscribe: vi.fn(() => vi.fn()),
        fsm: { is: vi.fn().mockReturnValue(false) },
    } as unknown as ITranscriptionService);

    it('D5: a decode failure with no pending save does not claim a save issue or a pending save', async () => {
        (controller as unknown as { service: unknown }).service = failingService(new Error('final decode failed'));
        const outcome = await controller.stopRecording().catch((e: unknown) => e);
        expect(outcome).toBeInstanceOf(Error);
        const state = useSessionStore.getState();
        expect(state.transcript.transcript).toBe('');
        expect(state.sttStatus.message).not.toMatch(/not saved yet/i);
        expect(state.sttStatus.detail ?? '').not.toMatch(/save issue/i);
        expect(state.sttStatus).toMatchObject({
            type: 'error',
            message: 'We could not finish processing this recording.',
            detail: 'The transcript from this recording was not saved. You can record again.',
        });
    });

    const FINAL = 'The transcript captured before the hang and the final words decoded after stopping.';
    const finalResult = { success: true, transcript: FINAL, stats: { total_words: 13 } };
    const completedService = (stopTranscription: () => Promise<unknown>) => ({
        getMode: vi.fn().mockReturnValue('private'),
        getStartTime: vi.fn().mockReturnValue(Date.now() - 300_000),
        stopTranscription,
        destroy: vi.fn().mockResolvedValue(undefined),
        isServiceDestroyed: () => false,
        getState: vi.fn().mockReturnValue('RECORDING'),
        subscribe: vi.fn(() => vi.fn()),
        fsm: { is: vi.fn().mockReturnValue(false) },
    } as unknown as ITranscriptionService);

    it('keeps a slow take pending, then saves the exact final text once without adding the wait to spoken duration', async () => {
        // The 77s synthetic wait models the documented historical planning case, not a latency SLA.
        const wait = 77_000;
        const slowButWorking = completedService(vi.fn(() => new Promise((resolve) => {
            setTimeout(() => resolve(finalResult), wait);
        })));
        (controller as unknown as { service: unknown }).service = slowButWorking;

        attestInvoke.mockImplementationOnce(() => new Promise(() => { /* acknowledged save; verification never responds */ }));
        const stopPromise = controller.stopRecording();
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(useSessionStore.getState().isTranscriptFinalizing).toBe(true);
        expect(useSessionStore.getState().sessionSaved).toBe(false);
        expect(completeSession).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(completeSession).toHaveBeenCalledTimes(1);
        expect(attestInvoke).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(8_000);
        expect(useSessionStore.getState().isTranscriptFinalizing).toBe(false);
        await expect(stopPromise).resolves.toBe(finalResult);
        expect(completeSession).toHaveBeenCalledTimes(1);
        expect(completeSession).toHaveBeenCalledWith('test-sess', expect.objectContaining({
            status: 'completed', duration: 300, finalTranscript: FINAL,
        }));
        expect(useSessionStore.getState()).toMatchObject({
            isTranscriptFinalizing: false, sessionSaved: true,
        });
        expect(controller.pendingResolutionKind()).toBe('attribution');
        await expect(controller.retryRecordingSave()).resolves.toBe(true);
        expect(completeSession).toHaveBeenCalledTimes(1);
        expect(attestInvoke).toHaveBeenCalledTimes(2);

    });

    it('releases a stalled save as unconfirmed; Retry Save confirms the same take even after a late success', async () => {
        // Save confirmation has a separate budget, even though the final transcript is already available.
        const budget = 30_000;
        const saved = { success: true, transcriptOutcome: 'retained' } as const;
        let acknowledgeFirstSave!: (result: typeof saved) => void;
        vi.mocked(completeSession).mockImplementationOnce(() => new Promise(resolve => { acknowledgeFirstSave = resolve; }));
        (controller as unknown as { service: unknown }).service = completedService(vi.fn().mockResolvedValue(finalResult));

        let stopError: unknown;
        const stop = controller.stopRecording().catch((err: unknown) => { stopError = err; });
        await vi.advanceTimersByTimeAsync(budget - 1);
        expect(completeSession).toHaveBeenCalledTimes(1);
        const [sessionId, immutableArgs] = vi.mocked(completeSession).mock.calls[0]!;
        expect(sessionId).toBe('test-sess');
        expect(immutableArgs).toMatchObject({ status: 'completed', duration: 300, finalTranscript: FINAL });
        expect(useSessionStore.getState().isTranscriptFinalizing).toBe(true);

        await vi.advanceTimersByTimeAsync(1);
        expect(stopError).toMatchObject({ name: 'SaveConfirmationUncertainError', message: 'SESSION_SAVE_CONFIRMATION_TIMEOUT' });
        await stop;
        expect(useSessionStore.getState()).toMatchObject({ isTranscriptFinalizing: false, sessionSaved: false });
        expect(useSessionStore.getState().transcript.transcript).toBe('');
        expect(useSessionStore.getState().sttStatus).toMatchObject({
            type: 'warning', message: 'We couldn’t confirm your session was saved.',
        });

        // Discard stays available. Here the delayed save reached the server first, so the server refuses the
        // `failed` mark: the take must not be reported discarded, and Retry Save must still confirm it.
        vi.mocked(completeSession).mockResolvedValueOnce({ success: false });
        await expect(controller.discardUnresolvedRecording()).resolves.toMatchObject({ outcome: 'retryable', sessionId });
        expect(completeSession).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ status: 'failed' }));
        expect(useSessionStore.getState().pendingResolutionKind).toBe('full_save');

        acknowledgeFirstSave(saved);
        await vi.advanceTimersByTimeAsync(0);
        expect(useSessionStore.getState().sessionSaved).toBe(false);

        vi.mocked(completeSession).mockImplementationOnce(() => new Promise(() => { /* first retry also loses its response */ }));
        const stalledRetry = controller.retryRecordingSave();
        await vi.advanceTimersByTimeAsync(budget);
        await expect(stalledRetry).resolves.toBe(false);
        expect(useSessionStore.getState().sessionSaved).toBe(false);

        attestInvoke.mockImplementationOnce(() => new Promise(() => { /* verification never responds */ }));
        const acknowledgedRetry = controller.retryRecordingSave();
        await vi.advanceTimersByTimeAsync(8_000);
        expect(controller.pendingResolutionKind()).toBe('attribution');
        await expect(acknowledgedRetry).resolves.toBe(true);
        expect(useSessionStore.getState()).toMatchObject({ sessionSaved: true, pendingResolutionKind: 'attribution' });
        await expect(controller.retryRecordingSave()).resolves.toBe(true);
        const saves = vi.mocked(completeSession).mock.calls.filter(([, args]) => args?.status === 'completed');
        expect(saves).toHaveLength(3);
        for (const [id, args] of saves) {
            expect(id).toBe(sessionId);
            expect(args).toBe(immutableArgs);
        }
        expect(useSessionStore.getState().recoveredSaveSessionId).toBe(sessionId);
    });

    // Double Stop is covered at a real save boundary in duplicateStopDuringFinalize1258.test.ts.

    // #1089: freezeTranscriptLifecycleAtStop latches finalization TRUE before the STOPPING transition. If
    // that transition is rejected, the latch must be cleared (control re-enabled) and the frozen snapshot
    // dropped — never left hung — rather than stranding the user behind a disabled record control.
    it('clears the finalizing latch when the STOPPING transition is rejected (recovery, not a lockout)', async () => {
        const svc = {
            getMode: vi.fn().mockReturnValue('private'),
            getStartTime: vi.fn().mockReturnValue(Date.now() - 10_000),
            stopTranscription: vi.fn().mockResolvedValue({ success: true, transcript: 'x', stats: {} }),
            destroy: vi.fn().mockResolvedValue(undefined),
            isServiceDestroyed: () => false,
            getState: vi.fn().mockReturnValue('RECORDING'),
            subscribe: vi.fn(() => vi.fn()),
            fsm: { is: vi.fn().mockReturnValue(false) },
        } as unknown as ITranscriptionService;
        (controller as unknown as { service: unknown }).service = svc;

        // Reject the STOPPING transition AFTER finalization has latched true.
        const rejection = new Error('STOPPING transition rejected');
        (controller as unknown as { transition: (t: string) => Promise<void> }).transition =
            vi.fn(async (target: string) => { if (target === 'STOPPING') throw rejection; });

        const outcome = await controller.stopRecording().catch((e: unknown) => e);

        expect(outcome).toBe(rejection);                                       // rejection propagated, not swallowed
        expect(useSessionStore.getState().isTranscriptFinalizing).toBe(false); // latch cleared → control usable
        expect(useSessionStore.getState().frozenTranscriptAtStop).toBeNull();  // frozen snapshot dropped
        expect(svc.stopTranscription).not.toHaveBeenCalled();                  // never reached finalize/save
    });
});
