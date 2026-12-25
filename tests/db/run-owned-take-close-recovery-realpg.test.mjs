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
  function j1Shape({ releaseFifth = false, expired = true, fenced = true } = {}) {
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
    // The run's own order: the next take's acquire replaced this take's lease and fenced it while its last heartbeat expiry was
    // still ahead (fence 15:18:28Z, expiry 15:22:55Z), so the next Start's expiry rule did not touch it; then that expiry passed.
    if (fenced && !releaseFifth) {
      sql(`UPDATE public.sessions SET expires_at = now() + interval '2 seconds' WHERE id='${fifth.id}'`);
      displace(uid, fifth);
      if (expired) waitExpired(fifth.id);
    } else if (expired) expire(fifth.id);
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
  const readOf = id => sql(`SELECT coalesce(lease_id::text,'') || '|' || coalesce(expires_at::text,'') || '|' || coalesce(recording_fenced_at::text,'')
    FROM public.sessions WHERE id='${id}'`).split('|');
  // Same owner, session and lease, still active, still the exact read expiry AND the exact read recording fence with its audited
  // reason 'displaced' (never unfenced, no other reason).
  const closeSql = (uid, id, [lease, expiry, fence] = readOf(id), reason = 'displaced') => `${as(randomUUID(), 'service_role')}
    WITH u AS (UPDATE public.sessions SET status='failed' WHERE id='${id}' AND user_id='${uid}'
      AND lease_id IS NOT DISTINCT FROM NULLIF('${lease}','')::uuid AND status='active'
      AND expires_at = NULLIF('${expiry}','')::timestamptz AND recording_fenced_at = NULLIF('${fence}','')::timestamptz
      AND recording_fenced_reason = '${reason}' RETURNING id)
    SELECT 'closed=' || count(*) FROM u;`;
  // The ended run's own fence, by the product's path (1476 F1): the next take's acquire replaces the take's stale lease and
  // DISPLACES it (recording_fenced_at = now(), reason 'displaced'). That next take then ended failed and its lease was released,
  // leaving no live lease (the run's inventory: one failed take, one fenced active take, no lease). Returns the next take.
  const displace = (uid, take) => {
    sql(`UPDATE public.active_recording_lease SET heartbeat_at = now() - interval '1 minute' WHERE user_id='${uid}' AND lease_id='${take.lease}'`);
    const lease = randomUUID();
    const id = last(`${as(uid)} SELECT public.acquire_recording_lease('${lease}'::uuid,'j1',false);
      SELECT public.create_session_and_update_usage('${JSON.stringify({ title: 'synthetic next take', duration: 0, total_words: 0, lease_id: lease })}'::jsonb,'private')->'new_session'->>'id';`);
    assert.match(id, /^[0-9a-f-]{36}$/, 'next take created under the new lease');
    sql(`UPDATE public.sessions SET status='failed' WHERE id='${id}'`);
    sql(`${as(uid)} SELECT public.release_recording_lease('${lease}');`);
    return { id, lease };
  };
  // Time passing for a take its page abandoned: its last heartbeat's expiry is long gone (the J1 take expired at about 15:25Z).
  // Real time passing, never a rewrite of a fenced row (the product refuses that): wait until the take's own expiry is behind now().
  const waitExpired = (id) => {
    for (let i = 0; i < 100 && sql(`SELECT expires_at < now() FROM public.sessions WHERE id='${id}'`) !== 't'; i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    assert.equal(sql(`SELECT expires_at < now() FROM public.sessions WHERE id='${id}'`), 't', 'the take expired');
  };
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
      assert.deepEqual(shape(a.uid), { users: 1, completed: 4, active: 1, failed: 1, oblCompleted: 5, oblOpen: 1, leases: 0 });
      assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'active', has_transcript: false, obligation: 'admitted' });
      const refused = deleteAuth(a.uid);
      assert.equal(refused.ok, false, 'without the close, the guarded delete is refused');
      assert.equal(shape(a.uid).users, 1);
      t.diagnostic(`delete refused with: ${refused.err.split('\n')[0]}`);
    });

    await t.test('the close settles the obligation, then the guarded delete passes with zero residue (lease held and released)', () => {
      // The released-lease variant is unfenced, so the fenced predicate never closes it; only the run's fenced shape is closed.
      const unfenced = j1Shape({ releaseFifth: true });
      assert.equal(last(closeSql(unfenced.uid, unfenced.fifth.id)), 'closed=0');
      for (const releaseFifth of [false]) {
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
    await t.test('(f) the fenced shape: only the exact read expiry and the exact read fence close it, once', () => {
      const a = j1Shape();
      const [lease, expiry, fence] = readOf(a.fifth.id);
      assert.ok(fence, 'the product fenced the take when its lease was replaced');
      assert.equal(sql(`SELECT recording_fenced_reason FROM public.sessions WHERE id='${a.fifth.id}'`), 'displaced');
      const plus = (ts) => sql(`SELECT ('${ts}'::timestamptz + interval '1 microsecond')::text`);
      for (const [why, read] of [['expiry one microsecond off', [lease, plus(expiry), fence]], ['fence one microsecond off', [lease, expiry, plus(fence)]],
        ['no fence', [lease, expiry, '']], ['no expiry', [lease, '', fence]], ['another lease', [randomUUID(), expiry, fence]]]) {
        assert.equal(last(closeSql(a.uid, a.fifth.id, read)), 'closed=0', why);
      }
      assert.equal(last(closeSql(a.uid, a.fifth.id, [lease, expiry, fence], 'save_only')), 'closed=0', 'another fence reason');
      assert.equal(fifthRow(a.uid, a.fifth.id).status, 'active');
      assert.equal(last(closeSql(a.uid, a.fifth.id, [lease, expiry, fence])), 'closed=1', 'the exact read fence and expiry close it');
      assert.equal(last(closeSql(a.uid, a.fifth.id, [lease, expiry, fence])), 'closed=0', 'once only');
      assert.deepEqual(fifthRow(a.uid, a.fifth.id), { status: 'failed', has_transcript: false, obligation: 'completed' });
      assert.equal(readOf(a.fifth.id)[2], fence, 'the fence is kept: the take is never unfenced');
    });
    await t.test('(g) on the fenced take nothing can renew it or move its fence: a heartbeat, a re-fence and an unfence are refused', () => {
      const a = j1Shape();
      const before = readOf(a.fifth.id);
      const hb = attempt(`${as(a.uid)} SELECT public.heartbeat_session('${a.fifth.id}'::uuid, 1);`);
      t.diagnostic(`heartbeat on the fenced take: ok=${hb.ok} ${hb.out.split('\n').at(-1)} ${hb.err.split('\n')[0]}`);
      assert.ok(!hb.ok || !/"success": ?true/.test(hb.out), 'a heartbeat on a fenced take does not succeed');
      for (const change of [`recording_fenced_at = now()`, `recording_fenced_at = NULL`, `recording_fenced_reason = 'save_only'`, `expires_at = now() + interval '5 minutes'`]) {
        const r = attempt(`UPDATE public.sessions SET ${change} WHERE id='${a.fifth.id}'`);
        assert.equal(r.ok, false, change);
      }
      assert.deepEqual(readOf(a.fifth.id), before);
      assert.equal(last(closeSql(a.uid, a.fifth.id, before)), 'closed=1');
    });
    await t.test('(i) an unfenced take never matches the fenced predicate, even with its exact expiry', () => {
      const a = j1Shape({ fenced: false });
      assert.equal(readOf(a.fifth.id)[2], '');
      assert.equal(last(closeSql(a.uid, a.fifth.id)), 'closed=0');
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
      // The run's order: the active take's heartbeat expiry passed, then the next take's acquire replaced its lease (fencing it,
      // 'displaced'); that next take ended failed and its lease was released.
      const active = make(7);
      sql(`UPDATE public.sessions SET expires_at = now() + interval '2 seconds' WHERE id='${active.id}'`);
      displace(uid, active);
      waitExpired(active.id);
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
        'activeFencedThenExpired',(SELECT count(*) FROM public.sessions WHERE id='${active.id}' AND recording_fenced_reason='displaced'
          AND recording_fenced_at IS NOT NULL AND recording_fenced_at < expires_at AND expires_at < now()),
        'oblCompleted',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase='completed'),
        'oblAdmittedMatch',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}' AND phase='admitted' AND session_id='${active.id}' AND lease_id='${active.lease}'),
        'leases',(SELECT count(*) FROM public.active_recording_lease WHERE user_id='${uid}'),
        'instancesExpired',(SELECT count(*) FROM public.active_app_instance WHERE user_id='${uid}' AND deadline < now()),
        'abandoned',(SELECT count(*) FROM public.recording_start_abandonments WHERE user_id='${uid}'),
        'coaching',(SELECT string_agg(phase,',' ORDER BY phase) FROM public.account_coaching_operations WHERE user_id='${uid}'),
        'claims',(SELECT count(*) FROM public.account_save_journal_cleanup_claims WHERE user_id='${uid}'))`));
      assert.deepEqual(inv, { completed: 3, failed: 1, active: 1, activeLeaseBlankDur: 1, activeFencedThenExpired: 1, oblCompleted: 4, oblAdmittedMatch: 1,
        leases: 0, instancesExpired: 1, abandoned: 0, coaching: 'completed,fenced_local,fenced_local', claims: 1 });
      const refused = deleteAuth(uid);
      assert.equal(refused.ok, false); t.diagnostic(`exact inventory, plain delete: ${refused.err.split('\n')[0]}`);
      // Another live test account of another run holds an open claim too (run 51854870996). It must stay exactly as it is.
      const inventory = () => JSON.parse(sql(`${as(uid, 'service_role')} SELECT public.list_unfinished_account_save_journal_cleanup_runs_v1(0)::text;`).split('\n').at(-1));
      const alone = inventory();
      const other = randomUUID(), otherRun = { ...BINDING, runId: '49170302021' };
      sql(`INSERT INTO auth.users(id,email,raw_app_meta_data,email_confirmed_at) VALUES('${other}','rwt-journey-other-${Date.now()}@speaksharp.test','${JSON.stringify({ ct_run: otherRun })}'::jsonb, now())`);
      sql(`${as(other, 'service_role')} SELECT public.claim_account_save_journal_cleanup_v1('${other}','${JSON.stringify(otherRun)}'::jsonb,'${'aa'.repeat(32)}');`);
      const otherClaim = () => sql(`SELECT c::text FROM public.account_save_journal_cleanup_claims c WHERE user_id='${other}'`);
      const otherBefore = otherClaim();
      const beforeReclaim = inventory();
      assert.deepEqual(beforeReclaim, { ...alone, claims: alone.claims + 1, live: alone.live + 1 }, 'a first claim on an account adds one live claim');
      // The claim is the ownership proof: the database refuses another run's binding, no binding, or a binding the account does not
      // carry, and a refusal changes nothing. While the account is live, resume refuses before it looks at any claim.
      const before = sql('SELECT json_agg(c ORDER BY user_id)::text FROM public.account_save_journal_cleanup_claims c');
      for (const wrong of [`'${JSON.stringify(otherRun)}'::jsonb`, 'NULL', `'${JSON.stringify({ ...BINDING, runAttempt: '2' })}'::jsonb`]) {
        assert.equal(attempt(`${as(uid, 'service_role')} SELECT public.claim_account_save_journal_cleanup_v1('${uid}',${wrong},'${'bc'.repeat(32)}');`).ok, false, `refused: ${wrong}`);
      }
      const early = attempt(`${as(uid, 'service_role')} SELECT public.resume_account_save_journal_cleanup_v1('${uid}','${email}','${JSON.stringify(BINDING)}'::jsonb,'${'bc'.repeat(32)}');`);
      assert.equal(early.ok, false); assert.match(early.err, /still exists/);
      assert.equal(sql('SELECT json_agg(c ORDER BY user_id)::text FROM public.account_save_journal_cleanup_claims c'), before);
      // The existing cleanup's own order (cleanupRunOwnedAccount): re-claim the journal with the recovery's binding and its own
      // fresh secret, close the stopped take, delete in Auth, then delete the deleted account's journal and read back zero.
      const secret = 'ef'.repeat(32);
      const reclaim = attempt(`${as(uid, 'service_role')} SELECT public.claim_account_save_journal_cleanup_v1('${uid}','${JSON.stringify(BINDING)}'::jsonb,'${secret}');`);
      t.diagnostic(`exact inventory, re-claim: ok=${reclaim.ok} ${reclaim.out.split('\n').at(-1)} ${reclaim.err.split('\n')[0]}`);
      assert.equal(reclaim.ok, true, 'the cleanup re-claims the run\'s existing journal claim');
      assert.deepEqual(inventory(), beforeReclaim, 'claiming an account that already holds a claim adds none: the open claim was its own');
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
      // The target's own proof, by its id, address and run; the other account's claim is untouched, and so is every other count.
      const resume = attempt(`${as(uid, 'service_role')} SELECT public.resume_account_save_journal_cleanup_v1('${uid}','${email}','${JSON.stringify(BINDING)}'::jsonb,'${secret}');`);
      assert.equal(resume.ok, false); assert.match(resume.err, /no cleanup claim/);
      assert.equal(otherClaim(), otherBefore);
      assert.deepEqual(inventory(), { ...beforeReclaim, claims: beforeReclaim.claims - 1, live: beforeReclaim.live - 1 });
    });

  } finally {
    for (const c of clients) c.child.kill('SIGKILL');
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8', stdio: 'ignore' }); } catch { /* stopped */ } }
    rmSync(root, { recursive: true, force: true });
  }
});
