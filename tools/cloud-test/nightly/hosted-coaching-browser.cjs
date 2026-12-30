"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {admittedCoachingPlan}=require('./hosted-coaching-plan.cjs');
const {executeRunOwnedBrowser}=require('./run-owned-browser.cjs');
const {J1D_ON_J1A}=require('./regression-sequence.cjs');
const {REVIEW_SUITES,reviewDir}=require('./human-review-evidence.cjs');
const validDomain=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,16}$/;

/** Bound to the existing single-spec browser, with J1.d on J1.a's account. Never uploads private evidence. */
function makeCoachingBrowserPort({cwd,jobEnv,occurrence,readServedSha,verifyGrant,fallbackGrant=null,checkpointSteps=null,clock=Date.now,launch}={}){
    return async({plan,reservation}={})=>{
        // Every refusal is named (a fixed slug), so the hosted disposition can say which check failed.
        const denied=reason=>({executed:false,drained:false,reason});
        if(plan?.launcher!=='protected-browser'||!isDeepStrictEqual(plan,admittedCoachingPlan(plan.dispatch,occurrence,reservation?.servedSha,plan.provider)))
            return denied('coaching-port-plan-unverified');
        if(typeof verifyGrant!=='function'||await verifyGrant(plan,reservation)!==true)return denied('coaching-port-grant-unverified');
        if(!path.isAbsolute(jobEnv?.RUNNER_TEMP??''))return denied('coaching-port-runner-temp-invalid');
        if(!validDomain.test(jobEnv?.LIVE_TEST_EMAIL_DOMAIN??'')||jobEnv.LIVE_TEST_EMAIL_DOMAIN==='example.com')
            return denied('coaching-port-email-domain-invalid');
        const temp=await fs.mkdtemp(path.join(jobEnv.RUNNER_TEMP,'nightly-coaching-private-'));
        await fs.chmod(temp,0o700);
        const extra={RWT_PRIVATE_EVIDENCE_DIR:temp};
        // The leg's reviewed Claude fallback grant, already bound to its reviewed digest (bindFallbackGrant). Gemini stays first:
        // it only lets the budget row accept Claude fallback answers up to its cap; it never pins the account.
        if(fallbackGrant!==null){
            if(plan.provider!=='gemini'||typeof fallbackGrant!=='string')return denied('coaching-port-fallback-grant-unverified');
            extra.RWT_CLAUDE_FALLBACK_GRANT=fallbackGrant;
        }
        // A selected nightly: the receipt steps after which this journey may stop early (checkpoint-steps.cjs). Absent, it runs whole.
        if(checkpointSteps!==null){
            if(!Array.isArray(checkpointSteps)||checkpointSteps.length===0)return denied('coaching-port-checkpoint-steps-invalid');
            extra.RWT_CHECKPOINT_STEPS=JSON.stringify(checkpointSteps);
        }
        // The PO's post-run reading (human-review-evidence.cjs): the synthetic coaching packet, for its two suites only.
        if(Object.hasOwn(REVIEW_SUITES,plan.dispatch)){
            const review=reviewDir(jobEnv);
            // Best effort: without the folder the packet is simply not kept; the test itself never depends on it.
            try{await fs.mkdir(review,{mode:0o700});extra.RWT_COACHING_REVIEW_DIR=review;}catch{/* not kept */}
        }
        if(plan.dispatch==='J1'){
            const ms=String(clock());
            if(!/^\d{13}$/.test(ms))return denied('coaching-port-clock-invalid');
            const file=path.join(temp,'j1d-admission.json');
            await fs.writeFile(file,JSON.stringify({suite:'returning-signout-j1d',runId:reservation.runId,runAttempt:'1',
                reusesLeg:'J1.a',lookupRef:'rwt-journey-open-mic-'+ms+'-'+reservation.runId+'@'+jobEnv.LIVE_TEST_EMAIL_DOMAIN}),
                {flag:'wx',mode:0o600});
            extra.RWT_J1D_RUNNER_ADMISSION=file;
            extra.RWT_J1D_LEG=J1D_ON_J1A;
        }
        const out=await executeRunOwnedBrowser({
            occurrence,servedSha:reservation.servedSha,dispatchId:plan.dispatch,cwd,jobEnv,
            readAdmission:async identity=>({...identity,domain:jobEnv.LIVE_TEST_EMAIL_DOMAIN,
                allowedWrites:'run-owned-account-only',coachProvider:plan.provider,maxCreates:1}),
            readServedSha,reserve:async()=>true,coaching:{plan,reservation,extra},...(launch?{launch}:{}),
        });
        return out.files?{executed:true,drained:true,files:out.files,reservation}:
            {...denied(out.reason),...(out.launch?{launch:out.launch}:{})};
    };
}
module.exports={makeCoachingBrowserPort};
