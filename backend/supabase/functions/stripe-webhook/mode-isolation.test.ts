import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handler, webhookServer } from "./index.ts";

const price = { id: "price_pro", active: true, unit_amount: 1000, currency: "usd", recurring: { interval: "month", interval_count: 1 } };
const customer = { id: "user_1", email: "person@customer-mail.com", email_confirmed_at: "2026-12-27T00:00:00Z", app_metadata: { live_customer: true } };
type Options = { key?: string; event?: unknown; subscription?: unknown; account?: unknown; accountError?: unknown; type?: string;
  /** The profiles bound to the customer, then to the subscription. */ owners?: string[][]; ownerError?: unknown; state?: string; priceId?: string };

/** The service client: the canonical billing identity, the account it names, and the database functions, each recorded in order. */
const database = ({ calls, account, accountError = null, owners = [["user_1"], ["user_1"]], ownerError = null, answer = { success: true, entitlement: "pro" } }:
  Pick<Options, "account" | "accountError" | "owners" | "ownerError"> & { calls: string[]; answer?: unknown }) => ({
  auth: { admin: { getUserById: () => { calls.push("account"); return Promise.resolve({ data: { user: account }, error: accountError }); } } },
  from: (table: string) => ({ select: () => ({ eq: (column: string, id: string) => ({ limit: () => {
    assertEquals(table, "user_profiles"); calls.push(`profile:${column}=${id}`);
    return Promise.resolve({ data: owners[column === "stripe_customer_id" ? 0 : 1].map((user) => ({ id: user })), error: ownerError });
  } }) }) }),
  rpc: (name: string) => { calls.push(name); return Promise.resolve({ data: answer, error: null }); },
});

/** One event through the real handler; every provider and database call is recorded in order. */
async function run({ key, event, subscription, account = customer, accountError, type = "checkout.session.completed", owners, ownerError, state = "active", priceId = "price_pro" }: Options) {
  const calls: string[] = [];
  const object = type === "checkout.session.completed"
    ? { id: "cs_1", metadata: { userId: "user_1" }, client_reference_id: "user_1", customer: "cus_1", subscription: "sub_1" } : type.startsWith("invoice.") ? { id: "in_1", parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } } } : { id: "sub_1" };
  const stripe = {
    webhooks: { constructEvent: () => ({ id: "evt_1", type, created: 1000, livemode: event, data: { object } }) },
    subscriptions: { retrieve: () => { calls.push("stripe"); return Promise.resolve({ id: "sub_1", livemode: subscription, status: state, customer: "cus_1",
      items: { data: [{ price: { ...price, id: priceId }, current_period_end: 3000 }], has_more: false } }); } },
  };
  const supabase = database({ calls, account, accountError, owners, ownerError });
  const env: Record<string, string | undefined> = { STRIPE_SECRET_KEY: key, STRIPE_PRO_PRICE_ID: "price_pro" };
  const response = await handler(new Request("http://localhost", { method: "POST", headers: { "Stripe-Signature": "mock" }, body: "{}" }),
    stripe, supabase, "secret", (name) => env[name]);
  await response.body?.cancel();
  return { status: response.status, calls, granted: calls.includes("apply_stripe_subscription_snapshot") };
}

Deno.test("an event from the other mode, or with no readable mode, is refused before any call", async () => {
  for (const [key, event] of [["sk_live_x", false], ["sk_test_x", true], ["sk_live_x", undefined], ["sk_test_x", undefined], ["sk_live_x", "true"],
    ["unknown", true], ["unknown", false], [undefined, false], [undefined, undefined]] as const) {
    const { status, calls } = await run({ key, event, subscription: event });
    assertEquals([key, event, status, calls], [key, event, key?.startsWith("sk_") ? 400 : 500, []]);
  }
});

// The event the live readiness check sends: signed, LIVE and of a type the webhook does not handle.
Deno.test("a LIVE event the webhook does not handle is acknowledged with no provider, account or database call", async () => {
  const unhandled = { type: "customer.updated", subscription: true };
  assertEquals(await run({ ...unhandled, key: "sk_live_x", event: true }), { status: 200, calls: [], granted: false });
  assertEquals(await run({ ...unhandled, key: "sk_live_x", event: false }), { status: 400, calls: [], granted: false });
  assertEquals(await run({ ...unhandled, key: "sk_test_x", event: true }), { status: 400, calls: [], granted: false });
});

Deno.test("a subscription from the other mode grants nothing", async () => {
  for (const [key, event, subscription] of [["sk_live_x", true, false], ["sk_test_x", false, true], ["sk_live_x", true, undefined]] as const) {
    const { status, granted } = await run({ key, event, subscription });
    assertEquals([status, granted], [400, false]);
  }
});

Deno.test("a LIVE payment is not bound to a test, unenrolled, different or unreadable account", async () => {
  for (const account of [{ ...customer, app_metadata: { test_account: true, live_customer: true } }, { ...customer, app_metadata: {} },
    { ...customer, id: "user_2" }, { ...customer, email_confirmed_at: null }, null]) {
    const { status, granted } = await run({ key: "sk_live_x", event: true, subscription: true, account });
    assertEquals([status, granted], [403, false]);
  }
  const unread = await run({ key: "sk_live_x", event: true, subscription: true, accountError: { message: "down" } });
  assertEquals([unread.status, unread.granted], [403, false]);
});

Deno.test("CONTROL: each mode still grants its own first payment", async () => {
  assertEquals(await run({ key: "sk_live_x", event: true, subscription: true }).then((r) => [r.status, r.granted]), [200, true]);
  assertEquals(await run({ key: "sk_test_x", event: false, subscription: false, account: null }).then((r) => [r.status, r.granted]), [200, true]);
});

const renewal = { key: "sk_live_x", event: true, subscription: true };
const RENEWALS = ["customer.subscription.updated", "invoice.payment_succeeded"];

Deno.test("a LIVE renewal grants only when the subscription's own bound profile is an enrolled customer", async () => {
  for (const type of RENEWALS) {
    const paid = await run({ ...renewal, type });
    assertEquals([paid.status, paid.granted], [200, true]);
    // Our own billing identity names the account: both columns are read, and the account before anything is granted.
    assertEquals(paid.calls, ["stripe", "profile:stripe_customer_id=cus_1", "profile:stripe_subscription_id=sub_1", "account", "apply_stripe_subscription_snapshot"]);
    for (const refused of [
      { account: { ...customer, app_metadata: { test_account: true, live_customer: true } } }, { account: { ...customer, app_metadata: {} } },
      { account: null }, { accountError: { message: "down" } }, { owners: [[], []] }, { owners: [["user_1"], ["user_2"]] },
      { owners: [["user_1", "user_2"], []] }, { ownerError: { message: "down" } },
    ]) {
      const { status, granted } = await run({ ...renewal, type, ...refused });
      assertEquals([type, JSON.stringify(refused), status, granted], [type, JSON.stringify(refused), 403, false]);
    }
  }
});

Deno.test("a LIVE state that takes access away is applied for anyone, without an enrollment read", async () => {
  for (const status of ["past_due", "unpaid", "canceled", "incomplete_expired", "paused"]) {
    const ended = await run({ ...renewal, type: "customer.subscription.updated", state: status, account: null, owners: [[], []] });
    assertEquals([status, ended.status, ended.granted, ended.calls.includes("account")], [status, 200, true, false]);
  }
  // A wrong price also revokes: it reaches the database, then answers non-2xx.
  const wrong = await run({ ...renewal, type: "customer.subscription.updated", priceId: "price_other", account: null });
  assertEquals([wrong.status === 200, wrong.granted], [false, true]);
});

Deno.test("a TEST renewal needs no enrollment", async () => {
  const later = await run({ key: "sk_test_x", event: false, subscription: false, type: "customer.subscription.updated", account: null, owners: [[], []] });
  assertEquals([later.status, later.granted, later.calls], [200, true, ["stripe", "apply_stripe_subscription_snapshot"]]);
});

Deno.test("a LIVE refund reaches Stripe only for an enrolled customer; anyone else's leaves an operator signal", async () => {
  const refund = async (account: unknown, owners: string[][] = [["user_1"], ["user_1"]]) => {
    const calls: string[] = [];
    const invoice = { id: "in_1", customer: "cus_1", livemode: true, parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } }, status: "paid", currency: "usd", amount_paid: 1000 };
    const sub = { id: "sub_1", customer: "cus_1", livemode: true, status: "active", cancel_at_period_end: false, latest_invoice: "in_1", items: { data: [{ price }] } };
    const stripe = {
      webhooks: { constructEvent: () => ({ id: "evt_1", type: "charge.refunded", created: 1000, livemode: true, data: { object: { id: "ch_1", customer: "cus_1",
        livemode: true, amount: 1000, amount_refunded: 1000, refunded: true, currency: "usd", payment_intent: "pi_1" } } }) },
      invoicePayments: { list: () => Promise.resolve({ object: "list", has_more: false, data: [{ object: "invoice_payment", invoice: "in_1", status: "paid", livemode: true,
        amount_paid: 1000, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_1" } }] }) },
      invoices: { retrieve: () => Promise.resolve(invoice) },
      subscriptions: { retrieve: () => Promise.resolve(sub), update: () => { calls.push("update"); return Promise.resolve({ ...sub, cancel_at_period_end: true }); } },
    };
    const response = await handler(new Request("http://localhost", { method: "POST", headers: { "Stripe-Signature": "mock" }, body: "{}" }),
      stripe, database({ calls, account, owners, answer: true }), "secret", (name) => ({ STRIPE_SECRET_KEY: "sk_live_x", STRIPE_PRO_PRICE_ID: "price_pro" } as Record<string, string>)[name]);
    await response.body?.cancel();
    return { status: response.status, changed: calls.includes("update"), signalled: calls.includes("record_stripe_refund_followup") };
  };
  assertEquals(await refund(customer), { status: 200, changed: true, signalled: false });
  for (const [account, owners] of [[{ ...customer, app_metadata: { canary: true } }], [{ ...customer, app_metadata: {} }], [null], [customer, [[], []]],
    [customer, [["user_1"], ["user_2"]]]] as [unknown, string[][]?][]) {
    const out = await refund(account, owners);
    assertEquals([out.status === 200, out.changed, out.signalled], [false, false, true]);
  }
});

Deno.test("the webhook reports the key it was started with to the release operator, never to anyone else, and without an event", async () => {
  const ID = "33333333-3333-4333-8333-333333333333", deployment = `fixture-project_${ID}_2`;
  const settings: Record<string, string> = { SUPABASE_URL: "https://fixture-project.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service",
    STRIPE_SECRET_KEY: "sk_live_synthetic", PAYMENTS_ENABLED: "true", SITE_URL: "https://app.example.org", STRIPE_PRO_PRICE_ID: "price_1",
    DENO_DEPLOYMENT_ID: deployment, SB_REGION: "us-east-1", SB_EXECUTION_ID: ID };
  let started = 0;
  const server = (stripeMode: "live" | "test") => webhookServer(async () => { started++; return { webhookSecret: "whsec", stripeMode, stripe: null, supabase: null } as never; }, (key) => settings[key]);
  const ask = (serve: ReturnType<typeof server>, bearer: string) => serve(new Request("https://fixture-project.supabase.co/functions/v1/stripe-webhook?__operator_config=1", {
    method: "POST", headers: { Authorization: `Bearer ${bearer}` }, body: JSON.stringify({ nonce: "a".repeat(64), expectedDeploymentId: deployment }) }));
  const live = server("live"), report = await ask(live, "service");
  assertEquals(report.status, 200);
  const value = await report.json();
  assertEquals([value.function, value.configuration.capturedStripeMode, value.configuration.stripeModeMatches], ["stripe-webhook", "live", true]);
  assertEquals((await ask(live, "somebody")).status, 403);
  assertEquals(started, 1);
  // Started with a TEST key, and the setting has changed since: no report, so the activation cannot count it as LIVE.
  assertEquals((await ask(server("test"), "service")).status, 503);
});

Deno.test("a worker started with the other mode's key reads no event, and Stripe is told to send it again", async () => {
  for (const [started, setting] of [["test", "sk_live_synthetic"], ["live", "sk_test_synthetic"], ["live", undefined], ["live", "sk_live_synthetic"]] as const) {
    const calls: string[] = [];
    const serve = webhookServer(async () => ({ webhookSecret: "whsec", stripeMode: started, supabase: {}, stripe: { webhooks: { constructEvent: () => { calls.push("event"); throw new Error("unsigned"); },
      constructEventAsync: () => { calls.push("event"); return Promise.reject(new Error("unsigned")); } } } }) as never, (key) => key === "STRIPE_SECRET_KEY" ? setting : undefined);
    const response = await serve(new Request("https://fixture-project.supabase.co/functions/v1/stripe-webhook", { method: "POST", headers: { "Stripe-Signature": "mock" }, body: "{}" }));
    const same = started === "live" && setting === "sk_live_synthetic";
    assertEquals([calls.length > 0, response.status >= 500], [same, !same]);
  }
});
