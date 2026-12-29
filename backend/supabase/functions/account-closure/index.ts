import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@23.4.0';
import { STRIPE_API_VERSION } from '../_shared/stripeApi.ts';
import { corsGuard, corsHeaders } from '../_shared/cors.ts';
import { handleClosureRequest, type ClosureRequestDependencies } from '../_shared/accountClosureRequest.ts';
import { isLocalDisposableTarget } from '../_shared/accountClosureLocalTarget.ts';
import { accountClosureConfigProbe, readAccountClosureEffectiveConfig, stripeKeyMode } from '../_shared/accountClosureConfigProbe.ts';
import { readAccountClosureCompletionRuntimeBinding } from '../_shared/accountClosureCompletionRuntimeBinding.ts';
import { createAccountCompletionStatus } from '../_shared/accountClosureCompletionStatus.ts';
import { handleAccountCompletionRequest } from '../_shared/accountClosureCompletionRequest.ts';
import { createAccountCompletionExecutor } from '../_shared/accountClosureCompletionExecutor.ts';
import { createServerCompletionPolicyPorts, type CompletionPolicyPorts } from '../_shared/accountClosureCompletionPolicy.ts';
import { ACCOUNT_COMPLETION_EXECUTION_PATH, handleAccountCompletionExecutionRequest } from '../_shared/accountClosureCompletionExecutionRequest.ts';
import type { CompletionBinding } from '../_shared/accountClosureCompletionAdapter.ts';
import { deletionBillingReady } from '../_shared/accountClosureBillingOwnership.ts';
import { billingCredential } from '../_shared/billingPortalOperation.ts';
import { refusesLiveBilling } from '../_shared/billingAccount.ts';
import { ACCOUNT_COMPLETION_ACTIVATION_PATH, handleAccountCompletionActivation } from '../_shared/accountClosureCompletionActivation.ts';

type Env = (key: string) => string | undefined;
export const ACCOUNT_COMPLETION_STATUS_PATH = '/account-closure/completion-status';
type CompletionClientFactory = (url: string, key: string, options: {
  auth: { persistSession: boolean; autoRefreshToken: boolean; detectSessionInUrl: boolean };
}) => Pick<SupabaseClient, 'rpc' | 'auth'>;
type CompletionPolicyFactory = (binding: CompletionBinding, client: Pick<SupabaseClient, 'rpc' | 'auth'>, env: Env) => CompletionPolicyPorts;
/** true for a live key, false for a test key, null for anything else. */
const stripeLive = (env: Env): boolean | null => {
  const mode = stripeKeyMode(env('STRIPE_SECRET_KEY'));
  return mode === 'live' ? true : mode === 'test' ? false : null;
};
const completionPolicy: CompletionPolicyFactory = (binding, client, env) => {
  const key = env('STRIPE_SECRET_KEY');
  const stripe = key ? new Stripe(key, { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient(), timeout: 10_000, maxNetworkRetries: 0 }) : null;
  // createClient supplies storage in production; a test's narrow client must inject its own policy.
  return createServerCompletionPolicyPorts(binding, client as SupabaseClient, stripe, stripeLive(env));
};

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function hashToken(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildDependencies(env: Env, admin: SupabaseClient, auth: SupabaseClient, stripe: Stripe | null,
  binding: CompletionBinding): ClosureRequestDependencies {
  // One invocation, one verified deployed worker. A redeploy or changed configuration during the request refuses it.
  const currentBinding = async () => {
    const next = await readAccountClosureCompletionRuntimeBinding(env);
    if (next.scopeDigest !== binding.scopeDigest || next.url !== binding.url) throw new Error('closure_runtime_context_changed');
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await admin.rpc(name, args);
    if (error) throw new Error('closure_storage_unavailable');
    return data as unknown;
  };
  // The scope the deployed completion worker will claim with, or null when billing is not proven by Stripe to be settled and
  // this account's own. The database decides admission from it; null always refuses a new request, fences nothing and never
  // touches a pending one.
  const completionScope = async (userId: string): Promise<string | null> => {
    try {
      if (!await deletionBillingReady(userId, {
        live: stripeLive(env), stripe, credential: await billingCredential(env('STRIPE_SECRET_KEY')),
        customerId: async id => {
          const { data, error } = await admin.from('user_profiles').select('stripe_customer_id').eq('id', id).maybeSingle();
          const value: unknown = data?.stripe_customer_id;
          return error || !data || !(value === null || typeof value === 'string' && value !== '') ? undefined : value as string | null;
        },
        checkouts: id => rpc('inspect_account_checkout', { p_user_id: id }),
        settleExpired: async (id, operationId, sessionId) => {
          await rpc('reconcile_account_checkout_expiry', { p_user_id: id, p_operation_id: operationId, p_session_id: sessionId });
          return true;
        },
        portals: id => rpc('inspect_account_portal_v1', { p_user_id: id }),
        finishPortal: async (id, operationId) => await rpc('finish_account_portal_v1', { p_user_id: id, p_operation_id: operationId }) === true,
        mayAskStripe: async id => {
          const { data, error } = await admin.auth.admin.getUserById(id);
          return !error && data?.user?.id === id && !refusesLiveBilling(data.user, env('STRIPE_SECRET_KEY'));
        },
      })) return null;
      await currentBinding();
      return binding.scopeDigest;
    } catch { return null; }
  };
  return {
    siteUrl: env('SITE_URL') ?? '', randomToken, hashToken,
    // Only a verified local disposable target admits a loopback http app origin (accountClosureRequest.ts); hosted needs https.
    localDisposableStack: binding.environment === 'disposable' && isLocalDisposableTarget(new URL(binding.url)),
    authenticate: async () => {
      await currentBinding();
      const { data, error } = await auth.auth.getUser();
      return !error && data.user?.email && data.user.email_confirmed_at
        ? { id: data.user.id, email: data.user.email } : null;
    },
    issue: async (userId, hash) => {
      await currentBinding();
      const result = await rpc('issue_account_closure_pending_token', {
        p_user_id: userId, p_token_hash: hash, p_scope_digest: await completionScope(userId),
      }) as { outcome?: unknown } | null;
      const outcome = result?.outcome;
      if (outcome === 'issued' || outcome === 'busy' || outcome === 'unavailable') return outcome;
      throw new Error('closure_storage_unavailable');
    },
    revoke: async (userId, hash) => { await rpc('revoke_account_closure_token', { p_user_id: userId, p_token_hash: hash }); },
    pending: {
      confirm: async (userId, hash) => {
        await currentBinding();
        return await rpc('begin_account_closure_pending', {
          p_user_id: userId, p_token_hash: hash, p_confirm_irreversible: true, p_scope_digest: await completionScope(userId),
        });
      },
      status: async () => {
        await currentBinding();
        const { data, error } = await auth.rpc('account_closure_pending_status');
        if (error) throw new Error('pending_status_unavailable');
        return data;
      },
    },
    sendLink: async (email, redirect) => {
      // Supabase owns the single-use magic link and its configured SMTP transport. Never a no-op sender.
      const { error } = await auth.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: redirect } });
      if (error) throw new Error('verification_delivery_failed');
    },
  };
}

export async function handler(req: Request, env: Env = (key) => Deno.env.get(key),
  completionClient: CompletionClientFactory = createClient, executionPolicy: CompletionPolicyFactory = completionPolicy): Promise<Response> {
  const rejected = corsGuard(req);
  if (rejected) return rejected;
  const headers = corsHeaders(req);
  const path = new URL(req.url).pathname;
  if ([ACCOUNT_COMPLETION_EXECUTION_PATH, `/functions/v1${ACCOUNT_COMPLETION_EXECUTION_PATH}`].includes(path)) {
    let response: Response;
    try {
      // Missing/mismatched binding refuses before SDK construction or body access.
      const binding = await readAccountClosureCompletionRuntimeBinding(env);
      const secret = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!secret) throw new Error('account_completion_unavailable');
      const client = completionClient(binding.url, secret, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const executor = createAccountCompletionExecutor(binding, {
        enabled: true, // Server composition only; SQL/config remains independently default-disabled.
        createAdminClient: url => { if (url !== binding.url) throw new Error('completion_target_changed'); return client; },
        currentBinding: () => readAccountClosureCompletionRuntimeBinding(env),
        authenticate: (request, url) => {
          if (url !== binding.url) throw new Error('completion_target_changed');
          return client.auth.getUser((request.headers.get('authorization') ?? '').slice(7));
        },
        policy: executionPolicy(binding, client, env),
      });
      response = await handleAccountCompletionExecutionRequest(req, executor);
    } catch {
      response = new Response(JSON.stringify({ outcome: 'unavailable', canRetry: false }), {
        status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }
  if ([ACCOUNT_COMPLETION_ACTIVATION_PATH, `/functions/v1${ACCOUNT_COMPLETION_ACTIVATION_PATH}`].includes(path)) {
    let response: Response;
    try {
      // Missing/mismatched binding refuses before SDK construction or body access.
      const binding = await readAccountClosureCompletionRuntimeBinding(env);
      const secret = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!secret) throw new Error('account_completion_unavailable');
      const client = completionClient(binding.url, secret, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      response = await handleAccountCompletionActivation(req, binding, {
        operatorCredential: () => env('SUPABASE_SERVICE_ROLE_KEY'),
        currentBinding: () => readAccountClosureCompletionRuntimeBinding(env),
        confirm: async args => await client.rpc('confirm_account_completion_activation_v1', args),
      });
    } catch {
      response = new Response(JSON.stringify({ outcome: 'unavailable', canRetry: false }), {
        status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }
  const completionPath = path === ACCOUNT_COMPLETION_STATUS_PATH
    || path === `/functions/v1${ACCOUNT_COMPLETION_STATUS_PATH}`;
  if (completionPath) {
    let response: Response;
    try {
      // No request body peek/clone and no SDK construction before verification.
      const binding = await readAccountClosureCompletionRuntimeBinding(env);
      const secret = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!secret) throw new Error('account_completion_unavailable');
      const client = completionClient(binding.url, secret, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const status = createAccountCompletionStatus(binding, {
        createAdminClient: url => {
          if (url !== binding.url) throw new Error('account_completion_unavailable');
          return client;
        },
        currentBinding: () => readAccountClosureCompletionRuntimeBinding(env),
        authenticate: (request, url) => {
          if (url !== binding.url) throw new Error('account_completion_unavailable');
          // Explicit JWT; never adopt an SDK session, metadata or service identity.
          return client.auth.getUser((request.headers.get('authorization') ?? '').slice(7));
        },
      });
      response = await handleAccountCompletionRequest(req, status);
    } catch {
      response = new Response(JSON.stringify({ outcome: 'unavailable', canRetry: false }), {
        status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }
  // Keep canonical legacy entrypoints; unregistered/encoded status aliases must
  // not fall through into legacy request/confirmation or create another client.
  if (!['/', '/account-closure', '/functions/v1/account-closure'].includes(path)) {
    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
  const probe = await accountClosureConfigProbe(req, env, 'account-closure', () =>
    readAccountClosureEffectiveConfig(env, stripeKeyMode(env('STRIPE_SECRET_KEY'))));
  if (probe) {
    for (const [key, value] of Object.entries(headers)) probe.headers.set(key, value);
    return probe;
  }
  const url = env('SUPABASE_URL');
  const anon = env('SUPABASE_ANON_KEY');
  const secret = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anon || !secret || !env('SITE_URL')) {
    return new Response(JSON.stringify({ error: 'account_closure_unavailable' }), { status: 503, headers });
  }
  let verified: CompletionBinding;
  try { verified = await readAccountClosureCompletionRuntimeBinding(env); }
  catch {
    return new Response(JSON.stringify({ error: 'account_closure_unavailable' }), { status: 503, headers });
  }
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return new Response(JSON.stringify({ error: 'sign_in_required' }), { status: 401, headers });
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  const admin = createClient(verified.url, secret, options);
  const auth = createClient(verified.url, anon, { ...options, global: { headers: { Authorization: authorization } } });
  const stripeKey = env('STRIPE_SECRET_KEY');
  const stripe = stripeKey ? new Stripe(stripeKey, { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient(), timeout: 10_000, maxNetworkRetries: 0 }) : null;
  const response = await handleClosureRequest(req, buildDependencies(env, admin, auth, stripe, verified));
  for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
  return response;
}

if (import.meta.main) serve((req) => handler(req));
