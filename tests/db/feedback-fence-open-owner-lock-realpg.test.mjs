// Native, owned disposable PostgreSQL. No hosted database, provider or model calls.
// J7.c recovery (20261216190000): open_rwt_feedback_fence_v1 takes FOR KEY SHARE on its exact Auth owner row before it inserts.
// rwt_feedback_fences has no FK to auth.users, so before this an open racing an account delete read the pre-delete row and
// committed a fence for an account that no longer exists. On the actual product migration chain (the same BOOTSTRAP and
// migrations the PGlite chain suites replay), with real concurrent connections and pg_blocking_pids barriers:
// - delete first: the open waits for the delete, then is refused (42501); no fence is left;
// - open first: a deleter that locks the owner row waits for the open, then sees its fence;
// - another account's open never waits on the delete;
// - the exact-apply preflight (#1811 body) and postflight (owner-locked body) accept only their own body;
// - the installed definition: the lock, SECURITY DEFINER, empty search_path, service-role-only EXECUTE, its catalog pin, and the
//   other #1811 fence objects still exactly at their #1811 pins; its refusals are unchanged.
// Negative control: FENCE_LOCK_WITHOUT=1 replays the chain without the migration; the lock, pin and race assertions then fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { t2CatalogQuery, FEEDBACK_FENCE_FUNCTIONS, FEEDBACK_FENCE_TABLES } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { FEEDBACK_FENCE_CATALOG_DELTA, FEEDBACK_FENCE_OPEN_LOCK_CATALOG_DELTA } from '../../scripts/lib/feedbackFenceCatalogPins.mjs';

const DIR = 'backend/supabase/migrations';
const LOCK = '20261216190000_feedback_fence_open_owner_lock.sql';
const CONTRACT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
// Supabase's auth.sessions, the JWT session claim and the app metadata column the run binding lives in.
const AUTH = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}'::jsonb;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;

test('J7.c 20261216190000: the feedback-fence open locks its Auth owner row (full chain, real PostgreSQL)', { timeout: 300_000 }, async t => {
  const names = ['initdb', 'pg_ctl', 'psql'];
  let bin;
  for (const directory of [...(process.env.PATH ?? '').split(delimiter), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/18/bin']) {
    if (!isAbsolute(directory)) continue;
    try {
      bin = Object.fromEntries(names.map(name => {
        const file = realpathSync(join(directory, name)); accessSync(file, constants.X_OK); return [name, file];
      }));
      break;
    } catch { /* Only a complete installed toolchain is eligible. */ }
  }
  assert.ok(bin, 'NOT RUN: installed local PostgreSQL initdb/pg_ctl/psql toolchain unavailable');
  // Negative control: FENCE_LOCK_WITHOUT=1 replays the chain without 20261216190000 (today's Production definition); the
  // race and pin assertions must then fail.
  // Scoped to this proof's own prefix: the chain through 20261216190000. A later reviewed migration (e.g. 20261217013000) is
  // proven by its own suite and must not change what this one replays.
  const migrations = readdirSync(DIR).filter(isProductReplayMigration).filter(f => f <= LOCK)
    .filter(f => f !== LOCK || process.env.FENCE_LOCK_WITHOUT !== '1').sort();
  assert.ok(process.env.FENCE_LOCK_WITHOUT === '1' || migrations.at(-1) === LOCK, `last replayed migration is ${migrations.at(-1)}`);
  const root = mkdtempSync(join(tmpdir(), 'fence-lock-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'fence_fixture_admin', PGDATABASE: 'postgres' };
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => execFileSync(bin.psql, [...args, '-c', text],
    { env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const last = text => sql(text).split('\n').at(-1);
  /** Runs `text`; returns { ok, out, err } instead of throwing, so a refusal can be asserted. */
  const attempt = text => {
    try { return { ok: true, out: sql(text), err: '' }; } catch (e) { return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') }; }
  };
  const file = path => execFileSync(bin.psql, [...args, '-f', path],
    { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const clients = []; let started = false;
  function client(name, text) {
    const child = spawn(bin.psql, args, { env: { ...env, PGAPPNAME: name }, stdio: ['pipe', 'pipe', 'pipe'] });
    const c = { child, stdout: '', stderr: '' }; clients.push(c);
    child.stdout.on('data', x => { c.stdout += x; }); child.stderr.on('data', x => { c.stderr += x; });
    c.done = new Promise((ok, fail) => { child.on('error', fail); child.on('close', code => ok({ code, stdout: c.stdout, stderr: c.stderr })); });
    child.stdin.write(`${text}\n`); return c;
  }
  const within = (promise, ms, message) => {
    let timer;
    return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(Error(message)), ms); })]).finally(() => clearTimeout(timer));
  };
  async function waitFor(fn, ms = 10_000, what = 'required native lock barrier absent') {
    const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await delay(20); } throw Error(what);
  }
  const idle = name => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND state='idle in transaction')`) === 't';
  const blocked = (w, h) => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${w}'
    AND (SELECT pid FROM pg_stat_activity WHERE application_name='${h}')=ANY(pg_blocking_pids(pid)))`) === 't';

  const BINDING = { role: 'rwt-journey', runId: '49809044924', runAttempt: '1', repository: 'relativityE/speaksharp',
    workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
  const account = (binding = BINDING) => {
    const uid = randomUUID();
    sql(`INSERT INTO auth.users(id,email,raw_app_meta_data) VALUES('${uid}','fence-lock-${uid}@example.test','${JSON.stringify({ ct_run: binding })}'::jsonb)`);
    return uid;
  };
  const open = (uid, binding = BINDING, fenceCase = 'AHT-01') =>
    `SET ROLE service_role; SELECT public.open_rwt_feedback_fence_v1('${uid}','${JSON.stringify(binding)}'::jsonb,'${fenceCase}',1);`;
  const fences = uid => Number(sql(`SELECT count(*) FROM public.rwt_feedback_fences WHERE owner_uid='${uid}'`));
  const clear = () => sql('DELETE FROM public.rwt_feedback_fences');
  const OPEN_KEY = 'function:public.open_rwt_feedback_fence_v1(uuid, jsonb, text, integer)';

  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB -c deadlock_timeout=100ms`], { encoding: 'utf8' });
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    writeFileSync(join(root, 'bootstrap.sql'), BOOTSTRAP); file(join(root, 'bootstrap.sql'));
    writeFileSync(join(root, 'auth.sql'), AUTH); file(join(root, 'auth.sql'));
    for (const migration of migrations) file(resolve(DIR, migration));
    assert.equal(sql("SELECT current_setting('transaction_isolation')"), 'read committed');

    await t.test('installed: the owner lock before the insert, the reviewed shape and service-role-only EXECUTE', () => {
      const fn = "to_regprocedure('public.open_rwt_feedback_fence_v1(uuid,jsonb,text,integer)')";
      const src = sql(`SELECT prosrc FROM pg_proc WHERE oid=${fn}`);
      assert.ok(src.indexOf('FOR KEY SHARE OF u') > 0, 'the open does not lock its Auth owner row');
      assert.ok(src.indexOf('FOR KEY SHARE OF u') < src.indexOf('INSERT INTO public.rwt_feedback_fences'));
      assert.equal(sql(`SELECT prosecdef::text||'|'||array_to_string(proconfig,',')||'|'||prorettype::regtype::text FROM pg_proc WHERE oid=${fn}`),
        'true|search_path=""|text');
      assert.equal(sql(`SELECT string_agg(r||'='||has_function_privilege(r,${fn},'EXECUTE')::text, ',' ORDER BY r)
        FROM unnest(ARRAY['anon','authenticated','service_role']) r`), 'anon=false,authenticated=false,service_role=true');
      assert.equal(sql(`SELECT count(*) FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid=${fn} AND a.grantee=0 AND a.privilege_type='EXECUTE'`), '0');
    });

    await t.test('catalog pin: the new open definition at its pin; every other #1811 fence object still at its #1811 pin', () => {
      const catalog = JSON.parse(sql(t2CatalogQuery({ functions: [...FEEDBACK_FENCE_FUNCTIONS], tables: [...FEEDBACK_FENCE_TABLES],
        triggers: ['zz_rwt_feedback_fence'] })));
      assert.deepEqual(Object.keys(catalog).sort(), Object.keys(FEEDBACK_FENCE_CATALOG_DELTA).sort());
      assert.deepEqual(Object.keys(FEEDBACK_FENCE_OPEN_LOCK_CATALOG_DELTA), [OPEN_KEY]);
      assert.equal(catalog[OPEN_KEY], FEEDBACK_FENCE_OPEN_LOCK_CATALOG_DELTA[OPEN_KEY]);
      assert.notEqual(catalog[OPEN_KEY], FEEDBACK_FENCE_CATALOG_DELTA[OPEN_KEY], 'the #1811 open pin must not describe the new body');
      for (const [key, pin] of Object.entries(FEEDBACK_FENCE_CATALOG_DELTA)) if (key !== OPEN_KEY) assert.equal(catalog[key], pin, key);
    });

    await t.test('exact-apply checks: the preflight accepts only the #1811 body, the postflight only the owner-locked body', () => {
      const run = name => attempt(`\\i ${resolve(`scripts/feedback-fence-open-lock-db-${name}.sql`)}`);
      const [pre, post] = [run('preflight'), run('postflight')];
      if (process.env.FENCE_LOCK_WITHOUT === '1') {
        assert.equal(pre.ok, true, pre.err); assert.match(post.err, /not the exact owner-locked body/);
      } else {
        assert.equal(post.ok, true, post.err); assert.match(pre.err, /not the exact #1811 body/);
      }
    });

    await t.test('unchanged refusals and success: invalid binding 22023, another run 42501, the run key on success', () => {
      const a = account();
      const bad = attempt(open(a, { ...BINDING, role: 'other' }));
      assert.equal(bad.ok, false); assert.match(bad.err, /invalid binding/);
      const other = attempt(open(a, { ...BINDING, runId: '49809044925' }));
      assert.equal(other.ok, false); assert.match(other.err, /not run-owned by this binding/);
      assert.equal(last(open(a)), '49809044924-1-AHT-01');
      assert.equal(fences(a), 1);
      clear();
    });

    await t.test('delete first: the open waits for the account delete, then is refused; no fence is left', async () => {
      const a = account(); const tag = a.slice(0, 8);
      const d = client(`d_${tag}`, `BEGIN; DELETE FROM auth.users WHERE id='${a}';`);
      await waitFor(() => idle(`d_${tag}`));
      const o = client(`o_${tag}`, open(a)); o.child.stdin.end();
      await waitFor(() => blocked(`o_${tag}`, `d_${tag}`), 10_000, 'the open did not wait for the in-flight delete');
      d.child.stdin.end('COMMIT;\n');
      const [dr, or] = await within(Promise.all([d.done, o.done]), 30_000, 'delete-first race did not finish');
      assert.equal(dr.code, 0, dr.stderr);
      assert.notEqual(or.code, 0); assert.match(or.stderr, /not run-owned by this binding/);
      assert.equal(fences(a), 0);
      assert.equal(sql(`SELECT count(*) FROM public.rwt_feedback_fences f WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=f.owner_uid)`), '0');
    });

    await t.test('open first: a deleter that locks the owner row waits for the open, then sees its fence', async () => {
      const a = account(); const tag = a.slice(0, 8);
      const o = client(`o_${tag}`, `BEGIN; ${open(a)}`);
      await waitFor(() => idle(`o_${tag}`));
      const d = client(`d_${tag}`, `BEGIN; SELECT 1 FROM auth.users WHERE id='${a}' FOR UPDATE;
        SELECT 'fences=' || count(*) FROM public.rwt_feedback_fences WHERE owner_uid='${a}'; ROLLBACK;`);
      d.child.stdin.end();
      await waitFor(() => blocked(`d_${tag}`, `o_${tag}`), 10_000, 'the deleter did not wait for the in-flight open');
      o.child.stdin.end('COMMIT;\n');
      const [or, dr] = await within(Promise.all([o.done, d.done]), 30_000, 'open-first race did not finish');
      assert.equal(or.code, 0, or.stderr);
      assert.match(dr.stdout, /fences=1/);
      clear();
    });

    await t.test("another account's open does not wait on an in-flight delete", async () => {
      const a = account(); const z = account({ ...BINDING, runId: '49809044926' }); const tag = a.slice(0, 8);
      const d = client(`d_${tag}`, `BEGIN; DELETE FROM auth.users WHERE id='${a}';`);
      await waitFor(() => idle(`d_${tag}`));
      const o = client(`o_${tag}`, open(z, { ...BINDING, runId: '49809044926' }, 'AHT-02')); o.child.stdin.end();
      const or = await within(o.done, 10_000, "another account's open waited on the delete");
      assert.equal(or.code, 0, or.stderr);
      d.child.stdin.end('ROLLBACK;\n'); await d.done;
      assert.equal(fences(z), 1);
      clear();
    });
  } finally {
    for (const c of clients) if (c.child.exitCode === null) c.child.kill('SIGKILL');
    if (started) {
      try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8', stdio: 'ignore' }); } catch { /* stopped */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
