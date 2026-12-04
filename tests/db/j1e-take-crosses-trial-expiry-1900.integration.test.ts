// @vitest-environment node
// J1.e, the trial ends (nightly regression, Sam 2026-12-04): the PO's rule is that expiry is enforced at the NEXT
// sign-in, not during an existing session. So a take started while the trial is live, that crosses the expiry instant,
// must still finish and save; only the next sign-in is refused.
//
// The shipped #1863 server (20261114170000_payment_wall_product_access_1863.sql) closes access AT the expiry instant for
// every product RPC, the save included, so today that take is refused. This file records both sides on the real migration
// chain, offline (PGlite):
// - the expected behaviour as `it.fails`: it fails on the shipped server, which keeps this file green while the gap is
//   open, and turns red the day the server admits the in-session save, so the marker must then be removed. This is the
//   J1.e blocker, linked to #1900 (product access inside the persistence transaction);
// - today's refusal, as a plain baseline;
// - a baseline only: after expiry a new start is refused. It is NOT proof of the approved fresh-sign-in behaviour,
//   which needs a test that actually signs out and back in (Sam, 12-04).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];

describe('J1.e: a take that crosses the trial expiry (blocker linked to #1900)', () => {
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
    const expire = (uid: string) =>
        db.query("UPDATE public.user_profiles SET trial_expires_at=now()-interval '1 second' WHERE id=$1", [uid]);
    const sessions = async (uid: string) =>
        Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM public.sessions WHERE user_id=$1', [uid])).rows[0].n);
    const usage = (uid: string) => asUser(uid, async () =>
        (await db.query<{ r: { can_start: boolean; error?: string } }>('SELECT public.check_usage_limit() AS r')).rows[0].r);

    /** A fresh trial account with a take admitted while the trial is live; then the trial ends and Stop saves. */
    async function takeAcrossExpiry() {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `j1e-${uid}@example.test`]);
        const startedInTrial = await usage(uid);
        const lease = randomUUID();
        const admitted = await asUser(uid, async () => (await db.query<{ r: { acquired: boolean } }>(
            "SELECT public.acquire_recording_lease($1::uuid,'j1e-crosses-expiry',false) AS r", [lease])).rows[0].r);
        const before = await sessions(uid);
        await expire(uid);
        const saved = await asUser(uid, async () => (await db.query<{ r: Record<string, unknown> }>(
            "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic J1.e take', duration: 42, total_words: 0, lease_id: lease })])).rows[0].r);
        return { uid, startedInTrial, admitted, before, saved, after: await sessions(uid) };
    }

    it.fails('EXPECTED (PO: expiry at the next sign-in): the take started in trial finishes and saves after crossing expiry', async () => {
        const t = await takeAcrossExpiry();
        expect(t.startedInTrial).toMatchObject({ can_start: true });
        expect(t.admitted).toMatchObject({ acquired: true });
        expect(t.saved.error ?? null).toBeNull();
        expect(t.saved.new_session).toBeTruthy();
        expect(t.after).toBe(t.before + 1);
    });

    it('BASELINE (shipped #1863): the same save is refused at the expiry instant and stores nothing (the J1.e blocker)', async () => {
        const t = await takeAcrossExpiry();
        expect(t.startedInTrial).toMatchObject({ can_start: true });
        expect(t.admitted).toMatchObject({ acquired: true });
        expect(t.saved.new_session ?? null).toBeNull();
        expect(t.saved).toMatchObject({ usage_exceeded: true, error: 'trial_expired' });
        expect(t.after).toBe(t.before);
    });

    it('BASELINE only (not the fresh-sign-in proof): once expired, a new start is refused; control: allowed before expiry', async () => {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `j1e-next-${uid}@example.test`]);
        expect(await usage(uid)).toMatchObject({ can_start: true });
        await expire(uid);
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
    });
});
