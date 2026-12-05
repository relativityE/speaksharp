// @vitest-environment node
// J1.e, the trial ends (nightly regression, Sam 2026-12-04): the PO's rule is that expiry is enforced at the NEXT
// sign-in, not during an existing session. So a take started while the trial is live, that crosses the expiry instant,
// must still finish and save; only the next sign-in is refused (Sam's queue, 2026-12-05: "Let a take started before
// expiry finish and save; enforce expiry at the next sign-in").
//
// The shipped #1863 server closed every write AT the expiry instant, the take's own heartbeat and save included, so this
// take was lost. 20261205030000 (#1900) admits exactly that one take and nothing else. This file proves both sides on the
// real migration chain, offline (PGlite):
// - the take saves: Stop's late create (Sam's flow), and the ordinary take's heartbeats and completion, after expiry;
// - everything else stays refused at the instant: a new start, a lease acquired after expiry, a second row under the
//   admitted lease, a lease acquired more than an hour before expiry, a paid account that lapses mid-take, and every
//   #1863-guarded product read.
// Timing is deterministic: the trial is ended strictly after the admission (a real wait, then expiry 1 ms in the past),
// never by a 1-second backdate that a slow runner could cross.
// The fresh-sign-in behaviour is NOT proven here; it needs a test that actually signs out and back in (Sam, 12-04).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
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

describe('J1.e: a take that crosses the trial expiry (#1900)', () => {
    let db: PGlite;
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        for (const file of readdirSync(DIR).filter((f) => /^\d{8,14}_.+\.sql$/.test(f)).sort()) {
            await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
        }
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
    }, 120_000);
    afterAll(async () => { await db?.close(); });

    async function asUser<T>(uid: string, work: () => Promise<T>): Promise<T> {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.role','authenticated',false)");
        await db.exec('SET ROLE authenticated');
        try { return await work(); } finally { await db.exec('RESET ROLE'); }
    }
    const one = async (uid: string, sql: string, params: unknown[] = []) =>
        asUser(uid, async () => (await db.query<{ r: Json }>(sql, params)).rows[0].r);
    const refusal = async (uid: string, sql: string, params: unknown[] = []) => {
        try { await one(uid, sql, params); return 'ok'; } catch (e) { return (e as Error).message; }
    };
    /** Ends the trial strictly after everything already admitted: a real wait, then expiry 1 ms in the past. */
    const expire = async (uid: string) => {
        await wait(25);
        await db.query("UPDATE public.user_profiles SET trial_expires_at=now()-interval '1 millisecond' WHERE id=$1", [uid]);
    };
    const sessions = async (uid: string) =>
        Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM public.sessions WHERE user_id=$1', [uid])).rows[0].n);
    const row = async (id: string) => (await db.query<{ status: string; duration: number; transcript: string | null; lease_id: string }>(
        'SELECT status, duration, transcript, lease_id FROM public.sessions WHERE id=$1', [id])).rows[0];
    const usage = (uid: string) => one(uid, 'SELECT public.check_usage_limit() AS r');
    const account = async (tag: string) => {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `j1e-${tag}-${uid}@example.test`]);
        return uid;
    };
    const acquire = (uid: string, lease: string) =>
        one(uid, "SELECT public.acquire_recording_lease($1::uuid,'j1e-take',false) AS r", [lease]);
    const create = (uid: string, lease: string | null, duration: number) =>
        one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic J1.e take', duration, total_words: 0, ...(lease ? { lease_id: lease } : {}) })]);
    const heartbeat = (uid: string, session: string, seconds: number) =>
        one(uid, 'SELECT public.heartbeat_session($1::uuid,$2) AS r', [session, seconds]);
    const complete = (uid: string, session: string, status = 'completed') =>
        one(uid, `SELECT public.complete_session_v2(
                 p_session_id => $1::uuid, p_status => $2, p_final_duration => 42, p_next_action => $3::jsonb,
                 p_total_words => 120, p_clarity_score => 80, p_wpm => 130, p_filler_counts => '{}'::jsonb,
                 p_final_transcript => CASE WHEN $2 = 'completed' THEN 'synthetic J1.e words' END) AS r`,
        [session, status, NEXT_ACTION]);

    /** A fresh trial account (opted in to saving) with its take's lease acquired while the trial is live. */
    async function admittedLease(tag: string) {
        const uid = await account(tag);
        await asUser(uid, () => db.query('SELECT public.set_practice_privacy_choices_v1(true,false,NULL)'));
        expect(await usage(uid)).toMatchObject({ can_start: true });
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        return { uid, lease };
    }
    /** The ordinary take: lease and row written at Start, while the trial is live. */
    async function startedTake(tag: string) {
        const { uid, lease } = await admittedLease(tag);
        const created = await create(uid, lease, 0);
        expect(created.error ?? null).toBeNull();
        return { uid, lease, session: (created.new_session as { id: string }).id };
    }

    it("Sam's flow: Stop's create after expiry, under the lease admitted in trial, saves exactly one session", async () => {
        const { uid, lease } = await admittedLease('late-create');
        const before = await sessions(uid);
        await expire(uid);
        const saved = await create(uid, lease, 42);
        expect(saved.error ?? null).toBeNull();
        expect(saved).toMatchObject({ usage_exceeded: false });
        const id = (saved.new_session as { id: string }).id;
        expect(await sessions(uid)).toBe(before + 1);
        expect(await row(id)).toMatchObject({ lease_id: lease, duration: 42 });
        // It is the one take: a new start is still refused, and the lease still releases.
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
        expect(await refusal(uid, 'SELECT public.release_recording_lease($1) AS r', [lease])).toBe('ok');
    });

    it('the ordinary take started in trial keeps billing, then completes with its words after expiry', async () => {
        const { uid, lease, session } = await startedTake('ordinary');
        await expire(uid);
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
        // The heartbeat is billed; it reports the account's real tier, and the client never reads that field.
        expect(await heartbeat(uid, session, 30)).toMatchObject({ success: true, accepted_seconds: 30, duration: 30, subscription_status: 'free' });
        expect(await complete(uid, session)).toMatchObject({ success: true });
        expect(await row(session)).toEqual({ status: 'completed', duration: 42, transcript: 'synthetic J1.e words', lease_id: lease });
        expect(await refusal(uid, 'SELECT public.release_recording_lease($1) AS r', [lease])).toBe('ok');
        // The saved take is not a way back in: saved work and every guarded product read stay behind the wall.
        expect(await asUser(uid, async () => (await db.query('SELECT id FROM public.sessions WHERE user_id=$1', [uid])).rows)).toEqual([]);
        expect(await refusal(uid, 'SELECT public.get_analytics_summary($1) AS r', [uid])).toMatch(/payment_required/);
        expect(await refusal(uid, 'SELECT public.get_session_engine_class_v1($1) AS r', [session])).toMatch(/payment_required/);
        expect(await refusal(uid, 'SELECT public.consume_ai_suggestion_quota(3) AS r')).toMatch(/payment_required/);
    });

    it('the take may also end without saving after expiry (failed), and is billed nothing more', async () => {
        const { uid, session } = await startedTake('ends-failed');
        await expire(uid);
        expect(await complete(uid, session, 'failed')).toMatchObject({ success: true });
        expect(await row(session)).toMatchObject({ status: 'failed', transcript: null });
        expect(await heartbeat(uid, session, 30)).toMatchObject({ success: false, error: 'session_not_active' });
    });

    it('refused: a take whose lease is acquired after expiry (no take was live at the instant)', async () => {
        const uid = await account('lease-after');
        await expire(uid);
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true }); // the lease itself is not the product
        const before = await sessions(uid);
        expect(await create(uid, lease, 42)).toMatchObject({ new_session: null, usage_exceeded: true, error: 'trial_expired' });
        expect(await sessions(uid)).toBe(before);
    });

    it('refused: an old client with no lease after expiry, and a second row under the admitted lease', async () => {
        const { uid, lease, session } = await startedTake('second-row');
        await expire(uid);
        const before = await sessions(uid);
        expect(await create(uid, null, 0)).toMatchObject({ new_session: null, error: expect.stringMatching(/trial_expired|max_concurrent_sessions_reached/) });
        // One take per lease is already the save identity (#1643): the second row is refused before any billing.
        expect(await refusal(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic J1.e second row', duration: 42, total_words: 0, lease_id: lease })]))
            .toMatch(/recording save identity already bound/);
        expect(await sessions(uid)).toBe(before);
        // The admitted take itself is untouched by the refused attempts and still completes.
        expect(await complete(uid, session)).toMatchObject({ success: true });
    });

    // Superuser fixture only: the take began this many minutes before the instant (the lease is not client-writable).
    const saveAfterLeaseAged = async (minutes: number) => {
        const { uid, lease } = await admittedLease(`age-${minutes}`);
        await db.query(`UPDATE public.active_recording_lease SET started_at=now()-interval '${minutes} minutes' WHERE user_id=$1`, [uid]);
        await expire(uid);
        return create(uid, lease, 42);
    };

    it('bounded to the hour before expiry: a lease 59 minutes old admits', async () => {
        expect((await saveAfterLeaseAged(59)).error ?? null).toBeNull();
    });

    it('bounded to the hour before expiry: a lease 61 minutes old is refused', async () => {
        expect(await saveAfterLeaseAged(61)).toMatchObject({ new_session: null, usage_exceeded: true, error: 'trial_expired' });
    });

    it('trial expiry only: a paid account that lapses mid-take is refused at heartbeat and at save', async () => {
        const uid = await account('paid-lapse');
        await asUser(uid, () => db.query('SELECT public.set_practice_privacy_choices_v1(true,false,NULL)'));
        // The trial ended long ago; the account is paid, starts a take, then the subscription lapses.
        await db.query(`UPDATE public.user_profiles SET trial_expires_at=now()-interval '40 days', subscription_status='pro',
            stripe_subscription_id='sub_synthetic_j1e_'||id::text WHERE id=$1`, [uid]);
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        const created = await create(uid, lease, 0);
        expect(created.error ?? null).toBeNull();
        const session = (created.new_session as { id: string }).id;
        await db.query("UPDATE public.user_profiles SET subscription_status='free', stripe_subscription_id=NULL WHERE id=$1", [uid]);
        expect(await heartbeat(uid, session, 30)).toMatchObject({ success: false, error: 'trial_expired' });
        expect(await complete(uid, session)).toMatchObject({ success: false, error: 'trial_expired' });
        expect(await row(session)).toMatchObject({ status: 'active', duration: 0, transcript: null });
    });

    it('BASELINE only (not the fresh-sign-in proof): once expired, a new start is refused; control: allowed before expiry', async () => {
        const uid = await account('next');
        expect(await usage(uid)).toMatchObject({ can_start: true });
        await expire(uid);
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
    });
});
