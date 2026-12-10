"use strict";
const { scoreBillingSandbox } = require('./billing-sandbox-receipt.cjs');

const SIGNALS = Object.freeze({
    // Existing weekly runner.ts: checkout+webhook -> Pro, renewal -> Pro, failure -> Free, recovery,
    // scheduled cancellation -> Pro, terminal cancellation -> Free, and test clock reliably absent.
    checkout_and_webhook: { receipt: 'renewal_recovery', rows: ['hosted_checkout', 'first_invoice', 'stripe_delivery', 'paid_entitlement'] },
    paid_renewal: { receipt: 'renewal_recovery', rows: ['renewal_paid', 'renewal_delivery'] },
    renewal_invoice_failure: { receipt: 'renewal_recovery', rows: ['failure_observed', 'failure_delivery', 'access_revoked'] },
    recover_same_invoice: { receipt: 'renewal_recovery', rows: ['recovery_paid', 'recovery_delivery', 'access_restored'] },
    entitlement_after_scheduled_cancel: { receipt: 'portal_expiry', rows: ['portal_cancelled', 'cancellation_delivery', 'paid_until_period_end'] },
    entitlement_after_terminal_expiry: { receipt: 'portal_expiry', rows: ['expiry_delivery', 'access_expired'] },
    owned_stack_and_test_clock_cleanup: { receipt: 'both', rows: ['cleanup'] },
});

/** Read-only weekly parity score for two exact TEST child receipts. No credit for deployed billing or base J9.a. */
function scoreWeeklyBillingParity({ expectedSha, renewal, expiry } = {}) {
    const inputs = { renewal_recovery: renewal, portal_expiry: expiry };
    const scores = {};
    const ids = new Set();
    for (const [journey, input] of Object.entries(inputs)) {
        const e = input?.expected;
        if (e?.sha !== expectedSha || e?.leg !== 'J9.a' || e?.companion !== journey || ids.has(String(e?.id))) continue;
        ids.add(String(e.id));
        scores[journey] = scoreBillingSandbox(input);
    }
    const signals = Object.entries(SIGNALS).map(([name, { receipt, rows }]) => {
        const children = receipt === 'both' ? Object.keys(inputs) : [receipt];
        const observed = children.flatMap(id => rows.map(row => scores[id]?.assertions.find(r => r.step === row)?.outcome));
        const cleanup = children.every(id => scores[id]?.cleanupVerified === true);
        const outcome = observed.includes('FAIL') ? 'FAIL' : cleanup && observed.every(v => v === 'PASS') ? 'PASS' : 'HOLD';
        const reason = outcome === 'PASS' ? 'exact-test-child-assertions-and-cleanup-proven'
            : outcome === 'FAIL' ? 'test-child-assertion-failed' : 'test-child-assertion-or-cleanup-missing';
        return { name, outcome, reason, evidence: children.map(journey => ({ journey, rows: [...rows] })) };
    });
    return {
        outcome: signals.some(s => s.outcome === 'FAIL') ? 'FAIL' : signals.every(s => s.outcome === 'PASS') ? 'PASS' : 'HOLD',
        proofScope: 'stripe-test-mode-sandbox', countsAsDeployedExecution: false, countsAsBaseJ9a: false, signals,
        sameAccountContinuity: {
            outcome: 'NOT RUN',
            reason: 'the two companion receipts use distinct accounts; do not infer the weekly runner’s single-account transition chain',
            existingEntrypoint: 'scripts/billing-qualification/qualify.ts',
        },
    };
}
module.exports = { scoreWeeklyBillingParity };
