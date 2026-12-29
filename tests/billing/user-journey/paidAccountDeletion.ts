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
 * The issued link gives no billing access on this attempt: a readable page, from Stripe, that says it is over (`said_over`) or that
 * Stripe refused with a definite client error (`refused`). `refused` does not prove that Stripe ended the session, and neither proves
 * that an earlier press on the old page reached Stripe; Stripe's unchanged records are read separately. An outage, a rate limit, a
 * blank page, or a page that merely shows no control is a failure, never the proof.
 */
export function assertOldPortalRefused(answer: OldPortalAnswer): 'said_over' | 'refused' {
  const { status, page, controls } = answer;
  const seen = oldPortalClass(answer);
  requireFact(status !== null && status < 500 && status !== 408 && status !== 429, `old_portal_outage_${seen}`);
  let origin: string | null = null; try { origin = new URL(answer.url).origin; } catch { /* judged below */ }
  requireFact(origin === 'https://billing.stripe.com', `old_portal_left_stripe_${seen}`);
  requireFact(page?.readable && controls !== null, `old_portal_unreadable_${seen}`);
  requireFact(!portalCanChangeBilling(controls), 'old_portal_still_offers_changes');
  requireFact(REFUSED.includes(status) || page.ended, `old_portal_not_refused_${seen}`);
  return page.ended ? 'said_over' : 'refused';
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
/** The ids of those records; a record without an id is unreadable, never "none". */
export function moneyEventIds(events: readonly unknown[]): string[] {
  const ids = events.map(event => row(event).id);
  requireFact(ids.every((id): id is string => typeof id === 'string' && /^evt_\w+$/.test(id)), 'money_events_unreadable');
  return ids as string[];
}
/** No charge, payment or invoice was recorded that was not there before. */
export function assertNoNewMoney(before: readonly string[], after: readonly string[]): void {
  requireFact(after.every(id => before.includes(id)), 'old_link_new_charge_or_invoice');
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
