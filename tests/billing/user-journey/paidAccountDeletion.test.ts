import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { parse } from 'yaml';
import ts from 'typescript';
import { progressLine, safeFailureReason } from './contract';
import { assertStripeBillingPage, assertBillingRefused, assertBillingSettled, assertBillingSettledBeforeCustomerDeletion, assertOldPortalRefused, assertProviderEffectsAreTheApps,
  MONEY_EVENTS, assertNoNewMoney, moneyEventIds, billingState, issuedPortalLink, oldPortalClass, oldPortalFacts, portalCanChangeBilling, portalControlWords, sideChecks, tryStillOpenPage } from './paidAccountDeletion';
import { LOCAL_STACK_JOURNEYS, RELEASE_PROOF_JOURNEYS, REQUIRED_STEPS, RUNNER_JOURNEYS } from './journeySteps.mjs';
import { MODES, PHASES, planRun } from './runnerPlan.mjs';

const REQUEST = 'd0110000-0000-4000-8000-000000000001';
const ids = { customer: 'cus_1', subscription: 'sub_1', closureRequest: REQUEST };
const KEY = `account-closure:${REQUEST}:sub_1`;
const end = (over: { id?: unknown; key?: unknown; created?: unknown; object?: object } = {}) => ({ created: 'created' in over ? over.created : 10,
  request: { id: 'id' in over ? over.id : 'req_1', idempotency_key: 'key' in over ? over.key : KEY },
  data: { object: { id: 'sub_1', customer: 'cus_1', status: 'canceled', ...over.object } } });
const removal = (id: unknown = 'req_2', created: unknown = 10) => ({ created, request: { id, idempotency_key: null }, data: { object: { id: 'cus_1' } } });
const code = (name: string) => new RegExp(`BILLING_JOURNEY:${name}$`);

test('the app\'s own journal proves the subscription was settled before the customer was deleted', () => {
  const line = (key: string, at: number | string, phase = 'completed', request = REQUEST) => `${request}|${key}|${phase}|${at}`;
  const good = [line('cancel:sub_1', 101), line('settle_billing', 104), line('delete_customer', 109), line('delete_auth', 120)];
  const judge = (lines: string[]) => () => assertBillingSettledBeforeCustomerDeletion(`${lines.join('\n')}\n`, 'sub_1');
  assert.equal(assertBillingSettledBeforeCustomerDeletion(good.join('\n'), 'sub_1'), REQUEST);
  // Reversed, and ambiguous (the same transaction): neither is an order.
  assert.throws(judge([line('cancel:sub_1', 101), line('settle_billing', 109), line('delete_customer', 104)]), code('deletion_journal_out_of_order'));
  assert.throws(judge([line('cancel:sub_1', 105), line('settle_billing', 104), line('delete_customer', 109)]), code('deletion_journal_out_of_order'));
  assert.throws(judge([line('cancel:sub_1', 101), line('settle_billing', 104), line('delete_customer', 104)]), code('deletion_journal_out_of_order'));
  assert.throws(judge([line('cancel:sub_1', 101), line('delete_customer', 109)]), code('deletion_journal_incomplete'));
  assert.throws(judge([line('settle_billing', 104), line('delete_customer', 109)]), code('deletion_journal_wrong_subscription'));
  assert.throws(judge([line('cancel:sub_2', 101), ...good.slice(1)]), code('deletion_journal_wrong_subscription'));
  for (const bad of [[], [line('cancel:sub_1', 101, 'unknown'), ...good.slice(1)], [...good.slice(0, 3), line('delete_auth', 120, 'completed', 'd0110000-0000-4000-8000-000000000002')],
    [line('cancel:sub_1', ''), ...good.slice(1)]]) assert.throws(judge(bad), code('deletion_journal_unreadable'));
});

test('Stripe\'s events are two separate requests: a cancellation, then a customer deletion', () => {
  // Stripe says a key has no effect on a DELETE, so the event may carry the app's key or none; another request's key is refused.
  for (const key of [KEY, null, undefined]) assert.doesNotThrow(() => assertProviderEffectsAreTheApps([end({ key })], [removal()], ids));
  // Deleting the customer also ends its subscription, inside that one request: never the app's cancellation.
  assert.throws(() => assertProviderEffectsAreTheApps([end({ id: 'req_2', key: null })], [removal('req_2')], ids), code('deletion_requests_not_distinct'));
  assert.throws(() => assertProviderEffectsAreTheApps([end({ key: `${KEY}x` })], [removal()], ids), code('subscription_not_ended_by_the_app'));
  assert.throws(() => assertProviderEffectsAreTheApps([end({ id: 'req_2' })], [removal('req_2')], ids), code('deletion_requests_not_distinct'));
  // A request Stripe does not name proves nothing: a canceled status alone never passes.
  for (const unnamed of [null, '', undefined]) {
    assert.throws(() => assertProviderEffectsAreTheApps([end({ id: unnamed, key: null })], [removal()], ids), code('deletion_requests_not_named'));
    assert.throws(() => assertProviderEffectsAreTheApps([end({ key: null })], [removal(unnamed ?? null)], ids), code('deletion_requests_not_named'));
  }
  assert.throws(() => assertProviderEffectsAreTheApps([{ ...end(), request: null }], [removal()], ids), code('deletion_requests_not_named'));
  assert.throws(() => assertProviderEffectsAreTheApps([end({ created: 11 })], [removal()], ids), code('customer_deleted_before_subscription_ended'));
  assert.throws(() => assertProviderEffectsAreTheApps([end({ created: undefined })], [removal()], ids), code('customer_deleted_before_subscription_ended'));
  assert.throws(() => assertProviderEffectsAreTheApps([], [removal()], ids), code('subscription_end_not_proven'));
  assert.throws(() => assertProviderEffectsAreTheApps([end({ object: { customer: 'cus_other' } })], [removal()], ids), code('subscription_end_not_proven'));
  assert.throws(() => assertProviderEffectsAreTheApps([end(), end({ id: 'req_3' })], [removal()], ids), code('subscription_end_not_proven'));
  assert.throws(() => assertProviderEffectsAreTheApps([end()], [], ids), code('customer_deletion_not_proven'));
});

test('an old billing page passes only when Stripe refuses the issued link or says it is over: blank, unread, outage or merely empty pages fail', () => {
  assert.equal(portalCanChangeBilling(['Cancel subscription']), true);
  assert.equal(portalCanChangeBilling(['Add payment method']), true);
  assert.equal(portalCanChangeBilling(['Return to SpeakSharp', 'Privacy']), false);
  assert.throws(() => portalCanChangeBilling(null), code('old_portal_unreadable'));
  const link = 'https://billing.stripe.com/p/session/test_abc';
  // Both shapes Stripe has documented are the issued link, whole: its secret is what the later attempt opens (run 52349139551).
  for (const issued of [link, 'https://billing.stripe.com/p/session?secret=test_abc', 'https://billing.stripe.com/p/session?secret=test_alive_x'])
    assert.equal(issuedPortalLink(issued), issued);
  for (const [other, reason] of [['', 'portal_link_unreadable'], ['https://billing.stripe.example/p/session/test_abc', 'portal_link_not_stripe'],
    ['https://billing.stripe.com/p/session/live_abc', 'portal_link_is_live'], ['https://billing.stripe.com/p/session?secret=live_abc', 'portal_link_is_live'],
    ['https://billing.stripe.com/p/login/test_abc', 'portal_link_not_a_session'], ['https://billing.stripe.com/p/sessions', 'portal_link_not_a_session']])
    assert.throws(() => issuedPortalLink(other), code(reason));
  assert.match(oldPortalClass({ status: 200, url: 'https://billing.stripe.com/p/session?secret=test_abc', page: null, controls: null }), /_page_session_/);
  const answer = { status: 200, url: link, page: oldPortalFacts({ innerText: 'This billing session has expired. Return to the site to start again.' }), controls: ['Return to site'] };
  assert.equal(assertOldPortalRefused(answer), 'said_over');
  // A plain refusal is accepted as a refusal only, never as Stripe saying the link is over.
  assert.equal(assertOldPortalRefused({ ...answer, status: 404, page: oldPortalFacts({ innerText: 'Something went wrong here' }) }), 'refused');
  for (const status of [null, 408, 429, 500, 503]) assert.throws(() => assertOldPortalRefused({ ...answer, status }), code('old_portal_outage_status_[a-z0-9_]+'));
  for (const page of [null, oldPortalFacts({ innerText: null }), oldPortalFacts({ innerText: '  \n ' })]) assert.throws(() => assertOldPortalRefused({ ...answer, page }), code('old_portal_unreadable_status_[a-z0-9_]+'));
  assert.throws(() => assertOldPortalRefused({ ...answer, controls: null }), code('old_portal_unreadable_status_[a-z0-9_]+'));
  // A readable page with no control but no ending either: absence of a button is not Stripe's answer.
  assert.throws(() => assertOldPortalRefused({ ...answer, page: oldPortalFacts({ innerText: 'SpeakSharp partners with Stripe for simplified billing.' }), controls: [] }), code('old_portal_not_refused_status_[a-z0-9_]+'));
  assert.throws(() => assertOldPortalRefused({ ...answer, controls: ['Cancel subscription'] }), code('old_portal_still_offers_changes'));
  assert.throws(() => assertOldPortalRefused({ ...answer, url: 'https://example.test/' }), code('old_portal_left_stripe_status_[a-z0-9_]+'));
  // An unproven page is named by its status and fixed words only, in a form the receipt keeps; its text and address never leave the test.
  const unknown = { status: 200, url: `${link}?secret=abc`, page: oldPortalFacts({ innerText: 'Hello Pat Example, please Log in with your email pat@example.test' }), controls: [] };
  assert.equal(oldPortalClass(unknown), 'status_200_page_session_words_login_email');
  assert.equal(oldPortalClass({ status: null, url: 'about:blank', page: null, controls: null }), 'status_none_page_elsewhere_words_none');
  const failure = (() => { try { assertOldPortalRefused(unknown); return null; } catch (error) { return error; } })();
  assert.equal(safeFailureReason(failure), 'old_portal_not_refused_status_200_page_session_words_login_email');
  // What leaves the page holds no page text at all, only the two facts and known words.
  assert.deepEqual(oldPortalFacts({ innerText: 'Hello Pat Example, this billing session has expired.' }), { readable: true, ended: true, words: ['expired'] });
});

test('off the disposable local stack the journey is refused before any account or Checkout exists', async () => {
  const spec = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
  const start = spec.indexOf('  async run(): Promise<void> {'); const stop = spec.indexOf('    this.stage = this.journey;', start);
  assert.ok(start > 0 && stop > start);
  const body = ts.transpile(`(async function (this: any) {${spec.slice(start + '  async run(): Promise<void> {'.length, stop)}})`, { target: ts.ScriptTarget.ES2022 });
  const drive = async (useLocalStack: boolean, journey: string) => {
    const called: string[] = [];
    const requireFact = (value: unknown, name: string) => { if (!value) throw new Error(`BILLING_JOURNEY:${name}`); };
    const run = new Function('useLocalStack', 'runnerPreflight', 'env', 'requireFact', 'ROLLBACK_REHEARSAL_JOURNEYS', `return ${body}`)(
      useLocalStack, async () => { called.push('preflight'); }, {}, requireFact, []) as (this: unknown) => Promise<void>;
    const error = await run.call({ journey, setup: async () => { called.push('setup'); }, checkout: async () => { called.push('checkout'); },
      stallPastTimeout: async () => undefined }).then(() => null, (e: Error) => e.message);
    return { called, error };
  };
  assert.deepEqual(await drive(false, 'paid_account_deletion'), { called: [], error: 'BILLING_JOURNEY:paid_deletion_local_stack_only' });
  assert.deepEqual(await drive(true, 'paid_account_deletion'), { called: ['preflight', 'setup', 'checkout'], error: null });
  assert.deepEqual(await drive(false, 'conversion'), { called: ['setup', 'checkout'], error: null });
});

test('SpeakSharp stays in one tab, the app\'s billing link is first opened in the other one, and a billing-page failure is kept without stopping the deletion (runs 52343691764, 52349139551 and 52383567029)', async () => {
  const spec = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
  const head = '  async deletedWhilePaying(): Promise<void> {'; const start = spec.indexOf(head);
  const stop = spec.indexOf('    const ownDeletionLink = await this.deletionLinkFromInbox();', start);
  assert.ok(start > 0 && stop > start);
  const body = ts.transpile(`(async function (this: any) {${spec.slice(start + head.length, stop)}})`, { target: ts.ScriptTarget.ES2022 });
  // Stripe's current link, and the different address its page settles on: only the first is what the app was issued.
  const app = 'http://localhost:5173'; const link = 'https://billing.stripe.com/p/session?secret=test_abc'; const landed = 'https://billing.stripe.com/p/session';
  const drive = async (missing: string | null) => {
    const tabs: { address: string }[] = []; const steps: string[] = []; const opened: string[] = []; const noted: string[] = []; let asked: (request: unknown) => void = () => undefined;
    // As SingleBrowserInstance: a second SpeakSharp tab shows none of the app's controls while another one is open.
    let appTab: unknown = null;
    const context = { newPage: async () => { if (missing === 'new tab') throw new Error('Target closed'); return tab(); } };
    const tab = () => {
      const page = { address: 'about:blank', url: () => missing === 'Stripe page' && page.address === link ? 'https://example.test/p/session' : page.address, context: () => context,
        goto: async (to: string) => { if (missing === to) throw new Error('navigation failed'); page.address = to; if (to === link) opened.push(page === appTab ? 'app tab' : 'other tab'); },
        stopped: null as null | ((url: URL) => boolean),
        route: async (match: (url: URL) => boolean) => { page.stopped = match; }, unroute: async () => { page.stopped = null; },
        control: (name: string, stripe: boolean) => {
          const here = stripe ? page.address === link : page.address.startsWith(app) && tabs.filter(t => t.address.startsWith(app)).length === 1;
          const act = async () => { if (!here || missing === name) throw new Error('Timeout 120000ms exceeded.'); };
          const found = { click: async () => { await act(); if (name === 'Cancel membership') { asked({ url: () => link, isNavigationRequest: () => true }); if (!page.stopped?.(new URL(link))) { page.address = landed; opened.push('app tab'); } } if (name === 'account-delete-link') page.address = `${app}/account/delete`; },
            waitFor: act, first: () => found, or: () => found };
          return found;
        },
        getByRole: (_role: string, options: { name: string | RegExp }) => page.control(String(options.name), options.name instanceof RegExp),
        getByTestId: (id: string) => page.control(id, false), getByText: () => ({}),
        waitForRequest: (match: (request: unknown) => boolean) => new Promise<{ url(): string }>(done => { asked = request => { if (match(request)) done(request as { url(): string }); }; }),
        waitForURL: async (match: (url: URL) => boolean) => { if (!match(new URL(page.address))) throw new Error('Timeout'); },
        locator: () => ({ allInnerTexts: async () => page.address === link ? missing === 'Stripe control' ? ['Return to SpeakSharp'] : ['Update subscription'] : [],
          evaluate: async (read: typeof oldPortalFacts) => read({ innerText: 'Pat Example, sign in to manage billing' }) }) };
      tabs.push(page); return page;
    };
    const rows = { select: () => ({ eq: async () => ({ data: [{ id: 'take' }], error: null }) }) };
    const run = new Function('requireFact', 'assertTakeReadable', 'issuedPortalLink', 'portalCanChangeBilling', 'oldPortalClass', 'oldPortalFacts', 'portalControlWords', 'assertStripeBillingPage', 'sideChecks', 'safeFailureReason', 'expect', `return ${body}`)(
      (value: unknown, name: string) => { if (!value) throw new Error(`BILLING_JOURNEY:${name}`); }, () => undefined, issuedPortalLink, portalCanChangeBilling,
      oldPortalClass, oldPortalFacts, portalControlWords, assertStripeBillingPage, sideChecks, safeFailureReason,
      () => ({ toBeVisible: async () => undefined })) as (this: unknown) => Promise<void>;
    const page = tab(); appTab = page; page.address = `${app}/session`;
    const error = await run.call({ page, targets: { app }, admin: { from: () => rows }, savedSession: 'take', record: async () => undefined, history: async () => [],
      steps: { add: (step: string) => steps.push(step) }, checkpoint: (name: string) => noted.push(name),
      poll: async (read: () => Promise<unknown>, accepts: (value: unknown) => boolean, name: string) => { if (!accepts(await read())) throw new Error(`BILLING_JOURNEY:${name}`); } }).then(() => null, (e: Error) => e);
    return { reason: error && safeFailureReason(error), steps, opened, noted, caught: page.stopped !== null, inApp: tabs.filter(t => t.address.startsWith(app)).length };
  };
  // Any control that changes billing will do, not one exact label, and the app's tab never leaves SpeakSharp.
  assert.deepEqual(await drive(null), { reason: null, steps: ['take_saved', 'portal_opened'], opened: ['other tab'], noted: ['portal_offers_update', 'deletion_email_requested'], caught: false, inApp: 1 });
  // A billing-page failure is named and kept, and the deletion email is still asked for.
  for (const [missing, reason] of [['new tab', 'portal_tab_not_opened'], ['Cancel membership', 'cancel_membership_unavailable'], [link, 'portal_not_opened'],
    ['Stripe control', 'portal_not_actionable_before_deletion_status_none_page_session_words_signin_controls_1_return'],
    ['Stripe page', 'portal_before_deletion_not_stripe_status_none_page_elsewhere_words_signin']]) {
    const got = await drive(missing);
    assert.deepEqual({ reason: got.reason, caught: got.caught, noted: got.noted, steps: got.steps }, { reason: null, caught: false, noted: [reason, 'deletion_email_requested'], steps: ['take_saved'] }, missing);
  }
  for (const [missing, reason] of [['account-delete-link', 'delete_account_link_unavailable'],
    ['Email me a verification link', 'deletion_email_button_unavailable']]) assert.equal((await drive(missing)).reason, reason, missing);
  // No bare page action is left anywhere in the journey up to the server's answer: one would end as `unclassified_step_failure`.
  const all = spec.slice(start, spec.indexOf("requireFact(finished === 'deleted'", start));
  assert.deepEqual(all.match(/await (?:this\.page|portal|complete|check)\.[^\n]*/g) ?? [],
    all.match(/await (?:this\.page|portal|complete|check)\.[^\n]*\.catch\([^\n]*/g) ?? []);
});

test('the page that was already open is judged on its own: over, or its own Cancel definitely refused; anything else proves nothing', async () => {
  type Shown = { url?: string; text?: string; controls?: string[] | null };
  const drive = async (first: Shown, then: Shown & { asks?: ('none' | 'ready' | 'unresolved')[]; direct?: boolean; miss?: 'cancel' | 'confirm'; answers?: number[] } = {}) => {
    const pressed: string[] = []; const asks = [...then.asks ?? []];
    const press = (name: 'cancel' | 'confirm') => async () => { if (then.miss === name) throw new Error('Timeout 15000ms exceeded.'); pressed.push(name); };
    const outcome = await tryStillOpenPage({ pressCancel: press('cancel'), pressConfirm: press('confirm'), confirmation: async () => asks.shift() ?? 'none', answers: async () => then.answers ?? [], onCancelPage: () => then.direct ?? false,
      seen: async () => { const at = pressed.length ? then : first; return { status: null, url: at.url ?? 'https://billing.stripe.com/p/session', controls: at.controls === undefined ? [] : at.controls, page: oldPortalFacts({ innerText: at.text ?? 'Your plan with SpeakSharp' }) }; } })
      .catch(error => safeFailureReason(error));
    return [outcome, ...pressed];
  };
  const over = 'This billing session has expired. Return to the site.'; const plan = { controls: ['Cancel subscription', 'Update subscription'] };
  assert.deepEqual(await drive({ text: over, controls: ['Return to site'] }), ['said_over']);
  assert.deepEqual(await drive(plan, { text: over }), ['over_after_cancel', 'cancel']);
  assert.deepEqual(await drive(plan, { text: over, asks: ['ready'] }), ['over_after_cancel', 'cancel', 'confirm']);
  assert.deepEqual(await drive(plan, { ...plan, asks: ['ready'], answers: [404] }), ['cancel_refused', 'cancel', 'confirm']);
  assert.deepEqual(await drive(plan, { text: 'Something went wrong', answers: [401] }), ['cancel_refused', 'cancel']);
  // The same words and controls anywhere but Stripe's own readable page are never credited, before the press or after it.
  const elsewhere = 'https://billing.stripe.com.example.test/p/session';
  assert.deepEqual(await drive({ ...plan, url: elsewhere }, { text: over }), ['old_page_not_stripe_status_none_page_elsewhere_words_none']);
  assert.deepEqual(await drive({ url: 'http://localhost:4173/account', text: over }), ['old_page_not_stripe_status_none_page_elsewhere_words_expired']);
  assert.deepEqual(await drive(plan, { url: elsewhere, text: over, answers: [404] }), ['old_page_after_cancel_not_stripe_status_none_page_elsewhere_words_expired', 'cancel']);
  assert.deepEqual(await drive({ text: '', controls: ['Cancel subscription'] }), ['old_page_unreadable_status_none_page_session_words_none']);
  assert.deepEqual(await drive({ text: over, controls: null }), ['old_page_unreadable_status_none_page_session_words_expired']);
  // A press that missed, a confirmation left open, or a landed press with no definite answer is not a refusal.
  assert.deepEqual(await drive(plan, { miss: 'cancel' }), ['old_page_cancel_not_pressed']);
  assert.deepEqual(await drive(plan, { asks: ['ready'], miss: 'confirm' }), ['old_page_confirm_not_pressed', 'cancel']);
  assert.deepEqual(await drive(plan, { text: over, asks: ['unresolved'], answers: [404] }), ['old_page_confirmation_unresolved', 'cancel']);
  assert.deepEqual(await drive(plan, { text: over, asks: ['ready', 'unresolved'], answers: [404] }), ['old_page_confirmation_unresolved', 'cancel', 'confirm']);
  const unsettled = (how: string, answers: string) => `old_page_cancel_unsettled_${how}_answers_${answers}_status_none_page_session_words_none`;
  assert.deepEqual(await drive(plan, plan), [unsettled('unconfirmed', 'none'), 'cancel']);
  assert.deepEqual(await drive(plan, { ...plan, answers: [404] }), [unsettled('unconfirmed', '404'), 'cancel']);
  // On Stripe's own cancellation page the press is the confirmation, so its refusal counts though the button is still shown.
  assert.deepEqual(await drive(plan, { ...plan, direct: true, answers: [404] }), ['cancel_refused', 'cancel']);
  for (const answers of [[], [200], [404, 200], [500], [429], [0]]) {
    assert.deepEqual(await drive(plan, { ...plan, direct: true, answers }), [unsettled('direct', answers.join('_') || 'none'), 'cancel']);
  }
  for (const answers of [[200], [404, 200], [500], [429], [0]]) {
    assert.deepEqual(await drive(plan, { asks: ['ready'], answers }), [unsettled('confirmed', answers.join('_')), 'cancel', 'confirm']);
  }
  // A page that only offers other changes was never tried.
  assert.deepEqual(await drive({ controls: ['Update subscription'] }), ['old_page_untried_controls_update']);
  assert.deepEqual(await drive({ text: over, controls: ['Resume plan', 'Add payment method'] }), ['old_page_untried_controls_resume_add']);
  assert.deepEqual(await drive({}), ['old_page_not_over_status_none_page_session_words_none']);
  assert.equal(portalControlWords(['Cancel subscription', 'Update Pat Example']), 'cancel_update');
  // The longest reason a billing-page stop can give still prints whole in the progress line (run 52389503652 printed `invalid`).
  assert.doesNotMatch(progressLine('checkpoint', 'portal_not_actionable_before_deletion_status_200_page_session_words_none_controls_9_manage_view_details_invoice_return_terms', 0), /=invalid/);
  assert.equal(portalControlWords(null), 'unread'); assert.equal(portalControlWords(['Return to Pat Example']), 'return'); assert.equal(portalControlWords(['Pat Example']), 'none');
});

test('after the deletion each fact is read on its own: one failure hides no other, never adds its own step, and always fails the run', async () => {
  const spec = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
  const from = spec.indexOf("    requireFact(finished === 'deleted'"); const to = spec.indexOf('\n  }\n', from);
  assert.ok(from > 0 && to > from);
  const names = ['requireFact', 'assertBillingSettled', 'assertBillingSettledBeforeCustomerDeletion', 'assertProviderEffectsAreTheApps', 'authPresence', 'signInOutcome', 'assertBillingRefused',
    'billingState', 'tryStillOpenPage', 'assertOldPortalRefused', 'execFileSync', 'localDbUrl', 'closureJournalSql', 'createClient', 'sleep', 'env', 'MONEY_EVENTS', 'moneyEventIds', 'assertNoNewMoney', 'finished', 'old', 'side', 'savedTakes', 'seen'];
  const body = ts.transpile(`(async function (this: any) {${spec.slice(from, to)}})`, { target: ts.ScriptTarget.ES2022 });
  const drive = async (fault: string | null, finished = 'deleted') => {
    const steps: string[] = []; const noted: string[] = []; const read: string[] = []; const fail = (name: string) => { if (fault === name) throw new Error(`BILLING_JOURNEY:${name}`); };
    const side = sideChecks(error => noted.push(safeFailureReason(error)));
    // The page as Stripe may show it: Cancel, then a confirmation on a page of its own whose request Stripe answers.
    let reopened = false; let at = '/p/session/one'; let clicks = 0; let hear: ((request: unknown) => void) | null = null;
    const button = { first: () => button, or: () => button, isVisible: async () => true, click: async () => {
      if (fault === 'missed press') throw new Error('Timeout');
      clicks += 1; if (fault !== 'same page') at = '/p/session/one/cancel';
      const status = fault === 'cancel accepted' ? 200 : 404;
      if (clicks === 2) hear?.({ method: () => 'POST', url: () => 'https://billing.stripe.com/v1/cancel', response: async () => ({ status: () => status }) });
    } };
    const none = { first: () => none, isVisible: async () => false, getByRole: () => none };
    const portal = { goto: async () => { if (fault && ['missed press', 'same page', 'cancel accepted'].includes(fault)) steps.push('(link still opened again)'); reopened = true; return fault?.startsWith('link unanswered') ? null : { status: () => 200 }; },
      url: () => `https://billing.stripe.com${at}`, getByRole: (role: string) => role === 'dialog' ? none : button,
      on: (_: string, listen: (request: unknown) => void) => { hear = listen; }, off: () => { hear = null; } };
    const shown = async () => ({ status: null, url: portal.url(), controls: ['Cancel subscription'], page: oldPortalFacts({ innerText: 'Your plan with SpeakSharp' }) });
    const stubs = [(value: unknown, name: string) => { if (!value) throw new Error(`BILLING_JOURNEY:${name}`); }, () => fail('customer_not_deleted'), () => { fail('deletion_journal_out_of_order'); return 'closure'; },
      () => fail('subscription_end_unnamed'), () => fault === 'account remains' ? 'present' : 'absent', () => fault === 'signs in' ? 'signed_in' : 'refused', () => fail('deleted_account_portal_not_refused'),
      () => reopened && fault === 'page unsettled and billing changed' ? 'changed' : 'settled', tryStillOpenPage, () => { fail('old_portal_not_refused'); if (fault === 'page unsettled and billing changed' || fault?.startsWith('link unanswered')) throw new Error('BILLING_JOURNEY:old_portal_not_refused'); return 'refused'; }, () => { if (fault === 'no journal') throw new Error('psql'); return ''; }, () => '', () => '',
      () => ({ auth: { signInWithPassword: async () => ({ data: null, error: null }) } }), async () => undefined, {}, MONEY_EVENTS, moneyEventIds, assertNoNewMoney, finished, fault === 'page never opened' ? null : { portal, issued: 'https://billing.stripe.com/p/session' },
      side, async () => fault === 'take remains' ? 1 : 0, shown];
    const run = new Function(...names, `return ${body}`)(...stubs) as (this: unknown) => Promise<void>;
    const error = await run.call({ stripe: async () => ({}), poll: async (read: () => Promise<unknown>) => read(), eventsOf: async (type: string) => {
        read.push(type);
        const charged = reopened && ['link charged', 'link unanswered and charged'].includes(fault ?? '') && type === 'charge.succeeded';
        return [{ id: `evt_${type.split('.').join('_')}` }, ...(charged ? [{ id: 'evt_new' }] : [])];
      }, checkpoint: () => undefined,
      steps: { add: (step: string) => steps.push(step) }, admin: { auth: { admin: { getUserById: async () => ({}) } }, rpc: async () => ({ data: true, error: null }) },
      member: { functions: { invoke: async () => ({ error: null, data: {} }) } }, targets: { api: '' } }).then(() => null, (e: Error) => safeFailureReason(e));
    return { error, steps, noted, read };
  };
  const all = ['customer_deleted', 'subscription_ended_first', 'account_deleted', 'take_removed', 'sign_in_refused', 'no_new_billing', 'old_link_changed_nothing', 'old_portal_powerless'];
  const clean = await drive(null);
  assert.deepEqual({ ...clean, read: null }, { error: null, steps: all, noted: [], read: null });
  // Both readings, before and after the link is opened again, cover every kind of money record.
  for (const type of MONEY_EVENTS) assert.equal(clean.read.filter(seen => seen === type).length, 2, type);
  const without = (...lost: string[]) => all.filter(step => !lost.includes(step));
  for (const [fault, reason, steps] of [
    ['no journal', 'deletion_journal_unreadable', without('subscription_ended_first')], ['deletion_journal_out_of_order', 'deletion_journal_out_of_order', without('subscription_ended_first')],
    ['subscription_end_unnamed', 'subscription_end_unnamed', without('subscription_ended_first')], ['take remains', 'saved_take_remains', without('take_removed')],
    ['signs in', 'deleted_account_signed_in', without('sign_in_refused')], ['deleted_account_portal_not_refused', 'deleted_account_portal_not_refused', without('no_new_billing')],
    ['account remains', 'auth_user_not_deleted', without('account_deleted', 'no_new_billing', 'old_link_changed_nothing', 'old_portal_powerless')],
    ['old_portal_not_refused', 'old_portal_not_refused', without('old_portal_powerless')], ['page never opened', 'old_page_never_opened', without('old_link_changed_nothing', 'old_portal_powerless')],
    // The reopened page settles nothing, yet Stripe's records are still read: a change is named, and an unanswered link earns no credit.
    ['page unsettled and billing changed', 'old_portal_not_refused', without('old_link_changed_nothing', 'old_portal_powerless')],
    ['link unanswered', 'old_portal_not_refused', without('old_link_changed_nothing', 'old_portal_powerless')],
    ['link charged', 'old_link_new_charge_or_invoice', without('old_link_changed_nothing', 'old_portal_powerless')],
    ['link unanswered and charged', 'old_portal_not_refused', without('old_link_changed_nothing', 'old_portal_powerless')],
    // The link opened again is refused, but the page that was already open was never really tried: no credit.
    ['missed press', 'old_page_cancel_not_pressed', [...without('old_link_changed_nothing', 'old_portal_powerless'), '(link still opened again)', 'old_link_changed_nothing']],
    // The button already pressed, still on its own page, is never taken for a confirmation, and an accepted cancellation is no refusal.
    ['same page', 'old_page_cancel_unsettled_unconfirmed_answers_none_status_none_page_session_words_none', [...without('old_link_changed_nothing', 'old_portal_powerless'), '(link still opened again)', 'old_link_changed_nothing']],
    ['cancel accepted', 'old_page_cancel_unsettled_confirmed_answers_200_status_none_page_session_words_none', [...without('old_link_changed_nothing', 'old_portal_powerless'), '(link still opened again)', 'old_link_changed_nothing']]] as const) {
    const got = await drive(fault);
    assert.deepEqual({ error: got.error, first: got.noted[0], steps: got.steps }, { error: reason, first: reason, steps }, fault);
    if (fault === 'page unsettled and billing changed') assert.ok(got.noted.includes('old_portal_changed_billing'));
    if (fault === 'link unanswered') assert.ok(got.noted.includes('old_link_never_answered'));
    if (fault === 'link unanswered and charged') assert.ok(got.noted.includes('old_link_new_charge_or_invoice'));
  }
  // The server's own answer is still required before any of it.
  assert.deepEqual(await drive(null, 'stopped'), { error: 'deletion_ended_stopped', steps: [], noted: [], read: [] });
});

test('a failed side check never stops what follows, and always fails the run at the end with its first reason', async () => {
  const noted: unknown[] = []; const side = sideChecks(error => noted.push(error)); const ran: string[] = [];
  await side.check(async () => { ran.push('ok'); });
  assert.doesNotThrow(() => side.settle());
  const [first, second] = [new Error('BILLING_JOURNEY:first'), new Error('BILLING_JOURNEY:second')];
  await side.check(async () => { throw first; });
  await side.check(async () => { ran.push('after'); throw second; });
  assert.deepEqual({ ran, noted }, { ran: ['ok', 'after'], noted: [first, second] });
  assert.throws(() => side.settle(), error => error === first);
});

test('one new charge, payment or invoice is seen, and an unreadable record is never "none"', () => {
  assert.deepEqual(moneyEventIds([{ id: 'evt_1' }, { id: 'evt_2' }]), ['evt_1', 'evt_2']);
  for (const bad of [[{}], [null], [{ id: 'evt_1' }, { id: 7 }], [{ id: 'ch_1' }]]) assert.throws(() => moneyEventIds(bad), code('money_events_unreadable'));
  assert.doesNotThrow(() => assertNoNewMoney(['evt_1', 'evt_2'], ['evt_2', 'evt_1']));
  assert.throws(() => assertNoNewMoney(['evt_1'], ['evt_1', 'evt_2']), code('old_link_new_charge_or_invoice'));
});

test('billing is settled, and any change made afterwards is seen', () => {
  const sub = { id: 'sub_1', status: 'canceled', canceled_at: 5, ended_at: 5, cancel_at_period_end: false, default_payment_method: null, latest_invoice: 'in_1' };
  const gone = { id: 'cus_1', deleted: true };
  assert.doesNotThrow(() => assertBillingSettled(sub, gone));
  assert.throws(() => assertBillingSettled({ ...sub, status: 'active' }, gone), code('subscription_not_ended'));
  assert.throws(() => assertBillingSettled(sub, { id: 'cus_1' }), code('customer_not_deleted'));
  assert.equal(billingState(sub, gone), billingState({ ...sub }, { ...gone }));
  for (const changed of [{ status: 'active' }, { cancel_at_period_end: true }, { latest_invoice: 'in_2' }, { default_payment_method: 'pm_1' }]) {
    assert.notEqual(billingState({ ...sub, ...changed }, gone), billingState(sub, gone));
  }
  assert.throws(() => billingState({}, gone), code('billing_state_unreadable'));
});

test('a deleted account is refused billing by the server, never by an outage', () => {
  for (const status of [401, 403, 404, 409]) assert.doesNotThrow(() => assertBillingRefused(status, { error: 'x' }, 'portal'));
  for (const status of [null, 200, 408, 429, 500, 503]) assert.throws(() => assertBillingRefused(status, {}, 'portal'), code('deleted_account_portal_not_refused'));
  assert.throws(() => assertBillingRefused(403, { checkoutUrl: 'https://example.test' }, 'checkout'), code('deleted_account_got_checkout'));
});

test('the journey is dispatched on its own: in no runner mode, never in the nightly, and only it can enable deletion with payments on', () => {
  assert.deepEqual([...RELEASE_PROOF_JOURNEYS], ['paid_account_deletion']);
  assert.ok(LOCAL_STACK_JOURNEYS.includes('paid_account_deletion'));
  assert.ok(!(RUNNER_JOURNEYS as readonly string[]).includes('paid_account_deletion'));
  assert.deepEqual(PHASES.find(phase => phase.id === 'paid_account_deletion')!.modes, []);
  for (const mode of MODES) assert.ok(planRun(mode).phases.every(phase => phase.id !== 'paid_account_deletion'), mode);
  const spec = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
  assert.match(spec, /^if \(env\.JOURNEY === 'paid_account_deletion'\) journeyTest\('paid_account_deletion'\);$/m);
  for (const step of REQUIRED_STEPS.paid_account_deletion) assert.ok(spec.includes(`steps.add('${step}')`), step);
  const steps = parse(readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8')).jobs.journey.steps as { name?: string; if?: string; run?: string }[];
  const only = "${{ inputs.nightly_sandbox_scope == '' && inputs.journey == 'paid_account_deletion' }}";
  const at = (name: string) => { const i = steps.findIndex(step => step.name === name); assert.ok(i >= 0, name); return i; };
  const order = ['Paid deletion proof: local sign-in links and inbox for this stack only', 'Start the disposable local Supabase stack (migrations from this commit)',
    'Paid deletion proof: propose deletion on this stack only', "Serve this commit's Edge functions locally",
    "Paid deletion proof: confirm through this stack's served worker", 'Run the billing journey against the local stack'].map(at);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  for (const i of [order[0], order[2], order[4]]) assert.equal(steps[i].if, only);
  assert.match(steps[order[2]].run!, /prepare --payments on /);
  assert.equal(steps.filter(step => /accountDeletionLocalStack/.test(step.run ?? '')).length, 2);
});
