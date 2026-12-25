'use strict';
// The nightly's time limit (under 60 minutes from run creation through the verified report AND the cleanup record), and the
// verdict line's own counts: the served app and the Stripe sandbox apart, rows with no result, and what no leg covers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { runDuration, renderRunDuration, LIMIT_MINUTES, GATE_JOB, CLOSING_JOBS } = require('../nightly-duration-gate.cjs');
const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');
const { provenRows } = require('./planned-rows-fixture.cjs');

const CREATED = '2026-12-25T03:00:00Z';
const at = (m) => new Date(Date.UTC(2026, 11, 25, 3, 0) + m * 60000).toISOString().replace('.000Z', 'Z');
const job = (name, from, to, conclusion = 'success') => ({ name, conclusion, started_at: at(from), completed_at: to === null ? null : at(to) });
const run = (reportEnd, writerEnd, extra = []) => [
    job('reviewed-browser-issuer', 0, 1), job('coaching-j1 / coaching', 1, 14), job('ordinary-j6 / ordinary', 44, 50),
    job('nightly-journey-report', 50, reportEnd), job('nightly-cleanup-writer', 50, writerEnd), ...extra,
];

test('under the limit: the last job, the report and cleanup record included, ends before 60:00; the time shows to the second', () => {
    const d = runDuration({ createdAt: CREATED, jobs: run(52, 53) });
    assert.deepEqual([d.verdict, d.reason, d.seconds, d.elapsed, d.limitMinutes], ['WITHIN', 'under-the-limit', 3180, '53:00', 60]);
    assert.equal(LIMIT_MINUTES, 60);
    assert.deepEqual([...CLOSING_JOBS], ['nightly-journey-report', 'nightly-cleanup-writer']);
    assert.match(renderRunDuration(d), /^### Nightly duration: 53:00 \(3180 s\), limit under 60:00, from run creation through the report and the cleanup record\n\nResult: under the limit\.$/);
});

test('the limit is strict: 59:59 is under it, exactly 60:00 is over it, and the two never display alike', () => {
    const ending = (iso) => run(52, 53).map(j => j.name === 'nightly-cleanup-writer' ? { ...j, completed_at: iso } : j);
    const before = runDuration({ createdAt: CREATED, jobs: ending('2026-12-25T03:59:59Z') });
    const at60 = runDuration({ createdAt: CREATED, jobs: ending('2026-12-25T04:00:00Z') });
    assert.deepEqual([before.verdict, before.elapsed, before.seconds], ['WITHIN', '59:59', 3599]);
    assert.deepEqual([at60.verdict, at60.reason, at60.elapsed, at60.seconds], ['OVER', 'at-or-over-the-limit', '60:00', 3600]);
    assert.notEqual(renderRunDuration(before).split('\n')[0], renderRunDuration(at60).split('\n')[0]);
    // A fraction of a second past 59:59 is still 59:59, never rounded up to look over or down to look under.
    assert.deepEqual([runDuration({ createdAt: CREATED, jobs: ending('2026-12-25T03:59:59.900Z') }).verdict], ['WITHIN']);
});

test('over: a run that finishes at or past 60:00 is never a pass, whichever job ends it and however its checks went', () => {
    for (const [why, jobs] of [
        ['the cleanup record ends late', run(52, 61)],
        ['the report ends late', run(64, 53)],
        ['a leg ends late though both closing jobs were quick', run(52, 53, [job('coaching-j8 / coaching', 30, 70)])],
        ['late and the report failed', run(66, 53).map(j => j.name === 'nightly-journey-report' ? { ...j, conclusion: 'failure' } : j)],
        ['late and the writer never finished', run(70, null)],
    ]) {
        const d = runDuration({ createdAt: CREATED, jobs });
        assert.equal(d.verdict, 'OVER', why);
        assert.match(renderRunDuration(d), /Result: OVER: 60:00 or more is not under the limit, so the nightly is not a pass\./, why);
    }
    // The gate's own job is not part of the run it judges.
    assert.equal(runDuration({ createdAt: CREATED, jobs: run(52, 53, [job(GATE_JOB, 54, 75)]) }).verdict, 'WITHIN');
});

test('not proven: an unreadable or impossible time, or a missing, duplicated, unfinished or failed closing job', () => {
    const cases = [
        ['no creation time', { createdAt: null, jobs: run(52, 53) }, 'run-times-unreadable'],
        ['a malformed creation time', { createdAt: '25/12/2026 03:00', jobs: run(52, 53) }, 'run-times-unreadable'],
        ['no job list', { createdAt: CREATED, jobs: null }, 'run-times-unreadable'],
        ['a closing job that ends before the run was created', { createdAt: CREATED,
            jobs: run(52, 53).map(j => j.name === 'nightly-journey-report' ? { ...j, started_at: at(0), completed_at: at(-2) } : j) }, 'a-job-ends-before-run-creation'],
        ['a leg job that starts and ends before the run was created', { createdAt: CREATED, jobs: run(52, 53, [job('ordinary-j4-a / ordinary', -9, -1)]) }, 'a-job-starts-before-run-creation'],
        ['a job that starts after it ends', { createdAt: CREATED, jobs: run(52, 53, [job('ordinary-j4-a / ordinary', 30, 20)]) }, 'a-job-starts-after-it-ends'],
        ['no cleanup record job', { createdAt: CREATED, jobs: run(52, 53).filter(j => j.name !== 'nightly-cleanup-writer') }, 'nightly-cleanup-writer-missing'],
        ['no report job', { createdAt: CREATED, jobs: run(52, 53).filter(j => j.name !== 'nightly-journey-report') }, 'nightly-journey-report-missing'],
        ['two report jobs', { createdAt: CREATED, jobs: run(52, 53, [job('nightly-journey-report', 50, 51)]) }, 'nightly-journey-report-duplicated'],
        ['the report has not finished', { createdAt: CREATED, jobs: run(null, 53) }, 'nightly-journey-report-unfinished'],
        ['the report failed (verdict not PASS)', { createdAt: CREATED, jobs: run(52, 53).map(j => j.name === 'nightly-journey-report' ? { ...j, conclusion: 'failure' } : j) }, 'nightly-journey-report-not-successful'],
        ['the cleanup record failed', { createdAt: CREATED, jobs: run(52, 53).map(j => j.name === 'nightly-cleanup-writer' ? { ...j, conclusion: 'failure' } : j) }, 'nightly-cleanup-writer-not-successful'],
        ['a leg job still running', { createdAt: CREATED, jobs: run(52, 53, [job('coaching-j8 / coaching', 30, null, null)]) }, 'a-job-unfinished'],
    ];
    for (const [why, input, reason] of cases) {
        const d = runDuration(input);
        assert.deepEqual([d.verdict, d.reason], ['NOT_PROVEN', reason], why);
        assert.match(renderRunDuration(d), /: the nightly is not a pass\.$/, why);
    }
    // An impossible time is refused even when the run would otherwise look over or under the limit.
    assert.equal(runDuration({ createdAt: CREATED, jobs: run(52, 70, [job('ordinary-j4-a / ordinary', 30, 20)]) }).verdict, 'NOT_PROVEN');
    // A job GitHub skipped has nothing to finish.
    assert.equal(runDuration({ createdAt: CREATED, jobs: run(52, 53, [job('ordinary-j7-c / ordinary', 0, null, 'skipped')]) }).verdict, 'WITHIN');
});

test('a job that ran needs a readable start no earlier than the run; a skipped job is left out, as GitHub stamps it', () => {
    for (const [why, extra, reason] of [
        ['no start time', { name: 'ordinary-j4-a / ordinary', conclusion: 'success', started_at: null, completed_at: at(20) }, 'a-job-start-unreadable'],
        ['an unreadable start time', { name: 'ordinary-j4-a / ordinary', conclusion: 'success', started_at: '03:10', completed_at: at(20) }, 'a-job-start-unreadable'],
        ['a start before the run was created', job('ordinary-j4-a / ordinary', -1, 20), 'a-job-starts-before-run-creation'],
        ['a queued job with no start yet', { name: 'ordinary-j4-a / ordinary', conclusion: null, started_at: null, completed_at: null }, 'a-job-start-unreadable'],
    ]) assert.deepEqual([runDuration({ createdAt: CREATED, jobs: run(52, 53, [extra]) }).verdict, runDuration({ createdAt: CREATED, jobs: run(52, 53, [extra]) }).reason],
        ['NOT_PROVEN', reason], why);
    // GitHub's own job list for a nightly-node run whose jobs were all skipped (run 51556747513, attempt 1, created 09:34:40Z):
    // a skipped job can start after it ends, or end at the very second the run was created. Neither refuses a healthy run.
    const skipped = (name, started, completed) => ({ name, status: 'completed', conclusion: 'skipped', started_at: started, completed_at: completed });
    const created = '2026-12-24T09:34:40Z';
    const healthy = [
        skipped('preflight', '2026-12-24T09:34:41Z', '2026-12-24T09:34:41Z'),
        skipped('weekly-billing-single-account', '2026-12-24T09:34:47Z', '2026-12-24T09:34:40Z'),
        skipped('ordinary-j5-b', '2026-12-24T09:34:42Z', '2026-12-24T09:34:41Z'),
        { name: 'reviewed-browser-issuer', conclusion: 'success', started_at: '2026-12-24T09:34:45Z', completed_at: '2026-12-24T09:36:00Z' },
        { name: 'nightly-journey-report', conclusion: 'success', started_at: '2026-12-24T10:20:00Z', completed_at: '2026-12-24T10:22:00Z' },
        { name: 'nightly-cleanup-writer', conclusion: 'success', started_at: '2026-12-24T10:20:00Z', completed_at: '2026-12-24T10:23:10Z' },
        { name: GATE_JOB, status: 'in_progress', conclusion: null, started_at: '2026-12-24T10:23:20Z', completed_at: null },
    ];
    const d = runDuration({ createdAt: created, jobs: healthy });
    assert.deepEqual([d.verdict, d.elapsed], ['WITHIN', '48:30']);
    // A skipped closing job is not a closing job that ran.
    assert.deepEqual(runDuration({ createdAt: created, jobs: healthy.map(j => j.name === 'nightly-cleanup-writer' ? skipped(j.name, j.started_at, j.completed_at) : j) }).reason,
        'nightly-cleanup-writer-missing');
});

test('the CLI is not a pass without GitHub\'s run record, and the workflow judges the limit after the report and the writer', () => {
    const cli = require.resolve('../nightly-duration-gate-cli.cjs');
    let code = 0, out = '';
    try { out = execFileSync(process.execPath, [cli], { encoding: 'utf8', env: { PATH: process.env.PATH } }); }
    catch (e) { code = e.status; out = e.stdout; }
    assert.equal(code, 1);
    assert.match(out, /Result: not proven \(run-times-unreadable\): the nightly is not a pass\./);
    const yml = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows', 'nightly-node.yml'), 'utf8');
    const start = yml.indexOf(`\n  ${GATE_JOB}:\n`);
    assert.ok(start > 0);
    const body = yml.slice(start);
    assert.match(body, /^    needs: \[reviewed-browser-issuer, nightly-journey-report, nightly-cleanup-writer\]$/m);
    assert.match(body, /^    if: \$\{\{ always\(\) && needs\.reviewed-browser-issuer\.outputs\.run_mode == 'full-once' && needs\.reviewed-browser-issuer\.result == 'success' && needs\.reviewed-browser-issuer\.outputs\.admitted == 'true' \}\}$/m);
    assert.match(body, /^    permissions:\n      contents: read\n      actions: read\n    steps:/m);
    assert.doesNotMatch(body, /secrets\.|contents: write|^    environment:|continue-on-error/m);
    assert.match(body, /^        run: node tools\/cloud-test\/nightly\/nightly-duration-gate-cli\.cjs >> "\$GITHUB_STEP_SUMMARY"$/m);
    // The report's verdict step prints the required-row result in the vocabulary the report writes.
    assert.match(yml, /select\(\. == "required-rows-proven" or \. == "required-rows-not-proven"\)/);
    // It is the last job, and nothing waits on it.
    assert.equal(body.slice(1).search(/\n  [a-z0-9-]+:\n/), -1);
    assert.doesNotMatch(yml, /needs:[^\n]*nightly-duration-gate|^      - nightly-duration-gate$/m);
});

test('the verdict line gives planned counts; what happened, required rows, rows checked inside a leg and design rows are each apart', () => {
    const { renderHostedNightlySummary } = require('../hosted-nightly-report.cjs');
    const { selectionRecord } = require('../nightly-plan.cjs');
    const { receiptRowsForLeg, hasEvaluatedRowAdapter } = require('../receipt-subtests.cjs');
    const pins = { runId: '903', attempt: 1, orchestrationSha: 'c'.repeat(40), servedSha: 'b'.repeat(40) };
    const rec = selectionRecord({ binding: { state: 'MATCH', servedSha: pins.servedSha }, checkoutSha: pins.orchestrationSha, input: { runId: '903', attempt: 1 } });
    assert.equal(rec.state, 'PLANNED', rec.reason);
    const full = rec.plan;
    const sandbox = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
    const rowsFor = (id, edit = (r) => r) => receiptRowsForLeg(id) && hasEvaluatedRowAdapter(id)
        ? { rows: edit(Object.fromEntries(receiptRowsForLeg(id).map(r => [r, 'PASS']))) } : {};
    const row = (id, edit = {}) => ({ binding: pins, id, executed: true, cleanupVerified: true, outcome: 'PASS', reason: 'scored-settled-receipts',
        product: 'PASS', telemetry: 'verified', scope: sandbox.has(id) ? 'stripe-test-mode-sandbox' : 'deployed-product', ...rowsFor(id), ...provenRows(id), ...edit });
    const build = (receipts, jobResults) => buildHostedNightlyReport({ binding: pins, receipts, plan: full, jobResults });
    const jobOf = (leg) => full.runs.find(r => r.legs.includes(leg)).job;
    const adapterLegs = full.legs.filter(hasEvaluatedRowAdapter);
    const requiredCount = adapterLegs.reduce((n, id) => n + receiptRowsForLeg(id).length, 0);
    // A healthy 23/23: PASS, every required row proven, and the rows checked inside their legs never read as checks that did not run.
    const green = build(full.legs.map(id => row(id)));
    const g = green.selection;
    assert.equal(g.verdict, 'PASS');
    assert.deepEqual([g.tally.served, g.tally.sandbox], [{ planned: 19, PASS: 19, FAIL: 0, NOT_SET: 0, neverLaunched: 0 },
        { planned: 4, PASS: 4, FAIL: 0, NOT_SET: 0, neverLaunched: 0, ids: ['J1.f', 'J2', 'J7.d', 'J9.a'] }]);
    assert.deepEqual(g.tally.requiredRows, { planned: requiredCount, PASS: requiredCount, FAIL: 0, missing: 0 });
    assert.equal(g.tally.checkedInsideLegVerdict + requiredCount, full.tests.length);
    assert.equal(g.proof, 'required-rows-proven');
    const text = renderHostedNightlySummary(green);
    assert.match(text.split('\n').find(l => l.startsWith('**Nightly verdict:')),
        /^\*\*Nightly verdict: PASS\*\* \(full plan: [^)]+\) — planned: 19 on the served app, 4 in the Stripe test-mode sandbox \(J1\.f, J2, J7\.d, J9\.a\)$/);
    assert.match(text, /^Served app, actual: PASS 19, FAIL 0, HOLD 0, NOT EXECUTED 0 \(of 19 planned legs\)\.$/m);
    assert.match(text, /^Stripe test-mode sandbox \(not the served app\), actual: PASS 4, FAIL 0, HOLD 0, NOT EXECUTED 0 \(of 4 planned legs\)\.$/m);
    assert.match(text, new RegExp(`^Required rows of the ordinary browser legs: ${requiredCount} of ${requiredCount} PASS\\.$`, 'm'));
    assert.match(text, new RegExp(`^Not judged row by row in this run: ${g.tally.checkedInsideLegVerdict} rows of legs that report only a whole-leg verdict, and ${g.tally.designRowsWithoutReceiptRow} design rows with no receipt row\\. None of them is a pass, and some have no check at all\\.$`, 'm'));
    assert.doesNotMatch(text, /no result|not fully proven|missing \(/);
    assert.match(text, /^Not covered by this nightly: real-voice fillers \(#3 \/ #1818 open\)\./m);
    // A required mapped row missing from a strict PASS leg: that leg is held (NOT_SET), never PASS, and so is the run.
    const [first] = receiptRowsForLeg('J4.a');
    const missing = build(full.legs.map(id => id === 'J4.a' ? row(id, rowsFor(id, (r) => { const { [first]: _gone, ...rest } = r; return rest; })) : row(id))).selection;
    assert.deepEqual([missing.parents['J4.a'], missing.verdict, missing.proof],
        [{ status: 'NOT_SET', reason: 'required-row-not-proven', launched: true }, 'NOT_SET', 'required-rows-not-proven']);
    assert.deepEqual(missing.tally.requiredRows, { planned: requiredCount, PASS: requiredCount - 1, FAIL: 0, missing: 1 });
    // The journey table never reads PASS beside a leg the selection holds or fails; the report's own journey field is unchanged.
    const missingReport = build(full.legs.map(id => id === 'J4.a' ? row(id, rowsFor(id, (r) => { const { [first]: _gone, ...rest } = r; return rest; })) : row(id)));
    assert.equal(missingReport.journeys.find(j => j.journey === 'J4').plannedOutcome, 'PASS');
    const tableRow = (report, journey) => renderHostedNightlySummary(report).split('\n').filter(l => l.startsWith(`| ${journey} |`)).at(-1);
    assert.equal(tableRow(missingReport, 'J4'), '| J4 | HOLD | 2/2 |');
    assert.equal(tableRow(missingReport, 'J5'), '| J5 | PASS | 3/3 |');
    assert.equal(tableRow(green, 'J4'), '| J4 | PASS | 2/2 |');
    assert.equal(tableRow(build(full.legs.map(id => id === 'J6' ? row(id, rowsFor(id, (r) => ({ ...r, [Object.keys(r)[0]]: 'FAIL' }))) : row(id))), 'J6'), '| J6 | FAIL | 1/1 |');
    // The reconciliation still inherits J4.a's whole-leg PASS; a full pass is not claimed beside a missing required row.
    assert.deepEqual([g.fullPass, missing.fullPass], [true, false]);
    assert.match(renderHostedNightlySummary(build(full.legs.map(id => id === 'J4.a' ? row(id, { rows: {} }) : row(id)))),
        new RegExp(`Required rows of the ordinary browser legs: ${requiredCount - receiptRowsForLeg('J4.a').length} of ${requiredCount} PASS, ${receiptRowsForLeg('J4.a').length} missing \\(their legs are not passes\\)\\.`));
    // A required row that FAILED under a strict PASS is FAIL.
    const failed = build(full.legs.map(id => id === 'J6' ? row(id, rowsFor(id, (r) => ({ ...r, [Object.keys(r)[0]]: 'FAIL' }))) : row(id))).selection;
    assert.deepEqual([failed.parents.J6.status, failed.verdict], ['FAIL', 'FAIL']);
    // A required row's FAIL is FAIL even when the leg's strict verdict was held for another reason (here: readback not proven).
    const heldFailReport = build(full.legs.map(id => id === 'J4.a' ? row(id, { outcome: 'HOLD', reason: 'independent-telemetry-readback-not-proven', telemetry: 'unverified',
        ...rowsFor(id, (r) => ({ ...r, [Object.keys(r)[0]]: 'FAIL' })) }) : row(id)));
    const heldFail = heldFailReport.selection;
    // The journey table shows that FAIL too, though the leg's own strict verdict was HOLD.
    assert.notEqual(heldFailReport.journeys.find(j => j.journey === 'J4').plannedOutcome, 'FAIL');
    assert.equal(tableRow(heldFailReport, 'J4'), '| J4 | FAIL | 2/2 |');
    assert.deepEqual([heldFail.parents['J4.a'], heldFail.verdict, heldFail.fullPass],
        [{ status: 'FAIL', reason: 'observed-fail', launched: true }, 'FAIL', false]);
    // Held with no failing row stays held, never FAIL.
    const heldReport = build(full.legs.map(id => id === 'J4.a' ? row(id, { outcome: 'HOLD', reason: 'independent-telemetry-readback-not-proven', telemetry: 'unverified' }) : row(id)));
    const held = heldReport.selection;
    assert.equal(held.parents['J4.a'].status, 'NOT_SET');
    assert.equal(tableRow(heldReport, 'J4'), `| J4 | ${heldReport.journeys.find(j => j.journey === 'J4').plannedOutcome} | 2/2 |`);
    // A leg with no row adapter is judged on its strict verdict alone: no rows of its own never holds it.
    assert.equal(green.selection.parents['J1.a'].status, 'PASS');
    // A leg that never launched is NOT RUN on the actual line, not counted as run; a launched leg with no receipt is HOLD.
    const unlaunched = build(full.legs.filter(id => id !== 'J9.a' && id !== 'J4.a').map(id => row(id)),
        { [jobOf('J9.a')]: 'skipped', [jobOf('J4.a')]: 'success' });
    const u = unlaunched.selection;
    assert.deepEqual([u.tally.sandbox.neverLaunched, u.tally.sandbox.PASS, u.tally.served.NOT_SET, u.tally.served.PASS], [1, 3, 1, 18]);
    // PO 12-25: a leg that did not execute makes the run INVALID, each one named with why (never a quiet NOT RUN).
    assert.equal(u.verdict, 'INVALID');
    assert.deepEqual(u.invalid, [{ leg: 'J4.a', reason: 'launched-no-execution-receipt' }, { leg: 'J9.a', reason: 'job-skipped' }]);
    const ut = renderHostedNightlySummary(unlaunched);
    assert.match(ut, /^- J9\.a: not executed — job-skipped$/m);
    assert.match(ut, /— planned: 19 on the served app, 4 in the Stripe test-mode sandbox/);
    assert.match(ut, /^Stripe test-mode sandbox \(not the served app\), actual: PASS 3, FAIL 0, HOLD 0, NOT EXECUTED 1 \(of 4 planned legs\)\.$/m);
    assert.match(ut, /^Served app, actual: PASS 18, FAIL 0, HOLD 1, NOT EXECUTED 0 \(of 19 planned legs\)\.$/m);
    // No plan: the strict NOT_SET line, no counts, and the real-voice line is still there.
    const noPlan = renderHostedNightlySummary(buildHostedNightlyReport({ binding: pins, receipts: [] }));
    assert.match(noPlan, /^\*\*Nightly verdict: NOT_SET\*\* — nightly-plan-missing$/m);
    assert.doesNotMatch(noPlan, /actual:/);
    assert.match(noPlan, /real-voice fillers \(#3 \/ #1818 open\)/);
});
