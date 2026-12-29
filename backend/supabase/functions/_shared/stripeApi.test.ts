import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import Stripe from 'npm:stripe@23.4.0';
import { invoiceSubscription, itemPeriodEnd, STRIPE_API_VERSION } from './stripeApi.ts';

Deno.test('the pinned Stripe package is the one generated for our API version', () => {
  assertEquals(Stripe.API_VERSION, STRIPE_API_VERSION);
});

Deno.test('a client built with our version sends it on the request', async () => {
  let sent: string | null = null;
  const client = new Stripe('sk_test_offline', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient((_url: unknown, init?: RequestInit) => {
      sent = new Headers(init?.headers).get('stripe-version');
      return Promise.resolve(new Response('{"object":"balance","livemode":false}', { status: 200, headers: { 'content-type': 'application/json' } }));
    }) });
  assertEquals([(await client.balance.retrieve()).livemode, sent], [false, STRIPE_API_VERSION]);
});

Deno.test('the refund lookup reaches Stripe as a filter on the exact payment', async () => {
  let asked = '';
  const client = new Stripe('sk_test_offline', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient((url: unknown) => {
      asked = decodeURIComponent(String(url));
      return Promise.resolve(new Response('{"object":"list","data":[],"has_more":false}', { status: 200, headers: { 'content-type': 'application/json' } }));
    }) });
  await client.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: 'pi_1' }, limit: 10 });
  const url = new URL(asked);
  assertEquals([url.pathname, Object.fromEntries(url.searchParams)],
    ['/v1/invoice_payments', { 'payment[type]': 'payment_intent', 'payment[payment_intent]': 'pi_1', limit: '10' }]);
});

Deno.test("an invoice's subscription is read only from a readable parent", () => {
  const parent = (subscription: unknown) => ({ parent: { type: 'subscription_details', subscription_details: { subscription } } });
  assertEquals(invoiceSubscription(parent('sub_1')), { kind: 'id', id: 'sub_1' });
  assertEquals(invoiceSubscription({ parent: null }), { kind: 'absent' });
  for (const invoice of [null, undefined, {}, { subscription: 'sub_1' }, parent(null), parent('nope'), { parent: { type: 'other' } }]) {
    assertEquals(invoiceSubscription(invoice), { kind: 'malformed' }, JSON.stringify(invoice));
  }
});

Deno.test("a period end is read only from the asked price's own item", () => {
  const items = { items: { data: [{ price: { id: 'price_a' }, current_period_end: 5 }, { price: 'price_b', current_period_end: 7 }], has_more: false } };
  assertEquals([itemPeriodEnd(items, 'price_a'), itemPeriodEnd(items, 'price_b'), itemPeriodEnd(items, 'price_c'), itemPeriodEnd(items, undefined),
    itemPeriodEnd({ current_period_end: 5 }, 'price_a'), itemPeriodEnd(null, 'price_a')], [5, 7, null, null, null, null]);
  const [a, b] = items.items.data;
  for (const [name, list] of [['same price twice', { data: [a, b, a], has_more: false }], ['same price twice, one without an end', { data: [a, { price: 'price_a' }], has_more: false }],
    ['more pages', { data: [a], has_more: true }], ['page end unread', { data: [a] }], ['another price unread', { data: [a, { price: null }], has_more: false }],
    ['null item', { data: [a, null], has_more: false }], ['no list', { data: null, has_more: false }]] as const) {
    assertEquals(itemPeriodEnd({ items: list }, 'price_a'), null, name);
  }
});
