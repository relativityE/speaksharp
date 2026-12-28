// One billing-portal opening, described so that asking Stripe twice is asking once. The opening's id is the idempotency key and
// the recorded request rebuilds the same call, so a reply that was lost can be read later instead of being assumed.
export interface PortalRequest { customer: string; flow: 'manage' | 'cancel'; subscription: string | null; returnUrl: string }

/** A recorded request, or null when it is not exactly one this code could have written. */
export function readPortalRequest(value: unknown): PortalRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { customer, flow, subscription, returnUrl, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length || typeof customer !== 'string' || !customer || typeof returnUrl !== 'string' || !returnUrl) return null;
  if (flow === 'manage' && subscription === null) return { customer, flow, subscription, returnUrl };
  if (flow === 'cancel' && typeof subscription === 'string' && subscription) return { customer, flow, subscription, returnUrl };
  return null;
}

export function portalSessionParams(request: PortalRequest) {
  return {
    customer: request.customer,
    return_url: request.returnUrl,
    ...(request.subscription !== null ? {
      flow_data: {
        type: 'subscription_cancel' as const,
        subscription_cancel: { subscription: request.subscription },
        after_completion: { type: 'redirect' as const, redirect: { return_url: request.returnUrl } },
      },
    } : {}),
  };
}
export const portalSessionOptions = (operationId: string) => ({ idempotencyKey: `billing-portal:${operationId}` });

/**
 * Stripe understood this exact request and refused it, so nothing was opened. Everything else (no answer, 5xx, 409 "still being
 * processed", 429, a changed credential, a key reused with other parameters) says nothing about the first attempt.
 */
export function portalDefinitelyRefused(error: unknown): boolean {
  const { statusCode, type, rawType } = (error ?? {}) as { statusCode?: unknown; type?: unknown; rawType?: unknown };
  return [400, 402, 404].includes(statusCode as number) && type !== 'StripeIdempotencyError' && rawType !== 'idempotency_error';
}
