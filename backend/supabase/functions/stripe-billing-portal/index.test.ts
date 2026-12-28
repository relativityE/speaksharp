import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handler } from "./index.ts";
import { billingCredential } from "../_shared/billingPortalOperation.ts";

function request(method = "POST", body?: string) {
  return new Request("http://localhost/stripe-billing-portal", {
    method,
    headers: {
      Authorization: "Bearer valid-token",
      "Content-Type": "application/json",
    },
    body,
  });
}

const env = (key: string) => {
  const values: Record<string, string> = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_ANON_KEY: "anon-key",
    STRIPE_SECRET_KEY: "sk_live_testsecret",
    SITE_URL: "https://speaksharp-public.vercel.app",
  };
  return values[key];
};

const createSupabase = (stripeCustomerId: string | null, stripeSubscriptionId: string | null = "sub_123") => () =>
  ({
    auth: {
      getUser: () =>
        Promise.resolve({
          data: { user: { id: "user-123", email: "user@customer-mail.com", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider: "email", live_customer: true } } },
          error: null,
        }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: { stripe_customer_id: stripeCustomerId, stripe_subscription_id: stripeSubscriptionId },
              error: null,
            }),
        }),
      }),
    }),
  }) as any;

const OPENING = "11111111-1111-4111-8111-111111111111";
/** The database's answer to an opening: its id, null while the account is being deleted, or an error. */
const fence = (answer: unknown = OPENING, error: unknown = null, asked: unknown[] = []) => () =>
  ({ rpc: (name: string, args: unknown) => { asked.push([name, args]); return Promise.resolve({ data: answer, error }); } }) as any;
const REQUEST = { customer: "cus_123", flow: "manage", subscription: null, returnUrl: "https://speaksharp-public.vercel.app/account?billing=returned", credential: await billingCredential("sk_live_testsecret") };
const BEGAN = ["begin_account_portal_v1", { p_user_id: "user-123", p_request: REQUEST }];
const FINISHED = ["finish_account_portal_v1", { p_user_id: "user-123", p_operation_id: OPENING }];

Deno.test("stripe-billing-portal edge function", async (t) => {
  await t.step("a worker started with the other mode's key asks nobody anything, on either side of the change", async () => {
    for (const [key, captured, status] of [["sk_live_testsecret", "test", 403], ["sk_test_synthetic", "live", 403], ["sk_live_testsecret", "live", 200]] as const) {
      const asked: unknown[] = [];
      const res = await handler(request(), { getEnv: (name) => name === "STRIPE_SECRET_KEY" ? key : env(name), stripeClientMode: captured,
        createSupabase: () => { asked.push("account"); return createSupabase("cus_123")(); }, createAdmin: fence(OPENING, null, asked),
        stripeClient: { billingPortal: { sessions: { create: async () => { asked.push("stripe"); return { url: "https://billing.stripe.com/session/test" }; } } } } });
      assertEquals([res.status, asked.length > 0], [status, status === 200]);
    }
  });

  await t.step("an account being deleted, or an unreadable fence, opens no billing session", async () => {
    for (const [admin, status] of [[fence(null), 403], [fence(true), 500], [fence(OPENING, { code: "x" }), 500]] as const) {
      let stripeCalled = false;
      const res = await handler(request(), { getEnv: env, createSupabase: createSupabase("cus_123"), createAdmin: admin,
        stripeClient: { billingPortal: { sessions: { create: async () => { stripeCalled = true; return { url: "https://billing.stripe.com/unexpected" }; } } } } });
      assertEquals(res.status, status);
      assertEquals(stripeCalled, false);
    }
    // CONTROL: recorded for the signed-in account before Stripe is asked, and cleared once Stripe has answered.
    const asked: unknown[] = [];
    const ok = await handler(request(), { getEnv: env, createSupabase: createSupabase("cus_123"), createAdmin: fence(OPENING, null, asked),
      stripeClient: { billingPortal: { sessions: { create: async (_params, options) => { asked.push(options); return { url: "https://billing.stripe.com/session/test" }; } } } } });
    assertEquals(ok.status, 200);
    assertEquals(asked, [BEGAN, { idempotencyKey: `billing-portal:${OPENING}` }, FINISHED]);
  });

  await t.step("an opening is cleared when Stripe refuses it, and stays held when Stripe's answer is lost", async () => {
    for (const [error, cleared] of [[{ statusCode: 400 }, true], [{ statusCode: 500 }, false], [new Error("connection lost"), false],
      [{ statusCode: 409 }, false], [{ statusCode: 429 }, false], [{ statusCode: 400, type: "StripeIdempotencyError" }, false]] as const) {
      const asked: unknown[] = [];
      const res = await handler(request(), { getEnv: env, createSupabase: createSupabase("cus_123"), createAdmin: fence(OPENING, null, asked),
        stripeClient: { billingPortal: { sessions: { create: () => Promise.reject(error) } } } });
      assertEquals(res.status, 500);
      assertEquals(asked, cleared ? [BEGAN, FINISHED] : [BEGAN]);
    }
  });

  await t.step("reports the settings it runs with to the release operator only, before any account or Stripe work", async () => {
    const ID = "33333333-3333-4333-8333-333333333333", deployment = `fixture-project_${ID}_2`;
    const settings: Record<string, string> = { SUPABASE_URL: "https://fixture-project.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service",
      STRIPE_SECRET_KEY: "sk_live_synthetic", PAYMENTS_ENABLED: "true", SITE_URL: "https://app.example.org", STRIPE_PRO_PRICE_ID: "price_1",
      DENO_DEPLOYMENT_ID: deployment, SB_REGION: "us-east-1", SB_EXECUTION_ID: ID };
    const ask = (bearer: string, held: "live" | "test") => handler(new Request("https://fixture-project.supabase.co/functions/v1/stripe-billing-portal?__operator_config=1", {
      method: "POST", headers: { Authorization: `Bearer ${bearer}` }, body: JSON.stringify({ nonce: "a".repeat(64), expectedDeploymentId: deployment }) }),
      { getEnv: (key) => settings[key], stripeClient: { billingPortal: { sessions: { create: () => { throw new Error("no Stripe call"); } } } }, stripeClientMode: held });
    const report = await ask("service", "live"); assertEquals(report.status, 200);
    const value = await report.json(); assertEquals([value.function, value.configuration.capturedStripeMode, value.configuration.paymentsEnabled], ["stripe-billing-portal", "live", true]);
    // A warm worker still holding another key says so by giving no report.
    assertEquals([(await ask("service", "test")).status, (await ask("somebody", "live")).status], [503, 403]);
  });

  await t.step("creates a billing portal session for an existing Stripe customer", async () => {
    let capturedParams: Record<string, unknown> | undefined;
    const res = await handler(request(), {
      getEnv: env,
      createAdmin: fence(), createSupabase: createSupabase("cus_123"),
      stripeClient: {
        billingPortal: {
          sessions: {
            create: async (params) => {
              capturedParams = params;
              return { url: "https://billing.stripe.com/session/test" };
            },
          },
        },
      },
    });
    const json = await res.json();

    assertEquals(res.status, 200);
    assertEquals(json.portalUrl, "https://billing.stripe.com/session/test");
    assertEquals(capturedParams?.customer, "cus_123");
    assertEquals(capturedParams?.return_url, "https://speaksharp-public.vercel.app/account?billing=returned");
    assertEquals(capturedParams?.flow_data, undefined);
  });

  await t.step("a paid owner enters Stripe's cancellation flow for their own subscription", async () => {
    let capturedParams: Record<string, unknown> | undefined;
    const res = await handler(request("POST", JSON.stringify({ flow: "cancel" })), {
      getEnv: env, createAdmin: fence(), createSupabase: createSupabase("cus_123"),
      stripeClient: { billingPortal: { sessions: { create: async (params) => {
        capturedParams = params; return { url: "https://billing.stripe.com/session/cancel" };
      } } } },
    });
    assertEquals(res.status, 200);
    assertEquals(capturedParams?.flow_data, {
      type: "subscription_cancel",
      subscription_cancel: { subscription: "sub_123" },
      after_completion: { type: "redirect", redirect: {
        return_url: "https://speaksharp-public.vercel.app/account?billing=returned",
      } },
    });
  });

  await t.step("no subscription cannot open a cancellation flow", async () => {
    let stripeCalled = false;
    const res = await handler(request("POST", JSON.stringify({ flow: "cancel" })), {
      getEnv: env, createAdmin: fence(), createSupabase: createSupabase("cus_123", null),
      stripeClient: { billingPortal: { sessions: { create: async () => {
        stripeCalled = true; return { url: "https://billing.stripe.com/unexpected" };
      } } } },
    });
    assertEquals(res.status, 400);
    assertEquals(stripeCalled, false);
  });

  await t.step("unknown portal requests fail before opening Stripe", async () => {
    let stripeCalled = false;
    const res = await handler(request("POST", JSON.stringify({ flow: "unknown" })), {
      getEnv: env, createAdmin: fence(), createSupabase: createSupabase("cus_123"),
      stripeClient: { billingPortal: { sessions: { create: async () => {
        stripeCalled = true; return { url: "https://billing.stripe.com/unexpected" };
      } } } },
    });
    assertEquals(res.status, 400);
    assertEquals(stripeCalled, false);
  });

  await t.step("fails safely when the profile has no Stripe customer id", async () => {
    let stripeCalled = false;
    const res = await handler(request(), {
      getEnv: env,
      createAdmin: fence(), createSupabase: createSupabase(null),
      stripeClient: {
        billingPortal: {
          sessions: {
            create: async () => {
              stripeCalled = true;
              return { url: "https://billing.stripe.com/unexpected" };
            },
          },
        },
      },
    });
    const json = await res.json();

    assertEquals(res.status, 400);
    assertEquals(json.error.code, "VALIDATION_MISSING_FIELD");
    assertEquals(json.error.details.missing, "stripe_customer_id");
    assertEquals(stripeCalled, false);
  });
});
