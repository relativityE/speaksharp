import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import React from 'react';

let authUserId: string | null = 'user-1';
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: authUserId ? { id: authUserId } : null }) }));
const loadRepeatOrigin = vi.fn();
vi.mock('@/services/progress/loadRepeatOrigin', () => ({ loadRepeatOrigin: (...a: unknown[]) => loadRepeatOrigin(...a) }));
import { RepeatOriginSection } from '../RepeatOriginSection';
import { clearOpenAttemptIfMatches, setOpenAttempt } from '@/services/progress/openAttempt';
import { formatOriginalSessionLabel } from '../repeatOutcomeCopy';

const ORIGINAL_AT = '2025-01-17T14:00:00.000Z';
const TARGET = { metric: 'filler_rate', direction: 'decrease', targetValue: 2, units: 'percent of words' } as const;
const repeat = (over: Record<string, unknown> = {}) => ({
    status: 'repeat', sessionId: 'B', originalSessionId: 'A', originalCreatedAt: ORIGINAL_AT, target: TARGET,
    lifecycle: 'completed', outcome: 'moved',
    repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: (4 / 245) * 100, after: 0.8 },
    tip: { status: 'unavailable' },
    ...over,
});

function renderSection(sessionId = 'B') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter><RepeatOriginSection sessionId={sessionId} /></MemoryRouter>
        </QueryClientProvider>,
    );
}

const FORBIDDEN = /improv|reached|caused|because of|met the/i;

beforeEach(() => {
    authUserId = 'user-1';
    loadRepeatOrigin.mockReset();
    localStorage.clear();
});

describe('outcome 4 RepeatOriginSection', () => {
    it('completed with readable values: link to the original, before → after, outcome, delivery-only line', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat());
        renderSection();
        const link = await screen.findByTestId('repeat-origin-link');
        expect(loadRepeatOrigin).toHaveBeenCalledWith('B', 'user-1');
        expect(link).toHaveTextContent(`Repeat of your ${formatOriginalSessionLabel(ORIGINAL_AT)} session`);
        expect(link).toHaveAttribute('href', '/progress/A');
        expect(screen.getByTestId('repeat-origin-values'))
            .toHaveTextContent('Filler rate: 1.6 → 0.8 percent of words (original session → this repeat).');
        expect(screen.getByTestId('repeat-origin-outcome'))
            .toHaveTextContent('Filler rate was lower on the repeat than in the original session.');
        expect(screen.getByTestId('repeat-origin-scope'))
            .toHaveTextContent('This comparison measures delivery, not whether the coaching tip was followed.');
        expect(screen.getByTestId('repeat-origin')).not.toHaveTextContent(FORBIDDEN);
    });

    const MEASURED = { pace: { before:128.4, after:140.6 }, countedFillers: { before:1.6, after:0.8 }, extendedPausesPerMinute: { before:2, after:1 } };
    it('#1818: fillers counted in different ways: says so, keeps pace and pauses, and names no filler change', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ repeatResult: { status: 'unavailable', legacyConflict: true, fillerMethodDiffers: true },
            comparisons: { ...MEASURED, countedFillers: null, fillerMethodDiffers: true } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-values')).toHaveTextContent('Fillers were counted in a different way in these two sessions, so they aren’t compared.');
        expect(screen.getByTestId('repeat-filler-comparison')).toHaveTextContent('Fillers were counted in a different way');
        expect(screen.getByTestId('repeat-pace-comparison')).toHaveTextContent('128 → 141');
        expect(screen.getByTestId('repeat-pause-comparison')).toHaveTextContent('2.0 → 1.0');
        expect(screen.queryByTestId('repeat-origin-outcome')).toBeNull();
        expect(screen.queryByTestId('repeat-origin-target')).toBeNull();
    });

    // PO/Sam 2026-12-24: the saved practice target, then pace, pauses and fillers. No clarity, and "like" is no filler.
    it('CASUALTY: shows the saved practice target and the measured pace and pauses, never clarity or "like"', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ comparisons: MEASURED }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-target')).toHaveTextContent('Practice target: Filler rate, decrease toward 2 percent of words.');
        expect(screen.getByTestId('repeat-pace-comparison')).toHaveTextContent('Pace: 128 → 141 words per minute');
        expect(screen.getByTestId('repeat-pause-comparison')).toHaveTextContent('Long pauses: 2.0 → 1.0 per minute');
        // Its values are already on the target line above.
        expect(screen.queryByTestId('repeat-filler-comparison')).toBeNull();
        expect(screen.queryByTestId('repeat-clarity-comparison')).toBeNull();
        expect(screen.getByTestId('repeat-origin').textContent ?? '').not.toMatch(/clarity|like/i);
        expect(screen.getByTestId('repeat-delivery-comparisons')).not.toHaveTextContent(FORBIDDEN);
    });

    it('distinguishes missing pause data from zero', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({
            comparisons: { pace: null, countedFillers: null, extendedPausesPerMinute: null },
        }));
        renderSection();
        expect(await screen.findByTestId('repeat-pause-comparison')).toHaveTextContent('Not enough measured pause data to compare.');
        expect(screen.getByTestId('repeat-pace-comparison')).toHaveTextContent('Pace: Not measured in both takes.');
    });

    it('a pace target: fillers are compared below it on the four counted words, and pace is not repeated', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ comparisons: MEASURED,
            target: { metric: 'pace', direction: 'increase', targetValue: 130, units: 'wpm' },
            repeatResult: { status: 'available', metric: 'pace', direction: 'increase', units: 'wpm', before: 128.4, after: 140.6 } }));
        renderSection();
        expect(await screen.findByTestId('repeat-filler-comparison'))
            .toHaveTextContent('Fillers counted now (um, uh, ah, you know): 1.6 → 0.8 percent of words');
        expect(screen.queryByTestId('repeat-pace-comparison')).toBeNull();
    });

    it('PO 2027-01-01: a repeat of a take whose step was its pauses names that goal and judges it, not the legacy target', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ comparisons: MEASURED, pauseGoal: { silencePercent: 12 },
            target: { metric: 'clear_delivery', direction: 'maintain', targetValue: 88, units: 'points' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-target')).toHaveTextContent(/^Practice target: Pauses, 5–20% silence\.$/);
        expect(screen.getByTestId('repeat-origin')).toHaveTextContent('Pause goal of 5–20% silence: achieved on this repeat (12%).');
        expect(screen.getByTestId('repeat-origin')).not.toHaveTextContent(/legacy/i);
    });

    it('CASUALTY: a legacy Clear Delivery target is named as legacy, with no clarity values, outcome or progress', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ comparisons: MEASURED,
            target: { metric: 'clear_delivery', direction: 'maintain', targetValue: 88, units: 'points' },
            repeatResult: { status: 'available', metric: 'clear_delivery', direction: 'maintain', units: 'points', before: 84, after: 89 } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-target'))
            .toHaveTextContent('Practice target: Clear Delivery (legacy diagnostic). It isn’t compared here.');
        expect(screen.queryByTestId('repeat-origin-values')).toBeNull();
        expect(screen.queryByTestId('repeat-origin-outcome')).toBeNull();
        expect(screen.getByTestId('repeat-origin').textContent ?? '').not.toMatch(/84|89|clarity/);
        expect(screen.getByTestId('repeat-pace-comparison')).toBeInTheDocument();
        expect(screen.getByTestId('repeat-filler-comparison')).toBeInTheDocument();
    });

    it('an older filler target judged on other words is not shown beside the counted values', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease',
            units: 'percent of words', before: 1.6, after: 0.8, measurement: 'counted_fillers', legacyConflict: true } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-outcome')).toHaveTextContent('counted other words too');
        expect(screen.queryByTestId('repeat-origin-target')).toBeNull();
    });

    it('completed, did not move: states the stored observation without a verdict', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ outcome: 'did_not_move', repeatResult: { status: 'available', metric: 'pace', direction: 'increase', units: 'wpm', before: 140, after: 132 }, target: { ...TARGET, metric: 'pace', direction: 'increase', units: 'wpm' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-values')).toHaveTextContent('Pace: 140 → 132 wpm (original session → this repeat).');
        expect(screen.getByTestId('repeat-origin-outcome')).toHaveTextContent('Pace was not higher on the repeat than in the original session.');
        expect(screen.getByTestId('repeat-origin')).not.toHaveTextContent(FORBIDDEN);
    });

    it('CASUALTY #38: counted fillers are labelled, and a conflicting old outcome is replaced by the reason', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: 2, after: 2, measurement: 'counted_fillers', legacyConflict: true } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-values')).toHaveTextContent('Fillers counted now (um, uh, ah, you know): 2.0 → 2.0 percent of words');
        expect(screen.getByTestId('repeat-origin-outcome')).toHaveTextContent('The saved filler target counted other words too, so it isn’t compared here.');
        expect(screen.getByTestId('repeat-origin')).not.toHaveTextContent('Filler rate was lower');
    });

    it('values that print alike say they differ below the displayed precision', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: 0.3, after: 0.3 - 1e-9 } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-values')).toHaveTextContent('The stored values differ by less than the displayed precision.');
    });

    it('completed with unreadable values: link and the not-available line only', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ repeatResult: { status: 'unavailable' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-link')).toHaveAttribute('href', '/progress/A');
        expect(screen.getByTestId('repeat-origin-values'))
            .toHaveTextContent('The original and repeat values for this comparison are not available.');
        expect(screen.queryByTestId('repeat-origin-outcome')).toBeNull();
        expect(screen.queryByTestId('repeat-origin-scope')).toBeNull();
        expect(screen.getByTestId('repeat-origin')).not.toHaveTextContent(/\d → \d/);
    });

    it('not comparable: link and "[Metric] could not be compared for this repeat."', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ lifecycle: 'not_comparable', outcome: 'not_comparable', repeatResult: null }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-link')).toHaveAttribute('href', '/progress/A');
        expect(screen.getByTestId('repeat-origin-outcome')).toHaveTextContent('Filler rate could not be compared for this repeat.');
        expect(screen.queryByTestId('repeat-origin-values')).toBeNull();
        expect(screen.queryByTestId('repeat-origin-scope')).toBeNull();
    });

    it('an original with no usable date still links, without inventing one', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ originalCreatedAt: null }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-link')).toHaveTextContent('Repeat of your earlier session');
    });

    it('not a repeat: renders nothing', async () => {
        loadRepeatOrigin.mockResolvedValue({ status: 'none', sessionId: 'B' });
        const { container } = renderSection();
        await waitFor(() => expect(loadRepeatOrigin).toHaveBeenCalled());
        await waitFor(() => expect(container).toBeEmptyDOMElement());
        expect(screen.queryByTestId('repeat-origin-error')).toBeNull();
    });

    it('a read failure is never "not a repeat": a one-line retry that reads again', async () => {
        loadRepeatOrigin.mockResolvedValueOnce({ status: 'error', sessionId: 'B' }).mockResolvedValueOnce(repeat());
        renderSection();
        const alert = await screen.findByTestId('repeat-origin-error');
        expect(alert).toHaveAttribute('role', 'alert');
        expect(alert).toHaveTextContent('Whether this session repeats an earlier one could not be checked.');
        expect(screen.queryByTestId('repeat-origin')).toBeNull();
        fireEvent.click(screen.getByTestId('repeat-origin-retry'));
        expect(await screen.findByTestId('repeat-origin-link')).toHaveAttribute('href', '/progress/A');
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(2);
    });

    it('a thrown read shows the same retry line', async () => {
        loadRepeatOrigin.mockRejectedValue(new Error('network'));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-error')).toBeInTheDocument();
    });

    it('reads nothing and renders nothing without a signed-in owner', async () => {
        authUserId = null;
        const { container } = renderSection();
        expect(container).toBeEmptyDOMElement();
        expect(loadRepeatOrigin).not.toHaveBeenCalled();
    });

    it('a repeat still resolving when the page opened appears once its attempt resolves, without a reload', async () => {
        // The save bound this take to the open attempt; the non-blocking advance has not finished yet.
        expect(setOpenAttempt({ attemptId: 'att-1', userId: 'user-1', sourceSessionId: 'A', resolutionSessionId: 'B' })).toBe(true);
        loadRepeatOrigin.mockResolvedValueOnce({ status: 'none', sessionId: 'B' }).mockResolvedValue(repeat());
        renderSection();
        await waitFor(() => expect(loadRepeatOrigin).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('repeat-origin')).toBeNull();
        // The advance succeeded: `advanceBoundAttempt` clears exactly this handoff.
        expect(clearOpenAttemptIfMatches('user-1', 'att-1')).toBe(true);
        expect(await screen.findByTestId('repeat-origin-link')).toHaveAttribute('href', '/progress/A');
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(2);
    });

    it('an attempt that resolves while the first read is still in flight gets a fresh read once that read settles', async () => {
        expect(setOpenAttempt({ attemptId: 'att-2', userId: 'user-1', sourceSessionId: 'A', resolutionSessionId: 'B' })).toBe(true);
        // The first read saw the attempt still pending, but its answer only arrives after the attempt has resolved.
        let settleFirst: (v: unknown) => void = () => {};
        loadRepeatOrigin.mockImplementationOnce(() => new Promise((resolve) => { settleFirst = resolve; })).mockResolvedValue(repeat());
        renderSection();
        await waitFor(() => expect(loadRepeatOrigin).toHaveBeenCalledTimes(1));
        expect(clearOpenAttemptIfMatches('user-1', 'att-2')).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
        settleFirst({ status: 'none', sessionId: 'B' });
        expect(await screen.findByTestId('repeat-origin-link')).toHaveAttribute('href', '/progress/A');
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(2);
    });

    it('a handoff change on a page already showing its repeat does not read again', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat());
        renderSection();
        await screen.findByTestId('repeat-origin-link');
        expect(setOpenAttempt({ attemptId: 'att-9', userId: 'user-1', sourceSessionId: 'B' })).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(loadRepeatOrigin).toHaveBeenCalledTimes(1);
    });

    it('the tip it practised is shown as practised, in its own line, with the measured lines unchanged', async () => {
        const tipText = 'Pause and breathe instead of saying um.';
        loadRepeatOrigin.mockResolvedValue(repeat({ tip: { status: 'saved', text: tipText } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-tip')).toHaveTextContent(`Coaching tip from the original session: “${tipText}”`);
        expect(screen.getByTestId('repeat-origin-tip-retention'))
            .toHaveTextContent('This tip is kept with this repeat until you save another session.');
        expect(screen.getByTestId('repeat-origin-values'))
            .toHaveTextContent('Filler rate: 1.6 → 0.8 percent of words (original session → this repeat).');
        expect(screen.getByTestId('repeat-origin-outcome'))
            .toHaveTextContent('Filler rate was lower on the repeat than in the original session.');
        expect(screen.getByTestId('repeat-origin-scope'))
            .toHaveTextContent('This comparison measures delivery, not whether the coaching tip was followed.');
        // Never a verdict about the tip; the tip's own words are the user's coaching and are not checked.
        const ownCopy = (screen.getByTestId('repeat-origin').textContent ?? '').replace(tipText, '');
        expect(ownCopy).not.toMatch(FORBIDDEN);
        expect(screen.queryByTestId('progress-practice-next')).toBeNull();
    });

    it('a tip that would read as a verdict is still only quoted', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ tip: { status: 'saved', text: 'You improved, keep it up.' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-tip')).toHaveTextContent('Coaching tip from the original session: “You improved, keep it up.”');
        expect((screen.getByTestId('repeat-origin').textContent ?? '').replace('You improved, keep it up.', '')).not.toMatch(FORBIDDEN);
    });

    it('a not-comparable repeat shows its tip too', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ lifecycle: 'not_comparable', outcome: 'not_comparable', repeatResult: null, tip: { status: 'saved', text: 'Slow down.' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-tip')).toHaveTextContent('Coaching tip from the original session: “Slow down.”');
    });

    it('no saved tip says so plainly', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ tip: { status: 'not_saved' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-tip')).toHaveTextContent('No coaching tip is kept for this repeat.');
        expect(screen.queryByTestId('repeat-origin-tip-retention')).toBeNull();
    });

    it('before the migration (column unavailable): no tip line at all', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat());
        renderSection();
        await screen.findByTestId('repeat-origin-link');
        expect(screen.queryByTestId('repeat-origin-tip')).toBeNull();
        expect(screen.queryByTestId('repeat-origin-tip-retention')).toBeNull();
    });
});

describe('Open Mic repeat pace line', () => {
    it('absent pace (flag off): no pace line at all', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat());
        renderSection();
        await screen.findByTestId('repeat-origin');
        expect(screen.queryByTestId('repeat-origin-pace')).toBeNull();
    });

    it('a compared pace shows values and a neutral direction, with no verdict words', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ pace: { status: 'compared', beforeWpm: 150, afterWpm: 120, changePercent: -20, band: 'changed' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-pace'))
            .toHaveTextContent('Pace: 150 → 120 words per minute (original session → this repeat). The repeat was 20% slower.');
        expect(screen.getByTestId('repeat-origin')).not.toHaveTextContent(FORBIDDEN);
    });

    it('within normal variation is said plainly', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({ pace: { status: 'compared', beforeWpm: 152, afterWpm: 138, changePercent: -9.2, band: 'within_normal_variation' } }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-pace')).toHaveTextContent('Changes under 10% are treated as normal take-to-take variation.');
    });

    it('a pace target with its values already shown: the pace line does not repeat the numbers', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({
            outcome: 'did_not_move', target: { ...TARGET, metric: 'pace', direction: 'increase', units: 'wpm' },
            repeatResult: { status: 'available', metric: 'pace', direction: 'increase', units: 'wpm', before: 140, after: 132 },
            pace: { status: 'compared', beforeWpm: 140, afterWpm: 132, changePercent: -5.7, band: 'within_normal_variation' },
        }));
        renderSection();
        const line = await screen.findByTestId('repeat-origin-pace');
        expect(line).toHaveTextContent('That is a 6% difference.');
        expect(line).not.toHaveTextContent('words per minute');
    });

    it('a not-comparable repeat shows why pace is not compared', async () => {
        loadRepeatOrigin.mockResolvedValue(repeat({
            lifecycle: 'not_comparable', outcome: 'not_comparable', repeatResult: null,
            pace: { status: 'cant_compare', reason: 'different_length' },
        }));
        renderSection();
        expect(await screen.findByTestId('repeat-origin-pace')).toHaveTextContent('Pace is not compared: the two takes are very different lengths.');
    });

    it('a Focus Points loop or an unavailable read shows no pace line', async () => {
        for (const pace of [{ status: 'cant_compare', reason: 'not_open_mic' }, { status: 'unavailable' }]) {
            loadRepeatOrigin.mockResolvedValue(repeat({ pace }));
            const { unmount } = renderSection();
            await screen.findByTestId('repeat-origin');
            expect(screen.queryByTestId('repeat-origin-pace')).toBeNull();
            unmount();
        }
    });
});
