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
