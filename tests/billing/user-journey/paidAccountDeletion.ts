/**
 * The paid-account deletion proof (`paid_account_deletion`), pure parts only: what Stripe's own test-mode records must show after a
 * paying account deletes itself, and what a billing page opened BEFORE the deletion must no longer be able to do.
 * Nothing here calls anything; every failure is a fixed code, never a provider value.
 */
import { requireFact } from './contract';

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

/** Billing-page controls that change something: a cancellation, a restart, a plan, a card or a payment. */
export const PORTAL_CONTROL = /\b(cancel|renew|resume|restart|reactivate|update|change|add payment method|pay)\b/i;
/** Whether any visible control on the page could change billing. An unreadable page is never "no control". */
export function portalCanChangeBilling(labels: readonly string[] | null): boolean {
  requireFact(labels !== null, 'old_portal_unreadable');
  return labels.some(label => PORTAL_CONTROL.test(label));
}

/**
 * The app ended the subscription itself BEFORE it deleted the customer. Deleting a Stripe customer also ends its subscriptions,
 * so the ended subscription alone proves nothing: the two must come from two different API requests, one event each.
 */
export function assertEndedBeforeCustomerDeletion(ended: readonly unknown[], removed: readonly unknown[],
  ids: { customer: string; subscription: string }): void {
  const about = (event: unknown) => row(row(row(event).data).object);
  const ends = ended.filter(event => about(event).id === ids.subscription && about(event).customer === ids.customer);
  const deletes = removed.filter(event => about(event).id === ids.customer);
  requireFact(ends.length === 1 && about(ends[0]).status === 'canceled', 'subscription_end_not_proven');
  requireFact(deletes.length === 1, 'customer_deletion_not_proven');
  const [end, removal] = [row(row(ends[0]).request).id, row(row(deletes[0]).request).id];
  requireFact(typeof end === 'string' && end && typeof removal === 'string' && removal, 'deletion_requests_unreadable');
  requireFact(end !== removal, 'subscription_ended_only_by_customer_deletion');
}

/** The billing fields an old billing page could change. Compared in memory only. */
export function billingState(subscription: unknown, customer: unknown): string {
  const [sub, owner] = [row(subscription), row(customer)];
  requireFact(typeof sub.id === 'string' && typeof owner.id === 'string', 'billing_state_unreadable');
  return JSON.stringify([sub.id, sub.status, sub.canceled_at, sub.ended_at, sub.cancel_at_period_end, sub.default_payment_method,
    sub.latest_invoice, owner.id, owner.deleted === true]);
}

/** Settled for good: the subscription is canceled and Stripe itself says the customer is deleted. */
export function assertBillingSettled(subscription: unknown, customer: unknown): void {
  requireFact(row(subscription).status === 'canceled', 'subscription_not_ended');
  requireFact(row(customer).deleted === true, 'customer_not_deleted');
}

/** A deleted account's request for billing is refused by the server's own decision (4xx) and hands out no page. */
export function assertBillingRefused(status: number | null, body: unknown, what: 'checkout' | 'portal'): void {
  const answer = row(body);
  requireFact(![answer.url, answer.checkoutUrl, answer.portalUrl].some(value => typeof value === 'string' && value), `deleted_account_got_${what}`);
  requireFact(status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429, `deleted_account_${what}_not_refused`);
}
