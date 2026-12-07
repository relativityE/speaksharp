// Exact, content-free catalog attestation for #2090 (20261207140000). SELECT-only: it reads the migration ledger and pg_proc,
// and calls the read-only retention_content_free_compatible() (as the C1 checker does). It never invokes a save or usage RPC,
// reads an account or session row, or writes.
//
// The migration replaces complete_session_v2 with CREATE OR REPLACE, which keeps its owner and ACL, and re-pins its retention
// pin. Nothing else is created, altered or granted. "before" proves the predecessor ledger (#1900 and #2079 applied, this
// migration not) and that the function is exactly its newest predecessor source (derived, not restated: the newest migration
// the exact gate requires before this one that defines it, which is #1900). "after" proves the function is exactly its #2090
// source, its EXECUTE ACL and effective API access are unchanged from the before receipt, every other overload of the name is
// unchanged, and the content-free retention pins still hold.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { functionDefinitions } from './c1MigrationPostflight.mjs';
import { AT_CAP_FIRST_COMPLETION_MIGRATION, EXACT_MIGRATION_ALLOWLIST, resolveExactMigrationConfig } from './exactMigrationGate.mjs';

export const AT_CAP_FIRST_COMPLETION_VERSION = AT_CAP_FIRST_COMPLETION_MIGRATION.version;
// The C1 source of complete_session_v2 and its retention pins (20261025021046), #1900 (20261205030000), whose complete_session_v2
// this replaces, and #2079 (20261205160000), directly before it in the exact gate and required by it.
const REQUIRED_APPLIED = Object.freeze(['20261025021046', '20261205030000', '20261205160000']);
// The exact gate's must-remain-pending hold for this target.
const MUST_REMAIN_PENDING = Object.freeze(['20261112130000']);
export const AT_CAP_FIRST_COMPLETION_REPLACED = Object.freeze([
  'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)']);
const API_ROLES = Object.freeze(['anon', 'authenticated', 'service_role']);
const OWNER = 'postgres';
const hash = (algorithm, value) => createHash(algorithm).update(value).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = reason => { throw new Error(`at-cap first completion ${reason}`); };
const nameOf = signature => signature.slice('public.'.length, signature.indexOf('('));
// pg_catalog.oidvectortypes() separates argument types with ", ".
const argsOf = signature => signature.slice(signature.indexOf('(') + 1, -1).split(',').join(', ');
/** The catalog row a source definition must equal (ACL and effective access are judged separately). */
const shape = fn => [nameOf(fn.signature), argsOf(fn.signature), fn.bodyMd5, fn.securityDefiner, fn.config, fn.language,
  fn.volatility, fn.returns, OWNER];

function exactFile(root, pin, label) {
  const path = join(root, 'backend/supabase/migrations', pin.file);
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) fail(`${label} source alias`);
  const source = readFileSync(path, 'utf8');
  if (hash('sha256', source) !== pin.sha256) fail(`${label} source mismatch`);
  return source;
}

export function atCapFirstCompletionContract(root, mode, version) {
  if (!['before', 'after'].includes(mode) || version !== AT_CAP_FIRST_COMPLETION_VERSION) fail('phase/target invalid');
  const pin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version);
  if (!pin || pin.classification !== 'staged') fail('target is not allowlisted');
  const defined = functionDefinitions(exactFile(root, pin, 'target'));
  const replaced = AT_CAP_FIRST_COMPLETION_REPLACED.map(signature => {
    const found = defined.filter(fn => fn.signature === signature);
    if (found.length !== 1) fail('source function shape mismatch');
    return found[0];
  });
  if (defined.length !== replaced.length) fail('source function shape mismatch');
  // The predecessor: the newest migration the exact gate requires before this one that defines the function.
  const required = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version }).requiredAppliedVersions;
  for (const version of REQUIRED_APPLIED) if (!required.includes(version)) fail('predecessor is not required by the exact gate');
  const predecessors = AT_CAP_FIRST_COMPLETION_REPLACED.map(signature => {
    for (const prior of [...required].sort().reverse()) {
      const priorPin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === prior);
      if (!priorPin) continue;
      const found = functionDefinitions(exactFile(root, priorPin, 'predecessor')).filter(fn => fn.signature === signature);
      if (found.length === 1) return { version: prior, fn: found[0] };
      if (found.length > 1) fail('predecessor source function shape mismatch');
    }
    return fail('predecessor source function absent');
  });
  if (predecessors.some(p => !REQUIRED_APPLIED.includes(p.version))) fail('predecessor outside the required ledger');
  return { mode, version, targetSha256: pin.sha256, replaced: replaced.map(shape), predecessors: predecessors.map(p => shape(p.fn)),
    predecessorVersions: predecessors.map(p => p.version) };
}

/** One JSON row: the ledger slice, every overload of the replaced name, and the retention compatibility check. */
export function atCapFirstCompletionSnapshotQuery() {
  const literal = value => `'${String(value).replaceAll("'", "''")}'`;
  const versions = [...REQUIRED_APPLIED, ...MUST_REMAIN_PENDING, AT_CAP_FIRST_COMPLETION_VERSION].map(literal).join(',');
  const names = AT_CAP_FIRST_COMPLETION_REPLACED.map(nameOf).map(literal).join(',');
  const roles = `ARRAY[${API_ROLES.map(literal).join(',')}]`;
  return `SELECT json_build_object(
    'ledger', (SELECT COALESCE(json_agg(version ORDER BY version),'[]'::json)
      FROM supabase_migrations.schema_migrations WHERE version IN (${versions})),
    'functions', (SELECT COALESCE(json_agg(json_build_array(
        json_build_array(p.proname, pg_catalog.oidvectortypes(p.proargtypes), md5(p.prosrc), p.prosecdef, p.proconfig, l.lanname,
          p.provolatile, pg_get_function_result(p.oid), pg_get_userbyid(p.proowner)),
        (SELECT COALESCE(json_agg(CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END||':'||pg_get_userbyid(a.grantor)||':'||a.is_grantable::text
          ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, pg_get_userbyid(a.grantor), a.is_grantable),'[]'::json)
          FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type='EXECUTE'),
        ARRAY(SELECT has_function_privilege(r, p.oid, 'EXECUTE') FROM unnest(${roles}) AS x(r)))
        ORDER BY p.proname, pg_catalog.oidvectortypes(p.proargtypes)),'[]'::json)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
      WHERE n.nspname='public' AND p.proname IN (${names})),
    'retentionCompatible', public.retention_content_free_compatible())::text;`;
}

const TARGETS = AT_CAP_FIRST_COMPLETION_REPLACED.map(signature => `${nameOf(signature)}(${argsOf(signature)})`);
const keyOf = row => `${row[0]}(${row[1]})`;
/** The replaced function's EXECUTE ACL and effective API access, keyed by signature, from a snapshot. */
const accessOf = snapshot => Object.fromEntries(snapshot.functions.filter(([row]) => TARGETS.includes(keyOf(row)))
  .map(([row, acl, effective]) => [keyOf(row), [acl, effective]]));
/** Every other overload of the name: untouched by the migration. */
const othersOf = snapshot => snapshot.functions.filter(([row]) => !TARGETS.includes(keyOf(row)));

export function assertAtCapFirstCompletionSnapshot(contract, snapshot, before) {
  if (!snapshot || !Array.isArray(snapshot.ledger) || !Array.isArray(snapshot.functions)) fail('snapshot incomplete');
  const applied = new Set(snapshot.ledger);
  for (const version of REQUIRED_APPLIED) if (!applied.has(version)) fail(`prerequisite not applied: ${version}`);
  for (const version of MUST_REMAIN_PENDING) if (applied.has(version)) fail(`withheld migration applied: ${version}`);
  const after = contract.mode === 'after';
  if (applied.has(contract.version) !== after) fail('ledger does not match the phase');
  if (snapshot.retentionCompatible !== true) fail('content-free retention pins do not hold');
  const rows = snapshot.functions.map(([row]) => row).filter(row => TARGETS.includes(keyOf(row)));
  // The target signature exactly once, exactly as its source (the predecessor's before, #2090's after).
  const expectedRows = after ? contract.replaced : contract.predecessors;
  if (!same(rows, expectedRows)) {
    fail(after ? 'function catalog differs from the #2090 source' : 'function catalog differs from its predecessor source');
  }
  if (!after) return { mode: 'before', version: contract.version, target: 'absent', predecessors: contract.predecessorVersions };
  if (!before) fail('before receipt missing');
  if (!same(accessOf(snapshot), accessOf(before))) fail('replaced function ACL changed');
  if (!same(othersOf(snapshot), othersOf(before))) fail('function catalog differs: another overload changed');
  return { mode: 'after', version: contract.version, target: 'exact', functions: rows.length };
}
