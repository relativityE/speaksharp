/**
 * PO 2026-12-27: real customers use LIVE Stripe, every test account uses TEST Stripe only.
 *
 * Decided on the server, from the account the auth service returned for this request:
 *  - test: it carries a claim only the service role can write (`app_metadata`), or an address reserved for tests;
 *  - customer: we enrolled it, with the `live_customer` claim (`app_metadata`), and its address is confirmed;
 *  - unverified: everything else. A missing test marker proves nothing, so an account nobody enrolled is refused.
 * A test claim or address wins over enrollment. Nothing the account can change about itself (`user_metadata`, a request field) is read.
 */
const TEST_ACCOUNT_CLAIMS = ['test_account', 'internal_tester', 'canary', 'canary_run', 'ct_run', 'rwt_evidence_run'] as const;
/** Written by the service role, one account at a time, for a person invited to pay. Only the value `true` counts. */
const CUSTOMER_CLAIM = 'live_customer';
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
  const confirmed = typeof user.email_confirmed_at === 'string' && user.email_confirmed_at !== '';
  return confirmed && (meta as Record<string, unknown>)[CUSTOMER_CLAIM] === true ? 'customer' : 'unverified';
}

/** The mode a Stripe secret or restricted key works in; null when the key does not say. */
export function stripeKeyMode(stripeKey: string | undefined): 'live' | 'test' | null {
  return (/^(?:sk|rk)_(live|test)_/.exec(stripeKey ?? '')?.[1] ?? null) as 'live' | 'test' | null;
}

/** Only a key that is provably TEST may serve anyone but a customer; LIVE and unrecognized keys may not. */
export function refusesLiveBilling(user: AuthUser, stripeKey: string | undefined): boolean {
  return billingAccount(user) !== 'customer' && stripeKeyMode(stripeKey) !== 'test';
}
