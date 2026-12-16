// @vitest-environment node
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

// #2223 (J7.c): the feedback-fence open locks its exact Auth owner row. This suite is the execution-evidence consumer for the
// exact migration and its read-only pre/postflight: each runs in PGlite (no live database) over the exact #1811 fence migration,
// in apply order, and each refuses the state it must refuse. The native lock races are the realpg proof in the full-chain workflow.
const fenceFile = 'backend/supabase/migrations/20261114100000_rwt_feedback_fence_1811.sql';
const lockFile = 'backend/supabase/migrations/20261216190000_feedback_fence_open_owner_lock.sql';
const preflightFile = 'scripts/feedback-fence-open-lock-db-preflight.sql';
const postflightFile = 'scripts/feedback-fence-open-lock-db-postflight.sql';
const consumer = 'tests/unit/feedbackFenceOpenLockMigration.test.js';
const consumedSql = new Map();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const OWNER = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const binding = { role: 'rwt-journey', runId: '7', runAttempt: '1' };
let db;

async function executeReviewedSql(file) {
    const bytes = readFileSync(file);
    const beforeSha256 = sha256(bytes);
    await db.exec(bytes.toString('utf8'));
    assert.equal(sha256(readFileSync(file)), beforeSha256, 'SQL bytes remain unchanged across execution');
    consumedSql.set(file, beforeSha256);
}
/** A guard must refuse: the exact bytes run, raise, and roll back their own read-only transaction. */
async function refusedBy(file, message) {
    await expect(db.exec(readFileSync(file, 'utf8'))).rejects.toThrow(message);
    await db.exec('ROLLBACK');
}
async function open(owner, key = 'AHT-01') {
    await db.exec('SET ROLE service_role');
    try {
        return (await db.query('SELECT public.open_rwt_feedback_fence_v1($1::uuid, $2::jsonb, $3, 2) AS k', [owner, JSON.stringify(binding), key])).rows[0].k;
    } finally {
        await db.exec('RESET ROLE');
    }
}

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users (id uuid PRIMARY KEY, raw_app_meta_data jsonb NOT NULL DEFAULT '{}');
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
            SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        CREATE TABLE public.user_issue_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL, idempotency_key uuid);
        GRANT USAGE ON SCHEMA public TO service_role;
    `);
    await db.query('INSERT INTO auth.users VALUES ($1, $2::jsonb), ($3, $4::jsonb)',
        [OWNER, JSON.stringify({ ct_run: binding }), OTHER, JSON.stringify({ ct_run: { ...binding, runId: '8' } })]);
    await db.exec(readFileSync(fenceFile, 'utf8'));
}, 20_000);
afterAll(async () => {
    if (db) await db.close();
    const witness = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    const files = [lockFile, preflightFile, postflightFile];
    if (!witness?.sql || !files.every(file => consumedSql.has(file))) return;
    const consumed = files.map(file => {
        const beforeSha256 = consumedSql.get(file);
        const afterSha256 = sha256(readFileSync(file));
        assert.equal(afterSha256, beforeSha256, 'SQL bytes remain unchanged after the suite');
        return { file, sha256: beforeSha256, beforeSha256, afterSha256 };
    });
    writeFileSync(witness.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: witness.phaseId,
        bindingSha256: sha256(JSON.stringify(witness)), consumer, consumed }));
});

// One ordered lifecycle: the guards are only meaningful against the catalog state before and after the exact apply.
describe('20261216190000 feedback-fence open owner lock (exact bytes, PGlite)', () => {
    it('before the apply: the preflight admits the exact #1811 body and the postflight refuses it', async () => {
        await executeReviewedSql(preflightFile);
        await refusedBy(postflightFile, 'open_rwt_feedback_fence_v1 body is not the exact owner-locked body');
        expect(consumedSql.get(preflightFile)).toBe(sha256(readFileSync(preflightFile)));
    });

    it('applies the exact migration, then the postflight admits the owner-locked body and the preflight refuses it', async () => {
        await executeReviewedSql(lockFile);
        await executeReviewedSql(postflightFile);
        await refusedBy(preflightFile, 'open_rwt_feedback_fence_v1 body is not the exact #1811 body');
        expect([lockFile, postflightFile].map(file => consumedSql.get(file))).toEqual([lockFile, postflightFile].map(file => sha256(readFileSync(file))));
    });

    it('keeps the open behaviour: the run-owned account opens, another binding and an invalid binding are refused', async () => {
        expect(await open(OWNER)).toBe('7-1-AHT-01');
        await expect(open(OTHER, 'AHT-02')).rejects.toMatchObject({ code: '42501' });
        await db.exec('SET ROLE service_role');
        await expect(db.query('SELECT public.open_rwt_feedback_fence_v1($1::uuid, $2::jsonb, $3, 2)',
            [OWNER, JSON.stringify({ role: 'other' }), 'AHT-07'])).rejects.toMatchObject({ code: '22023' });
        await db.exec('RESET ROLE');
    });

    it('a deleted owner cannot open a fence (no orphan): the re-read finds no row', async () => {
        await db.query("DELETE FROM public.rwt_feedback_fences");
        await db.query('DELETE FROM auth.users WHERE id = $1', [OWNER]);
        await expect(open(OWNER)).rejects.toMatchObject({ code: '42501' });
        expect((await db.query('SELECT count(*)::int AS n FROM public.rwt_feedback_fences')).rows[0].n).toBe(0);
    });

    it('stays service-role only after CREATE OR REPLACE: anon and authenticated cannot execute it', async () => {
        for (const role of ['anon', 'authenticated']) {
            const { rows } = await db.query("SELECT has_function_privilege($1, 'public.open_rwt_feedback_fence_v1(uuid,jsonb,text,integer)', 'EXECUTE') AS ok", [role]);
            expect({ role, canExecute: rows[0].ok }).toEqual({ role, canExecute: false });
        }
    });
});
