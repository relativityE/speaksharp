"use strict";
const { verify } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { exerciseTrialCrossing } = require('./trial-crossing-step.cjs');
const { BINDING_SHAPE } = require('./oracles/canary-trial-end.cjs');
const { serverRefusesVerdict } = require('./oracles/payment-wall.cjs');

const ROUTES = Object.freeze(['start', 'save', 'coaching']);
const hold = (reason) => ({ outcome: 'HOLD', reason });

/** Offline harness only. A caller cannot select a URL, pass a token to a transport, or reach a production adapter here. */
async function exerciseDisposableJ1e({ request, identity, signature, fixtureKey, fixture } = {}) {
    const denied = (reason) => ({ crossing: hold(reason), nextSignIn: hold(reason), serverDenial: hold(reason), cleanupVerified: null });
    const target = request?.trialEnd;
    if (request?.authorized !== true || target?.ackGranted !== true || fixture?.kind !== 'in-process-disposable') {
        return denied('disposable fixture admission required');
    }
    // The signed fixture envelope authenticates the exact request fields, not a reusable test email prefix.
    const { runBinding, uid, email, runPrefix } = target;
    if (!/^[a-f0-9]{40}$/.test(request.expectedSha ?? '') || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uid ?? '') ||
        runPrefix !== 'rwt-journey-' || typeof email !== 'string' || !email.startsWith(runPrefix) || !email.endsWith('@example.test') ||
        !runBinding || !isDeepStrictEqual(Object.keys(runBinding).sort(), Object.keys(BINDING_SHAPE).sort()) ||
        !Object.entries(BINDING_SHAPE).every(([k, re]) => typeof runBinding[k] === 'string' && re.test(runBinding[k]))) {
        return denied('invalid disposable account binding');
    }
    const expected = JSON.stringify(['j1e-offline/v1', request.expectedSha, uid, email, runPrefix, runBinding, request.reservedServerProbe === true]);
    try {
        if (identity !== expected || fixtureKey?.type !== 'public' || fixtureKey.asymmetricKeyType !== 'ed25519' ||
            !Buffer.isBuffer(signature) || signature.length !== 64 || !verify(null, Buffer.from(expected), fixtureKey, signature)) {
            return denied('signed fixture identity did not bind this request');
        }
    } catch {
        return denied('signed fixture identity was not verified');
    }
    let serverDenial = hold('expired-session probes did not execute');
    const { ports, expireSessionProbe } = fixture;
    let attempted = false;
    const result = await exerciseTrialCrossing(request, {
        ...ports,
        async verifyOwnedAccount(t) {
            const user = await ports.trialEnd.getUser(t.uid);
            return user?.email === t.email && user?.appMetadata?.canary === true &&
                isDeepStrictEqual(user.appMetadata.ct_run, t.runBinding) && await ports.verifyOwnedAccount(t) === true;
        },
        async signOutThenSignInFresh() {
            const fresh = await ports.signOutThenSignInFresh();
            if (!attempted && fresh?.authenticatedFresh === true && fresh.oldSessionSignedOut === true && fresh.authenticatedUid === uid &&
                request.reservedServerProbe === true && await ports.readServedSha() === request.expectedSha) {
                attempted = true;
                const probes = [];
                for (const name of ROUTES) {
                    try {
                        const witness = await expireSessionProbe(name);
                        if (!Number.isInteger(witness?.status) || witness.status < 100 || witness.status > 599) continue;
                        probes.push({ name, status: witness.status, providerWorkObserved: witness.providerWorkObserved });
                    } catch { /* Retain other independent observations; never retry a probe. */ }
                }
                const score = serverRefusesVerdict(probes, ROUTES);
                serverDenial = { outcome: score.outcome, reason: score.detail };
            }
            return fresh?.authenticatedUid === uid ? fresh : null;
        },
    });
    const observedServerDenial = serverDenial;
    if (attempted && result.releaseVerified !== true) serverDenial = hold('exact release did not remain verified');
    else if (serverDenial.outcome === 'PASS' && result.cleanupVerified !== true) serverDenial = hold('owned test cleanup not verified');
    return { ...result, serverDenial, observedServerDenial };
}
module.exports = { exerciseDisposableJ1e };
