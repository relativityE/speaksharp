// Real ports for the account-deletion operator step (scripts/lib/accountCompletionActivation.mjs). Every effect is injected
// (`sql`, `fetcher`, `authorize`, `readFacts`, `random`), so the wiring is tested without a database, a network or a credential.
//
// NOT PRODUCTION-READY. Enable cannot succeed today, by design: the only reviewed evidence collector
// (accountClosureCurrentFacts.mjs) always HOLDS, because two evidence capabilities do not exist yet —
//   AUTHORITATIVE_LEGACY_WORKER_DRAIN_EVIDENCE and PROTECTED_EFFECTIVE_RUNTIME_CONFIG_READBACK.
// Until they do, the drain port below refuses BEFORE any registration, proposal or confirmation, and deletion stays disabled.
// No alternate authority is offered. See product_release/OPERATIONS_AND_SECURITY.md (account deletion activation blockers).
import { randomBytes } from 'node:crypto';
import { createDrainPort } from './accountCompletionActivation.mjs';
import { buildActivePostflightSql, buildPreEnablePostflightSql } from './accountCompletionActivePostflight.mjs';
import { prepareAccountCompletionBinding } from './accountCompletionBinding.mjs';

export const ACCOUNT_COMPLETION_ACTIVATION_BLOCKERS = Object.freeze(
  ['AUTHORITATIVE_LEGACY_WORKER_DRAIN_EVIDENCE', 'PROTECTED_EFFECTIVE_RUNTIME_CONFIG_READBACK']);
// Must equal ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 in the worker's accountClosureCompletionRuntimeBinding.ts (guarded by test).
export const ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 = 'dc21c7b3cdb1184ca945e75989bbc845b6e3aebc974292d14ac99bc767069781';
const FUNCTION = 'account-closure';
const PROJECT = /^[a-z0-9-]{1,63}$/;
function stop(code) { throw new Error(`ACCOUNT_COMPLETION_PORT_${code}`); }

// An unconfirmed proposal past its window is not open: it can never be confirmed, and the next proposal ends it.
const STATE_SQL = `SELECT jsonb_build_object('enabled', c.enabled, 'scopeDigest', c.scope_digest, 'open',
  (SELECT jsonb_build_object('activationId', a.activation_id, 'confirmed', a.confirmed_at IS NOT NULL, 'scopeDigest', a.scope_digest)
     FROM public.account_completion_activations a
    WHERE a.deactivated_at IS NULL AND NOT (a.confirmed_at IS NULL AND a.confirm_by <= clock_timestamp())))
  FROM public.account_completion_configuration c WHERE c.singleton;`;
const PROPOSE_SQL = `SELECT public.propose_account_completion_activation_v1(:'release_ref', :'scope', :'challenge_hash',
  :'attestation_id'::uuid, :'generation'::bigint, :'binding_digest', :'context'::jsonb);`;
const DEACTIVATE_EXACT_SQL = `SELECT public.deactivate_account_completion_activation_v1(:'release_ref', :'activation_id'::uuid);`;
const DEACTIVATE_SQL = `SELECT public.deactivate_account_completion_v1(:'release_ref');`;

/** One JSON object on one line, or the read is unusable. */
function oneJson(output) {
  const lines = String(output).split('\n').filter(line => line.length > 0);
  if (lines.length !== 1) stop('SQL_OUTPUT');
  const value = JSON.parse(lines[0]);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) stop('SQL_OUTPUT');
  return value;
}

/**
 * sql(text, { readOnly, vars }) -> stdout. Values reach SQL only as psql variables, never by string building.
 * fetcher                         — fetch.
 * authorize()                     — exact green main, throws otherwise.
 * readFacts()                     — the reviewed collector's readAvailableFacts(), or undefined when it cannot be configured.
 * target { url, projectId }       — the one production target; serviceKey is used for the confirm request only.
 */
export function createAccountCompletionActivationPorts({ sql, fetcher, authorize, readFacts, random = () => randomBytes(32).toString('hex'),
  target, candidateSha, serviceKey, expectedScopeDigest }) {
  if (!target || !PROJECT.test(String(target.projectId)) || target.url !== `https://${target.projectId}.supabase.co`) stop('TARGET_INVALID');
  if (typeof sql !== 'function') stop('SQL_UNAVAILABLE');
  const read = async text => { try { return (await sql(text, { readOnly: true })) !== undefined; } catch { return false; } };

  async function facts() {
    const result = typeof readFacts === 'function' ? await readFacts() : undefined;
    // Identity needs the collector's verified observations; without them there is nothing to derive a scope from.
    if (!result || !result.facts) stop('FACTS_UNAVAILABLE');
    return result;
  }
  // The scope is derived only from the collector's verified identity of the executing worker, taken fresh now. A redeploy
  // since the manifest was prepared changes the identity, so a stale expected scope refuses before any proposal.
  async function workerScope() {
    const f = (await facts()).facts;
    const pin = Array.isArray(f.functions) ? f.functions.filter(p => p?.function === FUNCTION) : [];
    const observed = Array.isArray(f.effectiveRuntimeObservations) ? f.effectiveRuntimeObservations.filter(o => o?.function === FUNCTION) : [];
    if (pin.length !== 1 || observed.length !== 1) stop('FACTS_UNAVAILABLE');
    const prepared = prepareAccountCompletionBinding({ candidateSha, configDigest: f.configDigest,
      migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, projectId: target.projectId, targetUrl: `${target.url}/`,
      evidence: { pin: { function: FUNCTION, id: pin[0].id, version: pin[0].version, candidateSha: pin[0].candidateSha },
        observed: { function: FUNCTION, projectId: observed[0].projectId, deploymentId: observed[0].deploymentId } } });
    if (expectedScopeDigest !== undefined && prepared.scopeDigest !== expectedScopeDigest) stop('SCOPE_STALE');
    return prepared.scopeDigest;
  }
  // Fresh evidence now. The collector has no state that authorizes a drain attestation, so this always refuses today and the
  // registration service is never reached. It is deliberately not wired to a transport until both blockers are resolved.
  const drain = createDrainPort({
    acquireRequest: async () => { await facts(); stop('DRAIN_EVIDENCE_MISSING'); },
    service: { register: async () => stop('REGISTRATION_NOT_WIRED') },
  });

  return {
    authorize: async () => { await authorize(); },
    readState: async () => oneJson(await sql(STATE_SQL, { readOnly: true })),
    postflight: () => read(buildPreEnablePostflightSql()),
    postflightActive: ({ activationId, scopeDigest }) => read(buildActivePostflightSql({ activationId, scopeDigest })),
    workerScope,
    drain,
    challenge: random,
    propose: async ({ releaseRef, scope, challengeHash, drain: d }) => oneJson(await sql(PROPOSE_SQL, { readOnly: false, vars: {
      release_ref: releaseRef, scope, challenge_hash: challengeHash, attestation_id: d.attestationId, generation: String(d.generation),
      binding_digest: d.bindingDigest, context: JSON.stringify(d.context) } })),
    confirm: async ({ activationId, challenge }) => {
      const response = await fetcher(`${target.url}/functions/v1/${FUNCTION}/completion-activation`, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ activationId, challenge }) });
      let body = null;
      try { body = await response.json(); } catch { body = null; }
      return { status: response.status, body };
    },
    deactivateExact: async (releaseRef, activationId) => oneJson(await sql(DEACTIVATE_EXACT_SQL,
      { readOnly: false, vars: { release_ref: releaseRef, activation_id: activationId } })),
    deactivate: async releaseRef => oneJson(await sql(DEACTIVATE_SQL, { readOnly: false, vars: { release_ref: releaseRef } })),
  };
}
