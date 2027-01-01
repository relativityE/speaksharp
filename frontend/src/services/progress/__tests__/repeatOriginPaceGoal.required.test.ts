/**
 * #1265 / #1458 (Sam's legacy gap): the repeat page may say the take met "the pace goal you were given" only when the
 * ORIGINAL take's saved cue actually gave it. `loadRepeatOrigin` reads that saved cue (sessions.next_action_signal) with
 * the original's row and exposes the pace goal it gave as `originalPaceGoal`.
 *
 * On main the loader never reads the cue, so the slow-down / speed-up cases fail. Controls (pass on main too): a legacy
 * take with no saved cue, an on-track cue, a filler cue and a malformed cue give no pace goal, even when the stored
 * recommendation itself is a pace target (Sam reproduced "achieved" for that legacy case, 160 → 145).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};

function query(table: string) {
    const filters: Array<{ column: string; value: unknown; op: 'eq' | 'in' }> = [];
    const rows = () => (tables[table] ?? []).filter((row) => filters.every((f) => f.op === 'in'
        ? (f.value as unknown[]).includes(row[f.column]) : row[f.column] === f.value));
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = (column: string, value: unknown) => { filters.push({ column, value, op: 'eq' }); return chain; };
    chain.in = (column: string, value: unknown[]) => { filters.push({ column, value, op: 'in' }); return chain; };
    chain.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
    chain.then = (resolve: (value: unknown) => void) => resolve({ data: rows(), error: null });
    return chain;
}
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ from: (t: string) => query(t), rpc: vi.fn() }) }));
import { loadRepeatOrigin } from '../loadRepeatOrigin';
import { repeatPauseGoalCopy } from '../repeatGoalVerdict';
import { deriveNextActionSignal } from '@/utils/nextAction';
import { validateNextActionSignal } from '@/contracts/nextActionSignal';

const USER = 'user-1';
const cueAt = (wpm: number, fillers = 2) => deriveNextActionSignal({
    durationSeconds: 120, wordCount: Math.round(wpm * 2), wpm, countedFillerTotal: fillers,
});
// R7 (#2156): new takes no longer get a filler cue, but takes saved before it still carry one, so the control uses a saved
// legacy filler cue rather than deriving one (deriving now yields an on-track cue, which the on-track case already covers).
const LEGACY_FILLER_CUE = {
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 10, comparator: 'above_target',
    templateVersion: 'rec_v1',
} as const;

/** A resolved, not-comparable repeat B of original A, whose stored recommendation is a pace target. */
function seed(originalCue: unknown, direction: 'decrease' | 'increase' = 'decrease') {
    tables = {
        progress_recommendation_attempts: [{
            id: 'att-1', user_id: USER, recommendation_id: 'rec-a', lifecycle: 'not_comparable', outcome: 'not_comparable',
            practice_session_id: 'B', next_comparable_session_id: null,
        }],
        progress_recommendations: [{
            id: 'rec-a', user_id: USER, source_session_id: 'A', formula_version: 'clarity_v1', target_metric: 'pace',
            target_direction: direction, target_value: direction === 'decrease' ? 150 : 130, target_units: 'words per minute',
            shown_text: direction === 'decrease' ? 'Slow toward 150 words per minute' : 'Lift pace toward 130 words per minute',
            source_metric_value: direction === 'decrease' ? 160 : 120,
        }],
        sessions: [
            { id: 'A', user_id: USER, created_at: '2026-12-01T14:00:00.000Z', next_action_signal: originalCue },
            { id: 'B', user_id: USER, created_at: '2026-12-01T15:00:00.000Z', next_action_signal: null },
        ],
    };
}

beforeEach(() => { tables = {}; });

describe('the repeat knows the pace goal the original take actually gave', () => {
    it.each([
        ['slow down at 160 wpm', 160, 'decrease'],
        ['speed up at 120 wpm', 120, 'increase'],
    ] as const)('%s', async (_label, wpm, direction) => {
        seed(cueAt(wpm), direction);
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ status: 'repeat', originalSessionId: 'A', originalPaceGoal: direction });
    });
});

describe('controls: no pace goal the original did not give', () => {
    it('the saved legacy filler cue is still a valid stored cue, so its control is not vacuous', () => {
        expect(validateNextActionSignal(LEGACY_FILLER_CUE).ok).toBe(true);
    });

    it.each([
        ['legacy take with no saved cue', null],
        ['on-track cue', cueAt(140)],
        ['saved legacy filler cue', LEGACY_FILLER_CUE],
        ['malformed cue', { actionCode: 'SLOW_DOWN', metric: 'wpm' }],
    ] as const)('%s', async (_label, cue) => {
        seed(cue);
        const view = await loadRepeatOrigin('B', USER);
        expect(view.status).toBe('repeat');
        expect(view).not.toHaveProperty('originalPaceGoal');
    });
});

describe('PO 2027-01-01: the repeat knows the pause goal the original take gave', () => {
    const measured = (silencePercentage: number) => ({ product: 'open_mic', wpm: 140, duration: 60,
        pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 } });
    /** The recommendation of an on-pace take, with the words stored when it was saved. */
    const pair = (original: Row, repeat: Row, recommendation: Row = {}) => {
        seed(cueAt(140));
        tables.progress_recommendations = tables.progress_recommendations.map((row) => ({ ...row, target_metric: 'clear_delivery', target_direction: 'maintain',
            target_value: 88, target_units: 'points', shown_text: 'Shorten your pauses', source_metric_value: 88, ...recommendation }));
        tables.sessions = tables.sessions.map((row) => ({ ...row, ...(row.id === 'A' ? original : repeat) }));
    };
    it.each([
        ['met', 12, 'Pause goal of 5\u201320% silence: achieved on this repeat (12%).'],
        ['close', 23, 'Pause goal of 5\u201320% silence: close enough to count on this repeat (23%).'],
        ['not met', 30, 'Pause goal of 5\u201320% silence: not yet on this repeat (30%).'],
    ])('%s', async (_label, silence, copy) => {
        pair(measured(32), measured(silence));
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ status: 'repeat', pauseGoal: { silencePercent: silence } });
        expect(repeatPauseGoalCopy({ lifecycle: 'completed', ...(view as { pauseGoal?: { silencePercent: number | null } }).pauseGoal && { pauseGoal: { silencePercent: silence } } })).toBe(copy);
    });
    it('a repeat with no usable pause measurement is not judged', async () => {
        pair(measured(32), { ...measured(12), pause_metrics: null });
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ pauseGoal: { silencePercent: null } });
        expect(repeatPauseGoalCopy({ lifecycle: 'completed', pauseGoal: { silencePercent: null } })).toBeNull();
    });
    it('a repeat that is not complete is not judged', () => {
        expect(repeatPauseGoalCopy({ lifecycle: 'not_comparable', pauseGoal: { silencePercent: 12 } })).toBeNull();
    });
    // Sam, 2027-01-01: the original's row reads the same today, but only the words stored when it was saved prove the step was given.
    it.each<[string, Row]>([
        ['a repeat from before the pause step existed', { shown_text: 'Hold this clear delivery next time' }],
        ['a stored instruction for the other direction', { shown_text: 'Pause between your ideas' }],
        ['a stored filler target', { target_metric: 'filler_rate', target_direction: 'decrease', target_value: 2, target_units: '%' }],
        ['a stored pace target', { target_metric: 'pace', target_direction: 'decrease', target_value: 150, target_units: 'words per minute' }],
    ])('CONTROL: %s names no pause goal and keeps its stored target', async (_label, recommendation) => {
        pair(measured(32), measured(12), recommendation);
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ status: 'repeat', target: { metric: recommendation.target_metric ?? 'clear_delivery' } });
        expect(view).not.toHaveProperty('pauseGoal');
    });
    it.each<[string, Row]>([
        ['silence on target', measured(12)],
        ['a Focus Points take', { ...measured(32), product: 'focus_points' }],
    ])('CONTROL: an original with %s gave no pause goal', async (_label, original) => {
        pair(original, measured(12));
        expect(await loadRepeatOrigin('B', USER)).not.toHaveProperty('pauseGoal');
    });
});
