import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AfterTakeImprovement } from '../AfterTakeImprovement';
import { SessionImprovement } from '../SessionImprovement';

const load = vi.hoisted(() => vi.fn());
vi.mock('@/services/progress/sessionImprovement', async (original) => ({
    ...await original<typeof import('@/services/progress/sessionImprovement')>(), loadSessionImprovement: load,
}));

const COMPARISON = {
    status: 'comparison', before: 50, after: 52.1, percent: 4.2, latestTakes: 3, priorTakes: 2,
    reference: { filler: 50, pace: 50, pause: 50 }, current: { filler: 52, pace: 52, pause: 52 },
};
let client: QueryClient;
const show = (sessionId = 'take-1', ownerId = 'owner-1') => (
    <QueryClientProvider client={client}><AfterTakeImprovement sessionId={sessionId} ownerId={ownerId} /></QueryClientProvider>
);
const value = () => screen.getByTestId('after-take-improvement-value');
const detail = () => screen.getByTestId('after-take-improvement-detail');

describe('#51 — Session improvement right after recording', () => {
    beforeEach(() => { vi.useFakeTimers(); load.mockReset(); client = new QueryClient(); });
    afterEach(() => { client.clear(); vi.useRealTimers(); });

    it('shows the comparison percent for exactly this take and owner', async () => {
        load.mockResolvedValue(COMPARISON);
        render(show());
        expect(value()).toHaveTextContent('—');
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('+4.2%');
        expect(detail()).toHaveTextContent('Recent comparable sessions vs the preceding rolling window.');
        expect(load.mock.calls).toEqual([['take-1', 'owner-1']]);
    });

    it('stays neutral while the evaluation is still being written, then shows the number', async () => {
        load.mockResolvedValueOnce({ status: 'unavailable' }).mockResolvedValue(COMPARISON);
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(screen.getByTestId('after-take-improvement')).toHaveAttribute('data-state', 'checking');
        expect(detail()).toHaveTextContent('Checking your newest session…');
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(value()).toHaveTextContent('+4.2%');
    });

    it('NEGATIVE CONTROL: without comparable evidence it gives the reason, never a number, and stops reading', async () => {
        load.mockResolvedValue({ status: 'unavailable' });
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(value()).toHaveTextContent(/^—$/);
        expect(detail()).toHaveTextContent('Needs two comparable saved takes with pace, pauses and fillers measured.');
        expect(load).toHaveBeenCalledTimes(6);
    });

    it('a first take says its baseline is set; a failed read says so', async () => {
        load.mockResolvedValueOnce({ status: 'baseline' });
        const { unmount } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(detail()).toHaveTextContent('Baseline established. Record another comparable take to see a change.');
        unmount();
        load.mockRejectedValueOnce(new Error('offline'));
        render(show('take-2'));
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent(/^—$/);
        expect(detail()).toHaveTextContent('Session improvement couldn’t load. You can see it in Progress.');
    });

    it.each([['take', 'take-2', 'owner-1'], ['owner', 'take-1', 'owner-2']])('NEGATIVE CONTROL: a change of %s stops the earlier re-reading', async (_n, sessionId, ownerId) => {
        load.mockResolvedValue({ status: 'unavailable' });
        const { rerender } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        rerender(show(sessionId, ownerId));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(load.mock.calls.filter(([s, o]) => s === 'take-1' && o === 'owner-1')).toHaveLength(1);
    });

    it.each([COMPARISON, { status: 'baseline' }])('agrees with the reopened take on Progress: the same percent, or none on either (%j)', async (result) => {
        load.mockResolvedValue(result);
        const { unmount } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        const now = value().textContent!;
        unmount();
        render(<QueryClientProvider client={client}><SessionImprovement sessionId="take-1" ownerId="owner-1" history="previous" historyPending={false} /></QueryClientProvider>);
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        const reopened = screen.getByTestId('session-improvement').textContent!;
        expect(/[+-]?\d+(?:\.\d+)?%/.exec(reopened)?.[0] ?? '—').toBe(now);
    });

    it('NEGATIVE CONTROL: the next take never shows the previous take\'s percent', async () => {
        load.mockResolvedValueOnce(COMPARISON).mockReturnValue(new Promise(() => {}));
        const { rerender } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('+4.2%');
        rerender(show('take-2'));
        expect(value()).toHaveTextContent(/^—$/);
    });
});
