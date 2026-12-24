"use strict";
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { finaliseLocalStackReceipt } = require('../../../tests/billing/user-journey/localStackReceipt.mjs');
const { REQUIRED_STEPS } = require('../../../tests/billing/user-journey/journeySteps.mjs');
const JOURNEY = Object.freeze({ J2: 'conversion', 'J9.a': 'paid_account_kept' });
// Parity companions are independent observations. They never stand in for J9.a paid_account_kept.
const COMPANIONS = Object.freeze(['renewal_recovery', 'portal_expiry']);
const STEM = 'billing-local-stack';
const SCOPE = 'stripe-test-mode-sandbox';
const HASH = bytes => createHash('sha256').update(bytes).digest('hex');

function scoreBillingSandbox({ expected, run, steps, files } = {}) {
    const { id, sha, attempt } = expected ?? {};
    const leg = expected?.leg;
    const companion = expected?.companion;
    const known = Object.hasOwn(JOURNEY, leg) && (companion === undefined || (leg === 'J9.a' && COMPANIONS.includes(companion)));
    const journey = known ? companion ?? JOURNEY[leg] : null;
    const required = REQUIRED_STEPS[journey] ?? [];
    const row = (step, outcome, reason) => ({ step, outcome, reason });
    const wrap = (outcome, reason, assertions, cleanupVerified = false) => ({ leg: known ? leg : null, journey, proofScope: SCOPE,
        countsAsDeployedExecution: false, outcome, reason, assertions, cleanupVerified });
    const hold = reason => wrap('HOLD', reason, required.map(step => row(step, 'NOT RUN', reason)));
    if (!known) return hold('billing-leg-not-authorized');
    if (!/^[1-9][0-9]{0,19}$/.test(String(id)) || !/^[1-9][0-9]{0,5}$/.test(String(attempt)) ||
        !/^[a-f0-9]{40}$/.test(sha ?? '') || run?.repo !== 'relativityE/speaksharp' ||
        run.path !== '.github/workflows/billing-local-stack-journey.yml' ||
        run.jobName !== ('billing '+journey+' (local stack, test mode)') || run.event !== 'workflow_dispatch' ||
        run.status !== 'completed' || run.branch !== 'main' || run.headSha !== sha || String(run.id) !== String(id) ||
        String(run.attempt) !== String(attempt) || run.artifactName !== `${STEM}-${journey}-${id}`) {
        return hold('billing-run-identity-mismatch');
    }
    return scoreSandboxFiles({ leg, journey, sha, stackRun: `${STEM}-${id}-${attempt}`, steps, files });
}

/**
 * The receipt part of the score, once the run is known to be this leg's: the checksums, the trusted finaliser's rescore, the
 * test-mode receipt binding and the per-step rows. The hosted nightly report calls it too (nightly audit Dec 23), so a recorded
 * product failure with verified cleanup is FAIL in both places from this one rule.
 */
function scoreSandboxFiles({ leg, journey, sha, stackRun, steps, files } = {}) {
    const known = Object.values(JOURNEY).includes(journey) || COMPANIONS.includes(journey);
    const required = known ? REQUIRED_STEPS[journey] ?? [] : [];
    const row = (step, outcome, reason) => ({ step, outcome, reason });
    const wrap = (outcome, reason, assertions, cleanupVerified = false) => ({ leg: known ? leg ?? null : null, journey: known ? journey : null,
        proofScope: SCOPE, countsAsDeployedExecution: false, outcome, reason, assertions, cleanupVerified });
    const hold = reason => wrap('HOLD', reason, required.map(step => row(step, 'NOT RUN', reason)));
    if (!known || !/^[a-f0-9]{40}$/.test(sha ?? '') || typeof stackRun !== 'string') return hold('billing-run-identity-mismatch');
    try {
        const get = suffix => {
            const bytes = files?.get(`${STEM}-${suffix}`);
            if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 65536) throw new Error('unreadable receipt');
            return bytes;
        };
        const checksum = tag => get(`${tag}.sha256`).toString('utf8').trimEnd() === `${HASH(get(`${tag}.json`))}  ${STEM}-${tag}.json`;
        if (!(files instanceof Map) || !checksum('receipt') || !checksum('combined')) return hold('billing-artifact-digest-mismatch');
        const read = tag => JSON.parse(get(`${tag}.json`).toString('utf8'));
        const raw = read('receipt');
        const combined = finaliseLocalStackReceipt(raw, steps, { journey, release: sha, stackRun,
            receiptSha256: HASH(get('receipt.json')), destruction: read('destroyed'), identity: read('identity') });
        if (!isDeepStrictEqual(combined, read('combined'))) return hold('billing-combined-rescore-mismatch');
        const receipt = Array.isArray(raw) && raw.length === 1 ? raw[0] : null;
        if (receipt?.schema !== 'billing-user-journey/v1' || receipt.testedRelease !== sha || receipt.stackRun !== stackRun ||
            receipt.journey !== journey || receipt.stripeMode !== 'test') return hold('billing-test-mode-receipt-not-bound');
        if (combined.result === 'PASSED' && steps?.journeys === 'success') {
            return wrap('PASS', 'exact-sandbox-receipt-verified', required.map(step => row(step, 'PASS', 'sandbox-step-witnessed')), true);
        }
        if (!Array.isArray(receipt.steps) || receipt.steps.length !== required.length ||
            !receipt.steps.every((entry, i) => entry?.step === required[i] &&
                ['PASSED', 'NOT_PROVEN'].includes(entry.result) &&
                isDeepStrictEqual(Object.keys(entry).sort(), ['result', 'step']))) return hold('billing-step-identity-ambiguous');
        const seen = new Map();
        for (const entry of Array.isArray(receipt.steps) ? receipt.steps : []) {
            if (!required.includes(entry?.step)) continue;
            if (seen.has(entry.step)) return hold('billing-step-identity-ambiguous');
            seen.set(entry.step, entry.result);
        }
        // Ledger may contain witnessed successes before a later failure. A merely absent or planned row is not a failure.
        const assertions = required.map(step => seen.get(step) === 'PASSED' ? row(step, 'PASS', 'sandbox-step-witnessed')
            : steps?.journeys === 'failure' && receipt.failureStage === step && seen.get(step) === 'NOT_PROVEN' ? row(step, 'FAIL', 'sandbox-step-failed')
                : row(step, 'NOT RUN', 'no-execution-witness'));
        const cleanupVerified = [combined.stackStopped, combined.stackDestroyed, combined.stripeFixturesRemoved]
            .every(part => part === 'PASSED');
        if (cleanupVerified && assertions.some(a => a.outcome === 'FAIL')) {
            return wrap('FAIL', 'sandbox-product-step-failed', assertions, true);
        }
        return wrap('HOLD', 'sandbox-run-not-proven', assertions, cleanupVerified);
    } catch {
        return hold('billing-artifact-unreadable');
    }
}
module.exports = { scoreBillingSandbox, scoreSandboxFiles };
