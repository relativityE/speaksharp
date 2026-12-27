/**
 * PO 2026-12-27: real customers use LIVE Stripe, every test account uses TEST Stripe only.
 *
 * Decided on the server, from the account the auth service returned for this request:
 *  - test: it carries a claim only the service role can write (`app_metadata`), or an address reserved for tests;
 *  - unverified: its claims, or a confirmed address, could not be read. Nothing is assumed about it;
 *  - customer: neither.
 * Nothing the account can change about itself (`user_metadata`, a request field) is read. A reusable test account with an ordinary
 * address is known only by its claim, so scripts/verify-test-users.mjs fails for one that lacks it.
 */
const TEST_ACCOUNT_CLAIMS = ['test_account', 'internal_tester', 'canary', 'canary_run', 'ct_run', 'rwt_evidence_run'] as const;
/** Domains nobody can own (RFC 2606/6761), the prefix of every disposable journey account, and the numbered soak accounts. */
const TEST_ADDRESS = /^rwt-journey-|^soak-test\d+@test\.com$|@(?:[^@]+\.)?(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;

export type BillingAccount = 'customer' | 'test' | 'unverified';
type AuthUser = { app_metadata?: unknown; email?: unknown; email_confirmed_at?: unknown } | null | undefined;

export function billingAccount(user: AuthUser): BillingAccount {
  const meta = user?.app_metadata;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'unverified';
  const claimed = TEST_ACCOUNT_CLAIMS.some((claim) => {
    const value = (meta as Record<string, unknown>)[claim];
    return value !== undefined && value !== null && value !== false;
  });
  if (claimed) return 'test';
  if (typeof user?.email !== 'string' || !user.email.includes('@')) return 'unverified';
  if (TEST_ADDRESS.test(user.email.trim())) return 'test';
  return typeof user.email_confirmed_at === 'string' && user.email_confirmed_at ? 'customer' : 'unverified';
}

/** Only a key that is provably TEST may serve anyone but a customer; LIVE and unrecognized keys may not. */
export function refusesLiveBilling(user: AuthUser, stripeKey: string | undefined): boolean {
  return billingAccount(user) !== 'customer' && !/^(sk|rk)_test_/.test(stripeKey ?? '');
}
