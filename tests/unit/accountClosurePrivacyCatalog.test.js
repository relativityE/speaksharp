// @vitest-environment node
// Exact-source privacy-rollout catalog proofs run separately from the historical T2 matrix.
import { it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseSnapshotQuery, assertT2ReleaseSnapshot } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { C1_VERSIONS } from '../../scripts/lib/c1MigrationPostflight.mjs';
import { CLAUDE_PROVIDER_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_READINESS_MIGRATION,
    FOCUS_PARTIAL_MIGRATION, REVIEW_EVIDENCE_MIGRATION } from '../../scripts/lib/exactMigrationGate.mjs';

const read = name => readFileSync(name, 'utf8');
const source = name => read('backend/supabase/migrations/' + name);

it('privacy rollout extends only the exact post-129 and Claude ledger with qualification then retention', async () => {
  const base = [...T2_VERSIONS, ...C1_VERSIONS, '20261027192550', '20261110173548', '20261112133000',
    '20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000',
    COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version,
    REVIEW_EVIDENCE_MIGRATION.version, CLAUDE_PROVIDER_MIGRATION.version].sort();
  const q = '20261128220000';
  const r = '20261129233000';
  const withQ = [...base, q].sort();
  const withR = [...withQ, r].sort();
  const contract = ledger => t2EdgeReleaseContract(process.cwd(), ledger);
  expect(() => contract([...base, r].sort())).toThrow(/requires completion qualification/);
  expect(() => contract([...base, q])).toThrow(/ledger order/);
  expect(() => contract(withQ.filter(v => v !== '20261027192550'))).toThrow(/predecessor/);
  expect(() => contract(withQ.filter(v => v !== CLAUDE_PROVIDER_MIGRATION.version))).toThrow(/predecessor/);
  const pg = new PGlite();
  try {
    const boot = read('tests/db/trial-read-access-current-chain.integration.test.ts').split('const BOOTSTRAP = `')[1].split('`;')[0];
    await pg.exec(boot);
    const files = readdirSync('backend/supabase/migrations').filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort();
    for (const file of files.filter(f => f.slice(0, 14) < T2_VERSIONS[0] || base.includes(f.slice(0, 14)))) {
      await pg.exec(source(file));
    }
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${base.map(v => `'${v}'`).join(',')}])`);
    const snapshot = async c => (await pg.exec(t2ReleaseSnapshotQuery(c)))
      .filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
    const c0 = contract(base), c1 = contract(withQ), c2 = contract(withR);
    expect(assertT2ReleaseSnapshot(c0, await snapshot(c0)).passed).toBe(true);
    await pg.exec(source(files.find(f => f.startsWith(q))));
    // A body installed without its ledger record cannot be passed off as the preceding stage.
    expect(() => assertT2ReleaseSnapshot(c0, [])).toThrow();
    const partial = await snapshot(c0);
    expect(() => assertT2ReleaseSnapshot(c0, partial)).toThrow(/T2 catalog mismatch/);
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES('${q}')`);
    expect(assertT2ReleaseSnapshot(c1, await snapshot(c1)).passed).toBe(true);
    await pg.exec('GRANT SELECT ON public.account_completion_qualification_grants TO service_role');
    const widenedGrant = await snapshot(c1);
    expect(() => assertT2ReleaseSnapshot(c1, widenedGrant))
      .toThrow('T2 catalog mismatch: table:public.account_completion_qualification_grants');
    await pg.exec('REVOKE SELECT ON public.account_completion_qualification_grants FROM service_role');
    expect(assertT2ReleaseSnapshot(c1, await snapshot(c1)).passed).toBe(true);
    await pg.exec(source(files.find(f => f.startsWith(r))));
    const mixed = await snapshot(c1);
    expect(() => assertT2ReleaseSnapshot(c1, mixed)).toThrow(/T2 (?:catalog mismatch|release known129 function family)/);
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES('${r}')`);
    const installed = await snapshot(c2);
    expect(assertT2ReleaseSnapshot(c2, installed).passed).toBe(true);
    const fn = 'public.purge_expired_account_closure_replay_v1()';
    const refused = 'T2 catalog mismatch: function:' + fn;
    const body = (await pg.query(`SELECT pg_get_functiondef(to_regprocedure('${fn}')) AS body`)).rows[0].body;
    await pg.exec(`CREATE OR REPLACE FUNCTION ${fn} RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
      SET search_path='' AS $$ BEGIN RETURN 0; END; $$;`);
    const noOp = await snapshot(c2);
    expect(() => assertT2ReleaseSnapshot(c2, noOp)).toThrow(refused);
    await pg.exec(body);
    await pg.exec(`ALTER FUNCTION ${fn} SECURITY INVOKER`);
    const wrongSecurity = await snapshot(c2);
    expect(() => assertT2ReleaseSnapshot(c2, wrongSecurity)).toThrow(refused);
    await pg.exec(body);
    expect(assertT2ReleaseSnapshot(c2, await snapshot(c2)).passed).toBe(true);
  } finally { await pg.close(); }
}, 240_000);
