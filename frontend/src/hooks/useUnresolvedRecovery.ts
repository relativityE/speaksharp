import React from 'react';
import { useSessionStore } from '@/stores/useSessionStore';
import {
    clearSessionRecoveryDraft,
    getRecoverableDraftForUser,
    type SessionRecoveryDraft,
} from '@/services/sessionRecoveryDraft';
import { useClosedTabSettlement } from './useClosedTabSettlement';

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
    /** Between Stop and the save's answer this take's own draft has no outcome to report yet. Any other draft still does. */
    const finishingSessionId = useSessionStore((s) => (s.isTranscriptFinalizing || s.runtimeState === 'STOPPING')
        && authUserId !== null && s.finishingTake?.ownerId === authUserId ? s.finishingTake.sessionId : null);
    const { closedTabSaved, dismissClosedTabSaved, settledFor } = useClosedTabSettlement(authUserId, (_owner, ids) => {
        setRecoveryDraft((shown) => (shown?.recoveryState === 'active_interrupted' && ids.includes(shown.sessionId) ? null : shown));
    });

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
        const owned = getRecoverableDraftForUser(authUserId);
        const draft = owned?.sessionId === finishingSessionId ? null : owned;
        setRecoveryDraft(draft);
        if (!draft || transcriptContent.trim()) return;
        // A1-2: after a reload the transcript is always empty (#1306), so an interrupted take used to be acknowledged
        // straight away: its report went to the STT status slot, which engine warm-up overwrites at once, and the draft
        // was deleted — the take vanished without a word. Keep it for the persistent banner until the person dismisses it.
        if (draft.recoveryState === 'active_interrupted') return;
        acknowledgeRecoveryDraft(draft);
    }, [isListening, sessionSaved, finishingSessionId, acknowledgeRecoveryDraft, transcriptContent, authUserId]);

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

    // Owner-scoped dismissal: clear the draft by its own session id and drop the in-memory projection.
    const dismissRecoveryDraft = React.useCallback((draft: SessionRecoveryDraft) => {
        clearSessionRecoveryDraft(draft.sessionId);
        setRecoveryDraft(null);
    }, []);

    // An interrupted draft's "not saved" waits until this owner's closed-tab settle has answered: its take may be the
    // one the server is saving. A finalized draft is this device's own exact save and shows at once.
    // Until then the page says the take was interrupted and is being checked, so a refresh is never met with silence.
    const checkingInterrupted = recoveryDraft?.recoveryState === 'active_interrupted' && settledFor !== authUserId;
    return { recoveryDraft: checkingInterrupted ? null : recoveryDraft, checkingInterrupted, acknowledgeRecoveryDraft, dismissRecoveryDraft, closedTabSaved, dismissClosedTabSaved };
}
