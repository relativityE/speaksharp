// Exact, content-free catalog attestation for J5.c (20261208010000). SELECT-only: it reads the migration ledger, pg_proc,
// pg_attribute, pg_constraint, pg_trigger, pg_class, pg_extension and cron.job, and calls the read-only
// retention_content_free_compatible() (as the C1 checker does). It never invokes checkpoint_session, settle_closed_tab_takes,
// the expiry job or any save or usage RPC, reads an account or session row, or writes.
//
// The migration is additive: three nullable sessions columns, two validated CHECKs, eight new functions (two client RPCs,
// five private helpers and the owner-only expiry job), three sessions triggers, and one Supabase Cron job that runs the expiry
// every 5 minutes. "before" proves the predecessor ledger (#2062, #1900, #2079, #2090, #1835 and C1 applied; the #1829 refund
// follow-up still pending; this migration not), that pg_cron is installed (without it the migration registers no job and a
// checkpoint is never expired for a person who does not come back), and that no target object exists. "after" proves each
// function is exactly its source (derived from the pinned bytes, not restated) with exactly the reviewed EXECUTE ACL, the
// columns and CHECKs and triggers exactly as reviewed, exactly one active expiry job with this schedule and command in this
// database for this owner, and that nothing else moved: every other public function, the sessions table ACL, every other
// sessions column and trigger, and the content-free retention pins are as the before receipt recorded them.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { CLOSED_TAB_CHECKPOINT_MIGRATION, EXACT_MIGRATION_ALLOWLIST, resolveExactMigrationConfig } from './exactMigrationGate.mjs';

export const CLOSED_TAB_CHECKPOINT_VERSION = CLOSED_TAB_CHECKPOINT_MIGRATION.version;
// C1 (the retention pins), #1835 (the "Save my practice" choice the checkpoint requires), #1900, #2079 and #2090
// (complete_session_v2, which saves the take, and the take lease) and #2062 (the one-instance fence the ON rule reads).
const REQUIRED_APPLIED = Object.freeze(['20261025021046', '20261117105700', '20261205030000', '20261205160000', '20261207140000',
  '20261203180000']);
// The exact gate's must-remain-pending hold for this target.
const MUST_REMAIN_PENDING = Object.freeze(['20261112130000']);
const API_ROLES = Object.freeze(['anon', 'authenticated', 'service_role']);
const OWNER = 'postgres';
/** Each new function's argument types (as pg_catalog.oidvectortypes prints them) and the API roles that may EXECUTE it. */
export const CLOSED_TAB_FUNCTIONS = Object.freeze([
  Object.freeze({ name: '_ss_take_checkpoint_ends_with_take_j5c', args: '', execute: [] }),
  Object.freeze({ name: '_ss_take_checkpoint_kept_until_j5c',
    args: 'timestamp with time zone, timestamp with time zone, timestamp with time zone', execute: [] }),
  Object.freeze({ name: '_ss_take_checkpoint_not_inserted_j5c', args: '', execute: [] }),
  Object.freeze({ name: '_ss_take_checkpoint_on_displacement_j5c', args: '', execute: [] }),
  // The CHECKs evaluate it as the writing role, so both roles that write sessions keep it.
  Object.freeze({ name: '_ss_take_checkpoint_ok_j5c', args: 'jsonb', execute: ['authenticated', 'service_role'] }),
  Object.freeze({ name: 'checkpoint_session', args: 'uuid, jsonb', execute: ['authenticated'] }),
  Object.freeze({ name: 'expire_take_checkpoints_j5c', args: '', execute: [] }),
  Object.freeze({ name: 'settle_closed_tab_takes', args: 'uuid[]', execute: ['authenticated'] }),
]);
const FUNCTION_NAMES = CLOSED_TAB_FUNCTIONS.map(fn => fn.name);
/** The three new sessions columns: nullable, no default, and no column grant of their own. */
export const CLOSED_TAB_COLUMNS = Object.freeze([['interrupted_metrics', 'jsonb'], ['take_checkpoint', 'jsonb'],
  ['take_checkpoint_instance', 'uuid']]);
const COLUMN_NAMES = CLOSED_TAB_COLUMNS.map(([name]) => name);
// pg_get_constraintdef / pg_get_triggerdef as PostgreSQL prints them with search_path=pg_catalog. Compared after dropping
// whitespace, parentheses and the schema qualifier, the only parts a server version or session setting may print otherwise.
export const CLOSED_TAB_CONSTRAINTS = Object.freeze({
  sessions_interrupted_metrics_j5c: "CHECK (((interrupted_metrics IS NULL) OR (COALESCE(((status = 'active'::text) OR ((status = "
    + "'failed'::text) AND (status_reason = 'tab_closed_saved_from_checkpoint'::text))), false) AND "
    + "public._ss_take_checkpoint_ok_j5c(interrupted_metrics))))",
  sessions_take_checkpoint_shape_j5c: 'CHECK (((take_checkpoint IS NULL) OR public._ss_take_checkpoint_ok_j5c(take_checkpoint)))',
});
export const CLOSED_TAB_TRIGGERS = Object.freeze({
  // BEFORE INSERT ON public.sessions FOR EACH ROW: 1 (row) + 2 (before) + 4 (insert).
  take_checkpoint_not_inserted_j5c: Object.freeze({ type: 7, function: '_ss_take_checkpoint_not_inserted_j5c',
    definition: 'CREATE TRIGGER take_checkpoint_not_inserted_j5c BEFORE INSERT ON public.sessions FOR EACH ROW WHEN (((new.take_checkpoint '
      + 'IS NOT NULL) OR (new.interrupted_metrics IS NOT NULL) OR (new.take_checkpoint_instance IS NOT NULL))) EXECUTE FUNCTION '
      + 'public._ss_take_checkpoint_not_inserted_j5c()' }),
  // BEFORE INSERT OR UPDATE ON public.sessions FOR EACH ROW: 1 + 2 + 4 + 16 (update).
  zz_take_checkpoint_ends_with_take_j5c: Object.freeze({ type: 23, function: '_ss_take_checkpoint_ends_with_take_j5c',
    definition: 'CREATE TRIGGER zz_take_checkpoint_ends_with_take_j5c BEFORE INSERT OR UPDATE ON public.sessions FOR EACH ROW WHEN '
      + "(((new.status IS DISTINCT FROM 'active'::text) AND ((new.take_checkpoint IS NOT NULL) OR (new.interrupted_metrics IS NOT NULL)))) "
      + 'EXECUTE FUNCTION public._ss_take_checkpoint_ends_with_take_j5c()' }),
  // BEFORE UPDATE OF recording_fenced_at ON public.sessions FOR EACH ROW: 1 + 2 + 16.
  zz_take_checkpoint_on_displacement_j5c: Object.freeze({ type: 19, function: '_ss_take_checkpoint_on_displacement_j5c',
    definition: 'CREATE TRIGGER zz_take_checkpoint_on_displacement_j5c BEFORE UPDATE OF recording_fenced_at ON public.sessions FOR EACH '
      + 'ROW WHEN (((old.recording_fenced_at IS NULL) AND (new.recording_fenced_at IS NOT NULL) AND (new.take_checkpoint IS NOT NULL))) '
      + 'EXECUTE FUNCTION public._ss_take_checkpoint_on_displacement_j5c()' }),
});
/** The one expiry job the migration registers through cron.schedule. */
export const CLOSED_TAB_CRON_JOB = Object.freeze({ jobname: 'j5c-take-checkpoint-expiry-v1', schedule: '*/5 * * * *',
  command: 'SELECT public.expire_take_checkpoints_j5c()' });

// Code-point order on name(args), so the database's collation never decides a comparison.
const byKey = (a, b) => { const x = `${a[0]}(${a[1]})`, y = `${b[0]}(${b[1]})`; return x < y ? -1 : x > y ? 1 : 0; };
const hash = (algorithm, value) => createHash(algorithm).update(value).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = reason => { throw new Error(`closed-tab checkpoint ${reason}`); };
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const list = values => values.map(literal).join(',');
/** Deparse text without the parts PostgreSQL may print otherwise: whitespace, parentheses and the public qualifier. */
export const normalizedDefinition = text => String(text).replace(/\bpublic\./g, '').replace(/[\s()]/g, '').toLowerCase();

const TYPES = Object.freeze({ uuid: 'uuid', 'uuid[]': 'uuid[]', jsonb: 'jsonb', timestamptz: 'timestamp with time zone',
  boolean: 'boolean', integer: 'integer', trigger: 'trigger' });
const typeOf = raw => TYPES[raw.trim().toLowerCase()] ?? fail(`source type outside the reviewed shape: ${raw.trim()}`);

/** The catalog row each CREATE FUNCTION in the pinned source must equal (its ACL is judged separately). */
export function closedTabSourceFunctions(source) {
  const pattern = /^CREATE OR REPLACE FUNCTION public\.([a-z_0-9]+)\s*\(([\s\S]*?)\)\s*RETURNS\s+([a-z]+)\s+([\s\S]*?)\bAS\s+(\$[a-z]*\$)([\s\S]*?)\5/gim;
  return [...source.matchAll(pattern)].map(match => {
    const args = match[2].trim() ? match[2].split(',').map(param => {
      const field = /^\s*[a-z_][a-z_0-9]*\s+([a-z]+(?:\[\])?)(?:\s+DEFAULT\s+[\s\S]+)?\s*$/i.exec(param);
      return field ? typeOf(field[1]) : fail('source parameter outside the reviewed shape');
    }).join(', ') : '';
    const header = match[4];
    const language = /\bLANGUAGE\s+(sql|plpgsql)\b/i.exec(header)?.[1]?.toLowerCase() ?? fail('source language missing');
    const searchPath = /\bSET\s+search_path\s*=\s*([a-z_]+(?:\s*,\s*[a-z_]+)*)/i.exec(header)?.[1];
    if (!searchPath) fail('source function without a pinned search_path');
    return [match[1].toLowerCase(), args, hash('md5', match[6]), /\bSECURITY\s+DEFINER\b/i.test(header),
      [`search_path=${searchPath.split(/\s*,\s*/).join(', ')}`], language,
      /\bIMMUTABLE\b/i.test(header) ? 'i' : /\bSTABLE\b/i.test(header) ? 's' : 'v', typeOf(match[3]), OWNER];
  }).sort(byKey);
}

export function closedTabCheckpointContract(root, mode, version) {
  if (!['before', 'after'].includes(mode) || version !== CLOSED_TAB_CHECKPOINT_VERSION) fail('phase/target invalid');
  const pin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version);
  if (!pin || pin.classification !== 'staged' || pin.sha256 !== CLOSED_TAB_CHECKPOINT_MIGRATION.sha256) fail('target is not allowlisted');
  const path = join(root, 'backend/supabase/migrations', pin.file);
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) fail('source alias');
  const source = readFileSync(path, 'utf8');
  if (hash('sha256', source) !== pin.sha256) fail('source mismatch');
  const functions = closedTabSourceFunctions(source);
  if (!same(functions.map(fn => [fn[0], fn[1]]), CLOSED_TAB_FUNCTIONS.map(fn => [fn.name, fn.args]).sort(byKey))) {
    fail('source function shape mismatch');
  }
  // The job, triggers and constraints the expectation names are the ones the pinned source creates.
  const job = CLOSED_TAB_CRON_JOB;
  if (!source.includes(`cron.schedule(${literal(job.jobname)}, ${literal(job.schedule)},`) || !source.includes(literal(job.command))) {
    fail('source cron job differs from the expectation');
  }
  for (const name of [...Object.keys(CLOSED_TAB_TRIGGERS), ...Object.keys(CLOSED_TAB_CONSTRAINTS)]) {
    if (!source.includes(`CREATE TRIGGER ${name}\n`) && !source.includes(`ADD CONSTRAINT ${name}\n`)) fail(`source does not create ${name}`);
  }
  const required = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version }).requiredAppliedVersions;
  for (const prior of REQUIRED_APPLIED) if (!required.includes(prior)) fail('predecessor is not required by the exact gate');
  return { mode, version, targetSha256: pin.sha256, functions };
}

/** The catalog snapshot: one JSON row. The cron job rows are a second read (closedTabCronQuery), made only when pg_cron is there. */
export function closedTabCheckpointSnapshotQuery() {
  const versions = list([...REQUIRED_APPLIED, ...MUST_REMAIN_PENDING, CLOSED_TAB_CHECKPOINT_VERSION]);
  const names = list(FUNCTION_NAMES);
  const triggers = list(Object.keys(CLOSED_TAB_TRIGGERS));
  const constraints = list(Object.keys(CLOSED_TAB_CONSTRAINTS));
  const columns = list(COLUMN_NAMES);
  const roles = `ARRAY[${list(API_ROLES)}]`;
  const sessions = "'public.sessions'::regclass";
  return `SELECT json_build_object(
    'ledger', (SELECT COALESCE(json_agg(version ORDER BY version),'[]'::json)
      FROM supabase_migrations.schema_migrations WHERE version IN (${versions})),
    'functions', (SELECT COALESCE(json_agg(json_build_array(
        json_build_array(p.proname, pg_catalog.oidvectortypes(p.proargtypes), md5(p.prosrc), p.prosecdef, p.proconfig, l.lanname,
          p.provolatile, pg_get_function_result(p.oid), pg_get_userbyid(p.proowner)),
        (SELECT COALESCE(json_agg(g ORDER BY g),'[]'::json) FROM (SELECT DISTINCT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS g
          FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type='EXECUTE'
            AND (a.grantee=0 OR pg_get_userbyid(a.grantee) IN (${list(API_ROLES)}))) x),
        ARRAY(SELECT has_function_privilege(r, p.oid, 'EXECUTE') FROM unnest(${roles}) AS r))
        ORDER BY p.proname, pg_catalog.oidvectortypes(p.proargtypes)),'[]'::json)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
      WHERE n.nspname='public' AND p.proname IN (${names})),
    'otherFunctions', (SELECT COALESCE(json_agg(json_build_array(p.proname, pg_catalog.oidvectortypes(p.proargtypes), md5(p.prosrc),
        p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner), COALESCE(p.proacl::text, ''))
        ORDER BY p.proname, pg_catalog.oidvectortypes(p.proargtypes)),'[]'::json)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname NOT IN (${names})),
    'columns', (SELECT COALESCE(json_agg(json_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.atthasdef,
        COALESCE(a.attacl::text, ''), has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE')) ORDER BY a.attname),'[]'::json)
      FROM pg_attribute a WHERE a.attrelid=${sessions} AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN (${columns})),
    'otherColumns', (SELECT COALESCE(json_agg(json_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.atthasdef,
        COALESCE(a.attacl::text, '')) ORDER BY a.attnum),'[]'::json)
      FROM pg_attribute a WHERE a.attrelid=${sessions} AND a.attnum>0 AND NOT a.attisdropped AND a.attname NOT IN (${columns})),
    'sessionsAcl', (SELECT COALESCE(c.relacl::text, '') FROM pg_class c WHERE c.oid=${sessions}),
    'constraints', (SELECT COALESCE(json_agg(json_build_array(k.conname, k.contype::text, k.convalidated, pg_get_constraintdef(k.oid))
        ORDER BY k.conname),'[]'::json)
      FROM pg_constraint k WHERE k.conrelid=${sessions} AND (k.conname IN (${constraints}) OR EXISTS (
        SELECT 1 FROM unnest(k.conkey) c(n) JOIN pg_attribute ka ON ka.attrelid=k.conrelid AND ka.attnum=c.n WHERE ka.attname IN (${columns})))),
    'triggers', (SELECT COALESCE(json_agg(json_build_array(rn.nspname||'.'||rc.relname, t.tgname, t.tgtype, t.tgenabled::text, p.proname,
        pg_get_triggerdef(t.oid, false)) ORDER BY t.tgname),'[]'::json)
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_class rc ON rc.oid=t.tgrelid JOIN pg_namespace rn ON rn.oid=rc.relnamespace
      WHERE NOT t.tgisinternal AND (t.tgname IN (${triggers}) OR p.proname IN (${names}))),
    'otherSessionsTriggers', (SELECT COALESCE(json_agg(json_build_array(t.tgname, t.tgtype, t.tgenabled::text, p.proname) ORDER BY t.tgname),'[]'::json)
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid=${sessions} AND NOT t.tgisinternal AND t.tgname NOT IN (${triggers}) AND p.proname NOT IN (${names})),
    'retentionCompatible', public.retention_content_free_compatible(),
    'cron', json_build_object('extension', EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname='pg_cron'),
      'schedule', pg_catalog.to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL,
      'jobTable', pg_catalog.to_regclass('cron.job') IS NOT NULL,
      'database', current_database(), 'user', current_user))::text;`;
}

/** Every cron job that is this one by name or runs the expiry, whatever its name. */
export function closedTabCronQuery() {
  return `SELECT COALESCE(json_agg(json_build_array(j.jobname, j.schedule, j.command, j.database, j.username, j.active) ORDER BY j.jobid),'[]'::json)::text
    FROM cron.job j WHERE j.jobname=${literal(CLOSED_TAB_CRON_JOB.jobname)} OR j.command LIKE '%expire_take_checkpoints_j5c%';`;
}

const keyOf = row => `${row[0]}(${row[1]})`;

export function assertClosedTabCheckpointSnapshot(contract, snapshot, before) {
  const lists = ['ledger', 'functions', 'otherFunctions', 'columns', 'otherColumns', 'constraints', 'triggers', 'otherSessionsTriggers'];
  if (!snapshot || lists.some(key => !Array.isArray(snapshot[key])) || typeof snapshot.sessionsAcl !== 'string' || !snapshot.cron) {
    fail('snapshot incomplete');
  }
  const applied = new Set(snapshot.ledger);
  for (const version of REQUIRED_APPLIED) if (!applied.has(version)) fail(`prerequisite not applied: ${version}`);
  for (const version of MUST_REMAIN_PENDING) if (applied.has(version)) fail(`withheld migration applied: ${version}`);
  const after = contract.mode === 'after';
  if (applied.has(contract.version) !== after) fail('ledger does not match the phase');
  if (snapshot.retentionCompatible !== true) fail('content-free retention pins do not hold');
  // Without Supabase Cron the migration registers no job, and a checkpoint would outlive its keep for anyone who never returns.
  const { cron } = snapshot;
  if (cron.extension !== true || cron.schedule !== true || cron.jobTable !== true || !Array.isArray(cron.jobs)) {
    fail('Supabase Cron (pg_cron) is not installed, so the expiry job cannot be registered');
  }
  if (!after) {
    const present = [...snapshot.functions.map(([row]) => keyOf(row)), ...snapshot.columns.map(([name]) => name),
      ...snapshot.constraints.map(([name]) => name), ...snapshot.triggers.map(row => row[1]), ...cron.jobs.map(([name]) => name)];
    if (present.length) fail(`target objects already present: ${present.slice(0, 5).join(',')}`);
    return { mode: 'before', version: contract.version, target: 'absent', cron: 'installed' };
  }
  if (!before) fail('before receipt missing');
  // Functions: each exactly its pinned source, and exactly the reviewed EXECUTE ACL, declared and effective.
  const rows = snapshot.functions.map(([row]) => row).sort(byKey);
  if (!same(rows, contract.functions)) fail('function catalog differs from the J5.c source');
  for (const [row, acl, effective] of snapshot.functions) {
    const expected = CLOSED_TAB_FUNCTIONS.find(fn => fn.name === row[0]);
    if (!same(acl, expected.execute) || !same(effective, API_ROLES.map(role => expected.execute.includes(role)))) {
      fail(`function ACL differs: ${keyOf(row)}`);
    }
  }
  if (!same(snapshot.columns, CLOSED_TAB_COLUMNS.map(([name, type]) => [name, type, false, false, '', false]))) {
    fail('column catalog differs (type, nullability, default, a column grant, or a client UPDATE)');
  }
  const constraints = snapshot.constraints.map(([name, type, validated, definition]) => [name, type, validated, normalizedDefinition(definition)]);
  if (!same(constraints, Object.entries(CLOSED_TAB_CONSTRAINTS).map(([name, definition]) => [name, 'c', true, normalizedDefinition(definition)]))) {
    fail('constraint catalog differs (definition, or not validated)');
  }
  const triggers = snapshot.triggers.map(([table, name, type, enabled, fn, definition]) => [table, name, type, enabled, fn, normalizedDefinition(definition)]);
  if (!same(triggers, Object.entries(CLOSED_TAB_TRIGGERS).map(([name, t]) => ['public.sessions', name, t.type, 'O', t.function,
    normalizedDefinition(t.definition)]))) fail('trigger catalog differs (definition, or not enabled)');
  const job = CLOSED_TAB_CRON_JOB;
  if (!same(cron.jobs, [[job.jobname, job.schedule, job.command, cron.database, cron.user, true]])) {
    fail('expiry job differs: exactly one active job with this schedule and command, in this database for this owner');
  }
  // Nothing else moved.
  for (const key of ['otherFunctions', 'otherColumns', 'sessionsAcl', 'otherSessionsTriggers']) {
    if (!same(snapshot[key], before[key])) fail(`changed outside the migration: ${key}`);
  }
  if (!same([cron.database, cron.user], [before.cron.database, before.cron.user])) fail('before and after read another database or role');
  return { mode: 'after', version: contract.version, target: 'exact', functions: rows.length, triggers: triggers.length,
    columns: snapshot.columns.length, cronJob: 'active' };
}
