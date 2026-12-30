"use strict";
// Which steps a selected nightly's journey waits for before it may stop early, and what its receipt says about a leg it never entered.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { CHECKPOINT_DISPATCHES, J1_STOPS_BEFORE_REPEAT, checkpointSteps, neverEntered } = require('../checkpoint-steps.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { RECEIPT_STEPS } = require('../planned-checks.cjs');
const { selectionCatalog } = require('../receipt-subtests.cjs');

const SERVED = 'b'.repeat(40), SOURCE = 'c'.repeat(40);
const planOf = (request) => {
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE, input: { runId: '9', attempt: 1, ...(request ? { request, authorized: [...REQUIRED] } : {}) } });
    assert.equal(r.state, 'PLANNED', r.reason);
    return r.plan;
};
const custom = (...ids) => planOf({ mode: 'custom', ids });
const SETUP = { 'J1.a': RECEIPT_STEPS['J1.a']['owner-bound'], 'J3.a': RECEIPT_STEPS['J3.a']['owner-bound'], 'J3.b': RECEIPT_STEPS['J3.b']['owner-bound'] };

test('a picked check waits for its own steps and for the account and save it rests on', () => {
    assert.deepEqual(checkpointSteps(custom('J1.a::AHT-01:pdf-owner-take'), 'J1'), [...new Set(['session PDF', ...SETUP['J1.a']])].sort());
    assert.deepEqual(checkpointSteps(custom('J3.b::AHT-03:focus-not-detected-explained'), 'J3.b'), [...new Set(['not-detected explained', ...SETUP['J3.b']])].sort());
    for (const steps of Object.values(SETUP)) assert.ok(steps.includes('saved exactly once') && steps.includes('sign-in'));
});

test('the whole journey runs for a full nightly, a whole leg, a leg another one needs, another dispatch, and a plan that does not verify', () => {
    const picked = custom('J1.a::AHT-01:pdf-owner-take');
    for (const dispatch of CHECKPOINT_DISPATCHES) assert.equal(checkpointSteps(planOf(null), dispatch), null, dispatch);
    assert.equal(checkpointSteps(custom('J1.a'), 'J1'), null);
    assert.equal(checkpointSteps(custom(selectionCatalog().catalog.legs['J1.b'].tests[0]), 'J1'), null, 'J1.a is a true prerequisite of J1.b');
    assert.equal(checkpointSteps(picked, 'J3.a'), null, 'nothing was picked in J3.a');
    for (const dispatch of ['J8', 'J4.a', undefined]) assert.equal(checkpointSteps(picked, dispatch), null, String(dispatch));
    for (const bad of [null, {}, { ...picked, tests: [] }, { ...picked, companions: undefined }]) assert.equal(checkpointSteps(bad, 'J1'), null);
});

test('every journey step that a selection can wait for is one the leg rests on, for each check of the three dispatches', () => {
    for (const [leg, dispatch] of [['J1.a', 'J1'], ['J3.a', 'J3.a'], ['J3.b', 'J3.b']]) for (const check of selectionCatalog().catalog.legs[leg].tests) {
        if (check.endsWith(':same-target-numeric')) continue; // refused by name before any plan exists
        const row = check.split(':').pop();
        assert.deepEqual(checkpointSteps(custom(check), dispatch), [...new Set([...RECEIPT_STEPS[leg][row], ...SETUP[leg]])].sort(), check);
    }
});

test('J1.b was never entered only when the journey itself says so, at a known stop, with no step of its own recorded', () => {
    const rows = (...steps) => steps.map((step) => ({ step, verdict: 'PASS' }));
    const receipt = (meta, ...steps) => ({ meta: { checkpointStoppedBefore: 'row 7 — share feedback', repeatEntered: false, ...meta }, rows: rows(...steps) });
    for (const stop of J1_STOPS_BEFORE_REPEAT) assert.deepEqual(neverEntered('J1', receipt({ checkpointStoppedBefore: stop }, 'sign-in', 'session PDF')), ['J1.b'], stop);
    // Entered, but stopped or ended before its first own step: the missing rows alone never say "not entered".
    for (const repeatEntered of [true, undefined, null, 'false', 0, '']) assert.deepEqual(neverEntered('J1', receipt({ repeatEntered }, 'sign-in', 'session PDF')), [], String(repeatEntered));
    // A stop after the repeat, an unknown one, or none: the witness is contradicted or unsupported.
    for (const checkpointStoppedBefore of ['the repeat result names the measured metric', 'row 7', '', 1, null, undefined])
        assert.deepEqual(neverEntered('J1', receipt({ checkpointStoppedBefore }, 'session PDF')), [], String(checkpointStoppedBefore));
    for (const own of ['next Start', 'saved product marker']) assert.deepEqual(neverEntered('J1', receipt({}, 'session PDF', own)), [], own);
    for (const bad of [null, undefined, {}, { meta: receipt({}).meta }, { meta: null, rows: [] }]) assert.deepEqual(neverEntered('J1', bad), []);
    for (const dispatch of ['J3.a', 'J3.b', 'J8', undefined]) assert.deepEqual(neverEntered(dispatch, receipt({}, 'sign-in')), [], String(dispatch));
});

test('the journey sets its entry witness false at the start and true right after the stop before the repeat, and its earlier stops are the listed ones', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../../../tests/live/rwt-open-mic-first-session.live.spec.ts'), 'utf8');
    const stops = [...text.matchAll(/stopAtCheckpoint\(receipt, '((?:[^'\\]|\\.)*)'\);/g)].map((m) => m[1].replace(/\\'/g, "'"));
    assert.deepEqual(stops.slice(0, J1_STOPS_BEFORE_REPEAT.length), [...J1_STOPS_BEFORE_REPEAT]);
    const writes = [...text.matchAll(/repeatEntered = (\w+);/g)];
    assert.deepEqual(writes.map((m) => m[1]), ['false', 'true']);
    assert.ok(writes[0].index < text.indexOf('stopAtCheckpoint(receipt,'), 'set before the first stop');
    assert.match(text, /stopAtCheckpoint\(receipt, 'Practice again — [^\n]*\n *\/\/[^\n]*\n *receipt\.meta\.repeatEntered = true;\n *await test\.step\('Practice again — /);
});

test('both journeys ask for the stop between their steps, end at it through their one finalization, and never while a take is open', () => {
    const root = path.resolve(__dirname, '../../../..');
    for (const [file, first, midTake] of [
        ['tests/live/rwt-open-mic-first-session.live.spec.ts', 'row 4 — fillers against the saved row and the corpus', ['row 3 — ', 'row 4 — speak', 'row 5 — ', 'next Start', 'interrupted take']],
        ['tests/live/helpers/rwtFocusPointsJourney.ts', 'Practice again — Analytics action', ['row 10', 'row 11', 'next Start']]]) {
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        const calls = [...text.matchAll(/^( *)stopAtCheckpoint\(receipt, '((?:[^'\\]|\\.)*)'\);\n(?: *\/\/[^\n]*\n *receipt\.meta\.repeatEntered = true;\n)?( *)await test\.step\('((?:[^'\\]|\\.)*)'/gm)];
        assert.equal(calls.length, text.split('stopAtCheckpoint(receipt,').length - 1, 'each stop names the very step it stands before');
        assert.ok(calls.length >= 6 && calls.every(c => c[2] === c[4] && c[1] === c[3]), file);
        assert.ok(calls[0][2].startsWith(first), `${file}: nothing stops before the first take is saved`);
        for (const c of calls) assert.ok(!midTake.some(m => c[2].startsWith(m)), c[2]);
        assert.match(text, /\} catch \(error\) \{\n *endAtCheckpoint\(error\);\n *\} finally \{\n *await finish\(\);/);
    }
});
