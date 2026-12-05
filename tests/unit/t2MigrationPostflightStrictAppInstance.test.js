// @vitest-environment node
import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseSnapshotQuery, assertT2ReleaseSnapshot } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { COACHING_CHAIN, STRICT_APP_INSTANCE_MIGRATION } from '../../scripts/lib/exactMigrationGate.mjs';

const predecessor = [...T2_VERSIONS, '20261024083000', '20261025021046', '20261110173548', '20261112133000',
  '20261114100000', '20261114170000', '20261117105700', '20261119120000', '20261119200000',
  ...COACHING_CHAIN.map(p => p.version)].sort();
const version = STRICT_APP_INSTANCE_MIGRATION.version;
const ledger = [...predecessor, version].sort();

it('admits the exact strict-instance entry before coaching fallback, with checked schema evidence', () => {
  expect(t2EdgeReleaseContract(process.cwd(), predecessor).strictAppInstance).toBeUndefined();
  const contract = t2EdgeReleaseContract(process.cwd(), ledger);
  expect(contract.strictAppInstance).toBe(true);
  expect(contract.ledger).toEqual(ledger);
  expect(contract.pins).toContainEqual({ version, sha256: STRICT_APP_INSTANCE_MIGRATION.sha256 });
  expect(() => t2EdgeReleaseContract(process.cwd(), [...predecessor, version])).toThrow(/T2 .*ledger|T2 .*predecessor/);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...ledger, version].sort())).toThrow(/T2 .*ledger|T2 .*predecessor/);
  expect(() => t2EdgeReleaseContract(process.cwd(), ledger.filter(x => x !== '20261119200000'))).toThrow(/T2 .*ledger|T2 .*predecessor/);
});

it('accepts the disposed database after the real OFF migration and refuses drift in its wrapper, ACL and guards', async () => {
  const folder = 'backend/supabase/migrations';
  const files = readdirSync(folder).filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
    .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || predecessor.includes(f.slice(0, 14)));
  const bootstrap = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8')
    .split('const BOOTSTRAP = `')[1].split('`;')[0];
  const db = new PGlite();
  const contract = t2EdgeReleaseContract(process.cwd(), ledger);
  const snapshot = t2ReleaseSnapshotQuery(contract);
  const read = async (inTransaction = false) => (await db.exec(inTransaction
    ? snapshot.replace(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/, '').replace(/COMMIT;\s*$/, '')
    : snapshot)).filter(result => result.rows?.length).map(result => String(Object.values(result.rows[0])[0]));
  try {
    await db.exec(bootstrap);
    for (const file of files) await db.exec(readFileSync(join(folder, file), 'utf8'));
    await db.exec('CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id))');
    // Match the production installation order: coaching fallback is already installed, then the earlier strict-instance version.
    await db.exec(readFileSync(join(folder, STRICT_APP_INSTANCE_MIGRATION.file), 'utf8'));
    await db.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${ledger.map(v => `'${v}'`).join(',')}]);`);
    expect((await db.query('SELECT enforced FROM public.app_instance_rollout')).rows).toEqual([{ enforced: false }]);
    expect(assertT2ReleaseSnapshot(contract, await read()).passed).toBe(true);
    for (const [mutation, refused] of [
      ["GRANT EXECUTE ON FUNCTION public._ss_acquire_recording_lease_before_app_instance(uuid,text,boolean) TO authenticated", /catalog mismatch.*_ss_acquire_recording_lease_before_app_instance/],
      ["ALTER FUNCTION public.acquire_recording_lease(uuid,text,boolean) SET search_path = public", /catalog mismatch.*acquire_recording_lease/],
      ["ALTER TABLE public.sessions DISABLE TRIGGER ss_admitted_app_write", /catalog mismatch.*ss_admitted_app_write/],
      ["DELETE FROM public.app_instance_rollout", /rollout row missing/],
    ]) {
      await db.exec(`BEGIN; ${mutation};`);
      const observed = await read(true);
      expect(() => assertT2ReleaseSnapshot(contract, observed)).toThrow(refused);
      await db.exec('ROLLBACK');
    }
    expect(assertT2ReleaseSnapshot(contract, await read()).passed).toBe(true);
  } finally { await db.close(); }
}, 240_000);
