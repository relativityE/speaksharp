// What the database requires before account deletion may be switched on: the four workers that can write billing or deletion state
// all run ONE released commit, shown by three independent reads that must agree:
//   the Edge release's own record of what it published (kept by the release run of exactly this commit),
//   the provider's live function metadata, read now,
//   and each of the four workers' own report of its identity and settings, bound to a fresh nonce. All four must run the same
//   settings: LIVE Stripe, payments on, this app's address and the approved price. The deletion worker checks the digest of those settings
//   against its own on every request (accountClosureCompletionRuntimeBinding.ts).
// The provider raises EVERY function's version when any project secret is saved, with the source unchanged
// (https://supabase.com/kb/troubleshooting/edge-function-versions-increment-across-all-functions-after-updating-secrets-cabff3),
// so every setting must be saved BEFORE the Edge release. Between that release and this step no version may move at all; this step's
// own one secret write may then move each of them by exactly one, with its id and source fingerprint unchanged.
// The database enforces the 15-minute minimum since each deployment. That wait is never evidence about an earlier effect: an
// unresolved checkout, portal opening or deletion stays held by its own account. No secret value is read, returned or printed.
import { createHash, randomBytes } from 'node:crypto';
import { EDGE_FUNCTIONS } from '../publish-edge-functions.mjs';

export const DELETION_WORKERS = Object.freeze(['account-closure', 'stripe-billing-portal', 'stripe-checkout', 'stripe-webhook']);
export const BINDING_SECRET = 'ACCOUNT_COMPLETION_RUNTIME_BINDING';
const WORKER = 'account-closure';
// Deployed outside the Edge release and reviewed as writing no billing or deletion state.
const RETAINED = ['assemblyai-token'];
const SHA40 = /^[a-f0-9]{40}$/, SHA64 = /^[a-f0-9]{64}$/, RUN = /^[1-9][0-9]*-[1-9][0-9]*$/, UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// The one production address (the built-in origin in supabase/functions/_shared/cors.ts).
export const APP_ORIGIN = 'https://speaksharp-public.vercel.app';
export const CONFIG_KEYS = ['paymentsEnabled', 'configuredStripeMode', 'capturedStripeMode', 'stripeModeMatches', 'siteOrigin', 'proPriceId', 'anonConfigured'];
/** The one digest of a worker's settings, shared with the deletion worker's own check. */
export const configurationDigest = config => createHash('sha256').update(JSON.stringify(CONFIG_KEYS.map(key => config[key]))).digest('hex');
function stop(code) { throw new Error(`ACCOUNT_DELETION_WORKERS_${code}`); }

// The database's own minimum since a deployment, with a little room for the two clocks.
const SETTLED_MS = 15 * 60_000 + 15_000;

/** What one complete, successful release run of exactly this commit published, for the whole reviewed roster. Anything else refuses. */
export function releasedFunctions(receipt, { candidateSha, releaseRun }) {
  const publication = receipt?.publication;
  if (receipt?.schemaVersion !== 1 || receipt.deployOutcome !== 'success' || receipt.allAdvanced !== true || !Array.isArray(receipt.functions)
    || !RUN.test(String(releaseRun)) || publication?.schemaVersion !== 1 || publication.commit !== candidateSha || publication.run !== releaseRun
    || !Array.isArray(publication.functions) || [receipt.functions, publication.functions].some(rows => rows.map(row => row?.slug).join() !== EDGE_FUNCTIONS.join())
    || new Set(publication.functions.map(row => row.id)).size !== EDGE_FUNCTIONS.length) stop('RELEASE_INCOMPLETE');
  return Object.fromEntries(publication.functions.map((row, index) => {
    const moved = receipt.functions[index];
    if (moved.advanced !== true || moved.status !== 'ACTIVE' || row.status !== 'ACTIVE' || moved.after !== row.version || !Number.isSafeInteger(row.version)
      || !Number.isSafeInteger(moved.before) || moved.before < 0 || moved.after <= moved.before || !UUID.test(String(row.id)) || !SHA64.test(String(row.source_sha256)) || row.verify_jwt !== false) stop('RELEASE_INCOMPLETE');
    return [row.slug, row];
  }));
}

/** `approvedPrice` is the SHA-256 of the approved LIVE price id: the id itself stays out of the workflow. */
export function createWorkerEvidence({ receipt, releaseRun, approvedPrice, fetcher, target, candidateSha, accessToken, serviceKey, now = Date.now,
  nonce = () => randomBytes(32).toString('hex'), pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const api = `https://api.supabase.com/v1/projects/${target.projectId}`;
  const request = async (url, credential, body) => fetcher(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${credential}`, ...(url.startsWith(`${target.url}/`) ? { apikey: credential } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  const body = async response => { try { return await response.json(); } catch { return null; } };

  /**
   * Every deployed function, read once, each still the code this release published and at an allowed number of steps past its
   * published version. One outside the reviewed release could still write billing state, so it refuses.
   */
  async function live(allowed) {
    const released = releasedFunctions(receipt, { candidateSha, releaseRun });
    const response = await request(`${api}/functions`, accessToken);
    if (response.status !== 200) stop('METADATA_UNREADABLE');
    const list = await response.json();
    if (!Array.isArray(list) || list.some(row => typeof row?.slug !== 'string')) stop('METADATA_UNREADABLE');
    const reviewed = new Set([...EDGE_FUNCTIONS, ...RETAINED]);
    if (list.some(row => !reviewed.has(row.slug))) stop('UNREVIEWED_FUNCTION');
    return Object.fromEntries(EDGE_FUNCTIONS.map(name => {
      const rows = list.filter(row => row.slug === name), row = rows[0];
      const updated = typeof row?.updated_at === 'number' || typeof row?.updated_at === 'string' ? new Date(row.updated_at) : null;
      if (rows.length !== 1 || row.status !== 'ACTIVE' || !UUID.test(String(row.id)) || !updated || !Number.isFinite(updated.getTime())
        || updated.getTime() > now()) stop('METADATA_UNREADABLE');
      // Other code, a recreated function or an unexplained version, by any route: this release no longer describes what runs.
      if (row.id !== released[name].id || row.source_sha256 !== released[name].source_sha256 || row.verify_jwt !== false
        || !Number.isSafeInteger(row.version) || !allowed.includes(row.version - released[name].version)) stop('VERSION_CHANGED');
      return [name, { id: row.id, version: row.version, step: row.version - released[name].version, deployedAt: updated.toISOString() }];
    }));
  }

  /** One executing worker's own report. It must be the version just read, holding the settings LIVE billing and deletion need. */
  async function report(name, pin) {
    const asked = nonce(), started = now(), deploymentId = `${target.projectId}_${pin.id}_${pin.version}`;
    const response = await request(`${target.url}/functions/v1/${name}?__operator_config=1`, serviceKey, { nonce: asked, expectedDeploymentId: deploymentId });
    // The one answer of a worker that is not (yet) the version asked for. Any other refusal is final.
    if (response.status === 503 && (await body(response))?.error === 'runtime_config_unavailable') stop('REPORT_NOT_CURRENT');
    if (response.status !== 200) stop('REPORT_UNAVAILABLE');
    const value = await body(response), config = value?.configuration;
    if (value?.version !== 1 || value.function !== name || value.nonce !== asked || value.projectId !== target.projectId || value.deploymentId !== deploymentId
      || !Number.isFinite(value.observedAt) || value.observedAt < started - 5000 || value.observedAt > now() + 5000
      || !config || Object.keys(config).sort().join() !== [...CONFIG_KEYS].sort().join()) stop('REPORT_INVALID');
    if (config.paymentsEnabled !== true || config.configuredStripeMode !== 'live' || config.capturedStripeMode !== 'live'
      || config.stripeModeMatches !== true || config.anonConfigured !== true || config.siteOrigin !== APP_ORIGIN
      || typeof config.proPriceId !== 'string' || !/^price_[a-zA-Z0-9]+$/.test(config.proPriceId) || createHash('sha256').update(config.proPriceId).digest('hex') !== approvedPrice) stop('CONFIGURATION_NOT_READY');
    return { deploymentId, configDigest: configurationDigest(config) };
  }

  /** All evidence together: every function exactly `step` past the release (0 before the manifest is saved, 1 after it). */
  async function read(step) {
    if (!SHA40.test(String(candidateSha)) || !SHA64.test(String(approvedPrice)) || !accessToken || !serviceKey) stop('CONFIGURATION_MISSING');
    const rows = await live([step]);
    const workers = Object.fromEntries(DELETION_WORKERS.map(name => [name, { version: String(rows[name].version), release: candidateSha, deployedAt: rows[name].deployedAt }]));
    const reports = {};
    for (const name of DELETION_WORKERS) reports[name] = await report(name, rows[name]);
    // The secrets are shared, but a warm worker keeps the key it started with: what one worker says proves nothing about another.
    if (DELETION_WORKERS.some(name => reports[name].configDigest !== reports[WORKER].configDigest)) stop('CONFIGURATION_DIFFERS');
    return { workers, functions: rows, pin: { function: WORKER, id: rows[WORKER].id, version: rows[WORKER].version, candidateSha }, ...reports[WORKER] };
  }

  /**
   * Give the deletion worker the manifest naming itself. This switches nothing on: the database stays disabled until the worker
   * confirms a proposal. The worker answers 503 to every caller until it can read a manifest for its own identity, and 400 to an
   * empty operator request once it can.
   *
   * Saving the manifest is itself a secret write, which moves every function's version, so the manifest names the NEXT version. That
   * is a prediction, never evidence: it counts only once every function is read back exactly one version on with its code unchanged
   * and all four workers answer for it. One write, no retry: any other movement, or an answer that cannot be read, refuses.
   */
  async function publish(manifestFor, before) {
    const response = await request(`${api}/secrets`, accessToken, [{ name: BINDING_SECRET, value: manifestFor(before.pin.version + 1) }]);
    if (response.status !== 201 && response.status !== 200) stop('BINDING_NOT_PUBLISHED');
    let bound;
    for (let attempt = 0; bound === undefined; attempt++) {
      if (attempt === 12) stop('BINDING_NOT_READ');
      if (attempt > 0) await pause(5_000);
      // Only three things may be waited for: the provider's list trailing the write, the worker not reading its manifest yet, and a
      // worker still running its previous version. Anything else refuses at once.
      if (Object.values(await live([0, 1])).some(row => row.step === 0)) continue;
      const reply = await request(`${target.url}/functions/v1/${WORKER}/completion-activation`, serviceKey, {}), value = await body(reply);
      if (reply.status === 503 && value?.outcome === 'unavailable') continue;
      if (reply.status !== 400 || value?.outcome !== 'invalid') stop('BINDING_NOT_READ');
      bound = await read(1).catch(error => { if (error.message.endsWith('_REPORT_NOT_CURRENT')) return undefined; throw error; });
    }
    if (bound.configDigest !== before.configDigest) stop('CONFIGURATION_DIFFERS');
    // The database counts its minimum from the provider's own time for each function. If the write renewed it, wait it out here and
    // read everything again.
    const wait = Math.max(...Object.values(bound.workers).map(row => Date.parse(row.deployedAt))) + SETTLED_MS - now();
    if (wait <= 0) return bound;
    await pause(wait);
    const settled = await read(1);
    if (JSON.stringify(settled) !== JSON.stringify(bound)) stop('VERSION_CHANGED');
    return settled;
  }
  return { read, publish };
}
