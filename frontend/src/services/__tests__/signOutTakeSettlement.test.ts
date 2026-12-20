import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopPathState, waitForStopPathToSettle, SIGN_OUT_TAKE_SETTLE_MS } from '@/services/signOutTakeSettlement';
import { __resetTakeLeaseForTests, acquireTakeLease, releaseTakeLease } from '@/services/recordingLease';
import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { useSessionStore } from '@/stores/useSessionStore';

const reset = () => {
    __resetTakeLeaseForTests();
    useSessionStore.setState({ runtimeState: 'IDLE', engineSelectionLocked: false, pendingResolutionKind: null, isListening: false });
};
const acquired = async () => {
    const calls: string[] = [];
    await acquireTakeLease({ rpc: async (fn) => { calls.push(fn); return { data: { acquired: true }, error: null }; } });
    return calls;
};

afterEach(() => { reset(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('J1.e sign-out waits only on a take that is ending, and never settles it itself', () => {
    it('no take: nothing to wait on', async () => {
        reset();
        expect(stopPathState()).toBe('none');
        await expect(waitForStopPathToSettle()).resolves.toBe('none');
    });

    it('a live recording or a Start in progress is not waited on', async () => {
        reset();
        for (const runtimeState of ['INITIATING', 'ENGINE_INITIALIZING', 'DOWNLOAD_REQUIRED', 'RECORDING'] as const) {
            useSessionStore.setState({ runtimeState });
            await expect(waitForStopPathToSettle()).resolves.toBe('live');
        }
    });

    it('a save waiting on the user (Retry Save or Discard) is unconfirmed at once, with no wait', async () => {
        reset();
        useSessionStore.setState({ runtimeState: 'IDLE', engineSelectionLocked: true, pendingResolutionKind: 'full_save' });
        await expect(waitForStopPathToSettle()).resolves.toBe('unconfirmed');
    });

    it('an ending take that never settles: unconfirmed after the bound, with no release, save or takeover', async () => {
        vi.useFakeTimers();
        reset();
        const calls = await acquired();
        useSessionStore.setState({ runtimeState: 'STOPPING', engineSelectionLocked: true });
        const outcome = waitForStopPathToSettle();
        await vi.advanceTimersByTimeAsync(SIGN_OUT_TAKE_SETTLE_MS + 200);
        await expect(outcome).resolves.toBe('unconfirmed');
        expect(calls).toEqual(['acquire_recording_lease']);
    });

    it('the recorder not yet proven off keeps it settling', async () => {
        reset();
        vi.spyOn(speechRuntimeController, 'isEngineTerminal').mockReturnValue(false);
        expect(stopPathState()).toBe('settling');
    });

    it('a release the server never answered is unconfirmed (no wait) until the lease has surely expired', async () => {
        vi.useFakeTimers();
        reset();
        await acquired();
        await releaseTakeLease({ rpc: async () => ({ data: null, error: { message: 'offline' } }) });
        expect(stopPathState()).toBe('unconfirmed');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(stopPathState()).toBe('none');
    });

    it('settles as soon as the Stop path saves, the recorder is off and the server answers the release', async () => {
        reset();
        await acquired();
        useSessionStore.setState({ runtimeState: 'STOPPING', engineSelectionLocked: true });
        const outcome = waitForStopPathToSettle();
        useSessionStore.setState({ runtimeState: 'IDLE', engineSelectionLocked: false });
        expect(stopPathState()).toBe('settling'); // lease still held
        await releaseTakeLease({ rpc: async () => ({ data: { released: true }, error: null }) });
        await expect(outcome).resolves.toBe('settled');
    });
});
