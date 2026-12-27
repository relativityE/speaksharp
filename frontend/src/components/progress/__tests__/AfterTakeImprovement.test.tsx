import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AfterTakeImprovement } from '../AfterTakeImprovement';
import { SessionImprovement } from '../SessionImprovement';
import { breakdownProblem, openBreakdownInPage, readBreakdownInPage } from '../../../../../tests/live/helpers/rwtSessionImprovementShown';

const load = vi.hoisted(() => vi.fn());
vi.mock('@/services/progress/sessionImprovement', async (original) => ({
    ...await original<typeof import('@/services/progress/sessionImprovement')>(), loadSessionImprovement: load,
}));

const COMPARISON = {
    status: 'comparison', score: 52, outOf: 100, average: 50, points: 2, earlierTakes: 2, skipped: 0, firstSession: false,
    reference: { filler: 50, pace: 50, pause: 50 }, current: { filler: 52, pace: 52, pause: 52 },
};
let client: QueryClient;
const show = (sessionId = 'take-1', ownerId = 'owner-1', reviewed = false) => (
    <QueryClientProvider client={client}><AfterTakeImprovement sessionId={sessionId} ownerId={ownerId} reviewed={reviewed} /></QueryClientProvider>
);
const value = () => screen.getByTestId('after-take-improvement-value');
const detail = () => screen.getByTestId('after-take-improvement-detail');

describe('#51 — Session improvement right after recording', () => {
    beforeEach(() => { vi.useFakeTimers(); load.mockReset(); client = new QueryClient(); });
    afterEach(() => { client.clear(); vi.useRealTimers(); });

    it('shows the score and its points for exactly this take and owner', async () => {
        load.mockResolvedValue(COMPARISON);
        render(show());
        expect(value()).toHaveTextContent('—');
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('52 / 100');
        expect(detail()).toHaveTextContent(/^\+2 pts vs\. your recent average \(50\)$/);
        expect(load.mock.calls).toEqual([['take-1', 'owner-1']]);
    });

    it('stays neutral while the evaluation is still being written, then shows the number', async () => {
        load.mockResolvedValueOnce({ status: 'unavailable' }).mockResolvedValue(COMPARISON);
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(screen.getByTestId('after-take-improvement')).toHaveAttribute('data-state', 'checking');
        expect(detail()).toHaveTextContent('Checking your newest session…');
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(value()).toHaveTextContent('52 / 100');
    });

    it('CR-6: one failed read while the page settles is read again, not reported', async () => {
        load.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(COMPARISON);
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(value()).toHaveTextContent('52 / 100');
    });

    it('NEGATIVE CONTROL: without comparable evidence it gives the reason, never a number, and stops reading', async () => {
        load.mockResolvedValue({ status: 'unavailable' });
        render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(value()).toHaveTextContent(/^—$/);
        expect(detail()).toHaveTextContent('No score for this session. A score needs at least 30 seconds and 75 words, with pace, pauses and fillers measured. Your first scored session sets your baseline.');
        expect(load).toHaveBeenCalledTimes(6);
    });

    it('a first take says its baseline is set; a failed read says so', async () => {
        load.mockResolvedValueOnce({ status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } });
        const { unmount } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('40 / 100');
        expect(detail()).toHaveTextContent(/^First session sets your baseline$/);
        unmount();
        load.mockReset().mockRejectedValue(new Error('offline'));
        render(show('take-2'));
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(load).toHaveBeenCalledTimes(6);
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

    it.each([COMPARISON, { status: 'baseline', score: 40, outOf: 100, firstSession: true, current: { filler: 40, pace: 40, pause: 40 } }])('agrees with the reopened take on Progress: the same score and the same line (%j)', async (result) => {
        load.mockResolvedValue(result);
        const { unmount } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        const now = `${value().textContent} · ${detail().textContent}`;
        unmount();
        render(<QueryClientProvider client={client}><SessionImprovement sessionId="take-1" ownerId="owner-1" history="previous" historyPending={false} /></QueryClientProvider>);
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        const reopened = screen.getByTestId('session-improvement').textContent!;
        expect(reopened).toContain(now);
    });

    it('NEGATIVE CONTROL: the next take never shows the previous take\'s score', async () => {
        load.mockResolvedValueOnce(COMPARISON).mockReturnValue(new Promise(() => {}));
        const { rerender } = render(show());
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(value()).toHaveTextContent('52 / 100');
        rerender(show('take-2'));
        expect(value()).toHaveTextContent(/^—$/);
    });

    describe('PO 2026-12-27: Open Mic transcript points arrive with the AI feedback', () => {
        const delivery = { filler: 100, pace: 100, pause: 100 };
        const measured = { fillers: 0, fillersPerMin: 0, wpm: 140, silencePercent: 12, pausesPerMin: 9 };
        const OF_80 = { status: 'baseline', score: 80, outOf: 80, firstSession: true, current: delivery, measured };
        const OF_100 = { ...OF_80, score: 96, outOf: 100, current: { ...delivery, content: 80 } };
        const settle = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        const note = () => screen.queryByTestId('score-partial-total');

        it('is out of 80 and says why, then out of 100 once the feedback is shown', async () => {
            load.mockResolvedValueOnce(OF_80).mockResolvedValue(OF_100);
            const { rerender } = render(show());
            await settle();
            expect(value()).toHaveTextContent('80 / 80');
            expect(note()).toHaveTextContent('Out of 80: AI feedback has not scored this transcript.');
            rerender(show('take-1', 'owner-1', true));
            await settle();
            expect(value()).toHaveTextContent('96 / 100');
            expect(note()).toBeNull();
            await settle(60_000);
            expect(load).toHaveBeenCalledTimes(2);
        });

        it.each([['80 / 80', OF_80], ['96 / 100', OF_100]])('the nightly reads the points behind %s from the real card, and they add up', async (label, result) => {
            load.mockResolvedValue(result);
            render(show());
            await settle();
            let pressed = false;
            await act(async () => { pressed = openBreakdownInPage('[data-testid="after-take-improvement"]'); await vi.advanceTimersByTimeAsync(10); });
            expect(pressed).toBe(true);
            expect(value()).toHaveTextContent(label);
            const read = readBreakdownInPage();
            expect(breakdownProblem(label, read)).toBeNull();
            expect(breakdownProblem('95 / 100', read)).not.toBeNull();
        });

        it('a read already on its way when the feedback arrives cannot leave the old total on screen', async () => {
            let answerOld: (r: unknown) => void = () => {};
            load.mockReturnValueOnce(new Promise((r) => { answerOld = r; })).mockResolvedValue(OF_100);
            const { rerender } = render(show());
            await settle();
            rerender(show('take-1', 'owner-1', true));
            answerOld(OF_80);
            await settle();
            expect(value()).toHaveTextContent('96 / 100');
        });

        it.each([['the feedback did not score the transcript', () => load.mockResolvedValue(OF_80)], ['the second read fails', () => load.mockRejectedValue(new Error('offline'))]])(
            'NEGATIVE CONTROL: when %s it stays out of 80, with the reason', async (_n, second) => {
                load.mockResolvedValueOnce(OF_80);
                const { rerender } = render(show());
                await settle();
                second();
                rerender(show('take-1', 'owner-1', true));
                await settle(60_000);
                expect(value()).toHaveTextContent('80 / 80');
                expect(note()).toBeVisible();
                expect(detail()).toHaveTextContent('First session sets your baseline');
            });

        it('NEGATIVE CONTROL: a take already reviewed when it appears is read once, and the next take waits for its own feedback', async () => {
            load.mockResolvedValue(OF_100);
            const { rerender } = render(show('take-1', 'owner-1', true));
            await settle();
            rerender(show('take-2', 'owner-1', false));
            await settle();
            expect(load.mock.calls.map(([s]) => s)).toEqual(['take-1', 'take-2']);
        });
    });
});
