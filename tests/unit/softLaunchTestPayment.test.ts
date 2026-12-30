import { describe, expect, it, vi } from 'vitest';
import { resolveSoftLaunchTestPayment } from '../live/helpers/softLaunchTestPayment';

const identity = {testCheckout:true, subscriptionId:'sub_123', customerId:'cus_123'};
const subscription = {object:'subscription',id:'sub_123',customer:'cus_123',livemode:false,latest_invoice:'in_123'};
const invoice = {object:'invoice',id:'in_123',livemode:false,status:'paid',amount_paid:1000,currency:'usd',billing_reason:'subscription_create',customer:'cus_123',
    parent:{type:'subscription_details',subscription_details:{subscription:'sub_123'}}};
const payment = {object:'invoice_payment',livemode:false,status:'paid',invoice:'in_123',amount_paid:1000,currency:'usd',payment:{type:'payment_intent',payment_intent:'pi_123'}};
const intent = {object:'payment_intent',id:'pi_123',livemode:false,status:'succeeded',customer:'cus_123',latest_charge:'ch_123',amount_received:1000,currency:'usd'};
const data = [{...subscription}, {...invoice}, {data:[payment],has_more:false}, {...intent}];
const reader = (records: Record<string, unknown>[] = data) => {
    let i = 0;
    return vi.fn(async (_path: string) => records[i++]);
};
describe('soft-launch exact TEST invoice payment resolution', () => {
    it('uses Endive Invoice Payments, then confirms the exact customer intent', async () => {
        const read = reader();
        await expect(resolveSoftLaunchTestPayment(read,identity)).resolves.toBe('pi_123');
        expect(read.mock.calls.map(c=>c[0])).toEqual(['subscriptions/sub_123','invoices/in_123','invoice_payments?invoice=in_123&status=paid&limit=10','payment_intents/pi_123']);
    });
    it('rejects non-test context before a read', async () => {
        const read = reader();
        await expect(resolveSoftLaunchTestPayment(read,{...identity,testCheckout:false})).rejects.toThrow('soft_launch_test_identity_required');
        expect(read).not.toHaveBeenCalled();
    });
    it.each([
        [0,{...subscription,livemode:true}], [0,{...subscription,customer:'cus_other'}], [0,{...subscription,latest_invoice:null}],
        [1,{...invoice,id:'in_other'}], [1,{...invoice,billing_reason:'subscription_cycle'}], [1,{...invoice,parent:{type:'subscription_details',subscription_details:{subscription:'sub_other'}}}],
        [2,{data:[payment],has_more:true}], [2,{data:[payment,payment],has_more:false}],
        [2,{data:[{...payment,invoice:'in_other'}],has_more:false}], [2,{data:[{...payment,livemode:true}],has_more:false}],
        [3,{...intent,customer:'cus_other'}],[3,{...intent,livemode:true}],[3,{...intent,amount_received:1}],
    ] as const)('fails closed for invalid read at position %s, without another customer fallback',async (index,bad)=>{
        const records: Record<string,unknown>[]=data.map(row=>({...row})); records[index]=bad;
        const read=reader(records);
        await expect(resolveSoftLaunchTestPayment(read,identity)).rejects.toThrow('BILLING_JOURNEY:');
        expect(read).toHaveBeenCalledTimes(index+1);
        expect(read.mock.calls.some(c=>c[0].startsWith('payment_intents?customer='))).toBe(false);
    });
});
