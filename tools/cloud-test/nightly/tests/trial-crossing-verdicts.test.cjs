'use strict';
// J1.e scoring: a take admitted before the trial expires must save exactly once after Stop, and the next fresh
// sign-in must meet the payment wall. Unproven ownership, an unexercised crossing or an unobserved fact is HOLD,
// never PASS.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { trialCrossingVerdicts } = require('../oracles/trial-crossing.cjs');

const wall = Object.freeze({ wallShown: true, payActionVisible: true, deleteOffered: true, deletePromoted: false, historyVisible: false,
    progressVisible: false, pdfVisible: false, exportVisible: false, recordStartEnabled: false });
const healthy = Object.freeze({ ownershipVerified: true, releaseVerified: true, expiryReadBack: true,
    admittedAt: 1, expiryObservedAt: 3, stoppedAt: 4, settledAt: 5, signedInAgainAt: 7,
    sameAdmittedTake: true, saveConfirmed: true, completedRowsForTake: 1, otherCompletedRows: 0,
    oldSessionSignedOut: true, freshAuthenticationObserved: true, wall });
const facts = (o = {}) => ({ ...healthy, ...o });

const SAVED = { outcome: 'PASS', reason: 'admitted take saved exactly once after expiry' };
const WALLED = { outcome: 'PASS', reason: 'walled: pay offered, delete available but not promoted, no past data' };
const NOT_OWNED = { outcome: 'HOLD', reason: 'exact run-owned trial and release not verified' };
const NOT_CROSSED = { outcome: 'HOLD', reason: 'recording before expiry and Stop after expiry not demonstrated' };
const UNCOUNTED = { outcome: 'HOLD', reason: 'same-take save and row counts not fully observed' };
const NOT_ONCE = { outcome: 'FAIL', reason: 'admitted take did not save exactly once' };
const NO_SIGN_IN = { outcome: 'HOLD', reason: 'new sign-in after the completed Stop was not observed' };

test('a take recorded before expiry, saved once after Stop, then a walled fresh sign-in passes both rows', () => {
    assert.deepEqual(trialCrossingVerdicts(facts()), { crossing: SAVED, nextSignIn: WALLED });
    // Stop and settle may land on the same tick.
    assert.deepEqual(trialCrossingVerdicts(facts({ stoppedAt: 5, settledAt: 5 })), { crossing: SAVED, nextSignIn: WALLED });
});

test('scoring reads the facts and changes nothing in them', () => {
    const frozen = Object.freeze(facts({ wall: Object.freeze({ ...wall }) }));
    const before = JSON.stringify(frozen);
    assert.deepEqual(trialCrossingVerdicts(frozen), { crossing: SAVED, nextSignIn: WALLED });
    assert.equal(JSON.stringify(frozen), before);
});

test('without exactly true ownership and release proof both rows hold, however good the rest looks', () => {
    for (const changed of [{ ownershipVerified: false }, { ownershipVerified: 'true' }, { ownershipVerified: 1 },
        { ownershipVerified: undefined }, { releaseVerified: false }, { releaseVerified: 'yes' }, { releaseVerified: undefined }])
        assert.deepEqual(trialCrossingVerdicts(facts(changed)), { crossing: NOT_OWNED, nextSignIn: NOT_OWNED }, JSON.stringify(changed));
    for (const nothing of [undefined, null, {}])
        assert.deepEqual(trialCrossingVerdicts(nothing), { crossing: NOT_OWNED, nextSignIn: NOT_OWNED });
});

test('without a read-back expiry both rows hold', () => {
    for (const expiryReadBack of [false, 'true', 1, undefined])
        assert.deepEqual(trialCrossingVerdicts(facts({ expiryReadBack })), { crossing: NOT_CROSSED, nextSignIn: NOT_CROSSED });
});

test('the crossing must be recording, then expiry, then Stop, then settle, in that order', () => {
    for (const order of [
        { admittedAt: 3 },                       // admitted on the expiry tick, not before it
        { admittedAt: 4 },                       // admitted after expiry
        { expiryObservedAt: 4 },                 // Stop on the expiry tick, not after it
        { expiryObservedAt: 6 },                 // expiry only after Stop
        { settledAt: 3 },                        // settled before Stop
        { admittedAt: 5, expiryObservedAt: 3, stoppedAt: 4, settledAt: 1 },
    ]) assert.deepEqual(trialCrossingVerdicts(facts(order)), { crossing: NOT_CROSSED, nextSignIn: NOT_CROSSED }, JSON.stringify(order));
});

test('a tick that is not a safe non-negative integer is not a crossing', () => {
    for (const field of ['admittedAt', 'expiryObservedAt', 'stoppedAt', 'settledAt'])
        for (const value of [undefined, null, -1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 2])
            assert.deepEqual(trialCrossingVerdicts(facts({ [field]: value })), { crossing: NOT_CROSSED, nextSignIn: NOT_CROSSED },
                `${field}=${String(value)}`);
    // Zero is a real tick.
    assert.deepEqual(trialCrossingVerdicts(facts({ admittedAt: 0 })).crossing, SAVED);
});

test('unobserved row counts or same-take facts hold the crossing but not a sign-in that was observed', () => {
    for (const changed of [
        { completedRowsForTake: undefined }, { completedRowsForTake: '1' }, { completedRowsForTake: -1 }, { completedRowsForTake: 1.5 },
        { otherCompletedRows: undefined }, { otherCompletedRows: null }, { otherCompletedRows: -1 },
        { sameAdmittedTake: undefined }, { sameAdmittedTake: 'true' }, { saveConfirmed: undefined }, { saveConfirmed: 1 },
    ]) assert.deepEqual(trialCrossingVerdicts(facts(changed)), { crossing: UNCOUNTED, nextSignIn: WALLED }, JSON.stringify(changed));
});

test('a lost, duplicated, unconfirmed or different take fails the crossing and still scores the sign-in', () => {
    for (const changed of [
        { completedRowsForTake: 0 }, { completedRowsForTake: 2 }, { otherCompletedRows: 1 },
        { saveConfirmed: false }, { sameAdmittedTake: false },
        { completedRowsForTake: 0, otherCompletedRows: 1 },   // the save landed under another take
    ]) assert.deepEqual(trialCrossingVerdicts(facts(changed)), { crossing: NOT_ONCE, nextSignIn: WALLED }, JSON.stringify(changed));
});

test('the next sign-in must be fresh, after settle, with the old session signed out', () => {
    for (const changed of [
        { signedInAgainAt: undefined }, { signedInAgainAt: 5 }, { signedInAgainAt: 4 }, { signedInAgainAt: -7 }, { signedInAgainAt: '7' },
        { oldSessionSignedOut: false }, { oldSessionSignedOut: 'true' }, { oldSessionSignedOut: undefined },
        { freshAuthenticationObserved: false }, { freshAuthenticationObserved: 1 }, { freshAuthenticationObserved: undefined },
    ]) assert.deepEqual(trialCrossingVerdicts(facts(changed)), { crossing: SAVED, nextSignIn: NO_SIGN_IN }, JSON.stringify(changed));
});

test('the sign-in row carries the payment wall verdict and its detail as the reason', () => {
    assert.deepEqual(trialCrossingVerdicts(facts({ wall: { ...wall, wallShown: false } })).nextSignIn,
        { outcome: 'FAIL', reason: 'no payment wall' });
    assert.deepEqual(trialCrossingVerdicts(facts({ wall: { ...wall, historyVisible: true, recordStartEnabled: true } })).nextSignIn,
        { outcome: 'FAIL', reason: 'History is reachable; recording can start' });
    assert.deepEqual(trialCrossingVerdicts(facts({ wall: { ...wall, deletePromoted: true } })).nextSignIn,
        { outcome: 'FAIL', reason: 'deleting the account is promoted over paying' });
    // A wall that was never observed is not a pass.
    assert.deepEqual(trialCrossingVerdicts(facts({ wall: undefined })).nextSignIn.outcome, 'HOLD');
    assert.deepEqual(trialCrossingVerdicts(facts({ wall: { ...wall, exportVisible: 'false' } })).nextSignIn,
        { outcome: 'HOLD', reason: 'not observed: exportVisible' });
    // The wall is not read until a fresh sign-in is proven.
    assert.deepEqual(trialCrossingVerdicts(facts({ oldSessionSignedOut: false, wall: { ...wall, wallShown: false } })).nextSignIn, NO_SIGN_IN);
});
