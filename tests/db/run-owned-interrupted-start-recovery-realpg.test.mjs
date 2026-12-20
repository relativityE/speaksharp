// Native, owned disposable PostgreSQL. No hosted database, provider or model calls.
// Run-owned interrupted-Start recovery (20261217013000), on the actual product migration chain (the same BOOTSTRAP and
// migrations the PGlite chain suites replay), with real concurrent connections and pg_blocking_pids barriers:
// - the J7.c shape (one admitted unbound obligation, its lease, no take, plus the run's own journal cleanup claim) is fenced
//   and removed in one transaction; the receipt is committed with it; a repeat or a lost response reads the same receipt;
// - identity before any change: the audited digest is registered on the target once (write-once); no pin, a caller digest
//   other than the pin, a pin of another account, an unknown target, two candidates, and an account already gone
//   (NOTHING_FOUND, never cleared) change nothing;
// - shape: a take, a second obligation, a completed obligation, owned feedback, a feedback fence, another run's or an
//   unbound journal claim change nothing;
// - both lock orders for a new Start, a delayed save, a feedback-fence open and a journal re-claim: a writer in flight is
//   waited for and its result decides (HOLD or CLEARED); a writer that arrives during the recovery waits and then fails
//   because the account is gone (the refusal never relies on the abandonment marker, which goes with the account);
// - service_role only; the migration's own pinned J7.c target row.
// Negative control: RECOVERY_WITHOUT=1 replays the chain without the migration; every recovery assertion then fails.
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
import { buildRunOwnedStartRecoveryReport, collectRunOwnedStartRecovery, runOwnedAccountDigest } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { createRequire } from 'node:module';
const requireCjs = createRequire(import.meta.url);
const { buildRecoveryRecord } = requireCjs('../../tools/cloud-test/nightly/nightly-recovery-record.cjs');
const { convergeRecoveryState } = requireCjs('../../tools/cloud-test/nightly/nightly-recovery-converge.cjs');
const { priorCleanupAdmission } = requireCjs('../../tools/cloud-test/nightly/prior-cleanup-gate.cjs');
const { gitStore } = requireCjs('../../tools/cloud-test/nightly/tests/git-store.cjs');

const DIR = 'backend/supabase/migrations';
const CANDIDATE = '20261217013000_run_owned_interrupted_start_recovery.sql';
const CONTRACT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
// Supabase's auth.sessions, the JWT session claim and the app metadata column the run binding lives in.
const AUTH = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}'::jsonb;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;
const J7C_KEY = '2026-12-16-run-49809044924/J7.c';
const J7C_BINDING = { role: 'rwt-journey', runId: '49809044924', runAttempt: '1', repository: 'relativityE/speaksharp',
  workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
/** The recovery route's legAccountDigest (tools/cloud-test/nightly/nightly-recovery-record.cjs), recomputed here. */
// The adapter's legAccountDigest v1: the SQL recomputation must agree with it byte for byte, or nothing here clears.
const digest = (runId, attempt, leg, uid) => runOwnedAccountDigest({ runId, attempt, leg, userId: uid });

test('run-owned interrupted-Start recovery: fence, removal and receipt in one transaction (real PostgreSQL)', { timeout: 300_000 }, async t => {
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
  const without = process.env.RECOVERY_WITHOUT === '1';
  // Scoped to this proof's own prefix (through 20261217013000). A later reviewed migration (the 20261217140000 J7.c
  // repin) is proven by its own suite and must not change what this one replays.
  const migrations = readdirSync(DIR).filter(isProductReplayMigration).filter(f => f <= CANDIDATE)
    .filter(f => f !== CANDIDATE || !without).sort();
  assert.ok(without || migrations.at(-1) === CANDIDATE, `last replayed migration is ${migrations.at(-1)}`);

  const root = mkdtempSync(join(tmpdir(), 'run-recovery-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'recovery_fixture_admin', PGDATABASE: 'postgres' };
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

  const browsers = new Map();
  const as = (uid, role = 'authenticated') => {
    const b = role === 'authenticated' ? browsers.get(uid) : undefined;
    return `SELECT set_config('request.jwt.claim.sub','${role === 'authenticated' ? uid : ''}',false),
      set_config('request.jwt.claim.role','${role}',false),
      set_config('request.jwt.claim.session_id','${b?.session ?? ''}',false),
      set_config('request.headers','${JSON.stringify(b ? { 'x-speaksharp-app-instance': b.instance } : {})}',false); SET ROLE ${role};`;
  };
  let run = 59809044924;
  /** A test-only target (inserted by the fixture admin, as a reviewed migration would), for one fresh run. */
  function target(leg = 'J7.c') {
    const runId = String(++run);
    const binding = { ...J7C_BINDING, runId };
    const key = `test-run-${runId}/${leg}`;
    sql(`INSERT INTO public.run_owned_start_recovery_targets(target_key,run_id,run_attempt,leg,email_pattern,run_binding)
      VALUES('${key}','${runId}',1,'${leg}','^rwt-journey-adverse-offline-mid-download-[0-9]{13}-${runId}@speaksharp\\.test$',
      '${JSON.stringify(binding)}'::jsonb)`);
    return { key, runId, leg, binding };
  }
  /** A run-owned journey account for `tg`, signed in from one browser. */
  function account(tg, { suffix = '', binding = tg.binding, meta = {} } = {}) {
    const uid = randomUUID();
    const email = `rwt-journey-adverse-offline-mid-download-${String(Date.now()).padStart(13, '0')}${suffix}-${tg.runId}@speaksharp.test`;
    sql(`INSERT INTO auth.users(id,email,raw_app_meta_data) VALUES('${uid}','${email}','${JSON.stringify({ ct_run: binding, ...meta })}'::jsonb)`);
    const browser = { session: randomUUID(), instance: randomUUID() };
    sql(`INSERT INTO auth.sessions(id,user_id) VALUES('${browser.session}','${uid}')`);
    browsers.set(uid, browser);
    sql(`${as(uid)} SELECT public.open_app_instance('${browser.instance}'::uuid); SELECT public.set_practice_privacy_choices_v1(true,false,NULL);`);
    return { uid, email, tg, pin: digest(tg.runId, 1, tg.leg, uid) };
  }
  const acquireSql = (uid, lease) => `${as(uid)} SELECT 'acq=' || (public.acquire_recording_lease('${lease}'::uuid,'j7c',false)->>'acquired');`;
  const createSql = (uid, lease) => `${as(uid)} SELECT 'take=' || coalesce(public.create_session_and_update_usage(
    '${JSON.stringify({ title: 'synthetic j7c take', duration: 3, total_words: 0, ...(lease ? { lease_id: lease } : {}) })}'::jsonb,'private')
    ->'new_session'->>'id','none');`;
  const registerSql = (key, pin) => `${as(randomUUID(), 'service_role')}
    SELECT public.register_run_owned_start_recovery_pin_v1('${key}','${pin}');`;
  const register = (key, pin) => JSON.parse(last(registerSql(key, pin)));
  const claimSql = (a, binding = a.tg.binding) => `${as(a.uid, 'service_role')}
    SELECT public.claim_account_save_journal_cleanup_v1('${a.uid}','${JSON.stringify(binding)}'::jsonb,'${'ab'.repeat(32)}');`;
  /** The J7.c shape: one admitted Start, no take, and the run's own interrupted journal cleanup claim. */
  function stuck(tg = target(), { claim = true, pinned = true, ...owned } = {}) {
    const a = account(tg, owned); a.lease = randomUUID();
    if (pinned) assert.deepEqual(register(tg.key, a.pin), { pinned: true, repeated: false });
    assert.equal(last(acquireSql(a.uid, a.lease)), 'acq=true');
    if (claim) sql(claimSql(a));
    return a;
  }
  const recoverSql = (key, pin) => `${as(randomUUID(), 'service_role')}
    SELECT public.recover_run_owned_interrupted_start_v1('${key}','${pin}');`;
  const recover = (a, pin = a.pin, key = a.tg.key) => JSON.parse(last(recoverSql(key, pin)));
  const read = key => JSON.parse(last(`${as(randomUUID(), 'service_role')} SELECT public.read_run_owned_start_recovery_v1('${key}');`));
  const state = uid => JSON.parse(sql(`SELECT json_build_object(
    'users',(SELECT count(*) FROM auth.users WHERE id='${uid}'),
    'profiles',(SELECT count(*) FROM public.user_profiles WHERE id='${uid}'),
    'obligations',(SELECT count(*) FROM public.account_save_obligations WHERE user_id='${uid}'),
    'leases',(SELECT count(*) FROM public.active_recording_lease WHERE user_id='${uid}'),
    'takes',(SELECT count(*) FROM public.sessions WHERE user_id='${uid}'),
    'abandoned',(SELECT count(*) FROM public.recording_start_abandonments WHERE user_id='${uid}'),
    'claims',(SELECT count(*) FROM public.account_save_journal_cleanup_claims WHERE user_id='${uid}'),
    'fences',(SELECT count(*) FROM public.rwt_feedback_fences WHERE owner_uid='${uid}'))`));
  const STUCK = { users: 1, profiles: 1, obligations: 1, leases: 1, takes: 0, abandoned: 0, claims: 1, fences: 0 };
  const GONE = { users: 0, profiles: 0, obligations: 0, leases: 0, takes: 0, abandoned: 0, claims: 0, fences: 0 };
  const stamped = key => sql(`SELECT completed_at IS NOT NULL FROM public.run_owned_start_recovery_targets WHERE target_key='${key}'`) === 't';

  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB -c deadlock_timeout=100ms`], { encoding: 'utf8' });
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    writeFileSync(join(root, 'bootstrap.sql'), BOOTSTRAP); file(join(root, 'bootstrap.sql'));
    writeFileSync(join(root, 'auth.sql'), AUTH); file(join(root, 'auth.sql'));
    for (const migration of migrations) file(resolve(DIR, migration));
    sql('GRANT SELECT ON public.user_profiles TO authenticated');
    assert.equal(sql("SELECT current_setting('transaction_isolation')"), 'read committed');

    await t.test('installed: the pinned J7.c target only, no client table access, service_role-only EXECUTE', () => {
      assert.deepEqual(JSON.parse(sql(`SELECT json_agg(json_build_object('key',target_key,'run',run_id,'attempt',run_attempt,'leg',leg,
        'pattern',email_pattern,'binding',run_binding,'done',completed_at IS NOT NULL))::text FROM public.run_owned_start_recovery_targets`)),
      [{ key: J7C_KEY, run: '49809044924', attempt: 1, leg: 'J7.c',
        pattern: '^rwt-journey-adverse-offline-mid-download-[0-9]{13}-49809044924@speaksharp\\.test$',
        binding: J7C_BINDING, done: false }]);
      for (const sig of ['recover_run_owned_interrupted_start_v1(text,text)', 'read_run_owned_start_recovery_v1(text)',
        'register_run_owned_start_recovery_pin_v1(text,text)']) {
        const fn = `to_regprocedure('public.${sig}')`;
        assert.equal(sql(`SELECT prosecdef::text||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid=${fn}`), 'true|search_path=""', sig);
        assert.equal(sql(`SELECT string_agg(r||'='||has_function_privilege(r,${fn},'EXECUTE')::text, ',' ORDER BY r)
          FROM unnest(ARRAY['anon','authenticated','service_role']) r`), 'anon=false,authenticated=false,service_role=true', sig);
      }
      assert.equal(sql(`SELECT string_agg(r||'='||has_table_privilege(r,'public.run_owned_start_recovery_targets','SELECT,INSERT,UPDATE,DELETE')::text, ','
        ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r`), 'anon=false,authenticated=false,service_role=false');
    });

    await t.test('exact-apply postflight: passes on the installed migration; refuses a changed body, a grant, a used target', () => {
      const post = () => attempt(`\\i ${resolve('scripts/run-owned-start-recovery-db-postflight.sql')}`);
      const ok = post();
      assert.equal(ok.ok, true, ok.err); assert.match(ok.out, /run-owned start recovery postflight passed/);
      sql('GRANT SELECT ON public.run_owned_start_recovery_targets TO service_role');
      assert.match(post().err, /service_role has access/);
      sql('REVOKE SELECT ON public.run_owned_start_recovery_targets FROM service_role');
      sql(`UPDATE public.run_owned_start_recovery_targets SET owner_digest='${'0'.repeat(64)}',pinned_at=now(),found=1,deleted=1,
        remaining=0,completed_at=now(),recovered_user_id=gen_random_uuid() WHERE target_key='${J7C_KEY}'`);
      assert.match(post().err, /not exactly the J7.c target, unpinned and unrecovered/);
      sql(`UPDATE public.run_owned_start_recovery_targets SET owner_digest=NULL,pinned_at=NULL,found=NULL,deleted=NULL,remaining=NULL,
        completed_at=NULL,recovered_user_id=NULL WHERE target_key='${J7C_KEY}'`);
      sql(`ALTER FUNCTION public.read_run_owned_start_recovery_v1(text) VOLATILE`);
      assert.match(post().err, /read_run_owned_start_recovery_v1 is not the exact reviewed definition/);
      sql(`ALTER FUNCTION public.read_run_owned_start_recovery_v1(text) STABLE`);
      sql('GRANT EXECUTE ON FUNCTION public.read_run_owned_start_recovery_account_v1(text,text) TO authenticated');
      assert.match(post().err, /authenticated can execute/);
      sql('REVOKE EXECUTE ON FUNCTION public.read_run_owned_start_recovery_account_v1(text,text) FROM authenticated');
      assert.equal(post().ok, true);
    });

    await t.test('recovers the exact J7.c shape in one transaction; the receipt survives; repeat and lost response read it', () => {
      const a = stuck();
      assert.deepEqual(state(a.uid), STUCK);
      // Control: the shipped save delete guard refuses the plain account delete (the HOLD that stranded J7.c).
      assert.match(attempt(`DELETE FROM auth.users WHERE id='${a.uid}'`).err, /account admitted save unsettled/);
      assert.deepEqual(read(a.tg.key), { status: 'NOT_RECOVERED', target: a.tg.key, pinned: true });
      const r = recover(a);
      assert.equal(r.status, 'CLEARED'); assert.equal(r.repeated, false);
      assert.deepEqual([r.found, r.deleted, r.remaining, r.runId, r.attempt, r.leg, r.pinned], [1, 1, 0, a.tg.runId, 1, 'J7.c', true]);
      // Receipt-only: no answer of any function echoes the registered digest.
      assert.equal(JSON.stringify(r).includes(a.pin), false, 'the receipt echoes the pin');
      assert.equal(JSON.stringify(read(a.tg.key)).includes(a.pin), false, 'the read echoes the pin');
      // The removed account's id stays in the closed table: neither the recovery nor the receipt read returns it.
      assert.equal(JSON.stringify(r).includes(a.uid), false, 'the receipt returns the account id');
      assert.equal(JSON.stringify(read(a.tg.key)).includes(a.uid), false, 'the read returns the account id');
      assert.deepEqual(state(a.uid), GONE);
      // The adapter accepts this committed receipt only beside an independent not-found for the same account.
      const t = { key: a.tg.key, runId: a.tg.runId, attempt: 1, leg: 'J7.c' };
      assert.deepEqual(buildRunOwnedStartRecoveryReport({ target: t, receipt: r, account: { status: 'not_found' } }),
        { cleared: true, report: { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: a.tg.runId, attempt: 1, leg: 'J7.c' } });
      assert.equal(buildRunOwnedStartRecoveryReport({ target: t, receipt: r, account: { status: 'found' } }).cleared, false);
      // Lost response: the committed receipt is readable without running again, and a repeat returns it unchanged.
      const receipt = read(a.tg.key);
      const { repeated: first, ...committed } = r;
      assert.equal(first, false, 'the first call executed the recovery');
      assert.deepEqual(receipt, committed, 'the read receipt is exactly what the recovery committed');
      assert.deepEqual(recover(a), { ...receipt, repeated: true });
      // A repeat under any other digest is refused, and the receipt is unchanged.
      assert.deepEqual(recover(a, digest(a.tg.runId, 1, 'J7.c', randomUUID())), { status: 'HOLD_IDENTITY_MISMATCH' });
      assert.deepEqual(read(a.tg.key), receipt);
    });

    await t.test('process loss: the recovering process dies after commit; a fresh process with only the key and pin proves it', async () => {
      const a = stuck();
      const psqlEnv = { ...env, RECOVERY_PSQL: bin.psql, RECOVERY_PSQL_ARGS: JSON.stringify(args) };
      // The first process commits the recovery and is killed before it can answer anyone.
      const crash = join(root, 'crash-after-commit.mjs');
      writeFileSync(crash, `import { execFileSync } from 'node:child_process';
        execFileSync(process.env.RECOVERY_PSQL, [...JSON.parse(process.env.RECOVERY_PSQL_ARGS), '-c',
          "SET ROLE service_role; SELECT public.recover_run_owned_interrupted_start_v1('" + process.env.KEY + "','" + process.env.PIN + "')"],
          { stdio: 'ignore' });
        setInterval(() => {}, 60_000);`);
      const first = spawn(process.execPath, [crash], { env: { ...psqlEnv, KEY: a.tg.key, PIN: a.pin }, stdio: ['ignore', 'pipe', 'pipe'] });
      let firstOut = ''; first.stdout.on('data', x => { firstOut += x; });
      const firstGone = new Promise(ok => first.on('close', (code, signal) => ok(signal)));
      await waitFor(() => stamped(a.tg.key), 20_000, 'the first process never committed the recovery');
      first.kill('SIGKILL');
      assert.equal(await within(firstGone, 10_000, 'the first process did not die'), 'SIGKILL');
      assert.equal(firstOut, '', 'the killed process answered');
      assert.deepEqual(state(a.uid), GONE);

      // A fresh process: the adapter with only the target key and the protected digest; the account id is never an input.
      const fresh = join(root, 'fresh-process.mjs');
      writeFileSync(fresh, `import { execFileSync } from 'node:child_process';
        import { collectRunOwnedStartRecovery } from ${JSON.stringify(resolve('scripts/lib/runOwnedStartRecoveryReport.mjs'))};
        const psql = text => execFileSync(process.env.RECOVERY_PSQL, [...JSON.parse(process.env.RECOVERY_PSQL_ARGS), '-c', text],
          { encoding: 'utf8' }).trim().split('\\n').at(-1);
        const calls = [];
        const rpc = async (name, a) => {
          calls.push(name);
          const list = Object.values(a).map(v => "'" + v + "'").join(',');
          return JSON.parse(psql('SET ROLE service_role; SELECT public.' + name + '(' + list + ')'));
        };
        const getUserById = async id => ({ status: psql("SELECT count(*) FROM auth.users WHERE id = '" + id + "'") === '0' ? 'not_found' : 'found' });
        const result = await collectRunOwnedStartRecovery({ target: JSON.parse(process.env.TARGET), pin: process.env.PIN, rpc, getUserById });
        process.stdout.write(JSON.stringify({ result, calls }));`);
      const t = { key: a.tg.key, runId: a.tg.runId, attempt: 1, leg: 'J7.c' };
      const resume = pin => execFileSync(process.execPath, [fresh],
        { env: { ...psqlEnv, TARGET: JSON.stringify(t), PIN: pin }, encoding: 'utf8', timeout: 30_000 });
      const out = resume(a.pin);
      assert.deepEqual(JSON.parse(out), { result: { cleared: true, report: { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1,
        remaining: 0, runId: a.tg.runId, attempt: 1, leg: 'J7.c' } },
        calls: ['read_run_owned_start_recovery_v1', 'read_run_owned_start_recovery_account_v1'] }, 'the fresh process recovered again');
      assert.equal(out.includes(a.uid), false, 'the fresh process printed the account id');
      assert.equal(out.includes(a.pin), false, 'the fresh process printed the pin');

      // Another digest gets no account id and never clears; nor does an account Auth still reports.
      const wrong = JSON.parse(resume(digest(a.tg.runId, 1, 'J7.c', randomUUID())));
      assert.deepEqual(wrong.result, { cleared: false, reason: 'account-ref-invalid' });
      assert.deepEqual(sql(`SET ROLE service_role; SELECT public.read_run_owned_start_recovery_account_v1('${a.tg.key}','${'0'.repeat(64)}')`),
        '{"status": "HOLD_IDENTITY_MISMATCH"}');
      sql(`INSERT INTO auth.users(id,email) VALUES('${a.uid}','${a.email}')`);
      assert.deepEqual(JSON.parse(resume(a.pin)).result, { cleared: false, reason: 'account-still-present' });
      sql(`DELETE FROM auth.users WHERE id='${a.uid}'`);
      // Before any recovery the account read returns no id, even to the registered pin.
      const pending = stuck();
      assert.deepEqual(JSON.parse(last(`${as(randomUUID(), 'service_role')}
        SELECT public.read_run_owned_start_recovery_account_v1('${pending.tg.key}','${pending.pin}');`)),
        { status: 'NOT_RECOVERED', target: pending.tg.key });
    });

    await t.test('identity before any change: write-once pin; no pin, another digest, another account, two, already gone', () => {
      // The pin is registered once, by its own protected step; the same value is a no-op, any other value is refused.
      const fresh = target(); const f = account(fresh); f.lease = randomUUID();
      assert.equal(last(acquireSql(f.uid, f.lease)), 'acq=true');
      assert.deepEqual(recover(f), { status: 'HOLD_IDENTITY_UNPINNED' }, 'no registered pin: the caller digest is not the pin');
      for (const bad of ['', 'A'.repeat(64), 'not-a-digest']) assert.deepEqual(register(fresh.key, bad), { pinned: false, reason: 'malformed' });
      assert.deepEqual(register('no-such-target', f.pin), { pinned: false, reason: 'unknown_target' });
      assert.deepEqual(register(fresh.key, f.pin), { pinned: true, repeated: false });
      assert.deepEqual(register(fresh.key, f.pin), { pinned: true, repeated: true });
      assert.deepEqual(register(fresh.key, digest(fresh.runId, 1, 'J7.c', randomUUID())), { pinned: false, reason: 'already_pinned' });
      // The caller's digest only confirms the registered pin.
      for (const malformed of ['', 'not-a-digest', 'A'.repeat(64)]) assert.deepEqual(recover(f, malformed), { status: 'HOLD_IDENTITY_UNPINNED' });
      for (const other of [digest(fresh.runId, 1, 'J7.c', randomUUID()), digest(fresh.runId, 1, 'J7.b', f.uid),
        digest(fresh.runId, 2, 'J7.c', f.uid)]) assert.deepEqual(recover(f, other), { status: 'HOLD_IDENTITY_MISMATCH' });
      assert.deepEqual(recover(f, f.pin, 'no-such-target'), { status: 'HOLD_UNKNOWN_TARGET' });
      // A pin registered for another account cannot reach this one, even when the caller presents that pin.
      const elsewhere = target(); const e = account(elsewhere); e.lease = randomUUID();
      assert.equal(last(acquireSql(e.uid, e.lease)), 'acq=true');
      const wrongPin = digest(elsewhere.runId, 1, 'J7.c', randomUUID());
      register(elsewhere.key, wrongPin);
      assert.deepEqual(recover(e, wrongPin), { status: 'HOLD_IDENTITY_MISMATCH' });
      assert.equal(state(e.uid).users, 1);
      // A target whose selector names no account: this account's id pinned under another run finds nothing.
      const other = target();
      register(other.key, digest(other.runId, 1, 'J7.c', f.uid));
      assert.deepEqual(recover(f, digest(other.runId, 1, 'J7.c', f.uid), other.key), { status: 'NOTHING_FOUND', found: 0 });
      assert.equal(stamped(other.key), false, 'NOTHING_FOUND is never a receipt');
      assert.deepEqual(state(f.uid), { ...STUCK, claims: 0 }, 'nothing changed');
      // Two accounts under one target's selector: ambiguous, nothing changes.
      const a = stuck();
      account(a.tg);
      assert.deepEqual(recover(a), { status: 'HOLD_AMBIGUOUS', found: 2 });
      assert.deepEqual(state(a.uid), STUCK);
      // Already gone: the account was removed some other way; NOTHING_FOUND, never cleared.
      const gone = target(); const g = account(gone);
      register(gone.key, g.pin);
      sql(`DELETE FROM auth.users WHERE id='${g.uid}'`);
      assert.deepEqual(recover(g), { status: 'NOTHING_FOUND', found: 0 });
      assert.equal(stamped(gone.key), false);
      assert.deepEqual(read(gone.key), { status: 'NOT_RECOVERED', target: gone.key, pinned: true });
    });

    await t.test('pin step (#2225 follow-up): the collector pins an unpinned target, then recovers; a refused pin recovers nothing', async () => {
      // The real collector over real SQL: one service-role call per database function, Auth read from auth.users.
      const calls = [];
      const rpc = async (name, args) => {
        calls.push(name);
        const values = Object.values(args).map(v => `'${v}'`).join(',');
        return JSON.parse(last(`${as(randomUUID(), 'service_role')} SELECT public.${name}(${values});`));
      };
      const getUserById = async id => ({ status: sql(`SELECT count(*) FROM auth.users WHERE id='${id}'`) === '0' ? 'not_found' : 'found' });
      const collect = (a, pin = a.pin) => collectRunOwnedStartRecovery({ target: { key: a.tg.key, runId: a.tg.runId, attempt: 1, leg: 'J7.c' },
        pin, rpc, getUserById });
      // Unpinned J7.c shape: read (unpinned) -> register (confirmed) -> recover -> account read -> Auth not found -> CLEARED.
      const u = stuck(target(), { pinned: false });
      assert.deepEqual(read(u.tg.key), { status: 'NOT_RECOVERED', target: u.tg.key, pinned: false });
      const cleared = await collect(u);
      assert.equal(cleared.cleared, true, JSON.stringify(cleared));
      assert.deepEqual(calls, ['read_run_owned_start_recovery_v1', 'register_run_owned_start_recovery_pin_v1',
        'recover_run_owned_interrupted_start_v1', 'read_run_owned_start_recovery_account_v1']);
      assert.deepEqual(state(u.uid), GONE);
      assert.equal(JSON.stringify(cleared).includes(u.pin) || JSON.stringify(cleared).includes(u.uid), false);
      // Another digest already pinned on the target: the register refuses, the recovery is never called, nothing changes.
      calls.length = 0;
      const p = stuck(target(), { pinned: false });
      assert.deepEqual(register(p.tg.key, digest(p.tg.runId, 1, 'J7.c', randomUUID())), { pinned: true, repeated: false });
      const before = state(p.uid);
      assert.deepEqual(await collect(p), { cleared: false, reason: 'pin-unconfirmed' });
      assert.deepEqual(calls, ['read_run_owned_start_recovery_v1', 'register_run_owned_start_recovery_pin_v1']);
      assert.deepEqual(state(p.uid), before, 'a refused pin changed nothing');
      assert.equal(stamped(p.tg.key), false);
    });

    await t.test('shape: a take, a second obligation, owned feedback, a feedback fence, a foreign or unbound claim change nothing', () => {
      const take = stuck();
      assert.match(last(createSql(take.uid, take.lease)), /^take=[0-9a-f-]{36}$/);
      const before = state(take.uid);
      assert.equal(recover(take).status, 'HOLD_SHAPE');
      assert.deepEqual(state(take.uid), before); assert.equal(stamped(take.tg.key), false);

      const second = stuck();
      sql(`INSERT INTO public.account_save_obligations(user_id,lease_id) VALUES('${second.uid}','${randomUUID()}')`);
      assert.deepEqual(recover(second), { status: 'HOLD_SHAPE', reason: 'obligations', count: 2 });

      const owner = stuck();
      sql(`INSERT INTO public.user_issue_reports(user_id,title,description,page_url) VALUES('${owner.uid}','t','d','/session')`);
      assert.deepEqual(recover(owner), { status: 'HOLD_SHAPE', reason: 'feedback_owned' });
      assert.equal(state(owner.uid).users, 1);

      const fenced = stuck();
      sql(`${as(fenced.uid, 'service_role')} SELECT public.open_rwt_feedback_fence_v1('${fenced.uid}','${JSON.stringify(fenced.tg.binding)}'::jsonb,'AHT-07',1);`);
      assert.deepEqual(recover(fenced), { status: 'HOLD_SHAPE', reason: 'feedback_fence' });
      assert.equal(state(fenced.uid).users, 1);

      const foreign = stuck(target(), { claim: false });
      sql(`INSERT INTO public.account_save_journal_cleanup_claims(user_id,run_binding,token_sha256,email_sha256)
        VALUES('${foreign.uid}','${JSON.stringify({ ...foreign.tg.binding, runId: '1' })}'::jsonb,sha256('x'::bytea),sha256('y'::bytea))`);
      assert.deepEqual(recover(foreign), { status: 'HOLD_SHAPE', reason: 'foreign_journal_claim' });
      const unbound = stuck(target(), { claim: false });
      sql(`INSERT INTO public.account_save_journal_cleanup_claims(user_id,run_binding,token_sha256,email_sha256)
        VALUES('${unbound.uid}',NULL,sha256('x'::bytea),sha256('y'::bytea))`);
      assert.deepEqual(recover(unbound), { status: 'HOLD_SHAPE', reason: 'foreign_journal_claim' });

      // Exact ownership, as the journal claimant enforces it: containment is not enough on either side.
      const extraClaim = stuck(target(), { claim: false });
      sql(claimSql(extraClaim, { ...extraClaim.tg.binding }));
      sql(`UPDATE public.account_save_journal_cleanup_claims SET run_binding = run_binding || '{"extra":"x"}'::jsonb
        WHERE user_id = '${extraClaim.uid}'`);
      assert.deepEqual(recover(extraClaim), { status: 'HOLD_SHAPE', reason: 'foreign_journal_claim' });
      assert.equal(state(extraClaim.uid).users, 1); assert.equal(stamped(extraClaim.tg.key), false);
      for (const [name, owned] of [
        ['a second (canary) marker', { meta: { canary_run: { role: 'canary', runId: '1' } } }],
        ['an extra binding field', { binding: undefined }],
        ['a changed binding field', { binding: undefined, changed: true }],
      ]) {
        const tg = target();
        const binding = name === 'an extra binding field' ? { ...tg.binding, extra: 'x' }
          : owned.changed ? { ...tg.binding, runAttempt: '2' } : tg.binding;
        const odd = stuck(tg, { claim: false, binding, meta: owned.meta ?? {} });
        const before = state(odd.uid);
        assert.deepEqual(recover(odd), { status: 'HOLD_SHAPE', reason: 'binding_not_exact' }, name);
        assert.deepEqual(state(odd.uid), before, name); assert.equal(stamped(tg.key), false, name);
      }

      // No claim at all is the plain stuck shape: it recovers.
      const plain = stuck(target(), { claim: false });
      assert.equal(recover(plain).status, 'CLEARED');
      assert.deepEqual(state(plain.uid), GONE);
    });

    await t.test('service_role only: authenticated (the owner) and anon are refused', () => {
      const a = stuck();
      for (const role of ['authenticated', 'anon']) {
        const p = attempt(`${as(a.uid, role)} SELECT public.register_run_owned_start_recovery_pin_v1('${a.tg.key}','${a.pin}');`);
        assert.equal(p.ok, false); assert.match(p.err, /permission denied/);
        const r = attempt(`${as(a.uid, role)} SELECT public.recover_run_owned_interrupted_start_v1('${a.tg.key}','${a.pin}');`);
        assert.equal(r.ok, false); assert.match(r.err, /permission denied/);
        const s = attempt(`${as(a.uid, role)} SELECT public.read_run_owned_start_recovery_v1('${a.tg.key}');`);
        assert.equal(s.ok, false); assert.match(s.err, /permission denied/);
      }
      assert.deepEqual(state(a.uid), STUCK);
    });

    const writers = {
      'new Start (fresh lease id)': a => acquireSql(a.uid, randomUUID()),
      'delayed save under the admitted lease': a => createSql(a.uid, a.lease),
      'feedback-fence open': a => `${as(a.uid, 'service_role')} SELECT public.open_rwt_feedback_fence_v1('${a.uid}','${JSON.stringify(a.tg.binding)}'::jsonb,'AHT-07',1);`,
      'journal re-claim': a => claimSql(a),
    };

    await t.test('recovery first: every writer waits, then finds no account; nothing is left (no marker relied on)', async () => {
      for (const [name, write] of Object.entries(writers)) {
        const a = stuck(); const tag = a.uid.slice(0, 8);
        const rec = client(`r_${tag}`, `BEGIN; ${recoverSql(a.tg.key, a.pin)}`);
        // Idle in transaction is observed in the server before psql's output reaches this process; wait for both.
        await waitFor(() => idle(`r_${tag}`) && /"status"/.test(rec.stdout));
        assert.match(rec.stdout, /"CLEARED"/, name);
        const w = client(`w_${tag}`, write(a)); w.child.stdin.end();
        await waitFor(() => blocked(`w_${tag}`, `r_${tag}`), 10_000, `${name} did not wait for the recovery`);
        rec.child.stdin.end('COMMIT;\n');
        const [rr, wr] = await within(Promise.all([rec.done, w.done]), 30_000, `${name}: race did not finish`);
        assert.equal(rr.code, 0, rr.stderr);
        assert.doesNotMatch(rr.stderr + wr.stderr, /deadlock/i, name);
        // The writer either errors or reports it could not proceed; it never writes a row for the identity.
        assert.ok(wr.code !== 0 || /acq=false|take=none/.test(wr.stdout), `${name} succeeded after the recovery: ${wr.stdout}`);
        assert.deepEqual(state(a.uid), GONE, `${name} left a row for the removed account`);
        assert.equal(sql(`SELECT count(*) FROM public.account_save_obligations WHERE lease_id='${a.lease}'`), '0', name);
        assert.equal(read(a.tg.key).status, 'CLEARED');
      }
    });

    await t.test('writer first: the recovery waits for it; its committed result decides (HOLD or CLEARED)', async () => {
      const expect = { 'new Start (fresh lease id)': null, 'delayed save under the admitted lease': 'HOLD_SHAPE',
        'feedback-fence open': 'HOLD_SHAPE', 'journal re-claim': 'CLEARED' };
      for (const [name, write] of Object.entries(writers)) {
        const a = stuck(); const tag = a.uid.slice(0, 8);
        const w = client(`w_${tag}`, `BEGIN; ${write(a)}`);
        await waitFor(() => idle(`w_${tag}`) || w.child.exitCode !== null);
        const rec = client(`r_${tag}`, recoverSql(a.tg.key, a.pin)); rec.child.stdin.end();
        const waited = await (async () => { try { await waitFor(() => blocked(`r_${tag}`, `w_${tag}`), 3_000); return true; } catch { return false; } })();
        w.child.stdin.end('COMMIT;\n');
        const [wr, rr] = await within(Promise.all([w.done, rec.done]), 30_000, `${name}: race did not finish`);
        assert.equal(rr.code, 0, rr.stderr);
        assert.doesNotMatch(rr.stderr + wr.stderr, /deadlock/i, name);
        const status = JSON.parse(rr.stdout.trim().split('\n').at(-1)).status;
        const s = state(a.uid);
        if (expect[name]) {
          assert.ok(waited, `${name}: the recovery did not wait for the in-flight writer`);
          assert.equal(status, expect[name], name);
        } else {
          // A fresh-lease acquire is refused by the held lease (it changes nothing), so the recovery proceeds either way.
          assert.equal(status, 'CLEARED', `${name}: ${wr.stdout}`);
        }
        if (status === 'CLEARED') assert.deepEqual(s, GONE, name); else assert.equal(s.users, 1, name);
      }
    });

    // #2225 (PO 12-16; Sam's finish line): the complete J7.c recovery on the REAL pinned target. Runner A commits the
    // database recovery and is SIGKILLed before any state write. Fresh dispatch B, holding only the key and the pin, reads
    // the committed receipt (never re-runs it), proves Auth not-found, and writes BOTH Dec 16 state records in one
    // compare-and-swap commit; the unchanged nightly gate admits. Dispatch C after B's write makes zero writes and keeps
    // B's provenance. Last on purpose: it consumes the seeded target that the postflight requires unused.
    await t.test('complete J7.c recovery: killed runner, fresh dispatch writes both state records, the unchanged gate admits', async () => {
      const tg = { key: J7C_KEY, runId: '49809044924', leg: 'J7.c', binding: J7C_BINDING };
      const a = stuck(tg);
      const psqlEnv = { ...env, RECOVERY_PSQL: bin.psql, RECOVERY_PSQL_ARGS: JSON.stringify(args) };
      const crash = join(root, 'crash-after-commit-real.mjs');
      writeFileSync(crash, `import { execFileSync } from 'node:child_process';
        execFileSync(process.env.RECOVERY_PSQL, [...JSON.parse(process.env.RECOVERY_PSQL_ARGS), '-c',
          "SET ROLE service_role; SELECT public.recover_run_owned_interrupted_start_v1('" + process.env.KEY + "','" + process.env.PIN + "')"],
          { stdio: 'ignore' });
        setInterval(() => {}, 60_000);`);
      const first = spawn(process.execPath, [crash], { env: { ...psqlEnv, KEY: tg.key, PIN: a.pin }, stdio: ['ignore', 'pipe', 'pipe'] });
      const firstGone = new Promise(ok => first.on('close', (code, signal) => ok(signal)));
      await waitFor(() => stamped(tg.key), 20_000, 'runner A never committed the recovery');
      first.kill('SIGKILL');
      assert.equal(await within(firstGone, 10_000, 'runner A did not die'), 'SIGKILL');
      assert.deepEqual(state(a.uid), GONE);

      // The state ref as runner A left it: the Dec 16 claim only (that night died before its cleanup writer).
      const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-16T03:00:00Z', runId: '49809044924', attempt: 1,
        sourceSha: '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0', servedSha: '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0',
        policyDigest: 'd'.repeat(64) };
      const store = gitStore({ 'occurrence/2026-12-16-run-49809044924.json': `${JSON.stringify(claim)}\n` });
      const gate = () => priorCleanupAdmission({ baselineDate: '2026-12-16', files: store.files() });
      assert.deepEqual(gate(), { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-16-run-49809044924' });

      // A fresh process per dispatch: the adapter with only the key and the pin, and the real Auth-shaped answer for the id.
      const fresh = join(root, 'fresh-dispatch.mjs');
      writeFileSync(fresh, `import { execFileSync } from 'node:child_process';
        import { authLookupStatus, collectRunOwnedStartRecovery } from ${JSON.stringify(resolve('scripts/lib/runOwnedStartRecoveryReport.mjs'))};
        const psql = text => execFileSync(process.env.RECOVERY_PSQL, [...JSON.parse(process.env.RECOVERY_PSQL_ARGS), '-c', text],
          { encoding: 'utf8' }).trim().split('\\n').at(-1);
        const calls = [];
        const rpc = async (name, a) => {
          calls.push(name);
          const list = Object.values(a).map(v => "'" + v + "'").join(',');
          return JSON.parse(psql('SET ROLE service_role; SELECT public.' + name + '(' + list + ')'));
        };
        // SIMULATED Auth: this proves PostgreSQL + process restart only. The answer is GoTrue's documented shape (404
        // user_not_found / the user), mapped by the real authLookupStatus; the real Auth client path is proven separately.
        const getUserById = async id => authLookupStatus(psql("SELECT count(*) FROM auth.users WHERE id = '" + id + "'") === '0'
          ? { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } }
          : { data: { user: { id } }, error: null }, id);
        const result = await collectRunOwnedStartRecovery({ target: JSON.parse(process.env.TARGET), pin: process.env.PIN, rpc, getUserById });
        process.stdout.write(JSON.stringify({ result, calls }));`);
      const dispatchReport = () => JSON.parse(execFileSync(process.execPath, [fresh], { encoding: 'utf8', timeout: 30_000,
        env: { ...psqlEnv, TARGET: JSON.stringify({ key: tg.key, runId: tg.runId, attempt: 1, leg: 'J7.c' }), PIN: a.pin } }));
      const recordFor = (report, runId) => buildRecoveryRecord({ claim, report, recovery: { runId, attempt: 1, sha: 'c'.repeat(40) } });

      const b = dispatchReport();
      assert.deepEqual(b.calls, ['read_run_owned_start_recovery_v1', 'read_run_owned_start_recovery_account_v1'], 'B only read');
      assert.equal(b.result.cleared, true, JSON.stringify(b.result));
      const written = await convergeRecoveryState({ claim, record: recordFor(b.result.report, '49950000002'), api: store.api });
      assert.equal(written.written, true);
      assert.deepEqual(written.paths, ['cleanup/2026-12-16-run-49809044924.json', 'recovery/2026-12-16-run-49809044924/J7.c.json']);
      assert.deepEqual(gate(), { admitted: true, checked: 1 });

      // Dispatch C (B died after its state write, before reporting): reads only, writes nothing, keeps B's provenance.
      const writes = store.writes(), kept = store.text('recovery/2026-12-16-run-49809044924/J7.c.json');
      const c = dispatchReport();
      assert.deepEqual(c.calls, ['read_run_owned_start_recovery_v1', 'read_run_owned_start_recovery_account_v1'], 'C only read');
      const again = await convergeRecoveryState({ claim, record: recordFor(c.result.report, '49950000003'), api: store.api });
      assert.equal(again.written, 'existing');
      assert.equal(store.writes(), writes, 'zero new state writes');
      assert.equal(store.text('recovery/2026-12-16-run-49809044924/J7.c.json'), kept);
      assert.equal(JSON.parse(kept).recovery.runId, '49950000002');
      assert.deepEqual(gate(), { admitted: true, checked: 1 });

      // Negative: if Auth still reports the account, no dispatch clears and nothing is written.
      sql(`INSERT INTO auth.users(id,email) VALUES('${a.uid}','${a.email}')`);
      assert.deepEqual(dispatchReport().result, { cleared: false, reason: 'account-still-present' });
      sql(`DELETE FROM auth.users WHERE id='${a.uid}'`);
    });
  } finally {
    for (const c of clients) if (c.child.exitCode === null) c.child.kill('SIGKILL');
    if (started) {
      try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8', stdio: 'ignore' }); } catch { /* stopped */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
