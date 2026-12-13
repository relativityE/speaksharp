"use strict";
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {collectHostedBrowserDispositions} = require('../collect-hosted-browser-dispositions.cjs');
const identity = {runId:'126',attempt:1,orchestrationSha:'a'.repeat(40),servedSha:'b'.repeat(40)};
const name = id => `nightly-disposition-${id}-126-1`;
function receipt(id,outcome,edit={}) {
    return Buffer.from(JSON.stringify({admitted:true,executed:true,identity:{...identity,dispatchId:id},
        qualification:'nightly-only',cleanup:'verified',legs:{[id]:outcome},...edit}));
}
test('an early product failure preserves the later browser report without full-run credit',()=>{
    const artifacts=new Map([[name('J5.b'),receipt('J5.b','FAIL')],[name('J5.c'),receipt('J5.c','HOLD')]]);
    const report=collectHostedBrowserDispositions({...identity,artifacts});
    assert.deepEqual([report.executed,report.required,report.countsAsFullRun],[2,9,false]);
    assert.deepEqual(report.rows.filter(r=>r.executed).map(r=>[r.id,r.outcome]),[['J5.b','FAIL'],['J5.c','HOLD']]);
    assert.equal(report.rows.filter(r=>r.outcome==='NOT RUN').length,7);
});
test('wrong build, unreadable bytes, and absent cleanup cannot produce qualified evidence',()=>{
    const artifacts=new Map([[name('J4.a'),receipt('J4.a','FAIL',{identity:{...identity,servedSha:'c'.repeat(40),dispatchId:'J4.a'}})],
        [name('J4.b'),Buffer.from('{')],[name('J5.b'),receipt('J5.b','FAIL',{cleanup:'unverified'})]]);
    const report=collectHostedBrowserDispositions({...identity,artifacts});
    assert.equal(report.executed,1);
    assert.deepEqual(report.rows.filter(r=>['J4.a','J4.b','J5.b'].includes(r.id)).map(r=>r.outcome),['NOT RUN','NOT RUN','HOLD']);
    assert.equal(collectHostedBrowserDispositions({...identity,attempt:2,artifacts}),null);
});
