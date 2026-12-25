// @vitest-environment node
// #29 on fresh disposable stacks (nightly 51690450753): the exact test baseline (scripts/goal-sync-test-baseline.sql) executed in
// PGlite over the same #29 fixture as goalSyncMigration.test.js, with a fresh stack's default table rights for anon and
// authenticated. The unchanged preflight refuses that state; the baseline removes exactly those two roles' rights on
// user_goals and nothing else; the unchanged preflight then passes and the unchanged #29 applies. The baseline refuses where no
// Supabase migration ledger exists or where #29 is already recorded (production). No live database; the native PostgreSQL
// replay (tests/db/goal-sync-fresh-stack-replay-realpg.test.mjs) and the fresh-stack CI step prove the real chain.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const consumer = 'tests/unit/goalSyncTestBaseline.test.js';
const baseline = 'scripts/goal-sync-test-baseline.sql';
const pre = 'scripts/goal-sync-db-preflight.sql';
const migration = 'backend/supabase/migrations/20261224025117_goal_sync_weekly_column_grant_29.sql';
const PREFLIGHT_PASS = 'goal-sync-preflight=pass; existing RLS and no end-user grants verified';
const files = [baseline];
const hashes = new Map();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let db;
const LEDGER = 'CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, statements text[], name text);';
// Every ACL on a relation, column and schema, to prove the baseline changes user_goals' anon/authenticated rights and nothing else.
const ACLS = `SELECT 'rel:'||c.oid::regclass||':'||coalesce(c.relacl::text,'-') AS acl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
UNION ALL SELECT 'col:'||a.attrelid::regclass||'.'||a.attname||':'||a.attacl::text FROM pg_attribute a WHERE a.attacl IS NOT NULL
UNION ALL SELECT 'ns:'||nspname||':'||coalesce(nspacl::text,'-') FROM pg_namespace ORDER BY 1`;
const acls = async () => (await db.query(ACLS)).rows.map(row => row.acl);
async function run(file) {
    const bytes = readFileSync(file);
    const result = await db.exec(bytes.toString('utf8'));
    expect(sha(readFileSync(file))).toBe(sha(bytes));
    if (files.includes(file)) hashes.set(file, sha(bytes));
    return result;
}
const lastValue = results => {
    for (const result of [...results].reverse()) for (const row of [...(result.rows ?? [])].reverse()) { const v = Object.values(row)[0]; if (typeof v === 'string') return v; }
    return null;
};
async function refuse(file, reason) {
    await expect(db.exec(readFileSync(file, 'utf8'))).rejects.toThrow(reason);
    await db.exec('ROLLBACK');
}
beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
        GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
    `);
    await db.exec(execFileSync('python3', ['-B', 'scripts/goal-sync-postgrest-bootstrap.py'], { encoding: 'utf8' }));
}, 20_000);
afterAll(async () => {
    if (db) await db.close();
    const witness = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (!witness?.sql || !files.every(file => hashes.has(file))) return;
    const consumed = files.map(file => {
        const beforeSha256 = hashes.get(file);
        const afterSha256 = sha(readFileSync(file));
        assert.equal(afterSha256, beforeSha256);
        return { file, sha256: beforeSha256, beforeSha256, afterSha256 };
    });
    writeFileSync(witness.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: witness.phaseId,
        bindingSha256: sha(JSON.stringify(witness)), consumer, consumed }));
});
it('the exact test baseline: refused without a ledger and after #29; on a fresh stack it removes only anon/authenticated rights on user_goals', async () => {
    // No Supabase migration ledger: not a stack the baseline knows, so it refuses and changes nothing.
    const untouched = await acls();
    await refuse(baseline, /GOAL_SYNC_TEST_BASELINE_REFUSED/);
    expect(await acls()).toEqual(untouched);
    await db.exec(LEDGER);
    // A fresh local stack's public-schema API defaults on user_goals: full table rights for anon and authenticated.
    await db.exec('GRANT ALL ON TABLE public.user_goals TO anon, authenticated');
    await refuse(pre, /GOAL_SYNC_STOP_ROLE_OR_TABLE_ACL_DRIFT/);
    const before = await acls();
    await run(baseline);
    const after = await acls();
    const changed = [...new Set([...before.filter(l => !after.includes(l)), ...after.filter(l => !before.includes(l))])];
    expect(changed.map(l => l.split(':').slice(0, 2).join(':'))).toEqual(['rel:user_goals', 'rel:user_goals']);
    const goals = after.find(l => l.startsWith('rel:user_goals:'));
    expect(goals).not.toMatch(/(^|[{,:])(anon|authenticated)=/);
    // The unchanged preflight passes on the baseline, and the unchanged #29 then applies.
    expect(lastValue(await run(pre))).toBe(PREFLIGHT_PASS);
    await run(migration);
    // Where #29 is recorded (production's state) the baseline refuses and changes nothing.
    await db.exec("INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('20261224025117','20261224025117_goal_sync_weekly_column_grant_29.sql')");
    const recorded = await acls();
    await refuse(baseline, /GOAL_SYNC_TEST_BASELINE_REFUSED/);
    expect(await acls()).toEqual(recorded);
}, 20_000);
