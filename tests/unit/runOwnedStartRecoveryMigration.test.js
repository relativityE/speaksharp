// @vitest-environment node
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

// J7.c recovery (20261217013000): the execution-evidence consumer for the exact migration and its read-only postflight. Both run
// in PGlite (no live database) over minimal stand-ins of the tables the recovery reads and removes; in apply order, the
// postflight refuses the state before the apply, admits it after, and refuses it again once the target is recovered. The
// product chain, lock orderings and races are the native proof (tests/db/run-owned-interrupted-start-recovery-realpg.test.mjs).
const migrationFile = 'backend/supabase/migrations/20261217013000_run_owned_interrupted_start_recovery.sql';
const postflightFile = 'scripts/run-owned-start-recovery-db-postflight.sql';
const consumer = 'tests/unit/runOwnedStartRecoveryMigration.test.js';
const consumedSql = new Map();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const KEY = '2026-12-16-run-49809044924/J7.c';
const BINDING = { role: 'rwt-journey', runId: '49809044924', runAttempt: '1', repository: 'relativityE/speaksharp',
    workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
const OWNER = '20000000-0000-4000-8000-000000000001';
const LEASE = '20000000-0000-4000-8000-0000000000aa';
const EMAIL = 'rwt-journey-adverse-offline-mid-download-1797400000000-49809044924@speaksharp.test';
const pin = uid => sha256(`speaksharp-nightly-leg-account/v1\n49809044924\n1\nJ7.c\n${uid}`);
// Owner-keyed stores the recovery reads back; stand-ins with the owner column only.
const STORES = ['user_goals', 'user_filler_words', 'usage_checkpoints', 'session_attribution_authority', 'session_attribution_challenge',
    'session_attribution_unattributed', 'session_progress_evaluations', 'progress_recommendations', 'progress_recommendation_attempts',
    'ai_suggestion_authority_receipts', 'objective_project', 'objective_brief', 'objective_brief_point', 'objective_session',
    'objective_source_recording', 'objective_evidence', 'objective_action', 'transcript_retention_arming',
    'transcript_retention_tombstones', 'practice_privacy_choices', 'account_billing_fences', 'account_checkout_operations',
    'account_checkout_snapshot_permits', 'account_closure_attempts', 'account_closure_billing_permits',
    'account_completion_coverage', 'account_completion_executions', 'account_completion_qualification_grants',
    'account_completion_status_capabilities', 'provider_spend_attempts', 'provider_spend_grant_runs'];
let db;

async function executeReviewedSql(file) {
    const bytes = readFileSync(file);
    const beforeSha256 = sha256(bytes);
    await db.exec(bytes.toString('utf8'));
    assert.equal(sha256(readFileSync(file)), beforeSha256, 'SQL bytes remain unchanged across execution');
    consumedSql.set(file, beforeSha256);
}
/** The postflight must refuse: the exact bytes run, raise, and roll back their own read-only transaction. */
async function refusedBy(file, message) {
    await expect(db.exec(readFileSync(file, 'utf8'))).rejects.toThrow(message);
    await db.exec('ROLLBACK');
}
async function recover(digest) {
    await db.exec('SET ROLE service_role');
    try {
        return (await db.query('SELECT public.recover_run_owned_interrupted_start_v1($1, $2) AS r', [KEY, digest])).rows[0].r;
    } finally {
        await db.exec('RESET ROLE');
    }
}
const count = async (table, column = 'user_id') =>
    (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [OWNER])).rows[0].n;

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE SCHEMA auth; CREATE SCHEMA storage;
        CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_app_meta_data jsonb NOT NULL DEFAULT '{}');
        CREATE TABLE public.user_profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE);
        CREATE TABLE public.active_recording_lease (user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, lease_id uuid NOT NULL);
        CREATE TABLE public.sessions (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE, lease_id uuid);
        CREATE TABLE public.account_save_obligations (user_id uuid NOT NULL, lease_id uuid NOT NULL, session_id uuid,
            phase text NOT NULL DEFAULT 'admitted', UNIQUE (user_id, lease_id));
        CREATE TABLE public.recording_start_abandonments (user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, lease_id uuid NOT NULL);
        CREATE FUNCTION public.abandon_recording_start_v1(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
        CREATE TABLE public.account_save_journal_cleanup_claims (user_id uuid PRIMARY KEY, run_binding jsonb,
            token_sha256 bytea NOT NULL, email_sha256 bytea NOT NULL);
        CREATE TABLE public.rwt_feedback_fences (owner_uid uuid);
        CREATE TABLE public.user_issue_reports (user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL);
        CREATE TABLE public.trial_entitlements (user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL, email text);
        CREATE TABLE storage.objects (name text);
        CREATE FUNCTION public.list_account_closure_storage(uuid) RETURNS TABLE(name text) LANGUAGE sql AS $$
            SELECT o.name FROM storage.objects o WHERE false $$;
        GRANT USAGE ON SCHEMA public TO service_role;
    `);
    for (const store of STORES) await db.exec(`CREATE TABLE public.${store} (user_id uuid)`);
    await db.query('INSERT INTO auth.users VALUES ($1, $2, $3::jsonb)', [OWNER, EMAIL, JSON.stringify({ ct_run: BINDING })]);
    await db.query('INSERT INTO public.user_profiles VALUES ($1)', [OWNER]);
    await db.query('INSERT INTO public.active_recording_lease VALUES ($1, $2)', [OWNER, LEASE]);
    await db.query('INSERT INTO public.account_save_obligations(user_id, lease_id) VALUES ($1, $2)', [OWNER, LEASE]);
    await db.query("INSERT INTO public.account_save_journal_cleanup_claims VALUES ($1, $2::jsonb, sha256('t'::bytea), sha256('e'::bytea))",
        [OWNER, JSON.stringify(BINDING)]);
    await db.query('INSERT INTO public.trial_entitlements VALUES ($1, $2)', [OWNER, EMAIL]);
}, 20_000);
afterAll(async () => {
    if (db) await db.close();
    const witness = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    const files = [migrationFile, postflightFile];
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

// One ordered lifecycle: the postflight is only meaningful against the catalog state before and after the exact apply.
describe('20261217013000 run-owned interrupted-Start recovery (exact bytes, PGlite)', () => {
    it('before the apply: the postflight refuses (the recovery is not installed)', async () => {
        await refusedBy(postflightFile, 'run-owned start recovery functions missing');
        expect(consumedSql.has(postflightFile)).toBe(false);
    });

    it('applies the exact migration; the postflight then admits the unpinned, unrecovered J7.c target', async () => {
        await executeReviewedSql(migrationFile);
        await executeReviewedSql(postflightFile);
        expect([migrationFile, postflightFile].map(file => consumedSql.get(file)))
            .toEqual([migrationFile, postflightFile].map(file => sha256(readFileSync(file))));
    });

    it('no pin, then a swapped digest, change nothing; the registered audited digest removes the account and its claim', async () => {
        expect(await recover(pin(OWNER))).toEqual({ status: 'HOLD_IDENTITY_UNPINNED' });
        await db.exec('SET ROLE service_role');
        const reg = (await db.query('SELECT public.register_run_owned_start_recovery_pin_v1($1, $2) AS r', [KEY, pin(OWNER)])).rows[0].r;
        await db.exec('RESET ROLE');
        expect(reg).toEqual({ pinned: true, repeated: false });
        expect(await recover(pin('20000000-0000-4000-8000-000000000002'))).toEqual({ status: 'HOLD_IDENTITY_MISMATCH' });
        expect(await count('auth.users', 'id')).toBe(1);
        const r = await recover(pin(OWNER));
        expect([r.status, r.found, r.deleted, r.remaining, r.repeated]).toEqual(['CLEARED', 1, 1, 0, false]);
        for (const [table, column] of [['auth.users', 'id'], ['public.user_profiles', 'id'], ['public.active_recording_lease', 'user_id'],
            ['public.account_save_obligations', 'user_id'], ['public.account_save_journal_cleanup_claims', 'user_id'],
            ['public.trial_entitlements', 'user_id'], ['public.recording_start_abandonments', 'user_id']]) {
            expect({ table, rows: await count(table, column) }).toEqual({ table, rows: 0 });
        }
        expect(await recover(pin(OWNER))).toMatchObject({ status: 'CLEARED', repeated: true, found: 1, deleted: 1, remaining: 0 });
    });

    it('after the recovery: the postflight refuses (the target is no longer the unrecovered pin)', async () => {
        await refusedBy(postflightFile, 'not exactly the J7.c target, unpinned and unrecovered');
        expect(consumedSql.get(postflightFile)).toBe(sha256(readFileSync(postflightFile)));
    });

    it('service-role only: anon and authenticated cannot execute either function', async () => {
        for (const role of ['anon', 'authenticated']) {
            for (const fn of ['recover_run_owned_interrupted_start_v1(text,text)', 'read_run_owned_start_recovery_v1(text)',
                'read_run_owned_start_recovery_account_v1(text,text)',
                'register_run_owned_start_recovery_pin_v1(text,text)']) {
                const { rows } = await db.query(`SELECT has_function_privilege($1, 'public.${fn}', 'EXECUTE') AS ok`, [role]);
                expect({ role, fn, canExecute: rows[0].ok }).toEqual({ role, fn, canExecute: false });
            }
        }
    });
});
