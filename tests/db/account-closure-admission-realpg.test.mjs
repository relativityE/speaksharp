// Native, owned disposable PostgreSQL. No hosted database, provider, or model calls.
// Deletion admission (20261223020000) on its actual predecessor chain, with two live sessions: what WASM cannot prove. Every
// change in deletion availability locks the configuration row FOR UPDATE; both request entry points take it FOR SHARE after the
// account's own locks, so availability cannot change between the admission check and the token, attempt or fence writes. Each
// race runs in both orders; the later session waits on the earlier one (observed through pg_blocking_pids, never by timing).
// Also proves, on real PostgreSQL, the install postflight, the release pins, and that a request left pending under the prior
// schema keeps its recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { completionBootstrap } from './account-completion-fixture.mjs';
import { t2CatalogQuery } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { DRAIN_OPERATOR, REFUSAL, buildDeletionGrant, liveCompletionSql, proposalRefusal, proposedActivationId } from '../billing/user-journey/accountDeletionLocalStack.mjs';

const MIG = 'backend/supabase/migrations';
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
  '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
  '20261110173548_account_coaching_local_retirement.sql', '20261128220000_account_completion_qualification_single_use.sql',
  '20261222160000_account_completion_never_billed_activation.sql'];
const CANDIDATE = `${MIG}/20261223020000_account_closure_admission_requires_live_completion.sql`;
const scope = 'd'.repeat(64);
const REL = '46100000000-1';
const BINDING = 'b'.repeat(64);
const CONTEXT = {candidateSha: 'c'.repeat(40), configDigest: 'd'.repeat(64), migrationDigest: 'e'.repeat(64), projectId: 'disposable-closure', environment: 'disposable'};
const CHALLENGE = '7'.repeat(64);
const CHALLENGE_HASH = createHash('sha256').update(CHALLENGE).digest('hex');
const service = text => `SET ROLE service_role; ${text}`;
const q = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

test('deletion admission: native two-session serialization with every availability change', async t => {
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
  const root = mkdtempSync(join(tmpdir(), 'ad-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'admission_fixture_admin', PGDATABASE: 'postgres'};
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => (text.length > 64_000
    ? execFileSync(bin.psql, [...args, '-1', '-f', '-'], {env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe']})
    : execFileSync(bin.psql, [...args, '-c', text], {env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']})).trim();
  const json = text => { const value = sql(text).split('\n').at(-1); return value ? JSON.parse(value) : null; };
  const clients = []; let started = false, index = 0;

  /** A confirmed never-billed account with no request yet. */
  function person() {
    const n = ++index, suffix = String(n).padStart(12, '0');
    const a = {user: `c9240000-0000-4000-8000-${suffix}`, hash: String(n).padStart(64, 'a')};
    sql(`INSERT INTO auth.users VALUES('${a.user}','ad-${n}@example.invalid',now())`);
    return a;
  }
  const issueSql = a => service(`SELECT issue_account_closure_pending_token('${a.user}','${a.hash}','${scope}')`);
  const confirmPendingSql = a => service(`SELECT begin_account_closure_pending('${a.user}','${a.hash}',true,'${scope}')`);
  const rows = a => sql(`SELECT (SELECT count(*) FROM account_closure_tokens WHERE user_id='${a.user}')||'|'||
    (SELECT count(*) FROM account_closure_attempts WHERE user_id='${a.user}')||'|'||(SELECT count(*) FROM account_billing_fences WHERE user_id='${a.user}')`);
  let drainSerial = 0;
  function drain() {
    const id = `d9240000-0000-4000-8000-${String(++drainSerial).padStart(12, '0')}`;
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
  const deactivateSql = `SELECT deactivate_account_completion_v1('${REL}')`;
  const deactivate = () => json(deactivateSql);
  const config = () => sql('SELECT enabled::text||\'|\'||coalesce(scope_digest,\'null\') FROM account_completion_configuration');
  const clean = () => {
    deactivate();
    sql("UPDATE account_completion_coverage SET consumed_at=now() WHERE consumed_at IS NULL");
    assert.equal(config(), 'false|null');
  };
  const last = r => r.stdout.trim().split('\n').filter(l => l.startsWith('{') || l === '').at(-1);
  function client(name, text) {
    const child = spawn(bin.psql, args, {env: {...env, PGAPPNAME: name}, stdio: ['pipe', 'pipe', 'pipe']});
    const c = {child, stdout: '', stderr: ''}; clients.push(c);
    child.stdout.on('data', x => { c.stdout += x; }); child.stderr.on('data', x => { c.stderr += x; });
    c.done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve({code, stdout: c.stdout, stderr: c.stderr})); });
    child.stdin.write(`${text}\n`); return c;
  }
  async function waitFor(fn) { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await delay(20); } throw Error(`required native lock barrier absent: ${clients.map(c => c.stderr.trim()).filter(Boolean).join(' | ')}`); }
  const idle = name => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND state='idle in transaction')`) === 't';
  const blocked = (w, h) => sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${w}'
    AND (SELECT pid FROM pg_stat_activity WHERE application_name='${h}')=ANY(pg_blocking_pids(pid)))`) === 't';
  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], {encoding: 'utf8'});
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=10 -c shared_buffers=16MB -c deadlock_timeout=100ms`], {encoding: 'utf8'});
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    sql(completionBootstrap());
    sql('ALTER ROLE closure_owner BYPASSRLS');
    for (const file of CHAIN) sql(`SET ROLE closure_owner;\n${readFileSync(`${MIG}/${file}`, 'utf8')}\nRESET ROLE;`);

    // Legacy state, written under the PRIOR schema (the two-argument entry points) before the guard exists.
    const legacy = person();
    sql(service(`SELECT issue_account_closure_pending_token('${legacy.user}','${legacy.hash}')`));
    sql(service(`SELECT begin_account_closure_pending('${legacy.user}','${legacy.hash}',true)`));
    assert.equal(rows(legacy), '1|1|1');

    sql(`SET ROLE closure_owner;\n${readFileSync(CANDIDATE, 'utf8')}\nRESET ROLE;`);
    assert.equal(config(), 'false|null');

    await t.test('native install postflight: passes on the exact dormant install and refuses a changed or unadmitted entry point', () => {
      const postflight = readFileSync('scripts/deletion-admission-db-postflight.sql', 'utf8');
      const DORMANT = 'deletion admission installed; new deletion requests need live completion; nothing was proposed, activated or changed';
      sql('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
      assert.throws(() => sql(postflight), /deletion admission ledger row absent/);
      sql("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261223020000')");
      assert.equal(sql(postflight).split('\n').at(-1), DORMANT);
      // Negative controls, each rolled back with its failed transaction.
      assert.throws(() => sql(`BEGIN; ALTER FUNCTION public._account_closure_admission_v1(uuid,text) SECURITY INVOKER; ${postflight}`),
        /deletion admission routine differs: public\._account_closure_admission_v1\(uuid,text\)/);
      assert.throws(() => sql(`BEGIN; GRANT EXECUTE ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text) TO authenticated; ${postflight}`),
        /deletion admission routine grants differ: public\.issue_account_closure_pending_token\(uuid,text,text\)/);
      assert.throws(() => sql(`BEGIN; CREATE FUNCTION public.issue_account_closure_pending_token(p_user_id uuid, p_token_hash text)
        RETURNS void LANGUAGE sql AS 'SELECT NULL'; ${postflight}`), /an unadmitted deletion entry point remains/);
      assert.equal(sql(postflight).split('\n').at(-1), DORMANT);
    });

    await t.test('native release catalog comparison: the three new functions carry exactly the pinned release fingerprints', () => {
      const source = readFileSync('scripts/lib/t2MigrationPostflight.mjs', 'utf8');
      const block = source.slice(source.indexOf('[DELETION_ADMISSION_MIGRATION, {'));
      const pins = Object.fromEntries([...block.slice(0, block.indexOf('}],')).matchAll(/'(function:public\.[^']+)': '([0-9a-f]{32})'/g)].map(m => [m[1], m[2]]));
      const fnNames = [...new Set(Object.keys(pins).map(key => key.slice('function:public.'.length).split('(')[0]))].sort();
      assert.deepEqual(fnNames, ['_account_closure_admission_v1', 'begin_account_closure_pending', 'issue_account_closure_pending_token']);
      const query = t2CatalogQuery({functions: fnNames, tables: ['no_such_table'], triggers: ['no_such_trigger']}).replace(/;\s*$/, '');
      const snapshot = prefix => JSON.parse(sql(`${prefix}${query};`).split('\n').at(-1));
      assert.deepEqual(snapshot(''), pins);
      const issueKey = 'function:public.issue_account_closure_pending_token(uuid, text, text)';
      const drifted = snapshot('BEGIN; GRANT EXECUTE ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text) TO authenticated; ');
      assert.deepEqual(Object.keys(pins).filter(key => drifted[key] !== pins[key]), [issueKey]);
      assert.deepEqual(snapshot(''), pins);
    });

    await t.test('off, and a raw enable with no activation: nothing is written natively', () => {
      clean(); const a = person();
      assert.deepEqual(json(issueSql(a)), {outcome: 'unavailable'});
      sql(`UPDATE account_completion_configuration SET enabled=true, scope_digest='${scope}'`);
      assert.deepEqual(json(issueSql(a)), {outcome: 'unavailable'});
      sql('UPDATE account_completion_configuration SET enabled=false, scope_digest=NULL');
      assert.equal(rows(a), '0|0|0');
    });

    await t.test('deactivation holding the config row: the request waits, then is unavailable with no token', async () => {
      clean(); activate(); const a = person();
      const off = client('ad_off1', `BEGIN; ${deactivateSql};`);
      await waitFor(() => idle('ad_off1'));
      const req = client('ad_issue1', `${issueSql(a)};`); req.child.stdin.end();
      await waitFor(() => blocked('ad_issue1', 'ad_off1'));
      off.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([off.done, req.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'unavailable'});
      assert.equal(rows(a), '0|0|0');
    });

    await t.test('the request holding the config row: deactivation waits, then ends availability for what follows', async () => {
      clean(); activate(); const a = person();
      const req = client('ad_issue2', `BEGIN; ${issueSql(a)};`);
      await waitFor(() => idle('ad_issue2'));
      const off = client('ad_off2', `${deactivateSql};`); off.child.stdin.end();
      await waitFor(() => blocked('ad_off2', 'ad_issue2'));
      req.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([req.done, off.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(last(r1)).outcome, 'issued');
      assert.equal(config(), 'false|null');
      // The issued link now meets the ended availability at confirmation: no attempt, no fence, token unchanged.
      assert.deepEqual(json(confirmPendingSql(a)), {outcome: 'unavailable'});
      assert.equal(rows(a), '1|0|0');
    });

    await t.test('deactivation holding the config row: confirmation waits, then is unavailable and never gains a pending fence', async () => {
      clean(); activate(); const a = person();
      assert.equal(json(issueSql(a)).outcome, 'issued');
      const off = client('ad_off3', `BEGIN; ${deactivateSql};`);
      await waitFor(() => idle('ad_off3'));
      const conf = client('ad_conf3', `${confirmPendingSql(a)};`); conf.child.stdin.end();
      await waitFor(() => blocked('ad_conf3', 'ad_off3'));
      off.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([off.done, conf.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'unavailable'});
      assert.equal(rows(a), '1|0|0');
      assert.equal(sql(`SELECT phase FROM account_closure_tokens WHERE user_id='${a.user}'`), 'issued');
    });

    await t.test('confirmation holding the config row: deactivation waits; the request admitted while live is pending before it', async () => {
      clean(); activate(); const a = person();
      assert.equal(json(issueSql(a)).outcome, 'issued');
      const conf = client('ad_conf4', `BEGIN; ${confirmPendingSql(a)};`);
      await waitFor(() => idle('ad_conf4'));
      const off = client('ad_off4', `${deactivateSql};`); off.child.stdin.end();
      await waitFor(() => blocked('ad_off4', 'ad_conf4'));
      conf.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([conf.done, off.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(rows(a), '1|1|1');
      assert.equal(config(), 'false|null');
    });

    await t.test('confirmation of a proposal holding the config row: a request waits, then is admitted under the new activation', async () => {
      clean(); const p = propose(); assert.equal(p.outcome, 'proposed'); const a = person();
      const on = client('ad_on5', `BEGIN; ${confirmSql(p.activationId)};`);
      await waitFor(() => idle('ad_on5'));
      const req = client('ad_issue5', `${issueSql(a)};`); req.child.stdin.end();
      await waitFor(() => blocked('ad_issue5', 'ad_on5'));
      on.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([on.done, req.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(last(r1)).outcome, 'activated');
      assert.equal(JSON.parse(last(r2)).outcome, 'issued');
    });

    await t.test('a billing writer holding the profile: confirmation waits, then is unavailable for the now-billed account', async () => {
      clean(); activate(); const a = person();
      assert.equal(json(issueSql(a)).outcome, 'issued');
      const writer = client('ad_writer6', `BEGIN; UPDATE user_profiles SET stripe_customer_id='cus_race' WHERE id='${a.user}';`);
      await waitFor(() => idle('ad_writer6'));
      const conf = client('ad_conf6', `${confirmPendingSql(a)};`); conf.child.stdin.end();
      await waitFor(() => blocked('ad_conf6', 'ad_writer6'));
      writer.child.stdin.end('COMMIT;\n');
      const [r1, r2] = await Promise.all([writer.done, conf.done]);
      assert.equal(r1.code, 0, r1.stderr); assert.equal(r2.code, 0, r2.stderr);
      assert.deepEqual(JSON.parse(last(r2)), {outcome: 'unavailable'});
      assert.equal(rows(a), '1|0|0');
    });

    await t.test('the request left pending under the prior schema keeps its recovery on real PostgreSQL', () => {
      clean();
      const requestId = sql(`SELECT request_id FROM account_closure_attempts WHERE user_id='${legacy.user}'`);
      // The signed-in owner's own status route (authenticated, auth.uid() from the request claim), with deletion off.
      const status = json(`SET ROLE authenticated; SET request.jwt.claim.sub='${legacy.user}'; SELECT account_closure_pending_status()`);
      assert.deepEqual(status, {requestId, phase: 'pending', destructiveEnabled: false, checkoutPending: 0});
      assert.equal(rows(legacy), '1|1|1');
      // A duplicate acknowledgement of that exact consumed request still answers its status, with deletion off.
      assert.deepEqual(json(confirmPendingSql(legacy)), status);
      assert.equal(rows(legacy), '1|1|1');
      assert.equal(sql(`SELECT phase FROM account_billing_fences WHERE user_id='${legacy.user}'`), 'pending');
    });
  } finally {
    for (const c of clients) { try { c.child.kill('SIGKILL'); } catch { /* already exited */ } }
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8'}); } catch { /* reported by the test */ } }
    rmSync(root, {recursive: true, force: true});
  }
});

// The disposable billing local stack's OWN seed (tests/billing/user-journey/accountDeletionLocalStack.mjs), exactly as the deletion
// job runs it: `psql -X -q -tA -f <seed>` on a FRESH database (attestation generation 0, as on a new CLI stack), connected as a
// non-superuser login that holds the schema owner's privileges and may SET ROLE service_role, like the CLI stack's `postgres`.
// The seed only proposes; completion turns on only through the worker's confirmation (here its SQL call, as the activation route
// makes it); coverage then originates from the never-billed request itself. Every refusal leaves nothing behind.
test('disposable stack seed: proposes only, confirmation enables, coverage comes from the real request, refusals roll back', async t => {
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
  const root = mkdtempSync(join(tmpdir(), 'ds-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'stack_fixture_admin', PGDATABASE: 'postgres'};
  const base = ['-h', socket, '-p', '5432', '-d', 'postgres', '-X'];
  const sql = text => (text.length > 64_000
    ? execFileSync(bin.psql, [...base, '-U', env.PGUSER, '-qAt', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '-'], {env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe']})
    : execFileSync(bin.psql, [...base, '-U', env.PGUSER, '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', text], {env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']})).trim();
  const json = text => { const value = sql(text).split('\n').at(-1); return value ? JSON.parse(value) : null; };
  /** The workflow's own invocation: the seed file, as the stack login, quiet and unaligned. */
  const runSeed = text => {
    const file = join(root, `seed-${++seeds}.sql`); writeFileSync(file, text, {mode: 0o600});
    return spawnSync(bin.psql, [...base, '-U', 'stack_postgres', '-q', '-tA', '-f', file], {env, encoding: 'utf8', timeout: 30000});
  };
  let started = false, seeds = 0;
  const state = () => sql(`SELECT (SELECT enabled::text||':'||coalesce(scope_digest,'null') FROM account_completion_configuration)||'|'||
    (SELECT count(*) FROM account_completion_activations)||'|'||(SELECT count(*) FROM account_closure_drain_attestations)||'|'||
    (SELECT checkout_workers_drained::text||':'||coalesce(evidence_reference,'null') FROM account_billing_coordination)||'|'||
    (SELECT count(*) FROM account_completion_coverage)`);
  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], {encoding: 'utf8'});
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=10 -c shared_buffers=16MB`], {encoding: 'utf8'});
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    sql(completionBootstrap());
    sql('ALTER ROLE closure_owner BYPASSRLS');
    for (const file of CHAIN) sql(`SET ROLE closure_owner;\n${readFileSync(`${MIG}/${file}`, 'utf8')}\nRESET ROLE;`);
    sql(`SET ROLE closure_owner;\n${readFileSync(CANDIDATE, 'utf8')}\nRESET ROLE;`);
    sql('CREATE ROLE stack_postgres LOGIN NOSUPERUSER IN ROLE closure_owner, service_role');
    assert.equal(sql("SELECT rolsuper::text FROM pg_roles WHERE rolname='stack_postgres'"), 'false');

    // These controls prove the DATABASE contract the seed relies on (as the workflow invokes it), not the served-worker journey;
    // the worker confirmation route and the browser journeys are proven only by the disposable-stack run itself.
    const grant = buildDeletionGrant({projectId: 'billing-local-stack-46100000000-1', candidateSha: 'a'.repeat(40), releaseRef: '46100000000-1'});
    const scopeDigest = grant.completionScopeDigest;
    const EMPTY = 'false:null|0|0|false:null|0';
    assert.equal(state(), EMPTY);

    await t.test('missing drain attestation: the PROPOSAL is refused, the seed fails, and NOTHING is left (no attestation, activation)', () => {
      const lines = grant.seedSql.split('\n');
      const withoutAttestation = lines.filter(l => !l.includes('record_account_closure_drain_attestation')).join('\n');
      assert.equal(lines.length - withoutAttestation.split('\n').length, 1);
      const r = runSeed(withoutAttestation);
      assert.notEqual(r.status, 0);
      assert.equal(proposalRefusal(r.stderr).message, `${REFUSAL.proposal}:drain_authority_unavailable`);
      assert.throws(() => proposedActivationId(r.stdout), new RegExp(REFUSAL.proposalOutput));
      assert.equal(state(), EMPTY);
    });

    let activationId;
    await t.test('the real seed: labelled attestation + owner proposal only; NO drain flag, completion stays OFF, no coverage', () => {
      const r = runSeed(grant.seedSql);
      assert.equal(r.status, 0, r.stderr);
      activationId = proposedActivationId(r.stdout);
      assert.equal(state(), `false:null|1|1|false:null|0`);
      assert.equal(sql(`SELECT (confirmed_at IS NULL)::text||':'||(deactivated_at IS NULL)::text||':'||scope_digest||':'||challenge_hash
        FROM account_completion_activations WHERE activation_id='${activationId}'`), `true:true:${scopeDigest}:${grant.challengeHash}`);
      assert.equal(sql(`SELECT record->>'operatorId' FROM account_closure_drain_attestations WHERE attestation_id='${grant.attestationId}'`), DRAIN_OPERATOR);
      assert.equal(sql(liveCompletionSql(scopeDigest)), 'not_live');
    });

    const n = {i: 0};
    const person = () => {
      const i = ++n.i, a = {user: `c9250000-0000-4000-8000-${String(i).padStart(12, '0')}`, hash: String(i).padStart(64, 'a')};
      sql(`INSERT INTO auth.users VALUES('${a.user}','ds-${i}@example.invalid',now())`);
      return a;
    };
    const issue = a => json(service(`SELECT issue_account_closure_pending_token('${a.user}','${a.hash}','${scopeDigest}')`));

    await t.test('while only proposed, a new deletion request is refused and writes nothing', () => {
      const a = person();
      assert.deepEqual(issue(a), {outcome: 'unavailable'});
      assert.equal(sql(`SELECT count(*) FROM account_closure_tokens WHERE user_id='${a.user}'`), '0');
    });

    await t.test('a wrong challenge or another scope cannot confirm it, and does not burn it', () => {
      assert.deepEqual(json(service(`SELECT confirm_account_completion_activation_v1('${activationId}','${'f'.repeat(64)}','${scopeDigest}')`)),
        {outcome: 'refused', reason: 'not_confirmable'});
      assert.deepEqual(json(service(`SELECT confirm_account_completion_activation_v1('${activationId}','${grant.challenge}','${'e'.repeat(64)}')`)),
        {outcome: 'refused', reason: 'not_confirmable'});
      assert.equal(state(), `false:null|1|1|false:null|0`);
      assert.equal(sql(liveCompletionSql(scopeDigest)), 'not_live');
    });

    await t.test('the worker confirmation (its own scope + the one-time challenge) is the only thing that turns completion on', () => {
      assert.deepEqual(json(service(`SELECT confirm_account_completion_activation_v1('${activationId}','${grant.challenge}','${scopeDigest}')`)),
        {outcome: 'activated', activationId});
      assert.equal(state(), `true:${scopeDigest}|1|1|false:null|0`);
      assert.equal(sql(liveCompletionSql(scopeDigest)), 'live');
      assert.equal(sql(liveCompletionSql('e'.repeat(64))), 'not_live');
      // Single use: the same challenge cannot confirm again.
      assert.equal(json(service(`SELECT confirm_account_completion_activation_v1('${activationId}','${grant.challenge}','${scopeDigest}')`)).outcome, 'refused');
    });

    await t.test('coverage originates from the real acknowledged never-billed request, not from the test', () => {
      const a = person();
      assert.equal(issue(a).outcome, 'issued');
      const pending = json(service(`SELECT begin_account_closure_pending('${a.user}','${a.hash}',true,'${scopeDigest}')`));
      assert.equal(pending.phase, 'pending');
      const request = sql(`SELECT request_id FROM account_closure_attempts WHERE user_id='${a.user}'`);
      assert.equal(sql('SELECT count(*) FROM account_completion_coverage'), '0');
      // The page's own status path: one capability for this request, acknowledged by the signed-in owner's worker call.
      const capability = 'c'.repeat(64);
      sql(service(`SELECT issue_account_completion_status_v1('${a.user}','${request}','${scopeDigest}','${capability}')`));
      assert.equal(sql(service(`SELECT acknowledge_account_completion_status_v1('${a.user}','${request}','${scopeDigest}','${capability}')`)), 't');
      assert.equal(sql(`SELECT legacy_producer_evidence||'|'||portal_settlement_evidence FROM account_completion_coverage
        WHERE user_id='${a.user}' AND request_id='${request}' AND scope_digest='${scopeDigest}'`), `general-activation:${activationId}|never-billed:no-checkout`);
      assert.equal(sql('SELECT count(*) FROM account_completion_coverage'), '1');
    });

    await t.test('missing PROCESSING authority: with no drain flag, the legacy processing claim stays refused on this stack', () => {
      // Distinct from the proposal refusal above: the attestation is valid here, and only the checkout-drain authority that the
      // legacy *_with_drain processing path requires is absent. The served worker never takes that path (it always has the
      // pending/completion route), so this stack keeps it closed rather than manufacturing it.
      const a = person();
      sql(`INSERT INTO user_profiles(id) VALUES('${a.user}') ON CONFLICT DO NOTHING`);
      const context = JSON.stringify(grant.closureManifest.scope.context);
      const claim = spawnSync(bin.psql, [...base, '-U', 'stack_postgres', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c',
        `SET ROLE service_role; SELECT * FROM claim_account_closure_token_with_drain('${a.user}','${a.hash}','${grant.attestationId}'::uuid,0,'${grant.record.bindingDigest}',$c$${context}$c$::jsonb)`],
        {env, encoding: 'utf8', timeout: 10000});
      assert.notEqual(claim.status, 0);
      assert.match(claim.stderr, /deletion not enabled for this attestation/);
      assert.equal(sql('SELECT checkout_workers_drained::text FROM account_billing_coordination'), 'false');
    });

    await t.test('the stack login cannot enable completion by hand-waving the seed: a re-run is refused and rolls back', () => {
      const r = runSeed(buildDeletionGrant({projectId: 'billing-local-stack-46100000000-2', candidateSha: 'a'.repeat(40), releaseRef: '46100000000-2'}).seedSql);
      assert.notEqual(r.status, 0);
      assert.match(proposalRefusal(r.stderr).message, new RegExp(`^${REFUSAL.proposal}:`));
      assert.equal(sql('SELECT count(*) FROM account_completion_activations'), '1');
      assert.equal(sql('SELECT count(*) FROM account_closure_drain_attestations'), '1');
    });
  } finally {
    if (started) { try { execFileSync(bin.pg_ctl, ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8'}); } catch { /* reported by the test */ } }
    rmSync(root, {recursive: true, force: true});
  }
});
