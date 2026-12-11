// Native, owned disposable PostgreSQL. No hosted database, provider, or model calls.
// Account-completion qualification (20261128220000, single use, no clock) on its actual predecessor chain: every current
// coverage reader, applied in order, then the candidate. Proves on real PostgreSQL what WASM cannot: two sessions racing a
// grant serialize on the qualification lock and exactly one wins. Also re-proves, natively, single-use consumption and revoke.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { completionBootstrap } from './account-completion-fixture.mjs';

const MIG = 'backend/supabase/migrations';
// The actual predecessor chain of every coverage reader the candidate re-declares, in installed order.
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
  '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
  '20261110173548_account_coaching_local_retirement.sql'];
const CANDIDATE = `${MIG}/20261128220000_account_completion_qualification_single_use.sql`;
const scope = 'b'.repeat(64);
const RUN = '45999999999-1';
const EVIDENCE = "'native qualification legacy ref','native qualification portal ref'";
const service = text => `SET ROLE service_role; ${text}`;

test('account-completion qualification: native single use, exact-run revoke and serialized grants', async t => {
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
  const root = mkdtempSync(join(tmpdir(), 'cq-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'qualification_fixture_admin', PGDATABASE: 'postgres'};
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => (text.length > 64_000
    ? execFileSync(bin.psql, [...args, '-1', '-f', '-'], {env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe']})
    : execFileSync(bin.psql, [...args, '-c', text], {env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']})).trim();
  const json = text => { const value = sql(text).split('\n').at(-1); return value ? JSON.parse(value) : null; };
  const clients = []; let started = false, index = 0;

  function account(local = `acq-${RUN}-${index + 1}`) {
    const n = ++index, suffix = String(n).padStart(12, '0');
    const a = {user: `c9010000-0000-4000-8000-${suffix}`, hash: String(n).padStart(64, 'a'), status: String(n).padStart(64, 'c')};
    sql(`INSERT INTO auth.users VALUES('${a.user}','${local}@example.invalid',now());
      SET ROLE service_role; SELECT issue_account_closure_pending_token('${a.user}','${a.hash}');`);
    a.request = sql(`SELECT request_id FROM account_closure_tokens WHERE user_id='${a.user}'`);
    json(service(`SELECT begin_account_closure_pending('${a.user}','${a.hash}',true)`));
    // The owner's acknowledged status capability (the page's own path), issued while completion is briefly in scope.
    sql(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
    assert.ok(json(service(`SELECT issue_account_completion_status_v1('${a.user}','${a.request}','${scope}','${a.status}')`))?.requestId);
    assert.equal(sql(service(`SELECT acknowledge_account_completion_status_v1('${a.user}','${a.request}','${scope}','${a.status}')`)), 't');
    sql('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
    return a;
  }
  const grantSql = (a, run = RUN) => `SELECT grant_account_completion_qualification_v1('${run}','${a.user}','${a.request}','${scope}',${EVIDENCE})`;
  const grant = (a, run) => json(grantSql(a, run));
  const revoke = (run, id) => json(`SELECT revoke_account_completion_qualification_v1('${run}','${id}')`);
  const g4 = (a, e) => `'${a.user}','${a.request}','${e}','${scope}'`;
  const claim = a => json(service(`SELECT claim_account_pending_completion_v1('${a.user}','${a.request}','${scope}')`));
  const begin = (a, e, key) => json(service(`SELECT begin_account_completion_stage_v1(${g4(a, e)},'${key}')`));
  const finish = (a, e, key, outcome) => json(service(`SELECT finish_account_completion_stage_v1(${g4(a, e)},'${key}','${outcome}')`));
  const config = () => sql('SELECT enabled::text||\'|\'||coalesce(scope_digest,\'null\') FROM account_completion_configuration');
  const clean = () => {
    for (const row of sql('SELECT run_ref||\' \'||grant_id FROM account_completion_qualification_grants WHERE ended_at IS NULL').split('\n').filter(Boolean)) {
      const [run, id] = row.split(' '); revoke(run, id);
    }
    sql('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
  };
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
  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], {encoding: 'utf8'});
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=10 -c shared_buffers=16MB -c deadlock_timeout=100ms`], {encoding: 'utf8'});
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    sql(completionBootstrap());
    // The hosted-owner shape the existing coaching fixtures use (FORCE-RLS authority receipts): this disposable cluster only.
    sql('ALTER ROLE closure_owner BYPASSRLS');
    for (const file of CHAIN) sql(`SET ROLE closure_owner;\n${readFileSync(`${MIG}/${file}`, 'utf8')}\nRESET ROLE;`);

    await t.test('the candidate refuses to apply while completion is enabled, then applies with completion off', () => {
      sql(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
      assert.throws(() => sql(`SET ROLE closure_owner;\n${readFileSync(CANDIDATE, 'utf8')}\nRESET ROLE;`), /completion must remain disabled/);
      assert.equal(sql("SELECT to_regclass('public.account_completion_qualification_grants') IS NULL"), 't');
      sql('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
      sql(`SET ROLE closure_owner;\n${readFileSync(CANDIDATE, 'utf8')}\nRESET ROLE;`);
      assert.equal(config(), 'false|null');
      for (const role of ['anon', 'authenticated', 'service_role']) {
        for (const fn of ['grant_account_completion_qualification_v1(text,uuid,uuid,text,text,text)', 'revoke_account_completion_qualification_v1(text,uuid)'])
          assert.equal(sql(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE')`), 'f', `${role} ${fn}`);
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
          assert.equal(sql(`SELECT has_table_privilege('${role}','public.account_completion_qualification_grants','${privilege}')`), 'f');
      }
    });

    await t.test('single use: one real completion consumes coverage and grant and turns completion off; nothing else can then be claimed', () => {
      clean();
      const a = account(); const g = grant(a);
      assert.equal(g.outcome, 'granted', JSON.stringify(g));
      const e = claim(a)?.executionId; assert.ok(e, 'claimed under the grant');
      for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
        assert.equal(begin(a, e, key)?.phase, 'dispatch', key);
        if (key === 'retain_trial') sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}'); RESET ROLE;`);
        if (key === 'delete_auth') sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
        assert.equal(finish(a, e, key, 'completed')?.phase, 'completed', key);
      }
      assert.equal(json(service(`SELECT complete_account_pending_completion_v1(${g4(a, e)})`))?.phase, 'completed');
      assert.equal(sql(`SELECT consumed_at IS NOT NULL FROM account_completion_coverage WHERE user_id='${a.user}'`), 't');
      assert.equal(sql(`SELECT end_reason FROM account_completion_qualification_grants WHERE grant_id='${g.grantId}'`), 'consumed');
      assert.equal(config(), 'false|null');
      assert.equal(sql(`SELECT public._account_completion_lock_v1(${g4(a, e)})`), 'f');
      const b = account();
      assert.equal(claim(b), null);
      assert.deepEqual(revoke(RUN, g.grantId), {outcome: 'already_ended', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false});
    });

    await t.test('consumed coverage refuses every irreversible step of an issued execution; finish(unknown) stays available', () => {
      clean();
      const a = account(); grant(a);
      const e = claim(a)?.executionId; assert.ok(e);
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      assert.equal(sql(`SELECT public._account_completion_lock_v1(${g4(a, e)})`), 't');
      sql(`UPDATE account_completion_coverage SET consumed_at=clock_timestamp() WHERE user_id='${a.user}'`);
      assert.equal(sql(`SELECT public._account_completion_lock_v1(${g4(a, e)})`), 'f');
      assert.equal(begin(a, e, 'remove_storage'), null);
      assert.equal(finish(a, e, 'retain_trial', 'completed'), null);
      assert.equal(json(service(`SELECT complete_account_pending_completion_v1(${g4(a, e)})`)), null);
      assert.equal(json(service(`SELECT inspect_account_pending_completion_v1(${g4(a, e)})`)), null);
      assert.equal(finish(a, e, 'retain_trial', 'unknown')?.phase, 'unknown');
    });

    await t.test('revoke: a wrong run is refused and changes nothing; the exact run revokes and reads back; a repeat is idempotent', () => {
      clean();
      const g = grant(account());
      assert.equal(g.outcome, 'granted');
      assert.deepEqual(revoke('45000000000-1', g.grantId), {outcome: 'not_found'});
      assert.equal(config(), `true|${scope}`);
      assert.equal(sql("SELECT count(*) FROM account_completion_coverage WHERE consumed_at IS NULL"), '1');
      assert.deepEqual(revoke(RUN, g.grantId), {outcome: 'revoked', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false});
      assert.equal(config(), 'false|null');
      assert.deepEqual(revoke(RUN, g.grantId), {outcome: 'already_ended', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false});
    });

    await t.test('a late revoke for an ended grant cannot disable or delete the newer grant', () => {
      clean();
      const old = grant(account());
      assert.equal(revoke(RUN, old.grantId).outcome, 'revoked');
      const b = account(); const newer = grant(b);
      assert.equal(newer.outcome, 'granted', JSON.stringify(newer));
      assert.equal(revoke(RUN, old.grantId).outcome, 'already_ended');
      assert.equal(config(), `true|${scope}`);
      assert.equal(sql("SELECT user_id FROM account_completion_coverage WHERE consumed_at IS NULL"), b.user);
    });

    await t.test('two sessions racing a grant: the second waits on the first and is refused; exactly one live grant', async () => {
      clean();
      const a = account(), b = account();
      const first = client('qual_first', `BEGIN; ${grantSql(a)};`);
      await waitFor(() => idle('qual_first'));
      const second = client('qual_second', `${grantSql(b)};`);
      second.child.stdin.end();
      await waitFor(() => blocked('qual_second', 'qual_first'));
      first.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([first.done, second.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(r1.stdout.trim().split('\n').filter(l => l.startsWith('{')).at(-1)).outcome, 'granted');
      assert.deepEqual(JSON.parse(r2.stdout.trim().split('\n').at(-1)), {outcome: 'refused', reason: 'grant_active'});
      assert.equal(sql('SELECT count(*) FROM account_completion_qualification_grants WHERE ended_at IS NULL'), '1');
      assert.equal(sql("SELECT count(*) FROM account_completion_coverage WHERE consumed_at IS NULL"), '1');
    });

    await t.test('review of #2005: an exact-run revoke overlapping the final completion waits for it and never deadlocks', async () => {
      clean();
      const a = account(); const g = grant(a);
      assert.equal(g.outcome, 'granted', JSON.stringify(g));
      const e = claim(a)?.executionId; assert.ok(e, 'claimed under the grant');
      for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
        assert.equal(begin(a, e, key)?.phase, 'dispatch', key);
        if (key === 'retain_trial') sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}'); RESET ROLE;`);
        if (key === 'delete_auth') sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
        assert.equal(finish(a, e, key, 'completed')?.phase, 'completed', key);
      }
      // Completion's own lock step holds the configuration row FOR SHARE, as the final transaction does before it writes.
      const completion = client('qual_complete', `BEGIN; SELECT public._account_completion_lock_v1(${g4(a, e)});`);
      await waitFor(() => idle('qual_complete'));
      const revoking = client('qual_revoke', `SELECT revoke_account_completion_qualification_v1('${RUN}','${g.grantId}');`);
      revoking.child.stdin.end();
      await waitFor(() => blocked('qual_revoke', 'qual_complete'));
      completion.child.stdin.end(`SET ROLE service_role; SELECT complete_account_pending_completion_v1(${g4(a, e)}); COMMIT;\n`);
      const [done, revoked] = await Promise.all([completion.done, revoking.done]);
      assert.equal(done.code, 0, done.stderr); assert.equal(revoked.code, 0, revoked.stderr);
      assert.doesNotMatch(done.stderr + revoked.stderr, /deadlock/i);
      assert.equal(JSON.parse(done.stdout.trim().split('\n').filter(l => l.startsWith('{')).at(-1)).phase, 'completed');
      assert.deepEqual(JSON.parse(revoked.stdout.trim().split('\n').at(-1)),
        {outcome: 'already_ended', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false});
      assert.equal(sql(`SELECT end_reason FROM account_completion_qualification_grants WHERE grant_id='${g.grantId}'`), 'consumed');
    });
  } finally {
    for (const c of clients) { try { c.child.kill('SIGKILL'); } catch { /* already exited */ } }
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8'}); } catch { /* reported by the test */ } }
    rmSync(root, {recursive: true, force: true});
  }
});
