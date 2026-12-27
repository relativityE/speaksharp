import { strict as a } from 'node:assert';
import { createAccountCompletionPolicy, createServerCompletionPolicyPorts, type CompletionPolicyPorts } from './accountClosureCompletionPolicy.ts';
import type { CompletionGrant } from './accountClosureCompletion.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type Stripe from 'npm:stripe@16';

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
  const expired = fixture(); expired.state.expireOnRead = true;
  await a.rejects(() => expired.policy.deleteCustomer('cus_owned')); a.deepEqual(expired.state.effects, []);
  const stale = fixture(); stale.state.current = false;
  await a.rejects(() => stale.policy.deleteCustomer('cus_owned')); a.deepEqual(stale.state.effects, []);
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
  await a.rejects(() => ports.verifyCheckouts(f.grant));
});
Deno.test('real server policy refuses missing provider before any grant or RPC', () => {
  a.throws(() => createServerCompletionPolicyPorts({ projectId: 'fixture-project', environment: 'production',
    url: 'https://fixture-project.supabase.co', scopeDigest: 'e'.repeat(64) }, {} as SupabaseClient, null, false), /provider_unavailable/);
});

/** The real server adapters over a scripted Stripe and Supabase; `sessions`/`subs` are pages. */
function server(customerId: string | null = 'cus_owned') {
  const f = fixture(); f.grant.proof = { ...f.grant.proof, customerId };
  const state = { sessions: [[]] as Record<string, unknown>[][], calls: [] as { name: string; args: unknown }[], deleteError: null as unknown,
    after: { data: { user: null }, error: { status: 404, code: 'user_not_found' } } as unknown };
  const owned = { livemode: false, customer: 'cus_owned', metadata: { userId: USER } };
  const stripe = {
    checkout: { sessions: { list: async ({ customer, starting_after: cursor }: { customer?: string; starting_after?: string }) => {
      if (customer) return { data: state.sessions.flat().filter(row => row.customer === customer), has_more: false };
      const page = cursor ? state.sessions.findIndex(rows => rows.at(-1)?.id === cursor) + 1 : 0;
      return { data: state.sessions[page], has_more: page < state.sessions.length - 1 };
    } } },
    customers: { retrieve: async (id: string) => ({ id, livemode: false }) },
    subscriptions: {
      list: async () => ({ data: [{ id: 'sub_owned', status: 'active', ...owned }], has_more: false }),
      cancel: async (...args: unknown[]) => { state.calls.push({ name: 'cancel', args }); return { id: 'sub_owned', status: 'canceled', customer: 'cus_owned' }; },
    },
  } as unknown as Stripe;
  const admin = { auth: { admin: {
    deleteUser: async (...args: unknown[]) => { state.calls.push({ name: 'deleteUser', args }); return { error: state.deleteError }; },
    getUserById: async () => state.after,
  } } } as unknown as SupabaseClient;
  const ports = createServerCompletionPolicyPorts({ projectId: 'fixture-project', environment: 'production',
    url: 'https://fixture-project.supabase.co', scopeDigest: f.grant.scopeDigest }, admin, stripe, false);
  return { state, ports, grant: f.grant };
}
const checkout = (id: string, status: string, customer: string | null = 'cus_owned') =>
  ({ id, status, livemode: false, client_reference_id: USER, metadata: { userId: USER }, customer });
Deno.test('a checkout still open on a later page stops deletion; expired and own completed ones do not', async () => {
  const f = server(); f.state.sessions = [[checkout('cs_1', 'complete')], [checkout('cs_2', 'expired', null)]];
  a.equal(await f.ports.verifyCheckouts(f.grant), true);
  f.state.sessions = [[checkout('cs_1', 'complete')], [checkout('cs_2', 'open', null)]];
  a.equal(await f.ports.verifyCheckouts(f.grant), false);
});
Deno.test('an account with no recorded customer is not deleted while Stripe holds an open or completed checkout for it', async () => {
  for (const status of ['open', 'complete']) {
    const f = server(null); f.state.sessions = [[checkout('cs_1', status)]];
    a.equal(await f.ports.verifyCheckouts(f.grant), false);
  }
  const clean = server(null); a.equal(await clean.ports.verifyCheckouts(clean.grant), true);
});
Deno.test('cancelling for deletion sends no invoice, no proration and a stable idempotency key', async () => {
  const f = server();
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
