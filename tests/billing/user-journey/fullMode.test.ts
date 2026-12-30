// Offline controls for the runner's full mode. Nothing here reaches a network, reads a key or starts a run:
// fetch is replaced by a trap for the whole file, and every check reads committed source or pure functions.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, test } from 'vitest';
import { parse } from 'yaml';
import { selectRunnerJourneys, receipt, isRefundCancellation, assertFullRefund, assertCheckoutGrantedNothing, assertDeclinedCheckoutGrantedNothing, assertNoAppAccess, assertSubscriptionsAllowed, declinedSubscriptionStatuses, assertOnePaidRetrySubscription,
  checkoutSessionFromUrl, assertCheckoutIdentity, newlyAddedCard, assertNoSecondCharge,
  BILLING_JOURNEYS, FULL_MODE_JOURNEYS, RUNNER_JOURNEYS, LOCAL_STACK_JOURNEYS, REQUIRED_STEPS, POLICY_PENDING_STEPS, PENDING_POLICY } from './contract';
import { finaliseLocalStackReceipt, journeyReceiptDefects } from './localStackReceipt.mjs';
import { stackIdentitySha256 } from './localStackResources.mjs';
import { MODES, PHASES, PREREQUISITES, STRIPE_WRITE_ALLOWLIST, planRun, finaliseModeReceipt, readRepoFile } from './runnerPlan.mjs';
import { PAID_LOOP_STEPS, PAID_LOOP_PAID_STEPS } from './paidLoopSteps.mjs';

const SPEC = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
const WORKFLOW = 'product_release/evidence/retained/workflow-contracts/billing-local-stack-journey.yml';
let fetchCalls = 0;
const realFetch = globalThis.fetch;
beforeAll(() => { globalThis.fetch = (async () => { fetchCalls += 1; throw new Error('network is not allowed here'); }) as typeof fetch; });
afterAll(() => { globalThis.fetch = realFetch; assert.equal(fetchCalls, 0, 'an offline test reached for the network'); });

/** The body of one run() branch or helper, from its opening line to the next sibling. */
const between = (from: string, to: string) => {
  const start = SPEC.indexOf(from);
  assert.ok(start > -1, from);
  const end = SPEC.indexOf(to, start + from.length);
  assert.ok(end > start, to);
  return SPEC.slice(start, end);
};

test('mode selection: no mode keeps the three branches, smoke is conversion only, full is all six, typos refused', () => {
  assert.deepEqual(selectRunnerJourneys(undefined).journeys, BILLING_JOURNEYS);
  assert.deepEqual(selectRunnerJourneys('').journeys, BILLING_JOURNEYS);
  assert.deepEqual(selectRunnerJourneys('smoke').journeys, ['conversion']);
  assert.deepEqual(selectRunnerJourneys('full').journeys, [...BILLING_JOURNEYS, ...FULL_MODE_JOURNEYS]);
  for (const typo of ['Full', 'all', ' full', 'full ', 'smoke,full', 'FULL']) {
    assert.throws(() => selectRunnerJourneys(typo), /runner_mode_unknown/, typo);
  }
  assert.match(SPEC, /const \{ journeys: RUN_JOURNEYS \} = selectRunnerJourneys\(env\.BILLING_RUNNER_MODE\);/);
  // Sam's source contract needs the lifecycle loop exactly as it was; full mode adds a second, filtered loop.
  assert.match(SPEC, /\nfor \(const journey of BILLING_JOURNEYS\) if \(RUN_JOURNEYS\.includes\(journey\)\) journeyTest\(journey\);\n/);
  assert.match(SPEC, /\nfor \(const journey of FULL_MODE_JOURNEYS\) if \(RUN_JOURNEYS\.includes\(journey\)\) journeyTest\(journey\);\n/);
  assert.equal(SPEC.match(/journeyTest\(journey\);/g)?.length, 2);
});

test('every runner journey has its own branch, and no journey holds a step', () => {
  assert.deepEqual(Object.keys(POLICY_PENDING_STEPS), []);
  for (const journey of RUNNER_JOURNEYS) {
    if (journey !== 'conversion') assert.match(SPEC, new RegExp(`this\\.journey === '${journey}'|// ${journey} `), journey);
    for (const step of REQUIRED_STEPS[journey]) {
      const held = (POLICY_PENDING_STEPS[journey] ?? []).includes(step);
      // A held step is never recorded anywhere; every other step is recorded by some branch.
      if (held) assert.doesNotMatch(SPEC, new RegExp(`(?:steps\\.add|this\\.settle)\\('${step}'[,)]`), `${journey}:${step}`);
      else assert.match(SPEC, new RegExp(`(?:steps\\.add|this\\.settle)\\('${step}'[,)]`), `${journey}:${step}`);
    }
  }
});

test('after the end: data kept, the same signed-in member is refused service and cannot read the kept recording', () => {
  const periodEnd = between('  async periodEnd(ending: Obj): Promise<void> {', '\n  }\n');
  // No new sign-in, page or paid-path read: the member who paid is checked as they are.
  for (const forbidden of [/entitlement\(/, /\.account\(/, /goto\(/, /signIn/, /profile\(\)/]) {
    assert.doesNotMatch(periodEnd, forbidden, String(forbidden));
  }
  // Data kept is read from the database first.
  assert.match(periodEnd, /getUserById\(this\.uid\)/);
  const kept = periodEnd.indexOf("steps.add('account_retained')");
  const expired = periodEnd.indexOf("steps.add('access_expired')");
  const walled = periodEnd.indexOf("steps.add('history_retained')");
  assert.ok(kept > 0 && kept < expired && expired < walled, 'kept, then refused, then walled');
  assert.match(periodEnd, /u\.can_start === false && u\.is_pro === false/);
  // An empty read only counts once the member is proven still signed in as this account.
  assert.ok(periodEnd.indexOf('member.auth.getUser()') < periodEnd.indexOf("member.from('sessions')"));
  assert.match(periodEnd, /own\.data\.length === 0, 'saved_history_readable_after_end'/);
  // periodEnd is the last thing paidUntilPeriodEnd does, and only it calls periodEnd.
  const until = between('  async paidUntilPeriodEnd(ending: Obj): Promise<void> {', '\n  }\n');
  assert.match(until, /await this\.periodEnd\(ending\);$/);
  assert.equal(SPEC.match(/this\.periodEnd\(/g)?.length, 1);
  // Both ending branches stop at paidUntilPeriodEnd; refund only reads its invoices afterwards.
  const portal = between("} else if (this.journey === 'portal_expiry') {", '    } else {\n      // refund_period_end');
  assert.match(portal, /await this\.paidUntilPeriodEnd\(ending\);\n$/);
  const refund = between('// refund_period_end (Akin', '  /** A renewal on a card that declines');
  const afterRefund = refund.slice(refund.indexOf('await this.paidUntilPeriodEnd(ending);'));
  assert.ok(refund.includes('await this.paidUntilPeriodEnd(ending);'));
  assert.doesNotMatch(afterRefund, /entitlement\(|\.account\(|goto\(|usage\(|profile\(/);
  assert.doesNotMatch(SPEC, /Free · Free/);
  // A pending run fails visibly with its own code; it can never be read as a pass.
  assert.match(SPEC, /result\.result !== PENDING_POLICY, 'access_after_end_policy_pending'/);
});

test('portal recovery repairs billing in Manage billing only, never with an API payment', () => {
  const branch = between("} else if (this.journey === 'portal_recovery') {", "} else if (this.journey === 'portal_expiry') {");
  assert.match(branch, /await this\.failRenewal\(\);/);
  assert.match(branch, /const paid = await this\.poll\(\(\) => this\.stripe\(`invoices\/\$\{failedInvoice\}`\)/);
  assert.match(branch, /await this\.recovered\(paid, failedInvoice\);/);
  // Sam's fa7e7180 return: the card is the one the member just added, never the 4242 card from Checkout, and
  // the recovery charge used it.
  const snapshot = branch.indexOf('const listedBefore = await cards();');
  assert.ok(snapshot > -1 && snapshot < branch.indexOf('await add.click();'), 'cards are listed before Add');
  assert.match(branch, /const newCard = newlyAddedCard\(/);
  assert.match(branch, /recoveryCharge\.payment_method === newCard, 'portal_recovery_not_new_card'/);
  assert.doesNotMatch(branch, /pm\.card\?\.last4 === '4242'/);
  assert.match(branch, /name: 'Manage billing', exact: true/);
  assert.match(branch, /billing\.stripe\.com/);
  assert.doesNotMatch(branch, /\/pay`|invoices\/[^`]*\/pay|'POST', \{ *\}\)/);
  const updated = branch.indexOf("steps.add('portal_payment_method_updated')");
  assert.ok(updated > -1 && updated < branch.indexOf('await this.recovered('), 'the card is added before recovery');
  // The shared recovery helper takes the invoice it is given and never pays one itself.
  assert.doesNotMatch(between('  async recovered(invoice: Obj, failedInvoice: string): Promise<void> {', '\n  }\n'), /this\.stripe\(/);
  assert.match(branch, /portal_recovery_pay_unavailable/);
});

test('failed checkout: a walk-away, a declining test card, an expired session, then one paid subscription', () => {
  const branch = between("} else if (this.journey === 'failed_checkout') {\n      // Walk-away (J2)", '    } else {\n      checkoutUrl = await invoke();');
  // Walk-away: the owner leaves the open Checkout for the app, which still shows the wall while that session is open and unpaid.
  assert.match(branch, /const walked = await this\.openCheckout\(await invoke\(\)\);/);
  assert.match(branch, /this\.page\.goto\(`\$\{this\.targets\.app\}\/practice`\)/);
  assert.match(branch, /getByTestId\('trial-payment-wall'\)/);
  assert.match(branch, /assertCheckoutGrantedNothing\(await this\.stripe\(`checkout\/sessions\/\$\{walked\}`\), 'open'\)/);
  assert.match(branch, /requireFact\(declined === walked, 'walk_away_return_created_second_session'\)/);
  assert.match(branch, /payOnHostedPage\('4000000000000002'\)/);
  // Run 44915558806: the decline is read on the Checkout page and Stripe's own frames, never the top page alone and never any other
  // frame; same oracle and bound, and a miss names what the page showed.
  assert.match(branch, /if \(!await this\.textVisibleInCheckoutFrames\(\/declined\/i, 60_000\)\)/);
  assert.doesNotMatch(branch, /this\.page\.getByText\(\/declined\/i\)/);
  assert.match(branch, /BILLING_JOURNEY:decline_not_shown_alerts_\$\{n\(f\.alerts\)\}_invalid_\$\{n\(f\.invalid\)\}_challenge_\$\{b\(f\.challenge\)\}/);
  const scan = between('  async textVisibleInCheckoutFrames(', '\n  }\n');
  assert.match(scan, /for \(const frame of this\.page\.frames\(\)\) \{\n\s+if \(!trustedCheckoutFrame\(this\.page\.url\(\), frame\.url\(\)\)\) continue;/);
  assert.match(scan, /frame\.getByText\(pattern\)\.first\(\)\.isVisible\(\)/);
  assert.match(branch, /checkout\/sessions\/\$\{declined\}\/expire`, 'POST'/);
  assert.match(branch, /sessionOf\(checkoutUrl\) !== declined, 'retry_checkout_refused'/);
  const order = ['walked_away_from_checkout', 'no_access_while_session_open', 'checkout_return_reused_session', 'declined_checkout',
    'no_access_after_decline', 'abandoned_checkout', 'no_access_after_abandon']
    .map(step => branch.indexOf(`steps.add('${step}')`));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order.every(index => index > -1));
  // The walk-away observation is recorded before the reuse check, any card entry and any expiry call, so a failure in
  // those later checks cannot erase it or stand in for it; session reuse is its own step.
  const walkAwayRecorded = branch.indexOf("steps.add('no_access_while_session_open')");
  for (const later of ["'walk_away_return_created_second_session'", 'payOnHostedPage(', '/expire`']) {
    assert.ok(branch.indexOf(later) > walkAwayRecorded, `${later} must follow the walk-away observation`);
  }
  assert.ok(branch.indexOf("'walk_away_return_created_second_session'") < branch.indexOf("steps.add('checkout_return_reused_session')"));
  assert.ok(branch.indexOf("steps.add('checkout_return_reused_session')") < branch.indexOf('payOnHostedPage('));
  // The declined Checkout is checked before the browser goes to it (Sam's fa7e7180 return).
  assert.match(branch, /const declined = await this\.openCheckout\(await invoke\(\)\);/);
  // Exactly one paid subscription after the retry; only the declined session's own unpaid one may sit beside it (Codex P2 on #1935).
  assert.match(SPEC, /assertOnePaidRetrySubscription\(\{ subscriptions: all\.data, hasMore: all\.has_more, paidId: this\.subscription, declinedId: this\.declinedSubscription \}\)/);
});

test('refund: the whole charge, never an amount; the cancellation must be the webhook\'s own follow-up', () => {
  const branch = between('// refund_period_end (Akin', '  /**\n   * The period ends');
  const refundCall = branch.match(/this\.stripe\('refunds', 'POST', \{([^}]*)\}\)/);
  assert.ok(refundCall, 'one refund request');
  assert.doesNotMatch(refundCall![1], /amount/);
  assert.match(branch, /assertFullRefund\(refund, charge\)/);
  assert.match(branch, /isRefundCancellation\(e, \{ subscription: this\.subscription, customer: this\.customer, refundEventId \}\)/);
  assert.match(branch, /assertNoSecondCharge\(/);
});

test('contract helpers: a refund cancellation counts only from this refund event\'s webhook request', () => {
  const ok = { type: 'customer.subscription.updated', livemode: false,
    request: { id: 'req_1', idempotency_key: 'refund-cancel-at-period-end-evt_Refund1' },
    data: { object: { id: 'sub_1', customer: 'cus_1', cancel_at_period_end: true, status: 'active' } } };
  const want = { subscription: 'sub_1', customer: 'cus_1', refundEventId: 'evt_Refund1' };
  assert.equal(isRefundCancellation(ok, want), true);
  const object = ok.data.object;
  for (const wrong of [
    { ...ok, livemode: true }, { ...ok, type: 'customer.subscription.deleted' },
    { ...ok, request: { id: 'req_1', idempotency_key: null } }, { ...ok, request: null },
    { ...ok, request: { id: 'req_1', idempotency_key: 'refund-cancel-at-period-end-evt_Other' } },
    { ...ok, data: { object: { ...object, cancel_at_period_end: false } } },
    { ...ok, data: { object: { ...object, status: 'canceled' } } },
    { ...ok, data: { object: { ...object, id: 'sub_other' } } },
    { ...ok, data: { object: { ...object, customer: 'cus_other' } } }, null, 'evt']) {
    assert.equal(isRefundCancellation(wrong, want), false, JSON.stringify(wrong));
  }
  assert.equal(isRefundCancellation(ok, { ...want, refundEventId: '' }), false);
});

test('contract helpers: only a whole, succeeded, test refund of this charge; only an unpaid, subscription-free failed checkout', () => {
  const full = { object: 'refund', status: 'succeeded', amount: 1000, currency: 'usd', charge: 'ch_1' };
  assertFullRefund(full, 'ch_1');
  for (const wrong of [{ ...full, amount: 500 }, { ...full, amount: 999 }, { ...full, status: 'pending' }, { ...full, status: 'failed' },
    { ...full, charge: 'ch_other' }, { ...full, currency: 'eur' }, { ...full, object: 'charge' }, null]) {
    assert.throws(() => assertFullRefund(wrong, 'ch_1'), /refund_not_full_contract/, JSON.stringify(wrong));
  }
  const open = { livemode: false, status: 'open', payment_status: 'unpaid', subscription: null };
  assertCheckoutGrantedNothing(open, 'open');
  assertCheckoutGrantedNothing({ ...open, status: 'expired' }, 'expired');
  for (const [wrong, status] of [[{ ...open, status: 'complete' }, 'open'], [{ ...open, payment_status: 'paid' }, 'open'],
    [{ ...open, subscription: 'sub_1' }, 'open'], [{ ...open, livemode: true }, 'open'], [open, 'expired'], [null, 'open']] as const) {
    assert.throws(() => assertCheckoutGrantedNothing(wrong, status), /failed_checkout_granted_something/, JSON.stringify(wrong));
  }
  // A refusal names exactly what Stripe reported, as closed tokens; ids and free text never appear.
  const named = (wrong: unknown, status: 'open' | 'expired') => {
    try { assertCheckoutGrantedNothing(wrong, status); return null; } catch (e) { return (e as Error).message; }
  };
  assert.equal(named({ ...open, subscription: 'sub_123ABC' }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_open_payment_unpaid_subscription_attached_mode_test');
  assert.equal(named({ ...open, status: 'complete', payment_status: 'paid' }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_complete_payment_paid_subscription_none_mode_test');
  assert.equal(named({ ...open, livemode: true }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_open_payment_unpaid_subscription_none_mode_live');
  assert.equal(named({ ...open, status: 'Weird Value https://x' }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_other_payment_unpaid_subscription_none_mode_test');
  assert.equal(named(null, 'open'), 'BILLING_JOURNEY:failed_checkout_granted_something_status_none_payment_none_subscription_none_mode_unread');
  // Only Stripe's documented values are named (status: open/complete/expired; payment: paid/unpaid/no_payment_required); any other
  // string, even a lowercase token-shaped one, is `other`, so no unexpected upstream text enters the receipt.
  assert.equal(named({ ...open, status: 'processing', payment_status: 'requires_action' }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_other_payment_other_subscription_none_mode_test');
  assert.equal(named({ ...open, payment_status: 'no_payment_required' }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_open_payment_no_payment_required_subscription_none_mode_test');
  assert.equal(named({ ...open, status: 'expired' }, 'open'),
    'BILLING_JOURNEY:failed_checkout_granted_something_status_expired_payment_unpaid_subscription_none_mode_test');
  for (const [wrong, status] of [[{ ...open, subscription: 'sub_1' }, 'open'], [{ ...open, status: 'complete' }, 'open']] as const) {
    assert.match(named(wrong, status) ?? '', /^BILLING_JOURNEY:[a-z0-9_]{1,160}$/); // within safeFailureReason's alphabet
  }
});

// A pending receipt exactly as the spec writes it on the local stack.
const RELEASE = 'a'.repeat(40);
const STACK_RUN = 'billing-local-stack-123456-1';
const pendingFor = (journey: keyof typeof REQUIRED_STEPS) => {
  const held: readonly string[] = POLICY_PENDING_STEPS[journey] ?? [];
  const built = receipt(journey, new Set(REQUIRED_STEPS[journey].filter(step => !held.includes(step))));
  return { ...built, failureStage: null, reason: null, cleanup: 'PENDING_STACK_DESTRUCTION',
    result: built.result === 'PASSED' ? 'PENDING_STACK_DESTRUCTION' : built.result,
    accountRemoval: 'AUTH_DELETE_NOT_RUN_REQUIRES_STACK_DESTRUCTION', billingRowResidue: 'NOT_READ_REQUIRES_STACK_DESTRUCTION_PROOF', testedRelease: RELEASE, stackRun: STACK_RUN };
};
const checks = { stackStopped: 'success', stackDestroyed: 'success', stripeClean: 'success' };
const identityFor = (stackRun: string) => ({ schema: 'billing-local-stack-identity/v1', project: stackRun,
  database: { container: 'c_db', volume: `supabase_db_${stackRun}`, systemIdentifier: '7300000000000000001' },
  containers: ['c_auth', 'c_db'], volumes: [`supabase_config_${stackRun}`, `supabase_db_${stackRun}`], networks: ['n_net'] });
const destroyedFor = (stackRun: string) => ({ schema: 'billing-local-stack-destroyed/v2', project: stackRun,
  databaseSystemIdentifier: '7300000000000000001', identitySha256: stackIdentitySha256(identityFor(stackRun), stackRun),
  containers: 2, volumes: 2, networks: 1, destroyed: true });
const destruction = destroyedFor(STACK_RUN);
const expectedFor = (journey: string) => ({ journey, release: RELEASE, stackRun: STACK_RUN, receiptSha256: 'b'.repeat(64), destruction,
  identity: identityFor(STACK_RUN) });
const combine = (journey: keyof typeof REQUIRED_STEPS, override: Record<string, unknown> = {}) =>
  finaliseLocalStackReceipt([{ ...pendingFor(journey), ...override }], checks, expectedFor(journey));

test('Checkout is validated before navigation: every page.goto of a Checkout URL goes through openCheckout', () => {
  const open = between('  async openCheckout(raw: string | null): Promise<string> {', '\n  }\n');
  const order = ['checkoutSessionFromUrl(raw)', 'assertCheckoutIdentity(await this.stripe(`checkout/sessions/${session}`)', 'await this.page.goto(raw as string);']
    .map(part => open.indexOf(part));
  assert.ok(order.every(index => index > -1) && order[0] < order[1] && order[1] < order[2], 'URL, then provider identity, then navigation');
  // Nowhere else does the browser go to a Checkout URL, and the three Checkout entries all use the helper.
  const gotos = [...SPEC.matchAll(/this\.page\.goto\(([^)]*)\)/g)].map(match => match[1]);
  // One other address is not the app's own: the emailed deletion link, checked to be this stack's Auth returning to this app.
  assert.deepEqual(gotos.filter(arg => !arg.includes('this.targets.app')), ['raw as string', 'ownDeletionLink']);
  const inbox = between('  async deletionLinkFromInbox(): Promise<string> {', '\n  }\n');
  assert.match(inbox, /const link = deletionLink\([^\n]*this\.targets\.api, this\.targets\.app\);\n {4}requireFact\(link, 'deletion_link_missing'\);\n {4}return link;$/);
  assert.equal(SPEC.match(/await this\.openCheckout\(/g)?.length, 4);
  // The fourth entry is J2's walk-away: the same helper, so the walked-away session is validated before the browser goes there.
  assert.match(SPEC, /const walked = await this\.openCheckout\(await invoke\(\)\);/);
  assert.match(SPEC, /requireFact\(await this\.openCheckout\(answers\[0\]\) === only, 'repeated_click_two_sessions'\);/);
  assert.match(SPEC, /this\.session = await this\.openCheckout\(checkoutUrl\);/);
});

test('contract helpers: a Checkout URL and session are refused before navigation unless they are this member\'s', () => {
  const good = 'https://checkout.stripe.com/c/pay/cs_test_a1B2c3#fragment';
  assert.equal(checkoutSessionFromUrl(good), 'cs_test_a1B2c3');
  for (const [name, raw, code] of [
    ['missing', null, 'checkout_unavailable'],
    ['not a URL', 'checkout', 'checkout_origin'],
    ['http', 'http://checkout.stripe.com/c/pay/cs_test_a1', 'checkout_origin'],
    ['look-alike host', 'https://checkout.stripe.com.evil.example/c/pay/cs_test_a1', 'checkout_origin'],
    ['credentials', 'https://user:pw@checkout.stripe.com/c/pay/cs_test_a1', 'checkout_origin'],
    ['port', 'https://checkout.stripe.com:8443/c/pay/cs_test_a1', 'checkout_origin'],
    ['app origin', 'https://app.example/c/pay/cs_test_a1', 'checkout_origin'],
    ['live session', 'https://checkout.stripe.com/c/pay/cs_live_a1', 'test_checkout_required'],
    ['no session', 'https://checkout.stripe.com/c/pay/', 'test_checkout_required'],
    ['two sessions', 'https://checkout.stripe.com/c/pay/cs_test_a1/cs_test_b2', 'test_checkout_required'],
    ['live beside test', 'https://checkout.stripe.com/c/pay/cs_live_a1/cs_test_b2', 'test_checkout_required'],
  ] as [string, string | null, string][]) {
    assert.throws(() => checkoutSessionFromUrl(raw), new RegExp(`BILLING_JOURNEY:${code}$`), name);
  }
  const app = 'http://127.0.0.1:4173';
  const expected = { session: 'cs_test_a1', customer: 'cus_1', uid: 'u1', app };
  const session = { id: 'cs_test_a1', livemode: false, mode: 'subscription', status: 'open', payment_status: 'unpaid',
    customer: 'cus_1', client_reference_id: 'u1', metadata: { userId: 'u1' },
    success_url: `${app}/account?checkout=success`, cancel_url: `${app}/pricing?checkout=cancelled` };
  assertCheckoutIdentity(session, expected);
  for (const [name, change, code] of [
    ['mismatched session', { id: 'cs_test_other' }, 'checkout_identity'],
    ['live', { livemode: true }, 'checkout_identity'],
    ['payment mode', { mode: 'payment' }, 'checkout_identity'],
    ['other customer', { customer: 'cus_2' }, 'checkout_identity'],
    ['other member', { client_reference_id: 'u2' }, 'checkout_identity'],
    ['metadata for another member', { metadata: { userId: 'u2' } }, 'checkout_identity'],
    ['already complete', { status: 'complete', payment_status: 'paid' }, 'checkout_not_open'],
    ['success elsewhere', { success_url: 'https://evil.example/account' }, 'checkout_return_origin'],
    ['cancel elsewhere', { cancel_url: 'https://evil.example/pricing' }, 'checkout_return_origin'],
    ['no return URL', { success_url: null }, 'checkout_return_origin'],
  ] as [string, Record<string, unknown>, string][]) {
    assert.throws(() => assertCheckoutIdentity({ ...session, ...change }, expected), new RegExp(`BILLING_JOURNEY:${code}$`), name);
  }
  assert.throws(() => assertCheckoutIdentity(null, expected), /checkout_identity/);
});

test('contract helpers: the portal card is the newly added one; no second charge needs a complete, bound read', () => {
  const before = ['pm_checkout4242', 'pm_bad'];
  const page = (data: unknown[], hasMore = false) => ({ data, has_more: hasMore });
  const original = { id: 'pm_checkout4242', card: { last4: '4242' } };
  const bad = { id: 'pm_bad', card: { last4: '0341' } };
  assert.equal(newlyAddedCard(page([original, bad, { id: 'pm_new', card: { last4: '4242' } }]), before, 'pm_bad'), 'pm_new');
  for (const [name, listed] of [
    ['no-op Add: only the original 4242 card', page([original, bad])],
    ['new card is not 4242', page([original, bad, { id: 'pm_new', card: { last4: '1881' } }])],
    ['two new cards', page([original, bad, { id: 'pm_new', card: { last4: '4242' } }, { id: 'pm_other', card: { last4: '4242' } }])],
    ['incomplete page', page([original, bad, { id: 'pm_new', card: { last4: '4242' } }], true)],
    ['unreadable', null],
  ] as [string, unknown][]) {
    assert.throws(() => newlyAddedCard(listed, before, 'pm_bad'), /portal_card_not_added|payment_method_page_incomplete/, name);
  }

  const expected = { customer: 'cus_1', subscription: 'sub_1', firstInvoice: 'in_first' };
  const invoice = (id: string, amount: number, change: Record<string, unknown> = {}) =>
    ({ id, livemode: false, customer: 'cus_1', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1' } },
      amount_paid: amount, ...change });
  assertNoSecondCharge(page([invoice('in_first', 1000), invoice('in_zero', 0)]), expected);
  for (const [name, listed, code] of [
    ['empty list', page([]), 'original_invoice_missing'],
    ['original missing', page([invoice('in_zero', 0)]), 'original_invoice_missing'],
    ['original not the full payment', page([invoice('in_first', 1)]), 'original_invoice_missing'],
    ['incomplete page', page([invoice('in_first', 1000)], true), 'invoice_page_incomplete'],
    ['unreadable', null, 'invoice_page_incomplete'],
    ['foreign customer', page([invoice('in_first', 1000), invoice('in_x', 0, { customer: 'cus_2' })]), 'invoice_identity'],
    ['foreign subscription', page([invoice('in_first', 1000), invoice('in_x', 0, { parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_2' } } })]), 'invoice_identity'],
    ['live invoice', page([invoice('in_first', 1000, { livemode: true })]), 'invoice_identity'],
    ['second charge', page([invoice('in_first', 1000), invoice('in_renewal', 1000)]), 'second_charge_after_refund'],
  ] as [string, unknown, string][]) {
    assert.throws(() => assertNoSecondCharge(listed, expected), new RegExp(`BILLING_JOURNEY:${code}$`), name);
  }
});

test('refund branch: a paid recording first, so the period end always checks saved data', () => {
  const branch = between("      // refund_period_end (Akin, 2026-11-12)", "\n  /** A renewal on a card that declines");
  const recorded = branch.indexOf('await this.record();');
  assert.ok(recorded > -1 && recorded < branch.indexOf("this.stripe('refunds', 'POST'"), 'recording before the refund');
  assert.match(branch, /assertNoSecondCharge\(await this\.stripe\(`invoices\?/);
  const end = between('  async periodEnd(ending: Obj): Promise<void> {', '\n  }\n');
  assert.match(end, /requireFact\(this\.savedSession, 'saved_data_not_seeded'\);/);
  assert.doesNotMatch(end, /if \(this\.savedSession\)/);
});

test('combined receipt: a held run is never PASSED, and its only defect is policy_pending', () => {
  for (const journey of RUNNER_JOURNEYS) {
    const combined = combine(journey);
    if (POLICY_PENDING_STEPS[journey]) {
      assert.equal(combined.result, 'NOT_PROVEN', journey);
      assert.deepEqual(combined.defects, ['policy_pending'], journey);
    } else {
      assert.equal(combined.result, 'PASSED', `${journey} ${JSON.stringify(combined.defects)}`);
    }
  }
});

test('combined receipt negative controls: no journey may claim a PENDING_POLICY step', () => {
  const portal = pendingFor('portal_expiry');
  // The end-of-access steps are asserted now: claiming either as held is refused, and so is the held receipt.
  for (const step of ['access_expired', 'history_retained', 'portal_cancelled']) {
    const dodged = portal.steps.map(row => row.step === step ? { ...row, result: PENDING_POLICY } : row);
    assert.ok(combine('portal_expiry', { steps: dodged }).defects.includes('steps_not_all_passed'), step);
    const held = combine('portal_expiry', { result: PENDING_POLICY, steps: dodged });
    assert.ok(held.defects.includes('policy_pending') && held.result === 'NOT_PROVEN', step);
  }
  // Nor can conversion.
  const conversion = pendingFor('conversion');
  const claimed = combine('conversion', { result: PENDING_POLICY,
    steps: conversion.steps.map(row => row.step === 'next_recording' ? { ...row, result: PENDING_POLICY } : row) });
  assert.ok(claimed.defects.includes('steps_not_all_passed') && claimed.result === 'NOT_PROVEN');
});

const fullPlanReader = (path: string) => {
  // Every prerequisite present and the workflow able to dispatch every phase: the best case a dry run can see.
  if (path === '.github/workflows/billing-local-stack-journey.yml') {
    const doc = parse(readFileSync(WORKFLOW, 'utf8'));
    doc.on.workflow_dispatch.inputs.journey.options = PHASES.map(phase => phase.id);
    doc.jobs.journey.steps.push({ run: 'if [ "$JOURNEY" = \'paid_value_loop\' ]; then playwright test -c playwright.paid-value-loop.config.ts; fi' });
    return JSON.stringify(doc); // JSON is YAML
  }
  if (path.endsWith('appRuntimeConfig.ts')) return 'export function isLocalBillingSandbox(input) { return true; }';
  if (path.endsWith('refund.ts')) return 'refund-cancel-at-period-end-';
  if (path.endsWith('stripe-webhook/index.ts')) return 'case "charge.refunded"';
  return '';
};

test('dry run: plans only, makes no call, never authorizes, and says READY only when every phase is READY', () => {
  for (const mode of MODES) {
    const plan = planRun(mode);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.stripeCalls, 0);
    assert.equal(plan.authorizesExecution, false);
    // READY only when every phase is READY and none holds a step.
    const allReady = plan.phases.every(phase => phase.status === 'READY');
    assert.equal(plan.result === 'READY', allReady && plan.phases.every(phase => phase.pendingPolicySteps.length === 0), mode);
    if (!allReady) assert.equal(plan.result, 'BLOCKED_PREREQUISITE', mode);
  }
  // With the loopback gate (#1879) and no policy hold, this tree's full plan can be READY. That is a dry-run plan
  // only: READY follows the committed prerequisites (checked phase by phase below) and never authorizes a run.
  assert.equal(planRun('full').authorizesExecution, false);
  const best = planRun('full', fullPlanReader);
  assert.ok(best.phases.every(phase => phase.status === 'READY'), JSON.stringify(best.phases.map(p => [p.id, p.blockedBy])));
  assert.equal(best.result, 'READY');
  assert.equal(best.authorizesExecution, false);
  assert.ok(best.phases.every(phase => phase.pendingPolicySteps.length === 0));
  assert.ok(!best.openQuestions.some(question => question.startsWith('access after a membership ends')));
  assert.equal(planRun('smoke', fullPlanReader).result, 'READY');
  // The paid loop's own mode has no held step, so with its spec and dispatch present it can be READY, and it
  // carries none of full mode's open questions.
  const paidBest = planRun('paid_loop', fullPlanReader);
  assert.deepEqual([paidBest.result, paidBest.openQuestions], ['READY', []]);
  assert.throws(() => planRun('bogus'), /mode_unknown/);
  // Whatever branch this runs on (alone or stacked with the gate and refund handler), each phase is blocked by
  // exactly the prerequisites that the committed files here do not satisfy, and by nothing else.
  const here = planRun('full');
  assert.deepEqual(here.phases.map(phase => phase.id), [...RUNNER_JOURNEYS].sort((a, b) =>
    PHASES.findIndex(p => p.id === a) - PHASES.findIndex(p => p.id === b)), 'full mode plans the six billing phases only');
  for (const phase of [...here.phases, ...planRun('paid_loop').phases]) {
    const spec = PHASES.find(entry => entry.id === phase.id)!;
    const missing = spec.requires.filter(name => !PREREQUISITES[name].check(readRepoFile));
    assert.deepEqual(phase.blockedBy.map(entry => entry.prerequisite).filter(name => name !== 'workflow_dispatch'), missing, phase.id);
  }
  // The paid loop (#1822) is planned in its own mode like every other local phase: blocked exactly when its spec, its
  // config or the workflow's dispatch of it is missing, with its own config. Its spec reads no runner mode.
  const paidPlan = planRun('paid_loop');
  assert.deepEqual(paidPlan.phases.map(phase => phase.id), ['paid_value_loop']);
  const paid = paidPlan.phases[0];
  assert.equal(paid.kind, 'browser_branch');
  assert.equal(paid.dispatch.config, 'playwright.paid-value-loop.config.ts');
  assert.deepEqual(paid.dispatch.env, {});
  assert.deepEqual(here.phases.map(phase => phase.dispatch.env), here.phases.map(() => ({ BILLING_RUNNER_MODE: 'full' })));
  assert.deepEqual(Object.keys(PREREQUISITES).sort(), ['local_checkout_exception', 'paid_loop_spec', 'payment_gate', 'refund_handler']);
});

test('every Stripe write in the runner is on the allowlist, and every phase\'s writes are too', () => {
  const writes = new Set<string>();
  for (const [, , path, method] of SPEC.matchAll(/this\.(?:stripe|askStripe)\((['`])(.+?)\1, '(POST|DELETE)'/g)) {
    const normal = path.split('?')[0].replace(/\$\{[^}]+\}/g, ':id').split('/')
      .map(part => /^(pm|cus|sub|in|cs|ch|clock)_/.test(part) ? ':id' : part).join('/');
    writes.add(`${method} ${normal}`);
  }
  assert.ok(writes.size >= 8, [...writes].join(', '));
  for (const write of writes) assert.ok(STRIPE_WRITE_ALLOWLIST.includes(write), write);
  for (const phase of PHASES) for (const write of phase.stripeWrites) assert.ok(STRIPE_WRITE_ALLOWLIST.includes(write), `${phase.id} ${write}`);
  // A subscription is asked for directly in one place only, by the one phase that expects Stripe to refuse it.
  assert.equal(SPEC.match(/this\.(?:stripe|askStripe)\((['`])subscriptions\1, 'POST'/g)?.length, 1);
  assert.deepEqual(PHASES.filter(phase => phase.stripeWrites.includes('POST subscriptions')).map(phase => phase.id), ['paid_account_deletion']);
  // Never a raw charge, payout, transfer, immediate cancel or deletion of a subscription.
  assert.doesNotMatch(SPEC, /this\.stripe\([`'](charges|payouts|transfers)\b[^)]*'POST'/);
  assert.doesNotMatch(SPEC, /this\.stripe\(`subscriptions\/[^`]*`, 'DELETE'/);
});

/** What a real run hands the mode finaliser for one local phase: combined receipt, raw receipt, destruction proof, identity. */
const evidenceFor = (journey: keyof typeof REQUIRED_STEPS, stack = 1, rawOverride: Record<string, unknown> = {}) => {
  const stackRun = `billing-local-stack-123456-${stack}`;
  // As the workflow writes it: jq's array of the spec's receipt attachments, holding exactly one.
  const rawReceipt = `${JSON.stringify([{ ...pendingFor(journey), stackRun, ...rawOverride }], null, 2)}\n`;
  const proof = destroyedFor(stackRun);
  const identity = identityFor(stackRun);
  const combined = finaliseLocalStackReceipt(JSON.parse(rawReceipt), checks, { journey, release: RELEASE, stackRun,
    receiptSha256: createHash('sha256').update(rawReceipt).digest('hex'), destruction: proof, identity });
  return { phase: journey, combined, rawReceipt, destruction: proof, identity };
};

test('mode result: each phase is re-validated from its evidence; held phases are PENDING_POLICY, never PASSED', () => {
  const fullIds = PHASES.filter(phase => phase.modes.includes('full')).map(phase => phase.id);
  // Full mode is billing's verdict (outcome 7): the six billing phases, never the paid loop, so coaching cannot
  // hold it up.
  assert.deepEqual([...fullIds].sort(), [...RUNNER_JOURNEYS].sort());
  const all = RUNNER_JOURNEYS.map((journey, i) => evidenceFor(journey, i + 1));
  const full = finaliseModeReceipt('full', all, { release: RELEASE });
  const byPhase = Object.fromEntries(full.phases.map(phase => [phase.phase, phase]));
  for (const journey of RUNNER_JOURNEYS) {
    assert.equal(byPhase[journey].result, POLICY_PENDING_STEPS[journey] ? PENDING_POLICY : 'PASSED', `${journey} ${byPhase[journey].why}`);
  }
  // Access after a membership ends is asserted now, so complete full-mode evidence is PASSED.
  assert.deepEqual(full.problems, []);
  assert.equal(full.result, 'PASSED');
  assert.equal(finaliseModeReceipt('smoke', [evidenceFor('conversion')], { release: RELEASE }).result, 'PASSED');
});

test('the paid loop has its own mode: outcome 8 is proven or not on its own, and never moves billing\'s verdict', () => {
  assert.deepEqual(MODES, ['smoke', 'full', 'paid_loop']);
  assert.deepEqual(PHASES.filter(phase => phase.modes.includes('paid_loop')).map(phase => phase.id), ['paid_value_loop']);
  assert.deepEqual(PHASES.find(phase => phase.id === 'paid_value_loop')!.modes, ['paid_loop']);
  const paidLoop = (entries: unknown) => finaliseModeReceipt('paid_loop', entries, { release: RELEASE });
  const paid = evidenceFor('paid_value_loop', 7);
  // Its receipt goes through the same re-validation, against its own 17 steps, and nothing in it is held.
  const passed = paidLoop([paid]);
  assert.deepEqual([passed.result, passed.problems, passed.phases], ['PASSED', [], [{ phase: 'paid_value_loop', result: 'PASSED', why: [] }]]);
  const short = paidLoop([evidenceFor('paid_value_loop', 7, { steps: pendingFor('paid_value_loop').steps.slice(1) })]);
  assert.equal(short.result, 'NOT_PROVEN');
  assert.ok(short.phases[0].why.includes('steps_not_all_passed'), short.phases[0].why.join(','));
  assert.equal(paidLoop([]).result, 'NOT_PROVEN', 'no evidence');
  assert.equal(paidLoop([{ ...evidenceFor('conversion', 8), phase: 'paid_value_loop' }]).result, 'NOT_PROVEN', 'a billing receipt cannot stand in');
  assert.equal(paidLoop([paid, evidenceFor('conversion', 8)]).result, 'NOT_PROVEN', 'a billing phase in the paid mode');
  // A failed paid loop leaves billing's verdict exactly as it was, and a paid receipt cannot join billing's mode.
  const billing = RUNNER_JOURNEYS.map((journey, i) => evidenceFor(journey, i + 1));
  assert.equal(finaliseModeReceipt('full', billing, { release: RELEASE }).result, 'PASSED');
  const withPaid = finaliseModeReceipt('full', [...billing, paid], { release: RELEASE });
  assert.equal(withPaid.result, 'NOT_PROVEN');
  assert.ok(withPaid.problems.includes('unexpected_phase'));
  // The step list is outcome 8's own file; the shared list only points at it, with the billing journeys' paid steps.
  assert.equal(REQUIRED_STEPS.paid_value_loop, PAID_LOOP_STEPS);
  assert.equal(PAID_LOOP_STEPS.length, 17);
  assert.deepEqual(PAID_LOOP_STEPS.slice(1, 5), [...PAID_LOOP_PAID_STEPS]);
  assert.deepEqual(REQUIRED_STEPS.conversion.filter(step => PAID_LOOP_PAID_STEPS.includes(step as never)), [...PAID_LOOP_PAID_STEPS]);
  assert.equal(new Set(PAID_LOOP_STEPS).size, PAID_LOOP_STEPS.length);
});

test('mode result reads the raw receipt as the workflow writes it: one receipt inside a JSON array, hashed as bytes', () => {
  const smoke = (entry: unknown) => finaliseModeReceipt('smoke', [entry], { release: RELEASE });
  const good = evidenceFor('conversion');
  assert.ok(good.rawReceipt.startsWith('[\n'), 'the fixture is the workflow array');
  assert.equal(smoke(good).result, 'PASSED');
  assert.equal(smoke({ ...good, rawReceipt: Buffer.from(good.rawReceipt) }).result, 'PASSED', 'the file bytes as read');
  // Typed-array identity must survive a different VM/jsdom realm, without accepting lookalikes.
  const foreignBytes = runInNewContext('new Uint8Array(bytes)', { bytes: [...Buffer.from(good.rawReceipt)] });
  assert.equal(smoke({ ...good, rawReceipt: foreignBytes }).result, 'PASSED', 'genuine cross-realm bytes');
  for (const impostor of [{ ...foreignBytes }, { [Symbol.toStringTag]: 'Uint8Array' }, new Uint16Array(2), new DataView(new ArrayBuffer(2))]) {
    assert.equal(smoke({ ...good, rawReceipt: impostor }).result, 'NOT_PROVEN', 'not a genuine Uint8Array');
  }
  // Each shape is hashed into its own combined receipt, so only the shape can fail it.
  const withRaw = (text: string) => ({ ...good, rawReceipt: text,
    combined: { ...good.combined, rawReceiptSha256: createHash('sha256').update(text).digest('hex') } });
  const element = JSON.parse(good.rawReceipt)[0];
  const shapes: [string, string, string][] = [
    ['the bare receipt object, not the workflow array', JSON.stringify(element), 'raw_receipt_not_workflow_array'],
    ['an empty array (no receipt attached)', '[]', 'raw_receipt_count'],
    ['two receipts (a retried test attaches twice)', JSON.stringify([element, element]), 'raw_receipt_count'],
    ['the workflow placeholder when no receipt was written', 'null', 'raw_receipt_not_workflow_array'],
  ];
  for (const [name, text, defect] of shapes) {
    const result = smoke(withRaw(text));
    assert.equal(result.result, 'NOT_PROVEN', name);
    assert.deepEqual(result.phases[0].why, [defect], name);
  }
});

test('workflow artifacts to mode result: the files a run uploads re-validate to PASSED, end to end, offline', () => {
  // Sam's ac08d973 review reproduced a valid combined receipt becoming NOT_PROVEN (receipt_not_an_object) once the
  // mode finaliser read the real artifact. This runs the workflow's own jq extraction and the combined
  // finaliser's CLI on a Playwright report shaped like a real run, then hands the files to the mode finaliser.
  // No Docker, no Stripe, no network: jq and node only, in a temporary directory.
  const workflow = readFileSync(WORKFLOW, 'utf8');
  const extract = workflow.match(/jq '([^']+)' \\\n\s+"\$report" > billing-local-stack-receipt\.json/);
  assert.ok(extract, 'the workflow extracts the receipt with jq into billing-local-stack-receipt.json');
  assert.match(workflow, /--receipt billing-local-stack-receipt\.json --destruction billing-local-stack-destroyed\.json \\\n\s+--identity billing-local-stack-identity\.json/);
  const dir = mkdtempSync(join(tmpdir(), 'billing-mode-artifacts-'));
  const run = (attachments: number, journey: keyof typeof REQUIRED_STEPS = 'conversion') => {
    const receiptBody = Buffer.from(JSON.stringify(pendingFor(journey))).toString('base64');
    const attachment = { name: 'billing-user-journey.json', contentType: 'application/json', body: receiptBody };
    const report = { suites: [{ title: 'journey.billing.spec.ts', specs: [{ title: `billing ${journey}: x`, tests: [{ results: [
      { attachments: [...Array.from({ length: attachments }, () => attachment), { name: 'trace', contentType: 'application/zip', path: 'trace.zip' }] },
    ] }] }] }] };
    const file = (name: string) => join(dir, name);
    writeFileSync(file('playwright-report.json'), JSON.stringify(report));
    const jq = spawnSync('jq', [extract![1], file('playwright-report.json')], { encoding: 'utf8' });
    assert.equal(jq.status, 0, jq.stderr);
    writeFileSync(file('billing-local-stack-receipt.json'), jq.stdout);
    writeFileSync(file('billing-local-stack-identity.json'), JSON.stringify(identityFor(STACK_RUN)));
    writeFileSync(file('billing-local-stack-destroyed.json'), JSON.stringify(destroyedFor(STACK_RUN)));
    const cli = spawnSync(process.execPath, ['tests/billing/user-journey/localStackReceipt.mjs',
      '--receipt', file('billing-local-stack-receipt.json'), '--destruction', file('billing-local-stack-destroyed.json'),
      '--identity', file('billing-local-stack-identity.json'), '--journey', journey, '--release', RELEASE, '--run', STACK_RUN,
      '--stack-stopped', 'success', '--stack-destroyed', 'success', '--stripe-clean', 'success'], { encoding: 'utf8', env: {} });
    const combined = JSON.parse(cli.stdout);
    const bytes = readFileSync(file('billing-local-stack-receipt.json'));
    const entry = { phase: journey, combined, rawReceipt: bytes,
      destruction: JSON.parse(readFileSync(file('billing-local-stack-destroyed.json'), 'utf8')),
      identity: JSON.parse(readFileSync(file('billing-local-stack-identity.json'), 'utf8')) };
    return { cli, combined, bytes, entry };
  };
  try {
    const one = run(1);
    assert.equal(one.cli.status, 0, one.cli.stdout);
    assert.equal(one.combined.result, 'PASSED');
    assert.equal(one.combined.rawReceiptSha256, createHash('sha256').update(one.bytes).digest('hex'), 'the combined receipt binds the array bytes');
    // The defect Sam reproduced: the artifact is an array, so reading it as one receipt object fails.
    assert.deepEqual(journeyReceiptDefects(JSON.parse(one.bytes.toString('utf8')), { journey: 'conversion', release: RELEASE, stackRun: STACK_RUN }), ['receipt_not_an_object']);
    assert.equal(finaliseModeReceipt('smoke', [one.entry], { release: RELEASE }).result, 'PASSED');
    assert.equal(finaliseModeReceipt('smoke', [{ ...one.entry, rawReceipt: one.bytes.toString('utf8') }], { release: RELEASE }).result, 'PASSED');
    const edited = Buffer.concat([one.bytes, Buffer.from(' ')]);
    assert.deepEqual(finaliseModeReceipt('smoke', [{ ...one.entry, rawReceipt: edited }], { release: RELEASE }).phases[0].why, ['raw_receipt_hash']);
    // A receipt attached twice is refused by both finalisers.
    const two = run(2);
    assert.equal(two.combined.result, 'NOT_PROVEN');
    assert.ok(two.combined.defects.includes('receipt_count'), two.combined.defects.join(','));
    const twice = finaliseModeReceipt('smoke', [two.entry], { release: RELEASE });
    assert.equal(twice.result, 'NOT_PROVEN');
    assert.ok(twice.phases[0].why.includes('raw_receipt_count'), twice.phases[0].why.join(','));
    // The paid value loop goes through the same two steps: the combined step accepts it and the mode result
    // re-validates it against its own steps (it is no longer an outside receipt the workflow cannot finalise).
    const paid = run(1, 'paid_value_loop');
    assert.equal(paid.cli.status, 0, paid.cli.stdout);
    assert.equal(paid.combined.journey, 'paid_value_loop');
    const paidMode = finaliseModeReceipt('paid_loop', [paid.entry], { release: RELEASE });
    assert.deepEqual([paidMode.result, paidMode.phases[0].phase, paidMode.phases[0].why], ['PASSED', 'paid_value_loop', []]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mode result negative controls: a bare or summary-only PASSED, or evidence from another run, never passes', () => {
  const smoke = (entries: unknown, release = RELEASE) => finaliseModeReceipt('smoke', entries, { release });
  const good = evidenceFor('conversion');
  // Sam's fa7e7180 return: the bare receipt and the bare combined summary.
  assert.equal(smoke([{ journey: 'conversion', result: 'PASSED' }]).result, 'NOT_PROVEN');
  assert.equal(smoke([{ phase: 'conversion', result: 'PASSED' }]).result, 'NOT_PROVEN');
  assert.equal(smoke([good.combined]).result, 'NOT_PROVEN');
  assert.equal(smoke([{ phase: 'conversion', combined: good.combined }]).result, 'NOT_PROVEN');
  const why = (entry: unknown) => smoke([entry]).phases[0].why;
  const cases: [string, unknown, string][] = [
    ['raw receipt edited after combining', { ...good, rawReceipt: good.rawReceipt.replace('"conversion"', '"conversion" ') }, 'raw_receipt_hash'],
    ['steps missing from the raw receipt', evidenceFor('conversion', 1, { steps: [] }), 'steps_not_all_passed'],
    ['raw receipt for another stack', evidenceFor('conversion', 1, { stackRun: 'billing-local-stack-999-9' }), 'stack_run_mismatch'],
    ['raw receipt for another release', evidenceFor('conversion', 1, { testedRelease: 'c'.repeat(40) }), 'release_mismatch'],
    ['cleanup not pending destruction', evidenceFor('conversion', 1, { cleanup: 'FAILED' }), 'cleanup_not_pending'],
    ['failure recorded', evidenceFor('conversion', 1, { failureStage: 'checkout', reason: 'x' }), 'failure_recorded'],
    ['combined summary with an extra field', { ...good, combined: { ...good.combined, note: 'ok' } }, 'combined_shape'],
    ['combined summary for another journey', { ...good, combined: { ...good.combined, journey: 'renewal_recovery' } }, 'combined_journey'],
    ['combined summary for another release', { ...good, combined: { ...good.combined, release: 'c'.repeat(40) } }, 'combined_release'],
    ['teardown not proven', { ...good, combined: { ...good.combined, stackDestroyed: 'NOT_PROVEN' } }, 'combined_stackDestroyed'],
    ['destruction proof missing', { ...good, destruction: undefined }, 'destruction_proof_missing'],
    ['destruction proof for another stack', { ...good, destruction: { ...destruction, project: 'billing-local-stack-1-1' } }, 'destruction_not_this_run'],
    ['identity list not handed over', { ...good, identity: undefined }, 'stack_identity_invalid'],
    ['identity list edited after the run', { ...good, identity: { ...good.identity, containers: ['c_db'] } }, 'destruction_identity_mismatch'],
    ['combined summary naming another list', { ...good, combined: { ...good.combined, stackIdentitySha256: 'c'.repeat(64) } }, 'combined_identity'],
    ['raw receipt unreadable', { ...good, rawReceipt: 'not json' }, 'raw_receipt_unreadable'],
    // PO + Sam, 18 Nov: the test account is removed only by the verified destruction of this run's stack, never claimed.
    ['raw receipt claiming an Auth delete on the local stack', evidenceFor('conversion', 1, { accountRemoval: 'AUTH_DELETED' }), 'account_removal_claim'],
    ['combined summary without the destruction-removed account', { ...good, combined: { ...good.combined, testAccount: 'NOT_PROVEN' } }, 'combined_test_account'],
    ['combined summary claiming an Auth delete ran', { ...good, combined: { ...good.combined, authDelete: 'RUN' } }, 'combined_test_account'],
    ['raw receipt bytes not UTF-8', { ...good, rawReceipt: Uint8Array.from([0x5b, 0xff, 0x5d]) }, 'raw_receipt_unreadable'],
  ];
  for (const [name, entry, expected] of cases) {
    const result = smoke([entry]);
    assert.equal(result.result, 'NOT_PROVEN', name);
    assert.ok(why(entry).includes(expected), `${name}: ${why(entry)}`);
  }
  assert.equal(smoke([good], 'c'.repeat(40)).result, 'NOT_PROVEN', 'evidence from another release');
  assert.equal(smoke([good], 'not-a-sha').result, 'NOT_PROVEN', 'no release to bind to');

  const local = RUNNER_JOURNEYS.map((journey, i) => evidenceFor(journey, i + 1));
  const full = (entries: unknown) => finaliseModeReceipt('full', entries, { release: RELEASE });
  assert.equal(full(local).result, 'PASSED', 'the untouched evidence is not NOT_PROVEN, so each case below fails on its own');
  const portal = local.find(item => item.phase === 'portal_expiry')!;
  const dodged = JSON.parse(portal.rawReceipt)[0];
  dodged.steps = dodged.steps.map((row: { step: string; result: string }) =>
    row.step === 'access_expired' ? { ...row, result: PENDING_POLICY } : row);
  const fullCases: [string, unknown][] = [
    ['missing phase', local.filter(item => item.phase !== 'failed_checkout')],
    ['duplicate phase', [...local, evidenceFor('failed_checkout', 20)]],
    ['unknown phase', [...local, { ...evidenceFor('conversion', 21), phase: 'invented' }]],
    ['two phases on one stack', local.map(item => item.phase === 'portal_recovery' ? evidenceFor('portal_recovery', 1) : item)],
    ['a phase holds an end-of-access step', local.map(item => item.phase === 'portal_expiry'
      ? evidenceFor('portal_expiry', 3, { result: dodged.result, steps: dodged.steps }) : item)],
    ['a combined receipt carries a policy_pending defect', local.map(item => item.phase === 'portal_expiry'
      ? { ...item, combined: { ...item.combined, defects: ['policy_pending'] } } : item)],
    ['not a list', 'receipts'],
  ];
  for (const [name, entries] of fullCases) {
    const result = full(entries);
    assert.equal(result.result, 'NOT_PROVEN', name);
    if (name !== 'missing phase' && name !== 'not a list') {
      assert.ok(result.problems.length > 0 || result.phases.some(phase => phase.result === 'NOT_PROVEN'), name);
    }
  }
  assert.equal(smoke([{ ...evidenceFor('conversion'), phase: 'renewal_recovery' }]).result, 'NOT_PROVEN');
  assert.throws(() => finaliseModeReceipt('all', local, { release: RELEASE }), /mode_unknown/);
});

test('a dispatched journey whose spec is not in the commit is refused before anything is provisioned', () => {
  const doc = parse(readFileSync(WORKFLOW, 'utf8'));
  const steps: { name?: string; uses?: string; run?: string; env?: Record<string, string> }[] = doc.jobs.journey.steps;
  const name = 'Refuse a journey whose spec is not in this commit (before anything is provisioned)';
  const at = steps.findIndex(step => step.name === name);
  const checkout = steps.findIndex(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(at, checkout + 1, 'right after checkout');
  for (const later of ['Install dependencies', 'Start the disposable local Supabase stack (migrations from this commit)',
    'Forward genuine test-mode Stripe events to the LOCAL webhook', "Build and serve this commit's app on the local origin"]) {
    assert.ok(steps.findIndex(step => step.name === later) > at, later);
  }
  assert.equal(steps[at].env?.JOURNEY, '${{ inputs.journey }}');
  assert.doesNotMatch(steps[at].run!, /\$\{\{/);
  // Run the step's own script against fixture trees: the real billing config and spec, then a paid loop that is
  // missing, half there, or complete.
  const dir = mkdtempSync(join(tmpdir(), 'billing-journey-presence-'));
  try {
    const put = (path: string, text: string) => {
      spawnSync('mkdir', ['-p', join(dir, path, '..')]);
      writeFileSync(join(dir, path), text);
    };
    const check = (journey: string) => spawnSync('bash', ['-c', steps[at].run!], { cwd: dir, encoding: 'utf8',
      env: { PATH: process.env.PATH, JOURNEY: journey } });
    put('playwright.billing-journey.config.ts', readFileSync('playwright.billing-journey.config.ts', 'utf8'));
    put('tests/billing/user-journey/journey.billing.spec.ts', SPEC);
    for (const journey of RUNNER_JOURNEYS) assert.equal(check(journey).status, 0, journey);
    const paid = () => check('paid_value_loop');
    assert.match(paid().stdout, /BLOCKED PREREQUISITE.*playwright\.paid-value-loop\.config\.ts, which is not in this commit/);
    assert.notEqual(paid().status, 0);
    put('playwright.paid-value-loop.config.ts', "export default { testDir: './tests/billing/user-journey', testMatch: 'paid-value-loop.billing.spec.ts' };\n");
    assert.match(paid().stdout, /collects paid-value-loop\.billing\.spec\.ts, which is not in this commit/);
    put('tests/billing/user-journey/paid-value-loop.billing.spec.ts', "test('billing conversion: not this one', () => {});\n");
    assert.match(paid().stdout, /has no test titled for paid_value_loop/);
    put('tests/billing/user-journey/paid-value-loop.billing.spec.ts', "test('billing paid_value_loop: the loop', () => {});\n");
    assert.equal(paid().status, 0, paid().stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a dispatched journey whose source prerequisites are missing is refused before anything is provisioned', () => {
  const doc = parse(readFileSync(WORKFLOW, 'utf8'));
  const steps: { name?: string; uses?: string; run?: string; env?: Record<string, string> }[] = doc.jobs.journey.steps;
  const name = 'Refuse a journey whose source prerequisites are not in this commit (before anything is provisioned)';
  const at = steps.findIndex(step => step.name === name);
  assert.equal(at, steps.findIndex(step => step.name === 'Install dependencies') + 1, 'right after the dependencies it imports');
  for (const later of ['Start the disposable local Supabase stack (migrations from this commit)',
    'Forward genuine test-mode Stripe events to the LOCAL webhook', "Build and serve this commit's app on the local origin"]) {
    assert.ok(steps.findIndex(step => step.name === later) > at, later);
  }
  assert.equal(steps[at].env?.JOURNEY, '${{ inputs.journey }}');
  assert.doesNotMatch(steps[at].run!, /\$\{\{/);
  // The step's own script, run in this checkout, decides exactly as the runner plan does for every dispatchable journey.
  const check = (journey: string) => spawnSync('bash', ['-c', steps[at].run!], { encoding: 'utf8',
    env: { PATH: process.env.PATH, JOURNEY: journey } });
  const options: string[] = doc.on.workflow_dispatch.inputs.journey.options;
  assert.deepEqual([...options].sort(), PHASES.map(phase => phase.id).sort());
  for (const phase of PHASES) {
    const missing = phase.requires.filter(item => !PREREQUISITES[item].check(readRepoFile));
    const result = check(phase.id);
    assert.equal(result.status === 0, missing.length === 0, `${phase.id}: ${result.stdout}${result.stderr}`);
    for (const item of missing) assert.match(result.stdout, new RegExp(`BLOCKED PREREQUISITE.*${item}`), phase.id);
  }
  // The committed loopback guard satisfies the gate, so those journeys are not blocked here (Codex P1 on #1879).
  assert.ok(PREREQUISITES.payment_gate.check(readRepoFile), 'appRuntimeConfig.ts exports isLocalBillingSandbox');
  assert.equal(PREREQUISITES.payment_gate.check(() => 'export const isLocalPaymentsSandbox = true;'), false);
  // The finding that added this step: the portal journeys need the local payment gate.
  for (const journey of ['conversion', 'portal_recovery', 'portal_expiry']) {
    assert.ok(PHASES.find(phase => phase.id === journey)!.requires.includes('payment_gate'), journey);
  }
  assert.match(check('not_a_journey').stdout, /BLOCKED PREREQUISITE.*not_a_journey has no phase/);
  assert.notEqual(check('not_a_journey').status, 0);
});

test('the workflow can dispatch every local-stack journey, the paid loop with its own config', () => {
  const doc = parse(readFileSync(WORKFLOW, 'utf8'));
  assert.deepEqual(doc.on.workflow_dispatch.inputs.journey.options, [...LOCAL_STACK_JOURNEYS]);
  const step = doc.jobs.journey.steps.find((entry: { name?: string }) => entry.name === 'Run the billing journey against the local stack');
  assert.equal(step.env.BILLING_RUNNER_MODE, 'full');
  assert.match(step.run, /-g "billing \$\{JOURNEY\}:"/);
  assert.match(step.run, /\[ "\$JOURNEY" = 'paid_value_loop' \] && config=playwright\.paid-value-loop\.config\.ts/);
  // Only the paid loop gets the longer timeout; the billing journeys keep their 60 minutes.
  assert.equal(doc.jobs.journey['timeout-minutes'], "${{ inputs.journey == 'paid_value_loop' && 90 || 60 }}");
  // Every dispatched journey's receipt is accepted by the same combined-receipt step, so none bypasses it.
  for (const journey of LOCAL_STACK_JOURNEYS) assert.ok(REQUIRED_STEPS[journey].length > 0, journey);
});

test('declined checkout (J2): only an unpaid, incomplete subscription of this session and customer may be attached', () => {
  // The shape Stripe's sandbox events showed for run 44937743744: an `incomplete` subscription whose first invoice is open with nothing
  // paid (cleanup later moved it to `incomplete_expired`). That receipt did not establish the session attachment, so it is modelled here.
  const session = { livemode: false, status: 'open', payment_status: 'unpaid', subscription: 'sub_1' };
  const subscription = { id: 'sub_1', livemode: false, customer: 'cus_1', status: 'incomplete', latest_invoice: 'in_1' };
  const invoice = { id: 'in_1', customer: 'cus_1', livemode: false, status: 'open', amount_paid: 0 };
  const failedCharge = { status: 'failed' };
  const base = { session, subscription, invoice, customer: 'cus_1', charges: [failedCharge] as unknown[], chargesHasMore: false,
    expectedStatus: 'open' as const };
  assertDeclinedCheckoutGrantedNothing(base);
  assertDeclinedCheckoutGrantedNothing({ ...base, session: { ...session, status: 'expired' }, expectedStatus: 'expired',
    subscription: { ...subscription, status: 'incomplete_expired' } });
  assertDeclinedCheckoutGrantedNothing({ ...base, session: { ...session, subscription: { id: 'sub_1' } } });
  assert.equal(assertDeclinedCheckoutGrantedNothing({ ...base, session: { ...session, subscription: null }, subscription: null, invoice: null }), null);
  assert.equal(assertDeclinedCheckoutGrantedNothing({ ...base, session: { livemode: false, status: 'open', payment_status: 'unpaid' },
    subscription: null, invoice: null, charges: [] }), null);
  assert.equal(assertDeclinedCheckoutGrantedNothing(base), 'sub_1');
  assertDeclinedCheckoutGrantedNothing({ ...base, session: { ...session, status: 'expired' }, expectedStatus: 'expired' });
  const refused = (input: typeof base | Record<string, unknown>) => {
    try { assertDeclinedCheckoutGrantedNothing(input as typeof base); return null; } catch (e) { return (e as Error).message.replace('BILLING_JOURNEY:', ''); }
  };
  for (const [wrong, code] of [
    [{ ...base, session: { ...session, payment_status: 'paid' } }, 'declined_checkout_session_not_unpaid'],
    [{ ...base, session: { ...session, status: 'complete' } }, 'declined_checkout_session_not_unpaid'],
    [{ ...base, session: { ...session, livemode: true } }, 'declined_checkout_session_not_unpaid'],
    [{ ...base, expectedStatus: 'expired' }, 'declined_checkout_session_not_unpaid'],
    [{ ...base, subscription: { ...subscription, status: 'incomplete_expired' } }, 'declined_checkout_subscription_not_incomplete'],
    [{ ...base, charges: [failedCharge, { status: 'succeeded' }] }, 'declined_checkout_charged'],
    [{ ...base, charges: [{ status: 'pending' }] }, 'declined_checkout_charged'],
    [{ ...base, chargesHasMore: true }, 'declined_checkout_charges_unread'],
    [{ ...base, charges: null }, 'declined_checkout_charges_unread'],
    // Sam 11-21: an unknown charge row is unread, never "not a success".
    [{ ...base, charges: [failedCharge, { status: 'refunded_weird' }] }, 'declined_checkout_charges_unread'],
    [{ ...base, charges: [failedCharge, {}] }, 'declined_checkout_charges_unread'],
    [{ ...base, charges: [null] }, 'declined_checkout_charges_unread'],
    // Sam 11-21: only an actual null or absent reference is "no attachment"; a malformed one fails.
    [{ ...base, session: { ...session, subscription: {} } }, 'declined_checkout_subscription_malformed'],
    [{ ...base, session: { ...session, subscription: '' } }, 'declined_checkout_subscription_malformed'],
    [{ ...base, session: { ...session, subscription: 42 } }, 'declined_checkout_subscription_malformed'],
    [{ ...base, session: { ...session, subscription: { id: 7 } } }, 'declined_checkout_subscription_malformed'],
    [{ ...base, session: { ...session, subscription: 'not-a-sub' } }, 'declined_checkout_subscription_malformed'],
    [{ ...base, subscription: null }, 'declined_checkout_subscription_unread'],
    [{ ...base, subscription: { ...subscription, id: 'sub_other' } }, 'declined_checkout_subscription_unread'],
    [{ ...base, subscription: { ...subscription, customer: 'cus_other' } }, 'declined_checkout_subscription_foreign'],
    [{ ...base, subscription: { ...subscription, livemode: true } }, 'declined_checkout_subscription_foreign'],
    ...['active', 'trialing', 'past_due', 'unpaid', 'canceled', 'paused'].map((status) =>
      [{ ...base, subscription: { ...subscription, status } }, 'declined_checkout_subscription_not_incomplete'] as const),
    [{ ...base, invoice: null }, 'declined_checkout_invoice_unread'],
    [{ ...base, invoice: { ...invoice, id: 'in_other' } }, 'declined_checkout_invoice_unread'],
    [{ ...base, invoice: { ...invoice, customer: 'cus_other' } }, 'declined_checkout_invoice_unread'],
    [{ ...base, invoice: { ...invoice, livemode: true } }, 'declined_checkout_invoice_unread'],
    [{ ...base, invoice: { ...invoice, status: 'paid' } }, 'declined_checkout_invoice_paid'],
    [{ ...base, invoice: { ...invoice, amount_paid: 1000 } }, 'declined_checkout_invoice_paid'],
    [{ ...base, invoice: { ...invoice, amount_paid: undefined } }, 'declined_checkout_invoice_paid'],
  ] as const) {
    assert.equal(refused(wrong), code, JSON.stringify(wrong));
  }
  // The walk-away (before any card) keeps the strict no-subscription rule; both declined reads (open, then forced expiry) use the
  // declined rule, which also reads the attached subscription, its latest invoice and the customer's charges.
  const branch = between("} else if (this.journey === 'failed_checkout') {\n      // Walk-away (J2)", '    } else {\n      checkoutUrl = await invoke();');
  assert.match(branch, /assertCheckoutGrantedNothing\(await this\.stripe\(`checkout\/sessions\/\$\{walked\}`\), 'open'\)/);
  assert.match(branch, /await this\.declinedGrantedNothing\(declined, 'open'\)/);
  assert.match(branch, /await this\.declinedGrantedNothing\(declined, 'expired'\)/);
  assert.doesNotMatch(branch, /assertCheckoutGrantedNothing\([^)]*declined/);
});

test('no paid access (J2): app access is asserted first and on its own; only the declined session\'s own subscription, once', () => {
  const code = (f: () => unknown) => { try { f(); return null; } catch (e) { return (e as Error).message.replace('BILLING_JOURNEY:', ''); } };
  // App access: exactly can_start false and the observed non-Pro status (Sam 11-21: not merely "not pro").
  assert.equal(code(() => assertNoAppAccess({ canStart: false, profileStatus: 'free' })), null);
  for (const wrong of [{ canStart: true, profileStatus: 'free' }, { canStart: false, profileStatus: 'pro' }, { canStart: null, profileStatus: 'free' },
    { canStart: undefined, profileStatus: 'free' }, { canStart: false, profileStatus: null }, { canStart: false, profileStatus: undefined },
    { canStart: false, profileStatus: 'basic' }, { canStart: false, profileStatus: 'Pro' }, { canStart: 'false', profileStatus: 'free' }]) {
    assert.equal(code(() => assertNoAppAccess(wrong)), 'failed_checkout_granted_access', JSON.stringify(wrong));
  }
  const sub = { id: 'sub_1', status: 'incomplete' };
  const allowedOpen = { id: 'sub_1', statuses: declinedSubscriptionStatuses('open') };
  const allowedExpired = { id: 'sub_1', statuses: declinedSubscriptionStatuses('expired') };
  const subs = (subscriptions: unknown, allowed: typeof allowedOpen | null, hasMore: unknown = false) =>
    code(() => assertSubscriptionsAllowed({ subscriptions, hasMore, allowed }));
  assert.equal(subs([], null), null);
  assert.equal(subs([], allowedOpen), null);
  assert.equal(subs([sub], allowedOpen), null);
  assert.equal(subs([{ ...sub, status: 'incomplete_expired' }], allowedExpired), null);
  for (const [list, allowed, hasMore, why] of [
    [[sub], null, false, 'any subscription with nothing allowed'],
    [[sub, sub], allowedOpen, false, 'Sam 11-21: two copies of the allowed id'],
    [[{ ...sub, id: 'sub_other' }], allowedOpen, false, 'a different subscription'],
    [[sub, { ...sub, id: 'sub_2' }], allowedOpen, false, 'a second subscription'],
    [[{ ...sub, status: 'incomplete_expired' }], allowedOpen, false, 'incomplete_expired while open'],
    ...['active', 'trialing', 'past_due', 'unpaid', 'canceled'].map((status) => [[{ ...sub, status }], allowedExpired, false, status] as const),
    [[sub], allowedOpen, true, 'an incomplete list'],
    [null, allowedOpen, false, 'an unread list'],
    [[null], allowedOpen, false, 'a null row'],
  ] as const) {
    assert.equal(subs(list, allowed as typeof allowedOpen | null, hasMore), 'failed_checkout_subscribed', why);
  }
  // End to end, offline, in the spec's order on the observed decline shape: the declined read verifies the incomplete subscription,
  // app access is asserted next, then the list allows exactly that subscription. Wrongly granted access fails there, as access.
  const declined = (canStart: unknown, profileStatus: unknown) => code(() => {
    const id = assertDeclinedCheckoutGrantedNothing({
      session: { livemode: false, status: 'open', payment_status: 'unpaid', subscription: 'sub_1' },
      subscription: { id: 'sub_1', livemode: false, customer: 'cus_1', status: 'incomplete', latest_invoice: 'in_1' },
      invoice: { id: 'in_1', customer: 'cus_1', livemode: false, status: 'open', amount_paid: 0 },
      customer: 'cus_1', charges: [{ status: 'failed' }], chargesHasMore: false, expectedStatus: 'open' });
    assertNoAppAccess({ canStart, profileStatus });
    assertSubscriptionsAllowed({ subscriptions: [sub], hasMore: false, allowed: id === null ? null : { id, statuses: declinedSubscriptionStatuses('open') } });
  });
  assert.equal(declined(false, 'free'), null);
  assert.equal(declined(true, 'free'), 'failed_checkout_granted_access');
  assert.equal(declined(false, 'pro'), 'failed_checkout_granted_access');
  // Wiring: the walk-away keeps the strict form; each declined read passes on exactly the subscription it verified, the expired read
  // must report the same one, and app access is asserted before the Stripe list is requested.
  const branch = between("} else if (this.journey === 'failed_checkout') {\n      // Walk-away (J2)", '    } else {\n      checkoutUrl = await invoke();');
  assert.match(branch, /this\.steps\.add\('walked_away_from_checkout'\);\n\s+await this\.noPaidAccess\(\);/);
  assert.match(branch, /const declinedSubscription = await this\.declinedGrantedNothing\(declined, 'open'\);/);
  assert.match(branch, /noPaidAccess\(declinedSubscription === null \? null : \{ id: declinedSubscription, statuses: declinedSubscriptionStatuses\('open'\) \}\)/);
  assert.match(branch, /requireFact\(expiredSubscription === declinedSubscription, 'declined_checkout_subscription_changed'\)/);
  assert.match(branch, /noPaidAccess\(expiredSubscription === null \? null : \{ id: expiredSubscription, statuses: declinedSubscriptionStatuses\('expired'\) \}\)/);
  const helper = between('  async noPaidAccess(', '\n  }\n');
  assert.ok(helper.indexOf('assertNoAppAccess(') >= 0 && helper.indexOf('assertNoAppAccess(') < helper.indexOf('subscriptions?'), 'access asserted before the Stripe list');
});

test('after the paid retry (J2, Codex P2 on #1935): exactly one paid subscription, plus at most the declined session\'s own unpaid one', () => {
  const code = (input: Parameters<typeof assertOnePaidRetrySubscription>[0]) => {
    try { assertOnePaidRetrySubscription(input); return null; } catch (e) { return (e as Error).message.replace('BILLING_JOURNEY:', ''); }
  };
  const paid = { id: 'sub_paid', status: 'active' };
  const declined = { id: 'sub_declined', status: 'incomplete_expired' };
  const base = { subscriptions: [paid] as unknown[], hasMore: false, paidId: 'sub_paid', declinedId: null as string | null };
  // Passing: no decline attachment; the declined one beside the paid one, expired or still incomplete.
  assert.equal(code(base), null);
  assert.equal(code({ ...base, subscriptions: [declined, paid], declinedId: 'sub_declined' }), null);
  assert.equal(code({ ...base, subscriptions: [paid, { ...declined, status: 'incomplete' }], declinedId: 'sub_declined' }), null);
  // Refused: an unrelated or duplicate subscription, the declined one when none was verified, the declined one paid, no paid one,
  // two paid ones, an incomplete or unread list.
  for (const [input, why] of [
    [{ ...base, subscriptions: [paid, { id: 'sub_other', status: 'incomplete_expired' }], declinedId: 'sub_declined' }, 'unrelated'],
    [{ ...base, subscriptions: [paid, declined] }, 'declined listed but none verified'],
    [{ ...base, subscriptions: [paid, { ...declined, status: 'active' }], declinedId: 'sub_declined' }, 'declined became active'],
    [{ ...base, subscriptions: [paid, declined, declined], declinedId: 'sub_declined' }, 'declined twice'],
    [{ ...base, subscriptions: [declined], declinedId: 'sub_declined' }, 'no paid'],
    [{ ...base, subscriptions: [paid, paid] }, 'paid twice'],
    [{ ...base, hasMore: true }, 'incomplete list'],
    [{ ...base, subscriptions: null }, 'unread list'],
  ] as const) {
    assert.equal(code(input as Parameters<typeof assertOnePaidRetrySubscription>[0]), 'more_than_one_subscription', why);
  }
  // Wiring: the verified declined id is carried from the expiry read to the final check.
  const spec = readRepoFile('tests/billing/user-journey/journey.billing.spec.ts');
  assert.match(spec, /requireFact\(expiredSubscription === declinedSubscription, 'declined_checkout_subscription_changed'\);\n\s+this\.declinedSubscription = expiredSubscription;/);
  assert.match(spec, /assertOnePaidRetrySubscription\(\{ subscriptions: all\.data, hasMore: all\.has_more, paidId: this\.subscription, declinedId: this\.declinedSubscription \}\)/);
});
