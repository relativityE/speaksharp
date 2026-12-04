// Native, owned disposable PostgreSQL. No hosted database, provider, or model calls.
// Coaching fallback (20261204120000, PO 2026-12-04): proves on real PostgreSQL what WASM cannot — two INDEPENDENT sessions
// contending for the last room under the monthly Claude cap serialize on the month row, exactly one reserves, the other is
// refused, and the cap is never exceeded. A replayed attempt id racing the original never authorizes a second send, and two
// racing override starts leave exactly one override (never extended). Control: the same race against the migration with the
// month-row lock removed over-commits the cap, so the first proof fails without the lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { coachingFallbackCatalogQuery } from '../../scripts/lib/t2MigrationPostflight.mjs';

const CANDIDATE = 'backend/supabase/migrations/20261204120000_coaching_fallback.sql';
const REQ = '33333333-3333-4333-8333-333333333333';
const DOLLAR = 1_000_000_000;
const CAP = 5 * DOLLAR;
const LOCK = 'PERFORM 1 FROM public.coaching_fallback_months WHERE month = v_month FOR UPDATE;';
const attempt = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
// Every race below ends within its own time limit, so a stray lock fails it promptly instead of hanging the job.
const RACE = {timeout: 60_000};
// The cap subtests compare against the current UTC month's row, so each must run inside one month: before one starts, at least its
// whole time limit (plus a margin) must remain before the month turns.
const ONE_MONTH_MS = RACE.timeout + 10_000;

test('coaching fallback: native contention for the last room under the cap, a racing replay and racing override starts', async t => {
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
  const source = readFileSync(CANDIDATE, 'utf8');
  assert.equal(source.split(LOCK).length, 2, 'the reviewed migration takes the month-row lock exactly once');
  const root = mkdtempSync(join(tmpdir(), 'cf-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'fallback_fixture_admin', PGDATABASE: 'postgres'};
  const args = db => ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', db, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = (text, db = 'postgres') => (text.length > 64_000
    ? execFileSync(bin.psql, [...args(db), '-1', '-f', '-'], {env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe']})
    : execFileSync(bin.psql, [...args(db), '-c', text], {env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']})).trim();
  const clients = []; let started = false;
  function client(name, text, db = 'postgres') {
    const child = spawn(bin.psql, args(db), {env: {...env, PGAPPNAME: name}, stdio: ['pipe', 'pipe', 'pipe']});
    const c = {child, stdout: '', stderr: ''}; clients.push(c);
    child.stdout.on('data', x => { c.stdout += x; }); child.stderr.on('data', x => { c.stderr += x; });
    c.done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve({code, stdout: c.stdout, stderr: c.stderr})); });
    child.stdin.write(`${text}\n`); return c;
  }
  const within = (promise, ms, message) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(message)), ms); })]).finally(() => clearTimeout(timer));
  };
  async function waitFor(fn) { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await delay(20); } throw Error('required native lock barrier absent'); }
  const idle = name => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND state='idle in transaction')`) === 't';
  const blocked = (w, h) => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${w}'
    AND (SELECT pid FROM pg_stat_activity WHERE application_name='${h}')=ANY(pg_blocking_pids(pid)))`) === 't';
  const reserveSql = (id, nano) =>
    `SET ROLE service_role; SELECT public.reserve_coaching_fallback_spend_v1('${id}','${REQ}','anthropic_claude','claude-sonnet-5-5',${CAP},${nano});`;
  const lastJson = out => JSON.parse(out.trim().split('\n').filter(l => l.startsWith('{')).at(-1));
  const used = (db = 'postgres') => Number(sql("SELECT (public.read_coaching_fallback_state_v1()->>'month_used_nano_usd')::bigint", db));
  // Milliseconds until the next UTC month on the database clock (the migration's month is date_trunc('month', now() AT TIME ZONE 'UTC')).
  const msLeftInMonth = () => Number(sql(`SELECT ceil(extract(epoch FROM (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') - (now() AT TIME ZONE 'UTC')) * 1000)::bigint`));
  // Within ONE_MONTH_MS of 00:00 UTC on the 1st, wait until the month has turned (at most once a month, for about 70 s).
  async function insideOneMonth() {
    for (let left = msLeftInMonth(); left < ONE_MONTH_MS; left = msLeftInMonth()) {
      t.diagnostic(`waiting ${Math.ceil((left + 1000) / 1000)} s for the UTC month to turn before a cap subtest`);
      await delay(left + 1000);
    }
  }
  const install = (db, migration) => {
    sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;`.split(';').filter(s => s.trim())
      .map(s => `DO $$ BEGIN ${s}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`).join('\n'), db);
    sql(`GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      -- The real chain's 20251219150000 default privileges: the migration must still leave the Edge read-only.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;`, db);
    sql(migration, db);
  };
  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], {encoding: 'utf8'});
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB -c deadlock_timeout=100ms`], {encoding: 'utf8'});
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    install('postgres', source);

    await t.test('the Edge principal cannot write the override, state or ledger despite inherited default privileges', () => {
      for (const statement of [`INSERT INTO public.coaching_fallback_override (provider, model, preferred_model, reason, expires_at) VALUES ('anthropic_claude','claude-sonnet-5-5','gemini-3.6-flash','x',now()+interval '1 minute')`,
        `INSERT INTO public.coaching_fallback_months (month) VALUES ('2026-01-01')`, 'DELETE FROM public.coaching_fallback_attempts',
        'UPDATE public.coaching_fallback_state SET ranking = ranking', 'TRUNCATE public.coaching_fallback_override']) {
        assert.throws(() => sql(`SET ROLE service_role; ${statement}`), /permission denied/, statement);
      }
    });

    await t.test('the release postflight catalog check reads the installed migration as exact on native PostgreSQL', () => {
      // The T2 postflight pins the override CHECKs as pg_get_constraintdef text; this proves native deparse matches the pin.
      assert.equal(sql(coachingFallbackCatalogQuery()), 'true');
      sql(`ALTER TABLE public.coaching_fallback_override DROP CONSTRAINT coaching_fallback_override_window;
        ALTER TABLE public.coaching_fallback_override ADD CONSTRAINT coaching_fallback_override_window
          CHECK (expires_at > set_at AND expires_at <= set_at + interval '11 minutes')`);
      assert.equal(sql(coachingFallbackCatalogQuery()), 'false');
      sql(`ALTER TABLE public.coaching_fallback_override DROP CONSTRAINT coaching_fallback_override_window;
        ALTER TABLE public.coaching_fallback_override ADD CONSTRAINT coaching_fallback_override_window
          CHECK (expires_at > set_at AND expires_at <= set_at + interval '10 minutes')`);
      assert.equal(sql(coachingFallbackCatalogQuery()), 'true');
      // Sam on #2059: an unbound clear (one that ends whichever override exists) left beside the bound one fails the postflight.
      sql(`CREATE FUNCTION public.clear_coaching_fallback_override_v1(p_reason text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT false'`);
      assert.equal(sql(coachingFallbackCatalogQuery()), 'false');
      sql('DROP FUNCTION public.clear_coaching_fallback_override_v1(text)');
      assert.equal(sql(coachingFallbackCatalogQuery()), 'true');
    });

    await insideOneMonth();
    await t.test('two sessions contend for the last room under the cap: exactly one reserves; the cap is never exceeded', RACE, async () => {
      // Leave room under the $5 cap for exactly one $3 reservation.
      assert.equal(lastJson(sql(reserveSql(attempt(1), 1.5 * DOLLAR))).reserved, true);
      const holder = client('cap_a', `BEGIN; ${reserveSql(attempt(2), 3 * DOLLAR)}`);
      await waitFor(() => idle('cap_a'));
      const contender = client('cap_b', `BEGIN; ${reserveSql(attempt(3), 3 * DOLLAR)} COMMIT;`);
      contender.child.stdin.end();
      await waitFor(() => blocked('cap_b', 'cap_a'));
      holder.child.stdin.end('COMMIT;\n');
      const [a, b] = await Promise.all([holder.done, contender.done]);
      assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
      assert.doesNotMatch(a.stderr + b.stderr, /deadlock/i);
      assert.equal(lastJson(a.stdout).reserved, true);
      assert.deepEqual(lastJson(b.stdout), {reserved: false, reason: 'cap_reached', month_used_nano_usd: 4.5 * DOLLAR});
      assert.equal(used(), 4.5 * DOLLAR);
      assert.ok(used() <= CAP);
      assert.equal(sql('SELECT count(*) FROM public.coaching_fallback_attempts'), '2');
    });

    await t.test('a replayed attempt id racing the original never authorizes a second send', RACE, async () => {
      const original = client('replay_a', `BEGIN; ${reserveSql(attempt(10), 1000)}`);
      await waitFor(() => idle('replay_a'));
      const replay = client('replay_b', `BEGIN; ${reserveSql(attempt(10), 1000)} COMMIT;`);
      replay.child.stdin.end();
      await waitFor(() => blocked('replay_b', 'replay_a'));
      original.child.stdin.end('COMMIT;\n');
      const [a, b] = await Promise.all([original.done, replay.done]);
      assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
      assert.equal(lastJson(a.stdout).reserved, true);
      assert.deepEqual(lastJson(b.stdout), {reserved: false, reason: 'already_reserved'});
      assert.equal(sql(`SELECT count(*) FROM public.coaching_fallback_attempts WHERE attempt_id='${attempt(10)}'`), '1');
    });

    await t.test('two racing override starts: exactly one override, never replaced or extended', RACE, async () => {
      const setSql = model =>
        `SET ROLE service_role; SELECT public.set_coaching_fallback_override_v1('anthropic_claude','${model}','gemini-3.6-flash','provider_429',600000);`;
      const a = client('set_a', `BEGIN; ${setSql('claude-sonnet-5-5')}`);
      await waitFor(() => idle('set_a'));
      const b = client('set_b', `BEGIN; ${setSql('claude-haiku-5-5')} COMMIT;`);
      b.child.stdin.end();
      await waitFor(() => blocked('set_b', 'set_a'));
      a.child.stdin.end('COMMIT;\n');
      const [ra, rb] = await Promise.all([a.done, b.done]);
      assert.equal(ra.code, 0, ra.stderr); assert.equal(rb.code, 0, rb.stderr);
      assert.equal(ra.stdout.trim().split('\n').at(-1), 't');
      assert.equal(rb.stdout.trim().split('\n').at(-1), 'f');
      assert.equal(sql('SELECT count(*)||\'|\'||max(model) FROM public.coaching_fallback_override'), '1|claude-sonnet-5-5');
    });

    await t.test('Sam on #2059: a stale clear never ends a newer override; readiness ends one only when its own preferred Gemini passed', () => {
      const asEdge = text => sql(`SET ROLE service_role; ${text}`).split('\n').at(-1);
      const liveId = () => sql('SELECT id FROM public.coaching_fallback_override');
      const clearSql = (id, reason, recovered) =>
        `SELECT public.clear_coaching_fallback_override_v1('${id}','${reason}',${recovered === null ? 'NULL' : `'${recovered}'`});`;
      const seen = liveId(); // the override the race above left, as a request would have read it
      assert.match(seen, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      assert.equal(asEdge(clearSql(seen, 'claude_failed', null)), 't');
      assert.equal(asEdge(`SELECT public.set_coaching_fallback_override_v1('anthropic_claude','claude-sonnet-5-5','gemini-3.6-flash','provider_429',600000);`), 't');
      const newer = liveId();
      assert.notEqual(newer, seen);
      assert.equal(asEdge(clearSql(seen, 'claude_failed', null)), 'f', 'a stale request ends nothing');
      assert.equal(asEdge(clearSql(seen, 'readiness_healthy', 'gemini-3.6-flash')), 'f', 'a stale check ends nothing');
      assert.equal(asEdge(clearSql(newer, 'readiness_promoted', 'gemini-4-hydrogen')), 'f', 'another Gemini passing is no proof');
      assert.equal(liveId(), newer);
      assert.equal(asEdge(clearSql(newer, 'readiness_healthy', 'gemini-3.6-flash')), 't', 'its own preferred Gemini passing ends it');
      assert.equal(sql('SELECT count(*) FROM public.coaching_fallback_override'), '0');
    });

    await insideOneMonth();
    await t.test('control: without the month-row lock the same race over-commits the cap (so the proof above depends on it)', RACE, async () => {
      sql('CREATE DATABASE unlocked');
      install('unlocked', source.replace(LOCK, '-- control: month-row lock removed'));
      assert.equal(lastJson(sql(reserveSql(attempt(1), 1.5 * DOLLAR), 'unlocked')).reserved, true);
      const holder = client('nolock_a', `BEGIN; ${reserveSql(attempt(2), 3 * DOLLAR)}`, 'unlocked');
      await waitFor(() => idle('nolock_a'));
      const contender = client('nolock_b', `BEGIN; ${reserveSql(attempt(3), 3 * DOLLAR)} COMMIT;`, 'unlocked');
      contender.child.stdin.end();
      // The holder is still open here, so a contender that waits on it never finishes: fail on that, well inside the time limit.
      const b = await within(contender.done, 30_000, 'the unlocked contender did not finish while the holder was open: a lock still holds it');
      holder.child.stdin.end('COMMIT;\n');
      const a = await holder.done;
      assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
      assert.equal(lastJson(a.stdout).reserved, true);
      assert.equal(lastJson(b.stdout).reserved, true, 'without the lock the contender is not held back');
      assert.equal(used('unlocked'), 7.5 * DOLLAR);
      assert.ok(used('unlocked') > CAP, 'the unlocked control over-commits the cap');
    });
  } finally {
    for (const c of clients) { try { c.child.kill('SIGKILL'); } catch { /* already exited */ } }
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8'}); } catch { /* reported by the test */ } }
    rmSync(root, {recursive: true, force: true});
  }
});
