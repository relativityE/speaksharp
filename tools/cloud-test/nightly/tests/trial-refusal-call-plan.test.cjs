"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeTrialRefusalPlan: plan}=require('../trial-refusal-call-plan.cjs');
const r={origin:'https://yxlapjuovrsvjswkwnrk.supabase.co',expectedRelease:'a'.repeat(40),
    ownedAccount:'11111111-1111-1111-1111-111111111111',saveRequestId:'22222222-2222-2222-2222-222222222222',
    coachingRequestId:'33333333-3333-3333-3333-333333333333',ownedSavedTake:'44444444-4444-4444-4444-444444444444'};
test('a bounded start/save/coach test never carries a transcript or a privileged credential',()=>{
    const p=plan(r);
    assert.deepEqual(p.requestLimit,{start:1,save:1,coaching:1});
    assert.deepEqual(Object.keys(p.save.body.p_session_data),['save_only','duration','total_words','product']);
    assert.equal(p.save.body.p_idempotency_key,r.saveRequestId);
    assert.equal(p.coaching.requiresBoundProviderProbeGrant,true);
    assert.doesNotMatch(JSON.stringify(p),/token|secret|transcript/i);
});
test('refuses a foreign origin or reused identifiers',()=>{
    assert.equal(plan({...r,origin:'https://example.test'}),null);
    assert.equal(plan({...r,saveRequestId:r.ownedSavedTake}),null);
    assert.equal(plan({...r,expectedRelease:'main'}),null);
});
