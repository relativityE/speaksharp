import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: { id: 'me' } }) }));
const loadRepeatOrigin = vi.fn();
vi.mock('@/services/progress/loadRepeatOrigin', () => ({ loadRepeatOrigin: (...a: unknown[]) => loadRepeatOrigin(...a) }));
const load = vi.fn();
vi.mock('@/services/progress/repeatTakeComparison', () => ({ loadRepeatTakeComparison: (...a: unknown[]) => load(...a) }));
import { RepeatOriginSection } from '../RepeatOriginSection';

const MEASURED = { pace: { before: 128, after: 141 }, countedFillers: { before: 4, after: 0 }, extendedPausesPerMinute: null };
const origin = (over: object = {}) => ({
    status: 'repeat', sessionId: 'two', originalSessionId: 'one', originalCreatedAt: '2027-01-01T13:21:00.000Z',
    target: { metric: 'filler_rate', direction: 'decrease', targetValue: 2, units: 'percent of words' }, lifecycle: 'completed', outcome: 'moved',
    repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: 4, after: 0 },
    comparisons: MEASURED, tip: { status: 'unavailable' }, ...over,
});
const PARTS = [
    { metric: 'filler', before: 9, after: 30, max: 30 }, { metric: 'pause', before: 24, after: 25, max: 25, rounding: true },
    { metric: 'pace', before: 25, after: 24, max: 25 }, { metric: 'content', before: 20, after: 20, max: 20 }];
const show = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><RepeatOriginSection sessionId="two" /></MemoryRouter>
    </QueryClientProvider>,
);
beforeEach(() => { loadRepeatOrigin.mockReset().mockResolvedValue(origin()); load.mockReset(); localStorage.clear(); });

describe('what changed from the take this one repeats', () => {
    it('shows the score, the points made, and the point missed before and made this time', async () => {
        load.mockResolvedValue({
            score: { status: 'compared', before: 74, after: 99, outOf: 100, parts: PARTS },
            points: { status: 'compared', before: 3, after: 4, total: 4, changes: [{ before: 'missed', after: 'made', labels: ['Ask for the pilot'] }] },
        });
        show();
        expect((await screen.findByTestId('repeat-score-comparison')).textContent).toBe('Score: 74 → 99 out of 100 (+25 pts)');
        expect(screen.getAllByTestId('repeat-score-part').map(part => [part.textContent, part.querySelector('svg') !== null])).toEqual([
            ['Filler words: 9 → 30 of 30 (+21 pts)', true], ['Pauses: 24 → 25 of 25 (rounding)', false],
            ['Pace: 25 → 24 of 25 (−1 pt)', true], ['Transcript: 20 → 20 of 20 (no change)', false]]);
        expect(screen.getByTestId('repeat-points-comparison').textContent).toBe('Points made: 3 of 4 → 4 of 4');
        expect(screen.getByTestId('repeat-point-change')).toHaveTextContent('Missed before, made this time: “Ask for the pilot”');
        expect(screen.getByTestId('repeat-point-change')).toHaveAttribute('data-better', 'true');
        expect(load).toHaveBeenCalledWith({ sessionId: 'two', originalSessionId: 'one', ownerId: 'me', compareDelivery: true });
    });

    it('shows a worse take as worse', async () => {
        load.mockResolvedValue({
            score: { status: 'compared', before: 80, after: 79, outOf: 100, parts: [] },
            points: { status: 'compared', before: 1, after: 0, total: 3, changes: [
                { before: 'made', after: 'missed', labels: ['A'] }, { before: 'missed', after: 'missed', labels: ['B', 'C'] }] },
        });
        show();
        expect((await screen.findByTestId('repeat-score-comparison')).textContent).toBe('Score: 80 → 79 out of 100 (−1 pt)');
        const changes = screen.getAllByTestId('repeat-point-change');
        expect(changes.map(change => change.textContent)).toEqual(['Made before, missed this time: “A”', 'Still missing: “B”, “C”']);
        expect(changes.every(change => change.dataset.better === 'false')).toBe(true);
    });

    it('says so when the score did not move', async () => {
        load.mockResolvedValue({ score: { status: 'compared', before: 80, after: 80, outOf: 100, parts: [] }, points: null });
        show();
        expect((await screen.findByTestId('repeat-score-comparison')).textContent).toBe('Score: 80 → 80 out of 100 (no change)');
        expect(screen.queryByTestId('repeat-points-comparison')).toBeNull();
    });

    it.each([
        ['different_total', 'Score: not compared, because the two takes have different totals.'],
        ['not_scored', 'Score: not available for both takes.'],
    ])('gives the reason, and no number, when scores are not compared: %s', async (status, copy) => {
        load.mockResolvedValue({ score: { status }, points: { status: 'not_checked' } });
        show();
        expect((await screen.findByTestId('repeat-score-comparison')).textContent).toBe(copy);
        expect(screen.getByTestId('repeat-points-comparison').textContent).toBe('Points: not compared, because they weren’t all checked in both takes.');
        expect(screen.queryByTestId('repeat-point-change')).toBeNull();
    });

    it('says why, with no number at all, when the two takes did not use one proven point set', async () => {
        load.mockResolvedValue({ score: null, points: { status: 'different_set' } });
        show();
        expect((await screen.findByTestId('repeat-take-comparison')).textContent)
            .toBe('What changedScore and points: not compared, because we couldn’t confirm both takes used the same Focus Points.');
    });

    it.each([
        ['the pair was not comparable', { lifecycle: 'not_comparable', outcome: null, repeatResult: null, comparisons: undefined }],
        ['fillers were counted another way', { comparisons: { ...MEASURED, countedFillers: null, fillerMethodDiffers: true } }],
    ])('asks for no score comparison when %s', async (_case, over) => {
        loadRepeatOrigin.mockResolvedValue(origin(over));
        load.mockResolvedValue({ score: null, points: null });
        show();
        await waitFor(() => expect(load).toHaveBeenCalledWith(expect.objectContaining({ compareDelivery: false })));
        expect(await screen.findByTestId('repeat-origin-link')).toBeInTheDocument();
        expect(screen.queryByTestId('repeat-take-comparison')).toBeNull();
    });

    it('a failed read says so and can be tried again, and the rest of the block stays', async () => {
        load.mockRejectedValueOnce(new Error('x')).mockResolvedValue({ score: { status: 'compared', before: 74, after: 99, outOf: 100, parts: PARTS }, points: null });
        show();
        expect(await screen.findByTestId('repeat-take-comparison-error')).toHaveTextContent('The two takes couldn’t be compared.');
        expect(screen.getByTestId('repeat-pace-comparison')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('repeat-score-comparison')).toBeInTheDocument();
    });

    it('a session that repeats nothing compares nothing', async () => {
        loadRepeatOrigin.mockResolvedValue({ status: 'none', sessionId: 'two' });
        show();
        await waitFor(() => expect(loadRepeatOrigin).toHaveBeenCalled());
        expect(load).not.toHaveBeenCalled();
    });
});
