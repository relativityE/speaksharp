"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {sandboxAdmission}=require('../hosted-sandbox-admission-cli.cjs');
const env={NIGHTLY_SANDBOX_LANE:'billing',NIGHTLY_SANDBOX_JOURNEY:'conversion',NIGHTLY_SANDBOX_SCOPE:'conversion'};
const manifest={sandbox:{mode:'stripe-test-mode',lanes:['conversion','account_deletion','paid_account_kept','weekly-billing'],
    maxWeeklyCustomers:1,liveCharges:false}};
const inject={preflight:async()=>({admitted:true,binding:{runId:'99'}}),readManifest:async()=>Buffer.from(JSON.stringify(manifest))};
test('TEST admission returns no deployed credit',async()=>{
    const result=await sandboxAdmission({env,inject});
    assert.equal(result.admitted,true);
    assert.equal(result.countsAsDeployedExecution,false);
});
test('real charges, post-MVP paid-live, wrong child or missing authority must refuse before Stripe',async()=>{
    for(const bad of [{NIGHTLY_SANDBOX_LANE:'commercial_lifecycle'},{NIGHTLY_SANDBOX_JOURNEY:'live_paid'},{NIGHTLY_SANDBOX_SCOPE:'__proto__'}])
        assert.equal((await sandboxAdmission({env:{...env,...bad},inject})).admitted,false);
    assert.equal((await sandboxAdmission({env,inject:{...inject,preflight:async()=>({admitted:false})}})).admitted,false);
    assert.equal((await sandboxAdmission({env,inject:{...inject,readManifest:async()=>Buffer.from(JSON.stringify({
        sandbox:{...manifest.sandbox,liveCharges:true}}))}})).admitted,false);
});
