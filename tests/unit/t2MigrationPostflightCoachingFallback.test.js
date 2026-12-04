// @vitest-environment node
// Bounded PostgreSQL-WASM catalog controls for the coaching fallback's T2 release row (PO 2026-12-04), not native or production
// proof. Kept in their own file (Sam on #2059 round): `t2MigrationPostflight.test.js` already runs at about the 60 s per-file
// ceiling of the changed-test execution lane on untouched main, so adding these there pushed that lane past it.
import { it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseSnapshotQuery, assertT2ReleaseSnapshot, coachingFallbackCatalogQuery }
  from '../../scripts/lib/t2MigrationPostflight.mjs';
import { CLAUDE_PROVIDER_MIGRATION, COACHING_FALLBACK_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_READINESS_MIGRATION,
  FOCUS_PARTIAL_MIGRATION, REVIEW_EVIDENCE_MIGRATION } from '../../scripts/lib/exactMigrationGate.mjs';

// The two C1 versions the T2 release ledger carries (as in t2MigrationPostflight.test.js).
const c1Versions = ['20261024083000', '20261025021046'];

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
          CHECK ((provider, model) IN (('anthropic_claude', 'claude-sonnet-5-5'), ('anthropic_claude', 'claude-haiku-5-5'), ('google_gemini', 'gemini-3.6-flash')))`,
      // Sam on #2059: a second, unbound clear (the old reason-only shape) beside the bound one, even if never granted.
      `CREATE FUNCTION public.clear_coaching_fallback_override_v1(p_reason text) RETURNS boolean LANGUAGE sql AS 'SELECT true'`,
      // ...and an override that can exist without the id a bound clear names.
      'ALTER TABLE public.coaching_fallback_override ALTER COLUMN id DROP NOT NULL']) {
      await pg.exec(`BEGIN; ${widen}`);
      const widened = await snapshot(true);
      expect(widened.at(-1)).toBe('false');
      expect(() => assertT2ReleaseSnapshot(contract, widened)).toThrow(/T2 coaching fallback catalog or ACL mismatch/);
      await pg.exec('ROLLBACK');
    }
    expect(assertT2ReleaseSnapshot(contract, await snapshot()).passed).toBe(true);
  } finally { await pg.close(); }
}, 240_000);
