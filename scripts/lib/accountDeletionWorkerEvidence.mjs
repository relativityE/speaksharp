// What the database requires before account deletion may be switched on: the four workers that can write billing or deletion state
// all run ONE released commit, shown by three independent reads that must agree:
//   the Edge release's own version reconciliation (kept by the release run of exactly this commit),
//   the provider's live function metadata, read now,
//   and the deletion worker's own report of its identity and configuration, bound to a fresh nonce.
// The database enforces the 15-minute minimum since each deployment. That wait is never evidence about an earlier effect: an
// unresolved checkout, portal opening or deletion stays held by its own account. No secret value is read, returned or printed.
import { createHash, randomBytes } from 'node:crypto';

export const DELETION_WORKERS = Object.freeze(['account-closure', 'stripe-billing-portal', 'stripe-checkout', 'stripe-webhook']);
export const BINDING_SECRET = 'ACCOUNT_COMPLETION_RUNTIME_BINDING';
const WORKER = 'account-closure';
// Deployed outside the Edge release and reviewed as writing no billing or deletion state.
const RETAINED = ['assemblyai-token'];
const SHA40 = /^[a-f0-9]{40}$/, UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const CONFIG_KEYS = ['paymentsEnabled', 'configuredStripeMode', 'capturedStripeMode', 'stripeModeMatches', 'siteOrigin', 'proPriceId', 'anonConfigured'];
function stop(code) { throw new Error(`ACCOUNT_DELETION_WORKERS_${code}`); }

/** The version each worker got from the release run. Anything but one complete, successful release of all four refuses. */
export function releasedVersions(receipt) {
  if (receipt?.schemaVersion !== 1 || receipt.deployOutcome !== 'success' || receipt.allAdvanced !== true || !Array.isArray(receipt.functions)) stop('RELEASE_INCOMPLETE');
  return Object.fromEntries(DELETION_WORKERS.map(name => {
    const rows = receipt.functions.filter(row => row?.slug === name);
    if (rows.length !== 1 || rows[0].advanced !== true || rows[0].status !== 'ACTIVE' || !Number.isSafeInteger(rows[0].after) || rows[0].after < 1) stop('RELEASE_INCOMPLETE');
    return [name, rows[0].after];
  }));
}

export function createWorkerEvidence({ receipt, fetcher, target, candidateSha, accessToken, serviceKey, now = Date.now,
  nonce = () => randomBytes(32).toString('hex'), pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const api = `https://api.supabase.com/v1/projects/${target.projectId}`;
  const request = async (url, credential, body) => fetcher(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${credential}`, ...(url.startsWith(`${target.url}/`) ? { apikey: credential } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  /** Every deployed function, read once. One outside the reviewed release could still write billing state, so it refuses. */
  async function live(versions) {
    const response = await request(`${api}/functions`, accessToken);
    if (response.status !== 200) stop('METADATA_UNREADABLE');
    const list = await response.json();
    if (!Array.isArray(list) || list.some(row => typeof row?.slug !== 'string')) stop('METADATA_UNREADABLE');
    const reviewed = new Set([...receipt.functions.map(row => row.slug), ...RETAINED]);
    if (list.some(row => !reviewed.has(row.slug))) stop('UNREVIEWED_FUNCTION');
    return Object.fromEntries(DELETION_WORKERS.map(name => {
      const rows = list.filter(row => row.slug === name), row = rows[0];
      const updated = typeof row?.updated_at === 'number' || typeof row?.updated_at === 'string' ? new Date(row.updated_at) : null;
      if (rows.length !== 1 || row.status !== 'ACTIVE' || !UUID.test(String(row.id)) || !updated || !Number.isFinite(updated.getTime())
        || updated.getTime() > now()) stop('METADATA_UNREADABLE');
      // A later deployment of any of the four, by any route, is a different version: this release no longer describes what runs.
      if (row.version !== versions[name]) stop('VERSION_CHANGED');
      return [name, { id: row.id, version: row.version, deployedAt: updated.toISOString() }];
    }));
  }

  /** The executing deletion worker's own report. It must be the version just read, configured for the live provider and the app. */
  async function report(pin) {
    const asked = nonce(), started = now(), deploymentId = `${target.projectId}_${pin.id}_${pin.version}`;
    const response = await request(`${target.url}/functions/v1/${WORKER}?__operator_config=1`, serviceKey, { nonce: asked, expectedDeploymentId: deploymentId });
    if (response.status !== 200) stop('REPORT_UNAVAILABLE');
    const value = await response.json(), config = value?.configuration;
    if (value?.version !== 1 || value.function !== WORKER || value.nonce !== asked || value.projectId !== target.projectId || value.deploymentId !== deploymentId
      || !Number.isFinite(value.observedAt) || value.observedAt < started - 5000 || value.observedAt > now() + 5000
      || !config || Object.keys(config).sort().join() !== [...CONFIG_KEYS].sort().join()) stop('REPORT_INVALID');
    if (config.capturedStripeMode !== 'live' || config.stripeModeMatches !== true || config.anonConfigured !== true
      || typeof config.siteOrigin !== 'string' || !config.siteOrigin.startsWith('https://')) stop('CONFIGURATION_NOT_READY');
    return { deploymentId, configDigest: createHash('sha256').update(JSON.stringify(CONFIG_KEYS.map(key => config[key]))).digest('hex') };
  }

  async function read() {
    if (!SHA40.test(String(candidateSha)) || !accessToken || !serviceKey) stop('CONFIGURATION_MISSING');
    const rows = await live(releasedVersions(receipt));
    const workers = Object.fromEntries(DELETION_WORKERS.map(name => [name, { version: String(rows[name].version), release: candidateSha, deployedAt: rows[name].deployedAt }]));
    return { workers, pin: { function: WORKER, id: rows[WORKER].id, version: rows[WORKER].version, candidateSha }, ...await report(rows[WORKER]) };
  }

  /**
   * Give the deletion worker the manifest naming itself. This switches nothing on: the database stays disabled until the worker
   * confirms a proposal. The worker answers 503 to every caller until it can read a manifest for its own identity, and 400 to an
   * empty operator request once it can. Publishing must not have replaced any worker, so all four are read again.
   */
  async function publish(manifestJson, before) {
    const response = await request(`${api}/secrets`, accessToken, [{ name: BINDING_SECRET, value: manifestJson }]);
    if (response.status !== 201 && response.status !== 200) stop('BINDING_NOT_PUBLISHED');
    for (let attempt = 0; ; attempt++) {
      const reply = await request(`${target.url}/functions/v1/${WORKER}/completion-activation`, serviceKey, {});
      if (reply.status === 400) break;
      if (attempt === 11) stop('BINDING_NOT_READ');
      await pause(5_000);
    }
    const after = await read();
    if (JSON.stringify(after.workers) !== JSON.stringify(before.workers) || after.configDigest !== before.configDigest) stop('VERSION_CHANGED');
  }
  return { read, publish };
}
