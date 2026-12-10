"use strict";
const { endRunOwnedTrial } = require('./oracles/canary-trial-end.cjs');
const { trialCrossingVerdicts } = require('./oracles/trial-crossing.cjs');
const exactSha = /^[a-f0-9]{40}$/;
const safeHold = (reason) => ({ crossing: { outcome: 'HOLD', reason }, nextSignIn: { outcome: 'HOLD', reason } });

/**
 * Browser-adapter seam for an already-created, run-bound disposable account.
 * Every port must be bounded; browser/sign-in/cleanup ports are not installed here.
 * Release verification and ownership are checked again before any expiry write.
 * Do not leak port errors, account IDs, tokens or timestamps into the grouped receipt.
 */
async function exerciseTrialCrossing(req, ports) {
    if (req?.authorized !== true || req?.trialEnd?.ackGranted !== true || !exactSha.test(req?.expectedSha ?? '')) {
        return { ...safeHold('exact release and owned-trial probe not authorized'), cleanupVerified: null };
    }
    let owned = false;
    let cleanupVerified = null;
    let releaseVerified = false;
    let results = safeHold('trial crossing not completely observed');
    let stage = 'initial readback';
    try {
        if (await ports.readServedSha() !== req.expectedSha) {
            return { ...safeHold('served release does not match'), cleanupVerified };
        }
        owned = await ports.verifyOwnedAccount(req.trialEnd) === true;
        if (!owned) return { ...safeHold('test account ownership not verified'), cleanupVerified };
        stage = 'admission';
        const admitted = await ports.admitRecording();
        if (admitted?.recording !== true) throw new Error('not recording');
        stage = 'expiry';
        if (await ports.readServedSha() !== req.expectedSha) throw new Error('release drift');
        if(req.requireServerAdmissionTime===true&&!Number.isSafeInteger(admitted.serverAdmittedAtMs))
            throw new Error('server take admission not proven');
        const changed = await endRunOwnedTrial(ports.trialEnd, { ...req.trialEnd, nowMs: ports.now(),
            ...(req.requireServerAdmissionTime===true?{takeAdmittedAtMs:admitted.serverAdmittedAtMs}:{}) });
        const expiry = await ports.observeExpiryReadback(changed.expiresAt);
        if (expiry?.exactValue !== true) throw new Error('expiry readback missing');
        stage = 'save';
        const save = await ports.stopAndObserveSameTake(admitted.takeKey);
        stage = 'fresh sign-in';
        let fresh;
        try { fresh = await ports.signOutThenSignInFresh(); } catch { fresh = null; }
        stage = 'final release readback';
        releaseVerified = await ports.readServedSha() === req.expectedSha;
        results = trialCrossingVerdicts({
            ownershipVerified: true, releaseVerified, expiryReadBack: true,
            admittedAt: admitted.tick, expiryObservedAt: expiry.tick, stoppedAt: save?.stopTick,
            settledAt: save?.settledTick, signedInAgainAt: fresh?.tick,
            sameAdmittedTake: save?.sameTake, saveConfirmed: save?.confirmed,
            completedRowsForTake: save?.completedForTake, otherCompletedRows: save?.completedOthers,
            oldSessionSignedOut: fresh?.oldSessionSignedOut, freshAuthenticationObserved: fresh?.authenticatedFresh, wall: fresh?.wall,
        });
    } catch {
        results = safeHold(`${stage} did not produce verified evidence`);
    } finally {
        if (owned) {
            try { cleanupVerified = await ports.cleanupOnlyOwnedAccount(req.trialEnd) === true; }
            catch { cleanupVerified = false; }
        }
    }
    // Keep witnessed assertions separate from qualification when teardown can't be proven.
    const qualified = { ...results };
    if (cleanupVerified !== true) {
        for (const key of ['crossing', 'nextSignIn']) {
            if (qualified[key].outcome === 'PASS') qualified[key] = { outcome: 'HOLD', reason: 'owned test cleanup not verified' };
        }
    }
    return { ...qualified, observed: results, cleanupVerified, releaseVerified };
}

module.exports = { exerciseTrialCrossing };
