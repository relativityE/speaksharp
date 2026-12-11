/**
 * #1265 / #1458 (Sam: pace-only slice): the next comparable take is recorded on the pace goal the person was SHOWN.
 *
 * `reconcileProgressRecommendationDetailed` is the only writer of the recommendation (`record_progress_recommendation`).
 * The cue the person saw is the take's saved next_action_signal. On main the writer re-derives pace from the evaluation's
 * own words-per-minute, which can land on the other side of the 130–150 band edge than the saved cue did, so a take told
 * to slow down is compared next time on clear delivery, and an on-track take gets a pace goal it was never given. It also
 * never reads the cue, so a failed read cannot hold the write. These cases drive the real writer over stubbed rows.
 *
 * Controls (pass on main too): matching pace cues; a take with no saved cue keeps the existing rule; a filler cue stays on
 * the existing path (out of this slice); a missing evaluation is still unconfirmed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
let evaluation: Record<string, unknown> | null;
let sessionRow: Record<string, unknown> | null;
let sessionError: unknown;
let recommendationId: string | null;

function chain(table: string) {
    const c: Record<string, unknown> = {};
    c.select = () => c;
    c.eq = () => c;
    c.maybeSingle = async () => {
        if (table === 'progress_recommendations') return { data: recommendationId ? { id: recommendationId } : null, error: null };
        if (table === 'session_progress_evaluations') return { data: evaluation, error: null };
        if (table === 'sessions') return { data: sessionRow, error: sessionError };
        return { data: null, error: null };
    };
    return c;
}
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ rpc, from: (t: string) => chain(t) }) }));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() } }));

import { reconcileProgressRecommendationDetailed } from '../recordProgress';
import { deriveNextActionSignal } from '@/utils/nextAction';

/** An eligible evaluation for a two-minute take at the evaluation's own pace. */
const evaluationAt = (wpm: number, fillers = 2) => ({
    eligible: true, word_count: Math.round(wpm * 2), filler_count: fillers, error_marker_count: 0,
    wpm, clarity_raw: 88, cohort_key: 'private|v1|model-1|clarity_v1|freeform',
    engine: 'private', engine_version: 'v1', model_name: 'model-1', attribution_status: 'verified',
});
/** The cue the save stored, from the take's final pace (which the evaluation can round or measure differently). */
const cueAt = (wpm: number, countedFillers = 2) => deriveNextActionSignal({
    durationSeconds: 120, wordCount: Math.round(wpm * 2), wpm, countedFillerTotal: countedFillers,
});
const recorded = () => rpc.mock.calls.filter((call) => call[0] === 'record_progress_recommendation').map((call) => call[1]);

beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation(async (fn: string) => {
        if (fn === 'record_progress_recommendation') recommendationId = 'rec-1';
        return { data: fn === 'record_progress_recommendation' ? 'rec-1' : null, error: null };
    });
    sessionError = null;
    recommendationId = null;
});

describe('the repeat is recorded on the pace goal the person was shown', () => {
    it.each([
        ['told to slow down at 151 wpm; the evaluation reads 149', 151, 149, 'pace', 'decrease', 150, 'Slow toward 150 words per minute'],
        ['told to speed up at 129 wpm; the evaluation reads 131', 129, 131, 'pace', 'increase', 130, 'Lift pace toward 130 words per minute'],
    ] as const)('%s', async (_label, cueWpm, evalWpm, metric, direction, value, copy) => {
        evaluation = evaluationAt(evalWpm);
        sessionRow = { next_action_signal: cueAt(cueWpm) };

        await expect(reconcileProgressRecommendationDetailed('take-A')).resolves.toEqual({ kind: 'recorded', id: 'rec-1' });

        expect(recorded()).toHaveLength(1);
        expect(recorded()[0]).toMatchObject({
            p_source_session_id: 'take-A', p_target_metric: metric, p_target_direction: direction,
            p_target_value: value, p_target_units: 'words per minute', p_shown_text: copy,
        });
    });

    it('no pace goal the person was not given: an on-track cue at 150 wpm, evaluation 152', async () => {
        expect(cueAt(150).reasonCode).toBe('ON_TRACK');
        evaluation = evaluationAt(152);
        sessionRow = { next_action_signal: cueAt(150) };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'clear_delivery', p_target_direction: 'maintain' });
    });

    it('a failed read of the cue records nothing and stays retryable', async () => {
        evaluation = evaluationAt(160);
        sessionRow = null;
        sessionError = { message: 'read failed' };
        await expect(reconcileProgressRecommendationDetailed('take-A')).resolves.toEqual({ kind: 'failed' });
        expect(recorded()).toHaveLength(0);
    });
});

describe('controls', () => {
    it.each([
        ['slow down, both read 160', 160, 'decrease'],
        ['speed up, both read 120', 120, 'increase'],
    ] as const)('a matching pace cue: %s', async (_label, wpm, direction) => {
        evaluation = evaluationAt(wpm);
        sessionRow = { next_action_signal: cueAt(wpm) };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'pace', p_target_direction: direction });
    });

    it('a take with no saved cue keeps the existing rule', async () => {
        evaluation = evaluationAt(160);
        sessionRow = { next_action_signal: null };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'pace', p_target_direction: 'decrease' });
    });

    it('a filler cue stays on the existing path (out of this slice)', async () => {
        expect(cueAt(140, 20).actionCode).toBe('REDUCE_FILLERS');
        evaluation = evaluationAt(140, 20);
        sessionRow = { next_action_signal: cueAt(140, 20) };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'filler_rate', p_target_direction: 'decrease' });
    });

    it('a missing evaluation is still unconfirmed', async () => {
        evaluation = null;
        sessionRow = { next_action_signal: cueAt(160) };
        await expect(reconcileProgressRecommendationDetailed('take-A')).resolves.toEqual({ kind: 'failed' });
        expect(recorded()).toHaveLength(0);
    });
});
