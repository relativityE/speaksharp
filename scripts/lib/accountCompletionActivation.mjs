// Operator step for general (never-billed) account deletion: propose under fresh drain authority, let the DEPLOYED worker
// confirm with the scope of its own runtime identity, then read the result back. Pure orchestration over injected ports, so
// every gate and every failure path is exercised without a network, a database or a credential.
//
// Failure rules (review, 12-22):
//   - a refusal that is positively verified as unconfirmed leaves the proposal to expire untouched;
//   - if confirmation might have succeeded, state is verified and ONLY this operation's exact activation is deactivated;
//   - an unreadable or ambiguous outcome is HELD: never success, never a cleanup claim, never an unrelated deactivation.
// Nothing sensitive is returned or logged: the challenge and any credential stay inside the ports.
import { createHash } from 'node:crypto';

const HEX64 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RELEASE_REF = /^[0-9]{1,20}-[0-9]{1,3}$/;
const REASON = /^[a-z_]{1,40}$/;

const done = (outcome, reason, extra = {}) => Object.freeze({ outcome, reason, ...extra });
const reason = value => (typeof value === 'string' && REASON.test(value) ? value : 'unclassified');

/** A read that either returns a well-formed state or null. A throw, or any malformed field, is "unreadable". */
async function readState(ports) {
  let state;
  try { state = await ports.readState(); } catch { return null; }
  if (state === null || typeof state !== 'object' || typeof state.enabled !== 'boolean') return null;
  if (state.scopeDigest !== null && !HEX64.test(String(state.scopeDigest))) return null;
  const open = state.open;
  if (open !== null && (typeof open !== 'object' || !UUID.test(String(open.activationId)) || typeof open.confirmed !== 'boolean'
    || !HEX64.test(String(open.scopeDigest)))) return null;
  // Enabled and bound always go together, and an enabled configuration always has its confirmed open activation.
  if (state.enabled !== (state.scopeDigest !== null)) return null;
  return { enabled: state.enabled, scopeDigest: state.scopeDigest, open };
}
const dormant = state => !state.enabled && state.open === null;

/**
 * Close exactly this operation's activation. The identity is enforced by the mutation itself (one statement, under the same
 * locks as proposal and confirmation): it closes that activation or changes nothing. No prior observation decides anything.
 */
async function deactivateExact(ports, releaseRef, activationId) {
  let result;
  try { result = await ports.deactivateExact(releaseRef, activationId); } catch { return done('held', 'deactivation_unreadable'); }
  if (!result || result.activationId !== activationId && result.outcome !== 'not_found') return done('held', 'deactivation_unverified');
  // Already closed by expiry or by someone else: nothing of ours is live, and nothing else was touched.
  if (result.outcome === 'already_closed') return done('failed', 'activation_already_closed');
  if (result.outcome !== 'deactivated') return done('held', 'deactivation_unverified');
  const after = await readState(ports);
  if (after === null) return done('held', 'rollback_readback_failed');
  // Ours must be gone. Whatever else is open now belongs to another operation and is not this one's to judge.
  if (after.open !== null && after.open.activationId === activationId) return done('held', 'rollback_readback_failed');
  return done('failed', 'deactivated_exact_activation');
}

export async function enableAccountDeletion(ports, { releaseRef }) {
  if (!RELEASE_REF.test(String(releaseRef))) return done('refused', 'release_ref_invalid');
  // 1. Exact green main. A throw is a refusal: nothing has been read or written yet.
  try { await ports.authorize(); } catch { return done('refused', 'not_authorized'); }
  // 2. Dormant, pinned install. Any open activation (another operation, a prior attempt) refuses before a proposal exists.
  const before = await readState(ports);
  if (before === null) return done('refused', 'state_unreadable');
  if (!dormant(before)) return done('refused', 'not_dormant');
  let pinned;
  try { pinned = await ports.postflight(); } catch { pinned = false; }
  if (pinned !== true) return done('refused', 'postflight_failed');
  // 3. The scope is the deployed worker's own verified scope, never this runner's computation.
  let scope;
  try { scope = await ports.workerScope(); } catch { return done('refused', 'worker_scope_unavailable'); }
  if (!HEX64.test(String(scope))) return done('refused', 'worker_scope_unavailable');
  // 4. Fresh drain authority: the only proposal authority.
  let drain;
  // A registration whose outcome is unknown may have been recorded: that is held, never retried and never called a refusal.
  try { drain = await ports.drain(); }
  catch (error) { return error?.registrationOutcome === 'unknown' ? done('held', 'registration_unreadable') : done('refused', 'drain_authority_unavailable'); }
  if (!drain || !UUID.test(String(drain.attestationId)) || !/^[0-9]{1,19}$/.test(String(drain.generation))
    || !HEX64.test(String(drain.bindingDigest)) || drain.context === null || typeof drain.context !== 'object') {
    return done('refused', 'drain_authority_unavailable');
  }
  // 5. One in-memory challenge; only its hash reaches the database.
  const challenge = ports.challenge();
  if (!HEX64.test(String(challenge))) return done('refused', 'challenge_unavailable');
  const challengeHash = createHash('sha256').update(challenge, 'utf8').digest('hex');
  let proposal;
  try { proposal = await ports.propose({ releaseRef, scope, challengeHash, drain }); }
  catch { proposal = undefined; }
  if (proposal === undefined) {
    // The proposal call itself is unreadable: one may exist. Identify it only by this operation's own scope and release.
    const state = await readState(ports);
    if (state === null) return done('held', 'proposal_unreadable');
    return dormant(state) ? done('failed', 'proposal_not_recorded') : done('held', 'proposal_unreadable');
  }
  if (!proposal || proposal.outcome !== 'proposed' || !UUID.test(String(proposal.activationId))) {
    return done('refused', reason(proposal?.reason));
  }
  const activationId = proposal.activationId;
  // 6. The deployed worker confirms. Only an exact success for this activation and this scope counts.
  let reply;
  try { reply = await ports.confirm({ activationId, challenge }); } catch { reply = undefined; }
  const definiteRefusal = reply && (reply.status === 401 || reply.status === 409);
  const activated = reply && reply.status === 200 && reply.body && reply.body.outcome === 'activated' && reply.body.scopeDigest === scope;
  const state = await readState(ports);
  if (state === null) return done('held', activated ? 'readback_failed' : 'confirmation_unreadable', { activationId });
  const ours = state.open !== null && state.open.activationId === activationId;
  if (activated && ours && state.open.confirmed && state.enabled && state.scopeDigest === scope && state.open.scopeDigest === scope) {
    // Enabled-row readback is not enough: the whole active install (pins, grants, the live activation) must verify.
    let active;
    try { active = await ports.postflightActive({ activationId, scopeDigest: scope }); }
    catch { return done('held', 'active_postflight_unreadable', { activationId }); }
    if (active === true) return done('activated', 'confirmed', { activationId, scopeDigest: scope });
    const closed = await deactivateExact(ports, releaseRef, activationId);
    return done(closed.outcome, closed.outcome === 'failed' && closed.reason === 'deactivated_exact_activation' ? 'active_postflight_failed' : closed.reason, { activationId });
  }
  if (definiteRefusal && ours && !state.open.confirmed && !state.enabled) {
    // Positively verified unconfirmed: it expires on its own. Nothing is written.
    return done('failed', 'proposal_left_to_expire', { activationId, refusal: reply.status === 401 ? 'unauthorized' : reason(reply.body?.reason) });
  }
  // Everything else might have confirmed, or reads back wrong: close exactly this activation, or hold.
  const recovery = await deactivateExact(ports, releaseRef, activationId);
  return done(recovery.outcome, recovery.reason, { activationId });
}

/** Independent of the candidate's CI state by design: the emergency path must run when main is not green. */
export async function disableAccountDeletion(ports, { releaseRef }) {
  if (!RELEASE_REF.test(String(releaseRef))) return done('refused', 'release_ref_invalid');
  const before = await readState(ports);
  if (before === null) return done('held', 'state_unreadable');
  if (dormant(before)) return done('disabled', 'not_active');
  if (before.open === null) return done('held', 'enabled_without_activation');
  const activationId = before.open.activationId;
  let result;
  try { result = await ports.deactivate(releaseRef); } catch { return done('held', 'deactivation_unreadable', { activationId }); }
  if (!result || result.outcome !== 'deactivated' || result.activationId !== activationId) return done('held', 'deactivation_unverified', { activationId });
  const after = await readState(ports);
  if (after === null || !dormant(after)) return done('held', 'readback_failed', { activationId });
  return done('disabled', 'deactivated', { activationId });
}

/** Only `activated` (enable) and `disabled` (disable) succeed. Held and failed both fail the job, with distinct codes. */
export const exitCodeFor = result => (result.outcome === 'activated' || result.outcome === 'disabled' ? 0 : result.outcome === 'held' ? 3 : 1);

/**
 * Drain authority for the proposal, through the reviewed attestation service only (no parallel authority source). Fresh
 * evidence is acquired now; without it nothing is recorded. REGISTERED is a mutation receipt: the SQL proposal re-requires
 * the live authority itself. Registration is its own protected production write and is disclosed as such.
 */
export function createDrainPort({ service, acquireRequest }) {
  return async () => {
    const request = await acquireRequest();
    const result = await service.register(request);
    if (!result || result.status !== 'REGISTERED') {
      const error = new Error('ACCOUNT_COMPLETION_DRAIN_UNAVAILABLE');
      error.registrationOutcome = result?.mutationOutcome === 'unknown' ? 'unknown' : 'none';
      throw error;
    }
    const a = request.attestation;
    if (result.attestationId !== request.attestationId || result.generation !== String(request.expectedGeneration)
      || result.activationAuthorized !== false) throw new Error('ACCOUNT_COMPLETION_DRAIN_UNAVAILABLE');
    return { attestationId: result.attestationId, generation: result.generation, bindingDigest: a.bindingDigest,
      context: { candidateSha: a.candidateSha, configDigest: a.configDigest, migrationDigest: a.migrationDigest,
        projectId: a.target.projectId, environment: a.target.environment } };
  };
}
