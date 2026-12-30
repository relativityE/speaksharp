// The billing journeys and the steps each must prove. One source for the spec (via contract.ts), the workflow's
// combined-receipt finalizer (localStackReceipt.mjs) and the runner plan (runnerPlan.mjs), so they can't drift.
import { PAID_LOOP_STEPS } from './paidLoopSteps.mjs';

/** The three lifecycle journeys a run without a mode collects (unchanged). */
export const BILLING_JOURNEYS = Object.freeze(['conversion', 'renewal_recovery', 'portal_expiry']);
/**
 * Branches only the Stripe test-mode runner's full mode adds. Each has its own fixture, test and receipt.
 * `paid_account_kept` is J9.a: a seeded test-mode proof, never evidence of calendar-time longevity.
 */
export const FULL_MODE_JOURNEYS = Object.freeze(['failed_checkout', 'portal_recovery', 'refund_period_end', 'restore_access', 'paid_account_kept',
  'webhook_redelivery', 'enrollment_stop']);
export const RUNNER_JOURNEYS = Object.freeze([...BILLING_JOURNEYS, ...FULL_MODE_JOURNEYS]);
/**
 * The outcome 8 paid value loop (#1822). It has its own spec, Playwright config and runner mode (`paid_loop`), so the
 * lifecycle spec never collects it and billing's verdict never depends on it, but it runs on the same disposable
 * local stack and goes through the same receipt path.
 */
export const PAID_LOOP_JOURNEYS = Object.freeze(['paid_value_loop']);
/**
 * A release proof, dispatched on its own and in no runner mode, so no nightly or plan counts it: a paying account deletes itself
 * on this stack with payments on, and a billing page opened before the deletion can change nothing afterwards.
 */
export const RELEASE_PROOF_JOURNEYS = Object.freeze(['paid_account_deletion']);
/**
 * Proofs about the runner itself, never billing evidence, and in no runner mode. `teardown_timeout` (run 47418828925): a journey
 * that makes its own Stripe test fixture, then stalls past a short test timeout, so the workflow's own Stripe residue check shows
 * the teardown still ran. It can never pass: its stall step is never reached.
 */
export const PROOF_JOURNEYS = Object.freeze(['teardown_timeout']);
/** Every journey the local-stack workflow may dispatch, and so every journey its combined receipt accepts. */
export const LOCAL_STACK_JOURNEYS = Object.freeze([...RUNNER_JOURNEYS, ...PAID_LOOP_JOURNEYS, ...RELEASE_PROOF_JOURNEYS, ...PROOF_JOURNEYS]);
export const RUNNER_MODES = Object.freeze(['smoke', 'full']);

const PAID = ['hosted_checkout', 'first_invoice', 'stripe_delivery', 'paid_entitlement'];
/** The nightly's shared checks for a journey that records: its Start presses, no Cloud speech request, and every page it opened closed. */
const SHARED_CHECKS = ['start_presses_within_budget', 'no_cloud_speech_request', 'owned_pages_closed'];
export const REQUIRED_STEPS = Object.freeze({
  // J2: each planned check has its own step, so one failed step never stands for another (Sam, 30 Dec).
  conversion: Object.freeze(['trial_granted', 'trial_expired', 'owner_bound', 'paid_wall_before_payment', 'repeated_click_one_session',
    'checkout_opened', 'checkout_cancelled', 'abandoned_checkout_stays_walled',
    'checkout_retried', ...PAID, 'returned_to_app', 'paid_ui', 'reload', 'sign_in_again', 'next_recording', ...SHARED_CHECKS, 'cleanup']),
  renewal_recovery: Object.freeze([...PAID,
    'renewal_paid', 'renewal_delivery', 'failure_observed', 'failure_delivery', 'access_revoked',
    'recovery_paid', 'recovery_delivery', 'access_restored', 'cleanup']),
  portal_expiry: Object.freeze([...PAID,
    'portal_opened', 'portal_cancelled', 'cancellation_delivery', 'paid_until_period_end',
    'expiry_delivery', 'account_retained', 'access_expired', 'history_retained', 'cleanup']),
  // Walking away from an open Checkout, a declined card and an abandoned session grant nothing; a retry then converts to
  // exactly one subscription.
  failed_checkout: Object.freeze(['trial_expired', 'walked_away_from_checkout', 'no_access_while_session_open',
    'checkout_return_reused_session', 'declined_checkout', 'no_access_after_decline', 'abandoned_checkout',
    'no_access_after_abandon', ...PAID, 'single_subscription', 'cleanup']),
  // Recovery is the customer's own act in Manage billing (the Stripe portal), not an API payment.
  portal_recovery: Object.freeze([...PAID,
    'failure_observed', 'failure_delivery', 'access_revoked', 'portal_opened', 'portal_payment_method_updated',
    'recovery_paid', 'recovery_delivery', 'access_restored', 'cleanup']),
  // Akin, 2026-11-12: refunds are full only, and "the customer uses the balance days/time of the monthly
  // subscription": Pro until the period ends, then no second charge.
  refund_period_end: Object.freeze([...PAID,
    'refund_issued', 'refund_cancellation_scheduled', 'cancellation_delivery', 'paid_until_period_end',
    'expiry_delivery', 'no_second_charge', 'account_retained', 'access_expired', 'history_retained', 'cleanup']),
  // J9.b (Akin, 2026-11-21): "There will be no "real charge". Test charge is the success criteria. Period." A take saved during
  // the trial is listed on Progress; after the trial ends the member is walled from the app and from that take; one Stripe
  // test-mode payment restores both, the same take comes back unchanged, Manage billing shows the plan, and one more take saves.
  restore_access: Object.freeze(['trial_granted', 'pre_expiry_take', 'pre_expiry_progress', 'trial_expired', 'history_walled',
    ...PAID, 'returned_to_app', 'single_charge', 'paid_ui', 'history_restored', 'portal_plan', 'next_recording', 'cleanup']),
  // J9.a: earlier sessions seeded during the trial, then paid once by test card. A fresh sign-in keeps Pro, finds the
  // sessions and Progress, asks for no new coaching, and sees the $10 monthly plan as current in Manage billing.
  paid_account_kept: Object.freeze(['history_seeded', 'trial_expired', ...PAID, 'sign_in_again', 'owner_bound', 'entitlement_kept',
    'history_opens', 'progress_opens', 'no_new_coaching', 'portal_plan_shown', ...SHARED_CHECKS, 'cleanup']),
  // #2051 rehearsal: Stripe delivers the same granting event twice (the Stripe CLI's resend through this run's own listener). The
  // second delivery is answered, the webhook skips it, and the ledger row, the one subscription, the one charge and access are unchanged.
  webhook_redelivery: Object.freeze([...PAID, 'redelivery_sent', 'redelivery_answered', 'redelivery_skipped', 'ledger_unchanged',
    'single_subscription', 'single_charge', 'entitlement_unchanged', 'cleanup']),
  // #2051 rehearsal of stopping new enrollment with the production lever (the Edge PAYMENTS_ENABLED switch), local stack only:
  // off refuses a member with no subscription and creates no Checkout; on again lets the same member pay; off again keeps the paying
  // subscriber's access and portal, and a renewal's webhook still applies.
  enrollment_stop: Object.freeze(['trial_expired', 'enrollment_stopped', 'new_checkout_refused', 'no_checkout_created',
    'enrollment_reopened', ...PAID, 'stopped_with_subscriber', 'subscriber_access_kept', 'portal_still_opens', 'renewal_paid',
    'renewal_delivery', 'cleanup']),
  // Outcome 8 (#1822) owns this list in paidLoopSteps.mjs; this file only lists it.
  paid_value_loop: PAID_LOOP_STEPS,
  // One paying account: billing page opened, account deleted from the Account page, then Stripe's own test records, the old page, and
  // one new subscription asked for on the deleted test customer, which Stripe must refuse.
  paid_account_deletion: Object.freeze([...PAID, 'take_saved', 'portal_opened', 'deletion_confirmed', 'subscription_ended_first', 'customer_deleted',
    'account_deleted', 'take_removed', 'sign_in_refused', 'no_new_billing', 'old_page_held', 'old_link_changed_nothing', 'deleted_customer_refused', 'cleanup']),
  // Its own fixture is made, then the test times out on purpose: `stalled_past_timeout` is never recorded, so it never passes.
  teardown_timeout: Object.freeze(['fixture_ready', 'stalled_past_timeout', 'cleanup']),
});

/**
 * Steps held until a product policy is confirmed: each receipt shows them as PENDING_POLICY, and a journey holding
 * one cannot pass. None is held now. The end-of-access policy that held access_expired and history_retained
 * (Sam, 2026-11-12) is Akin's 2026-11-14 rule, "No payment, no service or access to their past data", which the
 * #1863 payment wall enforces; both steps are now asserted after the paid period ends.
 */
export const PENDING_POLICY = 'PENDING_POLICY';
export const POLICY_PENDING_STEPS = Object.freeze({});
