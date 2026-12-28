import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handler as checkout } from './index.ts';
import { handler as portal } from '../stripe-billing-portal/index.ts';

/** Every read or provider call after the account is known is counted: a refused test account causes none. */
function deps(account: Record<string, unknown>, key = 'sk_live_fixture') {
  const calls: string[] = [];
  const env: Record<string, string> = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon', PAYMENTS_ENABLED: 'true',
    STRIPE_SECRET_KEY: key, STRIPE_PRO_PRICE_ID: 'price_fixture', SITE_URL: 'https://speaksharp-public.vercel.app' };
  const reached = (name: string) => () => { calls.push(name); return Promise.reject(new Error('stop here')); };
  return { calls, given: {
    getEnv: (key: string) => env[key],
    createSupabase: () => ({
      auth: { getUser: () => Promise.resolve({ data: { user: { id: 'user-1', email: 'person@customer-mail.com', email_confirmed_at: '2026-12-27T00:00:00Z', app_metadata: { provider: 'email', live_customer: true }, ...account } }, error: null }) },
      from: () => { calls.push('profile'); return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' }, error: null }) }) }) }; },
    }),
    // The portal records its opening, which a deletion in progress refuses; checkout stops at its first question.
    createAdmin: () => ({ rpc: (name: string) => { calls.push('admin');
      return Promise.resolve(name === 'begin_account_portal_v1' ? { data: 'opening-1', error: null } : { data: null, error: { message: 'stop here' } }); } }),
    stripeClientMode: key.includes('_test_') ? 'test' : 'live',
    stripeClient: { prices: { retrieve: reached('stripe') }, checkout: { sessions: { create: reached('stripe') } },
      billingPortal: { sessions: { create: reached('stripe') } } },
  } as never };
}
const post = (name: string) => new Request(`http://localhost/${name}`, { method: 'POST',
  headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' }, body: name === 'stripe-checkout' ? '{"plan":"pro"}' : undefined });

for (const [name, handler] of [['stripe-checkout', checkout], ['stripe-billing-portal', portal]] as const) {
  Deno.test(`${name}: a test or unverified account is refused before any billing read or LIVE Stripe call`, async () => {
    for (const account of [{ app_metadata: { test_account: true } }, { app_metadata: { internal_tester: true } }, { app_metadata: { ct_run: { runId: '1' } } },
      { email: 'rwt-journey-1@example.com' }, { app_metadata: undefined }, { app_metadata: { provider: 'email' } }, { email_confirmed_at: null }]) {
      const { calls, given } = deps(account);
      const response = await handler(post(name), given);
      assertEquals([response.status, calls], [403, []]);
      await response.body?.cancel();
    }
  });
  Deno.test(`${name}: a customer cannot reach TEST or unrecognized Stripe on a deployed app`, async () => {
    for (const key of ['sk_test_fixture', 'rk_test_fixture', 'unknown']) {
      const { calls, given } = deps({}, key);
      const response = await handler(post(name), given);
      assertEquals([key, response.status, calls], [key, 403, []]);
      await response.body?.cancel();
    }
  });
  Deno.test(`${name}: CONTROL: a customer still reaches Stripe`, async () => {
    const { calls, given } = deps({});
    const response = await handler(post(name), given);
    assertEquals([calls[0], calls.includes('stripe')], ['profile', true]);
    await response.body?.cancel();
  });
}
