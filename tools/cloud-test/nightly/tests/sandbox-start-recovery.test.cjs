"use strict";
// The bound "nothing started" recovery of J1.f and J7.d of run 52797861259: exact job, exact steps, the receipt in the job's
// own log, the exact claim and cleanup bytes, once only, and the unchanged prior-cleanup gate admits afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../sandbox-start-recovery.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');
const { gitStore } = require('./git-store.cjs');

const T = M.SANDBOX_START_RECOVERY_TARGET;
const KEY = '2026-12-30-run-52797861259';
const SHA = 'c'.repeat(40);
// GitHub's own record of job 163438758749 (fields the contract reads), as the API returned it on 30 Dec.
const JOB = Object.freeze({"labels": ["ubuntu-24.04"], "runner_group_id": 0, "runner_group_name": "GitHub Actions", "runner_name": "GitHub Actions 1000212035", "completed_at": "2026-12-30T17:21:49Z", "conclusion": "failure", "head_sha": "001c6f3c786733af3be5315a3ac43a065f0cf8ac", "id": 163438758749, "name": "sandbox-deletion / account deletion J1.f + J7.d (local stack, test mode)", "run_attempt": 1, "run_id": 52797861259, "status": "completed", "steps": [{"name": "Set up job", "status": "completed", "conclusion": "success", "number": 1}, {"name": "Run actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803", "status": "completed", "conclusion": "success", "number": 2}, {"name": "Run actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093", "status": "completed", "conclusion": "success", "number": 3}, {"name": "Run actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38", "status": "completed", "conclusion": "success", "number": 4}, {"name": "Prove the exact nightly TEST lane before exposing any Stripe key", "status": "completed", "conclusion": "success", "number": 5}, {"name": "Require this route's credentials to be non-empty (names only, never values)", "status": "completed", "conclusion": "success", "number": 6}, {"name": "Refuse an unacknowledged or inexact dispatch", "status": "completed", "conclusion": "success", "number": 7}, {"name": "Stripe account check and checkout-session headroom (before anything is created)", "status": "completed", "conclusion": "success", "number": 8}, {"name": "Run actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803", "status": "completed", "conclusion": "skipped", "number": 9}, {"name": "Install dependencies, Playwright and Chromium (shared setup)", "status": "completed", "conclusion": "success", "number": 10}, {"name": "Run supabase/setup-cli@afb1b15109756ea5cf9d8985a359d9095235ca2b", "status": "completed", "conclusion": "success", "number": 11}, {"name": "Start the disposable local Supabase stack (migrations from this commit)", "status": "completed", "conclusion": "failure", "number": 12}, {"name": "Record this run's stack identity", "status": "completed", "conclusion": "skipped", "number": 13}, {"name": "Build and serve this commit's app on the local origin", "status": "completed", "conclusion": "skipped", "number": 14}, {"name": "Propose deletion on THIS stack only (the run's disposable grant; completion stays off)", "status": "completed", "conclusion": "skipped", "number": 15}, {"name": "Serve this commit's Edge functions locally", "status": "completed", "conclusion": "skipped", "number": 16}, {"name": "Confirm deletion through THIS stack's served worker (payments off), then require it live", "status": "completed", "conclusion": "skipped", "number": 17}, {"name": "Run both deletion journeys (J1.f, J7.d) against the local stack", "status": "completed", "conclusion": "skipped", "number": 18}, {"name": "Verify no Stripe test fixture remains", "status": "completed", "conclusion": "success", "number": 19}, {"name": "Tear down the local stack", "status": "completed", "conclusion": "failure", "number": 20}, {"name": "Prove the disposable stack was destroyed", "status": "completed", "conclusion": "skipped", "number": 21}, {"name": "Score J1.f and J7.d", "status": "completed", "conclusion": "failure", "number": 22}, {"name": "Summarize", "status": "completed", "conclusion": "success", "number": 23}, {"name": "Run actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "status": "completed", "conclusion": "success", "number": 24}, {"name": "Decide whether the next nightly leg may start (shared next_safe proof)", "status": "completed", "conclusion": "success", "number": 25}, {"name": "Post Run supabase/setup-cli@afb1b15109756ea5cf9d8985a359d9095235ca2b", "status": "completed", "conclusion": "success", "number": 47}, {"name": "Post Install dependencies, Playwright and Chromium (shared setup)", "status": "completed", "conclusion": "success", "number": 48}, {"name": "Post Run actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38", "status": "completed", "conclusion": "skipped", "number": 49}, {"name": "Post Run actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803", "status": "completed", "conclusion": "success", "number": 50}, {"name": "Complete job", "status": "completed", "conclusion": "success", "number": 51}]});
const clone = (o) => JSON.parse(JSON.stringify(o));
const line = (o) => `${JSON.stringify(o)}\n`;
const stamp = (lines) => lines.map((l, i) => `2026-12-30T00:22:06.${String(2386134 + i).padStart(7, '0')}Z ${l}`).join('\n');
const ADDRESSES = ['  LOCAL_API_URL: http://127.0.0.1:54321', '  LOCAL_APP_URL: http://localhost:5173', '  LOCAL_MAIL_URL: http://127.0.0.1:54324'];
const LOG = stamp(['Hosted Compute Agent', ...ADDRESSES, ...M.NOTHING_CREATED, '##[group]Run cat', ...M.RECEIPT_BYTES.slice(0, -1).split('\n'), `${M.RECEIPT_SHA256}  account-deletion-combined.json`, '##[error]NOT_PROVEN']);

function state(extra = {}) {
    return gitStore({ [`occurrence/${KEY}.json`]: line(M.CLAIM), [`cleanup/${KEY}.json`]: M.CLEANUP_BASE_BYTES, ...extra });
}
function withJob(s, job = JOB) {
    return async (method, endpoint, body) => (method === 'GET' && endpoint === `/repos/relativityE/speaksharp/actions/jobs/${T.jobId}`
        ? clone(job) : s.api(method, endpoint, body));
}
const env = (s, over = {}) => ({ GITHUB_RUN_ID: '52890000001', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA, GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'relativityE/speaksharp', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_PROTECTED: 'true',
    NIGHTLY_SANDBOX_RECOVERY_ACK: `NIGHTLY-SANDBOX-START-RECOVERY@${over.GITHUB_SHA ?? SHA}`,
    NIGHTLY_CLEANUP_BASELINE_COMMIT: s.base, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-30', ...over });
const go = (s, { job = JOB, log = LOG, over = {} } = {}) => M.run(env(s, over), { api: withJob(s, job), readJobLog: async () => log });

test('the pins are the stored bytes: cleanup and receipt by SHA-256, the receipt says nothing started', () => {
    const h = (t) => require('node:crypto').createHash('sha256').update(t, 'utf8').digest('hex');
    assert.equal(h(M.CLEANUP_BASE_BYTES), M.CLEANUP_BASE_SHA256);
    assert.equal(h(M.RECEIPT_BYTES), M.RECEIPT_SHA256);
    assert.equal(M.receiptIsNothingStarted(), true);
    const base = JSON.parse(M.CLEANUP_BASE_BYTES);
    assert.deepEqual(Object.entries(base.legs).filter(([, v]) => v.cleanup === 'unproven').map(([k]) => k), ['J1.f', 'J7.d']);
    assert.equal(M.jobMatches(JOB), true);
    assert.equal(M.logHoldsReceipt(LOG), true);
});

test('writes J1.f and J7.d once, in one commit, read back; the unchanged gate then admits', async () => {
    const s = state();
    assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-30', files: s.files() }).reason, 'nightly-prior-cleanup-unproven');
    const r = await go(s);
    assert.deepEqual({ written: r.written, records: r.records, admission: r.admission }, { written: true, records: 'confirmed', admission: 'admitted' });
    assert.deepEqual(r.paths, [`recovery/${KEY}/J1.f.json`, `recovery/${KEY}/J7.d.json`]);
    assert.equal(s.calls.filter(c => c.method === 'PATCH').length, 1);
    for (const leg of T.legs) {
        const rec = JSON.parse(s.text(`recovery/${KEY}/${leg}.json`));
        assert.deepEqual({ leg: rec.leg, outcome: rec.outcome, runId: rec.runId, slot: rec.slot, recovery: rec.recovery },
            { leg, outcome: 'cleared', runId: T.runId, slot: T.slot, recovery: { runId: '52890000001', attempt: 1, sha: SHA } });
        assert.equal(rec.evidence.kind, 'ephemeral-sandbox-retired-before-journey');
        // It never claims a stop or a destruction that was not proven.
        assert.deepEqual([rec.evidence.stackStopped, rec.evidence.stackDestroyed, rec.evidence.stripeFixturesRemoved], ['NOT_PROVEN', 'NOT_PROVEN', 'PASSED']);
        assert.deepEqual(rec.evidence.runner, { name: JOB.runner_name, group: 'GitHub Actions', jobCompletedAt: JOB.completed_at });
    }
    assert.equal(s.text(`cleanup/${KEY}.json`), M.CLEANUP_BASE_BYTES, 'the immutable cleanup record is never rewritten');
});

test('negative: a second use refuses with zero writes, and so does any recovery file already under this key', async () => {
    const s = state();
    await go(s);
    const before = s.writes();
    assert.equal((await go(s, { over: { GITHUB_RUN_ID: '52890000002' } })).reason, 'sandbox-recovery-already-written');
    assert.equal(s.writes(), before);
    const one = state({ [`recovery/${KEY}/J1.f.json`]: line({ schema: 'speaksharp-nightly-recovery/v1' }) });
    assert.equal((await go(one)).reason, 'sandbox-recovery-already-written');
    assert.equal(one.writes(), 0);
});

test('negative: any other run, attempt, commit or job record refuses before any write', async () => {
    const cases = [
        ['another run', { ...JOB, run_id: 52797861260 }],
        ['another attempt', { ...JOB, run_attempt: 2 }],
        ['another commit', { ...JOB, head_sha: 'a'.repeat(40) }],
        ['another job id', { ...JOB, id: 163438758750 }],
        ['another job name', { ...JOB, name: 'sandbox-j2 / billing conversion (local stack, test mode)' }],
        ['a job that succeeded', { ...JOB, conclusion: 'success' }],
        ['a job still running', { ...JOB, status: 'in_progress' }],
        ['a machine label of our own', { ...JOB, labels: ['self-hosted'] }],
        ['another machine group', { ...JOB, runner_group_name: 'Default', runner_group_id: 1 }],
        ['another machine', { ...JOB, runner_name: 'GitHub Actions 1000212036' }],
        ['another end time', { ...JOB, completed_at: null }],
    ];
    for (const [why, job] of cases) {
        const s = state();
        assert.equal((await go(s, { job })).reason, 'sandbox-recovery-job-contract-not-met', why);
        assert.equal(s.writes(), 0, why);
    }
});

test('negative: a job where a journey, identity, app, grant or Edge step ran, or the stack started, refuses', async () => {
    const ran = ["Record this run's stack identity", "Build and serve this commit's app on the local origin",
        "Propose deletion on THIS stack only (the run's disposable grant; completion stays off)", "Serve this commit's Edge functions locally",
        "Confirm deletion through THIS stack's served worker (payments off), then require it live",
        'Run both deletion journeys (J1.f, J7.d) against the local stack'];
    for (const name of ran) for (const conclusion of ['success', 'failure', 'cancelled']) {
        const job = clone(JOB); job.steps.find(st => st.name === name).conclusion = conclusion;
        const s = state();
        assert.equal((await go(s, { job })).reason, 'sandbox-recovery-job-contract-not-met', `${name} ${conclusion}`);
        assert.equal(s.writes(), 0);
    }
    const started = clone(JOB); started.steps.find(st => st.name.startsWith('Start the disposable')).conclusion = 'success';
    const dirty = clone(JOB); dirty.steps.find(st => st.name === 'Verify no Stripe test fixture remains').conclusion = 'failure';
    const unstopped = clone(JOB); unstopped.steps.find(st => st.name === 'Tear down the local stack').conclusion = 'cancelled';
    const twice = clone(JOB); twice.steps.push({ ...twice.steps.find(st => st.name.startsWith('Run both deletion journeys')), number: 99 });
    const missing = clone(JOB); missing.steps = missing.steps.filter(st => !st.name.startsWith('Run both deletion journeys'));
    for (const job of [started, dirty, unstopped, twice, missing]) {
        const s = state();
        assert.equal((await go(s, { job })).reason, 'sandbox-recovery-job-contract-not-met');
        assert.equal(s.writes(), 0);
    }
});

test('negative: the receipt must be in the job log exactly as pinned, followed by its SHA-256 line, once', async () => {
    const changed = LOG.replace('"stripeFixturesRemoved": "PASSED"', '"stripeFixturesRemoved": "FAILED"');
    const noSha = LOG.replace(`${M.RECEIPT_SHA256}  account-deletion-combined.json`, 'done');
    const twice = `${LOG}\n${LOG}`;
    for (const log of [changed, noSha, twice, '', null]) {
        const s = state();
        assert.equal((await go(s, { log })).reason, 'sandbox-recovery-receipt-not-in-log');
        assert.equal(s.writes(), 0);
    }
});

test('negative: with the stop not proven, the log must show the config refused the start, no container existed and the stop was refused the same way', async () => {
    assert.equal(M.logShowsNothingCreated(LOG), true);
    const [refused, none, failed] = M.NOTHING_CREATED;
    const without = (line) => LOG.split('\n').filter(l => !l.endsWith(line)).join('\n');
    const cases = [
        ['no container capture', without(none)],
        ['a container was found', LOG.replace(none, 'LOCAL_STACK:partial_identity_captured')],
        ['no config refusal at all', without(refused)],
        ['only one of the start and the stop was refused by the config', LOG.replace(refused, 'started')],
        ['another start error', LOG.replace(refused, 'failed to start docker container')],
        ['no failure line from the start step', without(failed)],
        ['a second capture', `${LOG}\n${stamp([none])}`],
        ['another order', LOG.replace(none, 'X').replace(failed, none).replace('X', failed)],
    ];
    for (const [why, log] of cases) {
        assert.notEqual(log, LOG, why);
        const s = state();
        assert.equal((await go(s, { log })).reason, 'sandbox-recovery-nothing-created-not-in-log', why);
        assert.equal(s.writes(), 0, why);
    }
    assert.equal(M.logShowsNothingCreated(null), false);
});

test('negative: the log must show a GitHub-hosted machine with the whole stack on loopback and no other Docker host', async () => {
    assert.equal(M.logShowsHostedLocalOnly(LOG), true);
    const cases = [
        ['no hosted machine line', LOG.replace('Hosted Compute Agent', 'Runner')],
        ['an API address off the machine', LOG.replace('LOCAL_API_URL: http://127.0.0.1:54321', 'LOCAL_API_URL: https://db.example.test')],
        ['a second address off the machine', `${LOG}\n${stamp(['  LOCAL_MAIL_URL: http://10.0.0.4:54324'])}`],
        ['an address never printed', LOG.replace('  LOCAL_APP_URL: http://localhost:5173', 'X')],
        ['another Docker host', `${LOG}\n${stamp(['  DOCKER_HOST: tcp://10.0.0.4:2375'])}`],
    ];
    for (const [why, log] of cases) {
        const s = state();
        assert.equal((await go(s, { log })).reason, 'sandbox-recovery-hosted-local-only-not-in-log', why);
        assert.equal(s.writes(), 0, why);
    }
    assert.equal(M.logShowsHostedLocalOnly(null), false);
});

test('negative: another claim, another cleanup record, or a leg already cleared refuses; the base is never rewritten', async () => {
    const otherClaim = state({ [`occurrence/${KEY}.json`]: line({ ...M.CLAIM, servedSha: 'b'.repeat(40) }) });
    assert.equal((await go(otherClaim)).reason, 'sandbox-recovery-claim-mismatch');
    const base = JSON.parse(M.CLEANUP_BASE_BYTES);
    const cleared = state({ [`cleanup/${KEY}.json`]: line({ ...base, legs: { ...base.legs, 'J1.f': { mayHaveLaunched: true, cleanup: 'complete' } } }) });
    assert.equal((await go(cleared)).reason, 'sandbox-recovery-base-differs');
    const reordered = state({ [`cleanup/${KEY}.json`]: `${JSON.stringify(base, null, 1)}\n` });
    const r = await go(reordered);
    assert.equal(r.written, false);
    for (const s of [otherClaim, cleared, reordered]) assert.equal(s.writes(), 0);
});

test('negative: only another leg or run can never be built, and the records name exactly J1.f and J7.d', () => {
    const recovery = { runId: '52890000001', attempt: 1, sha: SHA };
    assert.equal(M.buildSandboxStartRecords({ claim: { ...M.CLAIM, runId: '52797861260' }, recovery }), null);
    assert.equal(M.buildSandboxStartRecords({ claim: M.CLAIM, recovery: { ...recovery, runId: T.runId } }), null);
    assert.equal(M.buildSandboxStartRecords({ claim: M.CLAIM, recovery: { ...recovery, attempt: 2 } }), null);
    assert.deepEqual(M.buildSandboxStartRecords({ claim: M.CLAIM, recovery }).map(r => r.leg), ['J1.f', 'J7.d']);
    assert.equal(Object.isFrozen(T) && Object.isFrozen(T.legs), true);
});

test('negative: the writer authority: this repository, a manual dispatch, protected main, attempt 1, the exact-commit acknowledgement, not the old run, a real baseline', async () => {
    const bad = [
        [{ GITHUB_REF: 'refs/heads/claude/x' }, 'sandbox-recovery-unauthorized'],
        [{ GITHUB_REPOSITORY: 'someone/speaksharp' }, 'sandbox-recovery-unauthorized'],
        [{ GITHUB_EVENT_NAME: 'push' }, 'sandbox-recovery-unauthorized'],
        [{ GITHUB_EVENT_NAME: 'schedule' }, 'sandbox-recovery-unauthorized'],
        [{ GITHUB_REF_PROTECTED: 'false' }, 'sandbox-recovery-unauthorized'],
        [{ GITHUB_REF_PROTECTED: '' }, 'sandbox-recovery-unauthorized'],
        [{ NIGHTLY_SANDBOX_RECOVERY_ACK: `NIGHTLY-SANDBOX-START-RECOVERY@${'d'.repeat(40)}` }, 'sandbox-recovery-unauthorized'],
        [{ NIGHTLY_SANDBOX_RECOVERY_ACK: '' }, 'sandbox-recovery-unauthorized'],
        [{ GITHUB_RUN_ATTEMPT: '2' }, 'sandbox-recovery-attempt-invalid'],
        [{ GITHUB_RUN_ID: T.runId }, 'sandbox-recovery-attempt-invalid'],
        [{ NIGHTLY_CLEANUP_BASELINE_DATE: '' }, 'nightly-cleanup-baseline-not-installed'],
    ];
    for (const [over, reason] of bad) {
        const s = state();
        assert.equal((await go(s, { over })).reason, reason, JSON.stringify(over));
        assert.equal(s.writes(), 0);
    }
});
