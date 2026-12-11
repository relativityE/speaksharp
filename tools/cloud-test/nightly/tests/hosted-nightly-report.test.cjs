"use strict";
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {buildHostedNightlyReport}=require('../hosted-nightly-report.cjs');
const {REQUIRED}=require('../schedule-node-contract.cjs');
const binding={runId:'123',attempt:1,orchestrationSha:'a'.repeat(40),servedSha:'b'.repeat(40)};
const receipt=(id,edits={})=>({id,binding,executed:true,cleanupVerified:true,outcome:'PASS',scope:'deployed-product',
    reason:'browser-check-observed',...edits});
test('a deployed receipt cannot satisfy an isolated TEST leg',()=>{
    const report=buildHostedNightlyReport({binding,receipts:REQUIRED.map(id=>receipt(id,id==='J5.b'?{outcome:'FAIL'}:{}))});
    assert.deepEqual([report.journeys.length,report.required,report.executed,report.executionComplete,report.cleanupComplete],[9,23,19,false,false]);
    assert.equal(report.journeys.find(r=>r.journey==='J5').outcome,'FAIL');
    assert.equal(report.journeys.find(r=>r.journey==='J9').outcome,'NOT RUN');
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
test('planned completion reports separate deployed and TEST lanes, and continues after a failure',()=>{
    const testOnly=new Set(['J1.f','J2','J7.d','J9.a']);
    const report=buildHostedNightlyReport({binding,receipts:REQUIRED.map(id=>receipt(id,{
        scope:testOnly.has(id)?'stripe-test-mode-sandbox':'deployed-product',
        ...(id==='J5.b'?{outcome:'FAIL'}:{}),
    }))});
    assert.deepEqual(report.plannedExecution,{required:23,executed:23,executionComplete:true,cleanupComplete:true,
        deployed:{required:19,executed:19},testMode:{required:4,executed:4}});
    assert.equal(report.journeys.find(j=>j.journey==='J5').plannedOutcome,'FAIL');
    assert.equal(report.journeys.find(j=>j.journey==='J9').plannedOutcome,'PASS');
    assert.equal(report.journeys.find(j=>j.journey==='J9').outcome,'NOT RUN');
});
test('cross-scope, partially executed trial, duplicate and unclean TEST evidence stay uncredited',()=>{
    const report=buildHostedNightlyReport({binding,receipts:[
        receipt('J4.a',{scope:'stripe-test-mode-sandbox'}),receipt('J2'),receipt('J1.e',{executed:false}),
        receipt('J7.d',{scope:'stripe-test-mode-sandbox'}),receipt('J7.d',{scope:'stripe-test-mode-sandbox'}),
        receipt('J9.a',{scope:'stripe-test-mode-sandbox',cleanupVerified:false}),
    ]});
    assert.deepEqual(report.plannedExecution,{required:23,executed:1,executionComplete:false,cleanupComplete:false,
        deployed:{required:19,executed:0},testMode:{required:4,executed:1}});
    assert.equal(report.journeys.find(j=>j.journey==='J9').plannedOutcome,'HOLD');
});
test('visible Actions summary gives distinct deployed and TEST counts and all nine planned outcomes',()=>{
    const {renderHostedNightlySummary}=require('../hosted-nightly-report.cjs');
    const testOnly=new Set(['J1.f','J2','J7.d','J9.a']);
    const r=buildHostedNightlyReport({binding,receipts:REQUIRED.map(id=>receipt(id,{
        scope:testOnly.has(id)?'stripe-test-mode-sandbox':'deployed-product',
        ...(id==='J5.b'?{outcome:'FAIL'}:{}),
    }))});
    const s=renderHostedNightlySummary(r);
    assert.match(s,/23\/23 checks executed/);
    assert.match(s,/19\/19 deployed/);
    assert.match(s,/4\/4 Stripe TEST/);
    assert.match(s,/\| J2 \| PASS \|/);
    assert.match(s,/\| J5 \| FAIL \|/);
    assert.match(s,/\| J9 \| PASS \|/);
    assert.equal(s.split('\n').filter(l=>/^\| J[1-9] \|/.test(l)).length,9);
});
