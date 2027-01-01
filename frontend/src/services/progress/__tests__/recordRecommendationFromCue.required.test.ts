/**
 * #1265 / #1458 (Sam: pace-only slice): the next comparable take is recorded on the pace goal the person was SHOWN.
 *
 * `reconcileProgressRecommendationDetailed` is the only writer of the recommendation (`record_progress_recommendation`).
 * The cue the person saw is the take's saved next_action_signal. On main the writer re-derives pace from the evaluation's
 * own words-per-minute, which can land on the other side of the 130–150 band edge than the saved cue did, so a take told
 * to slow down is compared next time on clear delivery, and an on-track take gets a pace goal it was never given. It also
 * never reads the cue. The cue rides on the evaluation read (an embed hinted by `session_id`, since the evaluation has three
 * keys to `sessions` and an unhinted embed is refused), so settling costs no extra request. These cases drive the real
 * writer over stubbed rows that resolve the embed the way PostgREST does.
 *
 * Controls (pass on main too): matching pace cues; a take with no saved cue keeps the existing rule; a take saved with a
 * legacy filler cue (before R7 / #2156) gets no pace goal and, under R7, no filler goal either; a missing evaluation is still
 * unconfirmed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
let evaluation: Record<string, unknown> | null;
let sessionRow: Record<string, unknown> | null;
let evaluationError: unknown;
let recommendationId: string | null;
/** Every transmitted read, in order, with its select. */
let reads: { table: string; select: string }[];

const AMBIGUOUS = { code: 'PGRST201', message: "Could not embed because more than one relationship was found for 'session_progress_evaluations' and 'sessions'" };
/** Resolves the embed like PostgREST: `sessions!session_id(...)` is resolvable; a bare `sessions(` is not. */
const unhintedSessionsEmbed = (select: string) => /(^|[\s,])sessions\(/.test(select);

function chain(table: string) {
    const c: Record<string, unknown> = {};
    let select = '';
    c.select = (s: string) => { select = s; return c; };
    c.eq = () => c;
    c.maybeSingle = async () => {
        reads.push({ table, select });
        if (table === 'progress_recommendations') return { data: recommendationId ? { id: recommendationId } : null, error: null };
        if (table === 'session_progress_evaluations') {
            if (unhintedSessionsEmbed(select)) return { data: null, error: AMBIGUOUS };
            if (evaluationError) return { data: null, error: evaluationError };
            if (!evaluation) return { data: null, error: null };
            return { data: select.includes('sessions!session_id(product, next_action_signal, wpm, duration, pause_metrics)') ? { ...evaluation, sessions: sessionRow } : evaluation, error: null };
        }
        throw new Error(`unexpected read of ${table}: settling a recommendation reads no other table`);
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
/** A filler cue as takes saved before R7 (#2156) still carry it; new takes no longer derive one. */
const LEGACY_FILLER_CUE = {
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate', value: 10, comparator: 'above_target',
    templateVersion: 'rec_v1',
} as const;
const recorded = () => rpc.mock.calls.filter((call) => call[0] === 'record_progress_recommendation').map((call) => call[1]);

beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation(async (fn: string) => {
        if (fn === 'record_progress_recommendation') recommendationId = 'rec-1';
        return { data: fn === 'record_progress_recommendation' ? 'rec-1' : null, error: null };
    });
    evaluationError = null;
    recommendationId = null;
    reads = [];
});

describe('the repeat is recorded on the pace goal the person was shown', () => {
    it.each([
        ['told to slow down at 157 wpm; the evaluation reads 149', 157, 149, 'pace', 'decrease', 150, 'Slow toward 150 words per minute'],
        ['told to speed up at 123 wpm; the evaluation reads 131', 123, 131, 'pace', 'increase', 130, 'Lift pace toward 130 words per minute'],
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

    it.each([[124, 'SPEED_UP'], [125, 'MAINTAIN'], [129, 'MAINTAIN'], [151, 'MAINTAIN'], [155, 'MAINTAIN'], [156, 'SLOW_DOWN']] as const)(
        'a take at %i wpm is told %s: advice starts more than 5 wpm outside 130 to 150', (wpm, action) => {
            expect(cueAt(wpm).actionCode).toBe(action);
        });

    it('no pace goal the person was not given: an on-track cue at 150 wpm, evaluation 152', async () => {
        expect(cueAt(150).reasonCode).toBe('ON_TRACK');
        evaluation = evaluationAt(152);
        sessionRow = { next_action_signal: cueAt(150) };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'clear_delivery', p_target_direction: 'maintain' });
    });

    describe('PO 2027-01-01: on pace, the pause step is stored in the words it was shown in', () => {
        const row = (silencePercentage: number, over: Record<string, unknown> = {}) => ({ product: 'open_mic', next_action_signal: cueAt(140), wpm: 140, duration: 120,
            pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 1, longestPause: 2 }, ...over });
        const stored = async (sessions: Record<string, unknown>) => {
            evaluation = evaluationAt(140);
            sessionRow = sessions as typeof sessionRow;
            await reconcileProgressRecommendationDetailed('take-A');
            return recorded()[0];
        };
        it.each([['too much silence', 32, 'Shorten your pauses'], ['too little silence', 1, 'Pause between your ideas']])('%s', async (_label, silence, words) => {
            expect(await stored(row(silence))).toMatchObject({ p_target_metric: 'clear_delivery', p_shown_text: words });
        });
        it.each<[string, Record<string, unknown>]>([
            ['silence on target', row(12)], ['a Focus Points take', row(32, { product: 'focus_points' })], ['no pause measurement', row(32, { pause_metrics: null })],
        ])('CONTROL: %s keeps the usual words', async (_label, sessions) => {
            expect(await stored(sessions)).toMatchObject({ p_shown_text: 'Hold this clear delivery next time' });
        });
        it('CONTROL: a pace goal keeps its own words whatever the silence', async () => {
            expect(await stored(row(32, { next_action_signal: cueAt(170), wpm: 170 }))).toMatchObject({ p_target_metric: 'pace', p_shown_text: 'Slow toward 150 words per minute' });
        });
    });

    it('the cue is read on the evaluation read itself: no extra request, and the embed is hinted', async () => {
        evaluation = evaluationAt(149);
        sessionRow = { next_action_signal: cueAt(157) };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(reads.map((r) => r.table)).toEqual(['progress_recommendations', 'session_progress_evaluations', 'progress_recommendations']);
        expect(reads[1].select).toContain('sessions!session_id(product, next_action_signal, wpm, duration, pause_metrics)');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'pace', p_target_direction: 'decrease' });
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

    it('a take saved with a legacy filler cue gets no pace goal, and under R7 no filler goal', async () => {
        evaluation = evaluationAt(140, 20);
        sessionRow = { next_action_signal: LEGACY_FILLER_CUE };
        await reconcileProgressRecommendationDetailed('take-A');
        expect(recorded()[0]).toMatchObject({ p_target_metric: 'clear_delivery', p_target_direction: 'maintain' });
    });

    it('a failed evaluation read records nothing and stays retryable', async () => {
        evaluation = evaluationAt(160);
        sessionRow = { next_action_signal: cueAt(160) };
        evaluationError = { message: 'read failed' };
        await expect(reconcileProgressRecommendationDetailed('take-A')).resolves.toEqual({ kind: 'failed' });
        expect(recorded()).toHaveLength(0);
    });

    it('a missing evaluation is still unconfirmed', async () => {
        evaluation = null;
        sessionRow = { next_action_signal: cueAt(160) };
        await expect(reconcileProgressRecommendationDetailed('take-A')).resolves.toEqual({ kind: 'failed' });
        expect(recorded()).toHaveLength(0);
    });
});
