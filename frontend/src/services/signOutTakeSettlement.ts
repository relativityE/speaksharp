import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { takeLeaseReleaseState } from '@/services/recordingLease';
import { useSessionStore } from '@/stores/useSessionStore';

/**
 * J1.e — SIGN-OUT WAITS FOR THE EXISTING STOP PATH, NEVER FORCES IT.
 *
 * The account's app slot cannot close while the take's recording lease is still live (close_app_instance refuses), and a
 * fresh sign-in is refused while that slot stands. So when a take is ending as the user signs out, sign-out first waits,
 * bounded, for the existing Stop path to finish: the save resolved, the recorder proven off and the lease's release
 * answered by the server. Only then does it close the slot. Sign-out never releases a lease, saves, discards or takes
 * anything over itself. A live take, a save waiting on the user, or a release the server never answered is not waited
 * on: sign-out goes on as before and the server's expiry stays the fallback.
 */
export const SIGN_OUT_TAKE_SETTLE_MS = 8_000;
const POLL_MS = 100;
const LIVE_STATES: ReadonlySet<string> = new Set(['INITIATING', 'ENGINE_INITIALIZING', 'DOWNLOAD_REQUIRED', 'RECORDING']);

export type StopPathState = 'none' | 'live' | 'settling' | 'unconfirmed';

export function stopPathState(): StopPathState {
    const store = useSessionStore.getState();
    if (store.isListening || LIVE_STATES.has(store.runtimeState)) return 'live';
    if (store.pendingResolutionKind !== null) return 'unconfirmed'; // a Retry Save or Discard waits on the user
    const lease = takeLeaseReleaseState();
    if (lease === 'unconfirmed') return 'unconfirmed';
    const settling = store.engineSelectionLocked || store.runtimeState === 'STOPPING'
        || !speechRuntimeController.isEngineTerminal() || lease !== 'released';
    return settling ? 'settling' : 'none';
}

export async function waitForStopPathToSettle(
    boundMs = SIGN_OUT_TAKE_SETTLE_MS,
): Promise<'none' | 'settled' | 'live' | 'unconfirmed'> {
    const first = stopPathState();
    if (first !== 'settling') return first;
    const until = Date.now() + boundMs;
    while (Date.now() < until) {
        await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
        const now = stopPathState();
        if (now === 'none') return 'settled';
        if (now !== 'settling') return now;
    }
    return 'unconfirmed';
}
