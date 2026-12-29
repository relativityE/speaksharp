// @vitest-environment node
/**
 * Offline controls for #2051's two rehearsal journeys (rollbackRehearsal.ts, localPaymentsSwitch.sh) and their wiring. No browser,
 * account, Stripe call or network: each check must refuse the failure it exists to catch. Not journey acceptance.
 */
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { deliveredAtOurVersion, webhookEventVersions, ROLLBACK_REHEARSAL_JOURNEYS, listenAnswers, webhookSkips, assertFirstDeliveryOnly, redeliveryAnswered, assertLedgerUnchanged,
  assertOneSubscription, assertPaymentsDisabled, switchFailure } from './rollbackRehearsal';
import { STRIPE_API_VERSION, FULL_MODE_JOURNEYS, REQUIRED_STEPS, receipt, safeFailureReason, selectRunnerJourneys } from './contract';
import { PHASES, STRIPE_WRITE_ALLOWLIST, workflowDispatch, readRepoFile } from './runnerPlan.mjs';

const EVT = 'evt_1Rehearsal0000000001';
const OTHER = 'evt_1Rehearsal0000000002';
const reason = (run: () => unknown) => { try { run(); return 'no_failure'; } catch (error) { return safeFailureReason(error); } };
const SPEC = readFileSync('tests/billing/user-journey/journey.billing.spec.ts', 'utf8');
const SWITCH = 'tests/billing/user-journey/localPaymentsSwitch.sh';
const listen = (...lines: string[]) => lines.join('\n');
const answered = (status: number, evt = EVT) => `2026-12-04 11:30:01  <--  [${status}] POST http://127.0.0.1:54321/functions/v1/x [${evt}]`;
const forwarded = (evt = EVT) => `2026-12-04 11:30:00   --> checkout.session.completed [${evt}]`;

describe('#2051 rehearsal journeys are full-mode branches with fixed steps', () => {
  it.each(ROLLBACK_REHEARSAL_JOURNEYS)('%s', (journey) => {
    expect(FULL_MODE_JOURNEYS).toContain(journey);
    expect(selectRunnerJourneys('full').journeys).toContain(journey);
    expect(selectRunnerJourneys('smoke').journeys).not.toContain(journey);
    const steps = REQUIRED_STEPS[journey];
    expect(receipt(journey, new Set(steps)).result).toBe('PASSED');
    for (const missing of steps) expect(receipt(journey, new Set(steps.filter((s) => s !== missing))).result).toBe('INCOMPLETE');
    const phase = PHASES.find((p) => p.id === journey)!;
    expect(phase).toMatchObject({ modes: ['full'], grep: `billing ${journey}:` });
    expect(phase.stripeWrites.every((w) => STRIPE_WRITE_ALLOWLIST.includes(w))).toBe(true);
    expect(phase.stripeWrites).not.toContain('POST refunds');
    expect(workflowDispatch(readRepoFile).options).toContain(journey);
  });
  it('both are refused off the local stack before setup creates anything', () => {
    const run = SPEC.slice(SPEC.indexOf('  async run(): Promise<void> {'));
    expect(run.indexOf("'rehearsal_local_stack_only'")).toBeGreaterThan(0);
    expect(run.indexOf("'rehearsal_local_stack_only'")).toBeLessThan(run.indexOf('await this.setup();'));
  });
  it('the spec still never posts to the webhook or replays an event locally', () => {
    expect(SPEC).not.toMatch(/functions\/v1\/stripe-webhook|invoke\('stripe-webhook'/);
    expect(SPEC).not.toMatch(/whsec|LOCAL_WEBHOOK_SECRET|constructEvent/);
    // The only CLI call is Stripe's own resend of an event id, with the test key passed in its environment only.
    expect([...SPEC.matchAll(/spawnSync\('stripe', \[(.*?)\]/g)].map((m) => m[1])).toEqual(["'events', 'resend', event"]);
  });
});

describe('webhook_redelivery checks', () => {
  it('counts answers for exactly this event id', () => {
    expect(listenAnswers(listen(forwarded(), answered(200), answered(200, OTHER)), EVT)).toEqual({ ok: 1, other: 0 });
    expect(listenAnswers(listen(answered(200), answered(400)), EVT)).toEqual({ ok: 1, other: 1 });
    expect(listenAnswers(`\u001b[32m${answered(200)}\u001b[0m`, EVT)).toEqual({ ok: 1, other: 0 });
    expect(listenAnswers(null, EVT)).toBeNull();
    expect(reason(() => listenAnswers('', 'not-an-event'))).toBe('redelivery_event_unbound');
  });
  it('needs one clean first delivery and no earlier skip', () => {
    expect(reason(() => assertFirstDeliveryOnly({ ok: 1, other: 0 }, 0))).toBe('no_failure');
    expect(reason(() => assertFirstDeliveryOnly(null, 0))).toBe('redelivery_logs_unreadable');
    expect(reason(() => assertFirstDeliveryOnly({ ok: 0, other: 0 }, 0))).toBe('redelivery_baseline_ok_0_other_0');
    expect(reason(() => assertFirstDeliveryOnly({ ok: 1, other: 1 }, 0))).toBe('redelivery_baseline_ok_1_other_1');
    expect(reason(() => assertFirstDeliveryOnly({ ok: 1, other: 0 }, 1))).toBe('redelivery_baseline_already_skipped');
  });
  it('the resend must be answered 2xx exactly once more', () => {
    expect(redeliveryAnswered({ ok: 1, other: 0 })).toBe(false);
    expect(redeliveryAnswered({ ok: 2, other: 0 })).toBe(true);
    expect(redeliveryAnswered(null)).toBe(false);
    expect(reason(() => redeliveryAnswered({ ok: 1, other: 1 }))).toBe('redelivery_not_accepted');
    expect(reason(() => redeliveryAnswered({ ok: 3, other: 0 }))).toBe('redelivery_answered_more_than_once');
  });
  it('reads the webhook\'s own skip line for this id only', () => {
    const line = (evt: string) => `[Stripe Webhook] ⏭️ Event ${evt} already processed, skipping`;
    expect(webhookSkips([line(OTHER), 'noise'].join('\n'), EVT)).toBe(0);
    expect(webhookSkips([line(EVT), line(OTHER)].join('\n'), EVT)).toBe(1);
    expect(webhookSkips(null, EVT)).toBeNull();
    // The line the check reads is the one the webhook writes.
    expect(readFileSync('backend/supabase/functions/stripe-webhook/index.ts', 'utf8'))
      .toContain('console.log(`[Stripe Webhook] ⏭️ Event ${verifiedEventId} already processed, skipping`);');
  });
  it('reads the Stripe version of each event the webhook was really sent, and refuses any other version', () => {
    const line = (evt: string, version: string) => `[Info] [Stripe Webhook] Received event: customer.created (${evt}) version=${version} request=abc`;
    expect(webhookEventVersions(null)).toBeNull();
    expect([...webhookEventVersions([line(EVT, STRIPE_API_VERSION), 'noise'].join('\n'))!]).toEqual([[EVT, STRIPE_API_VERSION]]);
    expect(deliveredAtOurVersion('noise', EVT)).toBe(false);
    expect(deliveredAtOurVersion(line(OTHER, STRIPE_API_VERSION), EVT)).toBe(false);
    expect(deliveredAtOurVersion(line(EVT, STRIPE_API_VERSION), EVT)).toBe(true);
    expect(reason(() => deliveredAtOurVersion(null, EVT))).toBe('webhook_log_unreadable');
    for (const version of ['2025-07-30.basil', '2024-06-20', 'unrecognized'])
      expect(reason(() => deliveredAtOurVersion([line(EVT, STRIPE_API_VERSION), line(OTHER, version)].join('\n'), EVT))).toBe('webhook_event_version_unexpected');
    // The same event seen at two versions is a conflict in either order; the later line never replaces the earlier one.
    for (const pair of [[STRIPE_API_VERSION, '2025-07-30.basil'], ['2025-07-30.basil', STRIPE_API_VERSION]])
      expect(reason(() => deliveredAtOurVersion(pair.map(version => line(EVT, version)).join('\n'), EVT))).toBe('webhook_event_version_unexpected');
    // The early stop is about this run's own customer event, never whichever event the shared sandbox sent first.
    expect(SPEC).toContain("const [created, ...others] = await this.poll(() => this.eventsOf('customer.created'), events => events.length > 0, 'customer_event_missing') as BillingEvent[];");
    expect(SPEC).toContain("await this.poll(async () => deliveredAtOurVersion(this.runLog('functions.log'), created.id), Boolean, 'webhook_event_not_received');");
    // The line the check reads is the one the webhook writes.
    expect(readFileSync('backend/supabase/functions/stripe-webhook/index.ts', 'utf8'))
      .toContain('Received event: ${safeLogToken(event?.type)} (${verifiedEventId}) version=${safeLogToken(event?.api_version)} request=${requestId}`');
  });
  it('the workflow stops before anything is created unless the listener sends that same version', () => {
    const workflow = parse(readFileSync('.github/workflows/billing-local-stack-journey.yml', 'utf8')) as { jobs: Record<string, { steps?: { name?: string; run?: string }[] }> };
    const step = Object.values(workflow.jobs).flatMap(job => job.steps ?? []).find(s => s.name === 'Forward genuine test-mode Stripe events to the LOCAL webhook')!;
    expect(step.run!.match(/stripe listen --latest /g)).toHaveLength(2);
    // Run 52433432456: from this CLI version, forwarding without naming the events is refused and the listener exits at once.
    expect(step.run!.match(/^nohup stripe listen .*$/m)?.[0]).toMatch(/ --all-snapshot --forward-to /);
    const check = `set -euo pipefail\n${step.run!.slice(step.run!.indexOf('want=')).replace('seq 1 30', 'seq 1 1')}`;
    const run = (log: string | null) => {
      const dir = mkdtempSync(join(tmpdir(), 'listener-version-'));
      if (log !== null) writeFileSync(join(dir, 'stripe-listen.log'), log);
      return spawnSync('bash', ['-c', check], { env: { PATH: process.env.PATH ?? '', RUNNER_TEMP: dir }, encoding: 'utf8' });
    };
    const ready = (version: string) => `Ready! You are using Stripe API Version [${version}]. Your webhook signing secret is whsec_fixture (^C to quit)\n`;
    expect(run(ready(STRIPE_API_VERSION)).status).toBe(0);
    for (const log of [null, '', ready('2025-07-30.basil'), ready('2027-01-01.next')]) {
      const refused = run(log);
      expect(refused.status).toBe(1);
      expect(refused.stdout).toContain('::error::The Stripe listener sends version'); // the wait ran out; the script did not just stop
      expect(refused.stdout + refused.stderr).not.toContain('whsec_');
    }
  });
  it('the ledger row must stay the single unchanged row', () => {
    const row = { event_id: EVT, event_type: 'checkout.session.completed', processed_at: '2026-12-04T11:30:01Z' };
    expect(reason(() => assertLedgerUnchanged([row], [row], EVT))).toBe('no_failure');
    expect(reason(() => assertLedgerUnchanged([], [row], EVT))).toBe('ledger_baseline_not_single');
    expect(reason(() => assertLedgerUnchanged([row], [row, row], EVT))).toBe('ledger_not_single_after_redelivery');
    expect(reason(() => assertLedgerUnchanged([row], [{ ...row, processed_at: '2026-12-04T11:31:00Z' }], EVT))).toBe('ledger_changed_by_redelivery');
    expect(reason(() => assertLedgerUnchanged([row], [{ ...row, event_id: OTHER }], EVT))).toBe('ledger_not_single_after_redelivery');
  });
  it('one subscription, the granted one', () => {
    expect(reason(() => assertOneSubscription({ data: [{ id: 'sub_a' }], has_more: false }, 'sub_a'))).toBe('no_failure');
    expect(reason(() => assertOneSubscription({ data: [{ id: 'sub_a' }, { id: 'sub_b' }], has_more: false }, 'sub_a'))).toBe('subscriptions_after_redelivery_2');
    expect(reason(() => assertOneSubscription({ data: [{ id: 'sub_b' }], has_more: false }, 'sub_a'))).toBe('subscriptions_after_redelivery_1');
    expect(reason(() => assertOneSubscription({ data: [], has_more: true }, 'sub_a'))).toBe('subscription_page_incomplete');
  });
});

describe('enrollment_stop checks', () => {
  it('only a 403 payments_disabled with no Checkout URL is a refusal', () => {
    expect(reason(() => assertPaymentsDisabled(403, { error: { code: 'payments_disabled' } }))).toBe('no_failure');
    expect(reason(() => assertPaymentsDisabled(200, { checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_x' }))).toBe('checkout_url_while_enrollment_stopped');
    expect(reason(() => assertPaymentsDisabled(500, { error: { code: 'config_missing_env' } }))).toBe('enrollment_not_refused_status_500');
    expect(reason(() => assertPaymentsDisabled(403, { error: { code: 'auth_insufficient_permissions' } }))).toBe('enrollment_not_refused_status_403');
    expect(reason(() => assertPaymentsDisabled(null, null))).toBe('enrollment_not_refused_status_unread');
    // The code the check expects is the one the server guard returns.
    expect(readFileSync('backend/supabase/functions/_shared/errors.ts', 'utf8')).toContain("PAYMENTS_DISABLED: 'payments_disabled'");
  });
  it('the switch outcome is a fixed code', () => {
    expect(switchFailure('off', 0, null)).toBeNull();
    expect(switchFailure('off', 8, null)).toBe('payments_switch_off_exit_8');
    expect(switchFailure('on', null, 'SIGTERM')).toBe('payments_switch_on_signal');
    expect(switchFailure('on', null, null)).toBe('payments_switch_on_unread');
  });
  it('the switch script refuses unless armed for this journey on a loopback stack, and changes nothing then', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switch-'));
    writeFileSync(join(dir, 'functions.env'), 'STRIPE_PRO_PRICE_ID=price_x\nPAYMENTS_ENABLED=true\n');
    writeFileSync(join(dir, 'functions.pid'), '999999\n');
    const base = { PATH: process.env.PATH ?? '', RUNNER_TEMP: dir, SUPABASE_WORKDIR: 'backend', LOCAL_APP_URL: 'http://localhost:5173',
      BILLING_PAYMENTS_SWITCH: 'ISOLATED-TEST-MODE-ONLY', BILLING_SANDBOX_TARGET: 'local-disposable-stack',
      LOCAL_API_URL: 'http://127.0.0.1:54321', LOCAL_STACK_PROJECT: 'billing-local-stack-123-1' };
    const run = (env: Record<string, string>, arg = 'off') => spawnSync('bash', [SWITCH, arg], { env, encoding: 'utf8' }).status;
    expect(run(base, 'maybe')).toBe(2);
    expect(run({ ...base, BILLING_PAYMENTS_SWITCH: '' })).toBe(3);
    expect(run({ ...base, BILLING_SANDBOX_TARGET: 'hosted' })).toBe(3);
    expect(run({ ...base, LOCAL_API_URL: 'https://yxlapjuovrsvjswkwnrk.supabase.co' })).toBe(3);
    expect(run({ ...base, LOCAL_STACK_PROJECT: 'speaksharp' })).toBe(3);
    expect(readFileSync(join(dir, 'functions.env'), 'utf8')).toContain('PAYMENTS_ENABLED=true');
    writeFileSync(join(dir, 'functions.env'), 'PAYMENTS_ENABLED=true\nPAYMENTS_ENABLED=true\n');
    expect(run(base)).toBe(5);
  });
  it('the workflow arms the switch for enrollment_stop only', () => {
    const doc = parse(readFileSync('product_release/evidence/retained/workflow-contracts/billing-local-stack-journey.yml', 'utf8'));
    const step = doc.jobs.journey.steps.find((s: { name?: string }) => s.name === 'Run the billing journey against the local stack');
    expect(step.env.BILLING_PAYMENTS_SWITCH).toBe("${{ inputs.journey == 'enrollment_stop' && 'ISOLATED-TEST-MODE-ONLY' || '' }}");
    expect(readFileSync(SWITCH, 'utf8')).toContain('supabase functions serve --workdir "$SUPABASE_WORKDIR" --no-verify-jwt --env-file "$env_file"');
    expect(SPEC).toMatch(/requireFact\(useLocalStack && this\.journey === 'enrollment_stop', 'payments_switch_not_allowed'\)/);
  });
});
