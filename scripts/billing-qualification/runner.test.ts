// #1294 — EXECUTED integration proof (Deno): the REAL stripe-webhook handler + an ephemeral migrated PGlite
// database + a faithful, RECORDING fake Stripe. Proves the full test-clock lifecycle drives correct DB
// entitlement, that failed payments are actually recovered (not scripted active), and asserts the exact Stripe
// request shapes + ordering. No live Stripe, no production Supabase. It mirrors the real SDK surface:
// livemode comes from Balance (not Account), and the subscription only becomes active again once the failed
// invoice is genuinely paid.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import Stripe from "npm:stripe@23.4.0";
import { STRIPE_API_VERSION } from "../../backend/supabase/functions/_shared/stripeApi.ts";
import { handler } from "../../backend/supabase/functions/stripe-webhook/index.ts";
import { runBillingQualification, assertStripeTestMode, applyEvent, REQUIRED_PHASES } from "./runner.ts";
import { migratedDb, effectiveTier } from "./pglite_supabase.ts";

// The REAL Stripe SDK signature verifier (pure crypto, no network). The fake Stripe delegates webhook
// verification to this, so every event's signature scheme AND ~5-min timestamp tolerance are genuinely
// enforced — a stale or forged signature is rejected exactly as Stripe would reject it in production.
const REAL_VERIFIER = new Stripe("sk_test_verifieronly", { apiVersion: STRIPE_API_VERSION });

const PRICE = "price_test_pro";
const OK_PM = "pm_card_visa";
const FAIL_PM = "pm_card_chargeCustomerFail";
const TEST_PRICE = { id: PRICE, livemode: false, active: true, recurring: { interval: "month", interval_count: 1 }, unit_amount: 1000, currency: "usd" };

// A faithful fake Stripe driven as a state machine — subscription status changes only via the real operations
// (failing card + advance → past_due; invoices.pay → active; scheduled cancel + advance → canceled).
function fakeStripe(opts: { livemode?: boolean; failCleanup?: boolean; badCustomer?: boolean } = {}) {
  const calls: Array<{ m: string; a?: unknown }> = [];
  const rec = (m: string, a?: unknown) => { calls.push({ m, a }); };
  const deleted = new Set<string>();
  let status = "active";
  let cancelAPE = false;
  let pendingFailure = false;
  // Real Stripe: attaching a test token (pm_card_visa) materialises a NEW payment method with its own id; the
  // token itself is never attached, so using it as the default or to pay is rejected — the 09-21 canary failure.
  const attached = new Map<string, string>(); // attached id -> the token it came from
  let pmSeq = 0;
  const requireAttached = (pm: unknown) => {
    if (typeof pm !== "string" || !attached.has(pm)) {
      return Promise.reject(Object.assign(new Error(`The customer does not have a payment method with the ID ${String(pm)}. The payment method must be attached to the customer.`), { code: "resource_missing" }));
    }
    return null;
  };
  const subObj = () => ({
    id: "sub_1", livemode: false, status, customer: opts.badCustomer ? null : "cus_1", cancel_at_period_end: cancelAPE,
    latest_invoice: "in_1", items: { data: [{ price: TEST_PRICE, current_period_end: 4_100_000_000 }], has_more: false },
  });
  return {
    calls,
    balance: { retrieve: () => { rec("balance.retrieve"); return Promise.resolve({ livemode: opts.livemode ?? false }); } },
    prices: { retrieve: (id: string) => { rec("prices.retrieve", id); return Promise.resolve(TEST_PRICE); } },
    customers: {
      create: (p: unknown) => { rec("customers.create", p); return Promise.resolve({ id: "cus_1" }); },
      update: (id: string, p: Record<string, unknown>) => {
        rec("customers.update", { id, p });
        const settings = (p.invoice_settings ?? {}) as { default_payment_method?: string };
        if (settings.default_payment_method !== undefined) {
          const refused = requireAttached(settings.default_payment_method);
          if (refused) return refused;
          pendingFailure = attached.get(settings.default_payment_method) === FAIL_PM;
        }
        return Promise.resolve({ id });
      },
    },
    attached,
    paymentMethods: {
      attach: (pm: string, p: unknown) => {
        rec("paymentMethods.attach", { pm, p });
        const id = `pm_attached_${++pmSeq}`;
        attached.set(id, pm);
        return Promise.resolve({ id, object: "payment_method" });
      },
    },
    invoices: {
      pay: (id: string, p: Record<string, unknown>) => {
        rec("invoices.pay", { id, p });
        const refused = requireAttached(p.payment_method);
        if (refused) return refused;
        status = "active";
        return Promise.resolve({ id, status: "paid" });
      },
    },
    subscriptions: {
      create: (p: unknown) => { rec("subscriptions.create", p); status = "active"; return Promise.resolve(subObj()); },
      update: (id: string, p: Record<string, unknown>) => { rec("subscriptions.update", { id, p }); if (p.cancel_at_period_end === true) cancelAPE = true; return Promise.resolve(subObj()); },
      retrieve: (id: string) => { rec("subscriptions.retrieve", id); return Promise.resolve(subObj()); },
    },
    testHelpers: {
      testClocks: {
        create: (p: unknown) => { rec("testClocks.create", p); return Promise.resolve({ id: "clock_1", status: "ready" }); },
        advance: (id: string, p: unknown) => {
          rec("testClocks.advance", { id, p });
          if (pendingFailure) { status = "past_due"; pendingFailure = false; }
          else if (cancelAPE && status === "active") { status = "canceled"; }
          return Promise.resolve({ id, status: "advancing" });
        },
        retrieve: (id: string) => { rec("testClocks.retrieve", id); if (deleted.has(id)) return Promise.reject(Object.assign(new Error("No such test clock"), { code: "resource_missing" })); return Promise.resolve({ id, status: "ready", deleted: opts.failCleanup ? false : undefined }); },
        del: (id: string) => { rec("testClocks.del", id); if (!opts.failCleanup) deleted.add(id); return Promise.resolve({ id, deleted: !opts.failCleanup }); },
      },
    },
    // Delegate to the REAL Stripe verifier so the runner's signature (scheme + fresh timestamp) is truly proven.
    webhooks: { constructEventAsync: (body: string, sig: string, secret: string) => REAL_VERIFIER.webhooks.constructEventAsync(body, sig, secret) },
  };
}

const baseDeps = (stripe: ReturnType<typeof fakeStripe>) => ({
  stripe, handler, secretKey: "sk_test_x", webhookSecret: "whsec_test", priceId: PRICE,
  frozenTime: 1_700_000_000, clockTimeoutMs: 5_000, okPaymentMethod: OK_PM, failPaymentMethod: FAIL_PM, log: () => {},
});

Deno.test("full lifecycle proves every phase, with a REAL failed-invoice recovery", async () => {
  const stripe = fakeStripe();
  const out = await runBillingQualification(baseDeps(stripe));
  assertEquals(out.result, "PASSED");
  assertEquals(out.phases, REQUIRED_PHASES);

  // SHAPE: subscription created with a real nested items array (the old encoder produced items=[object Object]).
  const created = stripe.calls.find((c) => c.m === "subscriptions.create")!.a as { items: unknown[]; expand: unknown; billing_mode: unknown };
  assertEquals(created.items, [{ price: PRICE }]);
  // Stripe 2026 has no invoice.payment_intent to expand, and the plan is billed the way Checkout sets it.
  assertEquals([created.expand, created.billing_mode], [["latest_invoice"], { type: "classic" }]);
  // SHAPE: the failed invoice is genuinely paid with the good card (not a scripted active state).
  const pay = stripe.calls.find((c) => c.m === "invoices.pay")!;
  assertEquals((pay.a as { id: string }).id, "in_1");
  const paidWith = (pay.a as { p: { payment_method: string } }).p.payment_method;
  assertEquals(stripe.attached.get(paidWith), OK_PM, "the failed invoice is paid with the ATTACHED good card, not the token");
  // Every default set is an attached id; the good card is attached once and reused for recovery (no re-attach).
  const defaults = stripe.calls.filter((c) => c.m === "customers.update")
    .map((c) => ((c.a as { p: { invoice_settings?: { default_payment_method?: string } } }).p.invoice_settings?.default_payment_method))
    .filter((v): v is string => v !== undefined);
  assertEquals(defaults.map((d) => stripe.attached.get(d)), [OK_PM, FAIL_PM, OK_PM]);
  assertEquals(defaults[0], defaults[2], "recovery reuses the already attached good card");
  assertEquals(defaults[2], paidWith);
  assertEquals(stripe.calls.filter((c) => c.m === "paymentMethods.attach").map((c) => (c.a as { pm: string }).pm), [OK_PM, FAIL_PM]);

  // ORDERING: preflight before creation; every clock advance is polled; recovery pay happens AFTER the failing
  // default is set and BEFORE the scheduled cancellation; cleanup verifies the clock is gone last.
  const order = stripe.calls.map((c) => c.m);
  assert(order.indexOf("balance.retrieve") < order.indexOf("testClocks.create"), "preflight precedes creation");
  const payIdx = order.indexOf("invoices.pay");
  const cancelIdx = order.findIndex((m, i) => m === "subscriptions.update" && (stripe.calls[i].a as { p?: { cancel_at_period_end?: unknown } }).p?.cancel_at_period_end === true);
  assert(payIdx > 0 && payIdx < cancelIdx, "the failed invoice is paid before scheduling cancellation");
  for (let i = 0; i < order.length; i++) if (order[i] === "testClocks.advance") assertEquals(order[i + 1], "testClocks.retrieve", "every advance is followed by a clock-ready poll");
  assert(order.includes("testClocks.del"), "the run-owned clock is deleted");
});

Deno.test("real webhook lifecycle settles an owned checkout and preserves the legacy no-operation path", async (t) => {
  for (const reserved of [false, true]) {
    await t.step(reserved ? "owned open reservation" : "legacy completion without a reservation", async () => {
      let settlements = 0;
      const out = await runBillingQualification({
        ...baseDeps(fakeStripe()),
        makeDb: async (userId) => {
          const fixture = await migratedDb(userId);
          let operation: string | null = null;
          if (reserved) {
            operation = (await fixture.db.query<{ id: string }>(
              "SELECT public.begin_account_checkout($1) AS id", [userId],
            )).rows[0].id;
            await fixture.db.query("SELECT public.record_account_checkout($1,$2,$3)",
              [userId, operation, "cs_test_billing_qualification"]);
          }
          return {
            ...fixture,
            supabase: {
              rpc: async (fn, args) => {
                const result = await fixture.supabase.rpc(fn, args);
                if (fn === "settle_account_checkout") {
                  settlements++;
                  assertEquals(result.error, null);
                  assertEquals(args.p_session_id, "cs_test_billing_qualification");
                  const rows = (await fixture.db.query(
                    "SELECT operation_id,user_id,session_id,phase FROM public.account_checkout_operations",
                  )).rows;
                  assertEquals(rows, reserved ? [{
                    operation_id: operation, user_id: userId,
                    session_id: "cs_test_billing_qualification", phase: "settled",
                  }] : []);
                }
                return result;
              },
            },
          };
        },
      });
      assertEquals(out.phases, REQUIRED_PHASES);
      assertEquals(settlements, 1);
    });
  }
});

Deno.test("each webhook is signed with a FRESH timestamp; a stale one is rejected by the real verifier", async () => {
  // Sanity: the default (fresh) path is accepted end-to-end by the REAL verifier — the full lifecycle passes.
  assertEquals((await runBillingQualification(baseDeps(fakeStripe()))).result, "PASSED");

  // Force every signature ~10 min in the past — beyond Stripe's ~5-min tolerance. The real verifier must reject
  // the FIRST event, so the run fails at checkout and never advances into the subscription lifecycle. This is
  // exactly the production failure mode of reusing the job's original timestamp across a multi-day test clock.
  const stripe = fakeStripe();
  await assertRejects(
    () => runBillingQualification({ ...baseDeps(stripe), signingNowSeconds: () => Math.floor(Date.now() / 1000) - 600 }),
    Error,
    "handler returned HTTP",
  );
  assert(!stripe.calls.some((c) => c.m === "invoices.pay"), "a rejected signature must not advance to invoice recovery");
});

Deno.test("preflight uses Balance.livemode and fails closed on any live/misaligned signal", () => {
  assertStripeTestMode({ secretKey: "sk_test_x", livemode: false, price: TEST_PRICE }); // ok
  const bad: Array<[Record<string, unknown>, string]> = [
    [{ secretKey: "sk_live_x", livemode: false, price: TEST_PRICE }, "LIVE Stripe secret key"],
    [{ secretKey: "rk_x", livemode: false, price: TEST_PRICE }, "TEST secret key"],
    [{ secretKey: "sk_test_x", livemode: undefined, price: TEST_PRICE }, "did not prove livemode=false"], // Account has no livemode → undefined
    [{ secretKey: "sk_test_x", livemode: true, price: TEST_PRICE }, "did not prove livemode=false"],
    [{ secretKey: "sk_test_x", livemode: false, price: { ...TEST_PRICE, livemode: true } }, "LIVE object"],
    [{ secretKey: "sk_test_x", livemode: false, price: { ...TEST_PRICE, unit_amount: 500 } }, "$10 amount"],
  ];
  for (const [cfg, msg] of bad) {
    try { assertStripeTestMode(cfg as never); throw new Error("expected throw"); }
    catch (e) { assertStringIncludes((e as Error).message, msg); }
  }
});

Deno.test("a live key aborts before ANY object is created (via the real Balance livemode)", async () => {
  const stripe = fakeStripe({ livemode: true });
  await assertRejects(() => runBillingQualification(baseDeps(stripe)), Error, "did not prove livemode=false");
  assert(!stripe.calls.some((c) => ["testClocks.create", "customers.create", "subscriptions.create"].includes(c.m)), "no object created on a live-mode mismatch");
});

Deno.test("the handler refuses a LIVE event, and any event when its key states no mode, before touching the database", async () => {
  const untouched = { rpc: () => { throw new Error("the database was called"); } };
  const event = { id: "evt_mode", type: "customer.subscription.updated", created: 1_700_000_000, data: { object: { id: "sub_1" } } };
  await assertRejects(() => applyEvent(baseDeps(fakeStripe()), untouched, { ...event, livemode: true }, "live event"), Error, "handler returned HTTP 400");
  await assertRejects(() => applyEvent({ ...baseDeps(fakeStripe()), secretKey: "" }, untouched, event, "no key"), Error, "handler returned HTTP 500");
});

Deno.test("a non-2xx handler response rejects the phase; cleanup still deletes the clock", async () => {
  const stripe = fakeStripe({ badCustomer: true }); // hydrated identity incomplete → handler non-2xx on checkout
  await assertRejects(() => runBillingQualification(baseDeps(stripe)), Error, "handler returned HTTP");
  assert(stripe.calls.some((c) => c.m === "testClocks.del"), "the clock is deleted even on a mid-lifecycle failure");
});

Deno.test("when the lifecycle AND cleanup both fail, BOTH are preserved (AggregateError)", async () => {
  const stripe = fakeStripe({ badCustomer: true, failCleanup: true });
  const err = await runBillingQualification(baseDeps(stripe)).then(() => null, (e) => e);
  assert(err instanceof AggregateError, "an AggregateError preserves both failures");
  const msgs = (err as AggregateError).errors.map((e) => (e as Error).message).join("\n");
  assertStringIncludes(msgs, "handler returned HTTP");     // the original lifecycle failure
  assertStringIncludes(msgs, "cleanup failed");            // the leaked-fixture evidence
});

// J9.b review (#1937): the same test event delivered twice through the REAL handler into the migrated ledger. No Stripe
// call, no hosted run: the fake Stripe only answers the handler's own subscription read. The first delivery binds Pro. By
// design (migration 1290) every delivery re-applies the hydrated snapshot and the ledger receipt is audit state, so the
// second delivery leaves exactly one receipt, and the only change in any public table is the profile's updated_at moving
// forward: entitlement, billing identity, period and ledger are unchanged.
async function publicTables(db: Awaited<ReturnType<typeof migratedDb>>["db"]): Promise<Record<string, string[]>> {
  const names = (await db.query<{ t: string }>(
    "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1",
  )).rows.map((r) => r.t);
  const out: Record<string, string[]> = {};
  for (const name of names) {
    out[name] = (await db.query<{ r: string }>(`SELECT to_jsonb(x)::text AS r FROM public."${name.replaceAll('"', '""')}" x ORDER BY 1`))
      .rows.map((r) => r.r);
  }
  return out;
}

/** The public tables with each profile's updated_at set aside, returned separately so the test can bound that one change. */
async function tablesBesideTouch(db: Awaited<ReturnType<typeof migratedDb>>["db"]): Promise<{ rows: Record<string, string[]>; touched: string[] }> {
  const rows = await publicTables(db);
  const profiles = rows.user_profiles.map((r) => JSON.parse(r) as Record<string, unknown>);
  rows.user_profiles = profiles.map(({ updated_at: _touched, ...rest }) => JSON.stringify(rest));
  return { rows, touched: profiles.map((p) => String(p.updated_at)) };
}

Deno.test("the same event delivered twice through the REAL handler is applied once and leaves entitlement and the ledger unchanged", async (t) => {
  const userId = "00000000-0000-0000-0000-00000000b111";
  const checkout = (frozen: number) => ({
    id: "evt_dup_checkout", type: "checkout.session.completed", created: frozen,
    data: { object: { id: "cs_test_billing_qualification", metadata: { userId }, client_reference_id: userId, subscription: "sub_1", customer: "cus_1" } },
  });
  const updated = (frozen: number) => ({ id: "evt_dup_update", type: "customer.subscription.updated", created: frozen + 60, data: { object: { id: "sub_1" } } });
  for (const reserved of [false, true]) {
    await t.step(reserved ? "an owned open checkout reservation" : "a checkout without a reservation", async () => {
      const deps = baseDeps(fakeStripe());
      const { db, supabase } = await migratedDb(userId);
      const snapshots: unknown[] = [];
      const recording = { rpc: async (fn: string, args: Record<string, unknown>) => {
        const r = await supabase.rpc(fn, args);
        if (fn === "apply_stripe_subscription_snapshot") snapshots.push(r);
        return r;
      } };
      try {
        if (reserved) {
          const op = (await db.query<{ id: string }>("SELECT public.begin_account_checkout($1) AS id", [userId])).rows[0].id;
          await db.query("SELECT public.record_account_checkout($1,$2,$3)", [userId, op, "cs_test_billing_qualification"]);
        }
        const receipts = async (id: string) => (await db.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM public.processed_webhook_events WHERE event_id = $1", [id])).rows[0].n;
        assertEquals(await effectiveTier(db, userId), "free");
        for (const event of [checkout(deps.frozenTime), updated(deps.frozenTime)]) {
          await applyEvent(deps, recording, event, `${event.type} first delivery`);
          assertEquals(await effectiveTier(db, userId), "pro");
          assertEquals(await receipts(event.id), 1);
          const once = await tablesBesideTouch(db);
          const before = snapshots.length;
          // The identical event again, freshly signed as Stripe's retry would be: still 2xx, still one receipt, and nothing
          // changed but the profile's updated_at, which only moves forward.
          await applyEvent(deps, recording, event, `${event.type} duplicate delivery`);
          assertEquals(snapshots.length, before + 1, "the duplicate reached the real snapshot RPC, not an early return");
          assertEquals(await receipts(event.id), 1);
          const twice = await tablesBesideTouch(db);
          assertEquals(twice.rows, once.rows);
          assertEquals(twice.touched.length, 1);
          assert(Date.parse(twice.touched[0]) >= Date.parse(once.touched[0]), "updated_at never moves backward");
          assertEquals(await effectiveTier(db, userId), "pro");
        }
        if (reserved) {
          assertEquals((await db.query("SELECT phase FROM public.account_checkout_operations")).rows, [{ phase: "settled" }]);
        }
      } finally {
        await db.close();
      }
    });
  }
});
