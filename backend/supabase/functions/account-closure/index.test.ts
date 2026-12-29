import { billingCredential } from '../_shared/billingPortalOperation.ts';
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type Stripe from 'npm:stripe@23.4.0';
import { buildDependencies as compose, handler, ACCOUNT_COMPLETION_STATUS_PATH } from './index.ts';
import { ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, readAccountClosureCompletionRuntimeBinding } from '../_shared/accountClosureCompletionRuntimeBinding.ts';
import { handleClosureRequest } from '../_shared/accountClosureRequest.ts';

const OWNER = '10000000-0000-4000-8000-000000000001';
const REQUEST = '20000000-0000-4000-8000-000000000002';

/** What the deployed worker runs with, and the digest of it written out in the order the release evidence uses. */
const LIVE_SETTINGS = { STRIPE_SECRET_KEY: 'sk_live_synthetic', PAYMENTS_ENABLED: 'true', SITE_URL: 'https://example.test',
  STRIPE_PRO_PRICE_ID: 'price_synthetic1', SUPABASE_ANON_KEY: 'synthetic-anon' };
const hex = async (value: unknown) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))),
  byte => byte.toString(16).padStart(2, '0')).join('');
const liveDigest = () => hex([true, 'live', 'live', true, 'https://example.test', 'price_synthetic1', true]);

async function completionFixture() {
  const context = { candidateSha: 'b'.repeat(40), configDigest: await liveDigest(),
    migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, projectId: 'fixture-project', environment: 'production' };
  const deploymentId = 'fixture-project_function_2', target = 'https://fixture-project.supabase.co';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(
    [1, deploymentId, context.candidateSha, context.configDigest, context.migrationDigest, context.projectId, context.environment, target],
  ))));
  const scopeDigest = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const settings: Record<string, string> = { ...LIVE_SETTINGS, SUPABASE_URL: target, DENO_DEPLOYMENT_ID: deploymentId,
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-unused-network-key',
    ACCOUNT_COMPLETION_RUNTIME_BINDING: JSON.stringify({ version: 1, deploymentId, context, scopeDigest }) };
  const calls: { name: string; args: unknown }[] = [];
  const env = (name: string) => settings[name];
  const factory = (url: string, key: string, options: unknown) => {
    calls.push({ name: 'construct', args: { url, key, options } });
    return {
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return { error: null, data: name === 'issue_account_completion_status_v1'
          ? { requestId: REQUEST, expiresAt: Date.now() + 60_000 }
          : name === 'acknowledge_account_completion_status_v1' ? true
            : { outcome: 'completed', requestId: REQUEST, canRetry: false, accountDeleted: true, expiresAt: Date.now() + 60_000 } };
      },
      auth: { getUser: async (jwt: string) => {
        calls.push({ name: 'getUser', args: { jwt, url } });
        return { data: { user: { id: OWNER } }, error: null };
      } },
    } as unknown as SupabaseClient;
  };
  const request = (action = 'completion_status_read', path = ACCOUNT_COMPLETION_STATUS_PATH, bearer: string | null = null) => new Request(
    `https://fixture-project.supabase.co${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify({ action, requestId: REQUEST,
      ...(action === 'completion_status_issue' ? {} : { token: 'f'.repeat(64) }) }) });
  return { settings, calls, env, factory, request, target, scopeDigest };
}

for (const path of [ACCOUNT_COMPLETION_STATUS_PATH, `/functions/v1${ACCOUNT_COMPLETION_STATUS_PATH}`]) {
  Deno.test(`completion status exact path ${path}: cap-only read requires no JWT/Auth call`, async () => {
    const f = await completionFixture(); const request = f.request('completion_status_read', path);
    const response = await handler(request, f.env, f.factory);
    assertEquals(response.status, 200); assertEquals(response.headers.get('Cache-Control'), 'no-store');
    assertEquals(await response.json(), { outcome: 'completed', requestId: REQUEST, canRetry: false, accountDeleted: true });
    assertEquals(f.calls.map(call => call.name), ['construct', 'read_account_completion_status_v1']);
    const data = f.calls[1].args as Record<string, unknown>;
    assertEquals(data.p_scope_digest, f.scopeDigest); assertEquals(data.p_request_id, REQUEST);
    assertEquals(data.p_token_hash === 'f'.repeat(64), false);
  });
}
for (const action of ['completion_status_issue', 'completion_status_ack']) {
  Deno.test(`completion ${action} uses explicit owner JWT on the same client/target as RPC`, async () => {
    const f = await completionFixture(), request = f.request(action, ACCOUNT_COMPLETION_STATUS_PATH, 'synthetic-owner-jwt');
    const response = await handler(request, f.env, f.factory); assertEquals(response.status, 200);
    const body = await response.json(); assertEquals(body.outcome, action.endsWith('issue') ? 'status_capability' : 'status_acknowledged');
    assertEquals(f.calls.filter(call => call.name === 'construct').length, 1);
    assertEquals(f.calls.find(call => call.name === 'getUser')?.args, { jwt: 'synthetic-owner-jwt', url: f.target });
    for (const call of f.calls.filter(call => call.name.endsWith('_v1'))) {
      assertEquals((call.args as Record<string, unknown>).p_scope_digest, f.scopeDigest);
    }
    assertEquals(f.calls.some(call => /delete|complete_account_pending|claim_account/.test(call.name)), false);
  });
  Deno.test(`completion ${action} without live credentials never calls Auth/RPC`, async () => {
    const f = await completionFixture(), response = await handler(f.request(action), f.env, f.factory);
    assertEquals(response.status, 401); assertEquals(f.calls.map(call => call.name), ['construct']);
  });
}
for (const missing of ['ACCOUNT_COMPLETION_RUNTIME_BINDING', 'SUPABASE_URL', 'DENO_DEPLOYMENT_ID', 'SUPABASE_SERVICE_ROLE_KEY']) {
  Deno.test(`completion missing ${missing}: unavailable before SDK construction`, async () => {
    const f = await completionFixture(); delete f.settings[missing];
    const response = await handler(f.request(), f.env, f.factory);
    assertEquals(response.status, 503); assertEquals(await response.json(), { outcome: 'unavailable', canRetry: false });
    assertEquals(f.calls, []);
  });
}
Deno.test('legacy drain binding cannot enable the completion route', async () => {
  const f = await completionFixture(); delete f.settings.ACCOUNT_COMPLETION_RUNTIME_BINDING;
  f.settings.ACCOUNT_CLOSURE_RUNTIME_BINDING = JSON.stringify({ version: 1, deploymentId: f.settings.DENO_DEPLOYMENT_ID, scope: { bindingDigest: f.scopeDigest } });
  const response = await handler(f.request(), f.env, f.factory); assertEquals(response.status, 503); assertEquals(f.calls, []);
});
for (const path of ['/account-closure/completion-status/', '/account-closure/completion-status/extra',
  '/account-closure%2Fcompletion-status', '/account-closure/completion%2Dstatus',
  '/functions/v1/account-closure/completion-status/extra', '/functions/v1/account-closure%2fcompletion-status']) {
  Deno.test(`completion lookalike ${path} cannot select status or legacy SDK`, async () => {
    const f = await completionFixture(), response = await handler(f.request('completion_status_read', path), f.env, f.factory);
    assertEquals(response.status, 404); assertEquals(f.calls, []);
  });
}
Deno.test('common CORS rejection and preflight precede binding/SDK for completion', async () => {
  const f = await completionFixture(); const denied = f.request(); denied.headers.set('Origin', 'https://evil.example.test');
  const rejected = await handler(denied, f.env, f.factory); assertEquals(rejected.status, 403); assertEquals(f.calls, []);
  const options = await handler(new Request(`https://fixture-project.supabase.co${ACCOUNT_COMPLETION_STATUS_PATH}`, {
    method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
  }), f.env, f.factory); assertEquals(options.status, 204); assertEquals(f.calls, []);
});
Deno.test('allowed browser completion reply preserves exact CORS and no-store', async () => {
  const f = await completionFixture(), request = f.request(); request.headers.set('Origin', 'http://localhost:5173');
  const response = await handler(request, f.env, f.factory);
  assertEquals(response.status, 200); assertEquals(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');
  assertEquals(response.headers.get('Cache-Control'), 'no-store');
});
Deno.test('completion dispatch passes the untouched request with one body reader and no clone', async () => {
  const f = await completionFixture(), request = f.request();
  const body = request.body!; const original = body.getReader.bind(body); let readers = 0;
  Object.defineProperty(body, 'getReader', { value: () => { readers++; return original(); } });
  Object.defineProperty(request, 'clone', { value: () => { throw new Error('request must not be cloned'); } });
  const response = await handler(request, f.env, f.factory);
  assertEquals(response.status, 200); assertEquals(readers, 1); assertEquals(request.bodyUsed, true);
  assertEquals(f.calls.some(call => call.name === 'getUser'), false);
});
Deno.test('an invalid or changed completion manifest never constructs an SDK client', async () => {
  const f = await completionFixture(); f.settings.DENO_DEPLOYMENT_ID = 'fixture-project_function_3';
  const response = await handler(f.request(), f.env, f.factory); assertEquals(response.status, 503); assertEquals(f.calls, []);
});
Deno.test('completion context change during RPC discards completed response without retry', async () => {
  const f = await completionFixture(); const create = (url: string, key: string, options: unknown) => {
    const client = f.factory(url, key, options);
    client.rpc = (() => { f.settings.DENO_DEPLOYMENT_ID = 'fixture-project_function_3';
      return Promise.resolve({ data: { outcome: 'completed', requestId: REQUEST, canRetry: false, accountDeleted: true, expiresAt: Date.now() + 60_000 }, error: null }); }) as unknown as typeof client.rpc;
    return client;
  };
  const response = await handler(f.request(), f.env, create);
  assertEquals(await response.json(), { outcome: 'unavailable', canRetry: false });
  assertEquals(f.calls.some(call => call.name === 'getUser'), false);
});

const post = (body: object) => new Request('https://example.test', { method: 'POST', body: JSON.stringify(body) });
const confirmBody = { action: 'confirm', token: 'a'.repeat(64), confirmIrreversible: true };

async function fixture() {
  const calls: { name: string; args: unknown }[] = [];
  const settings = { pendingFailure: '' as '' | 'missing' | 'lost',
    issueResult: { outcome: 'issued', requestId: REQUEST } as unknown, confirmResult: null as unknown,
    // The billing question asked before a request is written: nothing billed and nothing unsettled, unless a case says otherwise.
    profile: { stripe_customer_id: null } as { stripe_customer_id: string | null } | null, unsettled: [] as unknown,
    /** Billing pages whose answer was never recorded, and who the auth service says this account is. */
    portals: [] as unknown, account: { live_customer: true } as Record<string, unknown>, asked: [] as string[] };
  const environment: Record<string, string> = { ...LIVE_SETTINGS, SUPABASE_URL: 'https://fixture-project.supabase.co',
    DENO_DEPLOYMENT_ID: 'fixture-project_function_1' };
  const context = { candidateSha: 'b'.repeat(40), configDigest: await liveDigest(),
    migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, projectId: 'fixture-project', environment: 'production' };
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([1, environment.DENO_DEPLOYMENT_ID,
    context.candidateSha, context.configDigest, context.migrationDigest, context.projectId, context.environment, environment.SUPABASE_URL]))));
  const scope = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  environment.ACCOUNT_COMPLETION_RUNTIME_BINDING = JSON.stringify({ version: 1, deploymentId: environment.DENO_DEPLOYMENT_ID, context, scopeDigest: scope });
  const admin = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: settings.profile, error: null }) }) }) }),
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'inspect_account_checkout') return { data: settings.unsettled, error: null };
      if (name === 'inspect_account_portal_v1') return { data: settings.portals, error: null };
      if (name === 'finish_account_portal_v1') { settings.asked.push(`finish:${args.p_operation_id}`); return { data: true, error: null }; }
      calls.push({ name, args });
      if (settings.pendingFailure === 'lost') throw new Error('private lost reply');
      if (settings.pendingFailure === 'missing') return { data: null, error: { code: 'PGRST202', message: 'missing pending function' } };
      const data = name === 'issue_account_closure_pending_token' ? settings.issueResult
        : name === 'begin_account_closure_pending' ? settings.confirmResult
          ?? { requestId: REQUEST, phase: 'pending', destructiveEnabled: false, checkoutPending: 1 } : null;
      return { data, error: null };
    },
    auth: { admin: { getUserById: async (id: string) => ({ error: null, data: { user: { id, email: 'person@customer-mail.com',
      email_confirmed_at: '2026-10-13', app_metadata: settings.account } } }) } },
  } as unknown as SupabaseClient;
  const auth = { rpc: async (name: string) => {
    calls.push({ name, args: {} });
    if (settings.pendingFailure === 'lost') throw new Error('private lost reply');
    return settings.pendingFailure === 'missing'
      ? { data: null, error: { code: 'PGRST202', message: 'missing pending function' } }
      : { data: { requestId: REQUEST, phase: 'pending', checkoutPending: 1, destructiveEnabled: false }, error: null };
  }, auth: {
    getUser: async () => ({ data: { user: { id: OWNER, email: 'user@example.test', email_confirmed_at: '2026-10-13' } }, error: null }),
    signInWithOtp: async (args: unknown) => { calls.push({ name: 'sendLink', args }); return { error: null }; },
  } } as unknown as SupabaseClient;
  // Every call to Stripe is recorded: an account that may not use this key must cause none.
  const stripe = { checkout: { sessions: { list: async () => { settings.asked.push('sessions'); return { data: [], has_more: false }; } } },
    customers: { retrieve: async (id: string) => { settings.asked.push('customer'); return { id, deleted: false }; } },
    subscriptions: { list: async () => { settings.asked.push('subscriptions'); return { has_more: false, data: [{ id: 'sub', status: 'canceled', customer: 'cus' }] }; } },
    billingPortal: { sessions: { create: async (params: { customer: string }, options: { idempotencyKey: string }) => {
      settings.asked.push(options.idempotencyKey); return { url: 'https://billing.example', customer: params.customer, livemode: true }; } } },
  } as unknown as Stripe;
  const env = (key: string) => environment[key];
  const deps = compose(env, admin, auth, stripe, await readAccountClosureCompletionRuntimeBinding(env));
  return { calls, settings, deps, stripe, environment, scope };
}

Deno.test('production adapter constructs the Supabase OTP call, disables new-user creation, preserves the exact redirect', async () => {
  const { calls, deps } = await fixture();
  await deps.sendLink('user@example.test', 'https://example.test/account/delete?account_deletion_token=secret');
  assertEquals(calls, [{ name: 'sendLink', args: { email: 'user@example.test', options: {
    shouldCreateUser: false, emailRedirectTo: 'https://example.test/account/delete?account_deletion_token=secret',
  } } }]);
});
Deno.test('a redeploy or lost identity during a request refuses it before anything is written', async () => {
  for (const setting of ['ACCOUNT_COMPLETION_RUNTIME_BINDING', 'DENO_DEPLOYMENT_ID']) for (const body of [{ action: 'request' }, { action: 'status' }, confirmBody]) {
    const { environment, deps, calls } = await fixture(); delete environment[setting];
    assertEquals((await handleClosureRequest(post(body), deps)).status, 503);
    assertEquals(calls.length, 0);
  }
});
Deno.test('the retired drain approval cannot stand in for the deployed worker identity', async () => {
  const { environment } = await fixture();
  Object.assign(environment, { SUPABASE_ANON_KEY: 'synthetic-anon', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
    ACCOUNT_CLOSURE_RUNTIME_BINDING: environment.ACCOUNT_COMPLETION_RUNTIME_BINDING });
  delete environment.ACCOUNT_COMPLETION_RUNTIME_BINDING;
  const response = await handler(new Request('https://example.test', { method: 'POST',
    headers: { Authorization: 'Bearer synthetic-user-token' }, body: JSON.stringify({ action: 'request' }) }), key => environment[key]);
  assertEquals(response.status, 503);
});
Deno.test('handler rejects missing, malformed and mismatched backend bindings before any outbound bearer request', async () => {
  for (const mode of ['missing', 'malformed', 'foreign', 'worker']) {
    const { environment } = await fixture();
    Object.assign(environment, { SUPABASE_ANON_KEY: 'synthetic-anon', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service' });
    if (mode === 'missing') delete environment.ACCOUNT_COMPLETION_RUNTIME_BINDING;
    else if (mode === 'malformed') environment.ACCOUNT_COMPLETION_RUNTIME_BINDING = 'not-json';
    else if (mode === 'foreign') environment.SUPABASE_URL = 'https://foreign.example.test';
    else environment.DENO_DEPLOYMENT_ID = 'fixture-project_different_2';
    const original = globalThis.fetch; const outbound: string[] = [];
    globalThis.fetch = (input) => { outbound.push(String(input)); return Promise.resolve(new Response('{}', { status: 401 })); };
    try {
      const response = await handler(new Request('https://example.test', { method: 'POST',
        headers: { Authorization: 'Bearer synthetic-user-token' },
        body: JSON.stringify({ action: 'request' }) }), (key) => environment[key]);
      assertEquals(outbound.length, 0, `${mode}: bearer authentication escaped before target validation`);
      assertEquals(response.status, 503);
    } finally { globalThis.fetch = original; }
  }
});
Deno.test('pre-grant operator config is readable while ordinary closure remains disabled, with no outbound work', async () => {
  const { environment } = await fixture();
  delete environment.ACCOUNT_COMPLETION_RUNTIME_BINDING;
  Object.assign(environment, { SUPABASE_ANON_KEY: 'synthetic-anon', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
    STRIPE_SECRET_KEY: 'sk_test_synthetic', PAYMENTS_ENABLED: 'false', SB_REGION: 'us-east-1',
    SB_EXECUTION_ID: '44444444-4444-4444-8444-444444444444',
    DENO_DEPLOYMENT_ID: 'fixture-project_33333333-3333-4333-8333-333333333333_2' });
  const original = globalThis.fetch; let outbound = 0;
  globalThis.fetch = () => { outbound++; throw new Error('unexpected outbound'); };
  const env = (key: string) => environment[key];
  try {
    for (const [authorization, status] of [['Bearer synthetic-user', 403], ['Bearer synthetic-service', 200]] as const) {
      const response = await handler(new Request('https://fixture-project.supabase.co/functions/v1/account-closure?__operator_config=1', {
        method: 'POST', headers: { Authorization: authorization },
        body: JSON.stringify({ nonce: 'a'.repeat(64), expectedDeploymentId: environment.DENO_DEPLOYMENT_ID }),
      }), env);
      assertEquals(response.status, status);
    }
    const ordinary = await handler(new Request('https://example.test', { method: 'POST',
      headers: { Authorization: 'Bearer synthetic-user' }, body: JSON.stringify({ action: 'request' }) }), env);
    assertEquals(ordinary.status, 503); assertEquals(outbound, 0);
  } finally { globalThis.fetch = original; }
});
Deno.test('real pre-grant closure handler refuses lossy path and trailing-slash site evidence', async () => {
  const { environment } = await fixture(); delete environment.ACCOUNT_COMPLETION_RUNTIME_BINDING;
  Object.assign(environment, { SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service', STRIPE_SECRET_KEY: 'sk_test_synthetic',
    SB_REGION: 'us-east-1', SB_EXECUTION_ID: '44444444-4444-4444-8444-444444444444',
    DENO_DEPLOYMENT_ID: 'fixture-project_33333333-3333-4333-8333-333333333333_2' });
  const original = globalThis.fetch; let outbound = 0;
  globalThis.fetch = () => { outbound++; throw new Error('unexpected outbound'); };
  try {
    for (const suffix of ['', '/', '/nested']) {
      environment.SITE_URL = `https://example.test${suffix}`;
      const response = await handler(new Request('https://fixture-project.supabase.co/functions/v1/account-closure?__operator_config=1', {
        method: 'POST', headers: { Authorization: 'Bearer synthetic-service' },
        body: JSON.stringify({ nonce: 'a'.repeat(64), expectedDeploymentId: environment.DENO_DEPLOYMENT_ID }),
      }), (key) => environment[key]);
      assertEquals(response.status, suffix ? 503 : 200);
      if (!suffix) assertEquals((await response.json()).configuration.siteOrigin, environment.SITE_URL);
    }
    assertEquals(outbound, 0);
  } finally { globalThis.fetch = original; }
});

Deno.test('public confirm records pending and starts no deletion step', async () => {
  const { deps, calls } = await fixture();
  const response = await handleClosureRequest(new Request('https://example.test', { method: 'POST',
    body: JSON.stringify({ action: 'confirm', token: 'a'.repeat(64), confirmIrreversible: true }) }), deps);
  assertEquals(response.status, 202);
  assertEquals(await response.json(), { outcome: 'pending', requestId: REQUEST, phase: 'pending', checkoutPending: 1, destructiveEnabled: false });
  assertEquals(calls.map(c => c.name), ['begin_account_closure_pending']);
  assertEquals((calls[0].args as { p_user_id: string }).p_user_id, OWNER);
  assertEquals((calls[0].args as { p_token_hash: string }).p_token_hash === 'a'.repeat(64), false);
});
for (const failure of ['missing','lost'] as const) {
  for (const action of ['request','confirm','status']) {
    Deno.test(`inactive ${action}: ${failure} RPC returns unknown/unavailable with no email or destructive fallback`, async () => {
      const { deps, calls, settings } = await fixture(); settings.pendingFailure = failure;
      const response = await handleClosureRequest(new Request('https://example.test', { method: 'POST',
        body: JSON.stringify({ action, token: 'a'.repeat(64), confirmIrreversible: true }) }), deps);
      assertEquals(response.status, 503);
      assertEquals(response.headers.get('cache-control'), 'no-store');
      assertEquals(await response.json(), { error: 'account_closure_unavailable' });
      assertEquals(calls.map(call => call.name), [action === 'request' ? 'issue_account_closure_pending_token'
        : action === 'confirm' ? 'begin_account_closure_pending' : 'account_closure_pending_status']);
    });
  }
}

const scopeOf = (calls: { name: string; args: unknown }[], name: string) =>
  (calls.find(call => call.name === name)?.args as { p_scope_digest?: unknown } | undefined)?.p_scope_digest;

Deno.test('admission: request and confirmation carry the deployed completion worker scope to the database', async () => {
  const { deps, calls, scope } = await fixture();
  const requested = await handleClosureRequest(post({ action: 'request' }), deps);
  assertEquals(requested.status, 200); assertEquals(await requested.json(), { outcome: 'email_requested', expiresInSeconds: 900 });
  assertEquals(scopeOf(calls, 'issue_account_closure_pending_token'), scope);
  assertEquals(calls.some(call => call.name === 'sendLink'), true);
  const confirmed = await handleClosureRequest(post(confirmBody), deps);
  assertEquals(confirmed.status, 202); assertEquals(scopeOf(calls, 'begin_account_closure_pending'), scope);
});
for (const [label, change] of [
  ['an unsettled checkout with no known session', (s: Awaited<ReturnType<typeof fixture>>['settings']) => { s.unsettled = [{ operation_id: 'op', session_id: null, phase: 'issuing' }]; }],
  ['a customer Stripe does not tie to this account', (s: Awaited<ReturnType<typeof fixture>>['settings']) => { s.profile = { stripe_customer_id: 'cus' }; }],
  ['an unreadable profile', (s: Awaited<ReturnType<typeof fixture>>['settings']) => { s.profile = null; }],
] as const) {
  Deno.test(`admission: ${label} sends no scope, so nothing is written or fenced`, async () => {
    const { deps, calls, settings } = await fixture(); change(settings);
    await handleClosureRequest(post({ action: 'request' }), deps); await handleClosureRequest(post(confirmBody), deps);
    assertEquals(scopeOf(calls, 'issue_account_closure_pending_token'), null);
    assertEquals(scopeOf(calls, 'begin_account_closure_pending'), null);
    assertEquals(calls.some(call => ['cancelSubscription', 'deleteCustomer'].includes(call.name)), false);
  });
}
Deno.test('admission: a paying customer Stripe ties to this account is admitted, with payments on', async () => {
  const { deps, calls, settings, stripe, scope } = await fixture();
  settings.profile = { stripe_customer_id: 'cus' };
  const owned = { livemode: true, customer: 'cus', metadata: { userId: OWNER } };
  Object.assign(stripe.customers, { retrieve: async (id: string) => ({ id, livemode: true }) });
  Object.assign(stripe.checkout.sessions, { list: async () => ({ has_more: false, data: [{ id: 'cs', status: 'complete', client_reference_id: OWNER, ...owned }] }) });
  Object.assign(stripe.subscriptions, { list: async () => ({ has_more: false, data: [{ id: 'sub', status: 'active', ...owned }] }) });
  await handleClosureRequest(post({ action: 'request' }), deps); await handleClosureRequest(post(confirmBody), deps);
  assertEquals(scopeOf(calls, 'issue_account_closure_pending_token'), scope);
  assertEquals(scopeOf(calls, 'begin_account_closure_pending'), scope);
});
Deno.test('admission: an unavailable request is a business answer, with no email and no 503', async () => {
  const { deps, calls, settings } = await fixture(); settings.issueResult = { outcome: 'unavailable' };
  const response = await handleClosureRequest(post({ action: 'request' }), deps);
  assertEquals(response.status, 200); assertEquals(response.headers.get('cache-control'), 'no-store');
  assertEquals(await response.json(), { outcome: 'unavailable', accountDeleted: false });
  assertEquals(calls.map(call => call.name), ['issue_account_closure_pending_token']);
});
Deno.test('admission: a busy request keeps the existing 429 (control)', async () => {
  const { deps, settings } = await fixture(); settings.issueResult = { outcome: 'busy' };
  const response = await handleClosureRequest(post({ action: 'request' }), deps);
  assertEquals(response.status, 429); assertEquals(await response.json(), { error: 'verification_request_busy' });
});
for (const shape of [null, [], [{ request_id: REQUEST }], 'issued', { outcome: 'other' }]) {
  Deno.test(`admission: an unverified issue reply ${JSON.stringify(shape)} is a 503, never an email`, async () => {
    const { deps, calls, settings } = await fixture(); settings.issueResult = shape;
    const response = await handleClosureRequest(post({ action: 'request' }), deps);
    assertEquals(response.status, 503); assertEquals(calls.some(call => call.name === 'sendLink'), false);
  });
}
Deno.test('admission: confirmation refused as unavailable answers unavailable and starts no deletion step', async () => {
  const { deps, calls, settings } = await fixture(); settings.confirmResult = { outcome: 'unavailable' };
  const response = await handleClosureRequest(post(confirmBody), deps);
  assertEquals(response.status, 200); assertEquals(await response.json(), { outcome: 'unavailable', accountDeleted: false });
  assertEquals(calls.map(call => call.name), ['begin_account_closure_pending']);
});
Deno.test('admission: an unavailable reply with extra fields is unverified (503), not unavailable', async () => {
  const { deps, settings } = await fixture(); settings.confirmResult = { outcome: 'unavailable', requestId: REQUEST };
  const response = await handleClosureRequest(post(confirmBody), deps);
  assertEquals(response.status, 503);
});
const OPENING = { operation_id: 'op-lost', answerable: true, request: { customer: 'cus', flow: 'manage', subscription: null, returnUrl: 'https://example.test/account?billing=returned',
  credential: await billingCredential('sk_live_synthetic') } };
for (const [label, account] of [['a test account', { live_customer: true, test_account: true }], ['an account nobody enrolled', { provider: 'email' }]] as const) {
  Deno.test(`isolation: ${label} never reaches LIVE Stripe when it asks to be deleted`, async () => {
    // Nothing billed: it is deletable, and Stripe is not asked anything at all.
    const free = await fixture(); free.settings.account = account;
    await handleClosureRequest(post({ action: 'request' }), free.deps); await handleClosureRequest(post(confirmBody), free.deps);
    assertEquals(scopeOf(free.calls, 'begin_account_closure_pending'), free.scope); assertEquals(free.settings.asked, []);
    // A Stripe customer, an unsettled checkout or an unanswered billing page would need a LIVE call: refused without one.
    for (const over of [{ profile: { stripe_customer_id: 'cus' } }, { unsettled: [{ operation_id: 'op', session_id: 'cs', phase: 'open' }] },
      { profile: { stripe_customer_id: 'cus' }, portals: [OPENING] }]) {
      const f = await fixture(); Object.assign(f.settings, over, { account });
      await handleClosureRequest(post({ action: 'request' }), f.deps); await handleClosureRequest(post(confirmBody), f.deps);
      assertEquals(scopeOf(f.calls, 'issue_account_closure_pending_token'), null);
      assertEquals(scopeOf(f.calls, 'begin_account_closure_pending'), null);
      assertEquals(f.settings.asked, []);
    }
  });
}
Deno.test('an unanswered billing page is asked for again with its own key before a customer is admitted', async () => {
  const f = await fixture(); f.settings.profile = { stripe_customer_id: 'cus' }; f.settings.portals = [OPENING];
  await handleClosureRequest(post({ action: 'request' }), f.deps);
  assertEquals(f.settings.asked.slice(0, 2), ['billing-portal:op-lost', 'finish:op-lost']);
  // Opened with a key that has since been replaced: never asked again, so the request is refused and the page stays held.
  const other = await fixture(); other.settings.profile = { stripe_customer_id: 'cus' };
  other.settings.portals = [{ ...OPENING, request: { ...OPENING.request, credential: 'b'.repeat(64) } }];
  await handleClosureRequest(post({ action: 'request' }), other.deps);
  assertEquals(scopeOf(other.calls, 'issue_account_closure_pending_token'), null); assertEquals(other.settings.asked, []);
});
Deno.test('settings changed while deletion is on: every deletion request is unavailable before anything is read or written', async () => {
  for (const [key, value] of [['STRIPE_SECRET_KEY', 'sk_test_synthetic'], ['PAYMENTS_ENABLED', 'false'], ['STRIPE_PRO_PRICE_ID', 'price_other1']]) {
    const { environment, deps, calls } = await fixture(); environment[key] = value;
    for (const body of [{ action: 'request' }, { action: 'status' }, confirmBody]) assertEquals((await handleClosureRequest(post(body), deps)).status, 503);
    assertEquals(calls, []);
    const f = await completionFixture(); f.settings[key] = value;
    assertEquals((await handler(f.request(), f.env, f.factory)).status, 503); assertEquals(f.calls, []);
  }
});
