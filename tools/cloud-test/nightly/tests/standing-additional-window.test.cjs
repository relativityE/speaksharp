"use strict";
const { test } = require('node:test');
const a = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { verifyStandingAdditionalWindow: verify } = require('../standing-additional-window.cjs');
const source = 'a'.repeat(40), served = 'b'.repeat(40), firstSlot = '2026-12-11T03:00:00Z', lastSlot = '2026-12-13T03:00:00Z';
const occ = { repo:'relativityE/speaksharp', workflow:'.github/workflows/nightly-node.yml', sha:source,
    ref:'refs/heads/main', refProtected:true, name:'schedule', attempt:1, runId:'1234', slot:firstSlot };
const policy = { schema:'nightly-additional-standing/v2', orchestrationSha:source, servedSha:served,
    firstSlot,lastSlot,maximumSlots:3, claudeGrantDigests:{'J1.b':'a'.repeat(64),'J3.b':'b'.repeat(64)},
    recoveryScope:'first-attempt-exact-nightly-main', trialExpiry:{ maxOwnedAccounts:1,maxExpiryWrites:1,maxSaveRefusalProbes:1,maxCoachingProbes:1 },
    sandbox:{mode:'stripe-test-mode',lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],maxWeeklyCustomers:1,liveCharges:false} };
const input=(p=policy,o=occ,s=served)=>{ const bytes=Buffer.from(JSON.stringify(p)); return { occurrence:o,servedSha:s,bytes,digest:createHash('sha256').update(bytes).digest('hex') }; };
test('one reviewed window binds unpredictable distinct run IDs to their own first-attempt slots',()=>{
    const first=verify(input()), last=verify(input(policy,{...occ,slot:lastSlot,runId:'9276'}));
    a.equal(first.admitted,true); a.equal(last.admitted,true);
    a.equal(first.pins.runId,'1234'); a.equal(last.pins.runId,'9276');
});
test('a replay, manual action, later date, or changed source does not get authority',()=>{
    for (const o of [{attempt:2},{name:'workflow_dispatch'},{slot:'2026-12-14T03:00:00Z'},{sha:'c'.repeat(40)},{refProtected:false}])
        a.equal(verify(input(policy,{...occ,...o})).admitted,false);
    a.equal(verify(input(policy,occ,'f'.repeat(40))).admitted,false);
});
test('extra spend, extra accounts, live Stripe, altered digest, and nonexistent UTC dates are refused',()=>{
    for (const p of [{trialExpiry:{...policy.trialExpiry,maxOwnedAccounts:2}},{sandbox:{...policy.sandbox,liveCharges:true}},
        {maximumSlots:4},{runId:'1234'},{firstSlot:'2026-02-30T03:00:00Z'}])
        a.equal(verify(input({...policy,...p})).admitted,false);
    a.equal(verify({...input(),digest:'d'.repeat(64)}).admitted,false);
});
test('an exact one-shot may use one reviewed slot, never a multi-day standing approval',()=>{
    const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
    const nonce='c'.repeat(64),actorId=37;
    const approval=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId,nonce,
        checkoutSha:source,servedSha:served,notBefore:firstSlot,notAfter:'2026-12-11T04:00:00Z'}));
    const issued=verifyManualOccurrence({binding:{...occ,checkoutSha:source,servedSha:served},
        run:{id:1234,run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',head_sha:source,
            path:occ.workflow,repository:{full_name:occ.repo},head_repository:{full_name:occ.repo},actor:{id:actorId},
            triggering_actor:{id:actorId},created_at:'2026-12-11T03:02:00Z'},
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:served},bytes:approval,
        digest:createHash('sha256').update(approval).digest('hex'),now:Date.parse('2026-12-11T03:03:00Z')});
    a.equal(issued.admitted,true);
    const one={...policy,maximumSlots:1,lastSlot:firstSlot};
    a.equal(verify(input(one,{...issued.occurrence})).admitted,false);
    a.equal(verify(input(policy,issued.occurrence)).reason,'manual-review-must-cover-one-slot');
    a.equal(verify(input(one,issued.occurrence)).admitted,true);
    const gemini={...one,claudeGrantDigests:{'J1.b':null,'J3.b':null}};
    a.equal(verify(input(gemini,issued.occurrence)).admitted,true);
    a.equal(verify(input(gemini)).admitted,false);
    a.equal(verify(input({...gemini,claudeGrantDigests:{'J1.b':null,'J3.b':'b'.repeat(64)}},issued.occurrence)).admitted,false);

    const {additionalNightlyAdmission,bindAdditionalCoachingChild}=require('../additional-nightly-admission.cjs');
    const {bytes,digest}=input(gemini,issued.occurrence);
    const state={admitted:true,stateCommit:'f'.repeat(40),claim:{schema:'speaksharp-nightly-claim/v1',slot:firstSlot,
        runId:'1234',attempt:1,sourceSha:source,servedSha:served,policyDigest:'e'.repeat(64)}};
    const child=additionalNightlyAdmission({state,occurrence:issued.occurrence,servedSha:served,reviewBytes:bytes,reviewDigest:digest});
    a.equal(child.admitted,true);
    for(const dispatch of ['J1','J3.b']){
        const args={occurrence:issued.occurrence,servedSha:served,dispatch,manifest:child.bytes,
            manifestDigest:createHash('sha256').update(child.bytes).digest('hex')};
        const bound=bindAdditionalCoachingChild(args);
        a.equal(bound.plan.provider,'gemini');
        a.equal(bound.reservation.providerGrant,null);
        a.equal(bound.plan.requests,4);
        a.equal(bindAdditionalCoachingChild({...args,providerGrant:'no-unrequested-grant'}),null);
        a.equal(bindAdditionalCoachingChild({...args,occurrence:occ}),null);
    }
});
