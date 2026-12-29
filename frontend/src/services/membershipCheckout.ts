import { getSupabaseClient } from '@/lib/supabaseClient';
import { buildCheckoutBody, trackCheckoutStarted, type ConversionSource } from '@/services/conversionFunnel';

const CHECKOUT_FAILED = 'Unable to start checkout. Please try again or use Share Feedback if it continues.';
const TRIAL_STILL_ACTIVE = 'Your free trial is still active, so there is nothing to pay yet. You can subscribe when it ends.';

/** What to tell the user when checkout did not open. Only the server's closed `trial_active` code changes the message. */
export async function checkoutFailureMessage(err: unknown): Promise<string> {
    const context = (err as { context?: unknown } | null)?.context;
    if (!(context instanceof Response)) return CHECKOUT_FAILED;
    try {
        const body = await context.clone().json() as { error?: { code?: unknown } } | null;
        return body?.error?.code === 'trial_active' ? TRIAL_STILL_ACTIVE : CHECKOUT_FAILED;
    } catch { return CHECKOUT_FAILED; }
}

/**
 * The ONE membership checkout path. Every surface that offers paid continuation (the Pricing page, the landing pricing
 * section) starts checkout through here, so the governed `checkout_started` event, the Edge Function contract and
 * the redirect cannot drift between surfaces. Callers own the payments-enabled gate and user-facing error copy.
 */
export async function startMembershipCheckout(source: ConversionSource): Promise<void> {
    trackCheckoutStarted({ source, plan: 'pro' });

    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Supabase client not available');

    const { data, error } = await supabase.functions.invoke('stripe-checkout', {
        body: buildCheckoutBody('pro', source),
    });

    if (error) throw error;
    if (data?.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
    }
    throw new Error('No checkout URL returned');
}
