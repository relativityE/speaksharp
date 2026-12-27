import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handler } from "./index.ts";

const price = { id: "price_pro", active: true, unit_amount: 1000, currency: "usd", recurring: { interval: "month", interval_count: 1 } };
const customer = { id: "user_1", email: "person@customer-mail.com", email_confirmed_at: "2026-12-27T00:00:00Z", app_metadata: { live_customer: true } };
type Options = { key?: string; event?: unknown; subscription?: unknown; account?: unknown; accountError?: unknown; type?: string };

/** One event through the real handler; every provider and database call is recorded in order. */
async function run({ key, event, subscription, account = customer, accountError = null, type = "checkout.session.completed" }: Options) {
  const calls: string[] = [];
  const object = type === "checkout.session.completed"
    ? { id: "cs_1", metadata: { userId: "user_1" }, client_reference_id: "user_1", customer: "cus_1", subscription: "sub_1" } : { id: "sub_1" };
  const stripe = {
    webhooks: { constructEvent: () => ({ id: "evt_1", type, created: 1000, livemode: event, data: { object } }) },
    subscriptions: { retrieve: () => { calls.push("stripe"); return Promise.resolve({ id: "sub_1", livemode: subscription, status: "active", customer: "cus_1",
      current_period_end: 3000, items: { data: [{ price }] } }); } },
  };
  const supabase = {
    auth: { admin: { getUserById: () => { calls.push("account"); return Promise.resolve({ data: { user: account }, error: accountError }); } } },
    rpc: (name: string) => { calls.push(name); return Promise.resolve({ data: { success: true, entitlement: "pro" }, error: null }); },
  };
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

Deno.test("CONTROL: each mode still grants its own payment, and a later LIVE change needs no second enrollment read", async () => {
  assertEquals(await run({ key: "sk_live_x", event: true, subscription: true }).then((r) => [r.status, r.granted]), [200, true]);
  assertEquals(await run({ key: "sk_test_x", event: false, subscription: false, account: null }).then((r) => [r.status, r.granted]), [200, true]);
  const later = await run({ key: "sk_live_x", event: true, subscription: true, type: "customer.subscription.updated", account: null });
  assertEquals([later.status, later.granted, later.calls.includes("account")], [200, true, false]);
});
