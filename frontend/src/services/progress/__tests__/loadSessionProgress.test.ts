import { describe, it, expect, vi, beforeEach } from 'vitest';

let current: Record<string, unknown> | null = null;
let references: Record<string, unknown>[] = [];
let recommendation: Record<string, unknown> | null = null;
let recommendationError: unknown = null;
let attempt: Record<string, unknown> | null = null;
let currentError: unknown = null;
let currentSession: Record<string, unknown> | null = { created_at: '2026-08-03T12:00:00Z' };
let priorSessions: Record<string, unknown>[] = [];
let priorError: unknown = null;
let chronologyRows: Record<string, unknown>[] = [];
let priorOrFilters: string[] = [];
// #1548: evaluations served to an exact `.eq('session_id', id)` read other than the current session's.
let evaluationsById: Record<string, Record<string, unknown> | null> = {};
let evaluationByIdError: unknown = null;
let evaluationReads: string[] = [];
// #38: the saved per-word map of each take, served only to a read that asks for it.
let fillerCountsById: Record<string, unknown> = {};
let measurementsById: Record<string, unknown> = {};

const rec = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    target_metric: 'filler_rate',
    target_direction: 'decrease',
    target_value: 3,
    target_units: 'percent of words',
    shown_text: 'Cut filler words toward 3%',
    ...over,
});

function query(table: string) {
    const state: { inMode: boolean; sessionId: string | null; ids: string[]; id: string | null; owner: string | null; fillers: boolean } = { inMode: false, sessionId: null, ids: [], id: null, owner: null, fillers: false };
    const chain: Record<string, unknown> = {};
    chain.select = (fields?: string) => { state.fillers = table === 'sessions' && !!fields?.includes('filler_counts'); return chain; };
    chain.eq = (column: string, value: unknown) => {
        if (column === 'session_id' && typeof value === 'string') state.sessionId = value;
        if (column === 'id' && typeof value === 'string') state.id = value;
        if (column === 'user_id' && typeof value === 'string') state.owner = value;
        return chain;
    };
    chain.neq = () => chain;
    chain.lt = () => chain;
    chain.or = (filter: string) => { priorOrFilters.push(filter); return chain; };
    chain.in = (_column: string, ids: string[]) => { state.inMode = true; state.ids = ids; return chain; };
    chain.order = () => chain;
    chain.limit = () => chain;
    chain.maybeSingle = async () => {
        if (table === 'session_progress_evaluations' && state.sessionId && state.sessionId in evaluationsById) {
            evaluationReads.push(state.sessionId);
            return { data: evaluationsById[state.sessionId], error: evaluationByIdError };
        }
        if (table === 'session_progress_evaluations') return { data: current, error: currentError };
        if (table === 'progress_recommendations') return { data: recommendation, error: recommendationError };
        if (state.fillers) return { data: state.owner === 'owner-1' && state.id && state.id in fillerCountsById ? { id: state.id, filler_counts: fillerCountsById[state.id] } : null, error: null };
        if (table === 'sessions') return { data: currentSession, error: priorError };
        return { data: attempt, error: null };
    };
    chain.then = (resolve: (value: unknown) => void) => resolve(state.fillers
        ? { data: state.ids.filter((id) => state.owner === 'owner-1' && id in fillerCountsById).map((id) => ({ id, filler_counts: fillerCountsById[id], pause_metrics: measurementsById[id] ?? null, duration: 100 })), error: null }
        : table === 'sessions'
        ? { data: state.inMode ? chronologyRows : priorSessions, error: priorError }
        : { data: state.inMode ? references : null, error: null });
    return chain;
}
const from = vi.fn((table: string) => query(table));
const rpc = vi.fn();
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ from, rpc }) }));
import { loadSessionProgress } from '../loadSessionProgress';

const ev = (session_id: string, over: Record<string, unknown> = {}) => ({
    session_id, eligible: true, exclusion_reasons: [], clarity_raw: 90, filler_count: 3, error_marker_count: 0, wpm: 140,
    word_count: 200, cohort_key: 'private|v2|base|clarity_v1', baseline_session_id: null,
    previous_comparable_session_id: null, ...over,
});

beforeEach(() => {
    current = null; references = []; recommendation = rec('rec-default'); recommendationError = null; attempt = null; currentError = null;
    currentSession = { created_at: '2026-08-03T12:00:00Z' }; priorSessions = []; priorError = null; from.mockClear();
    chronologyRows = [
        { id: 's0', created_at: '2026-08-03T10:00:00Z' },
        { id: 's1', created_at: '2026-08-03T11:00:00Z' },
        { id: 's2', created_at: '2026-08-03T12:00:00Z' },
    ];
    priorOrFilters = [];
    evaluationsById = {}; evaluationByIdError = null; evaluationReads = [];
    rpc.mockReset();
    rpc.mockImplementation(async (name: string) => {
        if (name === 'record_progress_recommendation') recommendation = rec('rec-recovered');
        return { data: 'rec-recovered', error: null };
    });
});

describe('#1047 U2 loadSessionProgress', () => {
    it('distinguishes missing evaluation, ineligible evidence, and query failure', async () => {
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'insufficient' });
        current = ev('s2', { eligible: false, exclusion_reasons: ['too_few_words'] });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'ineligible', reasons: ['too_few_words'] });
        currentError = { message: 'offline' };
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'error' });
    });

    it.each([
        ['missing', null],
        ['negative', -1],
        ['fractional', 1.5],
    ])('refuses an eligible-marked row with %s filler evidence before producing coaching', async (_label, filler_count) => {
        current = ev('s2', { filler_count });
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({
            status: 'unavailable',
            message: 'Progress evidence is incomplete for this session.',
        });
        expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
        ['missing', null],
        ['negative', -1],
        ['fractional', 1.5],
    ])('refuses an eligible-marked row with %s error-marker evidence before producing coaching', async (_label, error_marker_count) => {
        current = ev('s2', { error_marker_count });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({
            status: 'unavailable',
            message: 'Progress evidence is incomplete for this session.',
        });
        expect(rpc).not.toHaveBeenCalled();
    });

    it('refuses movement when a persisted comparison row has incomplete evidence', async () => {
        current = ev('s2', { baseline_session_id: 's1', previous_comparable_session_id: 's1' });
        references = [ev('s1', { clarity_raw: 84, error_marker_count: null })];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.direction.deltaPoints).toBeNull();
        expect(view.disclosure).toBeNull();
    });

    it('uses persisted baseline/previous references without client history', async () => {
        current = ev('s2', { clarity_raw: 90, baseline_session_id: 's0', previous_comparable_session_id: 's1' });
        references = [ev('s1', { clarity_raw: 84 }), ev('s0', { clarity_raw: 80 })];
        recommendation = rec('rec-2');
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view.status).toBe('eligible');
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.direction.direction).toBe('improved');
        expect(view.direction.deltaPoints).toBe(6); // previous=84, not first baseline=80
        // G18: the panel states the MOVE in the app's own clarity unit; the relative percent stays as
        // inspectable evidence in the disclosure, never as displayed copy.
        expect(view.direction.text).toBe('Clearer than your previous comparable session: 84% → 90%.');
        expect(view.direction.text).not.toMatch(/7\.1%/);
        // The quiet long-term line follows the same G18 rule as the headline: scores, not a percent-of-previous.
        expect(view.baselineContext).toBe('Clearer than your first comparable session: 80% → 90%.');
        expect(view.comparison).toBe('previous');
        expect(view.recommendationId).toBe('rec-2');
        // Inspectable evidence disclosure: the validated reference session, cohort/mode, inputs, and units.
        expect(view.disclosure).toMatchObject({
            referenceSessionId: 's1',
            referenceRole: 'previous comparable session',
            alsoFirstComparable: false,
            cohortKey: 'private|v2|base|clarity_v1',
            currentClarityPoints: 90,
            referenceClarityPoints: 84,
            deltaPoints: 6,
            units: 'clear-delivery points',
        });
        expect(view.disclosure?.deltaPercent).toBeCloseTo(7.142857142857142, 6);
    });

    it('#1254: an INTERVENING ineligible recording is skipped, and the comparison is the previous COMPARABLE session, not the last one', async () => {
        // s1 is the most recent prior recording but is not comparable (ineligible), so the persisted comparison is s0.
        current = ev('s2', { clarity_raw: 90, baseline_session_id: 's0', previous_comparable_session_id: 's0' });
        // The ineligible s1 evaluation is present (newer, and a worse 60) — the loader must still use the persisted s0.
        references = [ev('s1', { eligible: false, exclusion_reasons: ['too_few_words'], clarity_raw: 60 }), ev('s0', { clarity_raw: 80 })];
        recommendation = rec('rec-1254');
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view.status).toBe('eligible');
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.disclosure).toMatchObject({ referenceSessionId: 's0', referenceRole: 'previous comparable session' });
        expect(view.direction.deltaPoints).toBe(10);
        // PO/Sam 2026-12-24: the observation is a fact about this take, never the older clear-delivery movement.
        expect(view.takeaways.whatWorked).not.toMatch(/clearer|last session/i);
    });

    it('uses the sole prior evaluation as both baseline and previous on the first comparison', async () => {
        current = ev('s2', { clarity_raw: 90, baseline_session_id: 's1', previous_comparable_session_id: 's1' });
        references = [ev('s1', { clarity_raw: 84 })];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'previous' });
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.direction).toMatchObject({ direction: 'improved', deltaPoints: 6 });
    });

    it.each([
        ['future timestamp', 's1', '2026-08-03T13:00:00Z'],
        ['equal-time higher id', 's3', '2026-08-03T12:00:00Z'],
    ])('rejects a %s persisted reference from comparison arithmetic', async (_label, referenceId, created_at) => {
        current = ev('s2', { baseline_session_id: referenceId, previous_comparable_session_id: referenceId });
        references = [ev(referenceId, { clarity_raw: 10 })];
        chronologyRows = [{ id: referenceId, created_at }, { id: 's2', created_at: '2026-08-03T12:00:00Z' }];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.direction.deltaPoints).toBeNull();
    });

    it('consumes equal-timestamp A/B/C/D same-mode predecessors with the server tuple order', async () => {
        const timestamp = '2026-08-03T12:00:00Z';

        current = ev('c', { cohort_key: 'private|v2|base|clarity_v1|objective', baseline_session_id: 'a', previous_comparable_session_id: 'a' });
        references = [ev('a', { cohort_key: current.cohort_key, clarity_raw: 80 })];
        chronologyRows = [{ id: 'a', created_at: timestamp }, { id: 'c', created_at: timestamp }];
        expect(await loadSessionProgress('c', 'owner-1')).toMatchObject({ status: 'eligible', comparison: 'previous' });

        current = ev('d', { cohort_key: 'private|v2|base|clarity_v1|freeform', baseline_session_id: 'b', previous_comparable_session_id: 'b' });
        references = [ev('b', { cohort_key: current.cohort_key, clarity_raw: 82 })];
        chronologyRows = [{ id: 'b', created_at: timestamp }, { id: 'd', created_at: timestamp }];
        expect(await loadSessionProgress('d', 'owner-1')).toMatchObject({ status: 'eligible', comparison: 'previous' });

        current = ev('a', { cohort_key: 'private|v2|base|clarity_v1|objective' });
        references = [];
        currentSession = { id: 'a', created_at: timestamp };
        priorSessions = [];
        expect(await loadSessionProgress('a', 'owner-1')).toMatchObject({ status: 'eligible', comparison: 'baseline' });
        expect(priorOrFilters[priorOrFilters.length - 1]).toBe(`created_at.lt.${timestamp},and(created_at.eq.${timestamp},id.lt.a)`);
    });

    it('does not let an invalid previous role influence a valid baseline', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: 's1' });
        references = [ev('s0', { clarity_raw: 80 }), ev('s1', { clarity_raw: 10 })];
        chronologyRows = [
            { id: 's0', created_at: '2026-08-03T10:00:00Z' },
            { id: 's1', created_at: '2026-08-03T13:00:00Z' },
            { id: 's2', created_at: '2026-08-03T12:00:00Z' },
        ];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.direction.deltaPoints).toBeNull();
    });

    it('does not fabricate baseline or movement when retention removed baseline but previous survives', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: 's1' });
        references = [ev('s1', { clarity_raw: 10 })];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.direction).toMatchObject({ direction: 'baseline', deltaPoints: null });
        expect(view.direction.text).toMatch(/restarted/i);
        expect(view.direction.text).not.toMatch(/established|moved|improved/i);
    });

    it('renders an explicit restart when a stored baseline exists but no previous comparable session does', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: null });
        references = [ev('s0', { cohort_key: 'older-cohort' })];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        const eligible = view as Extract<typeof view, { status: 'eligible' }>;
        expect(eligible.direction.text).toMatch(/restarted/i);
    });

    it('never compares an incompatible cohort even when a malformed stored reference names it', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: 's1' });
        references = [ev('s0', { clarity_raw: 10, cohort_key: 'other' }), ev('s1', { clarity_raw: 20, cohort_key: 'other' })];
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        const eligible = view as Extract<typeof view, { status: 'eligible' }>;
        expect(eligible.direction.deltaPoints).toBeNull();
    });

    it.each([
        ['missing', []],
        ['ineligible', [ev('s0', { eligible: false })]],
        ['self', [ev('s2')]],
        ['ambiguous', [ev('s0'), ev('s0')]],
    ])('fails closed for a %s persisted comparison reference', async (_label, rows) => {
        current = ev('s2', {
            baseline_session_id: _label === 'self' ? 's2' : 's0',
            previous_comparable_session_id: _label === 'ambiguous' ? 's0' : 's1',
        });
        references = rows;
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', comparison: 'restarted' });
        const eligible = view as Extract<typeof view, { status: 'eligible' }>;
        expect(eligible.direction.deltaPoints).toBeNull();
    });

    it('distinguishes first-ever baseline from a persisted prior different-cohort session', async () => {
        current = ev('s2');
        priorSessions = [];
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'eligible', comparison: 'baseline' });
        priorSessions = [{ id: 's-earlier' }];
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'eligible', comparison: 'restarted' });
    });

    it('fails closed when server chronology cannot be verified', async () => {
        current = ev('s2');
        priorError = { message: 'offline' };
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'error', message: expect.stringMatching(/history/) });
    });

    it('does not synthesize coaching when the server recommendation is missing', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: 's1' });
        references = [ev('s0'), ev('s1')];
        recommendation = null;
        rpc.mockResolvedValue({ data: null, error: { message: 'offline' } });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'unavailable' });
        recommendationError = { message: 'offline' };
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'error' });
    });

    it('recovers a missing recommendation by authoritative readback without duplicating on retry', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: 's1' });
        references = [ev('s0'), ev('s1')];
        recommendation = null;
        // The server committed but the RPC response was lost. Reconciliation must trust the row readback.
        rpc.mockImplementationOnce(async () => {
            recommendation = rec('rec-after-lost-success');
            return { data: null, error: { message: 'connection reset after commit' } };
        });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({
            status: 'eligible', recommendationId: 'rec-after-lost-success',
        });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({
            status: 'eligible', recommendationId: 'rec-after-lost-success',
        });
        expect(rpc.mock.calls.filter(([name]) => name === 'record_progress_recommendation')).toHaveLength(1);
    });

    it('reuses the stored recommendation contract after a hard reload instead of recomputing copy', async () => {
        current = ev('s2', { baseline_session_id: 's0', previous_comparable_session_id: 's1', filler_count: 80, wpm: 220 });
        references = [ev('s0'), ev('s1')];
        recommendation = rec('rec-stored', {
            target_metric: 'pace',
            target_direction: 'decrease',
            target_value: 150,
            target_units: 'words per minute',
            shown_text: 'Pause before each decision',
        });

        const firstRead = await loadSessionProgress('s2', 'owner-1');
        const reloadRead = await loadSessionProgress('s2', 'owner-1');
        for (const view of [firstRead, reloadRead]) {
            expect(view).toMatchObject({
                status: 'eligible',
                recommendationId: 'rec-stored',
                takeaways: {
                    practiceThisNext: 'Pause before each decision',
                    target: { metric: 'pace', direction: 'decrease', targetValue: 150, units: 'words per minute' },
                },
            });
        }
        expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
        ['missing copy', { shown_text: '' }],
        ['non-finite target', { target_value: Number.NaN }],
        ['unknown metric', { target_metric: 'confidence_score' }],
        ['unknown direction', { target_direction: 'maximize' }],
    ])('fails closed for a malformed stored recommendation: %s', async (_label, malformed) => {
        current = ev('s2');
        recommendation = rec('rec-malformed', malformed);
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ status: 'unavailable' });
    });

    it('exposes the latest stored attempt outcome', async () => {
        current = ev('s2');
        recommendation = rec('rec-2');
        attempt = { id: 'att-2', lifecycle: 'completed', outcome: 'moved' };
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', latestAttempt: { id: 'att-2', lifecycle: 'completed', outcome: 'moved' } });
    });
});

describe('#1548 the linked repeat result reads the persisted same-target pair', () => {
    // Source session s2: 9 fillers / 200 words = 4.5% of words; its recommendation stored source_metric_value 4.5.
    // The attempt's persisted next-comparable session is r1 (8 / 250 = 3.2%). `s9` is an unrelated, later session
    // the client might think of as "latest" — it must never be read.
    const completed = (over: Record<string, unknown> = {}) => ({
        id: 'att-done', lifecycle: 'completed', outcome: 'moved', next_comparable_session_id: 'r1', ...over,
    });
    beforeEach(() => {
        current = ev('s2', { filler_count: 9, word_count: 200 });
        recommendation = rec('rec-1548', { source_metric_value: 4.5 });
        attempt = completed();
        fillerCountsById = { s2: { um: 9 }, r1: { uh: 8 } };
        measurementsById = {};
        evaluationsById = {
            r1: ev('r1', { filler_count: 8, word_count: 250, wpm: 151, clarity_raw: 93 }),
            s9: ev('s9', { filler_count: 0, word_count: 400, wpm: 120, clarity_raw: 99 }),
        };
    });

    it('returns the stored before value and the server-derived after value in the stored units', async () => {
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({
            status: 'eligible',
            latestAttempt: { id: 'att-done', lifecycle: 'completed', outcome: 'moved' },
            repeatResult: { status: 'available', metric: 'filler_rate', direction: 'decrease', units: 'percent of words', before: 4.5, after: 3.2 },
        });
        expect(evaluationReads).toEqual(['r1']);
        // The public attempt view carries no session id; only the readmodel uses it.
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.latestAttempt).toEqual({ id: 'att-done', lifecycle: 'completed', outcome: 'moved' });
    });

    it.each([
        ['pace', 'words per minute', 160, 151],
        ['clear_delivery', 'points', 88, 93],
    ] as const)('derives %s exactly as the server does', async (target_metric, target_units, before, after) => {
        recommendation = rec('rec-1548', { target_metric, target_units, target_direction: 'increase', source_metric_value: before });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({
            repeatResult: { status: 'available', metric: target_metric, direction: 'increase', units: target_units, before, after },
        });
    });

    it('#38: both sides count only um, uh, ah and "you know"; dropping "so" is not an improvement', async () => {
        fillerCountsById = { s2: { um: 4, so: 5 }, r1: { uh: 5, like: 3 } }; // the server counted 9 and 8
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({
            repeatResult: { status: 'available', before: 2, after: 2, measurement: 'counted_fillers', legacyConflict: true },
        });
    });

    it.each([['filler_rate', 'percent of words', 4.5], ['clear_delivery', 'points', 88]] as const)('#1818: a %s repeat whose fillers were counted another way states no movement', async (target_metric, target_units, before) => {
        measurementsById = { r1: { fillerPass: 1 } };
        recommendation = rec('rec-1548', { target_metric, target_units, source_metric_value: before });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ repeatResult: { status: 'unavailable', legacyConflict: true, fillerMethodDiffers: true } });
        measurementsById = { s2: { fillerPass: 1 }, r1: { fillerPass: 1 } };
        expect(await loadSessionProgress('s2', 'owner-1'), 'control: both used the filler pass').toMatchObject({ repeatResult: { status: 'available' } });
    });

    it('#1818: pace never depends on how fillers were counted', async () => {
        measurementsById = { r1: { fillerPass: 1 } };
        recommendation = rec('rec-1548', { target_metric: 'pace', target_units: 'words per minute', target_direction: 'increase', source_metric_value: 160 });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ repeatResult: { status: 'available', metric: 'pace' } });
    });

    it('#1818: a take that could not be read is not said to be counted another way', async () => {
        fillerCountsById = { s2: { um: 9 } };
        measurementsById = { s2: { fillerPass: 1 } };
        const view = await loadSessionProgress('s2', 'owner-1');
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.repeatResult).toEqual({ status: 'unavailable', legacyConflict: true });
    });

    it('#38: a stored value counted on other words is not mixed with a counted repeat', async () => {
        recommendation = rec('rec-1548', { source_metric_value: 5.25 });
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ repeatResult: { status: 'available', before: 4.5, after: 3.2, legacyConflict: true } });
    });

    it.each([['another account', 'owner-2'], ['nobody signed in', null]])('#38 CASUALTY: %s reads no filler map, so the comparison is unavailable', async (_who, owner) => {
        expect(await loadSessionProgress('s2', owner)).toMatchObject({ repeatResult: { status: 'unavailable', legacyConflict: true } });
    });

    it.each([['original', { r1: { uh: 8 } }], ['repeat', { s2: { um: 9 } }]])('#38: no saved map for the %s is unavailable on both sides', async (_side, maps) => {
        fillerCountsById = maps;
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ repeatResult: { status: 'unavailable', legacyConflict: true } });
    });

    it.each([
        ['missing source_metric_value', () => { recommendation = rec('rec-1548', { source_metric_value: null }); }],
        ['non-finite source_metric_value', () => { recommendation = rec('rec-1548', { source_metric_value: Number.POSITIVE_INFINITY }); }],
        ['no next-comparable session', () => { attempt = completed({ next_comparable_session_id: null }); }],
        ['next-comparable is the source session', () => { attempt = completed({ next_comparable_session_id: 's2' }); evaluationsById.s2 = ev('s2'); }],
        ['deleted next evaluation', () => { evaluationsById.r1 = null; }],
        ['next evaluation read error', () => { evaluationByIdError = { message: 'offline' }; }],
        ['ineligible next evaluation', () => { evaluationsById.r1 = ev('r1', { eligible: false }); }],
        ['different cohort', () => { evaluationsById.r1 = ev('r1', { cohort_key: 'cloud|v1|x|clarity_v1' }); }],
        ['source cohort missing', () => { current = ev('s2', { filler_count: 9, word_count: 200, cohort_key: null }); }],
        ['row for another session id', () => { evaluationsById.r1 = ev('r9'); }],
        ['zero words', () => { evaluationsById.r1 = ev('r1', { word_count: 0 }); }],
        ['missing filler count', () => { evaluationsById.r1 = ev('r1', { filler_count: null }); }],
        ['non-finite filler count', () => { evaluationsById.r1 = ev('r1', { filler_count: Number.NaN }); }],
    ])('is unavailable — never zero — for %s', async (_label, arrange) => {
        arrange();
        const view = await loadSessionProgress('s2', 'owner-1');
        expect(view).toMatchObject({ status: 'eligible', repeatResult: { status: 'unavailable' } });
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.repeatResult).toEqual({ status: 'unavailable' });
        expect(evaluationReads).not.toContain('s9');
    });

    it.each([
        ['pace', { wpm: null }],
        ['clear_delivery', { clarity_raw: Number.NaN }],
    ] as const)('is unavailable when the next evaluation lacks the %s value', async (target_metric, missing) => {
        recommendation = rec('rec-1548', { target_metric, source_metric_value: 100 });
        evaluationsById.r1 = ev('r1', missing);
        expect(await loadSessionProgress('s2', 'owner-1')).toMatchObject({ repeatResult: { status: 'unavailable' } });
    });

    // Sam 1793055247.293479 / 1793055263.986119: completeness parity with opening the linked session itself. The
    // persisted eligible payload does not require every input, so an `eligible` row can still be incomplete.
    it.each([
        ['filler_rate next row with valid fillers/words but wpm=null', 'filler_rate', 'percent of words', { wpm: null }],
        ['pace next row with wpm=151 but missing clarity/error evidence', 'pace', 'words per minute', { wpm: 151, clarity_raw: null, error_marker_count: null }],
    ] as const)('parity: %s is unavailable here AND incomplete in the normal loader', async (_label, target_metric, target_units, incomplete) => {
        recommendation = rec('rec-1548', { target_metric, target_units, source_metric_value: 4.5 });
        evaluationsById.r1 = ev('r1', { filler_count: 8, word_count: 250, ...incomplete });
        const view = await loadSessionProgress('s2', 'owner-1');
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.repeatResult).toEqual({ status: 'unavailable' });

        // The same row, opened as its own session by the unchanged normal loader, is "evidence is incomplete".
        evaluationsById = {};
        current = ev('r1', { filler_count: 8, word_count: 250, ...incomplete });
        expect(await loadSessionProgress('r1', 'owner-1')).toMatchObject({
            status: 'unavailable', message: 'Progress evidence is incomplete for this session.',
        });
    });

    it.each([
        ['pending', null],
        ['not_comparable', 'not_comparable'],
        ['abandoned', 'not_completed'],
    ])('reads no values for a %s attempt', async (lifecycle, outcome) => {
        attempt = completed({ lifecycle, outcome, next_comparable_session_id: lifecycle === 'not_comparable' ? 'r1' : null });
        const view = await loadSessionProgress('s2', 'owner-1');
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.repeatResult).toBeNull();
        expect(evaluationReads).toEqual([]);
    });

    it('reads no values when there is no attempt yet', async () => {
        attempt = null;
        const view = await loadSessionProgress('s2', 'owner-1');
        if (view.status !== 'eligible') throw new Error('expected eligible');
        expect(view.repeatResult).toBeNull();
        expect(evaluationReads).toEqual([]);
    });
});
