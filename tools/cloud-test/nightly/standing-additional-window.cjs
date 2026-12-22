"use strict";
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const {isAuthorizedManualOccurrence}=require('./manual-occurrence.cjs');

const DAY = 86_400_000;
const DIGEST = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const SLOT = /^\d{4}-\d{2}-\d{2}T03:00:00Z$/;
const RUN = /^[1-9]\d{0,15}$/;
function millis(value) {
    if (typeof value !== 'string' || !SLOT.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString().replace('.000Z','Z') === value ? ms : null;
}

/**
 * Standing policy review is candidate- and window-scoped, but never depends on an
 * Actions run ID that does not exist when the policy is reviewed. The claim ledger
 * reserves the derived slot at runtime and must bind the actual ID before minting
 * any child manifest. This validates only policy; it grants no access or spend.
 */
function verifyStandingAdditionalWindow({ occurrence, servedSha, bytes, digest } = {}) {
    const no = (reason) => ({ admitted: false, reason });
    const manual = isAuthorizedManualOccurrence(occurrence,servedSha);
    const at = millis(occurrence?.slot);
    if (occurrence?.repo !== 'relativityE/speaksharp' || occurrence.workflow !== '.github/workflows/nightly-node.yml' ||
        (occurrence.name !== 'schedule' && !manual) || occurrence.attempt !== 1 || occurrence.ref !== 'refs/heads/main' ||
        occurrence.refProtected !== true || !RUN.test(occurrence.runId ?? '') ||
        !SHA.test(occurrence.sha ?? '') || !SHA.test(servedSha ?? '') || at === null ||
        !Buffer.isBuffer(bytes) || bytes.length > 8192 || !DIGEST.test(digest ?? '') ||
        createHash('sha256').update(bytes).digest('hex') !== digest) return no('standing-review-binding-unverified');
    try {
        const policy = JSON.parse(bytes.toString('utf8'));
        const first = millis(policy.firstSlot), last = millis(policy.lastSlot);
        if (first === null || last === null || at < first || at > last ||
            !Number.isInteger(policy.maximumSlots) || policy.maximumSlots < 1 || policy.maximumSlots > 7 ||
            (last - first) / DAY + 1 !== policy.maximumSlots) return no('standing-review-window-unapproved');
        if (manual && (policy.maximumSlots !== 1 || first !== at || last !== at))
            return no('manual-review-must-cover-one-slot');
        const grants = policy.claudeGrantDigests;
        const manualGemini=manual&&grants?.['J1.b']===null&&grants?.['J3.b']===null;
        if (!manualGemini&&(!DIGEST.test(grants?.['J1.b'] ?? '') || !DIGEST.test(grants?.['J3.b'] ?? '')))
            return no('standing-provider-review-unavailable');
        // Layout A (PO 12-22; Sam's go 01:22Z): the J3.a Claude fallback grant's digest, when reviewed. Optional: a scope
        // without it has no fallback grant, so any Claude answer on J3.a fails its budget row (rwtCoachingCollector.ts).
        const fallback = policy.claudeFallbackDigests;
        if (fallback !== undefined && !(fallback && typeof fallback === 'object' && Object.keys(fallback).length === 1 &&
            (fallback['J3.a'] === null || DIGEST.test(fallback['J3.a'] ?? '')))) return no('standing-review-scope-mismatch');
        const exact = { schema: 'nightly-additional-standing/v2',
            orchestrationSha: occurrence.sha, servedSha, firstSlot: policy.firstSlot, lastSlot: policy.lastSlot,
            maximumSlots: policy.maximumSlots,
            claudeGrantDigests: { 'J1.b': grants['J1.b'], 'J3.b': grants['J3.b'] },
            ...(fallback === undefined ? {} : { claudeFallbackDigests: { 'J3.a': fallback['J3.a'] } }),
            recoveryScope: 'first-attempt-exact-nightly-main',
            trialExpiry: { maxOwnedAccounts: 1, maxExpiryWrites: 1, maxSaveRefusalProbes: 1, maxCoachingProbes: 1 },
            sandbox: { mode: 'stripe-test-mode', lanes: ['conversion','account_deletion','paid_account_kept','weekly-billing'],
                maxWeeklyCustomers: 1, liveCharges: false } };
        if (!isDeepStrictEqual(policy, exact)) return no('standing-review-scope-mismatch');
        return { admitted: true, policy, pins: { runId: occurrence.runId, attempt: 1, slot: occurrence.slot,
            orchestrationSha: occurrence.sha, servedSha } };
    } catch {
        return no('standing-review-unreadable');
    }
}
module.exports = { verifyStandingAdditionalWindow };
