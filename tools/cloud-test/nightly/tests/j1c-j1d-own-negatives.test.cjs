"use strict";
// G10 (Dec 25): J1.c and J1.d each run on their own run-owned account, with their own takes, receipt and cleanup. Their full
// required-row contract must hold on its own: a leg whose take was interrupted, or whose own account cleanup is unproven, is
// never PASS (HOLD at the scorer, INVALID or not set in the nightly report), and neither leg ever inherits a PASS from J1.a.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DISPATCHES } = require('../regression-sequence.cjs');
const run = require('../regression-run.cjs');
const { requiredRows } = require('./settled-files.cjs');
const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');
const { provenRows } = require('./planned-rows-fixture.cjs');
const { reportFromHostedArtifacts } = require('../hosted-nightly-report-cli.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { receiptRowsForLeg } = require('../receipt-subtests.cjs');

const SHA = 'd4e50f40bae176fa3083d9068cd8e362625a060f';
const OWN = Object.freeze({
    'J1.c': Object.freeze({ suite: 'short-stop-own-account-j1c', job: 'ordinary-j1-c' }),
    'J1.d': Object.freeze({ suite: 'returning-signout-j1d', job: 'ordinary-j1-d' }),
});
const byId = (id) => DISPATCHES.find((d) => d.id === id);
// J1.c's short-Stop row counts only with its own witnessed Stop (regression-run.cjs observedAssertions).
const SHORT_STOP = { step: 'short-stop-no-save', verdict: 'PASS', detail: 'fixture', evidence: { leg: 'J1.c', stopPressedWhileRecording: true } };
const contract = (leg) => leg === 'J1.c'
    ? [...requiredRows(OWN[leg].suite, ['run-owned cleanup', 'short-stop-no-save']), SHORT_STOP]
    : requiredRows(OWN[leg].suite, ['run-owned cleanup']);
function receipt(leg, { rows = contract(leg), testStatus = 'passed', cleanup = 'PASS', omitCleanup = false } = {}) {
    const all = [{ step: 'base_q4 primary', verdict: 'HOLD', detail: 'report-only' }, ...rows];
    if (!omitCleanup) all.push({ step: 'run-owned cleanup', verdict: cleanup, detail: cleanup === 'PASS' ? 'deleted, zero residue' : 'residue unproven' });
    return { suite: OWN[leg].suite, release: SHA, meta: {}, rows: all, nonGating: [{ step: 'base_q4 primary', verdict: 'HOLD' }],
        readback: { journeys: [], missingBindings: [] }, testStatus };
}
function score(leg, r) {
    const files = new Map();
    if (r) files.set(`${OWN[leg].suite}.receipt.json`, JSON.stringify(r));
    return run.scoreDispatch(byId(leg), files, SHA);
}

for (const leg of Object.keys(OWN)) {
    test(`${leg} control: its complete own receipt with its own cleanup proven is PASS`, () => {
        const s = score(leg, receipt(leg));
        assert.equal(s.stop, null);
        assert.equal(s.legs.get(leg).outcome, 'PASS');
        assert.deepEqual([...s.legs.keys()], [leg]);
    });

    test(`negative: ${leg}'s take interrupted (the test ended interrupted, timed out or failed) is HOLD, never PASS`, () => {
        for (const testStatus of ['interrupted', 'timedOut', 'failed']) {
            const s = score(leg, receipt(leg, { testStatus }));
            assert.equal(s.legs.get(leg).outcome, 'HOLD', testStatus);
            assert.match(s.legs.get(leg).reason, new RegExp(`the test ended ${testStatus}`), testStatus);
        }
        // Interrupted before its first required row was written: the contract is incomplete, so the leg is not PASS.
        const cut = score(leg, receipt(leg, { rows: contract(leg).slice(1), testStatus: 'interrupted' }));
        assert.notEqual(cut.legs.get(leg).outcome, 'PASS');
        const missing = score(leg, receipt(leg, { rows: contract(leg).slice(1) }));
        assert.equal(missing.legs.get(leg).outcome, 'HOLD');
        assert.match(missing.legs.get(leg).reason, /required rows were not proven/);
        // A required row left HOLD (its take never completed) is not PASS.
        const held = score(leg, receipt(leg, { rows: contract(leg).map((r, i) => (i === 0 ? { ...r, verdict: 'HOLD' } : r)) }));
        assert.equal(held.legs.get(leg).outcome, 'HOLD');
    });

    test(`negative: ${leg}'s own account cleanup unproven (FAIL, HOLD, no row, no receipt) stops its dispatch and is never PASS`, () => {
        for (const cleanup of ['FAIL', 'HOLD']) {
            const s = score(leg, receipt(leg, { cleanup }));
            assert.match(s.stop, new RegExp(`cleanup not proven \\(${cleanup}\\)`), cleanup);
            assert.equal(s.legs.get(leg).outcome, 'HOLD', cleanup);
        }
        const noRow = score(leg, receipt(leg, { omitCleanup: true }));
        assert.match(noRow.stop, /no "run-owned cleanup" row/);
        assert.notEqual(noRow.legs.get(leg).outcome, 'PASS');
        // Nothing else proves its own account is gone: not J1.a's receipt, not any other.
        const none = score(leg, null);
        assert.match(none.stop, /no receipt, so its cleanup cannot be proven/);
        assert.notEqual(none.legs.get(leg)?.outcome, 'PASS');
        const withJ1a = run.scoreDispatch(byId(leg), new Map([['open-mic-first-session.receipt.json',
            JSON.stringify({ ...receipt(leg), suite: 'open-mic-first-session' })]]), SHA);
        assert.ok(withJ1a.stop, 'J1.a\'s receipt in its artifact proves nothing for it');
        assert.notEqual(withJ1a.legs.get(leg)?.outcome, 'PASS');
    });
}

// ---- The nightly report: J1.c and J1.d are judged on their own dispositions, never on J1.a's ----
const sha = (c) => c.repeat(40);
const SOURCE = sha('c'), SERVED = sha('b');
const binding = { runId: '911', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED };
const fullPlan = () => {
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE, input: { runId: '911', attempt: 1 } });
    assert.equal(r.state, 'PLANNED', r.reason);
    return r.plan;
};
const SANDBOX = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
const pass = (id, extra = {}) => ({ binding, id, scope: SANDBOX.has(id) ? 'stripe-test-mode-sandbox' : 'deployed-product', executed: true,
    outcome: 'PASS', cleanupVerified: true, reason: 'named-browser-check-observed', product: 'PASS', telemetry: 'verified',
    ...(receiptRowsForLeg(id) ? { rows: Object.fromEntries(receiptRowsForLeg(id).map(r => [r, 'PASS'])) } : {}), ...provenRows(id), ...extra });
const report = (receipts, opts = {}) => buildHostedNightlyReport({ binding, receipts, plan: fullPlan(), ...opts }).selection;

test('report control: every leg PASS with its own cleanup verified is a full PASS', () => {
    const sel = report(fullPlan().legs.map(id => pass(id)));
    assert.deepEqual([sel.verdict, sel.invalid, sel.fullPass], ['PASS', [], true]);
});

for (const leg of Object.keys(OWN)) {
    test(`negative (report): ${leg} interrupted, its cleanup unproven, or launched with no receipt is never PASS; J1.a's PASS stays J1.a's`, () => {
        const legs = fullPlan().legs;
        const first = receiptRowsForLeg(leg)[0];
        const cases = {
            interrupted: legs.map(id => id === leg ? pass(id, { outcome: 'HOLD', product: 'HOLD', rows: { ...pass(id).rows, [first]: 'HOLD' } }) : pass(id)),
            'row missing': legs.map(id => { if (id !== leg) return pass(id); const p = pass(id); delete p.rows[first]; return p; }),
            'cleanup unproven': legs.map(id => id === leg ? pass(id, { cleanupVerified: false }) : pass(id)),
            'no receipt': legs.filter(id => id !== leg).map(id => pass(id)),
        };
        for (const [name, receipts] of Object.entries(cases)) {
            const sel = report(receipts, { jobResults: { [OWN[leg].job]: 'success' } });
            assert.notEqual(sel.verdict, 'PASS', name);
            assert.equal(sel.fullPass, false, name);
            assert.notEqual(sel.parents?.[leg]?.status, 'PASS', `${name}: ${leg} is never PASS`);
            assert.equal(sel.parents?.['J1.a']?.status, 'PASS', `${name}: J1.a keeps its own verdict`);
        }
        const why = (name) => Object.fromEntries(report(cases[name], { jobResults: { [OWN[leg].job]: 'success' } }).invalid.map(x => [x.leg, x.reason]));
        assert.equal(why('cleanup unproven')[leg], 'cleanup-unproven');
        assert.equal(why('no receipt')[leg], 'launched-no-execution-receipt');
    });
}

test('negative (CLI): J1\'s passing disposition never credits J1.c or J1.d; a J1 disposition that claims them is refused whole', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'j1c-j1d-own-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const plan = fullPlan();
    const write = async (dir, artifact, file, body) => {
        await fs.mkdir(path.join(dir, artifact), { recursive: true });
        await fs.writeFile(path.join(dir, artifact, file), JSON.stringify(body));
    };
    const coaching = (owned) => ({ binding, admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        executedLegs: owned, legs: Object.fromEntries(owned.map(id => [id, 'PASS'])) });
    const jobResults = { 'coaching-j1': 'success', 'ordinary-j1-c': 'success', 'ordinary-j1-d': 'success' };
    const read = async (owned) => {
        const dir = await fs.mkdtemp(path.join(root, 'run-'));
        await write(dir, 'nightly-plan-911-1', 'nightly-plan.json', plan);
        await write(dir, 'nightly-coaching-J1-911-1', 'nightly-coaching-disposition.json', coaching(owned));
        const v = await reportFromHostedArtifacts({ root: dir, binding, planDigest: plan.digest, jobResults });
        return { why: Object.fromEntries(v.selection.invalid.map(x => [x.leg, x.reason])),
            j1: Object.fromEntries(v.journeys.find(j => j.journey === 'J1').subtests.map(l => [l.id, [l.executed, l.outcome]])) };
    };
    // J1.a and J1.b PASS on J1's own disposition; J1.c and J1.d launched and left nothing of their own.
    const own = await read(['J1.a', 'J1.b']);
    assert.deepEqual([own.j1['J1.a'], own.j1['J1.b']], [[true, 'PASS'], [true, 'PASS']]);
    for (const leg of ['J1.c', 'J1.d']) {
        assert.equal(own.why[leg], 'launched-no-execution-receipt', leg);
        assert.notEqual(own.j1[leg][1], 'PASS', leg);
    }
    // J1's disposition naming J1.c and J1.d PASS is not their evidence: it is refused, and nothing in J1 reads PASS.
    const claimed = await read(['J1.a', 'J1.b', 'J1.c', 'J1.d']);
    for (const leg of ['J1.a', 'J1.b', 'J1.c', 'J1.d']) assert.notEqual(claimed.j1[leg][1], 'PASS', leg);
    for (const leg of ['J1.c', 'J1.d']) assert.ok(claimed.why[leg], `${leg} is named`);
});
