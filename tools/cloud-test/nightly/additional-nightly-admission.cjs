"use strict";
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {coachingPlan,admittedCoachingPlan,bindCoachingAdmission}=require('./hosted-coaching-plan.cjs');
const {verifyStandingAdditionalWindow}=require('./standing-additional-window.cjs');
const {isAuthorizedManualOccurrence}=require('./manual-occurrence.cjs');
const {CLAUDE_GRANT_ID}=require('./regression-sequence.cjs');
const SHA=/^[a-f0-9]{40}$/;
const HEX=/^[a-f0-9]{64}$/;
const CLAIM='speaksharp-nightly-claim/v1';
const run=/^[1-9]\d{0,15}$/;
const hash=b=>createHash('sha256').update(b).digest('hex');
const deny=reason=>({admitted:false,reason});

function reviewedAdditionalScope({occurrence,servedSha,reviewBytes,reviewDigest}={}){
    const manual=isAuthorizedManualOccurrence(occurrence,servedSha);
    if(!SHA.test(occurrence?.sha??'')||!SHA.test(servedSha??'')||occurrence?.repo!=='relativityE/speaksharp'||
        occurrence.workflow!=='.github/workflows/nightly-node.yml'||(occurrence.name!=='schedule'&&!manual)||
        occurrence.ref!=='refs/heads/main'||occurrence.refProtected!==true||occurrence.attempt!==1||
        !run.test(occurrence.runId??'')||!/^\d{4}-\d{2}-\d{2}T03:00:00Z$/.test(occurrence.slot??'')||
        !Buffer.isBuffer(reviewBytes)||reviewBytes.length>8192||!HEX.test(reviewDigest??'')||hash(reviewBytes)!==reviewDigest)
        return deny('additional-nightly-authority-unverified');
    try{
        const review=JSON.parse(reviewBytes.toString('utf8'));
        if(review?.schema==='nightly-additional-standing/v2'){
            const plan=verifyStandingAdditionalWindow({occurrence,servedSha,bytes:reviewBytes,digest:reviewDigest});
            return plan.admitted?{admitted:true,pins:plan.pins,review:plan.policy}:plan;
        }
        if(manual)return deny('manual-reviewed-single-slot-required');
        const grants=review?.claudeGrantDigests;
        if(!HEX.test(grants?.['J1.b']??'')||!HEX.test(grants?.['J3.b']??''))
            return deny('additional-nightly-provider-review-unavailable');
        const pins={runId:occurrence.runId,attempt:1,slot:occurrence.slot,orchestrationSha:occurrence.sha,servedSha};
        const expected={schema:'nightly-additional-scope-review/v1',...pins,claudeGrantDigests:{'J1.b':grants['J1.b'],'J3.b':grants['J3.b']},
            recoveryScope:'first-attempt-exact-nightly-main',
            trialExpiry:{maxOwnedAccounts:1,maxExpiryWrites:1,maxCoachingProbes:1},
            sandbox:{mode:'stripe-test-mode',lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],
                maxWeeklyCustomers:1,liveCharges:false}};
        if(!isDeepStrictEqual(review,expected))return deny('additional-nightly-reviewed-scope-mismatch');
        return {admitted:true,pins,review};
    }catch{return deny('additional-nightly-reviewed-scope-unreadable');}
}

/** Reuses the verified single occurrence claim. Only reviewed digests, never a usable provider grant, travel in artifacts. */
function additionalNightlyAdmission({state,occurrence,servedSha,reviewBytes,reviewDigest}={}){
    const check=reviewedAdditionalScope({occurrence,servedSha,reviewBytes,reviewDigest});
    if(!check.admitted)return check;
    if(state?.admitted!==true||!SHA.test(state.stateCommit??'')||
        !HEX.test(state?.claim?.policyDigest??'')||!isDeepStrictEqual(state.claim,{
        schema:CLAIM,slot:occurrence.slot,runId:occurrence.runId,attempt:1,
        sourceSha:occurrence.sha,servedSha,policyDigest:state.claim.policyDigest}))
        return deny('additional-nightly-claim-mismatch');
    const {pins,review}=check;
    const result={schema:'nightly-additional-child-scope/v1',...pins,stateCommit:state.stateCommit,reviewDigest,
        recoveryScope:review.recoveryScope,
        coaching:['J1','J3.a','J3.b','J8'].map(id=>coachingPlan(id,{
            manualGemini:review.claudeGrantDigests['J1.b']===null&&review.claudeGrantDigests['J3.b']===null})).map(plan=>({
            dispatch:plan.dispatch,claudeLeg:plan.claudeLeg,
            grantDigest:plan.claudeLeg?review.claudeGrantDigests[plan.claudeLeg]:null,
            // Layout A: J3.a's reviewed Claude fallback digest (Gemini stays first); every other leg has none.
            fallbackDigest:plan.dispatch==='J3.a'&&plan.provider==='gemini'?review.claudeFallbackDigests?.['J3.a']??null:null,
            requests:plan.requests,maxOwnedAccounts:1})),
        trialExpiry:{...review.trialExpiry},sandbox:{...review.sandbox}};
    return {admitted:true,bytes:Buffer.from(JSON.stringify(result))};
}

/** Check the exact reserved child scope without reading provider credentials. */
function inspectAdditionalCoachingChild({occurrence,servedSha,dispatch,manifest,manifestDigest}={}){
    if(!coachingPlan(dispatch)||!Buffer.isBuffer(manifest)||manifest.length>8192||
        !HEX.test(manifestDigest??'')||hash(manifest)!==manifestDigest)return null;
    try{
        const m=JSON.parse(manifest.toString('utf8'));
        if(m?.schema!=='nightly-additional-child-scope/v1'||!SHA.test(m.stateCommit??'')||
            !HEX.test(m.reviewDigest??'')||m.recoveryScope!=='first-attempt-exact-nightly-main'||m.runId!==occurrence?.runId||m.attempt!==1||
            m.orchestrationSha!==occurrence.sha||m.servedSha!==servedSha||m.slot!==occurrence.slot||
            !Array.isArray(m.coaching)||m.coaching.length!==4)return null;
        const matches=m.coaching.filter(r=>r.dispatch===dispatch);
        if(matches.length!==1)return null;
        const row=matches[0];
        const plan=admittedCoachingPlan(dispatch,occurrence,servedSha,row.grantDigest===null?'gemini':'claude');
        const fallbackDigest=row.fallbackDigest;
        if(fallbackDigest!==null&&!(dispatch==='J3.a'&&plan.provider==='gemini'&&HEX.test(fallbackDigest??'')))return null;
        if((plan.claudeLeg?!HEX.test(row.grantDigest??''):row.grantDigest!==null)||!isDeepStrictEqual(row,{
            dispatch,claudeLeg:plan.claudeLeg,grantDigest:row.grantDigest,fallbackDigest,requests:plan.requests,maxOwnedAccounts:1}))return null;
        return {m,plan,grantDigest:row.grantDigest,fallbackDigest};
    }catch{return null;}
}

/** Resolve a grant in-process, from the protected child environment, never from the artifact. */
function bindAdditionalCoachingChild({occurrence,servedSha,dispatch,manifest,manifestDigest,providerGrant=null}={}){
    const checked=inspectAdditionalCoachingChild({occurrence,servedSha,dispatch,manifest,manifestDigest});
    if(!checked)return null;
    try{
        const {m,plan,grantDigest}=checked;
        if(plan.claudeLeg?(typeof providerGrant!=='string'||providerGrant.length>128||hash(providerGrant)!==grantDigest):
            providerGrant!==null)return null;
        const scope={schema:'nightly-coaching-reservation/v1',runId:m.runId,attempt:1,orchestrationSha:m.orchestrationSha,
            servedSha,slot:m.slot,dispatch,provider:plan.provider,providerGrant,claudeLeg:plan.claudeLeg,
            requests:plan.requests,maxOwnedAccounts:1};
        const bytes=Buffer.from(JSON.stringify(scope));
        return bindCoachingAdmission({occurrence,servedSha,dispatch,bytes,pinnedDigest:hash(bytes)});
    }catch{return null;}
}
/**
 * Layout A: resolve J3.a's Claude fallback grant in-process, from the protected child environment. {grant:null} when the
 * reviewed scope has no fallback digest and none was passed; {grant} only for a v4 grant whose digest is the reviewed one;
 * null (refuse) for anything else, including a grant passed without a reviewed digest. It never pins the account to Claude.
 */
function bindFallbackGrant({occurrence,servedSha,dispatch,manifest,manifestDigest,fallbackGrant=null}={}){
    const checked=inspectAdditionalCoachingChild({occurrence,servedSha,dispatch,manifest,manifestDigest});
    if(!checked)return null;
    if(checked.fallbackDigest===null)return fallbackGrant===null?{grant:null}:null;
    return typeof fallbackGrant==='string'&&CLAUDE_GRANT_ID.test(fallbackGrant)&&hash(fallbackGrant)===checked.fallbackDigest
        ?{grant:fallbackGrant}:null;
}
module.exports={reviewedAdditionalScope,additionalNightlyAdmission,inspectAdditionalCoachingChild,bindAdditionalCoachingChild,bindFallbackGrant};
