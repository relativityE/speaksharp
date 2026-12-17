"use strict";
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { judgeTrialRefusalReceipts: judge } = require('../trial-refusal-receipts.cjs');
const sha = 'a'.repeat(40);
const requestId = '9cb246f4-ae18-4080-b7b0-ec6e7510c417';
const proof = () => ({
    binding: { expectedRelease: sha, beforeRelease: sha, afterRelease: sha, ownedIdentityVerified: true, freshSignInVerified: true },
    start: { status: 200, body: { can_start: false, error: 'trial_expired' } },
    save: { status: 200, body: { new_session: null, usage_exceeded: true, error: 'trial_expired' },
        ownedTakeCountBefore: 1, ownedTakeCountAfter: 1 },
    coaching: { status: 403, requestId, body: { code: 'access_denied', diagnostics: { schema_version: 'coaching_diagnostic_v1',
        status: 403, request_id: requestId, reason: 'access_denied', client_release_id: sha, phase: 'entitlement',
        provider_attempts: 0, provider: 'none', outcome: 'failure' } } },
});
const outcomes = p => Object.values(judge(p)).map(x => x.outcome);
test('the two RPCs can refuse inside HTTP 200; coaching is separately bound to its exact diagnostics', () => {
    assert.deepEqual(outcomes(proof()), ['PASS', 'PASS', 'PASS']);
});
test('authentication rejection, release drift, and missing provider observations never earn a pass', () => {
    const p = proof(); p.start.status = 401; delete p.coaching.body.diagnostics.provider_attempts;
    assert.deepEqual(outcomes(p), ['HOLD', 'PASS', 'HOLD']);
    p.binding.afterRelease = 'b'.repeat(40);
    assert.deepEqual(outcomes(p), ['HOLD', 'HOLD', 'HOLD']);
});
test('wrong consent phase, accepted start or save, and paid provider work cannot look healthy', () => {
    const p = proof(); p.start.body.can_start = true; p.save.ownedTakeCountAfter = 2; p.coaching.body.diagnostics.phase = 'consent';
    assert.deepEqual(outcomes(p), ['FAIL', 'FAIL', 'FAIL']);
    p.coaching.body.diagnostics.provider_attempts = 1;
    assert.equal(judge(p).coaching.reason, 'provider-ran-for-expired-trial');
});
test('a cached diagnostic with a different request never qualifies', () => {
    const p = proof(); p.coaching.body.diagnostics.request_id = 'd70fe80e-8ad1-41c6-8cac-4dce5c4b1dc0';
    assert.equal(judge(p).coaching.outcome, 'HOLD');
});
