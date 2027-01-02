import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Outcome 4, first increment — `loadRepeatOrigin`. A small in-memory PostgREST fake that HONOURS the eq/in filters the
 * loader sends, so "another account's attempt" and "a newer unrelated session" are excluded by the query the loader
 * actually builds, and the row checks behind it are exercised by serving rows that ignore those filters.
 */
type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};
let errors: Record<string, unknown> = {};
/** Serve every row of a table, ignoring the filters (a wider read than RLS + filters allow). */
let ignoreFilters: Record<string, boolean> = {};
/** Simulate a database the D2 migration has not reached: selecting `practised_tip` fails as PostgREST does. */
let tipColumnMissing = false;
const selects: string[] = [];

function query(table: string) {
    const filters: Array<{ column: string; value: unknown; op: 'eq' | 'in' }> = [];
    const rows = () => (tables[table] ?? []).filter((row) => ignoreFilters[table] || filters.every((filter) => filter.op === 'in'
        ? (filter.value as unknown[]).includes(row[filter.column])
        : row[filter.column] === filter.value));
    const chain: Record<string, unknown> = {};
    let columnError: unknown = null;
    chain.select = (fields?: string) => {
        if (table === 'progress_recommendation_attempts' && typeof fields === 'string') {
            selects.push(fields);
            if (tipColumnMissing && fields.includes('practised_tip')) {
                columnError = { code: '42703', message: 'column progress_recommendation_attempts.practised_tip does not exist' };
            }
        }
        return chain;
    };
    chain.eq = (column: string, value: unknown) => { filters.push({ column, value, op: 'eq' }); return chain; };
    chain.in = (column: string, value: unknown[]) => { filters.push({ column, value, op: 'in' }); return chain; };
    // Used only by `loadSessionProgress` (parity tests): ordering and the cross-cohort history probe are not modelled.
    chain.or = () => chain;
    chain.neq = () => chain;
    chain.order = () => chain;
    chain.limit = () => chain;
    chain.maybeSingle = async () => {
        if (errors[table]) return { data: null, error: errors[table] };
        const found = rows();
        return found.length > 1 ? { data: null, error: { code: 'PGRST116' } } : { data: found[0] ?? null, error: null };
    };
    chain.then = (resolve: (value: unknown) => void) => {
        const error = columnError ?? errors[table];
        return resolve(error ? { data: null, error } : { data: rows(), error: null });
    };
    return chain;
}
const from = vi.fn((table: string) => query(table));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ from, rpc: vi.fn() }) }));
import { loadRepeatOrigin } from '../loadRepeatOrigin';
import { loadSessionProgress } from '../loadSessionProgress';

const USER = 'user-1';
const COHORT = 'private|v2|base|clarity_v1';
const ev = (session_id: string, over: Row = {}): Row => ({
    session_id, user_id: USER, formula_version: 'clarity_v1', eligible: true, exclusion_reasons: [], clarity_raw: 88, filler_count: 4,
    error_marker_count: 0, wpm: 142, word_count: 245, duration_seconds: 100, cohort_key: COHORT, baseline_session_id: null,
    previous_comparable_session_id: null, ...over,
});
/** The delivery measures both fixture takes carry: pace, and um/uh/ah/"you know" per 100 words. Never clarity. */
const COMPARED = { pace: { before: 142, after: 142 }, countedFillers: { before: (4 / 245) * 100, after: 0.8 }, extendedPausesPerMinute: null };
const attempt = (over: Row = {}): Row => ({
    id: 'att-1', user_id: USER, recommendation_id: 'rec-a', lifecycle: 'completed', outcome: 'moved',
    practice_session_id: 'B', next_comparable_session_id: 'B', ...over,
});

beforeEach(() => {
    errors = {}; ignoreFilters = {}; tipColumnMissing = false; selects.length = 0; from.mockClear();
    tables = {
        progress_recommendation_attempts: [attempt()],
        progress_recommendations: [{
            id: 'rec-a', user_id: USER, source_session_id: 'A', formula_version: 'clarity_v1', target_metric: 'filler_rate',
            target_direction: 'decrease', target_value: 2, target_units: 'percent of words',
            shown_text: 'Cut filler words toward 2%', source_metric_value: (4 / 245) * 100,
        }],
        sessions: [
            { id: 'A', user_id: USER, duration: 100, created_at: '2025-01-17T14:00:00.000Z', filler_counts: { um: 4 } },
            { id: 'B', user_id: USER, duration: 100, created_at: '2025-01-17T15:00:00.000Z', filler_counts: { um: 2 } },
            { id: 'C', user_id: USER, created_at: '2025-01-17T16:00:00.000Z' },
        ],
        session_progress_evaluations: [
            ev('A'),
            ev('B', { filler_count: 2, word_count: 250 }),
            ev('C', { filler_count: 0, word_count: 300 }),
        ],
    };
});

describe('outcome 4 loadRepeatOrigin', () => {
    it('completed: links the original and returns its stored before → after for this exact repeat', async () => {
        expect(await loadRepeatOrigin('B', USER)).toEqual({
            status: 'repeat', sessionId: 'B', originalSessionId: 'A', originalCreatedAt: '2025-01-17T14:00:00.000Z',
            target: { metric: 'filler_rate', direction: 'decrease', targetValue: 2, units: 'percent of words' },
            lifecycle: 'completed', outcome: 'moved',
            repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: (4 / 245) * 100, after: 0.8, measurement: 'counted_fillers' },
            tip: { status: 'not_saved' },
            comparisons: COMPARED,
        });
    });

    it('not comparable: links the original with no values', async () => {
        tables.progress_recommendation_attempts = [attempt({ lifecycle: 'not_comparable', outcome: 'not_comparable', next_comparable_session_id: null })];
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            status: 'repeat', originalSessionId: 'A', lifecycle: 'not_comparable', outcome: 'not_comparable', repeatResult: null,
        });
    });

    it('none: the original itself, an unrelated newer session, and a session no attempt names are not repeats', async () => {
        expect(await loadRepeatOrigin('A', USER)).toEqual({ status: 'none', sessionId: 'A' });
        expect(await loadRepeatOrigin('C', USER)).toEqual({ status: 'none', sessionId: 'C' });
        tables.progress_recommendation_attempts = [];
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
    });

    it('none: a pending or abandoned attempt never makes this session a repeat', async () => {
        for (const lifecycle of ['pending', 'abandoned']) {
            tables.progress_recommendation_attempts = [attempt({ lifecycle, outcome: lifecycle === 'pending' ? null : 'not_completed' })];
            expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
            ignoreFilters.progress_recommendation_attempts = true;
            expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
            ignoreFilters.progress_recommendation_attempts = false;
        }
    });

    it("another account's attempt or recommendation is never matched, even when a read returns it", async () => {
        tables.progress_recommendation_attempts = [attempt({ user_id: 'user-2' })];
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
        ignoreFilters.progress_recommendation_attempts = true;
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });

        tables.progress_recommendation_attempts = [attempt()];
        tables.progress_recommendations[0].user_id = 'user-2';
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
    });

    it('none: a row for another practice session is never matched, and two attempts naming one take are ambiguous', async () => {
        ignoreFilters.progress_recommendation_attempts = true;
        tables.progress_recommendation_attempts = [attempt({ practice_session_id: 'C', next_comparable_session_id: 'C' })];
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
        ignoreFilters.progress_recommendation_attempts = false;
        tables.progress_recommendation_attempts = [attempt(), attempt({ id: 'att-2' })];
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'none', sessionId: 'B' });
    });

    it('a completed attempt whose next-comparable session is not this one shows no values', async () => {
        tables.progress_recommendation_attempts = [attempt({ next_comparable_session_id: 'C' })];
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            status: 'repeat', originalSessionId: 'A', lifecycle: 'completed', repeatResult: { status: 'unavailable' },
        });
    });

    it('completed with unreadable values: missing, ineligible or cross-cohort evidence is unavailable, never zero', async () => {
        const cases: Array<() => void> = [
            () => { tables.session_progress_evaluations = tables.session_progress_evaluations.filter((row) => row.session_id !== 'B'); },
            () => { tables.session_progress_evaluations = tables.session_progress_evaluations.filter((row) => row.session_id !== 'A'); },
            () => { tables.session_progress_evaluations[0] = ev('A', { eligible: false }); },
            () => { tables.session_progress_evaluations[1] = ev('B', { cohort_key: 'cloud|v1|base|clarity_v1' }); },
            () => { tables.progress_recommendations[0].source_metric_value = null; },
            () => { errors.session_progress_evaluations = { code: '08006' }; },
        ];
        for (const breakIt of cases) {
            beforeEachReset();
            breakIt();
            expect(await loadRepeatOrigin('B', USER)).toMatchObject({ status: 'repeat', lifecycle: 'completed', repeatResult: { status: 'unavailable' } });
        }
    });

    it('a read failure is an error, never "not a repeat"', async () => {
        for (const table of ['progress_recommendation_attempts', 'progress_recommendations', 'sessions']) {
            errors = { [table]: { code: '08006', message: 'network' } };
            expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'error', sessionId: 'B' });
        }
    });

    it('an original with no usable timestamp still links, without a date', async () => {
        tables.sessions[0].created_at = 'not-a-date';
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ status: 'repeat', originalSessionId: 'A', originalCreatedAt: null });
    });

    it('reads nothing without a signed-in owner', async () => {
        expect(await loadRepeatOrigin('B', '')).toEqual({ status: 'none', sessionId: 'B' });
        expect(from).not.toHaveBeenCalled();
    });
});

describe('outcome 4 same-target comparison: a repeat is measured against its own original, on the original\'s target', () => {
    it("is measured on the original's saved target, not on what this repeat would recommend for itself", async () => {
        // The original's saved target is pace; this repeat's own fillers are high, so its own takeaway would pick filler rate.
        Object.assign(tables.progress_recommendations[0], { target_metric: 'pace', target_direction: 'increase', target_value: 150, target_units: 'wpm', source_metric_value: 142 });
        tables.session_progress_evaluations[1] = ev('B', { wpm: 151, filler_count: 30, word_count: 250 });
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            status: 'repeat', originalSessionId: 'A',
            target: { metric: 'pace', direction: 'increase', targetValue: 150, units: 'wpm' },
            repeatResult: { status: 'available', metric: 'pace', direction: 'increase', units: 'wpm', before: 142, after: 151 },
        });
    });

    it("before is the value saved with the original's target, even if the original's evaluation reads differently later", async () => {
        tables.session_progress_evaluations[0] = ev('A', { filler_count: 20 });
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ repeatResult: { status: 'available', before: (4 / 245) * 100, after: 0.8 } });
    });

    it('#38: both sides are re-measured on the counted words, and the old outcome is marked as conflicting', async () => {
        tables.sessions[0].filler_counts = { um: 2, so: 2 }; // the server counted 4 of 245 words
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ repeatResult: { status: 'available', before: (2 / 245) * 100, after: 0.8, legacyConflict: true } });
        tables.sessions[0].filler_counts = null;
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ repeatResult: { status: 'unavailable', legacyConflict: true } });
    });

    it('#1818: takes counted in different ways show their pace and pauses, and no filler movement', async () => {
        tables.sessions[1].pause_metrics = { fillerPass: 1 };
        const mixed = await loadRepeatOrigin('B', USER);
        expect(mixed).toMatchObject({ repeatResult: { status: 'unavailable', legacyConflict: true, fillerMethodDiffers: true },
            comparisons: { countedFillers: null, fillerMethodDiffers: true, pace: { before: expect.any(Number), after: expect.any(Number) } } });
        tables.sessions[0].pause_metrics = { fillerPass: 1 };
        expect(await loadRepeatOrigin('B', USER), 'control: both used the filler pass').toMatchObject({ repeatResult: { status: 'available', after: 0.8 } });
    });

    it('#38: another owner\'s row never supplies the counts', async () => {
        ignoreFilters.sessions = true;
        tables.sessions.push({ id: 'B', user_id: 'someone-else', created_at: '2025-01-17T15:00:00.000Z', filler_counts: { um: 1 } });
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ repeatResult: { status: 'unavailable' } });
    });

    it('compares against the session whose target was practised, not the previous comparable session in between', async () => {
        // A2 was recorded after A and before B, and is B's previous comparable session; the practised target is still A's.
        tables.sessions.splice(1, 0, { id: 'A2', created_at: '2025-01-17T14:30:00.000Z' });
        tables.session_progress_evaluations.push(ev('A2', { filler_count: 12, word_count: 240 }));
        tables.session_progress_evaluations[1] = ev('B', { filler_count: 2, word_count: 250, previous_comparable_session_id: 'A2' });
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            status: 'repeat', originalSessionId: 'A', originalCreatedAt: '2025-01-17T14:00:00.000Z',
            repeatResult: { status: 'available', before: (4 / 245) * 100, after: 0.8 },
        });
    });

    it("after is this repeat's own value, never a newer session's, even when a read returns every evaluation", async () => {
        ignoreFilters.session_progress_evaluations = true;
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ repeatResult: { status: 'available', after: 0.8 } });
        expect(await loadRepeatOrigin('C', USER)).toEqual({ status: 'none', sessionId: 'C' });
    });

    it("the original's own Progress and the repeat's page read the same target and the same stored result", async () => {
        const original = await loadSessionProgress('A', USER);
        const repeat = await loadRepeatOrigin('B', USER);
        if (original.status !== 'eligible' || repeat.status !== 'repeat') throw new Error(`unexpected ${original.status} / ${repeat.status}`);
        expect(repeat.target).toEqual(original.takeaways.target);
        expect(repeat.repeatResult).toEqual(original.repeatResult);
        expect(original.latestAttempt).toMatchObject({ lifecycle: repeat.lifecycle, outcome: repeat.outcome });
    });
});

describe('outcome 4 parity: the repeat shows exactly what the original session\'s Progress shows', () => {
    // `loadRepeatOrigin` mirrors `loadSessionProgress`'s `loadRepeatResult` while that file stays byte-identical for
    // AHT-01. Both readers run over the same rows here; any drift in the guards or the derivation fails.
    const scenarios: Array<[string, () => void]> = [
        ['filler rate, moved', () => {}],
        ['filler rate, did not move', () => { tables.progress_recommendation_attempts[0].outcome = 'did_not_move'; tables.session_progress_evaluations[1] = ev('B', { filler_count: 9, word_count: 250 }); tables.sessions[1].filler_counts = { um: 9 }; }],
        ['filler rate, the server counted other words too', () => { tables.sessions[0].filler_counts = { um: 2, so: 2 }; }],
        ['filler rate, counted in different ways', () => { tables.sessions[1].pause_metrics = { fillerPass: 1 }; }],
        ['filler rate, a take without a saved map', () => { tables.sessions[1].filler_counts = null; }],
        ['pace, increase', () => { Object.assign(tables.progress_recommendations[0], { target_metric: 'pace', target_direction: 'increase', target_units: 'wpm', source_metric_value: 142 }); tables.session_progress_evaluations[1] = ev('B', { wpm: 150 }); }],
        ['pace, measured over different parts of the two takes', () => { Object.assign(tables.progress_recommendations[0], { target_metric: 'pace', target_direction: 'increase', target_units: 'wpm', source_metric_value: 142 }); tables.sessions[1].pause_metrics = { speechSpanSeconds: 80 }; }],
        ['pace, both measured over speech', () => { Object.assign(tables.progress_recommendations[0], { target_metric: 'pace', target_direction: 'increase', target_units: 'wpm', source_metric_value: 142 }); for (const row of tables.sessions) row.pause_metrics = { speechSpanSeconds: 80 }; }],
        ['clear delivery, pace measured over different parts', () => { Object.assign(tables.progress_recommendations[0], { target_metric: 'clear_delivery', target_direction: 'maintain', target_units: 'clear-delivery points', source_metric_value: 88 }); tables.sessions[0].pause_metrics = { speechSpanSeconds: 80 }; }],
        ['clear delivery, maintain', () => { Object.assign(tables.progress_recommendations[0], { target_metric: 'clear_delivery', target_direction: 'maintain', target_units: 'clear-delivery points', source_metric_value: 88 }); }],
        ['repeat evaluation missing', () => { tables.session_progress_evaluations.splice(1, 1); }],
        ['repeat ineligible', () => { tables.session_progress_evaluations[1] = ev('B', { eligible: false }); }],
        ['repeat in another cohort', () => { tables.session_progress_evaluations[1] = ev('B', { cohort_key: 'cloud|v1|base|clarity_v1' }); }],
        ['repeat evidence incomplete', () => { tables.session_progress_evaluations[1] = ev('B', { error_marker_count: null }); }],
        ['repeat lacks the metric', () => { tables.session_progress_evaluations[1] = ev('B', { word_count: 0 }); }],
        ['stored source value missing', () => { tables.progress_recommendations[0].source_metric_value = null; }],
        ['stored source value not finite', () => { tables.progress_recommendations[0].source_metric_value = Number.POSITIVE_INFINITY; }],
        ['completed with a non-movement outcome', () => { tables.progress_recommendation_attempts[0].outcome = 'not_completed'; }],
    ];
    it.each(scenarios)('%s', async (_name, arrange) => {
            arrange();
            const original = await loadSessionProgress('A', USER);
            const repeat = await loadRepeatOrigin('B', USER);
            expect(original.status).toBe('eligible');
            expect(repeat.status).toBe('repeat');
            const fromOriginal = original.status === 'eligible' ? original.repeatResult : undefined;
            const fromRepeat = repeat.status === 'repeat' ? repeat.repeatResult : undefined;
            expect(fromOriginal).toBeTruthy();
            expect(fromRepeat).toEqual(fromOriginal);
    });
});

/** Restores the fixture inside a loop (the module-level `beforeEach` runs once per test). */
function beforeEachReset(): void {
    errors = {};
    tables.progress_recommendations[0].source_metric_value = (4 / 245) * 100;
    tables.session_progress_evaluations = [ev('A'), ev('B', { filler_count: 2, word_count: 250 }), ev('C', { filler_count: 0, word_count: 300 })];
}

describe('outcome 4 D2: the tip the repeat practised', () => {
    it('reads the server-snapshotted tip from the attempt, trimmed, beside the stored result', async () => {
        tables.progress_recommendation_attempts = [attempt({ practised_tip: '  Pause instead of saying um.  ' })];
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ status: 'repeat', tip: { status: 'saved', text: 'Pause instead of saying um.' } });
        expect(selects[0]).toContain('practised_tip');
        // The tip changes nothing measured.
        expect(view).toMatchObject({ outcome: 'moved', repeatResult: { status: 'available', after: 0.8 } });
    });

    it('wrong take: only the tip bound to THIS repeat by its own owner is shown, never another take\'s or account\'s', async () => {
        // Every read returns every row, as a mis-scoped query would: the loader must still pick this repeat's attempt.
        ignoreFilters.progress_recommendation_attempts = true;
        tables.progress_recommendation_attempts = [
            attempt({ id: 'att-other-take', practice_session_id: 'C', next_comparable_session_id: 'C', practised_tip: 'Tip for C.' }),
            attempt({ id: 'att-other-owner', user_id: 'user-2', practised_tip: 'Another account\'s tip.' }),
            attempt({ id: 'att-this', practised_tip: 'Pause instead of saying um.' }),
        ];
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ status: 'repeat', originalSessionId: 'A',
            tip: { status: 'saved', text: 'Pause instead of saying um.' } });
        // The other take's page shows its own tip, not this repeat's.
        expect(await loadRepeatOrigin('C', USER)).toMatchObject({ tip: { status: 'saved', text: 'Tip for C.' } });
    });

    it('a not-comparable repeat still shows the tip it practised', async () => {
        tables.progress_recommendation_attempts = [attempt({
            lifecycle: 'not_comparable', outcome: 'not_comparable', next_comparable_session_id: null, practised_tip: 'Slow down.',
        })];
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ lifecycle: 'not_comparable', tip: { status: 'saved', text: 'Slow down.' } });
    });

    it('no tip, a blank, a non-string or an over-long value is "not saved", never shown', async () => {
        for (const practised_tip of [null, undefined, '', '   ', 42, { text: 'x' }, 'x'.repeat(4001)]) {
            tables.progress_recommendation_attempts = [attempt({ practised_tip })];
            expect(await loadRepeatOrigin('B', USER)).toMatchObject({ status: 'repeat', tip: { status: 'not_saved' } });
        }
    });

    it('before the migration: the missing column falls back to the old read and says nothing about a tip', async () => {
        tipColumnMissing = true;
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ status: 'repeat', originalSessionId: 'A', outcome: 'moved', tip: { status: 'unavailable' } });
        expect(selects).toHaveLength(2);
        expect(selects[1]).not.toContain('practised_tip');
    });

    it('any other attempt read error is still an error, not a fallback', async () => {
        errors.progress_recommendation_attempts = { code: '42703', message: 'column foo does not exist' };
        expect(await loadRepeatOrigin('B', USER)).toEqual({ status: 'error', sessionId: 'B' });
        expect(selects).toHaveLength(1);
    });
});

describe('Open Mic repeat pace comparison in loadRepeatOrigin (flag VITE_REPEAT_PACE_COMPARISON_ENABLED)', () => {
    const tablesRead = () => from.mock.calls.map(([table]) => table);
    const openMicTakes = (b: Row = {}) => {
        tables.sessions = [
            { id: 'A', user_id: USER, product: 'open_mic', created_at: '2025-01-17T14:00:00.000Z', filler_counts: { um: 4 } },
            { id: 'B', user_id: USER, product: 'open_mic', created_at: '2025-01-17T15:00:00.000Z', filler_counts: { um: 2 } },
        ];
        tables.session_progress_evaluations = [
            ev('A', { user_id: USER, duration_seconds: 100, wpm: 150 }),
            ev('B', { user_id: USER, duration_seconds: 95, filler_count: 2, word_count: 250, wpm: 120, ...b }),
        ];
    };
    afterEach(() => { vi.unstubAllEnvs(); });

    it('flag off (default): no pace key and no extra read; the view is exactly today\'s', async () => {
        openMicTakes();
        const view = await loadRepeatOrigin('B', USER);
        expect(view).not.toHaveProperty('pace');
        expect(tablesRead().filter((t) => t === 'sessions')).toHaveLength(1);
        expect(tablesRead().filter((t) => t === 'session_progress_evaluations')).toHaveLength(1);
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'yes');
        expect(await loadRepeatOrigin('B', USER)).not.toHaveProperty('pace');
    });

    it('flag on: compares the two Open Mic takes on pace', async () => {
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'true');
        openMicTakes();
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            status: 'repeat', lifecycle: 'completed', repeatResult: { status: 'available' },
            pace: { status: 'compared', beforeWpm: 150, afterWpm: 120, changePercent: -20, band: 'changed' },
        });
    });

    it('flag on: a not-comparable repeat still gets its own pace line (here, a too-short take)', async () => {
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'true');
        openMicTakes({ eligible: false, exclusion_reasons: ['too_short'], wpm: null, cohort_key: null });
        tables.progress_recommendation_attempts = [attempt({ lifecycle: 'not_comparable', outcome: 'not_comparable', next_comparable_session_id: null })];
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            lifecycle: 'not_comparable', pace: { status: 'cant_compare', reason: 'not_eligible', exclusionReason: 'too_short' },
        });
    });

    it('flag on: a Focus Points loop is not an Open Mic comparison', async () => {
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'true');
        openMicTakes();
        tables.sessions = tables.sessions.map((row) => ({ ...row, product: 'focus_points' }));
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ pace: { status: 'cant_compare', reason: 'not_open_mic' } });
    });

    it('flag on: a read error makes pace unavailable and leaves the rest of the block standing', async () => {
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'true');
        openMicTakes();
        errors.session_progress_evaluations = { code: '500', message: 'boom' };
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ status: 'repeat', originalSessionId: 'A', pace: { status: 'unavailable' } });
    });

    it('flag on: another account\'s rows served by a wider read are ignored (pace unavailable, never compared)', async () => {
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'true');
        openMicTakes();
        tables.session_progress_evaluations = tables.session_progress_evaluations.map((row) => row.session_id === 'B' ? { ...row, user_id: 'someone-else' } : row);
        ignoreFilters.session_progress_evaluations = true;
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ pace: { status: 'unavailable' } });
    });

    it('flag on: a duplicate evaluation for a take is unavailable, never a guess', async () => {
        vi.stubEnv('VITE_REPEAT_PACE_COMPARISON_ENABLED', 'true');
        openMicTakes();
        tables.session_progress_evaluations.push(ev('B', { user_id: USER, duration_seconds: 95, wpm: 200 }));
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ pace: { status: 'unavailable' } });
    });
});

describe('supplemental linked-repeat comparisons', () => {
    function pair() {
        tables.session_progress_evaluations = [
            ev('A', { clarity_raw: 84, duration_seconds: 120 }),
            ev('B', { clarity_raw: 89, duration_seconds: 60, filler_count: 2, word_count: 250 }),
            ev('C', { clarity_raw: 100, duration_seconds: 60 }),
        ];
        tables.sessions = tables.sessions.map(row => ({
            ...row, user_id: USER, status: 'completed', product: 'open_mic',
            pause_metrics: row.id === 'A'
                ? { silencePercentage: 12, transitionPauses: 2, extendedPauses: 4, longestPause: 2.4 }
                : { silencePercentage: 6, transitionPauses: 3, extendedPauses: 1, longestPause: 1.8 },
        }));
    }
    it('shows same-cohort pace, counted fillers and long pauses per minute for only the linked two takes', async () => {
        pair();
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            comparisons: { ...COMPARED, extendedPausesPerMinute: { before:2, after:1 } },
        });
    });
    it('withholds every measure when a row is another owner even if the query returns it', async () => {
        pair();
        tables.sessions[1].user_id = 'another-user';
        ignoreFilters.sessions = true;
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            comparisons: { pace: null, countedFillers: null, extendedPausesPerMinute: null },
        });
    });
    it('withholds pause comparisons on an unobservable all-zero snapshot, not pace or fillers', async () => {
        pair();
        tables.sessions[1].pause_metrics = { silencePercentage:0, transitionPauses:0, extendedPauses:0, longestPause:0 };
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            comparisons: { ...COMPARED, extendedPausesPerMinute: null },
        });
    });
    it('recognizes zero extended pauses when shorter measured pauses prove the snapshot is not default zero', async () => {
        pair();
        tables.sessions[1].pause_metrics = { silencePercentage:3, transitionPauses:2, extendedPauses:0, longestPause:1.1 };
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({
            comparisons: { ...COMPARED, extendedPausesPerMinute: { before:2, after:0 } },
        });
    });
    it.each([['old then new', undefined, 50], ['new then old', 100, undefined], ['a speech length the take cannot have', 100, 66]])(
        'criterion 6: %s: no pace or pause change, and no goal verdict values, with the repeat link still there', async (_name, before, after) => {
            pair();
            Object.assign(tables.progress_recommendations[0], { target_metric: 'pace', target_direction: 'increase', target_units: 'wpm', source_metric_value: 142 });
            [before, after].forEach((speechSpanSeconds, i) => { if (speechSpanSeconds) tables.sessions[i].pause_metrics = { ...(tables.sessions[i].pause_metrics as Row), speechSpanSeconds }; });
            expect(await loadRepeatOrigin('B', USER)).toMatchObject({
                status: 'repeat', originalSessionId: 'A', repeatResult: { status: 'unavailable', paceMethodDiffers: true },
                comparisons: { pace: null, paceMethodDiffers: true, countedFillers: COMPARED.countedFillers, extendedPausesPerMinute: null },
            });
        });
    it('CONTROL: a Focus Points repeat, both measured over speech, keeps its link and compares', async () => {
        pair();
        for (const row of tables.sessions) Object.assign(row, { product: 'focus_points', pause_metrics: { ...(row.pause_metrics as Row), speechSpanSeconds: 50 } });
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ status: 'repeat', lifecycle: 'completed', originalSessionId: 'A',
            comparisons: { pace: COMPARED.pace, extendedPausesPerMinute: { before: 60 * 4 / 50, after: 60 * 1 / 50 } } });
    });
    it('CONTROL: two takes both measured over speech still compare pace', async () => {
        pair();
        for (const row of tables.sessions) row.pause_metrics = { ...(row.pause_metrics as Row), speechSpanSeconds: 50 };
        const view = await loadRepeatOrigin('B', USER);
        expect(view).toMatchObject({ comparisons: { pace: COMPARED.pace } });
        expect(JSON.stringify(view)).not.toContain('paceMethodDiffers');
    });
    it('CASUALTY: clarity is never part of a repeat comparison', async () => {
        pair();
        expect(JSON.stringify(await loadRepeatOrigin('B', USER))).not.toMatch(/clarity/);
    });
    it('CASUALTY: a take with only everyday words ("like", "so") has no measured filler to compare', async () => {
        pair();
        tables.sessions[1].filler_counts = { like: 9, so: 4 };
        expect(await loadRepeatOrigin('B', USER)).toMatchObject({ comparisons: { pace: COMPARED.pace, countedFillers: null } });
    });
    it('does not compare a different recording setup', async () => {
        pair();
        tables.session_progress_evaluations[1].cohort_key = 'different';
        expect(await loadRepeatOrigin('B', USER)).not.toHaveProperty('comparisons');
    });
});
