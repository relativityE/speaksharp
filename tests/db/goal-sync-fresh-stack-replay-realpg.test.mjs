// #29 on a fresh disposable stack (nightly run 51690450753, sandbox-deletion: GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT).
// Native PostgreSQL replay of the real migration chain in its CLI order, on a fixture that grants what a fresh local
// Supabase stack's public-schema API defaults grant (full table rights for anon and authenticated, as the stack gave
// user_goals). Review, 25 Dec: the unnormalized fixture must refuse; the reviewed disposable baseline must permit the
// UNCHANGED #29 and every later migration. The guard and the installed migration are never changed here.
// The fixture's grants are this repo's model of the stack's defaults, not the stack itself.
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import test from 'node:test';

const DIR = 'backend/supabase/migrations';
const GOAL_29 = '20261224025117_goal_sync_weekly_column_grant_29.sql';
const BASELINE = 'scripts/goal-sync-test-baseline.sql';
const PREFLIGHT = 'scripts/goal-sync-db-preflight.sql';
const POSTFLIGHT = 'scripts/goal-sync-db-postflight.sql';
const PREFLIGHT_PASS = 'goal-sync-preflight=pass; existing RLS and no end-user grants verified';
const CONTRACT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
// The CLI's own ledger (two operational migrations read it), recorded after each file as `supabase start` does.
const LEDGER = 'CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, statements text[], name text);';
// A fresh local stack's public-schema API defaults, applied before any migration (the stack's database is created that way).
const STACK_DEFAULTS = `GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;`;
// Every ACL in the database, to prove the baseline changes user_goals' anon/authenticated rights and nothing else.
const ACLS = `SELECT 'rel:'||c.oid::regclass||':'||coalesce(c.relacl::text,'-') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
UNION ALL SELECT 'col:'||a.attrelid::regclass||'.'||a.attname||':'||a.attacl::text FROM pg_attribute a WHERE a.attacl IS NOT NULL
UNION ALL SELECT 'fn:'||p.oid::regprocedure||':'||coalesce(p.proacl::text,'-') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema')
UNION ALL SELECT 'ns:'||nspname||':'||coalesce(nspacl::text,'-') FROM pg_namespace ORDER BY 1`;

// Migration that takes the API roles' own EXECUTE off the service-only RPCs.
const SERVICE_ONLY = '20261229210000_service_only_rpc_grants.sql';
const SERVICE_ONLY_RPCS = [
  'attest_session_engine_v1(uuid,jsonb)',
  'bind_attribution_intent_v1(uuid,text)',
  'issue_attribution_intent_v1(uuid,text,text,text,integer)',
  'process_stripe_webhook_event(text,text,text,uuid,text)',
  'process_stripe_webhook_event(text,text,text,uuid,text,text)',
  'resolve_session_unattributed_v1(uuid,text)',
  'transcript_retention_preflight(text,uuid,text)',
];
// Every SECURITY DEFINER function a role may call through the Data API. Trigger functions are left out: they cannot be called.
const DEFINERS = role => `SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prosecdef AND p.prorettype<>'trigger'::regtype AND has_function_privilege('${role}',p.oid,'EXECUTE')
  ORDER BY p.oid::regprocedure::text COLLATE "C"`;
// The reviewed allow-list. A new SECURITY DEFINER function left on Supabase's defaults fails here until it is revoked, or
// listed because it checks its caller itself.
// transcript_retention_is_active() takes no input and returns only whether the retention setting is on.
const SIGNED_OUT_DEFINERS = ['transcript_retention_is_active()'];
// Each acts only for auth.uid(), directly or through the function it calls, or returns only an on/off setting.
const SIGNED_IN_DEFINERS = [
  'abandon_recording_start_v1(uuid)',
  'account_closure_pending_status()',
  'acquire_recording_lease(uuid,text,boolean)',
  'advance_recommendation_attempt(uuid,text,uuid,uuid)',
  'check_app_instance(uuid)',
  'check_usage_limit()',
  'checkpoint_session(uuid,jsonb)',
  'close_app_instance(uuid)',
  'complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)',
  'consume_ai_suggestion_quota(integer)',
  'consume_ai_suggestion_quota_once_v1(uuid,uuid,integer)',
  'consume_formatter_quota(integer)',
  'create_session_and_update_usage(jsonb,text,uuid,text,text,text)',
  'current_account_has_product_access()',
  'discard_unsaved_recordings_for_closure_v1()',
  'get_analytics_summary(uuid)',
  'get_attribution_authority_v1(uuid)',
  'get_progress_obligations(integer,timestamp with time zone,uuid)',
  'get_session_engine_class_v1(uuid)',
  'handoff_app_instance(uuid,uuid)',
  'has_objective_capability()',
  'heartbeat_recording_lease(uuid)',
  'heartbeat_session(uuid,integer)',
  'issue_objective_brief_v1(uuid,text,integer,text,jsonb)',
  'issue_objective_project_v1(text)',
  'objective_dispute_action_v1(uuid)',
  'objective_finalize_evidence_v1(uuid,jsonb)',
  'objective_select_action_v1(uuid)',
  'objective_start_session_v1(uuid,uuid,uuid,text,text,text)',
  'open_app_instance(uuid)',
  'record_progress_evaluation(uuid)',
  'record_progress_recommendation(uuid,text,text,double precision,text,text)',
  'record_recommendation_attempt(uuid)',
  'register_practice_again_take_v1(uuid,uuid)',
  'release_app_instance(uuid)',
  'release_recording_lease(uuid)',
  'remove_saved_transcript_v1(uuid)',
  'renew_app_instance(uuid)',
  'retention_content_free_compatible()',
  'set_user_timezone(text)',
  'settle_closed_tab_takes(uuid[])',
  'transcript_retention_is_active()',
  'update_user_usage(integer)',
  'update_user_usage(integer,text,uuid)',
];

function toolchain() {
  for (const directory of [...(process.env.PATH ?? '').split(delimiter), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/18/bin']) {
    if (!isAbsolute(directory)) continue;
    try {
      return Object.fromEntries(['initdb', 'pg_ctl', 'psql'].map(name => {
        const file = realpathSync(join(directory, name)); accessSync(file, constants.X_OK); return [name, file];
      }));
    } catch { /* only a complete installed toolchain */ }
  }
  return null;
}

test('#29 on a fresh disposable stack: refused unnormalized, applied unchanged on the reviewed test baseline', async t => {
  const bin = toolchain();
  assert.ok(bin, 'NOT RUN: installed local PostgreSQL initdb/pg_ctl/psql toolchain unavailable');
  // Supabase applies every <digits>_name.sql file in file-name order; files without a leading version are not migrations.
  const files = readdirSync(DIR).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
  const at = files.indexOf(GOAL_29);
  assert.ok(at > 0, '#29 is in the chain');
  const before = files.slice(0, at), after = files.slice(at + 1);
  const root = mkdtempSync(join(tmpdir(), 'goal29-replay-')), data = join(root, 'data'), socket = join(root, 'sock');
  execFileSync('mkdir', ['-p', socket]);
  const env = { ...process.env, PGUSER: 'postgres', PGHOST: socket, PGPORT: '5432' };
  const psql = (db, args, input) => spawnSync(bin.psql, ['-X', '-qtA', '-v', 'ON_ERROR_STOP=1', '-d', db, ...args], { env, encoding: 'utf8', input });
  const ok = (db, args, input) => { const r = psql(db, args, input); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const apply = (db, file) => { const r = psql(db, ['-f', resolve(file)]); if (r.status === 0) ok(db, ['-c', `INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('${file.split('/').pop().split('_')[0]}','${file.split('/').pop()}')`]); return r; };
  const refusal = r => (r.stderr.match(/ERROR:\s+(GOAL_SYNC_[A-Z_]+)/) ?? [])[1] ?? (r.status === 0 ? 'applied' : `other: ${r.stderr.trim().split('\n')[0]}`);
  const clone = name => { ok('postgres', ['-c', `CREATE DATABASE ${name} TEMPLATE base`]); return name; };
  let started = false;
  try {
    execFileSync(bin.initdb, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'pg.log'), '-w', 'start', '-o', `-F -k ${socket} -h '' -p 5432`], { encoding: 'utf8' });
    started = true;
    ok('postgres', ['-c', 'CREATE DATABASE base']);
    writeFileSync(join(root, 'bootstrap.sql'), `${BOOTSTRAP}\n${LEDGER}\n${STACK_DEFAULTS}\n`);
    ok('base', ['-f', join(root, 'bootstrap.sql')]);
    for (const f of before) { const r = apply('base', `${DIR}/${f}`); assert.equal(r.status, 0, `${f}: ${r.stderr}`); }
    // The state a fresh stack reaches just before #29: user_goals carries the stack's API defaults. A table's full rights are
    // this server's own: PostgreSQL 17 added MAINTAIN ('m'), so they read arwdDxtm there and arwdDxt before (CI run 51712571341).
    const all = Number(ok('base', ['-c', 'SHOW server_version_num'])) >= 170000 ? 'arwdDxtm' : 'arwdDxt';
    const fresh = ok('base', ['-c', "SELECT relacl::text FROM pg_class WHERE oid='public.user_goals'::regclass"]);
    assert.match(fresh, new RegExp(`(^|[{,])anon=${all}/postgres([,}]|$)`));
    assert.match(fresh, new RegExp(`(^|[{,])authenticated=${all}/postgres([,}]|$)`));

    await t.test('unnormalized fresh stack: the unchanged preflight and #29 both refuse with the guard\'s own code', () => {
      const db = clone('unnormalized');
      assert.equal(refusal(psql(db, ['-f', resolve(PREFLIGHT)])), 'GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT');
      const acl = ok(db, ['-c', ACLS]);
      assert.equal(refusal(apply(db, `${DIR}/${GOAL_29}`)), 'GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT');
      assert.equal(ok(db, ['-c', ACLS]), acl, 'a refused #29 changes nothing');
    });

    await t.test('reviewed test baseline: only user_goals\' anon/authenticated rights change; preflight, unchanged #29, every later migration and postflight pass', () => {
      const db = clone('baseline');
      const aclBefore = ok(db, ['-c', ACLS]).split('\n');
      ok(db, ['-f', resolve(BASELINE)]);
      const aclAfter = ok(db, ['-c', ACLS]).split('\n');
      const changed = [...new Set([...aclBefore.filter(l => !aclAfter.includes(l)), ...aclAfter.filter(l => !aclBefore.includes(l))])];
      assert.deepEqual(changed.map(l => l.split(':').slice(0, 2).join(':')), ['rel:user_goals', 'rel:user_goals']);
      assert.equal(aclAfter.find(l => l.startsWith('rel:user_goals:')), `rel:user_goals:{postgres=${all}/postgres,service_role=${all}/postgres}`);
      assert.equal(ok(db, ['-f', resolve(PREFLIGHT)]).split('\n').at(-1), PREFLIGHT_PASS);
      assert.equal(refusal(apply(db, `${DIR}/${GOAL_29}`)), 'applied');
      for (const f of after) assert.equal(refusal(apply(db, `${DIR}/${f}`)), 'applied', f);
      assert.equal(psql(db, ['-f', resolve(POSTFLIGHT)]).status, 0, 'postflight');
      // The baseline never runs where #29 is already recorded (production's state).
      assert.equal(refusal(psql(db, ['-f', resolve(BASELINE)])), 'GOAL_SYNC_TEST_BASELINE_REFUSED');
    });

    await t.test('Supabase default grants: service-only RPCs are open before their migration, closed after it, and nothing else is open unlisted', () => {
      const db = clone('service_only');
      const callable = role => ok(db, ['-c', DEFINERS(role)]).split('\n').filter(Boolean);
      ok(db, ['-f', resolve(BASELINE)]);
      const chain = files.slice(at), cut = chain.indexOf(SERVICE_ONLY);
      assert.ok(cut > 0, `${SERVICE_ONLY} is in the chain`);
      for (const f of chain.slice(0, cut)) assert.equal(refusal(apply(db, `${DIR}/${f}`)), 'applied', f);
      // The fault itself: both API roles can call all of them, so this test cannot pass on a fixture without the defaults.
      for (const role of ['anon', 'authenticated']) {
        assert.deepEqual(SERVICE_ONLY_RPCS.filter(f => !callable(role).includes(f)), [], `${role} before`);
      }
      const verifyGrants = 'scripts/service-only-rpc-grants-db-verify.sql';
      assert.notEqual(psql(db, ['-f', resolve(verifyGrants)]).status, 0, 'metadata proof refuses mismatched ACLs');
      for (const f of chain.slice(cut)) assert.equal(refusal(apply(db, `${DIR}/${f}`)), 'applied', f);
      assert.equal(ok(db, ['-f', resolve(verifyGrants)]), 'service-only-routine-grants=pass');
      assert.deepEqual(SERVICE_ONLY_RPCS.filter(f => !callable('service_role').includes(f)), [], 'service_role keeps every one');
      assert.deepEqual(callable('anon'), SIGNED_OUT_DEFINERS, 'signed out');
      assert.deepEqual(callable('authenticated'), SIGNED_IN_DEFINERS, 'signed in');
      // The Data API's own refusal, as each role. The call names no real account and is refused before it runs.
      for (const role of ['anon', 'authenticated']) {
        const r = psql(db, ['-c', `SET ROLE ${role}; SELECT public.process_stripe_webhook_event('evt_test','test','none',NULL,NULL,NULL)`]);
        assert.match(r.stderr, /permission denied for function process_stripe_webhook_event/, role);
      }
      // Control: a new privileged function that revokes PUBLIC only is exactly what both lists must catch.
      ok(db, ['-c', `CREATE FUNCTION public.new_service_rpc() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path='' AS 'SELECT 1';
        REVOKE EXECUTE ON FUNCTION public.new_service_rpc() FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.new_service_rpc() TO service_role;`]);
      for (const [role, listed] of [['anon', SIGNED_OUT_DEFINERS], ['authenticated', SIGNED_IN_DEFINERS]]) {
        assert.deepEqual(callable(role).filter(f => !listed.includes(f)), ['new_service_rpc()'], role);
      }
    });

    // Negative controls: the baseline, then one extra right put back. The guard stays fail-closed for each.
    const extras = [
      ['anon keeps SELECT', 'GRANT SELECT ON public.user_goals TO anon', 'GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT'],
      ['authenticated keeps REFERENCES', 'GRANT REFERENCES ON public.user_goals TO authenticated', 'GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT'],
      ['another role holds a table right', 'CREATE ROLE goal29_extra; GRANT SELECT ON public.user_goals TO goal29_extra', 'GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT'],
      ['authenticated holds a column right', 'GRANT SELECT (clarity_goal) ON public.user_goals TO authenticated', 'GOAL_SYNC_STOP_COLUMN_ACL_DRIFT'],
    ];
    for (const [label, grant, code] of extras) {
      await t.test(`negative control: ${label} -> preflight and #29 refuse (${code})`, () => {
        const db = clone(`extra_${extras.findIndex(e => e[0] === label)}`);
        ok(db, ['-f', resolve(BASELINE)]);
        ok(db, ['-c', grant]);
        assert.equal(refusal(psql(db, ['-f', resolve(PREFLIGHT)])), code);
        assert.equal(refusal(apply(db, `${DIR}/${GOAL_29}`)), code);
      });
    }
  } finally {
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch { /* stopped */ } }
    rmSync(root, { recursive: true, force: true });
  }
});
