"use strict";
// What a person approves for a selected nightly must be what the issuer would launch: prerequisites, shared runs, early stop, cleanup, quota.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { selectionPreview } = require('../selection-preview.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const custom = (...ids) => ({ mode: 'custom', ids });
const shown = (...ids) => {
    const r = selectionPreview({ request: custom(...ids) });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.preview;
};
const legs = (p) => p.launches.flatMap(l => l.legs.map(x => [x.leg, x.why]));

test('a picked check: its leg alone is launched, stops early, still cleans up, and only that check is judged', () => {
    const p = shown('J3.a::invariant:owner-bound');
    assert.deepEqual(p.judged, { wholeLegs: [], checks: ['J3.a::invariant:owner-bound'] });
    assert.deepEqual(p.launches, [{ job: 'coaching-j3-a', legs: [{ leg: 'J3.a', why: 'selected' }],
        journey: 'stops-once-the-picked-checks-and-their-account-setup-are-recorded', cleanup: 'required', coachingRequestsAtMost: 7 }]);
    assert.equal(p.notSelected.length, 22);
    assert.equal(p.scope, 'subset-only-never-counts-as-the-full-nightly');
});

test('prerequisites and shared runs are named before approval, never added silently', () => {
    assert.deepEqual(legs(shown('J1.b')), [['J1.a', 'needed-by-a-selected-leg'], ['J1.b', 'selected']]);
    assert.deepEqual(legs(shown('J8.c')), [['J8.a', 'shares-a-run-with-a-selected-leg'], ['J8.b', 'needed-by-a-selected-leg'], ['J8.c', 'selected']]);
    for (const leg of ['J1.f', 'J7.d']) assert.deepEqual(legs(shown(leg)), [[leg, 'selected']], 'each deletion leg runs alone');
    assert.deepEqual(selectionPreview({ request: custom('J1.b'), authorized: ['J1.b'] }),
        { ok: false, reason: 'plan-scope-not-authorized', detail: { legs: ['J1.a'] } });
});

test('the preview is the issuer\'s own plan for every leg, and the most coaching requests it can use is shown', () => {
    for (const leg of REQUIRED) {
        const p = shown(leg);
        const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha: 'b'.repeat(40) }, checkoutSha: 'c'.repeat(40),
            input: { request: custom(leg), authorized: p.authorizeLegs, runId: '7', attempt: 1 } });
        assert.deepEqual([p.authorizeLegs, p.launches.map(l => l.job)], [plan.legs, plan.runs.map(r => r.job)], leg);
        assert.equal(p.launches.every(l => l.journey === 'whole-journey' && l.cleanup === 'required'), true, leg);
    }
    assert.deepEqual(shown('J1.a', 'J3.a', 'J3.b', 'J8.a').coaching, { requestsAtMost: 17, dailyLimit: 20 });
});

test('a full run, an unknown check and a check that cannot be proven are refused with a reason', () => {
    assert.equal(selectionPreview({ request: { mode: 'full' } }).reason, 'preview-needs-a-selection');
    assert.equal(selectionPreview({}).reason, 'preview-needs-a-selection');
    assert.equal(selectionPreview({ request: custom('J3.a::not-a-check') }).reason, 'selection-unknown-id');
    const r = selectionPreview({ request: custom('J7.d::invariant:no-cloud-stt') });
    assert.equal(r.reason, 'selection-check-unavailable');
    assert.equal(r.detail.checks[0].check, 'J7.d::invariant:no-cloud-stt');
});
