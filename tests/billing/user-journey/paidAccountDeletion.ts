/**
 * The paid-account deletion proof (`paid_account_deletion`), pure parts only: what Stripe's own test-mode records must show after a
 * paying account deletes itself, and what a billing page opened BEFORE the deletion must no longer be able to do.
 * Nothing here calls anything; every failure is a fixed code, never a provider value.
 */
import { requireFact } from './contract';

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

/** Billing-page controls that change something: a cancellation, a restart, a plan, a card or a payment. */
export const PORTAL_CONTROL = /\b(cancel|renew|resume|restart|reactivate|update|change|add payment method|pay)\b/i;
/** Whether any visible control on the page could change billing. An unreadable page is never "no control". */
export function portalCanChangeBilling(labels: readonly string[] | null): boolean {
  requireFact(labels !== null, 'old_portal_unreadable');
  return labels.some(label => PORTAL_CONTROL.test(label));
}

/**
 * The billing link the app sent this account to; the only address the after-deletion attempt may open. Stripe does not promise the
 * link's shape: it was `/p/session/test_…` and is now documented as `/p/session?secret=test_…` (run 52349139551 stopped on that).
 * So the shape is not the proof of test mode, which Stripe's own records give; a link that names live mode is still refused.
 */
export function issuedPortalLink(raw: string): string {
  let url: URL; try { url = new URL(raw); } catch { throw new Error('BILLING_JOURNEY:portal_link_unreadable'); }
  requireFact(url.origin === 'https://billing.stripe.com', 'portal_link_not_stripe');
  requireFact(!/[/=]live_/.test(`${url.pathname}${url.search}`), 'portal_link_is_live');
  requireFact(/^\/p\/session(\/|$)/.test(url.pathname), 'portal_link_not_a_session');
  return url.toString();
}

/** What the reopened page says, as fixed facts only: whether it is readable, whether it says the link is over, and known words. */
export type OldPortalFacts = { readable: boolean; ended: boolean; words: string[] };
/**
 * Runs INSIDE the page, on its body, so the billing page's own text never reaches the test, a log or a receipt. Self-contained:
 * the browser gets this function alone.
 */
export function oldPortalFacts(body: { innerText?: string | null }): OldPortalFacts {
  const text = (body.innerText ?? '').trim();
  return {
    readable: text.length >= 10,
    ended: /\b(session|link|page|portal)\b[^.!?]{0,80}\b(expired|no longer (valid|available|active|exists)|(is|was) (invalid|not found))\b/i.test(text)
      || /\b(customer|account)\b[^.!?]{0,80}\b(deleted|no longer exists|(could not|cannot|can't) be found|not found)\b/i.test(text),
    words: ['expired', 'invalid', 'deleted', 'found', 'error', 'wrong', 'log in', 'sign in', 'email'].filter(word => text.toLowerCase().includes(word)),
  };
}

/** What opening the issued link again answered: the document's status, where it ended, those facts and its visible controls. */
export type OldPortalAnswer = { status: number | null; url: string; page: OldPortalFacts | null; controls: readonly string[] | null };
/**
 * What an unproven page was, in fixed words only, so the one run can be diagnosed without its text or address: the document status,
 * the kind of Stripe page it ended on, and which of the known words it carries.
 */
export function oldPortalClass(answer: OldPortalAnswer): string {
  let kind = 'elsewhere';
  try {
    const url = new URL(answer.url);
    if (url.origin === 'https://billing.stripe.com') kind = /^\/p\/session(\/|$)/.test(url.pathname) ? 'session' : url.pathname.startsWith('/p/login') ? 'login' : 'other';
  } catch { kind = 'unknown'; }
  const words = (answer.page?.words ?? []).join('_').replaceAll(' ', '');
  return `status_${Number.isInteger(answer.status) ? answer.status : 'none'}_page_${kind}_words_${words || 'none'}`;
}

/** What a page's controls are for, in fixed words only, so a page without the expected Cancel can be told from an empty one (run 52389503652 kept only a count). */
export function portalControlWords(controls: readonly string[] | null): string {
  if (controls === null) return 'unread';
  const text = controls.join('\n').toLowerCase();
  return ['cancel', 'renew', 'resume', 'restart', 'reactivate', 'update', 'change', 'add', 'pay', 'manage', 'view', 'details', 'edit', 'invoice', 'return', 'continue', 'accept', 'terms'].filter(word => new RegExp(`\\b${word}\\b`).test(text)).join('_') || 'none';
}

/** A page counts only when it is Stripe's own billing page and can be read: a look-alike control anywhere else proves nothing. */
export function assertStripeBillingPage(answer: OldPortalAnswer, code: string): asserts answer is OldPortalAnswer & { page: OldPortalFacts; controls: readonly string[] } {
  let origin: string | null = null; try { origin = new URL(answer.url).origin; } catch { /* judged below */ }
  requireFact(origin === 'https://billing.stripe.com', `${code}_not_stripe_${oldPortalClass(answer)}`);
  requireFact(answer.page?.readable && answer.controls !== null, `${code}_unreadable_${oldPortalClass(answer)}`);
}

/** A definite client error: the request was understood and refused. An outage, a rate limit or no answer is not. */
const REFUSED = [400, 401, 403, 404, 410];

/**
 * What this proof does to a page, one action each. A press that does not land must reject. `confirmation` tells Stripe's own
 * confirmation (a dialog, or a page of its own) from the button already pressed; `unresolved` is a dialog this proof cannot complete.
 * `answers` is the status of every request to change something that the page sent to Stripe since the last press (0: never answered).
 */
export type StillOpenPage = { seen(): Promise<OldPortalAnswer>; pressCancel(): Promise<unknown>; confirmation(): Promise<'none' | 'ready' | 'unresolved'>;
  pressConfirm(): Promise<unknown>; answers(): Promise<readonly number[]>;
  /** Whether Cancel is pressed on Stripe's own cancellation page, where that press is itself the confirmation. */
  onCancelPage(): boolean };
/**
 * The billing page that was open before the deletion, judged as it stands and before its link is opened again. It must be Stripe's own
 * readable page. It holds only if it says it is over and offers no change, or if its own Cancel was pressed (and Stripe's confirmation,
 * when it asks for one) and that ended in a definite answer: the page then says it is over, or Stripe refused every change it asked for.
 * The caller also reads that nothing changed at Stripe. A page that only offers other changes, a press that missed, a confirmation left
 * open, or a press with no definite answer proves nothing and fails here.
 */
export async function tryStillOpenPage(page: StillOpenPage): Promise<'said_over' | 'over_after_cancel' | 'cancel_refused'> {
  const land = async (press: () => Promise<unknown>, code: string) => { try { await press(); } catch { throw new Error(`BILLING_JOURNEY:${code}`); } };
  const before = await page.seen();
  assertStripeBillingPage(before, 'old_page');
  if (!before.controls.some(label => /\bcancel (plan|subscription)\b/i.test(label))) {
    requireFact(!portalCanChangeBilling(before.controls), `old_page_untried_controls_${portalControlWords(before.controls)}`);
    requireFact(before.page.ended, `old_page_not_over_${oldPortalClass(before)}`);
    return 'said_over';
  }
  const direct = page.onCancelPage();
  await land(page.pressCancel, 'old_page_cancel_not_pressed');
  const asked = await page.confirmation();
  requireFact(asked !== 'unresolved', 'old_page_confirmation_unresolved');
  if (asked === 'ready') {
    await land(page.pressConfirm, 'old_page_confirm_not_pressed');
    requireFact(await page.confirmation() !== 'unresolved', 'old_page_confirmation_unresolved');
  }
  const answers = await page.answers();
  const after = await page.seen();
  assertStripeBillingPage(after, 'old_page_after_cancel');
  const offers = portalCanChangeBilling(after.controls);
  if (after.page.ended && !offers) return 'over_after_cancel';
  // Unless Cancel was confirmed, or pressed on the cancellation page itself, a refusal counts only if nothing is left to change.
  requireFact(answers.length > 0 && answers.every(status => REFUSED.includes(status)) && (asked === 'ready' || direct || !offers),
    `old_page_cancel_unsettled_${asked === 'ready' ? 'confirmed' : direct ? 'direct' : 'unconfirmed'}_answers_${answers.slice(0, 4).join('_') || 'none'}_${oldPortalClass(after)}`);
  return 'cancel_refused';
}

/**
 * Checks beside the deletion itself. Each one that fails is named at once and still fails the run at the end, but it never stops the
 * deletion from being tried, or hides another fact read after it: run 52383567029 stopped on a billing-page check, so a paid deletion had still never been attempted.
 */
export function sideChecks(note: (error: unknown) => void) {
  const failed: unknown[] = [];
  return {
    check: async (run: () => Promise<void>): Promise<void> => { try { await run(); } catch (error) { failed.push(error); note(error); } },
    settle: (): void => { if (failed.length) throw failed[0]; },
  };
}

/**
 * What the issued link showed when it was opened again: a note, never the proof. Stripe documents no wording, status or lifetime for a
 * portal page after its customer is deleted (runs 52394282675 and 52442596267 stopped on that wording); what it does document, that a
 * deleted customer takes no further operations, is proven by `assertDeletedCustomerRefused` and by Stripe's unchanged records.
 */
export function oldPortalNote(answer: OldPortalAnswer): string {
  const said = answer.page?.ended ? 'said_over' : answer.controls === null ? 'unread' : portalCanChangeBilling(answer.controls) ? 'offers_changes' : 'said_nothing';
  return `old_portal_note_${said}_${oldPortalClass(answer)}`;
}

/**
 * Stripe's documented rule for a deleted customer: it "prevents any further operations to be performed (such as adding a new
 * subscription)". One such request was sent; this is Stripe's answer to it. Only a definite refusal BECAUSE this customer is gone counts:
 * Stripe's documented `resource_missing` about the `customer` sent, or, when Stripe names no other field or code, a message that names
 * this customer and says it is deleted or does not exist. Any part that points elsewhere (another field, code, object or customer)
 * fails, and so does a malformed or missing customer, an accepted request, an outage or a rate limit.
 */
export function assertDeletedCustomerRefused(answer: { status: number | null; body: unknown }, customer: string): string {
  const { status } = answer;
  requireFact(status === null || status < 200 || status >= 300, 'deleted_customer_billing_accepted');
  const error = row(row(answer.body).error);
  const known = (value: unknown, words: readonly string[]) => typeof value === 'string' && value ? words.includes(value) ? value : 'other' : 'none';
  const message = typeof error.message === 'string' ? error.message : '';
  const named = customer !== '' && new RegExp(`(^|\\W)${customer}(\\W|$)`).test(message);
  const elsewhere = (error.param ?? 'customer') !== 'customer' || (error.code ?? 'resource_missing') !== 'resource_missing'
    || /\bno such (?!customer\b)/i.test(message) || (message.match(/\bcus_\w+/g) ?? []).some(id => id !== customer);
  const gone = !elsewhere && ((error.code === 'resource_missing' && error.param === 'customer')
    || (named && /\b(no such customer|deleted|no longer exists|does not exist)\b/i.test(message)));
  const seen = `status_${status ?? 'none'}_type_${known(error.type, ['invalid_request_error', 'api_error', 'card_error', 'idempotency_error'])}`
    + `_code_${known(error.code, ['resource_missing', 'parameter_missing', 'rate_limit', 'lock_timeout'])}_customer_${gone ? 'gone' : 'not_named_gone'}`;
  requireFact((status === 400 || status === 404) && error.type === 'invalid_request_error' && gone, `deleted_customer_not_refused_${seen}`);
  return seen;
}

/** Stripe's own complete lists of what this customer was billed, and what about each entry must stay the same. */
export const MONEY_OBJECTS = Object.freeze({
  invoices: { object: 'invoice', words: ['status', 'currency'], amounts: ['amount_due', 'amount_paid', 'amount_remaining'] },
  payment_intents: { object: 'payment_intent', words: ['status', 'currency'], amounts: ['amount', 'amount_received'] },
  charges: { object: 'charge', words: ['status', 'currency'], amounts: ['amount', 'amount_captured', 'amount_refunded'] },
} as const);
export type MoneyObjects = Record<string, string>;
/** The ids of the one payment this run made. */
export type KnownPayment = Record<keyof typeof MONEY_OBJECTS, string>;
/** The entries of Stripe's complete list, each a different test-mode object of the kind asked for; anything else is unreadable. */
function wholeList(input: unknown, object: string, code: string): Row[] {
  const page = row(input);
  requireFact(page.object === 'list' && Array.isArray(page.data) && page.has_more === false, code);
  const rows = (page.data as unknown[]).map(row);
  requireFact(rows.every(entry => entry.object === object && entry.livemode === false && typeof entry.id === 'string' && entry.id)
    && new Set(rows.map(entry => entry.id)).size === rows.length, code);
  return rows;
}
/** One entry per invoice, payment and charge. An entry of no customer or another one, or without its amounts, or a list without the payment this run made, is never "none". */
export function moneyObjects(lists: Record<keyof typeof MONEY_OBJECTS, unknown>, customer: string, known: KnownPayment): MoneyObjects {
  const found: MoneyObjects = {};
  for (const [name, { object, words, amounts }] of Object.entries(MONEY_OBJECTS)) {
    const kind = name as keyof typeof MONEY_OBJECTS;
    const rows = wholeList(lists[kind], object, `${kind}_list_unreadable`);
    requireFact(rows.every(entry => customer !== '' && entry.customer === customer), `${kind}_list_not_this_customers`);
    requireFact(rows.every(entry => words.every(word => typeof entry[word] === 'string' && entry[word])
      && amounts.every(amount => Number.isSafeInteger(entry[amount]))), `${kind}_list_amounts_unreadable`);
    requireFact(rows.some(entry => entry.id === known[kind]), `${kind}_list_missing_known_payment`);
    for (const entry of rows) found[`${kind}/${entry.id as string}`] = JSON.stringify([...words, ...amounts].map(fact => entry[fact]));
  }
  return found;
}
/** Exactly the invoices, payments and charges that were there before: a new one is a charge, a missing one is an incomplete list. */
export function assertNoNewMoneyObjects(before: MoneyObjects, after: MoneyObjects): void {
  requireFact(Object.keys(after).every(id => id in before), 'new_invoice_payment_or_charge');
  requireFact(Object.keys(before).every(id => id in after), 'known_invoice_payment_or_charge_missing');
}
/** And none of them changed either. */
export function assertSameMoneyObjects(before: MoneyObjects, after: MoneyObjects): void {
  assertNoNewMoneyObjects(before, after);
  requireFact(Object.keys(before).every(id => after[id] === before[id]), 'invoice_payment_or_charge_changed');
}

/**
 * The app's own ordered deletion journal for this account, one `request|key|phase|transaction` line per stage
 * (accountDeletionLocalStack.mjs closureJournalSql). Each stage's row was last written by the transaction that completed it, and
 * the app starts a stage only after the one before it is recorded as completed. Returns the closure request the stages belong to.
 */
export function assertBillingSettledBeforeCustomerDeletion(journal: string, subscription: string): string {
  const stages = journal.split('\n').map(line => line.trim()).filter(Boolean).map(line => line.split('|'));
  requireFact(stages.length > 0 && stages.every(stage => stage.length === 4 && stage[2] === 'completed' && /^[1-9][0-9]*$/.test(stage[3])),
    'deletion_journal_unreadable');
  requireFact(new Set(stages.map(stage => stage[0])).size === 1 && UUID.test(stages[0][0]), 'deletion_journal_unreadable');
  const cancels = stages.filter(stage => stage[1].startsWith('cancel:'));
  requireFact(cancels.length === 1 && cancels[0][1] === `cancel:${subscription}`, 'deletion_journal_wrong_subscription');
  const at = (key: string) => {
    const found = stages.filter(stage => stage[1] === key);
    requireFact(found.length === 1, 'deletion_journal_incomplete');
    return BigInt(found[0][3]);
  };
  requireFact(at(cancels[0][1]) < at('settle_billing') && at('settle_billing') < at('delete_customer'), 'deletion_journal_out_of_order');
  return stages[0][0];
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Stripe's own records agree with the journal above. Deleting a customer also ends its subscription, inside that one request, so
 * the subscription's one end event must name an API request, and a different one from the customer deletion's, and not be dated later.
 * That rules the side effect out; the journal is what names the app's own cancellation, completed only on Stripe's answer to it, and
 * the order. A request Stripe does not name fails here. The cancellation key is no proof: Stripe says a key has no effect on a DELETE,
 * so it may be absent, but any key that is present must be the app's own for this closure.
 */
export function assertProviderEffectsAreTheApps(ended: readonly unknown[], removed: readonly unknown[],
  ids: { customer: string; subscription: string; closureRequest: string }): void {
  const about = (event: unknown) => row(row(row(event).data).object);
  const ends = ended.filter(event => about(event).id === ids.subscription && about(event).customer === ids.customer);
  const deletes = removed.filter(event => about(event).id === ids.customer);
  requireFact(ends.length === 1 && about(ends[0]).status === 'canceled', 'subscription_end_not_proven');
  requireFact(deletes.length === 1, 'customer_deletion_not_proven');
  const [end, removal] = [row(row(ends[0]).request), row(row(deletes[0]).request)];
  requireFact((end.idempotency_key ?? null) === null || end.idempotency_key === `account-closure:${ids.closureRequest}:${ids.subscription}`,
    'subscription_not_ended_by_the_app');
  requireFact([end.id, removal.id].every(id => typeof id === 'string' && id), 'deletion_requests_not_named');
  requireFact(end.id !== removal.id, 'deletion_requests_not_distinct');
  const [endedAt, removedAt] = [row(ends[0]).created, row(deletes[0]).created];
  requireFact(typeof endedAt === 'number' && typeof removedAt === 'number' && endedAt <= removedAt, 'customer_deleted_before_subscription_ended');
}

/** The billing fields an old billing page could change. Compared in memory only. */
export function billingState(subscription: unknown, customer: unknown): string {
  const [sub, owner] = [row(subscription), row(customer)];
  requireFact(typeof sub.id === 'string' && typeof owner.id === 'string', 'billing_state_unreadable');
  return JSON.stringify([sub.id, sub.status, sub.canceled_at, sub.ended_at, sub.cancel_at_period_end, sub.default_payment_method,
    sub.latest_invoice, owner.id, owner.deleted === true]);
}

/** Everything Stripe records when money moves or is asked for. One new record of any of these after the old link is opened is a failure. */
export const MONEY_EVENTS = ['charge.succeeded', 'charge.failed', 'charge.pending', 'payment_intent.created', 'payment_intent.succeeded',
  'invoice.created', 'invoice.finalized', 'invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed'] as const;
/** Which of those records the one payment this run made must have left, so that a list without them is not taken for a complete one. */
const KNOWN_MONEY_EVENTS = Object.entries({ invoices: 'invoice.paid', payment_intents: 'payment_intent.succeeded', charges: 'charge.succeeded' } as const);
/** The ids of this customer's money records, from one whole list per type in `MONEY_EVENTS`; one entry that cannot be read spoils its list. */
export function moneyEventIds(lists: readonly unknown[], customer: string, known: KnownPayment): string[] {
  requireFact(lists.length === MONEY_EVENTS.length, 'money_events_unreadable');
  const about = (event: Row) => row(row(event.data).object);
  const events = lists.flatMap((list, at) => {
    const rows = wholeList(list, 'event', 'money_events_unreadable');
    requireFact(rows.every(event => event.type === MONEY_EVENTS[at] && typeof about(event).id === 'string'), 'money_events_unreadable');
    return rows.filter(event => about(event).customer === customer);
  });
  requireFact(KNOWN_MONEY_EVENTS.every(([kind, type]) => events.some(event => event.type === type && about(event).id === known[kind as keyof KnownPayment])),
    'money_events_missing_known_payment');
  return events.map(event => event.id as string);
}
/** Exactly the money records that were there before: a new one is a charge, a missing one is an incomplete list. */
export function assertNoNewMoney(before: readonly string[], after: readonly string[]): void {
  requireFact(after.every(id => before.includes(id)), 'new_charge_or_invoice_event');
  requireFact(before.every(id => after.includes(id)), 'known_charge_or_invoice_event_missing');
}

/** Settled for good: the subscription is canceled and Stripe itself says the customer is deleted. */
export function assertBillingSettled(subscription: unknown, customer: unknown): void {
  requireFact(row(subscription).status === 'canceled', 'subscription_not_ended');
  requireFact(row(customer).deleted === true, 'customer_not_deleted');
}

/** A deleted account's request for billing is refused by the server's own decision (4xx) and hands out no page. */
export function assertBillingRefused(status: number | null, body: unknown, what: 'checkout' | 'portal'): void {
  const answer = row(body);
  requireFact(![answer.url, answer.checkoutUrl, answer.portalUrl].some(value => typeof value === 'string' && value), `deleted_account_got_${what}`);
  requireFact(status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429, `deleted_account_${what}_not_refused`);
}
