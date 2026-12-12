"use strict";
const {isDeepStrictEqual}=require('node:util');
const {bindCoachingAdmission}=require('./hosted-coaching-plan.cjs');
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {scoreDispatch}=require('./regression-run.cjs');
const {ROW_ALLOWLIST,rowDiagnostics,mappedExecutedLegs}=require('./coaching-row-allowlist.cjs');
const deny=reason=>({admitted:false,executed:false,reason,qualification:'nightly-only'});
const SLUG=/^[a-z][a-z0-9-]{0,79}$/;
const OUTPUT_CLASSES=new Set(['blocked-setup','no-tests-found','browser-launch-failed','timeout','config-or-module-error',
    'test-failed','test-passed','no-output','unclassified']);
/**
 * Why a launch gave no exact proof, in content-free form: the launcher's own refusal slug and, if Playwright spawned,
 * its exit code, timeout, duration and output category. Anything else (free text, unknown keys) is dropped, because
 * this disposition is uploaded. It never changes the stop decision or the top-level reason.
 */
function launchDiagnosis(launched){
    const launchReason=typeof launched?.reason==='string'&&SLUG.test(launched.reason)?launched.reason:'unreported';
    const l=launched?.launch;
    if(!l||typeof l!=='object')return {launchReason};
    return {launchReason,launch:{
        spawned:l.spawned===true,
        exitCode:Number.isInteger(l.exitCode)?l.exitCode:null,
        timedOut:l.timedOut===true,
        ms:Number.isInteger(l.ms)&&l.ms>=0?l.ms:null,
        outputClass:OUTPUT_CLASSES.has(l.outputClass)?l.outputClass:'unclassified',
    }};
}

/** Binds a protected launch and scores settled receipts; there is intentionally no credential or provider default. */
async function runHostedCoaching({env,checkoutSha,servedSha,dispatch,ports}={}) {
    const required=['readGithub','discoverServed','isAncestor','readAuthorization','reserve','launchBrowser','launchJ8','readServedSha','settle'];
    if(!required.every(name=>typeof ports?.[name]==='function'))return deny('coaching-hosted-ports-not-installed');
    const attempt=await readHostedOccurrence({env,checkoutSha,readGithub:ports.readGithub});
    if(!attempt.admitted)return deny(attempt.reason);
    let reserved=false;
    try {
        const release=await ports.discoverServed();
        if(release?.allowed!==true||release.state!=='SERVED'||release.releaseSha!==servedSha||
            await ports.isAncestor(servedSha,checkoutSha)!==true)return deny('coaching-served-build-unverified');
        const approval=await ports.readAuthorization(attempt.occurrence,dispatch);
        const grant=bindCoachingAdmission({occurrence:attempt.occurrence,servedSha,dispatch,bytes:approval?.bytes,pinnedDigest:approval?.pinnedDigest});
        if(!grant)return deny('coaching-run-grant-unverified');
        const {plan,reservation}=grant;
        if(await ports.readServedSha()!==servedSha)return deny('coaching-release-drift-before-reservation');
        reserved=true; // An ambiguous reservation failure is not safe to ignore.
        if(await ports.reserve(reservation)!==true)return deny('coaching-reservation-refused');
        const action=plan.launcher==='j8-protected-parent'?ports.launchJ8:ports.launchBrowser;
        const launched=await action({plan,reservation});
        const bound=launched?.drained===true && launched.executed===true &&
            isDeepStrictEqual(launched.reservation,reservation) && launched.files instanceof Map;
        if(!bound)return {...deny('coaching-launched-without-exact-proof'),admitted:true,stop:true,...launchDiagnosis(launched)};
        if(await ports.readServedSha()!==servedSha)
            return {...deny('coaching-release-drift'),admitted:true,executed:true,stop:true};
        const expected=DISPATCHES.find(d=>d.id===dispatch);
        for(const suite of Object.keys(expected.suites)){
            const raw=launched.files.get(suite+'.receipt.json');
            if(typeof raw!=='string'||Buffer.byteLength(raw)>1024*1024)
                return {...deny('coaching-content-free-receipt-unproven'),admitted:true,executed:true,stop:true};
            const receipt=JSON.parse(raw);
            if(!Array.isArray(receipt?.rows)||!receipt.rows.some(r=>r.step==='receipt content-free'&&r.verdict==='PASS'))
                return {...deny('coaching-content-free-receipt-unproven'),admitted:true,executed:true,stop:true};
        }
        const settling=await ports.settle({plan,reservation,files:new Map(launched.files)});
        const settled=settling?.files;
        if(!isDeepStrictEqual(settling?.reservation,reservation)||!(settled instanceof Map)||
            [...launched.files].some(([name,bytes])=>settled.get(name)!==bytes))
            return {...deny('coaching-settlement-identity-unverified'),admitted:true,executed:true,stop:true};
        if(await ports.readServedSha()!==servedSha)
            return {...deny('coaching-release-drift'),admitted:true,executed:true,stop:true};
        const score=scoreDispatch(expected,settled,servedSha);
        const telemetryVerified=settling.telemetryVerified===true;
        // A mapped suite (coaching-row-allowlist.cjs) proves a leg ran only through a row the reviewed map owns to that leg,
        // or a row the receipt itself binds to it; suite coverage alone never does. Unmapped suites (J3, J8) are unchanged.
        const mapped=mappedExecutedLegs(score.suites);
        const executedLegs=plan.legs.filter(id=>score.suites.some(suite=>{
            const covered=expected.suites[suite.suite]??[];
            if(!covered.includes(id))return false;
            const rows=suite.assertions??[];
            if(ROW_ALLOWLIST.has(suite.suite))
                return mapped.has(id)||rows.some(row=>row.leg===id&&['PASS','FAIL'].includes(row.verdict));
            return rows.some(row=>
                (row.leg===id||(covered.length===1&&row.assertion!=='receipt content-free'))&&
                ['PASS','FAIL'].includes(row.verdict));
        }));
        const diagnostics=rowDiagnostics(score.suites);
        return {admitted:true,executed:true,qualification:'nightly-only',stop:score.stop!==null,executedLegs,
            ...(Object.keys(diagnostics.byOwner).length||diagnostics.unlisted?{diagnostics}:{}),
            legs:Object.fromEntries([...score.legs].map(([id,row])=>[id,row.outcome==='PASS'&&!telemetryVerified?'HOLD':row.outcome])),
            reason:score.stop!==null?'cleanup-or-settled-receipts-unverified':
                telemetryVerified?'scored-settled-receipts':'independent-telemetry-readback-not-proven'};
    } catch {return {...deny('coaching-hosted-runtime-unreadable'),admitted:reserved,stop:reserved};}
}
module.exports={runHostedCoaching};
