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
