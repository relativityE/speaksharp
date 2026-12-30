import { assertInvoice, invoicePaymentIntent, paymentIntentCharge, requireFact } from '../../billing/user-journey/contract';

type StripeRead = (path: string) => Promise<Record<string, unknown>>;

/** Identify exactly this disposable TEST checkout's first paid invoice and payment.
 * Never search arbitrary successful payments for a customer as a substitute.
 * Read-only; the caller owns any separately approved TEST refund.
 */
export async function resolveSoftLaunchTestPayment(read: StripeRead, binding: {
    testCheckout: boolean; subscriptionId: string; customerId: string;
}): Promise<string> {
    const {testCheckout, subscriptionId, customerId} = binding;
    requireFact(testCheckout === true && /^sub_[A-Za-z0-9]+$/.test(subscriptionId)
        && /^cus_[A-Za-z0-9]+$/.test(customerId), 'soft_launch_test_identity_required');
    const subscription = await read(`subscriptions/${encodeURIComponent(subscriptionId)}`);
    requireFact(subscription.object === 'subscription' && subscription.id === subscriptionId
        && subscription.customer === customerId && subscription.livemode === false,
        'soft_launch_subscription_identity');
    const invoiceId = subscription.latest_invoice;
    requireFact(typeof invoiceId === 'string' && /^in_[A-Za-z0-9]+$/.test(invoiceId),
        'soft_launch_invoice_identity');
    const invoice = await read(`invoices/${encodeURIComponent(invoiceId)}`);
    requireFact(invoice.id === invoiceId && invoice.object === 'invoice', 'soft_launch_invoice_identity');
    assertInvoice(invoice, customerId, subscriptionId, 'subscription_create');
    const intentId = invoicePaymentIntent(await read(`invoice_payments?${new URLSearchParams({invoice: invoiceId, status: 'paid', limit: '10'})}`), invoiceId);
    const intent = await read(`payment_intents/${encodeURIComponent(intentId)}`);
    paymentIntentCharge(intent, {intent: intentId, customer: customerId});
    requireFact(intent.amount_received === 1000 && intent.currency === 'usd', 'soft_launch_payment_amount');
    return intentId;
}

/** Cancel only a subscription proven to belong to this disposable TEST customer.
 * The caller supplies the TEST-only provider operations; no live cancellation.
 */
export async function cancelSoftLaunchTestSubscription(read: StripeRead, cancel: StripeRead, binding: {
    testCheckout: boolean; subscriptionId: string; customerId: string;
}): Promise<void> {
    const {testCheckout, subscriptionId, customerId} = binding;
    requireFact(testCheckout === true && /^sub_[A-Za-z0-9]+$/.test(subscriptionId)
        && /^cus_[A-Za-z0-9]+$/.test(customerId), 'soft_launch_test_identity_required');
    const path = `subscriptions/${encodeURIComponent(subscriptionId)}`;
    const assertIdentity = (subscription: Record<string, unknown>) => requireFact(
        subscription.object === 'subscription' && subscription.id === subscriptionId
        && subscription.customer === customerId && subscription.livemode === false,
        'soft_launch_subscription_identity');
    const prior = await read(path);
    assertIdentity(prior);
    // Idempotent cleanup if an earlier cancellation reached Stripe but its reply was lost.
    if (prior.status === 'canceled') return;
    const result = await cancel(path);
    assertIdentity(result);
    requireFact(result.status === 'canceled', 'soft_launch_subscription_not_canceled');
}

export async function readSoftLaunchTestCheckoutSubscription(read: StripeRead, binding: {
    testCheckout: boolean; checkoutId: string; customerId: string;
}): Promise<string | null> {
    const {testCheckout, checkoutId, customerId} = binding;
    requireFact(testCheckout === true && /^cs_test_[A-Za-z0-9]+$/.test(checkoutId)
        && /^cus_[A-Za-z0-9]+$/.test(customerId), 'soft_launch_test_checkout_identity_required');
    const session = await read(`checkout/sessions/${encodeURIComponent(checkoutId)}`);
    requireFact(session.object === 'checkout.session' && session.id === checkoutId
        && session.customer === customerId && session.livemode === false
        && session.mode === 'subscription', 'soft_launch_test_checkout_identity');
    const subscriptionId = session.subscription;
    if (subscriptionId === null) return null;
    requireFact(typeof subscriptionId === 'string' && /^sub_[A-Za-z0-9]+$/.test(subscriptionId),
        'soft_launch_subscription_identity');
    return subscriptionId as string;
}
