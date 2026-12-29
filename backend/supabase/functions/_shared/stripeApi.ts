/**
 * The one Stripe API version this app speaks. Every Stripe client is created with it, the LIVE webhook endpoint is created with
 * it, and it is the version `npm:stripe@23.4.0` is generated from. A Stripe event keeps the version of the endpoint that sent it,
 * so the readers below accept this version's shapes only: an older or unreadable shape is malformed, never "nothing there".
 */
export const STRIPE_API_VERSION = '2026-12-16.endive';

export type StripeReference = { kind: 'absent' } | { kind: 'id'; id: string } | { kind: 'malformed' };

/** null is an explicit "none"; a usable id or expanded object is an id; anything else (missing too) is malformed. */
export function stripeReference(value: unknown): StripeReference {
  if (value === null) return { kind: 'absent' };
  const id = typeof value === 'string' ? value : value && typeof value === 'object' ? (value as { id?: unknown }).id : null;
  return typeof id === 'string' && /^[a-z]+_[A-Za-z0-9_]+$/.test(id.trim()) ? { kind: 'id', id: id.trim() } : { kind: 'malformed' };
}

/** The subscription an invoice was made for. Absent only when Stripe says it has no parent, or that a quote made it. */
export function invoiceSubscription(invoice: unknown): StripeReference {
  const parent = (invoice as { parent?: unknown } | null | undefined)?.parent;
  if (parent === null) return { kind: 'absent' };
  if (!parent || typeof parent !== 'object') return { kind: 'malformed' };
  const { type, subscription_details: details } = parent as { type?: unknown; subscription_details?: { subscription?: unknown } | null };
  if (type === 'quote_details') return { kind: 'absent' };
  if (type !== 'subscription_details') return { kind: 'malformed' };
  const subscription = stripeReference(details?.subscription);
  return subscription.kind === 'id' ? subscription : { kind: 'malformed' };
}

/**
 * When the paid period of the item with this price ends, in Stripe seconds. Null unless Stripe's answer settles it: the complete list
 * of items, every price readable, and exactly one item with this price.
 */
export function itemPeriodEnd(subscription: unknown, priceId: string | undefined): number | null {
  const items = (subscription as { items?: { data?: unknown; has_more?: unknown } } | null | undefined)?.items;
  if (!priceId || !Array.isArray(items?.data) || items.has_more !== false) return null;
  const prices = items.data.map((entry) => stripeReference(entry?.price));
  if (prices.some((price) => price.kind !== 'id')) return null;
  const matching = items.data.filter((_, index) => (prices[index] as { id: string }).id === priceId);
  const end = matching.length === 1 ? matching[0].current_period_end : null;
  return Number.isSafeInteger(end) && end > 0 ? end : null;
}
