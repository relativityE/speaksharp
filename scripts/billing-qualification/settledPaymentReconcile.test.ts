import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { paymentKey } from "../../backend/supabase/functions/_shared/settledPayment.ts";
import { certified, reconcile, type Report, run } from "./settledPaymentReconcile.ts";

const PRICE = "price_member";
const DAY = 86_400;
const NOW = 1_800_000_000;
const FROM = NOW - 20 * DAY;
const TO = NOW - 2 * DAY;
const line = (price: unknown = PRICE, amount: unknown = 1000) => ({ amount, pricing: { price_details: { price } } });
const invoice = (id: string, over: Record<string, unknown> = {}, paid_at = FROM + 10) => ({
  id, status: "paid", amount_paid: 1000, currency: "usd", status_transitions: { paid_at }, created: paid_at,
  parent: { type: "subscription_details", subscription_details: { metadata: { userId: `user-${id}` } } }, lines: { data: [line()], has_more: false }, ...over,
});
const report = async (id: string, over: Partial<Report> = {}): Promise<Report> => ({ key: await paymentKey(id), classes: ["customer"], accounts: [`user-${id}`], ...over });
const clean = { settled: 0, reported: 0, missing: 0, unexpected: 0, misattributed: 0, unverified: 0, incomplete: 0, test: 0, other: 0 };
const check = async (invoices: unknown[], reports: Report[], want: Partial<typeof clean>, ok: boolean) => {
  const got = await reconcile(invoices, reports, PRICE, FROM, TO);
  assertEquals([got, certified(got)], [{ ...clean, ...want }, ok]);
};

Deno.test("certified: every membership payment reported once, for its own customer; duplicates, other periods and other products change nothing", async () => {
  await check([invoice("in_1"), invoice("in_1"), invoice("in_2"), invoice("in_3", {}, FROM - 1), invoice("in_4", {}, TO), invoice("in_5", { amount_paid: 0 }),
    invoice("in_6", { lines: { data: [line("price_other")], has_more: false } })], [await report("in_1"), await report("in_2", { classes: ["test"] })],
  { settled: 2, reported: 2, test: 1, other: 2 }, true);
  await check([], [], {}, true);
});

Deno.test("NEGATIVE CONTROL: each way the paid number can be wrong is its own count, and none of them is certified", async () => {
  const one = [invoice("in_1")];
  await check(one, [], { settled: 1, missing: 1 }, false);
  await check([], [await report("in_9")], { unexpected: 1 }, false);
  // Left out of the funnel, which counts only `customer`.
  for (const classes of [["unverified"], [""], [], ["customer", "unverified"]]) await check(one, [await report("in_1", { classes })], { settled: 1, reported: 1, unverified: 1 }, false);
  for (const accounts of [["someone-else"], [], ["user-in_1", "someone-else"]]) await check(one, [await report("in_1", { accounts })], { settled: 1, reported: 1, misattributed: 1 }, false);
  await check([invoice("in_1", { parent: null })], [await report("in_1")], { settled: 1, reported: 1, misattributed: 1 }, false);
});

Deno.test("NEGATIVE CONTROL: an invoice nobody can judge is counted as incomplete, never dropped", async () => {
  for (const over of [{ lines: { data: [line()], has_more: true } }, { lines: { data: [line()] } }, { lines: null }, { lines: { data: [], has_more: false } },
    { lines: { data: [line(), line("price_other")], has_more: false } }, { lines: { data: [line(null)], has_more: false } }, { lines: { data: [{ amount: 1000 }], has_more: false } },
    { status: "open" }, { status_transitions: {} }, { currency: "eur" }, { amount_paid: null }, { id: 7 }]) {
    await check([invoice("in_1", over)], [], { incomplete: 1 }, false);
  }
  await check([undefined, null], [], { incomplete: 2 }, false);
});

const settings = { STRIPE_SECRET_KEY: "rk_test_fixture", STRIPE_PRO_PRICE_ID: PRICE, POSTHOG_PERSONAL_API_KEY: "phx_fixture", POSTHOG_PROJECT_ID: "1", POSTHOG_API_HOST: "https://us.posthog.com" };
const server = (answers: unknown[], status = 200) => {
  const asked: { method: string; url: URL }[] = [];
  const send = ((url: string, init: RequestInit) => {
    asked.push({ method: init.method ?? "GET", url: new URL(url) });
    return Promise.resolve(new Response(JSON.stringify(answers.shift() ?? null), { status }));
  }) as unknown as typeof fetch;
  return { asked, send };
};
const event = (object: unknown, over = {}) => ({ id: "evt_1", type: "invoice.payment_succeeded", livemode: false, data: { object }, ...over });
const row = async (id: string) => [await paymentKey(id), ["customer"], [`user-${id}`]];

Deno.test("reads every page of payment events, and every line of a long invoice, however old it is; changes nothing in Stripe", async () => {
  const old = invoice("in_2", { created: FROM - 200 * DAY, lines: { data: [line()], has_more: true } });
  const { asked, send } = server([{ data: [event(invoice("in_1"))], has_more: true }, { data: [event(old)], has_more: false },
    { data: [{ id: "il_1", ...line() }], has_more: true }, { data: [{ id: "il_2", ...line() }], has_more: false }, { results: [await row("in_1"), await row("in_2")] }]);
  assertEquals(await run(FROM, TO, settings, send, NOW), { ...clean, settled: 2, reported: 2 });
  assertEquals(asked.map(({ method, url }) => `${method} ${url.hostname}${url.pathname}`), ["GET api.stripe.com/v1/events", "GET api.stripe.com/v1/events",
    "GET api.stripe.com/v1/invoices/in_2/lines", "GET api.stripe.com/v1/invoices/in_2/lines", "POST us.posthog.com/api/projects/1/query/"]);
  // The population is when Stripe took the payment, never when the invoice was made.
  assertEquals([asked[0].url.searchParams.get("type"), asked[0].url.searchParams.get("created[gte]")], ["invoice.payment_succeeded", String(FROM)]);
  assertEquals([asked[1].url.searchParams.get("starting_after"), asked[3].url.searchParams.get("starting_after")], ["evt_1", "il_1"]);
});

Deno.test("a long invoice whose later lines are for something else is not a clean membership payment", async () => {
  const long = invoice("in_1", { lines: { data: [line()], has_more: true } });
  const { send } = server([{ data: [event(long)], has_more: false }, { data: [line(), line("price_other")], has_more: false }, { results: [] }]);
  assertEquals(await run(FROM, TO, settings, send, NOW), { ...clean, incomplete: 1 });
});

Deno.test("NEGATIVE CONTROL: a period Stripe no longer holds, or one that is not over, is refused before anything is read", async () => {
  const { asked, send } = server([]);
  await assertRejects(() => run(NOW - 30 * DAY, TO, settings, send, NOW), Error, "stays unverified");
  await assertRejects(() => run(FROM, NOW, settings, send, NOW), Error, "ended at least a day ago");
  await assertRejects(() => run(TO, FROM, settings, send, NOW), Error, "empty");
  await assertRejects(() => run(FROM, TO, { ...settings, STRIPE_SECRET_KEY: "unknown" }, send, NOW), Error, "live or test");
  assertEquals(asked.length, 0);
});

Deno.test("NEGATIVE CONTROL: a list that could not be read in full is an error, never a certificate", async () => {
  const empty = { data: [], has_more: false };
  await assertRejects(() => run(FROM, TO, settings, server([{}], 403).send, NOW));
  for (const answers of [[{ data: [] }], [{ data: [], has_more: true }], [{ data: [event(invoice("in_1"), { livemode: true })], has_more: false }],
    [{ data: [event(invoice("in_1"), { type: "invoice.paid" })], has_more: false }], [empty, { error: "x" }], [empty, { results: [["key"]] }], [empty, { results: Array(10_000).fill(["k", [], []]) }]]) {
    await assertRejects(() => run(FROM, TO, settings, server(answers).send, NOW));
  }
});
