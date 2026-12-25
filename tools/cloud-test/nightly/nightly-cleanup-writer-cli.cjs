"use strict";
/**
 * The protected cleanup writer job's entry point. After every child settles, it rebuilds each issuer job's cleanup
 * state from that exact child's same-run receipt and its own exported credentialed-step outcome (legProof via
 * buildCleanupRecord), then writes the record once beside this run's claim on the nightly state ref.
 *
 * Inputs: NIGHTLY_NEEDS (the workflow's toJSON(needs): GitHub's result and outputs for each exact job of this attempt),
 * NIGHTLY_DISPOSITIONS_DIRECTORY (this run's downloaded artifacts), NIGHTLY_STATE_COMMIT (the issuer's confirmed claim
 * commit), GITHUB_RUN_ID / GITHUB_RUN_ATTEMPT, GH_TOKEN. It never reads a report-level cleanup flag.
 */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { parseOccurrencePath, claimKeyIn } = require('./occurrence-key.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { buildCleanupRecord, writeCleanupRecord } = require('./nightly-cleanup-record.cjs');

const legsOf = (id) => Object.values(DISPATCHES.find(d => d.id === id).suites).flat();
const ordinary = (job, id) => ({ job, kind: 'ordinary', dispatchId: id, legs: legsOf(id),
    artifact: (run) => `nightly-disposition-${id}-${run}-1`, file: 'nightly-disposition.json' });
const coaching = (job, id, file) => ({ job, kind: 'coaching', dispatchId: id, legs: legsOf(id),
    artifact: (run) => `nightly-coaching-${id}-${run}-1`, file });
const sandbox = (job, kind, journey, legs, artifact, file) => ({ job, kind, journey, legs, artifact, file });

/** Every child job of nightly-node.yml, in run order, with the legs it owns and where its own receipt lands. */
const WRITER_JOBS = Object.freeze([
    coaching('coaching-j1', 'J1', 'nightly-coaching-disposition.json'),
    { job: 'trial-j1-e', kind: 'trial', legs: ['J1.e'], artifact: (run) => `nightly-trial-J1e-${run}-1`,
        file: 'nightly-trial-browser-disposition.json' },
    sandbox('sandbox-deletion', 'sandbox-deletion', undefined, ['J1.f', 'J7.d'], (run) => `account-deletion-local-stack-${run}`,
        'account-deletion-combined.json'),
    sandbox('sandbox-j2', 'sandbox-billing', 'conversion', ['J2'], (run) => `billing-local-stack-conversion-${run}`,
        'billing-local-stack-combined.json'),
    coaching('coaching-j3-a', 'J3.a', 'nightly-coaching-disposition.json'),
    coaching('coaching-j3-b', 'J3.b', 'nightly-coaching-disposition.json'),
    // G10 (Dec 25): J1.c and J1.d, each on its own run-owned account, in its own job beside J1.
    ...['J1.c', 'J1.d', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']
        .map(id => ordinary(`ordinary-${id.toLowerCase().replace('.', '-')}`, id)),
    coaching('coaching-j8', 'J8', 'nightly-j8-disposition.json'),
    sandbox('sandbox-j9-a', 'sandbox-billing', 'paid_account_kept', ['J9.a'],
        (run) => `billing-local-stack-paid_account_kept-${run}`, 'billing-local-stack-combined.json'),
]);

async function exactFile(root, artifact, file) {
    try {
        if (!(await fs.lstat(path.join(root, artifact))).isDirectory()) return null;
        const f = await fs.open(path.join(root, artifact, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const st = await f.stat();
            if (!st.isFile() || st.nlink !== 1 || st.size < 1 || st.size > 8192) return null;
            const bytes = await f.readFile();
            return bytes.length === st.size ? bytes : null;
        } finally { await f.close(); }
    } catch { return null; }
}

/** Pure apart from reading the artifacts directory: one buildCleanupRecord job entry per WRITER_JOBS row. */
async function writerJobs({ root, needs, claim }) {
    if (!path.isAbsolute(root ?? '') || !needs || typeof needs !== 'object' || Array.isArray(needs)) return null;
    const jobs = [];
    for (const row of WRITER_JOBS) {
        const need = needs[row.job];
        const binding = { runId: claim.runId, attempt: 1, orchestrationSha: claim.sourceSha, servedSha: claim.servedSha,
            ...(row.dispatchId ? { dispatchId: row.dispatchId } : {}), ...(row.journey ? { journey: row.journey } : {}) };
        // Sandbox receipts bind to the release and stack run, not the served build, as legProof requires.
        if (row.kind.startsWith('sandbox-')) delete binding.servedSha;
        jobs.push({ legs: row.legs, admitted: true, kind: row.kind, binding,
            jobResult: typeof need?.result === 'string' ? need.result : undefined,
            testStep: typeof need?.outputs?.test_step === 'string' ? need.outputs.test_step : undefined,
            bytes: await exactFile(root, row.artifact(claim.runId), row.file) });
    }
    return jobs;
}

/** The claim this run made: exactly one occurrence on the issuer's confirmed state commit names this run. */
async function readOwnClaim({ api, stateCommit, runId }) {
    const SHA = /^[a-f0-9]{40}$/;
    if (!SHA.test(stateCommit ?? '')) return null;
    const git = '/repos/relativityE/speaksharp/git';
    const commit = await api('GET', `${git}/commits/${stateCommit}`);
    if (commit?.sha !== stateCommit || !SHA.test(commit.tree?.sha ?? '')) return null;
    const listed = await api('GET', `${git}/trees/${commit.tree.sha}?recursive=1`);
    if (listed?.sha !== commit.tree.sha || listed.truncated !== false || !Array.isArray(listed.tree)) return null;
    const own = [];
    for (const item of listed.tree) {
        const parsed = parseOccurrencePath(item?.path);
        if (!parsed || (parsed.runId !== null && parsed.runId !== runId)) continue;
        // A manual run-specific key explicitly claims this run. An unreadable or mismatched copy is not ignorable.
        const addressed = parsed.runId === runId;
        if (item.type !== 'blob' || !SHA.test(item.sha ?? '')) {
            if (addressed) return null;
            continue;
        }
        const blob = await api('GET', `${git}/blobs/${item.sha}`);
        let v;
        try {
            if (blob?.sha !== item.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') {
                if (addressed) return null;
                continue;
            }
            v = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
        } catch {
            if (addressed) return null;
            continue;
        }
        if (v?.runId !== runId) {
            if (addressed) return null;
            continue;
        }
        if (v.slot !== `${parsed.date}T03:00:00Z` || v.attempt !== 1) return null;
        own.push(v);
    }
    return own.length === 1 ? own[0] : null;
}

/**
 * The subset plan stored with this run's claim on the issuer's confirmed state commit: {plan} (undefined for a full night,
 * which stores none), or null when it cannot be read exactly. Never guessed: an unreadable plan writes no record.
 */
async function readOwnPlan({ api, stateCommit, claim }) {
    const SHA = /^[a-f0-9]{40}$/;
    const git = '/repos/relativityE/speaksharp/git';
    const commit = await api('GET', `${git}/commits/${stateCommit}`);
    if (commit?.sha !== stateCommit || !SHA.test(commit.tree?.sha ?? '')) return null;
    const listed = await api('GET', `${git}/trees/${commit.tree.sha}?recursive=1`);
    if (listed?.sha !== commit.tree.sha || listed.truncated !== false || !Array.isArray(listed.tree)) return null;
    const key = claimKeyIn(listed.tree, claim);
    if (key === null) return null;
    const item = listed.tree.find(i => i?.path === `plan/${key}.json`);
    if (item === undefined) return { plan: undefined };
    if (item.type !== 'blob' || !SHA.test(item.sha ?? '')) return null;
    const blob = await api('GET', `${git}/blobs/${item.sha}`);
    if (blob?.sha !== item.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') return null;
    try { return { plan: JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) }; } catch { return null; }
}

async function run(env = process.env, { api } = {}) {
    if (env.GITHUB_RUN_ATTEMPT !== '1' || !/^[1-9]\d{0,15}$/.test(env.GITHUB_RUN_ID ?? ''))
        return { written: false, reason: 'nightly-cleanup-writer-attempt-invalid' };
    let needs;
    try { needs = JSON.parse(env.NIGHTLY_NEEDS ?? ''); } catch { return { written: false, reason: 'nightly-cleanup-needs-unreadable' }; }
    try {
        const claim = await readOwnClaim({ api, stateCommit: env.NIGHTLY_STATE_COMMIT, runId: env.GITHUB_RUN_ID });
        if (!claim) return { written: false, reason: 'nightly-cleanup-own-claim-unverified' };
        const own = await readOwnPlan({ api, stateCommit: env.NIGHTLY_STATE_COMMIT, claim });
        if (!own) return { written: false, reason: 'nightly-cleanup-own-plan-unverified' };
        const jobs = await writerJobs({ root: env.NIGHTLY_DISPOSITIONS_DIRECTORY, needs, claim });
        const record = jobs && buildCleanupRecord({ claim, jobs, plan: own.plan });
        if (!record) return { written: false, reason: 'nightly-cleanup-record-unbuildable' };
        const written = await writeCleanupRecord({ claim, record, api, plan: own.plan });
        return { ...written, legs: record.legs };
    } catch {
        return { written: false, reason: 'nightly-cleanup-writer-failed' };
    }
}

if (require.main === module) {
    const { makeGh } = require('./prepare-hosted-browser-admission.cjs');
    run(process.env, { api: process.env.GH_TOKEN ? makeGh(process.env.GH_TOKEN) : undefined }).then(r => {
        process.stdout.write(`${JSON.stringify(r)}\n`);
        // 'unconfirmed' is truthy but is not success: the job must fail so the state ref is reconciled, never retried.
        process.exitCode = r.written === true ? 0 : 78;
    });
}
module.exports = { WRITER_JOBS, writerJobs, readOwnClaim, readOwnPlan, run };
