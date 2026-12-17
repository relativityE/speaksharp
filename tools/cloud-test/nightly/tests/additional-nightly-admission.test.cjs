"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createHash}=require('node:crypto');
const {additionalNightlyAdmission,bindAdditionalCoachingChild}=require('../additional-nightly-admission.cjs');
const servedSha='b'.repeat(40), sha='a'.repeat(40);
const occurrence={repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',name:'schedule',
    ref:'refs/heads/main',refProtected:true,attempt:1,runId:'129',slot:'2026-12-11T03:00:00Z',sha};
const state={admitted:true,stateCommit:'e'.repeat(40),claim:{schema:'speaksharp-nightly-claim/v1',
    slot:occurrence.slot,runId:occurrence.runId,attempt:1,sourceSha:sha,servedSha,policyDigest:'a'.repeat(64)}};
function input(edit={}){
    const review={schema:'nightly-additional-scope-review/v1',runId:occurrence.runId,attempt:1,slot:occurrence.slot,
        orchestrationSha:sha,servedSha,claudeGrantDigests:{'J1.b':'c'.repeat(64),'J3.b':'d'.repeat(64)},
        recoveryScope:'first-attempt-exact-nightly-main',trialExpiry:{maxOwnedAccounts:1,maxExpiryWrites:1,maxCoachingProbes:1},sandbox:{mode:'stripe-test-mode',
            lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],maxWeeklyCustomers:1,liveCharges:false},...edit};
    const reviewBytes=Buffer.from(JSON.stringify(review));
    return {state,occurrence,servedSha,reviewBytes,reviewDigest:createHash('sha256').update(reviewBytes).digest('hex')};
}
test('one existing occurrence claim admits exact routes; provider authorization travels as reviewed hashes only',()=>{
    const v=additionalNightlyAdmission(input());
    assert.equal(v.admitted,true);
    const r=JSON.parse(v.bytes);
    assert.equal(r.stateCommit,state.stateCommit);
    assert.deepEqual(r.coaching.map(x=>[x.dispatch,x.requests]),[['J1',4],['J3.a',7],['J3.b',4],['J8',2]]);
    assert.equal(r.coaching[0].grantDigest,'c'.repeat(64));
    assert.equal(r.coaching[1].grantDigest,null);
    assert.equal(r.sandbox.liveCharges,false);
    assert.ok(!v.bytes.toString().includes('providerGrant'));
});
test('a foreign occurrence, mixed release or extra scope cannot authorize any child',()=>{
    for(const edit of [{runId:'130'},{servedSha:sha},{attempt:2},{providerGrant:'must-never-travel'},
        {trialExpiry:{maxOwnedAccounts:2,maxExpiryWrites:1,maxCoachingProbes:1}}]){
        assert.equal(additionalNightlyAdmission(input(edit)).admitted,false);
    }
    assert.equal(additionalNightlyAdmission({...input(),state:{...state,claim:{...state.claim,runId:'130'}}}).admitted,false);
    assert.equal(additionalNightlyAdmission({...input(),reviewDigest:'f'.repeat(64)}).admitted,false);
});
test('standing approval produces a child artifact only after the exact unpredictable run is claimed',()=>{
    const prior=JSON.parse(input().reviewBytes);
    const {runId:_id,attempt:_attempt,slot:_slot,...review}=prior;
    const approved={...review,schema:'nightly-additional-standing/v2',firstSlot:'2026-12-11T03:00:00Z',
        lastSlot:'2026-12-12T03:00:00Z',maximumSlots:2,trialExpiry:{...review.trialExpiry,maxSaveRefusalProbes:1}};
    const reviewBytes=Buffer.from(JSON.stringify(approved));
    const reviewDigest=createHash('sha256').update(reviewBytes).digest('hex');
    const later={...occurrence,slot:approved.lastSlot,runId:'9806'};
    const laterClaim={...state,claim:{...state.claim,slot:later.slot,runId:later.runId}};
    const sameReview={occurrence:later,servedSha,reviewBytes,reviewDigest};
    assert.equal(additionalNightlyAdmission({...sameReview,state}).admitted,false);
    const out=additionalNightlyAdmission({...sameReview,state:laterClaim});
    assert.equal(out.admitted,true);
    assert.equal(JSON.parse(out.bytes).runId,'9806');
    assert.equal(JSON.parse(out.bytes).trialExpiry.maxSaveRefusalProbes,1);
});

test('credential is resolved only in the child and only when its protected value matches the reviewed hash',()=>{
    const providerGrant='c88c231e-9362-46c3-bb30-5715005eb71a';
    const manifest=additionalNightlyAdmission(input({claudeGrantDigests:{
        'J1.b':createHash('sha256').update(providerGrant).digest('hex'),'J3.b':'d'.repeat(64)}})).bytes;
    const manifestDigest=createHash('sha256').update(manifest).digest('hex');
    const args={occurrence,servedSha,dispatch:'J1',manifest,manifestDigest};
    assert.ok(!manifest.toString().includes(providerGrant));
    assert.equal(bindAdditionalCoachingChild({...args,providerGrant})?.plan.claudeLeg,'J1.b');
    assert.equal(bindAdditionalCoachingChild({...args,providerGrant:'wrong'}),null);
    assert.equal(bindAdditionalCoachingChild({...args,dispatch:'J8'})?.plan.launcher,'j8-protected-parent');
    assert.equal(bindAdditionalCoachingChild({...args,dispatch:'J8',providerGrant}),null);
    assert.equal(bindAdditionalCoachingChild({...args,occurrence:{...occurrence,runId:'456'},providerGrant}),null);
});
