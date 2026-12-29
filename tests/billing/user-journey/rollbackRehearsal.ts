/**
 * #2051 Stripe test-mode rehearsal, the two scenarios the other journeys do not cover. Pure checks only (no network, no key):
 *  - `webhook_redelivery`: Stripe itself delivers the SAME granting event a second time (the Stripe CLI's `events resend`, signed by
 *    this run's own `stripe listen`, never a local replay). The listener must show a second 2xx answer for that event id, the webhook
 *    must log its own "already processed" skip for it, and the ledger row, the one subscription, the one charge and the paid access
 *    must all be unchanged.
 *  - `enrollment_stop`: the production rollback lever (the Edge PAYMENTS_ENABLED switch) is turned off on the local stack. A member
 *    with no subscription is refused `payments_disabled` and no Checkout is created; turning it back on lets the same member pay; with
 *    it off again, the paying subscriber keeps access, the portal opens and a renewal's webhook still applies.
 * Every failure is a fixed code (safeFailureReason keeps it); no log text, id or provider text is ever reported.
 */
import { requireFact, STRIPE_API_VERSION } from './contract';

/** The two rehearsal journeys run only on the disposable local stack, where the listener log and the Edge switch exist. */
export const ROLLBACK_REHEARSAL_JOURNEYS = Object.freeze(['webhook_redelivery', 'enrollment_stop'] as const);

const EVENT_ID = /^evt_[A-Za-z0-9]{8,64}$/;
// Built from the escape char code so the pattern holds no control-character literal.
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');

export function assertEventId(value: unknown): asserts value is string {
  requireFact(typeof value === 'string' && EVENT_ID.test(value), 'redelivery_event_unbound');
}

/**
 * How `stripe listen` answered one event id, read from its own log: each forwarded delivery prints
 * `<--  [STATUS] POST <url> [evt_...]`. Counts 2xx answers and every other answer for exactly that id. Content-free result.
 */
export function listenAnswers(log: string | null, eventId: string): { ok: number; other: number } | null {
  if (typeof log !== 'string') return null;
  assertEventId(eventId);
  let ok = 0; let other = 0;
  for (const raw of log.split('\n')) {
    const line = raw.replace(ANSI, '');
    const match = /<--\s+\[(\d{3})\]\s+POST\s+\S+\s+\[(evt_[A-Za-z0-9]+)\]\s*$/.exec(line);
    if (!match || match[2] !== eventId) continue;
    if (/^2\d\d$/.test(match[1])) ok += 1; else other += 1;
  }
  return { ok, other };
}

/**
 * Every [event id, Stripe version] the webhook was sent, one per delivery, from its own log (stripe-webhook/index.ts logs
 * `Received event: <type> (<id>) version=<version> request=<uuid>` after the signature verifies). Null when the log is unreadable.
 */
export function webhookEventVersions(log: string | null): [event: string, version: string][] | null {
  if (typeof log !== 'string') return null;
  const versions: [string, string][] = [];
  for (const raw of log.split('\n')) {
    const match = /Received event: \S+ \((evt_[A-Za-z0-9]+)\) version=(\S+) request=/.exec(raw.replace(ANSI, ''));
    if (match) versions.push([match[1], match[2]]);
  }
  return versions;
}

/** True once the webhook has been sent this exact event at our Stripe version. Any delivery at another version, a repeat of the same event included, fails at once. */
export function deliveredAtOurVersion(log: string | null, eventId: string): boolean {
  const versions = webhookEventVersions(log);
  requireFact(versions !== null, 'webhook_log_unreadable');
  requireFact(versions.every(([, version]) => version === STRIPE_API_VERSION), 'webhook_event_version_unexpected');
  return versions.some(([event]) => event === eventId);
}

/** The webhook's own duplicate skip for this event id (stripe-webhook/index.ts logs it before answering `skipped: true`). */
export function webhookSkips(log: string | null, eventId: string): number | null {
  if (typeof log !== 'string') return null;
  assertEventId(eventId);
  const needle = `Event ${eventId} already processed, skipping`;
  return log.split('\n').filter(line => line.replace(ANSI, '').includes(needle)).length;
}

/** Before the resend: the original delivery was answered 2xx exactly once and never otherwise, and nothing was skipped yet. */
export function assertFirstDeliveryOnly(answers: { ok: number; other: number } | null, skips: number | null): void {
  requireFact(answers !== null && skips !== null, 'redelivery_logs_unreadable');
  requireFact(answers.ok === 1 && answers.other === 0, `redelivery_baseline_ok_${answers.ok}_other_${answers.other}`);
  requireFact(skips === 0, 'redelivery_baseline_already_skipped');
}

/** After the resend: exactly one more 2xx answer for the same id, still no other answer. */
export function redeliveryAnswered(answers: { ok: number; other: number } | null): boolean {
  if (answers === null) return false;
  requireFact(answers.other === 0, 'redelivery_not_accepted');
  requireFact(answers.ok <= 2, 'redelivery_answered_more_than_once');
  return answers.ok === 2;
}

export type LedgerRow = { event_id: string; event_type: string; processed_at: string };
/** The ledger keeps exactly the one row it wrote the first time, unchanged. */
export function assertLedgerUnchanged(before: unknown, after: unknown, eventId: string): void {
  const one = (rows: unknown): LedgerRow | null => Array.isArray(rows) && rows.length === 1 && rows[0]
    && typeof rows[0] === 'object' && (rows[0] as LedgerRow).event_id === eventId ? rows[0] as LedgerRow : null;
  const first = one(before); const second = one(after);
  requireFact(first !== null, 'ledger_baseline_not_single');
  requireFact(second !== null, 'ledger_not_single_after_redelivery');
  requireFact(second.event_type === first.event_type && second.processed_at === first.processed_at, 'ledger_changed_by_redelivery');
}

/** Exactly one subscription of any status on the customer, and it is the one the first delivery granted. */
export function assertOneSubscription(listed: { data?: unknown; has_more?: unknown }, subscription: string): void {
  requireFact(Array.isArray(listed.data) && listed.has_more === false, 'subscription_page_incomplete');
  const ids = (listed.data as { id?: unknown }[]).map(s => s?.id);
  requireFact(ids.length === 1 && ids[0] === subscription, `subscriptions_after_redelivery_${ids.length}`);
}

/** The Edge refusal the rollback lever must produce: HTTP 403 with the `payments_disabled` code, and no Checkout URL. */
export function assertPaymentsDisabled(status: number | null, body: unknown): void {
  const code = body && typeof body === 'object' && 'error' in body && (body as { error?: { code?: unknown } }).error
    ? (body as { error: { code?: unknown } }).error.code : null;
  const url = body && typeof body === 'object' && 'checkoutUrl' in body;
  requireFact(!url, 'checkout_url_while_enrollment_stopped');
  requireFact(status === 403 && code === 'payments_disabled',
    `enrollment_not_refused_status_${Number.isSafeInteger(status) ? status : 'unread'}`);
}

/** The switch script's outcome as a fixed code (its exit codes name the failure; see localPaymentsSwitch.sh). */
export function switchFailure(state: 'on' | 'off', status: number | null, signal: string | null): string | null {
  if (status === 0) return null;
  return `payments_switch_${state}_${status === null ? (signal ? 'signal' : 'unread') : `exit_${status}`}`;
}
