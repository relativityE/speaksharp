// @vitest-environment node
// J5.c fast repeat (Sam, Dec 13, relayed by PO): "make sure a fast repeat never loses or duplicates a saved take ... save a
// take, start another right away, then confirm both are in History exactly once", and the J5.c path: the left take once as
// Interrupted, its successor once as completed and never as Interrupted (#2145's acceptance rule).
//
// Real migration chain, offline (PGlite), one-instance enforcement OFF and ON, in the client's own call order: lease, row,
// the immediate billing beat, lease beats, a content-free checkpoint every 5 s (buildTakeCheckpoint), Stop's
// complete_session_v2, the lease release; the reopened page's settle_closed_tab_takes (p_except: the take it records). The
// two History reads are the client's (getSessionHistory's completed list, getInterruptedTakes's interrupted list), checked
// against lib/storage.ts. History is read after EVERY step, so a take that is ever missing, doubled or interrupted shows.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { buildTakeCheckpoint, type TakeCheckpoint } from '@/utils/takeCheckpoint';
import { deriveNextActionSignal } from '@/utils/nextAction';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const J5C = '20261208010000_closed_tab_take_checkpoint_j5c.sql';
const J5C_SQL = readFileSync(resolve(DIR, J5C), 'utf8');
const COMPLETED_LIST = "SELECT coalesce(jsonb_agg(id ORDER BY created_at), '[]') AS r FROM public.sessions WHERE user_id = $1 AND (status IS NULL OR status = 'completed')";
const INTERRUPTED_LIST = "SELECT coalesce(jsonb_agg(id ORDER BY created_at), '[]') AS r FROM public.sessions WHERE user_id = $1 AND status IN ('active', 'failed') AND interrupted_metrics IS NOT NULL";
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const SIGN_IN = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;
type Json = Record<string, unknown>;
type Tab = { session: string; instance: string };
type Take = { uid: string; tab: Tab; lease: string; take: string };
const MODES = [{ mode: 'one-instance enforcement OFF', enforced: false }, { mode: 'one-instance enforcement ON', enforced: true }];
const SPOKEN = [
    'so today I want to walk through how the team plans the quarter',
    'so today I want to walk through how the team plans the quarter and um why the customer comes first',
    'so today I want to walk through how the team plans the quarter and um why the customer comes first every single time',
];
const PAUSES = { totalPauses: 2, averagePauseDuration: 0.7, longestPause: 1.4, pausesPerMinute: 8, silencePercentage: 11, transitionPauses: 1, extendedPauses: 0 };
const checkpointAt = (i: number): TakeCheckpoint => {
    const c = buildTakeCheckpoint({ transcript: SPOKEN[i], durationSeconds: 5 * (i + 1), pauseMetrics: PAUSES });
    if (!c) throw new Error('no checkpoint for a take Stop would save');
    return c;
};
const nextOf = (c: TakeCheckpoint) => deriveNextActionSignal({ durationSeconds: c.duration_seconds, wordCount: c.total_words,
    wpm: c.wpm, countedFillerTotal: Object.values(c.filler_counts).reduce((x, y) => x + y, 0), clarityScore: c.clarity_score });

/** The History reads above are the client's own: fail if lib/storage.ts stops filtering this way. */
const assertClientReads = () => {
    const src = readFileSync(resolve(process.cwd(), 'frontend/src/lib/storage.ts'), 'utf8');
    const body = (fn: string) => { const s = src.indexOf(`export const ${fn} = async`); return src.slice(s, src.indexOf('\n};', s)); };
    if (!body('getSessionHistory').includes(".or('status.is.null,status.eq.completed')")) throw new Error('History list filter changed');
    const i = body('getInterruptedTakes');
    for (const f of [".in('status', ['active', 'failed'])", ".not('interrupted_metrics', 'is', null)"]) {
        if (!i.includes(f)) throw new Error(`interrupted list no longer filters ${f}`);
    }
};

describe.each(MODES)('J5.c fast repeat: every saved take is in History exactly once, never wrongly Interrupted, $mode', ({ enforced }) => {
    let db: PGlite;
    const ready = (async () => {
        assertClientReads();
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        await db.exec(SIGN_IN);
        let applied = 0;
        for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) {
            await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
            if (file === J5C) applied += 1;
        }
        if (applied !== 1) throw new Error('the J5.c migration is not on this chain');
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
        await db.query('SELECT public.set_app_instance_enforcement($1)', [enforced]);
    })();
    afterAll(async () => { await db?.close(); });

    let inMutant = false;
    async function asTab<T>(uid: string, tab: Tab | null, work: () => Promise<T>): Promise<T> {
        await ready;
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','authenticated',false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.session_id',$1,false), set_config('request.headers',$2,false)",
            [tab?.session ?? '', JSON.stringify(tab ? { 'x-speaksharp-app-instance': tab.instance } : {})]);
        if (inMutant) await db.exec('SAVEPOINT tab_call');
        await db.exec('SET ROLE authenticated');
        try {
            const out = await work();
            await db.exec('RESET ROLE');
            if (inMutant) await db.exec('RELEASE SAVEPOINT tab_call');
            return out;
        } catch (e) {
            if (inMutant) await db.exec('ROLLBACK TO SAVEPOINT tab_call; RELEASE SAVEPOINT tab_call');
            await db.exec('RESET ROLE');
            throw e;
        }
    }
    const one = async <T = Json>(uid: string, tab: Tab | null, sql: string, params: unknown[] = []) =>
        asTab(uid, tab, async () => (await db.query<{ r: T }>(sql, params)).rows[0].r);
    const attempt = async (uid: string, tab: Tab | null, sql: string, params: unknown[] = []): Promise<Json> => {
        try { return await one<Json>(uid, tab, sql, params); } catch (e) { return { refused: (e as Error).message }; }
    };
    const harness = async (sql: string, params: unknown[] = []) => {
        await ready;
        await db.query("SELECT set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claim.role','',false), set_config('request.jwt.claim.session_id','',false), set_config('request.headers','',false)");
        await db.query(sql, params);
    };
    const open = (uid: string, tab: Tab) => one<boolean | null>(uid, tab, 'SELECT public.open_app_instance($1::uuid) AS r', [tab.instance]);
    const account = async (tag: string) => {
        await ready;
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `j5c-repeat-${tag}-${uid}@example.test`]);
        await asTab(uid, null, () => db.query('SELECT public.set_practice_privacy_choices_v1(true,false,NULL)'));
        const session = randomUUID();
        await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [session, uid]);
        const tab: Tab = { session, instance: randomUUID() };
        expect(await open(uid, tab)).toBe(enforced ? true : null);
        return { uid, tab };
    };
    const acquire = (uid: string, tab: Tab, lease: string, force = false) =>
        one(uid, tab, "SELECT public.acquire_recording_lease($1::uuid,'this browser on Linux x86_64',$2) AS r", [lease, force]);
    const leaseBeat = (uid: string, tab: Tab, lease: string) => one(uid, tab, 'SELECT public.heartbeat_recording_lease($1::uuid) AS r', [lease]);
    const release = (t: Take) => one(t.uid, t.tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [t.lease]);
    /** A Start, recording: lease, row, the immediate billing beat (30 s), a lease beat. */
    const starts = async (uid: string, tab: Tab, force = false): Promise<Take> => {
        const lease = randomUUID();
        expect(await acquire(uid, tab, lease, force)).toMatchObject({ acquired: true });
        const r = await one(uid, tab, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic J5.c repeat take', duration: 0, total_words: 0, lease_id: lease })]);
        expect(r.error ?? null).toBeNull();
        const take = (r.new_session as { id: string }).id;
        expect(await one(uid, tab, 'SELECT public.heartbeat_session($1::uuid,30) AS r', [take])).toMatchObject({ success: true });
        expect(await leaseBeat(uid, tab, lease)).toMatchObject({ valid: true });
        return { uid, tab, lease, take };
    };
    const checkpoint = (t: Take, c: unknown) => attempt(t.uid, t.tab, 'SELECT public.checkpoint_session($1::uuid,$2::jsonb) AS r', [t.take, JSON.stringify(c)]);
    /** 15 s of speech: three lease beats and three checkpoints, each accepted. */
    const speaks = async (t: Take, between?: () => Promise<void>) => {
        for (let i = 0; i < 3; i += 1) {
            expect(await leaseBeat(t.uid, t.tab, t.lease)).toMatchObject({ valid: true });
            expect(await checkpoint(t, checkpointAt(i))).toEqual({ success: true });
            if (between) await between();
        }
    };
    /** Stop's completed save, exactly as the page sends it (replayed unchanged by Retry Save). */
    const stopSave = (t: Take, tab: Tab = t.tab) => {
        const c = checkpointAt(2);
        return attempt(t.uid, tab, "SELECT public.complete_session_v2($1::uuid,'completed',$2,NULL,$3::jsonb,$4,$5,$6,$7::jsonb,$8::jsonb,$9) AS r",
            [t.take, c.duration_seconds, JSON.stringify(nextOf(c)), c.total_words, c.clarity_score, c.wpm,
                JSON.stringify(c.filler_counts), JSON.stringify(c.pause_metrics), SPOKEN[2]]);
    };
    const settle = (uid: string, tab: Tab, except: string[] = []) => one(uid, tab, 'SELECT public.settle_closed_tab_takes($1::uuid[]) AS r', [except]);
    const lapses = async (uid: string) => {
        await harness("UPDATE public.active_recording_lease SET heartbeat_at = now() - interval '16 seconds' WHERE user_id = $1", [uid]);
        await harness("UPDATE public.active_app_instance SET deadline = now() - interval '1 second' WHERE user_id = $1", [uid]);
    };
    const completed = async (uid: string) => (await db.query<{ r: string[] }>(COMPLETED_LIST, [uid])).rows[0].r;
    const interrupted = async (uid: string) => (await db.query<{ r: string[] }>(INTERRUPTED_LIST, [uid])).rows[0].r;
    const row = async (id: string) => (await db.query<Json>(
        'SELECT status, status_reason, interrupted_metrics IS NOT NULL AS interrupted, take_checkpoint IS NOT NULL AS has_checkpoint FROM public.sessions WHERE id = $1', [id])).rows[0];

    /**
     * History, read after every step. `saved`: takes whose save has landed (each must be in the completed list exactly
     * once and never interrupted). `left`: a take left mid-recording (never completed; once interrupted once recovered).
     * Returns every violation seen; an empty list is the pass.
     */
    const watch = (uid: string) => {
        const saved = new Set<string>();
        const violations: string[] = [];
        const look = async (step: string, left: string[] = []) => {
            const c = await completed(uid);
            const i = await interrupted(uid);
            const count = (xs: string[], id: string) => xs.filter((x) => x === id).length;
            for (const id of saved) {
                if (count(c, id) !== 1) violations.push(`${step}: a saved take is in History ${count(c, id)} times`);
                if (count(i, id) !== 0) violations.push(`${step}: a saved take is marked Interrupted`);
            }
            for (const id of new Set(c)) if (!saved.has(id)) violations.push(`${step}: History holds a take that was never saved`);
            for (const id of new Set(i)) if (!left.includes(id)) violations.push(`${step}: a take nobody left is marked Interrupted`);
            for (const id of left) if (count(i, id) > 1) violations.push(`${step}: the left take is Interrupted ${count(i, id)} times`);
        };
        return { saved, violations, look };
    };

    // MUTANTS (negative controls): the J5.c recovery with one guard removed, run in a rolled-back transaction, to show
    // these checks catch a lost, doubled or wrongly interrupted take.
    const fnSql = (name: string) => {
        const s = J5C_SQL.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
        return J5C_SQL.slice(s, J5C_SQL.indexOf('\n$$;', s) + 4);
    };
    const mutant = (name: string, find: string, replace: string) => {
        const sql = fnSql(name);
        if (sql.split(find).length !== 2) throw new Error(`mutant anchor not unique in ${name}`);
        return sql.replace(find, () => replace);
    };
    const underMutant = async <T>(sql: string | null, scenario: () => Promise<T>): Promise<T> => {
        await ready;
        if (sql === null) return scenario();
        await db.exec('BEGIN');
        inMutant = true;
        try { await db.exec(sql); return await scenario(); } finally { inMutant = false; await db.exec('ROLLBACK'); }
    };
    const M = {
        /** Settle a take whose Stop released its lease (its page holds the exact save) as if its tab had closed. */
        settlesReleasedTakes: () => mutant('settle_closed_tab_takes', '          AND s.lease_released_at IS NULL\n', '\n'),
        /** A take's own exact save keeps the recovery instead of replacing it. */
        exactSaveKeepsRecovery: () => mutant('_ss_take_checkpoint_ends_with_take_j5c', 'NEW.interrupted_metrics := NULL;', 'NULL;'),
    };

    /** 1. Save a take, start another right away (Practice again), in the normal order: save, release, Start. */
    const plainRepeat = async () => {
        const { uid, tab } = await account('plain');
        const h = watch(uid);
        const t1 = await starts(uid, tab);
        await h.look('take 1 recording');
        await speaks(t1, () => h.look('take 1 checkpoint'));
        expect(await stopSave(t1)).toMatchObject({ success: true });
        h.saved.add(t1.take);
        await h.look('take 1 saved');
        // A checkpoint that was in flight at Stop lands after the save: refused, nothing changes.
        const lateCheckpoint1 = await checkpoint(t1, checkpointAt(2));
        expect(await release(t1)).toMatchObject({ released: true });
        await h.look('take 1 released');
        // Practice again, at once: the next Start, same page. Settle as the page's History would ask (worst case: names nothing).
        const t2 = await starts(uid, tab);
        const duringRecording = await settle(uid, tab, []);
        await h.look('take 2 recording');
        await speaks(t2, async () => { await settle(uid, tab, [t2.take]); await h.look('take 2 checkpoint'); });
        expect(await stopSave(t2)).toMatchObject({ success: true });
        h.saved.add(t2.take);
        const lateCheckpoint2 = await checkpoint(t2, checkpointAt(2));
        expect(await release(t2)).toMatchObject({ released: true });
        // History opens: its own settle, then the two lists.
        const historySettle = await settle(uid, tab, []);
        await h.look('History');
        return {
            distinct: t1.take !== t2.take,
            lateCheckpoints: [lateCheckpoint1, lateCheckpoint2],
            duringRecording: { saved: duringRecording.saved, pending: (duringRecording.pending as Json[]).map((p) => p.reason) },
            historySettle,
            completed: (await completed(uid)).map((id) => (id === t1.take ? 'take 1' : id === t2.take ? 'take 2' : 'other')),
            interrupted: await interrupted(uid),
            rows: [await row(t1.take), await row(t2.take)],
            violations: h.violations,
        };
    };

    it('save a take, start another right away: both in History exactly once, neither Interrupted', async () => {
        const savedRow = { status: 'completed', status_reason: null, interrupted: false, has_checkpoint: false };
        expect(await plainRepeat()).toEqual({
            distinct: true,
            lateCheckpoints: [{ success: false, error: 'session_not_active' }, { success: false, error: 'session_not_active' }],
            duringRecording: { saved: [], pending: ['recording'] },
            historySettle: { success: true, saved: [], pending: [], unsaved: [] },
            completed: ['take 1', 'take 2'],
            interrupted: [],
            rows: [savedRow, savedRow],
            violations: [],
        });
    });

    /**
     * 2. The same fast repeat when take 1's Stop did not land cleanly. `releaseFirst`: the page released before Stop's
     * save landed (supported: a release marks the take ended normally). `saveLost`: Stop's save never reached the server
     * and lands later as Retry Save, after take 2 is saved. `answerLost`: the save landed but its answer was lost, so the
     * same save is replayed after take 2. In every order, History is read after each step.
     */
    const repeatWith = async (order: 'releaseFirst' | 'saveLost' | 'answerLost') => {
        const { uid, tab } = await account(order);
        const h = watch(uid);
        const t1 = await starts(uid, tab);
        await speaks(t1, () => h.look('take 1 checkpoint'));
        if (order === 'answerLost') { expect(await stopSave(t1)).toMatchObject({ success: true }); h.saved.add(t1.take); }
        expect(await release(t1)).toMatchObject({ released: true });
        await h.look('take 1 stopped');
        const t2 = await starts(uid, tab);
        // The page's settle while take 2 records names take 1's held save (its finalized draft) and take 2; the worst case
        // (a History page that names neither) is asked too.
        const named = await settle(uid, tab, [t1.take, t2.take]);
        const unnamed = await settle(uid, tab, []);
        await h.look('take 2 recording');
        if (order === 'releaseFirst') { expect(await stopSave(t1)).toMatchObject({ success: true }); h.saved.add(t1.take); }
        await h.look('take 1 save landed');
        await speaks(t2, () => h.look('take 2 checkpoint'));
        expect(await stopSave(t2)).toMatchObject({ success: true });
        h.saved.add(t2.take);
        expect(await release(t2)).toMatchObject({ released: true });
        await h.look('take 2 saved');
        // Retry Save of take 1 (lost save), or the replay of its landed save (lost answer).
        const retry = order === 'releaseFirst' ? null : await stopSave(t1);
        if (order === 'saveLost') h.saved.add(t1.take);
        await h.look('take 1 Retry Save');
        const replay = await stopSave(t1);
        await h.look('take 1 replayed');
        const historySettle = await settle(uid, tab, []);
        await h.look('History');
        return {
            settledWhileTake2Recorded: [named.saved, unnamed.saved],
            retry: retry === null ? null : { success: retry.success, idempotent: retry.idempotent },
            replay: { success: replay.success, idempotent: replay.idempotent },
            historySettle,
            completed: (await completed(uid)).map((id) => (id === t1.take ? 'take 1' : id === t2.take ? 'take 2' : 'other')),
            interrupted: await interrupted(uid),
            violations: h.violations,
        };
    };

    it.each(['releaseFirst', 'saveLost', 'answerLost'] as const)('fast repeat when take 1\'s Stop did not land cleanly (%s): both in History exactly once, neither Interrupted', async (order) => {
        expect(await repeatWith(order)).toEqual({
            settledWhileTake2Recorded: [[], []],
            retry: order === 'releaseFirst' ? null : { success: true, idempotent: order === 'answerLost' },
            replay: { success: true, idempotent: true },
            historySettle: { success: true, saved: [], pending: [], unsaved: [] },
            completed: ['take 1', 'take 2'],
            interrupted: [],
            violations: [],
        });
    });

    /**
     * 3. THE J5.c PATH: take A is left mid-recording (its tab closes), the person comes back and starts take B right away
     * (the moment A's lease lapses). The reopened page's settle asks at mount and again on its retry while B records.
     * #2145's rule: B differs from A, appears once in Completed, never in Interrupted; A appears once, as Interrupted.
     */
    const leftThenNext = async (waitForExpiry: boolean) => {
        const { uid, tab } = await account(waitForExpiry ? 'left-wait' : 'left-now');
        const h = watch(uid);
        const a = await starts(uid, tab);
        await speaks(a, () => h.look('A checkpoint'));
        await one(uid, tab, 'SELECT public.close_app_instance($1::uuid) AS r', [tab.instance]);
        // Back in a new tab: its settle runs at mount while A's lease is still live, so it waits and retries.
        const back: Tab = { session: tab.session, instance: randomUUID() };
        const atMount = enforced ? null : await settle(uid, back, []);
        await lapses(uid);
        expect(await open(uid, back)).toBe(enforced ? true : null);
        if (waitForExpiry && !enforced) {
            // OFF: the server says A may still resume until its expiry; that time passes before the Start.
            const first = await settle(uid, back, []);
            const wait = Math.max(0, ...((first.pending ?? []) as Json[]).map((p) => Number(p.retry_after_ms)));
            await harness('SET session_replication_role = replica');
            await harness(`UPDATE public.sessions SET expires_at = expires_at - $2::interval, updated_at = updated_at - $2::interval WHERE id = $1`, [a.take, `${wait} milliseconds`]);
            await harness(`UPDATE public.active_recording_lease SET heartbeat_at = heartbeat_at - $2::interval WHERE user_id = $1`, [uid, `${wait} milliseconds`]);
            await harness('SET session_replication_role = DEFAULT');
            await settle(uid, back, []);
        }
        await h.look('back, before B', [a.take]);
        const b = await starts(uid, back);
        await h.look('B recording', [a.take]);
        // The mount settle's retry fires while B records (names B), and a History page asks naming nothing.
        const retryWhileB = await settle(uid, back, [b.take]);
        const unnamedWhileB = await settle(uid, back, []);
        await speaks(b, () => h.look('B checkpoint', [a.take]));
        expect(await stopSave(b)).toMatchObject({ success: true });
        h.saved.add(b.take);
        expect(await release(b)).toMatchObject({ released: true });
        await h.look('B saved', [a.take]);
        const historySettle = await settle(uid, back, []);
        await h.look('History', [a.take]);
        return {
            atMount: atMount === null ? null : (atMount.pending as Json[]).map((p) => p.reason),
            distinct: a.take !== b.take,
            whileB: [retryWhileB.saved, unnamedWhileB.saved],
            historySettle,
            completed: (await completed(uid)).map((id) => (id === b.take ? 'B' : id === a.take ? 'A' : 'other')),
            interrupted: (await interrupted(uid)).map((id) => (id === a.take ? 'A' : id === b.take ? 'B' : 'other')),
            a: await row(a.take),
            b: await row(b.take),
            violations: h.violations,
        };
    };

    it.each([{ waitForExpiry: false }, { waitForExpiry: true }])('J5.c path, B started right away (waited for A\'s expiry: $waitForExpiry): B once in Completed and never Interrupted; A once as Interrupted', async ({ waitForExpiry }) => {
        // B started the moment A's lease lapsed displaces A, which is recovered in that write. OFF, waiting for A's expiry,
        // the reopened page's settle recovers A first and B's Start ends it by expiry, keeping it interrupted.
        const ended = !enforced && waitForExpiry;
        expect(await leftThenNext(waitForExpiry)).toEqual({
            atMount: enforced ? null : ['recording'],
            distinct: true,
            whileB: [[], []],
            historySettle: { success: true, saved: [], pending: [], unsaved: [] },
            completed: ['B'],
            interrupted: ['A'],
            a: ended
                ? { status: 'failed', status_reason: 'tab_closed_saved_from_checkpoint', interrupted: true, has_checkpoint: false }
                : { status: 'active', status_reason: null, interrupted: true, has_checkpoint: false },
            b: { status: 'completed', status_reason: null, interrupted: false, has_checkpoint: false },
            violations: [],
        });
    });

    /**
     * 4. Two places (OFF): A still records when B takes over (force). A is displaced and recovered in that write; then A's
     * own page, revoked, saves A itself. Its exact save replaces the recovery. Registered only when OFF: ON has its own
     * check (4b), because ON never admits the second page this one needs.
     */
    if (!enforced) it('takeover: B forces the lease while A records; A\'s own late save replaces its recovery; both in History once, neither Interrupted', async () => {
        const run = async () => {
            const { uid, tab } = await account('takeover');
            const h = watch(uid);
            const a = await starts(uid, tab);
            await speaks(a);
            const other: Tab = { session: tab.session, instance: randomUUID() };
            const b = await starts(uid, other, true);
            await h.look('B took over', [a.take]);
            const aSave = await stopSave(a);
            if (aSave.success) h.saved.add(a.take);
            await h.look('A saved by its own page');
            await speaks(b);
            expect(await stopSave(b)).toMatchObject({ success: true });
            h.saved.add(b.take);
            await release(b);
            await h.look('History');
            return { aSaved: aSave.success === true, completed: (await completed(uid)).length, interrupted: await interrupted(uid), violations: h.violations };
        };
        expect(await run()).toEqual({ aSaved: true, completed: 2, interrupted: [], violations: [] });
        // NEGATIVE CONTROL: if A's own save kept its recovery, A could not be saved (it would be lost from History).
        const broken = await underMutant(M.exactSaveKeepsRecovery(), run);
        expect(broken).not.toEqual({ aSaved: true, completed: 2, interrupted: [], violations: [] });
    });

    /**
     * 4b. Two places (ON): one-instance enforcement admits one page per account, so a second page can neither open nor
     * force the lease while A records. A keeps recording, saves once, and nothing is ever Interrupted.
     */
    if (enforced) it('takeover refused: a second page cannot force the lease while A records; A saves once, nothing Interrupted', async () => {
        const prepare = async (tag: string) => {
            const { uid, tab } = await account(tag);
            const a = await starts(uid, tab);
            await speaks(a);
            return a;
        };
        const run = async (a: Take) => {
            const h = watch(a.uid);
            const other: Tab = { session: a.tab.session, instance: randomUUID() };
            const opened = await attempt(a.uid, other, 'SELECT public.open_app_instance($1::uuid) AS r', [other.instance]);
            const takeover = await attempt(a.uid, other, "SELECT public.acquire_recording_lease($1::uuid,'this browser on Linux x86_64',true) AS r", [randomUUID()]);
            await h.look('second page tried to take over');
            const aBeat = await attempt(a.uid, a.tab, 'SELECT public.heartbeat_recording_lease($1::uuid) AS r', [a.lease]);
            const aSave = await stopSave(a);
            if (aSave.success) h.saved.add(a.take);
            await release(a);
            await h.look('History');
            return {
                opened, takeover, aStillRecording: aBeat, aSaved: aSave.success === true,
                completed: (await completed(a.uid)).length, interrupted: await interrupted(a.uid), violations: h.violations,
            };
        };
        expect(await run(await prepare('takeover-refused'))).toEqual({
            opened: false,
            takeover: { acquired: false, reason: 'app_instance_not_admitted' },
            aStillRecording: { valid: true },
            aSaved: true, completed: 1, interrupted: [], violations: [],
        });
        // NEGATIVE CONTROL: with enforcement switched off (rolled back), the same second page takes over and A is displaced.
        const control = await prepare('takeover-refused-control');
        const broken = await underMutant('SELECT public.set_app_instance_enforcement(false);', () => run(control));
        expect(broken).toMatchObject({ takeover: { acquired: true, took_over: true }, aStillRecording: { valid: false } });
    });

    /**
     * 2b. Take 1's save is lost and the person, after a fast repeat, opens History LATER (past take 1's server expiry, in a
     * new tab) before take 1's Retry Save lands from the draft that page kept. Take 1 was stopped normally (its lease
     * released), so it is never recovered as Interrupted; its Retry Save then saves it once.
     */
    const historyBeforeRetry = async () => {
        const { uid, tab } = await account('later');
        const h = watch(uid);
        const t1 = await starts(uid, tab);
        await speaks(t1);
        expect(await release(t1)).toMatchObject({ released: true });
        const t2 = await starts(uid, tab);
        await speaks(t2);
        expect(await stopSave(t2)).toMatchObject({ success: true });
        h.saved.add(t2.take);
        expect(await release(t2)).toMatchObject({ released: true });
        await one(uid, tab, 'SELECT public.close_app_instance($1::uuid) AS r', [tab.instance]);
        // Six minutes pass with nothing sent: take 1 is past its server expiry (5 min after its last beat).
        await harness('SET session_replication_role = replica');
        await harness("UPDATE public.sessions SET expires_at = expires_at - interval '6 minutes', updated_at = updated_at - interval '6 minutes' WHERE user_id = $1 AND status = 'active'", [uid]);
        await harness('SET session_replication_role = DEFAULT');
        await lapses(uid);
        const back: Tab = { session: tab.session, instance: randomUUID() };
        expect(await open(uid, back)).toBe(enforced ? true : null);
        // History in the new tab, at its worst: its settle names nothing.
        const historySettle = await settle(uid, back, []);
        await h.look('History before Retry Save');
        const retry = await stopSave(t1, back);
        if (retry.success) h.saved.add(t1.take);
        await h.look('take 1 Retry Save');
        return { historySettle, retry: retry.success === true, completed: (await completed(uid)).length, interrupted: await interrupted(uid), violations: h.violations };
    };

    it('fast repeat, take 1\'s save lost, History opened later in a new tab before its Retry Save: take 1 never Interrupted, then saved once', async () => {
        expect(await historyBeforeRetry()).toEqual({
            historySettle: { success: true, saved: [], pending: [], unsaved: [] },
            retry: true, completed: 2, interrupted: [], violations: [],
        });
    });

    it('NEGATIVE CONTROL: if settle also took stopped (released) takes, take 1 would be marked Interrupted here', async () => {
        const broken = await underMutant(M.settlesReleasedTakes(), historyBeforeRetry);
        expect(broken.violations.some((v) => v.includes('marked Interrupted'))).toBe(true);
    });
});
