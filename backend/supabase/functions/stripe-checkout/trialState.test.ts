import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handler } from './index.ts';

const env: Record<string, string> = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
  PAYMENTS_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_live_fixture', STRIPE_PRO_PRICE_ID: 'price_fixture', SITE_URL: 'https://speaksharp-public.vercel.app' };
const user = { id: 'user-1', email: 'person@customer-mail.com', email_confirmed_at: '2026-12-27T00:00:00Z', app_metadata: { live_customer: true } };

/** An enrolled customer with a checkout already open, so a refusal also proves the old one is not handed back. */
async function start(access: { data: unknown; error: unknown }) {
  const calls: string[] = []; let created = 0;
  const response = await handler(new Request('http://localhost/stripe-checkout', { method: 'POST',
    headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' }, body: '{"plan":"pro"}' }), {
    getEnv: (key: string) => env[key],
    createSupabase: () => ({ auth: { getUser: () => Promise.resolve({ data: { user }, error: null }) },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { stripe_customer_id: null }, error: null }) }) }) }) }),
    createAdmin: () => ({ rpc: (name: string) => { calls.push(name); return Promise.resolve(name === 'account_has_product_access' ? access
      : { data: name === 'inspect_account_checkout' ? [] : 'operation', error: null }); } }),
    stripeClientMode: 'live',
    stripeClient: { prices: { retrieve: () => Promise.resolve({ active: true, unit_amount: 1000, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }) },
      checkout: { sessions: { create: () => { created++; return Promise.resolve({ id: 'cs_1', url: 'https://checkout.stripe.com/cs_1' }); } } } },
  } as never);
  const body = await response.json();
  return { status: response.status, code: body.error?.code ?? null, calls, created };
}

Deno.test('an account inside its free trial cannot start or reopen a payment', async () => {
  assertEquals(await start({ data: true, error: null }), { status: 409, code: 'trial_active', calls: ['account_has_product_access'], created: 0 });
});

Deno.test('a trial that cannot be read refuses payment instead of guessing', async () => {
  for (const access of [{ data: null, error: null }, { data: false, error: { message: 'down' } }, { data: 'false', error: null }, { data: [], error: null }]) {
    assertEquals(await start(access), { status: 502, code: 'STRIPE_API_ERROR', calls: ['account_has_product_access'], created: 0 });
  }
});

Deno.test('CONTROL: once the trial has ended, checkout opens', async () => {
  const result = await start({ data: false, error: null });
  assertEquals([result.status, result.created], [200, 1]);
});
