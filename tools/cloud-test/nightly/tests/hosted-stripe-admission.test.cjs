"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {admittedStripeTest}=require('../hosted-stripe-admission.cjs');
const occurrence={repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',name:'schedule',
    ref:'refs/heads/main',refProtected:true,attempt:1,runId:'501',sha:'a'.repeat(40),slot:'2026-12-10T03:00:00Z'};
const servedSha='b'.repeat(40);
const scope={schema:'nightly-stripe-test-reservation/v1',runId:'501',attempt:1,orchestrationSha:occurrence.sha,servedSha,
    slot:occurrence.slot,stateCommit:'c'.repeat(40),provider:'stripe-test-mode',sharedBy:['J2','J9'],maxRunOwnedCustomers:1,liveCharges:false};
function args(extra={}) {const bytes=Buffer.from(JSON.stringify({...scope,...extra}));
    return {occurrence,servedSha,bytes,pinnedDigest:createHash('sha256').update(bytes).digest('hex')};}
test('one Stripe TEST account can be shared across J2/J9 on an older verified deploy',()=>{
    assert.notEqual(occurrence.sha,servedSha);
    assert.equal(admittedStripeTest(args()),true);
});
test('live money, multiple customers, replay or a mixed source never authorizes',()=>{
    for(const tamper of [{liveCharges:true},{provider:'stripe-live'},{maxRunOwnedCustomers:2},{sharedBy:['J2']},{attempt:2},{servedSha:'d'.repeat(40)}])
        assert.equal(admittedStripeTest(args(tamper)),false);
    assert.equal(admittedStripeTest({...args(),pinnedDigest:'f'.repeat(64)}),false);
});
