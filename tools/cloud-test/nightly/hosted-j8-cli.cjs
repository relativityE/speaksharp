"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {constants}=require('node:fs');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const {bindAdditionalCoachingChild,bindFallbackGrant,inspectAdditionalCoachingChild}=require('./additional-nightly-admission.cjs');
const {createJ8LaunchPort}=require('./hosted-j8-launcher.cjs');
const {runHostedCoaching}=require('./hosted-coaching-entry.cjs');
const {makeCoachingBrowserPort}=require('./hosted-coaching-browser.cjs');
const {coachingReadback}=require('./hosted-coaching-readback.cjs');
const {keepHumanReviewEvidence}=require('./human-review-evidence.cjs');
const {isDeepStrictEqual}=require('node:util');
const {checkpointSteps}=require('./checkpoint-steps.cjs');
const {verifyPlan}=require('./test-selection.cjs');
const {readPlan}=require('./hosted-nightly-report-cli.cjs');
const HASH=/^[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const RUN=/^[1-9]\d{0,15}$/;
// G8 (NOT-RUN-GATES.md): every refusal here comes before runHostedCoaching reserves or launches anything, so it carries the
// pre-launch marker and, when the job's own identity is readable, this run's binding. leg-proof.cjs scores only a bound one as
// no-effects; an unbindable refusal stays unsafe (unknown means stop).
const jobBinding=env=>RUN.test(env?.GITHUB_RUN_ID??'')&&env.GITHUB_RUN_ATTEMPT==='1'&&SHA.test(env.NIGHTLY_ORCHESTRATION_SHA??'')&&
    SHA.test(env.NIGHTLY_SERVED_SHA??'')?{runId:env.GITHUB_RUN_ID,attempt:1,orchestrationSha:env.NIGHTLY_ORCHESTRATION_SHA,
        servedSha:env.NIGHTLY_SERVED_SHA}:undefined;
const refuse=(reason,env)=>{
    const binding=jobBinding(env);
    return {admitted:false,executed:false,stop:true,reason,refusedBeforeLaunch:true,...(binding?{binding}:{})};
};

async function readManifest(env){
    if(!path.isAbsolute(env.RUNNER_TEMP??'')||!HASH.test(env.NIGHTLY_ADDITIONAL_SCOPE_SHA256??''))return null;
    const dir=path.join(env.RUNNER_TEMP,'nightly-additional-admission');
    if(!(await fs.lstat(dir)).isDirectory())return null;
    const handle=await fs.open(path.join(dir,'additional-scope.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
        const st=await handle.stat();
        if(!st.isFile()||st.nlink!==1||st.size<1||st.size>8192)return null;
        const bytes=await handle.readFile();
        return bytes.length===st.size&&digest(bytes)===env.NIGHTLY_ADDITIONAL_SCOPE_SHA256?bytes:null;
    }finally{await handle.close();}
}

async function hostedJ8Cli({env=process.env,cwd=process.cwd(),preflight=false,inject={}}={}){
    const no=reason=>refuse(reason,env);
    let started=false;
    if(!env.GH_TOKEN||!SHA.test(env.NIGHTLY_SERVED_SHA??'')||!SHA.test(env.NIGHTLY_ORCHESTRATION_SHA??''))
        return no('j8-protected-job-inputs-missing');
    try{
        const exec=(args)=>execFileSync('git',args,{cwd,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
        const checkoutSha=env.NIGHTLY_ORCHESTRATION_SHA;
        const servedSha=env.NIGHTLY_SERVED_SHA;
        if((inject.checkout??(()=>exec(['rev-parse','HEAD'])))()!==checkoutSha)return no('j8-exact-checkout-moved');
        const release=inject.release??await import('../../../scripts/production-release-policy.mjs');
        const occurrence=await readHostedOccurrence({env,checkoutSha,readGithub:release.readGithub});
        if(!occurrence.admitted)return no(occurrence.reason);
        const dispatch=env.NIGHTLY_COACHING_DISPATCH??'J8';
        const manifest=await (inject.readManifest??readManifest)(env);
        const common={occurrence:occurrence.occurrence,servedSha,manifest,manifestDigest:env.NIGHTLY_ADDITIONAL_SCOPE_SHA256};
        const anchor=bindAdditionalCoachingChild({...common,dispatch:'J8'});
        if(!anchor||env.NIGHTLY_INTERRUPTED_RECOVERY_VERIFIED!=='reviewed')
            return no('j8-reviewed-authority-or-recovery-not-installed');
        const ancestor=inject.isAncestor??((a,b)=>{
            try{exec(['merge-base','--is-ancestor',a,b]);return true;}catch{return false;}
        });
        const observed=await release.discoverServedRelease();
        if(observed?.allowed!==true||observed.state!=='SERVED'||observed.releaseSha!==servedSha||await ancestor(servedSha,checkoutSha)!==true)
            return no('j8-served-build-unverified');
        const binding={runId:env.GITHUB_RUN_ID,attempt:1,orchestrationSha:checkoutSha,servedSha};
        if(preflight){
            const reviewed=inspectAdditionalCoachingChild({...common,dispatch});
            if(!reviewed)
                return no('coaching-exact-reviewed-test-missing');
            return {admitted:true,executed:false,stop:false,binding,reason:'protected-authentication-preflight-only',
                coachingRoute:reviewed.plan.provider};
        }
        const exact=bindAdditionalCoachingChild({...common,dispatch,providerGrant:env.NIGHTLY_COACHING_PROVIDER_GRANT||null});
        if(!exact)return no('coaching-protected-grant-mismatch');
        const fallback=bindFallbackGrant({...common,dispatch,fallbackGrant:env.NIGHTLY_COACHING_FALLBACK_GRANT||null});
        if(!fallback)return no('coaching-fallback-grant-mismatch');
        // J1, J3.a and J3.b run only on the issuer's own plan, pinned to its digest output, and only when that plan launches this dispatch.
        // A missing or unverified plan stops here, before anything is reserved or launched, so it can never widen a selected journey to a
        // whole one. J8 has its own route: it has no early stop and reads no plan.
        let steps=null;
        if(dispatch!=='J8'){
            const nightly=await (inject.readPlan??readPlan)(path.join(env.RUNNER_TEMP??'','nightly-plan-input'),env.GITHUB_RUN_ID,env.NIGHTLY_PLAN_DIGEST);
            const run=nightly?.run;
            if(!verifyPlan(nightly)||run.runId!==binding.runId||run.attempt!==1||run.sourceSha!==checkoutSha||run.servedSha!==servedSha||
                nightly.runs.filter(r=>r.dispatch===dispatch).length!==1)
                return no('coaching-nightly-plan-unverified');
            steps=checkpointSteps(nightly,dispatch);
        }
        const launchJ8=(inject.makeJ8Port??createJ8LaunchPort)({cwd,jobEnv:env,occurrence:occurrence.occurrence,verifyRecovery:async()=>true,
            fallbackGrant:dispatch==='J8'?fallback.grant:null});
        const bytes=Buffer.from(JSON.stringify(exact.reservation));
        const readServedSha=async()=>{
            const r=await release.verifyServedRelease(servedSha);
            return r?.allowed===true?r.releaseSha:null;
        };
        const launchBrowser=(inject.makeBrowserPort??makeCoachingBrowserPort)({cwd,jobEnv:env,occurrence:occurrence.occurrence,
            readServedSha,fallbackGrant:fallback.grant,...(steps?{checkpointSteps:steps}:{}),verifyGrant:async (p,r)=>isDeepStrictEqual(p,exact.plan)&&isDeepStrictEqual(r,exact.reservation)});
        // The digest of the files kept for the person's reading, so the report can tell this run's files from any other.
        let humanReview=null;
        const ports={
            readGithub:release.readGithub,discoverServed:release.discoverServedRelease,isAncestor:ancestor,
            readAuthorization:async()=>({bytes,pinnedDigest:digest(bytes)}),
            reserve:inject.reserve??(async()=>{
                try{
                    await fs.writeFile(path.join(env.RUNNER_TEMP,'nightly-additional-admission',dispatch+'.once'),'reserved\n',
                        {flag:'wx',mode:0o600});
                    return true;
                }catch{return false;}
            }),
            launchBrowser,launchJ8,readServedSha,
            // J8 settles its own readback; the other fixed browser routes re-use the independent observer.
            settle:dispatch==='J8'?async({reservation,files})=>({reservation,files,telemetryVerified:true}):
                async input=>{
                    const settled=await (inject.readback??coachingReadback)({cwd,env})(input);
                    // Evidence only: the settlement is returned unchanged whether or not the files were kept.
                    const review=await (inject.keepReview??keepHumanReviewEvidence)({cwd,env,dispatch,binding,files:settled?.files});
                    if(review.kept===true&&HASH.test(review.pairSha256??''))humanReview=review.pairSha256;
                    process.stderr.write(`human-review-evidence ${dispatch}: ${review.reason}\n`);
                    return settled;
                },
        };
        // From here runHostedCoaching may reserve and launch: a throw past this line is never a pre-launch refusal.
        started=true;
        const report=await runHostedCoaching({env,checkoutSha,servedSha,dispatch,ports,...(steps?{checkpointSteps:steps}:{})});
        return {...report,binding,coachingRoute:exact.plan.provider,...(humanReview?{humanReview}:{})};
    }catch{
        if(!started)return no('j8-protected-runtime-unavailable');
        const binding=jobBinding(env);
        return {admitted:true,executed:false,stop:true,reason:'j8-protected-runtime-unavailable',...(binding?{binding}:{})};
    }
}
if(require.main===module){
    const arg=process.argv.slice(2);
    const preflight=arg.length===1&&arg[0]==='--preflight';
    const promise=arg.length===0||preflight?hostedJ8Cli({preflight}):Promise.resolve(refuse('unsupported-j8-command'));
    promise.then(r=>{
        process.stdout.write(JSON.stringify(r)+'\n');
        process.exitCode=r.admitted&&!r.stop&&(preflight||r.executed)?0:78;
    });
}
module.exports={hostedJ8Cli,readManifest};
