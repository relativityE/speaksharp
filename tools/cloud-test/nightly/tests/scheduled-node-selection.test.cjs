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
    // Fully authorized, the J1 subset still cannot plan: no J1 leg has an evaluated-row adapter (test 8, Codex P2).
    const full = rec({ ...RUN, request, authorized: ['J1.a', 'J1.b'] });
    assert.deepEqual([full.state, full.reason], ['REFUSED', 'selection-row-evidence-unavailable']);
    // The J1.f/J7.d shared sandbox job is a runner group too, and the journey plan's `needs` closure is named with it.
    const del = rec({ ...RUN, request: { mode: 'custom', ids: ['J7.d'] }, authorized: ['J7.d'] });
    assert.deepEqual([del.reason, del.legs], ['plan-scope-not-authorized', ['J1.e', 'J1.f']]);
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

test('8. a subset is refused before any reservation unless every launched leg has an evaluated-row adapter (Codex P2)', () => {
    // J2-only can launch but its report adapter never carries evaluated rows, so it could never earn a row verdict.
    const j2 = rec({ ...RUN, request: { mode: 'custom', ids: ['J2'] }, authorized: ['J2'] });
    assert.deepEqual([j2.state, j2.reason, j2.plan, j2.legs], ['REFUSED', 'selection-row-evidence-unavailable', null, ['J2']]);
    // A subset that pulls in a leg without row evidence (the shared J1 runner) is refused and names those legs.
    const j1 = rec({ ...RUN, request: { mode: 'custom', ids: ['J1.b'] }, authorized: ['J1.a', 'J1.b'] });
    assert.deepEqual([j1.state, j1.reason, j1.legs], ['REFUSED', 'selection-row-evidence-unavailable', ['J1.a', 'J1.b']]);
    // Negative control: the four ordinary legs with reviewed receipt rows still admit as one subset plan.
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
