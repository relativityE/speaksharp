// Native, owned disposable PostgreSQL. No hosted database, provider, or model calls.
// w7-time §1b (nightly audit Dec 23): two legs of ONE nightly run tear down at the same time against the ACTUAL save-journal
// SQL (20261119200000) and the SHARED live cleanup (tests/live/helpers/runOwnedCleanup.ts cleanupRunOwnedAccount). Both legs
// share the run binding; each leg's teardown ends with the run-wide sweep. Leg B's sweep lands between leg A's Auth deletion and
// A's own journal delete, so the database refuses A's delete with 42501. the PM's ruling, option 1 narrowly: that refusal is done
// ONLY via journalDenialSettledVerdict (this run/leg/owner/claim's deletion proven, residue zero, a fresh owner-bound zero
// readback after the denial). A wrong-owner readback and a nonzero journal stay FAIL. CB (PM, on RF-0001): each wrapper binds the
// secret it is handed to the claim its proof names BEFORE any delete call; a wrong secret makes no delete and never PASSes, on the
// real SQL. RC (PM, on the harness author's unit-model check): the interrupted-run RECOVERY and the CANARY never take that acceptance. Driven
// here through their real code (recoverInterruptedRuns, cleanupRunOwnedAccount with `recovery`, the canary lane's sweep, orphan
// finish and in-run cleanup) into the same real 42501 by the same interleavings the ordinary teardown accepts: each still fails
// closed (throws, FAILED / failed / cleanup-unproven), prints no acceptance line, and its paired control shows the identical
// interleaving IS accepted with the ordinary teardown's option.
//
// Run: node --import tsx --test tests/db/save-journal-run-sweep-race-realpg.test.mjs
// (tsx loads the TypeScript cleanup helper; the database part needs only an installed initdb/pg_ctl/psql.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { delimiter, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { tsImport } from 'tsx/esm/api';
import { completionBootstrap } from './account-completion-fixture.mjs';

const journal = 'backend/supabase/migrations/20261020230653_account_pending_completion_journal_1643.sql';
const abandonment = 'backend/supabase/migrations/20261112133000_recording_start_abandonment_1643.sql';
const candidate = 'backend/supabase/migrations/20261119200000_deleted_account_save_journal_cleanup_1643.sql';
const helper = 'tests/live/helpers/runOwnedCleanup.ts';
const verdictHelper = 'tests/live/helpers/saveJournalDenialVerdict.ts';
const CLAIM_FN = 'claim_account_save_journal_cleanup_v1';
const DELETE_FN = 'delete_deleted_account_save_journal_v1';
const COUNT_FN = 'count_account_save_journal_v1';
const RUN_RESUME_FN = 'resume_run_account_save_journal_cleanups_v1';
const RUNS_FN = 'list_unfinished_account_save_journal_cleanup_runs_v1';
const CLAIMS = 'account_save_journal_cleanup_claims';
const scope = 'a'.repeat(64);
const service = text => `SET ROLE service_role; ${text}`;
const as = (a, text) => `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${a.user}',false); ${text}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const lit = v => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
// One nightly run (the binding every leg of it shares), and another attempt of the same run (another owner).
const RUN = { repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
  runId: '51100986170', runAttempt: '1', role: 'rwt-journey' };
const RUN_RETRY = { ...RUN, runAttempt: '2' };

test('run-wide save-journal sweep race: two legs of one run, real SQL, real shared cleanup; 42501 settles only via the verdict', async t => {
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
  const { cleanupRunOwnedAccount, cleanupFailureStep, claimSaveJournalCleanup, clearDeletedAccountSaveJournal, clearOwnDeletedAccountSaveJournal,
    newSaveJournalSecret, readFreshSaveJournalCount, saveJournalClaimId, RESIDUE_CHECKS } = await tsImport(`../../${helper}`, import.meta.url);
  const { journalDenialSettledVerdict, canonicalRunKey } = await tsImport(`../../${verdictHelper}`, import.meta.url);
  const { readSaveJournalInventory, finishRunSaveJournalCleanups, clearSweptDeletedAccountSaveJournal } = await tsImport(`../../${helper}`, import.meta.url);
  const { sweepDenialSettledVerdict } = await tsImport('../../tests/live/helpers/saveJournalSweepDenialVerdict.ts', import.meta.url);
  const { inventoryNightlyRun } = await tsImport('../../tests/live/helpers/rwtNightlyRunInventory.ts', import.meta.url);
  // RC: the two callers that must NOT accept a 42501: the interrupted-run recovery and the canary (lane + its cleanup adapter).
  const { recoverInterruptedRuns, recoveryDeleteAck, recoveryReportLine, MIN_AGE_MS } = await tsImport('../../tests/live/helpers/rwtInterruptedRunRecovery.ts', import.meta.url);
  const { canaryCleanup } = await tsImport('../../scripts/lib/canaryCleanupAdapter.ts', import.meta.url);
  const { canaryClaimBinding, cleanupLane, guardAdminForBinding, sweepSaveJournalRuns } = await import('../../scripts/lib/canaryRunOwnedLane.mjs');
  const { currentCanaryBinding } = await import('../../scripts/lib/canaryRunOwnedAccount.mjs');

  const root = mkdtempSync(join(tmpdir(), 'save-journal-sweep-race-'));
  const data = join(root, 'data'), socket = join(root, 'socket'); mkdirSync(socket);
  // Only this owned socket: every inherited PG* setting (a remote URL, a password) is dropped.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG') && k !== 'DATABASE_URL' && !k.startsWith('SUPABASE_'))),
    PGHOST: socket, PGPORT: '5432', PGUSER: 'save_journal_race_admin', PGDATABASE: 'postgres' };
  const args = ['-h', socket, '-p', '5432', '-U', env.PGUSER, '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
  const sql = text => (text.length > 64_000
    ? execFileSync(bin.psql, [...args, '-1', '-f', '-'], { env, encoding: 'utf8', timeout: 60000, input: text, stdio: ['pipe', 'pipe', 'pipe'] })
    : execFileSync(bin.psql, [...args, '-c', text], { env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] })).trim();
  const json = text => { const value = sql(text).split('\n').at(-1); return value ? JSON.parse(value) : null; };
  const receipts = []; let started = false, index = 0;
  const journalRows = a => Number(sql(`SELECT count(*) FROM account_save_obligations WHERE user_id='${a.user}'`));
  const claimRows = a => Number(sql(`SELECT count(*) FROM ${CLAIMS} WHERE user_id='${a.user}'`));
  const authExists = a => sql(`SELECT EXISTS(SELECT 1 FROM auth.users WHERE id='${a.user}')`) === 't';
  const fnCall = (fn, p) => `SELECT public.${fn}(${Object.entries(p).map(([k, v]) =>
    `${k}=>${k === 'p_run_binding' ? (v === null ? 'NULL::jsonb' : `${lit(JSON.stringify(v))}::jsonb`) : k === 'p_user_id' ? (v === null ? 'NULL::uuid' : `${lit(v)}::uuid`)
      : k === 'p_min_age_seconds' ? `${Number(v)}::integer` : `${lit(v)}::text`}`).join(',')})`;

  /** The service_role rpc port (PostgREST's role for the service key); database errors are returned like supabase-js does. */
  const denials = [];
  const serviceRpc = { rpc(fn, params) {
    const jsonValued = fn === RUN_RESUME_FN || fn === RUNS_FN;
    assert.ok(/^[a-z_0-9]+$/.test(fn) && (jsonValued || UUID.test(String(params.p_user_id))), 'rpc adapter only forwards a plain function name and a uuid');
    try {
      if (jsonValued) return Promise.resolve({ data: JSON.parse(sql(service(`${fnCall(fn, params)}::text`))), error: null });
      const value = sql(service(fnCall(fn, params)));
      return Promise.resolve({ data: value === '' ? null : Number(value), error: null });
    } catch (e) {
      const stderr = String(e.stderr ?? e.message);
      const code = /permission denied|not claimed by this run|not owned by this run|not run-owned/.test(stderr) ? '42501'
        : /does not exist/.test(stderr) ? '42883' : /account not found|no cleanup claim/.test(stderr) ? 'P0002' : /too many/.test(stderr) ? '54000'
        : /run binding required/.test(stderr) ? '22004' : /secret required/.test(stderr) ? '22023' : '55000';
      if (fn === DELETE_FN) denials.push({ user: params.p_user_id, code, stderr: /not claimed by this run/.test(stderr) ? 'not claimed by this run' : 'other' });
      return Promise.resolve({ data: null, error: { code, message: stderr } });
    }
  } };

  /** A run-owned nightly leg's account, bound to `binding` as the service role writes app_metadata.ct_run. */
  function seed(label, binding = RUN) {
    const suffix = String(++index).padStart(12, '0');
    const a = { user: `c9510000-0000-4000-8000-${suffix}`, email: `rwt-journey-${label}-17980000${suffix.slice(-5)}-${binding.runId}@example.test`, n: 0 };
    sql(`INSERT INTO auth.users(id,email,email_confirmed_at,raw_app_meta_data) VALUES('${a.user}',${lit(a.email)},now(),
        ${lit(JSON.stringify({ provider: 'email', providers: ['email'], ct_run: binding }))}::jsonb);
      UPDATE user_profiles SET subscription_status='pro' WHERE id='${a.user}';`);
    return a;
  }
  /** One saved take through the product RPCs (Start lease, take row, Stop + save, lease released): one finished journal row. */
  function savedTake(a) {
    const lease = `c952${String(++a.n).padStart(4, '0')}-0000-4000-8000-${a.user.slice(-12)}`;
    assert.equal(json(as(a, `SELECT acquire_recording_lease('${lease}','synthetic',false)`)).acquired, true);
    const id = json(as(a, `SELECT create_session_and_update_usage('{"title":"synthetic","duration":0,"lease_id":"${lease}"}'::jsonb,'private')`)).new_session.id;
    assert.equal(json(as(a, `SELECT complete_session_v2('${id}','completed',30,NULL,'{"kind":"synthetic-control"}'::jsonb,3,70,6,'{}'::jsonb,'{}'::jsonb,'saved synthetic take')`)).success, true);
    assert.equal(json(as(a, `SELECT release_recording_lease('${lease}')`)).released, true);
    return lease;
  }

  // GITHUB_SHA / GITHUB_REF: the recovery's authority reads them (RC); actAs clears them and restoreEnv puts them back.
const RUN_ENV = ['GITHUB_ACTIONS', 'GITHUB_REPOSITORY', 'GITHUB_WORKFLOW_REF', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SHA', 'GITHUB_REF'];
  const savedEnv = Object.fromEntries(RUN_ENV.map(k => [k, process.env[k]]));
  const actAs = b => { for (const k of RUN_ENV) delete process.env[k];
    Object.assign(process.env, { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: b.repository, GITHUB_WORKFLOW_REF: b.workflow, GITHUB_RUN_ID: b.runId, GITHUB_RUN_ATTEMPT: b.runAttempt }); };
  const restoreEnv = () => { for (const k of RUN_ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } };
  const tableExists = table => sql(`SELECT to_regclass('public.${table}') IS NOT NULL`) === 't';
  const outsideFixture = new Set();
  /**
   * One leg's service-role admin client over THIS cluster (each leg is its own process in the nightly; here each gets its own
   * port object). Auth reads and deletion are real auth.users rows (the deletion fires the real save-obligation guard), the
   * save-journal functions are the real service_role functions, every residue readback reads the real table (tables this
   * fixture does not create answer a counted 0 and are named in the receipts). `afterDelete` runs right after this leg's Auth
   * deletion: the interleaving point.
   */
  const legAdmin = ({ afterDelete, afterRpc } = {}) => {
    const steps = [];
    const count = (table, column, value) => {
      if (!tableExists(table)) { outsideFixture.add(table); return { count: 0, error: null }; }
      return { count: Number(sql(`SELECT count(*) FROM public.${table} WHERE ${column}=${lit(value)}`)), error: null };
    };
    return {
      steps,
      auth: { admin: {
        getUserById: async uid => {
          const row = sql(`SELECT json_build_object('id',id,'email',email,'app_metadata',coalesce(raw_app_meta_data,'{}'::jsonb))::text FROM auth.users WHERE id=${lit(uid)}`);
          return row ? { data: { user: JSON.parse(row) }, error: null } : { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } };
        },
        deleteUser: async uid => {
          try { sql(`DELETE FROM auth.users WHERE id=${lit(uid)}`); } catch { return { error: { message: 'Database error deleting user' } }; }
          steps.push('deleteUser');
          if (afterDelete) await afterDelete();
          return { error: null };
        },
        listUsers: async () => { throw new Error('not used: the uid is known'); },
      } },
      from: table => ({
        select: (columns, opts) => ({ eq: async (column, value) => {
          if (opts?.head) return count(table, column, value);
          if (!tableExists(table)) { outsideFixture.add(table); return { data: [], error: null }; }
          const rows = sql(`SELECT coalesce(json_agg(json_build_object(${columns.split(',').map(c => `'${c}',${c}`).join(',')})),'[]')::text
            FROM public.${table} WHERE ${column}=${lit(value)}`);
          return { data: JSON.parse(rows), error: null };
        } }),
        delete: () => ({ eq: async (column, value) => {
          if (tableExists(table)) sql(`DELETE FROM public.${table} WHERE ${column}=${lit(value)}`); else outsideFixture.add(table);
          steps.push(`pre_delete:${table}`); return { error: null };
        } }),
      }),
      // `afterRpc(fn, answer)` runs right after an rpc's answer came back (the sweep's interleaving point) and may replace it.
      rpc: async (fn, a) => { steps.push(fn); const answer = await serviceRpc.rpc(fn, a); return (afterRpc && (await afterRpc(fn, answer))) || answer; },
    };
  };
  const cleanup = (admin, a) => cleanupRunOwnedAccount({ admin, capturedUid: a.user, createdEmail: a.email, runOwnedPrefix: 'rwt-journey-' });
  /** Capture the content-free log lines a cleanup prints. */
  const capture = async fn => { const lines = [], con = globalThis.console, log = con.log; con.log = (...x) => { lines.push(x.join(' ')); };
    try { return { value: await fn().then(v => ({ ok: v }), e => ({ err: e })), lines }; } finally { con.log = log; } };
  const VERDICT = `RUN_OWNED_CLEANUP cleanup_verified residue=0 tables_verified=${RESIDUE_CHECKS.length + 2}`;
  // The acceptance lines name no sweep: the denial is accepted on a proven scope and a zero readback, and the final exact-run
  // inventory (exactRunGate below) still decides whether a claim of the run is outstanding.
  const OWN_DENIAL = 'RUN_SAVE_JOURNAL_DENIAL denial accepted: proven scope, zero readback';
  const SWEEP_DENIAL = 'RUN_SAVE_JOURNAL_SWEEP_DENIAL denial accepted: proven scope, zero readback';
  const cleanupLines = r => r.lines.filter(l => /^RUN_(OWNED_CLEANUP|SAVE_JOURNAL_)/.test(l));
  /**
   * The final exact-run gate (SW, PM: "a zero journal does not prove the claim is gone"). Two reads of the same real inventory
   * function: the shared reader (readSaveJournalInventory, which rwtNightlyLegRecovery also uses), summed over exactly this run's
   * binding; and the nightly run inventory's own journal source (inventoryNightlyRun, a test target naming this run). Fences and
   * spend do not exist in this fixture (answered as absent), so that report is never CLEARED here; only its journal source is read.
   */
  const target = { slot: '2026-12-16T03:00:00Z', runId: RUN.runId, attempt: 1, sourceSha: 'f'.repeat(40), servedSha: 'f'.repeat(40), manual: true };
  const gateAdmin = { auth: { admin: { listUsers: async () => ({ data: null, error: { code: 'not_in_fixture', message: 'x' } }) } },
    rpc: async (fn, p) => (fn === RUNS_FN ? serviceRpc.rpc(fn, p) : { data: null, error: { code: 'PGRST202', message: 'absent in fixture' } }),
    from: () => { throw new Error('not in fixture'); } };
  const exactRunGate = async () => {
    const shared = await readSaveJournalInventory(serviceRpc, 0);
    assert.equal(shared.status, 'ok');
    const runClaims = shared.inventory.runs.filter(r => canonicalRunKey(r.binding) === canonicalRunKey(RUN)).reduce((n, r) => n + r.claims, 0);
    const report = await inventoryNightlyRun({ admin: gateAdmin, target, surfaces: [],
      claim: { schema: 'speaksharp-nightly-claim/v1', slot: target.slot, runId: target.runId, attempt: 1, sourceSha: target.sourceSha, servedSha: target.servedSha } });
    return { runClaims, journalSource: report.sources.journal, unbound: shared.inventory.unbound };
  };

  try {
    execFileSync(bin.initdb, ['-D', data, '-U', env.PGUSER, '-A', 'trust', '--no-locale', '--encoding=UTF8'], { encoding: 'utf8' });
    execFileSync(bin.pg_ctl, ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start', '-o',
      `-F -k ${socket} -h '' -p 5432 -c max_connections=12 -c shared_buffers=16MB`], { encoding: 'utf8' });
    started = true; assert.equal(sql("SELECT current_setting('data_directory')"), data);
    sql(completionBootstrap());
    sql('ALTER TABLE auth.users ADD COLUMN raw_app_meta_data jsonb');
    sql(readFileSync(journal, 'utf8'));
    sql(readFileSync(abandonment, 'utf8'));
    sql(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
    sql(readFileSync(candidate, 'utf8'));
    actAs(RUN);

    await t.test('CONTROL (serial, today\'s ordinary chain): leg A then leg B, both verified, no denial', async () => {
      const a = seed('j4-a'), b = seed('j4-b');
      savedTake(a); savedTake(a); savedTake(b);
      const legA = legAdmin(), legB = legAdmin();
      const r = await capture(async () => { await cleanup(legA, a); await cleanup(legB, b); });
      assert.equal(r.value.err, undefined, String(r.value.err?.message));
      assert.deepEqual(r.lines.filter(l => /^RUN_(OWNED_CLEANUP|SAVE_JOURNAL_DENIAL)/.test(l)), [VERDICT, VERDICT]);
      assert.deepEqual([journalRows(a), journalRows(b), claimRows(a), claimRows(b)], [0, 0, 0, 0]);
      receipts.push({ case: 'serial_control', denials: 0 });
    });

    await t.test('PRIOR CODE (the defect on the real SQL): after a sibling\'s sweep, the pre-fix journal step is refused 42501 although nothing is left', async () => {
      const a = seed('j5-a'), b = seed('j5-b');
      savedTake(a); savedTake(a); savedTake(b);
      // Leg A's ordinary order up to its own journal delete: claim while the account exists, then the Auth deletion.
      const secretA = newSaveJournalSecret();
      await claimSaveJournalCleanup(serviceRpc, a.user, RUN, secretA);
      sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
      // Leg B's whole teardown lands here; its run-wide sweep re-keys and finishes A's claim.
      const rb = await capture(() => cleanup(legAdmin(), b));
      assert.equal(rb.value.ok, b.user, String(rb.value.err?.message));
      assert.ok(rb.lines.includes('RUN_SAVE_JOURNAL_SWEEP finished=1'), 'B\'s sweep finished A\'s journal');
      assert.deepEqual([journalRows(a), claimRows(a)], [0, 0]);
      // A's journal step as it was before the fix: refused by the database, so A's cleanup failed closed (its lane and J6 stop).
      denials.length = 0;
      await assert.rejects(() => clearDeletedAccountSaveJournal(serviceRpc, a.user, secretA),
        e => cleanupFailureStep(e) === 'save_journal_delete:account_save_obligations' && /: 42501$/.test(e.message));
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
      receipts.push({ case: 'prior_code_defect', aRowsLeft: 0, aClaimLeft: 0, priorStep: 'save_journal_delete', code: '42501' });
    });

    await t.test('RACE (PASS-after): B\'s whole teardown runs between A\'s Auth deletion and A\'s journal delete; A settles 42501 via a fresh zero readback', async () => {
      const a = seed('j7-a'), b = seed('j7-b');
      savedTake(a); savedTake(a); savedTake(b);
      const legB = legAdmin();
      let bResult;
      const legA = legAdmin({ afterDelete: async () => { bResult = await capture(() => cleanup(legB, b)); } });
      denials.length = 0;
      const ra = await capture(() => cleanup(legA, a));
      assert.equal(ra.value.ok, a.user, String(ra.value.err?.message));
      assert.equal(bResult.value.ok, b.user, String(bResult.value.err?.message));
      // The interleaving really happened on the real SQL: B's sweep finished A, and the database refused A's own delete with 42501.
      assert.ok(bResult.lines.includes('RUN_SAVE_JOURNAL_SWEEP finished=1'));
      assert.deepEqual(legB.steps, [CLAIM_FN, 'pre_delete:trial_entitlements', 'deleteUser', DELETE_FN, COUNT_FN, RUN_RESUME_FN, DELETE_FN, COUNT_FN]);
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
      // A: its own delete refused, ONE owner-bound readback after the refusal, then its own (empty) sweep.
      assert.deepEqual(legA.steps, [CLAIM_FN, 'pre_delete:trial_entitlements', 'deleteUser', DELETE_FN, COUNT_FN, RUN_RESUME_FN]);
      assert.deepEqual(ra.lines.filter(l => /^RUN_(OWNED_CLEANUP|SAVE_JOURNAL_DENIAL)/.test(l)), [OWN_DENIAL, VERDICT]);
      assert.deepEqual(bResult.lines.filter(l => /^RUN_OWNED_CLEANUP/.test(l)), [VERDICT]);
      assert.ok(![...ra.lines, ...bResult.lines].some(l => l.includes(a.user) || l.includes(a.email) || l.includes(b.user)), 'no uid or address in the log');
      // Nothing is left of either leg: accounts, finished journal rows and claims.
      assert.deepEqual([authExists(a), authExists(b), journalRows(a), journalRows(b), claimRows(a), claimRows(b)], [false, false, 0, 0, 0, 0]);
      receipts.push({ case: 'race_denial_accepted_by_verdict', aDenial: '42501', aReadback: 0, bVerified: true, aVerified: true, rowsLeft: 0, claimsLeft: 0,
        residueTablesOutsideFixture: [...outsideFixture].sort() });
    });

    await t.test('NEGATIVE (nonzero): a sibling re-keyed A\'s claim mid-sweep and has not finished; A\'s 42501 with rows left FAILS, no verdict line', async () => {
      const a = seed('j8-a');
      savedTake(a); savedTake(a);
      let siblingSecret;
      const legA = legAdmin({ afterDelete: async () => {
        // A sibling leg's sweep, stopped between its re-key and its delete (the real resume-by-run function, this run's binding).
        siblingSecret = newSaveJournalSecret();
        const answer = JSON.parse(sql(service(`${fnCall(RUN_RESUME_FN, { p_run_binding: RUN, p_token: siblingSecret })}::text`)));
        assert.deepEqual(answer, { count: 1, ids: [a.user] });
      } });
      const ra = await capture(() => cleanup(legA, a));
      assert.ok(ra.value.err, 'A must fail closed');
      assert.equal(cleanupFailureStep(ra.value.err), 'save_journal_delete:account_save_obligations');
      assert.equal(ra.value.err.message, 'cleanup account_save_obligations delete failed (fail closed): 42501 fail=journal_nonzero');
      assert.deepEqual(ra.lines.filter(l => /^RUN_(OWNED_CLEANUP|SAVE_JOURNAL_DENIAL)/.test(l)), []);
      assert.deepEqual(legA.steps.slice(-2), [DELETE_FN, COUNT_FN], 'stopped at the readback: no sweep after a failed cleanup');
      assert.deepEqual([journalRows(a), claimRows(a)], [2, 1], 'nothing was deleted by A');
      // The sibling finishes its own sweep with its secret; then nothing is left.
      await clearDeletedAccountSaveJournal(serviceRpc, a.user, siblingSecret);
      assert.deepEqual([journalRows(a), claimRows(a)], [0, 0]);
      receipts.push({ case: 'nonzero_fails', aRows: 2, verdict: 'FAIL', reason: 'journal_nonzero' });
    });

    await t.test('NEGATIVE (wrong owner / wrong run) on real inputs: the same real 42501 with a readback of another owner or bound to another run FAILS', async () => {
      const a = seed('j9-a'), b = seed('j9-b'), c = seed('j9-c');
      savedTake(a); savedTake(b); savedTake(c);
      const secretA = newSaveJournalSecret();
      await claimSaveJournalCleanup(serviceRpc, a.user, RUN, secretA);
      sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
      const deletion = { run: canonicalRunKey(RUN), leg: a.email, ownerId: a.user, claimId: saveJournalClaimId(secretA), provenAt: performance.timeOrigin + performance.now() };
      const residue = { run: deletion.run, leg: a.email, ownerId: a.user, count: 0, readAt: performance.timeOrigin + performance.now() };
      const rb = await capture(() => cleanup(legAdmin(), b));                       // B's sweep finishes A
      assert.equal(rb.value.ok, b.user, String(rb.value.err?.message));
      const { error } = await serviceRpc.rpc(DELETE_FN, { p_user_id: a.user, p_token: secretA });
      const denial = { code: error?.code, at: performance.timeOrigin + performance.now() };
      assert.equal(denial.code, '42501');
      const expected = { run: deletion.run, leg: a.email, ownerId: a.user, claimId: deletion.claimId };
      const v = (readback, presentedClaimId = saveJournalClaimId(secretA)) => journalDenialSettledVerdict({ denial, expected, deletion, residue, readback, presentedClaimId });
      // Bound right: the real zero readback of A after the denial, on the denial of A's own presented secret, is accepted.
      const ownReadback = await readFreshSaveJournalCount(serviceRpc, a.user, deletion.run);
      assert.deepEqual(v(ownReadback), { verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' });
      // CB: the same real denial and readback, but the presented secret names another claim (or none): never PASS.
      assert.deepEqual(v(ownReadback, saveJournalClaimId(newSaveJournalSecret())), { verdict: 'FAIL', reason: 'wrong_claim' });
      assert.deepEqual(v(ownReadback, null), { verdict: 'HOLD', reason: 'claim_digest_unknown' });
      // Another owner's real readback (C is live, with one row) is never A's proof; nor a zero one of another (deleted) owner (B).
      assert.deepEqual(v(await readFreshSaveJournalCount(serviceRpc, c.user, deletion.run)), { verdict: 'FAIL', reason: 'wrong_owner' });
      assert.deepEqual(v(await readFreshSaveJournalCount(serviceRpc, b.user, deletion.run)), { verdict: 'FAIL', reason: 'wrong_owner' });
      assert.equal(Number(sql(service(`SELECT ${COUNT_FN}('${b.user}')`))), 0);
      // A's real readback bound to another attempt of the run is wrong scope too.
      assert.deepEqual(v(await readFreshSaveJournalCount(serviceRpc, a.user, canonicalRunKey(RUN_RETRY))), { verdict: 'FAIL', reason: 'wrong_run' });
      // A readback taken BEFORE the denial is stale, whatever it says.
      const early = { status: 'read', run: deletion.run, ownerId: a.user, count: 0, readAt: denial.at - 1 };
      assert.deepEqual(v(early), { verdict: 'HOLD', reason: 'readback_stale' });
      // Tidy the live account C through the ordinary cleanup.
      await capture(() => cleanup(legAdmin(), c));
      assert.deepEqual([journalRows(a), journalRows(b), journalRows(c)], [0, 0, 0]);
      receipts.push({ case: 'wrong_owner_and_run_fail', realDenial: '42501', wrongOwner: 'FAIL', wrongRun: 'FAIL', stale: 'HOLD', boundRight: 'PASS' });
    });

    await t.test('NEGATIVE (wrong leg / wrong claim / residue present / other code) through the WIRED journal step on a real 42501', async () => {
      // The step the ordinary teardown calls (clearOwnDeletedAccountSaveJournal), on the real delete function and the real count
      // readback; only the proof this cleanup holds is varied. Each refusal must throw the same save_journal_delete step, name its
      // closed reason, delete nothing and stop at the readback (no sweep).
      const a = seed('j10-a'), b = seed('j10-b');
      savedTake(a); savedTake(b);
      const secretA = newSaveJournalSecret();
      await claimSaveJournalCleanup(serviceRpc, a.user, RUN, secretA);
      const run = canonicalRunKey(RUN), now = () => performance.timeOrigin + performance.now();
      const scope = { run, leg: a.email, ownerId: a.user, claimId: saveJournalClaimId(secretA) };
      const proofOf = (o = {}) => { const provenAt = now();
        return { scope, deletion: { ...scope, provenAt, ...o.deletion }, residue: { run, leg: a.email, ownerId: a.user, count: 0, readAt: now(), ...o.residue } }; };
      const steps = [];
      const port = { rpc: async (fn, p) => { steps.push(fn); return serviceRpc.rpc(fn, p); } };
      // Another code (the account still exists: 55000) throws exactly as before: no verdict, no readback.
      await assert.rejects(() => clearOwnDeletedAccountSaveJournal(port, proofOf(), secretA),
        e => e.message === 'cleanup account_save_obligations delete failed (fail closed): 55000' && cleanupFailureStep(e) === 'save_journal_delete:account_save_obligations');
      assert.deepEqual(steps.splice(0), [DELETE_FN]);
      sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
      const rb = await capture(() => cleanup(legAdmin(), b));                       // B's sweep re-keys and finishes A
      assert.equal(rb.value.ok, b.user, String(rb.value.err?.message));
      assert.ok(rb.lines.includes('RUN_SAVE_JOURNAL_SWEEP finished=1'));
      // CB: a proof whose deletion names another claim than the secret presented is refused BEFORE the delete (no rpc at all).
      denials.length = 0;
      const wrongClaim = await capture(() => clearOwnDeletedAccountSaveJournal(port, proofOf({ deletion: { claimId: saveJournalClaimId(newSaveJournalSecret()) } }), secretA));
      assert.equal(wrongClaim.value.err?.message, 'cleanup account_save_obligations delete failed (fail closed): claim fail=wrong_claim');
      assert.equal(cleanupFailureStep(wrongClaim.value.err), 'save_journal_delete:account_save_obligations');
      assert.deepEqual([denials, steps.splice(0), wrongClaim.lines], [[], [], []]);
      const refusals = [
        ['wrong_leg', proofOf({ deletion: { leg: 'rwt-journey-j10-z-1798000099999-51100986170@example.test' } })],
        ['residue_present', proofOf({ residue: { count: 1 } })],
      ];
      for (const [reason, proof] of refusals) {
        denials.length = 0;
        const r = await capture(() => clearOwnDeletedAccountSaveJournal(port, proof, secretA));
        assert.equal(r.value.err?.message, `cleanup account_save_obligations delete failed (fail closed): 42501 fail=${reason}`, reason);
        assert.equal(cleanupFailureStep(r.value.err), 'save_journal_delete:account_save_obligations', reason);
        assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }], reason);
        assert.deepEqual(steps.splice(0), [DELETE_FN, COUNT_FN], reason);
        assert.deepEqual(r.lines, [], reason);
      }
      // Control on the same real refusal: this cleanup's own, unaltered proof settles it.
      const ok = await capture(() => clearOwnDeletedAccountSaveJournal(port, proofOf(), secretA));
      assert.equal(ok.value.err, undefined, String(ok.value.err?.message));
      assert.deepEqual(ok.lines, [OWN_DENIAL]);
      assert.deepEqual([journalRows(a), claimRows(a), journalRows(b), claimRows(b)], [0, 0, 0, 0]);
      receipts.push({ case: 'wired_step_refusals', realDenial: '42501', wrongLeg: 'FAIL', wrongClaim: 'FAIL before delete', residuePresent: 'FAIL', otherCode: '55000 unchanged', ownProof: 'PASS' });
    });

    await t.test('NEGATIVE (another attempt\'s sweep): attempt 2 of the same run never re-keys attempt 1\'s claims; A finishes the ordinary way', async () => {
      const a = seed('j6-a');
      savedTake(a);
      const legA = legAdmin({ afterDelete: async () => {
        const answer = JSON.parse(sql(service(`${fnCall(RUN_RESUME_FN, { p_run_binding: RUN_RETRY, p_token: newSaveJournalSecret() })}::text`)));
        assert.deepEqual(answer, { count: 0, ids: [] });
      } });
      denials.length = 0;
      const ra = await capture(() => cleanup(legA, a));
      assert.equal(ra.value.ok, a.user, String(ra.value.err?.message));
      assert.deepEqual(denials, []);
      assert.deepEqual(ra.lines.filter(l => /^RUN_(OWNED_CLEANUP|SAVE_JOURNAL_DENIAL)/.test(l)), [VERDICT]);
      assert.deepEqual([journalRows(a), claimRows(a)], [0, 0]);
    });

    /**
     * Fixture isolation for the three-leg cases: whatever a case leaves (a failing assertion stops it early), a fresh sweep of this
     * run finishes it afterwards, so one red case never shows up as another one's state. The assertions are all in the case body.
     */
    const isolated = body => async () => { try { await body(); } finally { await capture(() => finishRunSaveJournalCleanups(legAdmin(), RUN)); } };
    /** A leg that died after its Auth deletion and before its own journal delete: its claim (this run's binding) is a leftover. */
    const leftover = async (label, takes) => {
      const x = seed(label);
      for (let i = 0; i < takes; i++) savedTake(x);
      await claimSaveJournalCleanup(serviceRpc, x.user, RUN, newSaveJournalSecret());
      sql(`DELETE FROM auth.users WHERE id='${x.user}'`);
      return x;
    };
    /** A sibling's sweep stopped right after its re-key (the real resume-by-run function, this run's binding, its own secret). */
    const siblingRekey = () => { const secret = newSaveJournalSecret();
      return { secret, answer: JSON.parse(sql(service(`${fnCall(RUN_RESUME_FN, { p_run_binding: RUN, p_token: secret })}::text`))) }; };

    await t.test('COLLISION (three legs, PASS-after): B\'s sweep re-keys A\'s leftover claim, C\'s whole teardown re-keys and finishes it, B\'s own sweep delete is then refused 42501', isolated(async () => {
      const a = seed('j11-a'), b = seed('j11-b'), c = seed('j11-c');
      savedTake(a); savedTake(a); savedTake(b); savedTake(c);
      // Leg A died after its Auth deletion and before its own journal delete: its claim (this run's binding) is a leftover.
      await claimSaveJournalCleanup(serviceRpc, a.user, RUN, newSaveJournalSecret());
      sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
      const legC = legAdmin();
      let cResult, bResume;
      const legB = legAdmin({ afterRpc: async (fn, answer) => {
        if (fn !== RUN_RESUME_FN || bResume) return undefined;
        bResume = answer.data;                                       // B's sweep re-keyed A ...
        cResult = await capture(() => cleanup(legC, c));             // ... then C's whole teardown runs; its sweep re-keys and finishes A
        return undefined;
      } });
      denials.length = 0;
      const rb = await capture(() => cleanup(legB, b));
      assert.deepEqual(bResume, { count: 1, ids: [a.user] });
      assert.equal(cResult.value.ok, c.user, String(cResult.value.err?.message));
      assert.deepEqual(cleanupLines(cResult), [VERDICT, 'RUN_SAVE_JOURNAL_SWEEP finished=1'], 'C finished A');
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }], 'B\'s sweep delete of A was refused');
      // Before the fix B threw `cleanup account_save_obligations delete failed (fail closed): 42501` here, after its own verdict line.
      assert.equal(rb.value.err?.message, undefined);
      assert.equal(rb.value.ok, b.user);
      assert.deepEqual(cleanupLines(rb), [VERDICT, SWEEP_DENIAL, 'RUN_SAVE_JOURNAL_SWEEP finished=1']);
      assert.deepEqual(legB.steps.slice(-3), [RUN_RESUME_FN, DELETE_FN, COUNT_FN], 'one owner-bound readback after the denial');
      assert.ok(![...rb.lines, ...cResult.lines].some(l => [a, b, c].some(x => l.includes(x.user) || l.includes(x.email))), 'no uid or address in the log');
      assert.deepEqual([a, b, c].flatMap(x => [authExists(x), journalRows(x), claimRows(x)]), [false, 0, 0, false, 0, 0, false, 0, 0]);
      // The final exact-run gate: no unfinished claim of this run.
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'three_leg_collision', bDenial: '42501', bVerified: true, cVerified: true, rowsLeft: 0, claimsLeft: 0, runClaims: 0 });
    }));

    await t.test('NEGATIVE (sibling re-keyed, not finished): B\'s sweep delete is refused 42501 with rows left: FAIL journal_nonzero, B fails closed', isolated(async () => {
      const a = await leftover('j12-a', 2), b = seed('j12-b');
      savedTake(b);
      let sibling;
      const legB = legAdmin({ afterRpc: async fn => { if (fn === RUN_RESUME_FN && !sibling) sibling = siblingRekey(); return undefined; } });
      denials.length = 0;
      const rb = await capture(() => cleanup(legB, b));
      assert.deepEqual(sibling.answer, { count: 1, ids: [a.user] }, 'the sibling re-keyed A after B did');
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.equal(rb.value.err?.message, 'cleanup account_save_obligations delete failed (fail closed): 42501 sweep_fail=journal_nonzero');
      assert.equal(cleanupFailureStep(rb.value.err), 'save_journal_delete:account_save_obligations');
      assert.deepEqual(cleanupLines(rb), [VERDICT], 'no sweep line, no settled line');
      assert.deepEqual(legB.steps.slice(-3), [RUN_RESUME_FN, DELETE_FN, COUNT_FN]);
      assert.deepEqual([journalRows(a), claimRows(a)], [2, 1], 'B deleted nothing of A');
      assert.deepEqual(await exactRunGate(), { runClaims: 1, journalSource: { state: 'read', count: 1 }, unbound: 0 });
      // The sibling finishes with its own secret; then nothing of the run is left.
      await clearDeletedAccountSaveJournal(serviceRpc, a.user, sibling.secret);
      assert.deepEqual([journalRows(a), claimRows(a), journalRows(b), claimRows(b)], [0, 0, 0, 0]);
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'sibling_rekeyed_unfinished', verdict: 'FAIL', reason: 'journal_nonzero', aRows: 2 });
    }));

    await t.test('CRASH AFTER RE-KEY (journal already 0): the sweep\'s verdict accepts it, the final exact-run inventory still counts the claim left behind', isolated(async () => {
      const a = await leftover('j13-a', 0), b = seed('j13-b');
      savedTake(b);
      let sibling;
      // The sibling re-keys A and dies before its delete. A has no journal rows, so a zero readback is all B can see.
      const legB = legAdmin({ afterRpc: async fn => { if (fn === RUN_RESUME_FN && !sibling) sibling = siblingRekey(); return undefined; } });
      const rb = await capture(() => cleanup(legB, b));
      assert.deepEqual(sibling.answer, { count: 1, ids: [a.user] });
      assert.equal(rb.value.ok, b.user, String(rb.value.err?.message));
      assert.deepEqual(cleanupLines(rb), [VERDICT, SWEEP_DENIAL, 'RUN_SAVE_JOURNAL_SWEEP finished=1']);
      assert.deepEqual([journalRows(a), claimRows(a)], [0, 1], 'a zero journal, and the claim row is still there');
      // The gate: both reads of the exact-run inventory count the unfinished claim, so the run is never CLEARED.
      assert.deepEqual(await exactRunGate(), { runClaims: 1, journalSource: { state: 'read', count: 1 }, unbound: 0 });
      // A later sweep of the same run finishes it the ordinary way; then the gate reads zero.
      const tidy = await capture(() => finishRunSaveJournalCleanups(legAdmin(), RUN));
      assert.equal(tidy.value.ok, 1, String(tidy.value.err?.message));
      assert.deepEqual([journalRows(a), claimRows(a)], [0, 0]);
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'crash_after_rekey_caught_by_inventory', sweepVerdict: 'PASS', claimLeft: 1, inventoryRunClaims: 1 });
    }));

    // A01 (PM, on set-claim-bind): `data?.user ?? null` read a malformed Auth "success" as not-found. With a ZERO journal that was
    // the whole proof a 42501 needed, so both wrappers accepted the denial on a deletion nobody proved. Only the recognized
    // not-found error or an explicit `data.user === null` proves it now (authUserGoneVerdict); a malformed or missing answer HOLDs.
    const MALFORMED_AUTH = [
      ['{data: undefined, error: null}', { data: undefined, error: null }],
      ['{data: {}, error: null}', { data: {}, error: null }],
      ['{data: {user: undefined}, error: null}', { data: { user: undefined }, error: null }],
      ['no answer (undefined)', undefined],
    ];
    /** This leg's Auth reads of `who` answer `answer` once `when()` holds (every other read stays the real auth.users row). */
    const malformedAuth = (leg, who, answer, when = () => true) => {
      const real = leg.auth.admin.getUserById;
      leg.auth.admin.getUserById = async uid => (uid === who.user && when() ? answer : real(uid));
      return leg;
    };

    await t.test('A01 NEGATIVE (sweep, real SQL): a sibling re-keys A and crashes (journal already 0); a malformed or missing Auth re-read of A never settles B\'s real 42501: HOLD deletion_unproven, the claim stays', isolated(async () => {
      const got = [];
      for (const [label, answer] of MALFORMED_AUTH) {
        const a = await leftover('j16-a', 0), b = seed('j16-b');
        savedTake(b);
        let sibling;
        const legB = malformedAuth(legAdmin({ afterRpc: async fn => { if (fn === RUN_RESUME_FN && !sibling) sibling = siblingRekey(); return undefined; } }), a, answer);
        denials.length = 0;
        const rb = await capture(() => cleanup(legB, b));
        assert.deepEqual(sibling.answer, { count: 1, ids: [a.user] });
        assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }], `${label}: the real 42501`);
        got.push([label, rb.value.err?.message ?? 'resolved', cleanupLines(rb), journalRows(a), claimRows(a), (await exactRunGate()).runClaims]);
        // Tidy: this run's next sweep finishes A the ordinary way (the claim was never lost).
        const tidy = await capture(() => finishRunSaveJournalCleanups(legAdmin(), RUN));
        assert.equal(tidy.value.ok, 1, String(tidy.value.err?.message));
      }
      // Before A01 every malformed case resolved here with [VERDICT, SWEEP_DENIAL, 'RUN_SAVE_JOURNAL_SWEEP finished=1'] (the claim left
      // behind); the missing answer already HOLDs (the destructure threw inside the try).
      assert.deepEqual(got, MALFORMED_AUTH.map(([label]) => [label,
        'cleanup account_save_obligations delete failed (fail closed): 42501 sweep_hold=deletion_unproven', [VERDICT], 0, 1, 1]));
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'a01_sweep_malformed_auth_holds', cases: MALFORMED_AUTH.length, verdict: 'HOLD', reason: 'deletion_unproven' });
    }));

    await t.test('A01 CONTROL (sweep, real SQL): the explicit {data: {user: null}, error: null} still proves the deletion; the same zero-journal 42501 is accepted', isolated(async () => {
      const a = await leftover('j17-a', 0), b = seed('j17-b');
      savedTake(b);
      let sibling;
      const legB = malformedAuth(legAdmin({ afterRpc: async fn => { if (fn === RUN_RESUME_FN && !sibling) sibling = siblingRekey(); return undefined; } }), a, { data: { user: null }, error: null });
      const rb = await capture(() => cleanup(legB, b));
      assert.equal(rb.value.ok, b.user, String(rb.value.err?.message));
      assert.deepEqual(cleanupLines(rb), [VERDICT, SWEEP_DENIAL, 'RUN_SAVE_JOURNAL_SWEEP finished=1']);
    }));

    await t.test('A01 NEGATIVE (own path, real SQL): B\'s whole teardown finishes A between A\'s Auth deletion and A\'s journal delete (journal 0); a malformed or missing post-delete re-read fails post_delete_verify, no journal delete, no acceptance', isolated(async () => {
      const got = [];
      for (const [label, answer] of MALFORMED_AUTH) {
        const a = seed('j18-a'), b = seed('j18-b');
        savedTake(a); savedTake(b);
        const legB = legAdmin();
        let bResult, deleted = false;
        const legA = malformedAuth(legAdmin({ afterDelete: async () => { deleted = true; bResult = await capture(() => cleanup(legB, b)); } }), a, answer, () => deleted);
        const ra = await capture(() => cleanup(legA, a));
        assert.equal(bResult.value.ok, b.user, String(bResult.value.err?.message));
        got.push([label, ra.value.err ? cleanupFailureStep(ra.value.err) : 'resolved', cleanupLines(ra), legA.steps, authExists(a), journalRows(a), claimRows(a)]);
      }
      // Before A01 the three malformed successes resolved with [OWN_DENIAL, VERDICT] after a real 42501 on A's own delete.
      assert.deepEqual(got, MALFORMED_AUTH.map(([label]) => [label, 'post_delete_verify', [], [CLAIM_FN, 'pre_delete:trial_entitlements', 'deleteUser'], false, 0, 0]));
      receipts.push({ case: 'a01_own_malformed_auth_fails_closed', cases: MALFORMED_AUTH.length, step: 'post_delete_verify' });
    }));

    await t.test('NEGATIVE (duplicate id in the resume answer) through the wired sweep: malformed, nothing deleted', isolated(async () => {
      const a = await leftover('j14-a', 1), b = seed('j14-b');
      savedTake(b);
      const legB = legAdmin({ afterRpc: async (fn, answer) => (fn === RUN_RESUME_FN && answer.data?.ids?.length === 1
        ? { data: { count: 2, ids: [answer.data.ids[0], answer.data.ids[0]] }, error: null } : undefined) });
      const rb = await capture(() => cleanup(legB, b));
      assert.equal(rb.value.err?.message, 'cleanup account_save_obligations sweep failed (fail closed): malformed');
      assert.deepEqual(legB.steps.slice(-1), [RUN_RESUME_FN], 'no delete after a malformed answer');
      assert.deepEqual([journalRows(a), claimRows(a)], [1, 1]);
      const tidy = await capture(() => finishRunSaveJournalCleanups(legAdmin(), RUN));
      assert.equal(tidy.value.ok, 1, String(tidy.value.err?.message));
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
    }));

    await t.test('NEGATIVE (foreign / duplicate id, wrong attempt or run, wrong owner, stale) on a real sweep 42501', isolated(async () => {
      const a = await leftover('j15-a', 1), z = await leftover('j15-z', 0);
      const now = () => performance.timeOrigin + performance.now();
      // B's sweep: the real resume answer for this run and attempt, then the real residue read of A.
      const secretB = newSaveJournalSecret();
      const answerB = JSON.parse(sql(service(`${fnCall(RUN_RESUME_FN, { p_run_binding: RUN, p_token: secretB })}::text`)));
      const authority = { binding: RUN, ids: answerB.ids, answeredAt: now(), claimId: saveJournalClaimId(secretB) };
      assert.deepEqual([...answerB.ids].sort(), [a.user, z.user].sort());
      const residue = { ownerId: a.user, count: Number(sql(`SELECT count(*) FROM public.sessions WHERE user_id='${a.user}'`)), readAt: now() };
      // A sibling re-keys and finishes both; B's own delete of A is then refused by the database.
      const sib = siblingRekey();
      await clearDeletedAccountSaveJournal(serviceRpc, a.user, sib.secret);
      await clearDeletedAccountSaveJournal(serviceRpc, z.user, sib.secret);
      const { error } = await serviceRpc.rpc(DELETE_FN, { p_user_id: a.user, p_token: secretB });
      const denial = { code: error?.code, at: now() };
      assert.equal(denial.code, '42501');
      const gone = (await legAdmin().auth.admin.getUserById(a.user)).error?.status === 404;
      assert.ok(gone);
      const deletion = { ownerId: a.user, provenAt: now() };
      const own = await readFreshSaveJournalCount(serviceRpc, a.user, canonicalRunKey(RUN));
      const target = { binding: RUN, ownerId: a.user };
      // The real answer of attempt 2's sweep of the same run (it re-keys nothing).
      const retryAnswer = JSON.parse(sql(service(`${fnCall(RUN_RESUME_FN, { p_run_binding: RUN_RETRY, p_token: newSaveJournalSecret() })}::text`)));
      assert.deepEqual(retryAnswer, { count: 0, ids: [] });
      const v = o => sweepDenialSettledVerdict({ denial, authority, target, deletion, residue, readback: own, presentedClaimId: saveJournalClaimId(secretB), ...o });
      const got = [
        ['own', v({})],
        ['foreign id (not in this sweep\'s answer)', v({ authority: { ...authority, ids: [z.user] } })],
        ['duplicate id', v({ authority: { ...authority, ids: [a.user, a.user] } })],
        ['attempt 2\'s real answer', v({ authority: { binding: RUN_RETRY, ids: retryAnswer.ids, answeredAt: authority.answeredAt, claimId: authority.claimId } })],
        ['another run', v({ authority: { ...authority, binding: { ...RUN, runId: '51100986171' } } })],
        ['readback bound to attempt 2', v({ readback: await readFreshSaveJournalCount(serviceRpc, a.user, canonicalRunKey(RUN_RETRY)) })],
        ['readback of another owner (z, real zero)', v({ readback: await readFreshSaveJournalCount(serviceRpc, z.user, canonicalRunKey(RUN)) })],
        ['readback before the denial', v({ readback: { ...own, readAt: denial.at - 1 } })],
        ['no deletion proof', v({ deletion: null })],
        ['no authority', v({ authority: null })],
        ['presented the sibling\'s secret (the claim it holds now)', v({ presentedClaimId: saveJournalClaimId(sib.secret) })],
        ['presented digest unknown', v({ presentedClaimId: null })],
        ['answer without its claim', v({ authority: { ...authority, claimId: undefined } })],
      ];
      assert.deepEqual(got, [
        ['own', { verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' }],
        ['foreign id (not in this sweep\'s answer)', { verdict: 'FAIL', reason: 'foreign_id' }],
        ['duplicate id', { verdict: 'FAIL', reason: 'duplicate_id' }],
        ['attempt 2\'s real answer', { verdict: 'FAIL', reason: 'wrong_attempt' }],
        ['another run', { verdict: 'FAIL', reason: 'wrong_run' }],
        ['readback bound to attempt 2', { verdict: 'FAIL', reason: 'wrong_run' }],
        ['readback of another owner (z, real zero)', { verdict: 'FAIL', reason: 'wrong_owner' }],
        ['readback before the denial', { verdict: 'HOLD', reason: 'readback_stale' }],
        ['no deletion proof', { verdict: 'HOLD', reason: 'deletion_unproven' }],
        ['no authority', { verdict: 'HOLD', reason: 'authority_missing' }],
        ['presented the sibling\'s secret (the claim it holds now)', { verdict: 'FAIL', reason: 'wrong_claim' }],
        ['presented digest unknown', { verdict: 'HOLD', reason: 'claim_digest_unknown' }],
        ['answer without its claim', { verdict: 'HOLD', reason: 'authority_claim_missing' }],
      ]);
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'sweep_denial_negatives_real', realDenial: '42501', own: 'PASS', foreign: 'FAIL', duplicate: 'FAIL', wrongAttempt: 'FAIL', wrongRun: 'FAIL' });
    }));

    await t.test('CB (own path, real SQL): a wrong secret at the wrapper makes no delete call and never PASSes; the claim stays, the right secret and this run\'s sweep finish it', isolated(async () => {
      // A's claim held by A's own secret, A gone from Auth, no sweep yet: the database refuses any other secret with 42501, and with
      // a zero journal (a0) a zero readback is all that refusal could be judged on. Before CB the wrapper sent the wrong secret, got
      // that 42501 and PASSed while a0's claim row stayed, or reached the delete and FAILed journal_nonzero (a2).
      const a0 = seed('j16-a0'), a2 = seed('j16-a2');
      savedTake(a2); savedTake(a2);
      const run = canonicalRunKey(RUN), now = () => performance.timeOrigin + performance.now();
      const secrets = new Map();
      for (const x of [a0, a2]) { secrets.set(x.user, newSaveJournalSecret()); await claimSaveJournalCleanup(serviceRpc, x.user, RUN, secrets.get(x.user)); }
      sql(`DELETE FROM auth.users WHERE id IN ('${a0.user}','${a2.user}')`);
      const proofOf = x => { const scope = { run, leg: x.email, ownerId: x.user, claimId: saveJournalClaimId(secrets.get(x.user)) };
        return { scope, deletion: { ...scope, provenAt: now() }, residue: { run, leg: x.email, ownerId: x.user, count: 0, readAt: now() } }; };
      const steps = [];
      const port = { rpc: async (fn, p) => { steps.push(fn); return serviceRpc.rpc(fn, p); } };
      for (const [x, rows] of [[a0, 0], [a2, 2]]) {
        denials.length = 0;
        const r = await capture(() => clearOwnDeletedAccountSaveJournal(port, proofOf(x), newSaveJournalSecret()));
        assert.equal(r.value.err?.message, 'cleanup account_save_obligations delete failed (fail closed): claim fail=wrong_claim', `${rows} rows`);
        assert.equal(cleanupFailureStep(r.value.err), 'save_journal_delete:account_save_obligations');
        assert.deepEqual([steps.splice(0), denials, r.lines], [[], [], []], 'no delete rpc, no denial, no acceptance line');
        assert.deepEqual([journalRows(x), claimRows(x)], [rows, 1], 'nothing deleted; the claim is still outstanding');
      }
      // The leftover residue is visible to the final exact-run gate: both claims are still counted.
      assert.deepEqual(await exactRunGate(), { runClaims: 2, journalSource: { state: 'read', count: 2 }, unbound: 0 });
      // Second attempt (a0): the same proof with the secret it names is the ordinary delete, no denial.
      denials.length = 0;
      const again = await capture(() => clearOwnDeletedAccountSaveJournal(port, proofOf(a0), secrets.get(a0.user)));
      assert.equal(again.value.err, undefined, String(again.value.err?.message));
      assert.deepEqual([steps.splice(0), denials, again.lines], [[DELETE_FN, COUNT_FN], [], []]);
      assert.deepEqual([journalRows(a0), claimRows(a0)], [0, 0]);
      // Second run (a2): attempt 2 of the same run re-keys nothing of attempt 1; then this run's own sweep finishes a2 the ordinary way.
      const retry = await capture(() => finishRunSaveJournalCleanups(legAdmin(), RUN_RETRY));
      assert.equal(retry.value.ok, 0, String(retry.value.err?.message));
      assert.deepEqual([journalRows(a2), claimRows(a2)], [2, 1]);
      const sweep = await capture(() => finishRunSaveJournalCleanups(legAdmin(), RUN, { acceptProvenSweepDenial: true }));
      assert.equal(sweep.value.ok, 1, String(sweep.value.err?.message));
      assert.deepEqual(cleanupLines(sweep), ['RUN_SAVE_JOURNAL_SWEEP finished=1']);
      assert.deepEqual([journalRows(a2), claimRows(a2)], [0, 0]);
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'cb_own_wrong_secret', deleteCalls: 0, verdict: 'FAIL', reason: 'wrong_claim', claimsLeftUntilRetry: 2, secondAttempt: 'deleted', secondRunSweep: 'finished' });
    }));

    await t.test('CB (sweep path, real SQL): the sweep\'s delete with a secret other than its resume call\'s makes no delete call and never PASSes; the right secret finishes it', isolated(async () => {
      const a = await leftover('j17-a', 0);
      const now = () => performance.timeOrigin + performance.now();
      // B's sweep: the real resume answer for this run and attempt (re-keyed to secretB). A has no journal rows, so before CB a
      // wrong secret's 42501 met a zero readback and PASSed while A's claim row stayed.
      const secretB = newSaveJournalSecret();
      const answerB = JSON.parse(sql(service(`${fnCall(RUN_RESUME_FN, { p_run_binding: RUN, p_token: secretB })}::text`)));
      assert.deepEqual(answerB, { count: 1, ids: [a.user] });
      const proof = () => ({ authority: { binding: RUN, ids: answerB.ids, answeredAt: now(), claimId: saveJournalClaimId(secretB) },
        target: { binding: RUN, ownerId: a.user }, residue: { ownerId: a.user, count: 0, readAt: now() } });
      const sweeper = legAdmin();
      for (const [given, message] of [[newSaveJournalSecret(), 'claim sweep_fail=wrong_claim'], [undefined, 'claim sweep_hold=claim_digest_unknown']]) {
        denials.length = 0;
        const r = await capture(() => clearSweptDeletedAccountSaveJournal(sweeper, proof(), given));
        assert.equal(r.value.err?.message, `cleanup account_save_obligations delete failed (fail closed): ${message}`);
        assert.equal(cleanupFailureStep(r.value.err), 'save_journal_delete:account_save_obligations');
        assert.deepEqual([sweeper.steps.splice(0), denials, r.lines], [[], [], []], 'no delete rpc, no denial, no acceptance line');
        assert.deepEqual([journalRows(a), claimRows(a)], [0, 1], 'the claim is still outstanding');
      }
      assert.deepEqual(await exactRunGate(), { runClaims: 1, journalSource: { state: 'read', count: 1 }, unbound: 0 });
      // Second attempt with the secret the resume call presented: the ordinary delete.
      const ok = await capture(() => clearSweptDeletedAccountSaveJournal(sweeper, proof(), secretB));
      assert.equal(ok.value.ok, 'deleted', String(ok.value.err?.message));
      assert.deepEqual([sweeper.steps.splice(0), denials, ok.lines], [[DELETE_FN, COUNT_FN], [], []]);
      assert.deepEqual([journalRows(a), claimRows(a)], [0, 0]);
      assert.deepEqual(await exactRunGate(), { runClaims: 0, journalSource: { state: 'read', count: 0 }, unbound: 0 });
      receipts.push({ case: 'cb_sweep_wrong_secret', deleteCalls: 0, verdict: 'FAIL', reason: 'wrong_claim', claimLeftUntilRetry: 1, secondAttempt: 'deleted' });
    }));


    // ---- RC (recovery and canary on real SQL) ----------------------------------------------------------------------------------
    // The ordinary teardown is the ONLY caller that passes acceptProvenSweepDenial (and the only one whose own journal scope names a
    // bound run). The interrupted-run recovery and the canary reach the same real 42501 by the same interleavings and must still
    // fail closed. Declared fixture boundaries, in addition to the ones above: the GitHub run-state port (recovery's runState
    // parameter, the canary's getRun, and runAttemptsTerminal's global fetch) is answered locally by this test and never reaches a
    // network; created_at, which Supabase Auth keeps outside SQL, is supplied by the Auth port.
    const FENCES_FN = 'list_unresolved_rwt_feedback_fences_v1';
    const RC_WORKFLOW = 'relativityE/speaksharp/.github/workflows/rc-gates.yml@refs/heads/main';
    // An interrupted rc-gates run (its accounts and claims carry ORIG) and the separately dispatched recovery run on main.
    const ORIG = { repository: RUN.repository, workflow: RC_WORKFLOW, runId: '51100986180', runAttempt: '1', role: 'rwt-journey' };
    const RECOVERER = { ...ORIG, runId: '51100986190' };
    const DISPATCH_SHA = 'e'.repeat(40);
    const RUN_OWNED_DOMAIN = 'runowned.test';
    const CANARY_ENV = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: RUN.repository, GITHUB_WORKFLOW_REF: 'relativityE/speaksharp/.github/workflows/canary.yml@refs/heads/main',
      GITHUB_RUN_ID: '43000000009', GITHUB_RUN_ATTEMPT: '1' };
    const CANARY = currentCanaryBinding(CANARY_ENV);
    const CANARY_NOW = canaryClaimBinding(CANARY, CANARY.runId, CANARY.runAttempt);       // this canary run's own claims
    const CANARY_OLD = canaryClaimBinding(CANARY, '43000000001', '1');                    // an earlier, completed canary run
    const OLD = new Date(Date.now() - 3 * 3600_000).toISOString();
    // The canary script's own finish (scripts/canary-run-owned.ts, pinned below to exactly this call: no option).
    const canaryFinish = (client, binding) => finishRunSaveJournalCleanups(client, binding);
    const canaryRead = (client, minAgeSeconds) => readSaveJournalInventory(client, minAgeSeconds);

    await t.test('RC PIN: the recovery and the canary call the shared sweep without the ordinary teardown\'s option', () => {
      const recovery = readFileSync('tests/live/helpers/rwtInterruptedRunRecovery.ts', 'utf8');
      const canary = readFileSync('scripts/canary-run-owned.ts', 'utf8');
      const lane = readFileSync('scripts/lib/canaryRunOwnedLane.mjs', 'utf8');
      // recoverInterruptedRuns' default (used below with no finishSaveJournal parameter) is the shared sweep itself.
      assert.ok(recovery.includes('const finishSaveJournal = params.finishSaveJournal ?? finishRunSaveJournalCleanups;'));
      // The canary's finish is exactly canaryFinish above.
      assert.deepEqual(canary.match(/finishRunSaveJournalCleanups\([^)]*\)/g), ['finishRunSaveJournalCleanups(client as never, binding)']);
      for (const [name, text] of [['recovery', recovery], ['canary', canary], ['lane', lane]]) assert.ok(!text.includes('acceptProvenSweepDenial'), name);
      // Exactly one caller of the option in the helper: the ordinary teardown's final sweep, never with `recovery`.
      const helperText = readFileSync(helper, 'utf8');
      assert.deepEqual(helperText.match(/finishRunSaveJournalCleanups\(admin, mine, \{ acceptProvenSweepDenial: true \}\)/g)?.length, 1);
      assert.ok(helperText.includes('if (!params.recovery && ctRun !== undefined && mine) await finishRunSaveJournalCleanups(admin, mine, { acceptProvenSweepDenial: true });'));
    });

    /** An account with the given address and app_metadata (ct_run for an rc-gates run, canary_run for a canary run). */
    const seedAccount = (email, meta) => {
      const suffix = String(++index).padStart(12, '0');
      const a = { user: `c9510000-0000-4000-8000-${suffix}`, email, n: 0 };
      sql(`INSERT INTO auth.users(id,email,email_confirmed_at,raw_app_meta_data) VALUES('${a.user}',${lit(email)},now(),
          ${lit(JSON.stringify({ provider: 'email', providers: ['email'], ...meta }))}::jsonb);
        UPDATE user_profiles SET subscription_status='pro' WHERE id='${a.user}';`);
      return a;
    };
    const ms = () => String(1798000000000 + index);
    const rcAccount = () => seedAccount(`rwt-journey-open-mic-${ms()}-${ORIG.runId}@${RUN_OWNED_DOMAIN}`, { ct_run: ORIG });
    const canaryAccount = b => seedAccount(`ctrial-run-${b.runId}-${b.runAttempt}-${ms()}@canary.test`, { canary_run: { ...b } });
    /** A cleanup that stopped after its Auth deletion: claimed with `binding`, gone from Auth, its journal rows left. */
    const strand = async (a, binding, takes, { aged = false } = {}) => {
      for (let i = 0; i < takes; i++) savedTake(a);
      await claimSaveJournalCleanup(serviceRpc, a.user, binding, newSaveJournalSecret());
      sql(`DELETE FROM auth.users WHERE id='${a.user}'`);
      // Old enough for the recovery's and the canary sweep's age floors (a resume-by-run never changes claimed_at).
      if (aged) sql(`UPDATE public.${CLAIMS} SET claimed_at=clock_timestamp()-interval '3 hours' WHERE user_id='${a.user}'`);
      return a;
    };
    const claimsOf = async b => {
      const shared = await readSaveJournalInventory(serviceRpc, 0);
      assert.equal(shared.status, 'ok');
      return shared.inventory.runs.filter(r => canonicalRunKey(r.binding) === canonicalRunKey(b)).reduce((n, r) => n + r.claims, 0);
    };
    const allClaims = async () => (await readSaveJournalInventory(serviceRpc, 0)).inventory.claims;
    const rcIsolated = body => async () => {
      try { await body(); } finally {
        restoreEnv(); actAs(RUN);
        for (const b of [ORIG, CANARY_NOW, CANARY_OLD]) await capture(() => finishRunSaveJournalCleanups(legAdmin(), b));
      }
    };
    /**
     * The SW collision on any binding: this admin's sweep gets its real resume answer, then a sibling's whole sweep of the same
     * binding re-keys and finishes the same claim, then this sweep's own delete is refused 42501 by the database.
     */
    const collidingAdmin = binding => {
      const state = {};
      const admin = legAdmin({ afterRpc: async (fn, answer) => {
        if (fn !== RUN_RESUME_FN || state.resume) return undefined;
        state.resume = answer.data;
        state.sibling = await capture(() => finishRunSaveJournalCleanups(legAdmin(), binding));
        return undefined;
      } });
      return { admin, state };
    };
    /** The RF race on any binding: right after this cleanup's Auth deletion, a sibling's sweep re-keys and finishes its claim. */
    const racingAdmin = binding => {
      const state = {};
      const admin = legAdmin({ afterDelete: async () => { state.sibling = await capture(() => finishRunSaveJournalCleanups(legAdmin(), binding)); } });
      return { admin, state };
    };
    const withAuth = (leg, overrides) => ({ ...leg, auth: { admin: { ...leg.auth.admin, ...overrides } } });
    /** Supabase Auth's created_at (not in SQL) on every user read, 3 hours old. */
    const agedReads = leg => withAuth(leg, { getUserById: async uid => {
      const r = await leg.auth.admin.getUserById(uid);
      return r.data?.user ? { data: { user: { ...r.data.user, created_at: OLD } }, error: null } : r;
    } });
    /** The recovery's database port: the fence listing is answered "absent" (no fence migration in this fixture). */
    const recoveryAdmin = (leg, users) => ({ ...withAuth(leg, { listUsers: async ({ page }) => ({ data: { users: page === 1 ? users : [] }, error: null }) }),
      rpc: (fn, p) => (fn === FENCES_FN ? Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'absent in fixture' } }) : leg.rpc(fn, p)) });
    const asRecoverer = () => { actAs(RECOVERER); process.env.GITHUB_SHA = DISPATCH_SHA; process.env.GITHUB_REF = 'refs/heads/main'; };
    /** GitHub's two reads of runAttemptsTerminal for ORIG (attempt, then latest): one completed attempt; anything else 404. */
    const githubPort = () => {
      const asked = [], real = globalThis.fetch;
      globalThis.fetch = async url => {
        asked.push(String(url));
        const m = /^https:\/\/api\.github\.com\/repos\/relativityE\/speaksharp\/actions\/runs\/(\d+)(\/attempts\/(\d+))?$/.exec(String(url));
        if (!m || m[1] !== ORIG.runId || (m[3] && m[3] !== ORIG.runAttempt)) return { ok: false, status: 404, json: async () => null };
        return { ok: true, status: 200, json: async () => ({ id: Number(ORIG.runId), run_attempt: 1, repository: { full_name: ORIG.repository },
          path: '.github/workflows/rc-gates.yml', status: 'completed', conclusion: 'cancelled' }) };
      };
      return { asked, restore: () => { globalThis.fetch = real; } };
    };
    const SWEEP_REFUSED = 'cleanup account_save_obligations delete failed (fail closed): 42501';
    const OWN_REFUSED = 'cleanup account_save_obligations delete failed (fail closed): 42501 fail=no_sibling_sweep_scope';
    const acceptance = r => r.lines.filter(l => l === OWN_DENIAL || l === SWEEP_DENIAL);

    await t.test('RC RECOVERY SWEEP (real recoverInterruptedRuns, real SQL): the SW collision\'s 42501 still fails closed: FAILED, no acceptance line; the same interleaving with the ordinary option is accepted', rcIsolated(async () => {
      asRecoverer();
      assert.equal(await allClaims(), 0, 'clean inventory');
      // CONTROL: the identical interleaving, presented with the ordinary teardown's option, is accepted (so the refusals below
      // are the missing option, not a different SQL path).
      const c0 = await strand(rcAccount(), ORIG, 1);
      const ctl = collidingAdmin(ORIG);
      denials.length = 0;
      const control = await capture(() => finishRunSaveJournalCleanups(ctl.admin, ORIG, { acceptProvenSweepDenial: true }));
      assert.deepEqual(ctl.state.resume, { count: 1, ids: [c0.user] });
      assert.deepEqual(cleanupLines(ctl.state.sibling), ['RUN_SAVE_JOURNAL_SWEEP finished=1']);
      assert.deepEqual(denials, [{ user: c0.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.equal(control.value.ok, 1, String(control.value.err?.message));
      assert.deepEqual(cleanupLines(control), [SWEEP_DENIAL, 'RUN_SAVE_JOURNAL_SWEEP finished=1']);
      // 1. The function recovery defaults to, called as recovery calls it (no option): the same real 42501 throws as before the
      //    fixes, at the delete, with no readback, no verdict and no line.
      const a = await strand(rcAccount(), ORIG, 1);
      const direct = collidingAdmin(ORIG);
      denials.length = 0;
      const r1 = await capture(() => finishRunSaveJournalCleanups(direct.admin, ORIG));
      assert.deepEqual(direct.state.resume, { count: 1, ids: [a.user] });
      assert.deepEqual(cleanupLines(direct.state.sibling), ['RUN_SAVE_JOURNAL_SWEEP finished=1'], 'the sibling finished it');
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.equal(r1.value.err?.message, SWEEP_REFUSED);
      assert.equal(cleanupFailureStep(r1.value.err), 'save_journal_delete:account_save_obligations');
      assert.deepEqual(direct.admin.steps, [RUN_RESUME_FN, DELETE_FN], 'refused at the delete: no readback was consulted');
      assert.deepEqual(r1.lines, []);
      // 2. The whole recovery (its default finishSaveJournal, the real inventory and age floor): FAILED, nothing counted finished.
      const b = await strand(rcAccount(), ORIG, 2, { aged: true });
      const orch = collidingAdmin(ORIG);
      denials.length = 0;
      const r2 = await capture(() => recoverInterruptedRuns({ admin: recoveryAdmin(orch.admin, []), nowMs: Date.now(), sha: DISPATCH_SHA,
        ack: recoveryDeleteAck(DISPATCH_SHA), domain: RUN_OWNED_DOMAIN, runState: async x => (canonicalRunKey(x) === canonicalRunKey(ORIG) ? 'terminal' : 'unverifiable') }));
      assert.equal(r2.value.err, undefined, String(r2.value.err?.message));
      const report = r2.value.ok;
      assert.equal(report.status, 'FAILED');
      assert.deepEqual([report.saveJournal.claims, report.saveJournal.runs, report.saveJournal.finished, report.deleted], [1, 1, 0, 0]);
      assert.deepEqual(orch.state.resume, { count: 1, ids: [b.user] });
      assert.deepEqual(denials, [{ user: b.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.deepEqual(orch.admin.steps, [RUNS_FN, RUN_RESUME_FN, DELETE_FN], 'inventory, resume, refused delete: no readback, no second inventory');
      assert.deepEqual(acceptance(r2), []);
      assert.match(recoveryReportLine(report), /^RWT_INTERRUPTED_RUN_RECOVERY status=FAILED .* save_journal_finished=0 /);
      assert.ok(!r2.lines.some(l => l.includes(b.user) || l.includes(b.email)));
      assert.deepEqual([journalRows(a), claimRows(a), journalRows(b), claimRows(b), await claimsOf(ORIG)], [0, 0, 0, 0, 0], 'only the sibling finished them');
      receipts.push({ case: 'recovery_sweep_collision_fails_closed', control: 'accepted with option', direct: '42501 thrown at delete', recovery: 'FAILED', finished: 0 });
    }));

    await t.test('RC RECOVERY OWN DELETE (real cleanupRunOwnedAccount with recovery, real SQL): the RF race\'s 42501 FAILs no_sibling_sweep_scope; the recovery reports FAILED', rcIsolated(async () => {
      asRecoverer();
      const recovery = { originalBinding: ORIG, dispatchSha: DISPATCH_SHA, deleteAck: recoveryDeleteAck(DISPATCH_SHA), minAgeMs: MIN_AGE_MS };
      const gh = githubPort();
      try {
        // 1. The recovery's account deletion itself: right after its Auth deletion, a sibling's sweep of the original run re-keys and
        //    finishes the claim this recovery made; its own delete is refused 42501 and the recovery scope can never be accepted.
        const a = rcAccount(); savedTake(a); savedTake(a);
        const race = racingAdmin(ORIG);
        denials.length = 0;
        const r1 = await capture(() => cleanupRunOwnedAccount({ admin: agedReads(race.admin), capturedUid: a.user, createdEmail: a.email,
          runOwnedPrefix: 'rwt-journey-', recovery }));
        assert.deepEqual(cleanupLines(race.state.sibling), ['RUN_SAVE_JOURNAL_SWEEP finished=1'], 'the sibling finished it');
        assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
        assert.equal(r1.value.err?.message, OWN_REFUSED);
        assert.equal(cleanupFailureStep(r1.value.err), 'save_journal_delete:account_save_obligations');
        assert.deepEqual(race.admin.steps, [CLAIM_FN, 'pre_delete:trial_entitlements', 'deleteUser', DELETE_FN, COUNT_FN],
          'one readback after the denial, then fail closed: no verdict line, no sweep');
        assert.deepEqual(cleanupLines(r1), []);
        assert.ok(gh.asked.length >= 2 && gh.asked.every(u => u.startsWith(`https://api.github.com/repos/relativityE/speaksharp/actions/runs/${ORIG.runId}`)));
        assert.deepEqual([authExists(a), journalRows(a), claimRows(a)], [false, 0, 0]);
        // 2. The whole recovery selecting that kind of account (its default cleanup): FAILED, deleted 0.
        const b = rcAccount(); savedTake(b);
        const orch = racingAdmin(ORIG);
        denials.length = 0;
        const users = [{ id: b.user, email: b.email, created_at: OLD, app_metadata: { ct_run: ORIG } }];
        const r2 = await capture(() => recoverInterruptedRuns({ admin: recoveryAdmin(agedReads(orch.admin), users), nowMs: Date.now(), sha: DISPATCH_SHA,
          ack: recoveryDeleteAck(DISPATCH_SHA), domain: RUN_OWNED_DOMAIN, runState: async () => 'terminal' }));
        assert.equal(r2.value.err, undefined, String(r2.value.err?.message));
        assert.deepEqual([r2.value.ok.status, r2.value.ok.eligible, r2.value.ok.deleted], ['FAILED', 1, 0]);
        assert.deepEqual(denials, [{ user: b.user, code: '42501', stderr: 'not claimed by this run' }]);
        assert.deepEqual(orch.admin.steps.slice(-2), [DELETE_FN, COUNT_FN]);
        assert.ok(!orch.admin.steps.includes(RUN_RESUME_FN), 'the recovery itself never sweeps');
        assert.deepEqual(cleanupLines(orch.state.sibling), ['RUN_SAVE_JOURNAL_SWEEP finished=1']);
        assert.deepEqual(cleanupLines(r2), []);
        assert.deepEqual([authExists(b), journalRows(b), claimRows(b), await claimsOf(ORIG)], [false, 0, 0, 0]);
      } finally { gh.restore(); }
      receipts.push({ case: 'recovery_own_delete_race_fails_closed', reason: 'no_sibling_sweep_scope', recovery: 'FAILED', deleted: 0 });
    }));

    await t.test('RC CANARY SWEEP + ORPHAN FINISH (real lane, real SQL): the SW collision\'s 42501 still fails closed: failed=1 / save-journal-unproven; the same interleaving with the ordinary option is accepted', rcIsolated(async () => {
      assert.equal(await allClaims(), 0, 'clean inventory');
      // CONTROL on the canary binding: the identical interleaving with the ordinary option is accepted.
      const c0 = await strand(canaryAccount(CANARY_OLD), CANARY_OLD, 1);
      const ctl = collidingAdmin(CANARY_OLD);
      const control = await capture(() => finishRunSaveJournalCleanups(ctl.admin, CANARY_OLD, { acceptProvenSweepDenial: true }));
      assert.deepEqual(ctl.state.resume, { count: 1, ids: [c0.user] });
      assert.equal(control.value.ok, 1, String(control.value.err?.message));
      assert.deepEqual(cleanupLines(control), [SWEEP_DENIAL, 'RUN_SAVE_JOURNAL_SWEEP finished=1']);
      // 1. The canary sweep of an earlier, completed canary run (real sweepSaveJournalRuns, real inventory and age floor).
      const a = await strand(canaryAccount(CANARY_OLD), CANARY_OLD, 2, { aged: true });
      const sw = collidingAdmin(CANARY_OLD);
      denials.length = 0;
      const done = new Date(Date.now() - 3600_000).toISOString();
      const r1 = await capture(() => sweepSaveJournalRuns({ admin: sw.admin, expected: CANARY, now: Date.now(), finishSaveJournal: canaryFinish, readSaveJournal: canaryRead,
        getRun: async (runId, runAttempt) => (runId === CANARY_OLD.runId && runAttempt === '1' ? { status: 'completed', run_attempt: 1, updated_at: done } : { error: true }) }));
      assert.deepEqual(r1.value.ok, { runs: 1, finished: 0, left: 0, failed: 1 });
      assert.deepEqual(sw.state.resume, { count: 1, ids: [a.user] });
      assert.deepEqual(cleanupLines(sw.state.sibling), ['RUN_SAVE_JOURNAL_SWEEP finished=1']);
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.deepEqual(sw.admin.steps, [RUNS_FN, RUN_RESUME_FN, DELETE_FN], 'refused at the delete: no readback');
      assert.deepEqual(acceptance(r1), []);
      // 2. The canary cleanup step's orphan finish for its own run (real cleanupLane; no account left to list).
      const b = await strand(canaryAccount(CANARY_NOW), CANARY_NOW, 1);
      const orphan = collidingAdmin(CANARY_NOW);
      denials.length = 0;
      const r2 = await capture(() => cleanupLane({ admin: withAuth(orphan.admin, { listUsers: async () => ({ data: { users: [] }, error: null }) }),
        env: CANARY_ENV, cleanup: canaryCleanup, finishSaveJournal: canaryFinish }));
      assert.deepEqual(r2.value.ok, { ok: false, code: 'save-journal-unproven', deleted: 0 });
      assert.deepEqual(orphan.state.resume, { count: 1, ids: [b.user] });
      assert.deepEqual(denials, [{ user: b.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.deepEqual(orphan.admin.steps, [RUN_RESUME_FN, DELETE_FN]);
      assert.deepEqual(acceptance(r2), []);
      assert.deepEqual([journalRows(a), claimRows(a), journalRows(b), claimRows(b), await claimsOf(CANARY_OLD), await claimsOf(CANARY_NOW)], [0, 0, 0, 0, 0, 0]);
      receipts.push({ case: 'canary_sweep_and_orphan_collision_fail_closed', control: 'accepted with option', sweep: 'failed=1', orphan: 'save-journal-unproven' });
    }));

    await t.test('RC CANARY IN-RUN CLEANUP (real guard + shared cleanup, real SQL): the RF race\'s 42501 FAILs no_sibling_sweep_scope; the lane reports cleanup-unproven', rcIsolated(async () => {
      const ctrialUsers = async () => ({ data: { users: JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('id',id,'email',email,
        'app_metadata',coalesce(raw_app_meta_data,'{}'::jsonb))),'[]')::text FROM auth.users WHERE email LIKE 'ctrial-run-%'`)) }, error: null });
      // 1. What canaryCleanup runs after its take check: the shared cleanup over the binding guard (the canary's claim carries its
      //    canary binding, its account no ct_run, so its own journal scope names no bound run).
      const a = canaryAccount(CANARY_NOW); savedTake(a);
      const race = racingAdmin(CANARY_NOW);
      denials.length = 0;
      const guarded = guardAdminForBinding(race.admin, { uid: a.user, email: a.email, expected: CANARY, runId: CANARY.runId, runAttempt: CANARY.runAttempt });
      const r1 = await capture(() => cleanupRunOwnedAccount({ admin: guarded, capturedUid: a.user, createdEmail: a.email, runOwnedPrefix: 'ctrial-run-' }));
      assert.deepEqual(cleanupLines(race.state.sibling), ['RUN_SAVE_JOURNAL_SWEEP finished=1'], 'the sibling finished it');
      assert.deepEqual(denials, [{ user: a.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.equal(r1.value.err?.message, OWN_REFUSED);
      assert.deepEqual(race.admin.steps, [CLAIM_FN, 'pre_delete:trial_entitlements', 'deleteUser', DELETE_FN, COUNT_FN]);
      assert.deepEqual(cleanupLines(r1), []);
      // 2. The canary cleanup step itself (real cleanupLane + canaryCleanup): cleanup-unproven, nothing counted deleted.
      const b = canaryAccount(CANARY_NOW); savedTake(b);
      const lane = racingAdmin(CANARY_NOW);
      denials.length = 0;
      const r2 = await capture(() => cleanupLane({ admin: withAuth(lane.admin, { listUsers: ctrialUsers }), env: CANARY_ENV, cleanup: canaryCleanup, finishSaveJournal: canaryFinish }));
      assert.deepEqual(r2.value.ok, { ok: false, code: 'cleanup-unproven', deleted: 0 });
      assert.deepEqual(denials, [{ user: b.user, code: '42501', stderr: 'not claimed by this run' }]);
      assert.deepEqual(lane.admin.steps.slice(-2), [DELETE_FN, COUNT_FN], 'no orphan finish after the failed cleanup');
      assert.deepEqual(cleanupLines(r2), []);
      assert.deepEqual([authExists(a), claimRows(a), authExists(b), journalRows(b), claimRows(b), await claimsOf(CANARY_NOW)], [false, 0, false, 0, 0, 0]);
      receipts.push({ case: 'canary_own_delete_race_fails_closed', reason: 'no_sibling_sweep_scope', lane: 'cleanup-unproven', deleted: 0 });
    }));

  } finally {
    restoreEnv();
    if (started) execFileSync(bin.pg_ctl, ['-D', data, '-w', 'stop', '-m', 'immediate'], { encoding: 'utf8' });
    mkdirSync('artifacts/save-journal-run-sweep-race', { recursive: true });
    const files = [candidate, journal, abandonment, helper, verdictHelper, 'tests/live/helpers/saveJournalSweepDenialVerdict.ts', 'tests/live/helpers/authDeletionRead.ts', 'tests/live/helpers/proofAuthority.ts', 'tests/db/save-journal-run-sweep-race-realpg.test.mjs',
      'tests/live/helpers/rwtInterruptedRunRecovery.ts', 'scripts/canary-run-owned.ts', 'scripts/lib/canaryRunOwnedLane.mjs', 'scripts/lib/canaryCleanupAdapter.ts'];
    writeFileSync('artifacts/save-journal-run-sweep-race/receipts.json', JSON.stringify({ createdAt: new Date().toISOString(),
      databaseStarted: started, qualification: 'Inspect TAP exit and participant results; this artifact alone is not a PASS',
      boundary: 'owned disposable PostgreSQL only; actual recording/admission/completion-journal/abandonment migrations plus the save-journal cleanup functions; declared signup/storage/usage fixtures; no hosted/provider calls',
      hashes: Object.fromEntries(files.map(f => [f, createHash('sha256').update(readFileSync(f)).digest('hex')])), receipts }, null, 2) + '\n');
    rmSync(root, { recursive: true, force: true });
  }
});
