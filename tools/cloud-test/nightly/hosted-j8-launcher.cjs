"use strict";
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {isVerifiedManualRuntime}=require('./hosted-occurrence.cjs');
const {coachingPlan}=require('./hosted-coaching-plan.cjs');
const {BASE_URL,CANARY_ACK,CLAUDE_GRANT_ID,WRITES_ACK}=require('./regression-sequence.cjs');
const {spawnRunner}=require('./j8-live-adapters.cjs');
const {J8_REASON_CODES,J8_SUITE,rowLettersAgree}=require('./j8-receipt-mapping.cjs');
const {J8_RUNNER_LOG}=require('./artifact-files.cjs');
const SHA=/^[a-f0-9]{40}$/;
const WORKFLOW='relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main';
const MAX_BYTES=1024*1024;
const repo='relativityE/speaksharp';
const runQuietly=spawnRunner({stderr:'ignore'});
const LEGS=['J8.a','J8.b','J8.c'];
const {parseTelemetryLine}=require('./j8-telemetry-diagnostic.cjs');
function safeSummary(r,status){
    if(r?.exitCode!==status)return false;
    if(r.refused===true)return isDeepStrictEqual(r,{exitCode:78,refused:true});
    if(!r.legs||!isDeepStrictEqual(Object.keys(r.legs).sort(),LEGS)||
        !LEGS.every(id=>['PASS','FAIL','HOLD'].includes(r.legs[id]))||
        !['complete','incomplete',null].includes(r.cleanup)||
        !['resolved','pending','unresolved',null].includes(r.createJournal)||
        !['clear','held',null].includes(r.stepDeadline))return false;
    // #10: each leg's reasons are fixed labels only, in their reporting order, none for a PASS leg and at least one otherwise.
    if(!r.reasons||!isDeepStrictEqual(Object.keys(r.reasons).sort(),LEGS)||!LEGS.every(id=>{
        const v=r.reasons[id];
        return Array.isArray(v)&&(r.legs[id]==='PASS'?v.length===0:v.length>0)&&
            isDeepStrictEqual(v,J8_REASON_CODES.filter(c=>v.includes(c)))&&new Set(v).size===v.length;
    }))return false;
    // One letter per plan row, each its own observed result, fitting its leg's verdict and named reasons.
    if(!rowLettersAgree(r.rows,r.legs,r.reasons))return false;
    return isDeepStrictEqual(r,{exitCode:status,legs:r.legs,reasons:r.reasons,rows:r.rows,cleanup:r.cleanup,createJournal:r.createJournal,stepDeadline:r.stepDeadline});
}

/** Use the existing one-account J8 parent and its cleanup, never a second privileged browser path. */
async function launchJ8({plan,reservation,occurrence,cwd,jobEnv={},run=runQuietly,clock=Date.now,fallbackGrant=null,checkpointSteps=null}={}) {
    const fail=reason=>({executed:false,drained:false,reason});
    const manual=jobEnv.GITHUB_EVENT_NAME==='workflow_dispatch'&&
        isVerifiedManualRuntime(occurrence,reservation?.servedSha)&&occurrence.runId===reservation.runId&&
        occurrence.sha===reservation.orchestrationSha;
    if(!isDeepStrictEqual(plan,coachingPlan('J8'))||
        reservation?.schema!=='nightly-coaching-reservation/v1'||reservation?.dispatch!=='J8'||reservation?.attempt!==1||
        reservation?.provider!=='gemini'||reservation?.providerGrant!==null||reservation?.claudeLeg!==null||
        reservation?.requests!==plan.requests||reservation?.maxOwnedAccounts!==1||
        !SHA.test(reservation.servedSha??'')||!SHA.test(reservation.orchestrationSha??'')||
        !/^[1-9]\d{0,15}$/.test(reservation.runId??'')||
        jobEnv.GITHUB_REPOSITORY!==repo||jobEnv.GITHUB_WORKFLOW_REF!==WORKFLOW||jobEnv.GITHUB_ACTIONS!=='true'||
        jobEnv.GITHUB_REF_PROTECTED!=='true'||(jobEnv.GITHUB_EVENT_NAME!=='schedule'&&!manual)||jobEnv.GITHUB_REF!=='refs/heads/main'||
        jobEnv.GITHUB_RUN_ID!==reservation.runId||jobEnv.GITHUB_RUN_ATTEMPT!=='1'||jobEnv.GITHUB_SHA!==reservation.orchestrationSha||
        !path.isAbsolute(cwd??'')||!path.isAbsolute(jobEnv.RUNNER_TEMP??'')||!jobEnv.PATH||
        !jobEnv.SUPABASE_URL||!jobEnv.SUPABASE_SERVICE_ROLE_KEY||!jobEnv.LIVE_TEST_EMAIL_DOMAIN||
        !jobEnv.POSTHOG_PERSONAL_API_KEY||!jobEnv.POSTHOG_PROJECT_ID||
        (checkpointSteps!==null&&(!Array.isArray(checkpointSteps)||checkpointSteps.length===0))||
        (fallbackGrant!==null&&!CLAUDE_GRANT_ID.test(fallbackGrant))) return fail('j8-protected-launch-inputs-unverified');
    let executed=false, evidenceDir, privateDir;
    try {
        const results=path.join(cwd,'test-results');
        try {await fs.lstat(results);return fail('j8-checkout-not-fresh');}
        catch(e){if(e?.code!=='ENOENT')return fail('j8-checkout-unreadable');}
        const tmp=await fs.lstat(jobEnv.RUNNER_TEMP);
        if(!tmp.isDirectory())return fail('j8-private-directory-unverified');
        evidenceDir=await fs.mkdtemp(path.join(jobEnv.RUNNER_TEMP,'nightly-j8-evidence-'));
        privateDir=await fs.mkdtemp(path.join(jobEnv.RUNNER_TEMP,'nightly-j8-private-'));
        await fs.chmod(evidenceDir,0o700);
        await fs.chmod(privateDir,0o700);
        const allow=['PATH','HOME','RUNNER_TEMP','PLAYWRIGHT_BROWSERS_PATH','COREPACK_HOME','CI','GITHUB_ACTIONS',
            'GITHUB_REPOSITORY','GITHUB_WORKFLOW_REF','GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','GITHUB_REF','GITHUB_SHA',
            'SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','LIVE_TEST_EMAIL_DOMAIN','POSTHOG_API_HOST',
            'POSTHOG_PERSONAL_API_KEY','POSTHOG_PROJECT_ID','VERCEL_AUTOMATION_BYPASS_SECRET'];
        const env={...Object.fromEntries(allow.filter(k=>typeof jobEnv[k]==='string').map(k=>[k,jobEnv[k]])),
            BASE_URL,RELEASE_SHA:reservation.servedSha,EXPECTED_RELEASE_SHA:reservation.servedSha,
            EVIDENCE_SCOPE:'diagnostic',RWT_RUN_SCOPE:'diagnostic',RWT_WRITES_ACK:WRITES_ACK,
            RWT_CANARY_CLAIM_ACK:CANARY_ACK,RWT_PRACTICE_CONSENT:'save_on_coaching_on',
            VITE_USE_LIVE_DB:'true',VITE_SKIP_MSW:'true',J8_STEP_STARTED_AT:String(clock()),
            RWT_PRIVATE_EVIDENCE_DIR:privateDir,
            // J8's reviewed Claude fallback grant, bound to its digest by the caller (bindFallbackGrant); never a Claude pin.
            ...(fallbackGrant!==null?{RWT_CLAUDE_FALLBACK_GRANT:fallbackGrant}:{}),
            // A selected nightly: the steps after which the journey may stop early (checkpoint-steps.cjs). Absent, it runs whole.
            ...(checkpointSteps!==null?{RWT_CHECKPOINT_STEPS:JSON.stringify(checkpointSteps)}:{})};
        const argv=[path.join(cwd,'scripts/rwt-j8-parent-runner.cjs'),'--evidence-dir',evidenceDir,
            '--run-dir',cwd,'--run-id',reservation.runId,'--run-attempt','1',
            '--release-sha',reservation.servedSha,'--execute','true'];
        executed=true;
        const proc=await run(process.execPath,argv,{cwd,env,timeout:88*60_000});
        if(proc?.drained!==true||![0,1,78].includes(proc.status)||typeof proc.stdout!=='string')
            return {...fail('j8-parent-process-not-proven-drained'),executed};
        const resultLines=proc.stdout.split(/\r?\n/).filter(l=>l.startsWith('J8_RUNNER_RESULT '));
        if(resultLines.length!==1||Buffer.byteLength(resultLines[0])>8192)
            return {...fail('j8-parent-result-missing'),executed};
        const summary=JSON.parse(resultLines[0].slice('J8_RUNNER_RESULT '.length));
        if(!safeSummary(summary,proc.status))return {...fail('j8-parent-summary-unverified'),executed};
        const folder=path.join(results,'rwt');
        if(!(await fs.lstat(results)).isDirectory()||!(await fs.lstat(folder)).isDirectory())
            return {...fail('j8-receipt-directory-missing'),executed};
        const receiptName=J8_SUITE+'.receipt.json';
        if(!isDeepStrictEqual((await fs.readdir(folder)).filter(n=>n.endsWith('.receipt.json')),[receiptName]))
            return {...fail('j8-receipt-set-unverified'),executed};
        const f=await fs.open(path.join(folder,receiptName),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        let raw;
        try {
            const st=await f.stat();
            if(!st.isFile()||st.nlink!==1||st.size<1||st.size>MAX_BYTES)
                return {...fail('j8-receipt-type-unverified'),executed};
            raw=await f.readFile('utf8');
        } finally {await f.close();}
        if(Buffer.byteLength(raw)>MAX_BYTES)return {...fail('j8-receipt-size-unverified'),executed};
        const receipt=JSON.parse(raw);
        if(receipt?.release!==reservation.servedSha||receipt.suite!==J8_SUITE||
            !Array.isArray(receipt.rows)||!receipt.rows.some(r=>r.step==='receipt content-free'&&r.verdict==='PASS'))
            return {...fail('j8-receipt-binding-unverified'),executed};
        const j8Diagnostic=parseTelemetryLine(proc.stdout,{runId:reservation.runId,attempt:1,release:reservation.servedSha});
        return {executed,drained:true,reservation,...(j8Diagnostic?{j8Diagnostic}:{}),files:new Map([[receiptName,raw],[J8_RUNNER_LOG,resultLines[0]+'\n']])};
    } catch{return {...fail('j8-parent-runtime-unreadable'),executed};}
}
/** Connect the credential-holding implementation only after the parent verifies interrupted-run recovery coverage. */
function createJ8LaunchPort({cwd,jobEnv,occurrence,verifyRecovery,run,clock,fallbackGrant=null,checkpointSteps=null}={}){
    return async ({plan,reservation}={})=>{
        if(typeof verifyRecovery!=='function'||
            await verifyRecovery({workflow:WORKFLOW,reservation})!==true)
            return {executed:false,drained:false,reason:'j8-interrupted-run-recovery-not-verified'};
        return launchJ8({plan,reservation,occurrence,cwd,jobEnv,run,clock,fallbackGrant,checkpointSteps});
    };
}
module.exports={launchJ8,createJ8LaunchPort};
