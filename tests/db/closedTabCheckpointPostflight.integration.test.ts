// @vitest-environment node
// J5.c (20261208010000): the exact-apply catalog gate, executed against the real migration chain on PGlite. Production-equivalent
// predecessors (billing 129, the #1829 refund follow-up and the privacy entries that depend on 129 withheld), Supabase Cron as an
// installed extension with pg_cron's own job table and schedule function, and Supabase's default privileges on new public
// functions (EXECUTE for anon, authenticated and service_role), then the exact target bytes. "before" must pass on the predecessor
// catalog and refuse without pg_cron; "after" must pass on the applied one, the reviewed deparse must equal this server's own, and a
// tampered catalog, job, ACL or ledger must be refused.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { CLOSED_TAB_CHECKPOINT_VERSION, CLOSED_TAB_CONSTRAINTS, CLOSED_TAB_CRON_JOB, CLOSED_TAB_TRIGGERS, assertClosedTabCheckpointSnapshot,
    closedTabCheckpointContract, closedTabCheckpointSnapshotQuery, closedTabCronQuery } from '../../scripts/lib/closedTabTakeCheckpointMigrationPostflight.mjs';

const DIR = 'backend/supabase/migrations';
const ROOT = process.cwd();
const BOOT = readFileSync('tests/db/trial-read-access-current-chain.integration.test.ts', 'utf8').split('const BOOTSTRAP = `')[1].split('`;')[0];
// Not in Production's ledger: billing 129, its refund follow-up, and the two privacy entries 129 gates.
const WITHHELD = new Set(['20261027192550', '20261112130000', '20261128220000', '20261129233000']);
const file = (version: string) => readdirSync(DIR).find(f => f.startsWith(`${version}_`))!;
// pg_cron as Supabase installs it: the extension row, cron.job and cron.schedule(name, schedule, command), which records the
// job in the calling database for the calling role, as pg_cron does.
const SUPABASE_CRON = `
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, schedule text NOT NULL, command text NOT NULL,
  nodename text NOT NULL DEFAULT 'localhost', nodeport integer NOT NULL DEFAULT 5432,
  database text NOT NULL DEFAULT current_database(), username text NOT NULL DEFAULT current_user,
  active boolean NOT NULL DEFAULT true, jobname text, UNIQUE (jobname, username));
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $c$
  INSERT INTO cron.job (jobname, schedule, command) VALUES (job_name, schedule, command)
  ON CONFLICT (jobname, username) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command
  RETURNING jobid $c$;
INSERT INTO pg_catalog.pg_extension (oid, extname, extowner, extnamespace, extrelocatable, extversion)
  VALUES ((SELECT max(oid)::int + 1 FROM pg_catalog.pg_extension)::oid, 'pg_cron',
          (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user), 'cron'::regnamespace, false, '1.6');`;
// Supabase grants EXECUTE on every new public function to the API roles by default; the migration must take it away itself.
const SUPABASE_FUNCTION_DEFAULTS = 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;';

type Snapshot = Record<string, unknown> & { cron: Record<string, unknown> & { jobs: unknown[] | null }; ledger: string[] };
let db: PGlite;
// What psql -qAt prints for each of the script's two reads, as the script runs them (search_path=pg_catalog); the cron read only
// where pg_cron is installed.
type Raw = { snapshot: string; cron: string | null };
const readRaw = async (): Promise<Raw> => {
    await db.exec('BEGIN; SET LOCAL search_path TO pg_catalog;');
    try {
        const one = async (query: string) => Object.values((await db.query(query)).rows[0] as Record<string, string>)[0];
        const snapshot = await one(closedTabCheckpointSnapshotQuery());
        const { cron } = JSON.parse(snapshot) as Snapshot;
        return { snapshot, cron: cron.extension && cron.jobTable ? await one(closedTabCronQuery()) : null };
    } finally { await db.exec('COMMIT;'); }
};
const parse = (raw: Raw): Snapshot => {
    const snapshot = JSON.parse(raw.snapshot) as Snapshot;
    snapshot.cron.jobs = raw.cron === null ? null : JSON.parse(raw.cron);
    return snapshot;
};
const read = async () => parse(await readRaw());
const ledgerAdd = (v: string) => db.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1) ON CONFLICT DO NOTHING', [v]);
/** The snapshot with a mutation applied inside a transaction that is rolled back. */
const snapshotWith = async (mutation: string): Promise<Snapshot> => {
    await db.exec('BEGIN;' + mutation);
    try {
        await db.exec('SET LOCAL search_path TO pg_catalog;');
        const one = async (query: string) => Object.values((await db.query(query)).rows[0] as Record<string, string>)[0];
        const snapshot = JSON.parse(await one(closedTabCheckpointSnapshotQuery())) as Snapshot;
        snapshot.cron.jobs = snapshot.cron.extension && snapshot.cron.jobTable ? JSON.parse(await one(closedTabCronQuery())) : null;
        return snapshot;
    } finally { await db.exec('ROLLBACK;'); }
};
let before: Snapshot; let after: Snapshot; let beforeNoCron: Snapshot; let beforeRaw: Raw; let afterRaw: Raw;
// Registered SQL consumer (scripts/lib/nativeTestExecutionEvidence.mjs): the exact migration bytes are executed here.
const CANDIDATE = `${DIR}/${file(CLOSED_TAB_CHECKPOINT_VERSION)}`;
const consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string }[] = [];
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

beforeAll(async () => {
    db = new PGlite();
    await db.exec(BOOT);
    await db.exec('CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);');
    for (const f of readdirSync(DIR).filter(f => /^\d{8,14}_.+\.sql$/.test(f)).sort()) {
        const v = f.split('_')[0];
        if (v >= CLOSED_TAB_CHECKPOINT_VERSION) break;
        if (WITHHELD.has(v)) continue;
        await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
        await ledgerAdd(v);
    }
    beforeNoCron = await read();
    await db.exec(SUPABASE_CRON);
    await db.exec(SUPABASE_FUNCTION_DEFAULTS);
    beforeRaw = await readRaw();
    before = parse(beforeRaw);
    const bytes = readFileSync(CANDIDATE);
    await db.exec(bytes.toString('utf8'));
    const beforeSha256 = sha256(bytes), afterSha256 = sha256(readFileSync(CANDIDATE));
    assert.equal(afterSha256, beforeSha256, 'SQL bytes remain unchanged across actual execution');
    consumed.push({ file: CANDIDATE, sha256: beforeSha256, beforeSha256, afterSha256 });
    await ledgerAdd(CLOSED_TAB_CHECKPOINT_VERSION);
    afterRaw = await readRaw();
    after = parse(afterRaw);
}, 600_000);
afterAll(async () => {
    await db?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
        phaseId: binding.phaseId, bindingSha256: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
        consumer: 'tests/db/closedTabCheckpointPostflight.integration.test.ts', consumed }));
});

describe('J5.c closed-tab checkpoint exact-apply catalog gate', () => {
    const contractFor = (mode: 'before' | 'after') => closedTabCheckpointContract(ROOT, mode, CLOSED_TAB_CHECKPOINT_VERSION);

    it('passes before on the predecessor catalog with Supabase Cron, and after on the applied one', () => {
        assert.deepEqual(assertClosedTabCheckpointSnapshot(contractFor('before'), before),
            { mode: 'before', version: CLOSED_TAB_CHECKPOINT_VERSION, target: 'absent', cron: 'installed' });
        assert.deepEqual(assertClosedTabCheckpointSnapshot(contractFor('after'), after, before),
            { mode: 'after', version: CLOSED_TAB_CHECKPOINT_VERSION, target: 'exact', functions: 8, triggers: 3, columns: 3, cronJob: 'active' });
    });

    it('before refuses without pg_cron: the migration would register no expiry job, so a checkpoint would never expire', () => {
        assert.throws(() => assertClosedTabCheckpointSnapshot(contractFor('before'), beforeNoCron), /Supabase Cron \(pg_cron\) is not installed/);
    });

    it('the reviewed deparse is this server\'s own, exactly, and the job is the one the migration registered', () => {
        const constraints = after.constraints as [string, string, boolean, string][];
        assert.deepEqual(Object.fromEntries(constraints.map(([name, , , definition]) => [name, definition])), CLOSED_TAB_CONSTRAINTS);
        const triggers = after.triggers as [string, string, number, string, string, string][];
        assert.deepEqual(Object.fromEntries(triggers.map(([, name, type, , fn, definition]) => [name, { type, function: fn, definition }])),
            CLOSED_TAB_TRIGGERS);
        assert.deepEqual(after.cron.jobs, [[CLOSED_TAB_CRON_JOB.jobname, CLOSED_TAB_CRON_JOB.schedule, CLOSED_TAB_CRON_JOB.command,
            after.cron.database, after.cron.user, true]]);
        // Supabase's default grant reached the new functions: only the migration's own REVOKEs keep the ACL exact.
        const fns = after.functions as [unknown[], string[], boolean[]][];
        assert.deepEqual(fns.map(([row, acl]) => [row[0], acl]), [
            ['_ss_take_checkpoint_ends_with_take_j5c', []], ['_ss_take_checkpoint_kept_until_j5c', []],
            ['_ss_take_checkpoint_not_inserted_j5c', []], ['_ss_take_checkpoint_ok_j5c', ['authenticated', 'service_role']],
            ['_ss_take_checkpoint_on_displacement_j5c', []], ['checkpoint_session', ['authenticated']], ['expire_take_checkpoints_j5c', []], ['settle_closed_tab_takes', ['authenticated']]]);
    });

    it('NEGATIVE: a tampered catalog, job or ledger is refused', async () => {
        const contract = contractFor('after');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, null as unknown as Snapshot, before), /incomplete/, 'missing snapshot');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, after), /before receipt missing/, 'no before receipt');
        const cases: Array<[string, string, RegExp]> = [
            ['client RPC left executable by service_role (Supabase default not revoked)',
                'GRANT EXECUTE ON FUNCTION public.checkpoint_session(uuid, jsonb) TO service_role;', /function ACL differs: checkpoint_session/],
            ['settle granted to anon', 'GRANT EXECUTE ON FUNCTION public.settle_closed_tab_takes(uuid[]) TO anon;', /function ACL differs: settle_closed_tab_takes/],
            ['expiry job executable by authenticated', 'GRANT EXECUTE ON FUNCTION public.expire_take_checkpoints_j5c() TO authenticated;',
                /function ACL differs: expire_take_checkpoints_j5c/],
            ['shape check revoked from service_role, so a service write would fail its CHECK',
                'REVOKE EXECUTE ON FUNCTION public._ss_take_checkpoint_ok_j5c(jsonb) FROM service_role;', /function ACL differs: _ss_take_checkpoint_ok_j5c/],
            ['keep bound changed', "CREATE OR REPLACE FUNCTION public._ss_take_checkpoint_kept_until_j5c(p_expires_at timestamptz, p_lease_beat timestamptz, p_updated_at timestamptz) RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT p_expires_at + interval '30 days' $$;",
                /function catalog differs from the J5\.c source/],
            ['expiry job unscheduled', `DELETE FROM cron.job WHERE jobname = '${CLOSED_TAB_CRON_JOB.jobname}';`, /expiry job differs/],
            ['expiry job paused', `UPDATE cron.job SET active = false WHERE jobname = '${CLOSED_TAB_CRON_JOB.jobname}';`, /expiry job differs/],
            ['expiry job made daily', `UPDATE cron.job SET schedule = '0 3 * * *' WHERE jobname = '${CLOSED_TAB_CRON_JOB.jobname}';`, /expiry job differs/],
            ['expiry job pointed elsewhere', `UPDATE cron.job SET command = 'SELECT 1' WHERE jobname = '${CLOSED_TAB_CRON_JOB.jobname}';`, /expiry job differs/],
            ['a second job running the expiry', "INSERT INTO cron.job (jobname, schedule, command) VALUES ('other', '* * * * *', 'SELECT public.expire_take_checkpoints_j5c()');",
                /expiry job differs/],
            ['cleanup trigger disabled', 'ALTER TABLE public.sessions DISABLE TRIGGER zz_take_checkpoint_ends_with_take_j5c;', /trigger catalog differs/],
            ['insert guard dropped', 'DROP TRIGGER take_checkpoint_not_inserted_j5c ON public.sessions;', /trigger catalog differs/],
            ['displacement recovery dropped, so a displaced take keeps its checkpoint until the keep',
                'DROP TRIGGER zz_take_checkpoint_on_displacement_j5c ON public.sessions;', /trigger catalog differs/],
            ['displacement recovery widened to every update', `DROP TRIGGER zz_take_checkpoint_on_displacement_j5c ON public.sessions;
                CREATE TRIGGER zz_take_checkpoint_on_displacement_j5c BEFORE UPDATE ON public.sessions FOR EACH ROW
                WHEN (NEW.take_checkpoint IS NOT NULL) EXECUTE FUNCTION public._ss_take_checkpoint_on_displacement_j5c();`, /trigger catalog differs/],
            ['displacement function callable by a client',
                'GRANT EXECUTE ON FUNCTION public._ss_take_checkpoint_on_displacement_j5c() TO authenticated;',
                /function ACL differs: _ss_take_checkpoint_on_displacement_j5c/],
            ['shape check not validated', "UPDATE pg_catalog.pg_constraint SET convalidated = false WHERE conname = 'sessions_take_checkpoint_shape_j5c';",
                /constraint catalog differs/],
            ['interrupted-numbers check dropped', 'ALTER TABLE public.sessions DROP CONSTRAINT sessions_interrupted_metrics_j5c;', /constraint catalog differs/],
            ['a client may write the checkpoint', 'GRANT UPDATE (take_checkpoint) ON public.sessions TO authenticated;', /column catalog differs/],
            ['a column given a default', "ALTER TABLE public.sessions ALTER COLUMN take_checkpoint_instance SET DEFAULT gen_random_uuid();", /column catalog differs/],
            ['another public function changed', 'GRANT EXECUTE ON FUNCTION public.retention_content_free_compatible() TO anon;',
                /changed outside the migration: otherFunctions/],
            ['the sessions table ACL changed', 'GRANT UPDATE ON public.sessions TO anon;', /changed outside the migration: sessionsAcl/],
            ['another sessions column changed', 'ALTER TABLE public.sessions ALTER COLUMN title SET DEFAULT \'x\';', /changed outside the migration: otherColumns/],
            ['another sessions trigger disabled', `DO $$ DECLARE t text; BEGIN SELECT tgname INTO t FROM pg_trigger WHERE tgrelid = 'public.sessions'::regclass
                AND NOT tgisinternal AND tgname NOT IN ('zz_take_checkpoint_ends_with_take_j5c', 'take_checkpoint_not_inserted_j5c',
                'zz_take_checkpoint_on_displacement_j5c') ORDER BY tgname LIMIT 1;
                EXECUTE format('ALTER TABLE public.sessions DISABLE TRIGGER %I', t); END $$;`, /changed outside the migration: otherSessionsTriggers/],
        ];
        for (const [label, mutation, pattern] of cases) {
            const tampered = await snapshotWith(mutation);
            assert.throws(() => assertClosedTabCheckpointSnapshot(contract, tampered, before), pattern, label);
        }
        const ledger = (f: (l: string[]) => string[]): Snapshot => ({ ...after, ledger: f(after.ledger) });
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, ledger(l => l.filter(v => v !== CLOSED_TAB_CHECKPOINT_VERSION)), before),
            /ledger does not match/, 'target row missing');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, ledger(l => [...l, '20261112130000']), before), /withheld migration applied/, 'withheld');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, ledger(l => l.filter(v => v !== '20261203180000')), before),
            /prerequisite not applied: 20261203180000/, 'one-instance fence first');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, ledger(l => l.filter(v => v !== '20261207140000')), before),
            /prerequisite not applied: 20261207140000/, '#2090 first');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contractFor('before'), after), /ledger does not match|already present/, 'before on applied');
        assert.throws(() => assertClosedTabCheckpointSnapshot(contract, { ...after, cron: { ...after.cron, user: 'someone_else', jobs: after.cron.jobs } }, before),
            /expiry job differs/, 'job owned by another role');
    });
    it('the operator script end to end: read-only reads, before writes its 0600 receipt once, after verifies it on the same endpoint', () => {
        // A stand-in psql answers each of the script's queries with what this server printed for it, and refuses to answer a read
        // that is not read-only with search_path=pg_catalog: the script under test is unchanged.
        const dir = mkdtempSync(join(tmpdir(), 'j5c-postflight-'));
        try {
            const bin = join(dir, 'bin'); const answers = join(dir, 'answers');
            execFileSync('mkdir', ['-p', bin, answers]);
            // The evidence runner puts TMPDIR inside an ESM checkout; this fixture is CommonJS.
            writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'commonjs' }));
            writeFileSync(join(bin, 'psql'), `#!/usr/bin/env node
const { createHash } = require('node:crypto'); const { readFileSync } = require('node:fs');
const options = process.env.PGOPTIONS || '';
if (!/default_transaction_read_only=on/.test(options) || !/search_path=pg_catalog/.test(options)) process.exit(3);
const query = process.argv[process.argv.indexOf('-c') + 1];
try { process.stdout.write(readFileSync(${JSON.stringify(answers)} + '/' + createHash('sha256').update(query).digest('hex'), 'utf8') + '\\n'); }
catch { process.exit(2); }
`);
            chmodSync(join(bin, 'psql'), 0o755);
            const answer = (raw: Raw) => {
                const put = (query: string, text: string) => writeFileSync(join(answers, createHash('sha256').update(query).digest('hex')), text);
                put(closedTabCheckpointSnapshotQuery(), raw.snapshot);
                if (raw.cron !== null) put(closedTabCronQuery(), raw.cron);
            };
            const env = (extra: Record<string, string> = {}) => {
                const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['DB_URL', 'PGSERVICE', 'PGHOSTADDR'].includes(key)));
                return { ...base, PATH: `${bin}:${process.env.PATH}`, PGHOST: 'pooler.example.invalid', PGPORT: '6543', PGDATABASE: 'postgres',
                    PGUSER: 'postgres.fixture', ...extra } as NodeJS.ProcessEnv;
            };
            const script = resolve('scripts/closed-tab-take-checkpoint-migration-postflight.mjs');
            const run = (mode: string, receipt: string, extra?: Record<string, string>) => {
                try {
                    return { code: 0, out: execFileSync('node', [script, mode, CLOSED_TAB_CHECKPOINT_VERSION, receipt], { env: env(extra), encoding: 'utf8',
                        stdio: ['ignore', 'pipe', 'pipe'] }) };
                } catch (error) { const e = error as { status: number; stderr: string }; return { code: e.status, out: e.stderr }; }
            };
            const receipt = join(dir, 'before.json');
            answer(beforeRaw);
            assert.equal(run('after', receipt).code, 1, 'after with no before receipt');
            const first = run('before', receipt);
            assert.equal(first.code, 0, first.out);
            assert.deepEqual(JSON.parse(first.out).target, 'absent');
            assert.equal(statSync(receipt).mode & 0o777, 0o600);
            const kept = readFileSync(receipt, 'utf8');
            assert.match(run('before', receipt).out, /could not execute; migration\/release remains held/, 'a receipt is never overwritten');
            assert.equal(readFileSync(receipt, 'utf8'), kept);
            assert.match(run('after', receipt).out, /ledger does not match the phase; migration\/release remains held/, 'not yet applied');
            answer(afterRaw);
            const done = run('after', receipt);
            assert.equal(done.code, 0, done.out);
            assert.deepEqual(JSON.parse(done.out), { mode: 'after', version: CLOSED_TAB_CHECKPOINT_VERSION, target: 'exact', functions: 8, triggers: 3,
                columns: 3, cronJob: 'active', scope: 'installed catalog only; no checkpoint, settle, expiry, save or usage RPC invoked' });
            assert.match(run('after', receipt, { PGHOST: 'another.example.invalid' }).out, /before receipt missing or for another source\/endpoint/);
            assert.match(run('after', receipt, { DB_URL: 'postgres://x' }).out, /expected explicit pooler connection/);
            assert.match(run('after', 'relative.json').out, /absolute receipt path required/);
            const own = run('after', receipt, { PGOPTIONS: '-c default_transaction_read_only=off' });
            assert.equal(own.code, 0, 'the script sets its own read-only options, whatever the caller passes');
            assert.equal(JSON.parse(own.out).target, 'exact');
            assert.equal(existsSync(join(dir, 'relative.json')), false);
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });
});
