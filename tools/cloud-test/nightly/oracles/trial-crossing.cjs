"use strict";
const { paymentWallVerdict } = require('./payment-wall.cjs');

const hold = (reason) => ({ outcome: 'HOLD', reason });
const fail = (reason) => ({ outcome: 'FAIL', reason });
const pass = (reason) => ({ outcome: 'PASS', reason });
const isTime = (n) => Number.isSafeInteger(n) && n >= 0;
const isCount = isTime;

/**
 * Score already-observed J1.e facts. No mutations, credentials, tokens, account IDs, or browser calls.
 * Ticks are ordered observations of one run-owned account in the browser's clock domain;
 * the browser adapter must separately verify that the exact expiry write was acknowledged and read back.
 */
function trialCrossingVerdicts(facts) {
    const noProof = hold('exact run-owned trial and release not verified');
    if (facts?.ownershipVerified !== true || facts?.releaseVerified !== true) {
        return { crossing: noProof, nextSignIn: noProof };
    }
    const { admittedAt, expiryObservedAt, stoppedAt, settledAt, signedInAgainAt } = facts;
    const timeline = [admittedAt, expiryObservedAt, stoppedAt, settledAt];
    if (facts.expiryReadBack !== true || !timeline.every(isTime) ||
        !(admittedAt < expiryObservedAt && expiryObservedAt < stoppedAt && stoppedAt <= settledAt)) {
        const unexercised = hold('recording before expiry and Stop after expiry not demonstrated');
        return { crossing: unexercised, nextSignIn: unexercised };
    }
    let crossing;
    if (!isCount(facts.completedRowsForTake) || !isCount(facts.otherCompletedRows) ||
        typeof facts.sameAdmittedTake !== 'boolean' || typeof facts.saveConfirmed !== 'boolean') {
        crossing = hold('same-take save and row counts not fully observed');
    } else if (!facts.sameAdmittedTake || !facts.saveConfirmed ||
        facts.completedRowsForTake !== 1 || facts.otherCompletedRows !== 0) {
        crossing = fail('admitted take did not save exactly once');
    } else {
        crossing = pass('admitted take saved exactly once after expiry');
    }
    // A well-observed save failure does not suppress a separately exercised fresh sign-in.
    let nextSignIn;
    if (!isTime(signedInAgainAt) || signedInAgainAt <= settledAt ||
        facts.oldSessionSignedOut !== true || facts.freshAuthenticationObserved !== true) {
        nextSignIn = hold('new sign-in after the completed Stop was not observed');
    } else {
        const wall = paymentWallVerdict(facts.wall);
        nextSignIn = { outcome: wall.outcome, reason: wall.detail };
    }
    return { crossing, nextSignIn };
}

module.exports = { trialCrossingVerdicts };
