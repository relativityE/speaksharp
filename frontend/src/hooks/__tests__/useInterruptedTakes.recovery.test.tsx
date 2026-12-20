import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInterruptedTakes, settleClosedTabTakes, type ClosedTabSettlement, type InterruptedTake } from '@/lib/storage';
import { saveSessionRecoveryDraft } from '@/services/sessionRecoveryDraft';
import { setMeasuringTake } from '@/utils/takeCheckpoint';
import { useInterruptedTakes } from '../useInterruptedTakes';

const auth = vi.hoisted(() => ({ owner: 'owner-A' as string | null }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: auth.owner ? { id: auth.owner } : null }) }));
vi.mock('@/lib/storage', () => ({ getInterruptedTakes: vi.fn(), settleClosedTabTakes: vi.fn() }));

const get = vi.mocked(getInterruptedTakes);
const settle = vi.mocked(settleClosedTabTakes);
const empty = { saved: [], pending: [], unsaved: [] } satisfies ClosedTabSettlement;
const take = { id: 'take-left' } as InterruptedTake;

function openHistory() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return renderHook(() => useInterruptedTakes().takes, {
        wrapper: ({ children }: { children: ReactNode }) => (
            <StrictMode><QueryClientProvider client={client}>{children}</QueryClientProvider></StrictMode>
        ),
    });
}

beforeEach(() => {
    window.localStorage.clear();
    auth.owner = 'owner-A';
    setMeasuringTake(null);
    settle.mockReset();
    get.mockReset().mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

describe('J5.c direct entry to History', () => {
    it('recovers on History without opening the recorder, then refreshes the exact owner list', async () => {
        let finish!: (value: ClosedTabSettlement) => void;
        settle.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
        const { result } = openHistory();
        await waitFor(() => expect(get).toHaveBeenCalledWith('owner-A'));
        expect(settle).toHaveBeenCalledExactlyOnceWith([]);
        expect(result.current).toEqual([]);
        get.mockResolvedValueOnce([take]);
        await act(async () => finish({ ...empty, saved: [{ session_id: 'take-left', duration_seconds: 17 }] }));
        await waitFor(() => expect(result.current).toEqual([take]));
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('restarts an in-flight first list read after settlement and ignores its stale empty response', async () => {
        let finishRead!: (rows: InterruptedTake[]) => void;
        let finishSettle!: (value: ClosedTabSettlement) => void;
        get.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; })).mockResolvedValueOnce([take]);
        settle.mockReturnValueOnce(new Promise((resolve) => { finishSettle = resolve; }));
        const { result } = openHistory();
        await waitFor(() => expect(get).toHaveBeenCalledExactlyOnceWith('owner-A'));

        await act(async () => finishSettle({ ...empty, saved: [{ session_id: 'take-left', duration_seconds: 17 }] }));
        await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
        expect(get).toHaveBeenNthCalledWith(2, 'owner-A');

        await act(async () => finishRead([]));
        await waitFor(() => expect(result.current).toEqual([take]));
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('leaves active and Retry Save takes alone, retries at a live lease deadline, and stops on unmount', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const takeDraft = {
            sessionId: 'take-final', userId: 'owner-A', recoveryState: 'finalized_pending_save' as const,
            durationSeconds: 31, mode: 'private' as const, metrics: { totalWords: 40, wpm: 170, fillerCounts: {} },
            nextActionSignal: { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 170,
                comparator: 'above_target', templateVersion: 'rec_v1' } as const,
        };
        saveSessionRecoveryDraft(takeDraft);
        setMeasuringTake('take-live');
        settle.mockResolvedValue({ ...empty, pending: [
            { session_id: 'take-left', reason: 'recording', retry_after_ms: 4000 },
            { session_id: 'take-offline', reason: 'may_resume', retry_after_ms: 120_000 },
        ] });
        const p = openHistory();
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(settle).toHaveBeenCalledExactlyOnceWith(['take-final', 'take-live']);
        await act(async () => { await vi.advanceTimersByTimeAsync(3900); });
        expect(settle).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(settle).toHaveBeenCalledTimes(2);
        p.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
        expect(settle).toHaveBeenCalledTimes(2);
    });

    it('does not start a new settlement when opening the detail of an already saved session', async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        renderHook(() => useInterruptedTakes(false), {
            wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
        });
        await waitFor(() => expect(get).toHaveBeenCalledWith('owner-A'));
        expect(settle).not.toHaveBeenCalled();
    });

    it('does not read or settle anything for a signed-out visitor', async () => {
        auth.owner = null;
        openHistory();
        await act(async () => {});
        expect(settle).not.toHaveBeenCalled();
        expect(get).not.toHaveBeenCalled();
    });
});
