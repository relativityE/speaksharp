import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { parse } from 'yaml';
import { assertBillingRefused, assertBillingSettled, assertEndedBeforeCustomerDeletion, billingState, portalCanChangeBilling } from './paidAccountDeletion';
import { LOCAL_STACK_JOURNEYS, RELEASE_PROOF_JOURNEYS, REQUIRED_STEPS, RUNNER_JOURNEYS } from './journeySteps.mjs';
import { MODES, PHASES, planRun } from './runnerPlan.mjs';

const ids = { customer: 'cus_1', subscription: 'sub_1' };
const end = (request: unknown = 'req_1', over = {}) => ({ request: { id: request }, data: { object: { id: 'sub_1', customer: 'cus_1', status: 'canceled', ...over } } });
const removal = (request: unknown = 'req_2') => ({ request: { id: request }, data: { object: { id: 'cus_1' } } });
const code = (name: string) => new RegExp(`BILLING_JOURNEY:${name}$`);

test('the subscription must be ended by its own request, before the customer is deleted', () => {
  assert.doesNotThrow(() => assertEndedBeforeCustomerDeletion([end()], [removal()], ids));
  // Deleting the customer also ends its subscription, inside that one request: never proof that the app ended it first.
  assert.throws(() => assertEndedBeforeCustomerDeletion([end('req_2')], [removal('req_2')], ids), code('subscription_ended_only_by_customer_deletion'));
  assert.throws(() => assertEndedBeforeCustomerDeletion([end(null)], [removal()], ids), code('deletion_requests_unreadable'));
  assert.throws(() => assertEndedBeforeCustomerDeletion([], [removal()], ids), code('subscription_end_not_proven'));
  assert.throws(() => assertEndedBeforeCustomerDeletion([end('req_1', { customer: 'cus_other' })], [removal()], ids), code('subscription_end_not_proven'));
  assert.throws(() => assertEndedBeforeCustomerDeletion([end(), end('req_3')], [removal()], ids), code('subscription_end_not_proven'));
  assert.throws(() => assertEndedBeforeCustomerDeletion([end()], [], ids), code('customer_deletion_not_proven'));
});

test('an old billing page that still offers a change is caught, and an unread page is never a pass', () => {
  assert.equal(portalCanChangeBilling(['Cancel subscription']), true);
  assert.equal(portalCanChangeBilling(['Add payment method']), true);
  assert.equal(portalCanChangeBilling(['Return to SpeakSharp', 'Privacy']), false);
  assert.throws(() => portalCanChangeBilling(null), code('old_portal_unreadable'));
});

test('billing is settled, and any change made afterwards is seen', () => {
  const sub = { id: 'sub_1', status: 'canceled', canceled_at: 5, ended_at: 5, cancel_at_period_end: false, default_payment_method: null, latest_invoice: 'in_1' };
  const gone = { id: 'cus_1', deleted: true };
  assert.doesNotThrow(() => assertBillingSettled(sub, gone));
  assert.throws(() => assertBillingSettled({ ...sub, status: 'active' }, gone), code('subscription_not_ended'));
  assert.throws(() => assertBillingSettled(sub, { id: 'cus_1' }), code('customer_not_deleted'));
  assert.equal(billingState(sub, gone), billingState({ ...sub }, { ...gone }));
  for (const changed of [{ status: 'active' }, { cancel_at_period_end: true }, { latest_invoice: 'in_2' }, { default_payment_method: 'pm_1' }]) {
    assert.notEqual(billingState({ ...sub, ...changed }, gone), billingState(sub, gone));
  }
  assert.throws(() => billingState({}, gone), code('billing_state_unreadable'));
});

test('a deleted account is refused billing by the server, never by an outage', () => {
  for (const status of [401, 403, 404, 409]) assert.doesNotThrow(() => assertBillingRefused(status, { error: 'x' }, 'portal'));
  for (const status of [null, 200, 408, 429, 500, 503]) assert.throws(() => assertBillingRefused(status, {}, 'portal'), code('deleted_account_portal_not_refused'));
  assert.throws(() => assertBillingRefused(403, { checkoutUrl: 'https://example.test' }, 'checkout'), code('deleted_account_got_checkout'));
});

test('the journey is dispatched on its own: in no runner mode, never in the nightly, and only it can enable deletion with payments on', () => {
  assert.deepEqual([...RELEASE_PROOF_JOURNEYS], ['paid_account_deletion']);
  assert.ok(LOCAL_STACK_JOURNEYS.includes('paid_account_deletion'));
  assert.ok(!(RUNNER_JOURNEYS as readonly string[]).includes('paid_account_deletion'));
  assert.deepEqual(PHASES.find(phase => phase.id === 'paid_account_deletion')!.modes, []);
  for (const mode of MODES) assert.ok(planRun(mode).phases.every(phase => phase.id !== 'paid_account_deletion'), mode);
  const spec = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
  assert.match(spec, /^if \(env\.JOURNEY === 'paid_account_deletion'\) journeyTest\('paid_account_deletion'\);$/m);
  for (const step of REQUIRED_STEPS.paid_account_deletion) assert.ok(spec.includes(`steps.add('${step}')`), step);
  const steps = parse(readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8')).jobs.journey.steps as { name?: string; if?: string; run?: string }[];
  const only = "${{ inputs.nightly_sandbox_scope == '' && inputs.journey == 'paid_account_deletion' }}";
  const at = (name: string) => { const i = steps.findIndex(step => step.name === name); assert.ok(i >= 0, name); return i; };
  const order = ['Paid deletion proof: local sign-in links and inbox for this stack only', 'Start the disposable local Supabase stack (migrations from this commit)',
    'Paid deletion proof: propose deletion on this stack only', "Serve this commit's Edge functions locally",
    "Paid deletion proof: confirm through this stack's served worker", 'Run the billing journey against the local stack'].map(at);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  for (const i of [order[0], order[2], order[4]]) assert.equal(steps[i].if, only);
  assert.match(steps[order[2]].run!, /prepare --payments on /);
  assert.equal(steps.filter(step => /accountDeletionLocalStack/.test(step.run ?? '')).length, 2);
});
