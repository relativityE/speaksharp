import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import Stripe from "npm:stripe@23.4.0"
import { STRIPE_API_VERSION } from "../_shared/stripeApi.ts"
import { createClient } from "npm:@supabase/supabase-js@2"
import { ErrorCodes, createErrorResponse, createSuccessResponse } from "../_shared/errors.ts"
import { corsGuard, corsHeaders as buildCorsHeaders } from "../_shared/cors.ts"
import { refusesLiveBilling, stripeKeyMode } from "../_shared/billingAccount.ts"
import { isApprovedLocalBillingSandbox } from "../stripe-checkout/localSandbox.ts"
import { accountClosureConfigProbe, readAccountClosureEffectiveConfig, stripeKeyMode as configuredKeyMode, type StripeMode } from "../_shared/accountClosureConfigProbe.ts"
import { billingCredential, portalDefinitelyRefused, portalSessionOptions, portalSessionParams, type PortalRequest } from "../_shared/billingPortalOperation.ts"

const STRIPE_SECRET_KEY = Deno.env.get("STRIPE_SECRET_KEY");
if (!STRIPE_SECRET_KEY && import.meta.main) {
  console.error("FATAL: STRIPE_SECRET_KEY environment variable is not set.");
}

const stripe = STRIPE_SECRET_KEY
  ? new Stripe(STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient() })
  : null;
const STRIPE_CAPTURED_MODE = configuredKeyMode(STRIPE_SECRET_KEY);

type EnvGetter = (key: string) => string | undefined;
type SupabaseFactory = (authHeader: string) => ReturnType<typeof createClient>;
type StripeLike = {
  billingPortal: {
    sessions: {
      create: (params: Record<string, unknown>, options: { idempotencyKey: string }) => Promise<{ url: string | null }>;
    };
  };
};

type BillingFence = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

type HandlerDeps = {
  getEnv?: EnvGetter;
  createSupabase?: SupabaseFactory;
  stripeClient?: StripeLike | null;
  /** The mode of an injected client's key; the deployed worker reports the key it was started with. */
  stripeClientMode?: StripeMode;
  /** The service client that records this opening against the account's deletion fence. */
  createAdmin?: () => BillingFence;
};

const fetchStripeBillingIds = async (
  supabase: ReturnType<typeof createClient>,
  userId: string
): Promise<{ customerId: string | null; subscriptionId: string | null }> => {
  const { data, error } = await supabase
    .from("user_profiles")
    .select("stripe_customer_id,stripe_subscription_id")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw error;

  const profile = data as { stripe_customer_id?: unknown; stripe_subscription_id?: unknown } | null;
  const customerId = typeof profile?.stripe_customer_id === "string"
    ? profile.stripe_customer_id.trim()
    : "";
  const subscriptionId = typeof profile?.stripe_subscription_id === "string"
    ? profile.stripe_subscription_id.trim()
    : "";
  return { customerId: customerId || null, subscriptionId: subscriptionId || null };
};

export async function handler(req: Request, deps: HandlerDeps = {}): Promise<Response> {
  // Exact-origin CORS guard: reject hostile/unapproved origins and answer preflight BEFORE any
  // auth, Supabase, or Stripe billing-portal session call.
  const corsRejection = corsGuard(req);
  if (corsRejection) return corsRejection;

  const responseHeaders = buildCorsHeaders(req);
  const getEnv: EnvGetter = deps.getEnv ?? ((key) => Deno.env.get(key) ?? undefined);
  const stripeClient = deps.stripeClient ?? stripe;
  const capturedMode = deps.stripeClient === undefined ? STRIPE_CAPTURED_MODE : deps.stripeClientMode ?? "unknown";
  const probe = await accountClosureConfigProbe(req, getEnv, "stripe-billing-portal", () => readAccountClosureEffectiveConfig(getEnv, capturedMode));
  if (probe) {
    for (const [key, value] of Object.entries(responseHeaders)) probe.headers.set(key, value);
    return probe;
  }
  const createSupabaseClient: SupabaseFactory = deps.createSupabase ?? ((authHeader) =>
    createClient(
      getEnv("SUPABASE_URL")!,
      getEnv("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    )
  );

  // (CORS preflight + hostile-origin rejection handled by corsGuard above.)

  if (req.method !== "POST") {
    return createErrorResponse(
      ErrorCodes.VALIDATION_INVALID_FORMAT,
      "Billing portal requires a POST request",
      responseHeaders
    );
  }

  if (!getEnv("SITE_URL")) {
    return createErrorResponse(
      ErrorCodes.CONFIG_MISSING_ENV,
      "Configuration Error: SITE_URL is missing",
      responseHeaders,
      { missing: "SITE_URL" }
    );
  }
  if (!getEnv("STRIPE_SECRET_KEY") || !stripeClient) {
    return createErrorResponse(
      ErrorCodes.CONFIG_MISSING_ENV,
      "Billing portal is not configured",
      responseHeaders,
      { missing: "STRIPE_SECRET_KEY" }
    );
  }

  // A deployed app manages LIVE billing only. TEST billing exists on the disposable local stack alone, as in checkout.
  if (stripeKeyMode(getEnv("STRIPE_SECRET_KEY")) !== "live" && !isApprovedLocalBillingSandbox(getEnv, req)) {
    return createErrorResponse(ErrorCodes.PAYMENTS_DISABLED, "Billing management is not available.", responseHeaders);
  }

  // A warm worker keeps the key it was started with. If the setting has since moved to the other mode, the checks here would judge
  // one key while Stripe is asked with the other, so nothing is asked (as in checkout).
  if (capturedMode !== "unknown" && capturedMode !== configuredKeyMode(getEnv("STRIPE_SECRET_KEY"))) {
    return createErrorResponse(ErrorCodes.PAYMENTS_DISABLED, "Billing management is not available.", responseHeaders);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return createErrorResponse(
      ErrorCodes.AUTH_MISSING_HEADER,
      "Missing authorization header",
      responseHeaders
    );
  }

  let flow: "manage" | "cancel" = "manage";
  try {
    const body = await req.text();
    if (body) {
      const parsed: unknown = JSON.parse(body);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.keys(parsed).some((key) => key !== "flow") ||
        !(["manage", "cancel"] as unknown[]).includes((parsed as { flow?: unknown }).flow)) {
        throw new Error("Invalid billing flow");
      }
      flow = (parsed as { flow: "manage" | "cancel" }).flow;
    }
  } catch {
    return createErrorResponse(ErrorCodes.VALIDATION_INVALID_FORMAT, "Invalid billing flow", responseHeaders);
  }

  try {
    const supabase = createSupabaseClient(authHeader);
    const { data: { user }, error: userError } = await supabase.auth.getUser();

    if (userError) {
      return createErrorResponse(
        ErrorCodes.AUTH_INVALID_TOKEN,
        `User auth failed: ${userError.message}`,
        responseHeaders
      );
    }
    if (!user) {
      return createErrorResponse(
        ErrorCodes.AUTH_USER_NOT_FOUND,
        "User not authenticated",
        responseHeaders
      );
    }

    // Before anything is read for billing or sent to Stripe: only a customer reaches LIVE Stripe, never a test or unverified account.
    if (refusesLiveBilling(user, getEnv("STRIPE_SECRET_KEY"))) {
      return createErrorResponse(ErrorCodes.AUTHZ_INSUFFICIENT_PERMISSIONS, "This account cannot use live payments.", responseHeaders);
    }

    const { customerId, subscriptionId } = await fetchStripeBillingIds(supabase, user.id);
    if (!customerId) {
      return createErrorResponse(
        ErrorCodes.VALIDATION_MISSING_FIELD,
        "Billing management is not ready for this account yet. Please contact support.",
        responseHeaders,
        { missing: "stripe_customer_id" }
      );
    }

    if (flow === "cancel" && !subscriptionId) {
      return createErrorResponse(ErrorCodes.VALIDATION_MISSING_FIELD,
        "Cancellation is not ready for this account yet. Please contact support.", responseHeaders,
        { missing: "stripe_subscription_id" });
    }

    // An account being deleted gets no new billing session: its subscription and customer are about to be closed. Every other
    // account is unaffected. A fence that cannot be read opens nothing.
    const serviceKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!deps.createAdmin && !serviceKey) throw new Error("billing coordination unavailable");
    const admin: BillingFence = deps.createAdmin?.() ?? createClient(getEnv("SUPABASE_URL")!, serviceKey!,
      { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as BillingFence;
    // The mark of the key this worker actually asks with, which is the one it was started with.
    const credential = await billingCredential(deps.stripeClient === undefined ? STRIPE_SECRET_KEY : getEnv("STRIPE_SECRET_KEY"));
    if (!credential) throw new Error("billing coordination unavailable");
    const request: PortalRequest = { customer: customerId, flow, subscription: flow === "cancel" ? subscriptionId : null,
      returnUrl: `${getEnv("SITE_URL")!}/account?billing=returned`, credential };
    const begun = await admin.rpc("begin_account_portal_v1", { p_user_id: user.id, p_request: request });
    if (begun.error || (begun.data !== null && typeof begun.data !== "string")) throw new Error("billing coordination unavailable");
    if (begun.data === null) {
      return createErrorResponse(ErrorCodes.AUTHZ_INSUFFICIENT_PERMISSIONS,
        "This account is being deleted, so billing management is closed.", responseHeaders);
    }
    // The opening is now recorded, so a deletion waits for it. It is cleared only once Stripe's answer is known; a lost answer is
    // read back later under this opening's own idempotency key (deletionBillingReady).
    const finish = async () => {
      try { await admin.rpc("finish_account_portal_v1", { p_user_id: user.id, p_operation_id: begun.data }); } catch { /* stays held */ }
    };

    const session = await stripeClient.billingPortal.sessions.create(portalSessionParams(request), portalSessionOptions(begun.data))
      .catch(async (error: unknown) => {
        if (portalDefinitelyRefused(error)) await finish();
        throw error;
      });
    await finish();

    if (!session.url) {
      return createErrorResponse(
        ErrorCodes.STRIPE_API_ERROR,
        "Unable to open billing management. Please contact support.",
        responseHeaders
      );
    }

    return createSuccessResponse({ portalUrl: session.url }, responseHeaders);
  } catch (err) {
    console.error("[Stripe Billing Portal] Error:", err);
    return createErrorResponse(
      ErrorCodes.INTERNAL_ERROR,
      "Unable to open billing management. Please contact support.",
      responseHeaders
    );
  }
}

if (import.meta.main) {
  serve((req) => handler(req));
}
