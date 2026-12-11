"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {buildHostedNightlyReport}=require('../hosted-nightly-report.cjs');
const {REQUIRED}=require('../schedule-node-contract.cjs');
const binding={runId:'123',attempt:1,orchestrationSha:'a'.repeat(40),servedSha:'b'.repeat(40)};
const receipt=(id,edits={})=>({id,binding,executed:true,cleanupVerified:true,outcome:'PASS',scope:'deployed-product',
    reason:'browser-check-observed',...edits});
test('nine rows and twenty-three individual subtests can finish even when a product assertion failed',()=>{
    const report=buildHostedNightlyReport({binding,receipts:REQUIRED.map(id=>receipt(id,id==='J5.b'?{outcome:'FAIL'}:{}))});
    assert.deepEqual([report.journeys.length,report.required,report.executed,report.executionComplete,report.cleanupComplete],[9,23,23,true,true]);
    assert.equal(report.journeys.find(r=>r.journey==='J5').outcome,'FAIL');
    assert.equal(report.journeys.find(r=>r.journey==='J9').outcome,'PASS');
    assert.equal(report.journeys.at(-1).subtests.find(l=>l.id==='J9.b').required,false);
});
test('sandbox, an older attempt, no execution and duplicate evidence never add deployed credit',()=>{
    const report=buildHostedNightlyReport({binding,receipts:[
        receipt('J2',{scope:'stripe-test-mode-sandbox'}),receipt('J4.a'),receipt('J4.a'),
        receipt('J5.b',{binding:{...binding,servedSha:'d'.repeat(40)}}),
        receipt('J8.b',{executed:false}),receipt('J8.c',{cleanupVerified:false}),receipt('J9.b'),
    ]});
    assert.equal(report.executed,1);
    assert.equal(report.cleanupComplete,false);
    assert.equal(report.executionComplete,false);
    const row=id=>report.journeys.flatMap(j=>j.subtests).find(l=>l.id===id);
    assert.equal(row('J2').outcome,'NOT RUN');
    assert.equal(row('J2').sandboxOutcome,'PASS');
    assert.equal(row('J4.a').reason,'duplicate-same-attempt-receipts');
    assert.equal(row('J8.c').outcome,'HOLD');
    assert.equal(row('J9.b').outcome,'NOT RUN');
});
