import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handler } from "./index.ts";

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
const BEGAN = ["begin_account_portal_v1", { p_user_id: "user-123" }];
const FINISHED = ["finish_account_portal_v1", { p_user_id: "user-123", p_operation_id: OPENING }];

Deno.test("stripe-billing-portal edge function", async (t) => {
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
      stripeClient: { billingPortal: { sessions: { create: async () => { asked.push("stripe"); return { url: "https://billing.stripe.com/session/test" }; } } } } });
    assertEquals(ok.status, 200);
    assertEquals(asked, [BEGAN, "stripe", FINISHED]);
  });

  await t.step("an opening is cleared when Stripe refuses it, and stays held when Stripe's answer is lost", async () => {
    for (const [error, cleared] of [[{ statusCode: 400 }, true], [{ statusCode: 500 }, false], [new Error("connection lost"), false]] as const) {
      const asked: unknown[] = [];
      const res = await handler(request(), { getEnv: env, createSupabase: createSupabase("cus_123"), createAdmin: fence(OPENING, null, asked),
        stripeClient: { billingPortal: { sessions: { create: () => Promise.reject(error) } } } });
      assertEquals(res.status, 500);
      assertEquals(asked, cleared ? [BEGAN, FINISHED] : [BEGAN]);
    }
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
