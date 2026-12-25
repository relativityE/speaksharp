"use strict";
// PO 12-25 09:29Z: "ALL NIGHTLY TESTS MUST RUN" — no intentional NOT RUN, no skipped required leg, no fake PASS. If a leg
// truly cannot start, the whole run reads INVALID with the leg and the reason. review (binding): fail closed and mark the run
// INVALID, never PASS, when a prior leg cannot prove cleanup; negative controls for both an ordinary failure (the independent
// leg executes) and an unsafe cleanup (refused, and the report says INVALID).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildHostedNightlyReport, renderHostedNightlySummary } = require('../hosted-nightly-report.cjs');
const { provenRows } = require('./planned-rows-fixture.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { receiptRowsForLeg } = require('../receipt-subtests.cjs');
const { refusedBy, LEG_JOBS } = require('../nightly-job-gates.cjs');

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
const jobOf = leg => LEG_JOBS.find(j => j.legs.includes(leg)).job;
const report = (receipts, { jobResults, execution } = {}) =>
    buildHostedNightlyReport({ binding, receipts, plan: fullPlan(), jobResults, execution });

test('control: every leg executed with verified cleanup and every check passed → PASS, nothing invalid', () => {
    const plan = fullPlan();
    const sel = report(plan.legs.map(id => pass(id))).selection;
    assert.deepEqual([sel.verdict, sel.invalid], ['PASS', []]);
});

test('a leg whose job GitHub skipped makes the run INVALID, naming the job whose shared-resource proof refused it', () => {
    const plan = fullPlan();
    const receipts = plan.legs.filter(id => !['J2', 'J9.a', 'J6'].includes(id)).map(id => pass(id));
    const nextSafe = Object.fromEntries(LEG_JOBS.map(j => [j.job, 'true']));
    nextSafe['sandbox-deletion'] = 'false';
    delete nextSafe['sandbox-j2']; delete nextSafe['sandbox-j9-a']; delete nextSafe['ordinary-j6'];
    const jobResults = Object.fromEntries(LEG_JOBS.map(j => [j.job, 'success']));
    for (const j of ['sandbox-j2', 'sandbox-j9-a', 'ordinary-j6']) jobResults[j] = 'skipped';
    const outputs = { 'sandbox-deletion': { next_safe: 'false', stripe_clean: 'false' } };
    const r = report(receipts, { jobResults, execution: { nextSafe, outputs } });
    const sel = r.selection;
    assert.equal(sel.verdict, 'INVALID');
    // J6 waits on no leg's proof any more, so a skipped J6 is named as skipped, never pinned on a neighbour.
    assert.deepEqual(sel.invalid, [
        { leg: 'J2', reason: 'refused-shared-stripe-not-proven-clean', blockedBy: ['sandbox-deletion'] },
        { leg: 'J6', reason: 'job-skipped' },
        { leg: 'J9.a', reason: 'refused-shared-stripe-not-proven-clean', blockedBy: ['sandbox-deletion', 'sandbox-j2'] },
    ]);
    // Only J1.f/J7.d's own Stripe proof refuses J2: its teardown (next_safe) alone does not.
    const stackOnly = report(receipts, { jobResults, execution: { nextSafe, outputs: { 'sandbox-deletion': { next_safe: 'false', stripe_clean: 'true' } } } });
    assert.deepEqual(stackOnly.selection.invalid.find(x => x.leg === 'J2'), { leg: 'J2', reason: 'job-skipped' });
    const text = renderHostedNightlySummary(r);
    assert.match(text, /\*\*Nightly verdict: INVALID\*\*/);
    assert.match(text, /J2: not executed — refused-shared-stripe-not-proven-clean \(sandbox-deletion\)/);
    assert.doesNotMatch(text, /\| J2 \| NOT RUN \|/, 'never a quiet NOT RUN for a journey');
    assert.match(text, /\| J2 \| INVALID \|/);
});

test('a leg that launched but left no execution receipt, or whose cleanup is unproven, makes the run INVALID; a FAIL stays listed', () => {
    const plan = fullPlan();
    const receipts = plan.legs.filter(id => id !== 'J4.b').map(id => id === 'J5.a' ? pass(id, { cleanupVerified: false })
        : id === 'J3.a' ? pass(id, { outcome: 'FAIL', product: 'FAIL' }) : pass(id));
    const sel = report(receipts, { jobResults: { [jobOf('J4.b')]: 'failure' } }).selection;
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.failed, ['J3.a']);
    assert.deepEqual(sel.invalid, [{ leg: 'J4.b', reason: 'launched-no-execution-receipt' }, { leg: 'J5.a', reason: 'cleanup-unproven' }]);
    // Without a known job result it is still a leg that did not execute.
    const unknown = report(plan.legs.filter(id => id !== 'J4.b').map(id => pass(id))).selection;
    assert.deepEqual([unknown.verdict, unknown.invalid], ['INVALID', [{ leg: 'J4.b', reason: 'no-execution-receipt' }]]);
});

test('named not-executed reasons and checks that did not run are carried from a closed set only', () => {
    const plan = fullPlan();
    const receipts = plan.legs.filter(id => !['J1.d', 'J1.e'].includes(id)).map(id => pass(id));
    const sel = report(receipts, { jobResults: { 'coaching-j1': 'success', 'trial-j1-e': 'failure' }, execution: {
        notExecuted: { 'J1.d': 'not-reached-setup-dependency', 'J1.e': 'made-up-free-text' },
        checksNotRun: [{ leg: 'J5.c', reason: 'isolated-checks-not-run' }, { leg: 'J5.c', reason: 'free text' }, { leg: 'J9.b', reason: 'isolated-checks-not-run' }],
    } }).selection;
    assert.deepEqual(sel.invalid, [
        { leg: 'J1.d', reason: 'not-reached-setup-dependency' },
        { leg: 'J1.e', reason: 'launched-no-execution-receipt' },
        { leg: 'J5.c', reason: 'isolated-checks-not-run' },
    ]);
    assert.equal(sel.verdict, 'INVALID');
});

test('refusedBy uses the same terms as the generated gate: unselected predecessors never refuse, a blank output always does', () => {
    const all = fullPlan().legs;
    assert.deepEqual(refusedBy('sandbox-j2', { planLegs: all, outputs: { 'sandbox-deletion': { next_safe: 'false', stripe_clean: 'true' } } }), []);
    assert.deepEqual(refusedBy('sandbox-j2', { planLegs: all, outputs: { 'sandbox-deletion': { next_safe: 'true', stripe_clean: '' } } }), ['sandbox-deletion']);
    // next_safe alone never answers a Stripe-clean term: with no stripe_clean known, J2 counts as refused by J1.f/J7.d.
    assert.deepEqual(refusedBy('sandbox-j2', { planLegs: all, nextSafe: { 'sandbox-deletion': 'true' } }), ['sandbox-deletion']);
    assert.deepEqual(refusedBy('sandbox-j2', { planLegs: ['J2'], nextSafe: {} }), []);
    assert.deepEqual(refusedBy('coaching-j1', { planLegs: all, nextSafe: {} }), []);
    // No production leg is refused by another leg's proof (PO 12-25): blank outputs everywhere still name nobody.
    for (const job of LEG_JOBS.map(j => j.job).filter(j => !j.startsWith('sandbox-')))
        assert.deepEqual(refusedBy(job, { planLegs: all, nextSafe: {} }), [], job);
    // The same terms through the outputs shape GitHub gives (toJSON(needs)).
    assert.deepEqual(refusedBy('sandbox-j9-a', { planLegs: all, outputs: { 'sandbox-deletion': { stripe_clean: 'true' }, 'sandbox-j2': { stripe_clean: 'false' } } }), ['sandbox-j2']);
    assert.equal(refusedBy('nightly-journey-report', { planLegs: all }), null);
});

// ---- The report CLI: the named reasons come from the same-run artifacts and GitHub's own job outputs ----
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { reportFromHostedArtifacts } = require('../hosted-nightly-report-cli.cjs');
async function artifacts(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nightly-all-legs-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const write = async (artifact, file, body) => {
        await fs.mkdir(path.join(root, artifact), { recursive: true });
        await fs.writeFile(path.join(root, artifact, file), JSON.stringify(body));
    };
    const plan = fullPlan();
    await write('nightly-plan-911-1', 'nightly-plan.json', plan);
    return { root, write, plan };
}
const coaching = (owned, edit) => ({ binding, admitted: true, executed: true, qualification: 'nightly-only', stop: false,
    executedLegs: owned, legs: Object.fromEntries(owned.map(id => [id, 'PASS'])), ...edit });

// G10 (Dec 25): J1.c and J1.d run on their own run-owned accounts in their own jobs. A J1.a stop leaves J1.b (a true prerequisite:
// J1.a's take's coaching and repeat) NOT executed and named, while J1.c and J1.d still execute and record their own verdicts.
const ordinaryOwn = (id, legOutcome, product = legOutcome) => ({ admitted: true, executed: true, qualification: 'nightly-only',
    identity: { ...binding, dispatchId: id }, cleanup: 'verified', reason: 'independent-telemetry-readback-not-proven',
    legs: { [id]: legOutcome }, product: { [id]: product }, telemetry: 'not-declared' });
test('CLI: J1.a stopped first → J1.b is named (no own row); J1.c and J1.d keep their own verdicts; a refusal before launch is named', async t => {
    const f = await artifacts(t);
    await f.write('nightly-coaching-J1-911-1', 'nightly-coaching-disposition.json', coaching(['J1.a'],
        { legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD' } }));
    await f.write('nightly-disposition-J1.c-911-1', 'nightly-disposition.json', ordinaryOwn('J1.c', 'FAIL'));
    await f.write('nightly-disposition-J1.d-911-1', 'nightly-disposition.json', ordinaryOwn('J1.d', 'HOLD'));
    await f.write('nightly-coaching-J3.a-911-1', 'nightly-coaching-disposition.json', { binding, admitted: false, executed: false,
        stop: true, qualification: 'nightly-only', reason: 'coaching-run-grant-unverified', refusedBeforeLaunch: true });
    // The same refusal from another run names nothing (it is not this run's evidence).
    await f.write('nightly-coaching-J3.b-911-1', 'nightly-coaching-disposition.json', { binding: { ...binding, runId: '1' }, admitted: false,
        executed: false, stop: true, reason: 'x', refusedBeforeLaunch: true });
    const nextSafe = { 'coaching-j1': 'true', 'trial-j1-e': 'true', 'coaching-j3-a': 'true', 'ordinary-j1-c': 'true', 'ordinary-j1-d': 'true' };
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: f.plan.digest,
        jobResults: { 'coaching-j1': 'failure', 'ordinary-j1-c': 'success', 'ordinary-j1-d': 'success', 'coaching-j3-a': 'failure',
            'coaching-j3-b': 'failure', 'coaching-j8': 'success' }, jobNextSafe: nextSafe });
    const why = Object.fromEntries(v.selection.invalid.map(x => [x.leg, x.reason]));
    assert.equal(v.selection.verdict, 'INVALID');
    assert.equal(why['J1.b'], 'no-own-evaluated-row');
    assert.equal(why['J1.c'], undefined, 'J1.c executed on its own account');
    assert.equal(why['J1.d'], undefined, 'J1.d executed on its own account');
    assert.equal(why['J3.a'], 'coaching-refused-before-launch');
    assert.equal(why['J3.b'], 'launched-no-execution-receipt');
    const j1 = Object.fromEntries(v.journeys.find(j => j.journey === 'J1').subtests.map(l => [l.id, [l.executed, l.outcome]]));
    assert.deepEqual(j1['J1.c'], [true, 'FAIL']);
    assert.deepEqual(j1['J1.d'], [true, 'HOLD']);
    assert.deepEqual(v.selection.failed.filter(id => id.startsWith('J1.')), ['J1.a', 'J1.c']);
    assert.match(renderHostedNightlySummary(v), /- J1\.b: not executed — no-own-evaluated-row/);
});

test('CLI: J5.c\'s isolated checks not run (their own stack left no receipt) make the run INVALID for J5.c, and J1.e unwitnessed is named', async t => {
    const f = await artifacts(t);
    await f.write('nightly-trial-J1e-911-1', 'nightly-trial-browser-disposition.json', { binding, admitted: true, executed: true,
        cleanupVerified: true, rows: { crossing: 'NOT RUN', openSession: 'NOT RUN', freshSignIn: 'PASS', cleanup: 'PASS' } });
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: f.plan.digest });
    const why = Object.fromEntries(v.selection.invalid.map(x => [x.leg, x.reason]));
    assert.equal(why['J1.e'], 'trial-crossing-not-reached');
    assert.equal(why['J5.c'], 'no-execution-receipt', 'no live J5.c either: the leg itself is named first');
    assert.deepEqual(v.supplemental.closedTabRetention.map(c => c.outcome), ['NOT RUN', 'NOT RUN']);
});

test('CLI: a live J5.c with its two isolated checks not run is INVALID for exactly that reason', async t => {
    const f = await artifacts(t);
    await f.write('nightly-disposition-J5.c-911-1', 'nightly-disposition.json', { admitted: true, executed: true, qualification: 'nightly-only',
        identity: { ...binding, dispatchId: 'J5.c' }, cleanup: 'verified', reason: 'independent-telemetry-readback-not-proven',
        legs: { 'J5.c': 'HOLD' }, product: { 'J5.c': 'PASS' }, telemetry: 'not-declared' });
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: f.plan.digest });
    assert.ok(v.journeys.find(j => j.journey === 'J5').subtests.find(l => l.id === 'J5.c').executed, 'the live J5.c ran');
    const j5c = v.selection.invalid.find(x => x.leg === 'J5.c');
    assert.deepEqual(j5c, { leg: 'J5.c', reason: 'isolated-checks-not-run' });
});

// G18: J1.e that RAN (its crossing was reached) is never labelled NOT RUN. A product row that is neither PASS nor FAIL, or an
// unproven cleanup, holds it: HOLD, with its reason, and the run reads INVALID only for the unproven cleanup.
test('G18: J1.e after it ran reads HOLD, never NOT RUN, in the journeys, the legs and the selection', async t => {
    const f = await artifacts(t);
    const rows = { crossing: 'PASS', savedTranscriptMetrics: 'PASS', coachingRefusal: 'HOLD', subscribeBeforeWall: 'PASS', openSession: 'PASS',
        startRefusal: 'PASS', saveRefusal: 'PASS', freshSignIn: 'PASS', accountActions: 'PASS', cleanup: 'PASS' };
    await f.write('nightly-trial-J1e-911-1', 'nightly-trial-browser-disposition.json', { binding, admitted: true, executed: true,
        cleanupVerified: true, rows });
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: f.plan.digest });
    const j1e = v.journeys.find(j => j.journey === 'J1').subtests.find(l => l.id === 'J1.e');
    assert.deepEqual([j1e.executed, j1e.outcome], [true, 'HOLD']);
    assert.ok(!v.selection.invalid.some(x => x.leg === 'J1.e'), 'it executed with proven cleanup');
    assert.equal(v.selection.parents['J1.e'].status, 'NOT_SET');
    // Cleanup unproven after it ran: HOLD (never NOT RUN), and INVALID for cleanup-unproven.
    await f.write('nightly-trial-J1e-911-1', 'nightly-trial-browser-disposition.json', { binding, admitted: true, executed: true,
        cleanupVerified: false, rows: { ...rows, coachingRefusal: 'PASS', cleanup: 'FAIL' } });
    const u = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: f.plan.digest });
    const k = u.journeys.find(j => j.journey === 'J1').subtests.find(l => l.id === 'J1.e');
    assert.deepEqual([k.executed, k.outcome], [true, 'HOLD']);
    assert.deepEqual(u.selection.invalid.find(x => x.leg === 'J1.e'), { leg: 'J1.e', reason: 'cleanup-unproven' });
    assert.doesNotMatch(JSON.stringify(u.journeys.find(j => j.journey === 'J1').subtests.find(l => l.id === 'J1.e')), /NOT RUN/);
});

// Review, #2312: a leg's own unproven cleanup lets unrelated legs run, but a CONFIRMED shared failure (the served release
// drifted, a privacy proof failed, a credential refused) is never read as contained just because the accounts differ. Each
// later leg re-checks the shared fact itself before it acts, and the leg that saw it can never count toward a clean run.
test('a confirmed shared release, privacy or credential failure is never contained: the run is INVALID, never PASS', async t => {
    const f = await artifacts(t);
    // J1 saw the served release drift after its takes; J3.a's receipt could not be proven content-free (privacy).
    await f.write('nightly-coaching-J1-911-1', 'nightly-coaching-disposition.json',
        coaching(['J1.a', 'J1.b'], { stop: true, reason: 'coaching-release-drift' }));
    // G10: J1.c and J1.d are their own dispatches on their own accounts; each saw the same drift on its own read after launch.
    for (const leg of ['J1.c', 'J1.d'])
        await f.write(`nightly-disposition-${leg}-911-1`, 'nightly-disposition.json', { admitted: true, executed: true,
            qualification: 'nightly-only', reason: 'hosted-release-drift' });
    await f.write('nightly-coaching-J3.a-911-1', 'nightly-coaching-disposition.json',
        coaching(['J3.a'], { stop: true, reason: 'coaching-content-free-receipt-unproven' }));
    // J4.a's own entry saw the drift on its own read after launch.
    await f.write('nightly-disposition-J4.a-911-1', 'nightly-disposition.json', { admitted: true, executed: true, qualification: 'nightly-only',
        reason: 'hosted-release-drift' });
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: f.plan.digest,
        // J4.b's job refused its own credentials before the credentialed step: it launched and left no receipt.
        jobResults: { 'coaching-j1': 'success', 'coaching-j3-a': 'success', 'ordinary-j1-c': 'success', 'ordinary-j1-d': 'success',
            'ordinary-j4-a': 'success', 'ordinary-j4-b': 'failure' } });
    const why = Object.fromEntries(v.selection.invalid.map(x => [x.leg, x.reason]));
    assert.equal(v.selection.verdict, 'INVALID');
    for (const leg of ['J1.a', 'J1.b', 'J3.a']) assert.equal(why[leg], 'cleanup-unproven', `${leg} never counts as clean`);
    for (const leg of ['J1.c', 'J1.d', 'J4.a']) assert.ok(why[leg], `the ordinary leg ${leg} that saw the drift is named`);
    // J1.c and J1.d are read from their own jobs and dispositions, exactly as J4.a: never folded into J1's coaching receipt.
    for (const leg of ['J1.c', 'J1.d']) assert.equal(why[leg], why['J4.a'], `${leg} is read as its own launched dispatch`);
    assert.equal(why['J4.b'], 'launched-no-execution-receipt');
    for (const leg of ['J1.a', 'J1.b', 'J1.c', 'J1.d', 'J3.a', 'J4.a', 'J4.b'])
        assert.notEqual(v.selection.parents?.[leg]?.status, 'PASS', `${leg} is never PASS`);
});
// Each later leg's own refusal of a drifted or unverified release before it reserves anything is hosted-ordinary-entry.test.cjs
// ('hosted-served-release-unverified'); the generated gates read no production leg's proof (refusedBy test above).

// Review, #2312: fullPass is the one field that counts toward the PO's 23/23. It is true only beside a PASS verdict with no
// invalid leg and no check that did not run; it can never read true beside INVALID, FAIL or NOT_SET.
test('negative: fullPass is never true beside INVALID, FAIL or NOT_SET; only a clean PASS with nothing invalid sets it', () => {
    const plan = fullPlan();
    const all = plan.legs.map(id => pass(id));
    const control = report(all).selection;
    assert.deepEqual([control.verdict, control.invalid, control.fullPass], ['PASS', [], true]);
    // Every leg's receipt PASS, but J5.c's two isolated checks did not run: INVALID, and so never a full pass.
    const checks = buildHostedNightlyReport({ binding, receipts: all, plan,
        execution: { checksNotRun: [{ leg: 'J5.c', reason: 'isolated-checks-not-run' }] } }).selection;
    assert.deepEqual([checks.verdict, checks.fullPass], ['INVALID', false]);
    assert.deepEqual(checks.invalid, [{ leg: 'J5.c', reason: 'isolated-checks-not-run' }]);
    const cases = {
        'cleanup unproven': report(plan.legs.map(id => id === 'J5.a' ? pass(id, { cleanupVerified: false }) : pass(id))).selection,
        'a leg with no receipt': report(plan.legs.filter(id => id !== 'J4.b').map(id => pass(id))).selection,
        'an observed FAIL': report(plan.legs.map(id => id === 'J3.a' ? pass(id, { outcome: 'FAIL', product: 'FAIL' }) : pass(id))).selection,
        'a skipped shared-resource leg': report(plan.legs.filter(id => id !== 'J2').map(id => pass(id)), {
            jobResults: { 'sandbox-j2': 'skipped' }, execution: { outputs: { 'sandbox-deletion': { stripe_clean: 'false' } } } }).selection,
    };
    for (const [why, sel] of Object.entries(cases)) {
        assert.notEqual(sel.verdict, 'PASS', why);
        assert.equal(sel.fullPass, false, why);
    }
});
