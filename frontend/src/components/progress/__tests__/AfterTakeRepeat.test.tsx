import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const loadRepeatOrigin = vi.hoisted(() => vi.fn());
vi.mock('@/services/progress/loadRepeatOrigin', () => ({ loadRepeatOrigin }));
const load = vi.hoisted(() => vi.fn());
vi.mock('@/services/progress/repeatTakeComparison', () => ({ loadRepeatTakeComparison: load }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: { id: 'me' } }) }));
import { clearOpenAttempt, setOpenAttempt } from '@/services/progress/openAttempt';
import { AfterTakeRepeat } from '../RepeatOriginSection';

const ORIGIN = {
    status: 'repeat', sessionId: 'two', originalSessionId: 'one', originalCreatedAt: '2027-01-01T13:21:00.000Z',
    target: { metric: 'clear_delivery', direction: 'maintain', targetValue: 80, units: 'points' }, lifecycle: 'completed', outcome: 'moved',
    repeatResult: { status: 'unavailable' }, comparisons: { pace: null, countedFillers: null, extendedPausesPerMinute: null }, tip: { status: 'unavailable' },
};
const compared = (after: number) => ({ score: { status: 'compared', before: 74, after, outOf: 100, parts: [] }, points: null });
let client: QueryClient;
const show = () => render(
    <QueryClientProvider client={client}><MemoryRouter><AfterTakeRepeat sessionId="two" ownerId="me" /></MemoryRouter></QueryClientProvider>,
);
/** The link is read first and the comparison after it is on screen, so each step gets its own turn. */
const settle = async (ms = 10) => { for (const step of [5, 5, ms]) await act(async () => { await vi.advanceTimersByTimeAsync(step); }); };
const card = () => screen.queryByTestId('after-take-repeat');

describe('what changed, right after recording a repeat', () => {
    beforeEach(() => {
        vi.useFakeTimers(); localStorage.clear(); load.mockReset(); loadRepeatOrigin.mockReset().mockResolvedValue(ORIGIN);
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    });
    afterEach(() => { client.clear(); vi.useRealTimers(); });

    it('names the take it repeats and what changed, for this take and owner', async () => {
        load.mockResolvedValue(compared(99));
        show();
        await settle();
        expect(screen.getByTestId('repeat-origin-link')).toHaveAttribute('href', '/progress/one');
        expect(screen.getByTestId('repeat-score-comparison').textContent).toBe('Score: 74 → 99 out of 100 (+25 pts)');
        expect(loadRepeatOrigin.mock.calls).toEqual([['two', 'me']]);
        expect(load.mock.calls).toEqual([[{ sessionId: 'two', originalSessionId: 'one', ownerId: 'me', compareDelivery: true }]]);
    });

    it('NEGATIVE CONTROL: shows nothing for a take that repeats nothing', async () => {
        loadRepeatOrigin.mockResolvedValue({ status: 'none', sessionId: 'two' });
        show();
        await settle(60_000);
        expect(card()).toBeNull();
        expect(load).not.toHaveBeenCalled();
    });

    it('appears once the link to the earlier take is stored, without a reload', async () => {
        setOpenAttempt({ attemptId: 'a1', userId: 'me', sourceSessionId: 'one' });
        loadRepeatOrigin.mockResolvedValueOnce({ status: 'none', sessionId: 'two' });
        load.mockResolvedValue(compared(99));
        show();
        await settle();
        expect(card()).toBeNull();
        act(() => clearOpenAttempt());
        await settle();
        expect(screen.getByTestId('repeat-score-comparison')).toHaveTextContent('74 → 99');
    });

    it.each([
        ['score', { score: { status: 'not_scored' }, points: null }],
        ['points', { score: { status: 'not_scored' }, points: { status: 'not_checked' } }],
        ['point rows', { score: null, points: { status: 'different_set' } }],
    ])('waits for the %s still being written instead of calling it missing', async (_name, early) => {
        load.mockResolvedValueOnce(early).mockResolvedValue(compared(99));
        show();
        await settle(100);
        expect(card()).not.toHaveTextContent(/not compared|not available/);
        await settle(2_100);
        expect(screen.getByTestId('repeat-score-comparison')).toHaveTextContent('74 → 99');
    });

    it('says what is missing once it stays missing, and stops reading', async () => {
        load.mockResolvedValue({ score: { status: 'not_scored' }, points: null });
        show();
        await settle(60_000);
        expect(screen.getByTestId('repeat-score-comparison').textContent).toBe('Score: not available for both takes.');
        expect(load).toHaveBeenCalledTimes(6);
    });

    it('says so when the two takes were not measured alike and have no points to compare', async () => {
        loadRepeatOrigin.mockResolvedValue({ ...ORIGIN, lifecycle: 'not_comparable', outcome: 'not_comparable', repeatResult: null, comparisons: undefined });
        load.mockResolvedValue({ score: null, points: null });
        show();
        await settle();
        expect(load.mock.calls[0][0]).toMatchObject({ compareDelivery: false });
        expect(screen.getByTestId('repeat-take-not-compared').textContent).toBe('The two takes couldn’t be compared.');
    });

    // Sam, 2027-01-01: the link can land before the evaluation that proves the two takes comparable.
    const UNPAIRED = { ...ORIGIN, comparisons: undefined };
    it('a link that lands before the takes can be paired is read again, and the score then shows', async () => {
        loadRepeatOrigin.mockResolvedValueOnce(UNPAIRED).mockResolvedValueOnce({ status: 'error', sessionId: 'two' });
        load.mockResolvedValue(compared(99));
        show();
        await settle();
        expect(screen.getByTestId('repeat-origin-link')).toBeVisible();
        expect(card()).not.toHaveTextContent(/compared/);
        await settle(2_100);
        // The failed re-read keeps the link.
        expect(screen.getByTestId('repeat-origin-link')).toBeVisible();
        expect(load).not.toHaveBeenCalled();
        await settle(2_100);
        await settle();
        expect(screen.getByTestId('repeat-score-comparison')).toHaveTextContent('74 → 99');
        expect(load.mock.calls).toEqual([[expect.objectContaining({ compareDelivery: true })]]);
        await settle(60_000);
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(3);
    });

    it('a pair that never becomes comparable shows no score, says so, and stops reading', async () => {
        loadRepeatOrigin.mockResolvedValue(UNPAIRED);
        load.mockResolvedValue({ score: null, points: null });
        show();
        await settle(60_000);
        await settle();
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(6);
        expect(load.mock.calls).toEqual([[expect.objectContaining({ compareDelivery: false })]]);
        expect(screen.getByTestId('repeat-take-not-compared').textContent).toBe('The two takes couldn’t be compared.');
    });

    it('different Focus Points on a pair settled late still give no score', async () => {
        loadRepeatOrigin.mockResolvedValueOnce(UNPAIRED);
        load.mockResolvedValue({ score: null, points: { status: 'different_set' } });
        show();
        await settle(2_100);
        await settle(60_000);
        expect(screen.getByTestId('repeat-points-comparison')).toHaveTextContent('Score and points: not compared');
        expect(card()).not.toHaveTextContent(/\d+ → \d+/);
    });

    it('a score that changes with the review is read again', async () => {
        load.mockResolvedValueOnce({ score: { status: 'different_total' }, points: null }).mockResolvedValue(compared(96));
        show();
        await settle();
        expect(screen.getByTestId('repeat-score-comparison').textContent).toBe('Score: not compared, because the two takes have different totals.');
        // What AfterTakeImprovement does when this take's coaching appears.
        await act(async () => { await client.invalidateQueries({ queryKey: ['sessionImprovementV3', 'me', 'two'] }); });
        await settle();
        expect(screen.getByTestId('repeat-score-comparison')).toHaveTextContent('74 → 96');
    });

    it('a failed link read is not reported as "not a repeat", and can be retried', async () => {
        loadRepeatOrigin.mockResolvedValueOnce({ status: 'error', sessionId: 'two' });
        load.mockResolvedValue(compared(99));
        show();
        await settle();
        expect(screen.getByTestId('repeat-origin-error')).toBeVisible();
        fireEvent.click(screen.getByTestId('repeat-origin-retry'));
        await settle();
        expect(screen.getByTestId('repeat-score-comparison')).toHaveTextContent('74 → 99');
    });
});
