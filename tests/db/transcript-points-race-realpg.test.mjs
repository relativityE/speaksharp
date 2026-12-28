// Native, owned disposable PostgreSQL. No hosted database, provider or model calls.
// The Open Mic score write (20261227180000) against the three things that can happen to the same take at the same moment, each from
// its own connection and in both orders: AI coaching turned off, the transcript expiring, and a second score write. Whichever
// transaction is first wins, the other sees it, and neither ever deadlocks.
// Mutant (last): the same function without its two row locks no longer waits for a withdrawal under way, so the locks do the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';

const DIR = 'backend/supabase/migrations';
const CANDIDATE = '20261227180000_transcript_points.sql';
const BOOTSTRAP = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
const COACHING = JSON.stringify({ version: 'gemini_coaching_v1', what_worked: 'Synthetic control', what_to_try_next: 'Synthetic next step' });
const points = main => JSON.stringify({ version: 'transcript_points_v1', main_idea: main, support: 'partly', ending: 'missing' });

test('the transcript score write races a withdrawal, an expiry and another score write on native PostgreSQL', async t => {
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
  const root = mkdtempSync(join(tmpdir(), 'points-'));
  const data = join(root, 'data'), socket = join(root, 's'); mkdirSync(socket);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'points_fixture_admin', PGDATABASE: 'postgres' };
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const run = extra => execFileSync(bin.psql, [...args, ...extra], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sql = text => run(['-c', text]);
  const clients = []; let started = false;
  t.after(() => {
    for (const c of clients) c.kill('SIGKILL');
    if (started) execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', '-w', 'stop'], { env, stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  });
  execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-sync'], { env, stdio: 'ignore' });
  execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'log'), '-o', `-c listen_addresses='' -c unix_socket_directories='${socket}' -c deadlock_timeout=200ms`, '-w', 'start'], { env, stdio: 'ignore' });
  started = true;
  sql(BOOTSTRAP);
  sql('ALTER ROLE service_role BYPASSRLS');
  const migrations = readdirSync(DIR).filter(isProductReplayMigration).sort();
  assert.ok(migrations.includes(CANDIDATE), 'the candidate migration is part of the replayed chain');
  for (const file of migrations) run(['-f', join(DIR, file)]);
  sql('SELECT public.activate_transcript_retention_newest_one()');

  const as = (uid, role) => `SELECT set_config('request.jwt.claim.sub','${uid}',false), set_config('request.jwt.claim.role','${role}',false); SET ROLE ${role};`;
  /** One person who allowed saving and AI coaching, with one finished, coached Open Mic take. */
  const take = () => {
    const uid = randomUUID(), session = randomUUID();
    sql(`INSERT INTO auth.users(id,email) VALUES('${uid}','points-${uid}@example.test');
      INSERT INTO public.user_profiles(id) VALUES('${uid}') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.practice_privacy_choices(user_id,transcript_save,ai_coaching) VALUES('${uid}',true,true);
      INSERT INTO public.sessions(id,user_id,title,duration,total_words,status,transcript,product,ai_suggestions)
        VALUES('${session}','${uid}','t',60,120,'completed','A short talk.','open_mic','${COACHING}'::jsonb);`);
    return { uid, session };
  };
  const score = (a, main = 'clear') => `${as(a.uid, 'service_role')}
    SELECT 'score=' || public.save_transcript_points_v1('${a.session}','${a.uid}',1,'${COACHING}'::jsonb,'${points(main)}'::jsonb);`;
  const withdraw = a => `${as(a.uid, 'authenticated')} SELECT public.set_practice_privacy_choices_v1(true,false,1) IS NOT NULL;`;
  // The app's own expiry: a newer saved take makes this one's transcript expire. Like the app's save (complete_session_v2), it takes
  // the profile row first, so it waits for a score write instead of being refused by the content guard's NOWAIT.
  const expire = a => { const newer = randomUUID(); return `SELECT 1 FROM public.user_profiles WHERE id='${a.uid}' FOR UPDATE;
    INSERT INTO public.sessions(id,user_id,title,duration,status,transcript,created_at)
      VALUES('${newer}','${a.uid}','newer',60,'completed','A newer talk.',now()+interval '1 minute');
    SELECT public.arm_transcript_retention_for_save('${a.uid}','${newer}');
    SELECT 'expired=' || (public.converge_transcript_retention('${a.uid}')->>'expired_count');`; };
  const state = a => sql(`SELECT concat_ws('|', coalesce(s.transcript_points->>'main_idea','none'), s.transcript_state, c.ai_coaching)
    FROM public.sessions s JOIN public.practice_privacy_choices c ON c.user_id=s.user_id WHERE s.id='${a.session}'`);

  /** `first` runs and stays open; `second` starts from another connection; then `first` commits. Both must end cleanly. */
  async function race(first, second) {
    const id = randomUUID().slice(0, 8);
    const open = (name, text) => {
      const child = spawn(bin.psql, args, { env: { ...env, PGAPPNAME: name }, stdio: ['pipe', 'pipe', 'pipe'] }); clients.push(child);
      const c = { child, out: '', err: '' };
      child.stdout.on('data', x => { c.out += x; }); child.stderr.on('data', x => { c.err += x; });
      c.done = new Promise((ok, fail) => { child.on('error', fail); child.on('close', code => ok({ code, out: c.out, err: c.err })); });
      child.stdin.write(`BEGIN;\n${text}\n`); return c;
    };
    const until = async (what, fn) => { for (const end = Date.now() + 15_000; Date.now() < end; await delay(20)) if (fn()) return; throw Error(what); };
    const activity = (name, state) => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND ${state})`) === 't';
    const a = open(`a_${id}`, `${first}\nSELECT 'ready';`);
    await until('the first transaction did not finish its work', () => a.out.includes('ready') || a.err);
    const b = open(`b_${id}`, `${second}\nCOMMIT;\n\\q`);
    let waited = false;
    await until('the second transaction neither waited nor finished', () => {
      waited = activity(`b_${id}`, `(SELECT pid FROM pg_stat_activity WHERE application_name='a_${id}')=ANY(pg_blocking_pids(pid))`);
      return waited || b.child.exitCode !== null;
    });
    a.child.stdin.end('COMMIT;\n');
    const [ra, rb] = await Promise.all([a.done, b.done]);
    assert.deepEqual([ra.code, ra.err, rb.code, rb.err], [0, '', 0, ''], 'both transactions ended without an error or a deadlock');
    return { waited, first: ra.out, second: rb.out };
  }

  await t.test('AI coaching turned off first: the score write waits, then is refused', async () => {
    const a = take(); const r = await race(withdraw(a), score(a));
    assert.equal(r.waited, true); assert.match(r.second, /score=false/); assert.equal(state(a), 'none|available|f');
  });
  await t.test('the score write first: it is kept, and the withdrawal then goes through', async () => {
    const a = take(); const r = await race(score(a), withdraw(a));
    assert.equal(r.waited, true); assert.match(r.first, /score=true/); assert.equal(state(a), 'clear|available|f');
  });
  await t.test('the transcript expiring first: the score write waits, then is refused', async () => {
    const a = take(); const r = await race(expire(a), score(a));
    assert.equal(r.waited, true); assert.match(r.first, /expired=1/); assert.match(r.second, /score=false/); assert.equal(state(a), 'none|expired|t');
  });
  await t.test('the score write first: the transcript then expires and only the levels stay', async () => {
    const a = take(); const r = await race(score(a), expire(a));
    assert.equal(r.waited, true); assert.match(r.first, /score=true/); assert.match(r.second, /expired=1/); assert.equal(state(a), 'clear|expired|t');
  });
  await t.test('two score writes: exactly one is saved, and the later one never replaces it', async () => {
    const a = take(); const r = await race(score(a, 'clear'), score(a, 'missing'));
    assert.equal(r.waited, true); assert.match(r.first, /score=true/); assert.match(r.second, /score=false/); assert.equal(state(a), 'clear|available|t');
  });
  await t.test('MUTANT: without its row locks the score write does not wait for a withdrawal under way', async () => {
    const source = readFileSync(join(DIR, CANDIDATE), 'utf8');
    const body = source.slice(source.indexOf('CREATE FUNCTION public.save_transcript_points_v1'), source.indexOf('REVOKE ALL ON FUNCTION public.save_transcript_points_v1'));
    const mutant = body.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION').replace(' FOR UPDATE;', ';').replace(' FOR SHARE;', ';');
    assert.equal(body.length - mutant.length, ' FOR UPDATE'.length + ' FOR SHARE'.length - ' OR REPLACE'.length);
    sql(mutant);
    const a = take(); const r = await race(withdraw(a), score(a));
    assert.equal(r.waited, false); assert.match(r.second, /score=true/);
  });
});
