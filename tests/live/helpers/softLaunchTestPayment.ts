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
