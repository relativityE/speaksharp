import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';

export const ARCHIVED_J7C = Object.freeze({
  repository: 'relativityE/speaksharp',
  workflowPath: '.github/workflows/rc-gates.yml',
  runId: '45364395660',
  runAttempt: '1',
  role: 'rwt-journey',
  label: 'adverse-offline-mid-download',
  leg: 'J7.c',
});
const hex = /^[a-f0-9]{64}$/;
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const domainRe = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/;
const maxFloorMs = 135 * 60_000;

export function archivedFixturePin(id) {
  if (typeof id !== 'string' || !uuid.test(id)) return null;
  return createHash('sha256').update(
    [ 'speaksharp-nightly-leg-account/v1', ARCHIVED_J7C.runId, ARCHIVED_J7C.runAttempt, ARCHIVED_J7C.leg, id ].join('\n'),
  ).digest('hex');
}

export function archivedFixtureAck(dispatchSha) {
  return sha.test(dispatchSha ?? '') ? 'recover:45364395660:1:J7.c:' + dispatchSha : null;
}

function exactBinding(binding) {
  return binding !== null && typeof binding === 'object' && !Array.isArray(binding)
    && Object.keys(binding).sort().join(',') === 'repository,role,runAttempt,runId,workflow'
    && binding.repository === ARCHIVED_J7C.repository
    && binding.role === ARCHIVED_J7C.role
    && binding.runId === ARCHIVED_J7C.runId && binding.runAttempt === ARCHIVED_J7C.runAttempt
    && typeof binding.workflow === 'string'
    && /^relativityE\/speaksharp\/\.github\/workflows\/rc-gates\.yml@refs\/[^\s]+$/u.test(binding.workflow)
    && [...binding.workflow].every(ch => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127);
}

function checkFixture(snapshot, config) {
  if (snapshot?.complete !== true || snapshot?.matchedCandidates !== 1 || snapshot?.nearMisses !== 0
    || !snapshot.account || snapshot.account.canaryBindingPresent !== false || !exactBinding(snapshot.account.binding)) {
    return 'hold_identity_unverified';
  }
  const { id, address, createdAtMs } = snapshot.account;
  const pin = archivedFixturePin(id);
  const addressSuffix = '-' + ARCHIVED_J7C.runId + '@' + config.domain;
  if (!pin || !timingSafeEqual(Buffer.from(pin, 'hex'), Buffer.from(config.pin, 'hex'))
      || typeof address !== 'string' || !address.endsWith(addressSuffix)
      || !/^rwt-journey-adverse-offline-mid-download-[0-9]{13}$/.test(address.slice(0, -addressSuffix.length))) {
    return 'hold_identity_unverified';
  }
  if (!Number.isSafeInteger(createdAtMs) || !Number.isSafeInteger(snapshot.nowMs)
      || snapshot.nowMs - createdAtMs < maxFloorMs) return 'hold_identity_unverified';
  if (snapshot.claim !== 'same_account_same_run' && snapshot.claim !== 'same_account_unbound') return 'hold_claim_unverified';
  if (snapshot.lease !== 'expired' && snapshot.lease !== 'absent') return 'hold_writer_unverified';
  for (const key of ['openSaveObligations', 'sessions', 'activeAuthSessions', 'storageObjects', 'billingOperations', 'accountClosureOperations', 'unresolvedFences']) {
    if (snapshot[key] !== 0) return 'hold_writer_or_data';
  }
  return 'verified_fixture';
}

const sealedZeroFields = ['authAccounts', 'journalClaims', 'saveObligations', 'userResidue', 'trialRecords', 'storageObjects'];
function residueIsZero(residue) {
  return residue?.complete === true && sealedZeroFields.every(key => residue[key] === 0);
}

// Port contract: all callbacks share one locked, rollback-capable transaction.
// The port must take the same admission locks as the actual writers, never
// accept flag values supplied by the caller as database evidence, and commit
// only after authorization and zero readback. No production caller is wired.
export async function recoverArchivedJ7c(config, port) {
  if (!hex.test(config?.pin ?? '') || !domainRe.test(config?.domain ?? '')) return 'hold_identity_unverified';
  if (config.mode !== 'detect' && config.mode !== 'cleanup') return 'hold_authority';
  if (config.mode === 'cleanup' && (!archivedFixtureAck(config.dispatchSha)
      || config.ack !== archivedFixtureAck(config.dispatchSha))) return 'hold_authority';
  try {
    return await port.withFixtureTransaction(async tx => {
      const snapshot = await tx.readFixtureUnderAdmissionLocks(ARCHIVED_J7C);
      const eligibility = checkFixture(snapshot, config);
      if (eligibility !== 'verified_fixture') return eligibility;
      if (config.mode === 'detect') return 'verified_fixture_no_write';

      const result = await tx.cleanLockedFixture(snapshot.account.id, snapshot.account.binding);
      if (result !== 'one_fixture_removed') throw new Error('mutation_unverified');
      const residue = await tx.readLockedResidue(snapshot.account.id);
      if (!residueIsZero(residue)) {
        throw new Error('residue_unverified');
      }
      return 'cleanup_verified';
    });
  } catch {
    return 'hold_transaction_unverified';
  }
}

// The Auth API commits separately. Never describe a refusal after that call
// as a rollback, or release the archival claim on a partial/unreadable result.
export async function runArchivedJ7cProtected(config, port, env = process.env) {
  if (!hex.test(config?.pin ?? '') || !domainRe.test(config?.domain ?? '')) return 'hold_identity_unverified';
  if (config.mode !== 'detect' && config.mode !== 'cleanup') return 'hold_authority';
  if (env.GITHUB_REPOSITORY !== ARCHIVED_J7C.repository || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
      || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_RUN_ATTEMPT !== '1'
      || !sha.test(config.dispatchSha ?? '') || env.GITHUB_SHA !== config.dispatchSha
      || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? '') || env.GITHUB_RUN_ID === ARCHIVED_J7C.runId) {
    return 'hold_authority';
  }
  if (config.mode === 'cleanup' && config.ack !== archivedFixtureAck(config.dispatchSha)) return 'hold_authority';
  let account;
  try {
    const snapshot = await port.readFixture(ARCHIVED_J7C);
    const eligibility = checkFixture(snapshot, config);
    if (eligibility !== 'verified_fixture') return eligibility;
    if (config.mode === 'detect') return 'verified_fixture_no_write';
    // The concrete port must refuse missing, stale, or foreign proof of
    // writer exclusion. A read-only snapshot (including a ban) is not proof.
    if (typeof port.withFixtureWriterFence !== 'function') return 'hold_writer_unverified';
    account = Object.freeze({ id: snapshot.account.id, address: snapshot.account.address,
      binding: Object.freeze({ ...snapshot.account.binding }) });
  } catch {
    return 'hold_preflight_unverified';
  }
  let authAttempted = false;
  try {
    return await port.withFixtureWriterFence(account, async () => {
      const fresh = await port.readFixture(ARCHIVED_J7C);
      const eligibility = checkFixture(fresh, config);
      if (eligibility !== 'verified_fixture') return eligibility;
      if (fresh.account.id !== account.id || fresh.account.address !== account.address
          || fresh.account.binding.workflow !== account.binding.workflow) return 'hold_identity_unverified';
      const captured = await port.trial.captureOwned(account, config.pin);
      authAttempted = true;
      if (await port.deleteAuth(account.id) !== 'deleted') return 'hold_auth_outcome_unverified';
      if (await port.trial.removeAfterAuth(captured) !== 'verified_trial_removed') return 'hold_postcommit_unverified';
      const beforeRelease = await port.readCommittedResidue(account);
      if (beforeRelease?.complete !== true || beforeRelease.journalClaims !== 1
          || !residueIsZero({ ...beforeRelease, journalClaims: 0 })) return 'hold_postcommit_unverified';
      if (await port.clearBoundClaim(account) !== 'one_bound_claim_removed') return 'hold_claim_cleanup_unverified';
      return residueIsZero(await port.readCommittedResidue(account)) ? 'cleanup_verified' : 'hold_postcommit_unverified';
    });
  } catch {
    return authAttempted ? 'hold_postcommit_unverified' : 'hold_preflight_unverified';
  }
}
