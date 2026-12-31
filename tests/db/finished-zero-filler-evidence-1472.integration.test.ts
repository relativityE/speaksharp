// @vitest-environment node
//
// #1472 — a genuine zero-filler take takes part in Progress, and no other zero does.
//
// Every shipped migration over the minimal Supabase bootstrap, the saves through the real complete_session_v2, the evaluation,
// recommendation and linked attempt through the real RPCs. The saved zeros come from the app's own count of a text
// (countFillerWords → flattenToFillerCounts), so the test shows what the app really writes, including for a text whose filler
// step never finished. Content-free: synthetic identifiers and text only.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { countFillerWords } from '../../frontend/src/utils/fillerWordUtils';
import { flattenToFillerCounts } from '../../frontend/src/utils/nextAction';
import { FILLER_MARKS, FILLER_PASS_KEY } from '../../frontend/src/contracts/fillerMethod';

const DIR = resolve(process.cwd(), 'backend', 'supabase', 'migrations');
const TARGET = '20261231140000_finished_zero_filler_count_is_evidence_1472.sql';
const SHIPPED = readdirSync(DIR).filter(isProductReplayMigration).sort();
const read = (file: string) => readFileSync(resolve(DIR, file), 'utf8');
const HARNESS = readFileSync(resolve(process.cwd(), 'tests/db/repeat-practised-tip-real-save.integration.test.ts'), 'utf8');
const BOOTSTRAP = HARNESS.split('const SUPABASE_BOOTSTRAP = `')[1].split('`;')[0];

const CLEAN = 'today the synthetic plan has three parts and each part has one owner';
const appCounts = (text: string) => flattenToFillerCounts(countFillerWords(text));
const ZEROS = appCounts(CLEAN);
const NEXT_ACTION = JSON.stringify({
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
    value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1',
});
const FINISHED = { [FILLER_PASS_KEY]: FILLER_MARKS.agreedAndSettled };

let db: PGlite;
const open: PGlite[] = [];
const built = new Map<boolean, Promise<PGlite>>();
afterEach(async () => { for (const pg of open.splice(0)) await pg.close(); });
afterAll(async () => { for (const pg of built.values()) await (await pg).close(); });

/** The whole shipped chain, with or without this migration; every test gets its own copy. */
async function chain(withTarget = true): Promise<void> {
    if (!built.has(withTarget)) built.set(withTarget, (async () => {
        const pg = new PGlite();
        await pg.exec(BOOTSTRAP);
        for (const file of SHIPPED) if (withTarget ? true : file < TARGET) await pg.exec(read(file));
        await pg.query('SELECT public.activate_transcript_retention_newest_one()');
        return pg;
    })());
    db = (await (await built.get(withTarget)!).clone()) as PGlite;
    open.push(db);
}

const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0].r;
async function asUser<T>(uid: string, run: () => Promise<T>): Promise<T> {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.exec('SET ROLE authenticated');
    try { return await run(); } finally { await db.exec('RESET ROLE'); }
}
async function signup(): Promise<string> {
    const uid = randomUUID();
    await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [uid, `zero-${uid}@example.test`]);
    await asUser(uid, () => db.query('SELECT * FROM public.set_practice_privacy_choices_v1(true, true, NULL)'));
    return uid;
}

interface Take { counts?: unknown; measurements?: unknown; words?: number; wpm?: number; model?: string; /** The Practice again attempt this take was started from. */ attempt?: string }
/** One take, started and saved through the shipped RPCs and attested as the service side does. */
async function savedTake(uid: string, { counts = ZEROS, measurements = FINISHED, words = 120, wpm = 130, model = 'synthetic-model', attempt }: Take = {}): Promise<string> {
    const lease = randomUUID();
    const id = await asUser(uid, async () => {
        expect((await one<{ acquired: boolean }>(`SELECT public.acquire_recording_lease($1::uuid, 'zero', false) AS r`, [lease])).acquired).toBe(true);
        const created = await one<{ new_session: { id: string } }>(`SELECT public.create_session_and_update_usage($1::jsonb, 'private') AS r`,
            [JSON.stringify({ title: 'zero', duration: 0, total_words: 0, lease_id: lease })]);
        if (attempt) expect(await one<boolean>(`SELECT public.register_practice_again_take_v1($1, $2) AS r`, [attempt, created.new_session.id])).toBe(true);
        const saved = await one<{ success: boolean }>(
            `SELECT public.complete_session_v2(p_session_id => $1::uuid, p_status => 'completed', p_final_duration => 60, p_next_action => $7::jsonb,
                p_total_words => $2::int, p_clarity_score => 90, p_wpm => $3::float8, p_filler_counts => $4::jsonb,
                p_pause_metrics => $5::jsonb, p_final_transcript => $6) AS r`,
            [created.new_session.id, words, wpm, JSON.stringify(counts), measurements === null ? null : JSON.stringify(measurements), CLEAN, NEXT_ACTION]);
        expect(saved.success).toBe(true);
        await one(`SELECT public.release_recording_lease($1::uuid) AS r`, [lease]);
        return created.new_session.id;
    });
    await db.query(`UPDATE public.sessions SET engine = 'private', engine_version = 'v4', model_name = $2 WHERE id = $1`, [id, model]);
    await db.query(`INSERT INTO public.session_attribution_authority (session_id, user_id, engine_class, engine, engine_version, model_id, provider)
                    VALUES ($1, $2, 'private', 'private', 'v4', $3, 'transformers-js-v4')`, [id, uid, model]);
    return id;
}
interface Evaluation {
    eligible: boolean; exclusion_reasons: string[]; clarity_evidence_available: boolean; filler_count: number | null; clarity_raw: number | null;
    baseline_session_id: string | null; previous_comparable_session_id: string | null;
}
const row = async (id: string) => (await db.query<Evaluation>(
    `SELECT eligible, exclusion_reasons, clarity_evidence_available, filler_count, clarity_raw, baseline_session_id, previous_comparable_session_id
       FROM public.session_progress_evaluations WHERE session_id = $1`, [id])).rows;
async function evaluate(uid: string, id: string): Promise<Evaluation> {
    await asUser(uid, () => one(`SELECT public.record_progress_evaluation($1) AS r`, [id]));
    const rows = await row(id);
    expect(rows).toHaveLength(1);
    return rows[0];
}
const REFUSED = { eligible: false, exclusion_reasons: ['no_clarity_evidence'], clarity_evidence_available: false, filler_count: null, clarity_raw: null };

describe('#1472 — a finished zero of filler words is evidence, any other zero is not', () => {
    it('the app writes the four zeros for any text, so the keys alone cannot prove the count was finished', () => {
        expect(ZEROS).toMatchObject({ um: 0, uh: 0, ah: 0, you_know: 0 });
        expect(appCounts('')).toEqual(ZEROS);
    });

    it('a take with no fillers, counted to the end, is eligible with 0 fillers', async () => {
        await chain();
        const uid = await signup();
        expect(await evaluate(uid, await savedTake(uid))).toMatchObject({
            eligible: true, exclusion_reasons: [], clarity_evidence_available: true, filler_count: 0, clarity_raw: 100 });
    });

    it('before this migration the same take was refused, and that verdict stays as it was', async () => {
        await chain(false);
        const uid = await signup();
        const old = await savedTake(uid);
        expect(await evaluate(uid, old)).toMatchObject(REFUSED);
        const before = await db.query('SELECT * FROM public.session_progress_evaluations');
        for (const file of SHIPPED.filter((f) => f >= TARGET)) await db.exec(read(file));
        expect(await evaluate(uid, old)).toMatchObject(REFUSED);
        expect((await db.query('SELECT * FROM public.session_progress_evaluations')).rows).toEqual(before.rows);
        expect(await evaluate(uid, await savedTake(uid))).toMatchObject({ eligible: true, filler_count: 0 });
    });

    const noUm = Object.fromEntries(Object.entries(ZEROS).filter(([key]) => key !== 'um'));
    it.each<[string, Take]>([
        ['no mark: the saved text was not the finished decode, or the engine writes none', { measurements: { totalPauses: 3 } }],
        ['no measurements at all', { measurements: null }],
        ['empty measurements', { measurements: {} }],
        ['the older single pass', { measurements: { [FILLER_PASS_KEY]: FILLER_MARKS.firstPass } }],
        ['the settled gaps alone', { measurements: { [FILLER_PASS_KEY]: FILLER_MARKS.settledOnly } }],
        ['the agreed fillers alone', { measurements: { [FILLER_PASS_KEY]: FILLER_MARKS.agreedOnly } }],
        ['no filler step finished', { measurements: { [FILLER_PASS_KEY]: FILLER_MARKS.pauseCutPlain } }],
        ['an unknown mark', { measurements: { [FILLER_PASS_KEY]: 22 } }],
        ['a mark that is text', { measurements: { [FILLER_PASS_KEY]: '2' } }],
        ['a mark that is null', { measurements: { [FILLER_PASS_KEY]: null } }],
        ['an empty count', { counts: {} }],
        ['a count without "um"', { counts: noUm }],
        ['only "um" counted', { counts: { um: 0 } }],
    ])('stays refused: %s', async (_why, take) => {
        await chain();
        const uid = await signup();
        expect(await evaluate(uid, await savedTake(uid, take))).toMatchObject(REFUSED);
    });

    it('a finished zero over no words is not evidence', async () => {
        await chain();
        const uid = await signup();
        const verdict = await evaluate(uid, await savedTake(uid, { words: 0 }));
        expect(verdict).toMatchObject({ eligible: false, clarity_evidence_available: false, filler_count: null });
        expect(verdict.exclusion_reasons).toEqual(['no_clarity_evidence', 'too_few_words']);
    });

    it('a malformed count is refused even with the finished mark', async () => {
        await chain();
        const uid = await signup();
        const id = await savedTake(uid);
        await db.exec(`SET session_replication_role = replica`);
        await db.query(`UPDATE public.sessions SET filler_counts = '{"um":0,"uh":0,"ah":0,"you_know":"0"}'::jsonb WHERE id = $1`, [id]);
        await db.exec(`SET session_replication_role = origin`);
        expect(await evaluate(uid, id)).toMatchObject(REFUSED);
    });

    it('a take with fillers is judged as before, whatever its mark', async () => {
        await chain();
        const uid = await signup();
        const marks = [null, {}, ...Object.values(FILLER_MARKS).map((mark) => ({ [FILLER_PASS_KEY]: mark }))];
        const verdicts: (number | null)[] = [];
        for (const measurements of marks) verdicts.push((await evaluate(uid, await savedTake(uid, { counts: { um: 3 }, measurements }))).filler_count);
        expect(verdicts).toEqual(marks.map(() => 3));
    });

    it('is compared only inside its own cohort', async () => {
        await chain();
        const uid = await signup();
        const other = await savedTake(uid, { model: 'another-model', counts: { um: 2 } });
        await evaluate(uid, other);
        const first = await savedTake(uid, { counts: { um: 3 } });
        expect(await evaluate(uid, first)).toMatchObject({ baseline_session_id: null });
        const zero = await savedTake(uid);
        expect(await evaluate(uid, zero)).toMatchObject({ baseline_session_id: first, previous_comparable_session_id: first });
        const next = await savedTake(uid);
        expect(await evaluate(uid, next)).toMatchObject({ baseline_session_id: first, previous_comparable_session_id: zero });
    });

    it('gives a target, and the linked repeat carries the saved numbers', async () => {
        await chain();
        const uid = await signup();
        const original = await savedTake(uid, { wpm: 190 });
        await evaluate(uid, original);
        const attempt = await asUser(uid, async () => {
            const target = await one<string>(`SELECT public.record_progress_recommendation($1, 'pace', 'decrease', 150, 'wpm', 'Slow down') AS r`, [original]);
            const pressed = await one<string>(`SELECT public.record_recommendation_attempt($1) AS r`, [target]);
            await one(`SELECT public.register_practice_again_take_v1($1, NULL) AS r`, [pressed]);
            return pressed;
        });
        const repeat = await savedTake(uid, { wpm: 145, attempt });
        expect((await evaluate(uid, repeat)).eligible).toBe(true);
        await asUser(uid, () => one(`SELECT public.advance_recommendation_attempt($1, 'completed', $2, $2) AS r`, [attempt, repeat]));
        // The app shows the source value and the linked take's own evaluated value: both are the saved ones.
        const saved = (await db.query(`SELECT a.lifecycle, a.next_comparable_session_id, r.source_metric_value, e.wpm, e.filler_count
               FROM public.progress_recommendation_attempts a JOIN public.progress_recommendations r ON r.id = a.recommendation_id
               JOIN public.session_progress_evaluations e ON e.session_id = a.next_comparable_session_id WHERE a.id = $1`, [attempt])).rows;
        expect(saved).toEqual([{ lifecycle: 'completed', next_comparable_session_id: repeat, source_metric_value: 190, wpm: 145, filler_count: 0 }]);
    });

    it('a refused take still gets no target', async () => {
        await chain();
        const uid = await signup();
        const id = await savedTake(uid, { measurements: { [FILLER_PASS_KEY]: FILLER_MARKS.pauseCutPlain } });
        await evaluate(uid, id);
        await expect(asUser(uid, () => one(`SELECT public.record_progress_recommendation($1, 'pace', 'decrease', 150, 'wpm', 'Slow down') AS r`, [id])))
            .rejects.toThrow('no eligible evaluation for this session and user');
        expect((await db.query('SELECT 1 FROM public.progress_recommendations')).rows).toEqual([]);
    });

    it('changes one function body only: same owner, grants and settings, and the retention pin matches', async () => {
        const shape = () => db.query(`SELECT p.oid::regprocedure::text AS name, md5(p.prosrc) AS body, p.proacl::text, p.prosecdef, p.proconfig, p.proowner::regrole::text
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f' ORDER BY 1`);
        await chain(false);
        const before = (await shape()).rows as { name: string; body: string }[];
        await db.exec(read(TARGET));
        const after = (await shape()).rows as { name: string; body: string }[];
        expect(after.filter((r, i) => JSON.stringify(r) !== JSON.stringify(before[i])).map((r) => r.name)).toEqual(['record_progress_evaluation(uuid)']);
        const withoutBody = (rows: { name: string; body: string }[]) => rows.map((r) => ({ ...r, body: null }));
        expect(withoutBody(after)).toEqual(withoutBody(before));
        expect(await one<boolean>('SELECT public.retention_content_free_compatible() AS r')).toBe(true);
    });
});
