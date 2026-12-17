"use strict";
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreBillingSandbox } = require('../billing-sandbox-receipt.cjs');
const { billingFixture: fixture, REQUIRED_STEPS } = require('./billing-sandbox-fixture.cjs');
const stem = 'billing-local-stack';
test('J2 and J9.a accept only their exact TEST workflow path, with each real receipt row', () => {
    for (const leg of ['J2','J9.a']) {
        const r = scoreBillingSandbox(fixture(leg));
        assert.equal(r.outcome,'PASS');
        assert.equal(r.proofScope,'stripe-test-mode-sandbox');
        assert.equal(r.countsAsDeployedExecution,false);
        assert.deepEqual(r.assertions.map(x=>x.step),REQUIRED_STEPS[leg==='J2'?'conversion':'paid_account_kept']);
        assert.ok(r.assertions.every(x=>x.outcome==='PASS'));
    }
});
test('partial receipt distinguishes exact failed step, earlier PASS and missing later execution', () => {
    const r = scoreBillingSandbox(fixture('J9.a',{failureStage:'progress_opens'}));
    assert.equal(r.outcome,'FAIL');
    assert.equal(r.assertions.find(x=>x.step==='history_opens').outcome,'PASS');
    assert.equal(r.assertions.find(x=>x.step==='progress_opens').outcome,'FAIL');
    assert.equal(r.assertions.find(x=>x.step==='portal_plan_shown').outcome,'NOT RUN');
    assert.ok(!JSON.stringify(r).includes('private-fixture-detail'));
    assert.ok(!scoreBillingSandbox(fixture('J2',{failureStage:'conversion'})).assertions.some(x=>x.outcome==='FAIL'));
});
test('no J9.b, live mode, stale SHA, wrong attempt or cross-leg receipt', () => {
    const f = fixture('J2');
    assert.equal(scoreBillingSandbox({...f,expected:{...f.expected,leg:'J9.b'}}).reason,'billing-leg-not-authorized');
    assert.equal(scoreBillingSandbox({...f,expected:{...f.expected,leg:'J9.a'}}).reason,'billing-run-identity-mismatch');
    for (const edit of [{headSha:'b'.repeat(40)},{attempt:2},{event:'schedule'},{jobName:'account deletion J1.f + J7.d (local stack, test mode)'},{jobName:undefined}]) {
        assert.equal(scoreBillingSandbox({...f,run:{...f.run,...edit}}).reason,'billing-run-identity-mismatch');
    }
    assert.equal(scoreBillingSandbox(fixture('J2',{stripeMode:'live'})).reason,'billing-test-mode-receipt-not-bound');
});
test('updated checksum alone cannot rewrite the existing trusted scorer result', () => {
    const f = fixture('J2');
    f.write('combined',{result:'PASSED'});
    assert.equal(scoreBillingSandbox(f).reason,'billing-combined-rescore-mismatch');
    f.files.set(`${stem}-receipt.sha256`,Buffer.from('bad-checksum'));
    assert.equal(scoreBillingSandbox(f).reason,'billing-artifact-digest-mismatch');
});
