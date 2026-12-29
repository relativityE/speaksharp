import { strict as a } from 'node:assert';
import { createAccountCompletionPolicy, createServerCompletionPolicyPorts, type CompletionPolicyPorts } from './accountClosureCompletionPolicy.ts';
import type { CompletionGrant } from './accountClosureCompletion.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type Stripe from 'npm:stripe@23.4.0';

const USER = '10000000-0000-4000-8000-000000000001', REQUEST = '20000000-0000-4000-8000-000000000002';
function fixture() {
  const grant: CompletionGrant = { userId: USER, requestId: REQUEST, executionId: '30000000-0000-4000-8000-000000000003',
    scopeDigest: 'e'.repeat(64), expiresAt: 10000, proof: { userId: USER, requestId: REQUEST, email: 'synthetic@example.invalid', customerId: 'cus_owned', expiresAt: 10000 },
    settled: { checkout: true, saves: true, coaching: true, portal: true } };
  const state = { now: 100, effects: [] as string[], current: true, canceled: false, wrongCustomer: false, repeat: false,
    objects: [{ bucket: 'synthetic', name: `${USER}/a` }], customerRead: 0, expireOnRead: false };
  const ports: CompletionPolicyPorts = {
    now: () => state.now, verifyCheckouts: async () => true,
    customer: async id => { state.customerRead++; if (state.expireOnRead) state.now = grant.expiresAt; return { id }; },
    subscriptions: async () => ({ data: [{ id: 'sub_owned', status: state.canceled ? 'canceled' : 'active',
      customerId: state.wrongCustomer ? 'cus_other' : 'cus_owned' }], hasMore: state.repeat }),
    cancelSubscription: async id => { state.effects.push('cancel'); state.canceled = true; return { id, status: 'canceled', customerId: 'cus_owned' }; },
    settleBilling: async () => { state.effects.push('settle'); }, deleteCustomer: async id => { state.effects.push('customer'); return { id, deleted: true }; },
    preserveTrialEmail: async () => { state.effects.push('retain'); }, listStorage: async () => structuredClone(state.objects),
    removeStorageObject: async () => { state.effects.push('storage'); state.objects = []; },
    deleteAuthUser: async g => { state.effects.push('auth'); return { userId: g.userId, deleted: true }; },
  };
  const policy = createAccountCompletionPolicy(grant, ports, async () => { if (!state.current) throw new Error('stale'); });
  return { grant, state, ports, policy };
}
Deno.test('paid policy binds subscription cancellation/settlement and storage to the new grant', async () => {
  const f = fixture(); a.equal((await f.policy.listSubscriptions('cus_owned')).complete, true);
  await f.policy.cancelSubscription('sub_owned', { invoice_now: false, prorate: false, idempotencyKey: `account-closure:${REQUEST}:sub_owned` });
  await f.policy.settleBilling(USER, (await f.policy.listSubscriptions('cus_owned')).subscriptions);
  a.deepEqual(await f.policy.deleteCustomer('cus_owned'), { deleted: true });
  await f.policy.removeOwnedStorage(USER); a.deepEqual(f.state.effects, ['cancel', 'settle', 'customer', 'storage']);
});
Deno.test('customer lookup expiring or invalidating authority cannot dispatch DELETE', async () => {
  const expired = fixture(); expired.state.canceled = true; await expired.policy.listSubscriptions('cus_owned'); expired.state.expireOnRead = true;
  await a.rejects(() => expired.policy.deleteCustomer('cus_owned')); a.deepEqual(expired.state.effects, []);
  const stale = fixture(); stale.state.canceled = true; await stale.policy.listSubscriptions('cus_owned'); stale.state.current = false;
  await a.rejects(() => stale.policy.deleteCustomer('cus_owned')); a.deepEqual(stale.state.effects, []);
});
Deno.test('a subscription that appeared or came back after the cancellation stops the customer from being deleted', async () => {
  for (const later of [[{ id: 'sub_owned', status: 'active', customerId: 'cus_owned' }], [{ id: 'sub_owned', status: 'canceled', customerId: 'cus_owned' }, { id: 'sub_new', status: 'active', customerId: 'cus_owned' }],
    [{ id: 'sub_owned', status: 'canceled', customerId: 'cus_owned' }, { id: 'sub_new', status: 'canceled', customerId: 'cus_owned' }]]) {
    const f = fixture(); f.state.canceled = true; await f.policy.listSubscriptions('cus_owned');
    f.ports.subscriptions = async () => ({ data: later, hasMore: false });
    await a.rejects(() => f.policy.deleteCustomer('cus_owned')); a.deepEqual(f.state.effects, []);
  }
  const unread = fixture(); unread.state.canceled = true; await unread.policy.listSubscriptions('cus_owned');
  unread.ports.subscriptions = async () => { throw new Error('connection lost'); };
  await a.rejects(() => unread.policy.deleteCustomer('cus_owned')); a.deepEqual(unread.state.effects, []);
});
Deno.test('foreign subscription ownership and nonprogressing pages refuse', async () => {
  const f = fixture(); f.state.wrongCustomer = true; await a.rejects(() => f.policy.listSubscriptions('cus_owned'));
  f.state.wrongCustomer = false; f.state.repeat = true; await a.rejects(() => f.policy.listSubscriptions('cus_owned'));
  a.deepEqual(f.state.effects, []);
});
Deno.test('unknown subscription, wrong account and wrong trial email cannot reach effect ports', async () => {
  const f = fixture();
  await a.rejects(() => f.policy.cancelSubscription('sub_other', { invoice_now: false, prorate: false, idempotencyKey: 'wrong' }));
  await a.rejects(() => f.policy.removeOwnedStorage('other'));
  await a.rejects(() => f.policy.preserveTrialEmail(USER, 'other@example.invalid'));
  a.deepEqual(f.state.effects, []);
});
Deno.test('each storage object gets current authority; stale successor is not removed', async () => {
  const f = fixture(); f.state.objects.push({ bucket: 'synthetic', name: `${USER}/b` });
  f.ports.removeStorageObject = async () => { f.state.effects.push('storage'); f.state.current = false; };
  await a.rejects(() => f.policy.removeOwnedStorage(USER)); a.deepEqual(f.state.effects, ['storage']);
});
Deno.test('wrong Auth deletion receipt cannot become accountDeleted true', async () => {
  const f = fixture(); f.ports.deleteAuthUser = async () => ({ userId: 'foreign', deleted: true });
  a.deepEqual(await f.policy.deleteAuthUser(USER), { deleted: null });
});
Deno.test('real server settlement adapter calls only new-grant RPC and refuses missing schema', async () => {
  const f = fixture(), calls: { name: string; args: unknown }[] = [];
  const admin = { rpc: async (name: string, args: unknown) => { calls.push({ name, args }); return { data: null, error: { code: 'missing_rpc' } }; } };
  const ports = createServerCompletionPolicyPorts({ projectId: 'fixture-project', environment: 'production',
    url: 'https://fixture-project.supabase.co', scopeDigest: f.grant.scopeDigest }, admin as unknown as SupabaseClient, {} as Stripe, false);
  await a.rejects(() => ports.settleBilling(f.grant, []));
  a.deepEqual(calls, [{ name: 'settle_account_completion_billing_v1', args: { p_user_id: USER, p_request_id: REQUEST,
    p_execution_id: f.grant.executionId, p_scope_digest: f.grant.scopeDigest, p_subscriptions: [] } }]);
  await a.rejects(() => ports.customer('cus_owned'));
});
Deno.test('real server policy refuses missing provider before any grant or RPC', () => {
  a.throws(() => createServerCompletionPolicyPorts({ projectId: 'fixture-project', environment: 'production',
    url: 'https://fixture-project.supabase.co', scopeDigest: 'e'.repeat(64) }, {} as SupabaseClient, null, false), /provider_unavailable/);
});

/** The real server adapters over a scripted Stripe and Supabase. `asked` is every Stripe call; only a customer's own lists exist. */
const ENROLLED = { email: 'person@customer-mail.com', email_confirmed_at: '2026-10-13', app_metadata: { live_customer: true } };
function server(customerId: string | null = 'cus_owned', live = false, account: Record<string, unknown> | null = ENROLLED) {
  const f = fixture(); f.grant.proof = { ...f.grant.proof, customerId };
  const state = { calls: [] as { name: string; args: unknown }[], asked: [] as string[], sessions: [checkout('cs_1', 'complete', live)], deleted: false, deleteError: null as unknown,
    after: { data: { user: null }, error: { status: 404, code: 'user_not_found' } } as unknown };
  const owned = { livemode: live, customer: 'cus_owned', metadata: { userId: USER } };
  const stripe = {
    checkout: { sessions: { list: async ({ customer }: { customer?: string }) => {
      if (!customer) throw new Error('a list of everybody\'s checkouts was asked for');
      state.asked.push(`sessions:${customer}`); return { data: state.sessions, has_more: false };
    } } },
    customers: { retrieve: async (id: string) => { state.asked.push(`customer:${id}`); return { id, livemode: live, ...(state.deleted ? { deleted: true } : {}) }; } },
    subscriptions: {
      list: async ({ customer }: { customer?: string }) => { state.asked.push(`subscriptions:${customer}`); return { data: [{ id: 'sub_owned', status: 'active', ...owned }], has_more: false }; },
      cancel: async (...args: unknown[]) => { state.calls.push({ name: 'cancel', args }); return { id: 'sub_owned', status: 'canceled', customer: 'cus_owned' }; },
    },
  } as unknown as Stripe;
  let removed = false;
  const admin = { auth: { admin: {
    deleteUser: async (...args: unknown[]) => { state.calls.push({ name: 'deleteUser', args }); removed = true; return { error: state.deleteError }; },
    getUserById: async (id: string) => removed ? state.after : { data: { user: account && { id, ...account } }, error: null },
  } } } as unknown as SupabaseClient;
  const ports = createServerCompletionPolicyPorts({ projectId: 'fixture-project', environment: 'production',
    url: 'https://fixture-project.supabase.co', scopeDigest: f.grant.scopeDigest }, admin, stripe, live);
  return { state, ports, grant: f.grant };
}
const checkout = (id: string, status: string, livemode = false) =>
  ({ id, status, livemode, client_reference_id: USER, metadata: { userId: USER }, customer: 'cus_owned' });
Deno.test('only this customer is ever asked about: their own ended checkouts pass, one still open stops the deletion', async () => {
  const f = server(); f.state.sessions.push(checkout('cs_2', 'expired'));
  a.equal(await f.ports.verifyCheckouts(f.grant), true);
  a.deepEqual(f.state.asked, ['customer:cus_owned', 'customer:cus_owned', 'sessions:cus_owned', 'subscriptions:cus_owned']);
  f.state.sessions.push(checkout('cs_3', 'open')); a.equal(await f.ports.verifyCheckouts(f.grant), false);
  const gone = server(); gone.state.deleted = true; a.equal(await gone.ports.verifyCheckouts(gone.grant), true); a.deepEqual(gone.state.asked, ['customer:cus_owned']);
});
Deno.test('an account that was never billed is decided by its own durable checkout record, with no Stripe call', async () => {
  const f = server(null, true, null); a.equal(await f.ports.verifyCheckouts(f.grant), true); a.deepEqual(f.state.asked, []);
  const unsettled = server(null); unsettled.grant.settled = { ...unsettled.grant.settled, checkout: false } as unknown as typeof unsettled.grant.settled;
  a.equal(await unsettled.ports.verifyCheckouts(unsettled.grant), false);
});
Deno.test('with a LIVE key only an enrolled customer reaches Stripe; every other account is refused with no call and no effect', async () => {
  const real = server('cus_owned', true); a.equal(await real.ports.verifyCheckouts(real.grant), true);
  for (const account of [null, { ...ENROLLED, app_metadata: {} }, { ...ENROLLED, app_metadata: { live_customer: true, test_account: true } }, { ...ENROLLED, email_confirmed_at: null }]) {
    const f = server('cus_owned', true, account); a.equal(await f.ports.verifyCheckouts(f.grant), false);
    await a.rejects(() => f.ports.customer('cus_owned')); await a.rejects(() => f.ports.subscriptions('cus_owned', null));
    await a.rejects(() => f.ports.cancelSubscription('sub_owned', { invoice_now: false, prorate: false, idempotencyKey: 'x' }));
    await a.rejects(() => f.ports.deleteCustomer('cus_owned'));
    a.deepEqual([f.state.asked, f.state.calls], [[], []]);
  }
});
Deno.test('cancelling for deletion sends no invoice, no proration and a stable idempotency key', async () => {
  const f = server(); await f.ports.verifyCheckouts(f.grant);
  await f.ports.cancelSubscription('sub_owned', { invoice_now: false, prorate: false, idempotencyKey: 'account-closure:r:sub_owned' });
  a.deepEqual(f.state.calls, [{ name: 'cancel', args: ['sub_owned', { invoice_now: false, prorate: false }, { idempotencyKey: 'account-closure:r:sub_owned' }] }]);
});
Deno.test('an account counts as deleted only when it can no longer be found, never from the delete reply alone', async () => {
  for (const [after, error, expected] of [
    [{ data: { user: null }, error: { status: 404, code: 'user_not_found' } }, null, true],
    [{ data: { user: { id: USER } }, error: null }, null, null],
    [{ data: { user: null }, error: { status: 500, code: 'unexpected_failure' } }, null, null],
    [{ data: { user: null }, error: { status: 404, code: 'user_not_found' } }, { status: 500 }, null],
  ] as const) {
    const f = server(); f.state.after = after; f.state.deleteError = error;
    a.equal((await f.ports.deleteAuthUser(f.grant)).deleted, expected);
    a.deepEqual(f.state.calls, [{ name: 'deleteUser', args: [USER, false] }]);
  }
});
Deno.test('files left behind after removal stop the account from being deleted', async () => {
  const f = fixture(); f.ports.removeStorageObject = async () => { f.state.effects.push('storage'); };
  await a.rejects(() => f.policy.removeOwnedStorage(USER)); a.deepEqual(f.state.effects, ['storage']);
});
