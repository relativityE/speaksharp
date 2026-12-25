"use strict";
// The bound "nothing started" recovery of J1.f and J7.d of run 51690450753: exact job, exact steps, the receipt in the job's
// own log, the exact claim and cleanup bytes, once only, and the unchanged prior-cleanup gate admits afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../sandbox-start-recovery.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');
const { gitStore } = require('./git-store.cjs');

const T = M.SANDBOX_START_RECOVERY_TARGET;
const KEY = '2026-12-25-run-51690450753';
const SHA = 'c'.repeat(40);
// GitHub's own record of job 159795514127 (fields the contract reads), as the API returned it on 25 Dec.
const JOB = Object.freeze({"conclusion": "failure", "head_sha": "91794afbf965a67afbe66f16b62b4703076dfdb2", "id": 159795514127, "name": "sandbox-deletion / account deletion J1.f + J7.d (local stack, test mode)", "run_attempt": 1, "run_id": 51690450753, "status": "completed", "steps": [{"conclusion": "success", "name": "Set up job", "number": 1, "status": "completed"}, {"conclusion": "success", "name": "Run actions/checkout@v6", "number": 2, "status": "completed"}, {"conclusion": "success", "name": "Run actions/download-artifact@v4", "number": 3, "status": "completed"}, {"conclusion": "success", "name": "Run actions/setup-node@v6", "number": 4, "status": "completed"}, {"conclusion": "success", "name": "Prove the exact nightly TEST lane before exposing any Stripe key", "number": 5, "status": "completed"}, {"conclusion": "success", "name": "Require this route's credentials to be non-empty (names only, never values)", "number": 6, "status": "completed"}, {"conclusion": "success", "name": "Refuse an unacknowledged or inexact dispatch", "number": 7, "status": "completed"}, {"conclusion": "success", "name": "Stripe account check and checkout-session headroom (before anything is created)", "number": 8, "status": "completed"}, {"conclusion": "skipped", "name": "Run actions/checkout@v6", "number": 9, "status": "completed"}, {"conclusion": "success", "name": "Install dependencies, Playwright and Chromium (shared setup)", "number": 10, "status": "completed"}, {"conclusion": "success", "name": "Run supabase/setup-cli@v2", "number": 11, "status": "completed"}, {"conclusion": "failure", "name": "Start the disposable local Supabase stack (migrations from this commit)", "number": 12, "status": "completed"}, {"conclusion": "skipped", "name": "Record this run's stack identity", "number": 13, "status": "completed"}, {"conclusion": "skipped", "name": "Build and serve this commit's app on the local origin", "number": 14, "status": "completed"}, {"conclusion": "skipped", "name": "Propose deletion on THIS stack only (the run's disposable grant; completion stays off)", "number": 15, "status": "completed"}, {"conclusion": "skipped", "name": "Serve this commit's Edge functions locally", "number": 16, "status": "completed"}, {"conclusion": "skipped", "name": "Confirm deletion through THIS stack's served worker (payments off), then require it live", "number": 17, "status": "completed"}, {"conclusion": "skipped", "name": "Run both deletion journeys (J1.f, J7.d) against the local stack", "number": 18, "status": "completed"}, {"conclusion": "success", "name": "Verify no Stripe test fixture remains", "number": 19, "status": "completed"}, {"conclusion": "success", "name": "Tear down the local stack", "number": 20, "status": "completed"}, {"conclusion": "failure", "name": "Prove the disposable stack was destroyed", "number": 21, "status": "completed"}, {"conclusion": "failure", "name": "Score J1.f and J7.d", "number": 22, "status": "completed"}, {"conclusion": "success", "name": "Summarize", "number": 23, "status": "completed"}, {"conclusion": "success", "name": "Run actions/upload-artifact@v4", "number": 24, "status": "completed"}, {"conclusion": "success", "name": "Decide whether the next nightly leg may start (shared next_safe proof)", "number": 25, "status": "completed"}, {"conclusion": "success", "name": "Post Run supabase/setup-cli@v2", "number": 47, "status": "completed"}, {"conclusion": "success", "name": "Post Install dependencies, Playwright and Chromium (shared setup)", "number": 48, "status": "completed"}, {"conclusion": "skipped", "name": "Post Run actions/setup-node@v6", "number": 49, "status": "completed"}, {"conclusion": "success", "name": "Post Run actions/checkout@v6", "number": 50, "status": "completed"}, {"conclusion": "success", "name": "Complete job", "number": 51, "status": "completed"}]});
const clone = (o) => JSON.parse(JSON.stringify(o));
const line = (o) => `${JSON.stringify(o)}\n`;
const stamp = (lines) => lines.map((l, i) => `2026-12-25T00:22:06.${String(2386134 + i).padStart(7, '0')}Z ${l}`).join('\n');
const LOG = stamp(['##[group]Run cat', ...M.RECEIPT_BYTES.slice(0, -1).split('\n'), `${M.RECEIPT_SHA256}  account-deletion-combined.json`, '##[error]NOT_PROVEN']);

function state(extra = {}) {
    return gitStore({ [`occurrence/${KEY}.json`]: line(M.CLAIM), [`cleanup/${KEY}.json`]: M.CLEANUP_BASE_BYTES, ...extra });
}
function withJob(s, job = JOB) {
    return async (method, endpoint, body) => (method === 'GET' && endpoint === `/repos/relativityE/speaksharp/actions/jobs/${T.jobId}`
        ? clone(job) : s.api(method, endpoint, body));
}
const env = (s, over = {}) => ({ GITHUB_RUN_ID: '51790000001', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA, GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'relativityE/speaksharp', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_PROTECTED: 'true',
    NIGHTLY_SANDBOX_RECOVERY_ACK: `NIGHTLY-SANDBOX-START-RECOVERY@${over.GITHUB_SHA ?? SHA}`,
    NIGHTLY_CLEANUP_BASELINE_COMMIT: s.base, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-25', ...over });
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
    assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-25', files: s.files() }).reason, 'nightly-prior-cleanup-unproven');
    const r = await go(s);
    assert.deepEqual({ written: r.written, records: r.records, admission: r.admission }, { written: true, records: 'confirmed', admission: 'admitted' });
    assert.deepEqual(r.paths, [`recovery/${KEY}/J1.f.json`, `recovery/${KEY}/J7.d.json`]);
    assert.equal(s.calls.filter(c => c.method === 'PATCH').length, 1);
    for (const leg of T.legs) {
        const rec = JSON.parse(s.text(`recovery/${KEY}/${leg}.json`));
        assert.deepEqual({ leg: rec.leg, outcome: rec.outcome, runId: rec.runId, slot: rec.slot, recovery: rec.recovery },
            { leg, outcome: 'cleared', runId: T.runId, slot: T.slot, recovery: { runId: '51790000001', attempt: 1, sha: SHA } });
        assert.equal(rec.evidence.kind, 'sandbox-stack-start-failed-before-any-journey');
    }
    assert.equal(s.text(`cleanup/${KEY}.json`), M.CLEANUP_BASE_BYTES, 'the immutable cleanup record is never rewritten');
});

test('negative: a second use refuses with zero writes, and so does any recovery file already under this key', async () => {
    const s = state();
    await go(s);
    const before = s.writes();
    assert.equal((await go(s, { over: { GITHUB_RUN_ID: '51790000002' } })).reason, 'sandbox-recovery-already-written');
    assert.equal(s.writes(), before);
    const one = state({ [`recovery/${KEY}/J1.f.json`]: line({ schema: 'speaksharp-nightly-recovery/v1' }) });
    assert.equal((await go(one)).reason, 'sandbox-recovery-already-written');
    assert.equal(one.writes(), 0);
});

test('negative: any other run, attempt, commit or job record refuses before any write', async () => {
    const cases = [
        ['another run', { ...JOB, run_id: 51690450754 }],
        ['another attempt', { ...JOB, run_attempt: 2 }],
        ['another commit', { ...JOB, head_sha: 'a'.repeat(40) }],
        ['another job id', { ...JOB, id: 159795514128 }],
        ['another job name', { ...JOB, name: 'sandbox-j2 / billing conversion (local stack, test mode)' }],
        ['a job that succeeded', { ...JOB, conclusion: 'success' }],
        ['a job still running', { ...JOB, status: 'in_progress' }],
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
    const unstopped = clone(JOB); unstopped.steps.find(st => st.name === 'Tear down the local stack').conclusion = 'failure';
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
    const recovery = { runId: '51790000001', attempt: 1, sha: SHA };
    assert.equal(M.buildSandboxStartRecords({ claim: { ...M.CLAIM, runId: '51690450754' }, recovery }), null);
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
