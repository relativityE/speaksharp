// Native, owned disposable PostgreSQL. No hosted database, provider or model calls.
// J1's leftover shape (nightly run 51804393186): four saved takes, then a fifth take that has a lease, an `active` session
// anchored to it and an `admitted` save obligation bound to that session, with no save. Proves, on the actual product migration
// chain, the existing service-role close the run-owned cleanup uses (settleRunOwnedTakes: sessions active -> failed, only while
// still active) and the ordinary guarded Auth delete:
//  - the close settles the obligation (the #1476 terminal rule in _account_save_session_obligation_v1), and the delete then
//    passes the save delete guard with zero owner-keyed residue;
//  - without the close the delete is refused (the guard is what blocked the run's cleanup);
//  - (a) a save that commits first wins: the close changes nothing;
//  - (b) a close that commits first: a late complete_session_v2 is refused, nothing lands (no completion, no transcript);
//  - (c) both at once in both orders, with pg_blocking_pids barriers: no deadlock, and the first committer decides.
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

const DIR = 'backend/supabase/migrations';
const CONTRACT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const AUTH = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}'::jsonb;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
-- Supabase's service_role bypasses row security (as PostgREST runs the cleanup's update).
ALTER ROLE service_role BYPASSRLS;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;
const BINDING = { role: 'rwt-journey', runId: '51804393186', runAttempt: '1', repository: 'relativityE/speaksharp',
  workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
const NEXT_ACTION = JSON.stringify({ reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
  value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1' });

test('J1 leftover shape: the service-role close, both race orders, then the guarded delete (real PostgreSQL)', { timeout: 600_000 }, async t => {
  const names = ['initdb', 'pg_ctl', 'psql'];
  let bin;
  for (const directory of [...(process.env.PATH ?? '').split(delimiter), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/18/bin']) {
    if (!isAbsolute(directory)) continue;
    try {
      bin = Object.fromEntries(names.map(name => { const file = realpathSync(join(directory, name)); accessSync(file, constants.X_OK); return [name, file]; }));
      break;
    } catch { /* only a complete toolchain */ }
  }
  assert.ok(bin, 'NOT RUN: installed local PostgreSQL toolchain unavailable');
  const migrations = readdirSync(DIR).filter(isProductReplayMigration).sort();
  const root = mkdtempSync(join(tmpdir(), 'take-close-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'fixture_admin', PGDATABASE: 'postgres' };
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => execFileSync(bin.psql, [...args, '-c', text], { env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const last = text => sql(text).split('\n').at(-1);
  const attempt = text => { try { return { ok: true, out: sql(text), err: '' }; } catch (e) { return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') }; } };
  const file = path => execFileSync(bin.psql, [...args, '-f', path], { env, encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const clients = []; let started = false;
  function client(name, text, { hold = false } = {}) {
    const child = spawn(bin.psql, args, { env: { ...env, PGAPPNAME: name }, stdio: ['pipe', 'pipe', 'pipe'] });
    const c = { child, stdout: '', stderr: '' }; clients.push(c);
    child.stdout.on('data', x => { c.stdout += x; }); child.stderr.on('data', x => { c.stderr += x; });
    c.done = new Promise((ok, fail) => { child.on('error', fail); child.on('close', code => ok({ code, stdout: c.stdout, stderr: c.stderr })); });
    child.stdin.write(`${text}\n`); if (!hold) child.stdin.end(); return c;
  }
  const within = (p, ms, m) => { let timer; return Promise.race([p, new Promise((_, f) => { timer = setTimeout(() => f(Error(m)), ms); })]).finally(() => clearTimeout(timer)); };
  async function waitFor(fn, ms = 15_000, what = 'barrier absent') { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await delay(20); } throw Error(`${what}: ${clients.map(c => `[${c.stdout.slice(-200)} | ${c.stderr.slice(-300)}]`).join(' ')} ${sql("SELECT string_agg(application_name||':'||coalesce(state,'')||':'||coalesce(wait_event_type,''),', ') FROM pg_stat_activity WHERE application_name<>'psql' AND application_name<>''")}`); }
  const idle = n => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${n}' AND state='idle in transaction')`) === 't';
  const blocked = (w, h) => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${w}'
    AND (SELECT pid FROM pg_stat_activity WHERE application_name='${h}')=ANY(pg_blocking_pids(pid)))`) === 't';
  const browsers = new Map();
  const as = (uid, role = 'authenticated') => {
    const b = role === 'authenticated' ? browsers.get(uid) : undefined;
    return `SELECT set_config('request.jwt.claim.sub','${role === 'authenticated' ? uid : ''}',false),
      set_config('request.jwt.claim.role','${role}',false), set_config('request.jwt.claim.session_id','${b?.session ?? ''}',false),
      set_config('request.headers','${JSON.stringify(b ? { 'x-speaksharp-app-instance': b.instance } : {})}',false); SET ROLE ${role};`;
  };
  const saveSql = (uid, session, words = 'late synthetic words') => `${as(uid)}
    SELECT 'save=' || coalesce(public.complete_session_v2(p_session_id => '${session}'::uuid, p_status => 'completed', p_final_duration => 42,
      p_next_action => '${NEXT_ACTION}'::jsonb, p_total_words => 120, p_clarity_score => 80, p_wpm => 130,
      p_filler_counts => '{}'::jsonb, p_final_transcript => '${words}')::text, 'null');`;
  /** J1's shape: four saved takes, then a fifth with its lease, an active anchored session and an admitted bound obligation. */
  function j1Shape({ releaseFifth = false, expired = true } = {}) {
    const uid = randomUUID();
    const email = `rwt-journey-open-mic-${String(Date.now()).padStart(13, '0')}-51804393186@speaksharp.test`;
    sql(`INSERT INTO auth.users(id,email,raw_app_meta_data,email_confirmed_at) VALUES('${uid}','${email}','${JSON.stringify({ ct_run: BINDING, canary: true })}'::jsonb, now())`);
    const browser = { session: randomUUID(), instance: randomUUID() };
    sql(`INSERT INTO auth.sessions(id,user_id) VALUES('${browser.session}','${uid}')`);
    browsers.set(uid, browser);
    sql(`${as(uid)} SELECT public.open_app_instance('${browser.instance}'::uuid); SELECT public.set_practice_privacy_choices_v1(true,false,NULL);`);
    const take = (complete) => {
      const lease = randomUUID();
      const id = last(`${as(uid)} SELECT public.acquire_recording_lease('${lease}'::uuid,'j1',false);
        SELECT public.create_session_and_update_usage('${JSON.stringify({ title: 'synthetic j1 take', duration: 0, total_words: 0, lease_id: lease })}'::jsonb,'private')->'new_session'->>'id';`);
      assert.match(id, /^[0-9a-f-]{36}$/, 'take created');
      if (complete) {
        assert.match(last(saveSql(uid, id, 'synthetic saved words')), /"success": ?true/, 'saved take completes');
        sql(`${as(uid)} SELECT public.release_recording_lease('${lease}');`);
      } else if (releaseFifth) sql(`${as(uid)} SELECT public.release_recording_lease('${lease}');`);
      return { id, lease };
    };
    const saved = [take(true), take(true), take(true), take(true)];
    const fifth = take(false);
    if (expired) expire(fifth.id);
    return { uid, saved, fifth };
  }
  const shape = uid => JSON.parse(sql(`SELECT json_build_object(
    'users',(SELECT count(*) FROM auth.users WHERE id='${uid}'),
    'completed',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}' AND status='completed'),
    'active',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}' AND status='active'),
    'failed',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}' AND status='failed'),
    'oblCompleted',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase='completed'),
    'oblOpen',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase<>'completed'),
    'leases',(SELECT count(*) FROM public.active_recording_lease WHERE user_id='${uid}'))`));
  const fifthRow = (uid, id) => JSON.parse(sql(`SELECT row_to_json(x)::text FROM (SELECT status, transcript IS NOT NULL AS has_transcript,
    (SELECT phase FROM public.account_save_obligations o WHERE o.user_id='${uid}' AND o.session_id='${id}') AS obligation
    FROM public.sessions WHERE id='${id}') x`) || 'null');
  // The synthetic discard (runOwnedCleanup.ts syntheticDiscardStoppedTake) as PostgREST runs it for the service role: exactly
  // this row of this owner and lease, still active, unfenced and still at the exact expiry the read returned (as text, to the
  // microsecond). The lease and expiry are the ones read before the update, never looked up inside it.
  const readOf = id => sql(`SELECT coalesce(lease_id::text,'') || '|' || coalesce(expires_at::text,'') FROM public.sessions WHERE id='${id}'`).split('|');
  const closeSql = (uid, id, [lease, expiry] = readOf(id)) => `${as(randomUUID(), 'service_role')}
    WITH u AS (UPDATE public.sessions SET status='failed' WHERE id='${id}' AND user_id='${uid}'
      AND lease_id IS NOT DISTINCT FROM NULLIF('${lease}','')::uuid AND status='active'
      AND expires_at = NULLIF('${expiry}','')::timestamptz AND recording_fenced_at IS NULL RETURNING id)
    SELECT 'closed=' || count(*) FROM u;`;
  // Time passing for a take its page abandoned: its last heartbeat's expiry is long gone (the J1 take expired at about 15:25Z).
  const expire = (id, ago = '1 hour') => sql(`UPDATE public.sessions SET expires_at = now() - interval '${ago}' WHERE id='${id}'`);
  const deleteAuth = uid => attempt(`DELETE FROM auth.users WHERE id='${uid}'`);
  const residue = uid => JSON.parse(sql(`SELECT json_build_object(
    'sessions',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}'),
    'profiles',(SELECT count(*) FROM public.user_profiles WHERE id='${uid}'),
    -- The completed save journal deliberately outlives Auth (20261219210000 step 5); only unsettled debt is residue here.
    'openObligations',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase<>'completed'),
    'leases',(SELECT count(*) FROM public.active_recording_lease WHERE user_id='${uid}'),
    'abandoned',(SELECT count(*) FROM public.recording_start_abandonments WHERE user_id='${uid}'),
    'instances',(SELECT count(*) FROM public.active_app_instance WHERE user_id='${uid}'))`));

  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB -c deadlock_timeout=100ms`], { encoding: 'utf8' });
    started = true;
    writeFileSync(join(root, 'bootstrap.sql'), BOOTSTRAP); file(join(root, 'bootstrap.sql'));
    writeFileSync(join(root, 'auth.sql'), AUTH); file(join(root, 'auth.sql'));
    for (const migration of migrations) file(resolve(DIR, migration));
    sql('GRANT SELECT ON public.user_profiles TO authenticated');

    await t.test('the shape reproduces J1: 4 saved, 1 active anchored take, 4 completed + 1 admitted bound obligation', () => {
      const a = j1Shape();
      assert.deepEqual(shape(a.uid), { users: 1, completed: 4, active: 1, failed: 0, oblCompleted: 4, oblOpen: 1, leases: 1 });
      assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'active', has_transcript: false, obligation: 'admitted' });
      const refused = deleteAuth(a.uid);
      assert.equal(refused.ok, false, 'without the close, the guarded delete is refused');
      assert.equal(shape(a.uid).users, 1);
      t.diagnostic(`delete refused with: ${refused.err.split('\n')[0]}`);
    });

    await t.test('the close settles the obligation, then the guarded delete passes with zero residue (lease held and released)', () => {
      for (const releaseFifth of [false, true]) {
        const a = j1Shape({ releaseFifth });
        assert.equal(last(closeSql(a.uid, a.fifth.id)), 'closed=1');
        assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'failed', has_transcript: false, obligation: 'completed' });
        const del = deleteAuth(a.uid);
        assert.equal(del.ok, true, `guarded delete after the close (${releaseFifth ? 'released' : 'held'} lease): ${del.err}`);
        assert.deepEqual(residue(a.uid), { sessions: 0, profiles: 0, openObligations: 0, leases: 0, abandoned: 0, instances: 0 });
      }
    });

    await t.test('(b) close first, then a late save: refused, nothing lands', () => {
      const a = j1Shape();
      assert.equal(last(closeSql(a.uid, a.fifth.id)), 'closed=1');
      const late = attempt(saveSql(a.uid, a.fifth.id));
      t.diagnostic(`late save: ok=${late.ok} out=${late.out.split('\n').at(-1)} err=${late.err.split('\n')[0]}`);
      assert.ok(!late.ok || !/"success": ?true/.test(late.out), 'a late save after the close must not succeed');
      assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'failed', has_transcript: false, obligation: 'completed' });
    });

    await t.test('(a) a save that commits first wins: the close changes nothing', () => {
      const a = j1Shape();
      assert.match(last(saveSql(a.uid, a.fifth.id)), /"success": ?true/);
      assert.equal(last(closeSql(a.uid, a.fifth.id)), 'closed=0');
      assert.equal(fifthRow(a.uid, a.fifth.id).status, 'completed');
    });

    await t.test('(c1) save in flight (holds profile + session), close waits, save commits: close changes nothing, no deadlock', async () => {
      const a = j1Shape();
      const s = client('save1', `BEGIN; ${saveSql(a.uid, a.fifth.id).replace(/;\s*$/, '')};`, { hold: true });
      await waitFor(() => idle('save1'));
      const c = client('close1', `${closeSql(a.uid, a.fifth.id)}`);
      await waitFor(() => blocked('close1', 'save1'));
      s.child.stdin.end('COMMIT;\n');
      const [sr, cr] = await within(Promise.all([s.done, c.done]), 20_000, 'deadlock or hang');
      t.diagnostic(`save: ${sr.stdout.trim().split('\n').at(-1)} | close: ${cr.stdout.trim().split('\n').at(-1)} ${cr.stderr.split('\n')[0]}`);
      assert.match(cr.stdout, /closed=0/);
      assert.equal(fifthRow(a.uid, a.fifth.id).status, 'completed');
    });

    await t.test('(c2) close in flight (holds the session row), save waits, close commits: save refused, nothing lands, no deadlock', async () => {
      const a = j1Shape();
      const c = client('close2', `BEGIN; ${closeSql(a.uid, a.fifth.id)}`, { hold: true });
      await waitFor(() => idle('close2'));
      const s = client('save2', saveSql(a.uid, a.fifth.id));
      await waitFor(() => blocked('save2', 'close2'));
      c.child.stdin.end('COMMIT;\n');
      const [cr, sr] = await within(Promise.all([c.done, s.done]), 20_000, 'deadlock or hang');
      t.diagnostic(`close: ${cr.stdout.trim().split('\n').at(-1)} | save: code=${sr.code} ${sr.stdout.trim().split('\n').at(-1)} ${sr.stderr.split('\n')[0]}`);
      assert.match(cr.stdout, /closed=1/);
      assert.ok(sr.code !== 0 || !/"success": ?true/.test(sr.stdout), 'the waiting save must not succeed after the close');
      assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'failed', has_transcript: false, obligation: 'completed' });
    });

    await t.test('(c3) close in flight, then the guarded delete in the same transaction; a waiting save fails after (account gone)', async () => {
      const a = j1Shape();
      const c = client('close3', `BEGIN; ${closeSql(a.uid, a.fifth.id)} RESET ROLE; DELETE FROM auth.users WHERE id='${a.uid}';`, { hold: true });
      await waitFor(() => idle('close3'));
      const s = client('save3', saveSql(a.uid, a.fifth.id));
      await waitFor(() => blocked('save3', 'close3'), 15_000, 'save not blocked by the close+delete');
      c.child.stdin.end('COMMIT;\n');
      const [cr, sr] = await within(Promise.all([c.done, s.done]), 20_000, 'deadlock or hang');
      t.diagnostic(`close+delete: code=${cr.code} ${cr.stderr.split('\n')[0]} | save: code=${sr.code} ${sr.stdout.trim().split('\n').at(-1)} ${sr.stderr.split('\n')[0]}`);
      assert.equal(cr.code, 0);
      assert.ok(sr.code !== 0 || !/"success": ?true/.test(sr.stdout));
      assert.deepEqual(residue(a.uid), { sessions: 0, profiles: 0, openObligations: 0, leases: 0, abandoned: 0, instances: 0 });
    });
    await t.test('(d) a take with no lease cannot exist on this chain, so the close never meets one', () => {
      const a = j1Shape({ expired: false });
      const before = shape(a.uid);
      const made = attempt(`${as(a.uid)} SELECT 'take=' || coalesce(public.create_session_and_update_usage('${JSON.stringify({ title: 'synthetic unleased take', duration: 0, total_words: 0 })}'::jsonb,'private')->'new_session'->>'id','none');`);
      t.diagnostic(`unleased create: ok=${made.ok} ${made.out.split('\n').at(-1)} ${made.err.split('\n')[0]}`);
      assert.ok(!made.ok || /take=none/.test(made.out), 'an unleased take is refused');
      assert.deepEqual(shape(a.uid), before);
    });

    await t.test('(e) the close names one row of one owner: another account and an already-terminal row are untouched', () => {
      const a = j1Shape(), b = j1Shape();
      assert.equal(last(closeSql(b.uid, a.fifth.id)), 'closed=0', 'wrong owner closes nothing');
      assert.equal(fifthRow(a.uid, a.fifth.id).status, 'active');
      assert.equal(last(closeSql(a.uid, a.saved[0].id)), 'closed=0', 'a saved take is never closed');
      assert.equal(fifthRow(a.uid, a.saved[0].id).status, 'completed');
    });
    await t.test('(f) the exact read expiry: no expiry, a microsecond off, a fence, or a real heartbeat after the read closes nothing', () => {
      const none = j1Shape();
      sql(`UPDATE public.sessions SET expires_at = NULL WHERE id='${none.fifth.id}'`);
      assert.equal(last(closeSql(none.uid, none.fifth.id)), 'closed=0', 'a take with no expiry is never closed');
      const micro = j1Shape();
      const [lease, expiry] = readOf(micro.fifth.id);
      sql(`UPDATE public.sessions SET expires_at = expires_at + interval '1 microsecond' WHERE id='${micro.fifth.id}'`);
      assert.equal(last(closeSql(micro.uid, micro.fifth.id, [lease, expiry])), 'closed=0', 'an expiry one microsecond off is not the read one');
      const fence = j1Shape();
      const read = readOf(fence.fifth.id);
      sql(`UPDATE public.sessions SET recording_fenced_at = now() WHERE id='${fence.fifth.id}'`);
      assert.equal(last(closeSql(fence.uid, fence.fifth.id, read)), 'closed=0', 'a fence set after the read is not the read row');
      const beat = j1Shape();
      const before = readOf(beat.fifth.id);
      const hb = attempt(`${as(beat.uid)} SELECT public.heartbeat_session('${beat.fifth.id}'::uuid, 1);`);
      t.diagnostic(`heartbeat on the expired take: ok=${hb.ok} ${hb.out.split('\n').at(-1)} ${hb.err.split('\n')[0]}`);
      assert.equal(sql(`SELECT expires_at > now() FROM public.sessions WHERE id='${beat.fifth.id}'`), 't', 'the product heartbeat extends an expired take');
      assert.equal(last(closeSql(beat.uid, beat.fifth.id, before)), 'closed=0', 'a heartbeat after the read leaves the row unmatched');
      for (const a of [none, micro, fence, beat]) assert.equal(fifthRow(a.uid, a.fifth.id).status, 'active');
      // The exact string Postgres prints round-trips to the same instant.
      assert.equal(sql(`SELECT '${expiry}'::timestamptz = expires_at - interval '1 microsecond' FROM public.sessions WHERE id='${micro.fifth.id}'`), 't');
    });
    await t.test('(i) a take re-bound to another lease after the read is not the same take: nothing closes', () => {
      const a = j1Shape();
      assert.equal(last(closeSql(a.uid, a.fifth.id, [randomUUID(), readOf(a.fifth.id)[1]])), 'closed=0');
      assert.equal(fifthRow(a.uid, a.fifth.id).status, 'active');
    });
    await t.test('(g) a heartbeat in flight (holds the session row) while the discard waits: the discard then matches nothing', async () => {
      const a = j1Shape();
      const c = client('beat', `BEGIN; UPDATE public.sessions SET expires_at = now() + interval '5 minutes' WHERE id='${a.fifth.id}';`, { hold: true });
      await waitFor(() => idle('beat'));
      const closing = client('close4', closeSql(a.uid, a.fifth.id));
      await waitFor(() => blocked('close4', 'beat'));
      c.child.stdin.end('COMMIT;\n');
      const [, cr] = await within(Promise.all([c.done, closing.done]), 20_000, 'deadlock or hang');
      assert.match(cr.stdout, /closed=0/);
      assert.equal(fifthRow(a.uid, a.fifth.id).status, 'active');
    });
    await t.test('(h) the product applies the same rule itself: the account\'s next Start fails its expired active take', () => {
      const a = j1Shape();
      const next = attempt(`${as(a.uid)} SELECT public.create_session_and_update_usage('${JSON.stringify({ title: 'next start', duration: 0, total_words: 0 })}'::jsonb,'private');`);
      t.diagnostic(`next start: ok=${next.ok} ${next.err.split('\n')[0]}`);
      assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'failed', has_transcript: false, obligation: 'completed' });
      const fresh = j1Shape({ expired: false });
      attempt(`${as(fresh.uid)} SELECT public.create_session_and_update_usage('${JSON.stringify({ title: 'next start', duration: 0, total_words: 0 })}'::jsonb,'private');`);
      assert.equal(fifthRow(fresh.uid, fresh.fifth.id).status, 'active', 'a take still inside its expiry is not failed by the next Start');
    });
    await t.test("the run's exact inventory: 3 saved, 1 failed, 1 active (lease, no transcript, nonzero duration); 0 leases; 1 expired instance; coaching 1 completed + 2 fenced_local; 1 journal claim", () => {
      const uid = randomUUID();
      const email = `rwt-journey-open-mic-${String(Date.now()).padStart(13, '0')}-51804393186@speaksharp.test`;
      sql(`INSERT INTO auth.users(id,email,raw_app_meta_data,email_confirmed_at) VALUES('${uid}','${email}','${JSON.stringify({ ct_run: BINDING, canary: true })}'::jsonb, now())`);
      const browser = { session: randomUUID(), instance: randomUUID() };
      sql(`INSERT INTO auth.sessions(id,user_id) VALUES('${browser.session}','${uid}')`);
      browsers.set(uid, browser);
      sql(`${as(uid)} SELECT public.open_app_instance('${browser.instance}'::uuid); SELECT public.set_practice_privacy_choices_v1(true,false,NULL);`);
      const make = (duration) => {
        const lease = randomUUID();
        const id = last(`${as(uid)} SELECT public.acquire_recording_lease('${lease}'::uuid,'j1',false);
          SELECT public.create_session_and_update_usage('${JSON.stringify({ title: 'synthetic j1 take', duration, total_words: 0, lease_id: lease })}'::jsonb,'private')->'new_session'->>'id';`);
        assert.match(id, /^[0-9a-f-]{36}$/); return { id, lease };
      };
      const saved = [0, 1, 2].map(() => { const k = make(0); assert.match(last(saveSql(uid, k.id, 'synthetic saved words')), /"success": ?true/);
        sql(`${as(uid)} SELECT public.release_recording_lease('${k.lease}');`); return k; });
      const failed = make(0);
      expire(failed.id);
      assert.equal(last(closeSql(uid, failed.id)), 'closed=1');
      sql(`${as(uid)} SELECT public.release_recording_lease('${failed.lease}');`);
      const active = make(7);
      sql(`${as(uid)} SELECT public.release_recording_lease('${active.lease}');`);
      // Fixture only (as the run left them): the app instance expired, and coaching rows in their terminal phases.
      sql(`INSERT INTO public.active_app_instance(user_id,auth_session_id,instance_id,deadline) VALUES('${uid}','${browser.session}','${browser.instance}',now() - interval '1 hour')
        ON CONFLICT (user_id) DO UPDATE SET deadline = now() - interval '1 hour'`);
      sql(`INSERT INTO public.account_coaching_operations(operation_id,user_id,session_id,phase,suggestion_sha256)
        VALUES('${randomUUID()}','${uid}','${saved[0].id}','completed','${'cd'.repeat(32)}'),
              ('${randomUUID()}','${uid}','${saved[1].id}','fenced_local',NULL),('${randomUUID()}','${uid}','${saved[2].id}','fenced_local',NULL)`);
      sql(`${as(uid, 'service_role')} SELECT public.claim_account_save_journal_cleanup_v1('${uid}','${JSON.stringify(BINDING)}'::jsonb,'${'ab'.repeat(32)}');`);
      const inv = JSON.parse(sql(`SELECT json_build_object(
        'completed',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}' AND status='completed'),
        'failed',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}' AND status='failed'),
        'active',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}' AND status='active'),
        'activeLeaseBlankDur',(SELECT count(*) FROM public.sessions WHERE id='${active.id}' AND lease_id='${active.lease}' AND coalesce(transcript,'')='' AND duration>0),
        'oblCompleted',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase='completed'),
        'oblAdmittedMatch',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase='admitted' AND session_id='${active.id}' AND lease_id='${active.lease}'),
        'leases',(SELECT count(*) FROM public.active_recording_lease WHERE user_id='${uid}'),
        'instancesExpired',(SELECT count(*) FROM public.active_app_instance WHERE user_id='${uid}' AND deadline < now()),
        'abandoned',(SELECT count(*) FROM public.recording_start_abandonments WHERE user_id='${uid}'),
        'coaching',(SELECT string_agg(phase,',' ORDER BY phase) FROM public.account_coaching_operations WHERE user_id='${uid}'),
        'claims',(SELECT count(*) FROM public.account_save_journal_cleanup_claims WHERE user_id='${uid}'))`));
      assert.deepEqual(inv, { completed: 3, failed: 1, active: 1, activeLeaseBlankDur: 1, oblCompleted: 4, oblAdmittedMatch: 1,
        leases: 0, instancesExpired: 1, abandoned: 0, coaching: 'completed,fenced_local,fenced_local', claims: 1 });
      const refused = deleteAuth(uid);
      assert.equal(refused.ok, false); t.diagnostic(`exact inventory, plain delete: ${refused.err.split('\n')[0]}`);
      // The existing cleanup's own order (cleanupRunOwnedAccount): re-claim the journal with the recovery's binding and its own
      // fresh secret, close the stopped take, delete in Auth, then delete the deleted account's journal and read back zero.
      const secret = 'ef'.repeat(32);
      const reclaim = attempt(`${as(uid, 'service_role')} SELECT public.claim_account_save_journal_cleanup_v1('${uid}','${JSON.stringify(BINDING)}'::jsonb,'${secret}');`);
      t.diagnostic(`exact inventory, re-claim: ok=${reclaim.ok} ${reclaim.out.split('\n').at(-1)} ${reclaim.err.split('\n')[0]}`);
      assert.equal(reclaim.ok, true, 'the cleanup re-claims the run\'s existing journal claim');
      expire(active.id);
      assert.equal(last(closeSql(uid, active.id)), 'closed=1');
      assert.deepEqual(fifthRow(uid, active.id), { status: 'failed', has_transcript: false, obligation: 'completed' });
      const del = deleteAuth(uid);
      t.diagnostic(`exact inventory, delete after close: ok=${del.ok} ${del.err.split('\n')[0]}`);
      assert.equal(del.ok, true, 'fenced_local coaching rows and the journal claim do not block the guarded delete');
      assert.deepEqual(residue(uid), { sessions: 0, profiles: 0, openObligations: 0, leases: 0, abandoned: 0, instances: 0 });
      assert.equal(sql(`SELECT count(*) FROM public.account_coaching_operations WHERE user_id='${uid}'`), '0');
      // The completed journal rows and the claim outlive Auth; the cleanup's post-delete step removes them, with a zero readback.
      assert.equal(sql(`SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}'`), '5');
      const cleared = attempt(`${as(uid, 'service_role')} SELECT 'remaining=' || coalesce(public.delete_deleted_account_save_journal_v1('${uid}','${secret}')::text,'null');`);
      t.diagnostic(`exact inventory, post-delete journal delete: ok=${cleared.ok} ${cleared.out.split('\n').at(-1)} ${cleared.err.split('\n')[0]}`);
      assert.equal(cleared.ok, true);
      assert.equal(sql(`SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}'`), '0', 'completed journal rows removed');
      assert.equal(sql(`SELECT count(*) FROM public.account_save_journal_cleanup_claims WHERE user_id='${uid}'`), '0', 'claim removed');
    });

  } finally {
    for (const c of clients) c.child.kill('SIGKILL');
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8', stdio: 'ignore' }); } catch { /* stopped */ } }
    rmSync(root, { recursive: true, force: true });
  }
});
