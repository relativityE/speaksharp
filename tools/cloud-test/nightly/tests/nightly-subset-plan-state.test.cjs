"use strict";
// Sam 12-17 (option B): a subset night persists its exact plan WITH its claim, before launch, and that plan decides its
// cleanup record and the next admission. The claim stays the unchanged v1 record; a full night stores no plan file and its
// state is byte-for-byte what it was. A missing selected receipt stays HOLD. The report's verdict is never green by default.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { selectionRecord } = require('../nightly-plan.cjs');
const { claimHostedNight } = require('../nightly-state-claim.cjs');
const { buildCleanupRecord, writeCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { priorCleanupAdmission, UNREADABLE } = require('../prior-cleanup-gate.cjs');
const { WRITER_JOBS } = require('../nightly-cleanup-writer-cli.cjs');
const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');

const sha = (c) => c.repeat(40);
const SOURCE = sha('c'), SERVED = sha('b'), ROOT = sha('a');
const SLOT = '2026-12-18T03:00:00Z';
const occurrence = (runId, name = 'schedule') => ({ repo: 'relativityE/speaksharp', workflow: '.github/workflows/nightly-node.yml', name,
    ref: 'refs/heads/main', refProtected: true, attempt: 1, slot: SLOT, runId, sha: SOURCE });
const planFor = (runId, request, authorized) => {
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
        input: { runId, attempt: 1, ...(request ? { request, authorized } : {}) } });
    assert.equal(r.state, 'PLANNED', r.reason);
    return r.plan;
};
const J4A = (runId) => planFor(runId, { mode: 'custom', ids: ['J4.a'] }, ['J4.a']);
const claimOf = (runId) => ({ schema: 'speaksharp-nightly-claim/v1', slot: SLOT, runId, attempt: 1, sourceSha: SOURCE, servedSha: SERVED,
    policyDigest: '1'.repeat(64) });

/** A state ref host that records the one tree it is asked to write. */
function host() {
    let head = ROOT, written = null;
    const api = async (m, p, body) => {
        if (m === 'GET' && p.includes('/ref/heads/')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: head } };
        if (m === 'GET' && p.includes('/compare/')) return { status: 'identical', behind_by: 0, base_commit: { sha: ROOT } };
        if (m === 'GET' && p.includes('/commits/')) return { sha: head, tree: { sha: sha('d') } };
        if (m === 'GET' && p.includes('/trees/')) return { sha: sha('d'), tree: [], truncated: false };
        if (m === 'POST' && p.endsWith('/trees')) { written = body.tree; return { sha: sha('e') }; }
        if (m === 'POST' && p.endsWith('/commits')) return { sha: sha('f'), parents: [{ sha: head }], tree: { sha: sha('e') } };
        if (m === 'PATCH') { head = sha('f'); return {}; }
        throw new Error(`unexpected ${m} ${p}`);
    };
    return { api, written: () => written };
}

test('claim: a subset writes its plan beside the claim in the same commit; a full night writes exactly what it did before', async () => {
    const sub = host();
    const plan = J4A('701');
    const r = await claimHostedNight({ occurrence: occurrence('701'), servedSha: SERVED, policyDigest: '1'.repeat(64), pinnedRoot: ROOT,
        api: sub.api, plan });
    assert.equal(r.admitted, true, r.reason);
    assert.deepEqual(sub.written().map(e => e.path), ['occurrence/2026-12-18.json', 'plan/2026-12-18.json']);
    assert.deepEqual(JSON.parse(sub.written()[1].content), JSON.parse(JSON.stringify(plan)));
    assert.equal(JSON.parse(sub.written()[0].content).schema, 'speaksharp-nightly-claim/v1', 'the claim record is unchanged');
    for (const fullPlan of [undefined, planFor('702')]) {
        const full = host();
        const f = await claimHostedNight({ occurrence: occurrence('702'), servedSha: SERVED, policyDigest: '1'.repeat(64), pinnedRoot: ROOT,
            api: full.api, plan: fullPlan });
        assert.equal(f.admitted, true);
        assert.deepEqual(full.written().map(e => e.path), ['occurrence/2026-12-18.json'], 'full: no plan file, same single entry');
    }
    // A plan for another run, build or source never rides on this claim.
    for (const bad of [J4A('799'), { ...J4A('701'), legs: ['J4.a', 'J6'] }]) {
        const h = host();
        const x = await claimHostedNight({ occurrence: occurrence('701'), servedSha: SERVED, policyDigest: '1'.repeat(64), pinnedRoot: ROOT,
            api: h.api, plan: bad });
        assert.equal(x.reason, 'nightly-state-plan-unbound');
        assert.equal(h.written(), null);
    }
});

/** One writer entry per workflow job, as the cleanup writer builds them; `ran` jobs supply results. */
function jobs(claim, ran = {}) {
    return WRITER_JOBS.map(row => ({ legs: row.legs, admitted: true, kind: row.kind,
        binding: { runId: claim.runId, attempt: 1, orchestrationSha: claim.sourceSha, servedSha: claim.servedSha,
            ...(row.dispatchId ? { dispatchId: row.dispatchId } : {}) },
        jobResult: 'skipped', ...(ran[row.job] ?? {}) }));
}
const j4aReceipt = (claim) => Buffer.from(JSON.stringify({ qualification: 'nightly-only', admitted: true, executed: true,
    cleanup: 'verified', identity: { runId: claim.runId, attempt: 1, orchestrationSha: claim.sourceSha, servedSha: claim.servedSha,
        dispatchId: 'J4.a' }, legs: { 'J4.a': 'PASS' } }));

test('J4.a-only night → cleanup record names only J4.a → the next normal full night is admitted', () => {
    const claim = claimOf('701');
    const plan = J4A('701');
    const record = buildCleanupRecord({ claim, plan,
        jobs: jobs(claim, { 'ordinary-j4-a': { jobResult: 'failure', testStep: 'failure', bytes: j4aReceipt(claim) } }) });
    assert.deepEqual(Object.keys(record.legs), ['J4.a']);
    assert.deepEqual(record.legs['J4.a'], { mayHaveLaunched: true, cleanup: 'complete' });
    const files = { 'occurrence/2026-12-18-run-701.json': claim, 'plan/2026-12-18-run-701.json': JSON.parse(JSON.stringify(plan)),
        'cleanup/2026-12-18-run-701.json': record };
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-18', files }), { admitted: true, checked: 1 });
    // The following full night (no plan file, full record) is judged by the full set, as before.
    const full = claimOf('702');
    const fullRecord = buildCleanupRecord({ claim: full, jobs: jobs(full) });
    assert.deepEqual(Object.keys(fullRecord.legs).sort(), [...REQUIRED].sort());
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-18', files: { ...files,
        'occurrence/2026-12-18-run-702.json': full, 'cleanup/2026-12-18-run-702.json': fullRecord } }), { admitted: true, checked: 2 });
});

test('a selected job that ran with no receipt stays unproven, and the next admission HOLDs', () => {
    const claim = claimOf('701');
    const plan = J4A('701');
    const record = buildCleanupRecord({ claim, plan, jobs: jobs(claim, { 'ordinary-j4-a': { jobResult: 'failure', testStep: 'failure' } }) });
    assert.deepEqual(record.legs['J4.a'], { mayHaveLaunched: true, cleanup: 'unproven' });
    const files = { 'occurrence/2026-12-18-run-701.json': claim, 'plan/2026-12-18-run-701.json': plan, 'cleanup/2026-12-18-run-701.json': record };
    const r = priorCleanupAdmission({ baselineDate: '2026-12-18', files });
    assert.equal(r.admitted, false);
    assert.equal(r.reason, 'nightly-prior-cleanup-unproven');
    // A cancelled or blank result is no better.
    for (const jobResult of ['cancelled', undefined]) {
        const rec = buildCleanupRecord({ claim, plan, jobs: jobs(claim, { 'ordinary-j4-a': { jobResult } }) });
        assert.equal(rec.legs['J4.a'].cleanup, 'unproven', String(jobResult));
    }
});

test('an unplanned job that ran, or a plan that does not bind this claim, writes no record at all', () => {
    const claim = claimOf('701');
    const plan = J4A('701');
    assert.equal(buildCleanupRecord({ claim, plan, jobs: jobs(claim, { 'ordinary-j6': { jobResult: 'success' } }) }), null);
    assert.equal(buildCleanupRecord({ claim, plan, jobs: jobs(claim, { 'ordinary-j6': { jobResult: 'skipped', bytes: Buffer.from('{}') } }) }), null);
    assert.equal(buildCleanupRecord({ claim, plan: J4A('799'), jobs: jobs(claim) }), null);
    assert.equal(buildCleanupRecord({ claim, plan: planFor('701'), jobs: jobs(claim) }), null, 'a full plan is never a stored plan');
});

test('the gate refuses a stored plan that is missing, tampered, unbound or unreadable: never falls back to a set', () => {
    const claim = claimOf('701');
    const plan = J4A('701');
    const record = buildCleanupRecord({ claim, plan,
        jobs: jobs(claim, { 'ordinary-j4-a': { jobResult: 'failure', testStep: 'failure', bytes: j4aReceipt(claim) } }) });
    const base = { 'occurrence/2026-12-18-run-701.json': claim, 'cleanup/2026-12-18-run-701.json': record };
    const gate = (planFile) => priorCleanupAdmission({ baselineDate: '2026-12-18',
        files: planFile === undefined ? base : { ...base, 'plan/2026-12-18-run-701.json': planFile } });
    assert.equal(gate(undefined).reason, 'nightly-prior-cleanup-record-unverified', 'without its plan a J4.a-only record is not the full set');
    assert.equal(gate({ ...plan, legs: ['J4.a', 'J6'] }).reason, 'nightly-prior-plan-unverified');
    assert.equal(gate(J4A('799')).reason, 'nightly-prior-plan-unverified');
    assert.equal(gate(UNREADABLE).reason, 'nightly-prior-plan-unreadable');
    // A full record cannot be paired with a subset plan either.
    const full = buildCleanupRecord({ claim, jobs: jobs(claim) });
    assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-18', files: { ...base, 'cleanup/2026-12-18-run-701.json': full,
        'plan/2026-12-18-run-701.json': plan } }).reason, 'nightly-prior-cleanup-record-unverified');
});

test('the writer re-reads the stored plan: a record built for another plan, or without one, is never written', async () => {
    const claim = claimOf('701');
    const plan = J4A('701');
    const enc = (v) => ({ encoding: 'base64', content: Buffer.from(JSON.stringify(v)).toString('base64') });
    const stateWith = (storedPlan) => async (m, p) => {
        if (m === 'GET' && p.includes('/ref/heads/')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: sha('1') } };
        if (m === 'GET' && p.includes('/commits/')) return { sha: sha('1'), tree: { sha: sha('2') } };
        if (m === 'GET' && p.includes('/trees/')) return { sha: sha('2'), truncated: false, tree: [
            { path: 'occurrence/2026-12-18-run-701.json', type: 'blob', sha: sha('3') },
            ...(storedPlan ? [{ path: 'plan/2026-12-18-run-701.json', type: 'blob', sha: sha('4') }] : [])] };
        if (m === 'GET' && p.endsWith(sha('3'))) return { sha: sha('3'), ...enc(claim) };
        if (m === 'GET' && p.endsWith(sha('4'))) return { sha: sha('4'), ...enc(storedPlan) };
        if (m === 'POST') return { written: 'would-write' };
        throw new Error(`unexpected ${m} ${p}`);
    };
    const record = buildCleanupRecord({ claim, plan, jobs: jobs(claim) });
    assert.equal((await writeCleanupRecord({ claim, record, plan, api: stateWith(null) })).reason, 'nightly-cleanup-plan-mismatch');
    assert.equal((await writeCleanupRecord({ claim, record, plan: undefined, api: stateWith(plan) })).reason, 'nightly-cleanup-plan-mismatch');
    assert.equal((await writeCleanupRecord({ claim, record, plan, api: stateWith({ ...plan, legs: ['J4.a', 'J6'] }) })).reason,
        'nightly-cleanup-plan-mismatch');
    // The matching plan passes this check and goes on to write (the stub then refuses the tree, which is fine here).
    assert.notEqual((await writeCleanupRecord({ claim, record, plan, api: stateWith(plan) })).reason, 'nightly-cleanup-plan-mismatch');
});

test('report status contract (PO 12-17) on exact evaluated rows (Sam 20:02/20:03): no leg-to-row fallback', () => {
    const { REQUIRED_PRODUCT_IDS } = require('../coaching-row-allowlist.cjs');
    const selector = require('../test-selection.cjs');
    const journeyPlan = require('../journey-plan.cjs');
    const { planRuns } = require('../nightly-plan.cjs');
    const { CONFIG, runnerGroups } = require('../nightly-selection-config.cjs');
    const { DISPATCHES } = require('../regression-sequence.cjs');
    const IDS = REQUIRED_PRODUCT_IDS.get('save-retry-recovery-request-lost');
    const ALL = Object.fromEntries(IDS.map(id => [id, 'PASS']));
    const binding = { runId: '701', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED };
    const plan = J4A('701');
    // Option A: the plan's expected subtests are exactly J4.a's reviewed receipt ids.
    assert.deepEqual([...plan.tests].sort(), IDS.map(id => `J4.a::${id}`).sort());
    const row = (extra) => ({ binding, id: 'J4.a', scope: 'deployed-product', executed: true, outcome: 'PASS', cleanupVerified: true,
        reason: 'named-browser-check-observed', rows: ALL, ...extra });
    const v = (receipts, p = plan, jobResults) => buildHostedNightlyReport({ binding, receipts, plan: p, jobResults }).selection;
    const statuses = (sel) => [...new Set(Object.values(sel.subtests).map(x => x.status))];
    const ok = v([row()]);
    assert.equal(ok.verdict, 'PASS');
    assert.deepEqual(ok.parents['J4.a'], { status: 'PASS', reason: 'every-required-subtest-passed', launched: true });
    assert.deepEqual(statuses(ok), ['PASS']);
    assert.ok(ok.uncovered['J4.a'].length > 0 && ok.uncovered['J4.a'].every(r => !IDS.includes(r)), 'design rows stay visible, uncovered');
    // A passing leg never paints its rows: without evaluated rows every subtest, the parent and the run are NOT_SET.
    const bare = v([row({ rows: undefined })]);
    assert.deepEqual(statuses(bare), ['NOT_SET']);
    assert.deepEqual(bare.parents['J4.a'], { status: 'NOT_SET', reason: 'row-not-evaluated', launched: true });
    assert.equal(bare.verdict, 'NOT_SET');
    // Sam's regression: one evaluated PASS, one FAIL and one missing row report PASS / FAIL / NOT_SET, and the parent FAILs.
    const [a, b, c] = IDS;
    const { [c]: _missing, ...partial } = { ...ALL, [b]: 'FAIL' };
    for (const outcome of ['FAIL', 'PASS', 'HOLD']) {
        const m = v([row({ outcome, rows: partial })]);
        assert.deepEqual([m.subtests[`J4.a::${a}`].status, m.subtests[`J4.a::${b}`].status, m.subtests[`J4.a::${c}`].status],
            ['PASS', 'FAIL', 'NOT_SET'], outcome);
        assert.equal(m.subtests[`J4.a::${c}`].reason, 'row-not-evaluated');
        assert.equal(m.parents['J4.a'].status, 'FAIL', outcome);
        assert.equal(m.verdict, 'FAIL', outcome);
    }
    // A failed leg with no evaluated rows is FAIL at the parent; its rows stay NOT_SET (never guessed).
    for (const fail of [row({ outcome: 'FAIL', rows: undefined }), row({ outcome: 'FAIL', rows: undefined, cleanupVerified: false })]) {
        const f = v([fail]);
        // PO 12-25 / review: unproven cleanup makes the run INVALID; the observed FAIL stays the leg's and stays listed.
        assert.deepEqual([f.verdict, f.parents['J4.a'].status, f.failed], [fail.cleanupVerified ? 'FAIL' : 'INVALID', 'FAIL', ['J4.a']]);
        assert.deepEqual(statuses(f), ['NOT_SET']);
    }
    // Ids the run returns but the plan never bound are ignored, never added as subtests.
    const extra = v([row({ rows: { ...ALL, 'invented-row': 'FAIL' } })]);
    assert.deepEqual(Object.keys(extra.subtests).sort(), [...plan.tests].sort());
    assert.equal(extra.verdict, 'PASS');
    // Skipped: NOT_SET, not launched. Ran without a receipt: NOT_SET, launched. Unknown job result: NOT_SET, launched null.
    const skipped = v([], plan, { 'ordinary-j4-a': 'skipped' });
    assert.equal(skipped.verdict, 'INVALID');
    assert.deepEqual(skipped.invalid, [{ leg: 'J4.a', reason: 'job-skipped' }]);
    assert.deepEqual(skipped.parents['J4.a'], { status: 'NOT_SET', reason: 'job-skipped', launched: false });
    assert.deepEqual(statuses(skipped), ['NOT_SET']);
    for (const [jobResults, launched] of [[{ 'ordinary-j4-a': 'failure' }, true], [{ 'ordinary-j4-a': 'success' }, true],
        [{ 'ordinary-j4-a': 'cancelled' }, true], [undefined, null]]) {
        const ran = v([], plan, jobResults);
        assert.equal(ran.verdict, 'INVALID');
        assert.deepEqual(ran.invalid, [{ leg: 'J4.a', reason: launched ? 'launched-no-execution-receipt' : 'no-execution-receipt' }]);
        assert.deepEqual(ran.parents['J4.a'], { status: 'NOT_SET', reason: 'no-receipt', launched }, JSON.stringify(jobResults));
        assert.ok(Object.values(ran.subtests).every(x => x.status === 'NOT_SET' && x.reason === 'no-receipt' && x.launched === launched));
    }
    assert.equal(v([row({ cleanupVerified: false })]).parents['J4.a'].reason, 'cleanup-unproven');
    assert.deepEqual(v([row()], null), { verdict: 'NOT_SET', reason: 'nightly-plan-missing' });
    assert.equal(v([row()], J4A('799')).reason, 'nightly-plan-unverified');
    // A plan bound to another catalog version (the journey-plan rows) is not judged.
    const oldCat = selector.buildCatalog(journeyPlan, { ...CONFIG, runnerGroups: runnerGroups(DISPATCHES) }).catalog;
    const oldSel = selector.resolveSelection(oldCat, { mode: 'custom', ids: ['J4.a'] }, CONFIG.named);
    const oldPlan = selector.buildPlan({ catalog: oldCat, selection: oldSel, authorized: ['J4.a'], runs: planRuns(oldSel.launch),
        run: { runId: '701', attempt: 1, sourceSha: SOURCE, servedSha: SERVED } }).plan;
    assert.deepEqual(v([row()], oldPlan), { verdict: 'NOT_SET', reason: 'nightly-plan-catalog-unverified' });
    // A receipt for a leg the plan never launched is an unknown launch: never ignored, never a pass.
    const unplanned = v([row(), row({ id: 'J6', rows: undefined })]);
    assert.equal(unplanned.verdict, 'NOT_SET');
    assert.deepEqual(unplanned.anomalies, [{ kind: 'unknown-launch', leg: 'J6' }]);
    // An individually requested row is judged by its own evaluated row; the leg still launched whole (a row filter).
    const ROW = `J4.a::${a}`;
    const one = planFor('701', { mode: 'custom', ids: [ROW] }, ['J4.a']);
    const single = v([row()], one);
    assert.deepEqual([single.subtests[ROW], single.parents['J4.a'].status, single.verdict, single.rowFilters],
        [{ status: 'PASS', reason: 'evaluated-pass', launched: true }, 'PASS', 'PASS', ['J4.a']]);
    const unevaluated = v([row({ rows: { [b]: 'PASS' } })], one);
    assert.deepEqual([unevaluated.subtests[ROW].reason, unevaluated.verdict], ['row-not-evaluated', 'NOT_SET']);
    // No old vocabulary in the selected output.
    assert.doesNotMatch(JSON.stringify([ok, bare, skipped, unplanned, single]), /INCONCLUSIVE|NOT_TESTED|"HOLD"|NOT RUN/);
});
