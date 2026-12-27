import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { billingAccount, refusesLiveBilling, stripeKeyMode } from './billingAccount.ts';

const person = { email: 'person@customer-mail.com', email_confirmed_at: '2026-12-27T00:00:00Z', app_metadata: { provider: 'email', live_customer: true } };

Deno.test('a test account is known by claims the service role wrote, or an address reserved for tests', () => {
  for (const claim of [{ test_account: true }, { internal_tester: true }, { canary: true }, { canary_run: { runId: '1' } }, { ct_run: { runId: '1' } },
    { rwt_evidence_run: '1-1' }]) assertEquals(billingAccount({ ...person, app_metadata: { ...claim, live_customer: true } }), 'test');
  for (const email of ['rwt-journey-1@customer-mail.com', 'soak-test45@test.com', 'a@example.com', 'a@mail.example.org', 'A@Example.Test', 'a@x.invalid'])
    assertEquals(billingAccount({ ...person, email }), 'test');
});

Deno.test('an account nobody enrolled is refused, however ordinary it looks', () => {
  for (const app_metadata of [{}, { provider: 'email' }, { live_customer: false }, { live_customer: 'true' }, { live_customer: 1 }, { live_customer: null }]) {
    assertEquals(billingAccount({ ...person, app_metadata }), 'unverified');
    assertEquals(refusesLiveBilling({ ...person, app_metadata }, 'sk_live_x'), true);
  }
  assertEquals(billingAccount({ ...person, app_metadata: {}, user_metadata: { live_customer: true } } as never), 'unverified');
});

Deno.test('a key says which mode it works in, or nothing', () => {
  assertEquals(['sk_live_x', 'rk_live_x', 'sk_test_x', 'rk_test_x', 'pk_live_x', 'x_sk_live_', '', undefined].map(stripeKeyMode),
    ['live', 'live', 'test', 'test', null, null, null, null]);
});

Deno.test('an account whose claims or confirmed address could not be read is unverified, never a customer', () => {
  for (const user of [null, undefined, {}, { ...person, app_metadata: undefined }, { ...person, app_metadata: null }, { ...person, app_metadata: [] },
    { ...person, app_metadata: 'x' }, { ...person, email: undefined }, { ...person, email: '' }, { ...person, email_confirmed_at: null }])
    assertEquals(billingAccount(user as never), 'unverified');
});

Deno.test('CONTROL: an enrolled, confirmed account is a customer, whatever it says about itself', () => {
  assertEquals(billingAccount(person), 'customer');
  assertEquals(billingAccount({ ...person, email: 'person@latest.com', app_metadata: { provider: 'google', canary: false, live_customer: true } }), 'customer');
  // A claim the person can write themselves neither blocks nor permits: only the server's own claims are read.
  assertEquals(billingAccount({ ...person, user_metadata: { test_account: true } } as never), 'customer');
  assertEquals(billingAccount({ ...person, app_metadata: { canary: true }, user_metadata: { billing: 'customer' } } as never), 'test');
});

Deno.test('LIVE and unrecognized keys serve customers only; a TEST key serves anyone', () => {
  for (const user of [{ ...person, app_metadata: { test_account: true } }, { ...person, app_metadata: undefined }]) {
    for (const key of ['sk_live_x', 'rk_live_x', 'unknown', '', undefined]) assertEquals(refusesLiveBilling(user, key), true);
    for (const key of ['sk_test_x', 'rk_test_x']) assertEquals(refusesLiveBilling(user, key), false);
  }
  for (const key of ['sk_live_x', 'sk_test_x', undefined]) assertEquals(refusesLiveBilling(person, key), false);
});
