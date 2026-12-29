import type Stripe from 'npm:stripe@23.4.0';
import { portalDefinitelyRefused, portalSessionOptions, portalSessionParams, readPortalRequest } from './billingPortalOperation.ts';

// Proves, from Stripe's own records, that a customer belongs to one SpeakSharp account in the mode of the configured key.
// stripe-checkout stamps the account on the Checkout (client_reference_id and metadata.userId) and on its Subscription
// (metadata.userId). Only that chain counts: a matching email, or a customer's own metadata, is never ownership. A missing,
// deleted, wrong-mode, unstamped or foreign link answers false, as does a payment page still open for the customer, and the
// caller changes nothing.
type Provider = Pick<Stripe, 'customers' | 'subscriptions'> & { billingPortal: { sessions: Pick<Stripe['billingPortal']['sessions'], 'create'> };
  checkout: { sessions: Pick<Stripe['checkout']['sessions'], 'list' | 'retrieve'> } };
const idOf = (value: unknown): string | null => typeof value === 'string' ? value
  : value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string' ? (value as { id: string }).id : null;

async function every<T extends { id: string }>(read: (cursor?: string) => Promise<{ data: T[]; has_more: boolean }>,
  accept: (row: T) => boolean): Promise<number | null> {
  let cursor: string | undefined, count = 0;
  for (let page = 0; page < 20; page++) {
    const result = await read(cursor);
    if (!Array.isArray(result?.data) || typeof result.has_more !== 'boolean') return null;
    for (const row of result.data) { if (!accept(row)) return null; count++; }
    if (!result.has_more) return count;
    const next = result.data.at(-1)?.id;
    if (!next || next === cursor) return null;
    cursor = next;
  }
  return null;
}

export async function ownsStripeCustomer(stripe: Provider, live: boolean, userId: string, customerId: string): Promise<boolean> {
  const customer = await stripe.customers.retrieve(customerId);
  if (customer.id !== customerId || customer.deleted === true || customer.livemode !== live) return false;
  let completed = 0;
  const sessions = await every(cursor => stripe.checkout.sessions.list({ customer: customerId, limit: 100, starting_after: cursor }), session => {
    if (session.livemode !== live || idOf(session.customer) !== customerId
      || session.client_reference_id !== userId || session.metadata?.userId !== userId || session.status === 'open') return false;
    if (session.status === 'complete') completed++;
    return true;
  });
  if (sessions === null || completed === 0) return false;
  const subscriptions = await every(cursor => stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100, starting_after: cursor }),
    sub => sub.livemode === live && idOf(sub.customer) === customerId && sub.metadata?.userId === userId);
  return subscriptions !== null && subscriptions > 0;
}

interface AdmissionPorts {
  live: boolean | null;
  stripe: Provider | null;
  /** The mark of the key `stripe` uses (billingCredential). */
  credential: string | null;
  /** The profile's bound customer; undefined when it cannot be read. */
  customerId(userId: string): Promise<string | null | undefined>;
  /** Unsettled checkouts, exactly as inspect_account_checkout returns them. */
  checkouts(userId: string): Promise<unknown>;
  settleExpired(userId: string, operationId: string, sessionId: string): Promise<boolean>;
  /** Billing-page openings whose answer was never recorded, exactly as inspect_account_portal_v1 returns them. */
  portals(userId: string): Promise<unknown>;
  finishPortal(userId: string, operationId: string): Promise<boolean>;
  /** Whether this account may cause a call to Stripe with the configured key (a LIVE key: enrolled customers only). */
  mayAskStripe(userId: string): Promise<boolean>;
}

/** One request asks Stripe about at most this many; the rest are asked by the next one. */
const PORTALS_PER_REQUEST = 5;

/**
 * Asked before a deletion request is written or an account is fenced. A checkout Stripe says has expired is settled here, while
 * the account can still do so; one that is open, completed but not yet recorded, or whose creation is unknown is not deletable.
 *
 * A billing page whose answer was lost is asked for again under its own idempotency key, and Stripe returns what the first call
 * produced. Stripe may forget a key after 24 hours, so the database marks an opening answerable for 20 hours only; past that
 * nothing is asked and it stays held for an operator. The same holds once another Stripe key is in use: that key's account may
 * never have seen the first call, so repeating it could open a new page and prove nothing. Only a definite answer clears it. Clearing it does not claim an earlier link is dead: a link still open
 * in a browser is harmless because deletion cancels every subscription at once, reads them all again directly before it deletes
 * the customer, and a deleted customer has no billing page.
 *
 * An account with no customer and nothing unresolved never causes a Stripe call. One that has them, but may not use this key,
 * is refused without a call.
 */
export async function deletionBillingReady(userId: string, ports: AdmissionPorts): Promise<boolean> {
  const customer = await ports.customerId(userId);
  if (customer === undefined) return false;
  const open = await ports.checkouts(userId);
  const portals = await ports.portals(userId);
  if (!Array.isArray(open) || !Array.isArray(portals)) return false;
  if (customer === null && open.length === 0 && portals.length === 0) return true;
  const stripe = ports.stripe;
  if (!stripe || ports.live === null || await ports.mayAskStripe(userId) !== true) return false;
  if ((portals as { answerable?: unknown; request?: unknown }[]).some(row => row?.answerable !== true
    || !ports.credential || readPortalRequest(row.request)?.credential !== ports.credential)) return false;
  for (const row of open as { operation_id?: unknown; session_id?: unknown; phase?: unknown }[]) {
    if (row.phase !== 'open' || typeof row.operation_id !== 'string' || typeof row.session_id !== 'string') return false;
    const session = await stripe.checkout.sessions.retrieve(row.session_id);
    if (session.id !== row.session_id || session.livemode !== ports.live || session.client_reference_id !== userId
      || session.metadata?.userId !== userId || session.status !== 'expired') return false;
    if (await ports.settleExpired(userId, row.operation_id, row.session_id) !== true) return false;
  }
  for (const row of portals.slice(0, PORTALS_PER_REQUEST) as { operation_id?: unknown; request?: unknown }[]) {
    const request = readPortalRequest(row.request);
    if (!request || request.customer !== customer || typeof row.operation_id !== 'string') return false;
    try {
      const session = await stripe.billingPortal.sessions.create(portalSessionParams(request), portalSessionOptions(row.operation_id));
      if (session.customer !== customer || session.livemode !== ports.live) return false;
    } catch (error) { if (!portalDefinitelyRefused(error)) return false; }
    if (await ports.finishPortal(userId, row.operation_id) !== true) return false;
  }
  if (portals.length > PORTALS_PER_REQUEST) return false;
  return customer === null || await ownsStripeCustomer(stripe, ports.live, userId, customer);
}
