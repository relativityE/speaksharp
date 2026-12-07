// @vitest-environment node
// #2079 (20261205160000): bounded PostgreSQL-WASM controls for the migration's two read-only checks, not native or production
// proof (the native full-chain profile main-at-cap-lease-139 is). (1) Its T2 release row: the release ledger admits it only as
// the last row, directly after #1900's, and the release snapshot then proves create_session_and_update_usage's #2079 body (T2
// catalog and C1 checker), the re-pinned retention, the save-obligation lease trigger function and table with the kept lease
// start (T2 catalog), and #1900's admission helper's #2079 body (#1900's catalog row). (2) Its exact before/after postflight.
// Kept in its own file, as #1900's is, so the per-file ceiling of the changed-test lane is not pushed over.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AT_CAP_LEASE_CATALOG_DELTA, T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseContract, t2ReleaseSnapshotQuery,
  assertT2ReleaseSnapshot } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { AT_CAP_LEASE_MIGRATION, CLAUDE_PROVIDER_MIGRATION, COACHING_FALLBACK_MIGRATION, COACHING_CHECKS_MIGRATION,
  COACHING_READINESS_MIGRATION, FOCUS_PARTIAL_MIGRATION, REVIEW_EVIDENCE_MIGRATION, STRICT_APP_INSTANCE_MIGRATION,
  TAKE_CROSSES_EXPIRY_MIGRATION }
  from '../../scripts/lib/exactMigrationGate.mjs';
import { assertAtCapLeaseSnapshot, atCapLeaseContract, atCapLeaseSnapshotQuery } from '../../scripts/lib/atCapLeaseMigrationPostflight.mjs';

const MINE = AT_CAP_LEASE_MIGRATION.version;
const TAKE = TAKE_CROSSES_EXPIRY_MIGRATION.version;
// The release ledger through the #1906 save-journal cleanup (stage 9), as in t2MigrationPostflight.test.js.
const STAGE9 = [...T2_VERSIONS, '20261024083000', '20261025021046', '20261110173548', '20261112133000', '20261114100000',
  '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
const CHAIN = [COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version,
  REVIEW_EVIDENCE_MIGRATION.version, CLAUDE_PROVIDER_MIGRATION.version, COACHING_FALLBACK_MIGRATION.version];
const CREATE = 'public.create_session_and_update_usage(jsonb,text,uuid,text,text,text)';
const LEASE_TRIGGER = 'public._account_save_lease_obligation_v1()';
const HELPER = 'public._ss_take_admitted_in_trial_1900(uuid,uuid)';
const bodyOf = (contract, name) => contract.replaced.find(row => row[0] === name)[2];
const refused = /T2 at-cap lease migration source or predecessor mismatch/;

it('#2079 T2: admitted only as the last ledger row, directly after #1900, with or without the coaching chain', () => {
  const plain = t2EdgeReleaseContract(process.cwd(), [...STAGE9, TAKE, MINE]);
  const chained = t2EdgeReleaseContract(process.cwd(), [...STAGE9, ...CHAIN, TAKE, MINE]);
  for (const contract of [plain, chained]) {
    expect(contract.profile).toBe('post-1906-save-journal-cleanup');
    expect(contract.atCapLease).toBe(true);
    expect(contract.takeCrossesExpiry).toBeDefined();
    expect(contract.ledger.slice(-2)).toEqual([TAKE, MINE]);
    expect(contract.pins.slice(-2)).toEqual([{ version: TAKE, sha256: TAKE_CROSSES_EXPIRY_MIGRATION.sha256 },
      { version: MINE, sha256: AT_CAP_LEASE_MIGRATION.sha256 }]);
  }
  // In the T2 catalog create_session_and_update_usage, the lease trigger function and its table move; the C1 checker expects
  // create_session_and_update_usage's #2079 body, and #1900's catalog row expects the helper's #2079 body.
  const without = t2EdgeReleaseContract(process.cwd(), [...STAGE9, TAKE]);
  expect(without.atCapLease).toBeUndefined();
  expect(Object.keys(plain.expected).filter(key => plain.expected[key] !== without.expected[key]))
    .toEqual(Object.keys(AT_CAP_LEASE_CATALOG_DELTA));
  const c1 = fn => fn.signature === CREATE;
  const mine = atCapLeaseContract(process.cwd(), 'after', MINE);
  expect(plain.c1.functions.find(c1).expected.bodyMd5).toBe(bodyOf(mine, 'create_session_and_update_usage'));
  expect(plain.c1.functions.find(c1).expected.bodyMd5).not.toBe(without.c1.functions.find(c1).expected.bodyMd5);
  const helper = contract => contract.takeCrossesExpiry.helpers.find(fn => fn.signature === HELPER).bodyMd5;
  expect(helper(plain)).toBe(bodyOf(mine, '_ss_take_admitted_in_trial_1900'));
  expect(helper(plain)).not.toBe(helper(without));
  // The snapshot shape is #1900's: no extra trailing row.
  expect(() => assertT2ReleaseSnapshot(plain, [JSON.stringify([...STAGE9, TAKE, MINE]), null, null, 'true', null, 'true', 'true', 'true']))
    .toThrow(/incomplete/);
  // Refused: without #1900, before it, anywhere but last, or ahead of the fallback.
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, MINE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, MINE, TAKE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, TAKE, MINE, ...CHAIN])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, ...CHAIN.slice(0, -1), TAKE, MINE, CHAIN.at(-1)])).toThrow(refused);
});

it('#2079 T2 with #2062 installed: #2062 admitted in its version place, then #1900 and #2079 last, each pinned in version order', () => {
  const instance = STRICT_APP_INSTANCE_MIGRATION.version;
  const all = [...STAGE9, ...CHAIN, instance, TAKE, MINE].sort();
  const contract = t2EdgeReleaseContract(process.cwd(), all);
  expect(contract.ledger).toEqual(all);
  expect(contract.strictAppInstance).toBe(true);
  expect(contract.takeCrossesExpiry).toBeDefined();
  expect(contract.atCapLease).toBe(true);
  expect(contract.pins.slice(-3)).toEqual([{ version: instance, sha256: STRICT_APP_INSTANCE_MIGRATION.sha256 },
    { version: TAKE, sha256: TAKE_CROSSES_EXPIRY_MIGRATION.sha256 }, { version: MINE, sha256: AT_CAP_LEASE_MIGRATION.sha256 }]);
  // On top of #2062 and #1900, #2079 still moves only its own T2 catalog rows.
  const without = t2EdgeReleaseContract(process.cwd(), all.filter(version => version !== MINE));
  expect(Object.keys(contract.expected).filter(key => contract.expected[key] !== without.expected[key]))
    .toEqual(Object.keys(AT_CAP_LEASE_CATALOG_DELTA));
  // #2062 does not stand in for #1900: without #1900, #2079 is refused.
  expect(() => t2ReleaseContract(process.cwd(), all.filter(version => version !== TAKE))).toThrow(refused);
});

it('#2079 postflight: the contract is derived from the exact source and its predecessor, and refuses another target', () => {
  const contract = atCapLeaseContract(process.cwd(), 'before', MINE);
  expect(contract.predecessorVersions).toEqual(['20261112133000', '20261205030000', '20261025021046']);
  expect(contract.replaced.map(row => row[0])).toEqual(['_account_save_lease_obligation_v1', '_ss_take_admitted_in_trial_1900',
    'create_session_and_update_usage']);
  contract.replaced.forEach((row, index) => expect(row[2]).not.toBe(contract.predecessors[index][2]));
  expect(() => atCapLeaseContract(process.cwd(), 'before', TAKE)).toThrow(/phase\/target invalid/);
  expect(() => atCapLeaseContract(process.cwd(), 'during', MINE)).toThrow(/phase\/target invalid/);
});

describe('#2079 on the shipped chain (PGlite)', () => {
  const pg = new PGlite();
  const dir = 'backend/supabase/migrations';
  const ledger = [...STAGE9, ...CHAIN, TAKE, MINE];
  let before;
  const release = t2EdgeReleaseContract(process.cwd(), ledger);
  const t2 = async () => (await pg.exec(t2ReleaseSnapshotQuery(release))).filter(r => r.rows?.length)
    .map(r => String(Object.values(r.rows[0])[0]));
  const snapshot = async () => JSON.parse((await pg.query(atCapLeaseSnapshotQuery())).rows[0].json_build_object);
  const after = atCapLeaseContract(process.cwd(), 'after', MINE);
  beforeAll(async () => {
    const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
    await pg.exec(boot);
    const files = readdirSync(dir).filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
      .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || ledger.includes(f.slice(0, 14)));
    // Setup guard: the #2079 migration is the last file and is withheld until the case applies it.
    if (files.at(-1) !== AT_CAP_LEASE_MIGRATION.file) throw new Error(`last migration is ${files.at(-1)}, expected ${AT_CAP_LEASE_MIGRATION.file}`);
    for (const file of files.slice(0, -1)) await pg.exec(readFileSync(join(dir, file), 'utf8'));
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${files.slice(0, -1).map(f => `'${f.slice(0, 14)}'`).join(',')}])`);
  }, 240_000);
  afterAll(async () => { await pg.close(); });

  it('before: the predecessor body is exact; the T2 release snapshot refuses until the migration is applied', async () => {
    before = await snapshot();
    expect(assertAtCapLeaseSnapshot(atCapLeaseContract(process.cwd(), 'before', MINE), before))
      .toMatchObject({ mode: 'before', target: 'absent', predecessors: ['20261112133000', '20261205030000', '20261025021046'] });
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    await expect(t2().then(rows => assertT2ReleaseSnapshot(release, rows))).rejects.toThrow(/T2 /);
    await pg.exec(`DELETE FROM supabase_migrations.schema_migrations WHERE version='${MINE}'`);
  });

  it('after: exact source, ACL unchanged; the T2 release snapshot passes with exactly the pinned catalog delta', async () => {
    await pg.exec(readFileSync(join(dir, AT_CAP_LEASE_MIGRATION.file), 'utf8'));
    // Applied but not yet recorded: the before phase refuses (body differs), the after phase refuses (ledger).
    await expect(snapshot().then(s => assertAtCapLeaseSnapshot(atCapLeaseContract(process.cwd(), 'before', MINE), s)))
      .rejects.toThrow(/function catalog differs from its predecessor source/);
    await expect(snapshot().then(s => assertAtCapLeaseSnapshot(after, s, before))).rejects.toThrow(/ledger does not match/);
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    expect(assertAtCapLeaseSnapshot(after, await snapshot(), before)).toMatchObject({ mode: 'after', target: 'exact', functions: 3 });
    expect(() => assertAtCapLeaseSnapshot(after, before, before)).toThrow(/ledger does not match/);
    expect(() => assertAtCapLeaseSnapshot(after, { ...before, ledger: [...before.ledger, MINE].sort() }, before))
      .toThrow(/function catalog differs from the #2079 source/);
    const rows = await t2();
    expect(rows).toHaveLength(6 + CHAIN.length + 1);
    for (const [key, fingerprint] of Object.entries(AT_CAP_LEASE_CATALOG_DELTA)) expect(JSON.parse(rows[1])[key]).toBe(fingerprint);
    expect(assertT2ReleaseSnapshot(release, rows)).toMatchObject({ profile: 'post-1906-save-journal-cleanup', passed: true });
  });

  // Each mutation is applied, judged by both checks, then undone; neither check may pass it.
  const fn = async signature => (await pg.query('SELECT pg_get_functiondef(to_regprocedure($1)) AS d', [signature])).rows[0].d;
  const mutations = {
    'create_session_and_update_usage body changed (retention pin broken)': async () => {
      const d = await fn(CREATE);
      return [d.replace(/BEGIN/i, 'BEGIN\n  PERFORM 1;'), d, /retention pins do not hold/];
    },
    'the at-cap lease dropped from the body': async () => {
      const d = await fn(CREATE);
      return [d.replace('WHEN v_at_cap_lease IS NOT NULL THEN v_at_cap_lease', 'WHEN false THEN v_at_cap_lease'), d, /retention pins do not hold/];
    },
    'the lease trigger no longer follows a re-acquired lease': async () => {
      const d = await fn(LEASE_TRIGGER);
      return [d.replace('IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN', 'IF false THEN'), d,
        /function catalog differs from the #2079 source/];
    },
    "the helper no longer reads the kept start": async () => {
      const d = await fn(HELPER);
      return [d.replace('COALESCE(l.started_at, ob.lease_started_at)', 'l.started_at'), d,
        /function catalog differs from the #2079 source/];
    },
    'the kept lease start column dropped': async () => ['ALTER TABLE public.account_save_obligations DROP COLUMN lease_started_at',
      `ALTER TABLE public.account_save_obligations ADD COLUMN lease_started_at timestamptz;
       COMMENT ON COLUMN public.account_save_obligations.lease_started_at IS '#2079: when this lease was last acquired (active_recording_lease.started_at), kept after the lease is released. Written only by _account_save_lease_obligation_v1; NULL when unknown.'`,
      /kept lease start column missing or mistyped/],
    'save obligations readable by authenticated': async () => ['GRANT SELECT ON public.account_save_obligations TO authenticated',
      'REVOKE SELECT ON public.account_save_obligations FROM authenticated', /save obligations open to an API role/],
    'search_path changed': async () => [`ALTER FUNCTION ${CREATE} SET search_path TO pg_catalog`,
      `ALTER FUNCTION ${CREATE} SET search_path TO public, pg_temp`, /retention pins do not hold/],
    'newly granted to anon with grant option': async () => [`GRANT EXECUTE ON FUNCTION ${CREATE} TO anon WITH GRANT OPTION`,
      `REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION ${CREATE} FROM anon; REVOKE EXECUTE ON FUNCTION ${CREATE} FROM anon`,
      /replaced function ACL changed/],
    'an extra overload': async () => ['CREATE FUNCTION public.create_session_and_update_usage(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$',
      'DROP FUNCTION public.create_session_and_update_usage(text)', /another overload changed/],
  };
  const postflightOnly = ['newly granted to anon with grant option', 'an extra overload'];
  const refusedBy = async (name, refuse) => {
    const [mutate, undo, reason] = await mutations[name]();
    await pg.exec(mutate);
    try { await refuse(reason); } finally { await pg.exec(undo); }
    expect(assertAtCapLeaseSnapshot(after, await snapshot(), before).target).toBe('exact');
  };
  const postflight = () => snapshot().then(s => assertAtCapLeaseSnapshot(after, s, before));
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
