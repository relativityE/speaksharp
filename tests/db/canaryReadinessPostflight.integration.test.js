// @vitest-environment node
// Execute the checked-in observer and read-only postflight against a disposable migration ledger.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { REQUIRED_APPLIED_MIGRATIONS } from '../../scripts/lib/canaryMigrationReadiness.mjs';

const consumer = 'tests/db/canaryReadinessPostflight.integration.test.js';
const migration = 'backend/supabase/migrations/20261209023000_canary_runtime_readiness_v1.sql';
const postflight = 'scripts/canary-readiness-db-postflight.sql';
const refreshMigration = 'backend/supabase/migrations/20261219020000_refresh_canary_runtime_readiness.sql';
const refreshPostflight = 'scripts/canary-readiness-refresh-db-postflight.sql';
const view = 'public.canary_runtime_readiness_v1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const consumed = new Map();
let db;

async function execute(file) {
    const bytes = readFileSync(file);
    const beforeSha256 = hash(bytes);
    const result = await db.exec(bytes.toString('utf8'));
    const afterSha256 = hash(readFileSync(file));
    expect(afterSha256).toBe(beforeSha256);
    consumed.set(file, { file, sha256: beforeSha256, beforeSha256, afterSha256 });
    return result;
}

beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
    for (const v of REQUIRED_APPLIED_MIGRATIONS) {
        await db.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [v]);
    }
    await execute(migration);
}, 30_000);

afterAll(async () => {
    await db?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({
        schemaVersion: 1, phaseId: binding.phaseId, bindingSha256: hash(JSON.stringify(binding)),
        consumer, consumed: [...consumed.values()],
    }));
});

it('executes the exact postflight and exposes only a readiness receipt', async () => {
    const result = await execute(postflight);
    expect(result.flatMap(step => step.rows)).toEqual([{ json: { canary_readiness: 'VERIFIED' } }]);
    try {
        await expect(db.exec(readFileSync(refreshPostflight, 'utf8'))).rejects.toThrow(/not verified/);
        await db.exec('ROLLBACK');
        await execute(refreshMigration);
        const refreshed = await execute(refreshPostflight);
        expect(refreshed.flatMap(step => step.rows)).toEqual([{ json: { canary_readiness: 'VERIFIED' } }]);
    } finally {
        await db.exec('ROLLBACK; DROP VIEW public.canary_runtime_readiness_v1');
        await execute(migration);
    }
    await db.exec('SET ROLE anon');
    try {
        const { rows } = await db.query('SELECT * FROM ' + view);
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0]).sort()).toEqual(['contract_sha256', 'observed_at', 'ready']);
        expect(rows[0].ready).toBe(true);
        await expect(db.query('SELECT * FROM supabase_migrations.schema_migrations')).rejects.toThrow(/permission denied/);
    } finally {
        await db.exec('RESET ROLE');
    }
});

it('returns not ready if a required migration is absent and refuses postflight', async () => {
    const v = REQUIRED_APPLIED_MIGRATIONS[0];
    await db.query('DELETE FROM supabase_migrations.schema_migrations WHERE version = $1', [v]);
    try {
        expect((await db.query('SELECT ready FROM ' + view)).rows).toEqual([{ ready: false }]);
        await expect(db.exec(readFileSync(postflight, 'utf8'))).rejects.toThrow(/not verified/);
    } finally {
        await db.exec('ROLLBACK; RESET ROLE');
        await db.query('INSERT INTO supabase_migrations.schema_migrations VALUES ($1)', [v]);
    }
});

it('refuses a widened anonymous view grant', async () => {
    await db.exec('GRANT SELECT ON ' + view + ' TO anon WITH GRANT OPTION');
    try {
        await expect(db.exec(readFileSync(postflight, 'utf8'))).rejects.toThrow(/SELECT permission differs/);
    } finally {
        await db.exec('ROLLBACK; RESET ROLE; REVOKE GRANT OPTION FOR SELECT ON ' + view + ' FROM anon');
    }
});
