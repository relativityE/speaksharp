"use strict";
// Receipt ingestion for a scheduled run (Sam, 12-13): one set of synthetic same-run artifacts, shaped like the 17
// children's real receipts, goes through the ACTUAL report path (hosted-nightly-report-cli reportFromHostedArtifacts,
// which the report job runs) and the actual cleanup writer. All 23 rows must be counted and cleaned; removing one
// child's receipt must drop exactly its rows from the report and leave them unproven in the cleanup record.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { reportFromHostedArtifacts } = require('../hosted-nightly-report-cli.cjs');
const { renderHostedNightlySummary } = require('../hosted-nightly-report.cjs');
const { WRITER_JOBS, writerJobs } = require('../nightly-cleanup-writer-cli.cjs');
const { buildCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');

const RUN = '49100000001';
const SRC = 'a'.repeat(40), SERVED = 'b'.repeat(40);
const binding = { runId: RUN, attempt: 1, orchestrationSha: SRC, servedSha: SERVED };
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-14T03:00:00Z', runId: RUN, attempt: 1,
    sourceSha: SRC, servedSha: SERVED, policyDigest: 'c'.repeat(64) };
const owned = id => Object.values(DISPATCHES.find(d => d.id === id).suites).flat();
const TRIAL_KEYS = ['crossing', 'savedTranscriptMetrics', 'coachingRefusal', 'subscribeBeforeWall', 'openSession',
    'startRefusal', 'saveRefusal', 'freshSignIn', 'accountActions', 'cleanup'];
const sandboxCleanup = { stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED' };

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function receipt(row) {
    const stack = { release: SRC, stackRun: `billing-local-stack-${RUN}-1`, result: 'PASSED', ...sandboxCleanup };
    switch (row.kind) {
        case 'ordinary': return { qualification: 'nightly-only', admitted: true, executed: true,
            identity: { ...binding, dispatchId: row.dispatchId }, legs: { [row.dispatchId]: 'PASS' }, cleanup: 'verified' };
        case 'coaching': return { qualification: 'nightly-only', admitted: true, executed: true, binding, stop: false,
            executedLegs: owned(row.dispatchId), legs: Object.fromEntries(owned(row.dispatchId).map(l => [l, 'PASS'])) };
        case 'trial': return { admitted: true, executed: true, binding, cleanupVerified: true,
            rows: Object.fromEntries(TRIAL_KEYS.map(k => [k, 'PASS'])) };
        case 'sandbox-billing': return { schema: 'billing-local-stack-combined/v4', journey: row.journey,
            rawReceiptSha256: 'd'.repeat(64), ...stack };
        case 'sandbox-deletion': return { schema: 'account-deletion-combined/v1', ...stack,
            accountRemoval: 'SCORED_FROM_PRE_TEARDOWN_DELETION_ONLY', defects: { run: [], 'J1.f': [], 'J7.d': [] },
            legs: { 'J1.f': 'PASSED', 'J7.d': 'PASSED' } };
        default: throw new Error(`unknown kind ${row.kind}`);
    }
}

/** The download step's layout: one directory per artifact, holding that child's single receipt file. */
function downloaded({ skip = [] } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-report-path-'));
    made.push(root);
    for (const row of WRITER_JOBS) {
        if (skip.includes(row.job)) continue;
        fs.mkdirSync(path.join(root, row.artifact(RUN)));
        fs.writeFileSync(path.join(root, row.artifact(RUN), row.file), JSON.stringify(receipt(row)));
    }
    return root;
}
const needs = () => Object.fromEntries(WRITER_JOBS.map(r => [r.job, { result: 'success', outputs: { test_step: 'success' } }]));
const countedIds = report => report.journeys.flatMap(j => j.subtests)
    .filter(l => l.required && (l.executed || l.sandboxOutcome)).map(l => l.id).sort();

test('all 17 children\'s receipts → the real report counts all 23 rows and the writer records all 23 complete', async () => {
    const root = downloaded();
    const report = await reportFromHostedArtifacts({ root, binding });
    assert.equal(report.required, 23);
    assert.equal(report.plannedExecution.executed, 23, JSON.stringify(report.plannedExecution));
    assert.equal(report.plannedExecution.executionComplete, true);
    assert.equal(report.plannedExecution.cleanupComplete, true);
    assert.deepEqual(countedIds(report), [...REQUIRED].sort());
    assert.match(renderHostedNightlySummary(report), /^\*\*23\/23 checks executed\*\*/);
    const record = buildCleanupRecord({ claim, jobs: await writerJobs({ root, needs: needs(), claim }) });
    assert.deepEqual(Object.keys(record.legs).sort(), [...REQUIRED].sort());
    assert.ok(Object.values(record.legs).every(l => l.cleanup === 'complete'), JSON.stringify(record.legs));
});

test('negative control: a missing child receipt drops exactly its rows from the report and leaves them unproven', async () => {
    for (const job of ['ordinary-j7-a', 'coaching-j1', 'sandbox-deletion', 'trial-j1-e']) {
        const root = downloaded({ skip: [job] });
        const legs = WRITER_JOBS.find(r => r.job === job).legs;
        const report = await reportFromHostedArtifacts({ root, binding });
        assert.equal(report.plannedExecution.executed, 23 - legs.length, job);
        assert.equal(report.plannedExecution.executionComplete, false, job);
        assert.deepEqual(countedIds(report), REQUIRED.filter(id => !legs.includes(id)).sort(), job);
        const record = buildCleanupRecord({ claim, jobs: await writerJobs({ root, needs: needs(), claim }) });
        for (const id of REQUIRED)
            assert.equal(record.legs[id].cleanup, legs.includes(id) ? 'unproven' : 'complete', `${job} ${id}`);
    }
});

test('receipts from another run or build are ignored by both the report and the writer', async () => {
    const root = downloaded();
    const other = await reportFromHostedArtifacts({ root, binding: { ...binding, servedSha: 'e'.repeat(40) } });
    assert.ok(other.plannedExecution.executed < 23);
    const foreign = { ...claim, runId: '49100000002' };
    const record = buildCleanupRecord({ claim: foreign, jobs: await writerJobs({ root, needs: needs(), claim: foreign }) });
    assert.ok(Object.values(record.legs).every(l => l.cleanup === 'unproven'), JSON.stringify(record.legs));
});
