"use strict";
/**
 * #2225: the protected recovery STATE WRITER job's entry point (Sam, 12-16: a dedicated job with job-level contents: write and
 * no database credentials). It never touches the database or Auth: its only input about the account is the content-free
 * delete report the recovery job produced from the committed receipt and an Auth not-found (runOwnedStartRecoveryReport.mjs).
 *
 * It reads the pinned occurrence's claim from the state ref, builds the recovery record bound to this dispatch (first attempt
 * only), converges BOTH Dec 16 records in one compare-and-swap commit (nightly-recovery-converge.cjs), then re-reads the state
 * tree and runs the UNCHANGED prior-cleanup gate on it. Success is a confirmed write, or records already present, AND the gate
 * admitting. Inputs: NIGHTLY_RECOVERY_REPORT (JSON), GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, GH_TOKEN.
 * Prints reason codes and counts only.
 */
const { NIGHTLY_LEG_RECOVERY_TARGET, targetKey, claimIsTarget, buildRecoveryRecord } = require('./nightly-recovery-record.cjs');
const { convergeRecoveryState } = require('./nightly-recovery-converge.cjs');
const { priorCleanupAdmission, UNREADABLE } = require('./prior-cleanup-gate.cjs');

const GIT = '/repos/relativityE/speaksharp/git';
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const REPORT_KEYS = ['attempt', 'deleted', 'found', 'leg', 'mode', 'remaining', 'runId', 'status'].join();

async function readStateFiles(api, { since }) {
    const head = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
    const commit = await api('GET', `${GIT}/commits/${head?.object?.sha}`);
    const tree = await api('GET', `${GIT}/trees/${commit?.tree?.sha}?recursive=1`);
    if (!SHA.test(head?.object?.sha ?? '') || commit?.sha !== head.object.sha || tree?.truncated !== false || !Array.isArray(tree.tree))
        return null;
    const files = {};
    for (const item of tree.tree) {
        const [top, key] = item.path.split('/');
        if (item.type !== 'blob' || !['occurrence', 'cleanup', 'recovery'].includes(top) || !(key >= since)) continue;
        try {
            const blob = await api('GET', `${GIT}/blobs/${item.sha}`);
            files[item.path] = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
        } catch {
            files[item.path] = UNREADABLE;
        }
    }
    return files;
}

async function run(env = process.env, { api, target = NIGHTLY_LEG_RECOVERY_TARGET } = {}) {
    const no = (reason) => ({ written: false, reason });
    if (env.GITHUB_RUN_ATTEMPT !== '1' || !RUN.test(env.GITHUB_RUN_ID ?? '') || !SHA.test(env.GITHUB_SHA ?? ''))
        return no('nightly-recovery-writer-attempt-invalid');
    if (typeof api !== 'function') return no('nightly-recovery-writer-unbound');
    let report;
    try { report = JSON.parse(env.NIGHTLY_RECOVERY_REPORT ?? ''); } catch { return no('nightly-recovery-report-unreadable'); }
    // Content-free by shape: exactly the delete report's fields, nothing that could carry an account or a pin.
    if (report === null || typeof report !== 'object' || Object.keys(report).sort().join() !== REPORT_KEYS)
        return no('nightly-recovery-report-shape');
    try {
        const since = target.slot.slice(0, 10);
        const before = await readStateFiles(api, { since });
        const claim = before?.[`occurrence/${targetKey(target)}.json`];
        if (!claimIsTarget(claim, target)) return no('nightly-recovery-claim-unverified');
        const record = buildRecoveryRecord({ claim, report, target,
            recovery: { runId: env.GITHUB_RUN_ID, attempt: 1, sha: env.GITHUB_SHA } });
        if (!record) return no('nightly-recovery-record-unbuildable');
        const written = await convergeRecoveryState({ claim, record, api, target });
        if (written.written !== true && written.written !== 'existing') return written;
        const after = await readStateFiles(api, { since });
        if (!after) return { ...written, admission: 'nightly-state-readback-unverified' };
        const gate = priorCleanupAdmission({ baselineDate: since, files: after });
        return { ...written, admission: gate.admitted ? 'admitted' : gate.reason };
    } catch {
        return no('nightly-recovery-writer-failed');
    }
}

module.exports = { run };

if (require.main === module) {
    const { makeGh } = require('./prepare-hosted-browser-admission.cjs');
    run(process.env, { api: process.env.GH_TOKEN ? makeGh(process.env.GH_TOKEN) : undefined }).then(r => {
        process.stdout.write(`${JSON.stringify(r)}\n`);
        // Only a confirmed or already-present pair of records that the unchanged gate admits is success. 'unconfirmed' fails
        // the job; a fresh dispatch re-reads and converges.
        process.exitCode = (r.written === true || r.written === 'existing') && r.admission === 'admitted' ? 0 : 78;
    });
}
