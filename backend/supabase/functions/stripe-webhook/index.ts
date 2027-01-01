import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import Stripe from "npm:stripe@23.4.0"
import { invoiceSubscription, itemPeriodEnd, STRIPE_API_VERSION } from "../_shared/stripeApi.ts"
import { createClient } from "npm:@supabase/supabase-js@2"
import { ErrorCodes, createErrorResponse, createSuccessResponse } from "../_shared/errors.ts"
import { corsGuard, corsHeaders } from "../_shared/cors.ts"
import { billingAccount, stripeKeyMode } from "../_shared/billingAccount.ts"
import { accountClosureConfigProbe, readAccountClosureEffectiveConfig, stripeKeyMode as configuredKeyMode } from "../_shared/accountClosureConfigProbe.ts"
import { reportSettledPayment } from "../_shared/settledPayment.ts"
import { recordRefundFollowup, scheduleCancellationAfterRefund } from "./refund.ts"

type SupabaseClient = any;
type StripeClient = any;

function normalizeStripeObjectId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { id?: unknown }).id;
    return typeof id === "string" && id.trim() ? id.trim() : null;
  }
  return null;
}

// A Stripe identifier or event type is printable in logs only in its plain form; anything else is replaced.
function safeLogToken(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : "unrecognized";
}

const PRO_PRICE_EXPECTED_UNIT_AMOUNT = 1000;

// #1282 blocker 5/6: a GRANTING subscription must contain SpeakSharp's configured, validated $10 monthly
// price. Returns { ok } when an item matches STRIPE_PRO_PRICE_ID and that price is active + recurring every
// 1 month + exactly 1000 cents + configured currency. `retryable` means price identity is UNCERTAIN
// (retrieval failed) — the caller returns non-2xx so Stripe retries; a definitive mismatch is not retryable.
async function validateSubscriptionPrice(
  stripe: StripeClient,
  subscription: any,
  getEnv: (k: string) => string | undefined,
): Promise<{ ok: boolean; retryable: boolean; reason?: string }> {
  const expectedId = getEnv("STRIPE_PRO_PRICE_ID")?.trim();
  if (!expectedId) return { ok: false, retryable: false, reason: "missing STRIPE_PRO_PRICE_ID" };
  const items: any[] = subscription?.items?.data ?? [];
  const item = items.find((i) => normalizeStripeObjectId(i?.price) === expectedId);
  if (!item) return { ok: false, retryable: false, reason: "subscription has no item for the configured price" };

  let price: any = item.price && typeof item.price === "object" ? item.price : null;
  if (!price || price.unit_amount === undefined) {
    try { price = await stripe.prices.retrieve(expectedId); }
    catch { return { ok: false, retryable: true, reason: "price retrieval failed" }; }
  }
  const expectedCurrency = (getEnv("STRIPE_PRICE_CURRENCY") ?? "usd").trim().toLowerCase();
  const problems: string[] = [];
  if (price?.active !== true) problems.push(`active:${price?.active ?? "missing"}`);
  if (price?.recurring?.interval !== "month") problems.push(`interval:${price?.recurring?.interval ?? "none"}`);
  if (price?.recurring?.interval_count !== 1) problems.push(`interval_count:${price?.recurring?.interval_count ?? "none"}`);
  if (price?.unit_amount !== PRO_PRICE_EXPECTED_UNIT_AMOUNT) problems.push(`unit_amount:${price?.unit_amount ?? "none"}`);
  if ((price?.currency ?? "").toLowerCase() !== expectedCurrency) problems.push(`currency:${price?.currency ?? "none"}`);
  return problems.length ? { ok: false, retryable: false, reason: problems.join(",") } : { ok: true, retryable: false };
}

/**
 * Is this LIVE Stripe customer (and subscription) bound to one enrolled customer's profile? The account comes from our own
 * canonical billing identity, never from the event. No binding, two different ones, or any failed read answers false.
 */
async function enrolledOwner(supabase: SupabaseClient, customerId: string, subscriptionId: string | null): Promise<boolean> {
  const owners = new Set<string>();
  for (const [column, id] of [["stripe_customer_id", customerId], ["stripe_subscription_id", subscriptionId]] as const) {
    if (!id) continue;
    const found = await supabase.from("user_profiles").select("id").eq(column, id).limit(2);
    if (found?.error || !Array.isArray(found?.data)) return false;
    for (const row of found.data) owners.add(String(row?.id));
  }
  if (owners.size !== 1) return false;
  return await enrolledCustomer(supabase, [...owners][0]);
}

async function enrolledCustomer(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const account = await supabase.auth.admin.getUserById(userId);
  return !account?.error && account?.data?.user?.id === userId && billingAccount(account.data.user) === "customer";
}

export async function handler(
  req: Request,
  stripe: StripeClient,
  supabase: SupabaseClient,
  webhookSecret: string,
  getEnv: (k: string) => string | undefined = (k) => Deno.env.get(k),
) {
  // Stripe → server webhooks send NO Origin, so corsGuard lets them through untouched (server-to-
  // server behavior preserved). It only rejects a browser request carrying a hostile/unapproved
  // Origin, before signature verification or any DB write — such requests are never legitimate here.
  const corsRejection = corsGuard(req);
  if (corsRejection) return corsRejection;

  const responseHeaders = corsHeaders(req)

  const signature = req.headers.get("Stripe-Signature")
  const body = await req.text()
  // Log hygiene: no log line may carry the raw body, the signature header, or an exception object.
  // A Stripe signature-verification error holds the full raw payload and the signature header, and other
  // thrown errors can carry customer or request details. Failures log a fixed code plus this per-request
  // id; the event id is added only once the signature has verified.
  const requestId = crypto.randomUUID()
  let verifiedEventId: string | null = null

  try {
    const event = await constructStripeEvent(stripe, body, signature, webhookSecret)
    verifiedEventId = safeLogToken(event?.id)

    console.log(`[Stripe Webhook] Received event: ${safeLogToken(event?.type)} (${verifiedEventId}) version=${safeLogToken(event?.api_version)} request=${requestId}`)

    // LIVE and TEST never mix: the event, and below the subscription it leads to, must belong to the configured key's mode.
    // Refused before any database call. An unreadable mode, on either side, is a refusal and not a guess.
    const keyMode = stripeKeyMode(getEnv("STRIPE_SECRET_KEY"));
    if (!keyMode) {
      console.error(`[Stripe Webhook] the configured key does not say its mode; refused ${verifiedEventId}`);
      return createErrorResponse(ErrorCodes.CONFIG_MISSING_ENV, "Stripe webhook is not configured", responseHeaders);
    }
    const sameMode = (object: any) => object?.livemode === (keyMode === "live");
    if (!sameMode(event)) {
      console.error(`[Stripe Webhook] event mode does not match the configured key; refused ${verifiedEventId}`);
      return createErrorResponse(ErrorCodes.STRIPE_WEBHOOK_INVALID, "Event mode does not match", responseHeaders);
    }

    // #1282 blocker 5 (design lock): entitlement is decided by the CURRENT Stripe subscription state, never
    // by event action or arrival order (Stripe does not guarantee delivery order and recommends retrieving
    // current objects). We resolve the subscription id from the event, HYDRATE the current subscription,
    // VALIDATE the configured $10/mo price for granting states, then apply a canonical snapshot.
    let subscriptionId: string | null = null;
    let bindUserId: string | null = null; // first-activation binding uses server-created checkout metadata
    let checkoutCustomerId: string | null = null;

    switch (event.type) {
      case "checkout.session.completed": {
        // checkout.session.completed ALONE does NOT grant access — we hydrate + validate the subscription
        // below. First account binding uses the server-created metadata.userId; later events use the
        // stored subscription/customer identity (no metadata needed).
        const session = event.data.object;
        bindUserId = typeof session?.metadata?.userId === "string" && session.metadata.userId.trim()
          ? session.metadata.userId.trim()
          : null;
        const clientReferenceId = typeof session?.client_reference_id === "string" && session.client_reference_id.trim()
          ? session.client_reference_id.trim()
          : null;
        checkoutCustomerId = normalizeStripeObjectId(session?.customer);
        subscriptionId = normalizeStripeObjectId(session?.subscription);
        if (!bindUserId || !clientReferenceId || bindUserId !== clientReferenceId) {
          console.error("[Stripe] Checkout user identity is missing or inconsistent");
          return createErrorResponse(ErrorCodes.VALIDATION_MISSING_METADATA, "Checkout identity validation failed", responseHeaders);
        }
        if (!checkoutCustomerId) {
          console.error("[Stripe] Checkout customer is missing");
          return createErrorResponse(ErrorCodes.VALIDATION_MISSING_METADATA, "Checkout customer validation failed", responseHeaders);
        }
        if (!subscriptionId) {
          console.error("[Stripe] Checkout subscription is missing");
          return createErrorResponse(ErrorCodes.VALIDATION_MISSING_METADATA, "Checkout subscription validation failed", responseHeaders);
        }
        break;
      }
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        subscriptionId = normalizeStripeObjectId(event.data.object);
        break;
      }
      case "invoice.payment_succeeded":
      case "invoice.payment_failed": {
        const invoiced = invoiceSubscription(event.data.object);
        if (invoiced.kind === "malformed") {
          // Not a one-off invoice: Stripe's answer about its subscription could not be read. Non-2xx, so it stays visible.
          console.error(`[Stripe Webhook] invoice subscription is unreadable; refused ${verifiedEventId}`);
          return createErrorResponse(ErrorCodes.STRIPE_API_ERROR, "Invoice subscription is unreadable", responseHeaders);
        }
        subscriptionId = invoiced.kind === "id" ? invoiced.id : null;
        break;
      }
      case "charge.refunded": {
        // Refund policy: keep access until the period ends. This only schedules cancel_at_period_end in Stripe;
        // entitlement changes solely through the subscription events Stripe then sends, and it is not by itself
        // a guarantee of no further charge. "unverified" (for example, a renewal invoice already issued) and a
        // partial refund need an operator: each records a durable, unresolved signal (stripe_refund_followups,
        // one row per refunded charge) that only an operator's reconciliation closes. It records only; it never
        // retries the refund, voids an invoice or cancels again.
        const refund = await scheduleCancellationAfterRefund(stripe, event.data.object, event.id,
          getEnv("STRIPE_PRO_PRICE_ID"), event.created,
          // A LIVE subscription is changed only for the enrolled customer it is bound to. Anyone else's refund changes nothing
          // in Stripe and leaves the operator signal below.
          async (customer, subscription) => keyMode !== "live" || await enrolledOwner(supabase, customer, subscription));
        if (refund.outcome === "unverified") {
          const recorded = await recordRefundFollowup(supabase, event, refund.code);
          console.error(`[Stripe Webhook] refund follow-up uncertain for ${verifiedEventId}: ${refund.reason}; `
            + `operator signal ${recorded ? "recorded" : "NOT recorded"}`);
          // Always non-2xx, so Stripe redelivers and the failure stays visible on the endpoint as well.
          return createErrorResponse(ErrorCodes.STRIPE_API_ERROR, "Refund follow-up unverified", responseHeaders);
        }
        if (refund.outcome === "partial_refund_ignored") {
          // Refunds are full only; a partial one changes nothing here and needs an operator to look at it.
          // Acknowledged only once the signal is durable: a failed write is non-2xx, so Stripe redelivers.
          if (!(await recordRefundFollowup(supabase, event, "partial_refund"))) {
            console.error(`[Stripe Webhook] partial refund left unscheduled for ${verifiedEventId}; operator signal NOT recorded`);
            return createErrorResponse(ErrorCodes.DATABASE_ERROR, "Refund follow-up signal not recorded", responseHeaders);
          }
          console.error(`[Stripe Webhook] partial refund left unscheduled for ${verifiedEventId}; operator signal recorded`);
          return createSuccessResponse({ received: true, refund: refund.outcome, followup: "unresolved" }, responseHeaders);
        }
        if ((refund.outcome === "scheduled" || refund.outcome === "already_scheduled" || refund.outcome === "already_ended")
          && refund.followup) {
          // Scheduled, but a later renewal was collected at or after the refund: the member was charged again.
          // Acknowledged only once the signal is durable, exactly as for a partial refund.
          if (!(await recordRefundFollowup(supabase, event, refund.followup))) {
            console.error(`[Stripe Webhook] renewal collected after refund for ${verifiedEventId}; operator signal NOT recorded`);
            return createErrorResponse(ErrorCodes.DATABASE_ERROR, "Refund follow-up signal not recorded", responseHeaders);
          }
          console.error(`[Stripe Webhook] renewal collected after refund for ${verifiedEventId}; operator signal recorded`);
          return createSuccessResponse({ received: true, refund: refund.outcome, followup: "unresolved" }, responseHeaders);
        }
        return createSuccessResponse({ received: true, refund: refund.outcome }, responseHeaders);
      }
      default:
        // Not a subscription-state event — acknowledge and ignore (nothing to reconcile).
        return createSuccessResponse({ received: true, ignored: event.type }, responseHeaders);
    }

    if (!subscriptionId) {
      // A subscription-related event carrying no subscription id (e.g. a one-off invoice): nothing to apply.
      return createSuccessResponse({ received: true, no_subscription: true }, responseHeaders);
    }

    // HYDRATE the current subscription. Retrieval uncertainty is retryable -> non-2xx (Stripe retries).
    let subscription: any;
    try {
      subscription = await stripe.subscriptions.retrieve(subscriptionId);
    } catch {
      console.error(`[Stripe Webhook] subscription retrieve failed (code=${ErrorCodes.STRIPE_API_ERROR}) `
        + `event=${verifiedEventId} request=${requestId}`);
      return createErrorResponse(ErrorCodes.STRIPE_API_ERROR, "Unable to retrieve subscription", responseHeaders);
    }

    const status = String(subscription?.status ?? "");
    const customerId = normalizeStripeObjectId(subscription?.customer);
    if (!status || !customerId) {
      console.error(`[Stripe Webhook] hydrated subscription identity is incomplete for ${safeLogToken(subscriptionId)}`);
      return createErrorResponse(ErrorCodes.STRIPE_API_ERROR, "Subscription identity is incomplete", responseHeaders);
    }
    if (checkoutCustomerId && checkoutCustomerId !== customerId) {
      console.error(`[Stripe Webhook] checkout/subscription customer mismatch for ${safeLogToken(subscriptionId)}`);
      return createErrorResponse(ErrorCodes.VALIDATION_MISSING_METADATA, "Checkout customer validation failed", responseHeaders);
    }
    if (!sameMode(subscription)) {
      console.error(`[Stripe Webhook] subscription mode does not match the configured key; refused ${verifiedEventId}`);
      return createErrorResponse(ErrorCodes.STRIPE_WEBHOOK_INVALID, "Subscription mode does not match", responseHeaders);
    }
    // A LIVE payment is first bound to an account only when that account is an enrolled customer. Checkout already refused
    // anyone else, so this is the second lock: a failed or negative read is non-2xx, stays visible and is redelivered.
    if (bindUserId && keyMode === "live") {
      if (!await enrolledCustomer(supabase, bindUserId)) {
        console.error(`[Stripe Webhook] live payment is not for an enrolled customer; refused ${verifiedEventId}`);
        return createErrorResponse(ErrorCodes.AUTHZ_INSUFFICIENT_PERMISSIONS, "This account cannot use live payments.", responseHeaders);
      }
    }
    // The paid period belongs to the subscription's item for the configured price.
    const currentPeriodEnd = itemPeriodEnd(subscription, getEnv("STRIPE_PRO_PRICE_ID")?.trim());
    // Only active/trialing grant paid access; past_due/unpaid/incomplete/incomplete_expired/paused/canceled
    // do not. cancel_at_period_end with an 'active' status keeps access until the period-end 'canceled' snapshot.
    const grantingStatus = status === "active" || status === "trialing";
    let hasApprovedPrice = false;

    // A GRANTING subscription MUST contain the configured, validated $10 monthly price. Price uncertainty is
    // retryable (non-2xx); a definitive price mismatch cannot grant paid access (non-2xx, surfaced).
    if (grantingStatus) {
      const priceCheck = await validateSubscriptionPrice(stripe, subscription, getEnv);
      if (priceCheck.retryable) {
        console.error(`[Stripe Webhook] price uncertain for ${safeLogToken(subscriptionId)}: ${priceCheck.reason}`);
        return createErrorResponse(ErrorCodes.STRIPE_API_ERROR, "Unable to verify subscription price", responseHeaders);
      }
      if (!priceCheck.ok) {
        console.error(`[Stripe Webhook] active subscription lacks the configured price (${priceCheck.reason})`);
      } else {
        hasApprovedPrice = true;
      }
    }

    // Access is never granted on an unread period. A snapshot that removes access does not need one, and is never held up by it:
    // the database refuses a scheduled cancellation without a period end, so that audit flag is left out when the end is unread.
    if (hasApprovedPrice && currentPeriodEnd === null) {
      console.error(`[Stripe Webhook] paid period is unreadable for ${safeLogToken(subscriptionId)}`);
      return createErrorResponse(ErrorCodes.STRIPE_API_ERROR, "Subscription period is unreadable", responseHeaders);
    }
    const cancelAtPeriodEnd = subscription?.cancel_at_period_end === true && currentPeriodEnd !== null;

    // A LIVE renewal carries no account, so access is granted or extended only when the subscription's own bound profile is an
    // enrolled customer. A state that grants nothing (past due, cancelled, ended, wrong price) is always applied: refusing it
    // would leave access behind.
    if (!bindUserId && keyMode === "live" && grantingStatus && hasApprovedPrice
      && !await enrolledOwner(supabase, customerId, subscriptionId)) {
      console.error(`[Stripe Webhook] live subscription is not bound to an enrolled customer; refused ${verifiedEventId}`);
      return createErrorResponse(ErrorCodes.AUTHZ_INSUFFICIENT_PERMISSIONS, "This account cannot use live payments.", responseHeaders);
    }

    // Apply the CANONICAL snapshot (the DB maps the current status to entitlement). DB uncertainty is
    // retryable -> non-2xx; the snapshot RPC is idempotent per event id.
    const checkoutOperation = event.type === 'checkout.session.completed'
      ? event.data.object?.metadata?.billingOperationId : null;
    const snapshotArgs = {
      p_event_id: event.id,
      p_subscription_id: subscriptionId,
      p_customer_id: customerId,
      p_status: status,
      p_cancel_at_period_end: cancelAtPeriodEnd,
      p_current_period_end: currentPeriodEnd,
      p_has_approved_price: hasApprovedPrice,
      p_user_id: bindUserId,
      p_event_created: typeof event.created === 'number' ? event.created : null,
    };
    let usedAtomicCheckout = Boolean(checkoutOperation);
    let { data, error } = await supabase.rpc(checkoutOperation
      ? 'apply_account_checkout_snapshot' : 'apply_stripe_subscription_snapshot', {
      ...snapshotArgs,
      ...(checkoutOperation ? { p_operation_id: checkoutOperation, p_session_id: event.data.object.id } : {}),
    });
    // Edge publishes separately from schema. PGRST202 means this function/signature
    // was not found, so no call executed. Preserve the old checkout path until
    // the successor is present; never replay an ambiguous/failed mutation here.
    if (checkoutOperation && error?.code === 'PGRST202') {
      ({ data, error } = await supabase.rpc('apply_stripe_subscription_snapshot', snapshotArgs));
      usedAtomicCheckout = false;
    }

    if (error || (data && data.success === false)) {
      console.error(`[Stripe Webhook] snapshot application failed (code=${ErrorCodes.DATABASE_ERROR}) `
        + `event=${verifiedEventId} request=${requestId}`);
      return createErrorResponse(ErrorCodes.DATABASE_ERROR, "Snapshot application failed", responseHeaders);
    }

    // Reconcile the reserved checkout only AFTER its canonical billing identity
    // has attached. Retry even for an already-processed snapshot: a prior process
    // may have stopped between these two durable operations.
    if (event.type === 'checkout.session.completed' && bindUserId && !usedAtomicCheckout) {
      const session = event.data.object;
      const settled = await supabase.rpc('settle_account_checkout', {
        p_user_id:bindUserId,p_session_id:session.id,p_customer_id:customerId,
        p_subscription_id:subscriptionId,
        p_operation_id:session.metadata?.billingOperationId ?? null,
      });
      if (settled.error) return createErrorResponse(ErrorCodes.DATABASE_ERROR,
        'Checkout settlement unverified',responseHeaders);
    }

    // Only after the snapshot is applied, within one short deadline, and never able to change the answer Stripe gets. What was paid
    // is the invoice's own fact: a member who has since cancelled, fallen behind or changed price still paid it, so today's
    // subscription is not asked; `settledMembership` checks the invoice. A payment that was not reported is an error in the log,
    // and the reconciliation counts it as missing.
    if (event.type === "invoice.payment_succeeded") {
      const reported = await reportSettledPayment(supabase, event, customerId, keyMode, getEnv);
      const unreported = reported === "failed" || reported === "late" || reported === "no_account";
      console[unreported ? "error" : "log"](`[Stripe Webhook] settled payment ${unreported ? "NOT reported" : "report"}: ${reported} event=${verifiedEventId}`);
    }

    // A definitive wrong-price snapshot must first revoke/refuse entitlement in the database, then remain
    // non-2xx so Stripe/operator evidence cannot mistake it for a valid paid subscription.
    if (grantingStatus && !hasApprovedPrice) {
      return createErrorResponse(ErrorCodes.CONFIG_INVALID_PRICE, "Subscription does not match the configured Pro price", responseHeaders);
    }

    if (data?.skipped) {
      console.log(`[Stripe Webhook] ⏭️ Event ${verifiedEventId} already processed, skipping`);
      return createSuccessResponse({ received: true, skipped: true }, responseHeaders);
    }

    console.log(`[Stripe Webhook] ✅ Event ${verifiedEventId} applied snapshot (status=${safeLogToken(status)}, entitlement=${safeLogToken(data?.entitlement)})`);
    return createSuccessResponse({ received: true, entitlement: data?.entitlement }, responseHeaders);

  } catch {
    // Never log the caught value: before verification it is Stripe's signature error carrying the raw
    // payload and signature header; after verification it can be any processing error.
    console.error(verifiedEventId === null
      ? `[Stripe Webhook] signature verification failed (code=${ErrorCodes.STRIPE_WEBHOOK_INVALID}) request=${requestId}`
      : `[Stripe Webhook] processing failed (code=${ErrorCodes.STRIPE_WEBHOOK_INVALID}) event=${verifiedEventId} request=${requestId}`)
    return createErrorResponse(
      ErrorCodes.STRIPE_WEBHOOK_INVALID,
      "Webhook processing failed",
      responseHeaders
    )
  }
}

async function constructStripeEvent(
  stripe: StripeClient,
  body: string,
  signature: string | null,
  webhookSecret: string
) {
  if (typeof stripe.webhooks.constructEventAsync === "function") {
    return await stripe.webhooks.constructEventAsync(body, signature, webhookSecret)
  }

  return stripe.webhooks.constructEvent(body, signature, webhookSecret)
}

function getRequiredEnv(name: string): string {
  const value = Deno.env.get(name)
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

async function createRuntime() {
  const stripeSecretKey = getRequiredEnv("STRIPE_SECRET_KEY")
  const webhookSecret = getRequiredEnv("STRIPE_WEBHOOK_SECRET")
  const supabaseUrl = getRequiredEnv("SUPABASE_URL")
  const supabaseServiceRoleKey = getRequiredEnv("SUPABASE_SERVICE_ROLE_KEY")

  return {
    webhookSecret,
    // Reported by the operator probe: the mode of the key this worker was started with, which a warm worker keeps.
    stripeMode: configuredKeyMode(stripeSecretKey),
    stripe: new Stripe(stripeSecretKey, {
      apiVersion: STRIPE_API_VERSION,
      httpClient: Stripe.createFetchHttpClient(),
    }),
    supabase: createClient(supabaseUrl, supabaseServiceRoleKey),
  }
}

type Runtime = Awaited<ReturnType<typeof createRuntime>>
/** The deployed entry: one runtime per worker, the operator's settings question, then signed Stripe events. */
export function webhookServer(start: () => Promise<Runtime> = createRuntime, env: (key: string) => string | undefined = (key) => Deno.env.get(key)) {
  let runtimePromise: Promise<Runtime> | null = null

  return async (req: Request): Promise<Response> => {
    try {
      runtimePromise ??= start()
      const runtime = await runtimePromise
      const probe = await accountClosureConfigProbe(req, env, 'stripe-webhook', () => readAccountClosureEffectiveConfig(env, runtime.stripeMode))
      if (probe) return probe
      // A warm worker keeps the key it was started with. If the setting has since moved to the other mode, no event is read: the
      // mode checks would judge one key while Stripe is asked with the other. The error makes Stripe send the event again.
      if (runtime.stripeMode !== configuredKeyMode(env("STRIPE_SECRET_KEY"))) throw new Error("stripe mode changed")
      return handler(req, runtime.stripe, runtime.supabase, runtime.webhookSecret)
    } catch (err) {
      const error = err as Error
      console.error("[Stripe Webhook] Configuration error:", error)
      return createErrorResponse(
        ErrorCodes.CONFIG_MISSING_ENV,
        "Stripe webhook is not configured",
        {},
        { reason: error.message }
      )
    }
  }
}

if (import.meta.main) serve(webhookServer())
