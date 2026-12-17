import React from 'react';
import { settleClosedTabTakes } from '@/lib/storage';
import { clearSessionRecoveryDraft, getRecoverableDraftForUser } from '@/services/sessionRecoveryDraft';
import { getMeasuringTake } from '@/utils/takeCheckpoint';

/** J5.c: what the reopened page recovered for takes whose tab closed mid-recording (newest take's recovered length). */
export interface ClosedTabTakeSaved {
    durationSeconds: number;
    count: number;
}
/**
 * A left take whose lease is still live (`recording`) is asked about again when the server says the lease lapses
 * (`retry_after_ms`), never on a fixed guess. This caps only a nonsensical answer; the server's own wait is at most its
 * lease window. A take its own page may still save (`may_resume`) is never asked about again from here: that page saves
 * it, or the server recovers it as interrupted once that page can no longer write it.
 */
const CLOSED_TAB_RETRY_MAX_MS = 30_000;
/** How many times one page entry asks: the first answer plus retries while a left take's lease is still live. */
const CLOSED_TAB_MAX_ATTEMPTS = 4;
/** An interrupted banner never waits longer than this for any one answer (a hung request must not hide it). */
const CLOSED_TAB_HOLD_CAP_MS = 20_000;

/** Shared owner-scoped reconciliation for the recording entry and the History overview. */
export function useClosedTabSettlement(
    authUserId: string | null,
    onRecovered?: (owner: string, sessionIds: string[]) => void,
) {
    const [closedTabSaved, setClosedTabSaved] = React.useState<ClosedTabTakeSaved | null>(null);
    const [settledFor, setSettledFor] = React.useState<string | null>(null);
    /**
     * J5.c (Sam, Dec 7: "The lost original take gates J5.c"). Once per owner, at entry to the admitted recorder or History overview, save each of the owner's takes whose tab closed mid-recording from the
     * take's last content-free checkpoint. The server never touches a take whose lease is still live (pending
     * `recording`, with when it lapses: asked again then, a few times at most), a take its own page may still save
     * (pending `may_resume`: never asked again here) or one its own device released. Offline or refused, nothing is
     * claimed, and it is asked again once the browser is back online. The take this page is measuring and a finalized
     * draft this device will save exactly are excluded by id. A saved take's interrupted draft is cleared, and a
     * separate notice says it was recovered only through its last checkpoint, with no transcript (Sam, Dec 8).
     */
    const ownerRef = React.useRef(authUserId);
    ownerRef.current = authUserId;
    const callbackRef = React.useRef(onRecovered);
    callbackRef.current = onRecovered;
    const mountedRef = React.useRef(false);
    const epochRef = React.useRef(0);
    const settleStartedForRef = React.useRef<string | null>(null);
    const settleRetryRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const settleHoldRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const settleOnlineRef = React.useRef<(() => void) | null>(null);
    const dropOnlineRetry = React.useCallback(() => {
        if (settleOnlineRef.current && typeof window !== 'undefined') window.removeEventListener('online', settleOnlineRef.current);
        settleOnlineRef.current = null;
    }, []);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            clearTimeout(settleRetryRef.current);
            clearTimeout(settleHoldRef.current);
            dropOnlineRetry();
        };
    }, [dropOnlineRetry]);
    React.useEffect(() => {
        if (settleStartedForRef.current === authUserId) return;
        settleStartedForRef.current = authUserId;
        const epoch = ++epochRef.current;
        setClosedTabSaved(null);
        clearTimeout(settleRetryRef.current);
        clearTimeout(settleHoldRef.current);
        dropOnlineRetry();
        if (!authUserId) return;
        const owner = authUserId;
        const current = () => mountedRef.current && ownerRef.current === owner && epochRef.current === epoch;
        const release = () => {
            if (!current()) return;
            clearTimeout(settleHoldRef.current);
            setSettledFor(owner);
        };
        const holdFor = (ms: number) => {
            clearTimeout(settleHoldRef.current);
            settleHoldRef.current = setTimeout(release, ms);
        };
        const run = async (attempt: number) => {
            if (!current()) return;
            holdFor(CLOSED_TAB_HOLD_CAP_MS);
            const local = getRecoverableDraftForUser(owner);
            const measuring = getMeasuringTake();
            const except = [...new Set([
                ...(local?.recoveryState === 'finalized_pending_save' ? [local.sessionId] : []),
                ...(measuring ? [measuring] : []),
            ])];
            const result = await settleClosedTabTakes(except);
            if (!current()) return; // this route or account changed while the answer was in flight
            if (result === null) {
                // Offline or unavailable: nothing was saved and nothing is claimed. Ask once more when the browser is
                // back online; until then the page behaves exactly as it does today.
                release();
                if (attempt + 1 < CLOSED_TAB_MAX_ATTEMPTS && typeof window !== 'undefined') {
                    dropOnlineRetry();
                    const onOnline = () => { settleOnlineRef.current = null; if (current()) void run(attempt + 1); };
                    settleOnlineRef.current = onOnline;
                    window.addEventListener('online', onOnline, { once: true });
                }
                return;
            }
            if (result.saved.length) {
                const draft = getRecoverableDraftForUser(owner);
                if (draft?.recoveryState === 'active_interrupted'
                    && result.saved.some((saved) => saved.session_id === draft.sessionId)) {
                    clearSessionRecoveryDraft(draft.sessionId);
                }
                callbackRef.current?.(owner, result.saved.map((saved) => saved.session_id));
                const newest = result.saved[result.saved.length - 1];
                setClosedTabSaved((prev) => ({
                    durationSeconds: newest.duration_seconds,
                    count: (prev?.count ?? 0) + result.saved.length,
                }));
            }
            const recording = result.pending.filter((p) => p.reason === 'recording');
            if (recording.length && attempt + 1 < CLOSED_TAB_MAX_ATTEMPTS) {
                const asked = Math.max(...recording.map((p) => (Number.isFinite(p.retry_after_ms) ? p.retry_after_ms : 0)));
                const wait = Math.min(CLOSED_TAB_RETRY_MAX_MS, Math.max(250, asked));
                clearTimeout(settleRetryRef.current);
                settleRetryRef.current = setTimeout(() => { if (current()) void run(attempt + 1); }, wait);
                holdFor(wait + CLOSED_TAB_HOLD_CAP_MS);
                return;
            }
            release();
        };
        void run(0);
    }, [authUserId, dropOnlineRetry]);

    const dismissClosedTabSaved = React.useCallback(() => setClosedTabSaved(null), []);
    return { closedTabSaved, dismissClosedTabSaved, settledFor };
}
