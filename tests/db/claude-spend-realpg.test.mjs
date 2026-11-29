// Native, owned disposable PostgreSQL. No hosted database, provider, or model calls.
// Claude spend grant (20261129230000, Sam on #2018 18ed9df1): proves on real PostgreSQL what WASM cannot — two INDEPENDENT
// sessions contending for the final reservation of one grant serialize on the grant row, exactly one reserves, the other is
// refused, and the grant is never over-committed. A replayed attempt id racing the original never authorizes a second send.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const MIG = 'backend/supabase/migrations';
const RECEIPT = `${MIG}/20260910193000_ai_suggestion_authority_receipt.sql`;
const CANDIDATE = `${MIG}/20261129230000_claude_provider.sql`;
const USER = '11111111-1111-4111-8111-111111111111';
const REQ = '33333333-3333-4333-8333-333333333333';
const RUN = '46300000001-1';
const DOLLAR = 1_000_000_000;
const attempt = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

test('Claude spend grant: native contention for the last reservation and a racing replay', async t => {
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
  const root = mkdtempSync(join(tmpdir(), 'cs-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'spend_fixture_admin', PGDATABASE: 'postgres'};
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => (text.length > 64_000
    ? execFileSync(bin.psql, [...args, '-1', '-f', '-'], {env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe']})
    : execFileSync(bin.psql, [...args, '-c', text], {env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']})).trim();
  const clients = []; let started = false;
  function client(name, text) {
    const child = spawn(bin.psql, args, {env: {...env, PGAPPNAME: name}, stdio: ['pipe', 'pipe', 'pipe']});
    const c = {child, stdout: '', stderr: ''}; clients.push(c);
    child.stdout.on('data', x => { c.stdout += x; }); child.stderr.on('data', x => { c.stderr += x; });
    c.done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve({code, stdout: c.stdout, stderr: c.stderr})); });
    child.stdin.write(`${text}\n`); return c;
  }
  async function waitFor(fn) { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await delay(20); } throw Error('required native lock barrier absent'); }
  const idle = name => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND state='idle in transaction')`) === 't';
  const blocked = (w, h) => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${w}'
    AND (SELECT pid FROM pg_stat_activity WHERE application_name='${h}')=ANY(pg_blocking_pids(pid)))`) === 't';
  const reserveSql = (id, grant, nano) =>
    `SET ROLE service_role; SELECT public.reserve_provider_spend_v1('${id}','${grant}','${RUN}','J3.b','${USER}','anthropic_claude','claude-sonnet-5-5','${REQ}',${nano});`;
  const lastJson = out => JSON.parse(out.trim().split('\n').filter(l => l.startsWith('{')).at(-1));
  let grants = 0;
  const newGrant = amount => sql(`INSERT INTO public.provider_spend_grants (experiment_id, provider, model, max_runs, journeys, amount_nano_usd, expires_at)
    VALUES ('realpg-${++grants}','anthropic_claude','claude-sonnet-5-5',2,'{J3.b,J1.b}',${amount},now()+interval '1 day') RETURNING grant_id`);
  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], {encoding: 'utf8'});
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=10 -c shared_buffers=16MB -c deadlock_timeout=100ms`], {encoding: 'utf8'});
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.user_profiles (id uuid PRIMARY KEY);
      CREATE TABLE public.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.user_profiles(id), ai_suggestions jsonb,
        title text, duration integer, total_words integer, filler_words jsonb, custom_words jsonb, accuracy numeric, ground_truth text,
        transcript text, clarity_score numeric, wpm numeric, status text, status_reason text, pause_metrics jsonb, transcript_state text,
        updated_at timestamptz);
      CREATE TABLE public.ai_suggestion_usage_daily (user_id uuid NOT NULL REFERENCES public.user_profiles(id), usage_date date NOT NULL,
        request_count integer NOT NULL, PRIMARY KEY (user_id, usage_date));
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT SELECT, UPDATE ON public.sessions TO service_role; GRANT UPDATE ON public.sessions TO authenticated;
      GRANT SELECT ON public.user_profiles, public.ai_suggestion_usage_daily TO service_role;
      -- The real chain's 20251219150000 default privileges (Codex P1 on #2018): the migration must still leave the Edge read-only.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;`);
    sql(readFileSync(RECEIPT, 'utf8'));
    sql(readFileSync(CANDIDATE, 'utf8'));

    await t.test('the Edge principal cannot write the pin, grants or ledger despite inherited default privileges', () => {
      for (const statement of [`INSERT INTO public.provider_spend_grants (experiment_id, provider, model, max_runs, journeys, amount_nano_usd, expires_at) VALUES ('edge-write','anthropic_claude','claude-sonnet-5-5',2,'{J3.b,J1.b}',1,now()+interval '1 day')`,
        `INSERT INTO public.coaching_model_pin (provider, model, experiment_id) VALUES ('anthropic_claude','claude-haiku-5-5','edge-write')`,
        'DELETE FROM public.provider_spend_attempts', 'UPDATE public.provider_spend_grant_runs SET run_id = run_id']) {
        assert.throws(() => sql(`SET ROLE service_role; ${statement}`), /permission denied/, statement);
      }
    });

    await t.test('two sessions contend for the final reservation: exactly one reserves; the grant is never over-committed', async () => {
      const grant = newGrant(DOLLAR);
      // Leave room for exactly one 0.6-dollar reservation.
      assert.equal(lastJson(sql(reserveSql(attempt(1), grant, 0.3 * DOLLAR))).reserved, true);
      const holder = client('spend_a', `BEGIN; ${reserveSql(attempt(2), grant, 0.6 * DOLLAR)}`);
      await waitFor(() => idle('spend_a'));
      const contender = client('spend_b', `BEGIN; ${reserveSql(attempt(3), grant, 0.6 * DOLLAR)} COMMIT;`);
      contender.child.stdin.end();
      await waitFor(() => blocked('spend_b', 'spend_a'));
      holder.child.stdin.end('COMMIT;\n');
      const [a, b] = await Promise.all([holder.done, contender.done]);
      assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
      assert.doesNotMatch(a.stderr + b.stderr, /deadlock/i);
      assert.equal(lastJson(a.stdout).reserved, true);
      assert.deepEqual(lastJson(b.stdout), {reserved: false, reason: 'exhausted'});
      assert.equal(Number(sql(`SELECT public.provider_spend_used_v1('${grant}')`)), 0.9 * DOLLAR);
      assert.equal(sql(`SELECT count(*) FROM public.provider_spend_attempts WHERE grant_id='${grant}'`), '2');
    });

    await t.test('a replayed attempt id racing the original never authorizes a second send', async () => {
      const grant = newGrant(DOLLAR);
      const original = client('replay_a', `BEGIN; ${reserveSql(attempt(10), grant, 1000)}`);
      await waitFor(() => idle('replay_a'));
      const replay = client('replay_b', `BEGIN; ${reserveSql(attempt(10), grant, 1000)} COMMIT;`);
      replay.child.stdin.end();
      await waitFor(() => blocked('replay_b', 'replay_a'));
      original.child.stdin.end('COMMIT;\n');
      const [a, b] = await Promise.all([original.done, replay.done]);
      assert.equal(a.code, 0, a.stderr); assert.equal(b.code, 0, b.stderr);
      assert.equal(lastJson(a.stdout).reserved, true);
      assert.deepEqual(lastJson(b.stdout), {reserved: false, reason: 'already_reserved'});
      assert.equal(sql(`SELECT count(*) FROM public.provider_spend_attempts WHERE attempt_id='${attempt(10)}'`), '1');
    });

    await t.test('two concurrent setup dispatches for one experiment return the SAME grant; nothing is duplicated or extended', async () => {
      const setupSql = "SELECT public.setup_claude_test_grant_v1('claude-j3b-j1b','claude-sonnet-5-5');";
      const a = client('setup_a', `BEGIN; ${setupSql}`);
      await waitFor(() => idle('setup_a'));
      const b = client('setup_b', `BEGIN; ${setupSql} COMMIT;`);
      b.child.stdin.end();
      await waitFor(() => blocked('setup_b', 'setup_a'));
      a.child.stdin.end('COMMIT;\n');
      const [ra, rb] = await Promise.all([a.done, b.done]);
      assert.equal(ra.code, 0, ra.stderr); assert.equal(rb.code, 0, rb.stderr);
      const first = lastJson(ra.stdout), second = lastJson(rb.stdout);
      assert.equal(first.grant_created, true); assert.equal(second.grant_created, false); assert.equal(second.pin_created, false);
      assert.equal(second.grant_id, first.grant_id); assert.equal(second.expires_at, first.expires_at);
      assert.equal(sql("SELECT count(*) FROM public.provider_spend_grants WHERE experiment_id='claude-j3b-j1b'"), '1');
      assert.equal(sql("SELECT experiment_id||'|'||model FROM public.coaching_model_pin"), 'claude-j3b-j1b|claude-sonnet-5-5');
    });
  } finally {
    for (const c of clients) { try { c.child.kill('SIGKILL'); } catch { /* already exited */ } }
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8'}); } catch { /* reported by the test */ } }
    rmSync(root, {recursive: true, force: true});
  }
});
