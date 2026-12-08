import React from 'react';
import { useSessionStore } from '@/stores/useSessionStore';
import {
    clearSessionRecoveryDraft,
    getRecoverableDraftForUser,
    type SessionRecoveryDraft,
} from '@/services/sessionRecoveryDraft';
import { settleClosedTabTakes } from '@/lib/storage';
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

/**
 * #1033 Part-2b (A5/A6) — the SessionPage recovery wiring, extracted so its account-isolation and
 * rehydration behavior is directly testable against the real controller + real draft store.
 *
 * Account-isolation invariants (device-local, same-browser):
 *  - reads ONLY via getRecoverableDraftForUser(authUserId) — never the unscoped reader;
 *  - fails CLOSED when no authenticated owner is resolved (no read, no restore, no delete);
 *  - never restores a foreign or ownerless draft;
 *  - deletes ONLY a draft the current owner actually holds, addressed by that draft's session id
 *    (so account B's save can never delete account A's durable draft);
 *  - an account CHANGE clears the previous account's in-memory projection but RETAINS the durable
 *    draft for its real owner.
 *
 * Same-user reload (A5): once the owner resolves, re-arm the controller's unresolved-recording state
 * from that user's own draft EXACTLY ONCE (ref keyed on user id → rerenders / effect re-runs /
 * React Strict Mode double-invoke cannot rehydrate twice or duplicate a session).
 */
export interface UseUnresolvedRecoveryArgs {
    authUserId: string | null;
    isListening: boolean;
    sessionSaved: boolean;
    transcriptContent: string;
}

export function useUnresolvedRecovery({
    authUserId,
    isListening,
    sessionSaved,
    transcriptContent,
}: UseUnresolvedRecoveryArgs) {
    const [recoveryDraft, setRecoveryDraft] = React.useState<SessionRecoveryDraft | null>(null);
    const setRecoveredStatus = useSessionStore((s) => s.setSTTStatus);
    const [closedTabSaved, setClosedTabSaved] = React.useState<ClosedTabTakeSaved | null>(null);
    /** The owner whose closed-tab settle has answered; an interrupted banner waits for it, so it never says a take
     *  was lost while the server is about to save it. */
    const [settledFor, setSettledFor] = React.useState<string | null>(null);

    // #1306: recovery is CONTENT-FREE — there is no transcript to rehydrate into the UI. A finalized draft's
    // metrics are re-armed for a save retry by the controller (rehydrateUnresolvedRecording); an interrupted
    // draft carries only partial counters and cannot be completed. Here we just surface an honest status.
    /**
     * ACKNOWLEDGE, not restore. This clears the draft and reports what actually survived; it has never
     * put anything back, and the old name said otherwise to every reader of this file.
     *
     * The draft is CONTENT-FREE by construction (see `sessionRecoveryDraft.ts`: fields are whitelisted,
     * and a legacy transcript-bearing draft is refused outright). So no wording here may suggest a
     * transcript came back — there is none to come back.
     */
    const acknowledgeRecoveryDraft = React.useCallback((draft: SessionRecoveryDraft) => {
        // #1476/#1455: a FINALIZED draft is the only thing a Retry Save can replay. The controller rehydrates it
        // from durable storage asynchronously and clears it itself on a successful save or an explicit discard, so
        // deleting it here (before that rehydration ran) armed no retry and lost the saved-able work. Only an
        // interrupted draft — which can never be completed — is cleared on acknowledgement.
        if (draft.recoveryState !== 'finalized_pending_save') clearSessionRecoveryDraft(draft.sessionId);
        setRecoveredStatus({
            type: 'warning',
            message: draft.recoveryState === 'finalized_pending_save'
                // #1474: unconfirmed, not a known loss — the save's answer may have been lost after the server committed.
                ? 'Your last session finished, but we couldn’t confirm it was saved.'
                : 'Your last session was interrupted before it was saved.',
            detail: draft.recoveryState === 'finalized_pending_save'
                ? 'Its measurements were kept on this device.'
                : 'No transcript was saved. Only partial measurements were captured.',
        });
        setRecoveryDraft(null);
    }, [setRecoveredStatus]);

    // Owner-scoped read + auto-restore, with a scoped clear on save.
    React.useEffect(() => {
        if (isListening) {
            setRecoveryDraft(null);
            return;
        }
        if (sessionSaved) {
            // DATA-LOSS FIX: clear ONLY a draft we own, by its own session id — never a no-arg clear
            // that would delete another account's draft on a shared browser.
            const owned = authUserId ? getRecoverableDraftForUser(authUserId) : null;
            if (owned) clearSessionRecoveryDraft(owned.sessionId);
            setRecoveryDraft(null);
            return;
        }
        // Fail closed: no resolved authenticated owner => no recovery read at all.
        if (!authUserId) {
            setRecoveryDraft(null);
            return;
        }
        const draft = getRecoverableDraftForUser(authUserId);
        setRecoveryDraft(draft);
        if (!draft || transcriptContent.trim()) return;
        // A1-2: after a reload the transcript is always empty (#1306), so an interrupted take used to be acknowledged
        // straight away: its report went to the STT status slot, which engine warm-up overwrites at once, and the draft
        // was deleted — the take vanished without a word. Keep it for the persistent banner until the person dismisses it.
        if (draft.recoveryState === 'active_interrupted') return;
        acknowledgeRecoveryDraft(draft);
    }, [isListening, sessionSaved, acknowledgeRecoveryDraft, transcriptContent, authUserId]);

    // A5 + A6 in ONE effect (avoids cross-effect ordering fragility between the rehydrate-dedup and the
    // account-change reset): whenever the resolved owner CHANGES to a new value we have not yet
    // rehydrated for, drop the previous account's in-memory projection (A6 — the durable draft is
    // retained) and rehydrate the controller's unresolved-recording state exactly once for the new
    // owner (A5). Keyed on the owner id, so rerenders / effect re-runs / React Strict Mode's
    // double-invoke cannot rehydrate twice or duplicate a session; returning as a prior owner
    // rehydrates again because the key changed in between.
    const lastRehydratedUserRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (lastRehydratedUserRef.current === authUserId) return;
        const departing = lastRehydratedUserRef.current;
        lastRehydratedUserRef.current = authUserId;
        if (departing !== null) setRecoveryDraft(null); // A6: clear the departing account's projection
        if (departing === null && !authUserId) return;   // nothing to retire, nothing to rehydrate
        void import('@/services/SpeechRuntimeController').then((m) => {
            // #1476 Codex P1: retire the departing owner's rehydrated controller state FIRST (its durable draft stays),
            // or the next account is locked behind a Retry Save it can neither perform nor discard.
            if (departing !== null) m.speechRuntimeController.retireRehydratedRecoveryFor(departing);
            if (authUserId) m.speechRuntimeController.rehydrateUnresolvedRecording(authUserId);
        });
    }, [authUserId]);

    /**
     * J5.c (Sam, Dec 7: "The lost original take gates J5.c"). Once per owner, at page entry (this page is admitted:
     * AccountAppInstance renders it only then), save each of the owner's takes whose tab closed mid-recording from the
     * take's last content-free checkpoint. The server never touches a take whose lease is still live (pending
     * `recording`, with when it lapses: asked again then, a few times at most), a take its own page may still save
     * (pending `may_resume`: never asked again here) or one its own device released. Offline or refused, nothing is
     * claimed, and it is asked again once the browser is back online. The take this page is measuring and a finalized
     * draft this device will save exactly are excluded by id. A saved take's interrupted draft is cleared, and a
     * separate notice says it was recovered only through its last checkpoint, with no transcript (Sam, Dec 8).
     */
    const ownerRef = React.useRef(authUserId);
    ownerRef.current = authUserId;
    const settleStartedForRef = React.useRef<string | null>(null);
    const settleRetryRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const settleHoldRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const settleOnlineRef = React.useRef<(() => void) | null>(null);
    const dropOnlineRetry = React.useCallback(() => {
        if (settleOnlineRef.current && typeof window !== 'undefined') window.removeEventListener('online', settleOnlineRef.current);
        settleOnlineRef.current = null;
    }, []);
    React.useEffect(() => () => {
        clearTimeout(settleRetryRef.current);
        clearTimeout(settleHoldRef.current);
        dropOnlineRetry();
    }, [dropOnlineRetry]);
    React.useEffect(() => {
        if (!authUserId || settleStartedForRef.current === authUserId) return;
        settleStartedForRef.current = authUserId;
        setClosedTabSaved(null);
        clearTimeout(settleRetryRef.current);
        dropOnlineRetry();
        const owner = authUserId;
        const release = () => {
            clearTimeout(settleHoldRef.current);
            if (ownerRef.current === owner) setSettledFor(owner);
        };
        const holdFor = (ms: number) => {
            clearTimeout(settleHoldRef.current);
            settleHoldRef.current = setTimeout(release, ms);
        };
        const run = async (attempt: number) => {
            holdFor(CLOSED_TAB_HOLD_CAP_MS);
            const local = getRecoverableDraftForUser(owner);
            const measuring = getMeasuringTake();
            const except = [...new Set([
                ...(local?.recoveryState === 'finalized_pending_save' ? [local.sessionId] : []),
                ...(measuring ? [measuring] : []),
            ])];
            const result = await settleClosedTabTakes(except);
            if (ownerRef.current !== owner) return; // the account changed while the answer was in flight
            if (result === null) {
                // Offline or unavailable: nothing was saved and nothing is claimed. Ask once more when the browser is
                // back online; until then the page behaves exactly as it does today.
                release();
                if (attempt + 1 < CLOSED_TAB_MAX_ATTEMPTS && typeof window !== 'undefined') {
                    dropOnlineRetry();
                    const onOnline = () => { settleOnlineRef.current = null; if (ownerRef.current === owner) void run(attempt + 1); };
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
                    setRecoveryDraft((shown) => (shown?.sessionId === draft.sessionId ? null : shown));
                }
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
                settleRetryRef.current = setTimeout(() => { if (ownerRef.current === owner) void run(attempt + 1); }, wait);
                holdFor(wait + CLOSED_TAB_HOLD_CAP_MS);
                return;
            }
            release();
        };
        void run(0);
    }, [authUserId, dropOnlineRetry]);

    const dismissClosedTabSaved = React.useCallback(() => setClosedTabSaved(null), []);

    // Owner-scoped dismissal: clear the draft by its own session id and drop the in-memory projection.
    const dismissRecoveryDraft = React.useCallback((draft: SessionRecoveryDraft) => {
        clearSessionRecoveryDraft(draft.sessionId);
        setRecoveryDraft(null);
    }, []);

    // An interrupted draft's "not saved" waits until this owner's closed-tab settle has answered: its take may be the
    // one the server is saving. A finalized draft is this device's own exact save and shows at once.
    const shownDraft = recoveryDraft?.recoveryState === 'active_interrupted' && settledFor !== authUserId
        ? null
        : recoveryDraft;
    return { recoveryDraft: shownDraft, acknowledgeRecoveryDraft, dismissRecoveryDraft, closedTabSaved, dismissClosedTabSaved };
}
