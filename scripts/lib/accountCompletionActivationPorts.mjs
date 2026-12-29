// Real ports for the account-deletion operator step (scripts/lib/accountCompletionActivation.mjs). Every effect is injected
// (`sql`, `fetcher`, `authorize`, `random`), so the wiring is tested without a database, a network or a credential.
import { randomBytes } from 'node:crypto';
import { buildActivePostflightSql, buildPreEnablePostflightSql } from './accountCompletionActivePostflight.mjs';
import { prepareAccountCompletionBinding } from './accountCompletionBinding.mjs';
import { createWorkerEvidence } from './accountDeletionWorkerEvidence.mjs';

// Must equal ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 in the worker's accountClosureCompletionRuntimeBinding.ts (guarded by test).
export const ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 = '1ae3067e061e12aa8965b0a1391df87e055558d973de7f8b6aab2129efb6cc2b';
const FUNCTION = 'account-closure';
const PROJECT = /^[a-z0-9-]{1,63}$/;
function stop(code) { throw new Error(`ACCOUNT_COMPLETION_PORT_${code}`); }

// An unconfirmed proposal past its window is not open: it can never be confirmed, and the next proposal ends it.
const STATE_SQL = `SELECT jsonb_build_object('enabled', c.enabled, 'scopeDigest', c.scope_digest, 'open',
  (SELECT jsonb_build_object('activationId', a.activation_id, 'confirmed', a.confirmed_at IS NOT NULL, 'scopeDigest', a.scope_digest)
     FROM public.account_completion_activations a
    WHERE a.deactivated_at IS NULL AND NOT (a.confirmed_at IS NULL AND a.confirm_by <= clock_timestamp())))
  FROM public.account_completion_configuration c WHERE c.singleton;`;
const PROPOSE_SQL = `SELECT public.propose_account_completion_activation_v2(:'release_ref', :'scope', :'challenge_hash', :'workers'::jsonb);`;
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
 * receipt                         — the Edge release's version reconciliation and publication record for exactly candidateSha.
 * releaseRun, approvedPrice       — the run and attempt that record must come from, and the approved LIVE price id's SHA-256.
 * target { url, projectId }       — the one production target. serviceKey is sent only to its deletion worker, and accessToken
 *                                   only to the provider's management API; both exist for enable alone.
 */
export function createAccountCompletionActivationPorts({ sql, fetcher, authorize, receipt, releaseRun, approvedPrice, random = () => randomBytes(32).toString('hex'),
  target, candidateSha, serviceKey, accessToken, now, pause }) {
  if (!target || !PROJECT.test(String(target.projectId)) || target.url !== `https://${target.projectId}.supabase.co`) stop('TARGET_INVALID');
  if (typeof sql !== 'function') stop('SQL_UNAVAILABLE');
  const read = async text => { try { return (await sql(text, { readOnly: true })) !== undefined; } catch { return false; } };

  const released = createWorkerEvidence({ receipt, releaseRun, approvedPrice, fetcher, target, candidateSha, accessToken, serviceKey, now, pause });
  const describe = seen => {
    const prepared = prepareAccountCompletionBinding({ candidateSha, configDigest: seen.configDigest,
      migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, projectId: target.projectId, targetUrl: `${target.url}/`,
      evidence: { pin: seen.pin, observed: { function: FUNCTION, projectId: target.projectId, deploymentId: seen.deploymentId } } });
    return { scope: prepared.scopeDigest, manifestJson: prepared.manifestJson, workers: seen.workers, configDigest: seen.configDigest, pin: seen.pin, functions: seen.functions };
  };

  return {
    authorize: async () => { await authorize(); },
    readState: async () => oneJson(await sql(STATE_SQL, { readOnly: true })),
    postflight: () => read(buildPreEnablePostflightSql()),
    postflightActive: ({ activationId, scopeDigest }) => read(buildActivePostflightSql({ activationId, scopeDigest })),
    workerEvidence: async () => describe(await released.read(0)),
    // The evidence that counts from here on is what was read AFTER the manifest was saved, and it must be what the manifest says.
    bindWorker: async seen => {
      let saved;
      const manifestFor = version => (saved = describe({ ...seen, pin: { ...seen.pin, version }, deploymentId: `${target.projectId}_${seen.pin.id}_${version}` }).manifestJson);
      const bound = describe(await released.publish(manifestFor, seen));
      if (bound.manifestJson !== saved) stop('BINDING_DIFFERS');
      return bound;
    },
    // Read last, right before the proposal: every function and all four workers must still be exactly what was bound.
    recheckWorkers: async bound => { if (JSON.stringify(describe(await released.read(1))) !== JSON.stringify(bound)) stop('WORKERS_CHANGED'); },
    challenge: random,
    propose: async ({ releaseRef, scope, challengeHash, workers }) => oneJson(await sql(PROPOSE_SQL, { readOnly: false, vars: {
      release_ref: releaseRef, scope, challenge_hash: challengeHash, workers: JSON.stringify(workers) } })),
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
