// @vitest-environment node
// #1900 / J1.e (20261205030000): bounded PostgreSQL-WASM controls for the migration's two read-only checks, not native or
// production proof (the native full-chain profile main-take-crosses-expiry-138 is). (1) Its T2 release row: the release ledger
// admits it only as the last row on a stage-9 ledger, and the release snapshot then proves the two owner-only helpers, the
// replaced bodies and the re-pinned retention. (2) Its exact before/after postflight. Kept in its own file, as the coaching
// fallback's is, so the per-file ceiling of the changed-test lane is not pushed over by t2MigrationPostflight.test.js.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { T2_VERSIONS, TAKE_CROSSES_EXPIRY_CATALOG_DELTA, t2EdgeReleaseContract, t2ReleaseContract, t2ReleaseSnapshotQuery,
  assertT2ReleaseSnapshot } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { CLAUDE_PROVIDER_MIGRATION, COACHING_FALLBACK_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_READINESS_MIGRATION,
  FOCUS_PARTIAL_MIGRATION, REVIEW_EVIDENCE_MIGRATION, STRICT_APP_INSTANCE_MIGRATION, TAKE_CROSSES_EXPIRY_MIGRATION }
  from '../../scripts/lib/exactMigrationGate.mjs';
import { assertTakeCrossesExpirySnapshot, takeCrossesExpiryContract, takeCrossesExpirySnapshotQuery }
  from '../../scripts/lib/takeCrossesExpiryMigrationPostflight.mjs';

const MINE = TAKE_CROSSES_EXPIRY_MIGRATION.version;
// The release ledger through the #1906 save-journal cleanup (stage 9), as in t2MigrationPostflight.test.js.
const STAGE9 = [...T2_VERSIONS, '20261024083000', '20261025021046', '20261110173548', '20261112133000', '20261114100000',
  '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
const CHAIN = [COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version,
  REVIEW_EVIDENCE_MIGRATION.version, CLAUDE_PROVIDER_MIGRATION.version, COACHING_FALLBACK_MIGRATION.version];
const refused = /T2 take-crosses-expiry migration source or predecessor mismatch/;

it('#1900 T2: admitted only as the last ledger row on a stage-9 ledger, with or without the coaching chain', () => {
  const plain = t2EdgeReleaseContract(process.cwd(), [...STAGE9, MINE]);
  const chained = t2EdgeReleaseContract(process.cwd(), [...STAGE9, ...CHAIN, MINE]);
  for (const contract of [plain, chained]) {
    expect(contract.profile).toBe('post-1906-save-journal-cleanup');
    expect(contract.takeCrossesExpiry.helpers.map(fn => fn.signature)).toEqual(['public._ss_take_admitted_in_trial_1900(uuid,uuid)',
      'public._ss_product_access_at_clock_1900(uuid)']);
    expect(contract.pins.at(-1)).toEqual({ version: MINE, sha256: TAKE_CROSSES_EXPIRY_MIGRATION.sha256 });
  }
  expect(chained.coachingFallback).toBe(true);
  // Only complete_session_v2 moves in the T2 catalog, and the C1 checker expects its #1900 body.
  const without = t2EdgeReleaseContract(process.cwd(), STAGE9);
  expect(without.takeCrossesExpiry).toBeUndefined();
  expect(Object.keys(plain.expected).filter(key => plain.expected[key] !== without.expected[key]))
    .toEqual(Object.keys(TAKE_CROSSES_EXPIRY_CATALOG_DELTA));
  const c1 = fn => fn.signature.startsWith('public.complete_session_v2(');
  expect(plain.c1.functions.find(c1).expected.bodyMd5).toBe(plain.takeCrossesExpiry.c1.bodyMd5);
  expect(plain.c1.functions.find(c1).expected.bodyMd5).not.toBe(without.c1.functions.find(c1).expected.bodyMd5);
  // Refused: before the save-journal cleanup, anywhere but last, or ahead of the fallback.
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9.slice(0, -1), MINE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, MINE, ...CHAIN])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, ...CHAIN.slice(0, -1), MINE, CHAIN.at(-1)])).toThrow(refused);
  // The snapshot needs one more trailing row, which must be true.
  const rows = (...tail) => [JSON.stringify([...STAGE9, MINE]), null, null, 'true', null, 'true', ...tail];
  expect(() => assertT2ReleaseSnapshot(plain, rows('false'))).toThrow(/T2 take-crosses-expiry catalog or ACL mismatch/);
  expect(() => assertT2ReleaseSnapshot(plain, rows())).toThrow(/incomplete/);
});

it('#1900 T2 with #2062 installed: both rows admitted in version order, each pinned and each checked by its own snapshot row', () => {
  const instance = STRICT_APP_INSTANCE_MIGRATION.version;
  const both = [...STAGE9, ...CHAIN, instance, MINE].sort();
  const contract = t2EdgeReleaseContract(process.cwd(), both);
  expect(contract.ledger).toEqual(both);
  expect(contract.strictAppInstance).toBe(true);
  expect(contract.takeCrossesExpiry.c1.signature.startsWith('public.complete_session_v2(')).toBe(true);
  expect(contract.pins.slice(-2)).toEqual([{ version: instance, sha256: STRICT_APP_INSTANCE_MIGRATION.sha256 },
    { version: MINE, sha256: TAKE_CROSSES_EXPIRY_MIGRATION.sha256 }]);
  // On top of #2062, #1900 still moves only its own T2 catalog row.
  const instanceOnly = t2EdgeReleaseContract(process.cwd(), both.filter(version => version !== MINE));
  expect(Object.keys(contract.expected).filter(key => contract.expected[key] !== instanceOnly.expected[key]))
    .toEqual(Object.keys(TAKE_CROSSES_EXPIRY_CATALOG_DELTA));
  // #2062 does not stand in for #1900's predecessors: #1900 is still refused before the save-journal cleanup.
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9.slice(0, -1), ...CHAIN, instance, MINE].sort())).toThrow(/T2 /);
  // Every chain row passes; then #1900's row, then #2062's: each failure is reported as its own.
  const ok = Array(CHAIN.length).fill('true');
  const rows = (take, strict) => [JSON.stringify(both), null, null, 'true', null, 'true', ...ok, take, strict];
  expect(() => assertT2ReleaseSnapshot(contract, rows('false', 'true'))).toThrow(/T2 take-crosses-expiry catalog or ACL mismatch/);
  expect(() => assertT2ReleaseSnapshot(contract, rows('true', 'false'))).toThrow(/T2 strict app-instance rollout row missing or malformed/);
});

it('#1900 postflight: the contract is derived from the exact source and its predecessors, and refuses another target', () => {
  const contract = takeCrossesExpiryContract(process.cwd(), 'before', MINE);
  expect(contract.predecessorVersions).toEqual(['20260812041500', '20261117105700', '20261025021046']);
  expect(contract.replaced.map(row => row[0])).toEqual(['update_user_usage', 'persist_account_coaching_with_consent_v1', 'complete_session_v2']);
  expect(() => takeCrossesExpiryContract(process.cwd(), 'before', '20261204120000')).toThrow(/phase\/target invalid/);
  expect(() => takeCrossesExpiryContract(process.cwd(), 'during', MINE)).toThrow(/phase\/target invalid/);
});

describe('#1900 on the shipped chain (PGlite)', () => {
  const pg = new PGlite();
  const dir = 'backend/supabase/migrations';
  const ledger = [...STAGE9, ...CHAIN, MINE];
  let before;
  const release = t2EdgeReleaseContract(process.cwd(), ledger);
  const t2 = async () => (await pg.exec(t2ReleaseSnapshotQuery(release))).filter(r => r.rows?.length)
    .map(r => String(Object.values(r.rows[0])[0]));
  const snapshot = async () => JSON.parse((await pg.query(takeCrossesExpirySnapshotQuery())).rows[0].json_build_object);
  const after = takeCrossesExpiryContract(process.cwd(), 'after', MINE);
  beforeAll(async () => {
    const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
    await pg.exec(boot);
    const files = readdirSync(dir).filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
      .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || ledger.includes(f.slice(0, 14)));
    // Setup guard: the #1900 migration is the last file and is withheld until the case applies it.
    if (files.at(-1) !== TAKE_CROSSES_EXPIRY_MIGRATION.file) throw new Error(`last migration is ${files.at(-1)}, expected ${TAKE_CROSSES_EXPIRY_MIGRATION.file}`);
    for (const file of files.slice(0, -1)) await pg.exec(readFileSync(join(dir, file), 'utf8'));
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${files.slice(0, -1).map(f => `'${f.slice(0, 14)}'`).join(',')}])`);
  }, 240_000);
  afterAll(async () => { await pg.close(); });

  it('before: the predecessor bodies are exact and no helper exists; the T2 row is false until the migration is applied', async () => {
    before = await snapshot();
    expect(assertTakeCrossesExpirySnapshot(takeCrossesExpiryContract(process.cwd(), 'before', MINE), before))
      .toMatchObject({ mode: 'before', target: 'absent' });
    // The release snapshot with the ledger listing the migration refuses until its objects are installed.
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    expect(() => assertT2ReleaseSnapshot(release, [])).toThrow(/incomplete/);
    await expect(t2().then(rows => assertT2ReleaseSnapshot(release, rows))).rejects.toThrow(/T2 take-crosses-expiry catalog or ACL mismatch/);
    await pg.exec(`DELETE FROM supabase_migrations.schema_migrations WHERE version='${MINE}'`);
  });

  it('after: exact sources, closed helpers, ACLs unchanged; the T2 release snapshot passes', async () => {
    await pg.exec(readFileSync(join(dir, TAKE_CROSSES_EXPIRY_MIGRATION.file), 'utf8'));
    // Applied but not yet recorded: the before phase refuses (helpers present), the after phase refuses (ledger).
    await expect(snapshot().then(s => assertTakeCrossesExpirySnapshot(takeCrossesExpiryContract(process.cwd(), 'before', MINE), s)))
      .rejects.toThrow(/target helper already present/);
    await expect(snapshot().then(s => assertTakeCrossesExpirySnapshot(after, s, before))).rejects.toThrow(/ledger does not match/);
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    expect(assertTakeCrossesExpirySnapshot(after, await snapshot(), before)).toMatchObject({ mode: 'after', target: 'exact', functions: 5 });
    expect(() => assertTakeCrossesExpirySnapshot(after, before, before)).toThrow(/ledger does not match/);
    expect(() => assertTakeCrossesExpirySnapshot(after, { ...before, ledger: [...before.ledger, MINE].sort() }, before))
      .toThrow(/function catalog differs from the #1900 source/);
    const rows = await t2();
    expect(rows).toHaveLength(6 + CHAIN.length + 1);
    expect(assertT2ReleaseSnapshot(release, rows)).toMatchObject({ profile: 'post-1906-save-journal-cleanup', passed: true });
  });

  // Each mutation is applied, judged by both checks, then undone; neither check may pass it.
  const fn = async signature => (await pg.query('SELECT pg_get_functiondef(to_regprocedure($1)) AS d', [signature])).rows[0].d;
  const bodyChange = async signature => { const d = await fn(signature); return [d.replace(/BEGIN/i, 'BEGIN\n  PERFORM 1;'), d]; };
  const mutations = {
    'a helper granted to authenticated': async () => ['GRANT EXECUTE ON FUNCTION public._ss_product_access_at_clock_1900(uuid) TO authenticated',
      'REVOKE EXECUTE ON FUNCTION public._ss_product_access_at_clock_1900(uuid) FROM authenticated', /helper executable by an API role/],
    'the access check evaluated at transaction start': async () => {
      const d = await fn('public._ss_product_access_at_clock_1900(uuid)');
      return [d.replace('clock_timestamp()', 'now()'), d, /function catalog differs/];
    },
    'update_user_usage body changed': async () => [...await bodyChange('public.update_user_usage(integer,text,uuid)'), /function catalog differs/],
    'the persist body changed': async () => [...await bodyChange(
      'public.persist_account_coaching_with_consent_v1(uuid,boolean,uuid,uuid,jsonb,text,text,text,date,integer,integer,integer)'),
    /function catalog differs/],
    'complete_session_v2 body changed (retention pin broken)': async () => [...await bodyChange(
      'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)'), /retention pins do not hold/],
    'an extra helper overload': async () => ['CREATE FUNCTION public._ss_take_admitted_in_trial_1900(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$',
      'DROP FUNCTION public._ss_take_admitted_in_trial_1900(text)', /function catalog differs/],
    'update_user_usage newly granted to anon': async () => ['GRANT EXECUTE ON FUNCTION public.update_user_usage(integer,text,uuid) TO anon',
      'REVOKE EXECUTE ON FUNCTION public.update_user_usage(integer,text,uuid) FROM anon', /replaced function ACL changed/],
    // The legacy single-argument overload is not the migration's to change.
    'the legacy update_user_usage(integer) overload changed': async () => [
      'GRANT EXECUTE ON FUNCTION public.update_user_usage(integer) TO service_role',
      'REVOKE EXECUTE ON FUNCTION public.update_user_usage(integer) FROM service_role', /another overload changed/],
  };
  const postflightOnly = ['update_user_usage newly granted to anon', 'the legacy update_user_usage(integer) overload changed'];
  const refusedBy = async (name, refuse) => {
    const [mutate, undo, reason] = await mutations[name]();
    await pg.exec(mutate);
    try { await refuse(reason); } finally { await pg.exec(undo); }
    expect(assertTakeCrossesExpirySnapshot(after, await snapshot(), before).target).toBe('exact');
  };
  const postflight = () => snapshot().then(s => assertTakeCrossesExpirySnapshot(after, s, before));
  for (const name of Object.keys(mutations).filter(name => !postflightOnly.includes(name))) {
    it(`refused by the postflight and the T2 row: ${name}`, () => refusedBy(name, async reason => {
      await expect(postflight()).rejects.toThrow(reason);
      await expect(t2().then(rows => assertT2ReleaseSnapshot(release, rows))).rejects.toThrow(/T2 /);
    }));
  }
  for (const name of postflightOnly) {
    it(`refused by the postflight: ${name}`, () => refusedBy(name, reason => expect(postflight()).rejects.toThrow(reason)));
  }
});
