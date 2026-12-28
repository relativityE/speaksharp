/**
 * Open Mic transcript points (migration 20261227180000): who may save the three levels, on which take, and what survives expiry.
 * Full checked-in chain in PGlite, called as the coaching service role.
 */
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CANDIDATE = '20261227180000_transcript_points.sql';
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const POINTS = { version: 'transcript_points_v1', main_idea: 'clear', support: 'partly', ending: 'missing' };
const COACHING = { version: 'gemini_coaching_v1', what_worked: 'You opened with the checklist.', what_to_try_next: 'Close on the next step.' };

describe('Open Mic transcript points are saved once, on the right take, by the coaching service only (20261227180000)', () => {
    let db: PGlite;
    let old: string;
    const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const consumed: Array<{ file: string; sha256: string; beforeSha256: string; afterSha256: string }> = [];

    it('gives up quickly on a busy table, inside its own transaction and before it touches anything', () => {
        const statements = readFileSync(resolve(DIR, CANDIDATE), 'utf8').split('\n').filter((l) => l.trim() !== '' && !l.startsWith('--'));
        expect(statements.slice(0, 3)).toEqual(['BEGIN;', "SET LOCAL lock_timeout = '3s';", "SET LOCAL statement_timeout = '10s';"]);
        expect(statements[statements.length - 1]).toBe('COMMIT;');
    });

    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        await db.exec('ALTER ROLE service_role BYPASSRLS'); // as hosted: only the guard, not row security, can stop the service key
        const files = readdirSync(DIR).filter(isProductReplayMigration).sort();
        if (!files.includes(CANDIDATE)) throw new Error(`${CANDIDATE} is not in the checked-in chain`);
        for (const file of files) {
            const bytes = readFileSync(resolve(DIR, file));
            if (file === CANDIDATE) old = (await take()).session; // saved and coached before this change
            await db.exec(bytes.toString('utf8'));
            if (file === CANDIDATE) {
                const beforeSha256 = sha256(bytes);
                const afterSha256 = sha256(readFileSync(resolve(DIR, file)));
                if (afterSha256 !== beforeSha256) throw new Error('migration bytes changed during execution');
                consumed.push({ file: `backend/supabase/migrations/${CANDIDATE}`, sha256: beforeSha256, beforeSha256, afterSha256 });
            }
        }
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated'); // hosted default, read by the sessions row security
        await db.query('SELECT public.activate_transcript_retention_newest_one()');
    }, 180_000);
    afterAll(async () => {
        await db?.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
            bindingSha256: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
            consumer: 'tests/db/transcript-points.integration.test.ts', consumed }));
    });

    async function asRole<T>(role: string, uid: string, work: () => Promise<T>): Promise<T> {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.role',$1,false)", [role]);
        await db.exec(`SET ROLE ${role}`);
        try { return await work(); } finally { await db.exec('RESET ROLE'); }
    }

    /** One person who allowed transcript saving and AI coaching, with one finished, coached take. */
    async function take({ product = 'open_mic', coaching = true as unknown }: { product?: string | null; coaching?: unknown } = {}) {
        const uid = randomUUID(), session = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `points-${uid}@example.test`]);
        await db.query('INSERT INTO public.user_profiles(id) VALUES($1) ON CONFLICT (id) DO NOTHING', [uid]);
        await db.query('INSERT INTO public.practice_privacy_choices(user_id,transcript_save,ai_coaching) VALUES($1,true,true)', [uid]);
        await db.query(`INSERT INTO public.sessions(id,user_id,title,duration,total_words,status,transcript,product,ai_suggestions)
            VALUES($1,$2,'t',60,120,'completed','A short talk.',$3,$4::jsonb)`, [session, uid, product, coaching ? JSON.stringify(COACHING) : null]);
        return { uid, session };
    }
    /** The app's own expiry: a newer saved take makes this one's transcript expire. */
    async function expire(t: { uid: string; session: string }) {
        const newer = randomUUID();
        await db.exec('BEGIN');
        await db.query("INSERT INTO public.sessions(id,user_id,title,duration,status,transcript,created_at) VALUES($1,$2,'newer',60,'completed','A newer talk.',now()+interval '1 minute')", [newer, t.uid]);
        await db.query('SELECT public.arm_transcript_retention_for_save($1,$2)', [t.uid, newer]);
        const result = (await db.query<{ r: Record<string, unknown> }>('SELECT public.converge_transcript_retention($1) AS r', [t.uid])).rows[0].r;
        await db.exec('COMMIT');
        expect(result).toMatchObject({ status: 'converged', expired_count: 1 });
        expect((await db.query('SELECT transcript, transcript_state, ai_suggestions FROM public.sessions WHERE id=$1', [t.session])).rows)
            .toEqual([{ transcript: null, transcript_state: 'expired', ai_suggestions: null }]);
    }
    const revisionOf = async (uid: string) => (await db.query<{ r: number }>('SELECT choice_revision AS r FROM public.practice_privacy_choices WHERE user_id=$1', [uid])).rows[0].r;
    const save = async (t: { uid: string; session: string }, o: { points?: unknown; coaching?: unknown; revision?: number; as?: string } = {}) =>
        (await asRole(o.as ?? 'service_role', t.uid, async () => db.query<{ saved: boolean }>('SELECT public.save_transcript_points_v1($1,$2,$3,$4::jsonb,$5::jsonb) AS saved',
            [t.session, t.uid, o.revision ?? 1, JSON.stringify(o.coaching ?? COACHING), 'points' in o ? JSON.stringify(o.points) : JSON.stringify(POINTS)]))).rows[0].saved;
    const saved = async (session: string) => (await db.query<{ p: unknown }>('SELECT transcript_points AS p FROM public.sessions WHERE id=$1', [session])).rows[0].p;

    it('saves the three levels, and the owner can read them but nobody else can', async () => {
        const t = await take();
        expect(await revisionOf(t.uid)).toBe(1);
        expect(await save(t)).toBe(true);
        expect(await saved(t.session)).toEqual(POINTS);
        const read = (uid: string) => asRole('authenticated', uid, () => db.query('SELECT transcript_points FROM public.sessions WHERE id=$1', [t.session]));
        expect((await read(t.uid)).rows).toEqual([{ transcript_points: POINTS }]);
        expect((await read((await take()).uid)).rows).toEqual([]);
    });

    it('saves them once: a second answer never changes the score', async () => {
        const t = await take();
        await save(t);
        expect(await save(t, { points: { ...POINTS, ending: 'clear' } })).toBe(false);
        expect(await saved(t.session)).toEqual(POINTS);
        await expect(db.query('UPDATE public.sessions SET transcript_points=$2::jsonb WHERE id=$1', [t.session, JSON.stringify({ ...POINTS, ending: 'clear' })])).rejects.toThrow();
        await expect(db.query('UPDATE public.sessions SET transcript_points=NULL WHERE id=$1', [t.session])).rejects.toThrow();
    });

    it('a session from before this change stays unscored', async () => {
        expect(await saved(old)).toBeNull();
    });

    it.each([
        ['another person\'s take', async () => { const [a, b] = [await take(), await take()]; return { t: { uid: a.uid, session: b.session } }; }],
        ['a Focus Points take', async () => ({ t: await take({ product: 'focus_points' }) })],
        ['a take whose product was never recorded', async () => ({ t: await take({ product: null }) })],
        ['a take with no saved coaching', async () => ({ t: await take({ coaching: false }) })],
        ['coaching that is not the one these levels came with', async () => ({ t: await take(), o: { coaching: { ...COACHING, what_worked: 'Other.' } } })],
        ['a different privacy choice', async () => ({ t: await take(), o: { revision: 2 } })],
        ['an account that does not exist', async () => ({ t: { uid: randomUUID(), session: (await take()).session } })],
        ['AI coaching turned off since', async () => { const t = await take(); await db.query('UPDATE public.practice_privacy_choices SET ai_coaching=false WHERE user_id=$1', [t.uid]); return { t, o: { revision: await revisionOf(t.uid) } }; }],
        ['a transcript that has expired', async () => { const t = await take(); await expire(t); return { t }; }],
    ] as Array<[string, () => Promise<{ t: { uid: string; session: string }; o?: Parameters<typeof save>[1] }>]>)('NC: refuses %s, and writes nothing', async (_name, make) => {
        const { t, o } = await make();
        expect(await save(t, o)).toBe(false);
        expect(await saved(t.session)).toBeNull();
    });

    it.each([
        ['an unknown level', { ...POINTS, support: 'great' }], ['a null level', { ...POINTS, ending: null }], ['a missing level', { version: POINTS.version, main_idea: 'clear', support: 'clear' }],
        ['a number', { ...POINTS, main_idea: 8 }], ['an extra field', { ...POINTS, reason: 'private words' }], ['another version', { ...POINTS, version: 'transcript_points_v2' }],
        ['a list', [POINTS]], ['text', 'clear'], ['JSON null', null],
    ])('NC: refuses %s without repeating it in the error', async (_name, points) => {
        const t = await take();
        const error = await save(t, { points }).then(() => null, (e: { message: string; detail?: string }) => e);
        expect(error?.message).toBe('invalid transcript points');
        expect(error?.detail ?? '').not.toContain('private words');
        expect(await saved(t.session)).toBeNull();
    });

    it('NC: nobody can write it directly, not even the owner or the service key', async () => {
        const t = await take();
        for (const role of ['authenticated', 'service_role'])
            await expect(asRole(role, t.uid, () => db.query('UPDATE public.sessions SET transcript_points=$2::jsonb WHERE id=$1', [t.session, JSON.stringify(POINTS)]))).rejects.toThrow(/permission denied|written only by/);
        for (const role of ['authenticated', 'service_role'])
            await expect(asRole(role, t.uid, () => db.query("INSERT INTO public.sessions(id,user_id,title,duration,product,transcript_points) VALUES($1,$2,'t',60,'open_mic',$3::jsonb)",
                [randomUUID(), t.uid, JSON.stringify(POINTS)]))).rejects.toThrow(/written only by/);
        await expect(save(t, { as: 'authenticated' })).rejects.toThrow(/permission denied/);
        expect(await saved(t.session)).toBeNull();
    });

    it('CONTROL: a signed-in person can still save an ordinary session without it', async () => {
        const t = await take();
        await asRole('authenticated', t.uid, () => db.query("UPDATE public.sessions SET title='renamed' WHERE id=$1", [t.session]));
        expect((await db.query<{ title: string }>('SELECT title FROM public.sessions WHERE id=$1', [t.session])).rows[0].title).toBe('renamed');
    });

    it('when the transcript expires its coaching goes and the score stays; deleting the session deletes both', async () => {
        const t = await take();
        await save(t);
        await expire(t);
        expect(await saved(t.session)).toEqual(POINTS);
        await db.query('DELETE FROM public.sessions WHERE id=$1', [t.session]);
        expect((await db.query('SELECT 1 FROM public.sessions WHERE id=$1', [t.session])).rows).toEqual([]);
    });

    it('turning AI coaching off later leaves a past score as it was', async () => {
        const t = await take();
        await save(t);
        await db.query('UPDATE public.practice_privacy_choices SET ai_coaching=false WHERE user_id=$1', [t.uid]);
        expect(await saved(t.session)).toEqual(POINTS);
    });
});
