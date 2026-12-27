import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handler as checkout } from './index.ts';
import { handler as portal } from '../stripe-billing-portal/index.ts';

/** Every read or provider call after the account is known is counted: a refused test account causes none. */
function deps(appMetadata: Record<string, unknown>) {
  const calls: string[] = [];
  const env: Record<string, string> = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon', PAYMENTS_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_live_fixture', STRIPE_PRO_PRICE_ID: 'price_fixture', SITE_URL: 'https://speaksharp-public.vercel.app' };
  const reached = (name: string) => () => { calls.push(name); return Promise.reject(new Error('stop here')); };
  return { calls, given: {
    getEnv: (key: string) => env[key],
    createSupabase: () => ({
      auth: { getUser: () => Promise.resolve({ data: { user: { id: 'user-1', email: 'person@example.com', app_metadata: appMetadata } }, error: null }) },
      from: () => { calls.push('profile'); return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' }, error: null }) }) }) }; },
    }),
    createAdmin: () => { calls.push('admin'); throw new Error('stop here'); },
    stripeClientMode: 'live',
    stripeClient: { prices: { retrieve: reached('stripe') }, checkout: { sessions: { create: reached('stripe') } },
      billingPortal: { sessions: { create: reached('stripe') } } },
  } as never };
}
const post = (name: string) => new Request(`http://localhost/${name}`, { method: 'POST',
  headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' }, body: name === 'stripe-checkout' ? '{"plan":"pro"}' : undefined });

for (const [name, handler] of [['stripe-checkout', checkout], ['stripe-billing-portal', portal]] as const) {
  Deno.test(`${name}: a test account is refused before any billing read or LIVE Stripe call`, async () => {
    for (const claim of [{ test_account: true }, { canary: true }, { ct_run: { runId: '1' } }]) {
      const { calls, given } = deps(claim);
      const response = await handler(post(name), given);
      assertEquals([response.status, calls], [403, []]);
      await response.body?.cancel();
    }
  });
  Deno.test(`${name}: CONTROL: a customer still reaches Stripe`, async () => {
    const { calls, given } = deps({ provider: 'email' });
    const response = await handler(post(name), given);
    assertEquals([calls[0], calls.includes('stripe')], ['profile', true]);
    await response.body?.cancel();
  });
}
