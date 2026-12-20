'use strict';
/**
 * READ-ONLY lookup of the temporary account of ONE pinned run of the Private recording proof
 * (.github/workflows/specialized-release-proofs.yml, job private-recording-proof).
 *
 * That proof deletes its own account. If GitHub ends the job outright, the account may remain, and neither the nightly
 * inventory (it needs a nightly slot claim) nor the interrupted-run recovery (it refuses this workflow) can look for it. This
 * answers one question, "is an account of that exact run still there?", and nothing else: it authorizes no deletion, writes
 * nothing and gives no identity.
 *
 * Runs only through the existing inventory entry point (nightly-run-inventory.live.spec.ts), and only while the reviewed
 * constant below names a run. With no target every function here refuses, and that entry point does its nightly inventory
 * exactly as before. No dispatch input selects a run.
 *
 * Two steps, so the process that holds the Production credential never holds a GitHub token:
 *   1. the workflow's claim step checks on GitHub that the pinned run is that workflow, on main, at the pinned commit, that the
 *      pinned attempt is also the latest one, that it has ended, and that the proof job itself ran in it (the workflow has
 *      other modes, which make no such account); it leaves one receipt bound to this run and commit;
 *   2. the entry point rechecks the receipt before it creates a client, reads the complete account listing and counts.
 *
 * An account is OWNED only when its address AND its server-written binding both name the pinned run. A match by address
 * alone (the job ended before the binding was written) is a possible orphan: useful to find it, never proof of ownership.
 */
const { gitCredentialVerdict } = require('./nightly-run-inventory-claim.cjs');

/** Null: no run is pinned, so nothing can be looked up. Shape: { runId, attempt: 1, sourceSha }. Pinned only by a reviewed change. */
const PRIVATE_PROOF_LOOKUP_TARGET = null;

const REPO = 'relativityE/speaksharp';
const WORKFLOW_PATH = '.github/workflows/specialized-release-proofs.yml';
const PROOF_JOB = 'private-recording-proof';
const LABEL = 'private-proof';
const RECEIPT = 'speaksharp-private-proof-lookup/v1';
const MAX_RECEIPT_BYTES = 4096;
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const ENDED = new Set(['success', 'failure', 'cancelled', 'timed_out', 'startup_failure']);
const JOB_ENDED = new Set(['success', 'failure', 'cancelled', 'timed_out']);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v) => Object.keys(v).sort().join();
const no = (reason) => ({ ok: false, reason });

/** A complete pin and nothing else. Only attempt 1: a re-run of the proof is never the approved run. */
const targetOk = (t) => plain(t) && keys(t) === 'attempt,runId,sourceSha' && RUN.test(t.runId ?? '') && t.attempt === 1 && SHA.test(t.sourceSha ?? '');
const boundRun = (run) => plain(run) && RUN.test(run.runId ?? '') && run.attempt === '1' && SHA.test(run.sha ?? '');

/** The binding the proof's account carries (runBinding.ts), written by the service role only. Null without a valid target. */
function proofBinding(target) {
    return targetOk(target) ? { repository: REPO, workflow: `${REPO}/${WORKFLOW_PATH}@refs/heads/main`, runId: target.runId,
        runAttempt: String(target.attempt), role: 'rwt-journey' } : null;
}

/** The pinned attempt's complete job list holds the proof job exactly once, and that job got a runner, started a step and ended. */
function proofJobVerdict(list, target) {
    if (!plain(list) || !Array.isArray(list.jobs) || !list.jobs.every(plain) || list.total_count !== list.jobs.length) return no('lookup_job_unreadable');
    const named = list.jobs.filter((job) => job.name === PROOF_JOB);
    if (named.length !== 1) return no(named.length === 0 ? 'lookup_job_missing' : 'lookup_job_ambiguous');
    const [job] = named;
    if (String(job.run_id) !== target.runId || job.run_attempt !== target.attempt || job.head_sha !== target.sourceSha) return no('lookup_job_mismatch');
    const ran = Number.isSafeInteger(job.runner_id) && job.runner_id > 0 && Array.isArray(job.steps) && job.steps.length > 0;
    return job.status === 'completed' && JOB_ENDED.has(job.conclusion) && ran ? { ok: true } : no('lookup_job_not_run');
}

/**
 * GitHub's own record of the pinned attempt AND of the run's latest attempt: the exact workflow, commit and an ended state.
 * Then the pinned attempt's jobs: the same workflow has other modes, and only the proof job makes the account.
 */
async function verifyProofRun({ fetchImpl = fetch, token, target = PRIVATE_PROOF_LOOKUP_TARGET } = {}) {
    if (!targetOk(target)) return no('lookup_no_target');
    if (typeof token !== 'string' || token === '') return no('lookup_token_missing');
    const read = async (suffix) => {
        const response = await fetchImpl(`https://api.github.com/repos/${REPO}/actions/runs/${target.runId}${suffix}`,
            { redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` } });
        if (response?.status !== 200) throw new Error('unreadable');
        return response.json();
    };
    for (const suffix of [`/attempts/${target.attempt}`, '']) {
        let run;
        try { run = await read(suffix); } catch { return no('lookup_run_unreadable'); }
        if (!plain(run) || String(run.id) !== target.runId || run.run_attempt !== target.attempt || run.repository?.full_name !== REPO ||
            run.head_repository?.full_name !== REPO || run.path !== WORKFLOW_PATH || run.event !== 'workflow_dispatch' ||
            run.head_branch !== 'main' || run.head_sha !== target.sourceSha) return no('lookup_run_mismatch');
        if (run.status !== 'completed' || !ENDED.has(run.conclusion)) return no('lookup_run_not_ended');
    }
    try { return proofJobVerdict(await read(`/attempts/${target.attempt}/jobs?per_page=100`), target); } catch { return no('lookup_job_unreadable'); }
}

/** The claim step: no persisted git credential, then the GitHub check, then one receipt. Anything short of that writes nothing. */
async function runLookupPreflight({ env = process.env, argv = process.argv.slice(2), fetchImpl = fetch, fs = require('node:fs'), execFileSync,
    target = PRIVATE_PROOF_LOOKUP_TARGET } = {}) {
    const [file, ...rest] = argv;
    if (typeof file !== 'string' || file === '' || rest.length !== 0) return no('lookup_usage');
    if (!targetOk(target)) return no('lookup_no_target');
    const run = { runId: env.GITHUB_RUN_ID ?? '', attempt: env.GITHUB_RUN_ATTEMPT ?? '', sha: env.GITHUB_SHA ?? '' };
    if (!boundRun(run) || run.runId === target.runId) return no('lookup_run_unbound');
    const git = gitCredentialVerdict(execFileSync);
    if (!git.ok) return git;
    const verified = await verifyProofRun({ fetchImpl, token: env.INVENTORY_CLAIM_GITHUB_TOKEN, target });
    if (!verified.ok) return verified;
    try {
        fs.writeFileSync(file, `${JSON.stringify({ schema: RECEIPT, run, target })}\n`, { flag: 'wx', mode: 0o600 });
    } catch {
        return no('lookup_receipt_write');
    }
    return { ok: true, reason: 'lookup_verified' };
}

/** Pure: the receipt is exactly this run's, first attempt and commit, and names exactly the pinned target. */
function verifyLookupReceipt(text, run, target = PRIVATE_PROOF_LOOKUP_TARGET) {
    if (!targetOk(target)) return no('lookup_no_target');
    if (typeof text !== 'string' || text === '') return no('lookup_receipt_missing');
    if (text.length > MAX_RECEIPT_BYTES) return no('lookup_receipt_shape');
    let receipt;
    try { receipt = JSON.parse(text); } catch { return no('lookup_receipt_shape'); }
    if (!plain(receipt) || keys(receipt) !== 'run,schema,target' || receipt.schema !== RECEIPT || !plain(receipt.run) ||
        keys(receipt.run) !== 'attempt,runId,sha' || !targetOk(receipt.target)) return no('lookup_receipt_shape');
    if (!boundRun(run) || receipt.run.runId !== run.runId || receipt.run.attempt !== run.attempt || receipt.run.sha !== run.sha) return no('lookup_receipt_unbound');
    return receipt.target.runId === target.runId && receipt.target.sourceSha === target.sourceSha ? { ok: true } : no('lookup_receipt_unbound');
}

/**
 * Pure: what a listing shows of the pinned run. `owned`: its address and the exact binding. `addressOnly`: the address names the
 * run but carries no binding at all. `conflicting`: anything else that names the run (a partial or other binding, another
 * label, the same id or address listed twice). Only a complete listing can say NONE_FOUND.
 */
function lookupProofAccounts({ users, complete, target = PRIVATE_PROOF_LOOKUP_TARGET }) {
    const counts = { scanned: Array.isArray(users) ? users.length : 0, owned: 0, addressOnly: 0, conflicting: 0 };
    const report = (status) => ({ status, runId: targetOk(target) ? target.runId : '', attempt: targetOk(target) ? target.attempt : 0, ...counts });
    const binding = proofBinding(target);
    if (!binding) return report('HOLD_NO_TARGET');
    if (complete !== true || !Array.isArray(users) || !users.every(plain)) return report('UNREADABLE');
    const address = new RegExp(`^rwt-journey-${LABEL}-\\d{13}-${target.runId}$`);
    const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : '');
    const times = (pick) => users.reduce((m, u) => m.set(pick(u), (m.get(pick(u)) ?? 0) + 1), new Map());
    const ids = times((u) => lower(u.id)), emails = times((u) => lower(u.email));
    for (const user of users) {
        const email = lower(user.email), local = email.split('@')[0];
        const meta = plain(user.app_metadata) ? user.app_metadata : {};
        const raw = meta.ct_run;
        const marked = local.endsWith(`-${target.runId}`);
        if (!marked && !(plain(raw) && String(raw.runId ?? '') === target.runId)) continue;
        const exact = plain(raw) && keys(raw) === keys(binding) && Object.keys(binding).every((k) => raw[k] === binding[k]);
        const single = ids.get(lower(user.id)) === 1 && lower(user.id) !== '' && emails.get(email) === 1;
        if (!address.test(local) || !single) counts.conflicting += 1;
        else if (exact) counts.owned += 1;
        else if (raw === undefined) counts.addressOnly += 1;
        else counts.conflicting += 1;
    }
    const found = counts.owned + counts.addressOnly + counts.conflicting;
    if (found === 0) return report('NONE_FOUND');
    if (found > 1 || counts.conflicting > 0) return report('HOLD_AMBIGUOUS');
    return report(counts.owned === 1 ? 'ONE_OWNED' : 'HOLD_POSSIBLE_ORPHAN');
}

/** Passes only when no account of the run remains. Every other outcome is honest and fails the run, so nothing reads as clear. */
function lookupVerdict(report) {
    const clear = report?.status === 'NONE_FOUND' && report.owned === 0 && report.addressOnly === 0 && report.conflicting === 0;
    return clear ? { ok: true, message: 'no account of the pinned proof run remains; other tables were not read' }
        : { ok: false, message: `${report?.status ?? 'UNREADABLE'}: nothing was changed; a removal needs its own review and approval` };
}

/** The one content-safe line: public run ids, counts and a status. */
const lookupReportLine = (report, producedBy) => `PRIVATE_PROOF_LOOKUP ${JSON.stringify({ schema: RECEIPT,
    lookup: { runId: String(producedBy?.runId ?? ''), attempt: String(producedBy?.attempt ?? ''), sha: String(producedBy?.sha ?? '') }, report })}`;

module.exports = { PRIVATE_PROOF_LOOKUP_TARGET, proofBinding, verifyProofRun, runLookupPreflight, verifyLookupReceipt, lookupProofAccounts, lookupVerdict, lookupReportLine };
