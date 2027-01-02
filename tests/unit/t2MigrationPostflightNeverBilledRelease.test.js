// @vitest-environment node
// The Edge release check on production's full installed ledger, through never-billed deletion (20261222160000).
// Bounded PostgreSQL-WASM control, not native or production proof. Every earlier T2 case stops at the refused-save correction, so
// nothing replayed the release snapshot over this migration, and the C1 source checker kept two superseded bodies after the apply.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseSnapshotQuery, assertT2ReleaseSnapshot,
  t2BeforeDeletionOffQuery, assertT2BeforeDeletionOff } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { C1_VERSIONS, functionDefinitions } from '../../scripts/lib/c1MigrationPostflight.mjs';
import { ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION, ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION, APP_INSTANCE_RELOAD_HANDOFF_MIGRATION,
  AT_CAP_FIRST_COMPLETION_MIGRATION, AT_CAP_LEASE_MIGRATION, CANARY_READINESS_OBSERVER_MIGRATION, CANARY_READINESS_REFRESH_MIGRATION,
  CLAUDE_PROVIDER_MIGRATION, CLOSED_TAB_CHECKPOINT_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_FALLBACK_MIGRATION,
  COACHING_READINESS_MIGRATION, DELETION_ADMISSION_MIGRATION, FEEDBACK_FENCE_OPEN_LOCK_MIGRATION, FOCUS_PARTIAL_MIGRATION,
  GOAL_SYNC_MIGRATION, J1E_COMPLETED_TAKE_RECOVERY_MIGRATION, NEVER_BILLED_DELETION_MIGRATION, REFUSED_SAVE_MIGRATION, REVIEW_EVIDENCE_MIGRATION,
  RUN_OWNED_START_RECOVERY_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION,
  STRICT_APP_INSTANCE_MIGRATION, TAKE_CROSSES_EXPIRY_MIGRATION, TRIAL_RETRY_SAVE_MIGRATION, ONE_COACHING_GENERATION_MIGRATION,
  COACHING_CHARGED_DAY_MIGRATION, FOCUS_DECIDED_BY_MIGRATION, TRANSCRIPT_POINTS_MIGRATION,
  FEEDBACK_REPLY_EMAIL_MIGRATION, PAID_ACCOUNT_DELETION_MIGRATION, STRIPE_REFUND_FOLLOWUPS_MIGRATION,
  SERVICE_ONLY_RPC_GRANTS_MIGRATION, FINISHED_ZERO_FILLER_MIGRATION, COACHING_CHARGE_ONCE_MIGRATION, ONE_PACE_METHOD_MIGRATION, REMOVE_SAVED_TRANSCRIPT_MIGRATION, EXACT_MIGRATION_ALLOWLIST } from '../../scripts/lib/exactMigrationGate.mjs';

const DIR = 'backend/supabase/migrations';
const NEVER = NEVER_BILLED_DELETION_MIGRATION;
const BEFORE = [...T2_VERSIONS, ...C1_VERSIONS, '20261027192550', '20261110173548', '20261112133000', '20261114100000', '20261114170000',
  '20261117105700', '20261119120000', '20261119200000', ...[COACHING_READINESS_MIGRATION, COACHING_CHECKS_MIGRATION,
    FOCUS_PARTIAL_MIGRATION, ACCOUNT_COMPLETION_QUALIFICATION_MIGRATION, REVIEW_EVIDENCE_MIGRATION, CLAUDE_PROVIDER_MIGRATION,
    ACCOUNT_CLOSURE_REPLAY_RETENTION_MIGRATION, STRICT_APP_INSTANCE_MIGRATION, COACHING_FALLBACK_MIGRATION, TAKE_CROSSES_EXPIRY_MIGRATION,
    AT_CAP_LEASE_MIGRATION, AT_CAP_FIRST_COMPLETION_MIGRATION, CLOSED_TAB_CHECKPOINT_MIGRATION, CANARY_READINESS_OBSERVER_MIGRATION,
    APP_INSTANCE_RELOAD_HANDOFF_MIGRATION, FEEDBACK_FENCE_OPEN_LOCK_MIGRATION, RUN_OWNED_START_RECOVERY_MIGRATION,
    RUN_OWNED_START_RECOVERY_REPIN_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION, CANARY_READINESS_REFRESH_MIGRATION,
    J1E_COMPLETED_TAKE_RECOVERY_MIGRATION, REFUSED_SAVE_MIGRATION].map(({ version }) => version)].sort();
const CLAIM = 'public.claim_account_pending_completion_v1(uuid,uuid,text)';
const STATUS = 'public.read_account_completion_status_v1(uuid,text,text)';
const contract = ledger => t2EdgeReleaseContract(process.cwd(), ledger);
const source = file => readFileSync(join(DIR, file), 'utf8');

it('C1 expects the reviewed never-billed bodies for exactly the two C1 functions that migration replaces', () => {
  const before = contract(BEFORE).c1.functions;
  const after = contract([...BEFORE, NEVER.version]).c1.functions;
  const reviewed = new Map(functionDefinitions(source(NEVER.file)).map(fn => [fn.signature, fn]));
  expect(after.map(fn => fn.signature)).toEqual(before.map(fn => fn.signature));
  expect(after.filter((fn, index) => JSON.stringify(fn) !== JSON.stringify(before[index])).map(fn => fn.signature)).toEqual([CLAIM, STATUS]);
  for (const signature of [CLAIM, STATUS]) expect(after.find(fn => fn.signature === signature).expected).toEqual(reviewed.get(signature));
  // No other C1 function is defined by the migration, so none may be left behind silently.
  expect(after.map(fn => fn.signature).filter(signature => reviewed.has(signature))).toEqual([CLAIM, STATUS]);
  // The deletion admission migration, next in order, replaces no C1 function.
  expect(contract([...BEFORE, NEVER.version, DELETION_ADMISSION_MIGRATION.version]).c1.functions).toEqual(after);
});

it('accepts production\'s ledger after every staged migration from paid account deletion on', () => {
  // An allowlisted migration this check does not know blocks every release once it is applied, so each one must be registered here first.
  const staged = EXACT_MIGRATION_ALLOWLIST.filter(row => row.classification !== 'commercial-activation').map(row => row.version);
  const first = staged.indexOf(PAID_ACCOUNT_DELETION_MIGRATION.version);
  expect(staged.slice(first)).toContain(SERVICE_ONLY_RPC_GRANTS_MIGRATION.version);
  for (let last = first; last < staged.length; last += 1) {
    const installed = staged.slice(0, last + 1).filter(version => version >= T2_VERSIONS[0]).sort();
    expect(contract(installed).pins.map(pin => pin.version)).toContain(staged[last]);
  }
});

it('refuses the service-only grants with any other bytes, out of order, repeated, or without its predecessor', () => {
  const grants = SERVICE_ONLY_RPC_GRANTS_MIGRATION;
  const installed = EXACT_MIGRATION_ALLOWLIST.filter(row => row.classification !== 'commercial-activation' && row.version >= T2_VERSIONS[0])
    .map(row => row.version).sort();
  const others = installed.filter(version => version !== grants.version);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'service-only-grants-')));
  try {
    cpSync(DIR, join(root, DIR), { recursive: true });
    expect(() => t2EdgeReleaseContract(root, installed)).not.toThrow();
    appendFileSync(join(root, DIR, grants.file), '\n-- changed after review\n');
    expect(() => t2EdgeReleaseContract(root, installed)).toThrow(`T2 observer successor source mismatch: ${grants.version}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  expect(() => contract([grants.version, ...others])).toThrow();
  expect(() => contract([...installed, grants.version])).toThrow();
  expect(() => contract([...installed, '20261229210001'])).toThrow();
  expect(() => contract(installed.filter(version => version !== PAID_ACCOUNT_DELETION_MIGRATION.version))).toThrow();
});

describe('the Edge release snapshot on the installed ledger (PGlite)', () => {
  const pg = new PGlite();
  const ledger = [...BEFORE];
  const consumed = [];
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const executeRetrySql = async file => {
    const bytes = readFileSync(file);
    const beforeSha256 = sha(bytes);
    await pg.exec(bytes.toString('utf8'));
    const afterSha256 = sha(readFileSync(file));
    if (beforeSha256 !== afterSha256) throw new Error('Retry Save SQL changed during execution');
    consumed.push({ file, sha256: beforeSha256, beforeSha256, afterSha256 });
  };
  const snapshot = async exact => (await pg.exec(t2ReleaseSnapshotQuery(exact))).filter(result => result.rows?.length)
    .map(result => String(Object.values(result.rows[0])[0]));
  const verify = async () => { const exact = contract(ledger); return assertT2ReleaseSnapshot(exact, await snapshot(exact)); };
  const apply = async migration => {
    await pg.exec(source(migration.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [migration.version]);
    ledger.push(migration.version);
  };
  beforeAll(async () => {
    await pg.exec(readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0]);
    const files = readdirSync(DIR).filter(file => /^\d{8,14}_.+\.sql$/.test(file)).sort()
      .filter(file => file.slice(0, 14) < T2_VERSIONS[0] || BEFORE.includes(file.slice(0, 14)));
    // Later migrations read the ledger, so each row is recorded as its file is applied.
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY)`);
    for (const file of files) {
      await pg.exec(source(file));
      if (BEFORE.includes(file.slice(0, 14))) {
        await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [file.slice(0, 14)]);
      }
    }
  }, 240_000);
  afterAll(async () => {
    await pg.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
      phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
      consumer: 'tests/unit/t2MigrationPostflightNeverBilledRelease.test.js', consumed }));
  });

  it('passes before and after never-billed deletion, and still refuses a drifted body, grant or missing ledger row', async () => {
    expect((await verify()).passed).toBe(true);
    const previous = contract([...ledger]);
    await apply(NEVER);
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    // The predecessor's expectations refuse the installed bodies, even when only the C1 row is judged.
    const exact = contract(ledger);
    const installed = await snapshot(exact);
    const stale = await snapshot({ ...exact, c1: previous.c1 });
    expect(() => assertT2ReleaseSnapshot({ ...exact, c1: previous.c1 }, stale)).toThrow(`T2 release C1 mismatch: function:${CLAIM}`);
    expect(() => assertT2ReleaseSnapshot(previous, installed)).toThrow('T2 release ledger changed');
    for (const signature of [CLAIM, STATUS]) {
      const body = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${signature}')) AS body`)).rows[0].body;
      await pg.exec(`GRANT EXECUTE ON FUNCTION ${signature} TO anon`);
      const granted = await snapshot(exact);
      // The T2 catalog row judges grants; the C1 row judges the body.
      expect(() => assertT2ReleaseSnapshot(exact, granted)).toThrow(`T2 catalog mismatch: function:${signature.replaceAll(',', ', ')}`);
      await pg.exec(`REVOKE EXECUTE ON FUNCTION ${signature} FROM anon`);
      const drifted = body.replace(/BEGIN/, 'BEGIN /* drift */');
      expect(drifted).not.toBe(body);
      await pg.exec(drifted);
      const changed = await snapshot(exact);
      expect(() => assertT2ReleaseSnapshot(exact, changed)).toThrow(/T2 catalog mismatch/);
      // Judged by C1 alone (every other row from the exact install), so C1 itself still catches a changed body.
      expect(() => assertT2ReleaseSnapshot(exact, installed.map((row, index) => index === 4 ? changed[4] : row)))
        .toThrow(`T2 release C1 mismatch: function:${signature}`);
      await pg.exec(body);
      expect((await verify()).passed).toBe(true);
    }
    // The separately approved weekly-goal grant is next on this ledger: the following Edge release must still pass on it.
    await apply(GOAL_SYNC_MIGRATION);
    expect((await verify()).passed).toBe(true);

    // #2079 installs the save routine and shared account-wide qualification; independent schemas are not required.
    const retry = TRIAL_RETRY_SAVE_MIGRATION;
    const saveSignature = 'public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)';
    expect(contract([...BEFORE, retry.version]).c1.functions.find(fn => fn.signature === saveSignature).expected)
      .toEqual(functionDefinitions(source(retry.file)).find(fn => fn.signature === saveSignature));
    expect(() => contract([...BEFORE.filter(v => v !== REFUSED_SAVE_MIGRATION.version), retry.version])).toThrow();
    const postflight = readFileSync('scripts/trial-retry-save-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/trial-retry-save-db-preflight.sql');
    await expect(pg.exec(postflight)).rejects.toThrow('TRIAL_RETRY_SAVE_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await executeRetrySql(join(DIR, retry.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [retry.version]);
    ledger.push(retry.version);
    await executeRetrySql('scripts/trial-retry-save-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    const installedSave = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${saveSignature}')) AS body`)).rows[0].body;
    await pg.exec(installedSave.replace(/BEGIN/, 'BEGIN /* drift */'));
    await expect(pg.exec(postflight)).rejects.toThrow('TRIAL_RETRY_SAVE_CATALOG_MISMATCH');
    await pg.exec('ROLLBACK');
    await pg.exec(installedSave);
    expect((await verify()).passed).toBe(true);
    const installedClaim = (await pg.query("SELECT pg_get_functiondef(to_regprocedure('public._ss_take_admitted_in_trial_1900(uuid,uuid)')) AS body")).rows[0].body;
    await pg.exec(installedClaim.replace(/BEGIN/, 'BEGIN /* drift */'));
    await expect(pg.exec(postflight)).rejects.toThrow('TRIAL_RETRY_SAVE_CATALOG_MISMATCH');
    await pg.exec('ROLLBACK');
    await pg.exec(installedClaim);
    for (const [drift, restore] of [
      ['GRANT SELECT ON public.trial_expiry_save_admissions TO anon', 'REVOKE SELECT ON public.trial_expiry_save_admissions FROM anon'],
      ['ALTER TABLE public.trial_expiry_save_admissions DISABLE ROW LEVEL SECURITY', 'ALTER TABLE public.trial_expiry_save_admissions ENABLE ROW LEVEL SECURITY'],
    ]) {
      await pg.exec(drift);
      await expect(pg.exec(postflight)).rejects.toThrow('TRIAL_RETRY_SAVE_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await pg.exec(restore);
    }
    await pg.exec(postflight);
    expect((await verify()).passed).toBe(true);

    // One coaching generation per take: independent of the rows above, admitted only as the last row.
    const one = ONE_COACHING_GENERATION_MIGRATION;
    for (const before of [BEFORE, [...BEFORE, retry.version], ledger]) expect(() => contract([...before, one.version])).not.toThrow();
    expect(() => contract([...BEFORE, one.version, retry.version])).toThrow();
    expect(() => contract([...BEFORE.filter(v => v !== REFUSED_SAVE_MIGRATION.version), one.version])).toThrow();
    const onePostflight = readFileSync('scripts/one-coaching-generation-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/one-coaching-generation-db-preflight.sql');
    await expect(pg.exec(onePostflight)).rejects.toThrow('ONE_COACHING_GENERATION_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await executeRetrySql(join(DIR, one.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [one.version]);
    ledger.push(one.version);
    await executeRetrySql('scripts/one-coaching-generation-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    await expect(pg.exec(readFileSync('scripts/one-coaching-generation-db-preflight.sql', 'utf8'))).rejects.toThrow('ONE_COACHING_GENERATION_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    const admission = 'public.begin_account_coaching_v1(uuid,uuid,uuid)';
    const admittedIndex = (await pg.query("SELECT pg_get_indexdef('public.account_coaching_admitted_by_take'::regclass) AS body")).rows[0].body;
    const admitBody = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${admission}')) AS body`)).rows[0].body;
    for (const [drift, restore] of [[admitBody.replace(/BEGIN/, 'BEGIN /* drift */'), admitBody],
      [`GRANT EXECUTE ON FUNCTION ${admission} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${admission} FROM authenticated`],
      ['DROP INDEX public.account_coaching_admitted_by_take; CREATE INDEX account_coaching_admitted_by_take ON public.account_coaching_operations(user_id)',
        `DROP INDEX public.account_coaching_admitted_by_take; ${admittedIndex}`]]) {
      await pg.exec(drift);
      await expect(pg.exec(onePostflight)).rejects.toThrow('ONE_COACHING_GENERATION_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
    }
    await pg.exec(onePostflight);
    expect((await verify()).passed).toBe(true);

    // The charged coaching day: just as independent, admitted only as the last row, with or without one generation before it.
    const day = COACHING_CHARGED_DAY_MIGRATION;
    for (const before of [BEFORE, [...BEFORE, retry.version], [...BEFORE, one.version], ledger]) expect(() => contract([...before, day.version])).not.toThrow();
    expect(() => contract([...BEFORE, day.version, one.version])).toThrow();
    expect(() => contract([...BEFORE.filter(v => v !== REFUSED_SAVE_MIGRATION.version), day.version])).toThrow();
    const dayPostflight = readFileSync('scripts/coaching-charged-day-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/coaching-charged-day-db-preflight.sql');
    await expect(pg.exec(dayPostflight)).rejects.toThrow('COACHING_CHARGED_DAY_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await executeRetrySql(join(DIR, day.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [day.version]);
    ledger.push(day.version);
    await executeRetrySql('scripts/coaching-charged-day-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    await expect(pg.exec(readFileSync('scripts/coaching-charged-day-db-preflight.sql', 'utf8'))).rejects.toThrow('COACHING_CHARGED_DAY_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    const counting = 'public.consume_ai_suggestion_quota__unguarded(integer)';
    const countingBody = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${counting}')) AS body`)).rows[0].body;
    for (const [drift, restore] of [[countingBody.replace(/BEGIN/, 'BEGIN /* drift */'), countingBody],
      [`GRANT EXECUTE ON FUNCTION ${counting} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${counting} FROM authenticated`]]) {
      await pg.exec(drift);
      await expect(pg.exec(dayPostflight)).rejects.toThrow('COACHING_CHARGED_DAY_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
    }
    await pg.exec(dayPostflight);
    expect((await verify()).passed).toBe(true);

    // The deciding check of each Focus point: also independent, admitted only as the last row, with or without the two before it.
    const decided = FOCUS_DECIDED_BY_MIGRATION;
    for (const before of [BEFORE, [...BEFORE, retry.version], [...BEFORE, one.version], [...BEFORE, day.version], ledger]) expect(() => contract([...before, decided.version])).not.toThrow();
    expect(() => contract([...BEFORE, decided.version, day.version])).toThrow();
    expect(() => contract([...BEFORE.filter(v => v !== REFUSED_SAVE_MIGRATION.version), decided.version])).toThrow();
    const decidedPostflight = readFileSync('scripts/focus-point-decided-by-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/focus-point-decided-by-db-preflight.sql');
    await expect(pg.exec(decidedPostflight)).rejects.toThrow('FOCUS_DECIDED_BY_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await executeRetrySql(join(DIR, decided.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [decided.version]);
    ledger.push(decided.version);
    await executeRetrySql('scripts/focus-point-decided-by-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    await expect(pg.exec(readFileSync('scripts/focus-point-decided-by-db-preflight.sql', 'utf8'))).rejects.toThrow('FOCUS_DECIDED_BY_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    const finalize = 'public.objective_finalize_evidence_v1__unguarded(uuid,jsonb)';
    const finalizeBody = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${finalize}')) AS body`)).rows[0].body;
    const closed = 'objective_evidence_decided_by_closed';
    const closedCheck = (await pg.query(`SELECT pg_get_constraintdef(oid) AS body FROM pg_constraint WHERE conname='${closed}'`)).rows[0].body;
    for (const [drift, restore] of [[finalizeBody.replace(/BEGIN/, 'BEGIN /* drift */'), finalizeBody],
      [`GRANT EXECUTE ON FUNCTION ${finalize} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${finalize} FROM authenticated`],
    ]) {
      await pg.exec(drift);
      await expect(pg.exec(decidedPostflight)).rejects.toThrow('FOCUS_DECIDED_BY_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      // A widened grant is refused by the partial-coverage check, which reads this body's grants first.
      await expect(verify()).rejects.toThrow(/T2 (catalog mismatch|Focus Points partial coverage catalog or ACL mismatch)/);
      await pg.exec(restore);
    }
    // The table is proven by this postflight alone.
    for (const [drift, restore] of [
      [`ALTER TABLE public.objective_evidence DROP CONSTRAINT ${closed}, ADD CONSTRAINT ${closed} CHECK (true)`,
        `ALTER TABLE public.objective_evidence DROP CONSTRAINT ${closed}, ADD CONSTRAINT ${closed} ${closedCheck}`],
      ['ALTER TABLE public.objective_evidence DISABLE ROW LEVEL SECURITY', 'ALTER TABLE public.objective_evidence ENABLE ROW LEVEL SECURITY'],
      ['CREATE POLICY drift ON public.objective_evidence FOR UPDATE TO authenticated USING (true)', 'DROP POLICY drift ON public.objective_evidence']]) {
      await pg.exec(drift);
      await expect(pg.exec(decidedPostflight)).rejects.toThrow('FOCUS_DECIDED_BY_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await pg.exec(restore);
    }
    // CONTROL: the platform's default table grants, which production may carry and row security makes harmless, are not drift.
    await pg.exec('GRANT ALL ON public.objective_evidence TO anon, authenticated');
    await pg.exec(decidedPostflight);
    expect((await verify()).passed).toBe(true);

    // Transcript points: also independent, admitted only as the last row, with or without the three before it.
    const points = TRANSCRIPT_POINTS_MIGRATION;
    for (const before of [BEFORE, [...BEFORE, retry.version], [...BEFORE, one.version], [...BEFORE, day.version], [...BEFORE, decided.version], ledger]) expect(() => contract([...before, points.version])).not.toThrow();
    expect(() => contract([...BEFORE, points.version, decided.version])).toThrow();
    const pointsPostflight = readFileSync('scripts/transcript-points-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/transcript-points-db-preflight.sql');
    await expect(pg.exec(pointsPostflight)).rejects.toThrow('TRANSCRIPT_POINTS_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await executeRetrySql(join(DIR, points.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [points.version]);
    ledger.push(points.version);
    await executeRetrySql('scripts/transcript-points-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    await expect(pg.exec(readFileSync('scripts/transcript-points-db-preflight.sql', 'utf8'))).rejects.toThrow('TRANSCRIPT_POINTS_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    const saver = 'public.save_transcript_points_v1(uuid,uuid,integer,jsonb,jsonb)';
    const guard = 'public.guard_transcript_points_write_v1()';
    const bodyOf = async fn => (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${fn}')) AS body`)).rows[0].body;
    const [saverBody, guardBody] = [await bodyOf(saver), await bodyOf(guard)];
    for (const [drift, restore] of [[saverBody.replace(/BEGIN/, 'BEGIN /* drift */'), saverBody],
      [`GRANT EXECUTE ON FUNCTION ${saver} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${saver} FROM authenticated`],
      [`REVOKE EXECUTE ON FUNCTION ${saver} FROM service_role`, `GRANT EXECUTE ON FUNCTION ${saver} TO service_role`],
      [`ALTER FUNCTION ${guard} SECURITY DEFINER`, guardBody]]) {
      await pg.exec(drift);
      await expect(pg.exec(pointsPostflight)).rejects.toThrow('TRANSCRIPT_POINTS_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
      if (drift.startsWith('ALTER FUNCTION')) await pg.exec(`ALTER FUNCTION ${guard} SECURITY INVOKER`);
    }
    // The column and its guard triggers are proven by this postflight alone.
    for (const [drift, restore] of [
      ['ALTER TABLE public.sessions DISABLE TRIGGER a_guard_transcript_points_update', 'ALTER TABLE public.sessions ENABLE TRIGGER a_guard_transcript_points_update'],
      ["ALTER TABLE public.sessions ALTER COLUMN transcript_points SET DEFAULT '{}'::jsonb", 'ALTER TABLE public.sessions ALTER COLUMN transcript_points DROP DEFAULT']]) {
      await pg.exec(drift);
      await expect(pg.exec(pointsPostflight)).rejects.toThrow('TRANSCRIPT_POINTS_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await pg.exec(restore);
    }
    await pg.exec(pointsPostflight);
    expect((await verify()).passed).toBe(true);

    // The feedback reply address: also independent, admitted only as the last row.
    const reply = FEEDBACK_REPLY_EMAIL_MIGRATION;
    for (const before of [BEFORE, [...BEFORE, points.version], ledger]) expect(() => contract([...before, reply.version])).not.toThrow();
    expect(() => contract([...BEFORE, reply.version, points.version])).toThrow();
    const replyPostflight = readFileSync('scripts/feedback-reply-email-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/feedback-reply-email-db-preflight.sql');
    await expect(pg.exec(replyPostflight)).rejects.toThrow('FEEDBACK_REPLY_EMAIL_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await executeRetrySql(join(DIR, reply.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [reply.version]);
    ledger.push(reply.version);
    await executeRetrySql('scripts/feedback-reply-email-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    await expect(pg.exec(readFileSync('scripts/feedback-reply-email-db-preflight.sql', 'utf8'))).rejects.toThrow('FEEDBACK_REPLY_EMAIL_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    const ownerCheck = 'public.enforce_report_session_ownership()';
    const ownerCheckBody = await bodyOf(ownerCheck);
    const safe = 'user_issue_reports_reply_email_safe';
    const safeCheck = (await pg.query(`SELECT pg_get_constraintdef(oid) AS body FROM pg_constraint WHERE conname='${safe}'`)).rows[0].body;
    for (const [drift, restore] of [[ownerCheckBody.replace(/NEW\.reply_email := NULL;/, 'NULL;'), ownerCheckBody],
      ['ALTER TABLE public.user_issue_reports DISABLE TRIGGER trg_enforce_report_session_ownership', 'ALTER TABLE public.user_issue_reports ENABLE TRIGGER trg_enforce_report_session_ownership'],
      [`ALTER TABLE public.user_issue_reports DROP CONSTRAINT ${safe}`, `ALTER TABLE public.user_issue_reports ADD CONSTRAINT ${safe} ${safeCheck}`],
      ['CREATE POLICY drift ON public.user_issue_reports FOR SELECT TO authenticated USING (true)', 'DROP POLICY drift ON public.user_issue_reports'],
      ['ALTER TABLE public.user_issue_reports DISABLE ROW LEVEL SECURITY', 'ALTER TABLE public.user_issue_reports ENABLE ROW LEVEL SECURITY']]) {
      await pg.exec(drift);
      await expect(pg.exec(replyPostflight)).rejects.toThrow('FEEDBACK_REPLY_EMAIL_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await pg.exec(restore);
    }
    // CONTROL: the platform's default table grants are not drift, because row security decides who reads.
    await pg.exec('GRANT ALL ON public.user_issue_reports TO anon, authenticated');
    await pg.exec(replyPostflight);
    expect((await verify()).passed).toBe(true);

    // Deletion for paying customers needs both earlier deletion migrations, is the last row, and leaves every other expectation as it was.
    const paid = PAID_ACCOUNT_DELETION_MIGRATION;
    expect(() => contract([...BEFORE, paid.version])).toThrow();
    expect(() => contract([...BEFORE, NEVER.version, paid.version])).toThrow();
    expect(() => contract([...BEFORE, NEVER.version, DELETION_ADMISSION_MIGRATION.version, paid.version])).not.toThrow();
    expect(() => contract([...ledger.filter(v => v !== points.version && v !== reply.version), paid.version, points.version])).toThrow();
    // Production order: deletion admission is still held there, so it is applied after the later independent rows, just before this one.
    await apply(DELETION_ADMISSION_MIGRATION);
    ledger.sort();
    expect((await verify()).passed).toBe(true);
    await apply(paid);
    await pg.exec(readFileSync('scripts/account-deletion-db-postflight.sql', 'utf8'));
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    const portal = 'public.begin_account_portal_v1(uuid, jsonb)';
    await pg.exec(`GRANT EXECUTE ON FUNCTION ${portal} TO authenticated`);
    await expect(verify()).rejects.toThrow(`T2 catalog mismatch: function:${portal}`);
    await pg.exec(`REVOKE EXECUTE ON FUNCTION ${portal} FROM authenticated`);
    expect((await verify()).passed).toBe(true);

    // The refund follow-up signal is applied last although its version sorts early: it needs all four of this release's other updates.
    const refund = STRIPE_REFUND_FOLLOWUPS_MIGRATION;
    expect(() => contract([...ledger, refund.version].sort())).not.toThrow();
    for (const missing of [DELETION_ADMISSION_MIGRATION, points, reply, paid]) {
      expect(() => contract([...ledger.filter(v => v !== missing.version), refund.version].sort())).toThrow();
    }
    const refundPreflight = readFileSync('scripts/stripe-refund-followups-db-preflight.sql', 'utf8');
    const refundPostflight = readFileSync('scripts/stripe-refund-followups-db-postflight.sql', 'utf8');
    await executeRetrySql('scripts/stripe-refund-followups-db-preflight.sql');
    await expect(pg.exec(refundPostflight)).rejects.toThrow('REFUND_FOLLOWUPS_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    // Order: with any of the four not recorded, the preflight refuses.
    await pg.query('DELETE FROM supabase_migrations.schema_migrations WHERE version=$1', [paid.version]);
    await expect(pg.exec(refundPreflight)).rejects.toThrow('REFUND_FOLLOWUPS_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [paid.version]);
    await apply(refund);
    ledger.sort();
    await executeRetrySql('scripts/stripe-refund-followups-db-postflight.sql');
    expect((await verify()).passed).toBe(true);
    await expect(pg.exec(refundPreflight)).rejects.toThrow('REFUND_FOLLOWUPS_LEDGER_MISMATCH');
    await pg.exec('ROLLBACK');
    const recorder = 'public.record_stripe_refund_followup(text,text,boolean,text)';
    const closer = 'public.reconcile_stripe_refund_followup(text,text,text,text)';
    const recorderBody = await bodyOf(recorder);
    const signals = 'public.stripe_refund_followups';
    const [reasonRule] = (await pg.query(`SELECT conname, pg_get_constraintdef(oid) AS body FROM pg_constraint
      WHERE conrelid='${signals}'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%partial_refund%'`)).rows;
    for (const [drift, restore] of [[recorderBody.replace(/BEGIN/, 'BEGIN /* drift */'), recorderBody],
      [`GRANT EXECUTE ON FUNCTION ${recorder} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${recorder} FROM authenticated`],
      [`REVOKE EXECUTE ON FUNCTION ${recorder} FROM service_role`, `GRANT EXECUTE ON FUNCTION ${recorder} TO service_role`],
      [`GRANT EXECUTE ON FUNCTION ${closer} TO service_role`, `REVOKE EXECUTE ON FUNCTION ${closer} FROM service_role`],
      [`GRANT SELECT ON ${signals} TO service_role`, `REVOKE SELECT ON ${signals} FROM service_role`],
      [`ALTER TABLE ${signals} DISABLE ROW LEVEL SECURITY`, `ALTER TABLE ${signals} ENABLE ROW LEVEL SECURITY`],
      [`CREATE POLICY drift ON ${signals} FOR SELECT TO authenticated USING (true)`, `DROP POLICY drift ON ${signals}`],
      [`ALTER TABLE ${signals} ALTER COLUMN status DROP DEFAULT`, `ALTER TABLE ${signals} ALTER COLUMN status SET DEFAULT 'unresolved'`],
      [`ALTER TABLE ${signals} DROP CONSTRAINT ${reasonRule.conname}`, `ALTER TABLE ${signals} ADD CONSTRAINT ${reasonRule.conname} ${reasonRule.body}`]]) {
      await pg.exec(drift);
      await expect(pg.exec(refundPostflight)).rejects.toThrow('REFUND_FOLLOWUPS_CATALOG_MISMATCH');
      await pg.exec('ROLLBACK');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
    }
    await pg.exec(refundPostflight);
    expect((await verify()).passed).toBe(true);

    // The service-only grants are the last row, directly after paid deletion, and move no other expectation.
    const grants = SERVICE_ONLY_RPC_GRANTS_MIGRATION;
    expect(() => contract([...ledger.filter(v => v !== paid.version), grants.version])).toThrow();
    expect(() => contract([...ledger.filter(v => v !== paid.version), grants.version, paid.version])).toThrow();
    expect(() => contract([...ledger, grants.version, '20261229210001'])).toThrow();
    await apply(grants);
    const grantsVerify = readFileSync('scripts/service-only-rpc-grants-db-verify.sql', 'utf8');
    await pg.exec(grantsVerify);
    // The exact apply's own check, not this catalog, is what refuses a reopened or missing permission.
    const webhook = 'public.process_stripe_webhook_event(text, text, text, uuid, text, text)';
    for (const [drift, restore] of [[`GRANT EXECUTE ON FUNCTION ${webhook} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${webhook} FROM authenticated`],
      [`REVOKE EXECUTE ON FUNCTION ${webhook} FROM service_role`, `GRANT EXECUTE ON FUNCTION ${webhook} TO service_role`]]) {
      await pg.exec(drift);
      await expect(pg.exec(grantsVerify)).rejects.toThrow('service-only routine privilege verification failed');
      await pg.exec('ROLLBACK');
      await pg.exec(restore);
    }
    await pg.exec(grantsVerify);
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    expect(contract(ledger).expected).toEqual(contract(ledger.slice(0, -1)).expected);
    expect(contract(ledger).inventory).toEqual(contract(ledger.slice(0, -1)).inventory);

    // A finished zero filler count is the last row, directly after those grants, and moves only the Progress evaluation.
    const finished = FINISHED_ZERO_FILLER_MIGRATION;
    const evaluation = 'function:public.record_progress_evaluation(uuid)';
    const [before, after] = ['preflight', 'postflight'].map(kind => readFileSync(`scripts/finished-zero-filler-db-${kind}.sql`, 'utf8'));
    const refused = async (sql, code) => { await expect(pg.exec(sql)).rejects.toThrow(code); await pg.exec('ROLLBACK'); };
    expect(() => contract([...ledger.filter(v => v !== grants.version), finished.version])).toThrow();
    expect(() => contract([...ledger, finished.version, '20261231140001'])).toThrow();
    await executeRetrySql('scripts/finished-zero-filler-db-preflight.sql');
    await refused(after, 'FINISHED_ZERO_FILLER_LEDGER_MISMATCH');
    await executeRetrySql(join(DIR, finished.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [finished.version]);
    ledger.push(finished.version);
    await executeRetrySql('scripts/finished-zero-filler-db-postflight.sql');
    await refused(before, 'FINISHED_ZERO_FILLER_LEDGER_MISMATCH');
    const [was, now] = [contract(ledger.slice(0, -1)).expected, contract(ledger).expected];
    expect(Object.keys(now).filter(key => now[key] !== was[key])).toEqual([evaluation]);
    expect(Object.keys(now)).toEqual(Object.keys(was));
    const c1Of = installedRows => contract(installedRows).c1.functions.map(fn => [fn.signature, JSON.stringify(fn.expected)]);
    const c1Before = new Map(c1Of(ledger.slice(0, -1)));
    expect(c1Of(ledger).filter(([name, body]) => c1Before.get(name) !== body).map(([name]) => name)).toEqual(['public.record_progress_evaluation(uuid)']);
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    // Its own check refuses the old function under the new ledger row, and a retention pin that does not match.
    const signature = "'public.record_progress_evaluation(uuid)'";
    const [{ definition }] = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure(${signature})) AS definition`)).rows;
    await pg.exec(definition.replace("= '2'::jsonb", "= '3'::jsonb"));
    await refused(after, 'FINISHED_ZERO_FILLER_CATALOG_MISMATCH');
    await pg.exec(definition);
    await pg.exec(`UPDATE public.transcript_retention_function_pins SET definition_md5=md5('other') WHERE signature=${signature}`);
    await refused(after, 'FINISHED_ZERO_FILLER_CATALOG_MISMATCH');
    await pg.exec(`UPDATE public.transcript_retention_function_pins SET definition_md5=md5(pg_get_functiondef(to_regprocedure(signature))) WHERE signature=${signature}`);
    await pg.exec(after);

    // The one-operation coaching charge is the last row, directly after that count: one new function, one new column.
    const chargeOnce = COACHING_CHARGE_ONCE_MIGRATION;
    const once = 'public.consume_ai_suggestion_quota_once_v1(uuid,uuid,integer)';
    const [chargeBefore, chargeAfter] = ['preflight', 'postflight'].map(kind => readFileSync(`scripts/coaching-charge-once-db-${kind}.sql`, 'utf8'));
    expect(() => contract([...ledger.filter(v => v !== finished.version), chargeOnce.version])).toThrow();
    expect(() => contract([...ledger, chargeOnce.version, '20261231213501'])).toThrow();
    await executeRetrySql('scripts/coaching-charge-once-db-preflight.sql');
    await refused(chargeAfter, 'COACHING_CHARGE_ONCE_LEDGER_MISMATCH');
    await executeRetrySql(join(DIR, chargeOnce.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [chargeOnce.version]);
    ledger.push(chargeOnce.version);
    await executeRetrySql('scripts/coaching-charge-once-db-postflight.sql');
    await refused(chargeBefore, 'COACHING_CHARGE_ONCE_LEDGER_MISMATCH');
    const [unkeyed, keyed] = [contract(ledger.slice(0, -1)).expected, contract(ledger).expected];
    expect(Object.keys(keyed).filter(key => keyed[key] !== unkeyed[key]).sort()).toEqual([
      'function:public.consume_ai_suggestion_quota_once_v1(uuid, uuid, integer)', 'table:public.account_coaching_operations']);
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    // Both checks refuse a changed body, an opened permission, a readable receipt and a changed column.
    const [{ definition: onceBody }] = (await pg.query(`SELECT pg_get_functiondef('${once}'::regprocedure) AS definition`)).rows;
    const operations = 'public.account_coaching_operations';
    for (const [drift, restore] of [[onceBody.replace(/BEGIN/, 'BEGIN /* drift */'), onceBody],
      [`GRANT EXECUTE ON FUNCTION ${once} TO service_role`, `REVOKE EXECUTE ON FUNCTION ${once} FROM service_role`],
      [`REVOKE EXECUTE ON FUNCTION ${once} FROM authenticated`, `GRANT EXECUTE ON FUNCTION ${once} TO authenticated`],
      [`GRANT SELECT (quota_receipt) ON ${operations} TO authenticated`, `REVOKE SELECT (quota_receipt) ON ${operations} FROM authenticated`],
      [`ALTER TABLE ${operations} ALTER COLUMN quota_receipt SET DEFAULT '{}'::jsonb`, `ALTER TABLE ${operations} ALTER COLUMN quota_receipt DROP DEFAULT`]]) {
      await pg.exec(drift);
      await refused(chargeAfter, 'COACHING_CHARGE_ONCE_CATALOG_MISMATCH');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
    }
    await pg.exec(chargeAfter);
    expect((await verify()).passed).toBe(true);

    // The one-method average pace is the last row, directly after that charge: one function body and nothing else.
    const onePace = ONE_PACE_METHOD_MIGRATION;
    const pace = 'public.get_analytics_summary__unguarded(uuid)';
    const [paceBefore, paceAfter] = ['preflight', 'postflight'].map(kind => readFileSync(`scripts/one-pace-method-db-${kind}.sql`, 'utf8'));
    expect(() => contract([...ledger.filter(v => v !== chargeOnce.version), onePace.version])).toThrow();
    expect(() => contract([...ledger, onePace.version, '20270102140001'])).toThrow();
    await executeRetrySql('scripts/one-pace-method-db-preflight.sql');
    await refused(paceAfter, 'ONE_PACE_METHOD_LEDGER_MISMATCH');
    await executeRetrySql(join(DIR, onePace.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [onePace.version]);
    ledger.push(onePace.version);
    await executeRetrySql('scripts/one-pace-method-db-postflight.sql');
    await refused(paceBefore, 'ONE_PACE_METHOD_LEDGER_MISMATCH');
    const [kept, paced] = [contract(ledger.slice(0, -1)).expected, contract(ledger).expected];
    expect(Object.keys(paced).filter(key => paced[key] !== kept[key])).toEqual([`function:${pace}`]);
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    // Both checks refuse a changed body and a changed permission.
    const [{ definition: paceBody }] = (await pg.query(`SELECT pg_get_functiondef('${pace}'::regprocedure) AS definition`)).rows;
    for (const [drift, restore] of [[paceBody.replace(/BEGIN/, 'BEGIN /* drift */'), paceBody],
      [`GRANT EXECUTE ON FUNCTION ${pace} TO anon`, `REVOKE EXECUTE ON FUNCTION ${pace} FROM anon`],
      [`GRANT EXECUTE ON FUNCTION ${pace} TO service_role`, `REVOKE EXECUTE ON FUNCTION ${pace} FROM service_role`],
      [`GRANT EXECUTE ON FUNCTION ${pace} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${pace} FROM authenticated`]]) {
      await pg.exec(drift);
      await refused(paceAfter, 'ONE_PACE_METHOD_CATALOG_MISMATCH');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
    }
    await pg.exec(paceAfter);
    expect((await verify()).passed).toBe(true);

    // Removing one saved transcript is the last row, directly after that pace: one new function and nothing else.
    const removal = REMOVE_SAVED_TRANSCRIPT_MIGRATION;
    const remove = 'public.remove_saved_transcript_v1(uuid)';
    const [removeBefore, removeAfter] = ['preflight', 'postflight'].map(kind => readFileSync(`scripts/remove-saved-transcript-db-${kind}.sql`, 'utf8'));
    expect(() => contract([...ledger.filter(v => v !== onePace.version), removal.version])).toThrow();
    expect(() => contract([...ledger, removal.version, '20270102150001'])).toThrow();
    await executeRetrySql('scripts/remove-saved-transcript-db-preflight.sql');
    await refused(removeAfter, 'REMOVE_SAVED_TRANSCRIPT_LEDGER_MISMATCH');
    await executeRetrySql(join(DIR, removal.file));
    await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [removal.version]);
    ledger.push(removal.version);
    await executeRetrySql('scripts/remove-saved-transcript-db-postflight.sql');
    await refused(removeBefore, 'REMOVE_SAVED_TRANSCRIPT_LEDGER_MISMATCH');
    const [withPace, removable] = [contract(ledger.slice(0, -1)).expected, contract(ledger).expected];
    expect(Object.keys(removable).filter(key => removable[key] !== withPace[key])).toEqual([`function:${remove}`]);
    expect(await verify()).toMatchObject({ profile: 'post-129-completion-settlement', passed: true });
    // Both checks refuse a changed body and a changed permission.
    const [{ definition: removeBody }] = (await pg.query(`SELECT pg_get_functiondef('${remove}'::regprocedure) AS definition`)).rows;
    for (const [drift, restore] of [[removeBody.replace(/BEGIN/, 'BEGIN /* drift */'), removeBody],
      [`GRANT EXECUTE ON FUNCTION ${remove} TO anon`, `REVOKE EXECUTE ON FUNCTION ${remove} FROM anon`],
      [`GRANT EXECUTE ON FUNCTION ${remove} TO service_role`, `REVOKE EXECUTE ON FUNCTION ${remove} FROM service_role`],
      [`REVOKE EXECUTE ON FUNCTION ${remove} FROM authenticated`, `GRANT EXECUTE ON FUNCTION ${remove} TO authenticated`]]) {
      await pg.exec(drift);
      await refused(removeAfter, 'REMOVE_SAVED_TRANSCRIPT_CATALOG_MISMATCH');
      await expect(verify()).rejects.toThrow(/T2 catalog mismatch/);
      await pg.exec(restore);
    }
    await pg.exec(removeAfter);
    expect((await verify()).passed).toBe(true);

    // An Edge release that switches deletion off itself reads the same ledger while deletion may still be on. Every other rule holds.
    const current = contract(ledger);
    const earlyRows = async () => (await pg.exec(t2BeforeDeletionOffQuery(current))).filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
    const early = async () => assertT2BeforeDeletionOff(current, await earlyRows());
    const deletion = (enabled, scopeDigest) => pg.query('UPDATE public.account_completion_configuration SET enabled=$1, scope_digest=$2', [enabled, scopeDigest]);
    const strictOff = await snapshot(current), earlyOff = await earlyRows();
    expect(earlyOff).toEqual([...strictOff, 'off']);
    expect(await early()).toMatchObject({ deletion: 'off', passed: true });
    await deletion(true, 'd'.repeat(64));
    const on = await earlyRows();
    expect(on.at(-1)).toBe('on');
    expect(JSON.stringify(on)).not.toContain('d'.repeat(64));
    expect(await early()).toEqual({ ...assertT2ReleaseSnapshot(current, strictOff), deletion: 'on', disabled: { passed: true, checks: ['billing_disabled'] } });
    await expect(verify()).rejects.toThrow('completion is not OFF and unbound');
    // The real command, as the release job starts it: the earlier check passes with deletion on, the strict one never does.
    const dir = mkdtempSync(join(tmpdir(), 'before-deletion-off-'));
    try {
      // The stand-in below uses require; say so, because a temporary folder inside this repository would make it an ES module.
      writeFileSync(join(dir, 'package.json'), '{"type":"commonjs"}');
      writeFileSync(join(dir, 'psql'), `#!${process.execPath}
const fs=require('node:fs'),rows=JSON.parse(fs.readFileSync(process.env.T2_TEST_ROWS,'utf8')),query=process.argv.at(-1);
if(!query.includes('READ ONLY')||!process.env.PGOPTIONS.includes('default_transaction_read_only=on'))process.exit(9);
console.log(query.includes('objects AS')?rows.join('\\n'):rows[0]);
`);
      chmodSync(join(dir, 'psql'), 0o700);
      const command = (version, rows) => {
        writeFileSync(join(dir, 'rows.json'), JSON.stringify(rows));
        const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/t2-migration-postflight.mjs', 'verify', version], { encoding: 'utf8', timeout: 20_000,
          env: { PATH: `${dir}:${process.env.PATH}`, REQUIRE_COACHING_CHECKS: '1', T2_TEST_ROWS: join(dir, 'rows.json') } });
        return { status, stdout, stderr };
      };
      expect(JSON.parse(command('before-deletion-off', on).stdout)).toMatchObject({ version: 'before-deletion-off', deletion: 'on', passed: true });
      expect(JSON.parse(command('before-deletion-off', earlyOff).stdout)).toMatchObject({ deletion: 'off', passed: true });
      expect(command('edge-release', strictOff).status).toBe(0);
      expect(command('edge-release', on.slice(0, -1))).toMatchObject({ status: 1, stdout: '' });
      const changed = (rows, index, value) => rows.map((row, at) => (at === index ? value : row));
      const both = JSON.parse(on[6]);
      for (const broken of [
        changed(on, 1, '{}'), changed(on, 3, 'false'), changed(on, 5, 'false'), on.slice(0, 6), on.slice(0, -1), on.slice(0, 7), [], changed(on, 0, '[]'),
        changed(on, on.length - 1, 'off'), changed(on, on.length - 1, 'invalid'), changed(on, on.length - 1, ''), changed(earlyOff, earlyOff.length - 1, 'on'), strictOff,
        changed(on, 2, JSON.stringify({ billing_disabled: false, completion_disabled: false })),
        changed(on, 2, JSON.stringify({ billing_disabled: true, completion_disabled: null })),
        changed(on, 2, JSON.stringify({ billing_disabled: true })), changed(on, 2, 'null'),
        // The two reads of the one row disagree, or the row is missing or repeated.
        changed(on, 2, strictOff[2]), changed(on, 6, strictOff[6]),
        changed(on, 6, JSON.stringify({ ...both, completion: { rows: 0, disabledUnbound: false } })),
        changed(on, 6, JSON.stringify({ ...both, completion: { rows: 2, disabledUnbound: false } })),
      ]) expect(command('before-deletion-off', broken)).toMatchObject({ status: 1, stdout: '' });
    // Half-set rows are neither on nor off: bound without being enabled, or enabled without a scope.
    for (const [enabled, scopeDigest] of [[false, 'd'.repeat(64)], [true, null]]) {
      await deletion(enabled, scopeDigest);
      const half = await earlyRows();
      expect(half.at(-1)).toBe('invalid');
      await expect(early()).rejects.toThrow('not one coherent on or off row');
      expect(command('before-deletion-off', half)).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('not one coherent on or off row') });
      await expect(verify()).rejects.toThrow('completion is not OFF and unbound');
    }
    await deletion(true, 'd'.repeat(64));
    // With deletion on, a changed database object is still found before the switch-off.
    await pg.exec(`GRANT EXECUTE ON FUNCTION ${once} TO service_role`);
    await expect(early()).rejects.toThrow(/T2 catalog mismatch/);
    await pg.exec(`REVOKE EXECUTE ON FUNCTION ${once} FROM service_role`);
    await pg.query('DELETE FROM public.account_completion_configuration');
    await expect(early()).rejects.toThrow('not one coherent on or off row');
    // The table allows one row only, so a second one is shown to the same query through a stand-in table.
    const state = t2BeforeDeletionOffQuery(current).split('\n').slice(-5, -1).join('\n').replace('public.account_completion_configuration', 'two_rows');
    expect(state.startsWith('SELECT CASE')).toBe(true);
    for (const [rows, word] of [["(true,true,'x')", 'on'], ['(true,false,NULL)', 'off'], ["(true,true,'x'),(true,true,'x')", 'invalid'], ['(true,false,NULL),(true,false,NULL)', 'invalid']]) {
      const seen = await pg.query(`WITH two_rows(singleton,enabled,scope_digest) AS (VALUES ${rows}) ${state.replace(';', '')}`);
      expect(Object.values(seen.rows[0])).toEqual([word]);
    }
    await pg.query('INSERT INTO public.account_completion_configuration(singleton) VALUES(true)');
    expect((await verify()).passed).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});
