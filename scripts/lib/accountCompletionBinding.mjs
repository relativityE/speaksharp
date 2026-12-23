// Binding prerequisite for general account deletion. The deployed worker refuses every completion route unless its runtime
// holds a manifest naming the ACTUAL executing worker, and its scope is the digest of that identity. This module only
// PREPARES that manifest from the release controller's existing, independently verified identity evidence (the same
// current-facts observation the drain gate uses: the Management API pin plus the worker's own nonce-bound report). It never
// guesses an identity, never reads or writes a secret, and never publishes anything: publication is a separate decision.
import { createHash } from 'node:crypto';

const SHA40 = /^[a-f0-9]{40}$/, SHA64 = /^[a-f0-9]{64}$/, PROJECT = /^[a-z0-9-]{1,63}$/;
const FUNCTION = 'account-closure';
function stop(code) { throw new Error(`ACCOUNT_COMPLETION_BINDING_${code}`); }

/**
 * `evidence` is the verified observation, not operator input:
 *   pin      — the deployed function as the Management API lists it ({ function, id, version, candidateSha })
 *   observed — what the executing worker itself reported for this run's nonce ({ function, projectId, deploymentId })
 * Both must describe the same worker, or nothing is prepared.
 */
export function prepareAccountCompletionBinding({ evidence, candidateSha, configDigest, migrationDigest, projectId, targetUrl }) {
  if (!SHA40.test(String(candidateSha)) || !SHA64.test(String(configDigest)) || !SHA64.test(String(migrationDigest))) stop('CONTEXT_INVALID');
  if (!PROJECT.test(String(projectId))) stop('CONTEXT_INVALID');
  let url;
  try { url = new URL(String(targetUrl)); } catch { stop('TARGET_INVALID'); }
  if (url.protocol !== 'https:' || url.hostname !== `${projectId}.supabase.co` || url.port || url.username || url.password
    || url.search || url.hash || url.pathname !== '/') stop('TARGET_INVALID');
  const pin = evidence?.pin, observed = evidence?.observed;
  if (!pin || !observed) stop('IDENTITY_UNVERIFIED');
  if (pin.function !== FUNCTION || observed.function !== FUNCTION || observed.projectId !== projectId) stop('IDENTITY_UNVERIFIED');
  if (typeof pin.id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(pin.id) || !Number.isSafeInteger(pin.version) || pin.version < 1) stop('IDENTITY_UNVERIFIED');
  // The worker's own report is the identity; the pin must independently agree with it. Neither alone is enough.
  const deploymentId = observed.deploymentId;
  if (typeof deploymentId !== 'string' || deploymentId !== `${projectId}_${pin.id}_${pin.version}`
    || !new RegExp(`^${projectId}_[A-Za-z0-9_-]{1,255}$`).test(deploymentId)) stop('IDENTITY_UNVERIFIED');
  if (pin.candidateSha !== candidateSha) stop('WRONG_RELEASE');
  // The worker's canonical tuple (accountClosureCompletionRuntimeBinding.ts), including the executing worker and target.
  const scopeDigest = createHash('sha256').update(JSON.stringify(
    [1, deploymentId, candidateSha, configDigest, migrationDigest, projectId, 'production', url.origin]), 'utf8').digest('hex');
  const manifest = { version: 1, deploymentId,
    context: { candidateSha, configDigest, migrationDigest, projectId, environment: 'production' }, scopeDigest };
  return Object.freeze({ deploymentId, scopeDigest, manifestJson: JSON.stringify(manifest) });
}

/**
 * The enable operation's scope port. Fresh evidence is taken now; a redeploy since preparation changes the worker identity
 * and therefore the scope, so a stale prepared scope refuses before any proposal.
 */
export function createWorkerScopePort({ acquireEvidence, context, expectedScopeDigest }) {
  return async () => {
    const prepared = prepareAccountCompletionBinding({ evidence: await acquireEvidence(), ...context });
    if (expectedScopeDigest !== undefined && prepared.scopeDigest !== expectedScopeDigest) stop('STALE');
    return prepared.scopeDigest;
  };
}
