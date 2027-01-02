import assert from 'node:assert/strict';
import test from 'node:test';
import { archivedFixturePin } from '../../scripts/archived-j7c-recovery.mjs';
import { archivedTrialCleanup } from '../../scripts/archived-j7c-trial.mjs';

const account = { id: '87654321-4321-4321-8321-123456789012',
  address: 'rwt-journey-adverse-offline-mid-download-1234567890123-45364395660@example.invalid' };
const pin = archivedFixturePin(account.id);
const stamp = '2026-11-24T09:25:33.000123+00:00';
function stub({ authError = { status: 404, code: 'user_not_found' }, deleted = [{ email: account.address }],
  owner = account.id, readback = 0 } = {}) {
  const calls = [];
  let deleting = false;
  let count = false;
  const client = {
    auth: { admin: { getUserById: id => { calls.push(['Auth read', id]); return { data: null, error: authError }; } } },
    from(table) {
      assert.equal(table, 'trial_entitlements');
      return {
        select(columns, options) {
          if (deleting) {
            assert.equal(columns, 'email');
            deleting = false;
            return { data: deleted, error: null };
          }
          count = Boolean(options);
          return this;
        },
        delete() { deleting = true; calls.push(['delete']); return this; },
        eq(key, value) {
          calls.push([key, value]);
          if (deleting) return this;
          if (count) return { count: readback, error: null };
          return { data: [{ email: account.address, user_id: owner, updated_at: stamp }], error: null };
        },
        is(key, value) { calls.push([key, value]); return this; },
      };
    },
  };
  return { cleanup: archivedTrialCleanup(client), calls };
}
test('exact archived fixture: proves Auth gone, preserves timestamp precision, checks independent zero', async () => {
  const { cleanup, calls } = stub();
  const proof = await cleanup.captureOwned(account, pin);
  assert.equal(await cleanup.removeAfterAuth(proof), 'verified_trial_removed');
  assert.deepEqual(calls, [['email', account.address], ['Auth read', account.id], ['delete'],
    ['email', account.address], ['updated_at', stamp], ['user_id', null], ['email', account.address]]);
  await assert.rejects(cleanup.removeAfterAuth(proof), /hold_trial_cleanup_unverified/);
});
test('wrong pin, rebound owner, and fabricated snapshot never delete', async () => {
  const normal = stub();
  const rebound = stub({ owner: null });
  await assert.rejects(normal.cleanup.captureOwned(account, '0'.repeat(64)));
  await assert.rejects(rebound.cleanup.captureOwned(account, pin));
  await assert.rejects(normal.cleanup.removeAfterAuth({ id: account.id, address: account.address, stamp }));
  assert.ok([...normal.calls, ...rebound.calls].every(([key]) => key !== 'delete'));
});
test('Auth outage stops before mutation; zero returned rows or nonzero readback cannot verify', async () => {
  for (const options of [{ authError: { status: 502 } }, { deleted: [] }, { readback: 1 }]) {
    const { cleanup, calls } = stub(options);
    const proof = await cleanup.captureOwned(account, pin);
    await assert.rejects(cleanup.removeAfterAuth(proof), /hold_trial_cleanup_unverified/);
    if (options.authError) assert.ok(calls.every(([key]) => key !== 'delete'));
  }
});
