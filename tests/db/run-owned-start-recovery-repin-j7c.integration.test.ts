// @vitest-environment node
// The one J7.c recovery-pin repair (20261217140000), on the full shipped migration chain (PGlite, offline, synthetic accounts).
// The production J7.c target row is the migration's own; every case seeds only synthetic accounts and claims for it.
// - success: the wrong pin is replaced by compare-and-set only for the one selected account whose digest is `to`, whose own
//   cleanup claim (made by the real claim writer) still names the exact run binding and address hash, made in the J7.c job
//   window; the repeat writes nothing; register then confirms `to`, and the recovery now passes identity (it stops on shape,
//   since these accounts have no admitted Start), so nothing is deleted here;
// - refusals change nothing (the stored pin and pinned_at are unchanged): malformed or equal inputs, a pin other than `from`,
//   a receipt already present, no account, two accounts, a canary-marked account, `to` naming another account, a missing
//   claim, a claim with another binding or another address hash, a claim made before or after the window (inclusive bounds
//   pass); the repeated call re-checks the claim and refuses a refreshed one;
// - service_role only; the read-only postflight passes only on the exact body with the target pinned and unrecovered.
// Negative control: REPIN_WITHOUT=1 replays the chain without the candidate; every assertion that calls it then fails.
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, describe, it } from 'vitest';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { runOwnedAccountDigest } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';

const DIR = resolve(process.cwd(), 'backend', 'supabase', 'migrations');
const CANDIDATE = '20261217140000_repin_run_owned_start_recovery_j7c.sql';
const WITHOUT = process.env.REPIN_WITHOUT === '1';
const CHAIN = readdirSync(DIR).filter(isProductReplayMigration).filter((f) => !WITHOUT || f !== CANDIDATE).sort();
const KEY = '2026-12-16-run-49809044924/J7.c';
const BINDING = { role: 'rwt-journey', runId: '49809044924', runAttempt: '1', repository: 'relativityE/speaksharp',
    workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
const IN_WINDOW = '2026-12-16 14:53:30+00';
const WINDOW_START = '2026-12-16 14:52:46+00';
const WINDOW_END = '2026-12-16 14:54:44+00';
const BOOTSTRAP = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
END $r$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(), raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  raw_app_meta_data jsonb DEFAULT '{}'::jsonb);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id));
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT nullif(current_setting('request.jwt.claim.role', true), '')::text $f$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT '{}'::jsonb $f$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
CREATE OR REPLACE FUNCTION public.uuid_generate_v4() RETURNS uuid LANGUAGE sql AS $f$ SELECT gen_random_uuid() $f$;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql AS $f$ SELECT string_to_array(name,'/') $f$;
`;

const digest = (uid: string) => runOwnedAccountDigest({ runId: '49809044924', attempt: 1, leg: 'J7.c', userId: uid });
const hex = (s: string) => createHash('sha256').update(s).digest('hex');
const WRONG = hex('the digest of another leg account');
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const POSTFLIGHT = 'scripts/run-owned-start-recovery-repin-db-postflight.sql';
/** The exact SQL bytes this file executed (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS witness). */
const consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string }[] = [];
/** Reads `file`, hands its text to `run`, and records it as consumed only if its bytes did not change meanwhile. */
async function consume(file: string, run: (text: string) => Promise<unknown>) {
    const bytes = readFileSync(resolve(process.cwd(), file));
    const beforeSha256 = sha256(bytes);
    const result = await run(bytes.toString('utf8'));
    const afterSha256 = sha256(readFileSync(resolve(process.cwd(), file)));
    if (afterSha256 !== beforeSha256) throw new Error(`${file} changed while it was being executed`);
    if (!consumed.some((c) => c.file === file)) consumed.push({ file, sha256: beforeSha256, beforeSha256, afterSha256 });
    return result;
}

let base: PGlite;
let db: PGlite;
beforeAll(async () => {
    base = new PGlite();
    await base.exec(BOOTSTRAP);
    assert.ok(WITHOUT || CHAIN.at(-1) === CANDIDATE, `last replayed migration is ${CHAIN.at(-1)}`);
    for (const f of CHAIN) {
        if (f === CANDIDATE) await consume(`backend/supabase/migrations/${f}`, (text) => base.exec(text));
        else await base.exec(readFileSync(resolve(DIR, f), 'utf8'));
    }
}, 240_000);
afterAll(async () => {
    await base?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
        phaseId: binding.phaseId, bindingSha256: sha256(Buffer.from(JSON.stringify(binding))),
        consumer: 'tests/db/run-owned-start-recovery-repin-j7c.integration.test.ts', consumed }));
});
afterEach(async () => { await db?.close(); });

const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0]?.r;
async function asService<T>(run: () => Promise<T>): Promise<T> {
    await db.exec('SET ROLE service_role');
    try { return await run(); } finally { await db.exec('RESET ROLE'); }
}
const repin = (from: string, to: string) =>
    asService(() => one<Record<string, unknown>>('SELECT public.repin_run_owned_start_recovery_j7c_v1($1,$2) AS r', [from, to]));
const register = (pin: string) =>
    asService(() => one<Record<string, unknown>>('SELECT public.register_run_owned_start_recovery_pin_v1($1,$2) AS r', [KEY, pin]));
const recover = (pin: string) =>
    asService(() => one<Record<string, unknown>>('SELECT public.recover_run_owned_interrupted_start_v1($1,$2) AS r', [KEY, pin]));
const row = () => db.query<{ owner_digest: string | null; pinned_at: string | null; completed_at: string | null }>(
    'SELECT owner_digest, pinned_at::text, completed_at::text FROM public.run_owned_start_recovery_targets WHERE target_key = $1', [KEY])
    .then((r) => r.rows[0]);

/** One synthetic J7.c-run account. The claim is made by the real writer, then dated (fixture) to `claimedAt`. */
async function account({ binding = BINDING as Record<string, unknown>, meta = {}, claim = true as boolean,
    claimedAt = IN_WINDOW } = {}) {
    const uid = randomUUID();
    const email = `rwt-journey-adverse-offline-mid-download-${String(Date.now()).padStart(13, '0')}-49809044924@speaksharp.test`;
    await db.query('INSERT INTO auth.users(id, email, raw_app_meta_data) VALUES ($1, $2, $3::jsonb)',
        [uid, email, JSON.stringify({ ct_run: binding, ...meta })]);
    if (claim) {
        await asService(() => db.query('SELECT public.claim_account_save_journal_cleanup_v1($1, $2::jsonb, $3)',
            [uid, JSON.stringify(binding), 'ab'.repeat(32)]));
        await db.query('UPDATE public.account_save_journal_cleanup_claims SET claimed_at = $2::timestamptz WHERE user_id = $1', [uid, claimedAt]);
    }
    return { uid, email, pin: digest(uid) };
}
/** A fresh copy of the chain with the production J7.c target wrongly pinned, as it is now. */
async function wronglyPinned() {
    db = (await base.clone()) as PGlite;
    assert.deepEqual(await register(WRONG), { pinned: true, repeated: false });
    return row();
}
/** Calls the repair, requires a refusal that changed nothing (pin, pinned_at, receipt), and returns its reason. */
async function refusal(from: string, to: string, before: Awaited<ReturnType<typeof row>>) {
    const answer = await repin(from, to);
    assert.equal(answer?.repinned, false, JSON.stringify(answer));
    assert.deepEqual(await row(), before);
    return answer?.reason;
}

describe('J7.c recovery pin repair (20261217140000)', () => {
    it('replaces the wrong pin once, for the claimed account in the J7.c window; the repeat writes nothing', async () => {
        await wronglyPinned();
        const a = await account();
        assert.deepEqual(await repin(WRONG, a.pin), { repinned: true, repeated: false });
        const after = await row();
        assert.equal(after.owner_digest, a.pin);
        assert.equal(after.completed_at, null);
        assert.deepEqual(await repin(WRONG, a.pin), { repinned: true, repeated: true });
        assert.deepEqual(await row(), after);
        // The existing write-once register now confirms the corrected pin, and the recovery passes identity: it stops on the
        // shape (no admitted Start here), so nothing is removed and no receipt is written.
        assert.deepEqual(await register(a.pin), { pinned: true, repeated: true });
        assert.deepEqual(await register(WRONG), { pinned: false, reason: 'already_pinned' });
        assert.deepEqual(await recover(a.pin), { status: 'HOLD_SHAPE', reason: 'obligations', count: 0 });
        assert.equal(await recover(WRONG).then((r) => r?.status), 'HOLD_IDENTITY_MISMATCH');
        assert.equal(await one<number>('SELECT count(*)::int AS r FROM auth.users WHERE id = $1', [a.uid]), 1);
    }, 60_000);

    it('accepts claims on the inclusive window bounds', async () => {
        for (const claimedAt of [WINDOW_START, WINDOW_END]) {
            await wronglyPinned();
            const a = await account({ claimedAt });
            assert.deepEqual(await repin(WRONG, a.pin), { repinned: true, repeated: false }, claimedAt);
            await db.close();
        }
        db = (await base.clone()) as PGlite;
    }, 60_000);

    it('refuses malformed and equal inputs', async () => {
        const before = await wronglyPinned();
        const a = await account();
        assert.equal(await refusal(WRONG, 'nothex', before), 'malformed');
        assert.equal(await refusal(WRONG.toUpperCase(), a.pin, before), 'malformed');
        assert.equal(await refusal(WRONG, WRONG, before), 'malformed');
    }, 60_000);

    it('refuses a stored pin other than `from`, and an unpinned target', async () => {
        const before = await wronglyPinned();
        const a = await account();
        assert.equal(await refusal(hex('some other digest'), a.pin, before), 'pin_not_from');
        db = (await base.clone()) as PGlite;
        const unpinned = await row();
        const b = await account();
        assert.equal(await refusal(WRONG, b.pin, unpinned), 'pin_not_from');
    }, 60_000);

    it('refuses once a receipt exists', async () => {
        await wronglyPinned();
        const a = await account();
        await db.query(`UPDATE public.run_owned_start_recovery_targets SET found = 1, deleted = 1, remaining = 0,
            completed_at = clock_timestamp(), recovered_user_id = $2 WHERE target_key = $1`, [KEY, randomUUID()]);
        assert.equal(await refusal(WRONG, a.pin, await row()), 'receipt_exists');
    }, 60_000);

    it('refuses no account, two accounts, and a canary-marked account', async () => {
        const before = await wronglyPinned();
        assert.equal(await refusal(WRONG, digest(randomUUID()), before), 'accounts');
        const canary = await account({ meta: { canary_run: { runId: '1' } }, claim: false });
        assert.equal(await refusal(WRONG, canary.pin, before), 'accounts');
        const a = await account();
        await account();
        assert.equal(await refusal(WRONG, a.pin, before), 'accounts');
    }, 60_000);

    it('refuses `to` naming any account but the one selected', async () => {
        const before = await wronglyPinned();
        await account();
        assert.equal(await refusal(WRONG, digest(randomUUID()), before), 'identity_mismatch');
    }, 60_000);

    it('refuses a missing claim, a claim with another binding, and a claim with another address hash', async () => {
        let before = await wronglyPinned();
        const a = await account({ claim: false });
        assert.equal(await refusal(WRONG, a.pin, before), 'claim_missing');

        before = await wronglyPinned();
        const b = await account();
        await db.query(`UPDATE public.account_save_journal_cleanup_claims SET run_binding = run_binding || '{"runAttempt":"2"}'::jsonb
            WHERE user_id = $1`, [b.uid]);
        assert.equal(await refusal(WRONG, b.pin, before), 'claim_drift');

        before = await wronglyPinned();
        const c = await account();
        await db.query(`UPDATE public.account_save_journal_cleanup_claims SET email_sha256 = sha256(convert_to('other@speaksharp.test','UTF8'))
            WHERE user_id = $1`, [c.uid]);
        assert.equal(await refusal(WRONG, c.pin, before), 'claim_drift');
    }, 60_000);

    it('refuses a claim made before or after the J7.c job window', async () => {
        for (const claimedAt of ['2026-12-16 14:52:45.999+00', '2026-12-16 14:54:44.001+00', '2026-12-17 12:00:00+00']) {
            const before = await wronglyPinned();
            const a = await account({ claimedAt });
            assert.equal(await refusal(WRONG, a.pin, before), 'claim_outside_window');
            await db.close();
        }
        db = (await base.clone()) as PGlite;
    }, 60_000);

    it('re-checks the claim on the repeated path: a refreshed claim refuses even after a successful repin', async () => {
        await wronglyPinned();
        const a = await account();
        assert.deepEqual(await repin(WRONG, a.pin), { repinned: true, repeated: false });
        const after = await row();
        await asService(() => db.query('SELECT public.claim_account_save_journal_cleanup_v1($1, $2::jsonb, $3)',
            [a.uid, JSON.stringify(BINDING), 'cd'.repeat(32)]));
        assert.equal(await refusal(WRONG, a.pin, after), 'claim_outside_window');
    }, 60_000);

    it('the read-only postflight passes on the installed repair with the target pinned and unrecovered, and fails otherwise', async () => {
        const postflight = readFileSync(resolve(process.cwd(), POSTFLIGHT), 'utf8');
        db = (await base.clone()) as PGlite;
        await assert.rejects(db.exec(postflight), /not exactly the pinned, unrecovered J7.c target/);
        await db.exec('ROLLBACK');
        await register(WRONG);
        const ok = await consume(POSTFLIGHT, (text) => db.exec(text)) as Awaited<ReturnType<PGlite['exec']>>;
        assert.ok(ok.some((r) => r.rows.some((row) => Object.values(row).some((v) => String(v).startsWith('run-owned start recovery repin postflight passed')))));
        await db.query(`UPDATE public.run_owned_start_recovery_targets SET found = 1, deleted = 1, remaining = 0,
            completed_at = clock_timestamp(), recovered_user_id = $2 WHERE target_key = $1`, [KEY, randomUUID()]);
        await assert.rejects(db.exec(postflight), /not exactly the pinned, unrecovered J7.c target/);
        await db.exec('ROLLBACK');
    }, 60_000);

    it('is callable by service_role only', async () => {
        await wronglyPinned();
        const a = await account();
        for (const role of ['authenticated', 'anon']) {
            await db.exec(`SET ROLE ${role}`);
            await assert.rejects(db.query('SELECT public.repin_run_owned_start_recovery_j7c_v1($1,$2)', [WRONG, a.pin]), /permission denied/);
            await db.exec('RESET ROLE');
        }
        assert.equal(await one<boolean>(`SELECT has_function_privilege('public', 'public.repin_run_owned_start_recovery_j7c_v1(text,text)',
            'EXECUTE') AS r`), false);
    }, 60_000);
});
