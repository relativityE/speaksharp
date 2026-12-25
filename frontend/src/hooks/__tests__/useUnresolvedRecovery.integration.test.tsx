import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useUnresolvedRecovery } from '../useUnresolvedRecovery';
import {
    saveSessionRecoveryDraft,
    getSessionRecoveryDraft,
    type SessionRecoveryDraft,
} from '@/services/sessionRecoveryDraft';
import { useSessionStore } from '@/stores/useSessionStore';

// #1033 Part-2b A5/A6 integration. Real draft store (localStorage) + real session store; the
// controller's rehydration primitive is spied so we can assert it is invoked exactly once, for the
// right owner, and never for a foreign/ownerless draft.
//
// Model note: when the visible transcript is EMPTY the hook AUTO-ACKNOWLEDGES the owned draft (and the
// banner state clears); when a transcript is already on screen it KEEPS the draft for a manual
// restore/dismiss banner. Tests set transcriptContent accordingly.
const rehydrate = vi.fn();
const retire = vi.fn();
vi.mock('@/services/SpeechRuntimeController', () => ({
    speechRuntimeController: {
        rehydrateUnresolvedRecording: (uid: string) => rehydrate(uid),
        // #1476: an account change retires the departing owner's rehydrated state (its durable draft stays).
        retireRehydratedRecoveryFor: (uid: string) => retire(uid),
    },
}));

// J5.c: the page's closed-tab settle answers "nothing of this owner's was saved from a closed tab". An interrupted
// banner waits for that answer (its take may be the one being saved), so the banner assertions wait for it too.
vi.mock('@/lib/storage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/storage')>()),
    settleClosedTabTakes: vi.fn(async () => ({ saved: [], pending: [], unsaved: [] })),
}));

const USER_A = 'user-A';
const USER_B = 'user-B';
// #1306: content-free finalized draft (metrics + next action, NO transcript).
const seed = (userId: string | undefined, sessionId: string) =>
    saveSessionRecoveryDraft({ sessionId, userId, recoveryState: 'finalized_pending_save', durationSeconds: 30, mode: 'private', metrics: { totalWords: 40 } });
const fullDraft = (userId: string, sessionId: string): SessionRecoveryDraft =>
    ({ sessionId, userId, recoveryState: 'finalized_pending_save', durationSeconds: 1, mode: 'private', metrics: { totalWords: 1 }, nextActionSignal: null, savedAt: new Date(0).toISOString() });

const args = (over: Partial<Parameters<typeof useUnresolvedRecovery>[0]>) => ({
    authUserId: null, isListening: false, sessionSaved: false, transcriptContent: '', ...over,
});

// #1306: recovery is content-free — restore surfaces a STATUS (never rehydrates transcript). Spy on setSTTStatus.
let statusSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    window.localStorage.clear();
    rehydrate.mockClear();
    statusSpy = vi.spyOn(useSessionStore.getState(), 'setSTTStatus');
});
afterEach(() => { vi.restoreAllMocks(); });

describe('#1033 A5/A6 — same-user recovery + cross-account isolation (integration)', () => {
    it('1. same-user reload surfaces the owned draft (no transcript, nothing restored) and rehydrates', async () => {
        // `seed` names finalized but carries no next action, so storage keeps it as INTERRUPTED — the reload case.
        seed(USER_A, 'sess-A');
        const { result } = renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_A })));
        // A1-2 (PO option A, 10-25): an interrupted take is reported by the persistent banner until dismissed — no
        // auto-acknowledgement into the STT status slot, which warm-up overwrote before anyone could read it.
        await waitFor(() => expect(result.current.recoveryDraft?.sessionId).toBe('sess-A'));
        expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted');
        expect(statusSpy).not.toHaveBeenCalled();
        await waitFor(() => expect(rehydrate).toHaveBeenCalledWith(USER_A));
    });

    it('1a. A1-2: after a reload an owned INTERRUPTED draft is kept for the banner — not acknowledged into a status or deleted', async () => {
        saveSessionRecoveryDraft({ sessionId: 'sess-I', userId: USER_A, recoveryState: 'active_interrupted', durationSeconds: 12, mode: 'private', metrics: { totalWords: 9 } });
        const { result } = renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_A })));
        await waitFor(() => expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted'));
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-I');
        expect(statusSpy).not.toHaveBeenCalled();

        act(() => result.current.dismissRecoveryDraft(result.current.recoveryDraft!));
        expect(result.current.recoveryDraft).toBeNull();
        expect(getSessionRecoveryDraft()).toBeNull();
    });

    it('1b. with a transcript already on screen the owned draft is KEPT for the manual dismiss banner', async () => {
        seed(USER_A, 'sess-A');
        const { result } = renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_A, transcriptContent: 'on screen' })));
        await waitFor(() => expect(result.current.recoveryDraft?.sessionId).toBe('sess-A'));
        expect(statusSpy).not.toHaveBeenCalled(); // not auto-acknowledged while visible text exists
    });

    it('2. React Strict Mode / re-renders rehydrate EXACTLY ONCE', async () => {
        seed(USER_A, 'sess-A');
        const { rerender } = renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_A })), { wrapper: StrictMode });
        rerender(); rerender();
        await waitFor(() => expect(rehydrate).toHaveBeenCalledTimes(1));
    });

    it('3. rehydration reuses the authenticated owner identity (no foreign id)', async () => {
        seed(USER_A, 'sess-A');
        renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_A })));
        await waitFor(() => expect(rehydrate).toHaveBeenCalledTimes(1));
        expect(rehydrate.mock.calls[0][0]).toBe(USER_A);
    });

    it('4./5. a FOREIGN draft is never surfaced, restored, rehydrated, or actionable for the current user', async () => {
        seed(USER_A, 'sess-A'); // owned by A
        const { result } = renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_B, transcriptContent: 'on screen' })));
        expect(result.current.recoveryDraft).toBeNull();
        expect(statusSpy).not.toHaveBeenCalled();
        // rehydrate is scoped to B (who has no draft); the controller primitive is a no-op for B, and it
        // is NEVER called with A's identity.
        await waitFor(() => expect(rehydrate).toHaveBeenCalledWith(USER_B));
        expect(rehydrate.mock.calls.every(c => c[0] !== USER_A)).toBe(true);
    });

    it('6. user B saving does NOT delete user A\'s durable draft', () => {
        seed(USER_A, 'sess-A');
        renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_B, sessionSaved: true })));
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-A');
    });

    it('7. an OWNERLESS legacy draft is neither adopted nor auto-cleared', () => {
        seed(undefined, 'sess-legacy');
        const { result, rerender } = renderHook(
            (p: Parameters<typeof useUnresolvedRecovery>[0]) => useUnresolvedRecovery(p),
            { initialProps: args({ authUserId: USER_A, transcriptContent: 'on screen' }) },
        );
        expect(result.current.recoveryDraft).toBeNull();
        expect(statusSpy).not.toHaveBeenCalled();
        rerender(args({ authUserId: USER_A, sessionSaved: true }));
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-legacy');
    });

    it('8. no authenticated owner => no read, no restore, no rehydrate, no delete', () => {
        seed(USER_A, 'sess-A');
        const { result, rerender } = renderHook(
            (p: Parameters<typeof useUnresolvedRecovery>[0]) => useUnresolvedRecovery(p),
            { initialProps: args({ authUserId: null, transcriptContent: 'on screen' }) },
        );
        expect(result.current.recoveryDraft).toBeNull();
        expect(rehydrate).not.toHaveBeenCalled();
        expect(statusSpy).not.toHaveBeenCalled();
        rerender(args({ authUserId: null, sessionSaved: true }));
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-A');
    });

    it('9./10. account switch A->B isolates in-memory state but keeps A\'s durable draft; returning as A rehydrates again', async () => {
        seed(USER_A, 'sess-A');
        const { result, rerender } = renderHook(
            (p: Parameters<typeof useUnresolvedRecovery>[0]) => useUnresolvedRecovery(p),
            { initialProps: args({ authUserId: USER_A, transcriptContent: 'on screen' }) },
        );
        await waitFor(() => expect(result.current.recoveryDraft?.sessionId).toBe('sess-A'));
        await waitFor(() => expect(rehydrate).toHaveBeenCalledTimes(1));

        await act(async () => { rerender(args({ authUserId: USER_B, transcriptContent: 'on screen' })); });
        expect(result.current.recoveryDraft).toBeNull();               // A's projection dropped
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-A');    // A's durable draft retained

        rehydrate.mockClear();
        await act(async () => { rerender(args({ authUserId: USER_A, transcriptContent: 'on screen' })); });
        expect(rehydrate.mock.calls.some(c => c[0] === USER_A)).toBe(true); // A can rehydrate again
    });

    it('prop-wiring: exposes restore + dismiss; dismiss clears the OWNED draft by its own session id', () => {
        seed(USER_A, 'sess-A');
        const { result } = renderHook(() => useUnresolvedRecovery(args({ authUserId: USER_A, transcriptContent: 'on screen' })));
        // #1360: renamed from `restoreRecoveryDraft`. It never restored anything — it clears the draft
        // and reports what survived — and the old name told every reader of this file otherwise.
        expect(typeof result.current.acknowledgeRecoveryDraft).toBe('function');
        expect(typeof result.current.dismissRecoveryDraft).toBe('function');
        act(() => result.current.dismissRecoveryDraft(fullDraft(USER_A, 'sess-A')));
        expect(getSessionRecoveryDraft()).toBeNull();
    });
});

describe('a take this page just stopped is still being saved (local walk, 2026-12-25)', () => {
    type P = Parameters<typeof useUnresolvedRecovery>[0];
    const NEXT = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 170, comparator: 'above_target', templateVersion: 'rec_v1' } as const;
    const draftOf = (userId: string, sessionId: string, recoveryState: SessionRecoveryDraft['recoveryState']) => saveSessionRecoveryDraft({
        sessionId, userId, recoveryState, durationSeconds: 30, mode: 'private',
        metrics: { totalWords: 40, clarityScore: 80, wpm: 170, fillerCounts: {}, pauseMetrics: {} }, nextActionSignal: NEXT,
    });
    const finishing = { finishingTake: { sessionId: 'sess-now', ownerId: USER_A }, isTranscriptFinalizing: true };
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    /** USER_A records, then stops: exactly what the page and the runtime do, with the save still unanswered. */
    const stopped = async (during: Partial<ReturnType<typeof useSessionStore.getState>> = finishing) => {
        const hook = renderHook((p: P) => useUnresolvedRecovery(p), { initialProps: args({ authUserId: USER_A, isListening: true }) });
        await settle();
        act(() => useSessionStore.setState(during));
        return hook;
    };
    afterEach(() => { useSessionStore.setState({ isTranscriptFinalizing: false, finishingTake: null, runtimeState: 'IDLE' }); });

    it.each([
        ['finalizing its transcript', 'active_interrupted', finishing],
        ['stopping', 'active_interrupted', { ...finishing, isTranscriptFinalizing: false, runtimeState: 'STOPPING' }],
        ['sending its finished measurements', 'finalized_pending_save', finishing],
    ] as const)('while it is %s its own draft is never reported, and a saved take ends with no notice', async (_name, recoveryState, during) => {
        const { result, rerender } = await stopped(during);
        draftOf(USER_A, 'sess-now', recoveryState);
        // Both with words on screen and after the transcript is cleared, when a finalized draft reports itself by status.
        for (const transcriptContent of ['words', '']) {
            rerender(args({ authUserId: USER_A, transcriptContent }));
            await settle();
            expect(result.current.recoveryDraft).toBeNull();
        }
        rerender(args({ authUserId: USER_A, sessionSaved: true }));
        act(() => useSessionStore.setState({ isTranscriptFinalizing: false, runtimeState: 'READY' }));
        expect(result.current.recoveryDraft).toBeNull();
        expect(statusSpy).not.toHaveBeenCalled();
        expect(getSessionRecoveryDraft()).toBeNull();
    });

    it.each(['active_interrupted', 'finalized_pending_save'] as const)('once the save ends unconfirmed, its %s draft is reported at once', async (recoveryState) => {
        const { result, rerender } = await stopped();
        draftOf(USER_A, 'sess-now', recoveryState);
        rerender(args({ authUserId: USER_A, transcriptContent: 'words' }));
        await settle();
        expect(result.current.recoveryDraft).toBeNull();
        act(() => useSessionStore.setState({ isTranscriptFinalizing: false, runtimeState: 'READY' }));
        expect(result.current.recoveryDraft).toMatchObject({ sessionId: 'sess-now', recoveryState });
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-now');
    });

    it.each(['active_interrupted', 'finalized_pending_save'] as const)('a DIFFERENT take of the same account still reports its %s draft meanwhile', async (recoveryState) => {
        const { result, rerender } = await stopped();
        draftOf(USER_A, 'sess-earlier', recoveryState);
        rerender(args({ authUserId: USER_A, transcriptContent: 'words' }));
        await waitFor(() => expect(result.current.recoveryDraft).toMatchObject({ sessionId: 'sess-earlier', recoveryState }));
    });

    it('an account that signs in while the previous one is still saving sees its OWN draft, and the other one is kept', async () => {
        const { result, rerender } = await stopped();
        draftOf(USER_B, 'sess-B', 'active_interrupted');
        rerender(args({ authUserId: null, transcriptContent: 'words' })); // signed out in between, as the app does
        await settle();
        rerender(args({ authUserId: USER_B, transcriptContent: 'words' }));
        await waitFor(() => expect(result.current.recoveryDraft?.sessionId).toBe('sess-B'));
        rerender(args({ authUserId: USER_A, transcriptContent: 'words' }));
        await settle();
        expect(result.current.recoveryDraft).toBeNull();
        expect(getSessionRecoveryDraft()?.sessionId).toBe('sess-B');
    });
});
