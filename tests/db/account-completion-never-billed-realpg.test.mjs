// Native, owned disposable PostgreSQL. No hosted database, provider, or model calls.
// Never-billed account deletion (20261222160000) on its actual predecessor chain. Proves on real PostgreSQL, with two live
// sessions, what WASM cannot: payment admission, billing writers and deactivation serialize against activation and every
// irreversible stage. Each race runs in both orders; the later session waits on the earlier one (observed through
// pg_blocking_pids, never by timing), and an approved state is never invalidated mid-step: the writer either waits and the
// next step refuses, or the writer is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { completionBootstrap } from './account-completion-fixture.mjs';
import { t2CatalogQuery } from '../../scripts/lib/t2MigrationPostflight.mjs';

const MIG = 'backend/supabase/migrations';
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
  '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
  '20261110173548_account_coaching_local_retirement.sql', '20261128220000_account_completion_qualification_single_use.sql'];
const CANDIDATE = `${MIG}/20261222160000_account_completion_never_billed_activation.sql`;
const scope = 'd'.repeat(64);
const REL = '46000000000-1';
const BINDING = 'b'.repeat(64);
const CONTEXT = {candidateSha: 'c'.repeat(40), configDigest: 'd'.repeat(64), migrationDigest: 'e'.repeat(64), projectId: 'disposable-closure', environment: 'disposable'};
const CHALLENGE = '7'.repeat(64);
const CHALLENGE_HASH = createHash('sha256').update(CHALLENGE).digest('hex');
const service = text => `SET ROLE service_role; ${text}`;
const q = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

test('never-billed deletion: native two-session serialization of payments, billing writers and deactivation', async t => {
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
  const root = mkdtempSync(join(tmpdir(), 'nb-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'never_billed_fixture_admin', PGDATABASE: 'postgres'};
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => (text.length > 64_000
    ? execFileSync(bin.psql, [...args, '-1', '-f', '-'], {env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe']})
    : execFileSync(bin.psql, [...args, '-c', text], {env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']})).trim();
  const json = text => { const value = sql(text).split('\n').at(-1); return value ? JSON.parse(value) : null; };
  const clients = []; let started = false, index = 0;

  function account(billedFirst = false) {
    const n = ++index, suffix = String(n).padStart(12, '0');
    const a = {user: `c9220000-0000-4000-8000-${suffix}`, hash: String(n).padStart(64, 'a'), status: String(n).padStart(64, 'c')};
    sql(`INSERT INTO auth.users VALUES('${a.user}','nb-${n}@example.invalid',now());
      ${billedFirst ? `UPDATE user_profiles SET stripe_customer_id='cus_before' WHERE id='${a.user}';` : ''}
      SET ROLE service_role; SELECT issue_account_closure_pending_token('${a.user}','${a.hash}');`);
    a.request = sql(`SELECT request_id FROM account_closure_tokens WHERE user_id='${a.user}'`);
    json(service(`SELECT begin_account_closure_pending('${a.user}','${a.hash}',true)`));
    return a;
  }
  /** The owner's own status acknowledgement under live general activation writes this request's coverage. */
  const acknowledge = a => {
    assert.ok(json(service(`SELECT issue_account_completion_status_v1('${a.user}','${a.request}','${scope}','${a.status}')`))?.requestId);
    assert.equal(sql(service(`SELECT acknowledge_account_completion_status_v1('${a.user}','${a.request}','${scope}','${a.status}')`)), 't');
  };
  let drainSerial = 0;
  function drain() {
    const id = `d9220000-0000-4000-8000-${String(++drainSerial).padStart(12, '0')}`;
    const generation = sql('SELECT generation FROM account_closure_attestation_state');
    const record = {version: 1, candidateSha: CONTEXT.candidateSha, mainSha: 'f'.repeat(40), migrationDigest: CONTEXT.migrationDigest,
      target: {projectId: CONTEXT.projectId, environment: CONTEXT.environment}, deployments: [], configDigest: CONTEXT.configDigest,
      payments: {frontendEnabled: false, backendEnabled: false}, operatorId: 'fixture',
      createdAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString(),
      evidenceDigest: 'f'.repeat(64), bindingDigest: BINDING, legacyWriters: [], inventory: {}};
    const validation = {version: 1, validation: 'OFFLINE_VALID', activationAuthorized: false, bindingDigest: BINDING, evidenceDigest: record.evidenceDigest, quarantined: []};
    sql(service(`SELECT record_account_closure_drain_attestation('${id}',${generation},${q(record)},${q(validation)})`));
    return {id, generation: sql(`SELECT generation FROM account_closure_drain_attestations WHERE attestation_id='${id}'`)};
  }
  const proposeSql = d => `SELECT propose_account_completion_activation_v1('${REL}','${scope}','${CHALLENGE_HASH}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`;
  const confirmSql = id => service(`SELECT confirm_account_completion_activation_v1('${id}','${CHALLENGE}','${scope}')`);
  const propose = () => json(proposeSql(drain()));
  const activate = () => { const p = propose(); assert.equal(p.outcome, 'proposed', JSON.stringify(p)); const c = json(confirmSql(p.activationId)); assert.equal(c.outcome, 'activated', JSON.stringify(c)); return p.activationId; };
  const deactivate = () => json(`SELECT deactivate_account_completion_v1('${REL}')`);
  const g4 = (a, e) => `'${a.user}','${a.request}','${e}','${scope}'`;
  const claim = a => json(service(`SELECT claim_account_pending_completion_v1('${a.user}','${a.request}','${scope}')`));
  const beginSql = (a, e, key) => service(`SELECT begin_account_completion_stage_v1(${g4(a, e)},'${key}')`);
  const begin = (a, e, key) => json(beginSql(a, e, key));
  const config = () => sql('SELECT enabled::text||\'|\'||coalesce(scope_digest,\'null\') FROM account_completion_configuration');
  const clean = () => {
    deactivate();
    sql("UPDATE account_completion_coverage SET consumed_at=now() WHERE consumed_at IS NULL");
    sql("UPDATE account_checkout_operations SET phase='settled' WHERE phase<>'settled'");
    assert.equal(config(), 'false|null');
  };
  const last = r => r.stdout.trim().split('\n').filter(l => l.startsWith('{') || l === '').at(-1);
  /** A claimed, never-billed execution under live general activation. */
  function claimed() { activate(); const a = account(); acknowledge(a); const e = claim(a)?.executionId; assert.ok(e, 'claimed'); return {a, e}; }
  const buyer = () => { const n = ++index; const user = `c9230000-0000-4000-8000-${String(n).padStart(12, '0')}`; sql(`INSERT INTO auth.users VALUES('${user}','buyer-${n}@example.invalid',now())`); return user; };
  function client(name, text) {
    const child = spawn(bin.psql, args, {env: {...env, PGAPPNAME: name}, stdio: ['pipe', 'pipe', 'pipe']});
    const c = {child, stdout: '', stderr: ''}; clients.push(c);
    child.stdout.on('data', x => { c.stdout += x; }); child.stderr.on('data', x => { c.stderr += x; });
    c.done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve({code, stdout: c.stdout, stderr: c.stderr})); });
    child.stdin.write(`${text}\n`); return c;
  }
  async function waitFor(fn) { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await delay(20); } throw Error(`required native lock barrier absent: ${clients.map(c => c.stderr.trim()).filter(Boolean).join(' | ')} ${sql("SELECT string_agg(application_name||':'||state||':'||coalesce(wait_event,'')||':'||left(query,60),' ; ') FROM pg_stat_activity WHERE application_name LIKE 'nb_%'")}`); }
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


    sql(`SET ROLE closure_owner;\n${readFileSync(CANDIDATE, 'utf8')}\nRESET ROLE;`);
    assert.equal(config(), 'false|null');

    await t.test('native post-apply catalog comparison: the install postflight passes on the exact dormant install and refuses a changed routine', () => {
      // Runs first, before any proposal: the postflight requires the dormant install with empty history.
      const postflight = readFileSync('scripts/never-billed-deletion-db-postflight.sql', 'utf8');
      const DORMANT = 'never-billed deletion installed and dormant; nothing was proposed, activated or changed';
      sql('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
      assert.throws(() => sql(postflight), /never-billed deletion ledger row absent/);
      sql("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222160000')");
      assert.equal(sql(postflight).split('\n').at(-1), DORMANT);
      // Negative controls, each rolled back with its failed transaction: a routine that is no longer SECURITY DEFINER, a
      // changed body, and a history table opened to an API role.
      assert.throws(() => sql(`BEGIN; ALTER FUNCTION public.deactivate_account_completion_v1(text) SECURITY INVOKER; ${postflight}`),
        /never-billed routine differs: public\.deactivate_account_completion_v1\(text\)/);
      assert.throws(() => sql(`BEGIN; CREATE OR REPLACE FUNCTION public._account_completion_unbegun_v1(p_user_id uuid, p_request_id uuid)
        RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path='' AS 'SELECT NULL::text'; ${postflight}`),
        /never-billed routine differs: public\._account_completion_unbegun_v1\(uuid,uuid\)/);
      assert.throws(() => sql(`BEGIN; GRANT SELECT ON public.account_completion_retired_coverage TO service_role; ${postflight}`),
        /superseded history is not closed to the API roles: public\.account_completion_retired_coverage/);
      assert.equal(sql(postflight).split('\n').at(-1), DORMANT);
    });

    await t.test('native release catalog comparison: the six replaced functions carry exactly the pinned release fingerprints on real PostgreSQL', () => {
      // A different check from the install postflight above: these are the values the release readback compares.
      const source = readFileSync('scripts/lib/t2MigrationPostflight.mjs', 'utf8');
      const block = source.slice(source.indexOf('[NEVER_BILLED_DELETION_MIGRATION, {'));
      const pins = Object.fromEntries([...block.slice(0, block.indexOf('}],')).matchAll(/'(function:public\.[^']+)': '([0-9a-f]{32})'/g)].map(m => [m[1], m[2]]));
      const names = Object.keys(pins).map(key => key.slice('function:public.'.length).split('(')[0]).sort();
      assert.equal(names.length, 6);
      const query = t2CatalogQuery({functions: names, tables: ['no_such_table'], triggers: ['no_such_trigger']}).replace(/;\s*$/, '');
      const snapshot = prefix => JSON.parse(sql(`${prefix}${query};`).split('\n').at(-1));
      assert.deepEqual(snapshot(''), pins);
      // Negative control, rolled back when its session ends: a widened grant moves exactly that function off its pin.
      const claimKey = 'function:public.claim_account_pending_completion_v1(uuid, uuid, text)';
      const drifted = snapshot('BEGIN; GRANT EXECUTE ON FUNCTION public.claim_account_pending_completion_v1(uuid,uuid,text) TO authenticated; ');
      assert.deepEqual(Object.keys(pins).filter(key => drifted[key] !== pins[key]), [claimKey]);
      assert.deepEqual(snapshot(''), pins);
    });

    await t.test('checkout admission holding the config row: confirmation waits, then refuses on the unsettled checkout', async () => {
      clean(); const user = buyer(); const p = propose(); assert.equal(p.outcome, 'proposed');
      const pay = client('nb_pay', `BEGIN; ${service(`SELECT begin_account_checkout('${user}')`)};`);
      await waitFor(() => idle('nb_pay'));
      const conf = client('nb_confirm', `${confirmSql(p.activationId)};`); conf.child.stdin.end();
      await waitFor(() => blocked('nb_confirm', 'nb_pay'));
      pay.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([pay.done, conf.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'refused', reason: 'checkout_unsettled'});
      assert.equal(config(), 'false|null');
    });

    await t.test('confirmation holding the config row: checkout admission waits, then is refused while deletion is active', async () => {
      clean(); const user = buyer(); const p = propose();
      const conf = client('nb_confirm2', `BEGIN; ${confirmSql(p.activationId)};`);
      await waitFor(() => idle('nb_confirm2'));
      const pay = client('nb_pay2', `${service(`SELECT begin_account_checkout('${user}')`)};`); pay.child.stdin.end();
      await waitFor(() => blocked('nb_pay2', 'nb_confirm2'));
      conf.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([conf.done, pay.done]);
      assert.equal(r1.code, 0, r1.stderr);
      assert.notEqual(r2.code, 0); assert.match(r2.stderr, /payments unavailable while account deletion is active/);
      assert.equal(sql(`SELECT count(*) FROM account_checkout_operations WHERE user_id='${user}'`), '0');
      assert.equal(config(), `true|${scope}`);
    });

    await t.test('a billing writer racing an irreversible stage waits for it and is refused by the closing fence', async () => {
      clean(); const {a, e} = claimed();
      const stage = client('nb_stage', `BEGIN; ${beginSql(a, e, 'retain_trial')};`);
      await waitFor(() => idle('nb_stage'));
      const writer = client('nb_writer', `UPDATE user_profiles SET stripe_customer_id='cus_race' WHERE id='${a.user}';`); writer.child.stdin.end();
      await waitFor(() => blocked('nb_writer', 'nb_stage'));
      stage.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([stage.done, writer.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(JSON.parse(last(r1)).phase, 'dispatch');
      assert.notEqual(r2.code, 0); assert.match(r2.stderr, /account closure fences billing/);
      assert.equal(sql(`SELECT stripe_customer_id IS NULL FROM user_profiles WHERE id='${a.user}'`), 't');
    });

    await t.test('through the external effect (between begin and finish), every billing write for the account is refused', () => {
      clean(); const {a, e} = claimed();
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      // The effect is in flight: the stage is started, not finished. The closing fence still holds.
      assert.throws(() => sql(`UPDATE user_profiles SET stripe_customer_id='cus_mid' WHERE id='${a.user}'`), /account closure fences billing/);
      assert.throws(() => sql(service(`SELECT begin_account_checkout('${a.user}')`)), /payments unavailable while account deletion is active/);
      assert.equal(sql(`SELECT count(*) FROM account_checkout_operations WHERE user_id='${a.user}'`), '0');
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'started');
    });

    await t.test('a billing link committed before the request makes the account ineligible (never-billed negative control)', () => {
      clean(); activate();
      // Once the request is pending the closing fence refuses the write (asserted above), so the link predates the request.
      const a = account(true);
      acknowledge(a);
      assert.equal(sql(`SELECT count(*) FROM account_completion_coverage WHERE user_id='${a.user}' AND consumed_at IS NULL`), '0');
      assert.deepEqual(claim(a), {outcome: 'pending'});
    });

    await t.test('negative control: the same stage with no writer dispatches', () => {
      clean(); const {a, e} = claimed();
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
    });

    await t.test('deactivation racing an in-flight stage waits for it; the next stage refuses', async () => {
      clean(); const {a, e} = claimed();
      const stage = client('nb_stage3', `BEGIN; ${beginSql(a, e, 'retain_trial')};`);
      await waitFor(() => idle('nb_stage3'));
      const off = client('nb_off', `SELECT deactivate_account_completion_v1('${REL}');`); off.child.stdin.end();
      await waitFor(() => blocked('nb_off', 'nb_stage3'));
      stage.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([stage.done, off.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(last(r1)).phase, 'dispatch'); assert.equal(JSON.parse(last(r2)).outcome, 'deactivated');
      assert.equal(begin(a, e, 'remove_storage'), null);
    });

    await t.test('deactivation in flight first: the stage waits for it and then refuses', async () => {
      clean(); const {a, e} = claimed();
      const off = client('nb_off2', `BEGIN; SELECT deactivate_account_completion_v1('${REL}');`);
      await waitFor(() => idle('nb_off2'));
      const stage = client('nb_stage4', `${beginSql(a, e, 'retain_trial')};`); stage.child.stdin.end();
      await waitFor(() => blocked('nb_stage4', 'nb_off2'));
      off.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([off.done, stage.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(last(r2), '');
    });

    await t.test('deactivation in flight during confirmation: confirm waits, then refuses; nothing is enabled', async () => {
      clean(); const p = propose();
      const off = client('nb_off3', `BEGIN; SELECT deactivate_account_completion_v1('${REL}');`);
      await waitFor(() => idle('nb_off3'));
      const conf = client('nb_confirm3', `${confirmSql(p.activationId)};`); conf.child.stdin.end();
      await waitFor(() => blocked('nb_confirm3', 'nb_off3'));
      off.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([off.done, conf.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'refused', reason: 'not_confirmable'});
      assert.equal(config(), 'false|null');
    });

    await t.test('confirmation in flight first: deactivation waits for it, then switches deletion off', async () => {
      clean(); const p = propose();
      const conf = client('nb_confirm4', `BEGIN; ${confirmSql(p.activationId)};`);
      await waitFor(() => idle('nb_confirm4'));
      const off = client('nb_off4', `SELECT deactivate_account_completion_v1('${REL}');`); off.child.stdin.end();
      await waitFor(() => blocked('nb_off4', 'nb_confirm4'));
      conf.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([conf.done, off.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(last(r1)).outcome, 'activated'); assert.equal(JSON.parse(last(r2)).outcome, 'deactivated');
      assert.equal(config(), 'false|null');
    });

    await t.test('exact rollback racing its own confirmation: it waits, then closes exactly that activation', async () => {
      clean(); const p = propose();
      const conf = client('nb_confirm5', `BEGIN; ${confirmSql(p.activationId)};`);
      await waitFor(() => idle('nb_confirm5'));
      const off = client('nb_exact5', `SELECT deactivate_account_completion_activation_v1('${REL}','${p.activationId}');`); off.child.stdin.end();
      await waitFor(() => blocked('nb_exact5', 'nb_confirm5'));
      conf.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([conf.done, off.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(last(r1)).outcome, 'activated');
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'deactivated', activationId: p.activationId, wasConfirmed: true});
      assert.equal(config(), 'false|null');
    });

    await t.test('exact rollback in flight first: confirmation waits, then refuses; nothing is enabled', async () => {
      clean(); const p = propose();
      const off = client('nb_exact6', `BEGIN; SELECT deactivate_account_completion_activation_v1('${REL}','${p.activationId}');`);
      await waitFor(() => idle('nb_exact6'));
      const conf = client('nb_confirm6', `${confirmSql(p.activationId)};`); conf.child.stdin.end();
      await waitFor(() => blocked('nb_confirm6', 'nb_exact6'));
      off.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([off.done, conf.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'refused', reason: 'not_confirmable'});
      assert.equal(config(), 'false|null');
    });

    await t.test('a stale operation rolling back while another operation is live: the live activation is untouched', async () => {
      clean(); const stale = propose();
      sql(`UPDATE account_completion_activations SET proposed_at=now()-interval '11 minutes',confirm_by=now()-interval '1 minute' WHERE activation_id='${stale.activationId}'`);
      // The other operation proposes (which expires the stale proposal) and holds its confirmation open.
      const other = propose(); assert.equal(other.outcome, 'proposed', JSON.stringify(other));
      const conf = client('nb_confirm7', `BEGIN; ${confirmSql(other.activationId)};`);
      await waitFor(() => idle('nb_confirm7'));
      const off = client('nb_exact7', `SELECT deactivate_account_completion_activation_v1('${REL}','${stale.activationId}');`); off.child.stdin.end();
      await waitFor(() => blocked('nb_exact7', 'nb_confirm7'));
      conf.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([conf.done, off.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(last(r1)).outcome, 'activated');
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'already_closed', activationId: stale.activationId});
      assert.equal(config(), `true|${scope}`);
      assert.equal(sql(`SELECT count(*) FROM account_completion_activations WHERE activation_id='${other.activationId}' AND deactivated_at IS NULL AND confirmed_at IS NOT NULL`), '1');
    });

    await t.test('a worker killed inside the stage RPC: its transaction rolls back and the retry dispatches exactly once', async () => {
      clean(); const {a, e} = claimed();
      const stage = client('nb_killed', `BEGIN; ${beginSql(a, e, 'retain_trial')};`);
      await waitFor(() => idle('nb_killed'));
      assert.equal(sql("SELECT string_agg(pg_terminate_backend(pid)::text,',') FROM pg_stat_activity WHERE application_name='nb_killed' AND pid<>pg_backend_pid()"), 'true');
      // psql only notices the lost connection on its next command; send one so the child exits.
      stage.child.stdin.end('SELECT 1;\n');
      const r = await stage.done; assert.notEqual(r.code, 0);
      assert.equal(sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${e}'`), '0');
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'started');
      assert.equal(sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${e}'`), '1');
    });

    await t.test('an interrupted completion is retained as unknown and stays fenced past expiry and deactivation; nothing reclaims it', () => {
      clean(); const {a, e} = claimed();
      const fin = outcome => json(service(`SELECT finish_account_completion_stage_v1(${g4(a, e)},'retain_trial','${outcome}')`));
      const complete = () => json(service(`SELECT complete_account_pending_completion_v1(${g4(a, e)})`));
      // The effect started and the worker vanished: the stage stays started, the grant runs out, then deletion is switched off.
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      const status = () => json(service(`SELECT read_account_completion_status_v1('${a.request}','${a.status}','${scope}')`));
      const shape = r => r && {outcome: r.outcome, reason: r.reason, canRetry: r.canRetry};
      assert.deepEqual(shape(status()), {outcome: 'processing', reason: undefined, canRetry: false});
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      // The owner sees a held, non-retryable state, never a success or a retry prompt.
      assert.deepEqual(shape(status()), {outcome: 'verification_pending', reason: 'execution_expired', canRetry: false});
      assert.equal(deactivate()?.outcome, 'deactivated');
      // Switching general deletion off does not hide it: the owner still reads the held, non-retryable state.
      assert.deepEqual(shape(status()), {outcome: 'verification_pending', reason: 'execution_expired', canRetry: false});
      // No further irreversible step and no success claim: the expired, deactivated execution refuses every one.
      assert.equal(begin(a, e, 'remove_storage'), null);
      assert.equal(fin('completed'), null);
      assert.equal(complete(), null);
      // Uncertainty is still recordable after expiry and deactivation, exactly once.
      assert.equal(fin('unknown')?.phase, 'unknown');
      assert.equal(fin('unknown')?.phase, 'unknown');
      assert.deepEqual(shape(status()), {outcome: 'verification_pending', reason: 'operation_unknown', canRetry: false});
      // Negative controls on the new read exception: without general-activation evidence, or for another scope, no read.
      const evidence = sql(`SELECT legacy_producer_evidence FROM account_completion_coverage WHERE request_id='${a.request}'`);
      assert.match(evidence, /^general-activation:/);
      sql(`UPDATE account_completion_coverage SET legacy_producer_evidence='legacy-producer:fixture' WHERE request_id='${a.request}'`);
      assert.equal(status(), null);
      sql(`UPDATE account_completion_coverage SET legacy_producer_evidence='${evidence}' WHERE request_id='${a.request}'`);
      assert.equal(json(service(`SELECT read_account_completion_status_v1('${a.request}','${a.status}','${'e'.repeat(64)}')`)), null);
      assert.equal(status()?.outcome, 'verification_pending');
      assert.equal(sql(`SELECT string_agg(key||':'||phase,',' ORDER BY key) FROM account_completion_stages WHERE execution_id='${e}'`), 'retain_trial:unknown');
      // Nothing reclaims the account: no second execution, the request stays processing and the billing fence stays closing.
      assert.equal(claim(a), null);
      assert.equal(sql(`SELECT count(*) FROM account_completion_executions WHERE user_id='${a.user}'`), '1');
      assert.equal(sql(`SELECT phase FROM account_closure_attempts WHERE user_id='${a.user}'`), 'processing');
      assert.equal(sql(`SELECT phase FROM account_billing_fences WHERE user_id='${a.user}' AND request_id='${a.request}'`), 'closing');
      assert.throws(() => sql(`UPDATE user_profiles SET stripe_customer_id='cus_after' WHERE id='${a.user}'`), /account closure fences billing/);
      assert.throws(() => sql(service(`SELECT begin_account_checkout('${a.user}')`)), /billing operation pending/);
      assert.equal(sql(`SELECT count(*) FROM account_checkout_operations WHERE user_id='${a.user}'`), '0');
      // Fail closed: while its coverage is unreconciled, deletion cannot be re-activated for anyone.
      assert.deepEqual(propose(), {outcome: 'refused', reason: 'coverage_active'});
      // After an operator reconciles the coverage, re-activation still does not revive it: the expired grant refuses the next stage.
      sql(`UPDATE account_completion_coverage SET consumed_at=now() WHERE user_id='${a.user}' AND consumed_at IS NULL`);
      activate();
      assert.equal(begin(a, e, 'remove_storage'), null);
      assert.equal(claim(a), null);
      assert.equal(sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${e}'`), '1');
    });

    await t.test('owner reconciliation of an interrupted completion: positive database evidence only, nothing re-dispatched', () => {
      clean(); const {a, e} = claimed();
      const fin = (key, outcome) => json(service(`SELECT finish_account_completion_stage_v1(${g4(a, e)},'${key}','${outcome}')`));
      const reconcileSql = (exec = e, sc = scope) => { const d = drain(); return `SELECT reconcile_interrupted_account_completion_v1('${exec}','${sc}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`; };
      const reconcile = (...x) => json(`SET ROLE closure_owner; ${reconcileSql(...x)}`);
      const snap = () => [
        sql(`SELECT string_agg(key||':'||phase,',' ORDER BY key) FROM account_completion_stages WHERE execution_id='${e}'`),
        sql(`SELECT phase FROM account_completion_executions WHERE execution_id='${e}'`),
        sql(`SELECT phase FROM account_closure_attempts WHERE user_id='${a.user}'`),
        sql(`SELECT coalesce(string_agg(phase,','),'none') FROM account_billing_fences WHERE user_id='${a.user}'`),
        sql(`SELECT count(*) FROM account_completion_coverage WHERE request_id='${a.request}' AND consumed_at IS NULL`)].join('|');
      const status = () => json(service(`SELECT read_account_completion_status_v1('${a.request}','${a.status}','${scope}')`));
      // The worker finished retain_trial and remove_storage, dispatched the Auth delete, then vanished.
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}')`);
      assert.equal(fin('retain_trial', 'completed')?.phase, 'completed');
      assert.equal(begin(a, e, 'remove_storage')?.phase, 'dispatch');
      assert.equal(fin('remove_storage', 'completed')?.phase, 'completed');
      assert.equal(begin(a, e, 'delete_auth')?.phase, 'dispatch');
      // A live worker still owns its window.
      assert.deepEqual(reconcile(), {outcome: 'refused', reason: 'execution_live'});
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      assert.equal(deactivate()?.outcome, 'deactivated');
      // Owner-only, and only for this exact execution and scope.
      assert.throws(() => sql(service(reconcileSql())), /permission denied/);
      assert.deepEqual(reconcile(e, 'e'.repeat(64)), {outcome: 'refused', reason: 'execution_unknown'});
      assert.deepEqual(reconcile('00000000-0000-4000-8000-000000000000'), {outcome: 'refused', reason: 'execution_unknown'});
      const held = snap();
      assert.equal(held, 'delete_auth:started,remove_storage:completed,retain_trial:completed|processing|processing|closing|1');
      // No positive evidence that the Auth delete landed: held, and nothing written.
      assert.deepEqual(reconcile(), {outcome: 'held', reason: 'stage_unverified', stage: 'delete_auth'});
      assert.equal(snap(), held);
      assert.equal(status()?.outcome, 'verification_pending');
      assert.throws(() => sql(`UPDATE user_profiles SET stripe_customer_id='cus_after' WHERE id='${a.user}'`), /account closure fences billing/);
      // The Auth delete did land (its reply was lost). A stray object under the account still holds it: residue is evidence too.
      sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
      sql(`INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES('fixture','${a.user}/late-object','${a.user}')`);
      assert.equal(reconcile()?.outcome, 'held');
      assert.equal(snap(), held);
      sql(`DELETE FROM storage.objects WHERE name='${a.user}/late-object'`);
      // Every in-flight stage positively evidenced and residue verified: the same terminal completion, once.
      assert.deepEqual(reconcile(), {outcome: 'completed', requestId: a.request});
      assert.equal(snap(), 'delete_auth:completed,remove_storage:completed,retain_trial:completed|completed|completed|none|0');
      assert.deepEqual(reconcile(), {outcome: 'refused', reason: 'not_interrupted'});
      // Nothing was dispatched again, and the consumed coverage no longer blocks re-activation.
      assert.equal(sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${e}'`), '3');
      assert.equal(propose()?.outcome, 'proposed');
    });

    await t.test('owner reconciliation never finishes a stage that did not start: held, nothing written', () => {
      clean(); const {a, e} = claimed();
      const d = drain();
      const reconcile = () => json(`SET ROLE closure_owner; SELECT reconcile_interrupted_account_completion_v1('${e}','${scope}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`);
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      assert.deepEqual(reconcile(), {outcome: 'held', reason: 'stage_not_started', stage: 'remove_storage'});
      assert.equal(sql(`SELECT string_agg(key||':'||phase,',') FROM account_completion_stages WHERE execution_id='${e}'`), 'retain_trial:started');
      assert.equal(sql(`SELECT phase FROM account_billing_fences WHERE user_id='${a.user}'`), 'closing');
      // Without fresh drain authority it refuses before reading any evidence.
      sql(`UPDATE account_closure_attestation_state SET generation=generation+1`);
      assert.deepEqual(reconcile(), {outcome: 'refused', reason: 'drain_authority_unavailable'});
    });

    await t.test('owner release of an interrupted completion that never began a stage: the claim is undone, a stale worker dispatches nothing', () => {
      clean(); const {a, e} = claimed();
      const release = (exec = e, sc = scope) => { const d = drain(); return json(`SET ROLE closure_owner; SELECT release_unstarted_account_completion_v1('${exec}','${sc}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`); };
      const snap = () => [
        sql(`SELECT count(*) FROM account_completion_executions WHERE user_id='${a.user}'`),
        sql(`SELECT phase FROM account_closure_attempts WHERE user_id='${a.user}'`),
        sql(`SELECT coalesce(string_agg(phase,','),'none') FROM account_billing_fences WHERE user_id='${a.user}'`),
        // This account's stage rows only: the cluster is shared with the earlier cases, whose stage history remains.
        sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${e}' OR execution_id IN (SELECT execution_id FROM account_completion_executions WHERE user_id='${a.user}')`),
        sql(`SELECT count(*) FROM account_completion_coverage WHERE request_id='${a.request}' AND consumed_at IS NULL`)].join('|');
      // A live worker still owns its window.
      assert.deepEqual(release(), {outcome: 'refused', reason: 'execution_live'});
      assert.equal(snap(), '1|processing|closing|0|1');
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      assert.equal(claim(a), null);
      assert.throws(() => sql(service(`SELECT release_unstarted_account_completion_v1('${e}','${scope}',gen_random_uuid(),1,'${BINDING}',${q(CONTEXT)})`)), /permission denied/);
      assert.deepEqual(release(e, 'e'.repeat(64)), {outcome: 'refused', reason: 'execution_unknown'});
      assert.equal(snap(), '1|processing|closing|0|1');
      assert.deepEqual(release(), {outcome: 'released', requestId: a.request});
      assert.equal(snap(), '0|pending|pending|0|1');
      // Superseded, not erased: the claim's record remains, request-bound, with no stage.
      assert.equal(sql(`SELECT reason FROM account_completion_superseded_executions WHERE execution_id='${e}' AND request_id='${a.request}'`), 'unstarted');
      // The released grant can begin nothing; no stage row is written and the account stays fenced.
      for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) assert.equal(begin(a, e, key), null);
      assert.equal(snap(), '0|pending|pending|0|1');
      assert.deepEqual(release(), {outcome: 'refused', reason: 'execution_unknown'});
      // The same request claims afresh under a new execution.
      const again = claim(a);
      assert.ok(again?.executionId && again.executionId !== e);
      assert.equal(begin(a, again.executionId, 'retain_trial')?.phase, 'dispatch');
      // Once a stage is recorded the release refuses: that request belongs to resume or reconciliation.
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${again.executionId}'`);
      assert.deepEqual(release(again.executionId), {outcome: 'refused', reason: 'stage_recorded'});
      assert.equal(snap(), '1|processing|closing|1|1');
    });

    await t.test('owner resume between stages, repeated: every stage dispatches at most once across all executions; stale workers dispatch nothing', () => {
      clean(); const {a, e: first} = claimed();
      const fin = (exec, key, outcome = 'completed') => json(service(`SELECT finish_account_completion_stage_v1(${g4(a, exec)},'${key}','${outcome}')`));
      const recover = (fn, exec, sc = scope) => { const d = drain(); return json(`SET ROLE closure_owner; SELECT ${fn}_account_completion_v1('${exec}','${sc}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`); };
      const resume = (exec, sc) => recover('resume_interrupted', exec, sc);
      const expire = exec => sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${exec}'`);
      const history = () => sql(`SELECT coalesce(string_agg(h.reason||'='||coalesce((SELECT string_agg(s.key,'+' ORDER BY s.key)
        FROM account_completion_superseded_stages s WHERE s.execution_id=h.execution_id),'none'),',' ORDER BY h.superseded_at),'empty')
        FROM account_completion_superseded_executions h WHERE h.request_id='${a.request}'`);
      const snap = () => [
        sql(`SELECT count(*) FROM account_completion_executions WHERE user_id='${a.user}'`),
        sql(`SELECT phase FROM account_closure_attempts WHERE user_id='${a.user}'`),
        sql(`SELECT coalesce(string_agg(phase,','),'none') FROM account_billing_fences WHERE user_id='${a.user}'`),
        sql(`SELECT coalesce(string_agg(s.key||':'||s.phase,',' ORDER BY s.key),'none') FROM account_completion_stages s
          JOIN account_completion_executions x USING(execution_id) WHERE x.user_id='${a.user}'`)].join('|');
      const dispatched = {};
      const run = (exec, key) => {
        const phase = begin(a, exec, key)?.phase;
        dispatched[key] = (dispatched[key] ?? 0) + Number(phase === 'dispatch');
        if (phase !== 'dispatch') return phase;
        if (key === 'retain_trial') sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}')`);
        if (key === 'delete_auth') sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
        return `${phase}>${fin(exec, key)?.phase}`;
      };
      const reclaim = previous => { const c = claim(a); assert.ok(c?.executionId && c.executionId !== previous, JSON.stringify(c)); return c.executionId; };

      // First execution: retain_trial completes, then the worker vanishes.
      assert.equal(run(first, 'retain_trial'), 'dispatch>completed');
      assert.deepEqual(resume(first), {outcome: 'refused', reason: 'execution_live'});
      expire(first);
      assert.equal(claim(a), null);
      assert.throws(() => sql(service(`SELECT resume_interrupted_account_completion_v1('${first}','${scope}',gen_random_uuid(),1,'${BINDING}',${q(CONTEXT)})`)), /permission denied/);
      assert.deepEqual(resume(first, 'e'.repeat(64)), {outcome: 'refused', reason: 'execution_unknown'});
      assert.equal(snap(), '1|processing|closing|retain_trial:completed');
      assert.deepEqual(resume(first), {outcome: 'resumed', requestId: a.request});
      assert.equal(snap(), '0|pending|pending|none');
      assert.equal(history(), 'resumed=retain_trial');
      for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) { assert.equal(begin(a, first, key), null); assert.equal(fin(first, key), null); assert.equal(fin(first, key, 'unknown'), null); }
      assert.deepEqual(resume(first), {outcome: 'refused', reason: 'execution_unknown'});

      // Second execution: carries retain_trial, completes remove_storage, vanishes again.
      const second = reclaim(first);
      assert.equal(run(second, 'retain_trial'), 'carried');
      assert.equal(run(second, 'remove_storage'), 'dispatch>completed');
      expire(second);
      assert.deepEqual(resume(second), {outcome: 'resumed', requestId: a.request});
      assert.equal(history(), 'resumed=retain_trial,resumed=remove_storage+retain_trial');

      // Third execution: a started Auth delete with no completed receipt is held, never carried, never replayed.
      const third = reclaim(second);
      assert.equal(run(third, 'retain_trial'), 'carried');
      assert.equal(run(third, 'remove_storage'), 'carried');
      assert.equal(begin(a, third, 'delete_auth')?.phase, 'dispatch'); dispatched.delete_auth = 1;
      expire(third);
      assert.deepEqual(resume(third), {outcome: 'held', reason: 'stage_unverified', stage: 'delete_auth'});
      assert.deepEqual(recover('release_unstarted', third), {outcome: 'refused', reason: 'stage_recorded'});
      assert.equal(snap(), '1|processing|closing|delete_auth:started,remove_storage:completed,retain_trial:completed');
      assert.equal(history(), 'resumed=retain_trial,resumed=remove_storage+retain_trial');
      for (const stale of [first, second]) assert.equal(begin(a, stale, 'delete_auth'), null);
      assert.deepEqual(dispatched, {retain_trial: 1, remove_storage: 1, delete_auth: 1});
      // History cannot be rewritten, and only a completed retain_trial or remove_storage can be recorded in it.
      assert.throws(() => sql(`UPDATE account_completion_superseded_executions SET reason='unstarted' WHERE execution_id='${first}'`), /immutable/);
      assert.throws(() => sql(`INSERT INTO account_completion_superseded_stages VALUES('${first}','delete_auth','completed')`), /check constraint/);
    });

    await t.test('lost carried evidence: no claim, and no later stage is granted (control: restored evidence proceeds)', () => {
      clean(); const {a, e} = claimed();
      const fin = (exec, key) => json(service(`SELECT finish_account_completion_stage_v1(${g4(a, exec)},'${key}','completed')`));
      const resume = exec => { const d = drain(); return json(`SET ROLE closure_owner; SELECT resume_interrupted_account_completion_v1('${exec}','${scope}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`); };
      const trial = () => sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}')`);
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch'); trial();
      assert.equal(fin(e, 'retain_trial')?.phase, 'completed');
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      assert.equal(resume(e).outcome, 'resumed');
      const email = sql(`SELECT claimed_email FROM account_closure_attempts WHERE user_id='${a.user}'`);
      sql(`DELETE FROM trial_entitlements WHERE email='${email}'`);
      assert.deepEqual(claim(a), {outcome: 'pending'});
      assert.equal(sql(`SELECT count(*) FROM account_completion_executions WHERE user_id='${a.user}'`), '0');
      trial();
      const next = claim(a)?.executionId; assert.ok(next && next !== e);
      sql(`DELETE FROM trial_entitlements WHERE email='${email}'`);
      for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) assert.equal(begin(a, next, key), null);
      assert.equal(sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${next}'`), '0');
      assert.equal(sql(`SELECT count(*) FROM auth.users WHERE id='${a.user}'`), '1');
      trial();
      assert.equal(begin(a, next, 'retain_trial')?.phase, 'carried');
      assert.equal(begin(a, next, 'remove_storage')?.phase, 'dispatch');
    });

    await t.test('two concurrent resumes: the second waits and finds nothing; one history record', async () => {
      clean(); const {a, e} = claimed();
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}')`);
      assert.equal(json(service(`SELECT finish_account_completion_stage_v1(${g4(a, e)},'retain_trial','completed')`))?.phase, 'completed');
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      // The waiter never reaches its drain check; the holder's authority is the newest.
      const d2 = drain(), d1 = drain();
      const resumeSql = d => `SELECT resume_interrupted_account_completion_v1('${e}','${scope}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`;
      const first = client('nb_resume1', `BEGIN; SET LOCAL ROLE closure_owner; ${resumeSql(d1)};`);
      await waitFor(() => idle('nb_resume1'));
      const second = client('nb_resume2', `SET ROLE closure_owner; ${resumeSql(d2)};`); second.child.stdin.end();
      await waitFor(() => blocked('nb_resume2', 'nb_resume1'));
      first.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([first.done, second.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r1)), {outcome: 'resumed', requestId: a.request});
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'refused', reason: 'execution_unknown'});
      assert.equal(sql(`SELECT count(*) FROM account_completion_superseded_executions WHERE request_id='${a.request}'`), '1');
      assert.equal(sql(`SELECT count(*) FROM account_completion_superseded_stages WHERE execution_id='${e}'`), '1');
    });

    await t.test('a stale worker and a new claim racing an in-flight resume both wait: the stale step gets nothing, the claim carries', async () => {
      clean(); const {a, e} = claimed();
      assert.equal(begin(a, e, 'retain_trial')?.phase, 'dispatch');
      sql(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}')`);
      assert.equal(json(service(`SELECT finish_account_completion_stage_v1(${g4(a, e)},'retain_trial','completed')`))?.phase, 'completed');
      sql(`UPDATE account_completion_executions SET expires_at=clock_timestamp()-interval '1 second' WHERE execution_id='${e}'`);
      const d = drain();
      const resuming = client('nb_resume3', `BEGIN; SET LOCAL ROLE closure_owner; SELECT resume_interrupted_account_completion_v1('${e}','${scope}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)});`);
      await waitFor(() => idle('nb_resume3'));
      const stale = client('nb_stale', `${beginSql(a, e, 'remove_storage')};`); stale.child.stdin.end();
      await waitFor(() => blocked('nb_stale', 'nb_resume3'));
      const claiming = client('nb_claim', `${service(`SELECT claim_account_pending_completion_v1('${a.user}','${a.request}','${scope}')`)};`); claiming.child.stdin.end();
      await waitFor(() => blocked('nb_claim', 'nb_resume3') || blocked('nb_claim', 'nb_stale'));
      resuming.child.stdin.end('COMMIT;\n');
      const [r1, r2, r3] = await Promise.all([resuming.done, stale.done, claiming.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr); assert.equal(r3.code, 0, r3.stderr);
      assert.deepEqual(JSON.parse(last(r1)), {outcome: 'resumed', requestId: a.request});
      // The stale step returned SQL NULL: no receipt line, and no stage row under the superseded execution.
      assert.equal(r2.stdout.includes('dispatch'), false, r2.stdout);
      assert.equal(sql(`SELECT count(*) FROM account_completion_stages WHERE execution_id='${e}'`), '0');
      const next = JSON.parse(last(r3))?.executionId; assert.ok(next && next !== e, r3.stdout);
      assert.equal(begin(a, next, 'retain_trial')?.phase, 'carried');
      assert.equal(begin(a, next, 'remove_storage')?.phase, 'dispatch');
      assert.equal(sql(`SELECT count(*) FROM account_completion_executions WHERE user_id='${a.user}'`), '1');
    });

    await t.test('two concurrent proposals: the second waits and is refused; exactly one open activation', async () => {
      clean(); const d1 = drain(), d2 = drain();
      const first = client('nb_prop1', `BEGIN; ${proposeSql(d1)};`);
      await waitFor(() => idle('nb_prop1'));
      const second = client('nb_prop2', `${proposeSql(d2)};`); second.child.stdin.end();
      await waitFor(() => blocked('nb_prop2', 'nb_prop1'));
      first.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([first.done, second.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'refused', reason: 'activation_open'});
      assert.equal(sql('SELECT count(*) FROM account_completion_activations WHERE deactivated_at IS NULL'), '1');
    });

    await t.test('coverage left outstanding by a disable: retired on request-bound evidence, and only a new acknowledgement is claimable', () => {
      clean(); const activation = activate(); const a = account(); acknowledge(a);
      const retireCall = d => `retire_disabled_account_completion_coverage_v1('${a.request}','${scope}','${d.id}',${d.generation},'${BINDING}',${q(CONTEXT)})`;
      const retire = () => json(`SET ROLE closure_owner; SELECT ${retireCall(drain())}`);
      const snap = () => [
        sql(`SELECT count(*) FROM account_completion_coverage WHERE user_id='${a.user}' AND request_id='${a.request}'`),
        sql(`SELECT count(*) FROM account_completion_retired_coverage WHERE request_id='${a.request}' AND activation_id='${activation}'`),
        sql(`SELECT count(*) FROM account_completion_status_capabilities WHERE user_id='${a.user}'`),
        sql(`SELECT phase FROM account_closure_attempts WHERE user_id='${a.user}'`),
        sql(`SELECT phase FROM account_billing_fences WHERE user_id='${a.user}' AND request_id='${a.request}'`)].join('|');
      // In use while enabled.
      assert.deepEqual(retire(), {outcome: 'refused', reason: 'completion_not_disabled'});
      assert.equal(deactivate()?.outcome, 'deactivated');
      // The strand: no proposal, no claim.
      assert.deepEqual(propose(), {outcome: 'refused', reason: 'coverage_active'});
      assert.equal(claim(a), null);
      assert.equal(snap(), '1|0|1|pending|pending');
      assert.throws(() => sql(service(`SELECT ${retireCall({id: '00000000-0000-4000-8000-000000000000', generation: 1})}`)), /permission denied/);
      // A missing fact holds and writes nothing: here the fence is not pending. The fixture then puts the fence back.
      sql(`UPDATE account_billing_fences SET phase='closing' WHERE user_id='${a.user}'`);
      assert.deepEqual(retire(), {outcome: 'held', reason: 'fence_not_pending'});
      sql(`UPDATE account_billing_fences SET phase='pending' WHERE user_id='${a.user}'`);
      assert.equal(snap(), '1|0|1|pending|pending');
      assert.deepEqual(retire(), {outcome: 'retired', requestId: a.request});
      assert.equal(snap(), '0|1|0|pending|pending');
      assert.deepEqual(retire(), {outcome: 'refused', reason: 'coverage_unknown'});
      // Re-enable works; the old acknowledgement is not carried, a new one is.
      const next = activate(); assert.notEqual(next, activation);
      assert.deepEqual(claim(a), {outcome: 'pending'});
      acknowledge(a);
      assert.equal(sql(`SELECT legacy_producer_evidence FROM account_completion_coverage WHERE user_id='${a.user}' AND consumed_at IS NULL`), `general-activation:${next}`);
      const again = claim(a); assert.ok(again?.executionId);
      assert.equal(begin(a, again.executionId, 'retain_trial')?.phase, 'dispatch');
    });

    await t.test('a proposal racing a retirement in flight waits for it, then proposes on the retired state', async () => {
      clean(); activate(); const a = account(); acknowledge(a);
      assert.equal(deactivate()?.outcome, 'deactivated');
      const d0 = drain(), d1 = drain();
      const first = client('nb_retire', `BEGIN; SET ROLE closure_owner; SELECT retire_disabled_account_completion_coverage_v1('${a.request}','${scope}','${d0.id}',${d0.generation},'${BINDING}',${q(CONTEXT)});`);
      await waitFor(() => idle('nb_retire'));
      const second = client('nb_prop_after', `${proposeSql(d1)};`); second.child.stdin.end();
      await waitFor(() => blocked('nb_prop_after', 'nb_retire'));
      first.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([first.done, second.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r1)), {outcome: 'retired', requestId: a.request});
      assert.equal(JSON.parse(last(r2)).outcome, 'proposed');
    });
  } finally {
    for (const c of clients) { try { c.child.kill('SIGKILL'); } catch { /* already exited */ } }
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8'}); } catch { /* reported by the test */ } }
    rmSync(root, {recursive: true, force: true});
  }
});
