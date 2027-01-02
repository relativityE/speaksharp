import { assert, assertEquals, assertNotEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { paymentKey, reportSettledPayment, settledMembership } from "./settledPayment.ts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const PRICE = "price_member";
const settings: Record<string, string> = { POSTHOG_PROJECT_KEY: "phc_fixture", POSTHOG_INGEST_HOST: "https://us.i.posthog.com", STRIPE_PRO_PRICE_ID: PRICE };
const env = (key: string): string | undefined => settings[key];
const line = (price: unknown = PRICE, amount: unknown = 1000) => ({ amount, pricing: { type: "price_details", price_details: { price, product: "prod_1" } } });
const invoice = (over: Record<string, unknown> = {}) => ({
  id: "in_1", status: "paid", amount_paid: 1000, currency: "usd", billing_reason: "subscription_create", status_transitions: { paid_at: 1_798_000_000 },
  lines: { data: [line()], has_more: false }, customer: "cus_secret", customer_email: "person@mail.com", customer_name: "A Person", ...over,
});
const paid = (over: Record<string, unknown> = {}) => ({ id: "evt_1", data: { object: invoice(over) } });
const customer = { id: OWNER, email: "person@mail.com", email_confirmed_at: "2027-01-01T00:00:00Z", app_metadata: { live_customer: true } };
const database = ({ rows = [{ id: OWNER }] as unknown, error = null as unknown, user = customer as unknown, wait = 0 } = {}) => ({
  from: () => ({ select: () => ({ eq: (column: string, id: string) => ({ limit: async () => {
    // A cancelled subscription is no longer on the account; its customer is.
    if (column !== "stripe_customer_id" || id !== "cus_secret") return { data: [], error: null };
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    return { data: rows, error };
  } }) }) }),
  auth: { admin: { getUserById: () => Promise.resolve({ data: { user }, error: null }) } },
});
const wire = (status = 200) => {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const send = ((url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return Promise.resolve(new Response("{}", { status }));
  }) as unknown as typeof fetch;
  return { sent, send };
};

Deno.test("a settled invoice is one event, and a redelivery is the same event", async () => {
  const { sent, send } = wire();
  for (let i = 0; i < 2; i += 1) assertEquals(await reportSettledPayment(database(), paid(), "cus_secret", "live", env, send), "sent");
  assertEquals(sent[0], sent[1]);
  const key = await paymentKey("in_1");
  assertEquals(sent[0], { url: "https://us.i.posthog.com/i/v0/e/", body: {
    api_key: "phc_fixture", event: "membership_payment_settled", distinct_id: OWNER, uuid: key, timestamp: new Date(1_798_000_000_000).toISOString(),
    properties: { payment_key: key, stripe_mode: "live", account_class: "customer", $geoip_disable: true },
  } });
});

Deno.test("nothing about the person, the card or Stripe's own ids leaves", async () => {
  const { sent, send } = wire();
  await reportSettledPayment(database(), paid(), "cus_secret", "live", env, send);
  const text = JSON.stringify(sent);
  for (const secret of ["person@mail.com", "A Person", "cus_secret", "in_1", "sub_1", "evt_1", "1000", PRICE]) assertEquals(text.includes(secret), false, secret);
});

Deno.test("the billing reason never claims a first payment: a trial's first charge and a renewal look the same, and differ by invoice", async () => {
  assertNotEquals(await paymentKey("in_1"), await paymentKey("in_2"));
  const { sent, send } = wire();
  for (const billing_reason of ["subscription_create", "subscription_cycle"]) await reportSettledPayment(database(), paid({ billing_reason }), "cus_secret", "live", env, send);
  assertEquals(sent[0].body, sent[1].body);
});

Deno.test("a test account is a test account on a LIVE key too, and an account nobody could read is never a customer", async () => {
  const { sent, send } = wire();
  const users = [{ ...customer, app_metadata: { live_customer: true, test_account: true } }, { ...customer, email: "a@example.com" },
    { ...customer, app_metadata: {} }, null, { ...customer, id: "someone-else" }];
  for (const user of users) assertEquals(await reportSettledPayment(database({ user }), paid(), "cus_secret", "live", env, send), "sent");
  assertEquals(sent.map(({ body }) => (body.properties as Record<string, unknown>).account_class), ["test", "test", "unverified", "unverified", "unverified"]);
});

Deno.test("the invoice itself must be for the approved membership, whatever the subscription holds today", () => {
  assert(settledMembership(invoice(), PRICE));
  assert(settledMembership(invoice({ lines: { data: [line({ id: PRICE }), line("price_credit", -200)], has_more: false } }), PRICE));
  for (const over of [{ lines: { data: [line("price_other")], has_more: false } }, { lines: { data: [line(), line("price_other")], has_more: false } },
    { lines: { data: [line(), { amount: 500 }], has_more: false } }, { lines: { data: [line(), line(PRICE, null), line("price_other", "9")], has_more: false } },
    { lines: { data: [], has_more: false } }, { lines: { data: [line()], has_more: true } }, { lines: { data: [line()] } }, { lines: null }, { currency: "eur" },
    { status: "open" }, { amount_paid: 0 }, { status_transitions: {} }, { id: 7 }]) {
    assertEquals(settledMembership(invoice(over), PRICE), null, JSON.stringify(over));
  }
  assertEquals(settledMembership(invoice(), undefined), null);
});

Deno.test("NEGATIVE CONTROL: unpaid, unowned or switched off sends nothing", async () => {
  const { sent, send } = wire();
  const report = (event: unknown, db = database(), get = env) => reportSettledPayment(db, event, "cus_secret", "live", get, send);
  assertEquals(await report(paid({ amount_paid: 0 })), "not_a_payment");
  for (const db of [database({ rows: [] }), database({ rows: [{ id: OWNER }, { id: OWNER }] }), database({ rows: null, error: { message: "down" } })]) {
    assertEquals(await report(paid(), db), "no_account");
  }
  assertEquals(await report(paid(), database(), () => undefined), "off");
  assertEquals(await report(paid(), database(), (k) => k === "POSTHOG_INGEST_HOST" ? "https://elsewhere.test" : settings[k]), "off");
  assertEquals(sent.length, 0);
});

Deno.test("one deadline covers the database reads and the send; a slow one is a word, and nothing is sent afterwards", async () => {
  const { sent, send } = wire();
  const started = Date.now();
  assertEquals(await reportSettledPayment(database({ wait: 300 }), paid(), "cus_secret", "live", env, send, 40), "late");
  assert(Date.now() - started < 200);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assertEquals(sent.length, 0);
  const hang = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
  assertEquals(await reportSettledPayment(database(), paid(), "cus_secret", "live", env, hang, 40), "late");
});

Deno.test("an analytics outage is a word, never an exception", async () => {
  assertEquals(await reportSettledPayment(database(), paid(), "cus_secret", "live", env, wire(503).send), "failed");
  const broken = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
  assertEquals(await reportSettledPayment(database(), paid(), "cus_secret", "live", env, broken), "failed");
  assertEquals(await reportSettledPayment({}, paid(), "cus_secret", "live", env, broken), "failed");
});
