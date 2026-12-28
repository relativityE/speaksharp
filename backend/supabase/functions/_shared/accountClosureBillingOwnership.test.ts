import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { deletionBillingReady, ownsStripeCustomer } from './accountClosureBillingOwnership.ts';
import { billingCredential } from './billingPortalOperation.ts';

const USER = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', CUS = 'cus_fixture';
type Row = Record<string, unknown>;
const session = (over: Row = {}): Row => ({ id: 'cs_1', livemode: false, customer: CUS, client_reference_id: USER,
  metadata: { userId: USER }, status: 'complete', ...over });
const sub = (over: Row = {}): Row => ({ id: 'sub_1', livemode: false, customer: CUS, metadata: { userId: USER }, status: 'active', ...over });
function stripe(over: { customer?: Row; sessions?: Row[]; subs?: Row[]; retrieved?: Row; portal?: (key: string) => unknown } = {}) {
  const calls: string[] = [];
  const page = (rows: Row[]) => ({ data: rows, has_more: false });
  return { calls, sdk: {
    customers: { retrieve: async (id: string) => { calls.push('customer'); return { id, livemode: false, ...over.customer }; } },
    subscriptions: { list: async () => { calls.push('subscriptions'); return page(over.subs ?? [sub()]); } },
    checkout: { sessions: { list: async () => { calls.push('sessions'); return page(over.sessions ?? [session()]); },
      retrieve: async (id: string) => { calls.push('retrieve'); return over.retrieved ?? session({ id, status: 'expired' }); } } },
    billingPortal: { sessions: { create: async (params: Row, options: { idempotencyKey: string }) => {
      calls.push(`portal ${options.idempotencyKey} ${JSON.stringify(params)}`);
      return over.portal ? over.portal(options.idempotencyKey) : { url: 'https://billing.example', customer: params.customer, livemode: false }; } } },
  } as unknown as Parameters<typeof ownsStripeCustomer>[0] };
}

Deno.test('CONTROL: a customer reached through this account\'s own completed checkout and subscription is owned', async () => {
  assertEquals(await ownsStripeCustomer(stripe().sdk, false, USER, CUS), true);
  // An abandoned checkout of the same account beside the completed one changes nothing.
  assertEquals(await ownsStripeCustomer(stripe({ sessions: [session(), session({ id: 'cs_0', status: 'expired' })] }).sdk, false, USER, CUS), true);
});

for (const [name, over, live] of [
  ['the other Stripe mode', {}, true],
  ['a customer in the wrong mode', { customer: { livemode: true } }, false],
  ['a deleted customer', { customer: { deleted: true } }, false],
  ['a different customer in the reply', { customer: { id: 'cus_other' } }, false],
  ['no checkout at all (email or customer metadata only)', { customer: { metadata: { userId: USER } }, sessions: [] }, false],
  ['a payment page still open for this customer', { sessions: [session(), session({ id: 'cs_2', status: 'open' })] }, false],
  ['only an abandoned checkout', { sessions: [session({ status: 'expired' })] }, false],
  ['a foreign checkout beside our own', { sessions: [session(), session({ id: 'cs_2', client_reference_id: OTHER, metadata: { userId: OTHER } })] }, false],
  ['checkout references that disagree', { sessions: [session({ metadata: { userId: OTHER } })] }, false],
  ['a checkout with no account stamp', { sessions: [session({ client_reference_id: null, metadata: {} })] }, false],
  ['no subscription', { subs: [] }, false],
  ['a subscription with no account stamp', { subs: [sub({ metadata: {} })] }, false],
  ['a foreign subscription beside our own', { subs: [sub(), sub({ id: 'sub_2', metadata: { userId: OTHER } })] }, false],
  ['a subscription in the wrong mode', { subs: [sub({ livemode: true })] }, false],
] as [string, Parameters<typeof stripe>[0], boolean][]) {
  Deno.test(`not owned: ${name}`, async () => {
    assertEquals(await ownsStripeCustomer(stripe(over).sdk, live, USER, CUS), false);
  });
}

Deno.test('a list that never ends, or repeats a page, is not proof', async () => {
  const f = stripe(); (f.sdk.checkout.sessions as unknown as Row).list = async () => ({ data: [session()], has_more: true });
  assertEquals(await ownsStripeCustomer(f.sdk, false, USER, CUS), false);
});

const KEY = 'a'.repeat(64);
const ready = (o: { customer?: string | null | undefined; ops?: unknown; over?: Parameters<typeof stripe>[0]; live?: boolean | null; noStripe?: boolean;
  portals?: unknown; mayAsk?: boolean; credential?: string | null } = {}) => {
  const f = stripe(o.over); const settled: string[] = [], finished: string[] = [];
  return { settled, finished, calls: f.calls, run: () => deletionBillingReady(USER, { live: o.live === undefined ? false : o.live, credential: 'credential' in o ? o.credential! : KEY, stripe: o.noStripe ? null : f.sdk,
    customerId: async () => 'customer' in o ? o.customer : CUS, checkouts: async () => 'ops' in o ? o.ops : [],
    settleExpired: async (_u, op) => { settled.push(op); return true; },
    portals: async () => 'portals' in o ? o.portals : [], finishPortal: async (_u, op) => { finished.push(op); return true; },
    mayAskStripe: async () => o.mayAsk ?? true }) };
};
const op = (over: Row = {}) => ({ operation_id: 'op-1', session_id: 'cs_9', phase: 'open', ...over });

Deno.test('CONTROL: a never-billed account is ready without asking Stripe; an owned customer is ready', async () => {
  const free = ready({ customer: null }); assertEquals(await free.run(), true); assertEquals(free.calls, []);
  assertEquals(await ready().run(), true);
});
Deno.test('an expired checkout is settled first; every other unsettled checkout refuses and settles nothing', async () => {
  const expired = ready({ customer: null, ops: [op()] }); assertEquals(await expired.run(), true); assertEquals(expired.settled, ['op-1']);
  for (const o of [{ ops: [op({ phase: 'issuing', session_id: null })] }, { ops: [op()], over: { retrieved: session({ id: 'cs_9', status: 'open' }) } },
    { ops: [op()], over: { retrieved: session({ id: 'cs_9', status: 'complete' }) } }, { ops: [op()], live: true },
    { ops: [op()], over: { retrieved: session({ id: 'cs_9', status: 'expired', client_reference_id: OTHER }) } }, { ops: [op()], noStripe: true }, { ops: null }]) {
    const r = ready({ customer: null, ...o }); assertEquals(await r.run(), false); assertEquals(r.settled, []);
  }
});
Deno.test('an unreadable profile, a missing Stripe client or an unknown key mode refuses a billed account', async () => {
  assertEquals(await ready({ customer: undefined }).run(), false);
  assertEquals(await ready({ noStripe: true }).run(), false);
  assertEquals(await ready({ live: null }).run(), false);
});
const opening = (id: string, over: Row = {}, answerable: unknown = true) => ({ operation_id: id, answerable, request: { customer: CUS, flow: 'cancel', subscription: 'sub_1', returnUrl: 'https://app.example/account', credential: KEY, ...over } });
Deno.test('a billing page whose answer was lost is asked for again, word for word under its own key, and cleared only by a definite answer', async () => {
  const again = ready({ portals: [opening('op-a'), opening('op-b', { flow: 'manage', subscription: null })] });
  assertEquals(await again.run(), true); assertEquals(again.finished, ['op-a', 'op-b']);
  assertEquals(again.calls.slice(0, 2), [
    'portal billing-portal:op-a {"customer":"cus_fixture","return_url":"https://app.example/account","flow_data":{"type":"subscription_cancel","subscription_cancel":{"subscription":"sub_1"},"after_completion":{"type":"redirect","redirect":{"return_url":"https://app.example/account"}}}}',
    'portal billing-portal:op-b {"customer":"cus_fixture","return_url":"https://app.example/account"}']);
  // Stripe understood the same request and refused it: nothing was ever opened.
  const refused = ready({ portals: [opening('op-a')], over: { portal: () => { throw { statusCode: 404, type: 'StripeInvalidRequestError' }; } } });
  assertEquals(await refused.run(), true); assertEquals(refused.finished, ['op-a']);
});
Deno.test('no age, no lost reply and no ambiguous answer ever clears a billing page', async () => {
  for (const error of [new Error('connection lost'), { statusCode: 500 }, { statusCode: 409, type: 'StripeIdempotencyError' }, { statusCode: 400, rawType: 'idempotency_error' },
    { statusCode: 429 }, { statusCode: 401 }]) {
    const r = ready({ portals: [opening('op-a')], over: { portal: () => { throw error; } } });
    assertEquals(await r.run(), false); assertEquals(r.finished, []);
  }
  for (const answer of [{ customer: 'cus_other', livemode: false }, { customer: CUS, livemode: true }]) {
    const r = ready({ portals: [opening('op-a')], over: { portal: () => answer } }); assertEquals(await r.run(), false); assertEquals(r.finished, []);
  }
  for (const portals of [null, [opening('op-a', { customer: 'cus_other' })], [opening('op-a', { flow: 'cancel', subscription: null })], [{ operation_id: 'op-a', answerable: true, request: null }],
    // Past the time Stripe surely remembers the key: asking would open a second page under the old name, so nothing is asked at all.
    [opening('op-a', {}, false)], [opening('op-a'), opening('op-b', {}, false)], [{ ...opening('op-a'), answerable: undefined }], [opening('op-a', {}, null)]]) {
    const r = ready({ portals }); assertEquals(await r.run(), false); assertEquals([r.finished, r.calls], [[], []]);
  }
});
Deno.test('a page asked for with another Stripe key is never asked for again: nothing is called, settled or cleared', async () => {
  for (const o of [{ credential: 'b'.repeat(64) }, { credential: null }, { portals: [opening('op-a'), opening('op-b', { credential: 'b'.repeat(64) })] },
    { portals: [opening('op-a', { credential: undefined })] }]) {
    const r = ready({ portals: [opening('op-a')], ops: [op()], ...o }); assertEquals(await r.run(), false); assertEquals([r.finished, r.settled, r.calls], [[], [], []]);
  }
  // Without a lost page the key's mark does not matter.
  assertEquals(await ready({ credential: null }).run(), true);
});
Deno.test('the mark tells two keys apart, repeats for the same key, and never contains the key', async () => {
  const [a, again, b] = await Promise.all(['sk_live_one', 'sk_live_one', 'sk_live_two'].map(billingCredential));
  assertEquals([a === again, a === b, /^[0-9a-f]{64}$/.test(a!), await billingCredential(undefined)], [true, false, true, null]);
});
Deno.test('many lost pages are worked off a few at a time, and the account waits until none is left', async () => {
  const r = ready({ portals: ['1', '2', '3', '4', '5', '6'].map(id => opening(id)) });
  assertEquals(await r.run(), false); assertEquals(r.finished, ['1', '2', '3', '4', '5']);
});
Deno.test('an account that may not use this key is refused before any Stripe call', async () => {
  for (const o of [{}, { customer: null, ops: [op()] }, { portals: [opening('op-a')] }]) {
    const r = ready({ ...o, mayAsk: false }); assertEquals(await r.run(), false); assertEquals([r.calls, r.settled, r.finished], [[], [], []]);
  }
  const free = ready({ customer: null, mayAsk: false }); assertEquals(await free.run(), true); assertEquals(free.calls, []);
});
