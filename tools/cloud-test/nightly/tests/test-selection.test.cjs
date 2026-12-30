"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const plan = require('../journey-plan.cjs');
const S = require('../test-selection.cjs');

const RUN = { runId: '50160194910', attempt: 1, sourceSha: '4'.repeat(40), servedSha: 'f'.repeat(40) };
// G10: J1.c and J1.d run on their own accounts in their own jobs; J1's runner group is J1.a and J1.b.
const CONFIG = { runnerGroups: [['J1.a', 'J1.b'], ['J8.a', 'J8.b', 'J8.c']],
    tags: { save: ['J4.a', 'J4.b'], coaching: ['J3.a', 'J3.b'] } };
const cat = (cfg = CONFIG, p = plan) => { const r = S.buildCatalog(p, cfg); assert.equal(r.ok, true, r.reason); return r.catalog; };
const allLegs = (c) => Object.keys(c.legs).sort();
/** One run per runner group (or single leg) of the launch set, in launch order: the shape buildPlan binds. */
const runsFor = (launch, groups = CONFIG.runnerGroups) => {
    const out = [];
    for (const id of launch) {
        if (out.some(r => r.legs.includes(id))) continue;
        const g = groups.find(x => x.includes(id)) ?? [id];
        out.push({ job: `run-${id.toLowerCase().replace('.', '-')}`, kind: 'deployed-browser', legs: g.filter(x => launch.includes(x)) });
    }
    return out;
};
const mk = (c, request, named) => {
    const sel = S.resolveSelection(c, request, named);
    assert.equal(sel.ok, true, sel.reason);
    const p = S.buildPlan({ catalog: c, selection: sel, run: RUN, authorized: allLegs(c), runs: runsFor(sel.launch) });
    assert.equal(p.ok, true, p.reason);
    return p.plan;
};
const passAll = (p, extra = {}) => p.legs.map(leg => ({ runId: RUN.runId, attempt: 1, leg, outcome: 'PASS', cleanup: 'complete', ...extra }));
/** A copy of the journey plan with one leg added or removed, without touching the runner module. */
function variant({ add, drop }) {
    const legs = plan.ALL_LEGS.filter(l => l.id !== drop);
    if (add) legs.push({ id: add, journey: add.split('.')[0], needs: [] });
    return { ALL_LEGS: legs, rowsForLeg: (id) => (id === add ? ['new-row-1', 'new-row-2'] : plan.rowsForLeg(id)) };
}

test('1. full = every enabled leg; J9.b is never selectable', () => {
    const c = cat();
    const p = mk(c, { mode: 'full' });
    assert.equal(p.scope, 'full');
    assert.deepEqual(p.legs, allLegs(c));
    assert.equal(p.legs.includes('J9.b'), false);
    assert.equal(p.legs.length, plan.ALL_LEGS.length - 1);
});

test('2. dynamic add: a new catalog leg joins Full with no runner edit', () => {
    const c = cat(CONFIG, variant({ add: 'J9.c' }));
    const p = mk(c, { mode: 'full' });
    assert.ok(p.legs.includes('J9.c'));
    assert.ok(p.tests.includes('J9.c::new-row-1'));
    // Negative control: the unmodified catalog does not have it.
    assert.equal(mk(cat(), { mode: 'full' }).legs.includes('J9.c'), false);
});

test('3. dynamic drop: a removed leg leaves Full, and naming it is refused', () => {
    const c = cat(CONFIG, variant({ drop: 'J6' }));
    assert.equal(mk(c, { mode: 'full' }).legs.includes('J6'), false);
    assert.equal(S.resolveSelection(c, { mode: 'custom', ids: ['J6'] }).reason, 'selection-unknown-id');
});

test('4. disabled by config: out of Full, refused if named, not a code change', () => {
    const c = cat({ ...CONFIG, disabled: ['J5.c'] });
    assert.equal(mk(c, { mode: 'full' }).legs.includes('J5.c'), false);
    assert.equal(S.resolveSelection(c, { mode: 'custom', ids: ['J5.c'] }).reason, 'selection-leg-disabled');
    assert.equal(S.buildCatalog(plan, { disabled: ['J99'] }).reason, 'catalog-unknown-disabled');
});

test('5. mixed ids + tags + single test; prerequisites listed separately', () => {
    const c = cat();
    const oneTest = c.legs['J1.b'].tests[0];
    const sel = S.resolveSelection(c, { mode: 'custom', ids: [oneTest, 'J6'], tags: ['save'] });
    assert.equal(sel.ok, true);
    assert.deepEqual(sel.requested.legs, ['J1.b', 'J4.a', 'J4.b', 'J6']);
    assert.ok(sel.requested.tests.includes(oneTest));
    assert.equal(sel.requested.tests.filter(t => t.startsWith('J1.b::')).length, 1, 'only the one named J1.b test is requested');
    assert.deepEqual(sel.prerequisites, ['J1.a'], 'the shared J1 runner group is a prerequisite, not a request');
});

test('6. needs closure: J8.c pulls J8.b (and its runner group) as prerequisites', () => {
    const sel = S.resolveSelection(cat({ tags: {} }), { mode: 'custom', ids: ['J8.c'] });
    assert.deepEqual(sel.requested.legs, ['J8.c']);
    assert.deepEqual(sel.prerequisites, ['J8.b']);
    const grouped = S.resolveSelection(cat(), { mode: 'custom', ids: ['J8.c'] });
    assert.deepEqual(grouped.prerequisites, ['J8.a', 'J8.b']);
});

test('7. unknown id, tag, name or empty is refused, never "run fewer"', () => {
    const c = cat();
    assert.equal(S.resolveSelection(c, { mode: 'custom', ids: ['J4.a', 'J4.z'] }).reason, 'selection-unknown-id');
    assert.equal(S.resolveSelection(c, { mode: 'custom', ids: ['J4.a::no-such-row'] }).reason, 'selection-unknown-id');
    assert.equal(S.resolveSelection(c, { mode: 'custom', tags: ['nope'] }).reason, 'selection-unknown-tag');
    assert.equal(S.resolveSelection(c, { mode: 'named', name: 'quick' }, {}).reason, 'selection-unknown-name');
    assert.equal(S.resolveSelection(c, { mode: 'named', name: 'toString' }, {}).reason, 'selection-unknown-name');
    assert.equal(S.resolveSelection(c, { mode: 'custom', ids: [] }).reason, 'selection-empty');
});

test('8. prerequisites outside the authorized scope refuse the plan (no silent extra prod writes)', () => {
    const c = cat();
    const sel = S.resolveSelection(c, { mode: 'custom', ids: ['J8.c'] });
    const r = S.buildPlan({ catalog: c, selection: sel, run: RUN, authorized: ['J8.c'], runs: runsFor(sel.launch) });
    assert.equal(r.reason, 'plan-scope-not-authorized');
    assert.deepEqual(r.legs, ['J8.a', 'J8.b']);
    assert.equal(S.buildPlan({ catalog: c, selection: sel, run: RUN, authorized: ['J8.a', 'J8.b', 'J8.c'], runs: runsFor(sel.launch) }).ok, true);
});

test('9. a named or custom subset is never Full, even when it lists every leg', () => {
    const c = cat();
    const named = { quick: { ids: ['J3.a'] }, everything: { ids: allLegs(c) } };
    for (const req of [{ mode: 'named', name: 'quick' }, { mode: 'named', name: 'everything' }, { mode: 'custom', ids: allLegs(c) }]) {
        const p = mk(c, req, named);
        assert.equal(p.scope, 'subset');
        const r = S.reconcile(p, passAll(p));
        assert.equal(r.outcome, 'PASS');
        assert.equal(r.fullPass, false);
    }
    const full = mk(c, { mode: 'full' });
    assert.equal(S.reconcile(full, passAll(full)).fullPass, true);
});

test('10. wrong-run, duplicate, unknown-launch and missing results are never green', () => {
    const p = mk(cat(), { mode: 'full' });
    const ok = passAll(p);
    const cases = {
        'wrong-run': [...ok.slice(1), { ...ok[0], runId: '1' }],
        'wrong-attempt': [...ok.slice(1), { ...ok[0], attempt: 2 }],
        duplicate: [...ok, ok[0]],
        'unknown-launch': [...ok, { ...ok[0], leg: 'J9.b' }],
        missing: ok.slice(1),
    };
    for (const [name, results] of Object.entries(cases)) {
        const r = S.reconcile(p, results);
        assert.notEqual(r.outcome, 'PASS', name);
        assert.equal(r.fullPass, false, name);
        assert.ok(r.anomalies.length > 0, name);
    }
    assert.equal(S.reconcile(p, ok).outcome, 'PASS', 'negative control: the clean set passes');
});

test('11. NOT RUN needs never-launched proof; uncleared cleanup holds', () => {
    const p = mk(cat(), { mode: 'custom', ids: ['J6'] });
    const base = { runId: RUN.runId, attempt: 1, leg: 'J6' };
    assert.equal(S.reconcile(p, [{ ...base, outcome: 'NOT RUN' }]).anomalies[0].kind, 'not-run-unproven');
    const proven = S.reconcile(p, [{ ...base, outcome: 'NOT RUN', neverLaunched: true }]);
    assert.equal(proven.legs.J6.cleanup, 'no-effects');
    assert.equal(proven.outcome, 'HOLD', 'NOT RUN is never a pass');
    assert.equal(S.reconcile(p, [{ ...base, outcome: 'PASS', cleanup: 'unproven' }]).outcome, 'HOLD');
    assert.equal(S.reconcile(p, [{ ...base, outcome: 'FAIL', cleanup: 'complete' }]).outcome, 'FAIL');
});

test('12. a single failed test inside a passing leg fails the plan', () => {
    const c = cat();
    const p = mk(c, { mode: 'custom', ids: ['J4.a'] });
    const t = p.tests[0];
    const r = S.reconcile(p, [...passAll(p), { runId: RUN.runId, attempt: 1, leg: 'J4.a', test: t, outcome: 'FAIL' }]);
    assert.deepEqual(r.tests[t], { outcome: 'FAIL', evidence: 'test' });
    assert.equal(r.outcome, 'FAIL');
    const foreign = S.reconcile(p, [...passAll(p), { runId: RUN.runId, attempt: 1, leg: 'J4.a', test: 'J4.b::x', outcome: 'PASS' }]);
    assert.equal(foreign.anomalies[0].kind, 'unknown-test');
});

test('13. a stored plan is trusted only if its digest recomputes; tampering is refused', () => {
    const p = mk(cat(), { mode: 'custom', ids: ['J3.a'] });
    assert.equal(S.verifyPlan(p), true);
    assert.equal(S.verifyPlan({ ...p, scope: 'full' }), false);
    assert.equal(S.verifyPlan({ ...p, legs: [...p.legs, 'J6'] }), false);
    assert.equal(S.reconcile({ ...p, scope: 'full' }, passAll(p)).reason, 'reconcile-plan-unverified');
    // Catalog digest is order-independent but content-sensitive.
    assert.equal(cat().digest, cat({ tags: { coaching: ['J3.b', 'J3.a'], save: ['J4.b', 'J4.a'] }, runnerGroups: CONFIG.runnerGroups }).digest);
    assert.notEqual(cat().digest, cat({ ...CONFIG, disabled: ['J6'] }).digest);
});

test('14. past nights: a subset by its stored plan, a night with no plan by the pinned legacy snapshot', () => {
    const subset = { ...mk(cat(), { mode: 'custom', ids: ['J3.a'] }) };
    // The claim stays the unchanged v1 record; a subset stores its plan beside it (Sam 12-17).
    const v1 = { schema: 'speaksharp-nightly-claim/v1', runId: RUN.runId, attempt: 1, sourceSha: RUN.sourceSha, servedSha: RUN.servedSha };
    assert.deepEqual(S.expectedLegsFor(v1, subset), ['J3.a']);
    assert.equal(S.expectedLegsFor({ ...v1, runId: '1' }, subset), null, 'a plan bound to another run is not this night\'s');
    assert.equal(S.expectedLegsFor({ ...v1, servedSha: 'e'.repeat(40) }, subset), null, 'or to another served build');
    assert.equal(S.expectedLegsFor(v1, { ...subset, legs: ['J3.a', 'J6'] }), null, 'a tampered plan never verifies');
    assert.equal(S.expectedLegsFor(v1, mk(cat(), { mode: 'full' })), null, 'a full plan is never stored: it is not a subset');
    assert.deepEqual(S.expectedLegsFor(v1), [...S.LEGACY_V1_LEGS]);
    // Adding a leg today never changes how a no-plan night is read.
    assert.equal(S.expectedLegsFor(v1).includes('J9.c'), false);
    assert.equal(S.expectedLegsFor({ schema: 'speaksharp-nightly-claim/v2', runId: RUN.runId, attempt: 1, plan: subset }), null);
    assert.equal(S.expectedLegsFor({ schema: 'other' }), null);
    // The snapshot equals today's REQUIRED legs exactly (drift guard: this is the reviewed Dec leg set).
    const { REQUIRED } = require('../schedule-node-contract.cjs');
    assert.deepEqual([...S.LEGACY_V1_LEGS].sort(), [...REQUIRED].sort());
});

test('15. one LEG::row traced to the runner and report: siblings run, never earn credit', () => {
    const c = cat();
    const { DISPATCHES, grepFor } = require('../regression-sequence.cjs');
    const row = 'J4.a::AHT-05:fault-exercised';
    const p = mk(c, { mode: 'custom', ids: [row] });
    // Selection -> plan: one requested test; its 13 sibling assertions are incidental, not requested.
    assert.deepEqual(p.tests, [row]);
    assert.equal(p.incidental.length, c.legs['J4.a'].tests.length - 1);
    assert.equal(p.incidental.includes(row), false);
    // Plan -> command: the smallest runnable unit is the leg's ONE Playwright test, so the whole J4.a test runs.
    const d = DISPATCHES.find(x => Object.values(x.suites ?? {}).flat().includes('J4.a'));
    assert.equal(d.tests.length, 1);
    assert.ok(grepFor(d).length > 0);
    // Command -> report (Sam 12-17 19:22): a leg PASS credits the leg only. An individually requested row without its own
    // positive evidence is HOLD, so the plan is not PASS; only the row's own receipt makes it PASS.
    const r = S.reconcile(p, passAll(p));
    assert.equal(r.outcome, 'HOLD');
    assert.deepEqual(Object.keys(r.tests), [row]);
    assert.deepEqual(r.tests[row], { outcome: 'HOLD', evidence: 'none' });
    const own = S.reconcile(p, [...passAll(p), { runId: RUN.runId, attempt: 1, leg: 'J4.a', test: row, outcome: 'PASS' }]);
    assert.equal(own.outcome, 'PASS');
    assert.deepEqual(own.tests[row], { outcome: 'PASS', evidence: 'test' });
    // An observed leg FAIL still fails the plan; it is not pinned on the requested row without the row's own evidence.
    const legFail = S.reconcile(p, passAll(p, { outcome: 'FAIL' }));
    assert.equal(legFail.outcome, 'FAIL');
    assert.deepEqual(legFail.tests[row], { outcome: 'HOLD', evidence: 'none' });
    // The whole leg requested: every row was asserted by the leg's one test, so its PASS is the rows' PASS (leg evidence).
    const whole = mk(c, { mode: 'custom', ids: ['J4.a'] });
    const rw = S.reconcile(whole, passAll(whole));
    assert.equal(rw.outcome, 'PASS');
    assert.ok(Object.values(rw.tests).every(t => t.outcome === 'PASS' && t.evidence === 'leg'));
    // A shared runner: J8.c requested, J8.a/J8.b run with it, and pass, but are reported as incidental, never credited.
    const j8 = mk(c, { mode: 'custom', ids: ['J8.c'] });
    const r8 = S.reconcile(j8, passAll(j8));
    assert.deepEqual(Object.keys(r8.legs), ['J8.c']);
    assert.deepEqual(Object.keys(r8.incidental).sort(), ['J8.a', 'J8.b']);
    assert.ok(Object.values(r8.incidental).every(l => l.credited === false));
    assert.ok(Object.keys(r8.tests).every(t => t.startsWith('J8.c::')));
    // An incidental failure or uncleared incidental leg blocks a pass; it never becomes a requested FAIL either.
    const failSib = passAll(j8).map(x => x.leg === 'J8.b' ? { ...x, outcome: 'FAIL' } : x);
    assert.equal(S.reconcile(j8, failSib).outcome, 'HOLD');
    const dirty = passAll(j8).map(x => x.leg === 'J8.a' ? { ...x, cleanup: 'unproven' } : x);
    assert.equal(S.reconcile(j8, dirty).outcome, 'HOLD');
    // Tampering a sibling into the credited set is refused.
    assert.equal(S.verifyPlan({ ...p, tests: [...p.tests, p.incidental[0]] }), false);
});

test('16. preview shows the real Playwright tests and groups; row-only picks are labelled report filters', () => {
    const c = cat();
    const { DISPATCHES } = require('../regression-sequence.cjs');
    const row = c.legs['J1.b'].tests[0];
    const sel = S.resolveSelection(c, { mode: 'custom', ids: [row, 'J6'] });
    const pv = S.previewLaunch(sel, DISPATCHES);
    assert.equal(pv.ok, true, pv.reason);
    assert.deepEqual(pv.authorize, ['J1.a', 'J1.b', 'J6']);
    assert.deepEqual(pv.runs.map(r => r.dispatch).sort(), ['J1', 'J6']);
    assert.deepEqual(pv.runs.find(r => r.dispatch === 'J1').legs, ['J1.a', 'J1.b']);
    assert.ok(pv.runs.every(r => r.spec && r.tests.length === 1));
    assert.deepEqual(pv.alsoRuns, ['J1.a']);
    assert.deepEqual(pv.reportFilters, ['J1.b'], 'J1.b is a row pick: report filter; J6 was picked whole');
    const p = S.buildPlan({ catalog: c, selection: sel, run: RUN, authorized: pv.authorize, runs: pv.runs });
    assert.deepEqual(p.plan.reportFilters, ['J1.b']);
    assert.equal(S.verifyPlan({ ...p.plan, reportFilters: [] }), false, 'the label is digest-bound');
    // Without the runner group in config, the preview refuses: the J8 runner would run unplanned legs. (G10: J1's runner now
    // runs J1.a and J1.b only, and J1.b's own prerequisite is J1.a, so J1 no longer shows this.)
    const bare = S.resolveSelection(cat({ tags: {} }), { mode: 'custom', ids: ['J8.a'] });
    assert.equal(S.previewLaunch(bare, DISPATCHES).reason, 'preview-runner-covers-unplanned-legs');
    // A catalog leg with no dispatch (new leg type) is refused until its adapter exists.
    const nc = cat(CONFIG, variant({ add: 'J9.c' }));
    assert.equal(S.previewLaunch(S.resolveSelection(nc, { mode: 'custom', ids: ['J9.c'] }), DISPATCHES).reason, 'preview-leg-has-no-runner');
});

test('17. ordered coordinator: bound releases and receipts; missing receipt is unknown, not NOT RUN', () => {
    const c = cat();
    const { DISPATCHES } = require('../regression-sequence.cjs');
    const sel = S.resolveSelection(c, { mode: 'custom', ids: ['J4.a', 'J4.b', 'J6'] });
    const pv = S.previewLaunch(sel, DISPATCHES);
    const p = S.buildPlan({ catalog: c, selection: sel, run: RUN, authorized: pv.authorize, runs: pv.runs }).plan;
    const runs = pv.runs;
    const ids = runs.map(r => r.dispatch);
    const b = (dispatch, extra = {}) => ({ runId: RUN.runId, attempt: 1, planDigest: p.digest, dispatch, ...extra });
    const rc = (dispatch, nextSafe = true, extra = {}) => b(dispatch, { nextSafe, ...extra });
    // Release in order, one at a time, each bound to run/attempt/plan digest/dispatch.
    const first = S.nextRelease(p, runs, [], []);
    assert.equal(first.release, ids[0]);
    assert.deepEqual(first.bind, b(ids[0]));
    // Released, no receipt yet: UNKNOWN, never re-released, later ones never launched.
    const pending = S.nextRelease(p, runs, [b(ids[0])], []);
    assert.equal(pending.release, null);
    assert.equal(pending.stop, 'coordinator-receipt-missing');
    assert.deepEqual(pending.unknown, [ids[0]]);
    assert.deepEqual(pending.neverLaunched, ids.slice(1));
    assert.equal(S.nextRelease(p, runs, [b(ids[0])], [rc(ids[0])]).release, ids[1]);
    assert.equal(S.nextRelease(p, runs, ids.map(x => b(x)), ids.map(x => rc(x))).done, true);
    const unsafe = S.nextRelease(p, runs, [b(ids[0])], [rc(ids[0], false)]);
    assert.equal(unsafe.stop, 'coordinator-prior-unsafe');
    assert.deepEqual(unsafe.neverLaunched, ids.slice(1));
    assert.equal(S.nextRelease(p, runs, [b(ids[0])], [rc(ids[0], 'true')]).stop, 'coordinator-prior-unsafe', 'only boolean true');
    // Binding: wrong run, wrong attempt, wrong plan digest, unknown dispatch.
    for (const bad of [{ runId: '1' }, { attempt: 2 }, { planDigest: 'f'.repeat(64) }]) {
        assert.equal(S.nextRelease(p, runs, [b(ids[0], bad)], []).stop, 'coordinator-release-unbound');
        assert.equal(S.nextRelease(p, runs, [b(ids[0])], [rc(ids[0], true, bad)]).stop, 'coordinator-receipt-unbound');
    }
    assert.equal(S.nextRelease(p, runs, [b('J9')], []).stop, 'coordinator-release-unbound');
    assert.equal(S.nextRelease(p, runs, [b(ids[0]), b(ids[0])], []).stop, 'coordinator-duplicate-release');
    assert.equal(S.nextRelease(p, runs, [b(ids[0])], [rc(ids[0]), rc(ids[0])]).stop, 'coordinator-duplicate-receipt');
    assert.equal(S.nextRelease(p, runs, [], [rc(ids[0])]).stop, 'coordinator-receipt-without-release');
    assert.equal(S.nextRelease(p, runs, [b(ids[1])], []).stop, 'coordinator-out-of-order');
    assert.equal(S.nextRelease(p, runs.slice(1), [], []).stop, 'coordinator-runs-differ-from-plan');
});

// Sam 12-17: a local dry run with FAKE runners of different kinds. The only inputs that change between cases are config
// entries (catalog + dispatch list); the coordinator, plan and runners are unchanged.
const TRIAL_BUNDLE = ['crossing', 'openSession', 'freshSignIn', 'startRefusal', 'saveRefusal', 'savedTranscriptMetrics',
    'coachingRefusal', 'subscribeBeforeWall', 'accountActions'].map(k => `trial:${k}`);
const DRY_DISPATCHES = [
    { id: 'J4.a', kind: 'deployed-browser', spec: 'tests/live/rwt-save-retry-recovery.live.spec.ts', tests: ['request lost'], suites: { a: ['J4.a'] } },
    { id: 'DEL', kind: 'local-stack', spec: 'local-stack/deletion', tests: ['J1.f + J7.d'], suites: { d: ['J1.f', 'J7.d'] } },
    { id: 'J6', kind: 'deployed-browser', spec: 'tests/live/j6.live.spec.ts', tests: ['two places'], suites: { j6: ['J6'] } },
    { id: 'J1E', kind: 'trial-browser', spec: 'trial-bundle', tests: ['J1.e trial bundle'], bundle: TRIAL_BUNDLE, suites: { t: ['J1.e'] } },
];
/** Drive the coordinator with fake runners until it stops. `behave[dispatch]`: 'safe' | 'unsafe' | 'no-receipt'. */
function dryRun(plan, runs, behave = {}) {
    const releases = [];
    const receipts = [];
    const launched = [];
    for (let guard = 0; guard < 50; guard += 1) {
        const d = S.nextRelease(plan, runs, releases, receipts);
        if (!d.release) return { ...d, launched };
        releases.push(d.bind);
        launched.push(`${d.release}@${runs.find(r => r.dispatch === d.release).kind}`);
        const b = behave[d.release] ?? 'safe';
        if (b !== 'no-receipt') receipts.push({ ...d.bind, nextSafe: b === 'safe' });
    }
    throw new Error('coordinator did not terminate');
}

test('18. dry run browser -> local stack -> browser; add + disable by config only; unsafe/missing middle stops the last', () => {
    // Config-only change: a new compatible leg J9.c + its dispatch entry (same browser runner kind), and J6 disabled.
    const nc = cat({ ...CONFIG, disabled: ['J6'], subtests: { 'J1.e': TRIAL_BUNDLE } }, variant({ add: 'J9.c' }));
    const dispatches = [...DRY_DISPATCHES, { id: 'J9.c', kind: 'deployed-browser', spec: 'tests/live/new-feature.live.spec.ts',
        tests: ['new feature works'], suites: { n: ['J9.c'] } }];
    const sel = S.resolveSelection(nc, { mode: 'custom', ids: ['J4.a', 'J1.e', 'J1.f', 'J7.d', 'J9.c'] });
    assert.equal(sel.ok, true, sel.reason);
    const pv = S.previewLaunch(sel, dispatches);
    assert.equal(pv.ok, true, pv.reason);
    // J1.f only follows J1.e in the journey's order, so without asking for J1.e it would not launch; nothing else is added.
    assert.deepEqual(pv.alsoRuns, []);
    assert.deepEqual(S.resolveSelection(nc, { mode: 'custom', ids: ['J1.f'] }).launch, ['J1.f'], 'this dry-run catalog has no shared deletion runner');
    // Order browser -> trial -> local-stack -> browser: the coordinator returns to a runner kind it already used.
    const order = ['J4.a', 'J1E', 'DEL', 'J9.c'];
    const runs = order.map(id => pv.runs.find(r => r.dispatch === id));
    const plan = S.buildPlan({ catalog: nc, selection: sel, run: RUN, authorized: pv.authorize, runs }).plan;
    assert.equal(S.nextRelease(plan, runs.filter(r => r.dispatch !== 'J1E'), [], []).stop, 'coordinator-runs-differ-from-plan',
        'dropping a planned runner is refused');
    assert.deepEqual(runs.map(r => r.kind), ['deployed-browser', 'trial-browser', 'local-stack', 'deployed-browser']);
    // Sam 12-17: swapping two runs is a DIFFERENT plan, never the same digest releasing a different first job.
    const swapped = [runs[3], ...runs.slice(1, 3), runs[0]];
    assert.equal(S.nextRelease(plan, swapped, [], []).stop, 'coordinator-runs-differ-from-plan');
    const other = S.buildPlan({ catalog: nc, selection: sel, run: RUN, authorized: pv.authorize, runs: swapped }).plan;
    assert.notEqual(other.digest, plan.digest);
    assert.equal(S.nextRelease(other, swapped, [], []).release, 'J9.c', 'the swapped plan releases its own first job only');
    // Re-pointing a run at another spec is also a different plan.
    const repointed = runs.map((r, i) => (i === 0 ? { ...r, spec: 'tests/live/other.live.spec.ts' } : r));
    assert.equal(S.nextRelease(plan, repointed, [], []).stop, 'coordinator-runs-differ-from-plan');
    assert.notEqual(S.buildPlan({ catalog: nc, selection: sel, run: RUN, authorized: pv.authorize, runs: repointed }).plan.digest, plan.digest);
    // Runs must launch exactly the plan's legs: a missing or doubled leg is refused at plan time.
    assert.equal(S.buildPlan({ catalog: nc, selection: sel, run: RUN, authorized: pv.authorize, runs: runs.slice(1) }).reason, 'plan-runs-invalid');
    assert.equal(S.buildPlan({ catalog: nc, selection: sel, run: RUN, authorized: pv.authorize, runs: [...runs, { ...runs[0], job: 'x' }] }).reason,
        'plan-runs-invalid');
    assert.deepEqual(dryRun(plan, runs).launched, ['J4.a@deployed-browser', 'J1E@trial-browser', 'DEL@local-stack', 'J9.c@deployed-browser']);
    // Disabled by config: J6 is refused, and Full no longer includes it.
    assert.equal(S.resolveSelection(nc, { mode: 'custom', ids: ['J6'] }).reason, 'selection-leg-disabled');
    // Middle runner unsafe: the last browser never launches, and is proven never-launched.
    const unsafe = dryRun(plan, runs, { DEL: 'unsafe' });
    assert.deepEqual(unsafe.launched, ['J4.a@deployed-browser', 'J1E@trial-browser', 'DEL@local-stack']);
    assert.equal(unsafe.stop, 'coordinator-prior-unsafe');
    assert.deepEqual(unsafe.neverLaunched, ['J9.c']);
    // Middle receipt missing: unknown, not NOT RUN; the last browser never launches.
    const missing = dryRun(plan, runs, { DEL: 'no-receipt' });
    assert.deepEqual(missing.launched, ['J4.a@deployed-browser', 'J1E@trial-browser', 'DEL@local-stack']);
    assert.equal(missing.stop, 'coordinator-receipt-missing');
    assert.deepEqual(missing.unknown, ['DEL']);
    assert.deepEqual(missing.neverLaunched, ['J9.c']);
});

test('19. J1.e subscribeBeforeWall: the preview shows the whole trial bundle; filtering never runs a subtest alone', () => {
    const c = cat({ ...CONFIG, subtests: { 'J1.e': TRIAL_BUNDLE } });
    const pick = 'J1.e::trial:subscribeBeforeWall';
    const sel = S.resolveSelection(c, { mode: 'custom', ids: [pick] });
    assert.equal(sel.ok, true, sel.reason);
    const pv = S.previewLaunch(sel, DRY_DISPATCHES);
    assert.equal(pv.ok, true, pv.reason);
    assert.deepEqual(pv.runs.map(r => r.dispatch), ['J1E']);
    assert.deepEqual(pv.runs[0].bundle, TRIAL_BUNDLE, 'the whole bundle that will run is shown before launch');
    assert.deepEqual(pv.reportFilters, ['J1.e'], 'the single pick is labelled a report filter');
    const plan = S.buildPlan({ catalog: c, selection: sel, run: RUN, authorized: pv.authorize, runs: pv.runs }).plan;
    assert.deepEqual(plan.tests, [pick]);
    assert.ok(plan.incidental.includes('J1.e::trial:crossing'), 'the rest of the bundle runs, uncredited');
    // No trial runner configured: standalone execution is refused, never faked by a filter.
    assert.equal(S.previewLaunch(sel, DRY_DISPATCHES.filter(d => d.id !== 'J1E')).reason, 'preview-leg-has-no-runner');
    // Config validation: unknown leg or malformed subtest names are refused.
    assert.equal(S.buildCatalog(require('../journey-plan.cjs'), { subtests: { J99: ['x'] } }).reason, 'catalog-unknown-subtest-leg');
    assert.equal(S.buildCatalog(require('../journey-plan.cjs'), { subtests: { 'J1.e': ['bad name'] } }).reason, 'catalog-subtests-invalid');
});
