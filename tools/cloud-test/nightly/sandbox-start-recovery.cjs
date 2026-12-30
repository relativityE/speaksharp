"use strict";
/**
 * The bound "nothing started" recovery of the two sandbox legs J1.f and J7.d of manual occurrence 2026-12-30-run-52797861259.
 *
 * That night their shared job (sandbox-deletion, job 163438758749) failed at its local stack start, before the stack's
 * identity was recorded, before the app or the Edge functions were served, before any deletion grant and before either
 * deletion journey. The CLI refused the stack's own config file (`[auth]` twice) before it created anything, and the job's
 * partial-start capture then found no container of this stack. The stop read the same file and was refused the same way, so
 * the receipt says stackStopped and stackDestroyed NOT_PROVEN. The Stripe fixture check passed. The cleanup writer therefore
 * recorded both legs `unproven`, and the prior-cleanup gate refuses every later nightly until a bound recovery clears them
 * (prior-cleanup-gate.cjs).
 *
 * This is not an account deletion and does not treat the old run as a pass. It writes, once, the two recovery records
 * `recovery/<key>/J1.f.json` and `recovery/<key>/J7.d.json`, and only when ALL of these hold:
 *   - the state ref's claim and cleanup record are exactly the pinned ones (the cleanup bytes by SHA-256), with J1.f and
 *     J7.d `unproven` and no recovery file under this key yet (a second use refuses);
 *   - GitHub's own record of the pinned job shows this run, attempt 1, this source commit, and the exact step contract
 *     below: the stack start and the stop failed, every step that could create anything was skipped, and the Stripe check
 *     and the residue check succeeded;
 *   - the job ran on the pinned GitHub-hosted machine and has finished: GitHub retires that machine when its job ends, and the
 *     stack was local to it (every address on loopback, no other Docker host), so nothing of it can remain;
 *   - that job's own log holds the pinned combined receipt bytes followed by their SHA-256 line, exactly once;
 *   - that log shows why there is nothing to stop, in this order and exactly once each: the start refused by the config file,
 *     no container of this stack found, the start step's own failure line, and the stop refused by the same config file.
 * The records say 'ephemeral sandbox retired before journey'. They never say the stack was stopped or destroyed.
 * The target, the step contract and every pinned byte are reviewed constants, never dispatch inputs. No database, Auth,
 * Stripe or browser access. The writer job holds only its own token (contents: write, actions: read).
 */
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { occurrenceKey } = require('./occurrence-key.cjs');
const { readPriorCleanupFiles } = require('./prior-cleanup-read.cjs');
const { priorCleanupAdmission } = require('./prior-cleanup-gate.cjs');

const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const REPO = 'relativityE/speaksharp';
const GIT = `/repos/${REPO}/git`;
const STATE_REF = 'refs/heads/nightly-regression-state';
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const SANDBOX_START_RECOVERY_TARGET = Object.freeze({
    slot: '2026-12-30T03:00:00Z', runId: '52797861259', attempt: 1, manual: true,
    sourceSha: '001c6f3c786733af3be5315a3ac43a065f0cf8ac', servedSha: '001c6f3c786733af3be5315a3ac43a065f0cf8ac',
    legs: Object.freeze(['J1.f', 'J7.d']),
    jobId: 163438758749,
    jobName: 'sandbox-deletion / account deletion J1.f + J7.d (local stack, test mode)',
    /** The GitHub-hosted machine that ran it, and when the job ended (GitHub's own job record). */
    labels: Object.freeze(['ubuntu-24.04']), runnerGroupId: 0, runnerGroupName: 'GitHub Actions', runnerName: 'GitHub Actions 1000212035',
    completedAt: '2026-12-30T17:21:49Z',
});

/** The claim exactly as stored on the state ref. */
const CLAIM = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-30T03:00:00Z', runId: '52797861259', attempt: 1,
    sourceSha: '001c6f3c786733af3be5315a3ac43a065f0cf8ac', servedSha: '001c6f3c786733af3be5315a3ac43a065f0cf8ac',
    policyDigest: 'faab848e6ebcc5bd7f06c074b8c214fad24fc8b42b590ac5fa647f780d724e2b' });

/** The cleanup writer's record for this occurrence, byte for byte as stored (final LF included). J1.f and J7.d unproven. */
const CLEANUP_BASE_BYTES = "{\"schema\":\"speaksharp-nightly-cleanup/v1\",\"slot\":\"2026-12-30T03:00:00Z\",\"runId\":\"52797861259\",\"attempt\":1,\"sourceSha\":\"001c6f3c786733af3be5315a3ac43a065f0cf8ac\",\"servedSha\":\"001c6f3c786733af3be5315a3ac43a065f0cf8ac\",\"legs\":{\"J1.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.d\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.e\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.f\":{\"mayHaveLaunched\":true,\"cleanup\":\"unproven\"},\"J2\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J3.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J3.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J4.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J4.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J5.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J5.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J5.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J6\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.d\":{\"mayHaveLaunched\":true,\"cleanup\":\"unproven\"},\"J8.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J8.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J8.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J9.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"}}}\n";
const CLEANUP_BASE_SHA256 = 'd9e800ff8874014387cd09c07e2cd6e7854656ec4cb1ee85aa96e41c5c08ba8e';

/** The job's own combined receipt as it printed it (`cat account-deletion-combined.json`), and the SHA-256 line it printed next. */
const RECEIPT_BYTES = "{\n  \"schema\": \"account-deletion-combined/v1\",\n  \"release\": \"001c6f3c786733af3be5315a3ac43a065f0cf8ac\",\n  \"stackRun\": \"billing-local-stack-52797861259-1\",\n  \"stackStopped\": \"NOT_PROVEN\",\n  \"stackDestroyed\": \"NOT_PROVEN\",\n  \"stripeFixturesRemoved\": \"PASSED\",\n  \"legs\": {\n    \"J1.f\": \"NOT_PROVEN\",\n    \"J7.d\": \"NOT_PROVEN\"\n  },\n  \"accountRemoval\": \"SCORED_FROM_PRE_TEARDOWN_DELETION_ONLY\",\n  \"resignupProof\": \"NOT_PROVEN\",\n  \"defects\": {\n    \"run\": [\n      \"journey_step_failed\",\n      \"receipt_shape\",\n      \"receipt_schema\",\n      \"stripe_mode\",\n      \"release_mismatch\",\n      \"stack_run_mismatch\",\n      \"account_count\",\n      \"destruction_proof_missing\"\n    ],\n    \"J1.f\": [\n      \"leg_account_count\"\n    ],\n    \"J7.d\": [\n      \"leg_account_count\"\n    ]\n  },\n  \"result\": \"NOT_PROVEN\"\n}\n";
const RECEIPT_SHA256 = 'e76d19be20ab8511a22a067f2d2449ad80bb92f2e9f3b6c2098d395edfe906dd';

/**
 * The job's step contract at the pinned commit (billing-local-stack-journey.yml, job `deletion`): each named step must be
 * present exactly once with exactly this conclusion. Everything that could record an identity, serve the app or the Edge
 * functions, open a deletion grant or run a journey is `skipped`. A journey step that ran in any form refuses.
 */
const STEP_CONTRACT = Object.freeze([
    ['Prove the exact nightly TEST lane before exposing any Stripe key', 'success'],
    ['Refuse an unacknowledged or inexact dispatch', 'success'],
    ['Stripe account check and checkout-session headroom (before anything is created)', 'success'],
    ['Start the disposable local Supabase stack (migrations from this commit)', 'failure'],
    ["Record this run's stack identity", 'skipped'],
    ["Build and serve this commit's app on the local origin", 'skipped'],
    ["Propose deletion on THIS stack only (the run's disposable grant; completion stays off)", 'skipped'],
    ["Serve this commit's Edge functions locally", 'skipped'],
    ["Confirm deletion through THIS stack's served worker (payments off), then require it live", 'skipped'],
    ['Run both deletion journeys (J1.f, J7.d) against the local stack', 'skipped'],
    ['Verify no Stripe test fixture remains', 'success'],
    ['Tear down the local stack', 'failure'],
    ['Prove the disposable stack was destroyed', 'skipped'],
].map(Object.freeze));

/** GitHub's job record matches the pinned job, run, attempt, commit and step contract. */
function jobMatches(job, target = SANDBOX_START_RECOVERY_TARGET) {
    if (job === null || typeof job !== 'object' || job.id !== target.jobId || job.name !== target.jobName ||
        String(job.run_id) !== target.runId || job.run_attempt !== target.attempt || job.head_sha !== target.sourceSha ||
        job.status !== 'completed' || job.conclusion !== 'failure' || !Array.isArray(job.steps)) return false;
    if (!isDeepStrictEqual(job.labels, [...target.labels]) || job.runner_group_id !== target.runnerGroupId ||
        job.runner_group_name !== target.runnerGroupName || job.runner_name !== target.runnerName || job.completed_at !== target.completedAt) return false;
    for (const [name, conclusion] of STEP_CONTRACT) {
        const found = job.steps.filter(s => s?.name === name);
        if (found.length !== 1 || found[0].status !== 'completed' || found[0].conclusion !== conclusion) return false;
    }
    return true;
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /;

/**
 * The pinned receipt, found in the job's own log: its exact lines (timestamps removed), immediately followed by the SHA-256
 * line the job printed, exactly once in the log. Anything else is false.
 */
function logHoldsReceipt(log) {
    if (typeof log !== 'string' || log.length === 0 || sha256(RECEIPT_BYTES) !== RECEIPT_SHA256) return false;
    const lines = log.split(/\r?\n/).map(l => l.replace(STAMP, ''));
    const want = RECEIPT_BYTES.slice(0, -1).split('\n');
    const shaLine = `${RECEIPT_SHA256}  account-deletion-combined.json`;
    const at = lines.map((l, i) => (l === shaLine ? i : -1)).filter(i => i >= 0);
    if (at.length !== 1) return false;
    const start = at[0] - want.length;
    return start >= 0 && isDeepStrictEqual(lines.slice(start, at[0]), want);
}

const CONFIG_REFUSED = 'failed to merge file config: While parsing config: toml: table auth already exists';
/** What stands in for `stackStopped: PASSED`: the config refused the start, no container existed, then the same config refused the stop. */
const NOTHING_CREATED = Object.freeze([CONFIG_REFUSED, 'LOCAL_STACK:container_selector_matched_nothing',
    '##[error]The disposable stack did not start (local-stack-start exit 1).', CONFIG_REFUSED]);

/** Those lines, and only those, in that order: no other start, capture or stop outcome is anywhere in the log. */
function logShowsNothingCreated(log) {
    if (typeof log !== 'string') return false;
    const seen = log.split(/\r?\n/).map(l => l.replace(STAMP, '')).filter(l => l.startsWith('LOCAL_STACK:') || l.startsWith('failed to ')
        || l.startsWith('##[error]The disposable stack'));
    return isDeepStrictEqual(seen, [...NOTHING_CREATED]);
}

/** The stack's own addresses as the job's steps printed them: all on this machine. */
const LOOPBACK = Object.freeze({ LOCAL_API_URL: 'http://127.0.0.1:54321', LOCAL_APP_URL: 'http://localhost:5173', LOCAL_MAIL_URL: 'http://127.0.0.1:54324' });

/** A GitHub-hosted machine, every stack address on loopback each time it is printed, and no other Docker host named anywhere. */
function logShowsHostedLocalOnly(log) {
    if (typeof log !== 'string' || /DOCKER_HOST|DOCKER_CONTEXT/.test(log)) return false;
    const lines = log.split(/\r?\n/).map(l => l.replace(STAMP, ''));
    if (lines.filter(l => l === 'Hosted Compute Agent').length !== 1) return false;
    return Object.entries(LOOPBACK).every(([name, url]) => {
        const printed = lines.filter(l => l.startsWith(`  ${name}: `));
        return printed.length > 0 && printed.every(l => l === `  ${name}: ${url}`);
    });
}

/** The receipt itself says what the steps say: stop not proven, Stripe clean, both legs not proven, this release and run. */
function receiptIsNothingStarted(target = SANDBOX_START_RECOVERY_TARGET) {
    let r;
    try { r = JSON.parse(RECEIPT_BYTES); } catch { return false; }
    return sha256(RECEIPT_BYTES) === RECEIPT_SHA256 && r?.schema === 'account-deletion-combined/v1' && r.release === target.sourceSha &&
        r.stackRun === `billing-local-stack-${target.runId}-${target.attempt}` && r.stackStopped === 'NOT_PROVEN' &&
        r.stripeFixturesRemoved === 'PASSED' && r.stackDestroyed === 'NOT_PROVEN' && r.result === 'NOT_PROVEN' &&
        target.legs.every(leg => r.legs?.[leg] === 'NOT_PROVEN') &&
        Array.isArray(r.defects?.run) && r.defects.run.includes('journey_step_failed') && r.defects.run.includes('destruction_proof_missing');
}

/** One record per leg, in the exact shape the prior-cleanup gate clears, with this writer's own provenance. */
function buildSandboxStartRecords({ claim, recovery, target = SANDBOX_START_RECOVERY_TARGET } = {}) {
    if (!isDeepStrictEqual(claim, CLAIM) || claim.slot !== target.slot || claim.runId !== target.runId ||
        claim.sourceSha !== target.sourceSha || claim.servedSha !== target.servedSha) return null;
    if (!RUN.test(recovery?.runId ?? '') || recovery.runId === target.runId || recovery.attempt !== 1 || !SHA.test(recovery.sha ?? ''))
        return null;
    if (!receiptIsNothingStarted(target)) return null;
    return target.legs.map(leg => ({ schema: 'speaksharp-nightly-recovery/v1', slot: claim.slot, runId: claim.runId,
        attempt: claim.attempt, sourceSha: claim.sourceSha, servedSha: claim.servedSha, leg, outcome: 'cleared',
        evidence: { kind: 'ephemeral-sandbox-retired-before-journey', jobId: target.jobId, receiptSha256: RECEIPT_SHA256,
            stripeFixturesRemoved: 'PASSED', stackStart: 'config-refused-no-container', stackStopped: 'NOT_PROVEN', stackDestroyed: 'NOT_PROVEN',
            runner: { name: target.runnerName, group: target.runnerGroupName, jobCompletedAt: target.completedAt } },
        recovery: { runId: recovery.runId, attempt: 1, sha: recovery.sha } }));
}

async function blobText(api, item) {
    if (item?.type !== 'blob' || !SHA.test(item.sha ?? '')) return null;
    const b = await api('GET', `${GIT}/blobs/${item.sha}`);
    if (b?.sha !== item.sha || b.encoding !== 'base64' || typeof b.content !== 'string') return null;
    return Buffer.from(b.content, 'base64').toString('utf8');
}

/**
 * Writes both records once, in ONE non-forced commit on the state head it read (compare-and-swap), then reads the ref
 * back. Refuses unless the claim and cleanup bytes are exactly the pins and no recovery file exists under this key.
 */
async function writeSandboxStartRecords({ records, api, target = SANDBOX_START_RECOVERY_TARGET } = {}) {
    const no = (reason) => ({ written: false, reason });
    const key = occurrenceKey({ slot: target.slot, runId: target.runId, manual: target.manual });
    if (typeof api !== 'function' || key === null || !Array.isArray(records) || records.length !== target.legs.length ||
        !records.every((r, i) => r?.leg === target.legs[i] && r.outcome === 'cleared' && r.runId === target.runId))
        return no('sandbox-recovery-records-unbound');
    if (sha256(CLEANUP_BASE_BYTES) !== CLEANUP_BASE_SHA256) return no('sandbox-recovery-base-unpinned');
    let refUpdateSent = false;
    try {
        const head = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        const old = head?.object?.sha;
        if (head?.ref !== STATE_REF || head.object?.type !== 'commit' || !SHA.test(old ?? '')) return no('nightly-state-ref-unverified');
        const parent = await api('GET', `${GIT}/commits/${old}`);
        const oldTree = parent?.tree?.sha;
        if (parent?.sha !== old || !SHA.test(oldTree ?? '')) return no('nightly-state-head-mismatch');
        const listed = await api('GET', `${GIT}/trees/${oldTree}?recursive=1`);
        if (listed?.sha !== oldTree || listed.truncated !== false || !Array.isArray(listed.tree)) return no('nightly-state-tree-unverified');
        // Once only: any recovery file under this key, for any leg, refuses.
        if (listed.tree.some(item => typeof item?.path === 'string' && item.path.startsWith(`recovery/${key}/`)))
            return no('sandbox-recovery-already-written');
        const at = (path) => listed.tree.find(item => item?.path === path);
        let stored;
        try { stored = JSON.parse(await blobText(api, at(`occurrence/${key}.json`)) ?? ''); } catch { return no('sandbox-recovery-claim-missing'); }
        if (!isDeepStrictEqual(stored, CLAIM)) return no('sandbox-recovery-claim-mismatch');
        if (await blobText(api, at(`cleanup/${key}.json`)) !== CLEANUP_BASE_BYTES) return no('sandbox-recovery-base-differs');
        const writes = records.map(r => ({ path: `recovery/${key}/${r.leg}.json`, mode: '100644', type: 'blob', content: `${JSON.stringify(r)}\n` }));
        const tree = await api('POST', `${GIT}/trees`, { base_tree: oldTree, tree: writes });
        if (!SHA.test(tree?.sha ?? '') || tree.sha === oldTree) return no('nightly-state-new-tree-unverified');
        const commit = await api('POST', `${GIT}/commits`, { message: `Record nightly sandbox start recovery ${target.slot} ${target.legs.join(' ')}`,
            tree: tree.sha, parents: [old] });
        if (!SHA.test(commit?.sha ?? '') || commit.tree?.sha !== tree.sha || !Array.isArray(commit.parents) ||
            commit.parents.length !== 1 || commit.parents[0]?.sha !== old) return no('nightly-state-commit-unverified');
        refUpdateSent = true;
        await api('PATCH', `${GIT}/refs/heads/nightly-regression-state`, { sha: commit.sha, force: false });
        const back = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        if (back?.ref !== STATE_REF || back.object?.sha !== commit.sha) return { written: 'unconfirmed', reason: 'sandbox-recovery-write-unconfirmed' };
        return { written: true, stateCommit: commit.sha, paths: writes.map(w => w.path) };
    } catch {
        return refUpdateSent ? { written: 'unconfirmed', reason: 'sandbox-recovery-write-unconfirmed' } : no('sandbox-recovery-not-confirmed');
    }
}

/**
 * The writer job: this repository, a manual dispatch, protected main, attempt 1, the exact-commit acknowledgement, the real
 * configured baseline. Reads the state, the job
 * record and the job log; writes both records once; re-reads and reports whether the unchanged gate now admits.
 */
async function run(env = process.env, { api, readJobLog, target = SANDBOX_START_RECOVERY_TARGET } = {}) {
    const no = (reason) => ({ written: false, reason });
    if (env.GITHUB_RUN_ATTEMPT !== '1' || !RUN.test(env.GITHUB_RUN_ID ?? '') || env.GITHUB_RUN_ID === target.runId || !SHA.test(env.GITHUB_SHA ?? ''))
        return no('sandbox-recovery-attempt-invalid');
    // The issuer's own guard, mirrored: this repository, a manual dispatch, protected main, the exact-commit acknowledgement.
    if (env.GITHUB_REPOSITORY !== REPO || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
        env.GITHUB_REF_PROTECTED !== 'true' || env.NIGHTLY_SANDBOX_RECOVERY_ACK !== `NIGHTLY-SANDBOX-START-RECOVERY@${env.GITHUB_SHA}`)
        return no('sandbox-recovery-unauthorized');
    if (typeof api !== 'function' || typeof readJobLog !== 'function') return no('sandbox-recovery-unbound');
    const baseline = { baselineCommit: env.NIGHTLY_CLEANUP_BASELINE_COMMIT, baselineDate: env.NIGHTLY_CLEANUP_BASELINE_DATE };
    try {
        const before = await readPriorCleanupFiles({ api, ...baseline });
        if (!before.read) return no(before.reason);
        const key = occurrenceKey({ slot: target.slot, runId: target.runId, manual: target.manual });
        const cleanup = before.files[`cleanup/${key}.json`];
        if (!isDeepStrictEqual(before.files[`occurrence/${key}.json`], CLAIM)) return no('sandbox-recovery-claim-mismatch');
        if (!isDeepStrictEqual(cleanup, JSON.parse(CLEANUP_BASE_BYTES)) ||
            !target.legs.every(leg => cleanup.legs[leg]?.cleanup === 'unproven' && cleanup.legs[leg]?.mayHaveLaunched === true))
            return no('sandbox-recovery-base-differs');
        const job = await api('GET', `/repos/${REPO}/actions/jobs/${target.jobId}`);
        if (!jobMatches(job, target)) return no('sandbox-recovery-job-contract-not-met');
        const log = await readJobLog(target.jobId);
        if (!logHoldsReceipt(log)) return no('sandbox-recovery-receipt-not-in-log');
        if (!logShowsNothingCreated(log)) return no('sandbox-recovery-nothing-created-not-in-log');
        if (!logShowsHostedLocalOnly(log)) return no('sandbox-recovery-hosted-local-only-not-in-log');
        const records = buildSandboxStartRecords({ claim: CLAIM, target, recovery: { runId: env.GITHUB_RUN_ID, attempt: 1, sha: env.GITHUB_SHA } });
        if (!records) return no('sandbox-recovery-records-unbuildable');
        const written = await writeSandboxStartRecords({ records, api, target });
        if (written.written !== true) return written;
        const after = await readPriorCleanupFiles({ api, ...baseline });
        if (!after.read) return { ...written, records: 'unverified', admission: after.reason };
        const stored = target.legs.every((leg, i) => isDeepStrictEqual(after.files[`recovery/${key}/${leg}.json`], records[i]));
        if (!stored) return { ...written, records: 'unverified', admission: 'sandbox-recovery-readback-incomplete' };
        const gate = priorCleanupAdmission({ baselineDate: baseline.baselineDate, files: after.files });
        return { ...written, records: 'confirmed', admission: gate.admitted ? 'admitted' : gate.reason };
    } catch {
        return no('sandbox-recovery-writer-failed');
    }
}

/** The job log, through GitHub's own redirect to its log store; bounded in size and time. */
function makeJobLogReader(token) {
    return async (jobId) => {
        const first = await fetch(`https://api.github.com/repos/${REPO}/actions/jobs/${jobId}/logs`, { redirect: 'manual',
            signal: AbortSignal.timeout(15_000), headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` } });
        const location = first.headers.get('location');
        if (first.status !== 302 || !location || !new URL(location).protocol.startsWith('https')) return null;
        const r = await fetch(location, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
        if (!r.ok) return null;
        const text = await r.text();
        return text.length <= 16 * 1024 * 1024 ? text : null;
    };
}

module.exports = { SANDBOX_START_RECOVERY_TARGET, CLAIM, CLEANUP_BASE_BYTES, CLEANUP_BASE_SHA256, RECEIPT_BYTES, RECEIPT_SHA256,
    STEP_CONTRACT, NOTHING_CREATED, jobMatches, logShowsNothingCreated, logShowsHostedLocalOnly, logHoldsReceipt, receiptIsNothingStarted, buildSandboxStartRecords, writeSandboxStartRecords, run };

if (require.main === module) {
    const { makeGh } = require('./prepare-hosted-browser-admission.cjs');
    const token = process.env.GH_TOKEN;
    run(process.env, { api: token ? makeGh(token) : undefined, readJobLog: token ? makeJobLogReader(token) : undefined }).then(r => {
        process.stdout.write(`${JSON.stringify(r)}\n`);
        // 0: both records written, read back, and the unchanged gate admits. 2: written and read back, but another night still
        // holds the gate. 78: anything else (nothing written, or unconfirmed: a person checks the state ref before anything else).
        const stored = r.written === true && r.records === 'confirmed';
        process.exitCode = stored && r.admission === 'admitted' ? 0 : stored ? 2 : 78;
    });
}
