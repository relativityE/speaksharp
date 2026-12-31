"use strict";
// Sam 12-17, option B: the nightly coordinator calls the selector and records the selected plan. Read-only wiring.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { buildManualPreflight, selectionRecord, selectionInputFromEnv, PLANNED_PARENT } = require('../scheduled-node-parent.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { EXTRA_RUNNER_GROUPS, runnerGroups } = require('../nightly-selection-config.cjs');
const S = require('../test-selection.cjs');
const { createHash } = require('node:crypto');
const { selectionCatalog } = require('../receipt-subtests.cjs');
const { ISOLATED_ROWS, LEGS, ORDINARY_LEGS, UNAVAILABLE } = require('../planned-checks.cjs');
const { SETUP_IDS } = require('../coaching-row-allowlist.cjs');
const { WITNESS_FREE_ROWS, witnessesOf, witnessesProven } = require('../ordinary-take-witness.cjs');
const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');

const SRC = '4'.repeat(40);
const SERVED = 'f'.repeat(40);
const MATCH = { state: 'MATCH', reason: null, servedSha: SERVED };
const RUN = { runId: '50160194910', attempt: 1 };
const rec = (input, binding = MATCH) => selectionRecord({ binding, checkoutSha: SRC, input });

test('1. default request records a FULL plan of every reviewed nightly leg, bound to the run and served SHA', () => {
    const r = rec({ ...RUN });
    assert.equal(r.state, 'PLANNED');
    assert.equal(r.plan.scope, 'full');
    assert.deepEqual(r.plan.legs, [...REQUIRED].sort());
    assert.deepEqual(r.plan.run, { runId: RUN.runId, attempt: 1, sourceSha: SRC, servedSha: SERVED });
    assert.equal(S.verifyPlan(r.plan), true);
    assert.equal(r.plan.legs.includes('J9.b'), false, 'post-MVP live-paid leg is never selectable');
});

test('2. no verified served SHA or no run id: HOLD with a fixed reason and no plan', () => {
    for (const binding of [{ state: 'HOLD', reason: 'served-sha-unverified', servedSha: null }, { state: 'MATCH', servedSha: 'bad' }]) {
        const r = rec({ ...RUN }, binding);
        assert.deepEqual([r.state, r.reason, r.plan], ['HOLD', 'served-sha-unbound', null]);
    }
    const r = rec({});
    assert.deepEqual([r.state, r.reason, r.plan], ['HOLD', 'run-unbound', null]);
    assert.deepEqual(r.launch, [...REQUIRED].sort(), 'the would-launch set is still shown');
});

test('3. a subset needs explicit authority covering every leg it launches, prerequisites included', () => {
    const request = { mode: 'custom', ids: ['J1.b'] };
    assert.deepEqual([rec({ ...RUN, request }).state, rec({ ...RUN, request }).reason], ['REFUSED', 'plan-authorization-missing']);
    const short = rec({ ...RUN, request, authorized: ['J1.b'] });
    assert.equal(short.reason, 'plan-scope-not-authorized');
    // G10: J1.c and J1.d run on their own accounts in their own jobs, so J1.b's runner group is J1.a and J1.b only.
    assert.deepEqual(short.legs, ['J1.a'], 'the shared J1 runner legs are named, never added silently');
    // Fully authorized, it plans: J1.a is a true prerequisite of J1.b, not only a leg that shares its runner.
    const full = rec({ ...RUN, request, authorized: ['J1.a', 'J1.b'] });
    assert.deepEqual([full.state, full.plan.prerequisites, full.plan.companions], ['PLANNED', ['J1.a'], undefined]);
    // J1.f and J7.d share a job but are separate tests on separate accounts, so each plans alone. J1.f only follows J1.e in the
    // journey's order, so J1.e is not launched either. The run names only the leg that was asked for.
    for (const leg of ['J1.f', 'J7.d']) {
        const del = rec({ ...RUN, request: { mode: 'custom', ids: [leg] }, authorized: [leg] });
        assert.deepEqual([del.state, del.plan.legs, del.plan.companions, del.plan.runs.map(r => [r.job, r.legs])],
            ['PLANNED', [leg], undefined, [['sandbox-deletion', [leg]]]]);
    }
    const pair = rec({ ...RUN, request: { mode: 'custom', ids: ['J1.f', 'J7.d'] }, authorized: ['J1.f', 'J7.d'] });
    assert.deepEqual(pair.plan.runs.map(r => r.legs), [['J1.f', 'J7.d']]);
    assert.deepEqual(rec({ ...RUN }).plan.runs.find(r => r.job === 'sandbox-deletion').legs, ['J1.f', 'J7.d'], 'the full nightly runs both');
});

test('4. bad requests are refused, never turned into a silent full run', () => {
    assert.equal(rec({ ...RUN, requestError: true }).reason, 'selection-request-invalid');
    assert.equal(rec({ ...RUN, request: { mode: 'custom', ids: ['J99'] }, authorized: [] }).reason, 'selection-unknown-id');
    assert.equal(rec({ ...RUN, request: { mode: 'named', name: 'nope' } }).reason, 'selection-unknown-name');
    assert.equal(rec({ ...RUN, request: { mode: 'custom', ids: ['J9.b'] }, authorized: ['J9.b'] }).reason, 'selection-unknown-id');
    assert.equal(rec({ runId: RUN.runId, attempt: 2 }).reason, 'plan-run-invalid', 'a rerun attempt never gets a plan');
});

test('5. environment input: absent means full; malformed JSON or a non-list authority is refused', () => {
    assert.deepEqual(selectionInputFromEnv({ GITHUB_RUN_ID: '50160194910', GITHUB_RUN_ATTEMPT: '1' }), RUN);
    assert.deepEqual(selectionInputFromEnv({ NIGHTLY_SELECTION: '{"mode":"custom","ids":["J6"]}', NIGHTLY_AUTHORIZED_LEGS: '["J6"]' }),
        { request: { mode: 'custom', ids: ['J6'] }, authorized: ['J6'] });
    for (const env of [{ NIGHTLY_SELECTION: '{' }, { NIGHTLY_SELECTION: '[]' }, { NIGHTLY_AUTHORIZED_LEGS: '"J6"' },
        { NIGHTLY_AUTHORIZED_LEGS: '[1]' }]) assert.deepEqual(selectionInputFromEnv(env), { requestError: true });
    assert.deepEqual(selectionInputFromEnv({ GITHUB_RUN_ID: 'x', GITHUB_RUN_ATTEMPT: '0' }), {});
});

test('6. recording a plan launches nothing: the preflight stays a read-only HOLD with zero executed', async () => {
    const r = await buildManualPreflight({ expectedSha: SERVED, checkoutSha: SERVED, selection: { ...RUN },
        readServed: async () => ({ allowed: true, releaseSha: SERVED }) });
    assert.equal(r.selection.state, 'PLANNED');
    assert.equal(r.selection.plan.scope, 'full');
    assert.deepEqual([r.admission, r.dispatched, r.scheduled, r.executed], ['HOLD', false, false, 0]);
    const none = await buildManualPreflight({ expectedSha: 'bad', checkoutSha: SERVED, readServed: async () => assert.fail('no read') });
    assert.equal(none.selection.state, 'HOLD');
});

test('7. drift guard: runner groups come from DISPATCHES plus named workflow jobs, and each leg runs in one group at most', () => {
    const groups = runnerGroups(DISPATCHES);
    assert.deepEqual(groups, [['J1.a', 'J1.b'], ['J8.a', 'J8.b', 'J8.c'], ['J1.f', 'J7.d']]);
    const y = fs.readFileSync(path.resolve(__dirname, '../../../..', PLANNED_PARENT), 'utf8');
    for (const { legs, job } of EXTRA_RUNNER_GROUPS) {
        assert.match(y, new RegExp(`^  ${job}:$`, 'm'), `${job} job exists in ${PLANNED_PARENT}`);
    }
    // Negative controls: an overlapping or unknown extra group is refused, not merged.
    assert.equal(runnerGroups(DISPATCHES, [{ legs: ['J1.a', 'J9.a'], job: 'x' }]), null);
    assert.equal(runnerGroups('nope'), null);
    const bad = selectionRecord({ binding: MATCH, checkoutSha: SRC, input: { ...RUN } });
    assert.equal(bad.state, 'PLANNED');
});

test('8. any leg and any check plans; only the checks no journey can prove are refused, by name, before any reservation', () => {
    const { legs } = selectionCatalog().catalog;
    const custom = (ids) => rec({ ...RUN, request: { mode: 'custom', ids }, authorized: [...REQUIRED] });
    assert.deepEqual(Object.keys(legs).sort(), [...REQUIRED].sort());
    const refused = [];
    for (const { id, tests } of Object.values(legs)) {
        assert.equal(custom([id]).state, 'PLANNED', id);
        for (const check of tests) {
            const r = custom([check]);
            if (r.state === 'PLANNED') { assert.deepEqual(r.plan.tests, [check]); continue; }
            assert.equal(r.reason, 'selection-check-unavailable', check);
            refused.push(...r.checks.map(c => `${c.check} ${c.reason}`));
        }
    }
    assert.deepEqual(refused.sort(), Object.entries(UNAVAILABLE).flatMap(([leg, rows]) => Object.entries(rows).map(([row, reason]) =>
        `${legs[leg].tests.find(t => t.endsWith(':' + row))} ${reason}`)).sort());
    // One such check among good ones refuses the whole request, even when every other check of its leg is named too.
    assert.equal(custom(['J4.a', ...legs.J2.tests]).reason, 'selection-check-unavailable');
    // The ordinary legs still admit as one subset plan.
    const four = ['J4.a', 'J6', 'J7.b', 'J7.c'];
    const ok = rec({ ...RUN, request: { mode: 'custom', ids: four }, authorized: four });
    assert.equal(ok.state, 'PLANNED');
    assert.equal(ok.plan.scope, 'subset');
    assert.deepEqual([...ok.plan.legs].sort(), [...four].sort());
    // Full-nightly scope is unchanged: the full plan still covers every reviewed leg, including those without row adapters.
    const full = rec({ ...RUN });
    assert.equal(full.state, 'PLANNED');
    assert.deepEqual(full.plan.legs, [...REQUIRED].sort());
});

const BINDING = { runId: RUN.runId, attempt: 1, orchestrationSha: SRC, servedSha: SERVED };
const SANDBOX = ['J1.f', 'J2', 'J7.d', 'J9.a'];
const rowOf = (check) => check.split('::')[1];
const isSetup = (check) => /[:]owner-bound$/.test(check);
/** One executed leg as the report reader hands it over: held, cleaned up, its own account proven, and every other planned row not proven unless `rows` says otherwise. */
function held(leg, rows = {}, over = {}) {
    const all = Object.fromEntries(selectionCatalog().catalog.legs[leg].tests.map(t => [rowOf(t), rows[t] ?? (isSetup(t) ? { result: 'PASS' } : { result: 'NOT_PROVEN', reason: 'row-not-recorded' })]));
    const evidence = ORDINARY_LEGS.includes(leg)
        ? { rows: Object.fromEntries(Object.entries(all).filter(([, r]) => r.result !== 'NOT_PROVEN').map(([id, r]) => [id, r.result])) } : { plannedRows: all };
    return { binding: BINDING, id: leg, scope: SANDBOX.includes(leg) ? 'stripe-test-mode-sandbox' : 'deployed-product', executed: true, outcome: 'HOLD',
        cleanupVerified: true, reason: 'named-browser-check-observed', ...evidence, ...over };
}
const PASSED = { result: 'PASS' }, FAILED = { result: 'FAIL', reason: 'check-failed' };
const planOf = (ids) => {
    const r = rec({ ...RUN, request: { mode: 'custom', ids }, authorized: [...REQUIRED] });
    assert.equal(r.state, 'PLANNED', r.reason);
    return r.plan;
};
const judge = (plan, receipts, execution) => buildHostedNightlyReport({ binding: BINDING, receipts, plan, execution }).selection;

test('9. a picked check passes on its own PASS in every leg, and qualifies for nothing beyond itself', () => {
    const { legs } = selectionCatalog().catalog;
    assert.deepEqual([...LEGS].sort(), Object.keys(legs).sort());
    for (const leg of LEGS) {
        const check = legs[leg].tests.find(t => UNAVAILABLE[leg]?.[rowOf(t).split(':').pop()] === undefined);
        const plan = planOf([check]);
        // A true prerequisite has to pass; a leg that only shares the runner job may be held, with its own receipt and cleanup.
        const needed = plan.prerequisites.map(id => held(id, {}, plan.companions?.includes(id) ? {} : { outcome: 'PASS' }));
        // A leg with no account check of its own has to pass as a whole, because nothing else shows its setup.
        const own = legs[leg].tests.some(isSetup) ? {} : { outcome: 'PASS' };
        const sel = judge(plan, [held(leg, { [check]: PASSED }, own), ...needed]);
        if (own.outcome) assert.deepEqual(judge(plan, [held(leg, { [check]: PASSED }, { witnesses: Object.fromEntries(witnessesOf(leg).map(w => [w, 'verified'])) })]).parents[leg], { status: 'NOT_SET', reason: 'shared-setup-not-proven', launched: true }, leg);
        assert.deepEqual([sel.verdict, sel.parents[leg].reason, sel.subtests[check].status, sel.qualification, sel.fullPass, sel.invalid],
            ['PASS', 'every-selected-check-passed', 'PASS', 'subset-only', false, []], check);
        assert.deepEqual(sel.rowFilters, [leg]);
    }
});

test('10. a picked check never passes on anything but its own result', () => {
    for (const [leg, check, other] of [['J3.a', 'J3.a::AHT-02:grounded-coaching', 'J3.a::AHT-02:owner-bound'], ['J4.a', null, null]]) {
        const tests = selectionCatalog().catalog.legs[leg].tests;
        const picked = check ?? tests[0], sibling = other ?? tests[1];
        const strict = tests.some(isSetup) ? {} : { outcome: 'PASS' };
        assert.ok(tests.includes(picked) && tests.includes(sibling), leg);
        const plan = planOf([picked]);
        const verdict = (rows, over) => judge(plan, [held(leg, rows, { ...strict, ...over })]);
        const missing = verdict({ [sibling]: PASSED });
        assert.deepEqual([missing.verdict, missing.parents[leg].status, missing.subtests[picked].status], ['NOT_SET', 'NOT_SET', 'NOT_SET'], 'a sibling PASS is not this check');
        assert.equal(verdict({ [sibling]: PASSED }, { outcome: 'PASS' }).verdict, 'NOT_SET', 'nor is the leg verdict');
        assert.equal(verdict({ [picked]: FAILED }).verdict, 'FAIL');
        // The check did not fail, and is not said to have; but a run whose leg observed a failure is not a pass.
        const earlier = verdict({ [picked]: PASSED }, { outcome: 'FAIL' });
        assert.deepEqual([earlier.verdict, earlier.subtests[picked].status], ['FAIL', 'PASS']);
        const dirty = verdict({ [picked]: PASSED }, { cleanupVerified: false });
        assert.deepEqual([dirty.verdict, dirty.invalid], ['INVALID', [{ leg, reason: 'cleanup-unproven' }]]);
        assert.equal(judge(plan, []).verdict, 'INVALID', 'nothing ran');
    }
    const j3 = planOf(['J3.a::AHT-02:grounded-coaching']);
    const unread = judge(j3, [held('J3.a', { 'J3.a::AHT-02:grounded-coaching': { result: 'NOT_PROVEN', reason: 'provider-unavailable' } })]);
    assert.equal(unread.subtests['J3.a::AHT-02:grounded-coaching'].reason, 'provider-unavailable', 'the reason is the check\'s own');
    const { plannedRows: _none, ...bare } = held('J3.a');
    assert.equal(judge(j3, [{ ...bare, outcome: 'PASS' }]).verdict, 'NOT_SET', 'no per-check results: not proven');
});

test('11. a companion leg earns nothing and owes its own receipt and cleanup; any failure in the shared job blocks; a true prerequisite must pass', () => {
    const first = 'J1.a::AHT-01:pdf-owner-take', second = selectionCatalog().catalog.legs['J1.b'].tests[0];
    const a = planOf([first]);
    assert.deepEqual([a.legs, a.companions], [['J1.a', 'J1.b'], ['J1.b']]);
    const picked = held('J1.a', { [first]: PASSED }), companion = held('J1.b');
    const both = judge(a, [picked, companion]);
    assert.deepEqual([both.verdict, both.invalid, both.parents['J1.b']], ['PASS', [], undefined]);
    // Its cleanup is proven by its own single receipt of this run, never by the picked leg's: missing, twice, of another run or without
    // cleanup, the run is INVALID however the picked check read.
    const wrongRun = { ...companion, binding: { ...BINDING, runId: '1' } };
    for (const [why, receipts] of Object.entries({ missing: [], duplicate: [companion, companion], 'another run': [wrongRun],
        'not executed': [{ ...companion, executed: false }], 'cleanup unproven': [held('J1.b', {}, { cleanupVerified: false })],
        'cleanup unread': [held('J1.b', {}, { cleanupVerified: undefined })], 'entered and failed without cleanup': [held('J1.b', {}, { outcome: 'FAIL', cleanupVerified: false })] })) {
        const r = judge(a, [picked, ...receipts]);
        assert.deepEqual([r.verdict, r.invalid.map(x => x.leg)], ['INVALID', ['J1.b']], why);
        assert.equal(r.subtests[first].status, 'PASS', 'the check keeps its own result');
    }
    assert.equal(judge(a, [held('J1.a', { [first]: PASSED }), held('J1.b', {}, { outcome: 'FAIL' })]).verdict, 'NOT_SET', 'J1.a and J1.b are one journey');
    // The legs of one job share an account and their steps interleave, so a failure seen in any of them blocks.
    const middle = selectionCatalog().catalog.legs['J8.b'].tests[0], j8 = planOf([middle]);
    assert.deepEqual([j8.legs, j8.companions], [['J8.a', 'J8.b', 'J8.c'], ['J8.a', 'J8.c']]);
    const own = held('J8.b', { [middle]: PASSED }), failing = (leg) => held(leg, {}, { outcome: 'FAIL' });
    assert.equal(judge(j8, [held('J8.a'), own, held('J8.c')]).verdict, 'PASS');
    assert.equal(judge(j8, [failing('J8.a'), own, held('J8.c')]).verdict, 'NOT_SET', 'a failure in the shared job is never masked');
    const earlierRow = selectionCatalog().catalog.legs['J8.a'].tests[0];
    assert.equal(judge(j8, [held('J8.a', { [earlierRow]: FAILED }), own, held('J8.c')]).verdict, 'NOT_SET', 'nor one of its checks');
    assert.equal(judge(j8, [held('J8.a'), own, failing('J8.c')]).verdict, 'NOT_SET');
    assert.equal(judge(a, [held('J1.b', {}, { outcome: 'PASS' })]).verdict, 'INVALID', 'the companion running is not the picked leg running');
    const b = planOf([second]);
    assert.deepEqual([b.prerequisites, b.companions], [['J1.a'], undefined]);
    assert.equal(judge(b, [held('J1.b', { [second]: PASSED }), held('J1.a')]).verdict, 'NOT_SET', 'its prerequisite was held');
    assert.equal(judge(b, [held('J1.b', { [second]: PASSED })]).verdict, 'INVALID', 'its prerequisite never ran');
    // The list of companions is part of the plan's digest and shape: it can never be widened to a leg the plan needs.
    const forge = (plan, change) => { const { digest, ...body } = { ...plan, ...change }; return { ...body, digest: createHash('sha256').update(S.canonical(body)).digest('hex') }; };
    for (const companions of [['J1.a'], ['J1.a', 'J1.b'], [], 'J1.b']) assert.equal(S.verifyPlan(forge(a, { companions })), false, String(companions));
    assert.equal(S.verifyPlan(forge(rec({ ...RUN }).plan, { companions: ['J1.b'] })), false, 'never on a full plan');
    assert.equal(S.verifyPlan({ ...b, companions: ['J1.a'] }), false, 'never without the plan\'s own digest');
});

test('12. a whole leg in a subset keeps the full nightly\'s strict leg verdict, with the checks nothing can prove listed as such', () => {
    const plan = planOf(['J3.a']);
    const every = Object.fromEntries(plan.tests.filter(t => !t.endsWith(':same-target-numeric')).map(t => [t, PASSED]));
    const rows = { ...every, 'J3.a::AHT-02:same-target-numeric': { result: 'NOT_PROVEN', reason: 'no-comparable-repeat-in-journey' } };
    const passed = judge(plan, [held('J3.a', rows, { outcome: 'PASS' })]);
    assert.deepEqual([passed.verdict, passed.subtests['J3.a::AHT-02:same-target-numeric']],
        ['PASS', { status: 'NOT_SET', reason: 'no-comparable-repeat-in-journey', launched: true }]);
    assert.equal(judge(plan, [held('J3.a', rows)]).verdict, 'NOT_SET', 'a held leg asked for whole is not a pass, whatever its rows say');
    assert.equal(judge(plan, [held('J3.a', { ...rows, [plan.tests[0]]: FAILED }, { outcome: 'PASS' })]).verdict, 'FAIL');
    // The full nightly reads no per-check results for this leg, so nothing about its verdict moved.
    const full = rec({ ...RUN }).plan;
    assert.equal(judge(full, [held('J3.a', { [plan.tests[0]]: FAILED }, { outcome: 'PASS' })]).parents['J3.a'].status, 'PASS');
});

test("13a. an ordinary leg's three published setup rows stand in for a whole-leg pass, only all together, and never over a failure or unproven cleanup", () => {
    const legs = ORDINARY_LEGS.filter(id => id !== 'J5.c' && !selectionCatalog().catalog.legs[id].tests.some(isSetup));
    assert.deepEqual([...legs].sort(), ['J4.a', 'J4.b', 'J5.a', 'J5.b', 'J6', 'J7.a', 'J7.b', 'J7.c']);
    for (const leg of legs) {
        const check = selectionCatalog().catalog.legs[leg].tests.find(t => UNAVAILABLE[leg]?.[rowOf(t).split(':').pop()] === undefined), plan = planOf([check]);
        const run = (setup, over = {}) => judge(plan, [held(leg, { [check]: PASSED }, { setup, witnesses: Object.fromEntries(witnessesOf(leg).map(w => [w, 'verified'])), ...over })]);
        const proven = Object.fromEntries(SETUP_IDS.map(id => [id, 'PASS']));
        assert.deepEqual([run(proven).verdict, run(proven).parents[leg].reason, run(proven).fullPass], ['PASS', 'every-selected-check-passed', false], leg);
        for (const id of SETUP_IDS) {
            const setup = Object.fromEntries(Object.entries(proven).filter(([k]) => k !== id));
            assert.deepEqual([run(setup).verdict, run(setup).parents[leg].reason], ['NOT_SET', 'shared-setup-not-proven'], `${leg} ${id}`);
        }
        assert.equal(run(proven, { outcome: 'FAIL' }).verdict, 'FAIL', leg);
        assert.equal(run(proven, { cleanupVerified: false }).verdict, 'INVALID', leg);
        for (const bad of [{ ...proven, extra: 'PASS' }, { ...proven, extra: 'HOLD' }, { ...proven, 'privacy-choice': 'FAIL' }, ['PASS'], null])
            assert.equal(run(bad).verdict, 'INVALID', `${leg}: a setup field that is not the closed one discards the receipt`);
    }
});

test("13b. a held saved-take, blocked-phase or reconnect witness keeps each picked check that rests on it from passing, whatever the setup proves", () => {
    const setup = Object.fromEntries(SETUP_IDS.map(id => [id, 'PASS']));
    const legs = ORDINARY_LEGS.filter(id => witnessesOf(id).length);
    assert.deepEqual(Object.fromEntries(legs.map(id => [id, witnessesOf(id)])), { 'J4.a': ['take'], 'J7.b': ['take', 'blocked'], 'J7.c': ['take', 'blocked', 'reconnect'] });
    for (const leg of legs) {
        const { tests } = selectionCatalog().catalog.legs[leg], verified = Object.fromEntries(witnessesOf(leg).map(w => [w, 'verified']));
        for (const [w, rows] of Object.entries(WITNESS_FREE_ROWS[leg])) for (const row of rows) assert.ok(witnessesOf(leg).includes(w) && tests.some(t => rowOf(t) === row), `${leg} ${w} ${row}`);
        assert.equal(witnessesProven(leg, 'a-row-added-later', {}), false, leg);
        for (const check of tests) {
            const run = (witnesses, over = {}) => judge(planOf([check]), [held(leg, { [check]: PASSED }, { setup, ...(witnesses === undefined ? {} : { witnesses }), ...over })]);
            // Held only by its telemetry: nothing the check rests on, so it passes.
            const free = run(verified, { telemetry: 'unverified' });
            assert.deepEqual([free.verdict, free.subtests[check].status, free.fullPass], ['PASS', 'PASS', false], check);
            for (const w of witnessesOf(leg)) for (const statuses of [{ ...verified, [w]: 'held' }, Object.fromEntries(Object.entries(verified).filter(([k]) => k !== w))]) {
                const rests = !WITNESS_FREE_ROWS[leg][w].includes(rowOf(check)), r = run(statuses);
                assert.deepEqual([r.verdict, r.subtests[check].reason], rests ? ['NOT_SET', 'witness-not-verified'] : ['PASS', 'evaluated-pass'], `${check} ${w}`);
            }
            if (witnessesOf(leg).some(w => !WITNESS_FREE_ROWS[leg][w].includes(rowOf(check)))) assert.equal(run(undefined).verdict, 'NOT_SET', check);
            assert.equal(run({ ...verified, take: 'held' }, { rows: { [rowOf(check)]: 'FAIL' } }).verdict, 'FAIL', check);
            for (const bad of [{ ...verified, other: 'verified' }, { ...verified, take: true }, null]) assert.equal(run(bad).verdict, 'INVALID', check);
            // A leg PASS beside a held witness contradicts itself, whatever was picked; with each verified, or none stated, it stands.
            for (const picked of [check, leg]) {
                const passed = (witnesses) => judge(planOf([picked]), [held(leg, { [check]: PASSED }, { setup, outcome: 'PASS', ...(witnesses ? { witnesses } : {}) })]);
                for (const w of witnessesOf(leg)) for (const statuses of [{ ...verified, [w]: 'held' }, { [w]: 'held' }]) assert.equal(passed(statuses).verdict, 'INVALID', `${picked} ${w}`);
                for (const statuses of [verified, undefined]) assert.deepEqual(passed(statuses).invalid, [], picked);
                if (picked === check) assert.deepEqual([passed(verified).verdict, passed(undefined).verdict], ['PASS', 'PASS'], picked);
            }
        }
    }
});

test('13. the setup a picked check rests on must itself be proven, once: a missing, held or repeated account check keeps the run from passing', () => {
    for (const leg of ['J1.a', 'J3.a', 'J3.b', 'J8.b']) {
        const { tests } = selectionCatalog().catalog.legs[leg];
        const check = tests.find(t => !isSetup(t) && UNAVAILABLE[leg]?.[rowOf(t).split(':').pop()] === undefined);
        const plan = planOf([check]), others = plan.prerequisites.map(id => held(id, {}, plan.companions?.includes(id) ? {} : { outcome: 'PASS' }));
        for (const reason of ['row-not-recorded', 'check-held', 'row-recorded-more-than-once']) for (const setup of tests.filter(isSetup)) {
            const r = judge(plan, [held(leg, { [check]: PASSED, [setup]: { result: 'NOT_PROVEN', reason } }), ...others]);
            assert.deepEqual([r.verdict, r.parents[leg].reason, r.subtests[check].status], ['NOT_SET', 'shared-setup-not-proven', 'PASS'], `${setup} ${reason}`);
        }
    }
    // J5.c's two checks on their own disposable stack have no live account to prove.
    const isolated = selectionCatalog().catalog.legs['J5.c'].tests.find(t => Object.hasOwn(ISOLATED_ROWS, rowOf(t)));
    const own = Object.fromEntries(Object.keys(ISOLATED_ROWS).map(id => [id, { result: id === rowOf(isolated) ? 'PASS' : 'NOT_PROVEN', ...(id === rowOf(isolated) ? {} : { reason: 'isolated-check-held' }) }]));
    assert.equal(buildHostedNightlyReport({ binding: BINDING, receipts: [held('J5.c')], plan: planOf([isolated]), ownStack: own }).selection.verdict, 'PASS');
});

test('14. a leg its job recorded as never entered owes no receipt; only an explicit record of a companion counts', () => {
    const first = 'J1.a::AHT-01:pdf-owner-take', plan = planOf([first]), picked = held('J1.a', { [first]: PASSED });
    assert.deepEqual([judge(plan, [picked], { neverEntered: ['J1.b'] }).verdict, judge(plan, [picked], { neverEntered: ['J1.b'] }).invalid], ['PASS', []]);
    for (const neverEntered of [undefined, [], 'J1.b', ['J1.b', 'J1.b'], ['J1.a'], ['J8.b']])
        assert.equal(judge(plan, [picked], { neverEntered }).verdict, 'INVALID', JSON.stringify(neverEntered));
    // A record never replaces a receipt that did come, whatever was wrong with it, nor a leg that was asked for or is needed.
    for (const broken of [[held('J1.b', {}, { cleanupVerified: false })], [held('J1.b'), held('J1.b')], [held('J1.b', {}, { executed: false })]])
        assert.equal(judge(plan, [picked, ...broken], { neverEntered: ['J1.b'] }).verdict, 'INVALID');
    assert.equal(judge(plan, [], { neverEntered: ['J1.a', 'J1.b'] }).verdict, 'INVALID');
    const second = planOf([selectionCatalog().catalog.legs['J1.b'].tests[0]]);
    assert.equal(judge(second, [held('J1.b', { [second.tests[0]]: PASSED })], { neverEntered: ['J1.a'] }).verdict, 'INVALID');
});
