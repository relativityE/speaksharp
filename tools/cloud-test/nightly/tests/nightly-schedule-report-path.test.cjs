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

/** J1's disposition as the producer itself writes it from the suite's rows, for this run. */
async function producedJ1(rows, over = {}) {
    const { createHash } = require('node:crypto');
    const { runHostedCoaching } = require('../hosted-coaching-entry.cjs');
    const { coachingPlan } = require('../hosted-coaching-plan.cjs');
    const { withSettlement } = require('./settled-files.cjs');
    const repo = 'relativityE/speaksharp', workflow = '.github/workflows/nightly-node.yml', plan = coachingPlan('J1');
    const files = new Map(Object.keys(DISPATCHES.find(d => d.id === 'J1').suites).map(suite => [suite + '.receipt.json', JSON.stringify({ suite, release: SERVED, testStatus: 'passed', ...over,
        rows: [{ step: 'receipt content-free', verdict: 'PASS' }, ...rows, { step: 'run-owned cleanup', verdict: 'PASS' }] })]));
    const bytes = Buffer.from(JSON.stringify({ schema: 'nightly-coaching-reservation/v1', runId: RUN, attempt: 1, orchestrationSha: SRC, servedSha: SERVED, slot: claim.slot, dispatch: 'J1',
        provider: plan.provider, providerGrant: plan.claudeLeg ? 'c88c231e-9362-46c3-bb30-5715005eb71a' : null, claudeLeg: plan.claudeLeg, requests: plan.requests, maxOwnedAccounts: 1 }));
    return runHostedCoaching({ checkoutSha: SRC, servedSha: SERVED, dispatch: 'J1',
        env: { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_WORKFLOW_REF: `${repo}/${workflow}@refs/heads/main`, GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main',
            GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: RUN, GITHUB_SHA: SRC },
        ports: {
            readGithub: async () => ({ id: Number(RUN), run_attempt: 1, repository: { full_name: repo }, head_repository: { full_name: repo }, event: 'schedule', head_branch: 'main', head_sha: SRC,
                path: workflow, status: 'in_progress', created_at: '2026-12-14T03:00:01Z' }),
            discoverServed: async () => ({ allowed: true, state: 'SERVED', releaseSha: SERVED }), isAncestor: async () => true, readServedSha: async () => SERVED,
            readAuthorization: async () => ({ bytes, pinnedDigest: createHash('sha256').update(bytes).digest('hex') }), reserve: async () => true,
            launchJ8: async () => assert.fail('J1 never launches J8'),
            launchBrowser: async ({ reservation }) => ({ drained: true, executed: true, reservation, files }),
            settle: async ({ reservation, files: f }) => ({ reservation, files: withSettlement(f), telemetryVerified: true }) } });
}

test('J1.b whose repeat got no second answer is one of the 23 executed, held and cleaned up: never PASS, never NOT RUN (nightly 52052101790)', async () => {
    const { selectionRecord } = require('../nightly-plan.cjs');
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SRC, input: { runId: RUN, attempt: 1 } });
    const own = { step: 'filler "uh" vs corpus', verdict: 'PASS', evidence: { leg: 'J1.a' } };
    const stopped = { step: 'repeated take stopped, microphone off', verdict: 'PASS' };
    const held = { step: 'coaching differs between takes', verdict: 'HOLD', evidence: { leg: 'J1.b' } };
    const read = async (rows) => {
        const root = downloaded();
        const put = (artifact, file, body) => { fs.mkdirSync(path.join(root, artifact), { recursive: true }); fs.writeFileSync(path.join(root, artifact, file), JSON.stringify(body)); };
        put(`nightly-plan-${RUN}-1`, 'nightly-plan.json', plan);
        const j1 = WRITER_JOBS.find(r => r.job === 'coaching-j1');
        const produced = await producedJ1(rows);
        assert.deepEqual([produced.executed, produced.reason], [true, 'scored-settled-receipts'], JSON.stringify(produced));
        put(j1.artifact(RUN), j1.file, { ...produced, binding }); // hosted-j8-cli.cjs adds this run's binding as it writes
        const report = await reportFromHostedArtifacts({ root, binding, planDigest: plan.digest });
        const record = buildCleanupRecord({ claim, jobs: await writerJobs({ root, needs: needs(), claim }) });
        return { report, record, leg: report.journeys.flatMap(j => j.subtests).find(l => l.id === 'J1.b') };
    };
    const { report, record, leg } = await read([own, stopped, held]);
    assert.deepEqual([report.plannedExecution.required, report.plannedExecution.executed, report.plannedExecution.executionComplete, report.plannedExecution.cleanupComplete], [23, 23, true, true]);
    assert.deepEqual(countedIds(report), [...REQUIRED].sort(), 'each leg once');
    assert.deepEqual([leg.executed, leg.outcome, leg.cleanupVerified], [true, 'HOLD', true]);
    assert.equal(report.selection.parents['J1.b'].status, 'NOT_SET');
    assert.ok(report.selection.verdict !== 'PASS' && report.selection.fullPass === false, 'a held leg never lets the nightly pass');
    assert.ok(!JSON.stringify(report).includes('no-own-evaluated-row'));
    assert.ok(Object.values(record.legs).every(l => l.cleanup === 'complete'));
    // Not proven to have run: still NOT RUN, by its own name, while its cleanup stays recorded apart.
    for (const rows of [[own, held], [own, stopped, { ...held, evidence: {} }], [own, stopped, stopped, held], [own, stopped, held, held]]) {
        const x = await read(rows), why = JSON.stringify(rows.map(r => [r.step, r.verdict]));
        assert.deepEqual([x.leg.executed, x.leg.outcome, x.report.plannedExecution.executed], [false, 'NOT RUN', 22], why);
        assert.deepEqual(x.report.selection.invalid.filter(i => i.leg === 'J1.b'), [{ leg: 'J1.b', reason: 'no-own-evaluated-row' }], why);
        assert.equal(x.record.legs['J1.b'].cleanup, 'complete', why);
    }
});

test("J1.a is judged on its own rows of the receipt it shares with J1.b: a repeat with no answer holds J1.b alone (review of #2325)", async () => {
    const { RECEIPT_STEPS } = require('../planned-checks.cjs');
    const { selectionRecord } = require('../nightly-plan.cjs');
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SRC, input: { runId: RUN, attempt: 1 } });
    const FIRST = 'first take coaching prompt binding', BOTH = 'coaching prompt binding', DIFFERS = 'coaching differs between takes', INVENTS = 'repeat coaching invents no name or number';
    const steps = [...new Set([...Object.values(RECEIPT_STEPS['J1.a']).flat(), ...Object.values(RECEIPT_STEPS['J1.b']).flat(), 'filler "uh" vs corpus', INVENTS, 'telemetry sent'])];
    const outcome = async (change, over = {}) => {
        const root = downloaded();
        const put = (artifact, file, body) => { fs.mkdirSync(path.join(root, artifact), { recursive: true }); fs.writeFileSync(path.join(root, artifact, file), JSON.stringify(body)); };
        put(`nightly-plan-${RUN}-1`, 'nightly-plan.json', plan);
        const rows = steps.filter((step) => change[step] !== null).map((step) => ({ step, verdict: change[step] ?? 'PASS', ...(step === DIFFERS ? { evidence: { leg: 'J1.b' } } : step.startsWith('filler') ? { evidence: { leg: 'J1.a' } } : {}) }));
        const produced = await producedJ1(rows, over), j1 = WRITER_JOBS.find((r) => r.job === 'coaching-j1');
        put(j1.artifact(RUN), j1.file, { ...produced, binding });
        const { parents, fullPass } = (await reportFromHostedArtifacts({ root, binding, planDigest: plan.digest })).selection;
        return [parents['J1.a'].status, parents['J1.b'].status, fullPass];
    };
    const noAnswer = { [BOTH]: 'HOLD', [DIFFERS]: 'HOLD', [INVENTS]: 'HOLD' }; // exactly what nightly 52052101790 held
    assert.deepEqual(await outcome({}), ['PASS', 'PASS', false], 'control: every row passed (the other legs\' fixtures have no rows)');
    assert.deepEqual(await outcome(noAnswer), ['PASS', 'NOT_SET', false]);
    // Another leg's FAIL is never J1.b's own (hosted-coaching-entry.cjs), so its unanswered repeat stays unproven beside it.
    assert.deepEqual(await outcome({ ...noAnswer, [FIRST]: 'FAIL' }), ['FAIL', 'NOT_SET', false]);
    assert.deepEqual(await outcome({ ...noAnswer, [FIRST]: 'HOLD' }), ['NOT_SET', 'NOT_SET', false]);
    assert.deepEqual(await outcome({ ...noAnswer, [FIRST]: null }), ['NOT_SET', 'NOT_SET', false], 'an unrecorded first take proves nothing');
    // J1.b's own FAIL is J1.b's. The receipt's test ends failed because of that row, and only then is a failed test explained.
    assert.deepEqual(await outcome({ [DIFFERS]: 'FAIL' }, { testStatus: 'failed' }), ['PASS', 'FAIL', false]);
    for (const testStatus of ['failed', 'timedOut', 'interrupted', undefined]) assert.equal((await outcome(noAnswer, { testStatus }))[0], 'NOT_SET', String(testStatus));
    assert.equal((await outcome({ [DIFFERS]: 'FAIL' }, { testStatus: 'timedOut' }))[0], 'NOT_SET');
    // A row both legs share, or one no leg owns, still holds or fails both.
    for (const [verdict, status] of [['HOLD', 'NOT_SET'], ['FAIL', 'FAIL']]) assert.deepEqual(await outcome({ 'telemetry sent': verdict }), [status, status, false], verdict);
});
