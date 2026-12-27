import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { deletionBillingReady, ownsStripeCustomer } from './accountClosureBillingOwnership.ts';

const USER = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', CUS = 'cus_fixture';
type Row = Record<string, unknown>;
const session = (over: Row = {}): Row => ({ id: 'cs_1', livemode: false, customer: CUS, client_reference_id: USER,
  metadata: { userId: USER }, status: 'complete', ...over });
const sub = (over: Row = {}): Row => ({ id: 'sub_1', livemode: false, customer: CUS, metadata: { userId: USER }, status: 'active', ...over });
function stripe(over: { customer?: Row; sessions?: Row[]; subs?: Row[]; retrieved?: Row } = {}) {
  const calls: string[] = [];
  const page = (rows: Row[]) => ({ data: rows, has_more: false });
  return { calls, sdk: {
    customers: { retrieve: async (id: string) => { calls.push('customer'); return { id, livemode: false, ...over.customer }; } },
    subscriptions: { list: async () => { calls.push('subscriptions'); return page(over.subs ?? [sub()]); } },
    checkout: { sessions: { list: async () => { calls.push('sessions'); return page(over.sessions ?? [session()]); },
      retrieve: async (id: string) => { calls.push('retrieve'); return over.retrieved ?? session({ id, status: 'expired' }); } } },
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

const ready = (o: { customer?: string | null | undefined; ops?: unknown; over?: Parameters<typeof stripe>[0]; live?: boolean | null; noStripe?: boolean } = {}) => {
  const f = stripe(o.over); const settled: string[] = [];
  return { settled, calls: f.calls, run: () => deletionBillingReady(USER, { live: o.live === undefined ? false : o.live, stripe: o.noStripe ? null : f.sdk,
    customerId: async () => 'customer' in o ? o.customer : CUS, checkouts: async () => 'ops' in o ? o.ops : [],
    settleExpired: async (_u, op) => { settled.push(op); return true; } }) };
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
