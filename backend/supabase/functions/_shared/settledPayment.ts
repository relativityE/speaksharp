import { billingAccount } from "./billingAccount.ts";

/**
 * The paid step of the conversion funnel: one analytics event per SETTLED Stripe invoice, from the signed webhook.
 *
 * Only Stripe's own paid invoice for the approved membership says a member paid. Redelivery is normal, so the event's id, key
 * and time come from the invoice alone: sending it again is the same event. It does not claim to be a first payment: a billing
 * reason cannot prove that, so the funnel takes the account's earliest settled one.
 * It carries the account id, what kind of account the server knows it is, and live or test. Never an email, name, card, amount
 * or Stripe id. Off until both settings exist. The whole report, database reads included, has one deadline, and every failure is
 * a returned word, never an exception. Reports that did not arrive are found by scripts/billing-qualification/settledPaymentReconcile.ts.
 */
export type SettledPaymentReport = "sent" | "off" | "not_a_payment" | "no_account" | "failed" | "late";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HOSTS = new Set(["https://us.i.posthog.com", "https://eu.i.posthog.com"]);
export const REPORT_DEADLINE_MS = 1_500;

/** The same invoice always gives the same id; the id does not lead back to the invoice. */
export async function paymentKey(invoiceId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`speaksharp:settled-payment:${invoiceId}`)));
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// deno-lint-ignore no-explicit-any
type Loose = any;

/**
 * The invoice itself, not the subscription as it stands today: paid, more than zero, in dollars, with its complete list of lines,
 * and every charged line at the approved membership price.
 */
export function settledMembership(invoice: Loose, priceId: string | undefined): { id: string; paidAt: number } | null {
  const paidAt = invoice?.status_transitions?.paid_at;
  const lines = invoice?.lines;
  if (!priceId || typeof invoice?.id !== "string" || invoice.status !== "paid" || !(invoice.amount_paid > 0) || invoice.currency !== "usd"
    || !Number.isSafeInteger(paidAt) || paidAt <= 0 || lines?.has_more !== false || !Array.isArray(lines.data)) return null;
  const charged = lines.data.filter((line: Loose) => !(typeof line?.amount === "number" && line.amount <= 0));
  const approved = charged.every((line: Loose) => {
    const price = line?.pricing?.price_details?.price;
    return (typeof price === "string" ? price : price?.id) === priceId;
  });
  return charged.length > 0 && approved ? { id: invoice.id, paidAt } : null;
}

export async function reportSettledPayment(
  supabase: Loose, event: Loose, customerId: string, mode: "live" | "test",
  getEnv: (key: string) => string | undefined, send: typeof fetch = fetch, deadlineMs = REPORT_DEADLINE_MS,
): Promise<SettledPaymentReport> {
  const key = getEnv("POSTHOG_PROJECT_KEY")?.trim();
  const host = getEnv("POSTHOG_INGEST_HOST")?.trim();
  if (!key || !host || !HOSTS.has(host)) return "off";
  const payment = settledMembership(event?.data?.object, getEnv("STRIPE_PRO_PRICE_ID")?.trim());
  if (!payment) return "not_a_payment";

  const stop = new AbortController();
  const report = async (): Promise<SettledPaymentReport> => {
    // The account bound to this Stripe customer in our own database, read after access was applied. An ended subscription is taken
    // off its account, and the customer stays, so a payment that arrives after a cancellation still finds who paid it.
    const owner = await supabase.from("user_profiles").select("id").eq("stripe_customer_id", customerId).limit(2);
    const id = !owner?.error && Array.isArray(owner?.data) && owner.data.length === 1 ? owner.data[0]?.id : null;
    if (typeof id !== "string" || !UUID.test(id)) return "no_account";
    const found = await supabase.auth.admin.getUserById(id);
    const user = !found?.error && found?.data?.user?.id === id ? found.data.user : null;
    const uuid = await paymentKey(payment.id);
    if (stop.signal.aborted) return "late";
    const response = await send(`${host}/i/v0/e/`, {
      method: "POST", redirect: "error", signal: stop.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key, event: "membership_payment_settled", distinct_id: id, uuid,
        timestamp: new Date(payment.paidAt * 1000).toISOString(),
        // `customer` only when the auth service says so. A test account stays a test account on a LIVE key too.
        properties: { payment_key: uuid, stripe_mode: mode, account_class: billingAccount(user), $geoip_disable: true },
      }),
    });
    await response.body?.cancel();
    return response.ok ? "sent" : "failed";
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SettledPaymentReport>((resolve) => { timer = setTimeout(() => { stop.abort(); resolve("late"); }, deadlineMs); });
  try {
    return await Promise.race([report().catch((): SettledPaymentReport => "failed"), late]);
  } finally {
    clearTimeout(timer);
  }
}
