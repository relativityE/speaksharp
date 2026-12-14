import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ARCHIVED_J7C, archivedFixtureAck, archivedFixturePin, recoverArchivedJ7c, runArchivedJ7cProtected,
} from '../../scripts/archived-j7c-recovery.mjs';

const fixture = 'c0000000-0000-4000-8000-000000000001';
const other = 'c0000000-0000-4000-8000-000000000002';
const dispatchSha = 'a'.repeat(40);
const domain = 'fixtures.test';
const account = {
  id: fixture, address: 'rwt-journey-adverse-offline-mid-download-1763970000000-45364395660@' + domain,
  createdAtMs: 1763970000000, canaryBindingPresent: false,
  binding: { repository: ARCHIVED_J7C.repository, workflow: 'relativityE/speaksharp/.github/workflows/rc-gates.yml@refs/heads/main',
    runId: ARCHIVED_J7C.runId, runAttempt: ARCHIVED_J7C.runAttempt, role: ARCHIVED_J7C.role },
};
const clean = { complete: true, matchedCandidates: 1, nearMisses: 0, nowMs: 1763970000000 + 48 * 3600_000,
  account, claim: 'same_account_unbound', lease: 'expired', openSaveObligations: 0, sessions: 0, activeAuthSessions: 0,
  storageObjects: 0, billingOperations: 0, accountClosureOperations: 0, unresolvedFences: 0 };
const zero = { complete: true, authAccounts: 0, journalClaims: 0, saveObligations: 0, userResidue: 0, trialRecords: 0, storageObjects: 0 };
const config = { mode: 'cleanup', dispatchSha, ack: archivedFixtureAck(dispatchSha), domain, pin: archivedFixturePin(fixture) };

function mock(snapshot = clean, residue = zero) {
  const events = [];
  let committed = false;
  return {
    events,
    get committed() { return committed; },
    async withFixtureTransaction(body) {
      events.push('begin');
      try {
        const result = await body({
          async readFixtureUnderAdmissionLocks(target) {
            assert.deepEqual(target, ARCHIVED_J7C);
            events.push('locked-read');
            return snapshot;
          },
          async cleanLockedFixture(id, binding) {
            assert.equal(id, fixture);
            assert.deepEqual(binding, account.binding);
            events.push('fixture-only-mutation');
            return 'one_fixture_removed';
          },
          async readLockedResidue(id) {
            assert.equal(id, fixture);
            events.push('readback');
            return residue;
          },
        });
        committed = result === 'cleanup_verified';
        events.push(committed ? 'commit' : 'no-write-close');
        return result;
      } catch (error) {
        events.push('rollback');
        throw error;
      }
    },
  };
}

test('dry-run is locked and never writes, even with a valid cleanup acknowledgement', async () => {
  const port = mock();
  assert.equal(await recoverArchivedJ7c({ ...config, mode: 'detect' }, port), 'verified_fixture_no_write');
  assert.deepEqual(port.events, ['begin', 'locked-read', 'no-write-close']);
});

test('missing or stale exact-head acknowledgement never opens a transaction', async () => {
  for (const ack of [null, 'cleanup', archivedFixtureAck('b'.repeat(40))]) {
    const port = mock();
    assert.equal(await recoverArchivedJ7c({ ...config, ack }, port), 'hold_authority');
    assert.deepEqual(port.events, []);
  }
});

test('foreign identity, mismatched marker, ineligible writer and incomplete reads never mutate', async () => {
  for (const [snapshot, expected] of [
    [{ ...clean, complete: false }, 'hold_identity_unverified'],
    [{ ...clean, matchedCandidates: 2 }, 'hold_identity_unverified'],
    [{ ...clean, nearMisses: 1 }, 'hold_identity_unverified'],
    [{ ...clean, nowMs: clean.account.createdAtMs - 1 }, 'hold_identity_unverified'],
    [{ ...clean, account: { ...account, id: other } }, 'hold_identity_unverified'],
    [{ ...clean, account: { ...account, address: account.address.replace(domain, 'another.test') } }, 'hold_identity_unverified'],
    [{ ...clean, account: { ...account, canaryBindingPresent: true } }, 'hold_identity_unverified'],
    [{ ...clean, account: { ...account, binding: { ...account.binding, runAttempt: '2' } } }, 'hold_identity_unverified'],
    [{ ...clean, claim: 'foreign' }, 'hold_claim_unverified'],
    [{ ...clean, lease: 'active' }, 'hold_writer_unverified'],
    [{ ...clean, lease: null }, 'hold_writer_unverified'],
    [{ ...clean, openSaveObligations: 1 }, 'hold_writer_or_data'],
    [{ ...clean, activeAuthSessions: 1 }, 'hold_writer_or_data'],
    [{ ...clean, sessions: 1 }, 'hold_writer_or_data'],
    [{ ...clean, billingOperations: 1 }, 'hold_writer_or_data'],
    [{ ...clean, storageObjects: 1 }, 'hold_writer_or_data'],
    [{ ...clean, unresolvedFences: null }, 'hold_writer_or_data'],
  ]) {
    const port = mock(snapshot);
    assert.equal(await recoverArchivedJ7c(config, port), expected);
    assert.deepEqual(port.events, ['begin', 'locked-read', 'no-write-close']);
  }
});

test('one pinned fixture is applied only after zero readback, otherwise rollback', async () => {
  for (const residue of [zero, { ...zero, journalClaims: 1 }, { ...zero, complete: false }]) {
    const port = mock(clean, residue);
    const committed = residue === zero;
    assert.equal(await recoverArchivedJ7c(config, port), committed ? 'cleanup_verified' : 'hold_transaction_unverified');
    assert.deepEqual(port.events,
      ['begin', 'locked-read', 'fixture-only-mutation', 'readback', committed ? 'commit' : 'rollback']);
    assert.equal(port.committed, committed);
  }
});

const runtime = { GITHUB_REPOSITORY: ARCHIVED_J7C.repository, GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: dispatchSha, GITHUB_RUN_ID: '99999' };

function splitPort({ initial = clean, fresh = clean, auth = 'deleted', after = zero } = {}) {
  const events = [];
  let reads = 0;
  let claimPresent = true;
  return {
    events,
    async readFixture() { events.push('read'); return reads++ === 0 ? initial : fresh; },
    async withFixtureWriterFence(target, run) {
      assert.equal(target.id, fixture);
      events.push('fence');
      return run();
    },
    trial: {
      async captureOwned() { events.push('capture'); return 'captured'; },
      async removeAfterAuth(t) { assert.equal(t, 'captured'); events.push('trial'); return 'verified_trial_removed'; },
    },
    async deleteAuth(id) { assert.equal(id, fixture); events.push('auth'); return auth; },
    async clearBoundClaim() { events.push('claim'); claimPresent = false; return 'one_bound_claim_removed'; },
    async readCommittedResidue() { events.push('verify'); return claimPresent ? { ...after, journalClaims: 1 } : after; },
  };
}

test('protected recovery refuses non-main, reruns and a missing writer fence', async () => {
  for (const env of [{ ...runtime, GITHUB_REF: 'refs/heads/another' },
    { ...runtime, GITHUB_RUN_ATTEMPT: '2' }, { ...runtime, GITHUB_EVENT_NAME: 'schedule' },
    { ...runtime, GITHUB_SHA: 'b'.repeat(40) }]) {
    const port = splitPort();
    assert.equal(await runArchivedJ7cProtected(config, port, env), 'hold_authority');
    assert.deepEqual(port.events, []);
  }
  const port = splitPort();
  delete port.withFixtureWriterFence;
  assert.equal(await runArchivedJ7cProtected(config, port, runtime), 'hold_writer_unverified');
  assert.deepEqual(port.events, ['read']);
});

test('protected recovery rechecks writers after acquiring the fence', async () => {
  const port = splitPort({ fresh: { ...clean, openSaveObligations: 1 } });
  assert.equal(await runArchivedJ7cProtected(config, port, runtime), 'hold_writer_or_data');
  assert.deepEqual(port.events, ['read', 'fence', 'read']);
});

test('protected recovery preserves the claim on Auth refusal or nonzero residue', async () => {
  const refused = splitPort({ auth: 'refused' });
  assert.equal(await runArchivedJ7cProtected(config, refused, runtime), 'hold_auth_outcome_unverified');
  assert.deepEqual(refused.events, ['read', 'fence', 'read', 'capture', 'auth']);
  const residue = splitPort({ after: { ...zero, storageObjects: 1 } });
  assert.equal(await runArchivedJ7cProtected(config, residue, runtime), 'hold_postcommit_unverified');
  assert.deepEqual(residue.events, ['read', 'fence', 'read', 'capture', 'auth', 'trial', 'verify']);
});

test('protected recovery verifies before releasing the exact claim and verifies again', async () => {
  const port = splitPort();
  assert.equal(await runArchivedJ7cProtected(config, port, runtime), 'cleanup_verified');
  assert.deepEqual(port.events, ['read', 'fence', 'read', 'capture', 'auth', 'trial', 'verify', 'claim', 'verify']);
});
