/**
 * PO 2026-12-27: real customers use LIVE Stripe, every test account uses TEST Stripe only.
 *
 * A test account is known by claims only the service role can write (`app_metadata`), never by its email or anything the account
 * itself can change. Each automated run already stamps one of these; `test_account` is the plain marker for the reusable accounts.
 */
const TEST_ACCOUNT_CLAIMS = ['test_account', 'canary', 'canary_run', 'ct_run', 'rwt_evidence_run'] as const;

export function isTestAccount(user: { app_metadata?: unknown } | null | undefined): boolean {
  const meta = user?.app_metadata;
  if (!meta || typeof meta !== 'object') return false;
  return TEST_ACCOUNT_CLAIMS.some((claim) => {
    const value = (meta as Record<string, unknown>)[claim];
    return value !== undefined && value !== null && value !== false;
  });
}

/** Only a key that is provably TEST may serve a test account; LIVE and unrecognized keys may not. */
export function refusesTestAccount(user: { app_metadata?: unknown } | null | undefined, stripeKey: string | undefined): boolean {
  return isTestAccount(user) && !/^(sk|rk)_test_/.test(stripeKey ?? '');
}
