import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';

/**
 * R3 #2176 — the reader carries the reopened take's ONE saved, measurable next action, mode-relevant (PO, Dec 12): the pace
 * cue on Open Mic when it asks for a pace change, the missed points on Focus Points, never a pace cue on Focus, and nothing
 * when there is no valid measurable action. Only when the row read is provably that take. Synthetic rows only.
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
const BASELINE = { reasonCode: 'ESTABLISH_BASELINE', actionCode: 'RECORD_BASELINE', metric: 'none', value: 0, comparator: 'no_baseline', templateVersion: 'rec_v1' };
const ON_TRACK = { reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none', value: 0, comparator: 'within_target', templateVersion: 'rec_v1' };
const pauses = (silencePercentage: number) => ({ silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 });
const coverage = (statuses: Array<'detected' | 'not_detected' | 'unavailable'>, meaningVerified = true): SavedFocusPointsCoverage => ({
    kind: 'coverage', detected: statuses.filter((x) => x === 'detected').length, total: statuses.length, evidenceRows: statuses.length,
    brief: { briefId: 'b', projectId: 'p', topic: 'Synthetic' },
    points: statuses.map((status, i) => ({ label: `Point ${i + 1}`, status, detectedAtSeconds: status === 'detected' ? 3 : null, meaningVerified })),
});
const saved = (over: Record<string, unknown> = {}) => ({
    data: { id: 's1', ai_suggestions: PAIR, transcript_state: 'available', next_action_signal: FAST, duration: 60, product: 'open_mic', ...over }, error: null,
});

beforeEach(() => { focus = { kind: 'none' }; });

describe('R3 #2176: the reopened take carries its one saved, measurable next action', () => {
    it('Open Mic, pace off target: the take\'s own pace cue, measured and with its target', async () => {
        row = saved();
        expect((await loadSavedSessionReview('s1')).nextAction).toEqual({
            kind: 'pace', reasonCode: 'PACE_TOO_FAST', measuredWpm: 172, targetWpm: 150, copy: 'Slow toward 150 words per minute',
        });
    });

    it('Open Mic, baseline or on track: no measurable change to ask for, so no action', async () => {
        for (const signal of [BASELINE, ON_TRACK]) {
            row = saved({ next_action_signal: signal });
            expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
        }
    });

    it.each([
        ['far too much silence', 32, 'less_silence'],
        ['almost no silence', 1, 'more_silence'],
    ] as const)('PO 2027-01-01: Open Mic on pace with %s gives the pause step, measured', async (_label, silencePercent, direction) => {
        row = saved({ next_action_signal: ON_TRACK, wpm: 140, pause_metrics: pauses(silencePercent) });
        expect((await loadSavedSessionReview('s1')).nextAction).toEqual({ kind: 'pause', direction, silencePercent });
    });

    it('Focus Points never gets the pause step, even on pace with too much silence', async () => {
        row = saved({ product: 'focus_points', next_action_signal: ON_TRACK, wpm: 140, pause_metrics: pauses(40) });
        focus = coverage(['detected', 'detected']);
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });

    it('Focus Points: the missed points against the whole set, never the pace cue saved on the same row', async () => {
        row = saved({ product: 'focus_points' });
        focus = coverage(['detected', 'not_detected', 'detected', 'not_detected']);
        const r = await loadSavedSessionReview('s1');
        expect(r.product).toBe('focus_points');
        expect(r.nextAction).toEqual({ kind: 'focus_coverage', detected: 2, total: 4, missed: [
            { number: 2, label: 'Point 2', tip: 'Say it right after “Point 1”.' }, { number: 4, label: 'Point 4', tip: 'Say it before you close.' },
        ] });
    });

    it('NC (PO 2026-12-23, item 7): saved results that do not say what decided them give no action, and neither does an unchecked point', async () => {
        row = saved({ product: 'focus_points' });
        focus = coverage(['detected', 'not_detected'], false);
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
        focus = coverage(['not_detected', 'unavailable']);
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });

    it('Focus Points with every point detected, or results not saved: no action', async () => {
        row = saved({ product: 'focus_points' });
        focus = coverage(['detected', 'detected']);
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
        focus = { kind: 'none' };
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });

    it('CASUALTY: a row of another take carries no next action (unproven, never inferred)', async () => {
        row = saved({ id: 's2' });
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
        row = saved({ id: 's2', product: 'focus_points' });
        focus = coverage(['not_detected']);
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });

    it('CASUALTY: a stored value outside the contract, or no value, carries none', async () => {
        for (const signal of [{ ...FAST, note: 'free text' }, { ...FAST, value: Number.NaN }, { ...FAST, comparator: 'below_target' }, null]) {
            row = saved({ next_action_signal: signal });
            expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
        }
    });

    it('CASUALTY: a failed read carries none', async () => {
        row = { data: null, error: { code: 'XX000', message: 'boom' } };
        expect((await loadSavedSessionReview('s1')).nextAction).toBeUndefined();
    });
});
