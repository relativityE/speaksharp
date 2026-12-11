// @vitest-environment node
// #2079 (follow-up to #1900 / J1.e): a take that reaches the 600 s cap with no row yet is saved by Stop's at-cap create.
// That create recorded no lease, so after the trial's end #1900 could not recognise the take that crossed it, and the save
// was refused as trial_expired. 20261205160000 records the take's own lease on that row. This file proves, on the real
// migration chain, offline (PGlite):
// - the fix: Stop's at-cap create after expiry, under the lease acquired in trial, saves one completed row that carries
//   the lease, and binds and settles that lease's save obligation (#1643);
// - the negative controls: a lease acquired after expiry, a forged lease, another account's lease, a lease another row
//   already carries, and a paid account that lapses mid-take are all still refused after expiry, record no lease and leave
//   the lease's save obligation as it was;
// - nothing else moves: before expiry the same creates save as they did (the forged lease records nothing), and a
//   save-only Retry Save still records no lease and takes no slot;
// - the upgrade over #1900 with takes in flight: a lease live when this migration installs keeps its start past release (a
//   late row saves once, an already-saved take answers its replay), and an obligation whose lease was already released has
//   no trustworthy start and gains no admission.
// Timing is deterministic: the trial is ended strictly after the admission (a real wait, then expiry 1 ms in the past).
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const NEXT_ACTION = JSON.stringify({
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
    value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1',
});
type Json = Record<string, unknown>;
const CANDIDATE = 'backend/supabase/migrations/20261205160000_at_cap_save_keeps_take_lease_2079.sql';
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
/** The #2079 migration bytes as executed (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS witness). */
const consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string }[] = [];

describe("#2079: Stop's at-cap save keeps the take's lease", () => {
    let db: PGlite;
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) {
            const bytes = readFileSync(resolve(DIR, file));
            await db.exec(bytes.toString('utf8'));
            if (`backend/supabase/migrations/${file}` === CANDIDATE) {
                const beforeSha256 = sha256(bytes);
                const afterSha256 = sha256(readFileSync(resolve(process.cwd(), CANDIDATE)));
                if (afterSha256 !== beforeSha256) throw new Error('candidate migration changed while it was being applied');
                consumed.push({ file: CANDIDATE, sha256: beforeSha256, beforeSha256, afterSha256 });
            }
        }
        // Setup guard: the candidate migration was applied exactly once (a throw here fails every case below).
        if (consumed.length !== 1) throw new Error(`candidate migration consumed ${consumed.length} times, expected once`);
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
    }, 120_000);
    afterAll(async () => {
        await db?.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
            phaseId: binding.phaseId, bindingSha256: sha256(JSON.stringify(binding)),
            consumer: 'tests/db/at-cap-save-keeps-take-lease-2079.integration.test.ts', consumed }));
    });

    async function asUser<T>(uid: string, work: () => Promise<T>): Promise<T> {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.role','authenticated',false)");
        await db.exec('SET ROLE authenticated');
        try { return await work(); } finally { await db.exec('RESET ROLE'); }
    }
    const one = async (uid: string, sql: string, params: unknown[] = []) =>
        asUser(uid, async () => (await db.query<{ r: Json }>(sql, params)).rows[0].r);
    const expire = async (uid: string) => {
        await wait(25);
        await db.query("UPDATE public.user_profiles SET trial_expires_at=now()-interval '1 millisecond' WHERE id=$1", [uid]);
    };
    const sessions = async (uid: string) =>
        Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM public.sessions WHERE user_id=$1', [uid])).rows[0].n);
    /** Usage charged to the account: the seconds its usage checkpoints count. */
    const counted = async (uid: string) => Number((await db.query<{ s: string }>(
        'SELECT COALESCE(sum(incremental_seconds),0) AS s FROM public.usage_checkpoints WHERE user_id=$1', [uid])).rows[0].s);
    const row = async (id: string) => (await db.query<Json>(
        'SELECT status, status_reason, duration, lease_id, recording_fenced_reason FROM public.sessions WHERE id=$1', [id])).rows[0];
    /** The lease's save obligation (#1643), read as the owner; null when there is none. */
    const obligation = async (uid: string, lease: string) => (await db.query<Json>(
        'SELECT session_id, phase FROM public.account_save_obligations WHERE user_id=$1 AND lease_id=$2', [uid, lease])).rows[0] ?? null;
    const usage = (uid: string) => one(uid, 'SELECT public.check_usage_limit() AS r');
    const account = async (tag: string) => {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `c2079-${tag}-${uid}@example.test`]);
        await asUser(uid, () => db.query('SELECT public.set_practice_privacy_choices_v1(true,false,NULL)'));
        return uid;
    };
    const acquire = (uid: string, lease: string) =>
        one(uid, "SELECT public.acquire_recording_lease($1::uuid,'c2079-take',false) AS r", [lease]);
    /** Stop's create, as the client sends it: the take's duration and transcript, and the lease it holds. */
    const stopCreate = (uid: string, lease: string | null, duration = 600) =>
        one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic #2079 take', duration, total_words: 0, transcript: 'synthetic #2079 words',
                ...(lease ? { lease_id: lease } : {}) })]);
    const TRIAL_EXPIRED = { new_session: null, usage_exceeded: true, error: 'trial_expired' };

    /** A fresh trial account with its take's lease acquired while the trial is live. */
    async function admittedLease(tag: string) {
        const uid = await account(tag);
        expect(await usage(uid)).toMatchObject({ can_start: true });
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        return { uid, lease };
    }

    it("the fix: Stop's at-cap create after expiry, under the lease acquired in trial, saves the take with its lease", async () => {
        const { uid, lease } = await admittedLease('fix');
        expect(await obligation(uid, lease)).toEqual({ session_id: null, phase: 'admitted' });
        await expire(uid);
        const saved = await stopCreate(uid, lease);
        expect(saved.error ?? null).toBeNull();
        expect(saved).toMatchObject({ usage_exceeded: false, at_cap: true });
        const id = (saved.new_session as { id: string }).id;
        expect(await row(id)).toEqual({ status: 'completed', status_reason: 'technical_duration_cap', duration: 600,
            lease_id: lease, recording_fenced_reason: null });
        // One saved row and one usage charge: the take is saved once and its 600 s are counted once.
        expect(await sessions(uid)).toBe(1);
        expect(await counted(uid)).toBe(600);
        // The take's own save obligation is the one this row settles; no second identity is opened for it.
        expect(await obligation(uid, lease)).toEqual({ session_id: id, phase: 'completed' });
        expect(await obligation(uid, id)).toBeNull();
        // It is the one take: a new start is still refused, and the lease still releases.
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
        expect(await one(uid, 'SELECT public.release_recording_lease($1) AS r', [lease])).toEqual({ released: true });
    });

    it('control before expiry: the at-cap create records the lease and saves exactly as before', async () => {
        const { uid, lease } = await admittedLease('in-trial');
        const saved = await stopCreate(uid, lease);
        expect(saved.error ?? null).toBeNull();
        const id = (saved.new_session as { id: string }).id;
        expect(await row(id)).toMatchObject({ status: 'completed', duration: 600, lease_id: lease });
        expect(await sessions(uid)).toBe(1);
        expect(await counted(uid)).toBe(600);
        expect(await obligation(uid, lease)).toEqual({ session_id: id, phase: 'completed' });
    });

    it('refused: a lease acquired after expiry (no take was live at the instant); its obligation stays open', async () => {
        const uid = await account('lease-after');
        await expire(uid);
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        const before = await sessions(uid);
        expect(await stopCreate(uid, lease)).toMatchObject(TRIAL_EXPIRED);
        expect(await sessions(uid)).toBe(before);
        // The refused save undid its binding: the lease's obligation is exactly as acquire left it.
        expect(await obligation(uid, lease)).toEqual({ session_id: null, phase: 'admitted' });
        const usageRows = await db.query('SELECT 1 FROM public.usage_checkpoints WHERE user_id=$1', [uid]);
        expect(usageRows.rows).toEqual([]);
    });

    it('refused: a forged lease, and another account\'s lease, record nothing and are refused after expiry', async () => {
        const { uid, lease } = await admittedLease('forged');
        const other = await admittedLease('other-account');
        await expire(uid);
        const before = await sessions(uid);
        expect(await stopCreate(uid, randomUUID())).toMatchObject(TRIAL_EXPIRED);
        expect(await stopCreate(uid, other.lease)).toMatchObject(TRIAL_EXPIRED);
        // A malformed lease is ignored, as the at-cap create always ignored it, and refused the same way.
        expect(await stopCreate(uid, 'not-a-uuid')).toMatchObject(TRIAL_EXPIRED);
        expect(await sessions(uid)).toBe(before);
        expect(await obligation(uid, lease)).toEqual({ session_id: null, phase: 'admitted' });
        expect(await obligation(other.uid, other.lease)).toEqual({ session_id: null, phase: 'admitted' });
        // Before expiry a forged lease saves as it always did, with no lease recorded.
        const live = await admittedLease('forged-in-trial');
        const saved = await stopCreate(live.uid, randomUUID());
        expect(saved.error ?? null).toBeNull();
        expect(await row((saved.new_session as { id: string }).id)).toMatchObject({ status: 'completed', lease_id: null });
        expect(await obligation(live.uid, live.lease)).toEqual({ session_id: null, phase: 'admitted' });
    });

    it('refused: a lease another row already carries (Start\'s row exists) is not recorded twice; the take still completes', async () => {
        const { uid, lease } = await admittedLease('second-row');
        const started = await one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic #2079 start', duration: 0, total_words: 0, lease_id: lease })]);
        expect(started.error ?? null).toBeNull();
        const session = (started.new_session as { id: string }).id;
        await expire(uid);
        const before = await sessions(uid);
        // Not "recording save identity already bound": the at-cap create records no lease, so it is refused as before.
        expect(await stopCreate(uid, lease)).toMatchObject(TRIAL_EXPIRED);
        expect(await sessions(uid)).toBe(before);
        expect(await obligation(uid, lease)).toEqual({ session_id: session, phase: 'admitted' });
        const done = await one(uid, `SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => 'completed',
            p_final_duration => 42, p_next_action => $2::jsonb, p_total_words => 120, p_clarity_score => 80, p_wpm => 130,
            p_filler_counts => '{}'::jsonb, p_final_transcript => 'synthetic #2079 words') AS r`, [session, NEXT_ACTION]);
        expect(done).toMatchObject({ success: true });
    });

    it('refused: a paid account that lapses mid-take (trial expiry only, a paid account has no exception)', async () => {
        const uid = await account('paid-lapse');
        await db.query(`UPDATE public.user_profiles SET trial_expires_at=now()-interval '40 days', subscription_status='pro',
            stripe_subscription_id='sub_synthetic_c2079_'||id::text WHERE id=$1`, [uid]);
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        await db.query("UPDATE public.user_profiles SET subscription_status='free', stripe_subscription_id=NULL WHERE id=$1", [uid]);
        expect(await stopCreate(uid, lease)).toMatchObject(TRIAL_EXPIRED);
        expect(await sessions(uid)).toBe(0);
        expect(await obligation(uid, lease)).toEqual({ session_id: null, phase: 'admitted' });
    });

    it('unchanged: a take under the cap and a save-only Retry Save record what they did before', async () => {
        const { uid, lease } = await admittedLease('unchanged');
        // A save-only Retry Save never records a lease and never takes a slot, even when it carries one.
        const retry = await one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private',$2::uuid) AS r",
            [JSON.stringify({ title: 'synthetic #2079 retry', duration: 600, total_words: 0, save_only: true, lease_id: lease }), randomUUID()]);
        expect(retry.error ?? null).toBeNull();
        expect(await row((retry.new_session as { id: string }).id)).toMatchObject({
            status: 'active', lease_id: null, recording_fenced_reason: 'save_only' });
        expect(await obligation(uid, lease)).toEqual({ session_id: null, phase: 'admitted' });
        // Stop's late create under the cap is a take: it still needs the live lease, and records it, as before.
        const take = await stopCreate(uid, lease, 42);
        expect(take.error ?? null).toBeNull();
        expect(await row((take.new_session as { id: string }).id)).toMatchObject({ status: 'active', duration: 42, lease_id: lease });
    });
});

// Sam's pre-merge upgrade controls (#2080 over #2077): the chain is installed up to #1900 (20261205030000), takes are left in
// flight, and only then is 20261205160000 applied, as production will apply it. A lease that is live when the migration
// installs keeps its start past release; an obligation whose lease was already released has no trustworthy start and gains
// no admission. These fixtures are built before the candidate exists, so its bytes are not this file's witness (above).
describe('#2079 installed over #1900 with takes in flight (upgrade controls)', () => {
    let db: PGlite;
    const fixtures: Record<string, { uid: string; lease: string; session?: string }> = {};
    /** What #1900 alone answered while the fixtures were built, before the candidate existed. */
    const onBase: Record<string, Json> = {};
    async function asUser<T>(uid: string, work: () => Promise<T>): Promise<T> {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.role','authenticated',false)");
        await db.exec('SET ROLE authenticated');
        try { return await work(); } finally { await db.exec('RESET ROLE'); }
    }
    const one = async (uid: string, sql: string, params: unknown[] = []) =>
        asUser(uid, async () => (await db.query<{ r: Json }>(sql, params)).rows[0].r);
    const expire = async (uid: string) => {
        await wait(25);
        await db.query("UPDATE public.user_profiles SET trial_expires_at=now()-interval '1 millisecond' WHERE id=$1", [uid]);
    };
    const counted = async (uid: string) => Number((await db.query<{ s: string }>(
        'SELECT COALESCE(sum(incremental_seconds),0) AS s FROM public.usage_checkpoints WHERE user_id=$1', [uid])).rows[0].s);
    const rows = async (uid: string) => (await db.query<Json>(
        'SELECT status, duration, total_words FROM public.sessions WHERE user_id=$1 ORDER BY created_at', [uid])).rows;
    const keptStart = async (uid: string, lease: string) => (await db.query<{ k: string | null }>(
        'SELECT lease_started_at::text AS k FROM public.account_save_obligations WHERE user_id=$1 AND lease_id=$2', [uid, lease])).rows[0]?.k ?? null;
    const account = async (tag: string) => {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `u2079-${tag}-${uid}@example.test`]);
        await asUser(uid, () => db.query('SELECT public.set_practice_privacy_choices_v1(true,false,NULL)'));
        expect(await one(uid, 'SELECT public.check_usage_limit() AS r')).toMatchObject({ can_start: true });
        return uid;
    };
    const acquire = (uid: string, lease: string) =>
        one(uid, "SELECT public.acquire_recording_lease($1::uuid,'u2079-take',false) AS r", [lease]);
    const lateCreate = async (uid: string, lease: string) => {
        const r = await one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic #2079 upgrade take', duration: 42, total_words: 0, lease_id: lease })]);
        expect(r.error ?? null).toBeNull();
        return (r.new_session as { id: string }).id;
    };
    const release = (uid: string, lease: string) => one(uid, 'SELECT public.release_recording_lease($1) AS r', [lease]);
    const complete = (uid: string, session: string) =>
        one(uid, `SELECT public.complete_session_v2(
                 p_session_id => $1::uuid, p_status => 'completed', p_final_duration => 42, p_next_action => $2::jsonb,
                 p_total_words => 120, p_clarity_score => 80, p_wpm => 130, p_filler_counts => '{}'::jsonb,
                 p_final_transcript => 'synthetic #2079 words') AS r`, [session, NEXT_ACTION]);
    /** A lease acquired in trial, then the trial ends; with `late`, Stop's create lands after expiry (admitted by #1900). */
    async function inFlight(tag: string, late: boolean) {
        const uid = await account(tag), lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        await expire(uid);
        return { uid, lease, ...(late ? { session: await lateCreate(uid, lease) } : {}) };
    }

    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        const files = readdirSync(DIR).filter(isProductReplayMigration).sort();
        const at = files.indexOf(CANDIDATE.split('/').at(-1)!);
        if (at < 0 || !files[at - 1]?.startsWith('20261205030000_')) throw new Error('the candidate does not directly follow #1900');
        for (const file of files.slice(0, at)) await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');

        // On #1900 alone. A1: lease live, no row yet. A2: lease live, Stop's late row. A3: lease live, late row already saved.
        fixtures.A1 = await inFlight('a1', false);
        fixtures.A2 = await inFlight('a2', true);
        fixtures.A3 = await inFlight('a3', true);
        onBase.A3save = await complete(fixtures.A3.uid, fixtures.A3.session!);
        // B1: late row, lease released before the upgrade, not saved: #1900 already refuses its save (the review finding).
        fixtures.B1 = await inFlight('b1', true);
        onBase.B1release = await release(fixtures.B1.uid, fixtures.B1.lease);
        onBase.B1save = await complete(fixtures.B1.uid, fixtures.B1.session!);
        // B2: late row saved, then lease released, before the upgrade: #1900 refuses its replay.
        fixtures.B2 = await inFlight('b2', true);
        onBase.B2save = await complete(fixtures.B2.uid, fixtures.B2.session!);
        onBase.B2release = await release(fixtures.B2.uid, fixtures.B2.lease);
        onBase.B2replay = await complete(fixtures.B2.uid, fixtures.B2.session!);

        await db.exec(readFileSync(resolve(process.cwd(), CANDIDATE), 'utf8'));
        for (const file of files.slice(at + 1)) await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
    }, 120_000);
    afterAll(async () => { await db?.close(); });

    it('before the upgrade, on #1900 alone: the saved take saved, and a released lease refused both the save and the replay', () => {
        expect(onBase.A3save).toMatchObject({ success: true, idempotent: false });
        expect(onBase.B1release).toMatchObject({ released: true });
        expect(onBase.B1save).toMatchObject({ success: false, error: 'trial_expired' });
        expect(onBase.B2save).toMatchObject({ success: true });
        expect(onBase.B2release).toMatchObject({ released: true });
        expect(onBase.B2replay).toMatchObject({ success: false, error: 'trial_expired' });
    });

    it('a lease live at the upgrade keeps its start: the take saves once after release and its replay is idempotent', async () => {
        const { uid, lease } = fixtures.A1;
        expect(await keptStart(uid, lease)).not.toBeNull();
        const session = await lateCreate(uid, lease);
        expect(await release(uid, lease)).toMatchObject({ released: true });
        expect(await complete(uid, session)).toMatchObject({ success: true, idempotent: false, final_status: 'completed' });
        expect(await complete(uid, session)).toMatchObject({ success: true, idempotent: true });
        expect(await rows(uid)).toEqual([{ status: 'completed', duration: 42, total_words: 120 }]);
        expect(await counted(uid)).toBe(42);
    });

    it("a late row whose lease is live at the upgrade saves once after release; one saved row, one usage charge", async () => {
        const { uid, lease, session } = fixtures.A2;
        expect(await keptStart(uid, lease)).not.toBeNull();
        expect(await release(uid, lease)).toMatchObject({ released: true });
        expect(await complete(uid, session!)).toMatchObject({ success: true, idempotent: false, final_status: 'completed' });
        expect(await complete(uid, session!)).toMatchObject({ success: true, idempotent: true });
        expect(await rows(uid)).toEqual([{ status: 'completed', duration: 42, total_words: 120 }]);
        expect(await counted(uid)).toBe(42);
    });

    it('a take already saved before the upgrade, lease still live, answers its replay after release', async () => {
        const { uid, lease, session } = fixtures.A3;
        expect(await keptStart(uid, lease)).not.toBeNull();
        expect(await release(uid, lease)).toMatchObject({ released: true });
        expect(await complete(uid, session!)).toMatchObject({ success: true, idempotent: true });
        expect(await rows(uid)).toEqual([{ status: 'completed', duration: 42, total_words: 120 }]);
        expect(await counted(uid)).toBe(42);
    });

    it('refused: an obligation whose lease was released before the upgrade has no trustworthy start and gains no admission', async () => {
        const { uid, lease, session } = fixtures.B1;
        expect(await keptStart(uid, lease)).toBeNull();
        expect(await complete(uid, session!)).toMatchObject({ success: false, error: 'trial_expired' });
        // Acquiring it again after expiry gives it a start after the trial's end: still refused, live or released.
        const again = await acquire(uid, lease);
        expect(await complete(uid, session!)).toMatchObject({ success: false, error: 'trial_expired' });
        if ((again as { acquired?: boolean }).acquired) await release(uid, lease);
        expect(await complete(uid, session!)).toMatchObject({ success: false, error: 'trial_expired' });
        expect(await rows(uid)).toEqual([{ status: 'active', duration: 42, total_words: 0 }]);
        expect(await counted(uid)).toBe(42);
    });

    it('refused: a saved take whose lease was released before the upgrade stays as #1900 left it', async () => {
        const { uid, lease, session } = fixtures.B2;
        expect(await keptStart(uid, lease)).toBeNull();
        expect(await complete(uid, session!)).toMatchObject({ success: false, error: 'trial_expired' });
        expect(await rows(uid)).toEqual([{ status: 'completed', duration: 42, total_words: 120 }]);
        expect(await counted(uid)).toBe(42);
    });
});
