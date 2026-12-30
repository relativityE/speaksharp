/**
 * #1265 / #1458 (Sam's plan): the next comparable take is scored on the SAME pace goal the person was given, and says
 * "achieved", "not yet", or nothing when there is no valid comparison.
 *
 * The cue's pace goal is 130–150 words per minute (the shared `pacePractice` band: above it "slow down", below it "speed up"). The
 * repeat's own page (`RepeatOriginSection`) shows the stored repeat; it must judge that take against the band. On main it
 * states only the direction, so the achieved / not-yet cases fail. Controls (pass on main too): no goal line when the
 * comparison is not valid (incomparable, values unavailable or for another metric), when the original's saved cue gave
 * no pace goal in that direction (a legacy row's derived target included), when there was no pace cue, or for
 * fillers (outside this pace-only slice; their goal is per minute while the stored value is percent of words).
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: { id: 'user-1' } }) }));
const loadRepeatOrigin = vi.fn();
vi.mock('@/services/progress/loadRepeatOrigin', () => ({ loadRepeatOrigin: (...a: unknown[]) => loadRepeatOrigin(...a) }));
import { RepeatOriginSection } from '../RepeatOriginSection';

type Target = { metric: 'filler_rate' | 'pace' | 'clear_delivery'; direction: 'decrease' | 'increase' | 'maintain'; targetValue: number; units: string };
const SLOW_DOWN: Target = { metric: 'pace', direction: 'decrease', targetValue: 150, units: 'words per minute' };
const SPEED_UP: Target = { metric: 'pace', direction: 'increase', targetValue: 130, units: 'words per minute' };

const repeatOf = (target: Target, before: number, after: number, over: Record<string, unknown> = {}) => ({
    status: 'repeat', sessionId: 'B', originalSessionId: 'A', originalCreatedAt: '2026-12-01T14:00:00.000Z', target,
    lifecycle: 'completed', outcome: (target.direction === 'decrease' ? after < before : after > before) ? 'moved' : 'did_not_move',
    repeatResult: { status: 'available', metric: target.metric, direction: target.direction, units: target.units, before, after },
    tip: { status: 'unavailable' },
    // The original take's saved cue gave this pace goal (`loadRepeatOrigin`); legacy rows without one omit it.
    ...(target.metric === 'pace' ? { originalPaceGoal: target.direction } : {}),
    ...over,
});

const show = async (view: Record<string, unknown>) => {
    loadRepeatOrigin.mockResolvedValue(view);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><RepeatOriginSection sessionId="B" /></MemoryRouter></QueryClientProvider>);
    await screen.findByTestId('repeat-origin');
};

beforeEach(() => { loadRepeatOrigin.mockReset(); localStorage.clear(); });

describe('the repeat is scored on the pace goal the person was given', () => {
    it.each([
        ['told to slow down at 160, repeat at 145', SLOW_DOWN, 160, 145, 'achieved'],
        ['told to slow down at 172, repeat at 158: slower, but not inside the goal', SLOW_DOWN, 172, 158, 'not yet'],
        ['told to slow down at 160, repeat at 120: overshot below the goal', SLOW_DOWN, 160, 120, 'not yet'],
        ['told to speed up at 118, repeat at 136', SPEED_UP, 118, 136, 'achieved'],
        ['told to speed up at 110, repeat at 122', SPEED_UP, 110, 122, 'not yet'],
        ['told to speed up at 110, repeat at 128: the review would call it on track too', SPEED_UP, 110, 128, 'close enough to count'],
    ] as const)('%s', async (_label, target, before, after, verdict) => {
        await show(repeatOf(target, before, after));
        expect(screen.getByTestId('repeat-origin-goal'))
            .toHaveTextContent(`Pace goal of 130–150 words per minute: ${verdict} on this repeat.`);
    });
});

describe('controls: no goal claim without a valid comparison', () => {
    it.each([
        ['not comparable', repeatOf(SLOW_DOWN, 160, 145, { lifecycle: 'not_comparable', outcome: 'not_comparable', repeatResult: null })],
        ['values unavailable', repeatOf(SLOW_DOWN, 160, 145, { repeatResult: { status: 'unavailable' } })],
        ['values for another metric', repeatOf(SLOW_DOWN, 160, 145, {
            repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: 4, after: 2 },
        })],
        ['fillers (goal per minute, value per word)', repeatOf({ metric: 'filler_rate', direction: 'decrease', targetValue: 3, units: 'percent of words' }, 4, 2)],
        ['legacy row: a derived pace target, but the saved cue gave no pace goal (160 → 145)',
            repeatOf(SLOW_DOWN, 160, 145, { originalPaceGoal: undefined })],
        ['the saved cue gave the opposite pace goal', repeatOf(SLOW_DOWN, 160, 145, { originalPaceGoal: 'increase' })],
        ['no pace cue (the neutral clear-delivery row)', repeatOf({ metric: 'clear_delivery', direction: 'maintain', targetValue: 88, units: 'points' }, 88, 90)],
    ] as const)('%s', async (_label, view) => {
        await show(view as Record<string, unknown>);
        expect(screen.queryByTestId('repeat-origin-goal')).toBeNull();
    });
});
