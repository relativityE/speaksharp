// @vitest-environment node
// J5.c (20261208010000): bounded PostgreSQL-WASM control for the migration's T2 release row, not native or production proof.
// The release ledger admits it only as the last row, directly after #2090's, with #2062 installed; of the T2 inventory it changes
// nothing (its own exact postflight, tests/db/closedTabCheckpointPostflight.integration.test.ts, proves what it adds), so the
// release snapshot on the shipped chain must pass with and without it and its T2 catalog must be identical.
// Kept in its own file, as #1900's, #2079's and #2090's are, so the per-file ceiling of the changed-test lane is not pushed over.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CLOSED_TAB_CHECKPOINT_CATALOG_DELTA, T2_VERSIONS, t2EdgeReleaseContract, t2ReleaseContract, t2ReleaseSnapshotQuery,
  assertT2ReleaseSnapshot, assertT2Catalog } from '../../scripts/lib/t2MigrationPostflight.mjs';
import { AT_CAP_FIRST_COMPLETION_MIGRATION, AT_CAP_LEASE_MIGRATION, CLAUDE_PROVIDER_MIGRATION, CLOSED_TAB_CHECKPOINT_MIGRATION,
  CANARY_READINESS_OBSERVER_MIGRATION, COACHING_FALLBACK_MIGRATION, COACHING_CHECKS_MIGRATION, COACHING_READINESS_MIGRATION, FOCUS_PARTIAL_MIGRATION,
  REVIEW_EVIDENCE_MIGRATION, STRICT_APP_INSTANCE_MIGRATION, TAKE_CROSSES_EXPIRY_MIGRATION, APP_INSTANCE_RELOAD_HANDOFF_MIGRATION,
  FEEDBACK_FENCE_OPEN_LOCK_MIGRATION, RUN_OWNED_START_RECOVERY_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_MIGRATION,
  RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION, CANARY_READINESS_REFRESH_MIGRATION, J1E_COMPLETED_TAKE_RECOVERY_MIGRATION,
  REFUSED_SAVE_MIGRATION, NEVER_BILLED_DELETION_MIGRATION, DELETION_ADMISSION_MIGRATION, GOAL_SYNC_MIGRATION } from '../../scripts/lib/exactMigrationGate.mjs';

const MINE = CLOSED_TAB_CHECKPOINT_MIGRATION.version;
const FIRST = AT_CAP_FIRST_COMPLETION_MIGRATION.version;
const LEASE = AT_CAP_LEASE_MIGRATION.version;
const TAKE = TAKE_CROSSES_EXPIRY_MIGRATION.version;
const INSTANCE = STRICT_APP_INSTANCE_MIGRATION.version;
// The release ledger through the #1906 save-journal cleanup (stage 9), as in t2MigrationPostflight.test.js.
const STAGE9 = [...T2_VERSIONS, '20261024083000', '20261025021046', '20261110173548', '20261112133000', '20261114100000',
  '20261114170000', '20261117105700', '20261119120000', '20261119200000'];
const CHAIN = [COACHING_READINESS_MIGRATION.version, COACHING_CHECKS_MIGRATION.version, FOCUS_PARTIAL_MIGRATION.version,
  REVIEW_EVIDENCE_MIGRATION.version, CLAUDE_PROVIDER_MIGRATION.version, COACHING_FALLBACK_MIGRATION.version];
// Production's release ledger today (#2062 applied in its version place), then J5.c last.
const WITHOUT = [...STAGE9, ...CHAIN, INSTANCE, TAKE, LEASE, FIRST].sort();
const WITH = [...WITHOUT, MINE];
const OBSERVER = CANARY_READINESS_OBSERVER_MIGRATION;
const POST_OBSERVER = [APP_INSTANCE_RELOAD_HANDOFF_MIGRATION, FEEDBACK_FENCE_OPEN_LOCK_MIGRATION,
  RUN_OWNED_START_RECOVERY_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_MIGRATION, RUN_OWNED_START_RECOVERY_REPIN_TYPED_MIGRATION];
// #2255 applied these two in one dispatch after the readiness refresh; production's release ledger ends with them.
const J1E_PAIR = [J1E_COMPLETED_TAKE_RECOVERY_MIGRATION, REFUSED_SAVE_MIGRATION];
const refused = /T2 closed-tab checkpoint migration source or predecessor mismatch/;

it('J5.c T2: admitted only as the last ledger row, directly after #2090, with #2062 installed; no T2 expectation moves', () => {
  const contract = t2EdgeReleaseContract(process.cwd(), WITH);
  expect(contract.profile).toBe('post-1906-save-journal-cleanup');
  expect(contract.closedTabCheckpoint).toBe(true);
  expect(contract.atCapFirstCompletion).toBe(true);
  expect(contract.strictAppInstance).toBe(true);
  expect(contract.ledger).toEqual(WITH);
  expect(contract.pins.slice(-2)).toEqual([{ version: FIRST, sha256: AT_CAP_FIRST_COMPLETION_MIGRATION.sha256 },
    { version: MINE, sha256: CLOSED_TAB_CHECKPOINT_MIGRATION.sha256 }]);
  const without = t2EdgeReleaseContract(process.cwd(), WITHOUT);
  expect(without.closedTabCheckpoint).toBeUndefined();
  expect(Object.keys(CLOSED_TAB_CHECKPOINT_CATALOG_DELTA)).toEqual([]);
  expect(Object.keys(contract.expected).filter(key => contract.expected[key] !== without.expected[key])).toEqual([]);
  expect(contract.inventory).toEqual(without.inventory);
  expect(contract.c1).toEqual(without.c1);
  // Refused: without #2090, without #2062, anywhere but last, or before #2090.
  expect(() => t2ReleaseContract(process.cwd(), WITH.filter(version => version !== FIRST))).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), WITH.filter(version => version !== INSTANCE))).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...STAGE9, ...CHAIN, TAKE, LEASE, FIRST, MINE])).toThrow(refused);
  expect(() => t2ReleaseContract(process.cwd(), [...WITHOUT.filter(version => version !== FIRST), MINE, FIRST])).toThrow(/T2 /);
  // #2090 is still judged by its own row: without #2079 the ledger is refused there.
  expect(() => t2ReleaseContract(process.cwd(), WITH.filter(version => version !== LEASE)))
    .toThrow(/T2 at-cap first-completion migration source or predecessor mismatch/);
});

it('admits only the pinned canary observer directly after the installed J5.c migration', () => {
  const ledger = [...WITH, OBSERVER.version];
  const contract = t2EdgeReleaseContract(process.cwd(), ledger);
  const without = t2EdgeReleaseContract(process.cwd(), WITH);
  expect(contract.ledger).toEqual(ledger);
  expect(contract.pins).toEqual([...without.pins, { version: OBSERVER.version, sha256: OBSERVER.sha256 }]);
  expect(contract.expected).toEqual(without.expected);
  expect(contract.c1).toEqual(without.c1);
  for (let n = 1; n <= POST_OBSERVER.length; n++) {
    const suffix = POST_OBSERVER.slice(0, n).map(({ version, sha256 }) => ({ version, sha256 }));
    const advanced = [...ledger, ...suffix.map(({ version }) => version)];
    const release = t2EdgeReleaseContract(process.cwd(), advanced);
    expect(release.ledger).toEqual(advanced);
    expect(release.pins).toEqual([...contract.pins, ...suffix]);
  }
  const fullLedger = [...ledger, ...POST_OBSERVER.map(({ version }) => version)];
  const refresh = CANARY_READINESS_REFRESH_MIGRATION;
  const refreshed = t2EdgeReleaseContract(process.cwd(), [...fullLedger, refresh.version]);
  const beforeRefresh = t2EdgeReleaseContract(process.cwd(), fullLedger);
  expect(refreshed.pins).toEqual([...beforeRefresh.pins, { version: refresh.version, sha256: refresh.sha256 }]);
  expect(refreshed.expected).toEqual(beforeRefresh.expected);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...fullLedger.slice(0, -1), refresh.version])).toThrow(/T2 /);
  // Production's ledger after #2255: the refresh, then the J1.e recovery and its refused-save correction, in that order.
  const withRefresh = [...fullLedger, refresh.version];
  const current = [...withRefresh, ...J1E_PAIR.map(({ version }) => version)];
  const production = t2EdgeReleaseContract(process.cwd(), current);
  expect(production.ledger).toEqual(current);
  expect(production.pins).toEqual([...refreshed.pins, ...J1E_PAIR.map(({ version, sha256 }) => ({ version, sha256 }))]);
  // Only the save function moves, to its replayed refused-save digest (the PGlite case below re-derives it).
  const save = 'function:public.create_session_and_update_usage(jsonb, text, uuid, text, text, text)';
  expect(refreshed.expected[save]).toMatch(/^[a-f0-9]{32}$/);
  expect(production.expected).toEqual({ ...refreshed.expected, [save]: 'da7e198eeab5cfc5fd29d8a18ed00436' });
  // The pair is approved only together: a ledger ending at the recovery alone refuses release qualification.
  expect(() => t2EdgeReleaseContract(process.cwd(), [...withRefresh, J1E_PAIR[0].version])).toThrow(
    `T2 observer successor pair incomplete: ${J1E_PAIR[0].version}`);
  // Negative controls: the correction without the recovery, the pair without the refresh, and any unreviewed later row refuse.
  expect(() => t2EdgeReleaseContract(process.cwd(), [...withRefresh, REFUSED_SAVE_MIGRATION.version])).toThrow(/T2 /);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...fullLedger, ...J1E_PAIR.map(({ version }) => version)])).toThrow(/T2 /);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...current, '20261219235501'])).toThrow(/T2 /);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...ledger, POST_OBSERVER[1].version])).toThrow(/T2 /);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...WITH, ...POST_OBSERVER.map(({ version }) => version)])).toThrow(/T2 /);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...ledger, ...POST_OBSERVER.map(({ version }) => version), '20261217180001'])).toThrow(/T2 /);
  const refusedObserver = /T2 canary readiness observer migration source or predecessor mismatch/;
  expect(() => t2EdgeReleaseContract(process.cwd(), [...WITHOUT, OBSERVER.version])).toThrow(refusedObserver);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...WITHOUT, OBSERVER.version, MINE])).toThrow(/T2 strict app-instance migration source, predecessor or ledger mismatch/);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...ledger, OBSERVER.version])).toThrow(/T2 strict app-instance migration source, predecessor or ledger mismatch/);
  expect(() => t2EdgeReleaseContract(process.cwd(), [...ledger, '20261209023001'])).toThrow(refusedObserver);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'canary-observer-pin-')));
  try {
    const dir = join(scratch, 'backend/supabase/migrations');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, OBSERVER.file), '-- not the pinned observer SQL');
    expect(() => t2EdgeReleaseContract(scratch, ledger)).toThrow(refusedObserver);
    writeFileSync(join(dir, OBSERVER.file), readFileSync(join('backend/supabase/migrations', OBSERVER.file)));
    const first = POST_OBSERVER[0];
    writeFileSync(join(dir, first.file), '-- not the reviewed J6 migration');
    expect(() => t2EdgeReleaseContract(scratch, [...ledger, first.version])).toThrow(
      `T2 observer successor source mismatch: ${first.version}`);
    // A byte-changed refused-save source refuses even when every earlier reviewed file is exact.
    for (const migration of [...POST_OBSERVER, refresh, J1E_COMPLETED_TAKE_RECOVERY_MIGRATION]) {
      writeFileSync(join(dir, migration.file), readFileSync(join('backend/supabase/migrations', migration.file)));
    }
    writeFileSync(join(dir, REFUSED_SAVE_MIGRATION.file), '-- not the reviewed refused-save migration');
    expect(() => t2EdgeReleaseContract(scratch, current)).toThrow(
      `T2 observer successor source mismatch: ${REFUSED_SAVE_MIGRATION.version}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it('#29 admits the independent exact goal grant without weakening the T2 ledger or deletion catalog', () => {
  const core = [...WITH, OBSERVER.version, ...POST_OBSERVER.map(m => m.version),
    CANARY_READINESS_REFRESH_MIGRATION.version, ...J1E_PAIR.map(m => m.version), NEVER_BILLED_DELETION_MIGRATION.version,
    '20261027192550'].sort();
  const goal = GOAL_SYNC_MIGRATION;
  const admission = DELETION_ADMISSION_MIGRATION;
  for (const before of [core, [...core, admission.version]]) {
    const original = t2EdgeReleaseContract(process.cwd(), before);
    const ledger = [...before, goal.version];
    const contract = t2EdgeReleaseContract(process.cwd(), ledger);
    expect(contract.ledger).toEqual(ledger);
    expect(contract.pins).toEqual([...original.pins, { version: goal.version, sha256: goal.sha256 }]);
    expect(contract.expected).toEqual(original.expected);
    expect(contract.inventory).toEqual(original.inventory);
    expect(contract.c1).toEqual(original.c1);
    expect(contract.knownAbsent).toEqual(original.knownAbsent);
    expect(contract.settlement).toEqual(original.settlement);
    expect(() => assertT2ReleaseSnapshot(contract, [JSON.stringify(before)])).toThrow('T2 release ledger changed');
  }
  for (const invalid of [
    [...core.filter(v => v !== NEVER_BILLED_DELETION_MIGRATION.version), goal.version],
    [...core.filter(v => v !== REFUSED_SAVE_MIGRATION.version), goal.version],
    [...core, goal.version, admission.version], [...core, goal.version, goal.version],
    [...core, '20261223020001', goal.version], [...core, goal.version, '20261224025118'],
  ]) expect(() => t2EdgeReleaseContract(process.cwd(), invalid)).toThrow(/T2 /);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'goal-observer-pin-')));
  try {
    const dir = join(scratch, 'backend/supabase/migrations');
    mkdirSync(dir, { recursive: true });
    for (const m of [OBSERVER, ...POST_OBSERVER, CANARY_READINESS_REFRESH_MIGRATION, ...J1E_PAIR, NEVER_BILLED_DELETION_MIGRATION, admission]) {
      writeFileSync(join(dir, m.file), readFileSync(join('backend/supabase/migrations', m.file)));
    }
    writeFileSync(join(dir, goal.file), '-- changed goal migration');
    for (const before of [core, [...core, admission.version]]) {
      expect(() => t2EdgeReleaseContract(scratch, [...before, goal.version])).toThrow(`T2 observer successor source mismatch: ${goal.version}`);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

describe('J5.c on the shipped chain (PGlite): the T2 release snapshot passes with and without it, and its catalog does not move', () => {
  const pg = new PGlite();
  const dir = 'backend/supabase/migrations';
  const release = t2EdgeReleaseContract(process.cwd(), WITH);
  const predecessor = t2EdgeReleaseContract(process.cwd(), WITHOUT);
  const t2 = async contract => (await pg.exec(t2ReleaseSnapshotQuery(contract))).filter(r => r.rows?.length)
    .map(r => String(Object.values(r.rows[0])[0]));
  let beforeRows;
  beforeAll(async () => {
    const boot = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
    await pg.exec(boot);
    const files = readdirSync(dir).filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()
      .filter(f => f.slice(0, 14) < T2_VERSIONS[0] || WITH.includes(f.slice(0, 14)));
    // Setup guard: the J5.c migration is the last file and is withheld until the case applies it.
    if (files.at(-1) !== CLOSED_TAB_CHECKPOINT_MIGRATION.file) {
      throw new Error(`last migration is ${files.at(-1)}, expected ${CLOSED_TAB_CHECKPOINT_MIGRATION.file}`);
    }
    for (const file of files.slice(0, -1)) await pg.exec(readFileSync(join(dir, file), 'utf8'));
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
      INSERT INTO supabase_migrations.schema_migrations SELECT unnest(ARRAY[${files.slice(0, -1).map(f => `'${f.slice(0, 14)}'`).join(',')}])`);
  }, 240_000);
  afterAll(async () => { await pg.close(); });

  it('before: the predecessor release passes; the J5.c release row refuses until its ledger row exists', async () => {
    beforeRows = await t2(predecessor);
    expect(assertT2ReleaseSnapshot(predecessor, beforeRows)).toMatchObject({ profile: 'post-1906-save-journal-cleanup', passed: true });
    await expect(t2(release).then(rows => assertT2ReleaseSnapshot(release, rows))).rejects.toThrow(/T2 /);
  });

  it('after: the J5.c release passes, the predecessor release now refuses on its ledger, and every T2 catalog row is unchanged', async () => {
    await pg.exec(readFileSync(join(dir, CLOSED_TAB_CHECKPOINT_MIGRATION.file), 'utf8'));
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MINE}')`);
    const rows = await t2(release);
    expect(assertT2ReleaseSnapshot(release, rows)).toMatchObject({ profile: 'post-1906-save-journal-cleanup', passed: true });
    await expect(t2(predecessor).then(r => assertT2ReleaseSnapshot(predecessor, r))).rejects.toThrow(/T2 /);
    // Only the ledger row moves: the T2 catalog, C1 and retention rows read the same with J5.c installed.
    expect(rows.length).toBe(beforeRows.length);
    const differing = rows.map((row, index) => row === beforeRows[index] ? null : index).filter(index => index !== null);
    expect(differing).toEqual([0]);
    expect(JSON.parse(rows[0])).toEqual(WITH);
    expect(JSON.parse(beforeRows[0])).toEqual(WITHOUT);
  });

  it('checks the full release snapshot through the observer and each reviewed successor', async () => {
    const contract = t2EdgeReleaseContract(process.cwd(), [...WITH, OBSERVER.version]);
    const before = await t2(release);
    await pg.exec(readFileSync(join(dir, OBSERVER.file), 'utf8'));
    await pg.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${OBSERVER.version}')`);
    const after = await t2(contract);
    expect(assertT2ReleaseSnapshot(contract, after).passed).toBe(true);
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(JSON.parse(after[0])).toEqual([...WITH, OBSERVER.version]);
    expect(() => assertT2ReleaseSnapshot(release, after)).toThrow('T2 release ledger changed');
    const ledger = [...WITH, OBSERVER.version];
    for (const migration of POST_OBSERVER) {
      await pg.exec(readFileSync(join(dir, migration.file), 'utf8'));
      await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [migration.version]);
      ledger.push(migration.version);
      const exact = t2EdgeReleaseContract(process.cwd(), ledger);
      const snapshot = await t2(exact);
      expect(assertT2ReleaseSnapshot(exact, snapshot).passed).toBe(true);
      expect(JSON.parse(snapshot[0])).toEqual(ledger);
    }
    // The readiness refresh, then #2255's pair, replayed exactly as production applied them.
    const apply = async migration => {
      await pg.exec(readFileSync(join(dir, migration.file), 'utf8'));
      await pg.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [migration.version]);
      ledger.push(migration.version);
    };
    const passes = async () => {
      const exactAfter = t2EdgeReleaseContract(process.cwd(), ledger);
      const snapshotAfter = await t2(exactAfter);
      expect(assertT2ReleaseSnapshot(exactAfter, snapshotAfter).passed).toBe(true);
      expect(JSON.parse(snapshotAfter[0])).toEqual(ledger);
    };
    await apply(CANARY_READINESS_REFRESH_MIGRATION);
    await passes();
    // The intermediate state is replayed and its T2 catalog is unchanged, but release qualification refuses it.
    const beforePair = t2EdgeReleaseContract(process.cwd(), [...ledger]);
    await apply(J1E_PAIR[0]);
    expect(() => t2EdgeReleaseContract(process.cwd(), ledger)).toThrow(`T2 observer successor pair incomplete: ${J1E_PAIR[0].version}`);
    expect(assertT2Catalog((await t2(beforePair))[1], beforePair.expected).passed).toBe(true);
    await apply(J1E_PAIR[1]);
    await passes();
    // Negative control on production's current shape: a changed grant on the replaced save function refuses.
    const saveFn = 'public.create_session_and_update_usage(jsonb, text, uuid, text, text, text)';
    await pg.exec(`GRANT EXECUTE ON FUNCTION ${saveFn} TO anon`);
    const granted = await t2(t2EdgeReleaseContract(process.cwd(), ledger));
    expect(() => assertT2ReleaseSnapshot(t2EdgeReleaseContract(process.cwd(), ledger), granted)).toThrow(/T2 (catalog|release C1) mismatch/);
    await pg.exec(`REVOKE EXECUTE ON FUNCTION ${saveFn} FROM anon`);
    expect(assertT2ReleaseSnapshot(t2EdgeReleaseContract(process.cwd(), ledger), await t2(t2EdgeReleaseContract(process.cwd(), ledger))).passed).toBe(true);
    const exact = t2EdgeReleaseContract(process.cwd(), ledger);
    await pg.exec('REVOKE EXECUTE ON FUNCTION public.handoff_app_instance(uuid, uuid) FROM authenticated');
    const changed = await t2(exact);
    expect(() => assertT2ReleaseSnapshot(exact, changed)).toThrow('T2 catalog mismatch: function:public.handoff_app_instance(uuid, uuid)');
  });
});
