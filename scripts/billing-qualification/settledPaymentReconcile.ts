/**
 * Is the paid step of the funnel complete and right for a period? READ-ONLY: it reads payment events and invoice lines in Stripe,
 * and payment keys in PostHog. It prints counts only.
 *
 *   deno run --allow-env --allow-net scripts/billing-qualification/settledPaymentReconcile.ts 2027-01-05 2027-01-20
 *
 * The population is Stripe's own `invoice.payment_succeeded` events, so an old invoice paid today is included. Stripe keeps events
 * for 30 days and a report may trail a payment, so the period must start within the last 29 days and have ended a day ago.
 * Anything else is refused: an older period stays unverified.
 *
 * CERTIFIED (exit 0) needs every membership payment reported once, for the account its subscription names, with an account class
 * the server knows, and nothing that could not be judged. Otherwise NOT CERTIFIED (exit 1). Exit 2: a list could not be read in full.
 *
 * Needs STRIPE_SECRET_KEY (a restricted key that can read events and invoices is enough), STRIPE_PRO_PRICE_ID,
 * POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID and POSTHOG_API_HOST.
 */
import { paymentKey, settledMembership } from "../../backend/supabase/functions/_shared/settledPayment.ts";
import { STRIPE_API_VERSION } from "../../backend/supabase/functions/_shared/stripeApi.ts";

type Settings = Record<"STRIPE_SECRET_KEY" | "STRIPE_PRO_PRICE_ID" | "POSTHOG_PERSONAL_API_KEY" | "POSTHOG_PROJECT_ID" | "POSTHOG_API_HOST", string>;
/** What PostHog holds under one payment key. */
export type Report = { key: string; classes: string[]; accounts: string[] };
export type Reconciliation = {
  /** Membership payments in Stripe, and how many of them reached PostHog. */
  settled: number; reported: number;
  /** Any of these above zero means the paid number cannot be trusted for the period. */
  missing: number; unexpected: number; misattributed: number; unverified: number; incomplete: number;
  /** For information: reports of known test accounts, and paid invoices that are not for the membership. */
  test: number; other: number;
};
export const certified = (r: Reconciliation): boolean => r.missing + r.unexpected + r.misattributed + r.unverified + r.incomplete === 0;

const DAY = 86_400;
const MAX_KEYS = 10_000;

// deno-lint-ignore no-explicit-any
type Loose = any;

/** `other` only when every charged line is readable and none is the membership. Whatever cannot be judged is `incomplete`. */
function judge(invoice: Loose, priceId: string): { id: string; paidAt: number } | "other" | "incomplete" {
  const membership = settledMembership(invoice, priceId);
  if (membership) return membership;
  if (invoice?.status !== "paid" || typeof invoice.amount_paid !== "number" || typeof invoice.currency !== "string") return "incomplete";
  if (invoice.amount_paid === 0) return "other";
  const lines = invoice.lines;
  if (lines?.has_more !== false || !Array.isArray(lines.data) || lines.data.length === 0) return "incomplete";
  const prices = lines.data.filter((line: Loose) => !(typeof line?.amount === "number" && line.amount <= 0)).map((line: Loose) => {
    const price = line?.pricing?.price_details?.price;
    return typeof price === "string" ? price : price?.id;
  });
  return prices.length > 0 && prices.every((price: unknown) => typeof price === "string" && price !== priceId) ? "other" : "incomplete";
}

export async function reconcile(invoices: Loose[], reports: Report[], priceId: string, from: number, to: number): Promise<Reconciliation> {
  const result: Reconciliation = { settled: 0, reported: 0, missing: 0, unexpected: 0, misattributed: 0, unverified: 0, incomplete: 0, test: 0, other: 0 };
  const byKey = new Map(reports.map((report) => [report.key, report]));
  // One invoice can have several events; it is one payment.
  const unique = [...new Map(invoices.map((invoice, index) => [typeof invoice?.id === "string" ? invoice.id : index, invoice])).values()];
  const judged = new Set<string>();
  for (const invoice of unique) {
    const payment = judge(invoice, priceId);
    if (payment === "incomplete" || payment === "other") { result[payment] += 1; continue; }
    if (payment.paidAt < from || payment.paidAt >= to) continue;
    result.settled += 1;
    const key = await paymentKey(payment.id);
    judged.add(key);
    const report = byKey.get(key);
    if (!report) { result.missing += 1; continue; }
    result.reported += 1;
    // stripe-checkout stamps the account on the subscription, and Stripe copies that onto each of its invoices.
    const owner = invoice.parent?.subscription_details?.metadata?.userId;
    if (typeof owner !== "string" || report.accounts.length !== 1 || report.accounts[0] !== owner) result.misattributed += 1;
    if (report.classes.length === 1 && report.classes[0] === "test") result.test += 1;
    // The funnel counts only `customer`, so a payment of any other class would silently be missing from it.
    else if (report.classes.length !== 1 || report.classes[0] !== "customer") result.unverified += 1;
  }
  result.unexpected = [...byKey.keys()].filter((key) => !judged.has(key)).length;
  return result;
}

async function answer(send: typeof fetch, url: string, init: RequestInit): Promise<Loose> {
  const response = await send(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return await response.json();
}

export async function run(from: number, to: number, settings: Settings, send: typeof fetch = fetch, now = Date.now() / 1000): Promise<Reconciliation> {
  const mode = /^(?:sk|rk)_(live|test)_/.exec(settings.STRIPE_SECRET_KEY)?.[1];
  if (!mode) throw new Error("the Stripe key does not say live or test");
  if (!(from < to)) throw new Error("the period is empty");
  if (from < now - 29 * DAY) throw new Error("the period starts before the events Stripe still keeps; it stays unverified");
  if (to > now - DAY) throw new Error("the period must have ended at least a day ago");

  const list = async (path: string): Promise<Loose[]> => {
    const all: Loose[] = [];
    for (let after = ""; ;) {
      const page = await answer(send, `https://api.stripe.com/v1/${path}limit=100${after}`,
        { headers: { Authorization: `Bearer ${settings.STRIPE_SECRET_KEY}`, "Stripe-Version": STRIPE_API_VERSION } });
      if (!Array.isArray(page?.data) || typeof page.has_more !== "boolean") throw new Error("Stripe's list is unreadable");
      all.push(...page.data);
      if (!page.has_more) return all;
      const last = page.data.at(-1)?.id;
      if (typeof last !== "string") throw new Error("Stripe's list stopped early");
      after = `&starting_after=${encodeURIComponent(last)}`;
    }
  };
  // An event is created at or just after the payment, so a day past the end catches the last ones; the paid time then decides.
  const events = await list(`events?type=invoice.payment_succeeded&created[gte]=${from}&created[lt]=${to + DAY}&`);
  const invoices: Loose[] = [];
  for (const event of events) {
    if (event?.type !== "invoice.payment_succeeded" || event.livemode !== (mode === "live")) throw new Error("Stripe's list holds another kind of event");
    const invoice = event.data?.object;
    // An event carries only the first lines of a long invoice. Without all of them nobody can say what was paid for.
    invoices.push(invoice?.lines?.has_more === true && /^in_\w+$/.test(invoice.id)
      ? { ...invoice, lines: { data: await list(`invoices/${invoice.id}/lines?`), has_more: false } } : invoice);
  }

  const query = `SELECT toString(properties.payment_key), groupUniqArray(ifNull(toString(properties.account_class), '')), groupUniqArray(distinct_id) FROM events`
    + ` WHERE event = 'membership_payment_settled' AND toString(properties.stripe_mode) = '${mode}'`
    + ` AND timestamp >= toDateTime(${from}) AND timestamp < toDateTime(${to}) GROUP BY 1 LIMIT ${MAX_KEYS}`;
  const found = await answer(send, `${settings.POSTHOG_API_HOST}/api/projects/${encodeURIComponent(settings.POSTHOG_PROJECT_ID)}/query/`, {
    method: "POST", headers: { Authorization: `Bearer ${settings.POSTHOG_PERSONAL_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
  });
  if (!Array.isArray(found?.results) || found.results.length >= MAX_KEYS) throw new Error("PostHog's list is unreadable or too long");
  const reports = found.results.map((row: Loose): Report => {
    if (!Array.isArray(row) || typeof row[0] !== "string" || !Array.isArray(row[1]) || !Array.isArray(row[2])) throw new Error("PostHog's list is unreadable");
    return { key: row[0], classes: row[1], accounts: row[2] };
  });
  return await reconcile(invoices, reports, settings.STRIPE_PRO_PRICE_ID, from, to);
}

if (import.meta.main) {
  try {
    const [from, to] = Deno.args.map((day) => /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) / 1000 : NaN);
    if (!(from < to)) throw new Error("give two days, such as 2027-01-05 2027-01-20");
    const names = ["STRIPE_SECRET_KEY", "STRIPE_PRO_PRICE_ID", "POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID", "POSTHOG_API_HOST"] as const;
    const settings = Object.fromEntries(names.map((name) => [name, Deno.env.get(name)?.trim() ?? ""])) as Settings;
    const absent = names.filter((name) => !settings[name]);
    if (absent.length) throw new Error(`missing settings: ${absent.join(", ")}`);
    if (!/^https:\/\/(us|eu)\.posthog\.com$/.test(settings.POSTHOG_API_HOST)) throw new Error("POSTHOG_API_HOST is not a PostHog address");
    const result = await run(from, to, settings);
    const ok = certified(result);
    console.log(`SETTLED_PAYMENT_RECONCILE ${ok ? "CERTIFIED" : "NOT CERTIFIED"} ${Object.entries(result).map(([name, count]) => `${name}=${count}`).join(" ")}`);
    Deno.exit(ok ? 0 : 1);
  } catch (error) {
    console.error(`SETTLED_PAYMENT_RECONCILE unverified: ${error instanceof Error ? error.message : "unknown"}`);
    Deno.exit(2);
  }
}
