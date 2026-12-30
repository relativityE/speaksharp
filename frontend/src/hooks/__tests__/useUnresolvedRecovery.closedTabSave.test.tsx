/**
 * J5.c: on return, the page recovers the owner's takes whose tab closed mid-recording, as interrupted (server:
 * settle_closed_tab_takes, whose answer lists them as `saved`), and says so truthfully. The interrupted draft of a
 * recovered take is cleared and its "No transcript was saved / interrupted before it was saved" banner never shows; a still-recording take is asked about again when the server says its lease
 * lapses (a few times at most, never on a fixed guess); a take its own page may still save is never asked about again;
 * offline or refused, it is asked again once the browser is back online; the take this page is measuring and a finalized
 * draft (this device's own exact save) are excluded; when nothing was saved the honest interrupted banner shows as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useUnresolvedRecovery } from '../useUnresolvedRecovery';
import { getSessionRecoveryDraft, saveSessionRecoveryDraft } from '@/services/sessionRecoveryDraft';
import { settleClosedTabTakes, type ClosedTabSettlement } from '@/lib/storage';
import { setMeasuringTake } from '@/utils/takeCheckpoint';

vi.mock('@/services/SpeechRuntimeController', () => ({
    speechRuntimeController: { rehydrateUnresolvedRecording: vi.fn(), retireRehydratedRecoveryFor: vi.fn() },
}));
vi.mock('@/lib/storage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/storage')>()),
    settleClosedTabTakes: vi.fn(),
}));

const settle = vi.mocked(settleClosedTabTakes);
const answer = (a: Partial<ClosedTabSettlement>): ClosedTabSettlement => ({ saved: [], pending: [], unsaved: [], ...a });
const args = (authUserId: string | null) => ({ authUserId, isListening: false, sessionSaved: false, transcriptContent: '' });
const interrupted = (sessionId: string, userId = 'owner-A') =>
    saveSessionRecoveryDraft({ sessionId, userId, recoveryState: 'active_interrupted', durationSeconds: 15, mode: 'private', metrics: { totalWords: 22 } });

beforeEach(() => { window.localStorage.clear(); settle.mockReset(); setMeasuringTake(null); });
afterEach(() => { vi.useRealTimers(); });

describe('J5.c: the closed tab\'s take is recovered, as interrupted, on return', () => {
    it('a saved take clears its interrupted draft; the "not saved" banner never shows; a truthful notice does', async () => {
        interrupted('take-left');
        settle.mockResolvedValueOnce(answer({ saved: [{ session_id: 'take-left', duration_seconds: 15 }] }));
        const seen: (string | null)[] = [];
        const { result } = renderHook(() => {
            const r = useUnresolvedRecovery(args('owner-A'));
            seen.push(r.recoveryDraft?.recoveryState ?? null);
            return r;
        });
        await waitFor(() => expect(result.current.closedTabSaved).toEqual({ durationSeconds: 15, count: 1 }));
        expect(settle).toHaveBeenCalledWith([]);
        expect(getSessionRecoveryDraft()).toBeNull();
        expect(result.current.recoveryDraft).toBeNull();
        expect(seen).not.toContain('active_interrupted'); // never claimed lost while it was being saved
        act(() => result.current.dismissClosedTabSaved());
        expect(result.current.closedTabSaved).toBeNull();
    });

    it('nothing saved (no checkpoint, or the server does not have the fix): the honest interrupted banner shows', async () => {
        interrupted('take-left');
        settle.mockResolvedValueOnce(answer({ unsaved: [{ session_id: 'take-left', reason: 'no_checkpoint' }] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await waitFor(() => expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted'));
        expect(result.current.closedTabSaved).toBeNull();
        expect(getSessionRecoveryDraft()?.sessionId).toBe('take-left');

        settle.mockResolvedValueOnce(null); // unavailable
        interrupted('take-2', 'owner-B');
        const other = renderHook(() => useUnresolvedRecovery(args('owner-B')));
        await waitFor(() => expect(other.result.current.recoveryDraft?.sessionId).toBe('take-2'));
    });

    it('a still-live take is never forced: asked again when the server says its lease lapses, then saved', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        interrupted('take-left');
        settle
            .mockResolvedValueOnce(answer({ pending: [{ session_id: 'take-left', reason: 'recording', retry_after_ms: 9_000 }] }))
            .mockResolvedValueOnce(answer({ saved: [{ session_id: 'take-left', duration_seconds: 30 }] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
        await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
        expect(settle).toHaveBeenCalledTimes(1);
        expect(result.current.recoveryDraft).toBeNull(); // held while the take may still be saved
        expect(result.current.checkingInterrupted).toBe(true); // but the page already says the take was interrupted
        await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
        await waitFor(() => expect(result.current.closedTabSaved).toEqual({ durationSeconds: 30, count: 1 }));
        expect(result.current.checkingInterrupted).toBe(false);
        expect(settle).toHaveBeenCalledTimes(2);
        expect(getSessionRecoveryDraft()).toBeNull();
    });

    it('follows the server\'s own wait each time, a few times at most; then the honest banner shows', async () => {
        vi.useFakeTimers();
        interrupted('take-left');
        settle.mockResolvedValue(answer({ pending: [{ session_id: 'take-left', reason: 'recording', retry_after_ms: 4_000 }] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); }); // the first answer arrives
        expect(settle).toHaveBeenCalledTimes(1);
        for (const asked of [2, 3, 4]) {
            await act(async () => { await vi.advanceTimersByTimeAsync(3_999); });
            expect(settle).toHaveBeenCalledTimes(asked - 1); // not before the server's own time
            expect(result.current.recoveryDraft).toBeNull(); // held while it may still be saved
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            expect(settle).toHaveBeenCalledTimes(asked);
        }
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(settle).toHaveBeenCalledTimes(4); // bounded: never polls on
        expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted');
        expect(result.current.closedTabSaved).toBeNull();
    });

    it('a take its own page may still save (offline tab) is never asked about again here, and nothing is claimed', async () => {
        vi.useFakeTimers();
        interrupted('take-left');
        settle.mockResolvedValue(answer({ pending: [
            { session_id: 'take-other', reason: 'may_resume', retry_after_ms: 3_900_000 },
            { session_id: 'take-left', reason: 'may_resume', retry_after_ms: 120_000 },
        ] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(settle).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
        expect(settle).toHaveBeenCalledTimes(1); // no polling a take another page may still save
        expect(result.current.closedTabSaved).toBeNull(); // never reported saved
        expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted'); // the honest banner, at once
        expect(getSessionRecoveryDraft()?.sessionId).toBe('take-left');
    });

    it('a recording take and one that may resume: only the recording one is waited for, at the server\'s own time', async () => {
        vi.useFakeTimers();
        settle
            .mockResolvedValueOnce(answer({ pending: [
                { session_id: 'take-offline', reason: 'may_resume', retry_after_ms: 3_900_000 },
                { session_id: 'take-live', reason: 'recording', retry_after_ms: 6_000 },
            ] }))
            .mockResolvedValueOnce(answer({ saved: [{ session_id: 'take-live', duration_seconds: 18 }],
                pending: [{ session_id: 'take-offline', reason: 'may_resume', retry_after_ms: 3_894_000 }] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await act(async () => { await vi.advanceTimersByTimeAsync(5_999); });
        expect(settle).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(settle).toHaveBeenCalledTimes(2);
        expect(result.current.closedTabSaved).toEqual({ durationSeconds: 18, count: 1 });
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
        expect(settle).toHaveBeenCalledTimes(2);
    });

    it('the take this page is measuring is never claimed: it is named in except, with a finalized draft', async () => {
        saveSessionRecoveryDraft({
            sessionId: 'take-final', userId: 'owner-A', recoveryState: 'finalized_pending_save', durationSeconds: 30, mode: 'private',
            metrics: { totalWords: 40, wpm: 170, fillerCounts: {} },
            nextActionSignal: { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 170, comparator: 'above_target', templateVersion: 'rec_v1' },
        });
        setMeasuringTake('take-measuring');
        settle.mockResolvedValueOnce(answer({}));
        renderHook(() => useUnresolvedRecovery({ ...args('owner-A'), transcriptContent: 'on screen' }));
        await waitFor(() => expect(settle).toHaveBeenCalledWith(['take-final', 'take-measuring']));
        settle.mockReset();
        settle.mockResolvedValueOnce(answer({}));
        window.localStorage.clear();
        setMeasuringTake('take-measuring');
        renderHook(() => useUnresolvedRecovery(args('owner-B')));
        await waitFor(() => expect(settle).toHaveBeenCalledWith(['take-measuring']));
    });

    it('a nonsensical wait from the server is capped, never left to hang the page', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        interrupted('take-left');
        settle
            .mockResolvedValueOnce(answer({ pending: [{ session_id: 'take-left', reason: 'recording', retry_after_ms: 3_600_000 }] }))
            .mockResolvedValueOnce(answer({ saved: [{ session_id: 'take-left', duration_seconds: 20 }] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
        await act(async () => { await vi.advanceTimersByTimeAsync(30_100); });
        await waitFor(() => expect(result.current.closedTabSaved).toEqual({ durationSeconds: 20, count: 1 }));
        expect(settle).toHaveBeenCalledTimes(2);
    });

    it('offline: nothing is claimed and the honest banner shows; back online it is asked again and saved', async () => {
        interrupted('take-left');
        settle
            .mockResolvedValueOnce(null) // offline / unavailable
            .mockResolvedValueOnce(answer({ saved: [{ session_id: 'take-left', duration_seconds: 25 }] }));
        const { result } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await waitFor(() => expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted'));
        expect(result.current.closedTabSaved).toBeNull();
        expect(settle).toHaveBeenCalledTimes(1);
        await act(async () => { window.dispatchEvent(new Event('online')); });
        await waitFor(() => expect(result.current.closedTabSaved).toEqual({ durationSeconds: 25, count: 1 }));
        expect(result.current.recoveryDraft).toBeNull();
        expect(getSessionRecoveryDraft()).toBeNull();
        await act(async () => { window.dispatchEvent(new Event('online')); });
        expect(settle).toHaveBeenCalledTimes(2); // asked once per return to online, not on every event
    });

    it('a page that left before the browser came back online asks nothing', async () => {
        interrupted('take-left');
        settle.mockResolvedValueOnce(null);
        const { result, unmount } = renderHook(() => useUnresolvedRecovery(args('owner-A')));
        await waitFor(() => expect(result.current.recoveryDraft?.recoveryState).toBe('active_interrupted'));
        unmount();
        await act(async () => { window.dispatchEvent(new Event('online')); });
        expect(settle).toHaveBeenCalledTimes(1);
    });

    it('a finalized draft (this device\'s own exact save) is excluded by id and still shows at once', async () => {
        saveSessionRecoveryDraft({
            sessionId: 'take-final', userId: 'owner-A', recoveryState: 'finalized_pending_save', durationSeconds: 30, mode: 'private',
            metrics: { totalWords: 40, wpm: 170, fillerCounts: {} },
            nextActionSignal: { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 170, comparator: 'above_target', templateVersion: 'rec_v1' },
        });
        expect(getSessionRecoveryDraft()?.recoveryState).toBe('finalized_pending_save');
        let release: (v: ClosedTabSettlement) => void = () => undefined;
        settle.mockImplementationOnce(() => new Promise((r) => { release = r; }));
        const { result } = renderHook(() => useUnresolvedRecovery({ ...args('owner-A'), transcriptContent: 'on screen' }));
        await waitFor(() => expect(settle).toHaveBeenCalledWith(['take-final']));
        expect(result.current.recoveryDraft?.recoveryState).toBe('finalized_pending_save'); // not held by the settle
        await act(async () => { release(answer({})); });
        expect(getSessionRecoveryDraft()?.sessionId).toBe('take-final');
    });

    it('once per owner, also under Strict Mode and re-renders; an answer for a departed owner is dropped', async () => {
        let release: (v: ClosedTabSettlement) => void = () => undefined;
        settle.mockImplementationOnce(() => new Promise((r) => { release = r; }));
        settle.mockResolvedValue(answer({}));
        interrupted('take-left');
        const { result, rerender } = renderHook((p: ReturnType<typeof args>) => useUnresolvedRecovery(p),
            { initialProps: args('owner-A'), wrapper: StrictMode });
        rerender(args('owner-A'));
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
        rerender(args('owner-B'));
        await act(async () => { release(answer({ saved: [{ session_id: 'take-left', duration_seconds: 15 }] })); });
        expect(result.current.closedTabSaved).toBeNull(); // A's answer is not shown to B
        expect(getSessionRecoveryDraft()?.sessionId).toBe('take-left'); // and B's page did not touch A's draft
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(2)); // B's own settle
    });
});
