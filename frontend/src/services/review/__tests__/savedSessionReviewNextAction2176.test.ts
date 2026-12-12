import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';

/**
 * R3 #2176 — the reader carries the reopened take's OWN saved next action (`next_action_signal`), for Open Mic and Focus
 * Points alike, and only when the row read is provably that take. A row of another take, a failed read, or a stored value
 * outside the contract carries none. Synthetic rows only.
 */
type Result = { data: unknown; error: unknown };
let row: Result = { data: null, error: null };
let focus: SavedFocusPointsCoverage = { kind: 'none' };
vi.mock('@/lib/supabaseClient', () => ({
    getSupabaseClient: () => ({
        from: () => {
            const chain: Record<string, unknown> = {};
            for (const op of ['select', 'eq']) chain[op] = () => chain;
            chain.maybeSingle = () => Promise.resolve(row);
            return chain;
        },
    }),
}));
vi.mock('@/services/objective/savedFocusPointsCoverage', () => ({ loadSavedFocusPointsCoverage: () => Promise.resolve(focus) }));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() } }));

const { loadSavedSessionReview } = await import('../savedSessionReview');

const PAIR = { version: 'gemini_coaching_v1', what_worked: 'Synthetic worked.', what_to_try_next: 'Synthetic next.' };
const FAST = { reasonCode: 'PACE_TOO_FAST', actionCode: 'SLOW_DOWN', metric: 'wpm', value: 172, comparator: 'above_target', templateVersion: 'rec_v1' };
const COVERAGE: SavedFocusPointsCoverage = {
    kind: 'coverage', detected: 1, total: 1, evidenceRows: 1, brief: { briefId: 'b', projectId: 'p', topic: 'Synthetic' },
    points: [{ label: 'One', status: 'detected', detectedAtSeconds: 3 }],
};
const saved = (over: Record<string, unknown> = {}) => ({
    data: { id: 's1', ai_suggestions: PAIR, transcript_state: 'available', next_action_signal: FAST, duration: 60, product: 'open_mic', ...over }, error: null,
});

beforeEach(() => { focus = { kind: 'none' }; });

describe('R3 #2176: the reopened take carries its own saved next action', () => {
    it('Open Mic: the take\'s own contract-valid cue', async () => {
        row = saved();
        expect((await loadSavedSessionReview('s1')).nextAction).toEqual(FAST);
    });

    it('Focus Points with saved results: the take\'s own cue too (not only Open Mic)', async () => {
        row = saved({ product: 'focus_points' });
        focus = COVERAGE;
        const r = await loadSavedSessionReview('s1');
        expect(r.product).toBe('focus_points');
        expect(r.nextAction).toEqual(FAST);
    });

    it('Focus Points whose results were not saved: still the take\'s own cue', async () => {
        row = saved({ product: 'focus_points' });
        expect((await loadSavedSessionReview('s1')).nextAction).toEqual(FAST);
    });

    it('CASUALTY: a row of another take carries no next action (unproven, never inferred)', async () => {
        row = saved({ id: 's2' });
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });

    it('CASUALTY: a stored value outside the contract, or no value, carries none', async () => {
        for (const signal of [{ ...FAST, note: 'free text' }, { ...FAST, value: Number.NaN }, null]) {
            row = saved({ next_action_signal: signal });
            expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
        }
    });

    it('CASUALTY: a failed read carries none', async () => {
        row = { data: null, error: { code: 'XX000', message: 'boom' } };
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });
});
