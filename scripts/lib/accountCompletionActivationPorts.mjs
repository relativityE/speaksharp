// Real ports for the account-deletion operator step (scripts/lib/accountCompletionActivation.mjs). Every effect is injected
// (`sql`, `fetcher`, `authorize`, `random`), so the wiring is tested without a database, a network or a credential.
import { randomBytes } from 'node:crypto';
import { buildActivePostflightSql, buildPreEnablePostflightSql } from './accountCompletionActivePostflight.mjs';
import { prepareAccountCompletionBinding } from './accountCompletionBinding.mjs';
import { createWorkerEvidence } from './accountDeletionWorkerEvidence.mjs';

// Must equal ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 in the worker's accountClosureCompletionRuntimeBinding.ts (guarded by test).
export const ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 = '6187cdcd10bb9c711c60971d80fc4f6446cdc17d0b2e7bdd2b7e6ff4493f56ce';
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
 * receipt                         — the Edge release's version reconciliation for exactly candidateSha.
 * target { url, projectId }       — the one production target. serviceKey is sent only to its deletion worker, and accessToken
 *                                   only to the provider's management API; both exist for enable alone.
 */
export function createAccountCompletionActivationPorts({ sql, fetcher, authorize, receipt, random = () => randomBytes(32).toString('hex'),
  target, candidateSha, serviceKey, accessToken }) {
  if (!target || !PROJECT.test(String(target.projectId)) || target.url !== `https://${target.projectId}.supabase.co`) stop('TARGET_INVALID');
  if (typeof sql !== 'function') stop('SQL_UNAVAILABLE');
  const read = async text => { try { return (await sql(text, { readOnly: true })) !== undefined; } catch { return false; } };

  const released = createWorkerEvidence({ receipt, fetcher, target, candidateSha, accessToken, serviceKey });
  async function workerEvidence() {
    const seen = await released.read();
    const prepared = prepareAccountCompletionBinding({ candidateSha, configDigest: seen.configDigest,
      migrationDigest: ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256, projectId: target.projectId, targetUrl: `${target.url}/`,
      evidence: { pin: seen.pin, observed: { function: FUNCTION, projectId: target.projectId, deploymentId: seen.deploymentId } } });
    return { scope: prepared.scopeDigest, manifestJson: prepared.manifestJson, workers: seen.workers, configDigest: seen.configDigest };
  }

  return {
    authorize: async () => { await authorize(); },
    readState: async () => oneJson(await sql(STATE_SQL, { readOnly: true })),
    postflight: () => read(buildPreEnablePostflightSql()),
    postflightActive: ({ activationId, scopeDigest }) => read(buildActivePostflightSql({ activationId, scopeDigest })),
    workerEvidence,
    bindWorker: async seen => { await released.publish(seen.manifestJson, seen); },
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
