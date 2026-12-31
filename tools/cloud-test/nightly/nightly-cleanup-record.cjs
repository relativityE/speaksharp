"use strict";
/**
 * Builds the durable per-occurrence cleanup record that prior-cleanup-gate.cjs reads before the next night's claim.
 * Pure: the protected writer job supplies the claim and one entry per issuer job, then writes the result once.
 *
 * Every issuer leg is recorded. Admission means the leg MAY have launched, whatever `executed` later said.
 *   complete    #2178's legProof proves run-owned cleanup (or sandbox teardown) on the job's own disposition bytes
 *   no-effects  legProof proves the credentialed step never started (or a bound coaching refusal came before any
 *               launch), GitHub reports the whole job skipped with no
 *               contradictory receipt or step outcome, or the issuer positively refused the leg
 *   unproven    anything else: missing, duplicate, cancelled, malformed, unbound or mismatched evidence
 * A report-level cleanupVerified flag is never read on its own: only the strict per-kind proof counts.
 */
const { legProof } = require('./leg-proof.cjs');
const { REQUIRED } = require('./schedule-node-contract.cjs');
const { claimKeyIn } = require('./occurrence-key.cjs');
const { expectedLegsFor, SEPARABLE_LEGS } = require('./test-selection.cjs');
const { stateRefConfirmed } = require('./state-ref-confirm.cjs');

const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const CLEARED = new Set(['run-owned-cleanup-verified', 'sandbox-teardown-verified']);
// legProof's two pre-action proofs: the credentialed step never started, or a bound coaching refusal before any launch (G8).
const NO_EFFECTS = new Set(['credentialed-step-not-started', 'refused-before-launch']);
// A job that ran is judged by its own receipt. Blank, cancelled or any other result stays unproven.
const JOB_RAN = new Set(['success', 'failure']);
const UNPROVEN = Object.freeze({ mayHaveLaunched: true, cleanup: 'unproven' });

function onePlannedLeg(j, planned) {
    const mine = j.legs.filter(id => planned.includes(id));
    if (mine.length === 0 || !j.legs.every(id => SEPARABLE_LEGS.includes(id))) return j;
    let ran;
    try { ran = JSON.parse(Buffer.from(j.bytes ?? '').toString('utf8')).onlyLeg; } catch { ran = undefined; }
    // A receipt that names another choice of legs than the plan's is not this plan's receipt: the leg stays unproven.
    const named = mine.length === 1 ? ran === mine[0] : ran === undefined;
    return { ...j, legs: mine, ...(j.bytes && !named ? { bytes: Buffer.from('{}') } : {}) };
}

/**
 * `plan` is the subset plan stored beside the claim (Sam 12-17), or undefined for a full night. With a plan the record names
 * exactly the plan's legs. A job outside the plan must be one GitHub skipped with no receipt or step outcome; anything else
 * (an unplanned job that ran, or a job only partly in the plan) writes nothing, which the next admission refuses. The deletion
 * job alone may be planned for one of its two legs (test-selection.cjs SEPARABLE_LEGS); its receipt must then name that leg.
 */
function buildCleanupRecord({ claim, jobs, plan } = {}) {
    if (claim?.schema !== 'speaksharp-nightly-claim/v1' || !RUN.test(claim.runId ?? '') || claim.attempt !== 1 ||
        !/^\d{4}-\d{2}-\d{2}T03:00:00Z$/.test(claim.slot ?? '') || !SHA.test(claim.sourceSha ?? '') ||
        !SHA.test(claim.servedSha ?? '') || !Array.isArray(jobs)) return null;
    // A job naming a leg outside the issuer's set means the inputs are not this workflow's: write nothing.
    if (jobs.some(j => !Array.isArray(j?.legs) || j.legs.length === 0 || j.legs.some(id => !REQUIRED.includes(id))))
        return null;
    let expected = REQUIRED;
    if (plan !== undefined) {
        const planned = expectedLegsFor(claim, plan);
        if (planned === null) return null;
        expected = planned;
        jobs = jobs.map(j => onePlannedLeg(j, planned));
        const outside = jobs.filter(j => !j.legs.some(id => planned.includes(id)));
        if (jobs.some(j => j.legs.some(id => planned.includes(id)) && j.legs.some(id => !planned.includes(id)))) return null;
        if (outside.some(j => j.jobResult !== 'skipped' || (j.bytes !== null && j.bytes !== undefined) ||
            (j.testStep !== '' && j.testStep !== undefined))) return null;
        jobs = jobs.filter(j => !outside.includes(j));
    }
    const seen = new Map();
    for (const j of jobs) for (const id of j.legs) seen.set(id, (seen.get(id) ?? 0) + 1);
    const pinned = { runId: claim.runId, attempt: 1, orchestrationSha: claim.sourceSha, servedSha: claim.servedSha };
    const legs = Object.fromEntries(expected.map(id => [id, UNPROVEN]));
    for (const j of jobs) {
        if (j.legs.some(id => seen.get(id) !== 1)) continue; // a duplicate never adds proof
        let state = UNPROVEN;
        if (j.admitted === false) state = { mayHaveLaunched: false, cleanup: 'no-effects' };
        // GitHub's own result for this exact job and attempt: a skipped job never started, so no credentialed step ran.
        // Any receipt or step outcome alongside it contradicts that, so the leg stays unproven.
        else if (j.admitted === true && j.jobResult === 'skipped') {
            if ((j.bytes === null || j.bytes === undefined) && (j.testStep === '' || j.testStep === undefined))
                state = { mayHaveLaunched: true, cleanup: 'no-effects' };
        }
        else if (j.admitted === true && JOB_RAN.has(j.jobResult) && j.binding?.runId === pinned.runId && j.binding?.attempt === 1 &&
            j.binding?.orchestrationSha === pinned.orchestrationSha &&
            (j.binding?.servedSha === undefined || j.binding.servedSha === pinned.servedSha)) {
            const proof = legProof({ kind: j.kind, binding: j.binding, testStep: j.testStep, bytes: j.bytes });
            if (proof.nextSafe && NO_EFFECTS.has(proof.reason))
                state = { mayHaveLaunched: true, cleanup: 'no-effects' };
            else if (proof.nextSafe && CLEARED.has(proof.reason)) state = { mayHaveLaunched: true, cleanup: 'complete' };
        }
        for (const id of j.legs) legs[id] = state;
    }
    return { schema: 'speaksharp-nightly-cleanup/v1', slot: claim.slot, runId: claim.runId, attempt: 1,
        sourceSha: claim.sourceSha, servedSha: claim.servedSha, legs };
}

module.exports = { buildCleanupRecord };

const REPO = 'relativityE/speaksharp';
const GIT = `/repos/${REPO}/git`;
const STATE_REF = 'refs/heads/nightly-regression-state';

/**
 * Writes the record once, beside its own claim, on the nightly state ref. Same rules as the claim: the claim file must
 * already be there and match exactly, the cleanup file must not exist (old records are immutable), one non-forced
 * fast-forward commit, and a readback. Any doubt before the ref update refuses and leaves the occurrence unrecorded,
 * which the next night's gate reads as missing and refuses (fail closed). Any doubt after it is 'unconfirmed'.
 */
async function writeCleanupRecord({ claim, record, api, plan, wait, expectedHead } = {}) {
    const no = (reason) => ({ written: false, reason });
    if (typeof api !== 'function' || record?.schema !== 'speaksharp-nightly-cleanup/v1' || record.slot !== claim?.slot ||
        record.runId !== claim.runId || record.sourceSha !== claim.sourceSha || record.servedSha !== claim.servedSha)
        return no('nightly-cleanup-record-unbound');
    // Once the ref update has been sent, the record may exist even if no confirmation comes back. Report that as
    // unconfirmed, never as nothing written, and never retry or overwrite: the exact state ref must be reconciled first.
    let refUpdateSent = false;
    const unconfirmed = { written: 'unconfirmed', reason: 'nightly-cleanup-write-unconfirmed' };
    try {
        const before = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        const old = before?.object?.sha;
        if (before?.ref !== STATE_REF || before.object?.type !== 'commit' || !SHA.test(old ?? ''))
            return no('nightly-state-ref-unverified');
        if (expectedHead !== undefined && old !== expectedHead) return no('nightly-state-head-mismatch');
        const parent = await api('GET', `${GIT}/commits/${old}`);
        const oldTree = parent?.tree?.sha;
        if (parent?.sha !== old || !SHA.test(oldTree ?? '')) return no('nightly-state-head-mismatch');
        const listed = await api('GET', `${GIT}/trees/${oldTree}?recursive=1`);
        if (listed?.sha !== oldTree || listed.truncated !== false || !Array.isArray(listed.tree))
            return no('nightly-state-tree-unverified');
        const key = claimKeyIn(listed.tree, claim);
        if (key === null) return no('nightly-cleanup-claim-missing');
        const file = `cleanup/${key}.json`;
        if (listed.tree.some(item => item.path === file)) return no('nightly-cleanup-record-already-written');
        const claimItem = listed.tree.find(item => item.path === `occurrence/${key}.json` && item.type === 'blob');
        if (!SHA.test(claimItem?.sha ?? '')) return no('nightly-cleanup-claim-missing');
        const blob = await api('GET', `${GIT}/blobs/${claimItem.sha}`);
        const stored = blob?.encoding === 'base64' && typeof blob.content === 'string'
            ? JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) : null;
        if (blob?.sha !== claimItem.sha || JSON.stringify(stored) !== JSON.stringify(claim))
            return no('nightly-cleanup-claim-mismatch');
        // The plan the record was built against must be exactly the one stored with the claim, or absent for both.
        const planItem = listed.tree.find(item => item.path === `plan/${key}.json`);
        if ((planItem === undefined) !== (plan === undefined)) return no('nightly-cleanup-plan-mismatch');
        if (planItem !== undefined) {
            if (planItem.type !== 'blob' || !SHA.test(planItem.sha ?? '')) return no('nightly-cleanup-plan-mismatch');
            const pb = await api('GET', `${GIT}/blobs/${planItem.sha}`);
            const storedPlan = pb?.encoding === 'base64' && typeof pb.content === 'string'
                ? JSON.parse(Buffer.from(pb.content, 'base64').toString('utf8')) : null;
            if (pb?.sha !== planItem.sha || JSON.stringify(storedPlan) !== JSON.stringify(plan)) return no('nightly-cleanup-plan-mismatch');
        }
        const tree = await api('POST', `${GIT}/trees`, { base_tree: oldTree, tree: [
            { path: file, mode: '100644', type: 'blob', content: `${JSON.stringify(record)}\n` },
        ] });
        if (!SHA.test(tree?.sha ?? '') || tree.sha === oldTree) return no('nightly-state-new-tree-unverified');
        const commit = await api('POST', `${GIT}/commits`, { message: `Record nightly cleanup ${claim.slot}`, tree: tree.sha,
            parents: [old] });
        if (!SHA.test(commit?.sha ?? '') || commit.tree?.sha !== tree.sha || !Array.isArray(commit.parents) ||
            commit.parents.length !== 1 || commit.parents[0]?.sha !== old) return no('nightly-state-commit-unverified');
        refUpdateSent = true;
        await api('PATCH', `${GIT}/refs/heads/nightly-regression-state`, { sha: commit.sha, force: false });
        if (!(await stateRefConfirmed({ api, previous: old, commit: commit.sha, wait }))) return unconfirmed;
        return { written: true, stateCommit: commit.sha };
    } catch {
        return refUpdateSent ? unconfirmed : no('nightly-cleanup-record-not-confirmed');
    }
}

module.exports.writeCleanupRecord = writeCleanupRecord;
