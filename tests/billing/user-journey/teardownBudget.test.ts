// @vitest-environment node
// Run 47418828925 (portal_expiry): a stuck click waited out the 10-minute test timeout, the Stripe teardown in the test body's
// `finally` never finished, and the run's test clock refused every later billing run (run 47442342372). Sam's proof for the fix:
// a forced timeout where the test stays red, only that run's fixtures are removed, and an independent check sees zero test clocks.
// The forced timeouts below run the ACTUAL Playwright runner (no browser) on the real fixture and the real Stripe teardown helper
// (proveStripeFixtureDeleted) against a stand-in Stripe account kept in a file that this process reads back on its own.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { STRIPE_TEARDOWN_MS, onceOnly, stripeTeardownFixture, withStripeTeardown } from './teardownBudget';

const root = process.cwd();
const RUN = { clock: 'clock_run_owned', customer: 'cus_run_owned' };
const FOREIGN = { clock: 'clock_other_run', customer: 'cus_other_run' };

type Account = { clocks: Record<string, { customers: string[] }>; customers: Record<string, { deleted: boolean }>; calls: string[] };

// Stripe semantics the helper relies on: deleting a test clock deletes the customers attached to it.
const SPEC = (helper: string, contract: string, fixture: boolean) => `
import { test as base } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { withStripeTeardown, onceOnly } from ${JSON.stringify(helper)};
import { proveStripeFixtureDeleted } from ${JSON.stringify(contract)};
const file = process.env.SELFTEST_ACCOUNT;
const load = () => JSON.parse(readFileSync(file, 'utf8'));
const save = (account) => writeFileSync(file, JSON.stringify(account));
async function stripe(target, method = 'GET') {
  const account = load();
  account.calls.push(method + ' ' + target);
  let answer;
  const clock = target.match(/^test_helpers\\/test_clocks\\/([a-z_]+)$/);
  const customer = target.match(/^customers\\/([a-z_]+)$/);
  if (clock && method === 'DELETE') {
    for (const id of account.clocks[clock[1]].customers) account.customers[id].deleted = true;
    delete account.clocks[clock[1]];
    answer = { id: clock[1], deleted: true };
  } else if (customer && method === 'GET') answer = { id: customer[1], deleted: account.customers[customer[1]].deleted };
  else throw new Error('unexpected Stripe call');
  save(account);
  return answer;
}
const test = ${fixture ? 'withStripeTeardown(base, Number(process.env.SELFTEST_BUDGET))' : 'base'};
test('a journey stuck past its test timeout', async ({ ${fixture ? 'stripeTeardown' : 'playwright'} }) => {
  // Takes longer than the whole 1-second test timeout, as real Stripe calls can.
  const teardown = onceOnly(async () => {
    await new Promise(resolve => setTimeout(resolve, Number(process.env.SELFTEST_TEARDOWN_DELAY)));
    await proveStripeFixtureDeleted(stripe, ${JSON.stringify(RUN)});
    const account = load(); account.calls.push('teardown_done'); save(account);
  });
  ${fixture ? 'stripeTeardown.own(teardown);' : 'void playwright;'}
  // Run 47418828925: the journey is stuck on a step that never settles, so its own finally never starts the teardown.
  try { await new Promise(() => undefined); } finally { await teardown(); }
});
`;

function forcedTimeout(budget: string | null, withForeignRun: boolean, teardownMs = '3000') {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stripe-teardown-budget-')));
  try {
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(directory, 'package.json'), '{"private":true}');
    fs.writeFileSync(path.join(directory, 'playwright.config.cjs'),
      "module.exports={testDir:'.',testMatch:/\\.selftest\\.spec\\.ts$/,timeout:1000,retries:0,workers:1};\n");
    fs.writeFileSync(path.join(directory, 'budget.selftest.spec.ts'), SPEC(path.join(root, 'tests/billing/user-journey/teardownBudget.ts'),
      path.join(root, 'tests/billing/user-journey/contract.ts'), budget !== null));
    const account: Account = { clocks: { [RUN.clock]: { customers: [RUN.customer] } }, customers: { [RUN.customer]: { deleted: false } }, calls: [] };
    if (withForeignRun) { account.clocks[FOREIGN.clock] = { customers: [FOREIGN.customer] }; account.customers[FOREIGN.customer] = { deleted: false }; }
    const accountFile = path.join(directory, 'account.json');
    fs.writeFileSync(accountFile, JSON.stringify(account));
    const cli = path.join(path.dirname(fs.realpathSync(path.join(root, 'node_modules/playwright/package.json'))), 'cli.js');
    const result = spawnSync(process.execPath, [cli, 'test', '--config=playwright.config.cjs', '--reporter=line'], { cwd: directory,
      env: { PATH: process.env.PATH, HOME: directory, CI: 'true', SELFTEST_ACCOUNT: accountFile, SELFTEST_BUDGET: budget ?? '',
        SELFTEST_TEARDOWN_DELAY: teardownMs }, encoding: 'utf8', timeout: 60_000 });
    // The independent check: this process reads the account back after the Playwright run has exited.
    const after = JSON.parse(fs.readFileSync(accountFile, 'utf8')) as Account;
    return { status: result.status, output: `${result.stdout}\n${result.stderr}`, after };
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

test('a forced test timeout stays red, and the teardown budget still removes the run\'s clock: zero clocks remain', () => {
  const { status, output, after } = forcedTimeout('8000', false);
  assert.notEqual(status, 0, 'the timed-out test must stay red');
  assert.match(output, /Test timeout of 1000ms exceeded/);
  assert.deepEqual(Object.keys(after.clocks), [], 'an independent read sees zero test clocks');
  assert.equal(after.customers[RUN.customer].deleted, true);
  assert.deepEqual(after.calls, [`DELETE test_helpers/test_clocks/${RUN.clock}`, `GET customers/${RUN.customer}`, 'teardown_done']);
}, 60_000);

test('only the run\'s own fixtures are removed: another run\'s clock and customer are never touched', () => {
  const { status, after } = forcedTimeout('8000', true);
  assert.notEqual(status, 0);
  assert.deepEqual(Object.keys(after.clocks), [FOREIGN.clock]);
  assert.equal(after.customers[FOREIGN.customer].deleted, false);
  assert.equal(after.customers[RUN.customer].deleted, true);
  assert.ok(after.calls.every(call => !call.includes('other_run')), 'no call names another run\'s fixture');
}, 60_000);

test('negative control: with the teardown only in the stuck journey\'s finally (run 47418828925), the clock is left behind', () => {
  const { status, after } = forcedTimeout(null, false);
  assert.notEqual(status, 0);
  assert.deepEqual(Object.keys(after.clocks), [RUN.clock]);
  assert.deepEqual(after.calls, []);
}, 60_000);

test('the budget bounds the teardown: one slower than its budget is reported and does not hold the run', () => {
  const started = Date.now();
  const { status, output } = forcedTimeout('2000', false, '30000');
  assert.notEqual(status, 0);
  assert.match(output, /Fixture "stripeTeardown" timeout of 2000ms exceeded during teardown/);
  assert.ok(Date.now() - started < 25_000, 'the run ended well before the stuck teardown would have');
}, 60_000);

test('the fixture runs the registered teardown once, after the test, and refuses a second owner', async () => {
  const [fixture, options] = stripeTeardownFixture(5000);
  assert.deepEqual(options, { timeout: 5000 });
  assert.deepEqual(stripeTeardownFixture(undefined)[1], {});
  const order: string[] = [];
  await fixture({ playwright: null }, async (owner) => {
    owner.own(async () => { order.push('teardown'); });
    assert.throws(() => owner.own(async () => undefined), /stripe_teardown_owned_twice/);
    order.push('test body');
  });
  assert.deepEqual(order, ['test body', 'teardown']);
  // No owner (the journey never started): the fixture tears down with nothing to remove.
  await fixture({ playwright: null }, async () => undefined);
  assert.equal(typeof withStripeTeardown(undefined, 1000).extend, 'function');
});

test('onceOnly: the test body\'s finally and the fixture share one teardown, which never deletes twice', async () => {
  let calls = 0;
  const teardown = onceOnly(async () => { calls += 1; });
  const [a, b] = [teardown(), teardown()];
  assert.equal(a, b);
  await Promise.all([a, b, teardown()]);
  assert.equal(calls, 1);
});

test('both billing specs register their teardown with the fixture, inside the job timeout', () => {
  for (const file of ['tests/billing/user-journey/journey.billing.spec.ts', 'tests/billing/user-journey/paid-value-loop.billing.spec.ts']) {
    const spec = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(spec, /^const test = withStripeTeardown\(base\);$/m, file);
    assert.match(spec, /readonly teardown = onceOnly\(\(\) => this\.cleanup\(\)\);/, file);
    assert.match(spec, /stripeTeardown\.own\(run\.teardown\); await run\.run\(\);/, file);
    assert.match(spec, /if \(run\) \{ try \{ await run\.teardown\(\); \}/, file);
    assert.doesNotMatch(spec, /await run\.cleanup\(\)/, file);
  }
  // 10-minute journey test + teardown budget fit the 60-minute job; the 40-minute paid loop + budget fit its 90-minute job.
  assert.ok(600_000 + STRIPE_TEARDOWN_MS < 60 * 60_000 && 2_400_000 + STRIPE_TEARDOWN_MS < 90 * 60_000);
});

// PO's yes (Dec 4): one teardown_timeout option on the billing workflow, so the forced timeout can also run on the real Stripe test account.
test('teardown_timeout: dispatchable, in no runner mode, collected only when dispatched, and it can never pass', async () => {
  const { LOCAL_STACK_JOURNEYS, PROOF_JOURNEYS, REQUIRED_STEPS, RUNNER_JOURNEYS } = await import('./journeySteps.mjs');
  const { MODES, PHASES, planRun } = await import('./runnerPlan.mjs');
  const { receipt } = await import('./contract');
  assert.deepEqual([...PROOF_JOURNEYS], ['teardown_timeout']);
  assert.equal(LOCAL_STACK_JOURNEYS[LOCAL_STACK_JOURNEYS.length - 1], 'teardown_timeout');
  assert.ok(!(RUNNER_JOURNEYS as readonly string[]).includes('teardown_timeout'), 'never a billing branch');
  assert.deepEqual(PHASES.find(phase => phase.id === 'teardown_timeout')!.modes, []);
  for (const mode of MODES) assert.ok(planRun(mode).phases.every(phase => phase.id !== 'teardown_timeout'), mode);
  // Every step but the stall: still INCOMPLETE, so even a run that somehow finished could not be read as a pass.
  assert.equal(receipt('teardown_timeout', new Set(['fixture_ready', 'cleanup'])).result, 'INCOMPLETE');
  assert.deepEqual([...REQUIRED_STEPS.teardown_timeout], ['fixture_ready', 'stalled_past_timeout', 'cleanup']);
  const spec = fs.readFileSync(path.join(root, 'tests/billing/user-journey/journey.billing.spec.ts'), 'utf8');
  assert.doesNotMatch(spec, /steps\.add\('stalled_past_timeout'\)/, 'the stall step is never recorded');
  assert.match(spec, /^if \(env\.JOURNEY === 'teardown_timeout'\) journeyTest\('teardown_timeout'\);$/m);
  assert.match(spec, /if \(this\.journey === 'teardown_timeout'\) return this\.stallPastTimeout\(\);\n {4}await this\.checkout\(\);/);
  assert.match(spec, /if \(journey === 'teardown_timeout'\) test\.setTimeout\(TEARDOWN_PROOF_TIMEOUT_MS\);/);
  const stall = spec.slice(spec.indexOf('  async stallPastTimeout(): Promise<void> {'), spec.indexOf('  async cleanup(): Promise<void> {'));
  assert.match(stall, /requireFact\(this\.clock && this\.customer, 'teardown_timeout_fixture_missing'\);/);
  assert.match(stall, /\.click\(\{ timeout: 0 \}\);\n {4}throw new Error\('BILLING_JOURNEY:teardown_timeout_did_not_stall'\);/);
  const workflow = fs.readFileSync(path.join(root, 'product_release/evidence/retained/workflow-contracts/billing-local-stack-journey.yml'), 'utf8');
  assert.match(workflow, /options: \[conversion, renewal_recovery, portal_expiry, failed_checkout, portal_recovery, refund_period_end, restore_access, paid_account_kept, webhook_redelivery, enrollment_stop, paid_value_loop, paid_account_deletion, teardown_timeout\]/);
});
