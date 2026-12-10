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
