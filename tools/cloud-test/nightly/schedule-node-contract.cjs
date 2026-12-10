"use strict";
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { NIGHTLY, STRICT, preflightMatches } = require('./release-binding-policy.cjs');
const { ALL_LEGS, JOURNEY_IDS } = require('./journey-plan.cjs');

const EXCLUDED = 'J9.b'; // Post-MVP live-paid proof; this schedule cannot authorize it.
const TEST_MODE = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
const REQUIRED = Object.freeze(ALL_LEGS.filter(({id}) => id !== EXCLUDED).map(({id}) => id));
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MODE = 'offline-disposable-contract';
const SAFE_CODE = /^[a-z][a-z0-9-]{0,63}$/;
const deny = (reason) => ({ admitted: false, reason });
const modeFor = id => TEST_MODE.has(id) ? 'stripe-test-mode-sandbox' : 'disposable-fixture';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * Offline schedule-to-Node contract. No default policy, registry, durable claim,
 * production admission, deploy authority, dispatch credential, or network path.
 */
async function exerciseScheduledContract({ event, policyBytes, pinnedPolicyDigest, registry, viewRelease, claimOccurrence, releasePolicy = STRICT } = {}) {
    if (![STRICT, NIGHTLY].includes(releasePolicy)) return deny('unknown-release-policy');
    if (event?.name !== 'schedule' || event.ref !== 'refs/heads/main' || event.attempt !== 1 ||
        !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T03:00:00Z$/.test(event.slot ?? '') || !SHA.test(event.sha ?? '')) {
        return deny('invalid-scheduled-occurrence');
    }
    if (!Buffer.isBuffer(policyBytes) || policyBytes.byteLength > 8192 || !DIGEST.test(pinnedPolicyDigest ?? '') ||
        pinnedPolicyDigest !== digest(policyBytes)) return deny('standing-policy-not-verified');
    let policy;
    try { policy = JSON.parse(policyBytes.toString('utf8')); } catch { return deny('invalid-standing-policy'); }
    const expected = { mode: MODE, slot: event.slot, sha: event.sha, adapters: REQUIRED.map(id => ({ id, mode: modeFor(id) })) };
    if (!isDeepStrictEqual(policy, expected)) return deny('standing-policy-scope-mismatch');
    if (!registry || !isDeepStrictEqual(Object.keys(registry).sort(), [...REQUIRED].sort()) ||
        REQUIRED.some(id => registry[id]?.mode !== modeFor(id) || typeof registry[id]?.execute !== 'function')) {
        return deny('required-adapter-missing-or-unapproved');
    }
    const isCurrent = async () => {
        try {
            const observed = await viewRelease?.();
            return preflightMatches(releasePolicy, observed, event.sha);
        } catch { return false; }
    };
    if (!await isCurrent()) return deny('stale-or-unverified-release');
    try {
        // Claim by occurrence only, not by release or policy digest; a second SHA can't rerun this slot.
        if (await claimOccurrence?.(event.slot) !== true) return deny('occurrence-already-claimed-or-unavailable');
    } catch { return deny('occurrence-already-claimed-or-unavailable'); }

    const results = new Map();
    let stop;
    for (const id of REQUIRED) {
        if (!stop && !await isCurrent()) stop = 'release-drift';
        if (stop) { results.set(id, { outcome: 'NOT RUN', reason: stop }); continue; }
        try {
            const verdict = await registry[id].execute();
            // Allow only structured, scrubbed fixture codes, not free text from browser/network input.
            const assertions = Array.isArray(verdict?.assertions) ? verdict.assertions.filter(a =>
                typeof a?.id === 'string' && /^[a-z0-9_-]{1,96}$/.test(a.id) &&
                ['PASS', 'FAIL', 'HOLD', 'NOT RUN'].includes(a.outcome) && SAFE_CODE.test(a.reason ?? ''))
                .map(a => ({id: a.id, outcome: a.outcome, reason: a.reason})) : [];
            if (!['PASS', 'FAIL'].includes(verdict?.outcome) || !SAFE_CODE.test(verdict?.reason ?? '') || verdict.cleanupVerified !== true) {
                results.set(id, { outcome: 'HOLD', reason: 'verdict-or-cleanup-unverified', assertions });
                stop = 'adapter-evidence-unverified';
            } else {
                results.set(id, { outcome: verdict.outcome, reason: verdict.reason, assertions });
            }
        } catch {
            results.set(id, { outcome: 'HOLD', reason: 'adapter-did-not-return-proof' });
            stop = 'adapter-evidence-unverified';
        }
    }
    if (!stop && !await isCurrent()) stop = 'release-drift-after-last-adapter';
    results.set(EXCLUDED, { outcome: 'NOT RUN', reason: 'approved-post-mvp-live-paid-exclusion' });
    const journeys = JOURNEY_IDS.map(journey => ({
        journey, subtests: ALL_LEGS.filter(({id}) => id.split('.')[0] === journey)
            .map(({id}) => ({ id, mode: id === EXCLUDED ? 'excluded' : modeFor(id), ...results.get(id) })),
    }));
    return { admitted: true, proofScope: MODE, releaseSha: event.sha, slot: event.slot, stop: stop ?? null, journeys,
        required: REQUIRED.length, completed: REQUIRED.filter(id => ['PASS', 'FAIL'].includes(results.get(id)?.outcome)).length };
}
module.exports = { exerciseScheduledContract, REQUIRED, modeFor };
