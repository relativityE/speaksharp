// @vitest-environment node
// #2090 (20261207140000): bounded PostgreSQL-WASM controls for the migration's two read-only checks, not native or production
// proof (the native full-chain profile main-at-cap-first-completion-140 is). (1) Its T2 release row: the release ledger admits
// it only as the last row, directly after #2079's, and the release snapshot then proves complete_session_v2's #2090 body (T2
// catalog and C1 checker) and the re-pinned retention. (2) Its exact before/after postflight.
// Kept in its own file, as #1900's and #2079's are, so the per-file ceiling of the changed-test lane is not pushed over.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AT_CAP_FIRST_COMPLETION_CATALOG_DELTA, T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseContract, t2ReleaseSnapshotQuery,
  assertT2ReleaseSnapshot } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { AT_CAP_FIRST_COMPLETION_MIGRATION, AT_CAP_LEASE_MIGRATION, CLAUDE_PROVIDER_MIGRATION, COACHING_FALLBACK_MIGRATION,
  COACHING_CHECKS_MIGRATION, COACHING_READINESS_MIGRATION, FOCUS_PARTIAL_MIGRATION, REVIEW_EVIDENCE_MIGRATION,
  STRICT_APP_INSTANCE_MIGRATION, TAKE_CROSSES_EXPIRY_MIGRATION } from '../../scripts/lib/exactMigrationGate.mjs';
import { assertAtCapFirstCompletionSnapshot, atCapFirstCompletionContract, atCapFirstCompletionSnapshotQuery }
  from '../../scripts/lib/atCapFirstCompletionMigrationPostflight.mjs';

const MINE = AT_CAP_FIRST_COMPLETION_MIGRATION.version;
const LEASE = AT_CAP_LEASE_MIGRATION.version;
const TAKE = TAKE_CROSSES_EXPIRY_MIGRATION.version;
// The release ledger through the #1906 save-journal cleanup (stage 9), as in t2MigrationPostflight.test.js.
const STAGE9 = [...T2_VERSIONS, '20261024083000', '20261025021046', '20261110173548', '20261112133000', '20261114100000',
  '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
const CHAIN = [COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version,
  REVIEW_EVIDENCE_MIGRATION.version, CLAUDE_PROVIDER_MIGRATION.version, COACHING_FALLBACK_MIGRATION.version];
const COMPLETE = 'public.complete_session_v2(uuid,text,integer,text,jsonb,integer,double precision,double precision,jsonb,jsonb,text)';
const refused = /T2 at-cap first-completion migration source or predecessor mismatch/;

it('#2090 T2: admitted only as the last ledger row, directly after #2079, with or without the coaching chain', () => {
  const plain = t2EdgeReleaseContract(process.cwd(), [...STAGE9, TAKE, LEASE, MINE]);
  const chained = t2EdgeReleaseContract(process.cwd(), [...STAGE9, ...CHAIN, TAKE, LEASE, MINE]);
  for (const contract of [plain, chained]) {
    expect(contract.profile).toBe('post-1906-save-journal-cleanup');
    expect(contract.atCapFirstCompletion).toBe(true);
    expect(contract.atCapLease).toBe(true);
    expect(contract.takeCrossesExpiry).toBeDefined();
    expect(contract.ledger.slice(-3)).toEqual([TAKE, LEASE, MINE]);
    expect(contract.pins.slice(-2)).toEqual([{ version: LEASE, sha256: AT_CAP_LEASE_MIGRATION.sha256 },
      { version: MINE, sha256: AT_CAP_FIRST_COMPLETION_MIGRATION.sha256 }]);
  }
  // In the T2 catalog only complete_session_v2 moves; the C1 checker expects its #2090 body.
  const without = t2EdgeReleaseContract(process.cwd(), [...STAGE9, TAKE, LEASE]);
  expect(without.atCapFirstCompletion).toBeUndefined();
  expect(Object.keys(plain.expected).filter(key => plain.expected[key] !== without.expected[key]))
    .toEqual(Object.keys(AT_CAP_FIRST_COMPLETION_CATALOG_DELTA));
  const c1 = fn => fn.signature === COMPLETE;
  const mine = atCapFirstCompletionContract(process.cwd(), 'after', MINE);
  expect(plain.c1.functions.find(c1).expected.bodyMd5).toBe(mine.replaced[0][2]);
  expect(plain.c1.functions.find(c1).expected.bodyMd5).not.toBe(without.c1.functions.find(c1).expected.bodyMd5);
  // #1900's other rows are unchanged by #2090.
  expect(plain.takeCrossesExpiry).toEqual(without.takeCrossesExpiry);
  // Refused: without #2079, before it, without #1900, anywhere but last, or ahead of the fallback.
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, TAKE, MINE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, MINE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, TAKE, MINE, LEASE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, LEASE, MINE])).toThrow(/T2 at-cap lease migration source or predecessor mismatch/);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, TAKE, LEASE, MINE, ...CHAIN])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, ...CHAIN.slice(0, -1), TAKE, LEASE, MINE, CHAIN.at(-1)])).toThrow(refused);
});

it('#2090 T2 with #2062 installed: #2062 admitted in its version place, then #1900, #2079 and #2090 last, in version order', () => {
  const instance = STRICT_APP_INSTANCE_MIGRATION.version;
  const all = [...STAGE9, ...CHAIN, instance, TAKE, LEASE, MINE].sort();
  const contract = t2EdgeReleaseContract(process.cwd(), all);
  expect(contract.ledger).toEqual(all);
  expect(contract.strictAppInstance).toBe(true);
  expect(contract.atCapFirstCompletion).toBe(true);
  expect(contract.pins.slice(-4)).toEqual([{ version: instance, sha256: STRICT_APP_INSTANCE_MIGRATION.sha256 },
    { version: TAKE, sha256: TAKE_CROSSES_EXPIRY_MIGRATION.sha256 }, { version: LEASE, sha256: AT_CAP_LEASE_MIGRATION.sha256 },
    { version: MINE, sha256: AT_CAP_FIRST_COMPLETION_MIGRATION.sha256 }]);
  const without = t2EdgeReleaseContract(process.cwd(), all.filter(version => version !== MINE));
  expect(Object.keys(contract.expected).filter(key => contract.expected[key] !== without.expected[key]))
    .toEqual(Object.keys(AT_CAP_FIRST_COMPLETION_CATALOG_DELTA));
  // #2062 does not stand in for #2079: without it, #2090 is refused.
  expect(() => t2ReleaseContract(process.cwd(), all.filter(version => version !== LEASE))).toThrow(refused);
});

it('#2090 postflight: the contract is derived from the exact source and its predecessor, and refuses another target', () => {
  const contract = atCapFirstCompletionContract(process.cwd(), 'before', MINE);
  expect(contract.predecessorVersions).toEqual([TAKE]);
  expect(contract.replaced.map(row => row[0])).toEqual(['complete_session_v2']);
  expect(contract.replaced[0][2]).not.toBe(contract.predecessors[0][2]);
  // Only the body differs from #1900's: same security, config, language, volatility, result and owner.
  expect([...contract.replaced[0].slice(0, 2), ...contract.replaced[0].slice(3)])
    .toEqual([...contract.predecessors[0].slice(0, 2), ...contract.predecessors[0].slice(3)]);
  expect(() => atCapFirstCompletionContract(process.cwd(), 'before', LEASE)).toThrow(/phase\/target invalid/);
  expect(() => atCapFirstCompletionContract(process.cwd(), 'during', MINE)).toThrow(/phase\/target invalid/);
});

describe('#2090 on the shipped chain (PGlite)', () => {
  const pg = new PGlite();
  const dir = 'backend/supabase/migrations';
  const ledger = [...STAGE9, ...CHAIN, TAKE, LEASE, MINE];
  let before;
  const release = t2EdgeReleaseContract(process.cwd(), ledger);
  const t2 = async () => (await pg.exec(t2ReleaseSnapshotQuery(release))).filter(r => r.rows?.length)
    .map(r => String(Object.values(r.rows[0])[0]));
  const snapshot = async () => JSON.parse((await pg.query(atCapFirstCompletionSnapshotQuery())).rows[0].json_build_object);
  const after = atCapFirstCompletionContract(process.cwd(), 'after', MINE);
  beforeAll(async () => {
    const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
    await pg.exec(boot);
    const files = readdirSync(dir).filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
      .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || ledger.includes(f.slice(0, 14)));
    // Setup guard: the #2090 migration is the last file and is withheld until the case applies it.
    if (files.at(-1) !== AT_CAP_FIRST_COMPLETION_MIGRATION.file) {
      throw new Error(`last migration is ${files.at(-1)}, expected ${AT_CAP_FIRST_COMPLETION_MIGRATION.file}`);
    }
    for (const file of files.slice(0, -1)) await pg.exec(readFileSync(join(dir, file), 'utf8'));
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${files.slice(0, -1).map(f => `'${f.slice(0, 14)}'`).join(',')}])`);
  }, 240_000);
  afterAll(async () => { await pg.close(); });

  it('before: the predecessor body is exact; the T2 release snapshot refuses until the migration is applied', async () => {
    before = await snapshot();
    expect(assertAtCapFirstCompletionSnapshot(atCapFirstCompletionContract(process.cwd(), 'before', MINE), before))
      .toMatchObject({ mode: 'before', target: 'absent', predecessors: [TAKE] });
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    await expect(t2().then(rows => assertT2ReleaseSnapshot(release, rows))).rejects.toThrow(/T2 /);
    await pg.exec(`DELETE FROM supabase_migrations.schema_migrations WHERE version='${MINE}'`);
  });

  it('after: exact source, ACL unchanged; the T2 release snapshot passes with exactly the pinned catalog delta', async () => {
    await pg.exec(readFileSync(join(dir, AT_CAP_FIRST_COMPLETION_MIGRATION.file), 'utf8'));
    // Applied but not yet recorded: the before phase refuses (body differs), the after phase refuses (ledger).
    await expect(snapshot().then(s => assertAtCapFirstCompletionSnapshot(atCapFirstCompletionContract(process.cwd(), 'before', MINE), s)))
      .rejects.toThrow(/function catalog differs from its predecessor source/);
    await expect(snapshot().then(s => assertAtCapFirstCompletionSnapshot(after, s, before))).rejects.toThrow(/ledger does not match/);
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    expect(assertAtCapFirstCompletionSnapshot(after, await snapshot(), before)).toMatchObject({ mode: 'after', target: 'exact', functions: 1 });
    expect(() => assertAtCapFirstCompletionSnapshot(after, before, before)).toThrow(/ledger does not match/);
    expect(() => assertAtCapFirstCompletionSnapshot(after, { ...before, ledger: [...before.ledger, MINE].sort() }, before))
      .toThrow(/function catalog differs from the #2090 source/);
    const installed = await snapshot();
    expect(() => assertAtCapFirstCompletionSnapshot(after, installed)).toThrow(/before receipt missing/);
    const rows = await t2();
    expect(rows).toHaveLength(6 + CHAIN.length + 1);
    for (const [key, fingerprint] of Object.entries(AT_CAP_FIRST_COMPLETION_CATALOG_DELTA)) expect(JSON.parse(rows[1])[key]).toBe(fingerprint);
    expect(assertT2ReleaseSnapshot(release, rows)).toMatchObject({ profile: 'post-1906-save-journal-cleanup', passed: true });
  });

  // Each mutation is applied, judged by both checks, then undone; neither check may pass it.
  const fn = async signature => (await pg.query('SELECT pg_get_functiondef(to_regprocedure($1)) AS d', [signature])).rows[0].d;
  const mutations = {
    'complete_session_v2 body changed (retention pin broken)': async () => {
      const d = await fn(COMPLETE);
      return [d.replace(/BEGIN/i, 'BEGIN\n  PERFORM 1;'), d, /retention pins do not hold/];
    },
    'the at-cap first completion dropped from the body': async () => {
      const d = await fn(COMPLETE);
      return [d.replace("IF v_session.status = 'completed' AND NOT v_at_cap_first THEN", "IF v_session.status = 'completed' THEN"), d,
        /retention pins do not hold/];
    },
    'search_path changed': async () => [`ALTER FUNCTION ${COMPLETE} SET search_path TO pg_catalog`,
      `ALTER FUNCTION ${COMPLETE} SET search_path TO public, pg_temp`, /retention pins do not hold/],
    'newly granted to anon with grant option': async () => [`GRANT EXECUTE ON FUNCTION ${COMPLETE} TO anon WITH GRANT OPTION`,
      `REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION ${COMPLETE} FROM anon; REVOKE EXECUTE ON FUNCTION ${COMPLETE} FROM anon`,
      /replaced function ACL changed/],
    'an extra overload': async () => ['CREATE FUNCTION public.complete_session_v2(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$',
      'DROP FUNCTION public.complete_session_v2(text)', /another overload changed/],
  };
  const postflightOnly = ['newly granted to anon with grant option', 'an extra overload'];
  const refusedBy = async (name, refuse) => {
    const [mutate, undo, reason] = await mutations[name]();
    expect(mutate).not.toBe(undo);
    await pg.exec(mutate);
    try { await refuse(reason); } finally { await pg.exec(undo); }
    expect(assertAtCapFirstCompletionSnapshot(after, await snapshot(), before).target).toBe('exact');
  };
  const postflight = () => snapshot().then(s => assertAtCapFirstCompletionSnapshot(after, s, before));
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
