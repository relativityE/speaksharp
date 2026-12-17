// Exact, content-free catalog attestation for #1900 / J1.e (20261205030000). SELECT-only: it reads the migration ledger and
// pg_proc, and calls the read-only retention_content_free_compatible() (as the C1 checker does). It never invokes a save,
// coaching or usage RPC, reads an account, session or coaching row, or writes.
//
// The migration adds two owner-only helpers (_ss_take_admitted_in_trial_1900, _ss_product_access_at_clock_1900; no API role
// may execute either) and replaces update_user_usage, persist_account_coaching_with_consent_v1 and complete_session_v2 with
// CREATE OR REPLACE, which keeps each one's owner and ACL. "before" proves the predecessor ledger, that neither helper exists,
// and that each replaced function is exactly its newest predecessor source (derived, not restated: the newest migration the
// exact gate requires before this one that defines it). "after" proves all five functions are exactly their #1900 sources, the
// helpers are closed to every API role, each replaced function's EXECUTE ACL is unchanged from the before receipt, and the
// content-free retention pins (complete_session_v2's re-pinned by this migration) still hold.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { functionDefinitions } from './c1MigrationPostflight.mjs';
import { EXACT_MIGRATION_ALLOWLIST, resolveExactMigrationConfig, TAKE_CROSSES_EXPIRY_MIGRATION } from './exactMigrationGate.mjs';

export const TAKE_CROSSES_EXPIRY_VERSION = TAKE_CROSSES_EXPIRY_MIGRATION.version;
// The sources whose objects this migration calls or replaces: update_user_usage (newest definition 20260812041500), the C1
// complete_session_v2 and retention pins (20261025021046), the canonical account_has_product_access (#1863, 20261114170000)
// and the coaching persist wrapper (#1835, 20261117105700).
const REQUIRED_APPLIED = Object.freeze(['20260812041500', '20261025021046', '20261114170000', '20261117105700']);
// The exact gate's must-remain-pending hold for this target.
const MUST_REMAIN_PENDING = Object.freeze(['20261112130000']);
export const TAKE_CROSSES_EXPIRY_HELPERS = Object.freeze(['public._ss_take_admitted_in_trial_1900(uuid,uuid)',
  'public._ss_product_access_at_clock_1900(uuid)']);
export const TAKE_CROSSES_EXPIRY_REPLACED = Object.freeze(['public.update_user_usage(integer,text,uuid)',
  'public.persist_account_coaching_with_consent_v1(uuid,boolean,uuid,uuid,jsonb,text,text,text,date,integer,integer,integer)',
  'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)']);
const API_ROLES = Object.freeze(['anon', 'authenticated', 'service_role']);
const OWNER = 'postgres';
const hash = (algorithm, value) => createHash(algorithm).update(value).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = reason => { throw new Error(`take crosses expiry ${reason}`); };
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

export function takeCrossesExpiryContract(root, mode, version) {
  if (!['before', 'after'].includes(mode) || version !== TAKE_CROSSES_EXPIRY_VERSION) fail('phase/target invalid');
  const pin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version);
  if (!pin || pin.classification !== 'staged') fail('target is not allowlisted');
  const defined = functionDefinitions(exactFile(root, pin, 'target'));
  const pick = signature => {
    const found = defined.filter(fn => fn.signature === signature);
    if (found.length !== 1) fail('source function shape mismatch');
    return found[0];
  };
  const helpers = TAKE_CROSSES_EXPIRY_HELPERS.map(pick);
  const replaced = TAKE_CROSSES_EXPIRY_REPLACED.map(pick);
  if (defined.length !== helpers.length + replaced.length) fail('source function shape mismatch');
  // Each replaced function's predecessor: the newest migration the exact gate requires before this one that defines it.
  const required = resolveExactMigrationConfig({ SELECTED_TARGET_VERSION: version }).requiredAppliedVersions;
  for (const version of REQUIRED_APPLIED) if (!required.includes(version)) fail('predecessor is not required by the exact gate');
  const predecessors = TAKE_CROSSES_EXPIRY_REPLACED.map(signature => {
    for (const prior of [...required].sort().reverse()) {
      const priorPin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === prior);
      if (!priorPin) continue;
      const found = functionDefinitions(exactFile(root, priorPin, 'predecessor')).filter(fn => fn.signature === signature);
      if (found.length === 1) return { version: prior, fn: found[0] };
      if (found.length > 1) fail('predecessor source function shape mismatch');
    }
    return fail('predecessor source function absent');
  });
  if (!same(predecessors.map(p => p.version).filter(v => !REQUIRED_APPLIED.includes(v)), [])) fail('predecessor outside the required ledger');
  return { mode, version, targetSha256: pin.sha256, helpers: helpers.map(shape), replaced: replaced.map(shape),
    predecessors: predecessors.map(p => shape(p.fn)), predecessorVersions: predecessors.map(p => p.version) };
}

/** One JSON row: the ledger slice, every overload of the five function names, and the retention compatibility check. */
export function takeCrossesExpirySnapshotQuery() {
  const literal = value => `'${String(value).replaceAll("'", "''")}'`;
  const versions = [...REQUIRED_APPLIED, ...MUST_REMAIN_PENDING, TAKE_CROSSES_EXPIRY_VERSION].map(literal).join(',');
  const names = [...TAKE_CROSSES_EXPIRY_HELPERS, ...TAKE_CROSSES_EXPIRY_REPLACED].map(nameOf).map(literal).join(',');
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

const TARGETS = [...TAKE_CROSSES_EXPIRY_HELPERS, ...TAKE_CROSSES_EXPIRY_REPLACED].map(signature => `${nameOf(signature)}(${argsOf(signature)})`);
const keyOf = row => `${row[0]}(${row[1]})`;
/** The replaced functions' EXECUTE ACLs and effective API access, keyed by signature, from a snapshot. */
const accessOf = snapshot => Object.fromEntries(snapshot.functions
  .filter(([row]) => TAKE_CROSSES_EXPIRY_REPLACED.some(signature => `${nameOf(signature)}(${argsOf(signature)})` === keyOf(row)))
  .map(([row, acl, effective]) => [keyOf(row), [acl, effective]]));
/** Every other overload of the five names (e.g. the legacy update_user_usage(integer)): untouched by the migration. */
const othersOf = snapshot => snapshot.functions.filter(([row]) => !TARGETS.includes(keyOf(row)));

export function assertTakeCrossesExpirySnapshot(contract, snapshot, before) {
  if (!snapshot || !Array.isArray(snapshot.ledger) || !Array.isArray(snapshot.functions)) fail('snapshot incomplete');
  const applied = new Set(snapshot.ledger);
  for (const version of REQUIRED_APPLIED) if (!applied.has(version)) fail(`prerequisite not applied: ${version}`);
  for (const version of MUST_REMAIN_PENDING) if (applied.has(version)) fail(`withheld migration applied: ${version}`);
  const after = contract.mode === 'after';
  if (applied.has(contract.version) !== after) fail('ledger does not match the phase');
  if (snapshot.retentionCompatible !== true) fail('content-free retention pins do not hold');
  const rows = snapshot.functions.map(([row]) => row).filter(row => TARGETS.includes(keyOf(row)));
  // No other overload may carry a helper's name, in either phase.
  const helperNames = contract.helpers.map(row => row[0]);
  if (othersOf(snapshot).some(([row]) => helperNames.includes(row[0]))) fail('function catalog differs: stray helper overload');
  // Each target signature exactly once, exactly as its source (the predecessor's before, #1900's after).
  const expectedRows = after ? [...contract.helpers, ...contract.replaced] : contract.predecessors;
  const byKey = (a, b) => keyOf(a).localeCompare(keyOf(b), 'en');
  if (!same([...rows].sort(byKey), [...expectedRows].sort(byKey))) {
    if (!after && rows.some(row => helperNames.includes(row[0]))) fail('target helper already present');
    fail(after ? 'function catalog differs from the #1900 source' : 'function catalog differs from its predecessor source');
  }
  if (!after) return { mode: 'before', version: contract.version, target: 'absent', predecessors: contract.predecessorVersions };
  // No API role may execute either helper, whatever else the catalog says; only the owner holds EXECUTE.
  for (const [row, acl, effective] of snapshot.functions) {
    if (contract.helpers.some(helper => helper[0] === row[0])
      && (!same(acl, [`${OWNER}:${OWNER}:false`]) || !same(effective, [false, false, false]))) {
      fail(`helper executable by an API role: ${row[0]}`);
    }
  }
  if (!before) fail('before receipt missing');
  if (!same(accessOf(snapshot), accessOf(before))) fail('replaced function ACL changed');
  if (!same(othersOf(snapshot), othersOf(before))) fail('function catalog differs: another overload changed');
  return { mode: 'after', version: contract.version, target: 'exact', functions: rows.length };
}
