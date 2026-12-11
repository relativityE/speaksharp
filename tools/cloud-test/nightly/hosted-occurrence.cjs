"use strict";

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const REF = 'refs/heads/main';
const SHA = /^[a-f0-9]{40}$/;
const RUN_ID = /^[1-9]\d{0,15}$/;

/** GitHub's read-only evidence for one scheduled root attempt. No environment path or caller-supplied URL. */
async function readHostedOccurrence({ env = {}, checkoutSha, readGithub } = {}) {
    const id = env.GITHUB_RUN_ID;
    if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== REPO ||
        env.GITHUB_WORKFLOW_REF !== `${REPO}/${WORKFLOW}@${REF}` ||
        env.GITHUB_EVENT_NAME !== 'schedule' || env.GITHUB_REF !== REF ||
        env.GITHUB_REF_PROTECTED !== 'true' || env.GITHUB_RUN_ATTEMPT !== '1' ||
        !RUN_ID.test(id ?? '') || !SHA.test(checkoutSha ?? '') || env.GITHUB_SHA !== checkoutSha ||
        typeof readGithub !== 'function') {
        return { admitted:false, reason:'untrusted-hosted-environment' };
    }
    try {
        const run = await readGithub(`/repos/${REPO}/actions/runs/${id}/attempts/1`);
        if (!Number.isSafeInteger(run?.id) || String(run.id) !== id || run.run_attempt !== 1 ||
            run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO ||
            run.event !== 'schedule' || run.head_branch !== 'main' || run.head_sha !== checkoutSha ||
            ![WORKFLOW, `${WORKFLOW}@${REF}`].includes(run.path) || run.status !== 'in_progress') {
            return { admitted:false, reason:'github-attempt-disagrees' };
        }
        const created = new Date(run.created_at);
        if (!Number.isFinite(created.getTime()) || typeof run.created_at !== 'string' ||
            created.toISOString().replace('.000Z','Z') !== run.created_at || created.getUTCHours() < 3) {
            return { admitted:false, reason:'github-schedule-slot-unverified' };
        }
        // Use GitHub's arrival date, not the machine clock or a credentialed child's input. Ambiguous
        // arrivals before the scheduled UTC minute refuse rather than claiming the wrong occurrence.
        const slot = `${run.created_at.slice(0,10)}T03:00:00Z`;
        return { admitted:true, occurrence:Object.freeze({
            repo:REPO, workflow:WORKFLOW, name:'schedule', ref:REF, refProtected:true,
            runId:id, attempt:1, slot, sha:checkoutSha,
        }) };
    } catch {
        return { admitted:false, reason:'github-attempt-unreadable' };
    }
}

module.exports = { readHostedOccurrence };
