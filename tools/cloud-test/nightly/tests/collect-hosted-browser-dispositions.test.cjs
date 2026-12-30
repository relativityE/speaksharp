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
    // G10 (Dec 25): eleven ordinary legs, J1.c and J1.d on their own accounts included.
    assert.deepEqual([report.executed,report.required,report.countsAsFullRun],[2,11,false]);
    assert.deepEqual(report.rows.filter(r=>r.executed).map(r=>[r.id,r.outcome]),[['J5.b','FAIL'],['J5.c','HOLD']]);
    assert.equal(report.rows.filter(r=>r.outcome==='NOT RUN').length,9);
});
test('wrong build, unreadable bytes, and absent cleanup cannot produce qualified evidence',()=>{
    const artifacts=new Map([[name('J4.a'),receipt('J4.a','FAIL',{identity:{...identity,servedSha:'c'.repeat(40),dispatchId:'J4.a'}})],
        [name('J4.b'),Buffer.from('{')],[name('J5.b'),receipt('J5.b','FAIL',{cleanup:'unverified'})]]);
    const report=collectHostedBrowserDispositions({...identity,artifacts});
    assert.equal(report.executed,1);
    // An observed FAIL stays FAIL without cleanup proof (Sam/PO 12-17); its cleanup is still recorded unverified.
    assert.deepEqual(report.rows.filter(r=>['J4.a','J4.b','J5.b'].includes(r.id)).map(r=>r.outcome),['NOT RUN','NOT RUN','FAIL']);
    assert.equal(report.rows.find(r=>r.id==='J5.b').cleanup,'unverified');
    // A PASS without cleanup proof is never credited.
    const pass=collectHostedBrowserDispositions({...identity,artifacts:new Map([[name('J5.b'),
        receipt('J5.b','PASS',{cleanup:'unverified',reason:'scored-settled-receipts'})]])});
    assert.equal(pass.rows.find(r=>r.id==='J5.b').outcome,'HOLD');
    assert.equal(collectHostedBrowserDispositions({...identity,attempt:2,artifacts}),null);
});

test('J7.b/c count as PASS only with both the final one take and the blocked-phase claim in the disposition', ()=>{
    const final={scope:'evidence-only',witness:'verified',reason:'one_saved_take'};
    const lookOf=reason=>({scope:'evidence-only',witness:'verified',reason});
    const row=(id,edit)=>collectHostedBrowserDispositions({...identity,artifacts:new Map([[name(id),
        receipt(id,'PASS',{reason:'scored-settled-receipts',...edit})]])}).rows.find(r=>r.id===id).outcome;
    // J7.c (Sam, 12-18): offline its blocked claim is the one held lease, and it also needs the reconnect clear before Retry.
    const cleared=lookOf('lease_cleared_online');
    assert.equal(row('J7.c',{takeWitness:final,blockedWitness:lookOf('held_lease_while_offline')}),'HOLD','J7.c: no reconnect look');
    assert.equal(row('J7.c',{takeWitness:final,blockedWitness:lookOf('no_take_while_blocked'),reconnectWitness:cleared}),'HOLD',
        'J7.c: the lease-free zero is not its claim');
    assert.equal(row('J7.c',{takeWitness:final,blockedWitness:lookOf('held_lease_while_offline'),
        reconnectWitness:{...cleared,witness:'refused',reason:'lease_not_cleared'}}),'HOLD','J7.c: the lease never cleared');
    assert.equal(row('J7.b',{takeWitness:final,blockedWitness:lookOf('held_lease_while_offline'),reconnectWitness:cleared}),'HOLD',
        'J7.b never accepts a held lease');
    for (const id of ['J7.b','J7.c']) {
        const zero=lookOf(id==='J7.c'?'held_lease_while_offline':'no_take_while_blocked');
        const extra=id==='J7.c'?{reconnectWitness:cleared}:{};
        assert.equal(row(id,{takeWitness:final,blockedWitness:zero,...extra}),'PASS',id);
        assert.equal(row(id,{takeWitness:final}),'HOLD',`${id}: no blocked-phase zero`);
        assert.equal(row(id,{takeWitness:final,blockedWitness:{...zero,witness:'refused',reason:'take_while_blocked'}}),'HOLD',id);
        assert.equal(row(id,{takeWitness:final,blockedWitness:final}),'HOLD',`${id}: the final look is not the zero`);
        assert.equal(row(id,{blockedWitness:zero}),'HOLD',`${id}: no final look`);
    }
    // The same checks as each leg's own statuses; a leg with no reviewed witness carries none.
    const statuses=(id,edit)=>collectHostedBrowserDispositions({...identity,artifacts:new Map([[name(id),
        receipt(id,'HOLD',edit)]])}).rows.find(r=>r.id===id).witnesses;
    const zero=lookOf('held_lease_while_offline');
    assert.deepEqual(statuses('J7.c',{takeWitness:final,blockedWitness:zero,reconnectWitness:cleared}),{take:'verified',blocked:'verified',reconnect:'verified'});
    assert.deepEqual(statuses('J7.c',{takeWitness:final,blockedWitness:zero}),{take:'verified',blocked:'verified',reconnect:'held'});
    assert.deepEqual(statuses('J7.b',{takeWitness:final,blockedWitness:zero}),{take:'verified',blocked:'held'});
    assert.deepEqual(statuses('J4.a',{witnesses:{take:'verified'}}),{take:'held'},'the job cannot state it, only show its witness');
    assert.equal(statuses('J4.b',{takeWitness:final}),undefined);
});
