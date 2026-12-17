"use strict";
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { billingFixture } = require('./billing-sandbox-fixture.cjs');
const { scoreWeeklyBillingParity } = require('../weekly-billing-parity.cjs');
const sha = 'a'.repeat(40);
function replay(renewal = {}, expiry = {}) {
    return scoreWeeklyBillingParity({
        expectedSha:sha,
        renewal:billingFixture('J9.a',{companion:'renewal_recovery',id:21,...renewal}),
        expiry:billingFixture('J9.a',{companion:'portal_expiry',id:22,...expiry}),
    });
}
test('both actual TEST workflow receipt shapes cover all seven weekly signals without claiming live or base J9.a', () => {
    const r = replay();
    assert.equal(r.outcome,'PASS');
    assert.equal(r.countsAsDeployedExecution,false);
    assert.equal(r.countsAsBaseJ9a,false);
    assert.equal(r.sameAccountContinuity.outcome,'NOT RUN');
    assert.deepEqual(r.signals.map(s=>s.name), ['checkout_and_webhook','paid_renewal','renewal_invoice_failure',
        'recover_same_invoice','entitlement_after_scheduled_cancel','entitlement_after_terminal_expiry','owned_stack_and_test_clock_cleanup']);
    assert.ok(r.signals.every(s=>s.outcome==='PASS'));
});
test('no conversion or kept-account receipt can substitute for the weekly companions', () => {
    const r = scoreWeeklyBillingParity({expectedSha:sha,renewal:billingFixture('J2'),expiry:billingFixture('J9.a')});
    assert.ok(r.signals.every(s=>s.outcome==='HOLD'));
});
test('same child, live mode, missing teardown, or failed recovery cannot fake full parity', () => {
    const same = replay({}, {id:21});
    assert.equal(same.outcome,'HOLD');
    assert.equal(same.signals.find(s=>s.name==='entitlement_after_terminal_expiry').outcome,'HOLD');
    assert.equal(replay({stripeMode:'live'}).outcome,'HOLD');
    assert.equal(replay({}, {cleanup:'failure'}).signals.at(-1).outcome,'HOLD');
    const failed = replay({failureStage:'recovery_paid'});
    assert.equal(failed.outcome,'FAIL');
    assert.equal(failed.signals.find(s=>s.name==='recover_same_invoice').outcome,'FAIL');
    assert.equal(failed.signals.find(s=>s.name==='entitlement_after_terminal_expiry').outcome,'PASS');
});
