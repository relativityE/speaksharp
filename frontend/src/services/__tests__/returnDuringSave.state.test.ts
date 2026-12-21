// @vitest-environment jsdom
/**
 * Return during save (Sam, Dec 14): what the runtime holds when the person comes back to the session page while the take
 * they left is still saving. This drives the REAL controller and the REAL TranscriptionService with a controlled engine at
 * the registry seam (the #1476 harness), holds the take's `completeSession` the way the J5.b local stack held
 * `complete_session_v2`, and starts the page's own unmount retirement without waiting for it: the person is already back.
 *
 * It pins the state the returned page renders from, so the page test (SessionPage.returnDuringSave) seeds exactly this.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Result } from '../transcription/modes/types';

type Store = typeof import('@/stores/useSessionStore').useSessionStore;
let useSessionStore: Store;

vi.mock('../../lib/logger', () => ({
    default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), trace: vi.fn() },
}));
const save = vi.hoisted(() => ({ release: null as null | ((v: unknown) => void), calls: 0 }));
vi.mock('../../lib/storage', () => ({
    saveSession: vi.fn().mockResolvedValue({ session: { id: 'left-take' }, usageExceeded: false }),
    heartbeatSession: vi.fn().mockResolvedValue({ success: true }),
    checkpointSession: vi.fn().mockResolvedValue({ success: true }),
    completeSession: vi.fn(() => { save.calls += 1; return new Promise((resolve) => { save.release = resolve; }); }),
}));
vi.mock('@/services/transcription/runtimeCandidateTakeGate', () => ({
    evaluateRuntimeCandidateTakeGate: () => ({ enabled: false, allowed: true }),
}));
vi.mock('../../lib/supabaseClient', () => ({
    getSupabaseClient: vi.fn(() => ({
        auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'test-user' } } } }) },
        // The server's attestation answers, so a save that lands leaves nothing to retry.
        functions: { invoke: vi.fn().mockResolvedValue({ data: { attributed: true }, error: null }) },
    })),
}));
vi.mock('../recordingLease', () => ({
    acquireTakeLease: vi.fn(async () => ({ action: 'start', tookOver: false })),
    confirmTakeLease: vi.fn(async () => 'held'),
    startLeaseHeartbeat: vi.fn(),
    releaseTakeLease: vi.fn(async () => undefined),
    currentTakeLeaseId: () => null,
}));

const POLICY = { allowNative: false, allowCloud: false, allowPrivate: true, preferredMode: 'private', allowFallback: false, executionIntent: 'test' };

class ControlledEngine {
    public modelCached = true;
    updateOptions() { /* no-op */ }
    async checkAvailability() { return { isAvailable: true }; }
    async init(): Promise<Result<void, Error>> { return { isOk: true, value: undefined } as unknown as Result<void, Error>; }
    async start() { /* records */ }
    async stop() { /* stops at once */ }
    async resume() { /* no-op */ }
    async pause() { /* no-op */ }
    async terminate() { /* off */ }
    async getTranscript() { return 'quarterly review of the plan'; }
    getLastHeartbeatTimestamp() { return Date.now(); }
    getEngineType() { return 'transformers-js'; }
    async teardownReleaseOutcome(): Promise<Error | null> { return null; }
}

const settle = async (turns = 12) => {
    for (let i = 0; i < turns; i += 1) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }
};

describe('return during save: the runtime the returned page renders from', () => {
    let controller: import('../SpeechRuntimeController').SpeechRuntimeController;
    beforeEach(async () => {
        localStorage.clear();
        save.release = null; save.calls = 0;
        const engine = new ControlledEngine();
        vi.resetModules();
        const { sttRegistry } = await import('../transcription/STTRegistry');
        sttRegistry.register('transformers-js', () => engine as never);
        sttRegistry.register('private', () => engine as never);
        useSessionStore = (await import('@/stores/useSessionStore')).useSessionStore;
        (await import('../recordingIntent')).__resetRecordingIntentForTests();
        controller = (await import('../SpeechRuntimeController')).speechRuntimeController;
        const priv = controller as unknown as Record<string, unknown>;
        priv.state = 'IDLE'; priv.service = null; priv.isEngineReady = false;
        priv.recordingStartedUnresolved = false; priv.pendingAttributionRetry = null; priv.pendingFullSaveRetry = null;
        useSessionStore.getState().resetSession();
        useSessionStore.getState().setRuntimeState('IDLE');
    });
    afterEach(() => { vi.clearAllMocks(); });

    it('the left take is STOPPING with its save in flight, the finalization latch is armed, and the status still says ready', async () => {
        await controller.startRecording(POLICY as never, []);
        await vi.waitFor(() => expect(controller.getState()).toBe('RECORDING'), { timeout: 5_000 });
        // The page leaves: its unmount retirement stops and saves the take. The save is held, as on the J5.b local stack.
        const leaving = controller.retireEngineForUnmount();
        await vi.waitFor(() => expect(save.calls).toBe(1), { timeout: 5_000 });
        await settle(10);
        // The person is back. This is what the new page reads.
        const st = useSessionStore.getState();
        const atReturn = {
            runtime: controller.getState(), storeRuntime: st.runtimeState, finalizing: st.isTranscriptFinalizing,
            listening: st.isListening, status: st.sttStatus,
        };
        expect(atReturn.runtime).toBe('STOPPING');
        expect(atReturn.storeRuntime).toBe('STOPPING');
        expect(atReturn.finalizing).toBe(true);
        expect(atReturn.listening).toBe(false);
        // The status is a ready claim while the save is still in flight. On the J5.b stack (PrivateSTT's model path) it read
        // "Private ready. Audio stays on this device…"; with this engine it reads "Mic ready". Either way it says ready.
        expect(atReturn.status).toMatchObject({ type: 'ready', message: expect.stringMatching(/^(Private|Mic) ready/) });
        save.release?.({ success: true });
        await leaving;
    });
    /**
     * The page leaves while recording; its unmount retirement stops and saves the take, and the save is held. `boundMs` is
     * the retirement's bound on that stop (production passes none: 10 s). Returned in a box, because an async function that
     * returns a promise is awaited THROUGH it: returning `leaving` bare would wait out the retirement before the test could
     * release the save.
     */
    const leaveWhileRecording = async (boundMs?: number) => {
        await controller.startRecording(POLICY as never, []);
        await vi.waitFor(() => expect(controller.getState()).toBe('RECORDING'), { timeout: 5_000 });
        const leaving = controller.retireEngineForUnmount(boundMs);
        await vi.waitFor(() => expect(save.calls).toBe(1), { timeout: 5_000 });
        await settle(10);
        // Within the production bound the person is back while the stop still runs; past a short bound it has stood down.
        if (boundMs === undefined) expect(controller.getState(), 'precondition: the left take is still saving').toBe('STOPPING');
        return { leaving };
    };
    const snapshot = () => {
        const st = useSessionStore.getState();
        const ctl = controller as unknown as { pendingFullSaveRetry: unknown; pendingAttributionRetry: unknown };
        return { runtime: st.runtimeState, finalizing: st.isTranscriptFinalizing, listening: st.isListening,
            locked: st.engineSelectionLocked, resolution: st.pendingResolutionKind, status: st.sttStatus?.type,
            statusMessage: st.sttStatus?.message, fullSaveRetry: ctl.pendingFullSaveRetry !== null,
            attributionRetry: ctl.pendingAttributionRetry !== null, saveCalls: save.calls };
    };
    const report = (label: string, after: ReturnType<typeof snapshot>) => {
        console.log(`[return-during-save] ${label}:`, JSON.stringify(after));
    };

    it('the save lands while the page is back: the runtime leaves STOPPING, the latch comes down, nothing is left to resolve', async () => {
        const { leaving } = await leaveWhileRecording();
        save.release?.({ success: true });
        await leaving;
        await settle(20);
        const after = snapshot();
        report('save landed in the bound', after);
        expect(after.runtime).not.toBe('STOPPING');
        expect(after.finalizing).toBe(false);
        expect(after.fullSaveRetry).toBe(false);
        expect(after.resolution).toBeNull();
    });

    it('the save fails while the page is back: the take is held for Retry Save, and the page is told so', async () => {
        const { leaving } = await leaveWhileRecording();
        save.release?.({ success: false, error: 'network' });
        await leaving;
        await settle(20);
        const after = snapshot();
        report('save failed in the bound', after);
        expect(after.runtime).not.toBe('STOPPING');
        expect(after.finalizing).toBe(false);
        expect(after.fullSaveRetry).toBe(true);
        // What the Retry Save banner and the locked selector read.
        expect(after.resolution).toBe('full_save');
        expect(after.locked).toBe(true);
    });

    it('the save outlasts the retirement bound and then fails: the take is held for Retry Save, and the page is told so', async () => {
        const { leaving } = await leaveWhileRecording(300);
        // The retirement stops waiting for the save, retires the engine and settles at IDLE while the save is still out.
        await leaving;
        await settle(10);
        const meanwhile = snapshot();
        report('bound passed, save still out', meanwhile);
        save.release?.({ success: false, error: 'network' });
        await settle(40);
        const after = snapshot();
        report('save failed after the bound', after);
        expect(after.fullSaveRetry, 'precondition: the controller holds the take for Retry Save').toBe(true);
        expect(after.resolution).toBe('full_save');
        expect(after.locked).toBe(true);
        // Unchanged: a new take still waits for that save to be retried or discarded.
        await controller.startRecording(POLICY as never, []).catch(() => undefined);
        await settle(10);
        expect(controller.getState()).not.toBe('RECORDING');
        expect(useSessionStore.getState().sttStatus?.message).toBe('Finish saving your previous recording before starting a new one.');
    });

    it('lost-take fix: after a late failure past the bound, Retry Save saves that same take exactly once and uploads nothing new', async () => {
        const storage = await import('../../lib/storage');
        const complete = vi.mocked(storage.completeSession);
        const { leaving } = await leaveWhileRecording(300);
        await leaving;
        await settle(10);
        save.release?.({ success: false, error: 'network' });
        await settle(40);
        expect(snapshot().fullSaveRetry, 'held for Retry Save').toBe(true);
        expect(complete).toHaveBeenCalledTimes(1);
        const [firstId, firstArgs] = complete.mock.calls[0] as [string, Record<string, unknown>];
        // Retry Save replays the exact completion of the same take: same session id, same payload, nothing added.
        const retrying = controller.retryRecordingSave();
        await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2), { timeout: 5_000 });
        save.release?.({ success: true });
        expect(await retrying).toBe(true);
        await settle(20);
        const [retryId, retryArgs] = complete.mock.calls[1] as [string, Record<string, unknown>];
        expect(retryId).toBe(firstId);
        expect(retryArgs).toEqual(firstArgs);
        expect(JSON.stringify(retryArgs)).not.toMatch(/audio|blob|wav|pcm/i);
        expect(vi.mocked(storage.saveSession)).toHaveBeenCalledTimes(1);
        const after = snapshot();
        expect(after.fullSaveRetry).toBe(false);
        expect(after.resolution).toBeNull();
        expect(after.locked).toBe(false);
        // Saved once: a second Retry Save has nothing to do and sends nothing.
        expect(await controller.retryRecordingSave()).toBe(true);
        expect(complete).toHaveBeenCalledTimes(2);
    });

    it('lost-take fix control: a hard reset (sign-out, account change) after the bound still never re-arms the old take', async () => {
        const { leaving } = await leaveWhileRecording(300);
        await leaving;
        await settle(10);
        await controller.hardResetAwaited('test: account change after leaving');
        save.release?.({ success: false, error: 'network' });
        await settle(40);
        const after = snapshot();
        expect(after.fullSaveRetry).toBe(false);
        expect(after.resolution).toBeNull();
    });

    it('the save outlasts the retirement bound and then lands: nothing is left to resolve', async () => {
        const { leaving } = await leaveWhileRecording(300);
        await leaving;
        await settle(10);
        save.release?.({ success: true });
        await settle(40);
        const after = snapshot();
        report('save landed after the bound', after);
        expect(after.fullSaveRetry).toBe(false);
        expect(after.resolution).toBeNull();
        expect(after.runtime).toBe('IDLE');
    });
});
