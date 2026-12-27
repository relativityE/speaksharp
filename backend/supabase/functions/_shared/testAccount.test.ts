import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { isTestAccount, refusesTestAccount } from './testAccount.ts';

Deno.test('a test account is known only by claims the service role wrote', () => {
  for (const claim of ['test_account', 'canary']) assertEquals(isTestAccount({ app_metadata: { [claim]: true } }), true);
  for (const claim of ['canary_run', 'ct_run']) assertEquals(isTestAccount({ app_metadata: { [claim]: { runId: '1' } } }), true);
  assertEquals(isTestAccount({ app_metadata: { rwt_evidence_run: '1-1' } }), true);
  for (const user of [null, undefined, {}, { app_metadata: null }, { app_metadata: { provider: 'email', canary: false } },
    { user_metadata: { test_account: true }, email: 'canary@example.com' }]) assertEquals(isTestAccount(user as never), false);
});

Deno.test('a test account is served only with a TEST key; a customer is never refused', () => {
  const test = { app_metadata: { test_account: true } };
  for (const key of ['sk_live_x', 'rk_live_x', 'unknown', '', undefined]) assertEquals(refusesTestAccount(test, key), true);
  for (const key of ['sk_test_x', 'rk_test_x']) assertEquals(refusesTestAccount(test, key), false);
  for (const key of ['sk_live_x', 'sk_test_x', undefined]) assertEquals(refusesTestAccount({ app_metadata: { provider: 'email' } }, key), false);
});
