// Operator step for general account deletion: every gate fails closed, an ambiguous outcome is held, and only this
// operation's exact activation is ever deactivated. Synthetic ports only: no network, database or credential.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createDrainPort, disableAccountDeletion, enableAccountDeletion, exitCodeFor } from '../../scripts/lib/accountCompletionActivation.mjs';

const SCOPE = 'a'.repeat(64);
const CHALLENGE = 'c'.repeat(64);
const REF = '46000000000-1';
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const DRAIN = { attestationId: '33333333-3333-4333-8333-333333333333', generation: '7', bindingDigest: 'b'.repeat(64), context: { environment: 'production' } };

/** A small faithful model of the database functions, with one injectable fault per port. */
function world(overrides = {}) {
  const db = { enabled: false, scopeDigest: null, open: null, proposedHash: null, known: new Set() };
  const calls = [];
  const fault = {};
  const ports = {
    authorize: async () => { calls.push('authorize'); if (fault.authorize) throw new Error('red'); },
    postflight: async () => { calls.push('postflight'); return fault.postflight ? false : true; },
    workerScope: async () => { calls.push('workerScope'); if (fault.workerScope) throw new Error('unavailable'); return SCOPE; },
    drain: async () => { calls.push('drain'); if (fault.drain) throw new Error('invalidated'); return DRAIN; },
    challenge: () => CHALLENGE,
    readState: async () => {
      calls.push('readState');
      if (fault.readState && fault.readState()) throw new Error('unreadable');
      return { enabled: db.enabled, scopeDigest: db.scopeDigest, open: db.open && { ...db.open } };
    },
    propose: async ({ scope, challengeHash }) => {
      calls.push('propose');
      if (fault.propose === 'refuse') return { outcome: 'refused', reason: 'coverage_active' };
      if (db.enabled || db.open) return { outcome: 'refused', reason: 'activation_open' };
      db.open = { activationId: ID, confirmed: false, scopeDigest: scope }; db.proposedHash = challengeHash; db.known.add(ID);
      if (fault.propose === 'throw-after') throw new Error('connection lost');
      return { outcome: 'proposed', activationId: ID };
    },
    confirm: async ({ activationId, challenge }) => {
      calls.push('confirm');
      if (fault.confirm === 'unauthorized') return { status: 401, body: { outcome: 'unauthorized' } };
      if (fault.confirm === 'refused') return { status: 409, body: { outcome: 'refused', reason: 'not_confirmable' } };
      if (fault.confirm === 'unavailable') return { status: 503, body: { outcome: 'unavailable' } };
      if (fault.confirm === 'throw-before') throw new Error('timeout');
      const ok = db.open && db.open.activationId === activationId && createHash('sha256').update(challenge).digest('hex') === db.proposedHash;
      if (ok) { db.open.confirmed = true; db.enabled = true; db.scopeDigest = db.open.scopeDigest; }
      if (fault.confirm === 'throw-after') throw new Error('timeout');
      if (fault.confirm === 'wrong-scope') return { status: 200, body: { outcome: 'activated', scopeDigest: 'd'.repeat(64) } };
      return ok ? { status: 200, body: { outcome: 'activated', scopeDigest: db.scopeDigest } } : { status: 409, body: { outcome: 'refused', reason: 'not_confirmable' } };
    },
    postflightActive: async () => { calls.push('postflightActive'); if (fault.postflightActive === 'throw') throw new Error('unreadable'); return fault.postflightActive !== 'fail'; },
    deactivateExact: async (_ref, activationId) => {
      calls.push('deactivate');
      if (fault.deactivate === 'throw') throw new Error('connection lost');
      if (!db.known.has(activationId)) return { outcome: 'not_found' };
      if (!db.open || db.open.activationId !== activationId) return { outcome: 'already_closed', activationId };
      if (db.open.confirmed) { db.enabled = false; db.scopeDigest = null; }
      db.open = null;
      return { outcome: 'deactivated', activationId, wasConfirmed: true };
    },
    deactivate: async () => {
      calls.push('broadDeactivate');
      if (fault.deactivate === 'throw') throw new Error('connection lost');
      if (!db.open) return { outcome: 'not_active' };
      const activationId = db.open.activationId;
      if (db.open.confirmed) { db.enabled = false; db.scopeDigest = null; }
      db.open = null;
      return { outcome: 'deactivated', activationId };
    },
    ...overrides,
  };
  return { db, calls, fault, ports };
}
const DORMANT = { enabled: false, scopeDigest: null, open: null };
const view = w => ({ enabled: w.db.enabled, scopeDigest: w.db.scopeDigest, open: w.db.open });
/** readState fails from its nth call on (1-based). */
const unreadableFrom = n => { let seen = 0; return () => ++seen >= n; };

describe('enable', () => {
  it('activates only through proposal, worker confirmation and an exact readback', async () => {
    const w = world();
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'activated', reason: 'confirmed', activationId: ID, scopeDigest: SCOPE });
    expect(w.calls).toEqual(['authorize', 'readState', 'postflight', 'workerScope', 'drain', 'propose', 'confirm', 'readState', 'postflightActive']);
    expect(view(w)).toEqual({ enabled: true, scopeDigest: SCOPE, open: { activationId: ID, confirmed: true, scopeDigest: SCOPE } });
    expect(exitCodeFor(result)).toBe(0);
  });

  it.each([
    ['authorize', 'not_authorized', ['authorize']],
    ['postflight', 'postflight_failed', ['authorize', 'readState', 'postflight']],
    ['workerScope', 'worker_scope_unavailable', ['authorize', 'readState', 'postflight', 'workerScope']],
    ['drain', 'drain_authority_unavailable', ['authorize', 'readState', 'postflight', 'workerScope', 'drain']],
  ])('refuses at the %s gate before any proposal exists', async (gate, reason, calls) => {
    const w = world(); w.fault[gate] = true;
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'refused', reason });
    expect(w.calls).toEqual(calls);
    expect(view(w)).toEqual(DORMANT);
    expect(exitCodeFor(result)).toBe(1);
  });

  it('refuses a malformed release reference, worker scope, drain authority or challenge without proposing', async () => {
    expect(await enableAccountDeletion(world().ports, { releaseRef: 'main' })).toEqual({ outcome: 'refused', reason: 'release_ref_invalid' });
    for (const [overrides, reason] of [
      [{ workerScope: async () => 'not-a-digest' }, 'worker_scope_unavailable'],
      [{ drain: async () => ({ ...DRAIN, generation: '-1' }) }, 'drain_authority_unavailable'],
      [{ drain: async () => ({ ...DRAIN, context: null }) }, 'drain_authority_unavailable'],
      [{ challenge: () => 'short' }, 'challenge_unavailable'],
    ]) {
      const w = world(overrides);
      expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason });
      expect(w.calls).not.toContain('propose');
      expect(view(w)).toEqual(DORMANT);
    }
  });

  it('concurrent operations: an open activation or a live configuration refuses before a proposal, and is never touched', async () => {
    for (const seed of [
      { open: { activationId: OTHER, confirmed: false, scopeDigest: SCOPE } },
      { enabled: true, scopeDigest: SCOPE, open: { activationId: OTHER, confirmed: true, scopeDigest: SCOPE } },
    ]) {
      const w = world(); Object.assign(w.db, seed);
      const before = JSON.stringify(view(w));
      expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'not_dormant' });
      expect(w.calls).toEqual(['authorize', 'readState']);
      expect(JSON.stringify(view(w))).toBe(before);
    }
  });

  it('an unreadable or malformed initial state refuses (nothing was written)', async () => {
    const w = world(); w.fault.readState = unreadableFrom(1);
    expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'state_unreadable' });
    for (const malformed of [{ enabled: 'false', scopeDigest: null, open: null }, { enabled: true, scopeDigest: null, open: null },
      { enabled: false, scopeDigest: null, open: { activationId: 'x', confirmed: false, scopeDigest: SCOPE } }]) {
      const m = world({ readState: async () => malformed });
      expect(await enableAccountDeletion(m.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'state_unreadable' });
      expect(m.calls).not.toContain('propose');
    }
  });

  it('a database refusal of the proposal reports its closed reason and writes nothing', async () => {
    const w = world(); w.fault.propose = 'refuse';
    expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'coverage_active' });
    expect(w.calls).not.toContain('confirm'); expect(w.calls).not.toContain('deactivate');
    const odd = world({ propose: async () => ({ outcome: 'refused', reason: 'Free text; DROP' }) });
    expect(await enableAccountDeletion(odd.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'unclassified' });
  });

  it('an unreadable proposal call is held while a proposal may exist; never confirmed, never deactivated blind', async () => {
    const w = world(); w.fault.propose = 'throw-after';
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'held', reason: 'proposal_unreadable' });
    expect(w.calls).not.toContain('confirm'); expect(w.calls).not.toContain('deactivate');
    expect(exitCodeFor(result)).toBe(3);
    // Negative control: when the readback shows nothing was recorded, it is a plain failure, not a hold.
    const none = world({ propose: async () => { throw new Error('never sent'); } });
    expect(await enableAccountDeletion(none.ports, { releaseRef: REF })).toEqual({ outcome: 'failed', reason: 'proposal_not_recorded' });
  });

  it.each([['unauthorized', 'unauthorized'], ['refused', 'not_confirmable']])(
    'a definite worker refusal (%s), verified unconfirmed, leaves the proposal to expire untouched', async (kind, refusal) => {
      const w = world(); w.fault.confirm = kind;
      const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
      expect(result).toEqual({ outcome: 'failed', reason: 'proposal_left_to_expire', activationId: ID, refusal });
      expect(w.calls).not.toContain('deactivate');
      expect(view(w)).toEqual({ enabled: false, scopeDigest: null, open: { activationId: ID, confirmed: false, scopeDigest: SCOPE } });
    });

  it.each([['unavailable'], ['throw-before'], ['throw-after'], ['wrong-scope']])(
    'ambiguous confirmation (%s): state is verified and exactly this activation is deactivated', async kind => {
      const w = world(); w.fault.confirm = kind;
      const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
      expect(result).toEqual({ outcome: 'failed', reason: 'deactivated_exact_activation', activationId: ID });
      expect(w.calls.filter(c => c === 'deactivate')).toHaveLength(1);
      expect(view(w)).toEqual(DORMANT);
      expect(exitCodeFor(result)).toBe(1);
    });

  it('failed readback after a reported success is held: no success, no deactivation, no cleanup claim', async () => {
    const w = world(); w.fault.readState = unreadableFrom(2);
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'held', reason: 'readback_failed', activationId: ID });
    expect(w.calls).not.toContain('deactivate');
    expect(exitCodeFor(result)).toBe(3);
    // And an unreadable state after an ambiguous confirmation is held the same way.
    const a = world(); a.fault.confirm = 'throw-after'; a.fault.readState = unreadableFrom(2);
    expect(await enableAccountDeletion(a.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'confirmation_unreadable', activationId: ID });
    expect(a.calls).not.toContain('deactivate');
  });

  it('a success reply whose readback disagrees is not success: the exact activation is closed', async () => {
    // The worker says activated, but the configuration reads back bound to another scope.
    const w = world();
    const read = w.ports.readState; let n = 0;
    w.ports.readState = async () => { const s = await read(); return ++n === 2 ? { ...s, scopeDigest: 'e'.repeat(64) } : s; };
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'failed', reason: 'deactivated_exact_activation', activationId: ID });
    expect(view(w)).toEqual(DORMANT);
  });

  it('rollback readback failure is held, as is an unreadable or unverified deactivation', async () => {
    const r = world(); r.fault.confirm = 'throw-after'; r.fault.readState = unreadableFrom(3);
    expect(await enableAccountDeletion(r.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'rollback_readback_failed', activationId: ID });
    const t = world(); t.fault.confirm = 'throw-after'; t.fault.deactivate = 'throw';
    expect(await enableAccountDeletion(t.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'deactivation_unreadable', activationId: ID });
    // A mutation that answers for another activation, or with an unknown outcome, proves nothing.
    for (const reply of [{ outcome: 'deactivated', activationId: OTHER }, { outcome: 'already_closed', activationId: OTHER },
      { outcome: 'not_found' }, { outcome: 'refused', reason: 'activation_invalid' }, null]) {
      const u = world({ deactivateExact: async () => reply }); u.fault.confirm = 'throw-after';
      expect(await enableAccountDeletion(u.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'deactivation_unverified', activationId: ID });
    }
    // The mutation reported done but this activation still reads open.
    const s = world({ deactivateExact: async () => ({ outcome: 'deactivated', activationId: ID }) }); s.fault.confirm = 'throw-after';
    expect(await enableAccountDeletion(s.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'rollback_readback_failed', activationId: ID });
  });

  it('rollback is one mutation scoped to this activation: it is asked for exactly this id and never uses the broad disable', async () => {
    const asked = [];
    const w = world(); w.fault.confirm = 'throw-after';
    const exact = w.ports.deactivateExact;
    w.ports.deactivateExact = async (ref, id) => { asked.push([ref, id]); return exact(ref, id); };
    await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(asked).toEqual([[REF, ID]]);
    expect(w.calls).not.toContain('broadDeactivate');
    // No state observation sits between the decision and the mutation: confirm, one read, then the mutation.
    expect(w.calls.slice(w.calls.indexOf('confirm'))).toEqual(['confirm', 'readState', 'deactivate', 'readState']);
  });

  it('never deactivates an unrelated activation: when this one is already closed and another is live, the other is untouched', async () => {
    const w = world(); w.fault.confirm = 'throw-before';
    const confirm = w.ports.confirm;
    // After the proposal, this activation ends and a different operation's activation goes live.
    w.ports.confirm = async args => { try { return await confirm(args); } finally {
      w.db.open = { activationId: OTHER, confirmed: true, scopeDigest: SCOPE }; w.db.enabled = true; w.db.scopeDigest = SCOPE; w.db.known.add(OTHER); } };
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'failed', reason: 'activation_already_closed', activationId: ID });
    expect(view(w)).toEqual({ enabled: true, scopeDigest: SCOPE, open: { activationId: OTHER, confirmed: true, scopeDigest: SCOPE } });
    expect(w.calls).not.toContain('broadDeactivate');
  });

  it('a successful activation needs the full active-state postflight, not only the enabled-row readback', async () => {
    const f = world(); f.fault.postflightActive = 'fail';
    expect(await enableAccountDeletion(f.ports, { releaseRef: REF })).toEqual({ outcome: 'failed', reason: 'active_postflight_failed', activationId: ID });
    expect(view(f)).toEqual(DORMANT);
    const t = world(); t.fault.postflightActive = 'throw';
    const held = await enableAccountDeletion(t.ports, { releaseRef: REF });
    expect(held).toEqual({ outcome: 'held', reason: 'active_postflight_unreadable', activationId: ID });
    expect(t.calls).not.toContain('deactivate');
    expect(exitCodeFor(held)).toBe(3);
    // A failed postflight whose rollback cannot be verified is held, not reported as cleaned up.
    const r = world(); r.fault.postflightActive = 'fail'; r.fault.deactivate = 'throw';
    expect(await enableAccountDeletion(r.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'deactivation_unreadable', activationId: ID });
  });

  it('no sensitive output: the challenge never appears in any result, on any path', async () => {
    const results = [];
    for (const kind of [undefined, 'unauthorized', 'refused', 'unavailable', 'throw-before', 'throw-after', 'wrong-scope']) {
      const w = world(); if (kind) w.fault.confirm = kind;
      results.push(await enableAccountDeletion(w.ports, { releaseRef: REF }));
    }
    const text = JSON.stringify(results);
    expect(text).not.toContain(CHALLENGE);
    expect(text).not.toContain(createHash('sha256').update(CHALLENGE).digest('hex'));
    // Only closed codes and identifiers leave the function.
    for (const result of results) expect(Object.keys(result).every(key => ['outcome', 'reason', 'activationId', 'scopeDigest', 'refusal'].includes(key))).toBe(true);
  });

  it('only the hash of the challenge is proposed; the challenge itself goes only to the worker', async () => {
    const seen = {};
    const w = world();
    const propose = w.ports.propose, confirm = w.ports.confirm;
    w.ports.propose = async args => { seen.propose = JSON.stringify(args); return propose(args); };
    w.ports.confirm = async args => { seen.confirm = args; return confirm(args); };
    await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(seen.propose).not.toContain(CHALLENGE);
    expect(JSON.parse(seen.propose).challengeHash).toBe(createHash('sha256').update(CHALLENGE).digest('hex'));
    expect(seen.confirm).toEqual({ activationId: ID, challenge: CHALLENGE });
  });
});

describe('disable (emergency path)', () => {
  const live = () => { const w = world(); Object.assign(w.db, { enabled: true, scopeDigest: SCOPE, open: { activationId: ID, confirmed: true, scopeDigest: SCOPE } }); return w; };

  it('deactivates the live activation and reads back dormant, without consulting the candidate\'s CI state', async () => {
    const w = live(); w.fault.authorize = true;
    const result = await disableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'disabled', reason: 'deactivated', activationId: ID });
    expect(w.calls).toEqual(['readState', 'broadDeactivate', 'readState']);
    expect(view(w)).toEqual(DORMANT);
    expect(exitCodeFor(result)).toBe(0);
  });

  it('is idempotent on a dormant install and also closes an unconfirmed proposal', async () => {
    const d = world();
    expect(await disableAccountDeletion(d.ports, { releaseRef: REF })).toEqual({ outcome: 'disabled', reason: 'not_active' });
    expect(d.calls).toEqual(['readState']);
    const p = world(); p.db.open = { activationId: ID, confirmed: false, scopeDigest: SCOPE };
    expect(await disableAccountDeletion(p.ports, { releaseRef: REF })).toEqual({ outcome: 'disabled', reason: 'deactivated', activationId: ID });
    expect(view(p)).toEqual(DORMANT);
  });

  it('holds on unreadable state, an unverified deactivation, a failed readback, or an inconsistent install', async () => {
    const a = live(); a.fault.readState = unreadableFrom(1);
    expect(await disableAccountDeletion(a.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'state_unreadable' });
    expect(a.calls).not.toContain('broadDeactivate');
    const b = live(); b.fault.deactivate = 'throw';
    expect(await disableAccountDeletion(b.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'deactivation_unreadable', activationId: ID });
    const c = live(); c.ports.deactivate = async () => ({ outcome: 'deactivated', activationId: OTHER });
    expect(await disableAccountDeletion(c.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'deactivation_unverified', activationId: ID });
    const d = live(); d.fault.readState = unreadableFrom(2);
    expect(await disableAccountDeletion(d.ports, { releaseRef: REF })).toEqual({ outcome: 'held', reason: 'readback_failed', activationId: ID });
    expect(await disableAccountDeletion(world().ports, { releaseRef: 'x' })).toEqual({ outcome: 'refused', reason: 'release_ref_invalid' });
  });
});

describe('drain authority through the reviewed attestation service', () => {
  const attestation = { candidateSha: 'f'.repeat(40), configDigest: '1'.repeat(64), migrationDigest: '2'.repeat(64),
    bindingDigest: 'b'.repeat(64), target: { projectId: 'abcdefghijklmnopqrst', environment: 'production' } };
  const request = { attestationId: DRAIN.attestationId, expectedGeneration: '7', schemaEvidence: {}, attestation };
  const registered = { status: 'REGISTERED', attestationId: DRAIN.attestationId, generation: '7', validation: {}, activationAuthorized: false };

  it('registers through the service and hands the proposal exactly the registered authority', async () => {
    const seen = [];
    const port = createDrainPort({ acquireRequest: async () => request, service: { register: async r => { seen.push(r); return registered; } } });
    expect(await port()).toEqual({ attestationId: DRAIN.attestationId, generation: '7', bindingDigest: 'b'.repeat(64),
      context: { candidateSha: 'f'.repeat(40), configDigest: '1'.repeat(64), migrationDigest: '2'.repeat(64),
        projectId: 'abcdefghijklmnopqrst', environment: 'production' } });
    expect(seen).toEqual([request]);
    const w = world({ drain: port });
    expect((await enableAccountDeletion(w.ports, { releaseRef: REF })).outcome).toBe('activated');
  });

  it('no live fresh evidence: nothing is registered, proposed or activated', async () => {
    let registrations = 0;
    const port = createDrainPort({ acquireRequest: async () => { throw new Error('MISSING_AUTHORITATIVE_DRAIN_EVIDENCE'); },
      service: { register: async () => { registrations += 1; return registered; } } });
    const w = world({ drain: port });
    expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
    expect(registrations).toBe(0);
    expect(w.calls).not.toContain('propose');
    expect(view(w)).toEqual(DORMANT);
  });

  it.each([['EVIDENCE_INVALID', 'not_attempted'], ['CONTEXT_DRIFT', 'not_attempted'], ['RPC_REJECTED', 'rejected']])(
    'a definite service hold (%s) refuses before any proposal', async (reason, mutationOutcome) => {
      const port = createDrainPort({ acquireRequest: async () => request,
        service: { register: async () => ({ status: 'HOLD', reason, mutationOutcome, activationAuthorized: false }) } });
      const w = world({ drain: port });
      expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
      expect(w.calls).not.toContain('propose');
    });

  it('a registration with an unknown outcome is held: not retried, not proposed, not called a refusal', async () => {
    let registrations = 0;
    const port = createDrainPort({ acquireRequest: async () => request, service: { register: async () => {
      registrations += 1; return { status: 'HOLD', reason: 'RPC_OUTCOME_UNKNOWN', mutationOutcome: 'unknown', activationAuthorized: false };
    } } });
    const w = world({ drain: port });
    const result = await enableAccountDeletion(w.ports, { releaseRef: REF });
    expect(result).toEqual({ outcome: 'held', reason: 'registration_unreadable' });
    expect(registrations).toBe(1);
    expect(w.calls).not.toContain('propose');
    expect(exitCodeFor(result)).toBe(3);
  });

  it('a receipt for another attestation, another generation, or one claiming activation is not authority', async () => {
    for (const receipt of [{ ...registered, attestationId: OTHER }, { ...registered, generation: '8' }, { ...registered, activationAuthorized: true }, null]) {
      const port = createDrainPort({ acquireRequest: async () => request, service: { register: async () => receipt } });
      const w = world({ drain: port });
      expect(await enableAccountDeletion(w.ports, { releaseRef: REF })).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
      expect(w.calls).not.toContain('propose');
    }
  });
});
