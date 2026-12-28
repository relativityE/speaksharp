import type { CompletionBinding } from './accountClosureCompletionAdapter.ts';
import { isLocalDisposableTarget } from './accountClosureLocalTarget.ts';
import { readAccountClosureEffectiveConfig, stripeKeyMode } from './accountClosureConfigProbe.ts';

type Env = (name: string) => string | undefined;
// Source identity of the ordered account, completion and deletion migrations this worker relies on.
// It is not a receipt that those migrations are installed on any database.
export const ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256 = 'e57063e4722307a5cc05471100907388e8adf6d2cb5dd7220ae7afb66b760a7e';
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const closed = (value: unknown, keys: string[]): value is Record<string, unknown> => object(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const sha = (value: unknown, size = 64): value is string => typeof value === 'string' && new RegExp(`^[a-f0-9]{${size}}$`).test(value);
/** The order the release evidence digests the same settings in (scripts/lib/accountDeletionWorkerEvidence.mjs CONFIG_KEYS). */
const CONFIG_KEYS = ['paymentsEnabled', 'configuredStripeMode', 'capturedStripeMode', 'stripeModeMatches', 'siteOrigin', 'proPriceId', 'anonConfigured'] as const;
const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  byte => byte.toString(16).padStart(2, '0')).join('');
/** The settings this worker is running with now, in digest order, or null when they are not fit for this environment. */
function effectiveConfig(env: Env, production: boolean): string | null {
  // The deletion worker builds its Stripe client from the current key on every request, so the key it holds is the configured one.
  const config = readAccountClosureEffectiveConfig(env, stripeKeyMode(env('STRIPE_SECRET_KEY')));
  const ready = production ? config.configuredStripeMode === 'live' && config.paymentsEnabled && config.anonConfigured
      && config.siteOrigin !== null && config.siteOrigin === env('SITE_URL') && config.proPriceId !== null
    : config.configuredStripeMode === 'test';
  return ready ? JSON.stringify(CONFIG_KEYS.map(key => config[key])) : null;
}
function stop(): never { throw new Error('account_completion_runtime_unavailable'); }

/**
 * Independent, default-disabled completion binding. A release controller must
 * separately verify the actual worker, release/config and installed schema and
 * configure the matching SQL scope. No value is registered or activated here.
 * Never derive this from a browser, old drain attestation or status capability.
 *
 * The manifest's config digest must equal the digest of the settings this worker is running with NOW. A changed payment key,
 * payment switch, app address or price therefore makes the binding, and with it every deletion route, unavailable until a
 * release operation verifies the four workers again. Production also requires what LIVE deletion needs: a LIVE key and payments on.
 */
export async function readAccountClosureCompletionRuntimeBinding(env: Env): Promise<CompletionBinding> {
  const raw = env('ACCOUNT_COMPLETION_RUNTIME_BINDING');
  const target = env('SUPABASE_URL');
  const worker = env('DENO_DEPLOYMENT_ID');
  if (!raw || raw.length > 8192 || !target || !worker) stop();
  let manifest: unknown, url: URL;
  try { manifest = JSON.parse(raw); url = new URL(target); } catch { return stop(); }
  if (!closed(manifest, ['version', 'deploymentId', 'context', 'scopeDigest']) || manifest.version !== 1
    || manifest.deploymentId !== worker || !sha(manifest.scopeDigest)
    || !closed(manifest.context, ['candidateSha', 'configDigest', 'migrationDigest', 'projectId', 'environment'])) stop();
  const context = manifest.context;
  if (!sha(context.candidateSha, 40) || !sha(context.configDigest)
    || context.migrationDigest !== ACCOUNT_COMPLETION_RUNTIME_SCHEMA_SHA256
    || typeof context.projectId !== 'string' || !/^[a-z0-9-]{1,63}$/.test(context.projectId)
    || !new RegExp(`^${context.projectId}_[A-Za-z0-9_-]{1,255}$`).test(worker)
    || !['production', 'disposable'].includes(String(context.environment))) stop();
  const production = context.environment === 'production' && url.protocol === 'https:'
    && url.hostname === `${context.projectId}.supabase.co` && !url.port;
  // The same local rule as the closure binding (accountClosureLocalTarget.ts), for a disposable manifest only.
  const disposable = context.environment === 'disposable' && isLocalDisposableTarget(url);
  if ((!production && !disposable) || url.username || url.password || url.search || url.hash || url.pathname !== '/') stop();
  const config = effectiveConfig(env, production);
  if (config === null || await sha256(config) !== context.configDigest) stop();
  // Canonical tuple, including the actual executing worker and normalized target.
  const tuple = [1, worker, context.candidateSha, context.configDigest, context.migrationDigest,
    context.projectId, context.environment, url.origin];
  const digest = await sha256(JSON.stringify(tuple));
  if (digest !== manifest.scopeDigest || raw !== env('ACCOUNT_COMPLETION_RUNTIME_BINDING')
    || target !== env('SUPABASE_URL') || worker !== env('DENO_DEPLOYMENT_ID')
    || config !== effectiveConfig(env, production)) stop();
  return { projectId: context.projectId, environment: context.environment as CompletionBinding['environment'],
    url: url.origin, scopeDigest: digest };
}
