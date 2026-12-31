// Native, owned disposable PostgreSQL. No hosted database, provider or model calls.
// #1900: the issue's native two-session control, on the actual product migration chain (the same BOOTSTRAP and migrations the
// PGlite chain suites replay): "persistence starts before the trial expires, then waits on a required row lock. Once it acquires
// the lock after expiry, it must refuse, with zero coaching rows written." The persisting transaction begins with the trial live
// (so now() is before expiry for the whole transaction), blocks on the profile row another session holds, and only acquires it
// after the expiry instant has passed on the wall clock.
// Control: the holder lets go before expiry and the same persist stores the coaching.
// Mutant (same cluster, last): the access helper evaluated at transaction start (now()) instead of clock_timestamp(); the same
// race then stores the coaching, so the refusal above depends on the wall-clock rule the issue names.
// J1.e save race (same cluster): a take admitted in trial is saved after expiry by two concurrent requests, both held on the
// take's lease row until they are released together. Exactly one session is stored: a double save from the take's own browser
// leaves one row, and so does a save from the account's other browser, which one-instance enforcement ON refuses outright.
// The daily coaching charge (same cluster, Dec 31): asked twice at once for one operation it spends one unit; a second ask survives the
// first one's rollback; and a charge that waited while its operation was settled spends nothing.
// Every race above runs with one-instance enforcement (20261203180000, #2055) OFF, then again ON. Each account's take is
// written from its admitted browser (its auth session and app instance, as the release client does).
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
const CANDIDATE = `${DIR}/20261205030000_take_crosses_trial_expiry_1900.sql`;
const HELPER = 'public._ss_product_access_at_clock_1900(uuid)';
const CONTRACT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const MODEL = JSON.parse(readFileSync('backend/supabase/functions/get-ai-suggestions/contract.json', 'utf8')).model;
const PAYLOAD = '{"version":"gemini_coaching_v1","what_worked":"Synthetic control","what_to_try_next":"Synthetic next step"}';
const NEXT_ACTION = JSON.stringify({ reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
  value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1' });
// Each race ends within its own limit, so a stray lock fails it promptly instead of hanging the job.
const RACE = { timeout: 60_000 };
// Supabase's auth.sessions and the JWT session claim, which the one-instance functions read (only 20261203180000 reads
// auth.jwt(); the bootstrap's stub returns no claims, so without this no instance could ever be admitted under ON).
const SIGN_IN = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;

test('#1900: coaching persistence that waits on the profile lock across the trial expiry instant is refused', async t => {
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
  const migrations = readdirSync(DIR).filter(isProductReplayMigration).sort();
  assert.ok(migrations.includes(CANDIDATE.split('/').at(-1)), 'the candidate migration is part of the replayed chain');
  assert.equal(readFileSync(CANDIDATE, 'utf8').split('trial_expires_at > clock_timestamp()').length, 2,
    'the reviewed migration compares the trial window with the wall clock exactly once, in the access helper');

  const root = mkdtempSync(join(tmpdir(), 'j1e-1900-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'j1e_fixture_admin', PGDATABASE: 'postgres' };
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => execFileSync(bin.psql, [...args, '-c', text],
    { env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
  // One-instance state for the current mode, and the browser each account's take is written from.
  let enforced = false;
  const browsers = new Map();
  // A user call carries its token's session claim and its page's app-instance header; a service-role call neither.
  const as = (uid, role = 'authenticated', browser = browsers.get(uid)) => {
    const b = role === 'authenticated' ? browser : undefined;
    return `SELECT set_config('request.jwt.claim.sub','${uid}',false), set_config('request.jwt.claim.role','${role}',false),
      set_config('request.jwt.claim.session_id','${b?.session ?? ''}',false),
      set_config('request.headers','${JSON.stringify(b ? { 'x-speaksharp-app-instance': b.instance } : {})}',false); SET ROLE ${role};`;
  };
  /** A sign-in from a new browser: its auth session, then its page opens its app instance (OFF answers NULL, never a grant). */
  function signIn(uid) {
    const browser = { session: randomUUID(), instance: randomUUID() };
    sql(`INSERT INTO auth.sessions(id,user_id) VALUES('${browser.session}','${uid}')`);
    const opened = sql(`${as(uid, 'authenticated', browser)}
      SELECT coalesce(public.open_app_instance('${browser.instance}'::uuid)::text,'null');`).split('\n').at(-1);
    return { browser, opened };
  }

  /** A trial account that saved a take and was admitted to coach it, all while the trial is live (as the Edge does). */
  function admitted() {
    const uid = randomUUID(), lease = randomUUID(), operation = randomUUID();
    sql(`INSERT INTO auth.users(id,email) VALUES('${uid}','coach-1900-${uid}@example.test')`);
    const { browser, opened } = signIn(uid);
    assert.equal(opened, enforced ? 'true' : 'null', "the take's browser opened its app instance");
    browsers.set(uid, browser);
    const session = sql(`${as(uid)}
      SELECT public.set_practice_privacy_choices_v1(true,true,NULL);
      SELECT public.acquire_recording_lease('${lease}'::uuid,'coach-1900',false);
      CREATE TEMP TABLE made AS SELECT (public.create_session_and_update_usage(
        '${JSON.stringify({ title: 'synthetic coaching take', duration: 0, total_words: 0, lease_id: lease })}'::jsonb,'private')
        ->'new_session'->>'id')::uuid AS id;
      SELECT public.complete_session_v2(p_session_id => (SELECT id FROM made), p_status => 'completed', p_final_duration => 42,
        p_next_action => '${NEXT_ACTION}'::jsonb, p_total_words => 120, p_clarity_score => 80, p_wpm => 130,
        p_filler_counts => '{}'::jsonb, p_final_transcript => 'synthetic coaching words')->>'success';
      SELECT public.release_recording_lease('${lease}');
      SELECT public.consume_ai_suggestion_quota(3);
      SELECT id FROM made;`).split('\n').at(-1);
    assert.match(session, /^[0-9a-f-]{36}$/, 'the admitted take was saved');
    assert.equal(sql(`${as(uid, 'service_role')} SELECT public.begin_account_coaching_v1('${uid}','${session}','${operation}')->>'admitted'`)
      .split('\n').at(-1), 'true');
    return { uid, session, operation };
  }
  const persistSql = a => `SELECT public.persist_account_coaching_with_consent_v1('${a.operation}',true,'${a.session}','${a.uid}',
    '${PAYLOAD}'::jsonb,'google_gemini','${MODEL}','user_utc_day',CURRENT_DATE,3,1,1) IS NOT NULL AS persisted;`;
  const stored = a => ({
    coaching: Number(sql(`SELECT count(*) FROM public.sessions WHERE id='${a.session}' AND ai_suggestions IS NOT NULL`)),
    phase: sql(`SELECT phase FROM public.account_coaching_operations WHERE operation_id='${a.operation}'`),
  });
  const expired = a => sql(`SELECT clock_timestamp() > trial_expires_at FROM public.user_profiles WHERE id='${a.uid}'`) === 't';

  /**
   * One holder takes the profile row; the persister begins with the trial live, records that, then waits on that row.
   * With `releaseAfterExpiry`, the holder lets go only once the wall clock is past trial_expires_at.
   */
  async function race(a, releaseAfterExpiry, seconds) {
    sql(`UPDATE public.user_profiles SET trial_expires_at = clock_timestamp() + interval '${seconds} seconds' WHERE id='${a.uid}'`);
    const tag = a.operation.slice(0, 8);
    const holder = client(`hold_${tag}`, `BEGIN; SELECT 1 FROM public.user_profiles WHERE id='${a.uid}' FOR UPDATE;`);
    await waitFor(() => idle(`hold_${tag}`));
    const persister = client(`persist_${tag}`, `BEGIN;
      SELECT 'started_in_trial=' || (trial_expires_at > now() AND trial_expires_at > clock_timestamp())::text
        FROM public.user_profiles WHERE id='${a.uid}';
      SET LOCAL ROLE service_role;
      ${persistSql(a)}
      COMMIT;`);
    persister.child.stdin.end();
    await waitFor(() => blocked(`persist_${tag}`, `hold_${tag}`));
    if (releaseAfterExpiry) {
      await waitFor(() => expired(a), (seconds + 10) * 1000, 'the trial never expired on the database clock');
      // Still waiting on the lock once the instant has passed: the persist has not run yet.
      assert.equal(blocked(`persist_${tag}`, `hold_${tag}`), true, 'the persister is still waiting after expiry');
    } else {
      assert.equal(expired(a), false, 'the control releases the lock before expiry');
    }
    holder.child.stdin.end('COMMIT;\n');
    const [h, p] = await within(Promise.all([holder.done, persister.done]), RACE.timeout - 5000, 'the native race did not finish');
    assert.equal(h.code, 0, h.stderr);
    assert.match(p.stdout, /started_in_trial=true/, 'the persisting transaction began while the trial was live');
    assert.doesNotMatch(h.stderr + p.stderr, /deadlock/i);
    return p;
  }

  const waiting = name => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND wait_event_type='Lock')`) === 't';
  /**
   * J1.e save race. A trial account acquires its take's lease in trial; the trial then ends. A holder takes the lease row, two
   * saves of that take (the first from the take's browser, the second from `second`'s browser) start and both wait on locks,
   * then the holder lets go. Returns both outcomes and the account's stored sessions.
   */
  async function saveRace(second) {
    const uid = randomUUID(), lease = randomUUID(), tag = lease.slice(0, 8);
    sql(`INSERT INTO auth.users(id,email) VALUES('${uid}','j1e-race-${uid}@example.test')`);
    const take = signIn(uid);
    assert.equal(take.opened, enforced ? 'true' : 'null', "the take's browser opened its app instance");
    browsers.set(uid, take.browser);
    const other = second === 'other browser' ? signIn(uid) : take;
    if (second === 'other browser') assert.equal(other.opened, enforced ? 'false' : 'null', 'the other browser asked to open while the take holds');
    assert.equal(sql(`${as(uid)} SELECT public.set_practice_privacy_choices_v1(true,false,NULL) IS NOT NULL;
      SELECT public.acquire_recording_lease('${lease}'::uuid,'j1e-race',false)->>'acquired';`).split('\n').at(-1), 'true');
    await delay(25);
    sql(`UPDATE public.user_profiles SET trial_expires_at = clock_timestamp() - interval '1 millisecond' WHERE id='${uid}'`);
    const holder = client(`leasehold_${tag}`, `BEGIN; SELECT 1 FROM public.active_recording_lease WHERE user_id='${uid}' FOR UPDATE;`);
    await waitFor(() => idle(`leasehold_${tag}`));
    const body = JSON.stringify({ title: 'synthetic J1.e race', duration: 42, total_words: 0, lease_id: lease });
    const save = (name, browser) => {
      const c = client(name, `${as(uid, 'authenticated', browser)}
        SELECT 'saved=' || coalesce(public.create_session_and_update_usage('${body}'::jsonb,'private')->'new_session'->>'id', 'none');`);
      c.child.stdin.end(); return c;
    };
    const a = save(`savetake_${tag}`, take.browser), b = save(`savesecond_${tag}`, other.browser);
    // Neither save can finish before the other has started: both wait on a lock until the holder lets go.
    await waitFor(() => waiting(`savetake_${tag}`) && waiting(`savesecond_${tag}`));
    assert.equal(sql(`SELECT clock_timestamp() > trial_expires_at FROM public.user_profiles WHERE id='${uid}'`), 't', 'both saves run after expiry');
    holder.child.stdin.end('COMMIT;\n');
    const [h, first, then] = await within(Promise.all([holder.done, a.done, b.done]), RACE.timeout - 5000, 'the native save race did not finish');
    assert.equal(h.code, 0, h.stderr);
    assert.doesNotMatch(first.stderr + then.stderr, /deadlock/i);
    const rows = sql(`SELECT id || ':' || lease_id FROM public.sessions WHERE user_id='${uid}'`).split('\n').filter(Boolean);
    // The take's lease releases from its own browser, so the next mode's switch sees no live recording.
    assert.equal(sql(`${as(uid)} SELECT public.release_recording_lease('${lease}') IS NOT NULL;`).split('\n').at(-1), 't');
    const outcome = r => (r.stdout.match(/saved=([0-9a-f-]{36}|none)/) ?? [])[1] ?? `error: ${r.stderr.trim().split('\n')[0]}`;
    return { take: outcome(first), second: outcome(then), rows, lease };
  }

  const ONCE = 'public.consume_ai_suggestion_quota_once_v1(uuid,uuid,integer)';
  const units = a => Number(sql(`SELECT coalesce(sum(request_count),0) FROM public.ai_suggestion_usage_daily WHERE user_id='${a.uid}'`));
  const charge = (name, a) => {
    const c = client(name, `${as(a.uid)}
      SELECT 'receipt=' || public.consume_ai_suggestion_quota_once_v1('${a.operation}','${a.session}',9)::text;`);
    c.child.stdin.end(); return c;
  };
  const receipt = c => (c.stdout.match(/receipt=(.*)/) ?? [])[1];
  /** One session holds the operation with `held`; the callers all wait behind it, then it ends with `ending`. */
  async function chargeRace(a, held, ending, callers) {
    const tag = a.operation.slice(0, 8);
    const holder = client(`chargehold_${tag}`, `BEGIN; ${held}`);
    await waitFor(() => idle(`chargehold_${tag}`));
    const names = Array.from({ length: callers }, (_, i) => `charge${i}_${tag}`);
    const asked = names.map(name => charge(name, a));
    await waitFor(() => names.every(waiting));
    holder.child.stdin.end(`${ending};\n`);
    const [h, ...answers] = await within(Promise.all([holder.done, ...asked.map(c => c.done)]), RACE.timeout - 5000, 'the native charge race did not finish');
    assert.equal(h.code, 0, h.stderr);
    assert.doesNotMatch(h.stderr + answers.map(r => r.stderr).join(''), /deadlock/i);
    return { h, answers };
  }
  const lockOperation = a => `SELECT 1 FROM public.account_coaching_operations WHERE operation_id='${a.operation}' FOR UPDATE;`;

  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB -c deadlock_timeout=100ms`], { encoding: 'utf8' });
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    writeFileSync(join(root, 'bootstrap.sql'), BOOTSTRAP);
    file(join(root, 'bootstrap.sql'));
    writeFileSync(join(root, 'sign-in.sql'), SIGN_IN);
    file(join(root, 'sign-in.sql'));
    for (const migration of migrations) file(resolve(DIR, migration));
    // The PGlite chain suites' two fixture grants (the chain assumes Supabase's own auth schema and API grants).
    sql('GRANT SELECT ON public.user_profiles TO authenticated');
    sql('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');

    for (const mode of [false, true]) {
      // The operator switch, as production sets it; read back so a silent no-op cannot pass as ON.
      sql(`SELECT public.set_app_instance_enforcement(${mode})`);
      assert.equal(sql('SELECT enforced FROM public.app_instance_rollout WHERE singleton'), mode ? 't' : 'f');
      enforced = mode;
      const label = `[one-instance enforcement ${mode ? 'ON' : 'OFF'}]`;

      await t.test(`${label} CONTROL: the holder lets go before expiry, the waiting persist acquires the lock in trial and stores the coaching`, RACE, async () => {
        const a = admitted();
        const p = await race(a, false, 30);
        assert.equal(p.code, 0, p.stderr);
        assert.match(p.stdout, /\nt\s*$/);
        assert.deepEqual(stored(a), { coaching: 1, phase: 'completed' });
      });

      await t.test(`${label} persist begins in trial, waits on the profile lock, acquires it after expiry: refused, zero coaching rows`, RACE, async () => {
        const a = admitted();
        const p = await race(a, true, 2);
        assert.notEqual(p.code, 0, 'the persist must fail');
        assert.match(p.stderr, /payment_required/);
        assert.deepEqual(stored(a), { coaching: 0, phase: 'admitted' });
      });

      await t.test(`${label} MUTANT: the same check at transaction start (now()) misses the expiry and stores the coaching`, RACE, async () => {
        const def = sql(`SELECT pg_get_functiondef('${HELPER}'::regprocedure)`);
        assert.equal(def.split('clock_timestamp()').length, 2);
        sql(def.replace('clock_timestamp()', 'now()'));
        try {
          const a = admitted();
          const p = await race(a, true, 2);
          assert.equal(p.code, 0, p.stderr);
          assert.deepEqual(stored(a), { coaching: 1, phase: 'completed' });
        } finally {
          sql(def);
        }
      });

      await t.test(`${label} the coaching charge asked twice at once for one operation: one unit, the same receipt`, RACE, async () => {
        const a = admitted(), before = units(a);
        const { answers } = await chargeRace(a, lockOperation(a), 'COMMIT', 2);
        assert.deepEqual(answers.map(r => r.code), [0, 0], answers.map(r => r.stderr).join(''));
        assert.equal(receipt(answers[0]), receipt(answers[1]));
        assert.equal(JSON.parse(receipt(answers[0])).allowed, true);
        assert.equal(units(a), before + 1);
      });

      await t.test(`${label} MUTANT: without the operation lock, two asks at once spend two units`, RACE, async () => {
        const def = sql(`SELECT pg_get_functiondef('${ONCE}'::regprocedure)`);
        assert.equal(def.split(' FOR UPDATE').length, 2);
        sql(def.replace(' FOR UPDATE', ''));
        try {
          const a = admitted(), before = units(a);
          await chargeRace(a, lockOperation(a), 'COMMIT', 2);
          assert.equal(units(a), before + 2);
        } finally {
          sql(def);
        }
      });

      await t.test(`${label} the first charge is rolled back while the second waits: the second spends the one unit`, RACE, async () => {
        const a = admitted(), before = units(a);
        const { h, answers: [second] } = await chargeRace(a, `${as(a.uid)}
          SELECT 'receipt=' || public.consume_ai_suggestion_quota_once_v1('${a.operation}','${a.session}',9)::text;`, 'ROLLBACK', 1);
        assert.equal(JSON.parse(receipt(h)).allowed, true, 'the first charge had been made before it was rolled back');
        assert.equal(second.code, 0, second.stderr);
        assert.equal(JSON.parse(receipt(second)).allowed, true);
        assert.equal(units(a), before + 1);
      });

      await t.test(`${label} the operation is settled while its charge waits: the charge is refused and spends nothing`, RACE, async () => {
        const a = admitted(), before = units(a);
        const { answers: [late] } = await chargeRace(a, `${as(a.uid, 'service_role')}
          SELECT public.finish_account_coaching_failure_v1('${a.uid}','${a.session}','${a.operation}','refused');`, 'COMMIT', 1);
        assert.notEqual(late.code, 0, 'the late charge must fail');
        assert.match(late.stderr, /coaching operation not admitted/);
        assert.equal(stored(a).phase, 'refused');
        assert.equal(units(a), before);
      });

      await t.test(`${label} J1.e race: two saves of the take at once after expiry, from its own browser: exactly one session`, RACE, async () => {
        const r = await saveRace('same browser');
        assert.equal(r.rows.length, 1, `exactly one session stored: ${JSON.stringify(r)}`);
        const id = r.rows[0].split(':')[0];
        assert.equal(r.rows[0], `${id}:${r.lease}`);
        // One request stored it; the other, released after it, found the take's save identity already bound.
        const outcomes = [r.take, r.second].sort();
        assert.deepEqual(outcomes.map(o => (o === id ? 'saved' : o.match(/recording save identity already bound/) ? 'bound' : o)).sort(),
          ['bound', 'saved'], JSON.stringify(r));
      });

      await t.test(`${label} J1.e race: the take's browser and the account's other browser save at once after expiry: exactly one session${mode ? ', the other browser refused' : ''}`, RACE, async () => {
        const r = await saveRace('other browser');
        assert.equal(r.rows.length, 1, `exactly one session stored: ${JSON.stringify(r)}`);
        const id = r.rows[0].split(':')[0];
        assert.equal(r.rows[0], `${id}:${r.lease}`);
        if (mode) {
          // ON: the other browser is not admitted, whatever the order; the take's own browser stores the take.
          assert.equal(r.take, id, JSON.stringify(r));
          assert.match(r.second, /app_instance_not_admitted/, JSON.stringify(r));
        } else {
          // OFF: the same account may save from either browser, and the save identity still lets exactly one through.
          assert.deepEqual([r.take, r.second].map(o => (o === id ? 'saved' : o.match(/recording save identity already bound/) ? 'bound' : o)).sort(),
            ['bound', 'saved'], JSON.stringify(r));
        }
      });
    }
  } finally {
    for (const c of clients) if (c.child.exitCode === null) c.child.kill('SIGKILL');
    if (started) {
      try { execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8', stdio: 'ignore' }); } catch { /* stopped */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
