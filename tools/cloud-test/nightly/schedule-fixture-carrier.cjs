"use strict";
const { isDeepStrictEqual } = require('node:util');
const { exerciseScheduledContract, REQUIRED, modeFor } = require('./schedule-node-contract.cjs');
const { bindOrdinaryReplay } = require('./schedule-ordinary-bridge.cjs');
const { exerciseDisposableJ1e } = require('./j1e-disposable.cjs');
const { scoreSandboxDeletion } = require('./j1f-j7d-sandbox-receipt.cjs');
const { scoreBillingSandbox } = require('./billing-sandbox-receipt.cjs');
const SPECIAL = new Set(['J1.e', 'J1.f', 'J2', 'J7.d', 'J9.a']);
const EMPTY = { outcome: 'HOLD', reason: 'carrier-adapter-not-bound', cleanupVerified: false };

/** Integrates the actual receipt adapters in one offline fixture occurrence. Deliberately has no dispatch implementation. */
async function runFixtureCarrier({ event, fixture, policyBytes, pinnedPolicyDigest, viewRelease, claimOccurrence, releasePolicy } = {}) {
    if (fixture?.kind !== 'in-process-disposable' || !event) return { admitted: false, reason: 'fixture-carrier-only' };
    event = Object.freeze({ ...event });
    const context = Object.freeze({ releaseSha: event.sha, slot: event.slot, attempt: event.attempt });
    const accept = async (port, leg) => {
        if (typeof port !== 'function') return null;
        const envelope = await port(context, leg);
        return isDeepStrictEqual(envelope?.context, context) ? envelope.data : null;
    };
    let deletion;
    const ordinary = typeof fixture.ordinaryArtifact === 'function' ? bindOrdinaryReplay(fixture.ordinaryArtifact) : fixture.regular;
    const registry = {};
    for (const id of REQUIRED) {
        const port = SPECIAL.has(id) ? id === 'J1.e' ? fixture.trial : id === 'J1.f' || id === 'J7.d'
            ? fixture.deletion : fixture.billing : ordinary?.[id];
        if (typeof port !== 'function') continue; // Admission rejects incomplete registry before claiming or invoking anything.
        registry[id] = { mode: modeFor(id), async execute() {
            if (!SPECIAL.has(id)) return await accept(port, id) ?? EMPTY;
            if (id === 'J1.e') {
                const data = await accept(port, id);
                if (data?.request?.expectedSha !== context.releaseSha) return EMPTY;
                const r = await exerciseDisposableJ1e(data);
                const assertions = [
                    { id: 'crossed-take-once', outcome: r.observed?.crossing?.outcome ?? 'HOLD' },
                    { id: 'fresh-sign-in-wall', outcome: r.observed?.nextSignIn?.outcome ?? 'HOLD' },
                    { id: 'expired-server-refusal', outcome: r.observedServerDenial?.outcome ?? 'HOLD' },
                ].map(a => ({...a, reason: 'disposable-trial-observation'}));
                const qualified = [r.crossing.outcome, r.nextSignIn.outcome, r.serverDenial.outcome];
                return { outcome: qualified.includes('HOLD') ? 'HOLD' : qualified.includes('FAIL') ? 'FAIL' : 'PASS',
                    reason: 'disposable-trial-verdict', cleanupVerified: r.cleanupVerified === true, assertions };
            }
            if (id === 'J1.f' || id === 'J7.d') {
                deletion ??= (async () => {
                    const data = await accept(port, 'J1.f+J7.d');
                    return data?.expected?.sha === context.releaseSha ? scoreSandboxDeletion(data) : null;
                })();
                const r = (await deletion)?.legs?.[id];
                return r ? { outcome: r.outcome, reason: 'sandbox-deletion-verdict', cleanupVerified: r.outcome === 'PASS',
                    assertions: [{ id: 'account-deletion', outcome: r.outcome, reason: 'sandbox-deletion-verdict' }] } : EMPTY;
            }
            const data = await accept(port, id);
            if (data?.expected?.sha !== context.releaseSha || data?.expected?.leg !== id) return EMPTY;
            const r = scoreBillingSandbox(data);
            return { outcome: r.outcome, reason: r.reason, cleanupVerified: r.cleanupVerified === true,
                assertions: r.assertions.map(a => ({ id: a.step, outcome: a.outcome, reason: a.reason })) };
        } };
    }
    return exerciseScheduledContract({ event, registry, policyBytes, pinnedPolicyDigest, viewRelease, claimOccurrence, releasePolicy });
}
module.exports = { runFixtureCarrier };
