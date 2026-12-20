// @vitest-environment node
// The J7.c repair's lint forward fix (20261217180000): every case of the reviewed 20261217140000 proof, re-run on the full
// shipped chain through the fix (PGlite, offline, synthetic accounts), so the replaced function behaves identically; plus the
// fix itself: the installed body is the reviewed body with only an explicit ::timestamptz on the two window literals, and the
// fix refuses unless the installed body is exactly the 20261217140000 one (it never reads or changes the target row).
// (The plpgsql_check RED/GREEN that the Production lint gate runs is scripts/run-repin-j7c-lint-proof.sh, PostgreSQL 17.)
// What follows is the reviewed proof's description, unchanged:
// The one J7.c recovery-pin repair (20261217140000), on the full shipped migration chain (PGlite, offline, synthetic accounts).
// The production J7.c target row is the migration's own; every case seeds only synthetic accounts and claims for it.
// - success: the wrong pin is replaced by compare-and-set from the known wrong pin with a pin the database derives itself,
//   only when two independent identifications agree: the one account under the target's selector today, and the one cleanup
//   claim of the run binding made in the J7.c job window (by the real claim writer), which must be that account's and still
//   carry its address hash. The repeat writes nothing; register then confirms the derived pin, and the recovery passes
//   identity (it stops on shape, since these accounts have no admitted Start), so nothing is deleted here;
// - refusals change nothing (pin, pinned_at, receipt unchanged) and carry no id or digest: a malformed `from`, a stored pin
//   other than `from`, an unpinned target, a receipt already present, no account, two accounts, a canary-marked account, no
//   claim in the window (missing, other binding, before or after it, refreshed by the writer), two claims in it, the window's
//   claim belonging to another account, a claim with another address hash;
// - service_role only; the read-only postflight passes only on the exact body with the target pinned and unrecovered.
// Negative control: REPIN_TYPED_WITHOUT=1 replays the chain without the fix; the exact-typed-body and typed-postflight
// assertions then fail (the behaviour cases still pass: the fix changes no behaviour).
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, describe, it } from 'vitest';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { runOwnedAccountDigest } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';

const DIR = resolve(process.cwd(), 'backend', 'supabase', 'migrations');
const REPAIR = '20261217140000_repin_run_owned_start_recovery_j7c.sql';
const CANDIDATE = '20261217180000_repin_j7c_typed_window_constants.sql';
const WITHOUT = process.env.REPIN_TYPED_WITHOUT === '1';
const CHAIN = readdirSync(DIR).filter(isProductReplayMigration).filter((f) => f <= CANDIDATE && (!WITHOUT || f !== CANDIDATE)).sort();
/** md5(prosrc) of the reviewed 20261217140000 body (its postflight's value) and of the typed body (the new postflight's). */
const REPAIR_BODY_MD5 = '26a6df635370e4040ca10d2332f3ffc9';
const TYPED_BODY_MD5 = '0d4007fc827881d6dcedf6c5b24a6aa0';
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
const POSTFLIGHT = 'scripts/run-owned-start-recovery-repin-typed-db-postflight.sql';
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
    assert.ok(WITHOUT ? CHAIN.at(-1) === REPAIR : CHAIN.at(-1) === CANDIDATE, `last replayed migration is ${CHAIN.at(-1)}`);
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
        consumer: 'tests/db/run-owned-start-recovery-repin-typed-j7c.integration.test.ts', consumed }));
});
afterEach(async () => { await db?.close(); });

const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0]?.r;
async function asService<T>(run: () => Promise<T>): Promise<T> {
    await db.exec('SET ROLE service_role');
    try { return await run(); } finally { await db.exec('RESET ROLE'); }
}
const repin = (from: string) =>
    asService(() => one<Record<string, unknown>>('SELECT public.repin_run_owned_start_recovery_j7c_v1($1) AS r', [from]));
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
/** A cleanup claim of the run binding whose account no longer exists (claims outlive accounts), made in the window. */
async function orphanClaim(claimedAt = IN_WINDOW) {
    const gone = await account({ claimedAt });
    await db.query('DELETE FROM public.user_profiles WHERE id = $1', [gone.uid]);
    await db.query('DELETE FROM auth.users WHERE id = $1', [gone.uid]);
    return gone;
}
const IDENTIFIER = /[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Calls the repair, requires a refusal that changed nothing (pin, pinned_at, receipt) and carries no id or digest. */
async function refusal(from: string, before: Awaited<ReturnType<typeof row>>) {
    const answer = await repin(from);
    assert.equal(answer?.repinned, false, JSON.stringify(answer));
    assert.doesNotMatch(JSON.stringify(answer), IDENTIFIER);
    assert.deepEqual(Object.keys(answer ?? {}).filter((k) => !['repinned', 'reason', 'count'].includes(k)), []);
    assert.deepEqual(await row(), before);
    return answer?.reason;
}

/** The text between a migration's CREATE [OR REPLACE] FUNCTION ... AS $$ and its closing $$: what PostgreSQL stores as prosrc. */
const bodyOf = (file: string) => { const s = readFileSync(resolve(DIR, file), 'utf8'); return s.slice(s.indexOf('AS $$') + 5, s.lastIndexOf('END $$;') + 4); };
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

describe('J7.c repair lint forward fix (20261217180000)', () => {
    it('installs the reviewed body with only an explicit ::timestamptz on the two window literals', async () => {
        db = (await base.clone()) as PGlite;
        const repair = bodyOf(REPAIR);
        const typed = bodyOf(CANDIDATE);
        assert.equal(md5(repair), REPAIR_BODY_MD5);
        assert.equal(md5(typed), TYPED_BODY_MD5);
        assert.equal(typed, repair
            .replace("window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00';", "window_start CONSTANT timestamptz := '2026-12-16 14:52:46+00'::timestamptz;")
            .replace("window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00';", "window_end CONSTANT timestamptz := '2026-12-16 14:54:44+00'::timestamptz;"));
        assert.equal(await one<string>("SELECT md5(prosrc) AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure"), TYPED_BODY_MD5);
        assert.equal(await one<string>("SELECT array_to_string(proconfig, ',') || '|' || prosecdef::text || '|' || provolatile::text || '|' || prorettype::regtype::text AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure"),
            'search_path=""|true|v|jsonb');
    });
    /** A fresh copy of the chain whose function is put back to the reviewed 20261217140000 body: Production's state today. */
    async function asApplied() {
        db = (await base.clone()) as PGlite;
        const repair = readFileSync(resolve(DIR, REPAIR), 'utf8');
        const create = repair.slice(repair.indexOf('CREATE FUNCTION'), repair.lastIndexOf('END $$;') + 7);
        await db.exec(create.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'));
        assert.equal(await one<string>("SELECT md5(prosrc) AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure"), REPAIR_BODY_MD5);
    }
    const fix = () => readFileSync(resolve(DIR, CANDIDATE), 'utf8');
    it('applies over the reviewed body with the target wrongly pinned (Production today), changing no row, service_role-only', async () => {
        await asApplied();
        assert.deepEqual(await register(WRONG), { pinned: true, repeated: false });
        const before = await row();
        await db.exec(fix());
        assert.equal(await one<string>("SELECT md5(prosrc) AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure"), TYPED_BODY_MD5);
        for (const role of ['anon', 'authenticated']) {
            assert.equal(await one<boolean>(`SELECT has_function_privilege('${role}', 'public.repin_run_owned_start_recovery_j7c_v1(text)', 'EXECUTE') AS r`), false);
        }
        assert.equal(await one<boolean>("SELECT has_function_privilege('service_role', 'public.repin_run_owned_start_recovery_j7c_v1(text)', 'EXECUTE') AS r"), true);
        assert.deepEqual(await row(), before);
    });
    it('refuses, changing nothing, when the installed body is not exactly the reviewed one', async () => {
        db = (await base.clone()) as PGlite; // already typed: refuses rather than re-define
        await assert.rejects(db.exec(fix()), /is not the reviewed 20261217140000 body/);
        await db.exec('ROLLBACK');
        assert.equal(await one<string>("SELECT md5(prosrc) AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure"), TYPED_BODY_MD5);
        await asApplied(); // the reviewed body with one more byte: refuses, the function unchanged
        await db.exec("CREATE OR REPLACE FUNCTION public.repin_run_owned_start_recovery_j7c_v1(p_from text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$ BEGIN RETURN '{}'::jsonb; END $f$");
        const drifted = await one<string>("SELECT md5(prosrc) AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure");
        await assert.rejects(db.exec(fix()), /is not the reviewed 20261217140000 body/);
        await db.exec('ROLLBACK');
        assert.equal(await one<string>("SELECT md5(prosrc) AS r FROM pg_proc WHERE oid = 'public.repin_run_owned_start_recovery_j7c_v1(text)'::regprocedure"), drifted);
    });
});

describe('J7.c recovery pin repair (20261217140000), as replaced by its typed forward fix', () => {
    it('derives the pin for the claimed account and replaces the wrong pin once; afterwards no `from` gets the pin back', async () => {
        await wronglyPinned();
        const a = await account();
        assert.deepEqual(await repin(WRONG), { repinned: true, pin: a.pin });
        const after = await row();
        assert.equal(after.owner_digest, a.pin);
        assert.equal(after.completed_at, null);
        // Sam: after the repair, the true `from`, any other well-formed wrong `from`, and even the derived pin itself as `from`
        // get a content-free refusal, with no write and no pin.
        for (const from of [WRONG, hex('a guess'), 'f'.repeat(64), a.pin]) assert.equal(await refusal(from, after), 'already_repaired', from);
        // The existing write-once register now confirms the derived pin, and the recovery passes identity: it stops on the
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
            assert.deepEqual(await repin(WRONG), { repinned: true, pin: a.pin }, claimedAt);
            await db.close();
        }
        db = (await base.clone()) as PGlite;
    }, 60_000);

    it('refuses a malformed `from`', async () => {
        const before = await wronglyPinned();
        await account();
        for (const from of ['nothex', WRONG.toUpperCase(), WRONG.slice(1), '']) assert.equal(await refusal(from, before), 'malformed', from);
    }, 60_000);

    it('refuses a stored pin other than `from`, and an unpinned target', async () => {
        const before = await wronglyPinned();
        await account();
        assert.equal(await refusal(hex('some other digest'), before), 'pin_not_from');
        db = (await base.clone()) as PGlite;
        const unpinned = await row();
        await account();
        assert.equal(await refusal(WRONG, unpinned), 'pin_not_from');
    }, 60_000);

    it('refuses once a receipt exists', async () => {
        await wronglyPinned();
        await account();
        await db.query(`UPDATE public.run_owned_start_recovery_targets SET found = 1, deleted = 1, remaining = 0,
            completed_at = clock_timestamp(), recovered_user_id = $2 WHERE target_key = $1`, [KEY, randomUUID()]);
        assert.equal(await refusal(WRONG, await row()), 'receipt_exists');
    }, 60_000);

    it('refuses no account, two accounts, and a canary-marked account', async () => {
        const before = await wronglyPinned();
        assert.equal(await refusal(WRONG, before), 'accounts');
        await account({ meta: { canary_run: { runId: '1' } }, claim: false });
        assert.equal(await refusal(WRONG, before), 'accounts');
        await account();
        await account({ claim: false });
        assert.equal(await refusal(WRONG, before), 'accounts');
    }, 60_000);

    it('refuses when no claim of the run binding was made in the window: missing, other binding, before, after', async () => {
        let before = await wronglyPinned();
        await account({ claim: false });
        assert.equal(await refusal(WRONG, before), 'claims');

        before = await wronglyPinned();
        const b = await account();
        await db.query(`UPDATE public.account_save_journal_cleanup_claims SET run_binding = run_binding || '{"runAttempt":"2"}'::jsonb
            WHERE user_id = $1`, [b.uid]);
        assert.equal(await refusal(WRONG, before), 'claims');
        await db.close();

        for (const claimedAt of ['2026-12-16 14:52:45.999+00', '2026-12-16 14:54:44.001+00', '2026-12-17 12:00:00+00']) {
            before = await wronglyPinned();
            await account({ claimedAt });
            assert.equal(await refusal(WRONG, before), 'claims', claimedAt);
            await db.close();
        }
        db = (await base.clone()) as PGlite;
    }, 60_000);

    it('refuses two claims in the window, and a window claim that belongs to another account', async () => {
        let before = await wronglyPinned();
        await account();
        await orphanClaim();
        assert.equal(await refusal(WRONG, before), 'claims');

        before = await wronglyPinned();
        await account({ claim: false });
        await orphanClaim();
        assert.equal(await refusal(WRONG, before), 'claim_owner_mismatch');

        before = await wronglyPinned();
        await account({ claimedAt: '2026-12-16 14:55:00+00' });
        await orphanClaim();
        assert.equal(await refusal(WRONG, before), 'claim_owner_mismatch');
    }, 60_000);

    it('refuses a window claim with another address hash', async () => {
        const before = await wronglyPinned();
        const c = await account();
        await db.query(`UPDATE public.account_save_journal_cleanup_claims SET email_sha256 = sha256(convert_to('other@speaksharp.test','UTF8'))
            WHERE user_id = $1`, [c.uid]);
        assert.equal(await refusal(WRONG, before), 'claim_drift');
    }, 60_000);

    it('a claim refreshed after a successful repin refuses on the identification, before the already-repaired answer', async () => {
        await wronglyPinned();
        const a = await account();
        assert.deepEqual(await repin(WRONG), { repinned: true, pin: a.pin });
        const after = await row();
        await asService(() => db.query('SELECT public.claim_account_save_journal_cleanup_v1($1, $2::jsonb, $3)',
            [a.uid, JSON.stringify(BINDING), 'cd'.repeat(32)]));
        assert.equal(await refusal(WRONG, after), 'claims');
    }, 60_000);

    it('the read-only postflight passes on the installed repair with the target pinned and unrecovered, and fails otherwise', async () => {
        const postflight = readFileSync(resolve(process.cwd(), POSTFLIGHT), 'utf8');
        db = (await base.clone()) as PGlite;
        await assert.rejects(db.exec(postflight), /not exactly the pinned, unrecovered J7.c target/);
        await db.exec('ROLLBACK');
        await register(WRONG);
        const ok = await consume(POSTFLIGHT, (text) => db.exec(text)) as Awaited<ReturnType<PGlite['exec']>>;
        assert.ok(ok.some((r) => r.rows.some((row) => Object.values(row).some((v) => String(v).startsWith('run-owned start recovery typed repin postflight passed')))));
        await db.query(`UPDATE public.run_owned_start_recovery_targets SET found = 1, deleted = 1, remaining = 0,
            completed_at = clock_timestamp(), recovered_user_id = $2 WHERE target_key = $1`, [KEY, randomUUID()]);
        await assert.rejects(db.exec(postflight), /not exactly the pinned, unrecovered J7.c target/);
        await db.exec('ROLLBACK');

        // The later J1.e operation uses its own dormant target. Run its exact install and read-only postflight
        // on this disposable clone, preserve the historical target, and prove an unpinned request cannot delete.
        const historical = await row();
        const usersBefore = await one<number>('SELECT count(*)::integer AS r FROM auth.users');
        // One dispatch applies the pair in order; its postflight refuses until both are recorded and installed.
        await db.exec('CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY)');
        const j1ePostflight = readFileSync('scripts/j1e-recovery-db-postflight.sql', 'utf8');
        for (const file of ['20261219210000_recover_j1e_completed_take.sql', '20261219235500_refused_save_leaves_no_obligation.sql']) {
            await assert.rejects(db.exec(j1ePostflight), /ledger is not exactly both migrations/);
            await db.exec('ROLLBACK');
            await consume(`backend/supabase/migrations/${file}`, (text) => db.exec(text));
            await db.query('INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1)', [file.slice(0, 14)]);
        }
        await consume('scripts/j1e-recovery-db-postflight.sql', (text) => db.exec(text));
        assert.deepEqual(await asService(() => one<Record<string, unknown>>(
            'SELECT public.recover_run_owned_j1e_completed_take_v1($1) AS r', ['b'.repeat(64)])),
        { status: 'HOLD_IDENTITY_UNPINNED' });
        assert.deepEqual(await row(), historical);
        assert.equal(await one<number>('SELECT count(*)::integer AS r FROM auth.users'), usersBefore);
    }, 60_000);

    it('is callable by service_role only', async () => {
        await wronglyPinned();
        await account();
        for (const role of ['authenticated', 'anon']) {
            await db.exec(`SET ROLE ${role}`);
            await assert.rejects(db.query('SELECT public.repin_run_owned_start_recovery_j7c_v1($1)', [WRONG]), /permission denied/);
            await db.exec('RESET ROLE');
        }
        assert.equal(await one<boolean>(`SELECT has_function_privilege('public', 'public.repin_run_owned_start_recovery_j7c_v1(text)',
            'EXECUTE') AS r`), false);
    }, 60_000);
});
