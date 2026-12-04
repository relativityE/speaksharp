// @vitest-environment node
// Bounded PostgreSQL-WASM catalog controls, not native126 or production proof.
import { afterAll, describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertT2Sources, assertT2Catalog, t2CatalogQuery, T2_VERSIONS, T2_INVENTORY,
  t2ExpectedCatalog, t2DisabledQuery, assertT2Disabled, t2AdmissionQuery, t2LedgerQuery,
  t2ReleaseLedgerQuery, t2ReleaseContract, t2ReleaseSnapshotQuery, assertT2ReleaseSnapshot,
  t2KnownAbsentQuery, t2EdgeReleaseContract, CLAUDE_PROVIDER_CATALOG_DELTA, coachingReadinessCatalogQuery, coachingChecksCatalogQuery, focusPartialCatalogQuery, reviewEvidenceCatalogQuery, claudeProviderCatalogQuery, coachingFallbackCatalogQuery } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { CLAUDE_PROVIDER_MIGRATION, COACHING_FALLBACK_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_READINESS_MIGRATION, EXACT_MIGRATION_ALLOWLIST, FOCUS_PARTIAL_MIGRATION, REVIEW_EVIDENCE_MIGRATION } from '../../scripts/lib/exactMigrationGate.mjs';
import { ABANDONMENT_CATALOG_DELTA } from '../../scripts/lib/abandonmentCatalogPins.mjs';
import { FEEDBACK_FENCE_CATALOG_DELTA } from '../../scripts/lib/feedbackFenceCatalogPins.mjs';
import { PAYMENT_WALL_T2_CATALOG_DELTA, PRACTICE_PRIVACY_T2_CATALOG_DELTA, PENDING_NATIVE_PIN } from '../../scripts/lib/paymentWallPrivacyT2CatalogPins.mjs';

// #1811 execution-evidence witness (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS): this file is the registered
// executing consumer of the feedback fence migration. Written only when the quality run binds it, naming the exact bytes that ran.
const FENCE_MIGRATION = 'backend/supabase/migrations/20261114100000_rwt_feedback_fence_1811.sql';
const fenceExecuted = new Map();
afterAll(() => {
  const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
  if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
    phaseId: binding.phaseId, bindingSha256: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
    consumer: 'tests/unit/t2MigrationPostflight.test.js', consumed: [...fenceExecuted.values()] }));
});
import { retirementContract, retirementSnapshotQuery, assertRetirementSnapshot } from '../../scripts/lib/retirementMigrationPostflight.mjs';

const read = name => readFileSync(name, 'utf8');
const source = name => read('backend/supabase/migrations/' + name);
const sources = Object.fromEntries(T2_VERSIONS.map(version => [version,
  source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file)]));
const c1Versions = ['20261024083000', '20261025021046'];

// BEGIN BOUNDED FIXTURE. Platform tables/usage are the existing declared fixture;
// application table/function definitions below are executed from real source.
async function fixture({ historicalTableDefaults = true, platformFunctionDefaults = true } = {}) {
  const db = new PGlite();
  const bootstrap = read('tests/db/account-closure-tokens.integration.test.ts')
    .match(/await db\.exec\(`\n([\s\S]*?)`\);/);
  if (!bootstrap) throw new Error('scoped account fixture absent');
  await db.exec(bootstrap[1]);
  await db.exec(`CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
    SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    SET ROLE closure_owner;`);
  // Native replay includes this earlier default under its object-creating role.
  // Apply only the exact historical TABLE default: existing bootstrap tables and
  // sequence/function defaults are outside this fixture-history correction.
  if (historicalTableDefaults) {
    const grants = source('20251219150000_fix_service_role_permissions.sql')
      .match(/^ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;$/gm);
    if (grants?.length !== 1) throw new Error('exact historical table-default grant absent or ambiguous');
    await db.exec(grants[0]);
  }
  // The immutable Supabase17.6.1.155 replay initializes these function defaults
  // for its creating role. Field-by-field native/source comparison proved this
  // inherited ACL difference in two CREATE OR REPLACE retention functions.
  // This is fixture setup, never a migration or permission-policy correction.
  if (platformFunctionDefaults) await db.exec(
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role');
  for (const name of ['20260812041600_trial_commercial_grant_on_conflict_1294.sql',
    '20260812002000_webhook_lifecycle_completeness_1282.sql']) await db.exec(source(name));
  const canonical = source('20260812041500_flawless_launch_runtime_convergence_1290.sql');
  await db.exec(canonical.split('-- Usage counters remain content-free telemetry.')[0]);
  // The earlier billing slice omits heartbeat_session. The real main baseline
  // already has this routine: retain its exact body AND its stated API ACL.
  const heartbeat = canonical.match(/CREATE OR REPLACE FUNCTION public\.heartbeat_session\([\s\S]*?\$\$;/);
  const heartbeatAcl = canonical.match(/REVOKE EXECUTE ON FUNCTION public\.heartbeat_session\([\s\S]*?TO authenticated, service_role;/);
  if (!heartbeat || !heartbeatAcl) throw new Error('historical heartbeat/ACL source absent');
  await db.exec(heartbeat[0] + '\n' + heartbeatAcl[0]);
  for (const name of ['20261013180000_account_closure_tokens.sql',
    '20261016090000_account_closure_drain_persistence.sql',
    '20261016180000_account_closure_drain_enforcement.sql',
    '20261017200000_checkout_rejection_recovery.sql']) await db.exec(source(name));
  await db.exec(`ALTER TABLE sessions ALTER COLUMN id SET DEFAULT gen_random_uuid(),
    ADD COLUMN created_at timestamptz DEFAULT now(),ADD COLUMN updated_at timestamptz,
    ADD COLUMN title text,ADD COLUMN transcript text,ADD COLUMN total_words int,ADD COLUMN duration int,
    ADD COLUMN filler_counts jsonb,ADD COLUMN filler_words jsonb,ADD COLUMN accuracy double precision,
    ADD COLUMN ground_truth text,ADD COLUMN engine text,ADD COLUMN idempotency_key uuid,
    ADD COLUMN engine_version text,ADD COLUMN model_name text,ADD COLUMN device_type text,
    ADD COLUMN expires_at timestamptz,ADD COLUMN status text,ADD COLUMN next_action_signal jsonb,
    ADD COLUMN status_reason text,ADD COLUMN clarity_score double precision,ADD COLUMN wpm double precision,
    ADD COLUMN pause_metrics jsonb,ADD COLUMN ai_suggestions jsonb,ADD COLUMN custom_words jsonb;
    CREATE TABLE tier_configs(tier_name text PRIMARY KEY,max_concurrent_sessions int);
    CREATE TABLE usage_checkpoints(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),session_id uuid,user_id uuid,
      incremental_seconds int,engine_type text,created_at timestamptz DEFAULT now());
    CREATE FUNCTION update_user_usage(int,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true}'::jsonb $$;`);
  for (const name of [
    '20260801000000_sessions_transcript_state.sql',
    '20260803000000_transcript_retention_newest_two.sql',
    '20260731120000_session_progress_evaluations.sql',
    '20260804000000_transcript_retention_converge_on_save.sql',
    '20260805000000_transcript_retention_preflight.sql',
    '20260819120000_complete_session_v2_atomic_retention_1314.sql',
    '20260908120000_transcript_retention_newest_one.sql',
    '20260607040000_active_recording_lease.sql',
    '20260923120000_one_active_engine_per_account_1476.sql',
    '20260926190000_session_product_marker_1258.sql',
    '20260530170000_ai_suggestion_daily_quota.sql',
    '20260910193000_ai_suggestion_authority_receipt.sql',
    '20260816223606_metrics_only_additive_1306.sql',
    '20260817140000_repoint_analytics_summary_flat_1306.sql',
  ]) await db.exec(source(name));
  // This bounded fixture creates the save RPC from its earlier retention slice
  // after reading the canonical baseline. Replay the latter's exact ACL slice
  // in native chronology; otherwise a platform anon default incorrectly sticks.
  const createAcl = [...canonical.matchAll(/REVOKE EXECUTE ON FUNCTION public\.create_session_and_update_usage\(JSONB, TEXT, UUID, TEXT, TEXT, TEXT\)[\s\S]*?TO authenticated, service_role;/g)];
  if (createAcl.length !== 1) throw new Error('historical save-RPC ACL source absent or ambiguous');
  await db.exec(createAcl[0][0]);
  // Real pre-C1 predecessors, needed by the separately observed release profiles.
  // None replaces a historical T2 object or changes its seven expected states.
  await db.exec(`ALTER TABLE public.sessions ADD COLUMN attribution_status text NOT NULL DEFAULT 'pending';
    CREATE TABLE public.objective_source_recording(session_id uuid PRIMARY KEY,user_id uuid NOT NULL);`);
  for (const name of [
    '20260803010000_session_attribution_authority.sql',
    '20260812030000_progress_cohort_mode_separation_1265.sql',
    '20260924150000_progress_evaluation_filler_counts_authority_1471.sql',
    '20260810120000_retention_purge_ai_suggestions.sql',
    '20261013120000_retention_expiry_without_superuser_1258.sql',
    '20261013140000_retention_expiry_typed_empty_array_1258.sql',
  ]) await db.exec(source(name));
  // The historical ACL remediation precedes #1476. CREATE OR REPLACE preserves
  // its ACL but #1476 restates search_path=public. Apply that exact ACL slice.
  await db.exec(`REVOKE EXECUTE ON FUNCTION public.acquire_recording_lease(uuid,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION public.acquire_recording_lease(uuid,text,boolean) TO authenticated;
    RESET ROLE;`);
  return db;
}
// END BOUNDED FIXTURE.

describe('T2 catalog gate rejects missing or changed evidence', () => {
  it('attests the installed retirement successor and rejects partial state, stale receipts and weakened audit contracts', async () => {
    const version = '20261110173548';
    const migration = source('20261110173548_account_coaching_local_retirement.sql');
    for (const platformFunctionDefaults of [false, true]) {
      const context = platformFunctionDefaults ? 'native-replay' : 'retained-production';
      const db = await fixture({ platformFunctionDefaults });
      const rows = async query => (await db.exec(query)).filter(value => value.rows?.length)
        .map(value => String(Object.values(value.rows[0])[0]));
      try {
        await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY)');
        for (const v of [...T2_VERSIONS, ...c1Versions]) await db.exec(`SET ROLE closure_owner;
          ${source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === v).file)} RESET ROLE;
          INSERT INTO supabase_migrations.schema_migrations VALUES('${v}')`);
        const before = retirementContract(process.cwd(), 'before', version, context);
        const after = retirementContract(process.cwd(), 'after', version, context);
        const prior = { version, targetSha256: before.targetSha256, catalogContext: context,
          rows: await rows(retirementSnapshotQuery(before)) };
        expect(assertRetirementSnapshot(before, prior.rows).passed).toBe(true);
        await db.exec(`SET ROLE closure_owner; ${migration} RESET ROLE`);
        expect(() => assertRetirementSnapshot(before, [])).toThrow();
        const partial = await rows(retirementSnapshotQuery(before));
        expect(() => assertRetirementSnapshot(before, partial)).toThrow();
        expect(() => assertRetirementSnapshot(after, partial, prior)).toThrow();
        await db.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES('${version}')`);
        const installed = await rows(retirementSnapshotQuery(after));
        expect(assertRetirementSnapshot(after, installed, prior).profile).toBe('post-128-retirement');
        function verifyEdgeCli() {
          expect(assertT2ReleaseSnapshot(t2EdgeReleaseContract(process.cwd(), installed[0]), installed).passed).toBe(true);
          // Execute the actual CLI with real database readbacks. Only transport
          // is substituted; no remote connection or mutating query is permitted.
          const dir = mkdtempSync(join(process.cwd(), '.retirement-edge-cli-'));
          try {
            writeFileSync(join(dir, 'psql'), `#!/usr/bin/env node\nimport('node:fs').then(fs=>{
const rows=JSON.parse(fs.readFileSync(process.env.T2_TEST_ROWS,'utf8'));
const query=process.argv.at(-1);
if(!query.includes('READ ONLY')||!process.env.PGOPTIONS.includes('default_transaction_read_only=on'))process.exit(9);
console.log(query.includes('objects AS')?rows.join('\\n'):rows[0]);});\n`);
            chmodSync(join(dir, 'psql'), 0o700);
            const invoke = (readbacks, mode = 'edge-release') => {
              writeFileSync(join(dir, 'rows.json'), JSON.stringify(readbacks));
              return spawnSync(process.execPath, ['scripts/t2-migration-postflight.mjs', 'verify', mode], {
                encoding: 'utf8', timeout: 10_000,
                env: { ...process.env, PATH: dir + ':' + process.env.PATH, T2_TEST_ROWS: join(dir, 'rows.json') },
              });
            };
            expect(invoke(installed).status).toBe(0);
            expect(invoke(prior.rows, 'release').status).toBe(0);
            const denied = invoke(prior.rows);
            expect(denied.status).toBe(1);
            expect(denied.stderr).toContain('requires installed coaching retirement successor');
            for (const broken of [
              [JSON.stringify([...T2_VERSIONS, ...c1Versions, '20261027192550']), ...installed.slice(1)],
              [installed[0], '{}', ...installed.slice(2)],
              [installed[0], installed[1], JSON.stringify({ billing_disabled: false, completion_disabled: true }), ...installed.slice(3)],
            ]) expect(invoke(broken).status).toBe(1);
          } finally { rmSync(dir, { recursive: true, force: true }); }
        }
        if (!platformFunctionDefaults) verifyEdgeCli();
        expect(() => assertRetirementSnapshot(after, installed)).toThrow('prior receipt');
        expect(() => assertRetirementSnapshot(after, installed, { ...prior, targetSha256: '0'.repeat(64) })).toThrow();
        const brokenPrior = structuredClone(prior); brokenPrior.rows[1] = '{}';
        expect(() => assertRetirementSnapshot(after, installed, brokenPrior)).toThrow();
        const snapshot = retirementSnapshotQuery(after).replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '');
        for (const mutation of [
          'GRANT SELECT ON public.account_coaching_local_fences TO service_role',
          'ALTER TABLE public.account_coaching_expiry_fences DISABLE ROW LEVEL SECURITY',
          'ALTER TABLE public.account_coaching_operations DROP CONSTRAINT account_coaching_operations_phase_check',
          'GRANT EXECUTE ON FUNCTION public.finish_account_coaching_local_v1(uuid,uuid,uuid) TO authenticated',
          'UPDATE public.transcript_retention_activation SET activated_at=clock_timestamp()',
          "CREATE OR REPLACE FUNCTION public.guard_unsettled_account_coaching_delete_v1() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$",
          "CREATE FUNCTION public.settle_account_completion_billing_v1(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$",
        ]) {
          const changed = await rows(`BEGIN; ${mutation}; ${snapshot} ROLLBACK;`);
          expect(() => assertRetirementSnapshot(after, changed, prior)).toThrow();
        }
        expect(await rows(retirementSnapshotQuery(after))).toEqual(installed);
      } finally { await db.close(); }
    }
  }, 30_000);
  it('selects only the exact ledger-10 start-abandonment successor; refuses billing129, refund and unknown or reordered ledgers', () => {
    const ledger = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000'];
    const contract = t2ReleaseContract(process.cwd(), ledger);
    expect(contract.profile).toBe('post-1643-abandonment');
    expect(contract.stage).toBe(4);
    expect(contract.pins.map(pin => pin.version)).toEqual(ledger);
    expect(contract.knownAbsent.families).toEqual(['settle_account_completion_billing_v1', '_rwt_feedback_fence_v1', 'clean_rwt_feedback_fence_v1', 'close_rwt_feedback_fence_v1', 'list_unresolved_rwt_feedback_fences_v1', 'open_rwt_feedback_fence_v1', 'verify_rwt_feedback_fence_v1']);
    expect(contract.knownAbsent.tables).toEqual(['rwt_feedback_fences']);
    expect(contract.inventory.functions).toContain('abandon_recording_start_v1');
    expect(contract.inventory.tables).toContain('recording_start_abandonments');
    for (const [key, digest] of Object.entries(ABANDONMENT_CATALOG_DELTA)) expect(contract.expected[key]).toBe(digest);
    expect(t2EdgeReleaseContract(process.cwd(), ledger).profile).toBe('post-1643-abandonment');
    for (const count of [6, 7, 8]) expect(() => t2EdgeReleaseContract(process.cwd(), ledger.slice(0, count)))
      .toThrow('requires installed coaching retirement successor');
    for (const bad of [
      [...ledger, '20261112140000'],                                    // eleven entries
      [...ledger.slice(0, -1), '20261112130000', ledger.at(-1)],        // the withheld refund applied
      [...ledger.slice(0, -1), '20261027192550', ledger.at(-1)],        // the withheld billing129 applied
      [...ledger.slice(0, -2), ledger.at(-1), ledger.at(-2)],           // reordered successors
      [...ledger.slice(0, -2), ledger.at(-1), '20261112133001'],         // abandonment without the retirement
    ]) expect(() => t2ReleaseContract(process.cwd(), bad)).toThrow('ledger');
  });
  it('attests the installed ledger-10 abandonment catalog and refuses widened grants, old bodies and wrong-stage snapshots', async () => {
    for (const platformFunctionDefaults of [false, true]) {
      const context = platformFunctionDefaults ? 'native-replay' : 'retained-production';
      const db = await fixture({ platformFunctionDefaults });
      const rows = async query => (await db.exec(query)).filter(value => value.rows?.length)
        .map(value => String(Object.values(value.rows[0])[0]));
      try {
        await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY)');
        const nine = [...T2_VERSIONS, ...c1Versions, '20261110173548'];
        for (const v of nine) await db.exec(`SET ROLE closure_owner;
          ${source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === v).file)} RESET ROLE;
          INSERT INTO supabase_migrations.schema_migrations VALUES('${v}')`);
        const retired = t2ReleaseContract(process.cwd(), nine, { catalogContext: context });
        const nineRows = await rows(t2ReleaseSnapshotQuery(retired));
        expect(assertT2ReleaseSnapshot(retired, nineRows).profile).toBe('post-128-retirement');
        await db.exec(`SET ROLE closure_owner; ${source('20261112133000_recording_start_abandonment_1643.sql')} RESET ROLE;`);
        // Installed objects without their ledger entry cannot pass as the retirement profile.
        const unrecorded = await rows(t2ReleaseSnapshotQuery(retired));
        expect(() => assertT2ReleaseSnapshot(retired, unrecorded)).toThrow();
        await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES('20261112133000')");
        const ten = [...nine, '20261112133000'];
        const contract = t2ReleaseContract(process.cwd(), ten, { catalogContext: context });
        const installed = await rows(t2ReleaseSnapshotQuery(contract));
        expect(JSON.parse(installed[0])).toEqual(ten);
        expect(assertT2ReleaseSnapshot(contract, installed).profile).toBe('post-1643-abandonment');
        function verifyEdgeCli() {
          expect(assertT2ReleaseSnapshot(t2EdgeReleaseContract(process.cwd(), installed[0]), installed).passed).toBe(true);
          // The actual deploy-workflow executable, with real readbacks; only the psql transport is substituted.
          const dir = mkdtempSync(join(process.cwd(), '.abandonment-edge-cli-'));
          try {
            writeFileSync(join(dir, 'psql'), `#!/usr/bin/env node\nimport('node:fs').then(fs=>{
const rows=JSON.parse(fs.readFileSync(process.env.T2_TEST_ROWS,'utf8'));
const query=process.argv.at(-1);
if(!query.includes('READ ONLY')||!process.env.PGOPTIONS.includes('default_transaction_read_only=on'))process.exit(9);
console.log(query.includes('objects AS')?rows.join('\\n'):rows[0]);});\n`);
            chmodSync(join(dir, 'psql'), 0o700);
            const invoke = (readbacks, mode) => {
              writeFileSync(join(dir, 'rows.json'), JSON.stringify(readbacks));
              return spawnSync(process.execPath, ['scripts/t2-migration-postflight.mjs', 'verify', mode], {
                encoding: 'utf8', timeout: 10_000,
                env: { ...process.env, PATH: dir + ':' + process.env.PATH, T2_TEST_ROWS: join(dir, 'rows.json') },
              });
            };
            expect(invoke(installed, 'edge-release').status).toBe(0);
            expect(invoke(installed, 'release').status).toBe(0);
            expect(invoke([installed[0], '{}', ...installed.slice(2)], 'edge-release').status).toBe(1);
            expect(invoke([JSON.stringify([...ten, '20261112140000']), ...installed.slice(1)], 'edge-release').status).toBe(1);
          } finally { rmSync(dir, { recursive: true, force: true }); }
        }
        if (!platformFunctionDefaults) verifyEdgeCli();
        // The ledger-9 contract refuses the ledger-10 database, and vice versa.
        expect(() => assertT2ReleaseSnapshot(retired, installed)).toThrow();
        expect(() => assertT2ReleaseSnapshot(contract, nineRows)).toThrow();
        const snapshot = t2ReleaseSnapshotQuery(contract).replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '');
        for (const mutation of [
          'GRANT EXECUTE ON FUNCTION public.abandon_recording_start_v1(uuid) TO anon',
          'GRANT EXECUTE ON FUNCTION public.abandon_recording_start_v1(uuid) TO service_role',
          'GRANT SELECT ON public.recording_start_abandonments TO authenticated',
          'ALTER TABLE public.recording_start_abandonments DISABLE ROW LEVEL SECURITY',
          'ALTER FUNCTION public.abandon_recording_start_v1(uuid) SECURITY INVOKER',
          'ALTER FUNCTION public.abandon_recording_start_v1(uuid) RESET search_path',
          `SET ROLE closure_owner; ${source('20261020230653_account_pending_completion_journal_1643.sql').match(/CREATE FUNCTION public\._account_save_lease_obligation_v1\(\)[\s\S]*?\$\$;/)[0].replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')} RESET ROLE`,
        ]) {
          const changed = await rows(`BEGIN; ${mutation}; ${snapshot} ROLLBACK;`);
          expect(() => assertT2ReleaseSnapshot(contract, changed)).toThrow();
        }
        expect(await rows(t2ReleaseSnapshotQuery(contract))).toEqual(installed);
      } finally { await db.close(); }
    }
  }, 60_000);
  it('selects only the exact ledger-11 feedback-fence successor; refuses billing129, refund and unknown or reordered ledgers', () => {
    const ledger = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000'];
    const contract = t2ReleaseContract(process.cwd(), ledger);
    expect(contract.profile).toBe('post-1811-feedback-fence');
    expect(contract.stage).toBe(5);
    expect(contract.pins.map(pin => pin.version)).toEqual(ledger);
    expect(contract.knownAbsent.families).toEqual(['settle_account_completion_billing_v1']);
    expect(contract.knownAbsent.tables).toEqual([]);
    for (const fn of ['_rwt_feedback_fence_v1', 'clean_rwt_feedback_fence_v1', 'close_rwt_feedback_fence_v1', 'list_unresolved_rwt_feedback_fences_v1', 'open_rwt_feedback_fence_v1', 'verify_rwt_feedback_fence_v1']) expect(contract.inventory.functions).toContain(fn);
    expect(contract.inventory.tables).toContain('rwt_feedback_fences');
    expect(contract.inventory.triggers).toContain('zz_rwt_feedback_fence');
    expect(Object.keys(FEEDBACK_FENCE_CATALOG_DELTA)).toHaveLength(8);
    for (const [key, digest] of Object.entries(FEEDBACK_FENCE_CATALOG_DELTA)) expect(contract.expected[key]).toBe(digest);
    for (const [key, digest] of Object.entries(ABANDONMENT_CATALOG_DELTA)) expect(contract.expected[key]).toBe(digest);
    expect(t2EdgeReleaseContract(process.cwd(), ledger).profile).toBe('post-1811-feedback-fence');
    for (const bad of [
      [...ledger, '20261114100001'],                                    // twelve entries
      [...ledger.slice(0, -1), '20261112130000', ledger.at(-1)],        // the withheld refund applied
      [...ledger.slice(0, -1), '20261027192550', ledger.at(-1)],        // the withheld billing129 applied
      [...ledger.slice(0, -2), ledger.at(-1), ledger.at(-2)],           // reordered successors
      [...ledger.slice(0, -2), ledger.at(-1)],                          // the fence without the abandonment
    ]) expect(() => t2ReleaseContract(process.cwd(), bad)).toThrow('ledger');
  });
  it('selects only the exact ledger-12 payment-wall and ledger-13 practice-privacy successors; refuses skipped, reordered, withheld or later ledgers', () => {
    const eleven = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000'];
    const twelve = [...eleven, '20261114170000'], thirteen = [...twelve, '20261117105700'];
    const wall = t2ReleaseContract(process.cwd(), twelve), privacy = t2ReleaseContract(process.cwd(), thirteen);
    expect([wall.profile, wall.stage, privacy.profile, privacy.stage]).toEqual(['post-1863-payment-wall', 6, 'post-1835-practice-privacy', 7]);
    expect(wall.pins.map(pin => pin.version)).toEqual(twelve);
    expect(privacy.pins.map(pin => pin.version)).toEqual(thirteen);
    // Each stage keeps every earlier object (the feedback fence included) and adds only its measured delta.
    const eleventh = t2ReleaseContract(process.cwd(), eleven);
    for (const contract of [wall, privacy]) {
      expect(contract.inventory).toEqual(eleventh.inventory);
      expect(contract.knownAbsent).toEqual(eleventh.knownAbsent);
      for (const [key, digest] of Object.entries(FEEDBACK_FENCE_CATALOG_DELTA)) expect(contract.expected[key]).toBe(digest);
      for (const [key, digest] of Object.entries(PAYMENT_WALL_T2_CATALOG_DELTA)) expect(contract.expected[key]).toBe(digest);
      expect(t2EdgeReleaseContract(process.cwd(), contract.ledger).profile).toBe(contract.profile);
    }
    const changed = (a, b) => Object.keys({ ...a.expected, ...b.expected }).filter(key => a.expected[key] !== b.expected[key]).sort();
    expect(changed(eleventh, wall)).toEqual(Object.keys(PAYMENT_WALL_T2_CATALOG_DELTA).sort());
    expect(changed(wall, privacy)).toEqual(Object.keys(PRACTICE_PRIVACY_T2_CATALOG_DELTA).sort());
    for (const key of Object.keys(PRACTICE_PRIVACY_T2_CATALOG_DELTA)) expect(wall.expected[key]).toBe(eleventh.expected[key]);
    // Every delta key names an object the ledger-11 inventory already attests.
    for (const key of [...Object.keys(PAYMENT_WALL_T2_CATALOG_DELTA), ...Object.keys(PRACTICE_PRIVACY_T2_CATALOG_DELTA)]) {
      expect(Object.hasOwn(eleventh.expected, key)).toBe(true);
    }
    for (const bad of [
      [...eleven, '20261117105700'],                                       // privacy without the payment wall
      [...eleven, '20261117105700', '20261114170000'],                     // reordered successors
      [...eleven, '20261112130000', '20261114170000'],                     // the withheld refund applied
      [...eleven.slice(0, -1), '20261027192550', ...twelve.slice(-2)],     // the withheld billing129 applied
      [...eleven.slice(0, -1), '20261114170000'],                          // the payment wall without the feedback fence
      [...thirteen, '20261117105701'],                                     // an unknown fourteenth entry
    ]) expect(() => t2ReleaseContract(process.cwd(), bad)).toThrow('ledger');
  });

  it('selects the exact ledger-14 #1827 repeat-tip successor with an EMPTY catalog delta; refuses skipped or reordered ledgers', () => {
    const thirteen = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000', '20261114170000', '20261117105700'];
    const fourteen = [...thirteen, '20261119120000'];
    const privacy = t2ReleaseContract(process.cwd(), thirteen), tip = t2ReleaseContract(process.cwd(), fourteen);
    expect([tip.profile, tip.stage]).toEqual(['post-1827-repeat-tip', 8]);
    expect(tip.pins.map(pin => pin.version)).toEqual(fourteen);
    // Nothing the release check attests changes: same inventory, same expected catalog, same known-absent set.
    expect(tip.inventory).toEqual(privacy.inventory);
    expect(tip.expected).toEqual(privacy.expected);
    expect(tip.knownAbsent).toEqual(privacy.knownAbsent);
    expect(t2EdgeReleaseContract(process.cwd(), fourteen).profile).toBe('post-1827-repeat-tip');
    const fifteen = [...fourteen, '20261119200000'];
    const cleanup = t2ReleaseContract(process.cwd(), fifteen);
    expect([cleanup.profile, cleanup.stage]).toEqual(['post-1906-save-journal-cleanup', 9]);
    expect(cleanup.inventory).toEqual(tip.inventory);
    expect(cleanup.expected).toEqual(tip.expected);
    expect(cleanup.pins.at(-1)).toEqual({
      version: '20261119200000', sha256: '48088287571cca34007a42018a67df6ccd702bddcda1579ec85f208daaef834c',
    });
    expect(t2EdgeReleaseContract(process.cwd(), fifteen).profile).toBe('post-1906-save-journal-cleanup');
    expect(() => t2ReleaseContract(process.cwd(), [...thirteen, '20261119200000'])).toThrow(/ledger/);
    expect(() => t2ReleaseContract(process.cwd(), [...fourteen, '20261119200001'])).toThrow(/ledger/);
    expect(() => t2ReleaseContract(process.cwd(), [...fourteen, '20261119200000', '20261119200001'])).toThrow(/ledger/);

    // Migration 129 sorts inside the window: post-129 is the full fifteen-entry ledger with 129 at its ordered position.
    const settlementVersion = '20261027192550';
    const sixteen = [...fifteen, settlementVersion].sort();
    expect(sixteen.indexOf(settlementVersion)).toBe(sixteen.indexOf('20261025021046') + 1);
    const settled = t2ReleaseContract(process.cwd(), sixteen);
    expect([settled.profile, settled.stage, settled.ledger]).toEqual(['post-129-completion-settlement', 9, sixteen]);
    expect([settled.inventory, settled.expected, settled.pins]).toEqual([cleanup.inventory, cleanup.expected, cleanup.pins]);
    expect(settled.knownAbsent.families).toEqual([]);
    expect(settled.settlement.slice(0, 3)).toEqual(['settle_account_completion_billing_v1',
      'p_user_id uuid, p_request_id uuid, p_execution_id uuid, p_scope_digest text, p_subscriptions jsonb', 'boolean']);
    expect(settled.settlement.slice(-2)).toEqual([['postgres:postgres:false', 'service_role:postgres:false'], [false, false, true]]);
    expect(t2EdgeReleaseContract(process.cwd(), sixteen).profile).toBe('post-129-completion-settlement');
    expect(cleanup.settlement).toBeNull();
    expect(cleanup.knownAbsent.families).toEqual(['settle_account_completion_billing_v1']);
    // Appended out of order, before #1906, with a gap, or beside any other extra entry: refused.
    expect(() => t2ReleaseContract(process.cwd(), [...fifteen, settlementVersion])).toThrow(/ledger/);
    // Derived from the exact gate, not counted: 129 is admitted only after every version its exact apply requires, so an
    // earlier admitted ledger with 129 (which that gate can never produce) stays refused.
    expect(() => t2ReleaseContract(process.cwd(), [...fourteen, settlementVersion].sort())).toThrow(/ledger/);
    expect(() => t2ReleaseContract(process.cwd(), [settlementVersion, ...fifteen])).toThrow(/ledger/);
    expect(() => t2ReleaseContract(process.cwd(), [...sixteen, settlementVersion])).toThrow(/ledger/);
    expect(() => t2ReleaseContract(process.cwd(), sixteen.filter(version => version !== '20261110173548'))).toThrow(/ledger/);
    expect(() => t2ReleaseContract(process.cwd(), [...sixteen, '20261119200001'])).toThrow(/ledger/);
    expect(t2KnownAbsentQuery(settled)).toContain("p.proname IN ('')");
    expect(t2ReleaseSnapshotQuery(settled)).toContain("p.proname='settle_account_completion_billing_v1'");
    expect(t2ReleaseSnapshotQuery(cleanup)).not.toContain("p.proname='settle_account_completion_billing_v1'");
    // The right ledger with the pre-129 row count is incomplete; another stage's ledger is a ledger change first.
    expect(() => assertT2ReleaseSnapshot(settled, [JSON.stringify(sixteen), '{}', '{}', 'true', '{}', 'true'])).toThrow(/incomplete T2 release evidence/);
    expect(() => assertT2ReleaseSnapshot(cleanup, [JSON.stringify(sixteen), '{}', '{}', 'true', '{}', 'true', '{}'])).toThrow(/ledger changed/);

    for (const bad of [
      [...thirteen.slice(0, -1), '20261119120000'],                       // repeat tip without #1835
      [...thirteen.slice(0, -2), '20261117105700', '20261114170000', '20261119120000'], // reordered predecessors
      [...thirteen, '20261112130000', '20261119120000'],                  // the withheld refund applied
      [...fourteen, '20261119120001'],                                    // an unknown fifteenth entry
    ]) expect(() => t2ReleaseContract(process.cwd(), bad)).toThrow('ledger');
  });

  it('ledger-12/13 carry only native digests; a pending value or any changed delta object is refused', () => {
    const thirteen = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000', '20261114170000', '20261117105700'];
    const deltaKeys = [...Object.keys(PAYMENT_WALL_T2_CATALOG_DELTA), ...Object.keys(PRACTICE_PRIVACY_T2_CATALOG_DELTA)];
    for (const contract of [t2ReleaseContract(process.cwd(), thirteen.slice(0, -1)), t2ReleaseContract(process.cwd(), thirteen)]) {
      // Every expected value is a real digest: nothing pending remains in a release stage.
      expect(Object.entries(contract.expected).filter(([, digest]) => !/^[a-f0-9]{32}$/.test(digest))).toEqual([]);
      expect(assertT2Catalog({ ...contract.expected }, contract.expected).passed).toBe(true);
      for (const key of deltaKeys.filter(k => Object.hasOwn(contract.expected, k))) {
        // A pending expectation is refused even when the actual catalog reproduces it verbatim: it is not a digest.
        const pending = { ...contract.expected, [key]: PENDING_NATIVE_PIN };
        expect(() => assertT2Catalog({ ...pending }, pending)).toThrow(`T2 catalog mismatch: ${key}`);
        expect(() => assertT2Catalog({ ...contract.expected, [key]: '0'.repeat(32) }, contract.expected)).toThrow(`T2 catalog mismatch: ${key}`);
      }
    }
  });

  it('attests the installed ledger-11 feedback-fence catalog and refuses widened grants, a disabled trigger and wrong-stage snapshots', async () => {
    for (const platformFunctionDefaults of [false, true]) {
      const context = platformFunctionDefaults ? 'native-replay' : 'retained-production';
      const db = await fixture({ platformFunctionDefaults });
      const rows = async query => (await db.exec(query)).filter(value => value.rows?.length)
        .map(value => String(Object.values(value.rows[0])[0]));
      try {
        await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY)');
        const ten = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000'];
        for (const v of ten) await db.exec(`SET ROLE closure_owner;
          ${source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === v).file)} RESET ROLE;
          INSERT INTO supabase_migrations.schema_migrations VALUES('${v}')`);
        // The scoped fixture already carries the report table the fence guards (id, user_id); the trigger binds to it.
        const abandoned = t2ReleaseContract(process.cwd(), ten, { catalogContext: context });
        const tenRows = await rows(t2ReleaseSnapshotQuery(abandoned));
        expect(assertT2ReleaseSnapshot(abandoned, tenRows).profile).toBe('post-1643-abandonment');
        const fenceBytes = readFileSync(FENCE_MIGRATION), fenceBefore = createHash('sha256').update(fenceBytes).digest('hex');
        await db.exec(`SET ROLE closure_owner; ${fenceBytes.toString('utf8')} RESET ROLE;`);
        const fenceAfter = createHash('sha256').update(readFileSync(FENCE_MIGRATION)).digest('hex');
        if (fenceAfter !== fenceBefore) throw new Error('SQL bytes changed across actual execution');
        fenceExecuted.set(FENCE_MIGRATION, { file: FENCE_MIGRATION, sha256: fenceBefore, beforeSha256: fenceBefore, afterSha256: fenceAfter });
        // Installed objects without their ledger entry cannot pass as the abandonment profile.
        const unrecorded = await rows(t2ReleaseSnapshotQuery(abandoned));
        expect(() => assertT2ReleaseSnapshot(abandoned, unrecorded)).toThrow();
        await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES('20261114100000')");
        const eleven = [...ten, '20261114100000'];
        const contract = t2ReleaseContract(process.cwd(), eleven, { catalogContext: context });
        const installed = await rows(t2ReleaseSnapshotQuery(contract));
        expect(JSON.parse(installed[0])).toEqual(eleven);
        expect(assertT2ReleaseSnapshot(contract, installed).profile).toBe('post-1811-feedback-fence');
        // The Edge contract is the retained-production context only.
        function verifyEdgeContract() {
          expect(assertT2ReleaseSnapshot(t2EdgeReleaseContract(process.cwd(), installed[0]), installed).passed).toBe(true);
        }
        if (!platformFunctionDefaults) verifyEdgeContract();
        // The ledger-10 contract refuses the ledger-11 database, and vice versa.
        expect(() => assertT2ReleaseSnapshot(abandoned, installed)).toThrow();
        expect(() => assertT2ReleaseSnapshot(contract, tenRows)).toThrow();
        const snapshot = t2ReleaseSnapshotQuery(contract).replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '');
        for (const mutation of [
          'GRANT EXECUTE ON FUNCTION public.open_rwt_feedback_fence_v1(uuid,jsonb,text,integer) TO authenticated',
          'GRANT EXECUTE ON FUNCTION public._rwt_feedback_fence_v1() TO anon',
          'REVOKE EXECUTE ON FUNCTION public.clean_rwt_feedback_fence_v1(text) FROM service_role',
          'GRANT SELECT ON public.rwt_feedback_fences TO authenticated',
          'ALTER TABLE public.rwt_feedback_fences DISABLE ROW LEVEL SECURITY',
          'ALTER FUNCTION public.close_rwt_feedback_fence_v1(text) SECURITY INVOKER',
          'ALTER FUNCTION public._rwt_feedback_fence_v1() RESET search_path',
          'ALTER TABLE public.user_issue_reports DISABLE TRIGGER zz_rwt_feedback_fence',
        ]) {
          const changed = await rows(`BEGIN; ${mutation}; ${snapshot} ROLLBACK;`);
          expect(() => assertT2ReleaseSnapshot(contract, changed)).toThrow();
        }
        expect(await rows(t2ReleaseSnapshotQuery(contract))).toEqual(installed);
      } finally { await db.close(); }
    }
  }, 90_000);
  it('selects only the exact retirement successor without admitting billing129 or unknown successors', () => {
    const ledger = [...T2_VERSIONS, ...c1Versions, '20261110173548'];
    const contract = t2ReleaseContract(process.cwd(), ledger);
    expect(contract.profile).toBe('post-128-retirement');
    expect(contract.pins).toHaveLength(9);
    expect(contract.knownAbsent.families).toEqual(['settle_account_completion_billing_v1', 'abandon_recording_start_v1', '_rwt_feedback_fence_v1', 'clean_rwt_feedback_fence_v1', 'close_rwt_feedback_fence_v1', 'list_unresolved_rwt_feedback_fences_v1', 'open_rwt_feedback_fence_v1', 'verify_rwt_feedback_fence_v1']);
    expect(contract.knownAbsent.tables).toEqual(['recording_start_abandonments', 'rwt_feedback_fences']);
    expect(t2EdgeReleaseContract(process.cwd(), ledger).profile).toBe('post-128-retirement');
    for (const count of [6, 7, 8]) expect(() => t2EdgeReleaseContract(process.cwd(), ledger.slice(0, count)))
      .toThrow('requires installed coaching retirement successor');
    for (const bad of [ledger.slice(1), [...ledger.slice(0, -1), '20261027192550', ledger.at(-1)],
      [...ledger, '20261111111111'], [...ledger.slice(0, -2), ledger.at(-1)]]) {
      expect(() => t2ReleaseContract(process.cwd(), bad)).toThrow('ledger');
    }
    for (const mode of ['', 'verify', 'apply']) expect(() => retirementContract(process.cwd(), mode, ledger.at(-1))).toThrow();
    expect(() => retirementContract(process.cwd(), 'before', '20261027192550')).toThrow();
  });
  it('binds retained-Production ACLs to an explicit context and refuses native, mixed and unknown catalogs there', async () => {
    const ledger = [...T2_VERSIONS, ...c1Versions];
    const native = t2ReleaseContract(process.cwd(), ledger);
    const production = t2ReleaseContract(process.cwd(), ledger, { catalogContext: 'retained-production' });
    const snapshots = [];
    for (const platformFunctionDefaults of [false, true]) {
      const db = await fixture({ platformFunctionDefaults });
      try {
        await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY)');
        for (const version of ledger) {
          await db.exec(`SET ROLE closure_owner; ${source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file)} RESET ROLE;
            INSERT INTO supabase_migrations.schema_migrations VALUES('${version}')`);
        }
        const result = await db.exec(t2ReleaseSnapshotQuery(production));
        const rows = result.filter(value => value.rows?.length).map(value => String(Object.values(value.rows[0])[0]));
        snapshots.push(rows);
        // The original executable rejects the source-derived Production pair
        // at record_progress_evaluation, just as the retained live read did.
        const matching = platformFunctionDefaults ? native : production;
        const opposite = platformFunctionDefaults ? production : native;
        expect(assertT2ReleaseSnapshot(matching, rows).passed).toBe(true);
        expect(() => assertT2ReleaseSnapshot(opposite, rows)).toThrow('T2 catalog mismatch');
      } finally { await db.close(); }
    }
    const retained = JSON.parse(snapshots[0][1]), replay = JSON.parse(snapshots[1][1]);
    for (const [index, replacement] of [
      [0, JSON.stringify(T2_VERSIONS)],
      [2, JSON.stringify({ billing_disabled: false, completion_disabled: true })],
      [3, 'false'], [4, JSON.stringify({ checks: [], activation: [] })], [5, 'false'],
    ]) {
      const broken = [...snapshots[0]]; broken[index] = replacement;
      expect(() => assertT2ReleaseSnapshot(production, broken)).toThrow();
    }
    const differences = Object.keys(replay).filter(key => retained[key] !== replay[key]).sort();
    expect(differences).toEqual(['function:public.record_progress_evaluation(uuid)', 'function:public.sessions_set_transcript_state()']);
    expect(Object.keys(retained)).toHaveLength(117);
    for (const key of differences) {
      const mixed = [...snapshots[0]];
      mixed[1] = JSON.stringify({ ...retained, [key]: replay[key] });
      expect(() => assertT2ReleaseSnapshot(production, mixed)).toThrow('T2 catalog mismatch');
      expect(() => assertT2ReleaseSnapshot(native, mixed)).toThrow('T2 catalog mismatch');
    }
    for (const unknown of [null, {}, { ...retained, extra: '0'.repeat(32) },
      { ...retained, [differences[0]]: '0'.repeat(32) }]) {
      const rows = [...snapshots[0]]; rows[1] = JSON.stringify(unknown);
      expect(() => assertT2ReleaseSnapshot(production, rows)).toThrow();
    }
  }, 30_000);

  it('derives the two inherited-ACL identities from platform setup and rejects the omitted-default fixture', async () => {
    const contract = t2ReleaseContract(process.cwd(), [...T2_VERSIONS, ...c1Versions]);
    const results = [];
    for (const platformFunctionDefaults of [false, true]) {
      const db = await fixture({ platformFunctionDefaults });
      try {
        await db.exec('SET ROLE closure_owner');
        for (const version of [...T2_VERSIONS, ...c1Versions]) {
          await db.exec(source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file));
        }
        await db.exec('RESET ROLE; SET search_path=public,pg_temp');
        const catalog = JSON.parse(Object.values((await db.query(t2CatalogQuery(contract.inventory))).rows[0])[0]);
        let passed = false;
        try { passed = assertT2Catalog(catalog, contract.expected).passed; } catch { /* Intentional omitted-platform negative. */ }
        results.push({ catalog, passed });
      } finally { await db.close(); }
    }
    const changed = Object.keys(results[1].catalog).filter(key => results[0].catalog[key] !== results[1].catalog[key]).sort();
    expect(changed).toEqual(['function:public.record_progress_evaluation(uuid)', 'function:public.sessions_set_transcript_state()']);
    expect(results.map(row => row.passed)).toEqual([false, true]);
    expect(Object.keys(results[1].catalog)).toHaveLength(117);
  }, 30_000);

  it('selects only exact installed126/127/128 ledger prefixes; rejects unknown, mixed and partial states', () => {
    const ledger = [...T2_VERSIONS, ...c1Versions];
    for (const count of [6, 7, 8]) {
      const contract = t2ReleaseContract(process.cwd(), ledger.slice(0, count));
      expect(contract.profile).toBe(`post-${120 + count}`);
      expect(contract.pins).toHaveLength(8);
    }
    for (const bad of [[], null, ledger.slice(1), [...ledger, '20261027231500'],
      [...T2_VERSIONS, c1Versions[1]], [...T2_VERSIONS, c1Versions[0], c1Versions[0]],
      [...ledger].reverse()]) expect(() => t2ReleaseContract(process.cwd(), bad)).toThrow('ledger');
    expect(t2ReleaseLedgerQuery()).toContain(`version >= '${T2_VERSIONS[0]}'`);
    for (const options of [null, [], { catalogContext: null }, { catalogContext: 'automatic' },
      { catalogContext: 'retained-production', allowUnknown: true }]) {
      expect(() => t2ReleaseContract(process.cwd(), ledger, options)).toThrow('catalog context unknown');
    }
  });

  it('refuses changed or omitted C1 source bytes rather than blessing an observed catalog', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 't2-release-source-')));
    try {
      const directory = join(root, 'backend/supabase/migrations'); mkdirSync(directory, { recursive: true });
      for (const version of [...T2_VERSIONS, ...c1Versions]) {
        const pin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version);
        writeFileSync(join(directory, pin.file), source(pin.file));
      }
      const pin = EXACT_MIGRATION_ALLOWLIST.find(row => row.version === c1Versions[0]);
      writeFileSync(join(directory, pin.file), source(pin.file) + '\n');
      expect(() => t2ReleaseContract(root, [...T2_VERSIONS, ...c1Versions])).toThrow('source mismatch');
      rmSync(join(directory, pin.file));
      expect(() => t2ReleaseContract(root, [...T2_VERSIONS, ...c1Versions])).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('proves source-derived C1 release catalogs and refuses historical, ACL/body and mixed-snapshot evidence', async () => {
    const db = await fixture();
    const scalar = async query => Object.values((await db.query(query)).rows[0])[0];
    const readSnapshot = async contract => {
      const results = await db.exec(t2ReleaseSnapshotQuery(contract));
      return results.filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
    };
    try {
      await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY)');
      for (const version of T2_VERSIONS) {
        await db.exec(`SET ROLE closure_owner; ${sources[version]} RESET ROLE;
          INSERT INTO supabase_migrations.schema_migrations VALUES('${version}')`);
      }
      const old = t2ExpectedCatalog('verify', 'release');
      const beforeC1 = t2ReleaseContract(process.cwd(), T2_VERSIONS);
      const beforeRows = await readSnapshot(beforeC1);
      const futureBeforeC1 = source(beforeC1.knownAbsent.file).replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, '');
      await db.exec('BEGIN'); await db.exec(futureBeforeC1);
      const premature = [...beforeRows]; premature[5] = await scalar(t2KnownAbsentQuery(beforeC1));
      expect(() => assertT2ReleaseSnapshot(beforeC1, premature)).toThrow('known129 function family');
      await db.exec('ROLLBACK');
      expect(assertT2ReleaseSnapshot(beforeC1, await readSnapshot(beforeC1)).passed).toBe(true);
      for (const version of c1Versions) {
        const prior = t2ReleaseContract(process.cwd(), JSON.parse(await scalar(t2ReleaseLedgerQuery())));
        expect(assertT2ReleaseSnapshot(prior, await readSnapshot(prior)).passed).toBe(true);
        await db.exec(`SET ROLE closure_owner; ${source(EXACT_MIGRATION_ALLOWLIST.find(row => row.version === version).file)} RESET ROLE`);
        // Applying without its ledger entry cannot pass as the prior state.
        const partial = await readSnapshot(prior);
        expect(() => assertT2ReleaseSnapshot(prior, partial)).toThrow();
        const historical = JSON.parse(await scalar(t2CatalogQuery(T2_INVENTORY)));
        expect(() => assertT2Catalog(historical, old)).toThrow('T2 catalog mismatch');
        await db.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES('${version}')`);
        const contract = t2ReleaseContract(process.cwd(), JSON.parse(await scalar(t2ReleaseLedgerQuery())));
        const rows = await readSnapshot(contract);
        expect(assertT2ReleaseSnapshot(contract, rows).passed).toBe(true);
        const future = source(contract.knownAbsent.file).replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, '');
        await db.exec('BEGIN');
        await db.exec(future);
        const partial129 = [...rows]; partial129[5] = await scalar(t2KnownAbsentQuery(contract));
        expect(() => assertT2ReleaseSnapshot(contract, partial129)).toThrow('known129 function family');
        await db.exec('ROLLBACK');
        expect(assertT2ReleaseSnapshot(contract, await readSnapshot(contract)).passed).toBe(true);
        await db.exec('BEGIN; CREATE FUNCTION public.settle_account_completion_billing_v1(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$');
        const overload = [...rows]; overload[5] = await scalar(t2KnownAbsentQuery(contract));
        expect(() => assertT2ReleaseSnapshot(contract, overload)).toThrow('known129 function family');
        await db.exec('ROLLBACK');
        // Exercise the actual executable, not just its library. The fake psql
        // replays THESE real PGlite readbacks; it is CLI transport proof only.
          // Keep the executable inside the ESM package, as the isolated
          // qualification runner does. An external system tmp hides that case.
          const dir = mkdtempSync(join(process.cwd(), '.t2-release-cli-'));
          try {
            // The operational executable is fixed to retained-Production,
            // independently of the native observer's context. Reconstruct its
            // exact ACLs only inside this disposable rollback transaction.
            let executableRows = rows;
            if (contract.stage === 2) {
              await db.exec(`BEGIN;
                REVOKE EXECUTE ON FUNCTION public.record_progress_evaluation(uuid) FROM service_role;
                REVOKE EXECUTE ON FUNCTION public.sessions_set_transcript_state() FROM anon,authenticated,service_role;`);
              try {
                const production = t2ReleaseContract(process.cwd(), JSON.parse(rows[0]), { catalogContext: 'retained-production' });
                const query = t2ReleaseSnapshotQuery(production)
                  .replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '');
                const results = await db.exec(query);
                executableRows = results.filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
              } finally { await db.exec('ROLLBACK'); }
            }
            const executableContract = t2ReleaseContract(process.cwd(), JSON.parse(rows[0]), { catalogContext: 'retained-production' });
            expect(assertT2ReleaseSnapshot(executableContract, executableRows).passed).toBe(true);
            writeFileSync(join(dir, 'rows.json'), JSON.stringify(executableRows));
            writeFileSync(join(dir, 'psql'), `#!/usr/bin/env node\nimport('node:fs').then(fs=>{
const rows=JSON.parse(fs.readFileSync(process.env.T2_TEST_ROWS,'utf8'));
const query=process.argv.at(-1);fs.appendFileSync(process.env.T2_TEST_QUERIES,JSON.stringify({args:process.argv.slice(2),query,options:process.env.PGOPTIONS})+'\\n');
console.log(query.includes('objects AS')?rows.join('\\n'):rows[0]);});\n`);
            chmodSync(join(dir, 'psql'), 0o700);
            const invoke = () => spawnSync(process.execPath, ['scripts/t2-migration-postflight.mjs', 'verify', 'release'], {
              encoding: 'utf8', timeout: 10_000,
              env: { ...process.env, PATH: dir + ':' + process.env.PATH,
                T2_TEST_ROWS: join(dir, 'rows.json'), T2_TEST_QUERIES: join(dir, 'queries.jsonl') },
            });
            const accepted = invoke();
            expect({ status: accepted.status, error: accepted.stderr }).toEqual({ status: 0, error: '' });
            expect(JSON.parse(accepted.stdout).profile).toBe(contract.profile);
            expect(JSON.parse(accepted.stdout).catalogContext).toBe('retained-production');
            const queries = readFileSync(join(dir, 'queries.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
            expect(queries).toHaveLength(2);
            expect(queries.every(row => row.query.includes('READ ONLY') && row.options.includes('default_transaction_read_only=on'))).toBe(true);
            writeFileSync(join(dir, 'rows.json'), JSON.stringify(rows));
            expect(invoke().status).toBe(contract.stage === 2 ? 1 : 0); // No native-profile fallback in Production.
            const corrupt = [...executableRows]; corrupt[1] = JSON.stringify({});
            writeFileSync(join(dir, 'rows.json'), JSON.stringify(corrupt));
            expect(invoke().status).toBe(1);
            const mixed = [...executableRows]; mixed[0] = JSON.stringify(T2_VERSIONS);
            writeFileSync(join(dir, 'rows.json'), JSON.stringify(mixed));
            expect(invoke().status).toBe(1);
          } finally { rmSync(dir, { recursive: true, force: true }); }
        const stale = [...rows]; stale[0] = JSON.stringify(T2_VERSIONS);
        expect(() => assertT2ReleaseSnapshot(contract, stale)).toThrow('ledger changed');
        for (const invalid of [[], rows.slice(1), [...rows, '{}'],
          [...rows.slice(0, 4), JSON.stringify({ checks: [] })]]) {
          expect(() => assertT2ReleaseSnapshot(contract, invalid)).toThrow();
        }
        for (const mutation of [
          'GRANT EXECUTE ON FUNCTION public.persist_ai_suggestion_with_authority_v1(uuid,uuid,jsonb,text,text,text,date,integer,integer) TO service_role',
          "CREATE OR REPLACE FUNCTION public.guard_unsettled_account_coaching_delete_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN RETURN OLD; END $$",
          'ALTER FUNCTION public.read_account_completion_status_v1(uuid,text,text) SECURITY INVOKER',
          'GRANT SELECT ON public.account_coaching_fences TO authenticated',
        ]) {
          await db.exec('BEGIN'); await db.exec(mutation);
          const changedCatalog = await scalar(t2CatalogQuery(contract.inventory));
          expect(() => assertT2Catalog(changedCatalog, contract.expected)).toThrow('catalog mismatch');
          await db.exec('ROLLBACK');
        }
      }
    } finally { await db.close(); }
  }, 30_000);

  it('retains historical table defaults and rejects the omitted-grant receipt catalog', async () => {
    const target = 'table:public.ai_suggestion_authority_receipts';
    const expected = t2ExpectedCatalog('before', T2_VERSIONS[0]);
    for (const historicalTableDefaults of [true, false]) {
      const db = await fixture({ historicalTableDefaults });
      try {
        await db.exec('SET search_path=public,pg_temp');
        // Direct catalog privileges are an independent oracle, not values copied
        // from the digest map under test. GRANT SELECT/INSERT/UPDATE is additive.
        const privileges = (await db.query(`SELECT a.privilege_type, a.is_grantable
          FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          JOIN pg_roles r ON r.oid=a.grantee
          WHERE c.oid='public.ai_suggestion_authority_receipts'::regclass
            AND r.rolname='service_role' ORDER BY a.privilege_type`)).rows;
        expect(privileges.map(row => row.privilege_type)).toEqual(historicalTableDefaults
          ? ['DELETE', 'INSERT', 'MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE']
          : ['INSERT', 'SELECT', 'UPDATE']);
        expect(privileges.every(row => row.is_grantable === false)).toBe(true);
        const actual = JSON.parse(Object.values((await db.query(t2CatalogQuery(T2_INVENTORY))).rows[0])[0]);
        expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
        expect(Object.keys(expected).filter(key => actual[key] !== expected[key]))
          .toEqual(historicalTableDefaults ? [] : [target]);
        let admission;
        try { admission = assertT2Catalog(actual, expected); }
        catch (error) { admission = error.message; }
        expect(admission).toEqual(historicalTableDefaults
          ? { passed: true, objects: Object.keys(expected).length }
          : `T2 catalog mismatch: ${target}`);
        // Retained pre-correction fixture result; omission must fail closed.
        expect(actual[target]).toBe(historicalTableDefaults
          ? expected[target] : 'f2255e021f0773c930bc75db91338373');
      } finally { await db.close(); }
    }
  }, 30_000);

  it('retains the real heartbeat before Analytics/pending/U1 and rejects missing/body/ACL drift', async () => {
    const db = await fixture();
    const catalog = async () => {
      await db.exec('SET search_path=public,pg_temp');
      return JSON.parse(Object.values((await db.query(t2CatalogQuery(T2_INVENTORY))).rows[0])[0]);
    };
    try {
      for (const version of T2_VERSIONS.slice(0,3)) {
        const digest = (await db.query("SELECT md5(pg_get_functiondef('public.heartbeat_session(uuid,integer)'::regprocedure)) AS digest")).rows[0].digest;
        expect(digest).toBe('e3226a816e3a03ac5251363b069e4cbe');
        const expected = t2ExpectedCatalog('before',version);
        expect(assertT2Catalog(await catalog(),expected).passed).toBe(true);
        for (const mutation of [
          'DROP FUNCTION public.heartbeat_session(uuid,integer)',
          "CREATE OR REPLACE FUNCTION public.heartbeat_session(p_session_id uuid,p_incremental_seconds integer) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT '{}'::jsonb $$",
          'GRANT EXECUTE ON FUNCTION public.heartbeat_session(uuid,integer) TO anon',
          'REVOKE EXECUTE ON FUNCTION public.heartbeat_session(uuid,integer) FROM authenticated',
        ]) {
          await db.exec('BEGIN'); await db.exec(mutation);
          const changed = await catalog();
          expect(() => assertT2Catalog(changed,expected)).toThrow('catalog mismatch');
          await db.exec('ROLLBACK');
        }
        await db.exec('SET ROLE closure_owner'); await db.exec(sources[version]); await db.exec('RESET ROLE');
      }
      const digest = (await db.query("SELECT md5(pg_get_functiondef('public.heartbeat_session(uuid,integer)'::regprocedure)) AS digest")).rows[0].digest;
      expect(digest).toBe('1ba2759c5b17104f5501fe184646a211');
    } finally { await db.close(); }
  },30_000);
  it('binds all six reviewed migration files, including predecessors', () => {
    expect(() => assertT2Sources(sources)).not.toThrow();
    for (const version of T2_VERSIONS) {
      expect(() => assertT2Sources({ ...sources, [version]: sources[version] + '\n' })).toThrow('source mismatch');
      expect(() => assertT2Sources({ ...sources, [version]: undefined })).toThrow('source mismatch');
    }
  });
  it('rejects absent, omitted, extra and changed catalog identities', () => {
    const expected = { 'table:public.example': 'a'.repeat(32) };
    expect(assertT2Catalog(expected, expected).passed).toBe(true);
    for (const value of [null, {}, [], { ...expected, extra: 'b'.repeat(32) }, { 'table:public.example': 'b'.repeat(32) }]) {
      expect(() => assertT2Catalog(value, expected)).toThrow();
    }
  });
  it('reads only PostgreSQL catalogs, never application effect functions', () => {
    const query = t2CatalogQuery({ functions: ['example'], tables: ['example'], triggers: ['example'] });
    expect(query).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|CALL)\b/);
    expect(query).toContain('pg_get_function_result');
    expect(query).toContain('aclexplode');
  });

  it('executes all six pre/post states and rejects causal catalog/authority drift', async () => {
    const db = await fixture();
    const catalog = async () => {
      await db.exec('SET search_path=public,pg_temp');
      return JSON.parse(Object.values((await db.query(t2CatalogQuery(T2_INVENTORY))).rows[0])[0]);
    };
    const scalar = async query => Object.values((await db.query(query)).rows[0])[0];
    try {
      await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY)');
      for (const version of T2_VERSIONS) {
        expect(assertT2Catalog(await catalog(), t2ExpectedCatalog('before', version)).passed).toBe(true);
        expect(await scalar(t2LedgerQuery('before', version))).toBe('true');
        expect(assertT2Disabled(await scalar(t2DisabledQuery(false)), false).passed).toBe(true);
        await db.exec('SET ROLE closure_owner');
        await db.exec(sources[version]);
        await db.exec(`RESET ROLE; INSERT INTO supabase_migrations.schema_migrations VALUES('${version}')`);
        expect(assertT2Catalog(await catalog(), t2ExpectedCatalog('after', version)).passed).toBe(true);
        expect(await scalar(t2LedgerQuery('after', version))).toBe('true');
      }
      const final = t2ExpectedCatalog('verify', 'release');
      expect(assertT2Catalog(await catalog(), final).passed).toBe(true);
      expect(() => assertT2Catalog(final, t2ExpectedCatalog('after', T2_VERSIONS[1]))).toThrow();
      expect(assertT2Disabled(await scalar(t2DisabledQuery(true)), true).passed).toBe(true);
      expect(await scalar(t2AdmissionQuery(true))).toBe('true');
      const mutations = [
        "CREATE OR REPLACE FUNCTION public.begin_account_coaching_v1(p_user_id uuid,p_session_id uuid,p_operation_id uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT '{}'::jsonb $$",
        'GRANT EXECUTE ON FUNCTION public.read_account_completion_status_v1(uuid,text,text) TO authenticated',
        'CREATE FUNCTION public.begin_account_coaching_v1(text) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$',
        'ALTER TABLE public.account_completion_stages DISABLE ROW LEVEL SECURITY',
        'GRANT SELECT ON public.account_completion_status_capabilities TO anon',
        'GRANT SELECT(token_hash) ON public.account_completion_status_capabilities TO authenticated',
        'ALTER TABLE public.account_completion_stages DROP CONSTRAINT account_completion_stages_phase_check',
        'DROP INDEX public.account_save_unsettled',
        'ALTER TABLE public.sessions DISABLE TRIGGER zz_account_save_session_obligation',
        'DROP TRIGGER ss_recording_admission_1643 ON public.active_recording_lease',
        'ALTER TABLE public.account_checkout_operations ADD COLUMN unreviewed integer',
        "ALTER FUNCTION public.read_account_completion_status_v1(uuid,text,text) SET search_path=public",
      ];
      for (const mutation of mutations) {
        await db.exec('BEGIN');
        await db.exec(mutation);
        const changed = await catalog();
        expect(() => assertT2Catalog(changed, final)).toThrow('catalog mismatch');
        await db.exec('ROLLBACK');
        expect(assertT2Catalog(await catalog(), final).passed).toBe(true);
      }
      for (const mutation of [
        'UPDATE public.account_completion_configuration SET enabled=true',
        "UPDATE public.account_completion_configuration SET scope_digest=repeat('a',64)",
        'DELETE FROM public.account_completion_configuration',
        'UPDATE public.account_billing_coordination SET checkout_workers_drained=true',
      ]) {
        await db.exec('BEGIN'); await db.exec(mutation);
        const changed = await scalar(t2DisabledQuery(true));
        expect(() => assertT2Disabled(changed, true)).toThrow('inactive authority');
        await db.exec('ROLLBACK');
      }
      await db.exec('BEGIN; GRANT INSERT ON public.active_recording_lease TO authenticated');
      expect(await scalar(t2AdmissionQuery(true))).toBe('false');
      await db.exec('ROLLBACK; BEGIN; GRANT UPDATE(lease_id) ON public.active_recording_lease TO anon');
      expect(await scalar(t2AdmissionQuery(true))).toBe('false');
      await db.exec('ROLLBACK; BEGIN');
      await db.exec(`DELETE FROM supabase_migrations.schema_migrations WHERE version='${T2_VERSIONS[4]}'`);
      expect(await scalar(t2LedgerQuery('verify', 'release'))).toBe('false');
      await db.exec('ROLLBACK');
    } finally { await db.close(); }
  }, 30_000);
});

// #1684 preflight (Sam 7555): a foreign key's identity is the ORDERED COLUMN NAMES on both sides, not physical
// attribute numbers. Production auth.users stores id as physical column 2 while the fixture stores it as column 1.
describe('T2 catalog digest of a foreign key is independent of physical column order', () => {
  const inventory = { functions: ['__no_function__'], tables: ['fk_holder'], triggers: ['__no_trigger__'] };
  const digestWith = async (authUsersDdl, foreignKey) => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE SCHEMA auth; ${authUsersDdl};
        CREATE TABLE public.account_closure_attempts(id int);
        CREATE TABLE public.fk_holder(id int PRIMARY KEY, user_id uuid NOT NULL ${foreignKey});`);
      return JSON.parse(Object.values((await db.query(t2CatalogQuery(inventory))).rows[0])[0])['table:public.fk_holder'];
    } finally {
      await db.close();
    }
  };
  const idFirst = 'CREATE TABLE auth.users(id uuid PRIMARY KEY, other_id uuid UNIQUE)';
  const idSecond = 'CREATE TABLE auth.users(other_id uuid UNIQUE, id uuid PRIMARY KEY)';
  const toId = 'REFERENCES auth.users(id) ON DELETE CASCADE';
  const toOther = 'REFERENCES auth.users(other_id) ON DELETE CASCADE';

  it('the same logical reference hashes identically whatever ordinal the referenced column has', async () => {
    expect(await digestWith(idSecond, toId)).toBe(await digestWith(idFirst, toId));
  });

  it('a reference to a different column still changes the digest', async () => {
    expect(await digestWith(idFirst, toOther)).not.toBe(await digestWith(idFirst, toId));
    expect(await digestWith(idSecond, toOther)).not.toBe(await digestWith(idSecond, toId));
  });
});

it('accepts only the exact coaching migration successor and checks its service-only catalog', async () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const next = [...before, COACHING_READINESS_MIGRATION.version];
  for (const ledger of [next, [...next, '20261027192550'].sort()]) {
    const contract = t2EdgeReleaseContract(process.cwd(), ledger);
    expect(contract.readiness).toBe(true);
    expect(t2ReleaseSnapshotQuery(contract)).toContain(coachingReadinessCatalogQuery());
    const prefix = [JSON.stringify(ledger), null, null, 'true', null, 'true', ...(contract.settlement ? ['null'] : [])];
    expect(() => assertT2ReleaseSnapshot(contract, [...prefix, 'false'])).toThrow(/coaching readiness catalog/);
    expect(() => assertT2ReleaseSnapshot(contract, prefix)).toThrow(/incomplete T2 release/);
  }
  expect(() => t2EdgeReleaseContract(process.cwd(), [...before.slice(0, -1), next.at(-1)])).toThrow(/predecessor/);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...next, '20261126005434'])).toThrow(/ledger/);

  const sql = readFileSync(join('backend/supabase/migrations', COACHING_READINESS_MIGRATION.file), 'utf8');
  const pg = new PGlite();
  try {
    await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
    const check = async () => (await pg.query(coachingReadinessCatalogQuery())).rows[0].ok;
    expect(await check()).toBe('false');
    await pg.exec(sql);
    expect(await check()).toBe('true');
    await pg.exec('GRANT EXECUTE ON FUNCTION public.claim_coaching_model_probe_v1(text) TO authenticated;');
    expect(await check()).toBe('false');
  } finally { await pg.close(); }
});


it('binds the coaching checks ledger to the v1 predecessor and refuses incorrect catalog grants', async () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const ledger = [...before, COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version];
  const contract = t2EdgeReleaseContract(process.cwd(), ledger);
  expect(contract.coachingChecks).toBe(true);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...before, COACHING_CHECKS_MIGRATION.version])).toThrow(/predecessor/);
  expect(() => assertT2ReleaseSnapshot(contract, [JSON.stringify(ledger), null, null, 'true', null, 'true', 'true', 'false']))
    .toThrow(/coaching checks catalog/);
  const pg = new PGlite();
  try {
    await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
    const check = async () => (await pg.query(coachingChecksCatalogQuery())).rows[0].ok;
    for (const { file } of [COACHING_READINESS_MIGRATION, COACHING_CHECKS_MIGRATION]) {
      await pg.exec(readFileSync(join('backend/supabase/migrations', file), 'utf8'));
      expect(await check()).toBe(file === COACHING_CHECKS_MIGRATION.file ? 'true' : 'false');
    }
    await pg.exec('GRANT EXECUTE ON FUNCTION public.claim_coaching_model_probe_v2(text,boolean) TO authenticated');
    expect(await check()).toBe('false');
  } finally { await pg.close(); }
});


it('binds the Focus partial coverage ledger to the coaching-checks predecessor and proves column, constraint and closed ACL', async () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const ledger = [...before, COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version];
  const contract = t2EdgeReleaseContract(process.cwd(), ledger);
  expect([contract.focusPartial, contract.coachingChecks, contract.readiness ? true : false]).toEqual([true, true, true]);
  // without its predecessor the ledger is refused, never read as some other profile
  expect(() => t2EdgeReleaseContract(process.cwd(), [...before, COACHING_READINESS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version])).toThrow(/predecessor/);
  const rows = (last) => [JSON.stringify(ledger), null, null, 'true', null, 'true', 'true', 'true', last];
  expect(() => assertT2ReleaseSnapshot(contract, rows('false'))).toThrow(/partial coverage catalog/);
  expect(() => assertT2ReleaseSnapshot(contract, rows('true').slice(0, -1))).toThrow(/incomplete/);
  // the catalog query itself, over the full checked-in chain: false before, true after, false once the body is exposed
  const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
  const pg = new PGlite();
  try {
    await pg.exec(boot);
    const files = readdirSync('backend/supabase/migrations').filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort();
    const check = async () => (await pg.query(focusPartialCatalogQuery())).rows[0].ok;
    let beforeTarget = null;
    for (const file of files) {
      if (file === FOCUS_PARTIAL_MIGRATION.file) beforeTarget = await check();
      await pg.exec(readFileSync(join('backend/supabase/migrations', file), 'utf8'));
    }
    expect(beforeTarget).toBe('false');
    expect(await check()).toBe('true');
    await pg.exec('GRANT EXECUTE ON FUNCTION public.objective_finalize_evidence_v1__unguarded(uuid,jsonb) TO authenticated');
    expect(await check()).toBe('false');
  } finally { await pg.close(); }
}, 240_000);


it('PO 2026-11-29 Claude path: the review-evidence and Claude-provider ledger follow Focus partial coverage, in order, and prove their closed catalogs', async () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const chain = [COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version];
  const withReview = [...before, ...chain, REVIEW_EVIDENCE_MIGRATION.version];
  const withClaude = [...withReview, CLAUDE_PROVIDER_MIGRATION.version];
  const review = t2EdgeReleaseContract(process.cwd(), withReview);
  expect([review.reviewEvidence, review.claudeProvider, review.focusPartial]).toEqual([true, undefined, true]);
  const claude = t2EdgeReleaseContract(process.cwd(), withClaude);
  expect([claude.reviewEvidence, claude.claudeProvider, claude.focusPartial, claude.coachingChecks]).toEqual([true, true, true, true]);
  expect(claude.ledger).toEqual(withClaude);
  // Each needs its exact predecessor: never read as some other profile.
  expect(() => t2EdgeReleaseContract(process.cwd(), [...before, ...chain, CLAUDE_PROVIDER_MIGRATION.version])).toThrow(/Claude provider migration source or predecessor/);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...before, COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, REVIEW_EVIDENCE_MIGRATION.version])).toThrow(/review evidence migration source or predecessor/);
  // The chain's catalog rows trail the snapshot in ledger order; each must be true, and the count must match.
  const rows = (...tail) => [JSON.stringify(withClaude), null, null, 'true', null, 'true', ...tail];
  expect(() => assertT2ReleaseSnapshot(claude, rows('true', 'true', 'true', 'true', 'false'))).toThrow(/Claude provider catalog/);
  expect(() => assertT2ReleaseSnapshot(claude, rows('true', 'true', 'true', 'false', 'true'))).toThrow(/review evidence catalog/);
  expect(() => assertT2ReleaseSnapshot(claude, rows('true', 'true', 'true', 'true'))).toThrow(/incomplete/);
  // The catalog queries over the full checked-in chain (with the real default privileges): false before, true after, false
  // once a boundary is broken.
  const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
  const pg = new PGlite();
  try {
    await pg.exec(boot);
    const files = readdirSync('backend/supabase/migrations').filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort();
    const ok = async (query) => (await pg.query(query)).rows[0].ok;
    let reviewBefore = null, claudeBefore = null;
    for (const file of files) {
      if (file === REVIEW_EVIDENCE_MIGRATION.file) reviewBefore = await ok(reviewEvidenceCatalogQuery());
      if (file === CLAUDE_PROVIDER_MIGRATION.file) claudeBefore = await ok(claudeProviderCatalogQuery());
      await pg.exec(readFileSync(join('backend/supabase/migrations', file), 'utf8'));
    }
    expect([reviewBefore, claudeBefore]).toEqual(['false', 'false']);
    expect([await ok(reviewEvidenceCatalogQuery()), await ok(claudeProviderCatalogQuery())]).toEqual(['true', 'true']);
    await pg.exec('GRANT INSERT ON public.provider_spend_grants TO service_role');
    expect(await ok(claudeProviderCatalogQuery())).toBe('false');
    await pg.exec('REVOKE INSERT ON public.provider_spend_grants FROM service_role');
    await pg.exec('GRANT EXECUTE ON FUNCTION public.setup_claude_test_grant_v1(text,text) TO service_role');
    expect(await ok(claudeProviderCatalogQuery())).toBe('false');
    await pg.exec('GRANT SELECT ON public.coaching_review_evidence TO authenticated');
    expect(await ok(reviewEvidenceCatalogQuery())).toBe('false');
  } finally { await pg.close(); }
}, 240_000);

it('PO 2026-11-29 Claude path: the full release snapshot of the exact Claude ledger passes, and only with the two-object Claude delta', async () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const withReview = [...before, COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version,
    FOCUS_PARTIAL_MIGRATION.version, REVIEW_EVIDENCE_MIGRATION.version];
  const withClaude = [...withReview, CLAUDE_PROVIDER_MIGRATION.version];
  const review = t2EdgeReleaseContract(process.cwd(), withReview);
  const claude = t2EdgeReleaseContract(process.cwd(), withClaude);
  const persist = 'function:public.persist_ai_suggestion_with_authority_v1(uuid, uuid, jsonb, text, text, text, date, integer, integer)';
  const receipts = 'table:public.ai_suggestion_authority_receipts';
  // Pre-Claude pins are unchanged; the Claude contract differs from them in exactly the two objects the migration alters.
  expect([review.expected[persist], review.expected[receipts]]).toEqual(['6ffe645c11f78b6c791b75a25599b36e', '8a930630dfb9928c7f88722432ffe3b7']);
  expect(Object.keys(claude.expected).filter(key => claude.expected[key] !== review.expected[key]).sort()).toEqual([persist, receipts]);
  expect(Object.keys(CLAUDE_PROVIDER_CATALOG_DELTA).sort()).toEqual([persist, receipts]);
  for (const key of [persist, receipts]) expect(claude.expected[key]).toBe(CLAUDE_PROVIDER_CATALOG_DELTA[key]);
  // The real checked-in sources of exactly this release ledger (no migration outside it), on the platform bootstrap.
  const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
  const files = readdirSync('backend/supabase/migrations').filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
    .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || withClaude.includes(f.slice(0, 14)));
  expect(files.at(-1)).toBe(CLAUDE_PROVIDER_MIGRATION.file);
  const pg = new PGlite();
  // Inside a drift transaction the same snapshot runs without its own read-only transaction wrapper.
  const snapshot = async (contract, inTransaction = false) => (await pg.exec(inTransaction
    ? t2ReleaseSnapshotQuery(contract).replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '')
    : t2ReleaseSnapshotQuery(contract))).filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
  try {
    await pg.exec(boot);
    for (const file of files.slice(0, -1)) await pg.exec(readFileSync(join('backend/supabase/migrations', file), 'utf8'));
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${withReview.map(v => `'${v}'`).join(',')}])`);
    const preRows = await snapshot(review);
    expect(assertT2ReleaseSnapshot(review, preRows).passed).toBe(true);
    // A pre-Claude catalog presented under the Claude ledger is refused on the altered object.
    expect(() => assertT2ReleaseSnapshot(claude, [JSON.stringify(withClaude), ...preRows.slice(1), 'true']))
      .toThrow(`T2 catalog mismatch: ${persist}`);
    await pg.exec(readFileSync(join('backend/supabase/migrations', CLAUDE_PROVIDER_MIGRATION.file), 'utf8'));
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES('${CLAUDE_PROVIDER_MIGRATION.version}')`);
    const rows = await snapshot(claude);
    expect(rows).toHaveLength(6 + 5);
    expect(assertT2ReleaseSnapshot(claude, rows)).toMatchObject({ profile: claude.profile, catalogContext: 'retained-production', passed: true });
    // The post-Claude catalog never passes as the pre-Claude release.
    expect(() => assertT2ReleaseSnapshot(review, [JSON.stringify(withReview), ...rows.slice(1, -1)]))
      .toThrow(`T2 catalog mismatch: ${persist}`);
    // Changed body: the same signature with any other body is refused.
    const def = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('public.persist_ai_suggestion_with_authority_v1(uuid,uuid,jsonb,text,text,text,date,integer,integer)')) AS d`)).rows[0].d;
    await pg.exec('BEGIN');
    await pg.exec(def.replace('$function$', '$function$ '));
    const bodyRows = await snapshot(claude, true);
    expect(() => assertT2ReleaseSnapshot(claude, bodyRows)).toThrow(`T2 catalog mismatch: ${persist}`);
    await pg.exec('ROLLBACK');
    // Changed constraint: still admits anthropic_claude (so the Claude catalog row stays true) but is not the reviewed CHECK.
    await pg.exec(`BEGIN; ALTER TABLE public.ai_suggestion_authority_receipts DROP CONSTRAINT ai_suggestion_authority_receipts_provider_check;
      ALTER TABLE public.ai_suggestion_authority_receipts ADD CONSTRAINT ai_suggestion_authority_receipts_provider_check
        CHECK (provider IN ('google_gemini', 'anthropic_claude', 'other_provider'))`);
    const constraintRows = await snapshot(claude, true);
    expect(constraintRows.at(-1)).toBe('true');
    expect(() => assertT2ReleaseSnapshot(claude, constraintRows)).toThrow(`T2 catalog mismatch: ${receipts}`);
    await pg.exec('ROLLBACK');
    expect(assertT2ReleaseSnapshot(claude, await snapshot(claude)).passed).toBe(true);
  } finally { await pg.close(); }
}, 240_000);

it('PO 2026-12-04 coaching fallback: admitted only as the last ledger row after the Claude provider, privacy rows present or absent', () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const chain = [COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version];
  const withReview = [...before, ...chain, REVIEW_EVIDENCE_MIGRATION.version];
  const withClaude = [...withReview, CLAUDE_PROVIDER_MIGRATION.version];
  const fallback = COACHING_FALLBACK_MIGRATION.version;
  const plain = t2EdgeReleaseContract(process.cwd(), [...withClaude, fallback]);
  expect([plain.claudeProvider, plain.coachingFallback, plain.reviewEvidence]).toEqual([true, true, true]);
  expect(plain.ledger).toEqual([...withClaude, fallback]);
  // Without the fallback row the Claude contract is unchanged and carries no fallback flag.
  expect(t2EdgeReleaseContract(process.cwd(), withClaude).coachingFallback).toBeUndefined();
  // The privacy rows (which need the 129 settlement) sort before the fallback; with either privacy state the fallback still
  // reads as installed.
  const qualification = '20261128220000', retention = '20261129233000', settlement = '20261027192550';
  for (const privacy of [[qualification], [qualification, retention]]) {
    const ledger = [...[...withClaude, settlement, ...privacy].sort(), fallback];
    const contract = t2EdgeReleaseContract(process.cwd(), ledger);
    expect([contract.claudeProvider, contract.coachingFallback]).toEqual([true, true]);
  }
  // Refused: without the Claude provider, ahead of it, or anywhere but last.
  const refused = /T2 coaching fallback migration source or predecessor mismatch/;
  expect(() => t2EdgeReleaseContract(process.cwd(), [...withReview, fallback])).toThrow(refused);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...withReview, fallback, CLAUDE_PROVIDER_MIGRATION.version])).toThrow(refused);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...withClaude, fallback, '20261205000000'])).toThrow(refused);
  // The snapshot needs one more trailing catalog row, which must be true.
  const rows = (...tail) => [JSON.stringify([...withClaude, fallback]), null, null, 'true', null, 'true', ...tail];
  expect(() => assertT2ReleaseSnapshot(plain, rows('true', 'true', 'true', 'true', 'true', 'false'))).toThrow(/T2 coaching fallback catalog or ACL mismatch/);
  expect(() => assertT2ReleaseSnapshot(plain, rows('true', 'true', 'true', 'true', 'true'))).toThrow(/incomplete/);
});

it('PO 2026-12-04 coaching fallback: the full release snapshot passes with the fallback installed and refuses a widened table or function grant', async () => {
  const before = [...T2_VERSIONS, ...c1Versions, '20261110173548', '20261112133000', '20261114100000',
    '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
  const withClaude = [...before, COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version,
    FOCUS_PARTIAL_MIGRATION.version, REVIEW_EVIDENCE_MIGRATION.version, CLAUDE_PROVIDER_MIGRATION.version];
  const withFallback = [...withClaude, COACHING_FALLBACK_MIGRATION.version];
  const claude = t2EdgeReleaseContract(process.cwd(), withClaude);
  const contract = t2EdgeReleaseContract(process.cwd(), withFallback);
  // The fallback alters no T2-pinned object: the expected catalog is the Claude one exactly.
  expect(contract.expected).toEqual(claude.expected);
  const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
  const files = readdirSync('backend/supabase/migrations').filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
    .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || withFallback.includes(f.slice(0, 14)));
  expect(files.at(-1)).toBe(COACHING_FALLBACK_MIGRATION.file);
  const pg = new PGlite();
  const snapshot = async (inTransaction = false) => (await pg.exec(inTransaction
    ? t2ReleaseSnapshotQuery(contract).replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '')
    : t2ReleaseSnapshotQuery(contract))).filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
  const ok = async () => (await pg.query(coachingFallbackCatalogQuery())).rows[0].ok;
  try {
    await pg.exec(boot);
    for (const file of files.slice(0, -1)) await pg.exec(readFileSync(join('backend/supabase/migrations', file), 'utf8'));
    expect(await ok()).toBe('false');
    await pg.exec(readFileSync(join('backend/supabase/migrations', COACHING_FALLBACK_MIGRATION.file), 'utf8'));
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${withFallback.map(v => `'${v}'`).join(',')}])`);
    const rows = await snapshot();
    expect(rows).toHaveLength(6 + 6);
    expect(assertT2ReleaseSnapshot(contract, rows)).toMatchObject({ profile: contract.profile, catalogContext: 'retained-production', passed: true });
    // Each widened boundary turns the fallback row false and the release snapshot fails closed.
    for (const widen of ['GRANT INSERT ON public.coaching_fallback_months TO service_role',
      'GRANT SELECT ON public.coaching_fallback_override TO authenticated',
      'GRANT EXECUTE ON FUNCTION public.reserve_coaching_fallback_spend_v1(uuid,uuid,text,text,bigint,bigint) TO authenticated',
      'ALTER TABLE public.coaching_fallback_attempts NO FORCE ROW LEVEL SECURITY',
      `ALTER TABLE public.coaching_fallback_override DROP CONSTRAINT coaching_fallback_override_window;
        ALTER TABLE public.coaching_fallback_override ADD CONSTRAINT coaching_fallback_override_window
          CHECK (expires_at > set_at AND expires_at <= set_at + interval '11 minutes')`,
      `ALTER TABLE public.coaching_fallback_override DROP CONSTRAINT coaching_fallback_override_approved_pair;
        ALTER TABLE public.coaching_fallback_override ADD CONSTRAINT coaching_fallback_override_approved_pair
          CHECK ((provider, model) IN (('anthropic_claude', 'claude-sonnet-5-5'), ('anthropic_claude', 'claude-haiku-5-5'), ('google_gemini', 'gemini-3.6-flash')))`]) {
      await pg.exec(`BEGIN; ${widen}`);
      const widened = await snapshot(true);
      expect(widened.at(-1)).toBe('false');
      expect(() => assertT2ReleaseSnapshot(contract, widened)).toThrow(/T2 coaching fallback catalog or ACL mismatch/);
      await pg.exec('ROLLBACK');
    }
    expect(assertT2ReleaseSnapshot(contract, await snapshot()).passed).toBe(true);
  } finally { await pg.close(); }
}, 240_000);
