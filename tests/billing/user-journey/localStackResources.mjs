// This run's disposable Supabase stack: record exactly what it created, then prove exactly that is gone.
// No network, no secrets, no provider content. Docker is reached only through the injected `docker` runner,
// so every rule here is tested offline against a fake.
//
// Sam's #1813 return on 230ae21b:
//  (a) every Docker query is checked on its own; a failed query is an error, never an empty answer;
//  (b) an empty selector after stop is not proof. The identities are captured after creation and each one
//      must be absent after a checked stop; a selector that matched the wrong thing (or nothing) fails.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { LOCAL_STACK_JOURNEYS, REQUIRED_STEPS } from './journeySteps.mjs';

export const IDENTITY_SCHEMA = 'billing-local-stack-identity/v1';
// A start that failed part-way (nightly run 51690450753: a migration refused inside `supabase start`).
export const PARTIAL_IDENTITY_SCHEMA = 'billing-local-stack-identity/partial-v1';
export const DESTROYED_SCHEMA = 'billing-local-stack-destroyed/v2';
export const PROJECT_PATTERN = /^billing-local-stack-[0-9]{1,20}-[0-9]{1,6}$/;
const LABEL = 'com.supabase.cli.project';
const KINDS = /** @type {const} */ (['container', 'volume', 'network']);
const LIST = {
  container: (filter) => ['ps', '-aq', '--no-trunc', '--filter', filter],
  volume: (filter) => ['volume', 'ls', '-q', '--filter', filter],
  network: (filter) => ['network', 'ls', '-q', '--no-trunc', '--filter', filter],
};
const NOT_FOUND = { container: /no such (container|object)/i, volume: /no such volume|volume .* not found/i,
  network: /no such network|network .* not found/i };

export class StackProofError extends Error {
  constructor(code) { super(`LOCAL_STACK:${code}`); this.code = code; }
}
const fail = (code) => { throw new StackProofError(code); };

/** Default runner: never throws, always reports the exit code, so callers decide. */
export function runDocker(args) {
  try {
    const stdout = execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    return { code: typeof error?.status === 'number' ? error.status : 1, stdout: `${error?.stdout ?? ''}`,
      stderr: `${error?.stderr ?? ''}` };
  }
}

/** One Docker list query, checked on its own: a non-zero exit or unreadable answer is an error. */
function list(docker, kind, filter) {
  const answer = docker(LIST[kind](filter));
  if (!answer || answer.code !== 0) fail(`${kind}_query_failed:${filter.split('=')[0]}`);
  const ids = `${answer.stdout ?? ''}`.split('\n').map(line => line.trim()).filter(Boolean);
  if (ids.some(id => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id))) fail(`${kind}_query_unreadable`);
  return [...new Set(ids)].sort();
}

function selectors(project) {
  return { label: `label=${LABEL}=${project}`, name: `name=_${project}` };
}

function requireProject(project) {
  if (typeof project !== 'string' || !PROJECT_PATTERN.test(project)) fail('project_invalid');
}

/** The checked resource reads both captures share (the #1813 rules (a) and (b)). */
function captureResources(project, docker) {
  requireProject(project);
  const { label, name } = selectors(project);
  /** @type {Record<string, string[]>} */
  const found = {};
  for (const kind of KINDS) {
    const byLabel = list(docker, kind, label);
    const byName = list(docker, kind, name);
    if (byLabel.length === 0) fail(`${kind}_selector_matched_nothing`);
    if (byLabel.join(',') !== byName.join(',')) fail(`${kind}_selectors_disagree`);
    found[kind] = byLabel;
  }
  const dbName = `supabase_db_${project}`;
  const db = docker(['container', 'inspect', '--format', `{{.Id}} {{.Name}} {{index .Config.Labels "${LABEL}"}}`, dbName]);
  if (!db || db.code !== 0) fail('database_container_unreadable');
  const [dbId, dbContainerName, dbLabel] = `${db.stdout}`.trim().split(/\s+/);
  if (dbContainerName !== `/${dbName}` || dbLabel !== project) fail('database_container_not_this_run');
  if (!found.container.includes(dbId)) fail('database_container_not_captured');
  for (const id of found.container) {
    const owner = docker(['container', 'inspect', '--format', `{{index .Config.Labels "${LABEL}"}}`, id]);
    if (!owner || owner.code !== 0) fail('container_unreadable');
    if (`${owner.stdout}`.trim() !== project) fail('container_not_this_run');
  }
  if (!found.volume.includes(`supabase_db_${project}`)) fail('database_volume_not_captured');
  return { found, dbId, dbName };
}

/**
 * After `supabase start`: what this run created. Each kind is read by label and by name, independently
 * checked, and the two selectors must agree and be non-empty. Every container must carry this run's label,
 * the database container and its data volume must be among them, and the database must answer with its
 * own system identifier, so a selector pointing at the wrong thing, or at nothing, fails here.
 */
export function captureStackIdentity(project, docker = runDocker) {
  const { found, dbId, dbName } = captureResources(project, docker);
  const sysid = docker(['exec', dbName, 'psql', '-U', 'postgres', '-tAc', 'select system_identifier from pg_control_system()']);
  if (!sysid || sysid.code !== 0) fail('database_identity_unreadable');
  const systemIdentifier = `${sysid.stdout}`.trim();
  if (!/^[0-9]{1,20}$/.test(systemIdentifier)) fail('database_identity_unreadable');
  return { schema: IDENTITY_SCHEMA, project, database: { container: dbId, volume: `supabase_db_${project}`, systemIdentifier },
    containers: found.container, volumes: found.volume, networks: found.network };
}

/**
 * After a FAILED `supabase start` and before any stop (review, 25 Dec: "verify destruction of the exact owned stack even on
 * partial startup; absence of an identity alone is not proof"). The same checked reads as a full capture: both selectors
 * agree and are non-empty for every kind, every container is this run's, and this run's database container and data
 * volume are among them. The database may not answer, so no system identifier is claimed and the identity says partial.
 * A start that left nothing findable fails here, so it stays unproven: no file is no proof.
 */
export function capturePartialStackIdentity(project, docker = runDocker) {
  const { found, dbId } = captureResources(project, docker);
  return { schema: PARTIAL_IDENTITY_SCHEMA, project, startup: 'partial',
    database: { container: dbId, volume: `supabase_db_${project}`, systemIdentifier: null },
    containers: found.container, volumes: found.volume, networks: found.network };
}

const isPartial = identity => identity?.schema === PARTIAL_IDENTITY_SCHEMA;

export function assertIdentityShape(identity, project) {
  requireProject(project);
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('identity_missing');
  const partial = isPartial(identity);
  const keys = ['schema', 'project', 'database', 'containers', 'volumes', 'networks', ...(partial ? ['startup'] : [])];
  if (Object.keys(identity).sort().join(',') !== [...keys].sort().join(',')) fail('identity_shape');
  if (![IDENTITY_SCHEMA, PARTIAL_IDENTITY_SCHEMA].includes(identity.schema) || identity.project !== project) fail('identity_not_this_run');
  if (partial && identity.startup !== 'partial') fail('identity_shape');
  for (const field of ['containers', 'volumes', 'networks']) {
    const ids = identity[field];
    if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string' || !id)) fail(`identity_${field}`);
  }
  const db = identity.database;
  if (!db || typeof db !== 'object' || !identity.containers.includes(db.container)
    || db.volume !== `supabase_db_${project}` || !identity.volumes.includes(db.volume)
    || (partial ? db.systemIdentifier !== null : !/^[0-9]{1,20}$/.test(`${db.systemIdentifier ?? ''}`))) fail('identity_database');
}

/**
 * The sha256 of this run's captured identity list, in a canonical form (fixed key order, sorted id lists), so
 * the same capture always gives the same digest however the file was formatted (Sam's 6cd45e76 cleanup review:
 * keep the captured baseline as evidence and hash it). The identity must be this project's, well formed.
 */
export function stackIdentitySha256(identity, project) {
  assertIdentityShape(identity, project);
  const canonical = {
    schema: identity.schema, project: identity.project, ...(isPartial(identity) ? { startup: 'partial' } : {}),
    database: { container: identity.database.container, volume: identity.database.volume,
      systemIdentifier: isPartial(identity) ? null : `${identity.database.systemIdentifier}` },
    containers: [...identity.containers].sort(), volumes: [...identity.volumes].sort(), networks: [...identity.networks].sort(),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * After a CHECKED `supabase stop`: each captured identity must be gone. Absence is only accepted as Docker's
 * own "no such ..." answer; an inspect that succeeds means it remains, any other error means unverified.
 * The selectors are also re-read, each checked on its own, and must be empty.
 */
export function verifyStackDestroyed(identity, project, docker = runDocker) {
  assertIdentityShape(identity, project);
  const ids = { container: identity.containers, volume: identity.volumes, network: identity.networks };
  for (const kind of KINDS) {
    for (const id of ids[kind]) {
      const answer = docker([kind, 'inspect', id]);
      if (answer && answer.code === 0) fail(`${kind}_remains`);
      if (!answer || !NOT_FOUND[kind].test(`${answer.stderr ?? ''}`)) fail(`${kind}_absence_unverified`);
    }
    const { label, name } = selectors(project);
    for (const filter of [label, name]) {
      if (list(docker, kind, filter).length > 0) fail(`${kind}_remains`);
    }
  }
  // The proof names the exact baseline it was checked against, so it cannot be paired with another list.
  return { schema: DESTROYED_SCHEMA, project, ...(isPartial(identity) ? { startup: 'partial' } : {}),
    databaseSystemIdentifier: identity.database.systemIdentifier,
    identitySha256: stackIdentitySha256(identity, project),
    containers: identity.containers.length, volumes: identity.volumes.length, networks: identity.networks.length, destroyed: true };
}

export const WITNESS_SCHEMA = 'billing-local-stack-cleanup-witness/v2';
export const OWNER_BINDING_SCHEMA = 'billing-owner-binding/v1';
/** The one receipt reason this witness exists for. Any other value, however close, is not it. */
export const AUTH_REFUSED_REASON = 'account_cleanup_deleteuser_failed';
const RUN_MARKER_SHAPE = /^rwt-journey-billing-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const RELEASE = /^[0-9a-f]{40}$/;
const JOURNEY = /^[a-z_]{1,32}$/;
const OWNER_EMAIL = '^rwt-journey-billing-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@example\\.com$';
// Read-only, bounded: every statement is read-only and times out on the server; Docker itself is bounded too.
const PGOPTIONS = 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000';
const DOCKER_TIMEOUT_MS = 30_000;

/**
 * The owner binding the journey writes for the witness (runner-local, never uploaded): a digest of this run's stack
 * and the run's own fixture marker. It names no account; only a database holding that exact marker for that exact
 * stack run matches it.
 */
export function ownerBindingRecord(project, marker) {
  requireProject(project);
  if (typeof marker !== 'string' || !RUN_MARKER_SHAPE.test(marker)) fail('owner_marker_invalid');
  return { schema: OWNER_BINDING_SCHEMA, stackRun: project,
    ownerBindingSha256: createHash('sha256').update(`${project}:${marker}`, 'utf8').digest('hex') };
}

/**
 * ONE statement, so the database identity, the owner binding and the counts come from one snapshot. Counts are
 * scoped to users matching the binding and are only produced when the database holds exactly that one user.
 * Every interpolated value is format-checked by the caller first.
 */
function witnessSql(project, digest) {
  const bound = `email ~ '${OWNER_EMAIL}' AND encode(sha256(convert_to('${project}:' || split_part(email, '@', 1), 'UTF8')), 'hex') = '${digest}'`;
  return `WITH total AS (SELECT count(*) AS n FROM auth.users),
o AS (SELECT id FROM auth.users WHERE ${bound} AND (SELECT n FROM total) = 1),
cur AS (SELECT lease_id, state FROM public.active_recording_lease WHERE user_id IN (SELECT id FROM o)),
rows AS (
  SELECT 'obligation' AS kind, coalesce(phase, 'null') AS k, CASE WHEN session_id IS NOT NULL THEN 'session_linked'
    WHEN lease_id IN (SELECT lease_id FROM cur) THEN 'lease_only_current' ELSE 'lease_only_superseded' END AS b
    FROM public.account_save_obligations WHERE user_id IN (SELECT id FROM o)
  UNION ALL SELECT 'lease', coalesce(state, 'null'), '-' FROM cur
  UNION ALL SELECT 'session', coalesce(status, 'null'), CASE WHEN lease_id IS NULL THEN 'unleased' ELSE 'lease_linked' END
    FROM public.sessions WHERE user_id IN (SELECT id FROM o))
SELECT line FROM (
  SELECT 0 AS ord, 'sysid|' || (SELECT system_identifier::text FROM pg_control_system()) AS line
  UNION ALL SELECT 1, 'owner|' || (SELECT n FROM total) || '|' || (SELECT count(*) FROM auth.users WHERE ${bound})
  UNION ALL SELECT 2, kind || '|' || k || '|' || b || '|' || count(*) FROM rows GROUP BY kind, k, b) AS w
ORDER BY ord, line`;
}
const COUNT_ROW = /^(obligation|lease|session)\|([^|]{0,64})\|([^|]{0,32})\|([0-9]{1,9})$/;
// Closed vocabulary: every category the schema can produce today. Anything else, NULL included, fails closed.
const CATEGORIES = Object.freeze({
  obligation: { k: ['admitted', 'completed'], b: ['session_linked', 'lease_only_current', 'lease_only_superseded'] },
  lease: { k: ['recording'], b: ['-'] },
  session: { k: ['active', 'completed', 'failed'], b: ['unleased', 'lease_linked'] },
});
// Allowlisted phrases. Whole-container totals since the stack started, NOT scoped to the delete attempt: supporting
// evidence only, never a cause on their own.
const LOG_PHRASES = { guard_admitted_save_unsettled: 'account admitted save unsettled', auth_database_error_deleting_user: 'Database error deleting user' };

/** Full answer (a container writes its log to both streams), bounded in time; never throws. */
export function runDockerFull(args) {
  const r = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: DOCKER_TIMEOUT_MS });
  return { code: typeof r.status === 'number' ? r.status : 1, stdout: `${r.stdout ?? ''}`, stderr: `${r.stderr ?? ''}` };
}

/** The recorded container for `supabase_<service>_<project>`: same id, same name, this run's label, or a failure. */
function recordedContainer(docker, identity, project, service) {
  const name = `supabase_${service}_${project}`;
  const answer = docker(['container', 'inspect', '--format', `{{.Id}} {{.Name}} {{index .Config.Labels "${LABEL}"}}`, name]);
  if (!answer || answer.code !== 0) fail(`witness_${service}_container_unreadable`);
  const [id, containerName, label] = `${answer.stdout}`.trim().split(/\s+/);
  if (containerName !== `/${name}` || label !== project || !identity.containers.includes(id)) fail(`witness_${service}_container_not_recorded`);
  return id;
}

// The journey receipt's keys (localStackReceipt.mjs RECEIPT_KEYS; a test pins the two together) and the one shape an
// Auth-refused cleanup leaves: the spec's own schema, Stripe test mode, an INCOMPLETE result, UNPROVEN cleanup, the residue
// left to the destruction proof, every required step of this journey in order, and the cleanup step itself not proven.
export const WITNESS_RECEIPT_KEYS = Object.freeze(['accountRemoval', 'billingRowResidue', 'cleanup', 'failureStage', 'journey', 'reason', 'result',
  'schema', 'stackRun', 'steps', 'stripeMode', 'testedRelease']);
const STEP_RESULTS = new Set(['PASSED', 'NOT_PROVEN']);
/** The workflow steps that must have succeeded before this run can be a witnessed one (outcomes, not claims). */
export const WITNESS_PREFLIGHT = Object.freeze(['dispatch_check', 'stripe_account', 'stack_start', 'stack_identity']);

/** The receipt must be the exact file this run hashed, in the full Auth-refused shape, for this dispatch; preflight passed. */
function assertReceiptIsThisRun(evidence, project) {
  const { receiptText, receiptSha256, journey, release, preflight } = evidence ?? {};
  if (!preflight || typeof preflight !== 'object' || Object.keys(preflight).sort().join(',') !== [...WITNESS_PREFLIGHT].sort().join(',')
    || WITNESS_PREFLIGHT.some(id => preflight[id] !== 'success')) fail('witness_preflight_not_passed');
  if (typeof receiptText !== 'string' || !DIGEST.test(`${receiptSha256 ?? ''}`)
    || createHash('sha256').update(receiptText, 'utf8').digest('hex') !== receiptSha256) fail('witness_receipt_unbound');
  if (!LOCAL_STACK_JOURNEYS.includes(journey) || !RELEASE.test(`${release ?? ''}`)) fail('witness_dispatch_invalid');
  let receipts = null;
  try { receipts = JSON.parse(receiptText); } catch { receipts = null; }
  if (!Array.isArray(receipts) || receipts.length !== 1 || !receipts[0] || typeof receipts[0] !== 'object' || Array.isArray(receipts[0])) fail('witness_receipt_shape');
  const [r] = receipts;
  if (Object.keys(r).sort().join(',') !== WITNESS_RECEIPT_KEYS.join(',')) fail('witness_receipt_shape');
  if (r.journey !== journey || r.testedRelease !== release || r.stackRun !== project) fail('witness_receipt_not_this_run');
  if (r.schema !== 'billing-user-journey/v1' || r.stripeMode !== 'test') fail('witness_receipt_not_test_mode');
  if (r.reason !== AUTH_REFUSED_REASON) fail('witness_reason_not_auth_refused');
  if (r.result !== 'INCOMPLETE' || r.cleanup !== 'UNPROVEN' || r.billingRowResidue !== 'NOT_READ_REQUIRES_STACK_DESTRUCTION_PROOF'
    || !(r.failureStage === null || (typeof r.failureStage === 'string' && /^[a-z_]{1,48}$/.test(r.failureStage)))) fail('witness_receipt_not_cleanup_refused');
  const required = REQUIRED_STEPS[journey];
  const steps = Array.isArray(r.steps) ? r.steps : [];
  if (steps.length !== required.length || steps.some((s, i) => !s || typeof s !== 'object' || Object.keys(s).sort().join(',') !== 'result,step'
    || s.step !== required[i] || !STEP_RESULTS.has(s.result)) || steps.find(s => s.step === 'cleanup')?.result !== 'NOT_PROVEN') {
    fail('witness_receipt_not_cleanup_refused');
  }
}

function assertOwnerBinding(binding, project) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)
    || Object.keys(binding).sort().join(',') !== 'ownerBindingSha256,schema,stackRun'
    || binding.schema !== OWNER_BINDING_SCHEMA || binding.stackRun !== project || !DIGEST.test(`${binding.ownerBindingSha256 ?? ''}`)) {
    fail('witness_owner_binding_invalid');
  }
  return binding.ownerBindingSha256;
}

/**
 * Sam's 18 Nov returns on #1898, before teardown and only after an Auth-refused cleanup, in this order:
 *  1. the receipt is the exact hashed file for this dispatch's journey, release and stack, with the exact reason;
 *  2. the owner binding is this stack run's; the database container is the recorded one;
 *  3. ONE read-only, time-bounded statement returns the database identity, the owner check and the counts from one
 *     snapshot; counts are kept only when the identity matches and the database holds exactly the bound owner;
 *  4. whole-container log phrase totals, reported as supporting evidence only.
 * Output: counts and fixed codes only. No id, email, marker, system identifier, row or log line leaves this function.
 */
export function witnessCleanupRefusal(evidence, identity, project, docker = runDockerFull) {
  requireProject(project);
  assertReceiptIsThisRun(evidence, project);
  const digest = assertOwnerBinding(evidence?.binding, project);
  assertIdentityShape(identity, project);
  if (isPartial(identity)) fail('witness_identity_partial'); // A failed start never witnesses an Auth-refused cleanup.
  const db = recordedContainer(docker, identity, project, 'db');
  if (db !== identity.database.container) fail('witness_database_not_recorded');
  const answer = docker(['exec', '-e', PGOPTIONS, db, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tAc', witnessSql(project, digest)]);
  if (!answer || answer.code !== 0) fail('witness_query_failed');
  const lines = `${answer.stdout}`.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines[0] !== `sysid|${identity.database.systemIdentifier}`) fail('witness_database_identity_mismatch');
  if (lines[1] !== 'owner|1|1') fail('witness_owner_unbound');
  const counts = { obligation: {}, lease: {}, session: {} };
  for (const line of lines.slice(2)) {
    const m = COUNT_ROW.exec(line);
    if (!m) fail('witness_count_unreadable');
    if (!CATEGORIES[m[1]].k.includes(m[2]) || !CATEGORIES[m[1]].b.includes(m[3])) fail('witness_count_category_unexpected');
    const key = m[3] === '-' ? m[2] : `${m[2]}:${m[3]}`;
    if (key in counts[m[1]]) fail('witness_count_unreadable');
    counts[m[1]][key] = Number(m[4]);
  }
  const auth = recordedContainer(docker, identity, project, 'auth');
  const supportingLogPhraseLines = {};
  for (const [source, container] of [['auth', auth], ['db', db]]) {
    const logs = docker(['logs', container]);
    if (!logs || logs.code !== 0) fail(`witness_${source}_logs_unreadable`);
    const all = `${logs.stdout}\n${logs.stderr}`.split('\n');
    for (const [category, phrase] of Object.entries(LOG_PHRASES)) {
      const n = all.filter(line => line.includes(phrase)).length;
      if (n > 0) supportingLogPhraseLines[`${source}:${category}`] = n;
    }
  }
  return { schema: WITNESS_SCHEMA, receipt: 'this_run', owner: 'bound', database: 'recorded', counts,
    supportingLogPhraseLines, logScope: 'container_lifetime_not_attempt_scoped' };
}

// CLI:
//   node localStackResources.mjs capture <project>                > identity.json
//   node localStackResources.mjs capture-partial <project>        > identity.json   (only after a failed start)
//   node localStackResources.mjs verify  <project> <identity.json>
//   node localStackResources.mjs witness <project> <identity.json> <receipt.json> <receipt.sha256> <binding.json> <journey> <release>
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, project, file] = process.argv.slice(2);
  try {
    if (command === 'capture') {
      process.stdout.write(`${JSON.stringify(captureStackIdentity(project), null, 2)}\n`);
    } else if (command === 'capture-partial') {
      process.stdout.write(`${JSON.stringify(capturePartialStackIdentity(project), null, 2)}\n`);
    } else if (command === 'verify') {
      let identity = null;
      try { identity = JSON.parse(readFileSync(file ?? '', 'utf8')); } catch { identity = null; }
      process.stdout.write(`${JSON.stringify(verifyStackDestroyed(identity, project), null, 2)}\n`);
    } else if (command === 'witness') {
      const [receiptFile, shaFile, bindingFile, journey, release] = process.argv.slice(5);
      const read = (path, parse) => { try { const text = readFileSync(path ?? '', 'utf8'); return parse ? JSON.parse(text) : text; } catch { return null; } };
      const evidence = { receiptText: read(receiptFile, false), receiptSha256: `${read(shaFile, false) ?? ''}`.split(/\s+/)[0],
        binding: read(bindingFile, true), journey, release,
        preflight: Object.fromEntries(WITNESS_PREFLIGHT.map(id => [id, process.env[`PREFLIGHT_${id.toUpperCase()}`] ?? ''])) };
      process.stdout.write(`${JSON.stringify(witnessCleanupRefusal(evidence, read(file, true), project))}\n`);
    } else {
      fail('unknown_command');
    }
  } catch (error) {
    process.stderr.write(`${error instanceof StackProofError ? error.message : 'LOCAL_STACK:unexpected_error'}\n`);
    process.exitCode = 1;
  }
}
