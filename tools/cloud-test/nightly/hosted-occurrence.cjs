"use strict";
const {verifyManualOccurrence,isAuthorizedManualOccurrence}=require('./manual-occurrence.cjs');
const {verifyManualChildClaim}=require('./manual-child-claim.cjs');
const recovered=new WeakMap();

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const REF = 'refs/heads/main';
const SHA = /^[a-f0-9]{40}$/;
const RUN_ID = /^[1-9]\d{0,15}$/;
/** What GitHub may report for a run whose jobs are changing over. Only these are read again: never `completed`, never an unknown value. */
const BETWEEN_JOBS = Object.freeze(['queued','waiting','pending','requested']);
const STATUS_REREADS = 5;
const STATUS_WAIT_MS = 2_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve,ms));

/** GitHub's read-only evidence for one scheduled root attempt. No environment path or caller-supplied URL. */
async function readHostedOccurrence({ env = {}, checkoutSha, readGithub, manualAdmission, wait = pause } = {}) {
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
        const readRun = () => readGithub(`/repos/${REPO}/actions/runs/${id}/attempts/1`);
        let run = await readRun();
        if(child){
            // Every field that names the run is checked on every read. This job is itself running in that run, so a status of
            // `queued` can only mean GitHub is between jobs: read again, bounded. (J8 of nightly 51863138126 was refused by this one
            // read; which field disagreed was not recorded, so that cause is not proven.) The run's actor and creation time never
            // change, so a later read that names others is another run's record.
            const first=run;
            const names=(seen)=>!(!Number.isSafeInteger(seen?.id)||String(seen.id)!==id||seen.run_attempt!==1||
                seen.repository?.full_name!==REPO||seen.head_repository?.full_name!==REPO||
                seen.event!=='workflow_dispatch'||seen.head_branch!=='main'||seen.head_sha!==checkoutSha||
                ![WORKFLOW,`${WORKFLOW}@${REF}`].includes(seen.path)||
                !Number.isSafeInteger(seen.actor?.id)||seen.triggering_actor?.id!==seen.actor.id||
                !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(seen.created_at??'')||
                seen.actor.id!==first?.actor?.id||seen.created_at!==first?.created_at);
            for(let i=0;names(run)&&BETWEEN_JOBS.includes(run.status)&&i<STATUS_REREADS;i+=1){
                await wait(STATUS_WAIT_MS);
                run=await readRun();
            }
            if(!names(run))return {admitted:false,reason:'github-child-attempt-disagrees'};
            if(run.status!=='in_progress'&&!BETWEEN_JOBS.includes(run.status))
                return {admitted:false,reason:'github-child-attempt-status-refused'};
            if(run.status!=='in_progress')return {admitted:false,reason:'github-child-attempt-not-in-progress'};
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
