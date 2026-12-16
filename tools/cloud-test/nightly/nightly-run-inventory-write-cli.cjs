"use strict";
/**
 * Records ONE cleared run-wide inventory of the pinned nightly occurrence on the nightly state ref (PO 12-15), as
 * `recovery/<date>/run.json`. It is run once, by an operator, under the PO's separate state-write approval.
 *
 * Inputs: the id of the rc-gates run that executed tests/live/nightly-run-inventory.live.spec.ts, and the exact reviewed
 * commit it must have run. Nothing else is trusted: the run is re-read through the API (this repository, rc-gates.yml, a
 * manual dispatch on main, first attempt, completed, with the spec step succeeding and only the diagnostic rejection failing, at exactly that commit, which is on main), the result
 * is the one receipt in that run's own Gate 3 job log (exactly that spec with no grep; the receipt names this run, attempt
 * and commit), and the slot claim and destination are re-read from the state ref. Only a CLEARED
 * report with every source read as zero builds a record (nightly-run-inventory-record.cjs); the write is the existing
 * once-only, non-forced ref update with readback. `--check` does every read and no write.
 *
 * Prints a reason code and, on success, the state commit. Never a row, an account or the log.
 */
const { NIGHTLY_RUN_INVENTORY_TARGET, buildRunInventoryRecord, claimIsInventoryTarget, targetKey, writeRunInventoryRecord } =
    require('./nightly-run-inventory-record.cjs');
const { claimKeyIn } = require('./occurrence-key.cjs');

const REPO = 'relativityE/speaksharp';
const GIT = `/repos/${REPO}/git`;
const SPEC = 'tests/live/nightly-run-inventory.live.spec.ts';
const JOB = 'Gate 3 - DAST / Running App';
// A diagnostic single-spec dispatch is never release evidence: rc-gates.yml always ends its Gate 3 job with this failing step,
// so the job and the run conclude `failure` by design. The inventory succeeded when the spec step did and nothing else failed.
const SPEC_STEP = 'Run DAST Live Gate (DIAGNOSTIC single spec — NOT a Gate 3 pass)';
const REJECT_STEP = 'Reject diagnostic run as release qualification';
const RECEIPT = 'speaksharp-nightly-run-inventory-receipt/v1';
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const MAX_LOG = 32 * 1024 * 1024;
const no = (reason) => ({ written: false, reason });

/** Pure: the Gate 3 job ran the spec step to success and its only unsuccessful step is the workflow's own diagnostic rejection. */
function diagnosticSpecSucceeded(job) {
    if (job?.conclusion !== 'failure' || !Array.isArray(job.steps) || job.steps.length === 0) return false;
    const named = (name) => job.steps.filter(s => s?.name === name);
    const [spec, reject] = [named(SPEC_STEP), named(REJECT_STEP)];
    if (spec.length !== 1 || reject.length !== 1) return false;
    if (spec[0].status !== 'completed' || spec[0].conclusion !== 'success' || reject[0].status !== 'completed' || reject[0].conclusion !== 'failure') return false;
    return job.steps.every(s => s === reject[0] || (s?.status === 'completed' && (s.conclusion === 'success' || s.conclusion === 'skipped')));
}

/** The run that produced the result, proved from the API: returns its commit and the one Gate 3 job whose spec step succeeded. */
async function verifyInventoryRun({ api, runId, sha }) {
    const run = await api('GET', `/repos/${REPO}/actions/runs/${runId}`);
    if (String(run?.id) !== runId || run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO ||
        run.path !== '.github/workflows/rc-gates.yml' || run.event !== 'workflow_dispatch' || run.head_branch !== 'main' ||
        run.status !== 'completed' || run.conclusion !== 'failure' || run.run_attempt !== 1 || !SHA.test(run.head_sha ?? '') || run.head_sha !== sha)
        return null;
    const cmp = await api('GET', `/repos/${REPO}/compare/${run.head_sha}...main`);
    if (!['ahead', 'identical'].includes(cmp?.status) || cmp.behind_by !== 0 || cmp.base_commit?.sha !== run.head_sha) return null;
    const listed = await api('GET', `/repos/${REPO}/actions/runs/${runId}/jobs?per_page=100`);
    if (!Array.isArray(listed?.jobs) || !Number.isSafeInteger(listed.total_count) || listed.total_count !== listed.jobs.length) return null;
    const jobs = listed.jobs.filter(j => j?.name === JOB);
    if (jobs.length !== 1 || !diagnosticSpecSucceeded(jobs[0]) || jobs[0].run_attempt !== 1 || jobs[0].head_sha !== run.head_sha ||
        !Number.isSafeInteger(jobs[0].id) || jobs[0].id < 1) return null;
    return { sha: run.head_sha, jobId: jobs[0].id };
}

/** The job's log as text. GitHub answers with one redirect to a signed URL; the token is never sent to that host. */
async function readJobLog({ fetchImpl, token, jobId }) {
    const first = await fetchImpl(`https://api.github.com/repos/${REPO}/actions/jobs/${jobId}/logs`,
        { redirect: 'manual', signal: AbortSignal.timeout(20_000), headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` } });
    if (first.status !== 302) return null;
    let target;
    try { target = new URL(first.headers.get('location') ?? ''); } catch { return null; }
    if (target.protocol !== 'https:' || target.username !== '' || target.password !== '') return null;
    const second = await fetchImpl(target.href, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (!second.ok) return null;
    const bytes = Buffer.from(await second.arrayBuffer());
    return bytes.length > 0 && bytes.length <= MAX_LOG ? bytes.toString('utf8') : null;
}

/**
 * Exactly one receipt, in a log that ran exactly the inventory spec with no grep, naming exactly this run, attempt and
 * commit. Anything else is no result.
 */
function reportFromLog(log, { runId, sha } = {}) {
    if (typeof log !== 'string') return null;
    const lines = log.split(/\r?\n/);
    if (lines.filter(l => l.endsWith(`spec=${SPEC} grep=<none>`)).length !== 1) return null;
    const found = lines.map(l => /NIGHTLY_RUN_INVENTORY (\{.*\})\s*$/.exec(l)).filter(Boolean);
    if (found.length !== 1) return null;
    try {
        const receipt = JSON.parse(found[0][1]);
        const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
        if (!plain(receipt) || Object.keys(receipt).sort().join() !== 'inventory,report,schema,spec' || receipt.schema !== RECEIPT ||
            receipt.spec !== SPEC || !plain(receipt.inventory) || Object.keys(receipt.inventory).sort().join() !== 'attempt,runId,sha' ||
            !RUN.test(runId ?? '') || receipt.inventory.runId !== runId || receipt.inventory.attempt !== '1' ||
            !SHA.test(sha ?? '') || receipt.inventory.sha !== sha) return null;
        return plain(receipt.report) ? receipt.report : null;
    } catch { return null; }
}

/** The pinned occurrence's claim, as stored on the state ref now. */
async function readTargetClaim({ api, target = NIGHTLY_RUN_INVENTORY_TARGET }) {
    const head = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
    const tip = head?.object?.sha;
    if (head?.ref !== 'refs/heads/nightly-regression-state' || head.object?.type !== 'commit' || !SHA.test(tip ?? '')) return null;
    const commit = await api('GET', `${GIT}/commits/${tip}`);
    if (commit?.sha !== tip || !SHA.test(commit.tree?.sha ?? '')) return null;
    const listed = await api('GET', `${GIT}/trees/${commit.tree.sha}?recursive=1`);
    if (listed?.sha !== commit.tree.sha || listed.truncated !== false || !Array.isArray(listed.tree)) return null;
    const key = claimKeyIn(listed.tree, target);
    // Manual-key control (Sam, 12-16): only the target's own key; a date-key copy of a manual claim is never read.
    if (key !== targetKey(target)) return null;
    const item = key === null ? null : listed.tree.find(i => i?.path === `occurrence/${key}.json` && i.type === 'blob');
    if (!SHA.test(item?.sha ?? '')) return null;
    const blob = await api('GET', `${GIT}/blobs/${item.sha}`);
    if (blob?.sha !== item.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') return null;
    const claim = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
    return claimIsInventoryTarget(claim, target) ? claim : null;
}

// `target` exists for the historical Dec 12 assertions only; the CLI entry never passes it, so it is the reviewed constant.
async function run({ runId, sha, check = false, api, fetchImpl, token, target = NIGHTLY_RUN_INVENTORY_TARGET } = {}) {
    if (!RUN.test(runId ?? '') || !SHA.test(sha ?? '') || runId === target.runId || typeof api !== 'function' ||
        typeof fetchImpl !== 'function' || typeof token !== 'string' || token === '')
        return no('nightly-run-inventory-writer-input-invalid');
    try {
        const source = await verifyInventoryRun({ api, runId, sha });
        if (!source) return no('nightly-run-inventory-run-unverified');
        const report = reportFromLog(await readJobLog({ fetchImpl, token, jobId: source.jobId }), { runId, sha: source.sha });
        if (!report) return no('nightly-run-inventory-result-unreadable');
        const claim = await readTargetClaim({ api, target });
        if (!claim) return no('nightly-run-inventory-claim-unverified');
        const record = buildRunInventoryRecord({ claim, report, inventory: { runId, attempt: 1, sha: source.sha }, target });
        if (!record) return no('nightly-run-inventory-not-cleared');
        if (check) return { written: false, reason: 'nightly-run-inventory-check-only', record };
        return await writeRunInventoryRecord({ claim, record, api, target });
    } catch {
        return no('nightly-run-inventory-writer-failed');
    }
}

if (require.main === module) {
    const { makeGh } = require('./prepare-hosted-browser-admission.cjs');
    const args = process.argv.slice(2);
    const runId = args.find(a => a.startsWith('--run='))?.slice(6);
    const sha = args.find(a => a.startsWith('--sha='))?.slice(6);
    const token = process.env.GH_TOKEN ?? '';
    run({ runId, sha, check: args.includes('--check'), api: token ? makeGh(token) : undefined, fetchImpl: fetch, token }).then(r => {
        process.stdout.write(`${JSON.stringify(r)}\n`);
        // 'unconfirmed' is not success: the state ref must be reconciled by hand, never retried.
        process.exitCode = r.written === true || r.reason === 'nightly-run-inventory-check-only' ? 0 : 78;
    });
}
module.exports = { verifyInventoryRun, readJobLog, reportFromLog, readTargetClaim, run };
