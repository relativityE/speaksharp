// @vitest-environment node
/**
 * G03 Option A (PO, 2026-11-22): the journey-only ACTIVE numeric check (tests/live/helpers/rwtNumericActive.ts).
 *  - Source: one complete sealed set by git bytes, no trusted SHA, HOLD on unreadable or mixed bytes.
 *  - Identity: the journey's product on both saved sessions, the owner, the bound attempt.
 *  - PARITY with the sealed harness check (progress-numeric.cjs): the same queries, the same answers and the same page reads over the
 *    harness's own case matrix, so the journey copy can never drift from the harness check.
 * The sealed packet itself is untouched (asserted below).
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    COUNTED_REPEAT_LABEL, countedPercent, NUMERIC_CONSUMER_PATHS, NUMERIC_SOURCE_SETS, matchingNumericSet, observeActive, preflightActive, readExpectedActive,
    NO_VALUES_TEXT, readPersistedNumeric, savedFillerMethod, type NumericActiveArgs, type ReadBlob,
} from '../live/helpers/rwtNumericActive';

const ADAPTERS = resolve(__dirname, '../../tools/cloud-test/progress-numeric');
type Answer = { result?: string; facts?: Record<string, unknown>; value?: Record<string, unknown> };
const harness = createRequire(import.meta.url)(resolve(ADAPTERS, 'progress-numeric.cjs')) as {
    SOURCE_SHA: string; CONSUMERS: Array<{ path: string; snapshotSha256: string }>;
    readExpected(a: Record<string, unknown>): Promise<Answer>; observe(a: Record<string, unknown>): Promise<Answer>;
    verify(e: Answer, o: unknown): Answer; expectedText(v: unknown): string;
};
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

// ── The harness offline test's own fixture and fake database (progress-numeric.offline.test.cjs), unchanged in behaviour ──────
type Row = Record<string, unknown>;
type Data = Record<string, Row[]>;
const ev = (id: string, more: Row = {}): Row => ({ session_id: id, user_id: 'owner', formula_version: 'clarity_v1', eligible: true, exclusion_reasons: [], clarity_raw: 80, filler_count: 3, error_marker_count: 0, wpm: 120, word_count: 100, cohort_key: 'engine|version|model|clarity_v1|freeform', baseline_session_id: null, previous_comparable_session_id: null, ...more });
const fixture = (): Data => ({
    progress_recommendations: [{ id: 'rec', user_id: 'owner', source_session_id: 'A', formula_version: 'clarity_v1', target_metric: 'filler_rate', target_direction: 'decrease', target_value: 1, target_units: '% of words', source_metric_value: 3, shown_text: 'private target' }],
    progress_recommendation_attempts: [{ id: 'attempt', user_id: 'owner', recommendation_id: 'rec', practice_session_id: 'B', next_comparable_session_id: 'B', lifecycle: 'completed', outcome: 'moved', accepted_at: '2026-10-27T14:00:00Z' }],
    session_progress_evaluations: [ev('A'), ev('B', { filler_count: 2 })],
});
type Query = { table: string; filters: Array<[string, unknown]>; columns: string; orders: Array<[string, { ascending: boolean }]>; limit: number | null };
function fakeDb(data: Data, { errorTable = null as string | null } = {}) {
    const queries: Query[] = [];
    return {
        queries,
        from(table: string) {
            const query: Query = { table, filters: [], columns: '', orders: [], limit: null };
            queries.push(query);
            let single = false;
            const read = async () => {
                if (errorTable === table) return { error: { code: 'synthetic' }, data: null };
                let rows = structuredClone(data[table] || []).filter((r) => query.filters.every(([k, v]) => r[k] === v));
                for (const [k, o] of query.orders) rows.sort((a, b) => (String(a[k]) < String(b[k]) ? -1 : String(a[k]) > String(b[k]) ? 1 : 0) * (o.ascending === false ? -1 : 1));
                if (query.limit) rows = rows.slice(0, query.limit);
                if (single && rows.length > 1) return { data: null, error: { code: 'ambiguous' } };
                return { data: single ? (rows[0] ?? null) : rows, error: null };
            };
            const q = {
                select(s: string) { query.columns = s; return q; },
                eq(k: string, v: unknown) { query.filters.push([k, v]); return q; },
                order(k: string, o: { ascending: boolean }) { query.orders.push([k, o]); return q; },
                limit(n: number) { query.limit = n; return q; },
                maybeSingle() { single = true; return read(); },
                then(ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) { return read().then(ok, bad); },
            };
            return q;
        },
    };
}
// The harness's own cases: wrong bindings (FAIL), unavailable evidence (NOT RUN), missing/denied tables, ordering and metrics.
// A unique, readable case name: JSON prints NaN and Infinity as null, which would give two cases the same test name.
const caseName = (delta: Row) => JSON.stringify(delta, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v));
const VARIANTS: Array<[string, (d: Data) => void, string | null]> = [
    ['happy path', () => undefined, null],
    ...([['progress_recommendations', 0, { user_id: 'other' }], ['progress_recommendation_attempts', 0, { user_id: 'other' }], ['progress_recommendation_attempts', 0, { practice_session_id: 'old' }], ['progress_recommendation_attempts', 0, { id: 'other-attempt' }], ['progress_recommendation_attempts', 0, { next_comparable_session_id: 'old' }], ['session_progress_evaluations', 0, { user_id: 'other' }], ['session_progress_evaluations', 1, { user_id: 'other' }],
        ['progress_recommendations', 0, { target_metric: 'constructor' }], ['progress_recommendations', 0, { target_direction: 'unknown' }], ['progress_recommendations', 0, { target_value: Infinity }], ['progress_recommendations', 0, { target_units: '' }], ['progress_recommendations', 0, { shown_text: '' }], ['progress_recommendations', 0, { source_metric_value: null }], ['progress_recommendations', 0, { source_metric_value: NaN }], ['progress_recommendation_attempts', 0, { lifecycle: 'pending', outcome: null }], ['progress_recommendation_attempts', 0, { outcome: 'not_comparable' }], ['progress_recommendation_attempts', 0, { accepted_at: 'invalid' }], ['session_progress_evaluations', 0, { eligible: false }], ['session_progress_evaluations', 1, { eligible: false }], ['session_progress_evaluations', 1, { cohort_key: 'other' }], ['session_progress_evaluations', 1, { filler_count: null }], ['session_progress_evaluations', 1, { filler_count: -1 }], ['session_progress_evaluations', 1, { filler_count: 1.1 }], ['session_progress_evaluations', 1, { word_count: 0 }], ['session_progress_evaluations', 1, { clarity_raw: NaN }], ['session_progress_evaluations', 1, { wpm: Infinity }], ['session_progress_evaluations', 1, { error_marker_count: null }],
        ['session_progress_evaluations', 1, { formula_version: 'other' }], ['session_progress_evaluations', 0, { formula_version: 'other' }],
    ] as Array<[string, number, Row]>).map(([table, index, delta]): [string, (d: Data) => void, string | null] => [`${table}[${index}] ${caseName(delta)}`, (d) => { Object.assign(d[table][index], delta); }, null]),
    ...(['progress_recommendations', 'progress_recommendation_attempts', 'session_progress_evaluations'].map((t): [string, (d: Data) => void, string | null] => [`missing ${t}`, (d) => { d[t] = []; }, null])),
    ...(['progress_recommendations', 'progress_recommendation_attempts', 'session_progress_evaluations'].map((t): [string, (d: Data) => void, string | null] => [`denied ${t}`, () => undefined, t])),
    ['newer unrelated attempt', (d) => { d.progress_recommendation_attempts.push({ ...d.progress_recommendation_attempts[0], id: 'newer', practice_session_id: 'C', accepted_at: '2026-10-27T14:01:00Z' }); }, null],
    ['tied latest attempts', (d) => { d.progress_recommendation_attempts.push({ ...d.progress_recommendation_attempts[0], id: 'tie' }); }, null],
    ['pace metric', (d) => { Object.assign(d.progress_recommendations[0], { target_metric: 'pace', target_units: 'wpm' }); d.session_progress_evaluations[1].wpm = 137.25; }, null],
    ['clear delivery metric', (d) => { Object.assign(d.progress_recommendations[0], { target_metric: 'clear_delivery' }); d.session_progress_evaluations[1].clarity_raw = 83.75; }, null],
];
const HIST = { sourceSha: harness.SOURCE_SHA, servedSha: harness.SOURCE_SHA, account: { id: 'owner' } };
const settle = async (p: Promise<Answer>) => p.then((v) => ({ ok: v }), (e: { code?: string; message?: string }) => ({ threw: e?.code, message: e?.message }));

describe('G03 active numeric check: parity with the sealed harness check', () => {
    it.each(VARIANTS)('the persisted read matches the harness exactly: %s', async (_name, mutate, errorTable) => {
        const d = fixture(); mutate(d);
        const hdb = fakeDb(structuredClone(d), { errorTable }), adb = fakeDb(structuredClone(d), { errorTable });
        const args = { caseConfig: HIST, sourceSessionId: 'A', repeatSessionId: 'B', expectedAttemptId: 'attempt' };
        const h = await settle(harness.readExpected({ ...args, db: hdb }));
        const a = await settle(readPersistedNumeric({ ...args, db: adb }));
        expect(a).toEqual(h);
        expect(adb.queries).toEqual(hdb.queries);
    });

    it('the harness case matrix is not vacuous: it reaches PASS, FAIL and NOT RUN, and the denied reads throw', async () => {
        const seen = new Set<string>();
        for (const [, mutate, errorTable] of VARIANTS) {
            const d = fixture(); mutate(d);
            const r = await settle(readPersistedNumeric({ db: fakeDb(d, { errorTable }), caseConfig: HIST, sourceSessionId: 'A', repeatSessionId: 'B', expectedAttemptId: 'attempt' }));
            if ('threw' in r) { seen.add('THREW'); continue; }
            seen.add(r.ok.result ?? `VALUE:${String(r.ok.value?.status)}`);
        }
        // A FAIL, a NOT RUN, a thrown (denied) read, an available comparison and an unavailable one are all covered.
        expect([...seen].sort()).toEqual(['FAIL', 'NOT RUN', 'THREW', 'VALUE:available', 'VALUE:unavailable']);
    });

    // The page functions run against a minimal DOM: the active and harness observations read exactly the same things.
    // As in a real page: visibility:hidden keeps its layout box (client rects); display:none and a detached node have none.
    type Node = { text: string; visibility?: string; display?: string; rects?: number };
    const dom = (state: { path: string; panel: boolean; direction: boolean; loading: boolean; nodes: Node[] }) => {
        const node = (n: Node) => ({ textContent: n.text, style: { visibility: n.visibility ?? 'visible', display: n.display ?? 'block' },
            getClientRects: () => Array.from({ length: n.rects ?? (n.display === 'none' ? 0 : 1) }, () => ({})) });
        const panel = state.panel ? {
            querySelector: (s: string) => (s.includes('progress-direction') ? (state.direction ? {} : null) : s.includes('progress-loading') ? (state.loading ? {} : null) : null),
            querySelectorAll: () => state.nodes.map(node),
        } : null;
        return {
            location: { pathname: state.path },
            document: { querySelector: (s: string) => (s === '[data-testid="progress-panel"]' ? panel : s.includes('progress-direction') ? (state.panel && state.direction ? {} : null) : s.includes('progress-loading') ? (state.panel && state.loading ? {} : null) : null) },
            getComputedStyle: (n: { style: { visibility: string; display: string } }) => n.style,
        };
    };
    const STATES = [
        { path: '/progress/A', panel: true, direction: true, loading: false, nodes: [{ text: 'X' }] },
        { path: '/progress/A', panel: true, direction: true, loading: true, nodes: [{ text: 'X' }] },
        { path: '/progress/A', panel: true, direction: false, loading: false, nodes: [] },
        { path: '/progress/A', panel: true, direction: true, loading: false, nodes: [{ text: 'X' }, { text: 'Y' }] },
        { path: '/progress/A', panel: true, direction: true, loading: false, nodes: [{ text: 'X', visibility: 'hidden' }] },
        { path: '/progress/A', panel: true, direction: true, loading: false, nodes: [{ text: 'X', display: 'none' }] },
        { path: '/progress/A', panel: true, direction: true, loading: false, nodes: [{ text: 'X', rects: 0 }] },
        { path: '/progress/B', panel: true, direction: true, loading: false, nodes: [{ text: 'X' }] },
        { path: '/progress/A', panel: false, direction: false, loading: false, nodes: [] },
    ];
    const capture = () => {
        const calls: Array<{ kind: string; fn: (route: string) => unknown; arg: string; options?: unknown }> = [];
        const page = {
            waitForFunction: async (fn: (route: string) => unknown, arg: string, options: unknown) => { calls.push({ kind: 'wait', fn, arg, options }); },
            evaluate: async (fn: (route: string) => unknown, arg: string) => { calls.push({ kind: 'evaluate', fn, arg }); return { readable: true, pathMatches: true, settled: true, count: 1, visible: true, text: 'no match' }; },
        };
        return { calls, page };
    };
    const withDom = <T,>(g: ReturnType<typeof dom>, f: () => T): T => {
        const saved = { location: Reflect.get(globalThis, 'location'), document: Reflect.get(globalThis, 'document'), getComputedStyle: Reflect.get(globalThis, 'getComputedStyle') };
        Object.assign(globalThis, g);
        try { return f(); } finally { Object.assign(globalThis, saved); }
    };
    it('the panel wait and the panel read are the harness observation: same route, timeout and results on every panel state', async () => {
        const data = { ...fixture(), sessions: [{ id: 'A', user_id: 'owner', product: 'open_mic' }, { id: 'B', user_id: 'owner', product: 'open_mic' }] };
        const h = capture(), a = capture();
        const hv = await harness.observe({ db: fakeDb(structuredClone(data)), caseConfig: HIST, sourceSessionId: 'A', repeatSessionId: 'B', expectedAttemptId: 'attempt', page: h.page });
        const av = await observeActive({ db: fakeDb(structuredClone(data)), caseConfig: R_CONFIG, sourceSessionId: 'A', repeatSessionId: 'B', expectedAttemptId: 'attempt', product: 'open_mic', page: a.page }, REGISTERED);
        expect(av).toEqual(hv);
        expect(a.calls.map(({ kind, arg, options }) => ({ kind, arg, options }))).toEqual(h.calls.map(({ kind, arg, options }) => ({ kind, arg, options })));
        for (const state of STATES) {
            for (const i of [0, 1]) {
                expect(withDom(dom(state), () => a.calls[i].fn('/progress/A'))).toEqual(withDom(dom(state), () => h.calls[i].fn('/progress/A')));
            }
        }
    });
});

// ── The active route's own rules ─────────────────────────────────────────────────────────────────────────────────────────────
const R = '0123456789abcdef0123456789abcdef01234567';
const R_CONFIG = { sourceSha: R, servedSha: R, account: { id: 'owner' } };
const HISTORICAL_BYTES = Object.fromEntries(harness.CONSUMERS.map((c) => [c.path, readFileSync(resolve(ADAPTERS, 'source/d100', c.path.split('/').pop() as string))]));
const blobs = (bytes: Record<string, Buffer>): ReadBlob => (_sha, file) => { if (!Object.hasOwn(bytes, file)) throw new Error('missing ' + file); return bytes[file]; };
const RECORD = 'frontend/src/services/progress/recordProgress.ts';
// No git history and no stored copy (the evidence runner executes changed tests in a history-free copy): the rule tests use the
// historical set, itself a complete sealed set, and the registered set is judged against the CURRENT checkout's recordProgress.ts.
const gitBlobId = (bytes: Buffer) => createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
const CURRENT_RECORD = readFileSync(resolve(__dirname, '../..', RECORD));
const REGISTERED_BLOB = '52eec0141fa42e046a88f05d46af1bc3e5d21afd';
const REGISTERED = { readBlob: blobs(HISTORICAL_BYTES) };
const unreadable: ReadBlob = () => { throw new Error('git object missing'); };
const sessions = (product: string) => [{ id: 'A', user_id: 'owner', product, duration: 60 }, { id: 'B', user_id: 'owner', product, duration: 60 }];
const activeArgs = (data: Data, product: unknown, more: Partial<NumericActiveArgs> = {}): NumericActiveArgs =>
    ({ db: fakeDb(data), caseConfig: R_CONFIG, sourceSessionId: 'A', repeatSessionId: 'B', expectedAttemptId: 'attempt', product, ...more });
const panel = (text: string) => ({ waitForFunction: async () => undefined, evaluate: async () => ({ readable: true, pathMatches: true, settled: true, count: 1, visible: true, text }) });

describe('G03 active numeric check: source, identity and verdicts', () => {
    it('the sealed sets: historical is the packet\'s own d100 bytes; registered-repeat is the #1827 blob with the other three shared', () => {
        expect(NUMERIC_CONSUMER_PATHS).toEqual(harness.CONSUMERS.map((c) => c.path));
        expect(NUMERIC_SOURCE_SETS[0].sha256).toEqual(NUMERIC_CONSUMER_PATHS.map((p) => sha256(HISTORICAL_BYTES[p])));
        expect(NUMERIC_SOURCE_SETS[1].sha256.slice(0, 3)).toEqual(NUMERIC_SOURCE_SETS[0].sha256.slice(0, 3));
        expect(NUMERIC_SOURCE_SETS[1].sha256[3]).not.toBe(NUMERIC_SOURCE_SETS[0].sha256[3]);
    });

    it('the historical set qualifies at an arbitrary exact release', () => {
        expect(preflightActive(R_CONFIG, { readBlob: blobs(HISTORICAL_BYTES) }).set).toBe('historical-5a7bf6a1');
    });

    it('the registered set: today\'s recordProgress.ts either IS blob 52eec014 and qualifies as registered-repeat, or the check refuses it', () => {
        const isRegisteredBlob = gitBlobId(CURRENT_RECORD) === REGISTERED_BLOB;
        const observed = {
            isRegisteredBlob,
            hashMatchesSet: sha256(CURRENT_RECORD) === NUMERIC_SOURCE_SETS[1].sha256[3],
            set: matchingNumericSet(R, blobs({ ...HISTORICAL_BYTES, [RECORD]: CURRENT_RECORD })),
        };
        // Still blob 52eec014: it must qualify as registered-repeat. Changed since c921a350: the active check must refuse it
        // (HOLD until a new set is sealed). Either way, one unconditional assertion.
        expect(observed).toEqual(isRegisteredBlob
            ? { isRegisteredBlob: true, hashMatchesSet: true, set: 'registered-repeat-c921a350' }
            : { isRegisteredBlob: false, hashMatchesSet: false, set: null });
    });

    it('the newest set: today\'s four files qualify only as one whole sealed set, and either changed file alone is refused', () => {
        const current = Object.fromEntries(NUMERIC_CONSUMER_PATHS.map((p) => [p, readFileSync(resolve(__dirname, '../..', p))]));
        const sealed = NUMERIC_SOURCE_SETS[NUMERIC_SOURCE_SETS.length - 1];
        const isSealed = NUMERIC_CONSUMER_PATHS.every((p, i) => sha256(current[p]) === sealed.sha256[i]);
        expect(matchingNumericSet(R, blobs(current))).toBe(isSealed ? 'same-pace-method-0102' : null);
        for (const p of NUMERIC_CONSUMER_PATHS.slice(2)) {
            expect([p, matchingNumericSet(R, blobs({ ...current, [p]: HISTORICAL_BYTES[p] }))]).toEqual([p, null]);
        }
    });

    it('no trusted SHA: the historical origin with unreadable git bytes is NOT_RUN', () => {
        const origin = { sourceSha: harness.SOURCE_SHA, servedSha: harness.SOURCE_SHA, account: { id: 'owner' } };
        expect(() => preflightActive(origin, { readBlob: unreadable })).toThrow(expect.objectContaining({ code: 'NOT_RUN' }));
    });

    it('a changed, missing or mixed consumer set, and a split, short, uppercase or missing binding, are NOT_RUN', () => {
        const changed = { ...HISTORICAL_BYTES, [NUMERIC_CONSUMER_PATHS[1]]: Buffer.concat([HISTORICAL_BYTES[NUMERIC_CONSUMER_PATHS[1]], Buffer.from('\n')]) };
        const missing = Object.fromEntries(Object.entries(HISTORICAL_BYTES).filter(([p]) => p !== RECORD));
        for (const bytes of [changed, missing]) expect(() => preflightActive(R_CONFIG, { readBlob: blobs(bytes) })).toThrow(expect.objectContaining({ code: 'NOT_RUN' }));
        for (const delta of [{ servedSha: 'f'.repeat(40) }, { sourceSha: R.slice(0, 12), servedSha: R.slice(0, 12) }, { sourceSha: R.toUpperCase(), servedSha: R.toUpperCase() }, { servedSha: null }]) {
            expect(() => preflightActive({ ...R_CONFIG, ...delta }, REGISTERED)).toThrow(expect.objectContaining({ code: 'NOT_RUN' }));
        }
        // A per-file mix of two complete sets matches neither.
        const sets = [{ id: 'x', sealedAt: 'x', sha256: ['a1', 'b1', 's2', 's3'].map(sha256) }, { id: 'y', sealedAt: 'y', sha256: ['a2', 'b2', 's2', 's3'].map(sha256) }];
        const of = (a: string, b: string) => blobs(Object.fromEntries(NUMERIC_CONSUMER_PATHS.map((p, i) => [p, Buffer.from([a, b, 's2', 's3'][i])])));
        expect(matchingNumericSet(R, of('a1', 'b1'), sets)).toBe('x');
        expect(matchingNumericSet(R, of('a2', 'b2'), sets)).toBe('y');
        expect(matchingNumericSet(R, of('a1', 'b2'), sets)).toBeNull();
        expect(matchingNumericSet(R, of('a2', 'b1'), sets)).toBeNull();
    });

    for (const product of ['open_mic', 'focus_points']) {
        const other = product === 'open_mic' ? 'focus_points' : 'open_mic';
        const data = () => ({ ...fixture(), sessions: sessions(product) });
        it(`${product}: exact owner, product, bound attempt and both evaluations, then matching rendered numbers PASS`, async () => {
            const e = await readExpectedActive(activeArgs(data(), product), REGISTERED);
            expect((e as Answer).value?.status).toBe('available');
            const r = await observeActive({ ...activeArgs(data(), product), page: panel(harness.expectedText((e as Answer).value)) }, REGISTERED);
            expect(r.result).toBe('PASS');
        });
        it(`${product}: mismatched rendered numbers FAIL; a missing panel is NOT RUN`, async () => {
            expect((await observeActive({ ...activeArgs(data(), product), page: panel('Filler rate: 3.0 → 2.5 % of words (original session → linked repeat).') }, REGISTERED)).result).toBe('FAIL');
            const gone = { waitForFunction: async () => { throw new Error('timeout'); }, evaluate: async () => ({}) };
            expect((await observeActive({ ...activeArgs(data(), product), page: gone }, REGISTERED)).result).toBe('NOT RUN');
        });
        it(`${product}: the other product, a foreign or missing saved session`, async () => {
            for (const [index, delta, want] of [[0, { product: other }, 'FAIL'], [1, { product: other }, 'FAIL'], [1, { product: null }, 'FAIL'], [0, { user_id: 'other' }, 'FAIL'], [1, { user_id: 'other' }, 'FAIL']] as Array<[number, Row, string]>) {
                const d = data(); Object.assign(d.sessions[index], delta);
                expect({ delta, result: ((await readExpectedActive(activeArgs(d, product), REGISTERED)) as Answer).result }).toEqual({ delta, result: want });
            }
            const d = data(); d.sessions.pop();
            expect(((await readExpectedActive(activeArgs(d, product), REGISTERED)) as Answer).result).toBe('NOT RUN');
        });
        it(`${product}: an unrelated newer take or a foreign take cannot lend its numbers`, async () => {
            const d = data(); d.progress_recommendation_attempts.push({ ...d.progress_recommendation_attempts[0], id: 'newer', practice_session_id: 'C', accepted_at: '2026-10-27T14:01:00Z' });
            expect(((await readExpectedActive(activeArgs(d, product), REGISTERED)) as Answer).result).toBe('FAIL');
            const f = data(); f.progress_recommendation_attempts[0].user_id = 'other';
            expect(((await readExpectedActive(activeArgs(f, product), REGISTERED)) as Answer).result).toBe('FAIL');
        });
        it(`${product}: no journey product, no bound attempt, or no git bytes is NOT_RUN, never the historical route`, async () => {
            const origin = { sourceSha: harness.SOURCE_SHA, servedSha: harness.SOURCE_SHA, account: { id: 'owner' } };
            for (const [args, options] of [[activeArgs(data(), undefined), REGISTERED], [activeArgs(data(), 'freeform'), REGISTERED], [activeArgs(data(), product, { expectedAttemptId: null }), REGISTERED], [activeArgs(data(), product, { caseConfig: origin }), { readBlob: unreadable }]] as Array<[NumericActiveArgs, { readBlob: ReadBlob }]>) {
                await expect(readExpectedActive(args, options)).rejects.toMatchObject({ code: 'NOT_RUN' });
            }
        });
    }

    describe('#38: a filler repeat re-measured from both takes\' saved words', () => {
        const NEWEST = NUMERIC_SOURCE_SETS[NUMERIC_SOURCE_SETS.length - 1];
        const current = Object.fromEntries(NUMERIC_CONSUMER_PATHS.map((p) => [p, readFileSync(resolve(__dirname, '../..', p))]));
        // The check runs on today's files when they are the sealed ones; a later change to them must reseal first.
        const COUNTED = { readBlob: blobs(current) };
        const saved = (a: unknown, b: unknown, metric: Row = {}): Data => {
            const d: Data = { ...fixture(), sessions: [{ ...sessions('open_mic')[0], filler_counts: a }, { ...sessions('open_mic')[1], filler_counts: b }] };
            Object.assign(d.progress_recommendations[0], metric);
            d.session_progress_evaluations[0].word_count = 100; d.session_progress_evaluations[1].word_count = 200;
            return d;
        };
        const run = (d: Data, text: string) => observeActive({ ...activeArgs(d, 'open_mic'), page: panel(text) }, COUNTED);
        const TAIL = ' % of words (original session → linked repeat).';
        const A = { um: 4, you_know: 1, so: 9 }, B = { uh: 2, ah: 2, like: 7 };

        it('today\'s files are the newest sealed set, and the label is the page\'s own', () => {
            expect(NUMERIC_CONSUMER_PATHS.map((p) => sha256(current[p]))).toEqual([...NEWEST.sha256]);
            expect(readFileSync(resolve(__dirname, '../../frontend/src/components/progress/repeatOutcomeCopy.ts'), 'utf8')).toContain(`COUNTED_FILLERS_LABEL = '${COUNTED_REPEAT_LABEL}'`);
        });
        it('counts um, uh, ah and "you know" on both sides: 5 of 100 words to 4 of 200', async () => {
            expect((await run(saved(A, B), `${COUNTED_REPEAT_LABEL}: 5.0 → 2.0${TAIL}`)).result).toBe('PASS');
        });
        it('CASUALTY: other words counted, one side stale, sides swapped, the old label, or the server\'s figure → FAIL', async () => {
            for (const text of [`${COUNTED_REPEAT_LABEL}: 14.0 → 5.5${TAIL}`, `${COUNTED_REPEAT_LABEL}: 14.0 → 2.0${TAIL}`, `${COUNTED_REPEAT_LABEL}: 2.0 → 5.0${TAIL}`,
                `Filler rate: 5.0 → 2.0${TAIL}`, `Filler rate: 3.0 → 2.0${TAIL}`, `${COUNTED_REPEAT_LABEL}: 5.0 → 2.0 per minute (original session → linked repeat).`]) {
                expect([text, (await run(saved(A, B), text)).result]).toEqual([text, 'FAIL']);
            }
        });
        it('a side with no counted filler, or a malformed or unknown map, is NOT RUN: never a measured zero', async () => {
            for (const b of [{}, { so: 3 }, null, [], { um: '1' }, { um: -1 }, { um: 1, hmm: 2 }]) {
                expect([b, (await run(saved(A, b), 'The original and repeat values for this comparison are not available.')).result]).toEqual([b, 'NOT RUN']);
                expect(countedPercent(b, 100)).toBeNull();
            }
            expect(countedPercent({ um: 1 }, 0)).toBeNull();
        });
        describe('a finished zero is a value, and nothing else is', () => {
            const ZERO = { um: 0, uh: 0, ah: 0, you_know: 0, so: 3 }, DONE = { silencePercentage: 4, fillerPass: 2 };
            const takes = (a: unknown, b: unknown, marks: [unknown, unknown] = [DONE, DONE], evals: [Row, Row] = [{}, {}]): Data => {
                const d = saved(a, b);
                d.sessions.forEach((s, i) => Object.assign(s, { pause_metrics: marks[i] }));
                d.session_progress_evaluations.forEach((e, i) => Object.assign(e, evals[i]));
                return d;
            };
            const shown = (values: string) => `${COUNTED_REPEAT_LABEL}: ${values}${TAIL}`;
            it('zero to some, some to zero and zero to zero PASS on the exact numbers, and FAIL on any other', async () => {
                for (const [a, b, values, wrong] of [[ZERO, B, '0.0 → 2.0', '2.0 → 0.0'], [A, ZERO, '5.0 → 0.0', '5.0 → 1.0'], [ZERO, ZERO, '0.0 → 0.0', '0.0 → 1.5']] as const) {
                    expect([values, (await run(takes(a, b), shown(values))).result]).toEqual([values, 'PASS']);
                    expect([wrong, (await run(takes(a, b), shown(wrong))).result]).toEqual([wrong, 'FAIL']);
                }
            });
            it('CASUALTY: a zero is NOT RUN when a key is missing or invalid, the count is not marked finished, the marks differ or the take is not comparable', async () => {
                const missing = { um: 0, uh: 0, you_know: 0, so: 3 };
                const cases: Array<[string, Data]> = [
                    ['a key missing', takes(A, missing)], ['only another word', takes(A, { so: 3 })], ['empty', takes(A, {})], ['text', takes(A, { ...ZERO, um: '0' })],
                    ['null', takes(A, { ...ZERO, um: null })], ['negative', takes(A, { ...ZERO, um: -1 })], ['unknown key', takes(A, { ...ZERO, hmm: 0 })],
                    ...[null, {}, { fillerPass: 1 }, { fillerPass: 3 }, { fillerPass: 4 }, { fillerPass: 5 }, { fillerPass: '2' }, { fillerPass: 6 }]
                        .map((mark): [string, Data] => [`both marked ${JSON.stringify(mark)}`, takes(A, ZERO, [mark, mark])]),
                    ['first take not comparable', takes(ZERO, B, [DONE, DONE], [{ eligible: false }, {}])], ['repeat not comparable', takes(A, ZERO, [DONE, DONE], [{}, { eligible: false }])],
                ];
                for (const [name, d] of cases) for (const values of ['5.0 → 0.0', '0.0 → 2.0']) expect([name, (await run(d, shown(values))).result]).toEqual([name, 'NOT RUN']);
            });
            it('CASUALTY: a zero whose count finished on one side only is counted differently, so showing any values is a FAIL', async () => {
                for (const d of [takes(ZERO, B, [{ fillerPass: 5 }, DONE]), takes(A, ZERO, [DONE, { fillerPass: 5 }]), takes(A, ZERO, [DONE, null])]) for (const values of ['5.0 → 0.0', '0.0 → 2.0'])
                    expect((await run(d, shown(values))).result).toBe('FAIL');
            });
            it('a zero alone, with no saved evidence beside it, is never a value; a positive count needs none', () => {
                expect(countedPercent(ZERO, 100)).toBeNull();
                expect(countedPercent(ZERO, 100, { eligible: 'true', measurements: DONE })).toBeNull();
                expect(countedPercent(ZERO, 0, { eligible: true, measurements: DONE })).toBeNull();
                expect(countedPercent(ZERO, 100, { eligible: true, measurements: DONE })).toBe(0);
                expect(countedPercent(A, 100)).toBe(5);
            });
        });
        it('#1818 CASUALTY: takes that counted fillers in different or unknown ways are never a PASS, whatever the page shows', async () => {
            const shown = `${COUNTED_REPEAT_LABEL}: 5.0 → 2.0${TAIL}`;
            const marked = (a: unknown, b: unknown, metric: Row = {}): Data => {
                const d = saved(A, B, metric);
                Object.assign(d.sessions[0], { pause_metrics: a }); Object.assign(d.sessions[1], { pause_metrics: b });
                return d;
            };
            const NONE = NO_VALUES_TEXT;
            expect(readFileSync(resolve(__dirname, '../../frontend/src/components/progress/ProgressPanel.tsx'), 'utf8')).toContain(`            ${NONE}\n`);
            for (const [a, b] of [[null, null], [{}, { silencePercentage: 4 }], [{ fillerPass: 1 }, { silencePercentage: 4, fillerPass: 1 }], [{ fillerPass: 2 }, { fillerPass: 2 }], [{ fillerPass: 5 }, { fillerPass: 5 }]]) {
                expect([a, b, (await run(marked(a, b), shown)).result]).toEqual([a, b, 'PASS']);
            }
            for (const [a, b] of [[null, { fillerPass: 1 }], [{ fillerPass: 1 }, {}], [{ fillerPass: 1 }, { fillerPass: 2 }], [{ fillerPass: 2 }, { fillerPass: 3 }], [null, { fillerPass: 5 }], [{ fillerPass: 6 }, { fillerPass: 6 }], [{ fillerPass: '1' }, { fillerPass: '1' }], [{ fillerPass: null }, null], [[], []]]) {
                // Two known, different methods: the page must say it has no values, and showing some is a failure. No mark, or an unknown one, is never the reason.
                const methods = [a, b].map(savedFillerMethod), known = !methods.includes(null);
                const answers = [await run(marked(a, b), shown), await run(marked(a, b), NONE), await run(marked(a, b), 'planted')].map((r) => `${r.result} ${r.facts?.reason}`);
                const generic = 'NOT RUN source-comparison-evidence-unavailable';
                expect([a, b, answers]).toEqual([a, b, known ? ['FAIL values-shown-across-filler-methods', methods.includes('plain') ? generic : 'NOT RUN filler-methods-differ', generic] : [generic, generic, generic]]);
            }
            // The older clarity score counts fillers too; pace does not, so pace is still compared.
            const clarity = marked(null, { fillerPass: 1 }, { target_metric: 'clear_delivery' });
            expect(await readExpectedActive(activeArgs(clarity, 'open_mic'), COUNTED)).toEqual({ value: { status: 'unavailable', reason: 'filler-methods-differ', marked: false } });
            const pace = marked(null, { fillerPass: 1 }, { target_metric: 'pace', target_units: 'wpm' });
            expect((await readExpectedActive(activeArgs(pace, 'open_mic'), COUNTED) as Answer).value?.status).toBe('available');
        });
        it('criterion 6 CASUALTY: paces measured over different or unreadable parts of the takes are never a PASS, and showing values is a FAIL', async () => {
            const took = (a: unknown, b: unknown, metric: Row): Data => {
                const d = saved(A, B, metric);
                Object.assign(d.sessions[0], { pause_metrics: a }); Object.assign(d.sessions[1], { pause_metrics: b });
                return d;
            };
            const SPAN = { speechSpanSeconds: 40 }, pace = { target_metric: 'pace', target_units: 'wpm' };
            const values = harness.expectedText((await readExpectedActive(activeArgs(took(SPAN, { speechSpanSeconds: 50 }, pace), 'open_mic'), COUNTED) as Answer).value);
            for (const [a, b] of [[SPAN, { speechSpanSeconds: 50 }], [null, {}]]) expect([a, b, (await run(took(a, b, pace), values)).result]).toEqual([a, b, 'PASS']);
            for (const [a, b] of [[null, SPAN], [SPAN, {}], [{ speechSpanSeconds: '40' }, { speechSpanSeconds: '40' }], [{ speechSpanSeconds: 66 }, SPAN]]) {
                for (const metric of [pace, { target_metric: 'clear_delivery' }]) {
                    expect([a, b, await readExpectedActive(activeArgs(took(a, b, metric), 'open_mic'), COUNTED)]).toEqual([a, b, { value: { status: 'unavailable', reason: 'pace-methods-differ' } }]);
                }
                const answers = [await run(took(a, b, pace), values), await run(took(a, b, pace), NO_VALUES_TEXT)].map((r) => `${r.result} ${r.facts?.reason}`);
                expect([a, b, answers]).toEqual([a, b, ['FAIL values-shown-across-pace-methods', 'NOT RUN source-comparison-evidence-unavailable']]);
            }
            // A filler comparison does not use pace, so it is still made.
            expect((await readExpectedActive(activeArgs(took(null, SPAN, {}), 'open_mic'), COUNTED) as Answer).value?.status).toBe('available');
        });
        it('pace keeps the saved server values and its own label', async () => {
            const d = saved(null, null, { target_metric: 'pace', target_units: 'wpm' });
            const e = await readExpectedActive(activeArgs(d, 'open_mic'), COUNTED);
            expect((await run(d, harness.expectedText((e as Answer).value))).result).toBe('PASS');
        });
    });

    it('the sealed packet is untouched: the harness adapter still exports only its historical route', () => {
        const src = readFileSync(resolve(ADAPTERS, 'progress-numeric.cjs'), 'utf8');
        expect(src).toContain('if(c.sourceSha!==SOURCE_SHA&&!sourceCompatible(c.sourceSha,options.readBlob??gitBlob))');
        expect(src).not.toMatch(/observeActive|preflightActive/);
    });

    it('both journeys that compare take this active route with their own product and the bound attempt, never the harness observe', () => {
        for (const [file, product] of [['../live/rwt-open-mic-first-session.live.spec.ts', 'open_mic'], ['../live/helpers/rwtFocusPointsJourney.ts', 'focus_points']]) {
            const src = readFileSync(resolve(__dirname, file), 'utf8');
            const step = src.slice(src.indexOf("test.step('saved and displayed comparison numbers match'"));
            const body = step.slice(0, step.indexOf('numericComparisonRow('));
            expect(body).toContain('observeActive({');
            expect(body).toContain(`expectedAttemptId: boundAttemptId, product: '${product}',`);
            expect(body).not.toMatch(/numeric\.(observe|readExpected|preflight)\(/);
        }
    });
});
