"use strict";
const {verifyManualOccurrence,isAuthorizedManualOccurrence}=require('./manual-occurrence.cjs');
const {verifyManualChildClaim}=require('./manual-child-claim.cjs');
const recovered=new WeakMap();

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const REF = 'refs/heads/main';
const SHA = /^[a-f0-9]{40}$/;
const RUN_ID = /^[1-9]\d{0,15}$/;

/** GitHub's read-only evidence for one scheduled root attempt. No environment path or caller-supplied URL. */
async function readHostedOccurrence({ env = {}, checkoutSha, readGithub, manualAdmission } = {}) {
    const id = env.GITHUB_RUN_ID;
    const child=env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.NIGHTLY_KICKOFF_MODE==='full-once'&&
        SHA.test(env.NIGHTLY_MANUAL_STATE_COMMIT??'')&&SHA.test(env.NIGHTLY_SERVED_SHA??'')&&!manualAdmission;
    const isManual=env.GITHUB_EVENT_NAME==='workflow_dispatch'&&(manualAdmission?.inputs?.mode==='full-once'||child);
    if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== REPO ||
        env.GITHUB_WORKFLOW_REF !== `${REPO}/${WORKFLOW}@${REF}` ||
        (env.GITHUB_EVENT_NAME !== 'schedule'&&!isManual) || env.GITHUB_REF !== REF ||
        env.GITHUB_REF_PROTECTED !== 'true' || env.GITHUB_RUN_ATTEMPT !== '1' ||
        !RUN_ID.test(id ?? '') || !SHA.test(checkoutSha ?? '') || env.GITHUB_SHA !== checkoutSha ||
        typeof readGithub !== 'function') {
        return { admitted:false, reason:'untrusted-hosted-environment' };
    }
    try {
        const run = await readGithub(`/repos/${REPO}/actions/runs/${id}/attempts/1`);
        if(child){
            if(!Number.isSafeInteger(run?.id)||String(run.id)!==id||run.run_attempt!==1||
                run.repository?.full_name!==REPO||run.head_repository?.full_name!==REPO||
                run.event!=='workflow_dispatch'||run.head_branch!=='main'||run.head_sha!==checkoutSha||
                ![WORKFLOW,`${WORKFLOW}@${REF}`].includes(run.path)||run.status!=='in_progress'||
                !Number.isSafeInteger(run.actor?.id)||run.triggering_actor?.id!==run.actor.id||
                !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(run.created_at??''))
                return {admitted:false,reason:'github-child-attempt-disagrees'};
            const slot=`${run.created_at.slice(0,10)}T03:00:00Z`;
            const servedSha=env.NIGHTLY_SERVED_SHA;
            if(!await verifyManualChildClaim({runId:id,slot,sourceSha:checkoutSha,servedSha,
                stateCommit:env.NIGHTLY_MANUAL_STATE_COMMIT,read:readGithub}))
                return {admitted:false,reason:'github-child-claim-unverified'};
            const occurrence=Object.freeze({repo:REPO,workflow:WORKFLOW,name:'workflow_dispatch',ref:REF,
                refProtected:true,runId:id,attempt:1,slot,sha:checkoutSha});
            recovered.set(occurrence,servedSha);
            return {admitted:true,occurrence};
        }
        if(isManual){
            const {inputs,bytes,digest,servedSha,now}=manualAdmission;
            return verifyManualOccurrence({run,inputs,bytes,digest,now,
                binding:{repo:REPO,workflow:WORKFLOW,ref:REF,refProtected:true,
                    runId:id,attempt:1,checkoutSha,servedSha}});
        }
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

function isVerifiedManualRuntime(occurrence,servedSha) {
    return occurrence?.name==='workflow_dispatch'&&SHA.test(servedSha??'')&&
        (recovered.get(occurrence)===servedSha||isAuthorizedManualOccurrence(occurrence,servedSha));
}
module.exports = { readHostedOccurrence,isVerifiedManualRuntime };
