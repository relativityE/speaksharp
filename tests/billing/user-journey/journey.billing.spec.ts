import { test as base, expect, type Page, type Locator, type Request as PageRequest } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import sandboxTarget from './sandbox-target.json' with { type: 'json' };
import localStackTarget from './sandbox-target.local.json' with { type: 'json' };
import { runnerPreflight } from './runnerPreflight.mjs';
import { assertTrialCheckoutRefused, BILLING_JOURNEYS, FULL_MODE_JOURNEYS, selectRunnerJourneys, receipt, requireFact, assertSandboxConfiguration, PENDING_POLICY,
  STRIPE_API_VERSION, paidPeriodEnd, invoicePaymentIntent, paymentIntentCharge,
  assertTestPrice, assertInvoice, isCorrelatedDelivery, safeFailureReason, testClockCreateFields, localStackStatus,
  assertFullRefund, isRefundCancellation, assertCheckoutGrantedNothing, assertDeclinedCheckoutGrantedNothing, assertNoAppAccess, assertSubscriptionsAllowed, declinedSubscriptionStatuses, assertOnePaidRetrySubscription,
  checkoutSessionFromUrl, assertCheckoutIdentity, newlyAddedCard, assertNoSecondCharge,
  type RunnerJourney, type BillingEvent, hostedFieldUnavailable, hostedEmailDecision, type HostedField,
  HOSTED_ACTION_MS, HOSTED_READ_MS, HOSTED_LINK_OPT_IN_NOT_CLEARED, progressLine, HOSTED_SELECTORS, checkoutNotReturned, hostedFieldNotEditable, hostedSubmitUnavailable, invalidFieldToken, hostedFormNotConfirmable, fixtureCustomerFields, firstVisibleControl, cleanupFailureCode, proveStripeFixtureDeleted, PORTAL_ACTION_MS, portalClickBlocker,
  observeCaptureLive, holdThenStop, APP_TOO_SHORT_STATUS, WATCH_INSTALL_SCRIPT, takeStatusScript, stopGateScript, pageScript, takeOutcome,
  type StopGateResult, privacyBuildState, PRIVACY_PROMPT, optInThroughPrompt, type PrivacyTableRead, trustedCheckoutFrame, historySeedFailure, seedProgressFailure,
  retentionActive, retentionActivationFailure, retentionRowsFailure, retentionViewFailure, RETENTION_ROW_COLUMNS, type RetentionDetailFacts,
  ownerBoundVerdict, startPressInstallScript, START_PRESS_READ_SCRIPT } from './contract';
import { HarnessParityTap, START_CONTROL, type StartControl, type StartPressBudget } from '../../live/helpers/rwtHarnessParity';
import { sessionUid } from '../../smoke/smokePage';
import { fillHostedEmail } from './hostedEmail';
import { ROLLBACK_REHEARSAL_JOURNEYS, assertEventId, deliveredAtOurVersion, listenAnswers, webhookSkips, assertFirstDeliveryOnly, redeliveryAnswered,
  assertLedgerUnchanged, assertOneSubscription, assertPaymentsDisabled, switchFailure } from './rollbackRehearsal';
import { cleanupRunOwnedAccount } from '../../live/helpers/runOwnedCleanup';
import { readWall } from '../../live/helpers/paymentWallRead';
import { progressRowValuesFailure, type ProgressRowCells } from './progressRowValues';
import { DELIVERY_KEYS, deliverySignalsVerdict, savedDeliverySignals, type DeliveryKey, type MarkerRead } from '../../live/helpers/rwtDeliveryMarkers';
import { PDF_SAVED_COLUMNS, pdfTruthVerdict } from '../../live/helpers/rwtPdfTruth';
import { transientPrivateDir } from '../../live/helpers/rwtTransientFile';
import { withStripeTeardown, onceOnly, TEARDOWN_PROOF_TIMEOUT_MS } from './teardownBudget';
import type { PROOF_JOURNEYS, RELEASE_PROOF_JOURNEYS } from './journeySteps.mjs';
import { authPresence, deletionLink, deletionLoopStep, signInOutcome, terminalMessage } from './accountDeletionJourney';
import { assertBillingRefused, assertBillingSettled, assertBillingSettledBeforeCustomerDeletion, assertDeletedCustomerRefused, assertProviderEffectsAreTheApps, assertStripeBillingPage,
  MONEY_EVENTS, assertNoNewMoney, assertNoNewMoneyObjects, assertSameMoneyObjects, moneyEventIds, moneyObjects, billingState, issuedPortalLink, oldPortalClass, oldPortalFacts, oldPortalNote,
  portalCanChangeBilling, portalControlWords, sideChecks, tryStillOpenPage, type KnownPayment, type MoneyObjects } from './paidAccountDeletion';
import { closureJournalSql, localDbUrl } from './accountDeletionLocalStack.mjs';

type ProofJourney = typeof PROOF_JOURNEYS[number] | typeof RELEASE_PROOF_JOURNEYS[number];

// Run 47418828925: the Stripe teardown also runs from a fixture with its own time budget, so a test timeout cannot skip it.
const test = withStripeTeardown(base);
import { SESSION_FACT_COLUMNS, sessionFactsFromRows, type SessionRowFacts } from '../../live/helpers/rwtNavigationRows';
import { assertTakeReadable, assertMemberIsRunAccount, assertHistoryWalled, assertHistoryRestored, assertSingleCharge, firstInvoiceCharge,
  portalPlanVerdict, assertPortalSubscription, portalPlanSplit, portalPlanSplitCheckpoint, visiblePlanSample, planSampleChains, portalPlanObserver, PLAN_PROBE_ARGS, type PortalPlanMiss,
  currentSubscriptionSection, sectionArgs, portalCaptionDiagnostic, portalPriceLayout, portalPriceLayoutCheckpoints, boundedRead, type SectionRead,
  type PlanSample } from './restoreAccess';
import { selectBenchmarkMode, preparePrivateModelIfPrompted, startBenchmarkRecording,
  expectBenchmarkRecordingStarted, expectBenchmarkTranscriptOutput } from '../../live/helpers/benchmark-utils';

// Untrusted provider fields are checked at their assertion boundary before being counted as evidence.
type Obj = {
  id: string; livemode: boolean; status: string; customer: string; subscription: string | { id: string };
  data: unknown; has_more: boolean; deleted: boolean; metadata: Record<string, string>; mode: string;
  client_reference_id: string; success_url: string; payment_status: string; trial_start: number | null;
  trial_end: number | null; latest_invoice: string | { id: string };
  cancel_at_period_end: boolean; canceled_at: number | null; items: { data: { price: Obj; current_period_end: number }[] };
  trial_started_at: string; trial_expires_at: string; commercial_trial_granted_at: string;
  stripe_customer_id: string; stripe_subscription_id: string; subscription_id: string;
  subscription_status: string; can_start: boolean; is_pro: boolean; trial_active: boolean;
  amount_paid: number; card: { last4?: string } | null;
  paid: boolean; payment_method: string | null;
};
const env = process.env;
// The disposable local stack (billing-local-stack-journey.yml) selects its own committed loopback target.
// Anything other than the exact value keeps the reviewed hosted-sandbox target.
const useLocalStack = env.BILLING_SANDBOX_TARGET === 'local-disposable-stack';
const committedTarget = useLocalStack ? localStackTarget : sandboxTarget;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// Nightly audit Dec 23 (J2): the same payment-wall oracle J1.e uses, so both legs judge the wall alike.
const { paymentWallVerdict } = createRequire(import.meta.url)('../../../tools/cloud-test/nightly/oracles/payment-wall.cjs') as
  { paymentWallVerdict: (w: unknown) => { outcome: 'PASS' | 'FAIL' | 'HOLD'; detail: string } };
const id = (value: unknown): string => typeof value === 'string' ? value
  : value && typeof value === 'object' && 'id' in value ? String(value.id) : '';

/** J2 and J9.a each make one recording: one Start press, on whichever control the model's state shows. */
const ONE_TAKE_START_BUDGET: StartPressBudget = { total: 1, perControl: { 'mic-start': 1, 'mic-download': 1 } };

/** No POST to stripe-webhook, no signing key, no local replay, and no entitlement writes after fixture setup. */
/**
 * J9.a: the one older session, seeded three days back. Its phrase is its own, so any view or row that still carries it is caught.
 * Its metrics are fixed here so the verdict can prove they survive the expiry of its text.
 */
const OLDER_SESSION = { daysAgo: 3, phrase: 'earlier practice one about planning the quarterly review with the whole team',
  duration: 60, total_words: 12, wpm: 12 } as const;

class SandboxJourney {
  readonly started = Date.now();
  /** Prints a content-free progress line as it happens, so a timeout still shows the last step reached. */
  checkpoint(name: string, kind: 'step' | 'stage' | 'checkpoint' = 'checkpoint'): void {
    console.log(progressLine(kind, name, Date.now() - this.started));
  }
  readonly steps = (() => { const set = new Set<string>(); const add = set.add.bind(set);
    set.add = (name: string) => { if (!set.has(name)) this.checkpoint(name, 'step'); return add(name); }; return set; })();
  readonly marker = `rwt-journey-billing-${randomUUID()}`;
  readonly email = `${this.marker}@example.com`;
  readonly password = `Test-${randomUUID()}!`;
  readonly targets = assertSandboxConfiguration(env, committedTarget);
  readonly admin: SupabaseClient = createClient(this.targets.api, env.BILLING_SANDBOX_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } });
  readonly member: SupabaseClient = createClient(this.targets.api, env.BILLING_SANDBOX_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } });
  readonly eventIds = new Set<string>();
  uid = ''; customer = ''; subscription = ''; clock = ''; session = ''; savedSession = '';
  /** restore_access (J9.b): the take saved during the trial, and the member's own history as read then (content-free facts). */
  trialTake = ''; trialHistory: SessionRowFacts[] | null = null;
  /** The first invoice hosted Checkout created, verified at `first_invoice`; J9.b binds its one charge to this id. */
  firstInvoice = '';
  /** J2: the declined session's own verified subscription (unpaid), allowed beside the paid retry's; null when none was attached. */
  declinedSubscription: string | null = null;
  /** J9.a: the older session this run seeded during the trial, and the newest take the app then saved for real. */
  older = ''; newest = '';
  /** Watches every browser context this run opens. It adds nothing to a page (rwtHarnessParity.ts observe). */
  readonly parity = new HarnessParityTap();
  /** False once a recording's Start presses could not be read back: the count is then unknown, not zero. */
  private startPressesRead = true;
  /** Who each browser this run signed in says it is; null when it could not be read. Compared only, never reported. */
  private readonly browserUids: (string | null)[] = [];
  /** The Checkout session openCheckout positively bound to this run (assertCheckoutIdentity); null until then. */
  boundCheckout: string | null = null;
  /** Whether the bound Customer's email IS this run's fixture email: compared only, never kept or reported; null when unread. */
  boundCustomerEmailIsFixture: boolean | null = null;
  signupAttempted = false;
  uncertainStripeCreate = false;
  private currentStage = 'preflight';
  get stage(): string { return this.currentStage; }
  set stage(name: string) { this.currentStage = name; this.checkpoint(name, 'stage'); }
  startedAt = Math.floor(Date.now() / 1000) - 5;
  constructor(readonly journey: RunnerJourney | ProofJourney, readonly page: Page) {}

  async stripe(path: string, method = 'GET', fields: Record<string, string> = {}): Promise<Obj> {
    // Paths are private in-memory identifiers. No provider error body is ever emitted.
    let response: Response;
    try {
      response = await fetch(`https://api.stripe.com/v1/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${env.BILLING_SANDBOX_STRIPE_KEY}`, 'Stripe-Version': STRIPE_API_VERSION,
          ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded',
            'Idempotency-Key': `${this.marker}-${randomUUID()}` } : {}) },
        ...(method === 'POST' ? { body: new URLSearchParams(fields) } : {}),
      });
    } catch { throw new Error('BILLING_JOURNEY:stripe_transport_uncertain'); }
    requireFact(response.ok, 'stripe_request_failed');
    return response.json();
  }

  async poll<T>(read: () => Promise<T>, accepts: (value: T) => boolean, code: string): Promise<T> {
    const deadline = Date.now() + 120_000;
    do {
      const value = await read();
      if (accepts(value)) return value;
      await sleep(1500);
    } while (Date.now() < deadline);
    throw new Error(`BILLING_JOURNEY:${code}`);
  }

  async profile(): Promise<Obj> {
    const { data, error } = await this.admin.from('user_profiles').select('*').eq('id', this.uid).single();
    requireFact(!error && data, 'profile_read_failed');
    return data;
  }

  async usage(): Promise<Obj> {
    const { data, error } = await this.member.functions.invoke('check-usage-limit');
    requireFact(!error && data, 'usage_read_failed');
    return data;
  }

  async entitlement(paid: boolean): Promise<void> {
    await this.poll(() => this.profile(), p => p.stripe_customer_id === this.customer
      && p.subscription_status === (paid ? 'pro' : 'free')
      && (paid ? p.stripe_subscription_id === this.subscription : true), 'profile_did_not_converge');
    await this.poll(() => this.usage(), u => u.can_start === paid && u.is_pro === paid
      && u.trial_active === false, 'entitlement_did_not_converge');
  }

  async delivery(type: string, objectId: string, extra: (event: BillingEvent) => boolean = () => true): Promise<void> {
    await this.poll(async () => {
      const query = new URLSearchParams({ type, 'created[gte]': String(this.startedAt), limit: '100' });
      const listed = await this.stripe(`events?${query}`);
      requireFact(Array.isArray(listed.data), 'event_list_missing');
      // Bounded shared sandbox: a full page must not hide an unobserved matching event.
      requireFact(listed.has_more === false, 'event_page_incomplete');
      for (const candidate of listed.data as BillingEvent[]) {
        if (candidate.data?.object?.id !== objectId || candidate.data?.object?.customer !== this.customer || !extra(candidate)) continue;
        const event = await this.stripe(`events/${encodeURIComponent(candidate.id)}`) as unknown as BillingEvent;
        const { data, error } = await this.admin.from('processed_webhook_events')
          .select('event_id,event_type,processed_at').eq('event_id', event.id).maybeSingle();
        requireFact(!error, 'event_ledger_read_failed');
        if (isCorrelatedDelivery(event, { type, objectId, customer: this.customer }, data) && extra(event)
          && (!useLocalStack || deliveredAtOurVersion(this.runLog('functions.log'), event.id))) {
          this.eventIds.add(event.id);
          return true;
        }
      }
      return false;
    }, Boolean, 'genuine_delivery_not_proven');
  }

  /** One of this run's own logs on the disposable stack; null when it cannot be read. Its text is never reported. */
  runLog(name: string): string | null {
    try { return readFileSync(resolve(env.RUNNER_TEMP!, name), 'utf8'); } catch { return null; }
  }

  /** The charge that paid this invoice: invoice, then its one paid invoice payment, then that payment intent. */
  async invoiceCharge(invoice: string): Promise<string> {
    const intent = invoicePaymentIntent(await this.stripe(`invoice_payments?${new URLSearchParams({ invoice, status: 'paid', limit: '10' })}`), invoice);
    return paymentIntentCharge(await this.stripe(`payment_intents/${encodeURIComponent(intent)}`), { intent, customer: this.customer });
  }

  async login(): Promise<void> {
    await this.page.goto(`${this.targets.app}/auth/signin`);
    await this.page.getByTestId('email-input').fill(this.email);
    await this.page.getByTestId('password-input').fill(this.password);
    await this.page.getByTestId('sign-in-submit').click();
    await expect(this.page.getByTestId('nav-account-avatar')).toBeVisible();
    this.browserUids.push(await this.browserUid(this.page));
  }

  private async browserUid(page: Page): Promise<string | null> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const uid = await sessionUid(page).catch(() => null);
      if (uid) return uid;
      await sleep(500);
    }
    return null;
  }

  /**
   * One check that settles its own step. The stage names the step only for an observed failure; anything unread leaves the step
   * NOT_PROVEN under its own `_unobserved` stage, so missing evidence is never reported as a product failure.
   */
  private settle(step: string, verdict: 'PASS' | 'FAIL' | 'HOLD'): void {
    this.stage = verdict === 'HOLD' ? `${step}_unobserved` : step;
    requireFact(verdict !== 'HOLD', `${step}_unobserved`);
    requireFact(verdict === 'PASS', `${step}_failed`);
    this.steps.add(step);
  }

  /** Reads come first, under the step's `_unobserved` stage; the step is named only once every fact is in hand and one contradicts it. */
  private observing(step: string): void { this.stage = `${step}_unobserved`; }
  private observed(step: string, holds: boolean, code: string): void {
    this.stage = step;
    requireFact(holds, code);
  }

  /** Every browser signed in so far, the member's server session and the Stripe TEST customer are all this run's own account. */
  async ownerBound(): Promise<void> {
    this.stage = 'owner_bound_unobserved';
    const member = await this.member.auth.getUser().then(r => (r.error ? null : r.data.user?.id ?? null), () => null);
    const profile = await this.profile().catch(() => null);
    const customer = await this.stripe(`customers/${this.customer}`).catch(() => null);
    this.settle('owner_bound', ownerBoundVerdict({ browsers: this.browserUids, member, profileCustomer: profile?.stripe_customer_id ?? null,
      customerMarker: customer?.metadata?.speaksharp_test ?? null, customerLive: typeof customer?.livemode === 'boolean' ? customer.livemode : null },
    { uid: this.uid, customer: this.customer, marker: this.marker }));
  }

  /** The nightly's shared checks, last: they close every page this run opened. */
  async sharedChecks(): Promise<void> {
    const verdictOf = async (write: (sink: { row: (step: string, verdict: 'PASS' | 'FAIL' | 'HOLD') => void }) => void | Promise<void>) => {
      const seen: ('PASS' | 'FAIL' | 'HOLD')[] = [];
      await write({ row: (_step, verdict) => { seen.push(verdict); } });
      return seen.length === 1 ? seen[0] : 'HOLD';
    };
    const cloud = () => verdictOf(sink => this.parity.noCloudSttRow(sink));
    // A request already seen is that failure, whatever closing the pages does. None seen is only final once every page has closed.
    this.observing('no_cloud_speech_request');
    if (await cloud() === 'FAIL') this.settle('no_cloud_speech_request', 'FAIL');
    this.observing('owned_pages_closed');
    this.settle('owned_pages_closed', await verdictOf(sink => this.parity.ownedPagesClosedRow(sink)));
    this.settle('no_cloud_speech_request', this.parity.ownedPagesClosedAt === null ? 'HOLD' : await cloud());
    this.settle('start_presses_within_budget', this.startPressesRead ? await verdictOf(sink => this.parity.startPressRow(sink, ONE_TAKE_START_BUDGET)) : 'HOLD');
  }

  /** The account's session rows as content-free facts (digests, never transcript text); null when the read is not a clean list. */
  async history(client: SupabaseClient): Promise<SessionRowFacts[] | null> {
    const { data, error } = await client.from('sessions').select(SESSION_FACT_COLUMNS).eq('user_id', this.uid)
      .order('created_at', { ascending: true }).order('id', { ascending: true });
    return error ? null : sessionFactsFromRows(data);
  }

  /** Progress (the canonical /progress list) lists this take's own Open control. */
  async progressLists(takeId: string): Promise<boolean> {
    await this.page.goto(`${this.targets.app}/progress`);
    return this.page.getByTestId(`open-session-detail-${takeId}`).first()
      .waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false);
  }

  /** J9.b before the trial ends: a real take saved by the member, readable by them and listed on Progress. */
  async trialTakeSaved(): Promise<void> {
    await this.login();
    await this.record();
    this.trialTake = this.savedSession;
    this.trialHistory = await this.history(this.member);
    assertTakeReadable(this.trialHistory, this.trialTake, 'pre_expiry_take_not_readable');
    this.steps.add('pre_expiry_take');
    requireFact(await this.progressLists(this.trialTake), 'progress_did_not_list_trial_take');
    this.steps.add('pre_expiry_progress');
  }

  /**
   * J9.b after the trial ends: the member's own read of the take is empty while the row is kept, and the app shows the payment
   * wall on Progress instead of the take (#1863: "No payment, no service or access to their past data").
   */
  async historyWalled(): Promise<void> {
    // A signed-out read is also empty, so the empty read counts only while the member is still this run's own account.
    const runAccount = async () => assertMemberIsRunAccount(await this.member.auth.getUser(), { uid: this.uid, email: this.email });
    await runAccount();
    const member = await this.history(this.member);
    await runAccount();
    assertHistoryWalled(member, await this.history(this.admin), this.trialTake);
    await this.page.goto(`${this.targets.app}/progress`);
    await expect(this.page.getByTestId('trial-payment-wall')).toBeVisible({ timeout: 30_000 })
      .catch(() => { throw new Error('BILLING_JOURNEY:progress_not_walled'); });
    requireFact(await this.page.getByTestId(`open-session-detail-${this.trialTake}`).count() === 0, 'progress_listed_walled_take');
    this.steps.add('history_walled');
  }

  /** J9.b: Manage billing opens the Stripe portal for this member, and the portal names the $10.00 monthly plan. */
  async portalPlan(): Promise<void> {
    await this.page.goto(`${this.targets.app}/account`);
    const manage = this.page.getByRole('button', { name: 'Manage billing', exact: true });
    await expect(manage).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:manage_billing_unavailable'); });
    await manage.click();
    await this.page.waitForURL(url => url.origin === 'https://billing.stripe.com', { timeout: 60_000 })
      .catch(() => { throw new Error('BILLING_JOURNEY:portal_not_opened'); });
    await this.awaitPortalPlan(this.page);
  }

  /**
   * J9.a and J9.b: the open portal shows the $10.00 monthly plan, within the poll bound. Each poll reads the visible $10.00
   * elements twice from the same locator: the sample (its chains feed the unchanged "Current plan" text rule) and the section rule
   * (`currentSubscriptionSection`, Stripe's real "Current subscription" layout, bound to this run's own product name from Stripe's
   * test-mode record). On a timeout the miss stays one fixed word and the section rule adds one more. No picture or page text of
   * the portal is kept or uploaded (Akin, 2026-11-25).
   */
  async awaitPortalPlan(page: Page): Promise<void> {
    const { product, subscription } = await this.planProduct();
    let miss: PortalPlanMiss | null = 'unreadable';
    let sample: unknown = null;
    let section: SectionRead | null = null;
    await this.poll(async () => {
      sample = await this.planSample(page).catch(() => null);
      section = await page.getByText(/\$\s?10\.00/).evaluateAll(currentSubscriptionSection, sectionArgs(product, false,
        useLocalStack && this.journey === 'paid_account_kept' ? this.subscription : undefined)).catch(() => null);
      return (miss = portalPlanVerdict(sample, section));
    }, (m) => m === null, 'portal_plan_not_shown').catch(async () => {
      // Diagnostic only, after the verdict is already a miss: which of no_plan_block's two causes the last read shows (fixed words).
      if (miss === 'no_plan_block') this.checkpoint(portalPlanSplitCheckpoint(portalPlanSplit(planSampleChains(sample))));
      // Local-only observer, from the same sample that judged the miss: no second read, never throws, same failure code below.
      if (miss === 'no_plan_block') this.portalPlanProbe(sample);
      if (miss === 'no_plan_block') this.checkpoint(`portal_plan_section_${(section as SectionRead | null)?.miss ?? 'unreadable'}`);
      if (this.journey === 'paid_account_kept' && miss === 'no_plan_block') {
        const diagnostic = await boundedRead(() => page.locator('body').evaluate(portalCaptionDiagnostic, product, { timeout: 2000 }));
        const captions = ['canonical', 'alternate', 'split', 'control', 'hidden', 'absent'];
        const productStates = ['visible', 'absent'];
        this.checkpoint(`portal_layout_caption_${diagnostic && captions.includes(diagnostic.caption) ? diagnostic.caption : 'unreadable'}`);
        this.checkpoint(`portal_layout_product_${diagnostic && productStates.includes(diagnostic.product) ? diagnostic.product : 'unreadable'}`);
        // Which heading and container hold the $10.00 monthly line now, as fixed words (nightly 50440189383: neither known caption).
        const layout = await boundedRead(() => page.getByText(/\$\s?10\.00/).evaluateAll(portalPriceLayout, sectionArgs(product)));
        for (const name of portalPriceLayoutCheckpoints(layout)) this.checkpoint(name);
        // Reuse the independently fetched Stripe subscription. No additional request on timeout.
        let binding = 'fail';
        try {
          assertPortalSubscription(subscription, { subscription: this.subscription, customer: this.customer, price: env.BILLING_SANDBOX_PRICE_ID });
          binding = 'pass';
        } catch { /* the original UI failure remains authoritative */ }
        this.checkpoint(`portal_layout_stripe_binding_${binding}`);
      }
      throw new Error(`BILLING_JOURNEY:portal_plan_not_shown_${miss ?? 'unreadable'}`);
    });
    // Option 1: the plan the portal shows is still this run's current $10.00 monthly test subscription in Stripe's own record.
    assertPortalSubscription(await this.stripe(`subscriptions/${this.subscription}`),
      { subscription: this.subscription, customer: this.customer, price: env.BILLING_SANDBOX_PRICE_ID });
  }

  /** The name of this run's own test product, from Stripe's test-mode record, for the section rule (never logged). */
  async planProduct(): Promise<{ product: string; subscription: unknown }> {
    const sub = await this.stripe(`subscriptions/${this.subscription}`) as { items?: { data?: Array<{ price?: { product?: unknown } } | null> } };
    const id = sub.items?.data?.[0]?.price?.product;
    requireFact(typeof id === 'string' && id.startsWith('prod_'), 'portal_product_unreadable');
    const product = await this.stripe(`products/${id}`) as { name?: unknown; livemode?: unknown };
    requireFact(product.livemode === false && typeof product.name === 'string' && product.name.trim().length > 0
      && product.name.length <= 80, 'portal_product_unreadable');
    return { product: product.name, subscription: sub };
  }

  /**
   * Visible $10.00 elements only, each with its own and its ancestors' visible text, innermost first: the sample's `chains`, the
   * same text `visiblePlanChains` gives and the only part the verdict reads. The rest of the sample feeds the observer.
   */
  async planSample(page: Page): Promise<PlanSample> {
    return page.getByText(/\$\s?10\.00/).evaluateAll(visiblePlanSample, PLAN_PROBE_ARGS);
  }

  /** J9 observer, diagnostic only (`portalPlanObserver`): fixed words from the sample that judged a no_plan_block miss. */
  portalPlanProbe(sample: unknown): void {
    try {
      for (const name of portalPlanObserver(sample)) this.checkpoint(name);
    } catch {
      this.checkpoint('portal_plan_probe_unreadable');
    }
  }

  /**
   * Cancel in the Stripe portal as the member does: the plan's Cancel button, then, if the portal asks, its confirmation's own
   * Cancel button. Every click is bounded (run 47418828925 waited out the test timeout on the first one, so cleanup never ran);
   * a blocked click is named by portalClickBlocker. Only Stripe's own subscription state counts as scheduled.
   */
  async portalCancel(): Promise<Obj> {
    const scheduled = (s: Obj) => s.cancel_at_period_end === true && s.status === 'active';
    const read = () => this.stripe(`subscriptions/${this.subscription}`);
    const click = async (stage: 'plan' | 'confirm') => {
      const button = this.page.getByRole('button', { name: /Cancel (plan|subscription)/i }).last();
      try { await button.click({ timeout: PORTAL_ACTION_MS }); } catch (error) {
        const blocker = portalClickBlocker(error);
        this.checkpoint(`portal_cancel_${stage}_${blocker}`);
        throw new Error(`BILLING_JOURNEY:portal_cancel_${stage}_click_${blocker}`);
      }
    };
    await click('plan');
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (scheduled(await read())) return this.poll(read, scheduled, 'portal_did_not_schedule_cancellation');
      await sleep(1500);
    }
    // Not scheduled by the first click: the portal is showing its confirmation step.
    this.checkpoint('portal_cancel_confirmation_shown');
    await expect(this.page.getByRole('button', { name: /Cancel (plan|subscription)/i }).last()).toBeVisible()
      .catch(() => { throw new Error('BILLING_JOURNEY:portal_cancel_confirm_unavailable'); });
    await click('confirm');
    return this.poll(read, scheduled, 'portal_did_not_schedule_cancellation');
  }

  async account(label: RegExp): Promise<void> {
    await this.page.goto(`${this.targets.app}/account`);
    await expect(this.page.getByTestId('membership-status')).toContainText(label);
  }

  async setup(): Promise<void> {
    // Before the first page opens, so every request and page of the run is seen.
    this.parity.observe(this.page.context());
    const balance = await this.stripe('balance');
    requireFact(balance.livemode === false, 'stripe_account_not_test');
    assertTestPrice(await this.stripe(`prices/${encodeURIComponent(env.BILLING_SANDBOX_PRICE_ID!)}`));
    await this.page.goto(`${this.targets.app}/auth/signin`);
    await expect(this.page.getByTestId('auth-form')).toBeVisible();
    const runtime = await this.page.evaluate(() => ({ release: window.__APP_RELEASE__,
      api: window.__APP_RUNTIME_CONFIG__?.supabaseUrl, mockAuth: window.__APP_RUNTIME_CONFIG__?.mockAuth,
      authMode: window.__APP_RUNTIME_CONFIG__?.authMode, stripeKeyClass: window.__APP_RUNTIME_CONFIG__?.stripeKeyClass }));
    // The app reports mockAuth for any non-*.supabase.co URL, so on the loopback stack the check is the
    // explicit real auth mode instead; the real sign-in below still has to succeed against local Auth.
    const realAuth = useLocalStack ? runtime.authMode === 'real' : runtime.mockAuth === false;
    requireFact(runtime.release === env.BILLING_SANDBOX_RELEASE_SHA && runtime.api === this.targets.api
      && realAuth && runtime.stripeKeyClass === 'test', 'served_identity_or_backend_mismatch');

    this.signupAttempted = true;
    const { data, error } = await this.admin.auth.admin.createUser({ email: this.email,
      password: this.password, email_confirm: true });
    requireFact(!error && data.user, 'fixture_signup_failed');
    this.uid = data.user.id;
    const initial = await this.profile();
    const windowDays = (Date.parse(initial.trial_expires_at) - Date.parse(initial.trial_started_at)) / 86_400_000;
    requireFact(initial.commercial_trial_granted_at && Math.abs(windowDays - 30) < 0.01
      && !initial.stripe_customer_id && !initial.stripe_subscription_id && !initial.subscription_id, 'card_free_trial_missing');
    const auth = await this.member.auth.signInWithPassword({ email: this.email, password: this.password });
    requireFact(!auth.error && auth.data.user?.id === this.uid, 'fixture_auth_failed');
    const trial = await this.usage();
    requireFact(trial.trial_active === true && trial.can_start === true, 'trial_access_missing');
    // Checkout charges at once, so the running trial is refused it; the same account is admitted below once the trial has ended.
    await assertTrialCheckoutRefused(await this.member.functions.invoke('stripe-checkout',
      { body: { plan: 'pro', conversionSource: 'billing_user_journey' } }), { ...await this.profile() });
    if (this.journey === 'conversion' || this.journey === 'restore_access') this.steps.add('trial_granted');
    if (this.journey === 'restore_access') await this.trialTakeSaved();
    // J9.a: the earlier practice belongs to the trial, before the account ever paid.
    if (this.journey === 'paid_account_kept') await this.seedHistory();
    // Controlled expiry of ONLY this disposable sandbox fixture. Never alter the immutable grant marker.
    const expired = await this.admin.from('user_profiles').update({ trial_expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', this.uid);
    requireFact(!expired.error, 'fixture_expiry_failed');
    const after = await this.profile();
    requireFact(after.commercial_trial_granted_at === initial.commercial_trial_granted_at, 'trial_grant_changed');
    const usage = await this.usage();
    requireFact(usage.trial_active === false && usage.can_start === false && usage.is_pro === false, 'expired_access_not_blocked');
    if (this.journey === 'conversion' || this.journey === 'failed_checkout' || this.journey === 'restore_access'
      || this.journey === 'paid_account_kept' || this.journey === 'enrollment_stop') this.steps.add('trial_expired');
    if (this.journey === 'restore_access') await this.historyWalled();

    // Clock-backed customers keep each branch independent; unsupported sandbox capabilities fail closed.
    this.uncertainStripeCreate = true;
    const clock = await this.stripe('test_helpers/test_clocks', 'POST', testClockCreateFields(this.marker, Math.floor(Date.now() / 1000)));
    requireFact(typeof clock.id === 'string' && clock.id.startsWith('clock_'), 'clock_identity_missing');
    this.clock = clock.id;
    this.uncertainStripeCreate = false;
    this.uncertainStripeCreate = true;
    // EXISTING-CUSTOMER sandbox conversion (Sam on run 44157731067): the journey preassigns a clock-backed Customer, so Checkout gets
    // `customer`, never `customer_email` as an ordinary first conversion does. For CONVERSION only, that Customer carries the fixture's
    // own email, as an existing customer would, so Checkout has an email without asking; every other journey's request is unchanged. This is NOT the no-email hosted path (still a regression case in
    // hostedEmailDecision) and NOT true first conversion, which needs its own proof of initial webhook binding, dedup and cleanup.
    const customer = await this.stripe('customers', 'POST', fixtureCustomerFields(this.journey, { clock: this.clock, email: this.email, marker: this.marker }));
    requireFact(customer.livemode === false && typeof customer.id === 'string', 'customer_identity_missing');
    this.customer = customer.id;
    this.uncertainStripeCreate = false;
    // Before any browser payment: this run's webhook was really sent this run's own customer event at our Stripe version, or it stops.
    if (useLocalStack) {
      const [created, ...others] = await this.poll(() => this.eventsOf('customer.created'), events => events.length > 0, 'customer_event_missing') as BillingEvent[];
      requireFact(others.length === 0 && created.data?.object?.id === this.customer, 'customer_event_ambiguous');
      await this.poll(async () => deliveredAtOurVersion(this.runLog('functions.log'), created.id), Boolean, 'webhook_event_not_received');
      this.checkpoint('webhook_event_version_confirmed');
    }
    if (this.journey === 'conversion') this.checkpoint('existing_customer_fixture');
    const seeded = await this.admin.from('user_profiles').update({ stripe_customer_id: this.customer }).eq('id', this.uid);
    requireFact(!seeded.error, 'fixture_customer_binding_failed');
    // restore_access (its take) and paid_account_kept (J9.a's real newest save) signed in before the trial ended. A second login
    // on that page would land on /auth/signin with a live session, which redirects away before the email field ever shows
    // (Elon on f3eadc1f, AuthPage's PostAuthRedirect).
    if (this.journey !== 'restore_access' && this.journey !== 'paid_account_kept') await this.login();
    if (this.journey === 'conversion') await this.ownerBound();
  }

  /**
   * J2 (nightly audit Dec 23): /practice shows the payment wall and the wall oracle passes. A field it could not read is a HOLD
   * there and a stopped journey here (`_unobserved`); a wall that fails the oracle is `_failed`. Content-free codes only.
   */
  async walledOnScreen(code: 'paid_wall_before_payment' | 'abandoned_checkout_stays_walled'): Promise<void> {
    // The step is named only for an observed failure; a wall that could not be read stays NOT_PROVEN.
    this.stage = `${code}_unobserved`;
    await this.page.goto(`${this.targets.app}/practice`);
    requireFact(new URL(this.page.url()).origin === new URL(this.targets.app).origin, `${code}_left_app`);
    const wall = paymentWallVerdict(await readWall(this.page).catch(() => null));
    requireFact(wall.outcome !== 'HOLD', `${code}_unobserved`);
    this.stage = code;
    requireFact(wall.outcome === 'PASS', `${code}_failed`);
  }

  /** Fills Stripe's hosted card form (Checkout or the portal) and submits. Never reads or reports its content. */
  async fillCard(card: string, email: 'required' | 'after-binding' | 'none'): Promise<void> {
    // `selector`: one selector, or several in PRIORITY order (the observed control first). Every match of every selector is checked,
    // so a hidden match before a visible one never hides it (firstVisibleControl).
    const fill = async (selector: string | readonly string[], value: string, field: HostedField, absentAllowed = false, kind: 'input' | 'select' = 'input') => {
      const selectors = typeof selector === 'string' ? [selector] : selector;
      for (let attempt = 0; attempt < 40; attempt++) {
        const matches: import('@playwright/test').Locator[][] = [];
        const visible: boolean[][] = [];
        for (const sel of selectors) {
          const found: import('@playwright/test').Locator[] = []; const shown: boolean[] = [];
          for (const frame of this.page.frames()) {
            const all = frame.locator(sel);
            const n = Math.min(await all.count().catch(() => 0), 10);
            for (let i = 0; i < n; i++) { found.push(all.nth(i)); shown.push(await all.nth(i).isVisible().catch(() => false)); }
          }
          matches.push(found); visible.push(shown);
        }
        const pick = firstVisibleControl(visible);
        if (pick) {
          const input = matches[pick.selector][pick.match];
          if (kind === 'select') {
            await input.selectOption(value, { timeout: HOSTED_ACTION_MS }).catch(() => { throw new Error(`BILLING_JOURNEY:${hostedFieldNotEditable(field)}`); });
            // Proven chosen: the select's own value, never assumed from the call.
            requireFact(await input.inputValue({ timeout: HOSTED_READ_MS }).catch(() => null) === value, hostedFieldNotEditable(field));
          } else {
            // Run 44203911253: the email step is the shared helper the browser fixture exercises (hostedEmail.ts): an editable control is
            // filled and read back; a prefilled, non-editable one is accepted only as exactly the owner-bound fixture email.
            if (field === 'email') {
              await fillHostedEmail(input, { value, ownerBound: this.boundCustomerEmailIsFixture === true, checkpoint: (name) => this.checkpoint(name) });
              return;
            }
            await input.fill(value, { timeout: HOSTED_ACTION_MS }).catch(() => { throw new Error(`BILLING_JOURNEY:${hostedFieldNotEditable(field)}`); });
          }
          return;
        }
        await sleep(500);
      }
      // Email only: absent is accepted solely for the session openCheckout proved is this run's own (hostedEmailDecision).
      if (absentAllowed) return;
      // Name the missing field and whether a visible "Card" choice was offered (content-free; the field stays required).
      let cardChoiceShown: boolean | null = false;
      try {
        for (const frame of this.page.frames()) {
          for (const role of ['radio', 'tab', 'button'] as const) {
            if (await frame.getByRole(role, { name: /^card$/i }).first().isVisible()) cardChoiceShown = true;
          }
        }
      } catch { cardChoiceShown = null; }
      throw new Error(`BILLING_JOURNEY:${hostedFieldUnavailable(field, cardChoiceShown)}`);
    };
    if (email !== 'none') {
      const decision = hostedEmailDecision({ emailFieldVisible: false,
        shownSession: email === 'after-binding' ? (() => { try { return checkoutSessionFromUrl(this.page.url()); } catch { return null; } })() : null,
        boundSession: email === 'after-binding' ? this.boundCheckout : null,
        boundCustomerEmailIsFixture: email === 'after-binding' ? this.boundCustomerEmailIsFixture : null });
      // The observed control first (run 44157731067), then the generic email input.
      await fill([HOSTED_SELECTORS.email, 'input[type="email"]'], this.email, 'email', decision === 'absent_after_binding');
    }
    await fill('input[autocomplete="cc-number"],input[name="cardNumber"]', card, 'card_number');
    await fill('input[autocomplete="cc-exp"],input[name="cardExpiry"]', '1234', 'card_expiry');
    await fill('input[autocomplete="cc-csc"],input[name="cardCvc"]', '123', 'card_cvc');
    // Run 44141620120: Checkout requires country, ZIP and name on card (aria-required, seen in the PO's DevTools on that run's own
    // session); the ZIP's autocomplete is "billing postal-code", so the old exact `postal-code` selector never matched and the field
    // stayed empty. On Checkout they are REQUIRED, by their exact ids, country first (the ZIP follows the country). The portal keeps
    // them optional: filled when shown.
    if (email !== 'none') {
      await fill(HOSTED_SELECTORS.country, 'US', 'billing_country', false, 'select');
      await fill(HOSTED_SELECTORS.postalCode, '94105', 'postal_code');
      await fill(HOSTED_SELECTORS.cardName, 'SpeakSharp Test', 'card_name');
    } else {
      for (const frame of this.page.frames()) {
        for (const [selector, value] of [[`${HOSTED_SELECTORS.cardName},input[autocomplete="cc-name"]`, 'SpeakSharp Test'],
          [`${HOSTED_SELECTORS.postalCode},input[autocomplete="billing postal-code"],input[autocomplete="postal-code"]`, '94105']] as const) {
          const input = frame.locator(selector).first();
          if (await input.isVisible()) await input.fill(value, { timeout: HOSTED_ACTION_MS }).catch(() => undefined);
        }
      }
    }
  }

  /** The first visible match of `selector` in ANY frame, polled within the hosted-action bound; null when none appears. */
  async visibleInFrames(selector: string): Promise<import('@playwright/test').Locator | null> {
    const deadline = Date.now() + HOSTED_ACTION_MS;
    do {
      for (const frame of this.page.frames()) {
        const candidate = frame.locator(selector).first();
        if (await candidate.isVisible().catch(() => false)) return candidate;
      }
      await sleep(500);
    } while (Date.now() < deadline);
    return null;
  }

  /** Whether text matching `pattern` becomes visible on the hosted Checkout page or one of Stripe's own frames within the bound. */
  async textVisibleInCheckoutFrames(pattern: RegExp, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const frame of this.page.frames()) {
        if (!trustedCheckoutFrame(this.page.url(), frame.url())) continue;
        if (await frame.getByText(pattern).first().isVisible().catch(() => false)) return true;
      }
      await sleep(500);
    } while (Date.now() < deadline);
    return false;
  }

  /** The first ATTACHED match of `selector` in any frame (no wait; a styled-over input is attached but may not be visible), or null. */
  async attachedInFrames(selector: string): Promise<import('@playwright/test').Locator | null> {
    for (const frame of this.page.frames()) {
      const candidate = frame.locator(selector).first();
      if (await candidate.count().catch(() => 0) > 0) return candidate;
    }
    return null;
  }

  /** Clears Link's opt-in through its label and proves the real input unticked; absent (both parts missing) is nothing to clear. */
  async clearLinkOptIn(): Promise<'clear' | 'absent'> {
    const input = await this.attachedInFrames(HOSTED_SELECTORS.linkOptInInput);
    const label = await this.attachedInFrames(HOSTED_SELECTORS.linkOptInLabel);
    if (!input && !label) { this.checkpoint('hosted_link_optin_absent'); return 'absent'; }
    if (!input || !label) throw new Error(`BILLING_JOURNEY:${HOSTED_LINK_OPT_IN_NOT_CLEARED}`);
    if (await input.isChecked({ timeout: HOSTED_READ_MS }).catch(() => null) !== false)
      await label.click({ timeout: HOSTED_ACTION_MS }).catch(() => undefined);
    if (await input.isChecked({ timeout: HOSTED_READ_MS }).catch(() => null) !== false) throw new Error(`BILLING_JOURNEY:${HOSTED_LINK_OPT_IN_NOT_CLEARED}`);
    this.checkpoint('hosted_link_optin_cleared');
    return 'clear';
  }

  /** Content-free facts of the hosted page after Subscribe when Stripe did not return (each read bounded; unread is null). */
  async afterSubmitFacts(): Promise<Parameters<typeof checkoutNotReturned>[0]> {
    const read = async <T>(f: () => Promise<T>): Promise<T | null> => { try { return await f(); } catch { return null; } };
    const visibleCount = (selector: string) => read(async () => {
      let n = 0;
      for (const frame of this.page.frames()) {
        const all = frame.locator(selector);
        for (let i = 0; i < await all.count(); i++) if (await all.nth(i).isVisible()) n += 1;
      }
      return n;
    });
    const input = await this.attachedInFrames(HOSTED_SELECTORS.linkOptInInput).catch(() => null);
    const checked = input ? await read(() => input.isChecked({ timeout: HOSTED_READ_MS })) : undefined;
    const phones = await visibleCount('input[type="tel"],input[autocomplete="tel"],input[autocomplete="tel-national"]');
    const challenges = await visibleCount('iframe[src*="hcaptcha"]');
    return {
      optIn: input === null ? 'absent' : checked === true ? 'checked' : checked === false ? 'clear' : null,
      phoneShown: phones === null ? null : phones > 0,
      alerts: await visibleCount('[role="alert"]'),
      invalid: await visibleCount('input[aria-invalid="true"]'),
      challenge: challenges === null ? null : challenges > 0,
      // Which controls (inputs or the country select) were invalid, by id/name attribute only, as closed tokens.
      invalidFields: await read(async () => {
        const tokens: string[] = [];
        for (const frame of this.page.frames()) {
          const all = frame.locator('[aria-invalid="true"]');
          for (let i = 0; i < await all.count(); i++) {
            const el = all.nth(i);
            if (!await el.isVisible()) continue;
            tokens.push(invalidFieldToken({ id: await el.getAttribute('id', { timeout: HOSTED_READ_MS }), name: await el.getAttribute('name', { timeout: HOSTED_READ_MS }) }));
          }
        }
        return tokens;
      }),
    };
  }

  /**
   * Whether Stripe's payment form reports it can confirm (`data-can-confirm`, seen on the hosted page in the PO's DevTools), polled within
   * the hosted-action bound: true once it says "true"; false if it was read but never became true; null if never read. Read only.
   */
  async formConfirmable(): Promise<boolean | null> {
    const deadline = Date.now() + HOSTED_ACTION_MS;
    let seenFalse = false;
    do {
      for (const frame of this.page.frames()) {
        const form = frame.locator('[data-can-confirm]').first();
        if (await form.count().catch(() => 0) === 0) continue;
        const value = await form.getAttribute('data-can-confirm', { timeout: HOSTED_READ_MS }).catch(() => null);
        if (value === 'true') return true;
        if (value === 'false') seenFalse = true;
      }
      await sleep(500);
    } while (Date.now() < deadline);
    return seenFalse ? false : null;
  }

  async payOnHostedPage(card: string): Promise<void> {
    // Email is filled when shown; it may be absent only on the exact session openCheckout bound to this run's customer.
    this.checkpoint('hosted_fill_start');
    await this.fillCard(card, 'after-binding');
    this.checkpoint('hosted_fill_done');
    // Link's "Save my information" opt-in is ticked by default and then requires a mobile number. Run 44098470690 clicked Subscribe and was
    // never returned; a person who unticked it completed the same checkout. The real input sits under a styled wrapper, so it is read by
    // its exact id and toggled through its label, then proven clear. The journey never creates a Link account or enters a phone number.
    await this.clearLinkOptIn();
    // Sam on run 44157731067: a form that never reports it can confirm is NOT submitted; the stop names the invalid controls. An unread
    // state (no data-can-confirm on the page) still proceeds, so a page change cannot block a payable form.
    const confirmable = await this.formConfirmable();
    this.checkpoint(confirmable === true ? 'hosted_form_confirmable' : confirmable === false ? 'hosted_form_not_confirmable' : 'hosted_form_confirm_unread');
    if (confirmable === false) throw new Error(`BILLING_JOURNEY:${hostedFormNotConfirmable((await this.afterSubmitFacts()).invalidFields)}`);
    // Exactly the Subscribe button (data-testid observed on the hosted page), never "the first submit button".
    this.checkpoint('hosted_submit_search');
    const submit = await this.visibleInFrames(HOSTED_SELECTORS.submit);
    if (!submit) throw new Error(`BILLING_JOURNEY:${hostedSubmitUnavailable({ visible: false, enabled: null, invalidFields: null })}`);
    await submit.click({ timeout: HOSTED_ACTION_MS }).catch(async () => {
      const read = async <T>(f: () => Promise<T>): Promise<T | null> => { try { return await f(); } catch { return null; } };
      const invalidFields = await read(async () => {
        let n = 0;
        for (const frame of this.page.frames()) {
          const invalid = frame.locator('input[aria-invalid="true"]');
          for (let i = 0; i < await invalid.count(); i++) if (await invalid.nth(i).isVisible()) n += 1;
        }
        return n;
      });
      throw new Error(`BILLING_JOURNEY:${hostedSubmitUnavailable({ visible: await read(() => submit.isVisible()), enabled: await read(() => submit.isEnabled({ timeout: HOSTED_READ_MS })), invalidFields })}`);
    });
    this.checkpoint('hosted_submit_clicked');
  }

  /**
   * The declined session read with what Stripe attached at the decline: the exact subscription, its latest invoice, and the
   * customer's charges. Only an unpaid, incomplete subscription of this session may be attached (see the contract rule).
   */
  async declinedGrantedNothing(sessionId: string, expectedStatus: 'open' | 'expired'): Promise<string | null> {
    const session = await this.stripe(`checkout/sessions/${sessionId}`);
    const ref = session.subscription as unknown;
    const attached = typeof ref === 'string' ? ref : ref && typeof ref === 'object' && typeof (ref as { id?: unknown }).id === 'string'
      ? (ref as { id: string }).id : null;
    const subscription = attached ? await this.stripe(`subscriptions/${encodeURIComponent(attached)}`) : null;
    const invoiceId = subscription && typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : null;
    const invoice = invoiceId ? await this.stripe(`invoices/${encodeURIComponent(invoiceId)}`) : null;
    const charges = await this.stripe(`charges?${new URLSearchParams({ customer: this.customer, limit: '10' })}`);
    return assertDeclinedCheckoutGrantedNothing({ session, subscription, invoice, customer: this.customer,
      charges: charges.data, chargesHasMore: charges.has_more, expectedStatus });
  }

  /**
   * Nothing paid. App access (usage and profile) is read and ASSERTED first, before any Stripe request; then the customer's
   * subscriptions: none, or after a decline only the declined session's own subscription in that phase's allowed statuses.
   */
  async noPaidAccess(allowed: { id: string; statuses: readonly string[] } | null = null): Promise<void> {
    assertNoAppAccess({ canStart: (await this.usage()).can_start, profileStatus: (await this.profile()).subscription_status });
    const subscriptions = await this.stripe(`subscriptions?${new URLSearchParams({ customer: this.customer, status: 'all', limit: '10' })}`);
    assertSubscriptionsAllowed({ subscriptions: subscriptions.data, hasMore: subscriptions.has_more, allowed });
  }

  /**
   * Goes to a Checkout URL only after the URL and the provider's own session record are both proven to be this
   * member's open test-mode Checkout (Sam's returns: never navigate first and check afterwards).
   */
  async openCheckout(raw: string | null): Promise<string> {
    const session = checkoutSessionFromUrl(raw);
    this.boundCheckout = null;
    this.boundCustomerEmailIsFixture = null;
    assertCheckoutIdentity(await this.stripe(`checkout/sessions/${session}`),
      { session, customer: this.customer, uid: this.uid, app: this.targets.app });
    // Compared only (the value is never kept or reported): whether the bound Customer's email IS this run's fixture email (Sam's hold
    // on #1895: a non-empty email alone could be another address). It gates both the absent-field path and the locked-field path.
    const bound = await this.stripe(`customers/${this.customer}`);
    this.boundCustomerEmailIsFixture = typeof bound.email === 'string' ? bound.email === this.email : bound.email === null ? false : null;
    // Set only after the positive binding above: the one session hostedEmailDecision may accept without an email field.
    this.boundCheckout = session;
    await this.page.goto(raw as string);
    return session;
  }

  async checkout(): Promise<void> {
    this.stage = 'hosted_checkout';
    // Use the real server checkout route; hosted payment and return are browser-driven.
    const invoke = async (): Promise<string | null> => {
      const { data, error } = await this.member.functions.invoke('stripe-checkout', { body: {
        plan: 'pro', conversionSource: 'billing_user_journey',
      } });
      return !error && typeof data?.checkoutUrl === 'string' ? data.checkoutUrl : null;
    };
    const sessionOf = (raw: string) => new URL(raw).pathname.match(/cs_test_[A-Za-z0-9]+/)?.[0] ?? '';
    const customerSessions = async (): Promise<string[]> => {
      const listed = await this.stripe(`checkout/sessions?${new URLSearchParams({ customer: this.customer, limit: '10' })}`);
      requireFact(Array.isArray(listed.data) && listed.has_more === false, 'checkout_session_list_unreadable');
      return (listed.data as Obj[]).map(session => String(session.id));
    };
    let checkoutUrl: string | null;
    if (this.journey === 'conversion') {
      // Nightly audit Dec 23 (J2): the expired member SEES the payment wall before paying, judged by the same wall oracle as
      // J1.e (pay offered, delete available but not promoted, no History, Progress, PDF, export or Start). The server-side
      // checks below never looked at the screen.
      await this.walledOnScreen('paid_wall_before_payment');
      this.steps.add('paid_wall_before_payment');
      this.observing('repeated_click_one_session');
      // Repeated click: two requests at the same moment lead to ONE Checkout session. A request refused while
      // the other holds the reservation is allowed; a second session is not.
      const answers = (await Promise.all([invoke(), invoke()])).filter((answer): answer is string => Boolean(answer));
      requireFact(answers.length >= 1, 'checkout_unavailable');
      const once = new Set(answers.map(sessionOf));
      requireFact(!once.has(''), 'checkout_session_unreadable');
      const [only] = once;
      const clicked = await customerSessions();
      this.observed('repeated_click_one_session', once.size === 1 && clicked.join(',') === only, 'repeated_click_two_sessions');
      this.steps.add('repeated_click_one_session');

      // Cancel on the hosted Checkout page with Stripe's own back link: back in the app, nothing charged,
      // no subscription, still no paid access.
      this.observing('checkout_opened');
      requireFact(await this.openCheckout(answers[0]) === only, 'repeated_click_two_sessions');
      const back = this.page.locator(`a[href^="${this.targets.app}/pricing?checkout=cancelled"]`).first();
      await expect(back).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:hosted_cancel_link_unavailable'); });
      // The expired member's own hosted TEST checkout is on screen, open and unpaid, before any payment is tried.
      const opened = await this.stripe(`checkout/sessions/${only}`);
      requireFact(typeof opened.livemode === 'boolean' && typeof opened.status === 'string' && typeof opened.payment_status === 'string', 'checkout_session_unreadable');
      this.observed('checkout_opened', new URL(this.page.url()).origin === 'https://checkout.stripe.com' && opened.livemode === false && opened.status === 'open'
        && opened.payment_status === 'unpaid', 'checkout_not_open_before_payment');
      this.steps.add('checkout_opened');

      this.observing('checkout_cancelled');
      await back.click();
      await this.page.waitForURL(url => url.origin === this.targets.app && url.searchParams.get('checkout') === 'cancelled', { timeout: 60_000 });
      const stillOpen = await this.stripe(`checkout/sessions/${only}`);
      requireFact(typeof stillOpen.status === 'string' && typeof stillOpen.payment_status === 'string', 'checkout_session_unreadable');
      this.observed('checkout_cancelled', stillOpen.status === 'open' && stillOpen.payment_status === 'unpaid', 'cancelled_checkout_not_open');
      this.steps.add('checkout_cancelled');

      // Walking away grants nothing: no subscription and no access on the server, and the wall on screen.
      this.observing('abandoned_checkout_stays_walled');
      const subscriptions = await this.stripe(`subscriptions?${new URLSearchParams({ customer: this.customer, status: 'all', limit: '10' })}`);
      const usage = await this.usage();
      const profile = await this.profile();
      requireFact(Array.isArray(subscriptions.data) && typeof usage.can_start === 'boolean' && typeof profile.subscription_status === 'string', 'cancelled_checkout_access_unreadable');
      this.observed('abandoned_checkout_stays_walled', (subscriptions.data as Obj[]).length === 0, 'cancelled_checkout_subscribed');
      this.observed('abandoned_checkout_stays_walled', usage.can_start === false && profile.subscription_status !== 'pro', 'cancelled_checkout_granted_access');
      // Nightly audit Dec 23 (J2): back in the app after the cancelled Checkout, the member is still walled on screen.
      await this.walledOnScreen('abandoned_checkout_stays_walled');
      this.steps.add('abandoned_checkout_stays_walled');
      this.observing('checkout_retried');

      // Retry after cancel: the still-open session is reused, never a second one.
      checkoutUrl = await invoke();
      requireFact(checkoutUrl && sessionOf(checkoutUrl), 'checkout_session_unreadable');
      const retried = await customerSessions();
      this.observed('checkout_retried', sessionOf(checkoutUrl!) === only, 'retry_did_not_reuse_session');
      this.observed('checkout_retried', retried.join(',') === only, 'retry_created_second_session');
      this.steps.add('checkout_retried');
      this.stage = 'hosted_checkout';
    } else if (this.journey === 'failed_checkout') {
      // Walk-away (J2): the expired owner opens Checkout, leaves without paying and comes back to the app. While that exact
      // session is still open and unpaid, the app shows the payment wall and the server grants nothing.
      const walked = await this.openCheckout(await invoke());
      await this.page.goto(`${this.targets.app}/practice`);
      requireFact(new URL(this.page.url()).origin === new URL(this.targets.app).origin, 'walk_away_left_app');
      await expect(this.page.getByTestId('trial-payment-wall')).toBeVisible({ timeout: 30_000 })
        .catch(() => { throw new Error('BILLING_JOURNEY:walk_away_wall_not_shown'); });
      assertCheckoutGrantedNothing(await this.stripe(`checkout/sessions/${walked}`), 'open');
      this.steps.add('walked_away_from_checkout');
      await this.noPaidAccess();
      this.steps.add('no_access_while_session_open');
      // Returning to Checkout reuses the walked-away session, never a second one. Its own step, so a failure here cannot erase
      // or stand in for the walk-away observation above.
      const declined = await this.openCheckout(await invoke());
      requireFact(declined === walked, 'walk_away_return_created_second_session');
      this.steps.add('checkout_return_reused_session');
      // A declined card: Stripe shows the decline on its own page, nothing is paid, nothing is granted.
      await this.payOnHostedPage('4000000000000002');
      // Run 44915558806: Subscribe was clicked and no decline was seen in 60 s, but only the top frame was searched while every hosted
      // control is found across frames. Same oracle and bound, read on the Checkout page and Stripe's own frames only; on a miss the
      // reason names what the page showed (content-free).
      if (!await this.textVisibleInCheckoutFrames(/declined/i, 60_000)) {
        const f = await this.afterSubmitFacts();
        const n = (v: number | null) => (Number.isSafeInteger(v) && (v as number) >= 0 ? String(v) : 'unread');
        const b = (v: boolean | null) => (v === true ? 'shown' : v === false ? 'none' : 'unread');
        throw new Error(`BILLING_JOURNEY:decline_not_shown_alerts_${n(f.alerts)}_invalid_${n(f.invalid)}_challenge_${b(f.challenge)}`);
      }
      requireFact(new URL(this.page.url()).origin === 'https://checkout.stripe.com', 'decline_left_checkout');
      const declinedSubscription = await this.declinedGrantedNothing(declined, 'open');
      this.steps.add('declined_checkout');
      await this.noPaidAccess(declinedSubscription === null ? null : { id: declinedSubscription, statuses: declinedSubscriptionStatuses('open') });
      this.steps.add('no_access_after_decline');
      // Abandoned: the customer walks away and the session expires (expired here instead of waiting 24 hours).
      await this.stripe(`checkout/sessions/${declined}/expire`, 'POST');
      const expiredSubscription = await this.declinedGrantedNothing(declined, 'expired');
      requireFact(expiredSubscription === declinedSubscription, 'declined_checkout_subscription_changed');
      this.declinedSubscription = expiredSubscription;
      this.steps.add('abandoned_checkout');
      await this.noPaidAccess(expiredSubscription === null ? null : { id: expiredSubscription, statuses: declinedSubscriptionStatuses('expired') });
      this.steps.add('no_access_after_abandon');
      // Retry: the server reconciles the expired session and issues a new one.
      checkoutUrl = await invoke();
      requireFact(checkoutUrl && sessionOf(checkoutUrl) && sessionOf(checkoutUrl) !== declined, 'retry_checkout_refused');
    } else if (this.journey === 'enrollment_stop') {
      // #2051 rollback: with the Edge switch off, this expired member (no subscription yet) is refused before any Stripe call.
      await this.paymentsSwitch('off');
      this.steps.add('enrollment_stopped');
      await this.refusedCheckout();
      this.steps.add('new_checkout_refused');
      requireFact((await customerSessions()).length === 0, 'checkout_created_while_enrollment_stopped');
      // No paid access and no subscription of any status on the customer.
      await this.noPaidAccess();
      this.steps.add('no_checkout_created');
      // On again: the same member's next request is the ordinary Checkout, so the refusal above was the switch and nothing else.
      await this.paymentsSwitch('on');
      checkoutUrl = await invoke();
      requireFact(checkoutUrl && sessionOf(checkoutUrl), 'enrollment_not_reopened');
      this.steps.add('enrollment_reopened');
    } else {
      checkoutUrl = await invoke();
    }
    requireFact(checkoutUrl, 'checkout_unavailable');
    requireFact((await this.usage()).can_start === false, 'checkout_granted_before_payment');
    this.session = await this.openCheckout(checkoutUrl);
    await this.payOnHostedPage('4242424242424242');
    this.checkpoint('checkout_success_wait');
    await this.page.waitForURL(url => url.origin === this.targets.app && url.searchParams.get('checkout') === 'success', { timeout: 90_000 })
      .catch(async () => { throw new Error(`BILLING_JOURNEY:${checkoutNotReturned(await this.afterSubmitFacts())}`); });
    const complete = await this.stripe(`checkout/sessions/${this.session}`);
    requireFact(complete.livemode === false && complete.status === 'complete' && complete.payment_status === 'paid'
      && complete.customer === this.customer && complete.client_reference_id === this.uid, 'checkout_not_complete');
    this.subscription = id(complete.subscription);
    requireFact(this.subscription.startsWith('sub_'), 'subscription_missing');
    this.steps.add('hosted_checkout');
    const sub = await this.stripe(`subscriptions/${this.subscription}`);
    requireFact(sub.livemode === false && sub.customer === this.customer && sub.status === 'active'
      && sub.trial_start == null && sub.trial_end == null, 'second_trial_or_wrong_subscription');
    requireFact(sub.items?.data?.length === 1 && sub.items.data[0].price.id === env.BILLING_SANDBOX_PRICE_ID, 'subscription_price_identity');
    assertTestPrice(sub.items.data[0].price);
    this.firstInvoice = id(sub.latest_invoice);
    assertInvoice(await this.stripe(`invoices/${this.firstInvoice}`), this.customer, this.subscription, 'subscription_create');
    this.steps.add('first_invoice');
    this.stage = 'stripe_delivery';
    await this.delivery('checkout.session.completed', this.session);
    this.steps.add('stripe_delivery');
    await this.entitlement(true);
    // There must be exactly one profile for the Stripe customer, and it must be this account.
    const owners = await this.admin.from('user_profiles').select('id').eq('stripe_customer_id', this.customer);
    requireFact(!owners.error && owners.data?.length === 1 && owners.data[0].id === this.uid, 'wrong_account_entitlement');
    this.steps.add('paid_entitlement');
  }

  /**
   * #1835: opt THIS run's account in to transcript saving through the actual Practice prompt, as a user would ("Save transcripts",
   * "No coaching": the recording step never needed coaching), then prove it from the owner's own server row. A build without
   * #1835 has no table and no prompt: nothing to do. No choice, a declined or foreign row, or an unreadable read stops here.
   */
  async ensureTranscriptSaving(): Promise<void> {
    // Independent schema identity: the tested commit's own migrations (the local stack applied exactly these).
    const build = privacyBuildState((() => { try { return readdirSync(resolve(process.cwd(), 'backend/supabase/migrations')); } catch { return null; } })());
    const prompt = this.page.getByTestId(PRIVACY_PROMPT.prompt);
    await optInThroughPrompt({
      build, ownerId: this.uid,
      readChoice: async (): Promise<PrivacyTableRead> => {
        const r = await this.admin.from('practice_privacy_choices').select('user_id,transcript_save,ai_coaching,consent_version').eq('user_id', this.uid).maybeSingle();
        if (r.error) return r.error.code === '42P01' || r.error.code === 'PGRST205' ? { state: 'absent' } : { state: 'unreadable' };
        return { state: 'read', row: r.data };
      },
      prompt: {
        // A real bounded wait, not a one-shot visibility snapshot (which would stop on a prompt still hydrating).
        waitVisible: () => prompt.waitFor({ state: 'visible', timeout: HOSTED_ACTION_MS }).then(() => true, () => false),
        click: (control) => prompt.getByTestId(PRIVACY_PROMPT[control]).click({ timeout: HOSTED_ACTION_MS }),
        waitHidden: () => prompt.waitFor({ state: 'hidden', timeout: HOSTED_ACTION_MS }).catch(() => undefined),
      },
      checkpoint: (name) => this.checkpoint(name),
    });
  }

  async record(): Promise<void> {
    await this.page.goto(`${this.targets.app}/practice`);
    await this.ensureTranscriptSaving();
    await this.page.getByTestId('practice-card-freeform').click();
    await selectBenchmarkMode(this.page, 'private');
    await this.page.evaluate(pageScript(startPressInstallScript(START_CONTROL)));
    const setup = await preparePrivateModelIfPrompted(this.page, 180_000);
    if (!setup.recordingAlreadyStarted) await startBenchmarkRecording(this.page, 'billing-journey');
    await expectBenchmarkRecordingStarted(this.page, 'billing-journey');
    // The hold counts from OBSERVED capture live (not the Start click or the first words); an in-page watch keeps the take bound
    // to this document and session, and the page clicks Stop in the same task as its final check (contract.ts). Run 44284831241:
    // a take under the app's minimum is discarded as too short.
    // Monotonic elapsed clock (a wall-clock step can never shorten or lengthen the hold).
    const clock = { now: () => performance.now(), sleep: (ms: number) => this.page.waitForTimeout(ms) };
    const live = await observeCaptureLive({ clock, timeoutMs: 60_000,
      probe: () => this.page.evaluate<string | null>(pageScript(WATCH_INSTALL_SCRIPT)).catch(() => null) });
    await expectBenchmarkTranscriptOutput(this.page, 'billing-journey', 60_000, 3);
    const held = await holdThenStop({ startedObservedAt: live.observedAt, takeKey: live.takeKey, clock,
      probe: () => this.page.evaluate<string | null>(pageScript(takeStatusScript(live.takeKey))).catch(() => null),
      stop: async () => {
        this.checkpoint('recording_hold_met');
        return this.page.evaluate<StopGateResult>(pageScript(stopGateScript(live.takeKey)))
          .catch(() => ({ clicked: false, reason: 'unread', session: null }));
      } });
    await expect(this.page.getByTestId('recorder-bar')).toHaveCount(0, { timeout: 120_000 })
      .catch(() => { throw new Error('BILLING_JOURNEY:recording_not_stopped'); });
    // One read of every way the take can end: too short ends it at once even with no candidate; another session is the wrong take.
    const outcome = await this.poll(async () => takeOutcome(await this.page.evaluate((tooShort) => {
      const debug = (window as unknown as { __SPEECH_RUNTIME_DEBUG__?: () => { saveCandidate?: { sessionId?: unknown } | null } }).__SPEECH_RUNTIME_DEBUG__?.();
      const candidateSession = typeof debug?.saveCandidate?.sessionId === 'string' ? debug.saveCandidate.sessionId : null;
      const persisted = document.documentElement.getAttribute('data-session-persisted') === 'true'
        ? document.documentElement.getAttribute('data-session-persisted-id') : null;
      return { tooShort: document.body.innerText.includes(tooShort), candidateSession, persistedId: persisted || null };
    }, APP_TOO_SHORT_STATUS), held.session), (o) => o !== 'pending', 'recording_not_persisted');
    requireFact(outcome === 'saved', outcome);
    requireFact(typeof held.session === 'string', 'take_session_unknown');
    this.savedSession = held.session as string;
    const row = await this.admin.from('sessions').select('id,user_id,status,transcript,engine')
      .eq('id', this.savedSession).eq('user_id', this.uid).single();
    requireFact(!row.error && row.data?.status === 'completed' && row.data.engine === 'private'
      && row.data.transcript?.trim(), 'paid_recording_not_proven');
    // data-session-persisted and sessions.engine are advisory; only the server-recorded attrib_v1 authority
    // row proves the saved recording is Private (same check as private-recording-proof.live.spec.ts).
    const authority = await this.admin.from('session_attribution_authority').select('engine_class,authority_version')
      .eq('session_id', this.savedSession).eq('user_id', this.uid).single();
    requireFact(!authority.error && authority.data?.authority_version === 'attrib_v1'
      && authority.data.engine_class === 'private', 'paid_recording_attribution_not_verified');
    // Read from the same document the counter was put in; a replaced document has none, and the count is then unknown.
    const presses = await this.page.evaluate<Partial<Record<StartControl, number>> | null>(pageScript(START_PRESS_READ_SCRIPT)).catch(() => null);
    if (presses) this.parity.addStartPresses(presses); else this.startPressesRead = false;
  }

  async advance(seconds: number): Promise<void> {
    await this.stripe(`test_helpers/test_clocks/${this.clock}/advance`, 'POST', { frozen_time: String(seconds) });
    await this.poll(() => this.stripe(`test_helpers/test_clocks/${this.clock}`), value => value.status === 'ready', 'clock_not_ready');
  }

  /**
   * J9.a under the reviewed retention policy (Sam, 2026-11-24): only the newest saved take keeps its text. During the live trial:
   * 1. The policy is proven ACTIVE before anything is seeded, read back from the database. The disposable local stack starts with
   *    it off, so its service role switches it on first, as hosted was switched on; the hosted sandbox is only ever read.
   * 2. The account records its own choice (transcripts saved, coaching off, exactly as the Practice prompt would) and seeds ONE
   *    older completed session three days back, written by the MEMBER: the #1835 consent trigger reads the owner's choice FOR SHARE
   *    as the writing role, and service_role holds only SELECT on that table (run 45370792241).
   * 3. The newest take is a REAL app save (lease, create, complete_session_v2), which is where the policy expires older text.
   * 4. The member's own read must then show the older row listed with its metrics, its text expired, and the newest take's text.
   * Coaching is switched ON afterwards, so "no new coaching" on the paid return is a real check.
   */
  async seedHistory(): Promise<void> {
    this.stage = 'history_seeded';
    if (useLocalStack && !(await this.retentionIsActive())) {
      const activated = await this.admin.rpc('activate_transcript_retention_newest_one');
      requireFact(!activated.error, retentionActivationFailure(activated.error));
    }
    requireFact(await this.retentionIsActive(), 'retention_not_active');
    const choice = await this.member.rpc('set_practice_privacy_choices_v1',
      { p_transcript_save: true, p_ai_coaching: false, p_expected_revision: null });
    const revision = (Array.isArray(choice.data) ? choice.data[0] : choice.data)?.choice_revision;
    requireFact(!choice.error && Number.isSafeInteger(revision), 'history_privacy_choice_failed');
    const { data, error } = await this.member.from('sessions').insert({
      user_id: this.uid, title: `${this.marker} earlier session 1`, status: 'completed', transcript: OLDER_SESSION.phrase,
      duration: OLDER_SESSION.duration, total_words: OLDER_SESSION.total_words, wpm: OLDER_SESSION.wpm,
      created_at: new Date(Date.now() - OLDER_SESSION.daysAgo * 86_400_000).toISOString(),
    }).select('id').single();
    requireFact(!error && /^[0-9a-f-]{36}$/i.test(data?.id ?? ''), historySeedFailure(error));
    this.older = data.id;
    await this.settleSeededProgress(this.older);
    await this.login();
    await this.record();
    this.newest = this.savedSession;
    this.retentionHolds(await this.retentionRows());
    const coaching = await this.member.rpc('set_practice_privacy_choices_v1',
      { p_transcript_save: true, p_ai_coaching: true, p_expected_revision: revision });
    requireFact(!coaching.error, 'history_privacy_choice_failed');
    this.steps.add('history_seeded');
  }

  /**
   * J9.a (run 45700227820): the app owes Progress for every completed take of the last 14 days that has no evaluation
   * (get_progress_obligations), and holds Start until it is settled. A take written straight into the table has no
   * attribution, so it is listed `pending` forever, record_progress_evaluation writes nothing for it, and the next
   * recording's Start (with its model download button) stays disabled. A real take with no runtime evidence is resolved
   * as unattributed by the server and then evaluated; this seed is settled the same way, by the same two functions, and
   * nothing may be owed before the member records.
   */
  async settleSeededProgress(sessionId: string): Promise<void> {
    const resolved = await this.admin.rpc('resolve_session_unattributed_v1',
      { p_session_id: sessionId, p_reason: 'missing_runtime_evidence' });
    requireFact(!resolved.error && resolved.data === 'unattributed', seedProgressFailure('unresolved', resolved.error));
    const evaluated = await this.member.rpc('record_progress_evaluation', { p_session_id: sessionId });
    requireFact(!evaluated.error && /^[0-9a-f-]{36}$/i.test(String(evaluated.data ?? '')),
      seedProgressFailure('unsettled', evaluated.error));
    const owed = await this.member.rpc('get_progress_obligations', { p_limit: 50 });
    requireFact(!owed.error && Array.isArray(owed.data) && owed.data.length === 0, seedProgressFailure('still_owed', owed.error));
  }

  /** The reviewed policy version, and active, read back from the database (service role; the member cannot call either). */
  async retentionIsActive(): Promise<boolean> {
    const [version, active] = await Promise.all([this.admin.rpc('transcript_retention_policy_version'),
      this.admin.rpc('transcript_retention_is_active')]);
    return !version.error && !active.error && retentionActive({ version: version.data, active: active.data });
  }

  /** The account's session rows as the MEMBER reads them (its own surface); null when the read is not a clean list. */
  async retentionRows(): Promise<Parameters<typeof retentionRowsFailure>[0]> {
    const { data, error } = await this.member.from('sessions').select(RETENTION_ROW_COLUMNS).eq('user_id', this.uid);
    return error || !Array.isArray(data) ? null : data;
  }

  /** Throws the first failing retention reason as a content-free receipt code. */
  retentionHolds(rows: Parameters<typeof retentionRowsFailure>[0]): void {
    const miss = retentionRowsFailure(rows, { id: this.older, ...OLDER_SESSION }, this.newest);
    if (miss) throw new Error(`BILLING_JOURNEY:${miss}`);
  }

  /** One session's detail page, by its own id, read as element counts (never the page's text). */
  async detailFacts(page: Page, sessionId: string): Promise<RetentionDetailFacts> {
    await page.goto(`/progress/${sessionId}`);
    await expect(page.getByTestId('trial-payment-wall')).toHaveCount(0);
    const transcript = page.getByTestId('session-detail-transcript');
    const expired = page.getByTestId('session-detail-transcript-expired');
    await transcript.or(expired).first().waitFor({ state: 'visible', timeout: 60_000 }).catch(() => undefined);
    const count = (locator: Locator) => locator.count().catch(() => null);
    const transcripts = await count(transcript);
    return {
      id: new URL(page.url()).pathname.split('/').pop() ?? null,
      expiredNotices: await count(expired), transcripts,
      transcriptHasText: transcripts === 1 ? await transcript.textContent().then(t => /\S/.test(t ?? ''), () => null) : false,
      oldPhraseElements: await count(page.getByText(OLDER_SESSION.phrase)),
    };
  }

  /**
   * J9.a: a fresh sign-in on the paid account keeps Pro; the older session opens by its own id as expired (no text, metrics kept)
   * and the newest take opens with its own text; Progress lists both; no coaching is asked for or stored for the older session;
   * and Manage billing shows the $10.00 monthly plan as the current plan in one compact block of Stripe's portal.
   */
  async keptOnReturn(): Promise<void> {
    // A fresh browser context proves a real new sign-in, not cleared storage.
    const fresh = await this.page.context().browser()!.newContext({ baseURL: this.targets.app });
    this.parity.observe(fresh);
    const coachingRequests: string[] = [];
    fresh.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('/functions/v1/get-ai-suggestions')) coachingRequests.push(request.method());
    });
    try {
      const other = await fresh.newPage();
      await other.goto('/auth/signin');
      await other.getByTestId('email-input').fill(this.email);
      await other.getByTestId('password-input').fill(this.password);
      await other.getByTestId('sign-in-submit').click();
      await expect(other.getByTestId('nav-account-avatar')).toBeVisible();
      this.steps.add('sign_in_again');
      // The browser that saved the earlier practice and this new one are both this run's account.
      this.browserUids.push(await this.browserUid(other));
      await this.ownerBound();

      this.stage = 'entitlement_kept';
      await other.goto('/account');
      await expect(other.getByTestId('membership-status')).toContainText('Membership · Active');
      await this.entitlement(true);
      this.steps.add('entitlement_kept');

      this.stage = 'history_opens';
      // Each session is opened by its own id and read as element counts (retentionViewFailure); the server rows are read again
      // as the member, so an expired transcript restored at any point after the save fails here too.
      const miss = retentionViewFailure({ older: await this.detailFacts(other, this.older), newest: await this.detailFacts(other, this.newest) },
        { older: this.older, newest: this.newest });
      if (miss) throw new Error(`BILLING_JOURNEY:${miss}`);
      this.retentionHolds(await this.retentionRows());
      this.steps.add('history_opens');

      this.stage = 'progress_opens';
      await other.goto('/progress');
      await expect(other.getByTestId('analytics-dashboard')).toBeVisible({ timeout: 60_000 });
      await expect(other.getByTestId('trial-payment-wall')).toHaveCount(0);
      for (const sessionId of [this.older, this.newest]) {
        await expect(other.getByTestId(`session-history-item-${sessionId}`)).toBeVisible({ timeout: 60_000 });
      }
      // Nightly audit Dec 23 (#24): visible rows are not enough. Each row's own Pace (wpm) is its saved wpm: the seeded older
      // session's fixed value, and the newest take's value read back from the server as the member. The seeded row has no filler
      // map, so its fillers cell may not show a number, and no row shows the clarity cell #2300 removed (the reasons and the pauses
      // and filler-rate values against the saved row are the rwtDeliveryMarkers.ts check below).
      const cells = async (sessionId: string): Promise<ProgressRowCells> => {
        const row = other.getByTestId(`session-history-item-${sessionId}`);
        const cell = (label: string) => row.locator('span', { hasText: label }).locator('strong').first().textContent({ timeout: 5_000 })
          .then((t) => (t ?? '').trim(), () => null);
        // #2300 removed the row's clarity cell: counted with no wait (a 5 s wait for a cell that should not exist is waste).
        const clarityCells = await row.locator('span', { hasText: 'Clear delivery' }).count().then((n) => n, () => null);
        return { pace: await cell('Pace (wpm)'), fillers: await cell('Fillers (/min)'), clarityCells };
      };
      const newestRow = (await this.retentionRows())?.find((r) => (r as { id?: unknown }).id === this.newest) as { wpm?: unknown } | undefined;
      const progressMiss = progressRowValuesFailure({ older: await cells(this.older), newest: await cells(this.newest) },
        { olderWpm: OLDER_SESSION.wpm, newestWpm: typeof newestRow?.wpm === 'number' ? newestRow.wpm : null });
      if (progressMiss) throw new Error(`BILLING_JOURNEY:${progressMiss}`);
      // #2300 (#2, #24, #25, #26; markers session-row-<key>-<id>): each owned row's pace, pauses and filler-rate markers
      // agree with the visible value AND with the saved row the member reads back. The seeded row has no filler map and no pause
      // metrics, so its fillers and pauses must be unavailable with a reason, never a number (a "0" fabricates a measured zero).
      // A failed marker or saved read stops the journey as `_unobserved` (missing evidence), never as a pass.
      // total_words too: the M8 PDF verdict below reads it (PDF_SAVED_COLUMNS).
      const { data: savedRows, error: savedError } = await this.member.from('sessions').select(PDF_SAVED_COLUMNS)
        .eq('user_id', this.uid).in('id', [this.older, this.newest]);
      const savedOf = (sid: string) => (savedError || !Array.isArray(savedRows) ? null : (savedRows.find((r) => r.id === sid) ?? null));
      const marker = async (sid: string, key: DeliveryKey): Promise<MarkerRead | null | undefined> => {
        const el = other.getByTestId(`session-row-${key}-${sid}`);
        const n = await el.count().catch(() => -1);
        if (n < 0) return undefined;
        if (n === 0) return null;
        if (n > 1) return { state: 'duplicated', value: null, reason: null, text: null };
        const read = await Promise.all([el.getAttribute('data-state'), el.getAttribute('data-value'), el.getAttribute('data-reason'), el.textContent()]
          .map((p) => p.catch(() => undefined)));
        return read.some((x) => x === undefined) ? undefined : { state: read[0] ?? null, value: read[1] ?? null, reason: read[2] ?? null, text: read[3] ?? null };
      };
      for (const [label, sid] of [['older', this.older], ['newest', this.newest]] as const) {
        const markers = Object.fromEntries(await Promise.all(DELIVERY_KEYS.map(async (k) => [k, await marker(sid, k)] as const))) as Record<DeliveryKey, MarkerRead | null | undefined>;
        const v = deliverySignalsVerdict(markers, savedDeliverySignals(savedOf(sid)));
        const key = DELIVERY_KEYS.find((k) => v.perKey[k] === v.reason) ?? 'row';
        if (v.status === 'HOLD') throw new Error(`BILLING_JOURNEY:progress_${label}_${key}_unobserved`);
        if (v.status === 'FAIL') throw new Error(`BILLING_JOURNEY:progress_${label}_${key}_${v.reason}`);
      }
      // Nightly audit Dec 24 (M8, Sam's ruling): the seeded older session has no pause snapshot and no filler map, so its PDF must
      // say "Not measured" for those (never "0") and list no filler. One download from this Progress row; the file is written
      // outside every uploaded path, read in memory and removed. Only the verdict leaves (rwtPdfTruth.ts). About 2-4 s.
      const olderPdf = transientPrivateDir('pdf-j9a');
      try {
        const pdfButton = other.getByTestId(`download-pdf-btn-${this.older}`).first();
        const [download] = await Promise.all([other.waitForEvent('download', { timeout: 30_000 }), pdfButton.click({ timeout: 10_000 })]);
        const file = olderPdf.file('j9a-older-session.pdf');
        await download.saveAs(file);
        // Loaded here, not at module load: the PDF reader (pdfjs) is only needed once a PDF exists (as J1.a's PDF readback).
        const { extractPdfText } = await import('../../helpers/pdfText');
        const pdf = pdfTruthVerdict({ text: await extractPdfText(file).catch(() => null), saved: savedOf(this.older) });
        if (pdf.status === 'HOLD') throw new Error(`BILLING_JOURNEY:progress_older_pdf_${pdf.reason}_unobserved`);
        if (pdf.status === 'FAIL') throw new Error(`BILLING_JOURNEY:progress_older_pdf_${pdf.reason}`);
      } finally {
        olderPdf.remove();
      }
      this.steps.add('progress_opens');

      this.stage = 'no_new_coaching';
      // Coaching is ON for this account, yet opening its sessions on the paid return never asks for coaching, and the older
      // session stores none (retentionRowsFailure: retention_coaching_stored_for_old_session).
      requireFact(coachingRequests.length === 0, 'coaching_requested_for_old_sessions');
      this.retentionHolds(await this.retentionRows());
      this.steps.add('no_new_coaching');

      this.stage = 'portal_plan_shown';
      await other.goto('/account');
      const manage = other.getByRole('button', { name: 'Manage billing', exact: true });
      await expect(manage).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:manage_billing_unavailable'); });
      await manage.click();
      await other.waitForURL(url => url.origin === 'https://billing.stripe.com', { timeout: 60_000 })
        .catch(() => { throw new Error('BILLING_JOURNEY:portal_not_opened'); });
      // The same visible-text check as J9.b: one compact block names the current plan with its price and cadence.
      await this.awaitPortalPlan(other);
      this.steps.add('portal_plan_shown');
    } finally { await fresh.close(); }
  }

  async run(): Promise<void> {
    // Before ANY Stripe call, and independently of the app's payment gate: test keys only, the same key and
    // price the local Edge functions were served with, and a loopback stack that answers (runnerPreflight.mjs).
    if (useLocalStack) await runnerPreflight(env);
    // #2051's rehearsal journeys need this run's listener log and Edge switch: the disposable local stack only.
    requireFact(useLocalStack || !(ROLLBACK_REHEARSAL_JOURNEYS as readonly string[]).includes(this.journey), 'rehearsal_local_stack_only');
    // The paid deletion proof deletes an account and its Stripe customer: refused here, before any account or Checkout exists.
    requireFact(useLocalStack || this.journey !== 'paid_account_deletion', 'paid_deletion_local_stack_only');
    await this.setup();
    if (this.journey === 'teardown_timeout') return this.stallPastTimeout();
    await this.checkout();
    this.stage = this.journey;
    if (this.journey === 'conversion') {
      requireFact(new URL(this.page.url()).origin === this.targets.app, 'return_missing');
      this.steps.add('returned_to_app');
      await this.account(/Membership · Active/); this.steps.add('paid_ui');
      await this.page.reload();
      await expect(this.page.getByTestId('membership-status')).toContainText('Membership · Active');
      await this.entitlement(true); this.steps.add('reload');
      // A fresh browser context proves a real new sign-in instead of clearing selected storage keys.
      const fresh = await this.page.context().browser()!.newContext({ baseURL: this.targets.app });
      this.parity.observe(fresh);
      try {
        const other = await fresh.newPage();
        await other.goto('/auth/signin');
        await other.getByTestId('email-input').fill(this.email);
        await other.getByTestId('password-input').fill(this.password);
        await other.getByTestId('sign-in-submit').click();
        await expect(other.getByTestId('nav-account-avatar')).toBeVisible();
        this.stage = 'sign_in_again_unobserved';
        const again = await this.browserUid(other);
        requireFact(again !== null, 'sign_in_again_unobserved');
        this.stage = 'sign_in_again';
        requireFact(again === this.uid, 'sign_in_again_not_this_account');
        await other.goto('/account');
        await expect(other.getByTestId('membership-status')).toContainText('Membership · Active');
      } finally { await fresh.close(); }
      this.steps.add('sign_in_again');
      this.stage = 'next_recording';
      await this.record(); this.steps.add('next_recording');
      await this.sharedChecks();
    } else if (this.journey === 'paid_account_deletion') {
      await this.deletedWhilePaying();
    } else if (this.journey === 'paid_account_kept') {
      await this.keptOnReturn();
      await this.sharedChecks();
    } else if (this.journey === 'renewal_recovery') {
      let sub = await this.stripe(`subscriptions/${this.subscription}`);
      const firstInvoice = id(sub.latest_invoice);
      await this.advance(paidPeriodEnd(sub, env.BILLING_SANDBOX_PRICE_ID) + 3600);
      sub = await this.poll(() => this.stripe(`subscriptions/${this.subscription}`),
        s => id(s.latest_invoice) !== firstInvoice && s.status === 'active', 'renewal_not_created');
      const renewal = await this.poll(() => this.stripe(`invoices/${id(sub.latest_invoice)}`), i => i.status === 'paid', 'renewal_not_paid');
      assertInvoice(renewal, this.customer, this.subscription, 'subscription_cycle');
      this.steps.add('renewal_paid');
      await this.delivery('invoice.payment_succeeded', renewal.id);
      await this.entitlement(true); this.steps.add('renewal_delivery');
      const { failedInvoice } = await this.failRenewal();
      const good = await this.stripe('payment_methods/pm_card_visa/attach', 'POST', { customer: this.customer });
      await this.stripe(`subscriptions/${this.subscription}`, 'POST', { default_payment_method: good.id });
      // API recovery here; portal_recovery proves the member's own path through Manage billing.
      await this.recovered(await this.stripe(`invoices/${failedInvoice}/pay`, 'POST', { payment_method: good.id }), failedInvoice);
    } else if (this.journey === 'restore_access') {
      requireFact(new URL(this.page.url()).origin === this.targets.app, 'return_missing');
      this.steps.add('returned_to_app');
      // Exactly one successful $10.00 test-mode charge, and it is the charge of the first invoice already verified at
      // first_invoice, read by that id (never the subscription's latest invoice, which a later invoice would replace).
      const invoice = await this.stripe(`invoices/${encodeURIComponent(this.firstInvoice)}`);
      assertSingleCharge(await this.stripe(`charges?${new URLSearchParams({ customer: this.customer, limit: '10' })}`),
        { customer: this.customer, invoiceCharge: firstInvoiceCharge(invoice, { firstInvoice: this.firstInvoice, customer: this.customer,
          subscription: this.subscription }, await this.invoiceCharge(this.firstInvoice)) });
      this.steps.add('single_charge');
      await this.account(/Membership · Active/); this.steps.add('paid_ui');
      // The same take, unchanged, back in the member's own read and on Progress (read before the next take adds a row).
      assertHistoryRestored(this.trialHistory, await this.history(this.member), this.trialTake);
      requireFact(await this.progressLists(this.trialTake), 'progress_did_not_list_restored_take');
      this.steps.add('history_restored');
      await this.portalPlan(); this.steps.add('portal_plan');
      await this.record(); this.steps.add('next_recording');
    } else if (this.journey === 'failed_checkout') {
      // A declined then abandoned Checkout and a paid retry leave exactly one PAID subscription; the only other allowed is the
      // declined session's own verified, unpaid subscription (Codex P2 on #1935: `status=all` lists it too).
      const all = await this.stripe(`subscriptions?${new URLSearchParams({ customer: this.customer, status: 'all', limit: '10' })}`);
      assertOnePaidRetrySubscription({ subscriptions: all.data, hasMore: all.has_more, paidId: this.subscription, declinedId: this.declinedSubscription });
      this.steps.add('single_subscription');
    } else if (this.journey === 'portal_recovery') {
      const { failedInvoice, badCard } = await this.failRenewal();
      // The member repairs billing themselves in Manage billing (the Stripe portal). No API payment here:
      // if the portal cannot pay the past-due invoice, the branch fails closed.
      await this.page.goto(`${this.targets.app}/account`);
      const manage = this.page.getByRole('button', { name: 'Manage billing', exact: true });
      await expect(manage).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:manage_billing_unavailable'); });
      await manage.click();
      await this.page.waitForURL(url => url.origin === 'https://billing.stripe.com');
      this.steps.add('portal_opened');
      const add = this.page.getByRole('link', { name: /Add payment method/i }).or(this.page.getByRole('button', { name: /Add payment method/i })).first();
      await expect(add).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:portal_add_card_unavailable'); });
      const cards = () => this.stripe(`payment_methods?${new URLSearchParams({ customer: this.customer, type: 'card', limit: '10' })}`);
      // Every card already on the customer, including the 4242 card from Checkout, before the member adds one.
      const listedBefore = await cards();
      requireFact(Array.isArray(listedBefore.data) && listedBefore.has_more === false, 'payment_method_page_incomplete');
      const before = (listedBefore.data as Obj[]).map(pm => String(pm.id));
      await add.click();
      await this.fillCard('4242424242424242', 'none');
      await this.page.getByRole('button', { name: /^(Add|Save)/i }).last().click();
      const newCard = newlyAddedCard(await this.poll(cards, listed => {
        try { newlyAddedCard(listed, before, badCard); return true; } catch { return false; }
      }, 'portal_card_not_added'), before, badCard);
      this.steps.add('portal_payment_method_updated');
      const pay = this.page.getByRole('button', { name: /^Pay\b/i }).or(this.page.getByRole('link', { name: /^Pay\b/i })).first();
      await expect(pay).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:portal_recovery_pay_unavailable'); });
      await pay.click();
      const confirm = this.page.getByRole('button', { name: /^Pay\b/i }).last();
      if (await confirm.isVisible()) await confirm.click();
      const paid = await this.poll(() => this.stripe(`invoices/${failedInvoice}`), i => i.status === 'paid', 'portal_recovery_not_paid');
      // The past-due invoice was paid with the card the member just added, not the one already on file.
      const recoveryCharge = await this.stripe(`charges/${await this.invoiceCharge(failedInvoice)}`);
      requireFact(recoveryCharge.livemode === false && recoveryCharge.paid === true
        && recoveryCharge.payment_method === newCard, 'portal_recovery_not_new_card');
      await this.recovered(paid, failedInvoice);
    } else if (this.journey === 'webhook_redelivery') {
      await this.redelivered();
    } else if (this.journey === 'enrollment_stop') {
      await this.stoppedWithSubscriber();
    } else if (this.journey === 'portal_expiry') {
      await this.record();
      await this.account(/Membership · Active/);
      await this.page.getByRole('button', { name: 'Cancel membership', exact: true }).click();
      await this.page.waitForURL(url => url.origin === 'https://billing.stripe.com', { timeout: 60_000 });
      await expect(this.page.getByRole('button', { name: /Cancel (plan|subscription)/i }).last()).toBeVisible();
      this.steps.add('portal_opened');
      const ending = await this.portalCancel();
      this.steps.add('portal_cancelled');
      await this.paidUntilPeriodEnd(ending);
    } else {
      // refund_period_end (Akin, 2026-11-12): a full refund; the customer keeps Pro for the rest of the
      // month and is never charged again. A paid recording first, so account_retained also proves saved data.
      await this.record();
      const first = await this.stripe(`subscriptions/${this.subscription}`);
      const firstInvoice = id(first.latest_invoice);
      const charge = await this.invoiceCharge(firstInvoice);
      requireFact(charge.startsWith('ch_'), 'first_charge_missing');
      // No amount: a refund is always the whole charge.
      const refund = await this.stripe('refunds', 'POST', { charge, 'metadata[speaksharp_test]': this.marker });
      assertFullRefund(refund, charge);
      this.steps.add('refund_issued');
      const refundEventId = await this.poll(async () => {
        const listed = await this.stripe(`events?${new URLSearchParams({ type: 'charge.refunded', 'created[gte]': String(this.startedAt), limit: '100' })}`);
        requireFact(Array.isArray(listed.data) && listed.has_more === false, 'event_page_incomplete');
        return String((listed.data as BillingEvent[]).find(e => e.livemode === false && e.data?.object?.id === charge)?.id ?? '');
      }, Boolean, 'refund_event_missing');
      // The cancellation must be the webhook's own follow-up to THIS refund event, not any other change.
      await this.poll(async () => {
        const listed = await this.stripe(`events?${new URLSearchParams({ type: 'customer.subscription.updated', 'created[gte]': String(this.startedAt), limit: '100' })}`);
        requireFact(Array.isArray(listed.data) && listed.has_more === false, 'event_page_incomplete');
        return (listed.data as unknown[]).some(e => isRefundCancellation(e, { subscription: this.subscription, customer: this.customer, refundEventId }));
      }, Boolean, 'refund_did_not_schedule_cancellation');
      const ending = await this.poll(() => this.stripe(`subscriptions/${this.subscription}`),
        s => s.cancel_at_period_end === true && s.status === 'active', 'refund_did_not_schedule_cancellation');
      this.steps.add('refund_cancellation_scheduled');
      await this.paidUntilPeriodEnd(ending);
      assertNoSecondCharge(await this.stripe(`invoices?${new URLSearchParams({ customer: this.customer, subscription: this.subscription, limit: '10' })}`),
        { customer: this.customer, subscription: this.subscription, firstInvoice });
      this.steps.add('no_second_charge');
    }
  }

  /** A renewal on a card that declines: the invoice is past due and paid access is withdrawn. */
  async failRenewal(): Promise<{ failedInvoice: string; badCard: string }> {
    const before = await this.stripe(`subscriptions/${this.subscription}`);
    const previous = id(before.latest_invoice);
    const bad = await this.stripe('payment_methods/pm_card_chargeCustomerFail/attach', 'POST', { customer: this.customer });
    await this.stripe(`subscriptions/${this.subscription}`, 'POST', { default_payment_method: bad.id });
    await this.advance(paidPeriodEnd(before, env.BILLING_SANDBOX_PRICE_ID) + 3600);
    const sub = await this.poll(() => this.stripe(`subscriptions/${this.subscription}`), s => s.status === 'past_due', 'failure_not_observed');
    const failedInvoice = id(sub.latest_invoice);
    requireFact(failedInvoice !== previous, 'failure_invoice_not_new');
    this.steps.add('failure_observed');
    await this.delivery('invoice.payment_failed', failedInvoice); this.steps.add('failure_delivery');
    await this.entitlement(false); this.steps.add('access_revoked');
    return { failedInvoice, badCard: bad.id };
  }

  /** The past-due invoice is paid, Stripe tells the app, and paid access returns. */
  async recovered(invoice: Obj, failedInvoice: string): Promise<void> {
    assertInvoice(invoice, this.customer, this.subscription, 'subscription_cycle');
    this.steps.add('recovery_paid');
    await this.delivery('invoice.payment_succeeded', failedInvoice); this.steps.add('recovery_delivery');
    await this.entitlement(true); await this.account(/Membership · Active/); this.steps.add('access_restored');
  }

  /** A scheduled cancellation: Pro to the end of the paid period, then the period ends. */
  async paidUntilPeriodEnd(ending: Obj): Promise<void> {
    await this.delivery('customer.subscription.updated', this.subscription, e => e.data.object.cancel_at_period_end === true);
    this.steps.add('cancellation_delivery');
    await this.entitlement(true); await this.account(/Membership · Active/);
    await expect(this.page.getByTestId('membership-status')).toContainText(/Membership access is scheduled to end on|Cancellation is scheduled/);
    this.steps.add('paid_until_period_end');
    await this.periodEnd(ending);
  }

  /**
   * The period ends at Stripe. Data is kept, read from the database. Akin, 2026-11-14: "No payment, no service or
   * access to their past data". So the still signed-in member is then refused service (access_expired), and the
   * saved recording, kept in the database, is not readable by its owner (history_retained). Payment restores both
   * (#1863); this branch does not pay again.
   */
  async periodEnd(ending: Obj): Promise<void> {
    await this.advance(paidPeriodEnd(ending, env.BILLING_SANDBOX_PRICE_ID) + 3600);
    const cancelled = await this.poll(() => this.stripe(`subscriptions/${this.subscription}`), s => s.status === 'canceled', 'subscription_not_expired');
    requireFact(cancelled.cancel_at_period_end === true || cancelled.canceled_at != null, 'cancellation_unconfirmed');
    await this.delivery('customer.subscription.deleted', this.subscription); this.steps.add('expiry_delivery');
    const user = await this.admin.auth.admin.getUserById(this.uid);
    requireFact(!user.error && user.data.user?.id === this.uid, 'account_deleted_by_cancellation');
    // Both branches that reach the period end record first, so the saved recording is always checked.
    requireFact(this.savedSession, 'saved_data_not_seeded');
    const saved = await this.admin.from('sessions').select('id').eq('id', this.savedSession).eq('user_id', this.uid).single();
    requireFact(!saved.error && saved.data, 'history_deleted_by_cancellation');
    this.steps.add('account_retained');
    await this.poll(() => this.usage(), u => u.can_start === false && u.is_pro === false && u.trial_active === false,
      'access_not_closed_after_end');
    this.steps.add('access_expired');
    // A signed-out read of walled history is also empty, so first prove the member is still this account.
    const who = await this.member.auth.getUser();
    requireFact(!who.error && who.data.user?.id === this.uid, 'member_not_signed_in_after_end');
    const own = await this.member.from('sessions').select('id').eq('id', this.savedSession);
    requireFact(!own.error && Array.isArray(own.data) && own.data.length === 0, 'saved_history_readable_after_end');
    this.steps.add('history_retained');
  }

  /**
   * #2051 rollback lever: turns the local Edge functions' PAYMENTS_ENABLED switch on or off and re-serves them
   * (localPaymentsSwitch.sh). The workflow arms the script for enrollment_stop only; anything else is refused before it runs.
   */
  async paymentsSwitch(state: 'on' | 'off'): Promise<void> {
    requireFact(useLocalStack && this.journey === 'enrollment_stop', 'payments_switch_not_allowed');
    this.checkpoint(`payments_switch_${state}`);
    const run = spawnSync('bash', [resolve(process.cwd(), 'tests/billing/user-journey/localPaymentsSwitch.sh'), state],
      { stdio: 'ignore', timeout: 240_000 });
    const failure = switchFailure(state, run.status, run.signal);
    requireFact(failure === null, failure ?? 'payments_switch_unread');
  }

  /** The member's own Checkout request, as the app sends it, is refused `payments_disabled` (403) with no Checkout URL. */
  async refusedCheckout(): Promise<void> {
    const { data, error } = await this.member.functions.invoke('stripe-checkout', { body: {
      plan: 'pro', conversionSource: 'billing_user_journey',
    } });
    const response = (error as { context?: unknown } | null)?.context;
    const status = response instanceof Response ? response.status : null;
    const body = response instanceof Response ? await response.json().catch(() => null) : data;
    assertPaymentsDisabled(error ? status : 200, body);
  }

  /**
   * #2051 webhook_redelivery: Stripe delivers the granting checkout.session.completed event a second time (the Stripe CLI's
   * `events resend`, which goes through this run's own `stripe listen` and is signed by it; never a local replay). The listener
   * shows a second 2xx answer for that id, the webhook logs its own duplicate skip, and nothing it granted changes.
   */
  async redelivered(): Promise<void> {
    requireFact(useLocalStack && typeof env.RUNNER_TEMP === 'string' && env.RUNNER_TEMP, 'redelivery_local_stack_only');
    requireFact(this.eventIds.size === 1, 'redelivery_event_unbound');
    const [event] = [...this.eventIds];
    assertEventId(event);
    const read = (name: string): string | null => this.runLog(name);
    const ledger = async () => {
      const { data, error } = await this.admin.from('processed_webhook_events').select('event_id,event_type,processed_at').eq('event_id', event);
      requireFact(!error, 'event_ledger_read_failed');
      return data;
    };
    const before = await ledger();
    assertFirstDeliveryOnly(listenAnswers(read('stripe-listen.log'), event), webhookSkips(read('functions.log'), event));
    const owner = await this.profile();
    // Stripe's own resend of the same event id. The CLI reads the test key from its environment only.
    const resend = spawnSync('stripe', ['events', 'resend', event], { stdio: 'ignore', timeout: 60_000,
      env: { PATH: env.PATH ?? '', HOME: env.HOME ?? '', STRIPE_API_KEY: env.BILLING_SANDBOX_STRIPE_KEY ?? '' } });
    requireFact(resend.status === 0, `redelivery_resend_${resend.status === null ? 'signal' : `exit_${resend.status}`}`);
    this.steps.add('redelivery_sent');
    await this.poll(async () => redeliveryAnswered(listenAnswers(read('stripe-listen.log'), event)), Boolean, 'redelivery_not_answered');
    this.steps.add('redelivery_answered');
    await this.poll(async () => webhookSkips(read('functions.log'), event) === 1, Boolean, 'redelivery_not_skipped');
    this.steps.add('redelivery_skipped');
    assertLedgerUnchanged(before, await ledger(), event);
    this.steps.add('ledger_unchanged');
    assertOneSubscription(await this.stripe(`subscriptions?${new URLSearchParams({ customer: this.customer, status: 'all', limit: '10' })}`),
      this.subscription);
    this.steps.add('single_subscription');
    const invoice = await this.stripe(`invoices/${encodeURIComponent(this.firstInvoice)}`);
    assertSingleCharge(await this.stripe(`charges?${new URLSearchParams({ customer: this.customer, limit: '10' })}`),
      { customer: this.customer, invoiceCharge: firstInvoiceCharge(invoice, { firstInvoice: this.firstInvoice, customer: this.customer,
        subscription: this.subscription }, await this.invoiceCharge(this.firstInvoice)) });
    this.steps.add('single_charge');
    await this.entitlement(true);
    const after = await this.profile();
    requireFact(after.stripe_subscription_id === owner.stripe_subscription_id && after.subscription_status === owner.subscription_status
      && after.stripe_customer_id === owner.stripe_customer_id, 'entitlement_changed_by_redelivery');
    this.steps.add('entitlement_unchanged');
  }

  /**
   * #2051 enrollment_stop after paying: the switch goes off again. New enrollment is still refused, while the paying subscriber keeps
   * Pro, opens Manage billing, and a renewal on the test clock is delivered and applied by the webhook.
   */
  async stoppedWithSubscriber(): Promise<void> {
    await this.paymentsSwitch('off');
    await this.refusedCheckout();
    this.steps.add('stopped_with_subscriber');
    await this.entitlement(true);
    await this.account(/Membership · Active/);
    this.steps.add('subscriber_access_kept');
    const manage = this.page.getByRole('button', { name: 'Manage billing', exact: true });
    await expect(manage).toBeVisible({ timeout: 30_000 }).catch(() => { throw new Error('BILLING_JOURNEY:manage_billing_unavailable'); });
    await manage.click();
    await this.page.waitForURL(url => url.origin === 'https://billing.stripe.com', { timeout: 60_000 })
      .catch(() => { throw new Error('BILLING_JOURNEY:portal_not_opened_while_stopped'); });
    this.steps.add('portal_still_opens');
    let sub = await this.stripe(`subscriptions/${this.subscription}`);
    const firstInvoice = id(sub.latest_invoice);
    await this.advance(paidPeriodEnd(sub, env.BILLING_SANDBOX_PRICE_ID) + 3600);
    sub = await this.poll(() => this.stripe(`subscriptions/${this.subscription}`),
      s => id(s.latest_invoice) !== firstInvoice && s.status === 'active', 'renewal_not_created');
    // While enrollment is stopped: the renewal is paid at Stripe and its webhook still applies.
    const renewedWhileStopped = await this.poll(() => this.stripe(`invoices/${id(sub.latest_invoice)}`), i => i.status === 'paid', 'renewal_not_paid');
    assertInvoice(renewedWhileStopped, this.customer, this.subscription, 'subscription_cycle');
    this.steps.add('renewal_paid');
    await this.delivery('invoice.payment_succeeded', renewedWhileStopped.id);
    await this.entitlement(true);
    this.steps.add('renewal_delivery');
  }

  /** The one deletion link sent to this run's own address, from this stack's own inbox (loopback only). Never logged. */
  async deletionLinkFromInbox(): Promise<string> {
    const inbox = env.BILLING_SANDBOX_MAIL_URL ?? 'http://127.0.0.1:54324';
    requireFact(['127.0.0.1', 'localhost'].includes(new URL(inbox).hostname), 'inbox_not_loopback');
    const get = async (path: string): Promise<Record<string, unknown> | null> => {
      const response = await fetch(`${inbox}${path}`, { redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => null);
      return response?.ok ? response.json().catch(() => null) : null;
    };
    type Mail = { ID?: unknown; To?: { Address?: unknown }[] };
    const mine = await this.poll(async () => {
      const found = await get(`/api/v1/search?query=${encodeURIComponent(`to:"${this.email}"`)}`);
      return ((found?.messages ?? []) as Mail[]).filter(mail => mail.To?.length === 1
        && String(mail.To[0].Address ?? '').toLowerCase() === this.email.toLowerCase());
    }, mail => mail.length > 0, 'deletion_email_missing');
    requireFact(mine.length === 1 && typeof mine[0].ID === 'string', 'deletion_email_ambiguous');
    const message = await get(`/api/v1/message/${encodeURIComponent(mine[0].ID)}`);
    const link = deletionLink(`${message?.Text ?? ''}\n${message?.HTML ?? ''}`, this.targets.api, this.targets.app);
    requireFact(link, 'deletion_link_missing');
    return link;
  }

  /** Every event of one type about this run's customer since the run began. A full page is never read as the whole list. */
  async eventsOf(type: string): Promise<unknown[]> {
    const listed = await this.stripe(`events?${new URLSearchParams({ type, 'created[gte]': String(this.startedAt), limit: '100' })}`);
    requireFact(Array.isArray(listed.data) && listed.has_more === false, 'event_page_incomplete');
    return (listed.data as BillingEvent[]).filter(event => event.data?.object?.customer === this.customer || event.data?.object?.id === this.customer);
  }

  /**
   * The one direct request to Stripe whose refusal is the proof, used by the paid deletion journey only. Unlike `stripe` it hands back
   * Stripe's answer whatever it is, for the caller to judge; `stripe` itself, which every journey uses, is untouched.
   */
  private async askStripe(path: string, method: 'POST', fields: Record<string, string>): Promise<{ status: number; body: unknown }> {
    try {
      const response = await fetch(`https://api.stripe.com/v1/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000), body: new URLSearchParams(fields),
        headers: { Authorization: `Bearer ${env.BILLING_SANDBOX_STRIPE_KEY}`, 'Stripe-Version': STRIPE_API_VERSION,
          'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `${this.marker}-${randomUUID()}` },
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    } catch { throw new Error('BILLING_JOURNEY:stripe_transport_uncertain'); }
  }

  /** The invoice this account paid, the payment intent that paid it and its charge: each must be in every later list. */
  async paidOnce(): Promise<KnownPayment> {
    const paid = await this.stripe(`invoice_payments?${new URLSearchParams({ invoice: this.firstInvoice, status: 'paid', limit: '10' })}`);
    const intent = invoicePaymentIntent(paid, this.firstInvoice);
    const charge = paymentIntentCharge(await this.stripe(`payment_intents/${encodeURIComponent(intent)}`), { intent, customer: this.customer });
    return { invoices: this.firstInvoice, payment_intents: intent, charges: charge };
  }

  /**
   * Every invoice, payment and charge of this run's customer, by Stripe's documented `customer` filter. Stripe leaves test-clock objects
   * out of a list that names no customer, so there is no other complete list to fall back on: if Stripe does not answer this one for a
   * deleted customer, the read fails.
   */
  async moneyObjects(known: KnownPayment): Promise<MoneyObjects> {
    const [invoices, payments, charges] = await Promise.all(['invoices', 'payment_intents', 'charges'].map(kind =>
      this.stripe(`${kind}?${new URLSearchParams({ customer: this.customer, limit: '100' })}`)
        .catch(() => { throw new Error(`BILLING_JOURNEY:${kind}_by_customer_not_answered`); })));
    return moneyObjects({ invoices, payment_intents: payments, charges }, this.customer, known);
  }

  /** Every money event of this run's customer, from complete lists whose every entry could be read. */
  async moneyEvents(known: KnownPayment): Promise<string[]> {
    return moneyEventIds(await Promise.all(MONEY_EVENTS.map(type =>
      this.stripe(`events?${new URLSearchParams({ type, 'created[gte]': String(this.startedAt), limit: '100' })}`))), this.customer, known);
  }

  /**
   * Before LIVE payments: a paying account opens Stripe's cancellation page, keeps it open in another tab, and deletes itself from the
   * Account page. SpeakSharp itself stays in ONE tab, as the app requires: run 52343691764 opened it in a second one and stopped
   * there, and the app's refusal of a second tab is the inferred cause (not reproduced). The app's own link is opened for the FIRST
   * time in the other tab: run 52383567029 opened it twice, the second page showed no way to change billing, and Stripe's docs do
   * not say a link may be opened again. The billing-page checks are side checks (`sideChecks`): any failure still fails the run, but
   * the deletion is always tried. Every action has its own code, so a stop is never unclassified. The app must end the subscription
   * and then delete the customer; the account, its saved take and its sign-in are gone; the billing page opened earlier, tried as it
   * stands and then opened again, leaves Stripe's records unchanged; and Stripe itself refuses a new subscription for that customer.
   * Every invoice, payment and charge is listed before the deletion and after it. What a reopened Stripe page says is only noted.
   */
  async deletedWhilePaying(): Promise<void> {
    // Real saved work, so an empty account can never pass for deleted data.
    await this.record();
    assertTakeReadable(await this.history(this.member), this.savedSession, 'saved_take_not_readable');
    this.steps.add('take_saved');
    const savedTakes = async () => {
      const kept = await this.admin.from('sessions').select('id').eq('id', this.savedSession);
      requireFact(!kept.error && Array.isArray(kept.data), 'saved_take_unreadable');
      return kept.data.length;
    };
    requireFact(await savedTakes() === 1, 'saved_take_not_readable');
    const labels = (page: Page) => page.locator('button:visible, a:visible, [role="button"]:visible').allInnerTexts().catch(() => null);
    const must = <T>(action: Promise<T>, code: string): Promise<T> => action.catch(() => { throw new Error(`BILLING_JOURNEY:${code}`); });
    await must(this.page.goto(`${this.targets.app}/account`), 'account_page_not_opened');
    const side = sideChecks(error => this.checkpoint(safeFailureReason(error)));
    const seen = async (page: Page, status: number | null) => ({ status, url: page.url(), controls: await labels(page),
      page: await page.locator('body').evaluate(oldPortalFacts, undefined, { timeout: 15_000 }).catch(() => null) });
    let old: { portal: Page; issued: string } | null = null;
    // When the billing page was first opened and last used, for the record only (see the direct request below).
    const portalUse = { opened: 0, last: 0 };
    let billed: { known: KnownPayment; events: string[]; objects: MoneyObjects } | null = null;
    await side.check(async () => {
      const portal = await must(this.page.context().newPage(), 'portal_tab_not_opened');
      // The link is read from the app's own navigation to Stripe, which is stopped here so that this tab stays on SpeakSharp and the
      // other tab is the first to open the link.
      const toStripe = (url: URL) => url.origin === 'https://billing.stripe.com';
      await must(this.page.route(toStripe, route => route.abort()), 'portal_link_not_caught');
      let issued: string;
      try {
        const sent = this.page.waitForRequest(request => request.isNavigationRequest() && new URL(request.url()).origin === 'https://billing.stripe.com',
          { timeout: 180_000 }).then(request => request.url(), () => null);
        // The app asks Stripe for its cancellation page here, the route `portal_expiry` uses: on the billing overview, run 52389503652
        // found nine controls and none of the expected words.
        await must(this.page.getByRole('button', { name: 'Cancel membership', exact: true }).click(), 'cancel_membership_unavailable');
        issued = issuedPortalLink(await sent ?? '');
      } finally { await must(this.page.unroute(toStripe), 'portal_link_still_caught'); }
      // The control for everything below: this page can change billing now. What it shows is named in fixed words only.
      const opened = await must(portal.goto(issued), 'portal_not_opened');
      portalUse.opened = portalUse.last = Date.now();
      await this.poll(async () => portalCanChangeBilling(await labels(portal) ?? []), Boolean, 'portal_not_actionable_before_deletion').catch(async () => {
        const shown = await seen(portal, opened?.status() ?? null);
        throw new Error(`BILLING_JOURNEY:portal_not_actionable_before_deletion_${oldPortalClass(shown)}_controls_${shown.controls ? Math.min(shown.controls.length, 99) : 'unread'}_${portalControlWords(shown.controls)}`.slice(0, 176));
      });
      const live = await seen(portal, opened?.status() ?? null);
      assertStripeBillingPage(live, 'portal_before_deletion');
      requireFact(portalCanChangeBilling(live.controls), 'portal_not_actionable_before_deletion');
      this.checkpoint(`portal_offers_${portalControlWords(live.controls)}`);
      old = { portal, issued };
      this.steps.add('portal_opened');
    });

    await must(this.page.goto(`${this.targets.app}/account`), 'account_page_not_reopened');
    await must(this.page.getByTestId('account-delete-link').click(), 'delete_account_link_unavailable');
    await must(this.page.waitForURL(url => url.pathname === '/account/delete', { timeout: 30_000 }), 'deletion_page_not_opened');
    await must(this.page.getByRole('button', { name: 'Email me a verification link' }).click(), 'deletion_email_button_unavailable');
    await expect(this.page.getByText('Check your account email.', { exact: false })).toBeVisible({ timeout: 60_000 })
      .catch(() => { throw new Error('BILLING_JOURNEY:deletion_link_not_sent'); });
    this.checkpoint('deletion_email_requested');
    const ownDeletionLink = await this.deletionLinkFromInbox();
    await must(this.page.goto(ownDeletionLink), 'deletion_link_not_opened');
    await must(this.page.waitForURL(url => url.pathname === '/account/delete', { timeout: 30_000 }), 'deletion_link_wrong_page');
    await must(this.page.getByLabel('I understand this is permanent, ends my access now, and provides no refund.').check(), 'deletion_acknowledgement_unavailable');
    // Everything billed so far, read while Stripe still has this customer: what every later reading must match, across the deletion too.
    await side.check(async () => {
      const owner = await this.stripe(`customers/${this.customer}`);
      requireFact(owner.id === this.customer && owner.livemode === false && owner.deleted !== true, 'customer_not_there_before_deletion');
      const known = await this.paidOnce();
      billed = { known, events: await this.moneyEvents(known), objects: await this.moneyObjects(known) };
    });
    await must(this.page.getByRole('button', { name: 'Permanently delete my account' }).click(), 'deletion_button_unavailable');
    this.steps.add('deletion_confirmed');
    const complete = this.page.getByRole('button', { name: 'Complete permanent account deletion' });
    const check = this.page.getByRole('button', { name: 'Check deletion status' });
    let checkedAt = -Infinity;
    const finished = await this.poll(async () => {
      const terminal = terminalMessage(await this.page.getByRole('status').allInnerTexts().catch(() => []));
      const step = deletionLoopStep({ terminal, completeVisible: await complete.isVisible().catch(() => false),
        statusButtonVisible: await check.isVisible().catch(() => false), msSinceStatusCheck: Date.now() - checkedAt });
      if (step === 'complete') {
        await must(this.page.getByLabel('I confirm permanent account deletion now, with no refund.').check(), 'deletion_completion_unconfirmed');
        await must(complete.click(), 'deletion_completion_unavailable');
      } else if (step === 'check_status') { await must(check.click(), 'deletion_status_unavailable'); checkedAt = Date.now(); }
      return step === 'stop' ? terminal : null;
    }, Boolean, 'deletion_not_finished');
    requireFact(finished === 'deleted', `deletion_ended_${finished}`);

    // The deletion was tried and answered. Each fact below is read and judged on its own, so one that is missing or unreadable is
    // named and fails the run at the end without hiding the others.
    const read = async () => [await this.stripe(`subscriptions/${this.subscription}`), await this.stripe(`customers/${this.customer}`)] as const;
    let removed: unknown[] = [];
    await side.check(async () => {
      assertBillingSettled(...await read());
      removed = await this.poll(() => this.eventsOf('customer.deleted'), events => events.length > 0, 'customer_deletion_not_proven');
      this.steps.add('customer_deleted');
    });
    await side.check(async () => {
      let journal: string;
      try {
        journal = execFileSync('psql', [localDbUrl(env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-c', closureJournalSql(this.uid)],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
      } catch { throw new Error('BILLING_JOURNEY:deletion_journal_unreadable'); }
      const closureRequest = assertBillingSettledBeforeCustomerDeletion(journal, this.subscription);
      assertProviderEffectsAreTheApps(await this.eventsOf('customer.subscription.deleted'), removed,
        { customer: this.customer, subscription: this.subscription, closureRequest });
      this.steps.add('subscription_ended_first');
    });

    const gone = async () => authPresence(await this.admin.auth.admin.getUserById(this.uid)) === 'absent';
    await side.check(async () => {
      requireFact(await gone(), 'auth_user_not_deleted');
      const residue = await this.admin.rpc('verify_account_closure_residue', { p_user_id: this.uid, p_email: this.email });
      requireFact(!residue.error && residue.data === true, 'account_data_remains');
      this.steps.add('account_deleted');
    });
    await side.check(async () => {
      requireFact(await savedTakes() === 0, 'saved_take_remains');
      this.steps.add('take_removed');
    });
    await side.check(async () => {
      const fresh = createClient(this.targets.api, env.BILLING_SANDBOX_ANON_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
      const { data, error } = await fresh.auth.signInWithPassword({ email: this.email, password: this.password });
      requireFact(signInOutcome({ session: data?.session ?? null, error: error ? { status: error.status ?? null, code: error.code ?? null, message: error.message } : null })
        === 'refused', 'deleted_account_signed_in');
      this.steps.add('sign_in_refused');
    });

    const stillOver = async () => {
      requireFact((await this.eventsOf('customer.subscription.created')).length === 1, 'subscription_created_after_deletion');
      assertBillingSettled(...await read());
      requireFact(await gone(), 'account_came_back');
    };
    // The deleted account's own earlier session asks for billing again. Read before the old page, so a Stripe page this proof does
    // not recognise can never hide this answer.
    await side.check(async () => {
      for (const [what, name, body] of [['portal', 'stripe-billing-portal', {}],
        ['checkout', 'stripe-checkout', { plan: 'pro', conversionSource: 'billing_user_journey' }]] as const) {
        const answer = await this.member.functions.invoke(name, { body });
        const response = (answer.error as { context?: unknown } | null)?.context;
        assertBillingRefused(answer.error ? response instanceof Response ? response.status : null : 200,
          response instanceof Response ? await response.json().catch(() => null) : answer.data, what);
      }
      await stillOver();
      this.steps.add('no_new_billing');
    });

    // The billing page opened before the deletion, first as it stands: it says it is over, or its own Cancel was pressed to a definite
    // refusal and changed nothing. Then the SAME issued link is opened once more; what that page says is noted, and what counts is that
    // Stripe's records stay the same. Last, Stripe is asked directly. One attempt each: a missed press or an outage fails.
    let before: { state: string; events: string[]; objects: MoneyObjects } | null = null; let linkAnswered = false;
    const records = async () => {
      requireFact(billed, 'billing_before_deletion_unread');
      return { state: billingState(...await read()), events: await this.moneyEvents(billed.known), objects: await this.moneyObjects(billed.known) };
    };
    const unchanged = async (was: { state: string; events: string[]; objects: MoneyObjects }) => {
      const now = await records();
      requireFact(now.state === was.state, 'billing_changed_after_deletion');
      assertNoNewMoney(was.events, now.events);
      assertSameMoneyObjects(was.objects, now.objects);
      requireFact(billed, 'billing_before_deletion_unread');
      assertNoNewMoney(billed.events, now.events);
      assertNoNewMoneyObjects(billed.objects, now.objects);
      await stillOver();
    };
    const since = (at: number) => at ? `${Math.floor((Date.now() - at) / 1000)}s` : 'never';
    const portalAges = () => `portal_opened_${since(portalUse.opened)}_last_used_${since(portalUse.last)}`;
    await side.check(async () => {
      requireFact(old, 'old_page_never_opened');
      const { portal } = old;
      const settled = billingState(...await read());
      const named = { name: /Cancel (plan|subscription)/i };
      const dialog = portal.getByRole('dialog');
      const shownAt = new URL(portal.url()).pathname;
      // Stripe's confirmation is its own dialog or its own page. The first button, still on the page it was pressed on, is neither.
      const confirm = async () => await dialog.first().isVisible() ? dialog.getByRole('button', named).first()
        : new URL(portal.url()).pathname !== shownAt ? portal.getByRole('button', named).first() : null;
      // Only what the page asks Stripe to change, from each press on. Statuses only: no address, body or header is kept.
      let asked: PageRequest[] = [];
      const listen = (request: PageRequest) => { if (request.method() !== 'GET' && ['https://billing.stripe.com', 'https://api.stripe.com'].includes(new URL(request.url()).origin)) asked.push(request); };
      portal.on('request', listen);
      const press = async (button: Locator) => { asked = []; await button.click({ timeout: 15_000 }); await sleep(5_000); };
      const outcome = await tryStillOpenPage({ seen: () => seen(portal, null), onCancelPage: () => /\/cancel(\/|$)/.test(shownAt),
        pressCancel: () => press(portal.getByRole('button', named).or(portal.getByRole('link', named)).first()),
        confirmation: async () => { const button = await confirm(); return button === null ? 'none' : await button.isVisible() ? 'ready' : await dialog.first().isVisible() ? 'unresolved' : 'none'; },
        pressConfirm: async () => { const button = await confirm(); requireFact(button, 'old_page_confirm_not_pressed'); await press(button); },
        answers: () => Promise.all(asked.map(request => Promise.race([request.response().then(response => response?.status() ?? 0, () => 0), sleep(15_000).then(() => 0)]))) })
        .finally(() => { portalUse.last = Date.now(); portal.off('request', listen); });
      this.checkpoint(`old_page_${outcome}`);
      await sleep(5_000);
      requireFact(billingState(...await read()) === settled, 'old_page_changed_billing');
      this.steps.add('old_page_held');
    });
    await side.check(async () => {
      requireFact(old, 'old_link_never_opened');
      const { portal, issued } = old;
      before = await records();
      this.checkpoint(`reopen_${portalAges()}`);
      const reopened = await portal.goto(issued, { timeout: 60_000 }).catch(() => null);
      linkAnswered = reopened !== null; portalUse.last = Date.now();
      await sleep(10_000);
      this.checkpoint(oldPortalNote(await seen(portal, reopened?.status() ?? null)));
    });
    // Read whatever the reopened page said or failed to say: a page this proof cannot settle must never hide what happened at Stripe.
    await side.check(async () => {
      requireFact(before, 'old_link_never_opened');
      await unchanged(before);
      // A link that never answered was read all the same, but opening it proved nothing.
      requireFact(linkAnswered, 'old_link_never_answered');
      this.steps.add('old_link_changed_nothing');
    });
    // Stripe's own documented rule, asked of Stripe directly and once: the subscription this account had paid for, on the customer it
    // deleted. `default_incomplete` means even an accepted request would not try a payment. It is sent only after Stripe says this same
    // customer is deleted, and until Stripe refuses it, this run's cleanup is unproven and the teardown fails. This is Stripe's API
    // refusing the customer: no portal session is part of the request, so it says nothing about whether a session expired. How long ago
    // the portal was opened and last used is printed beside it, so the two are never mixed up.
    await side.check(async () => {
      const [ended, owner] = await read();
      assertBillingSettled(ended, owner);
      requireFact(owner.id === this.customer && ended.id === this.subscription && ended.customer === this.customer, 'deleted_customer_not_this_runs');
      const was = await records();
      this.checkpoint(`direct_api_request_${portalAges()}`);
      this.uncertainStripeCreate = true;
      const answer = await this.askStripe('subscriptions', 'POST', { customer: this.customer, 'items[0][price]': env.BILLING_SANDBOX_PRICE_ID!,
        payment_behavior: 'default_incomplete' });
      const refused = assertDeletedCustomerRefused(answer, this.customer);
      this.uncertainStripeCreate = false;
      this.checkpoint(`deleted_customer_refused_${refused}`);
      await sleep(5_000);
      await unchanged(was);
      this.steps.add('deleted_customer_refused');
    });
    side.settle();
  }

  /** One teardown for this run, shared by the test body's `finally` and the stripeTeardown fixture: never deletes twice. */
  readonly teardown = onceOnly(() => this.cleanup());

  /**
   * Run 47418828925 proof: this run's own clock and customer exist, then a click waits on a control that never appears, as the
   * portal click did, until the short test timeout. Only the stripeTeardown fixture can then remove the fixture.
   */
  async stallPastTimeout(): Promise<void> {
    requireFact(this.clock && this.customer, 'teardown_timeout_fixture_missing');
    this.steps.add('fixture_ready');
    this.checkpoint('stalling_past_timeout');
    await this.page.getByTestId('teardown-timeout-proof-never-present').click({ timeout: 0 });
    throw new Error('BILLING_JOURNEY:teardown_timeout_did_not_stall');
  }

  async cleanup(): Promise<void> {
    // Test Clock deletion owns its customer/subscriptions; confirm the customer is marked deleted.
    let stripeClean = !this.clock && !this.customer;
    let stripeFailed = false;
    let accountFailed = false;
    // Run 44302168905: the first failure is named by a fixed code (cleanupFailureCode), never its message.
    let failure: string | null = null;
    const note = (code: string) => { failure ??= code; this.checkpoint(`cleanup_failed_${code}`.slice(0, 64)); };
    try {
      stripeClean = await proveStripeFixtureDeleted((path, method) => this.stripe(path, method), { clock: this.clock || null, customer: this.customer || null });
    } catch (error) { stripeFailed = true; note(cleanupFailureCode('stripe', error)); }
    // PO + Sam, 18 Nov (runs 44316016932, 44358400794): on the disposable local stack the run's account exists only in that
    // run's database, which the workflow destroys and proves destroyed (the same proof that covers the billing rows). The Stripe
    // listener can forward writes into the account during cleanup that the test can neither stop nor observe, so no Auth delete
    // runs here. The receipt says so (accountRemoval) and the finalizer requires the destruction proof for this exact run.
    // Any non-local target keeps the in-test delete unchanged. This proves no test-account residue, not customer deletion.
    // Shared cleanup checks auth/profile/session residue and exact fixture ownership.
    try {
      if (this.signupAttempted && !useLocalStack) await cleanupRunOwnedAccount({ admin: this.admin as never,
        capturedUid: this.uid, createdEmail: this.email, runOwnedPrefix: 'rwt-journey-billing-' });
    } catch (error) { accountFailed = true; note(cleanupFailureCode('account', error)); }
    // Billing lifecycle records do not cascade with auth deletion. Missing permissions/counts are
    // NOT zero. A reviewed sandbox cleanup path must settle and remove these fixtures without
    // bypassing the account-deletion/save-obligation guards before cleanup can ever be qualified.
    // The disposable local stack does NOT count these rows: migrations revoke all access to the three
    // tables from service_role (account_closure_tokens, pending_completion_journal), so the read can only
    // error, and permissions are not widened to make it pass. The receipt says the rows were NOT read, and
    // the workflow must separately prove the whole stack (database volume included) was destroyed.
    if (this.uid && !useLocalStack) {
      for (const table of ['account_billing_fences', 'account_checkout_operations', 'account_save_obligations']) {
        const readback = await this.admin.from(table).select('*', { count: 'exact', head: true }).eq('user_id', this.uid);
        if (readback.error || readback.count !== 0) accountFailed = true;
      }
    }
    if (!failure && !stripeClean) note('stripe_cleanup_not_attempted');
    if (!failure && this.uncertainStripeCreate) note('stripe_cleanup_uncertain_create');
    if (!failure && (stripeFailed || accountFailed)) note('cleanup_unproven');
    requireFact(!stripeFailed && !accountFailed && stripeClean && !this.uncertainStripeCreate, failure ?? 'cleanup_unproven');
    this.steps.add('cleanup');
  }
}

// Not serial: one failed branch cannot suppress collection/execution of the others. No skips or retries.
// No mode keeps today's three journeys; BILLING_RUNNER_MODE=smoke or full selects the runner's branches.
const { journeys: RUN_JOURNEYS } = selectRunnerJourneys(env.BILLING_RUNNER_MODE);
function journeyTest(journey: RunnerJourney | ProofJourney): void {
  test(`billing ${journey}: genuine Stripe sandbox delivery`, async ({ page, stripeTeardown }, info) => {
    if (journey === 'teardown_timeout') test.setTimeout(TEARDOWN_PROOF_TIMEOUT_MS);
    // Checkout, a saved take and a whole deletion in one test; the job allows 60 minutes.
    if (journey === 'paid_account_deletion') test.setTimeout(900_000);
    let run: SandboxJourney | undefined;
    let failed = false;
    let reason: string | null = null;
    let cleanupFailed = false;
    try { run = new SandboxJourney(journey, page); stripeTeardown.own(run.teardown); await run.run(); }
    catch (error) { failed = true; reason = safeFailureReason(error); }
    finally {
      if (run) { try { await run.teardown(); } catch (error) { cleanupFailed = true; reason ??= safeFailureReason(error); } }
      const result = receipt(journey, run?.steps ?? new Set());
      // On the local stack the receipt never says PASSED/VERIFIED by itself; the workflow finalises it only
      // after the checked teardown and destruction proof (localStackReceipt.mjs).
      const status = localStackStatus(failed || cleanupFailed ? 'INCOMPLETE' : result.result,
        cleanupFailed ? 'UNPROVEN' : run?.steps.has('cleanup') ? 'VERIFIED' : 'NOT_RUN', useLocalStack);
      await info.attach('billing-user-journey.json', { body: JSON.stringify({ ...result,
        result: status.result,
        failureStage: failed ? run?.stage ?? 'preflight' : null,
        reason,
        cleanup: status.cleanup,
        // Never reported as checked on the local stack; only the workflow's destruction proof covers them.
        billingRowResidue: useLocalStack ? 'NOT_READ_REQUIRES_STACK_DESTRUCTION_PROOF' : 'COUNTED_ZERO_OR_FAILED',
        // The run's account: removed by the verified stack destruction on the local stack (no Auth delete), else by the in-test delete.
        // Local stack only, so the hosted/shared raw receipt (billing-user-journey/v1) keeps its exact shape.
        ...(useLocalStack ? { accountRemoval: 'AUTH_DELETE_NOT_RUN_REQUIRES_STACK_DESTRUCTION' } : {}),
        testedRelease: env.BILLING_SANDBOX_RELEASE_SHA?.match(/^[a-f0-9]{40}$/)?.[0] ?? null,
        // Binds this receipt to this run's disposable stack; the finalizer refuses any other run's receipt.
        stackRun: useLocalStack ? env.LOCAL_STACK_PROJECT?.match(/^billing-local-stack-[0-9]{1,20}-[0-9]{1,6}$/)?.[0] ?? null : null,
      }), contentType: 'application/json' });
      requireFact(failed || cleanupFailed || result.result !== PENDING_POLICY, 'access_after_end_policy_pending');
      requireFact(!failed && !cleanupFailed && result.result === 'PASSED', 'journey_incomplete_see_sanitized_receipt');
    }
  });
}
// The three lifecycle branches first, then the full-mode branches, each only when the mode selects it.
for (const journey of BILLING_JOURNEYS) if (RUN_JOURNEYS.includes(journey)) journeyTest(journey);
for (const journey of FULL_MODE_JOURNEYS) if (RUN_JOURNEYS.includes(journey)) journeyTest(journey);
// Run 47418828925 proof (billing teardown_timeout:): collected only when the workflow is dispatched for it, never in a mode.
if (env.JOURNEY === 'teardown_timeout') journeyTest('teardown_timeout');
// The paid-account deletion proof: likewise only when dispatched for it, never in a mode or the nightly.
if (env.JOURNEY === 'paid_account_deletion') journeyTest('paid_account_deletion');
