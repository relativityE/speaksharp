// @vitest-environment node
//
// Acceptance criterion 20 — a person removes the saved transcript of ONE session.
//
// Every shipped migration over the minimal Supabase bootstrap; saves, removal and evaluation through the real RPCs as the
// signed-in role. Content-free: synthetic identifiers and text only.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'backend', 'supabase', 'migrations');
const HARNESS = readFileSync(resolve(process.cwd(), 'tests/db/repeat-practised-tip-real-save.integration.test.ts'), 'utf8');
const BOOTSTRAP = HARNESS.split('const SUPABASE_BOOTSTRAP = `')[1].split('`;')[0];
const TEXT = 'um today the synthetic plan has three parts [noise] and each part has one owner';
const REVIEW = JSON.stringify({ what_worked: 'synthetic praise', what_to_try_next: 'synthetic tip' });
const NEXT_ACTION = JSON.stringify({ reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'wpm', value: 130, comparator: 'within_target', templateVersion: 'rec_v1' });
const PAUSES = JSON.stringify({ transitionPauses: 2, extendedPauses: 1, longestPause: 2, silencePercentage: 10 });

let base: Promise<PGlite> | null = null;
let db: PGlite;
beforeEach(async () => {
    base ??= (async () => {
        const pg = new PGlite();
        await pg.exec(BOOTSTRAP);
        for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) await pg.exec(readFileSync(resolve(DIR, file), 'utf8'));
        return pg;
    })();
    db = (await (await base).clone()) as PGlite;
}, 120_000);
afterEach(async () => { await db.close(); });
afterAll(async () => { await (await base)?.close(); });

const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T;
async function asUser<T>(uid: string, run: () => Promise<T>): Promise<T> {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.exec('SET ROLE authenticated');
    try { return await run(); } finally { await db.exec('RESET ROLE'); }
}
async function signup(): Promise<string> {
    const uid = randomUUID();
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [uid, `remove-${uid}@example.test`]);
    await asUser(uid, () => db.query('SELECT * FROM public.set_practice_privacy_choices_v1(true, true, NULL)'));
    return uid;
}
async function start(uid: string): Promise<{ id: string; lease: string }> {
    const lease = randomUUID();
    return asUser(uid, async () => {
        await one(`SELECT public.acquire_recording_lease($1::uuid, 'remove', false) AS r`, [lease]);
        const made = await one<{ new_session: { id: string } }>(`SELECT public.create_session_and_update_usage($1::jsonb, 'private') AS r`,
            [JSON.stringify({ title: 'synthetic', duration: 0, total_words: 0, lease_id: lease, product: 'open_mic' })]);
        return { id: made.new_session.id, lease };
    });
}
/** A completed take with its text, an AI review and its short-lived check copy. */
async function savedTake(uid: string): Promise<string> {
    const { id, lease } = await start(uid);
    await asUser(uid, async () => {
        const saved = await one<{ success: boolean }>(
            `SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => 'completed', p_final_duration => 60, p_next_action => $2::jsonb,
                p_total_words => 120, p_clarity_score => 90, p_wpm => 130, p_filler_counts => '{"um":1}'::jsonb, p_pause_metrics => $3::jsonb,
                p_final_transcript => $4) AS r`, [id, NEXT_ACTION, PAUSES, TEXT]);
        expect(saved.success).toBe(true);
        await one(`SELECT public.release_recording_lease($1::uuid) AS r`, [lease]);
    });
    await db.query(`UPDATE public.sessions SET engine='private', engine_version='v4', model_name='synthetic', ai_suggestions=$2::jsonb WHERE id=$1`, [id, REVIEW]);
    await db.query(`INSERT INTO public.session_attribution_authority (session_id, user_id, engine_class, engine, engine_version, model_id, provider)
        VALUES ($1, $2, 'private', 'private', 'v4', 'synthetic', 'transformers-js-v4')`, [id, uid]);
    await db.query(`INSERT INTO public.coaching_review_evidence(session_id,user_id,request_id,attempt_id,run_id,provider,model,guard_decision,pre_guard,pre_guard_sha256)
        VALUES($1,$2,$3,$4,'1-1','synthetic','synthetic','kept',$5::jsonb,$6)`, [id, uid, randomUUID(), randomUUID(), REVIEW, 'a'.repeat(64)]);
    return id;
}
const remove = (uid: string, id: string | null) => asUser(uid, () => one<{ removed: boolean }>('SELECT public.remove_saved_transcript_v1($1::uuid) AS r', [id]));
const row = (id: string) => one<Record<string, unknown>>('SELECT to_jsonb(s) AS r FROM public.sessions s WHERE id = $1', [id]);
const MEASURED = ['status', 'duration', 'total_words', 'wpm', 'clarity_score', 'pause_metrics', 'filler_counts', 'next_action_signal', 'product', 'created_at', 'transcript_points'];
const measured = (r: Record<string, unknown>) => Object.fromEntries(MEASURED.map((key) => [key, r[key]]));

describe('remove the saved transcript of one session', () => {
    it('removes the text and everything written from it, keeps every measurement, and touches no other session', async () => {
        const uid = await signup();
        const id = await savedTake(uid);
        const before = await row(id);
        expect(before).toMatchObject({ transcript: TEXT, transcript_state: 'available' });
        const other = await signup();
        const theirs = await savedTake(other);

        expect(await remove(uid, id)).toMatchObject({ removed: true });
        const after = await row(id);
        expect(after).toMatchObject({ transcript: null, transcript_state: 'expired', ai_suggestions: null });
        expect(measured(after)).toEqual(measured(before));
        expect(await row(theirs)).toMatchObject({ transcript: TEXT, transcript_state: 'available' });
        for (const table of ['transcript_retention_tombstones', 'coaching_review_evidence']) {
            expect(await one<number>(`SELECT count(*)::int AS r FROM public.${table} WHERE session_id = $1`, [id])).toBe(0);
        }
        expect(await one<number>('SELECT count(*)::int AS r FROM public.transcript_retention_expiry_grants')).toBe(0);
        // No column of any owned row still holds the words.
        expect(JSON.stringify(after)).not.toContain('synthetic plan');
    });
    it('the session still counts toward Progress when it is first evaluated after the removal', async () => {
        const uid = await signup();
        const id = await savedTake(uid);
        const control = await signup();
        const kept = await savedTake(control);
        await remove(uid, id);
        await asUser(uid, () => one('SELECT public.record_progress_evaluation($1::uuid) AS r', [id]));
        await asUser(control, () => one('SELECT public.record_progress_evaluation($1::uuid) AS r', [kept]));
        const evaluation = (session: string) => one(`SELECT jsonb_build_object('eligible', eligible, 'why', exclusion_reasons, 'errors', error_marker_count, 'clarity', clarity_raw, 'cohort', cohort_key) AS r
            FROM public.session_progress_evaluations WHERE session_id = $1`, [session]);
        expect(await evaluation(id)).toMatchObject({ eligible: true, errors: 1 });
        expect(await evaluation(id)).toEqual(await evaluation(kept));
    });
    it('is permanent: neither the text nor a late AI review can come back, and the next take saves as usual', async () => {
        const uid = await signup();
        const id = await savedTake(uid);
        await remove(uid, id);
        // Even a privileged write cannot bring it back; the signed-in person's own write changes nothing either.
        await asUser(uid, () => db.query(`UPDATE public.sessions SET transcript = 'brought back' WHERE id = $1`, [id])).catch(() => undefined);
        await asUser(uid, async () => { await db.exec('RESET ROLE'); await db.query(`UPDATE public.sessions SET transcript = 'brought back' WHERE id = $1`, [id]); });
        expect(await row(id)).toMatchObject({ transcript: null, transcript_state: 'expired' });
        await expect(db.query(`UPDATE public.sessions SET ai_suggestions = $2::jsonb WHERE id = $1`, [id, REVIEW])).rejects.toMatchObject({ code: '23514' });
        const next = await savedTake(uid);
        expect(await row(next)).toMatchObject({ transcript: TEXT, transcript_state: 'available' });
    });
    it('pressing it again is safe', async () => {
        const uid = await signup();
        const id = await savedTake(uid);
        expect(await remove(uid, id)).toMatchObject({ removed: true });
        expect(await remove(uid, id)).toMatchObject({ removed: false });
    });
    it('refuses another person\u2019s session exactly like one that does not exist, and removes nothing', async () => {
        const owner = await signup();
        const id = await savedTake(owner);
        const stranger = await signup();
        const messages = [];
        for (const target of [id, randomUUID()]) messages.push(await remove(stranger, target).catch((e: Error & { code: string }) => `${e.code} ${e.message}`));
        expect(messages[0]).toBe('42501 session not found for this user');
        expect(messages[1]).toBe(messages[0]);
        expect(await row(id)).toMatchObject({ transcript: TEXT, transcript_state: 'available' });
    });
    it('refuses a take that is still recording, a missing id, and everyone who is not signed in', async () => {
        const uid = await signup();
        const { id } = await start(uid);
        await expect(remove(uid, id)).rejects.toMatchObject({ code: '55000' });
        await expect(remove(uid, null)).rejects.toMatchObject({ code: '22004' });
        for (const role of ['anon', 'service_role']) {
            await db.exec(`SET ROLE ${role}`);
            await expect(db.query('SELECT public.remove_saved_transcript_v1($1::uuid)', [id])).rejects.toMatchObject({ code: '42501' });
            await db.exec('RESET ROLE');
        }
    });
    it('a member whose access has ended can still remove their own text', async () => {
        const uid = await signup();
        const id = await savedTake(uid);
        await db.query(`UPDATE public.user_profiles SET trial_expires_at = now() - interval '1 day' WHERE id = $1`, [uid]);
        expect(await asUser(uid, () => one<number>('SELECT count(*)::int AS r FROM public.sessions WHERE id = $1', [id]))).toBe(0);
        expect(await remove(uid, id)).toMatchObject({ removed: true });
        expect(await row(id)).toMatchObject({ transcript: null });
    });
});
