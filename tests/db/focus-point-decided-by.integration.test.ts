/**
 * Focus Points: a saved point keeps which check decided it, so a reopened take shows the results seen after Stop
 * (migration 20261225140000). Full checked-in chain in PGlite, then the guarded finalize RPC as the owning user.
 */
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CANDIDATE = '20261225140000_focus_point_decided_by.sql';
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];

describe('a saved Focus point keeps which check decided it (20261225140000)', () => {
    it('gives up quickly on a busy table, inside its own transaction and before it touches anything', () => {
        const statements = readFileSync(resolve(DIR, CANDIDATE), 'utf8').split('\n').filter((l) => l.trim() !== '' && !l.startsWith('--'));
        expect(statements.slice(0, 3)).toEqual(['BEGIN;', "SET LOCAL lock_timeout = '3s';", "SET LOCAL statement_timeout = '10s';"]);
        expect(statements[statements.length - 1]).toBe('COMMIT;');
    });

    let db: PGlite;
    const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    let legacy: { uid: string; session: string; p1: string } | null = null;
    const consumed: Array<{ file: string; sha256: string; beforeSha256: string; afterSha256: string }> = [];
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        const files = readdirSync(DIR).filter(isProductReplayMigration).sort();
        if (!files.includes(CANDIDATE)) throw new Error(`${CANDIDATE} is not in the checked-in chain`);
        for (const file of files) {
            const bytes = readFileSync(resolve(DIR, file));
            if (file === CANDIDATE) {
                // A take saved before this migration, by the function it replaces.
                legacy = await fixture();
                await finalize(legacy.uid, legacy.session, [{ brief_point_id: legacy.p1, detected_at_seconds: 9, coverage: 'covered', decided_by: 'nli' }]);
            }
            await db.exec(bytes.toString('utf8'));
            if (file === CANDIDATE) {
                const beforeSha256 = sha256(bytes);
                const afterSha256 = sha256(readFileSync(resolve(DIR, file)));
                if (afterSha256 !== beforeSha256) throw new Error('migration bytes changed during execution');
                consumed.push({ file: `backend/supabase/migrations/${CANDIDATE}`, sha256: beforeSha256, beforeSha256, afterSha256 });
            }
        }
    }, 180_000);
    afterAll(async () => {
        await db?.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
            bindingSha256: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
            consumer: 'tests/db/focus-point-decided-by.integration.test.ts', consumed }));
    });

    async function asUser<T>(uid: string, work: () => Promise<T>): Promise<T> {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.role','authenticated',false)");
        await db.exec('SET ROLE authenticated');
        try { return await work(); } finally { await db.exec('RESET ROLE'); }
    }

    /** One owner with Focus Points capability, a two-point brief and an unfinalized 60 s objective session. */
    async function fixture(detector = 'cue_v1') {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `decided-${uid}@example.test`]);
        await db.query('INSERT INTO public.objective_account_capability(user_id, enabled) VALUES($1,true) ON CONFLICT (user_id) DO UPDATE SET enabled=true', [uid]);
        const project = randomUUID(), brief = randomUUID(), p1 = randomUUID(), p2 = randomUUID(), p3 = randomUUID(), session = randomUUID();
        await db.query("INSERT INTO public.objective_project(id,user_id,title) VALUES($1,$2,'decided-by proof')", [project, uid]);
        await db.query("INSERT INTO public.objective_brief(id,project_id,user_id,version,event_goal,time_budget_seconds) VALUES($1,$2,$3,1,'goal',120)", [brief, project, uid]);
        for (const [id, order] of [[p1, 1], [p2, 2], [p3, 3]] as const)
            await db.query("INSERT INTO public.objective_brief_point(id,brief_id,user_id,sort_order,is_required,label) VALUES($1,$2,$3,$4,true,$5)", [id, brief, uid, order, `point ${order}`]);
        await db.query(`INSERT INTO public.objective_session(id,user_id,project_id,brief_id,brief_version,speech_runtime,engine_version,detector_version,
            formula_version,time_budget_seconds,actual_duration_seconds,idempotency_key) VALUES($1,$2,$3,$4,1,'private','e',$6,'f',120,60,$5)`,
            [session, uid, project, brief, randomUUID(), detector]);
        return { uid, session, p1, p2, p3 };
    }
    const finalize = (uid: string, session: string, signals: unknown[]) =>
        asUser(uid, () => db.query('SELECT public.objective_finalize_evidence_v1($1,$2::jsonb) AS n', [session, JSON.stringify(signals)]));
    const rows = async (session: string) => Object.fromEntries((await db.query<{ brief_point_id: string; verdict: string; detected_at_seconds: number | null; coverage: string | null; decided_by: string | null }>(
        'SELECT brief_point_id, verdict::text AS verdict, detected_at_seconds, coverage, decided_by FROM public.objective_evidence WHERE session_id=$1', [session])).rows
        .map(r => [r.brief_point_id, r]));

    it('keeps the deciding check for a made, a partly made and a missed point, beside unchanged verdicts', async () => {
        const f = await fixture();
        await finalize(f.uid, f.session, [
            { brief_point_id: f.p1, detected_at_seconds: 10, coverage: 'partial', decided_by: 'nli' },
            { brief_point_id: f.p2, detected_at_seconds: 20, coverage: 'covered', decided_by: 'nli' },
            { brief_point_id: f.p3, detected_at_seconds: null, decided_by: 'nli' },
        ]);
        const r = await rows(f.session);
        expect(r[f.p1]).toMatchObject({ verdict: 'detected', detected_at_seconds: 10, coverage: 'partial', decided_by: 'nli' });
        expect(r[f.p2]).toMatchObject({ verdict: 'detected', detected_at_seconds: 20, coverage: 'covered', decided_by: 'nli' });
        expect(r[f.p3]).toMatchObject({ verdict: 'not_detected', detected_at_seconds: null, coverage: null, decided_by: 'nli' });
    });

    it('a keyword result is saved as a keyword result, and each point keeps its own', async () => {
        const f = await fixture();
        await finalize(f.uid, f.session, [
            { brief_point_id: f.p1, detected_at_seconds: 10, coverage: 'covered', decided_by: 'keyword' },
            { brief_point_id: f.p2, detected_at_seconds: null, decided_by: 'nli' },
        ]);
        const r = await rows(f.session);
        expect([r[f.p1].decided_by, r[f.p2].decided_by, r[f.p3].decided_by]).toEqual(['keyword', 'nli', null]);
    });

    it('an older app that sends no deciding check saves exactly as before, and stays unknown', async () => {
        const f = await fixture();
        await finalize(f.uid, f.session, [{ brief_point_id: f.p1, detected_at_seconds: 5, coverage: 'covered' }, { brief_point_id: f.p2, detected_at_seconds: null }]);
        const r = await rows(f.session);
        expect(r[f.p1]).toMatchObject({ verdict: 'detected', detected_at_seconds: 5, coverage: 'covered', decided_by: null });
        expect([r[f.p2].verdict, r[f.p2].decided_by, r[f.p3].verdict, r[f.p3].decided_by]).toEqual(['not_detected', null, 'not_detected', null]);
    });

    it('a take saved before the migration keeps its verdict and stays unknown, even though its app had stated the check', async () => {
        const saved = await rows(legacy!.session);
        expect(saved[legacy!.p1]).toMatchObject({ verdict: 'detected', detected_at_seconds: 9, coverage: 'covered', decided_by: null });
        expect(Object.values(saved).map((r) => r.decided_by)).toEqual([null, null, null]);
    });

    it('finalizing again never changes what was saved', async () => {
        const f = await fixture();
        await finalize(f.uid, f.session, [{ brief_point_id: f.p1, detected_at_seconds: 10, coverage: 'covered', decided_by: 'keyword' }]);
        const first = await rows(f.session);
        await finalize(f.uid, f.session, [{ brief_point_id: f.p1, detected_at_seconds: 11, coverage: 'partial', decided_by: 'nli' }]);
        expect(await rows(f.session)).toEqual(first);
    });

    it('a point that could not be judged never carries a deciding check', async () => {
        const f = await fixture('another_detector');
        await finalize(f.uid, f.session, [{ brief_point_id: f.p1, detected_at_seconds: null, decided_by: 'nli' }]);
        expect((await rows(f.session))[f.p1]).toMatchObject({ verdict: 'unavailable', decided_by: null });
    });

    it('a repeated point keeps its first detection and that detection\'s own check', async () => {
        const f = await fixture();
        await finalize(f.uid, f.session, [
            { brief_point_id: f.p1, detected_at_seconds: null, decided_by: 'keyword' },
            { brief_point_id: f.p1, detected_at_seconds: 7, coverage: 'covered', decided_by: 'nli' },
            { brief_point_id: f.p1, detected_at_seconds: 9, coverage: 'partial', decided_by: 'keyword' },
        ]);
        expect((await rows(f.session))[f.p1]).toMatchObject({ detected_at_seconds: 7, coverage: 'covered', decided_by: 'nli' });
    });

    it.each([
        ['an unknown check', { decided_by: 'meaning' }],
        ['an empty check', { decided_by: '' }],
        ['a non-string check', { decided_by: true }],
    ])('rejects %s atomically: nothing is written and the take is not finalized', async (_label, extra) => {
        const f = await fixture();
        await expect(finalize(f.uid, f.session, [{ brief_point_id: f.p2, detected_at_seconds: 3, coverage: 'covered', decided_by: 'nli' }, { brief_point_id: f.p1, detected_at_seconds: 10, ...extra }]))
            .rejects.toThrow(/decided_by must be nli or keyword/);
        expect(Object.keys(await rows(f.session))).toHaveLength(0);
        expect((await db.query<{ f: string | null }>('SELECT finalized_at AS f FROM public.objective_session WHERE id=$1', [f.session])).rows[0].f).toBeNull();
    });

    it('another person can neither finalize this take nor read what decided it', async () => {
        const mine = await fixture();
        const other = await fixture();
        const signals = [{ brief_point_id: mine.p1, detected_at_seconds: 10, coverage: 'covered', decided_by: 'nli' }];
        await expect(finalize(other.uid, mine.session, signals)).rejects.toThrow(/session not found for owner/);
        await finalize(mine.uid, mine.session, signals);
        const read = (uid: string) => asUser(uid, () => db.query('SELECT decided_by FROM public.objective_evidence WHERE session_id=$1', [mine.session]));
        expect((await read(other.uid)).rows).toHaveLength(0);
        expect((await read(mine.uid)).rows).toHaveLength(3);
    });

    it('no signed-in person can write the field directly', async () => {
        const f = await fixture();
        await finalize(f.uid, f.session, [{ brief_point_id: f.p1, detected_at_seconds: 10, decided_by: 'keyword' }]);
        await expect(asUser(f.uid, () => db.query("UPDATE public.objective_evidence SET decided_by='nli' WHERE session_id=$1", [f.session]))).rejects.toThrow(/permission denied/);
    });

    it('the table refuses any other value, and any value on an unavailable point, even from a privileged writer', async () => {
        const f = await fixture();
        const insert = (verdict: string, by: string) => db.query(`INSERT INTO public.objective_evidence(session_id,user_id,brief_point_id,verdict,predicate_version,decided_by)
            VALUES($1,$2,$3,$4::public.objective_evidence_verdict,'cue_v1',$5)`, [f.session, f.uid, f.p1, verdict, by]);
        await expect(insert('not_detected', 'maybe')).rejects.toThrow(/objective_evidence_decided_by_closed/);
        await expect(insert('unavailable', 'nli')).rejects.toThrow(/objective_evidence_decided_by_closed/);
    });

    it('refuses to replace anything but the exact reviewed function', async () => {
        await expect(db.exec(readFileSync(resolve(DIR, CANDIDATE), 'utf8'))).rejects.toThrow(/exact Focus Points finalize predecessor required/);
        await db.exec('ROLLBACK');
    });

    it('keeps the unguarded body out of reach of every API role', async () => {
        for (const role of ['anon', 'authenticated', 'service_role'])
            expect((await db.query<{ v: boolean }>("SELECT has_function_privilege($1,'public.objective_finalize_evidence_v1__unguarded(uuid,jsonb)','EXECUTE') AS v", [role])).rows[0].v).toBe(false);
        expect((await db.query<{ v: boolean }>("SELECT has_function_privilege('authenticated','public.objective_finalize_evidence_v1(uuid,jsonb)','EXECUTE') AS v")).rows[0].v).toBe(true);
    });
});
