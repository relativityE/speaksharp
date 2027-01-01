/**
 * #1282 blocker 5 — stripe-webhook: verify signature → HYDRATE the current Stripe subscription → VALIDATE
 * the configured $10 monthly price for granting states → apply the canonical snapshot. Entitlement is
 * decided by the current subscription state, never by event action/order. Retrieval/identity/price/DB
 * uncertainty returns non-2xx so Stripe retries. checkout.session.completed alone does not grant.
 */
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handler } from "./index.ts";

const env = (key: string) => {
  const v: Record<string, string> = { STRIPE_PRO_PRICE_ID: "price_pro_1282", STRIPE_PRICE_CURRENCY: "usd", STRIPE_SECRET_KEY: "sk_test_fixture" };
  return v[key];
};

const validPrice = { id: "price_pro_1282", active: true, unit_amount: 1000, currency: "usd", recurring: { interval: "month", interval_count: 1 } };
// A subscription object as Stripe.subscriptions.retrieve returns it (price expanded on the item).
const sub = (over: Record<string, unknown> = {}) => ({
  id: "sub_1", livemode: false, status: "active", customer: "cus_1", cancel_at_period_end: false,
  items: { data: [{ price: validPrice, current_period_end: 3000 }], has_more: false }, ...over,
});

const mkStripe = (opts: { retrieveSub?: any; retrieveErr?: boolean; priceRetrieve?: any; priceErr?: boolean } = {}) => ({
  webhooks: { constructEvent: (body: string) => ({ livemode: false, ...JSON.parse(body) }) },
  subscriptions: {
    retrieve: (_id: string) => opts.retrieveErr ? Promise.reject(new Error("stripe down")) : Promise.resolve(opts.retrieveSub ?? sub()),
  },
  prices: {
    retrieve: (_id: string) => opts.priceErr ? Promise.reject(new Error("price down")) : Promise.resolve(opts.priceRetrieve ?? validPrice),
  },
});

const mkSupabase = (rpcResult: any = { data: { success: true, entitlement: "pro" }, error: null }) => {
  let capturedArgs: any = null;
  return {
    calls: () => capturedArgs,
    supabase: { rpc: (_fn: string, args: any) => { if (_fn === "apply_stripe_subscription_snapshot") capturedArgs = args; return Promise.resolve(rpcResult); } },
  };
};

const req = (event: any) => new Request("http://localhost", { method: "POST", headers: { "Stripe-Signature": "mock" }, body: JSON.stringify(event) });

Deno.test("stripe-webhook — canonical snapshot flow", async (t) => {
  await t.step('reserved checkout completion atomically applies snapshot and settlement; failed duplicate stays retryable',async()=>{
    const names:string[]=[];
    const database={rpc:async(name:string,args:Record<string,unknown>)=>{names.push(name);
      if(name==='apply_account_checkout_snapshot') {
        assertEquals(args.p_operation_id,'operation');
        assertEquals(args.p_session_id,'cs');
        assertEquals(args.p_user_id,'user_1');
        return {data:null,error:{message:'fenced'}};
      }
      return {data:{success:true,skipped:true},error:null};
    }};
    const res=await handler(req({id:'duplicate',type:'checkout.session.completed',data:{object:{id:'cs',
      client_reference_id:'user_1',metadata:{userId:'user_1',billingOperationId:'operation'},subscription:'sub_1',customer:'cus_1'}}}),
      mkStripe(),database,'secret',env);
    assertEquals(res.status,500);
    assertEquals(names,['apply_account_checkout_snapshot']);
  });
  await t.step('reserved checkout duplicate succeeds through one atomic canonical wrapper',async()=>{
    const names:string[]=[];
    const database={rpc:async(name:string,args:Record<string,unknown>)=>{
      names.push(name); assertEquals(args.p_customer_id,'cus_1'); assertEquals(args.p_subscription_id,'sub_1');
      return {data:{success:true,skipped:true},error:null};
    }};
    const res=await handler(req({id:'duplicate',type:'checkout.session.completed',data:{object:{id:'cs',
      client_reference_id:'user_1',metadata:{userId:'user_1',billingOperationId:'operation'},subscription:'sub_1',customer:'cus_1'}}}),
      mkStripe(),database,'secret',env);
    assertEquals(res.status,200); assertEquals(names,['apply_account_checkout_snapshot']);
  });
  await t.step('Edge deployed before successor schema preserves reserved checkout through the legacy RPCs',async()=>{
    const names:string[]=[];
    const database={rpc:async(name:string,args:Record<string,unknown>)=>{
      names.push(name);
      if(name==='apply_account_checkout_snapshot') return {data:null,error:{code:'PGRST202',message:'function absent from schema cache'}};
      if(name==='settle_account_checkout') assertEquals(args.p_operation_id,'operation');
      return {data:{success:true},error:null};
    }};
    const res=await handler(req({id:'pre_schema',type:'checkout.session.completed',data:{object:{id:'cs',
      client_reference_id:'user_1',metadata:{userId:'user_1',billingOperationId:'operation'},subscription:'sub_1',customer:'cus_1'}}}),
      mkStripe(),database,'secret',env);
    assertEquals(res.status,200);
    assertEquals(names,['apply_account_checkout_snapshot','apply_stripe_subscription_snapshot','settle_account_checkout']);
  });
  await t.step('ambiguous atomic RPC failure never retries through legacy mutations',async()=>{
    const names:string[]=[];
    const database={rpc:async(name:string)=>{names.push(name);return {data:null,error:{code:'08006',message:'reply lost'}};}};
    const res=await handler(req({id:'lost_reply',type:'checkout.session.completed',data:{object:{id:'cs',
      client_reference_id:'user_1',metadata:{userId:'user_1',billingOperationId:'operation'},subscription:'sub_1',customer:'cus_1'}}}),
      mkStripe(),database,'secret',env);
    assertEquals(res.status,500); assertEquals(names,['apply_account_checkout_snapshot']);
  });
  await t.step("checkout.session.completed with an active, correctly-priced sub → snapshot with user binding", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e1", type: "checkout.session.completed", created: 1000,
      data: { object: { metadata: { userId: "user_1" }, client_reference_id: "user_1", subscription: "sub_1", customer: "cus_1" } } }),
      mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls().p_status, "active");
    assertEquals(sb.calls().p_user_id, "user_1");        // first binding uses checkout metadata
    assertEquals(sb.calls().p_subscription_id, "sub_1");
    assertEquals(sb.calls().p_customer_id, "cus_1");
    assertEquals(sb.calls().p_has_approved_price, true);
    assertEquals(sb.calls().p_event_created, 1000);
  });

  await t.step("checkout.session.completed WITHOUT client_reference_id → 400 (no grant)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e2b", type: "checkout.session.completed", data: { object: {
      metadata: { userId: "user_1" }, subscription: "sub_1", customer: "cus_1",
    } } }), mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 400);
    assertEquals(sb.calls(), null);
  });

  await t.step("checkout metadata/client_reference_id mismatch → 400 (no grant)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e2c", type: "checkout.session.completed", data: { object: {
      metadata: { userId: "user_1" }, client_reference_id: "user_2", subscription: "sub_1", customer: "cus_1",
    } } }), mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 400);
    assertEquals(sb.calls(), null);
  });

  await t.step("checkout missing customer → 400 (no grant)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e2d", type: "checkout.session.completed", data: { object: {
      metadata: { userId: "user_1" }, client_reference_id: "user_1", subscription: "sub_1",
    } } }), mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 400);
    assertEquals(sb.calls(), null);
  });

  await t.step("checkout customer differs from hydrated subscription customer → non-2xx (no grant)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e2e", type: "checkout.session.completed", data: { object: {
      metadata: { userId: "user_1" }, client_reference_id: "user_1", subscription: "sub_1", customer: "cus_other",
    } } }), mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 400);
    assertEquals(sb.calls(), null);
  });

  await t.step("checkout.session.completed WITHOUT userId metadata → 400 (no grant)", async () => {
    const res = await handler(req({ id: "e2", type: "checkout.session.completed", data: { object: { metadata: {}, subscription: "sub_1" } } }),
      mkStripe(), mkSupabase().supabase, "secret", env);
    assertEquals(res.status, 400);
  });

  await t.step("subscription.updated active + valid price → snapshot 'active' (no user binding on later events)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e3", type: "customer.subscription.updated", created: 2000, data: { object: { id: "sub_1" } } }),
      mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls().p_status, "active");
    assertEquals(sb.calls().p_user_id, null);           // later events use stored identity
    assertEquals(sb.calls().p_has_approved_price, true);
  });

  await t.step("un-cancel forwards the cleared flag", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e_resumed", type: "customer.subscription.updated", created: 2400,
      data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: sub({ status: "active", cancel_at_period_end: false }) }), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls().p_status, "active");
    assertEquals(sb.calls().p_cancel_at_period_end, false);
  });

  await t.step("active sub with the WRONG price → snapshot revokes/refuses Pro, then non-2xx", async () => {
    const sb = mkSupabase();
    const wrong = sub({ items: { data: [{ price: { id: "price_other", active: true, unit_amount: 500, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] } });
    const res = await handler(req({ id: "e4", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: wrong }), sb.supabase, "secret", env);
    assertEquals(res.status, 500);
    assertEquals(sb.calls().p_has_approved_price, false);
  });

  await t.step("active sub with a 3-month interval_count → non-2xx (not monthly)", async () => {
    const bad = sub({ items: { data: [{ price: { ...validPrice, recurring: { interval: "month", interval_count: 3 } }, current_period_end: 3000 }] } });
    const res = await handler(req({ id: "e4b", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: bad }), mkSupabase().supabase, "secret", env);
    assertEquals(res.status, 500);
  });

  await t.step("past_due → snapshot 'past_due' (NO price check; does not grant)", async () => {
    const sb = mkSupabase({ data: { success: true, entitlement: "free" }, error: null });
    const res = await handler(req({ id: "e5", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: sub({ status: "past_due" }) }), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls().p_status, "past_due");
    assertEquals(sb.calls().p_has_approved_price, false);
  });

  await t.step("deleted/canceled → snapshot 'canceled' (terminal; no price check)", async () => {
    const sb = mkSupabase({ data: { success: true, entitlement: "free" }, error: null });
    const res = await handler(req({ id: "e6", type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: sub({ status: "canceled" }) }), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls().p_status, "canceled");
    assertEquals(sb.calls().p_has_approved_price, false);
  });

  await t.step("hydrated subscription missing customer → non-2xx, no snapshot", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e6b", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: sub({ customer: "" }) }), sb.supabase, "secret", env);
    assertEquals(res.status, 502);
    assertEquals(sb.calls(), null);
  });

  await t.step("subscription retrieval failure → 502 (retryable, no snapshot)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e7", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveErr: true }), sb.supabase, "secret", env);
    assertEquals(res.status, 502);
    assertEquals(sb.calls(), null);
  });

  await t.step("price identity UNCERTAIN (unexpanded price + retrieve fails) → 502 (retryable)", async () => {
    const sb = mkSupabase();
    const unexpanded = sub({ items: { data: [{ price: "price_pro_1282" }] } }); // just an id, not expanded
    const res = await handler(req({ id: "e8", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: unexpanded, priceErr: true }), sb.supabase, "secret", env);
    assertEquals(res.status, 502);
    assertEquals(sb.calls(), null);
  });

  await t.step("DB snapshot failure → 500 (retryable)", async () => {
    const res = await handler(req({ id: "e9", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe(), mkSupabase({ data: { success: false, error: "boom" }, error: null }).supabase, "secret", env);
    assertEquals(res.status, 500);
  });

  await t.step("duplicate delivery (snapshot skipped) → 200 idempotent", async () => {
    const res = await handler(req({ id: "e10", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe(), mkSupabase({ data: { success: true, skipped: true }, error: null }).supabase, "secret", env);
    assertEquals(res.status, 200);
  });

  await t.step("a non-subscription event is acknowledged and ignored (200)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e11", type: "customer.updated", data: { object: { id: "cus_1" } } }),
      mkStripe(), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls(), null); // no snapshot for a non-subscription event
  });

  await t.step("cancel_at_period_end on an active sub keeps access (status active forwarded)", async () => {
    const sb = mkSupabase();
    const res = await handler(req({ id: "e12", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: sub({ cancel_at_period_end: true }) }), sb.supabase, "secret", env);
    assertEquals(res.status, 200);
    assertEquals(sb.calls().p_status, "active");
    assertEquals(sb.calls().p_cancel_at_period_end, true);
    assertEquals(sb.calls().p_current_period_end, 3000);
  });

  // ── Stripe 2026-12-16.endive shapes ──
  const invoiceEvent = (type: string, object: Record<string, unknown>) => req({ id: "e_inv", type, created: 2000, data: { object: { id: "in_1", ...object } } });
  const madeBy = (subscription: unknown) => ({ parent: { type: "subscription_details", subscription_details: { subscription } } });

  await t.step("an invoice event is applied to the subscription its parent names", async () => {
    for (const type of ["invoice.payment_succeeded", "invoice.payment_failed"]) {
      for (const subscription of ["sub_1", { id: "sub_1" }]) {
        const sb = mkSupabase(); const asked: string[] = [];
        const stripe = mkStripe();
        stripe.subscriptions.retrieve = (id: string) => { asked.push(id); return Promise.resolve(sub()); };
        assertEquals((await handler(invoiceEvent(type, madeBy(subscription)), stripe, sb.supabase, "secret", env)).status, 200);
        assertEquals([asked, sb.calls().p_subscription_id, sb.calls().p_current_period_end], [["sub_1"], "sub_1", 3000]);
      }
    }
  });

  await t.step("a settled payment is reported after access is applied; no analytics answer, and no redelivery, changes what Stripe is told", async () => {
    const settled = { ...madeBy("sub_1"), id: "in_1", status: "paid", amount_paid: 1000, currency: "usd", status_transitions: { paid_at: 1_798_000_000 },
      lines: { data: [{ amount: 1000, pricing: { price_details: { price: env("STRIPE_PRO_PRICE_ID") } } }], has_more: false } };
    const withAnalytics = (key: string) => ({ POSTHOG_PROJECT_KEY: "phc_fixture", POSTHOG_INGEST_HOST: "https://us.i.posthog.com" } as Record<string, string>)[key] ?? env(key);
    const realFetch = globalThis.fetch;
    try {
      for (const outcome of ["accepted", "refused", "offline"]) {
        const order: string[] = []; const ids: string[] = [];
        const database = {
          rpc: (name: string) => { order.push(name); return Promise.resolve({ data: { success: true, entitlement: "pro", skipped: order.length > 3 }, error: null }); },
          from: () => ({ select: () => ({ eq: () => ({ limit: () => Promise.resolve({ data: [{ id: "11111111-1111-4111-8111-111111111111" }], error: null }) }) }) }),
          auth: { admin: { getUserById: () => Promise.resolve({ data: { user: null }, error: null }) } },
        };
        globalThis.fetch = ((_url: string, init: RequestInit) => {
          order.push("report"); ids.push(JSON.parse(String(init.body)).uuid);
          return outcome === "offline" ? Promise.reject(new Error("offline")) : Promise.resolve(new Response("{}", { status: outcome === "accepted" ? 200 : 500 }));
        }) as typeof fetch;
        for (let delivery = 0; delivery < 2; delivery += 1) {
          assertEquals((await handler(invoiceEvent("invoice.payment_succeeded", settled), mkStripe(), database, "secret", withAnalytics)).status, 200, outcome);
        }
        assertEquals([order.filter((step) => step === "report").length, order[0] !== "report", new Set(ids).size], [2, true, 1], outcome);
        // The first invoice can arrive before checkout has bound the account: refused and unreported, then counted once on redelivery.
        ids.length = 0;
        let bound = false;
        const early = { ...database, rpc: () => Promise.resolve(bound ? { data: { success: true, entitlement: "pro" }, error: null } : { data: { success: false, error: "not bound" }, error: null }) };
        const first = await handler(invoiceEvent("invoice.payment_succeeded", settled), mkStripe(), early, "secret", withAnalytics);
        assertEquals([first.status >= 500, ids.length], [true, 0], outcome);
        bound = true;
        assertEquals([(await handler(invoiceEvent("invoice.payment_succeeded", settled), mkStripe(), early, "secret", withAnalytics)).status, ids.length], [200, 1], outcome);
        // The member has since cancelled, fallen behind or moved to another price. Access follows today's subscription, and Stripe is
        // told what it was always told; the money was still paid, so it is reported once per delivery, under the same id.
        const later: [string, unknown, boolean, number][] = [["canceled", {}, false, 200], ["past_due", {}, false, 200], ["unpaid", {}, false, 200],
          ["active", sub({ items: { data: [{ current_period_end: 1_900_000_000, price: { id: "price_other" } }] } }), false, 500]];
        for (const [status, over, approved, told] of later) {
          ids.length = 0; order.length = 0;
          const seen: Record<string, unknown>[] = [];
          const now = mkStripe({ retrieveSub: { ...sub(), ...over as object, status } });
          const answer = await handler(invoiceEvent("invoice.payment_succeeded", settled), now, { ...database, rpc: (name: string, args: Record<string, unknown>) => {
            seen.push(args); return database.rpc(name); } }, "secret", withAnalytics);
          assertEquals([answer.status >= 500 ? 500 : answer.status, seen.map((args) => [args.p_status, args.p_has_approved_price]), order.at(-1), ids.length],
            [told, [[status, approved]], "report", 1], `${outcome} ${status}`);
          // NEGATIVE CONTROL: whatever the subscription says today, an invoice for something else is not a membership payment.
          await handler(invoiceEvent("invoice.payment_succeeded", { ...settled, lines: { data: [{ amount: 1000, pricing: { price_details: { price: "price_other" } } }], has_more: false } }),
            now, database, "secret", withAnalytics);
          assertEquals(ids.length, 1, `${outcome} ${status}`);
        }
        // NEGATIVE CONTROL: a failed payment, and a failed write of access, report nothing.
        ids.length = 0;
        await handler(invoiceEvent("invoice.payment_failed", settled), mkStripe(), database, "secret", withAnalytics);
        await handler(invoiceEvent("invoice.payment_succeeded", settled), mkStripe(), { ...database, rpc: () => Promise.resolve({ data: null, error: { message: "down" } }) }, "secret", withAnalytics);
        // An invoice for something else, on a subscription that holds the approved price today, is not a membership payment.
        const other = { ...settled, lines: { data: [{ amount: 1000, pricing: { price_details: { price: "price_other" } } }], has_more: false } };
        assertEquals((await handler(invoiceEvent("invoice.payment_succeeded", other), mkStripe(), database, "secret", withAnalytics)).status, 200, outcome);
        assertEquals(ids, [], outcome);
      }
    } finally { globalThis.fetch = realFetch; }
  });

  await t.step("an invoice in an older shape, or with an unreadable parent, is refused and never read as a one-off invoice", async () => {
    const refused: Record<string, unknown>[] = [{ subscription: "sub_1" }, {}, { parent: "sub_1" }, { parent: {} },
      { parent: { type: "subscription_details" } }, { parent: { type: "subscription_details", subscription_details: null } },
      { parent: { type: "something_new", subscription_details: { subscription: "sub_1" } } }, madeBy(null), madeBy(undefined), madeBy(""), madeBy(42)];
    for (const object of refused) {
      const sb = mkSupabase();
      const res = await handler(invoiceEvent("invoice.payment_failed", object), mkStripe(), sb.supabase, "secret", env);
      assertEquals([res.status, sb.calls()], [502, null], JSON.stringify(object));
    }
  });

  await t.step("an invoice Stripe says has no subscription is acknowledged and changes nothing", async () => {
    for (const parent of [null, { type: "quote_details", quote_details: { quote: "qt_1" }, subscription_details: null }]) {
      const sb = mkSupabase();
      const res = await handler(invoiceEvent("invoice.payment_succeeded", { parent }), mkStripe(), sb.supabase, "secret", env);
      assertEquals([res.status, sb.calls()], [200, null], JSON.stringify(parent));
    }
  });

  await t.step("access is never granted without the paid item's own period end", async () => {
    for (const item of [{ price: validPrice }, { price: validPrice, current_period_end: null }, { price: validPrice, current_period_end: 0 },
      { price: validPrice, current_period_end: "3000" }]) {
      const sb = mkSupabase();
      // The old top-level field is there and must not be used instead.
      const res = await handler(req({ id: "e13", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
        mkStripe({ retrieveSub: sub({ current_period_end: 3000, items: { data: [item], has_more: false } }) }), sb.supabase, "secret", env);
      assertEquals([res.status, sb.calls()], [502, null], JSON.stringify(item));
    }
  });

  await t.step("two items at the approved price, or an incomplete item list: no access is granted, and a removal still applies", async () => {
    const item = { price: validPrice, current_period_end: 3000 };
    for (const items of [{ data: [item, { ...item, current_period_end: 9000 }], has_more: false }, { data: [item], has_more: true }, { data: [item] }]) {
      for (const [status, expected] of [["active", 502], ["trialing", 502], ["past_due", 200], ["canceled", 200]] as const) {
        const sb = mkSupabase({ data: { success: true, entitlement: "free" }, error: null });
        const res = await handler(req({ id: "e16", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
          mkStripe({ retrieveSub: sub({ status, items }) }), sb.supabase, "secret", env);
        assertEquals([res.status, sb.calls()?.p_status ?? null, sb.calls()?.p_has_approved_price ?? null],
          expected === 502 ? [502, null, null] : [200, status, false], `${status} ${JSON.stringify(items).slice(-20)}`);
      }
    }
  });

  await t.step("the period end is the approved price's item, not another item's", async () => {
    const sb = mkSupabase();
    const items = { data: [{ price: { ...validPrice, id: "price_other" }, current_period_end: 9000 }, { price: validPrice, current_period_end: 3000 }], has_more: false };
    const res = await handler(req({ id: "e14", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
      mkStripe({ retrieveSub: sub({ items }) }), sb.supabase, "secret", env);
    assertEquals([res.status, sb.calls().p_current_period_end], [200, 3000]);
  });

  await t.step("a state that removes access is applied even when its period end is unreadable", async () => {
    for (const status of ["past_due", "unpaid", "canceled"]) {
      const sb = mkSupabase({ data: { success: true, entitlement: "free" }, error: null });
      const res = await handler(req({ id: "e15", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } }),
        mkStripe({ retrieveSub: sub({ status, cancel_at_period_end: true, items: { data: [] } }) }), sb.supabase, "secret", env);
      // The database refuses a scheduled cancellation without a period end, so the flag must not hold the removal up.
      assertEquals([res.status, sb.calls().p_status, sb.calls().p_has_approved_price, sb.calls().p_cancel_at_period_end, sb.calls().p_current_period_end],
        [200, status, false, false, null]);
    }
  });
});
