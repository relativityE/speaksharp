import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The saved Focus Points read maps ONLY persisted rows: points in their saved order, each with its saved verdict.
 * A point with no evidence (or an unknown verdict) is `unavailable`, never detected; any read failure is `error`,
 * never an empty "nothing to show".
 */
type Result = { data: unknown; error: unknown };
const tables: Record<string, Result> = {};
const calls: Array<{ table: string; op: string; args: unknown[] }> = [];

function builder(table: string) {
    const chain: Record<string, unknown> = {};
    for (const op of ['select', 'eq', 'order', 'limit']) {
        chain[op] = (...args: unknown[]) => { calls.push({ table, op, args }); return chain; };
    }
    chain.maybeSingle = () => Promise.resolve(tables[table]);
    chain.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(tables[table]).then(resolve, reject);
    return chain;
}

vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({ from: (table: string) => builder(table) }) }));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() } }));

const { loadSavedFocusPointsCoverage, readSavedSessionProduct, summarizeSavedMeaning } = await import('../savedFocusPointsCoverage');

const POINTS = [
    { id: 'p1', label: 'Updates get lost across scattered tools.', sort_order: 0 },
    { id: 'p2', label: 'A shared board assigns an owner and deadline.', sort_order: 1 },
    { id: 'p3', label: 'Pilot the board with one team for two weeks.', sort_order: 2 },
    { id: 'p4', label: 'Measure missed deadlines and time spent on status requests.', sort_order: 3 },
];

beforeEach(() => {
    calls.length = 0;
    tables.objective_session = { data: { id: 'os1', brief_id: 'b1' }, error: null };
    tables.objective_brief_point = { data: POINTS, error: null };
    tables.objective_brief = { data: { project_id: 'proj1', event_goal: 'A better weekly team handoff' }, error: null };
    tables.objective_evidence = {
        data: [
            { brief_point_id: 'p1', verdict: 'detected', detected_at_seconds: 5 },
            { brief_point_id: 'p2', verdict: 'detected', detected_at_seconds: 14 },
            { brief_point_id: 'p3', verdict: 'not_detected', detected_at_seconds: null },
            // p4 deliberately has no evidence row
        ],
        error: null,
    };
});

describe('loadSavedFocusPointsCoverage', () => {
    it('maps the saved points in order with their saved verdicts and totals', async () => {
        const result = await loadSavedFocusPointsCoverage('s1');
        expect(result).toEqual({
            kind: 'coverage',
            detected: 2,
            total: 4,
            verifiedDetected: null, verifiedCovered: null,
            points: [
                { id: POINTS[0].id, label: POINTS[0].label, status: 'detected', detectedAtSeconds: 5, partial: false, meaningVerified: false },
                { id: POINTS[1].id, label: POINTS[1].label, status: 'detected', detectedAtSeconds: 14, partial: false, meaningVerified: false },
                { id: POINTS[2].id, label: POINTS[2].label, status: 'not_detected', detectedAtSeconds: null, partial: false, meaningVerified: false },
                { id: POINTS[3].id, label: POINTS[3].label, status: 'unavailable', detectedAtSeconds: null, partial: false, meaningVerified: false },
            ],
            // The saved set, so "Practice this again" rebinds exactly these points.
            brief: { briefId: 'b1', projectId: 'proj1', topic: 'A better weekly team handoff' },
            evidenceRows: 3,
        });
    });

    // #1577 Codex P2 4236239714: the coaching function treats zero evidence rows as pending (425), but the points still
    // render as `unavailable`. The persisted evidence count is carried so a retry is offered only when the backend can act.
    it('CASUALTY (Codex 4236239714): points saved but NO evidence rows → coverage with evidenceRows 0, every point unavailable', async () => {
        tables.objective_evidence = { data: [], error: null };
        const result = await loadSavedFocusPointsCoverage('s1');
        expect(result).toMatchObject({ kind: 'coverage', detected: 0, total: 4, evidenceRows: 0 });
        expect(result.kind === 'coverage' ? result.points.map((p) => p.status) : []).toEqual(['unavailable', 'unavailable', 'unavailable', 'unavailable']);
    });

    // #1535 Codex P2 r4116626850 (PM RETURN 5859089409): a FAILED brief read is not a missing brief.
    it('CASUALTY: a failed brief read keeps the results but flags the read as failed (retryable), never a missing set', async () => {
        tables.objective_brief = { data: null, error: { code: '503' } };
        const result = await loadSavedFocusPointsCoverage('s1');
        expect(result).toMatchObject({ kind: 'coverage', detected: 2, total: 4, brief: null, briefReadFailed: true });
    });

    it('CONTROL: a genuinely absent or unusable brief (no error) reports no brief and NO read failure', async () => {
        for (const data of [null, { project_id: null, event_goal: 'x' }]) {
            tables.objective_brief = { data, error: null };
            const result = await loadSavedFocusPointsCoverage('s1');
            expect(result).toMatchObject({ kind: 'coverage', detected: 2, total: 4, brief: null });
            expect(result).not.toHaveProperty('briefReadFailed');
        }
    });

    it('CASUALTY #18: saved raw verdicts without an actual engine carrier do not establish semantic meaning', async () => {
        const result = await loadSavedFocusPointsCoverage('s1');
        expect(result.kind).toBe('coverage');
        if (result.kind !== 'coverage') throw new Error('fixture');
        expect(result.points.map(p => p.meaningVerified)).toEqual([false, false, false, false]);
        expect(result.verifiedDetected).toBeNull();
        expect(result.verifiedCovered).toBeNull();
        expect(result.detected).toBe(2); // retained raw historical matcher evidence, not a user-visible semantic claim
    });

    it('reads the objective session for exactly this saved take, newest first', async () => {
        await loadSavedFocusPointsCoverage('s1');
        expect(calls).toContainEqual({ table: 'objective_session', op: 'eq', args: ['source_session_id', 's1'] });
        expect(calls).toContainEqual({ table: 'objective_session', op: 'order', args: ['created_at', { ascending: false }] });
        expect(calls).toContainEqual({ table: 'objective_brief_point', op: 'eq', args: ['brief_id', 'b1'] });
        expect(calls).toContainEqual({ table: 'objective_evidence', op: 'eq', args: ['session_id', 'os1'] });
    });

    it('never shows an unknown verdict as detected', async () => {
        tables.objective_evidence = { data: [{ brief_point_id: 'p1', verdict: 'maybe', detected_at_seconds: 3 }], error: null };
        const result = await loadSavedFocusPointsCoverage('s1');
        expect(result.kind === 'coverage' && result.points[0]).toEqual({ id: POINTS[0].id, label: POINTS[0].label, status: 'unavailable', detectedAtSeconds: null, partial: false, meaningVerified: false });
        expect(result.kind === 'coverage' && result.detected).toBe(0);
    });

    it('a saved partial detection reopens as partial; it still counts as detected; coverage never upgrades a non-detection', async () => {
        tables.objective_evidence = { data: [
            { brief_point_id: 'p1', verdict: 'detected', detected_at_seconds: 5, coverage: 'partial' },
            { brief_point_id: 'p2', verdict: 'detected', detected_at_seconds: 14, coverage: 'covered' },
            { brief_point_id: 'p3', verdict: 'not_detected', detected_at_seconds: null, coverage: 'partial' },
        ], error: null };
        const result = await loadSavedFocusPointsCoverage('s1');
        expect(result.kind === 'coverage' ? result.points.map((p) => [p.status, p.partial]) : []).toEqual([
            ['detected', true], ['detected', false], ['not_detected', false], ['unavailable', false]]);
        expect(result.kind === 'coverage' && result.detected).toBe(2);
        expect(calls.find((c) => c.table === 'objective_evidence' && c.op === 'select')?.args[0]).toBe('brief_point_id, verdict, detected_at_seconds, coverage, decided_by');
    });

    it.each([
        ['the deciding check', 1, { code: '42703', message: 'column objective_evidence.decided_by does not exist' }, 'partial', true],
        ['partial coverage', 2, { code: 'PGRST204', message: "Could not find the 'coverage' column of 'objective_evidence' in the schema cache" }, undefined, false],
    ])('before the migration for %s reaches a database, reads the columns it has instead of failing, and verifies nothing', async (_label, refusals, error, coverage, partial) => {
        const columns = ['brief_point_id, verdict, detected_at_seconds, coverage, decided_by', 'brief_point_id, verdict, detected_at_seconds, coverage',
            'brief_point_id, verdict, detected_at_seconds'];
        let left = refusals;
        const older = { data: [{ brief_point_id: 'p1', verdict: 'detected', detected_at_seconds: 5, coverage }], error: null };
        Object.defineProperty(tables, 'objective_evidence', { configurable: true, get: () => (left-- > 0 ? { data: null, error } : older) });
        try {
            const result = await loadSavedFocusPointsCoverage('s1');
            expect(result.kind).toBe('coverage');
            expect(result.kind === 'coverage' && result.points[0]).toEqual({ id: POINTS[0].id, label: POINTS[0].label, status: 'detected', detectedAtSeconds: 5, partial, meaningVerified: false });
            expect(calls.filter((c) => c.table === 'objective_evidence' && c.op === 'select').map((c) => c.args[0])).toEqual(columns.slice(0, refusals + 1));
        } finally { delete (tables as Record<string, unknown>).objective_evidence; }
    });

    it.each([
        ['another missing column', { code: '42703', message: 'column objective_evidence.verdict does not exist' }],
        ['no access, though the message names the field', { code: '42501', message: 'permission denied for column decided_by' }],
        ['a timeout that names the field', { code: '57014', message: 'canceling statement reading coverage due to statement timeout' }],
        ['a network failure that names the field', { message: 'failed to fetch decided_by' }],
    ])('%s is a failed read, never an older database', async (_label, error) => {
        tables.objective_evidence = { data: null, error } as never;
        expect((await loadSavedFocusPointsCoverage('s1')).kind).toBe('error');
        expect(calls.filter((c) => c.table === 'objective_evidence' && c.op === 'select')).toHaveLength(1);
    });

    it('reopens as verified exactly the points the saved row says the meaning check decided', async () => {
        tables.objective_evidence = { data: [
            { brief_point_id: 'p1', verdict: 'detected', detected_at_seconds: 5, coverage: 'covered', decided_by: 'nli' },
            { brief_point_id: 'p2', verdict: 'detected', detected_at_seconds: 14, coverage: 'partial', decided_by: 'nli' },
            { brief_point_id: 'p3', verdict: 'not_detected', detected_at_seconds: null, coverage: null, decided_by: 'nli' },
            { brief_point_id: 'p4', verdict: 'not_detected', detected_at_seconds: null, coverage: null, decided_by: 'nli' },
        ], error: null };
        const result = await loadSavedFocusPointsCoverage('s1');
        if (result.kind !== 'coverage') throw new Error('fixture');
        expect(result.points.map((p) => [p.status, p.partial, p.meaningVerified])).toEqual([
            ['detected', false, true], ['detected', true, true], ['not_detected', false, true], ['not_detected', false, true]]);
        expect([result.verifiedDetected, result.verifiedCovered]).toEqual([2, 1]);
    });

    it.each([
        ['keywords decided it', { decided_by: 'keyword' }], ['an older row', { decided_by: null }], ['no field at all', {}],
        ['an unknown value', { decided_by: 'meaning' }], ['a true-like value', { decided_by: true }],
        ['an unavailable point', { decided_by: 'nli', verdict: 'unavailable' }], ['an unknown verdict', { decided_by: 'nli', verdict: 'maybe' }],
    ])('NC: %s is never shown as checked by meaning', async (_label, extra) => {
        tables.objective_evidence = { data: POINTS.map((p) => ({ brief_point_id: p.id, verdict: 'detected', detected_at_seconds: 5, coverage: 'covered', ...extra })), error: null };
        const result = await loadSavedFocusPointsCoverage('s1');
        if (result.kind !== 'coverage') throw new Error('fixture');
        expect(result.points.map((p) => p.meaningVerified)).toEqual([false, false, false, false]);
        expect([result.verifiedDetected, result.verifiedCovered]).toEqual([null, null]);
    });

    it('CONTROL: an unrelated evidence read failure is still an error, not silently retried', async () => {
        tables.objective_evidence = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        await expect(loadSavedFocusPointsCoverage('s1')).resolves.toEqual({ kind: 'error' });
        expect(calls.filter((c) => c.table === 'objective_evidence' && c.op === 'select')).toHaveLength(1);
    });

    it('is `none` for a session with no Focus Points record (Open Mic)', async () => {
        tables.objective_session = { data: null, error: null };
        await expect(loadSavedFocusPointsCoverage('s1')).resolves.toEqual({ kind: 'none' });
    });

    it.each([
        ['objective_session', 'session read fails'],
        ['objective_brief_point', 'point read fails'],
        ['objective_evidence', 'evidence read fails'],
    ])('is `error` when the %s read fails (%s)', async (table) => {
        tables[table] = { data: null, error: { code: '42501' } };
        await expect(loadSavedFocusPointsCoverage('s1')).resolves.toEqual({ kind: 'error' });
    });

    it('is `error`, not an empty result, when a saved Focus Points session has no points', async () => {
        tables.objective_brief_point = { data: [], error: null };
        await expect(loadSavedFocusPointsCoverage('s1')).resolves.toEqual({ kind: 'error' });
    });
});

// #1535 Codex P2 r4116741461: the durable product, read only to decide whether a Focus read failure is relevant.
describe('readSavedSessionProduct', () => {
    it.each([
        ['open_mic', { data: { product: 'open_mic' }, error: null }, 'open_mic'],
        ['focus_points', { data: { product: 'focus_points' }, error: null }, 'focus_points'],
        ['legacy NULL', { data: { product: null }, error: null }, 'unknown'],
        ['no row', { data: null, error: null }, 'unknown'],
        ['a read failure', { data: null, error: { code: '503' } }, 'error'],
        ['a missing column (pre-migration)', { data: null, error: { code: '42703', message: 'column sessions.product does not exist' } }, 'error'],
    ])('%s → %s', async (_label, result, expected) => {
        tables.sessions = result as { data: unknown; error: unknown };
        expect(await readSavedSessionProduct('s1')).toBe(expected);
        expect(calls.filter((c) => c.table === 'sessions').map((c) => [c.op, c.args[0]])).toEqual([['select', 'product'], ['eq', 'id']]);
    });
});


describe('summarizeSavedMeaning', () => {
    it('only accepts explicit verified point results; missing proof and partial coverage cannot create a denominator', () => {
        const full = { label: 'a', status: 'detected' as const, detectedAtSeconds: 4, meaningVerified: true };
        const partial = { ...full, label: 'b', partial: true };
        const miss = { label: 'c', status: 'not_detected' as const, detectedAtSeconds: null, meaningVerified: true };
        expect(summarizeSavedMeaning([full, partial, miss])).toEqual({ verifiedDetected: 2, verifiedCovered: 1 });
        expect(summarizeSavedMeaning([partial, miss])).toEqual({ verifiedDetected: 1, verifiedCovered: null });
        expect(summarizeSavedMeaning([miss])).toEqual({ verifiedDetected: 0, verifiedCovered: null });
        expect(summarizeSavedMeaning([full, { ...partial, meaningVerified: false }])).toEqual({ verifiedDetected: null, verifiedCovered: 1 });
        expect(summarizeSavedMeaning([{ ...full, meaningVerified: undefined }])).toEqual({ verifiedDetected: null, verifiedCovered: null });
        expect(summarizeSavedMeaning([{ ...full, status: 'unavailable' }])).toEqual({ verifiedDetected: null, verifiedCovered: null });
    });
});
