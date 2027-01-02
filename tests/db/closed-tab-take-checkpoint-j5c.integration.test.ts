// @vitest-environment node
// J5.c (Sam, ledger Dec 7 21:01Z): "The lost original take gates J5.c; neither copy nor recovery of a later take makes data
// loss a PASS. A reproduced loss is a launch blocker."
// PO decision (Dec 7 22:59Z): "show a recovered take in History as interrupted, exclude it from Progress and coaching, and
// never upload audio or transcript to recover it"; "they don't count toward Progress, comparisons, or coaching".
//
// THE LOSS, in the real client order: a Private take records (lease, row, the immediate billing heartbeat, lease beats),
// the tab closes mid-recording (pagehide sends only close_app_instance), time passes, the person reopens and the next Start
// records. Today nothing of the take survives the page, so the left take's row stays `active` with no numbers: lost.
//
// THE FIX (20261208010000): with saving on, the recording page writes a content-free checkpoint every 5 s
// (checkpoint_session), built by the real client builder (buildTakeCheckpoint). Once the take's own page can no longer be
// recording it, the account's page recovers it once from that checkpoint (settle_closed_tab_takes): the numbers move into
// the take's own column (interrupted_metrics), which only History reads, as interrupted. NOTHING ELSE about the take
// changes: it is not ended, saved, billed or released, so whatever its own page could do with it on main (save it, Retry
// Save it, replay a save whose answer was lost, discard it) it still can, and that exact outcome replaces the recovery
// (Sam, Dec 8: "The cleanup must not turn a normal Stop or an ambiguous Stop into an interrupted take that blocks Retry
// Save"). "Can no longer be recording it": under ON the caller is the admitted page and the take was measured by another
// page; under OFF its server expiry (5 min after its last beat) has passed. Until then the server answers `may_resume`
// with when it next decides, and these checks let exactly that much time pass. Main's own end by expiry (the next Start's
// sweep) keeps a recovered take as interrupted; a take displaced by the next Start is recovered in that same write (the
// fence lets nothing write it later). If nobody ever comes back, the owner-only expiry job deletes the checkpoint one hour
// after the take's server expiry, and nothing else: the take is left as main leaves it.
//
// This file runs on the real migration chain, offline (PGlite), with one-instance enforcement OFF and ON. Run with the
// candidate removed from backend/supabase/migrations to see today's result: the regression case fails on the outcome
// (the left take is not in History), and every check fails outright (the fix is not installed).
//
// CHECKS, each proven twice: it holds with the fix, and it FAILS against a mutant of the fix with that one guard removed
// (run in a transaction and rolled back). Interrupted, not completed: Progress, streak, obligations, analytics and the
// earlier takes' transcripts are unchanged by a recovery. Save eligibility unchanged (J4.a, J4.b, ambiguous Stop): a late
// Retry Save and its replay save the take once, exactly, uncharged, whether or not it was recovered first and whether or
// not its checkpoint expired. Permission: nothing is kept or recovered without saving on, and turning it off drops what was
// kept. Cleanup: a checkpoint never outlives its take or its keep; nobody coming back still deletes it on its keep, not one
// second before. Exactly once, only when its page can no longer be recording it: pending at the server's own answers, one
// recovery, never again. An offline tab is never displaced, recovered behind its back or charged again: back online it
// records on and saves its own take. No second charge: billing is untouched and the recovered length never exceeds what
// was billed. A live lease is never ended; a take its own page saved is never touched; stale and foreign writes are
// refused; no text is ever stored.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { buildTakeCheckpoint, type TakeCheckpoint } from '@/utils/takeCheckpoint';
import { deriveNextActionSignal } from '@/utils/nextAction';
import { executableText } from '../deps/lib/source-text';
import { ENFORCE_SQL, chargeSql, keepBoundaryOf, keepBoundarySql, retentionReceipt } from '../billing/user-journey/closedTabRetention';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const CANDIDATE_FILE = '20261208010000_closed_tab_take_checkpoint_j5c.sql';
const CANDIDATE_PRESENT = existsSync(resolve(DIR, CANDIDATE_FILE));
const CANDIDATE_SQL = CANDIDATE_PRESENT ? readFileSync(resolve(DIR, CANDIDATE_FILE), 'utf8') : '';
/** The client's two History reads, as SQL (lib/storage.ts): the completed list every Progress reader and the data export
 *  share (exportData reads getSessionHistory), and the interrupted list History alone shows. */
const COMPLETED_LIST = 'SELECT coalesce(jsonb_agg(id ORDER BY created_at), \'[]\') AS r FROM public.sessions WHERE user_id = $1 AND (status IS NULL OR status = \'completed\')';
const INTERRUPTED_LIST = "SELECT coalesce(jsonb_agg(id ORDER BY created_at), '[]') AS r FROM public.sessions WHERE user_id = $1 AND status IN ('active', 'failed') AND interrupted_metrics IS NOT NULL";
/** Every public function (definition + grants), trigger, policy and sessions column grant, to show the fix replaces none. */
const SCHEMA_SNAPSHOT = `SELECT jsonb_build_object(
  'functions', (SELECT coalesce(jsonb_object_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
                   md5(pg_get_functiondef(p.oid)) || ':' || coalesce(p.proacl::text, '')), '{}')
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'),
  'triggers', (SELECT coalesce(jsonb_object_agg(t.tgrelid::regclass::text || '.' || t.tgname, md5(pg_get_triggerdef(t.oid))), '{}')
               FROM pg_trigger t WHERE NOT t.tgisinternal),
  'policies', (SELECT coalesce(jsonb_object_agg(schemaname || '.' || tablename || '.' || policyname,
                   md5(coalesce(qual, '') || '|' || coalesce(with_check, '') || '|' || cmd || '|' || roles::text)), '{}') FROM pg_policies),
  'sessionGrants', (SELECT coalesce(jsonb_agg(grantee || ':' || privilege_type || ':' || column_name ORDER BY grantee, privilege_type, column_name), '[]')
               FROM information_schema.column_privileges WHERE table_schema = 'public' AND table_name = 'sessions'
               AND column_name NOT IN ('take_checkpoint', 'interrupted_metrics', 'take_checkpoint_instance', 'transcript_points'))) AS r`;
type Snapshot = { functions: Record<string, string>; triggers: Record<string, string>; policies: Record<string, string>; sessionGrants: string[] };
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
type Json = Record<string, unknown>;
type Tab = { session: string; instance: string };
const SIGN_IN = `
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'role', nullif(current_setting('request.jwt.claim.role', true), ''),
    'session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')))
$f$;`;
const MODES = [
    { mode: 'one-instance enforcement OFF', enforced: false },
    { mode: 'one-instance enforcement ON', enforced: true },
];
// What the person said by each checkpoint: committed text only, read to count, never sent.
const SPOKEN = [
    'so um today I want to talk about how our team plans the quarter',
    'so um today I want to talk about how our team plans the quarter and uh why we start with the customer',
    'so um today I want to talk about how our team plans the quarter and uh why we start with the customer like every time we review the roadmap',
];
const PAUSES = { totalPauses: 3, averagePauseDuration: 0.8, longestPause: 1.6, pausesPerMinute: 12, silencePercentage: 14, transitionPauses: 1, extendedPauses: 0 };
const checkpointAt = (i: number): TakeCheckpoint => {
    const c = buildTakeCheckpoint({ transcript: SPOKEN[i], durationSeconds: 5 * (i + 1), pauseMetrics: PAUSES });
    if (!c) throw new Error('the client builder made no checkpoint for a take Stop would save');
    return c;
};
/** The one next action Stop's save sends for these numbers (the client's own rule). */
const nextOf = (c: TakeCheckpoint) => deriveNextActionSignal({ durationSeconds: c.duration_seconds, wordCount: c.total_words,
    wpm: c.wpm, countedFillerTotal: Object.values(c.filler_counts).reduce((x, y) => x + y, 0), clarityScore: c.clarity_score });

/**
 * The client's own History reads, parsed from frontend/src/lib/storage.ts rather than restated: the list's columns
 * (SESSION_ANALYSIS_COLUMNS), a reopened take's (SESSION_DETAIL_COLUMNS) and the interrupted list's select. The list
 * filter and the interrupted filters are checked to be the ones the SQL below mirrors. Any entry this cannot parse fails.
 */
const clientReads = () => {
    const src = executableText(readFileSync(resolve(process.cwd(), 'frontend/src/lib/storage.ts'), 'utf8'), 'slash');
    const columns = (name: string, stack: string[] = []): string[] => {
        if (stack.includes(name)) throw new Error(`cyclic column spread: ${[...stack, name].join(' -> ')}`);
        const m = new RegExp(`const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`).exec(src);
        if (!m) throw new Error(`no ${name} in storage.ts`);
        return m[1].split(',').map((e) => e.trim()).filter((e) => e !== '').flatMap((e) => {
            const spread = /^\.\.\.([A-Z_]+)$/.exec(e);
            if (spread) return columns(spread[1], [...stack, name]);
            const q = /^'([a-z_]+)'$/.exec(e);
            if (!q) throw new Error(`unparsed column entry in ${name}: ${JSON.stringify(e)}`);
            return [q[1]];
        });
    };
    const body = (fn: string) => {
        const start = src.indexOf(`export const ${fn} = async`);
        if (start < 0) throw new Error(`no ${fn} in storage.ts`);
        return src.slice(start, src.indexOf('\n};', start));
    };
    const history = body('getSessionHistory');
    if (!history.includes(".or('status.is.null,status.eq.completed')") || !history.includes('runQuery(SESSION_ANALYSIS_SELECT)')) {
        throw new Error('getSessionHistory no longer reads completed takes through SESSION_ANALYSIS_SELECT');
    }
    if (!body('getSessionById').includes('runQuery(SESSION_DETAIL_SELECT)')) throw new Error('getSessionById no longer reads SESSION_DETAIL_SELECT');
    const interrupted = body('getInterruptedTakes');
    for (const f of [".in('status', ['active', 'failed'])", ".not('interrupted_metrics', 'is', null)",
        ".order('created_at', { ascending: false })", '.limit(2)']) {
        if (!interrupted.includes(f)) throw new Error(`getInterruptedTakes no longer filters ${f}`);
    }
    const sel = /\.select\('([a-z_, ]+)'\)/.exec(interrupted);
    if (!sel) throw new Error('getInterruptedTakes select not found');
    return { list: columns('SESSION_ANALYSIS_COLUMNS'), detail: columns('SESSION_DETAIL_COLUMNS'), interrupted: sel[1].split(',').map((c) => c.trim()) };
};

describe.each(MODES)('J5.c: a take whose tab closed mid-recording is recovered, as interrupted, from its checkpoint, $mode', ({ enforced }) => {
    let db: PGlite;
    let fixInstalled = false;
    /** On today's chain these controls cannot run: fail them outright rather than pass vacuously. */
    const requireFix = () => { if (!fixInstalled) throw new Error('the fix is not installed: checkpoint_session and settle_closed_tab_takes are missing'); };
    /** The schema just before and just after the candidate migration (null on today's chain). */
    let beforeFix: Snapshot | null = null;
    /** Functions added by reviewed migrations allowlisted after J5.c (J6's app-instance release and handoff), not by the fix. */
    let laterFunctions: string[] = [];
    let laterTriggers: string[] = [];
    let laterChangedFunctions: string[] = [];
    let laterRemovedFunctions: string[] = [];
    let j5cInstalled: Snapshot | null = null;
    const snapshot = async () => (await db.query<{ r: Snapshot }>(SCHEMA_SNAPSHOT)).rows[0].r;
    const ready = (async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        await db.exec(SIGN_IN);
        let mine = 0;
        let afterFix: Snapshot | null = null;
        for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) {
            if (file === CANDIDATE_FILE) beforeFix = await snapshot();
            await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
            if (file === CANDIDATE_FILE) { mine += 1; afterFix = await snapshot(); }
        }
        if (afterFix) {
            const fixed = afterFix as Snapshot;
            j5cInstalled = fixed;
            const final = await snapshot();
            laterFunctions = Object.keys(final.functions).filter((k) => !(k in fixed.functions)).sort();
            laterTriggers = Object.keys(final.triggers).filter((k) => !(k in fixed.triggers)).sort();
            laterChangedFunctions = Object.keys(fixed.functions).filter((k) => k in final.functions && final.functions[k] !== fixed.functions[k]).sort();
            laterRemovedFunctions = Object.keys(fixed.functions).filter((k) => !(k in final.functions)).sort();
        }
        // Setup guard: the candidate, when present, was applied exactly once.
        if (mine !== (CANDIDATE_PRESENT ? 1 : 0)) throw new Error(`candidate migration consumed ${mine} times`);
        fixInstalled = (await db.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('checkpoint_session','settle_closed_tab_takes')")).rows[0].n === 2;
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
        await db.query('SELECT public.set_app_instance_enforcement($1)', [enforced]);
        const state = (await db.query<{ enforced: boolean }>('SELECT enforced FROM public.app_instance_rollout WHERE singleton')).rows;
        if (state.length !== 1 || state[0].enforced !== enforced) throw new Error(`enforcement is not ${enforced}`);
    })();
    afterAll(async () => { await db?.close(); });

    /** True while a scenario runs against a mutant inside one transaction (rolled back afterwards). */
    let inMutant = false;
    async function asTab<T>(uid: string, tab: Tab | null, work: () => Promise<T>, role = 'authenticated'): Promise<T> {
        await ready;
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)", [uid, role]);
        await db.query("SELECT set_config('request.jwt.claim.session_id',$1,false), set_config('request.headers',$2,false)",
            [tab?.session ?? '', JSON.stringify(tab ? { 'x-speaksharp-app-instance': tab.instance } : {})]);
        // Inside a mutant's transaction a refused call must not abort the scenario: each call gets its own savepoint.
        if (inMutant) await db.exec('SAVEPOINT tab_call');
        await db.exec(`SET ROLE ${role}`);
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
    const refusal = async (uid: string, tab: Tab | null, sql: string, params: unknown[] = [], role = 'authenticated') => {
        try { await asTab(uid, tab, () => db.query(sql, params), role); return 'ok'; } catch (e) { return (e as Error).message; }
    };
    /** The call's own answer, or the refusal it raised: either way nothing is assumed. */
    const attempt = async (uid: string, tab: Tab | null, sql: string, params: unknown[] = []): Promise<Json> => {
        try { return await one<Json>(uid, tab, sql, params); } catch (e) { return { refused: (e as Error).message }; }
    };
    /** Harness only, never product: time passing, written with no request claims so no app trigger sees a user. */
    const harness = async (sql: string, params: unknown[] = []) => {
        await ready;
        await db.query("SELECT set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claim.role','',false), set_config('request.jwt.claim.session_id','',false), set_config('request.headers','',false)");
        await db.query(sql, params);
    };

    const open = (uid: string, tab: Tab) => one<boolean | null>(uid, tab, 'SELECT public.open_app_instance($1::uuid) AS r', [tab.instance]);
    /** A throwaway local account. saveOn: the person's saving choice (#1835), on unless a case says otherwise. */
    const account = async (tag: string, saveOn = true) => {
        await ready;
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `j5c-ckpt-${tag}-${uid}@example.test`]);
        await asTab(uid, null, () => db.query('SELECT public.set_practice_privacy_choices_v1($1::boolean,false,NULL)', [saveOn]));
        const session = randomUUID();
        await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [session, uid]);
        const tab: Tab = { session, instance: randomUUID() };
        expect(await open(uid, tab)).toBe(enforced ? true : null);
        return { uid, tab };
    };
    const reopen = (tab: Tab): Tab => ({ session: tab.session, instance: randomUUID() });
    const acquire = (uid: string, tab: Tab, lease: string) =>
        one(uid, tab, "SELECT public.acquire_recording_lease($1::uuid,'this browser on Linux x86_64',false) AS r", [lease]);
    const leaseBeat = (uid: string, tab: Tab, lease: string) => one(uid, tab, 'SELECT public.heartbeat_recording_lease($1::uuid) AS r', [lease]);
    const billingBeat = (uid: string, tab: Tab, take: string) => one(uid, tab, 'SELECT public.heartbeat_session($1::uuid,30) AS r', [take]);
    const startTake = async (uid: string, tab: Tab, lease: string) => {
        const r = await one(uid, tab, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic J5.c take', duration: 0, total_words: 0, lease_id: lease })]);
        expect(r.error ?? null).toBeNull();
        return (r.new_session as { id: string }).id;
    };
    /** The checkpoint RPC as the page sends it; today's page has none, so it sends nothing. */
    const checkpoint = async (uid: string, tab: Tab, take: string, c: unknown): Promise<Json | null> => (fixInstalled
        ? one(uid, tab, 'SELECT public.checkpoint_session($1::uuid,$2::jsonb) AS r', [take, JSON.stringify(c)])
        : null);
    /** The reopened page's settle; today's page has nothing to call. */
    const settle = async (uid: string, tab: Tab, except: string[] = []): Promise<Json | null> => (fixInstalled
        ? one(uid, tab, 'SELECT public.settle_closed_tab_takes($1::uuid[]) AS r', [except])
        : null);
    /** A Start, recording: lease, row, the immediate billing beat (30 s), a lease beat. */
    const startsRecording = async (uid: string, tab: Tab) => {
        const lease = randomUUID();
        expect(await acquire(uid, tab, lease)).toMatchObject({ acquired: true });
        const take = await startTake(uid, tab, lease);
        expect(await billingBeat(uid, tab, take)).toMatchObject({ success: true });
        expect(await leaseBeat(uid, tab, lease)).toMatchObject({ valid: true });
        return { uid, tab, lease, take };
    };
    const recording = async (tag: string, saveOn = true) => {
        const { uid, tab } = await account(tag, saveOn);
        return startsRecording(uid, tab);
    };
    /** A whole take its own page saved: Start, 30 s billed, Stop's completed save (#1306: numbers, the one next action,
     *  the transcript, kept because saving is on), then the lease released. */
    const stopsAndSaves = async (uid: string, tab: Tab, said: string) => {
        const t = await startsRecording(uid, tab);
        const c = buildTakeCheckpoint({ transcript: said, durationSeconds: 30, pauseMetrics: PAUSES });
        if (!c) throw new Error('no numbers for a whole take');
        const next = deriveNextActionSignal({ durationSeconds: 30, wordCount: c.total_words, wpm: c.wpm,
            countedFillerTotal: Object.values(c.filler_counts).reduce((x, y) => x + y, 0), clarityScore: c.clarity_score });
        expect(await stops(uid, tab, t.take, c, next, said)).toMatchObject({ success: true });
        expect(await one(uid, tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [t.lease])).toMatchObject({ released: true });
        return t.take;
    };
    /** Stop's completed save, as the page sends it. */
    const stops = (uid: string, tab: Tab, take: string, c: TakeCheckpoint, next: unknown, said: string | null) =>
        attempt(uid, tab, 'SELECT public.complete_session_v2($1::uuid,\'completed\',$2,NULL,$3::jsonb,$4,$5,$6,$7::jsonb,$8::jsonb,$9) AS r',
            [take, c.duration_seconds, JSON.stringify(next), c.total_words, c.clarity_score, c.wpm,
                JSON.stringify(c.filler_counts), JSON.stringify(c.pause_metrics), said]);
    /** The page records for 15 s: three lease beats and, with the fix, three checkpoints. */
    const speaks = async (a: { uid: string; tab: Tab; lease: string; take: string }) => {
        for (let i = 0; i < 3; i += 1) {
            expect(await leaseBeat(a.uid, a.tab, a.lease)).toMatchObject({ valid: true });
            const r = await checkpoint(a.uid, a.tab, a.take, checkpointAt(i));
            if (fixInstalled) expect(r).toEqual({ success: true });
        }
    };
    /** The tab closes mid-recording: pagehide sends only the app-instance close (refused under ON while the lease is live). */
    const closesTab = async (a: { uid: string; tab: Tab }) => {
        await one(a.uid, a.tab, 'SELECT public.close_app_instance($1::uuid) AS r', [a.tab.instance]);
    };
    /** Time passes with nothing sent: the lease's last beat ages past 15 s and, under ON, the slot passes its deadline. */
    const lapses = async (uid: string) => {
        await harness("UPDATE public.active_recording_lease SET heartbeat_at = now() - interval '16 seconds' WHERE user_id = $1", [uid]);
        await harness("UPDATE public.active_app_instance SET deadline = now() - interval '1 second' WHERE user_id = $1", [uid]);
    };
    /** Time passes by exactly `ms` for the account's open takes (or only `takes`) and the lease they hold: their expiry,
     *  last change and lease beat move back by that much. The app-instance slot's deadline moves too only when `offline`
     *  (its page sends nothing, not even its slot renewal); a page that stays open keeps renewing its slot. Harness only:
     *  triggers are bypassed so nothing but the clocks moves, as if the time had really passed with nothing sent. */
    const ages = async (uid: string, ms: number, takes: string[] | null = null, offline = false) => {
        const by = `${Math.max(0, Math.ceil(ms))} milliseconds`;
        await harness('SET session_replication_role = replica');
        try {
            await harness(`UPDATE public.active_recording_lease SET heartbeat_at = heartbeat_at - $2::interval WHERE user_id = $1
                AND ($3::uuid[] IS NULL OR lease_id IN (SELECT lease_id FROM public.sessions WHERE id = ANY($3::uuid[])))`, [uid, by, takes]);
            await harness(`UPDATE public.sessions SET expires_at = expires_at - $2::interval, updated_at = updated_at - $2::interval
                WHERE user_id = $1 AND status = 'active' AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`, [uid, by, takes]);
            if (offline) await harness('UPDATE public.active_app_instance SET deadline = deadline - $2::interval WHERE user_id = $1', [uid, by]);
        } finally {
            await harness('SET session_replication_role = DEFAULT');
        }
    };
    type Pending = { session_id: string; reason: string; retry_after_ms: number };
    const pendingOf = (r: Json | null) => ((r?.pending ?? []) as Pending[]);
    /** Until the left take's own page can no longer be recording it, the server answers `may_resume` with when it next
     *  decides. OFF: that is the take's server expiry, so the page asks, and time passes by exactly the server's
     *  retry_after_ms. ON: the account's admitted page decides at once, so there is nothing to wait for and nothing is asked. */
    const waitPasses = async (uid: string, tab: Tab, except: string[] = [], takes: string[] | null = null) => {
        if (enforced) return null;
        const r = await settle(uid, tab, except);
        const waits = pendingOf(r).filter((p) => p.reason === 'may_resume');
        if (waits.length) await ages(uid, Math.max(...waits.map((p) => p.retry_after_ms)), takes);
        return r;
    };
    /** The server's own keep for a take (the same rule its settle and expiry job read), in ms from now. */
    const keepLeft = async (take: string) => Number((await db.query<{ ms: string }>(
        `SELECT ceil(extract(epoch FROM (public._ss_take_checkpoint_kept_until_j5c(s.expires_at, l.heartbeat_at, s.updated_at) - now())) * 1000)::bigint AS ms
         FROM public.sessions s LEFT JOIN public.active_recording_lease l ON l.user_id = s.user_id AND l.lease_id = s.lease_id
         WHERE s.id = $1`, [take])).rows[0].ms);
    /** One run of the scheduled expiry job, as the scheduler runs it (the owner, no request claims). */
    const expiryRuns = async () => {
        await harness('SELECT 1');
        return (await db.query<{ n: number }>('SELECT public.expire_take_checkpoints_j5c() AS n')).rows[0].n;
    };
    /** The take's row as the checks read it. Today's chain has neither new column, so there the row reads as having no
     *  checkpoint and no interrupted numbers, and the regression fails on what happened to the take (still active, not
     *  in History), not on the schema. With the fix the columns are read as they are. */
    const row = async (id: string) => (await db.query<Json>(
        `SELECT status, status_reason, duration, total_words, wpm, clarity_score, filler_counts, pause_metrics,
                next_action_signal, transcript, ${fixInstalled
                    ? 'take_checkpoint IS NOT NULL AS has_checkpoint'
                    : 'false AS has_checkpoint'}, recording_fenced_reason,
                lease_released_at IS NOT NULL AS released, ${fixInstalled ? 'interrupted_metrics' : 'NULL::jsonb AS interrupted_metrics'}
         FROM public.sessions WHERE id = $1`, [id])).rows[0];
    /** Every column of the row, to name exactly which ones a write changed. */
    const fullRow = async (id: string) => (await db.query<{ r: Json }>('SELECT to_jsonb(s) AS r FROM public.sessions s WHERE id = $1', [id])).rows[0].r;
    const changed = (before: Json, after: Json) => Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).sort();
    /** The person's saving choice, changed as the settings page changes it (optimistic revision, #1835). */
    const setSaving = async (uid: string, tab: Tab | null, on: boolean) => {
        const rev = (await db.query<{ v: number }>('SELECT choice_revision AS v FROM public.practice_privacy_choices WHERE user_id = $1', [uid])).rows[0].v;
        await asTab(uid, tab, () => db.query('SELECT public.set_practice_privacy_choices_v1($1::boolean,false,$2::int)', [on, rev]));
    };
    const rowsOf = async (uid: string) => (await db.query<{ id: string; status: string }>(
        'SELECT id, status FROM public.sessions WHERE user_id = $1 ORDER BY created_at', [uid])).rows;
    const leaseOf = async (uid: string) => (await db.query<{ lease_id: string; live: boolean }>(
        "SELECT lease_id, heartbeat_at >= now() - interval '15 seconds' AS live FROM public.active_recording_lease WHERE user_id=$1", [uid])).rows[0] ?? null;

    const interrupted = async (uid: string) => (await db.query<{ r: string[] }>(INTERRUPTED_LIST, [uid])).rows[0].r;
    const completed = async (uid: string) => (await db.query<{ r: string[] }>(COMPLETED_LIST, [uid])).rows[0].r;
    /** Billing as it stands: the profile's usage counters and every billing beat (usage_checkpoints). */
    const billing = async (uid: string) => (await db.query<{ r: Json }>(
        `SELECT jsonb_build_object('daily', p.daily_usage_seconds, 'native', p.native_usage_seconds, 'cloud', p.cloud_usage_seconds,
                'total', p.usage_seconds,
                'beats', (SELECT count(*) FROM public.usage_checkpoints u WHERE u.user_id = p.id),
                'billed', (SELECT coalesce(sum(u.incremental_seconds), 0) FROM public.usage_checkpoints u WHERE u.user_id = p.id)) AS r
         FROM public.user_profiles p WHERE p.id = $1`, [uid])).rows[0].r;
    /** Everything Progress, comparisons and coaching read, as the account's own page reads it, plus the earlier takes'
     *  kept transcripts (retention converges on completed saves only). */
    const progressReads = async (uid: string, tab: Tab, earlier: string[]) => ({
        analytics: await one(uid, tab, 'SELECT public.get_analytics_summary($1::uuid) AS r', [uid]),
        streak: await one(uid, tab, 'SELECT public.get_practice_streak() AS r'),
        obligations: await one(uid, tab, 'SELECT public.get_progress_obligations() AS r'),
        completed: await completed(uid),
        transcripts: (await db.query('SELECT transcript, transcript_state FROM public.sessions WHERE id = ANY($1::uuid[]) ORDER BY created_at', [earlier])).rows,
    });
    /** A take recorded for 15 s, its tab closed, the lease lapsed, and the person back in a new tab. */
    const leftAndBack = async (a: { uid: string; tab: Tab; lease: string; take: string }, talk = true) => {
        if (talk) await speaks(a);
        await closesTab(a);
        await lapses(a.uid);
        const b = reopen(a.tab);
        expect(await open(a.uid, b)).toBe(enforced ? true : null);
        return b;
    };

    // MUTANTS: the fix with one guard removed, compiled from the migration's own text. Each runs inside one transaction
    // that is rolled back, so a mutant never outlives its scenario.
    const fnSql = (name: string) => {
        const start = CANDIDATE_SQL.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
        const end = CANDIDATE_SQL.indexOf('\n$$;', start);
        if (start < 0 || end < 0) throw new Error(`${name} is not in the candidate migration`);
        return CANDIDATE_SQL.slice(start, end + 4);
    };
    const mutant = (name: string, ...pairs: [string, string][]) => pairs.reduce((sql, [find, replace]) => {
        const n = sql.split(find).length - 1;
        if (n !== 1) throw new Error(`mutant anchor found ${n} times in ${name}: ${find}`);
        return sql.replace(find, () => replace);
    }, fnSql(name));
    const underMutant = async <T>(sql: string | null, scenario: () => Promise<T>): Promise<T> => {
        await ready;
        if (sql === null) return scenario();
        await db.exec('BEGIN');
        inMutant = true;
        try {
            await db.exec(sql);
            return await scenario();
        } finally {
            inMutant = false;
            await db.exec('ROLLBACK');
        }
    };
    /** The guard holds with the fix and the same check fails without it. */
    const provenBy = async <T>(guard: string, scenario: () => Promise<T>, expected: T) => {
        const held = await underMutant(null, scenario);
        expect(held, 'with the fix').toEqual(expected);
        const broken = await underMutant(guard, scenario);
        expect(broken, 'without the guard').not.toEqual(expected);
        return broken;
    };
    /** The recovery itself, as the migration writes it: the numbers move into the take's own interrupted column. */
    const RECOVERY = "SET interrupted_metrics = jsonb_set(v_ckpt, '{duration_seconds}', to_jsonb(v_duration)),\n                take_checkpoint = NULL, take_checkpoint_instance = NULL\n            WHERE id = r.id AND user_id = v_uid AND status = 'active';";
    const M = {
        /** Save the recovered take the way Stop saves a take: completed, its numbers in the row's metric columns, a next
         *  action (the design the PO ruled out). */
        completedNotInterrupted: () => mutant('settle_closed_tab_takes',
            [`UPDATE public.sessions\n            ${RECOVERY}`,
                `PERFORM public.complete_session_v2(r.id, 'completed', v_duration, NULL, '${JSON.stringify(
                    deriveNextActionSignal({ durationSeconds: 15, wordCount: 30, wpm: 120, countedFillerTotal: 2, clarityScore: 90 })).replace(/'/g, "''")}'::jsonb,
                (v_ckpt->>'total_words')::int, (v_ckpt->>'clarity_score')::double precision, (v_ckpt->>'wpm')::double precision,
                v_ckpt->'filler_counts', v_ckpt->'pause_metrics', NULL);`]),
        /** The recovery also ENDS the take (as first written): a page that still holds the exact save can no longer save it. */
        settleEndsTakes: () => mutant('settle_closed_tab_takes',
            ["take_checkpoint = NULL, take_checkpoint_instance = NULL\n            WHERE id = r.id AND user_id = v_uid AND status = 'active';",
                "take_checkpoint = NULL, take_checkpoint_instance = NULL, status = 'failed', updated_at = now()\n            WHERE id = r.id AND user_id = v_uid AND status = 'active';"]),
        checkpointIgnoresConsent: () => mutant('checkpoint_session',
            ['IF NOT EXISTS (SELECT 1 FROM public.practice_privacy_choices c\n                   WHERE c.user_id = v_uid AND c.transcript_save AND c.consent_version = 1) THEN',
                'IF false THEN']),
        settleIgnoresConsent: () => mutant('settle_closed_tab_takes', ['IF NOT v_save_on THEN', 'IF false THEN'],
            ['IF NOT v_save_on AND r.take_checkpoint IS NOT NULL THEN', 'IF false THEN']),
        noCleanupTrigger: () => 'DROP TRIGGER zz_take_checkpoint_ends_with_take_j5c ON public.sessions;',
        noDisplacementTrigger: () => 'DROP TRIGGER zz_take_checkpoint_on_displacement_j5c ON public.sessions;',
        settlesEndedTakes: () => mutant('settle_closed_tab_takes',
            ["WHERE s.user_id = v_uid AND s.status = 'active' AND s.lease_id IS NOT NULL", 'WHERE s.user_id = v_uid AND s.lease_id IS NOT NULL']),
        /** Forget that a take was already recovered: every later settle reports it again. */
        forgetsRecovered: () => mutant('settle_closed_tab_takes',
            ['AND NOT (s.interrupted_metrics IS NOT NULL AND s.take_checkpoint IS NULL)', 'AND true']),
        savesMoreThanBilled: () => mutant('settle_closed_tab_takes',
            ["v_duration := LEAST((v_ckpt->>'duration_seconds')::int, COALESCE(r.duration, 0));", "v_duration := (v_ckpt->>'duration_seconds')::int;"]),
        billsTheRecovery: () => mutant('settle_closed_tab_takes',
            ["v_saved := v_saved || jsonb_build_object('session_id', r.id, 'duration_seconds', v_duration);",
                "v_saved := v_saved || jsonb_build_object('session_id', r.id, 'duration_seconds', v_duration);\n            PERFORM public.update_user_usage(v_duration, 'private', r.id);"]),
        endsLiveTakes: () => mutant('settle_closed_tab_takes',
            ["IF r.recording_fenced_reason IS NULL AND v_found AND v_lease.lease_id = r.lease_id\n           AND v_lease.heartbeat_at >= now() - interval '15 seconds' THEN",
                'IF false THEN']),
        lapsedLeaseMeasures: () => mutant('checkpoint_session', ["OR v_lease.heartbeat_at < now() - interval '15 seconds' THEN", 'THEN']),
        /** Recover a left take as soon as its lease lapses, whether or not its own page may still be recording it (offline). */
        recoversResumableTakes: () => mutant('settle_closed_tab_takes',
            ['IF (v_enforced AND v_instance IS NOT NULL AND r.take_checkpoint_instance = v_instance)\n           OR (NOT v_enforced AND v_expiry > now()) THEN',
                'IF false THEN']),
        /** A take that records again keeps its earlier recovery: History shows it interrupted while it records. */
        recordsAgainKeepsRecovery: () => mutant('checkpoint_session', ['interrupted_metrics = NULL, updated_at = now()', 'updated_at = now()']),
        /** The take's own exact save keeps the recovery instead of replacing it. */
        exactSaveKeepsRecovery: () => mutant('_ss_take_checkpoint_ends_with_take_j5c', ['NEW.interrupted_metrics := NULL;', 'NULL;']),
        /** Let any page of the account decide under ON, admitted or not. */
        anyPageDecides: () => mutant('settle_closed_tab_takes',
            ['IF v_enforced AND NOT public._ss_app_instance_holds(v_instance, true) THEN', 'IF false THEN']),
        /** No expiry job: a checkpoint is deleted only if someone comes back (today's chain plus the checkpoint). */
        noExpiryJob: () => mutant('expire_take_checkpoints_j5c', ['WHERE s.id = (SELECT x.id', 'WHERE false AND s.id = (SELECT x.id']),
        /** The job ENDS the take at its keep (as first written) instead of deleting only the checkpoint. */
        jobEndsTakes: () => mutant('expire_take_checkpoints_j5c',
            ['SET take_checkpoint = NULL, take_checkpoint_instance = NULL\n            WHERE s.id = (SELECT x.id',
                "SET status = 'failed', updated_at = now()\n            WHERE s.id = (SELECT x.id"]),
        /** A job that does not wait for the keep: it deletes a left take's checkpoint an hour early, while recovery is allowed. */
        expiresEarly: () => mutant('expire_take_checkpoints_j5c',
            ['s.updated_at) <= now()\n        ORDER BY', "s.updated_at) <= now() + interval '1 hour'\n        ORDER BY"],
            ['s.updated_at) <= now();', "s.updated_at) <= now() + interval '1 hour';"]),
        /** A keep that ignores the take's own lease: a take still beating its lease could lose its checkpoint to the job. */
        keepIgnoresLease: () => mutant('_ss_take_checkpoint_kept_until_j5c',
            ["GREATEST(p_expires_at, p_lease_beat + interval '5 minutes')", 'p_expires_at']),
        /** Main's end by expiry drops a recovered take's numbers instead of keeping it as interrupted. */
        sweepDropsTheRecovery: () => mutant('_ss_take_checkpoint_ends_with_take_j5c',
            ["IF NEW.interrupted_metrics IS NOT NULL THEN\n                NEW.status_reason := 'tab_closed_saved_from_checkpoint';",
                'IF NEW.interrupted_metrics IS NOT NULL THEN\n                NEW.interrupted_metrics := NULL;']),
        /** An end by expiry drops a not-yet-recovered take's numbers instead of saving it as interrupted. */
        expiryDropsTheTake: () => mutant('_ss_take_checkpoint_ends_with_take_j5c', ['IF v_duration >= 5 THEN', 'IF false THEN']),
        /** An end by expiry saves the take even when its owner turned saving off. */
        expiryIgnoresConsent: () => mutant('_ss_take_checkpoint_ends_with_take_j5c',
            ['AND EXISTS (SELECT 1 FROM public.practice_privacy_choices c\n                           WHERE c.user_id = NEW.user_id AND c.transcript_save AND c.consent_version = 1) THEN',
                'THEN']),
        /** Displacement keeps the numbers even when its owner turned saving off. */
        displacementIgnoresConsent: () => mutant('_ss_take_checkpoint_on_displacement_j5c',
            ['AND EXISTS (SELECT 1 FROM public.practice_privacy_choices c\n                   WHERE c.user_id = NEW.user_id AND c.transcript_save AND c.consent_version = 1) THEN',
                'THEN']),
        acceptsAnyShape: () => mutant('_ss_take_checkpoint_ok_j5c',
            ["    IF c IS NULL OR jsonb_typeof(c) <> 'object'", "    RETURN true;\n    IF c IS NULL OR jsonb_typeof(c) <> 'object'"]),
    };


    it('THE REGRESSION: close the tab mid-recording, come back; the left take is in History once, as interrupted', async () => {
        const a = await recording('regression');
        const b = await leftAndBack(a);
        // OFF: the server first says the left page may still be recording it, and when it next decides; that time passes.
        const first = await waitPasses(a.uid, b);
        // ON decides at once, so there is no wait to pass. (Today's chain has no settle to answer, so there the check below
        // fails on what happened to the take.)
        expect({ first }).toMatchObject({ first: !enforced && fixInstalled
            ? { saved: [], unsaved: [], pending: [{ session_id: a.take, reason: 'may_resume' }] } : null });
        const left = await fullRow(a.take);
        const settled = await settle(a.uid, b);
        // One row for the left take, still as main leaves it (open, unsaved, uncharged: its own page's to save or discard),
        // with the numbers it had reached in their own column. Nothing else changed: no numbers, next action or transcript
        // in the row's own columns, and the billed duration kept.
        expect(await row(a.take)).toMatchObject({
            status: 'active',
            status_reason: null,
            interrupted_metrics: checkpointAt(2),
            duration: 30,
            total_words: 0,
            next_action_signal: null,
            transcript: null,
            has_checkpoint: false,
        });
        expect(changed(left, await fullRow(a.take))).toEqual(['interrupted_metrics', 'take_checkpoint', 'take_checkpoint_instance']);
        expect(settled).toEqual({ success: true, saved: [{ session_id: a.take, duration_seconds: 15 }], pending: [], unsaved: [] });
        // History shows it as interrupted; no completed-only reader sees it.
        expect(await interrupted(a.uid)).toEqual([a.take]);
        expect(await completed(a.uid)).toEqual([]);
        // History's own read (the client's query, as the signed-in person) returns it with its numbers only; another
        // signed-in account asking for these rows gets nothing.
        const historyRead = (uid: string) => asTab(uid, null, async () => (await db.query(
            `SELECT id, interrupted_metrics FROM public.sessions WHERE user_id = $1 AND status IN ('active', 'failed')
               AND interrupted_metrics IS NOT NULL ORDER BY created_at DESC LIMIT 2`, [a.uid])).rows);
        expect(await historyRead(a.uid)).toEqual([{ id: a.take, interrupted_metrics: checkpointAt(2) }]);
        expect(await historyRead((await account('regression-other')).uid)).toEqual([]);

        // The person records again at once: the next Start acquires and records.
        const next = randomUUID();
        expect(await acquire(a.uid, b, next)).toMatchObject({ acquired: true });
        const nextTake = await startTake(a.uid, b, next);
        expect(await row(nextTake)).toMatchObject({ status: 'active', recording_fenced_reason: null });
        // Main's own acts on the left take: the Start displaces it (ON: its server expiry has not passed yet) or, past its
        // expiry, its sweep ends it (OFF). Either way it stays in History once, as interrupted.
        expect(await row(a.take)).toMatchObject(enforced
            ? { status: 'active', recording_fenced_reason: 'displaced', status_reason: null, interrupted_metrics: checkpointAt(2) }
            : { status: 'failed', status_reason: 'tab_closed_saved_from_checkpoint', interrupted_metrics: checkpointAt(2) });
        expect(await interrupted(a.uid)).toEqual([a.take]);
        expect(await completed(a.uid)).toEqual([]);
    });

    describe('checks (need the fix installed); each holds with the fix and fails with its guard removed', () => {
        it('not Progress, comparisons, coaching or export: every completed-only reader and the earlier transcripts are unchanged', async () => {
            requireFix();
            const scenario = async () => {
                const { uid, tab } = await account('progress');
                const earlier = [await stopsAndSaves(uid, tab, SPOKEN[1]), await stopsAndSaves(uid, tab, SPOKEN[2])];
                const a = await startsRecording(uid, tab);
                const b = await leftAndBack(a);
                await waitPasses(uid, b);
                const before = await progressReads(uid, b, earlier);
                const settled = await settle(uid, b);
                const after = await progressReads(uid, b, earlier);
                return { unchanged: JSON.stringify(after) === JSON.stringify(before), settled: settled?.saved,
                    history: await interrupted(uid), next_action: (await row(a.take)).next_action_signal,
                    completed: after.completed.length, earlierKept: (after.transcripts as Json[]).filter((t) => t.transcript !== null).length };
            };
            const broken = await provenBy(M.completedNotInterrupted(), scenario, {
                unchanged: true, settled: [{ session_id: expect.any(String), duration_seconds: 15 }],
                history: [expect.any(String)], next_action: null, completed: 2, earlierKept: 2 });
            // Without the guard the recovered take reads as a normal completed take: Progress changes and it is coached.
            expect(broken).toMatchObject({ unchanged: false, history: [], completed: 3 });
            expect(broken.next_action).not.toBeNull();
        });

        it('J1.d returning History under #1306: the list and each reopened take read exactly as before the recovery; the interrupted take is numbers only', async () => {
            requireFix();
            // The client's own reads, parsed from its source (never restated): the History list, a reopened take, and
            // the interrupted list. Every read runs as the signed-in person, through their own row policies.
            const reads = clientReads();
            const asPerson = (uid: string, tab: Tab, sql: string, params: unknown[]) =>
                asTab(uid, tab, async () => (await db.query<Json>(sql, params)).rows);
            const history = async (uid: string, tab: Tab) => {
                const list = await asPerson(uid, tab, `SELECT ${reads.list.join(', ')} FROM public.sessions
                    WHERE user_id = $1 AND (status IS NULL OR status = 'completed') ORDER BY created_at DESC LIMIT 50`, [uid]);
                const opened = [];
                for (const r of list) {
                    opened.push((await asPerson(uid, tab, `SELECT ${reads.detail.join(', ')} FROM public.sessions WHERE id = $1`, [r.id]))[0]);
                }
                const interruptedRows = await asPerson(uid, tab, `SELECT ${reads.interrupted.join(', ')} FROM public.sessions
                    WHERE user_id = $1 AND status IN ('active', 'failed') AND interrupted_metrics IS NOT NULL
                    ORDER BY created_at DESC LIMIT 2`, [uid]);
                return { list, opened, interruptedRows };
            };
            const scenario = async () => {
                const { uid, tab } = await account('returning');
                const saved = [];
                for (const said of [SPOKEN[0], SPOKEN[1], SPOKEN[2]]) {
                    saved.push(await stopsAndSaves(uid, tab, said));
                    // A minute passes between takes (harness only: inside one transaction now() would not move, and
                    // History and retention both order by when a take was made).
                    await harness('SET session_replication_role = replica');
                    await harness("UPDATE public.sessions SET created_at = created_at - interval '1 minute' WHERE user_id = $1", [uid]);
                    await harness('SET session_replication_role = DEFAULT');
                }
                const a = await startsRecording(uid, tab);
                const b = await leftAndBack(a);
                await waitPasses(uid, b);
                const before = await history(uid, b);
                const settled = await settle(uid, b);
                // The person comes back again later, in another new page.
                const c = reopen(b);
                await open(uid, c);
                const after = await history(uid, c);
                const view = (h: typeof after) => ({
                    listed: h.list.map((r) => r.id),
                    listHasText: h.list.some((r) => 'transcript' in r),
                    opened: h.opened.map((r) => ({ id: r.id, state: r.transcript_state, text: r.transcript, words: r.total_words,
                        wpm: r.wpm, clarity: r.clarity_score, next: r.next_action_signal !== null })),
                    interrupted: h.interruptedRows,
                });
                return {
                    settled: settled?.saved,
                    unchanged: JSON.stringify({ list: after.list, opened: after.opened })
                        === JSON.stringify({ list: before.list, opened: before.opened }),
                    after: view(after),
                    interruptedHasNoText: after.interruptedRows.every((r) => !('transcript' in r)),
                    take: a.take, saved,
                };
            };
            const words = (said: string) => (buildTakeCheckpoint({ transcript: said, durationSeconds: 30, pauseMetrics: PAUSES }) as TakeCheckpoint);
            const opened = (id: string, said: string, kept: boolean) =>
                ({ id, state: kept ? 'available' : 'expired', text: kept ? said : null, words: words(said).total_words, next: true });
            // Retention as Production runs it today (installed, not activated: every saved take keeps its text), and with
            // newest-one retention activated (#1306's contract: only the newest take keeps its text; the rest expire with
            // their numbers kept). Activation is scoped to its own rolled-back transaction.
            const ACTIVATE = 'SELECT public.activate_transcript_retention_newest_one();';
            for (const active of [false, true]) {
                const run = await underMutant(active ? ACTIVATE : null, scenario);
                const [s0, s1, s2] = run.saved;
                expect({ retentionActive: active, ...run }).toMatchObject({ retentionActive: active,
                    settled: [{ session_id: run.take, duration_seconds: 15 }],
                    unchanged: true,
                    after: {
                        // Newest first; the interrupted take is not in the list, and the list carries no text.
                        listed: [s2, s1, s0],
                        listHasText: false,
                        // Each reopens exactly as saved; an expired take reopens with no text and its numbers kept.
                        opened: [opened(s2, SPOKEN[2], true), opened(s1, SPOKEN[1], !active), opened(s0, SPOKEN[0], !active)],
                        interrupted: [{ id: run.take, created_at: expect.anything(),
                            interrupted_metrics: { ...checkpointAt(2), duration_seconds: 15 } }],
                    },
                    interruptedHasNoText: true,
                });
                for (const o of run.after.opened) expect(o.wpm !== null && o.clarity !== null).toBe(true);
                // Saved the way Stop saves a take, the recovery joins the list as a completed take (and, with retention
                // active, becomes the newest and expires the person's last kept text).
                const broken = await underMutant(`${active ? ACTIVATE : ''}${M.completedNotInterrupted()}`, scenario);
                expect(broken.unchanged).toBe(false);
                expect(broken.after.listed).toContain(broken.take);
                expect(broken.after.interrupted).toEqual([]);
            }
        });

        it('a live lease is never ended: pending, with when it lapses, and nothing changes', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('live');
                await speaks(a);
                const r = await settle(a.uid, a.tab);
                const pending = (r?.pending ?? []) as { session_id: string; retry_after_ms: number }[];
                return { saved: r?.saved, pending: pending.map((p) => p.session_id === a.take && p.retry_after_ms > 0 && p.retry_after_ms <= 15_250),
                    reasons: pendingOf(r).map((p) => p.reason),
                    row: await row(a.take), lease: await leaseOf(a.uid), leaseIsTheTake: (await leaseOf(a.uid))?.lease_id === a.lease };
            };
            await provenBy(M.endsLiveTakes(), scenario, {
                saved: [], pending: [true], reasons: ['recording'],
                row: expect.objectContaining({ status: 'active', recording_fenced_reason: null, released: false, has_checkpoint: true }),
                lease: expect.objectContaining({ live: true }), leaseIsTheTake: true });
        });

        it('exactly one recovery, only once its own page can no longer be recording it: the server\'s own answers, then once, never again', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('boundary');
                const b = await leftAndBack(a);
                const ask = async () => {
                    const r = await settle(a.uid, b);
                    return { saved: (r?.saved as unknown[] ?? []).length, unsaved: r?.unsaved,
                        waits: pendingOf(r).map((p) => ({ reason: p.reason, ms: p.retry_after_ms })) };
                };
                const at = async (seconds: number) => {
                    await harness(`UPDATE public.active_recording_lease SET heartbeat_at = now() - interval '${seconds} seconds' WHERE user_id = $1`, [a.uid]);
                    return ask();
                };
                // The server says when to ask again; nothing here assumes a fixed wait. `within` keeps the reason and
                // checks the time against the server's own rule.
                const within = (x: Awaited<ReturnType<typeof ask>>, lo: number, hi: number) =>
                    ({ ...x, waits: x.waits.map((w) => ({ reason: w.reason, ms: w.ms > lo && w.ms <= hi })) });
                // Its lease beat 14 s ago: still recording (the 15 s rule plus 250 ms).
                const aged14 = within(await at(14), 1000, 1250);
                const aged145 = within(await at(14.5), 500, 750);
                // 16 s: the lease has lapsed. ON: the admitted page recovers it now. OFF: its own page may still be
                // recording it until its server expiry (5 min after its last billed beat or lease beat, whichever is later).
                const aged16 = within(await at(16), 280_000, 300_250);
                let beforeExpiry = null;
                let atExpiry = null;
                if (!enforced) {
                    const wait = (await ask()).waits[0]?.ms ?? 0;
                    await ages(a.uid, wait - 1250);
                    beforeExpiry = within(await ask(), 750, 1250);
                    await ages(a.uid, 1250);
                    atExpiry = await ask();
                }
                const again = [await ask()];
                await ages(a.uid, 3_600_000);
                again.push(await ask(), await ask());
                return { aged14, aged145, aged16, beforeExpiry, atExpiry, again, rows: (await rowsOf(a.uid)).length, history: (await interrupted(a.uid)).length };
            };
            const none = { saved: 0, unsaved: [], waits: [] };
            const stillRecording = { saved: 0, unsaved: [], waits: [{ reason: 'recording', ms: true }] };
            const mayResume = { saved: 0, unsaved: [], waits: [{ reason: 'may_resume', ms: true }] };
            const once = { saved: 1, unsaved: [], waits: [] };
            const broken = await provenBy(M.forgetsRecovered(), scenario, {
                aged14: stillRecording,
                aged145: stillRecording,
                aged16: enforced ? once : mayResume,
                beforeExpiry: enforced ? null : mayResume,
                atExpiry: enforced ? null : once,
                again: [none, none, none],
                rows: 1, history: 1 });
            // Without the guard, every later settle reaches back into the recovered take.
            expect(broken.again.some((x) => x.saved > 0 || (x.unsaved as unknown[]).length > 0)).toBe(true);
        });

        it('a take its own page saved (Stop\'s save landed, its release did not) is never touched, saved or charged again', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('own-save');
                await speaks(a);
                const c = checkpointAt(2);
                expect(await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2])).toMatchObject({ success: true });
                await closesTab(a);
                await lapses(a.uid);
                const b = reopen(a.tab);
                await open(a.uid, b);
                const saved = await row(a.take);
                const bill = await billing(a.uid);
                const r = await settle(a.uid, b);
                return { settled: r, same: JSON.stringify(await row(a.take)) === JSON.stringify(saved),
                    billed: JSON.stringify(await billing(a.uid)) === JSON.stringify(bill), status: saved.status, completed: (await completed(a.uid)).length };
            };
            await provenBy(M.settlesEndedTakes(), scenario, {
                settled: { success: true, saved: [], pending: [], unsaved: [] }, same: true, billed: true, status: 'completed', completed: 1 });
        });

        it('a released take (its device holds the exact Stop save) is not touched', async () => {
            requireFix();
            const a = await recording('released');
            await speaks(a);
            await one(a.uid, a.tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [a.lease]);
            await lapses(a.uid);
            const b = reopen(a.tab);
            await open(a.uid, b);
            expect(await settle(a.uid, b)).toEqual({ success: true, saved: [], pending: [], unsaved: [] });
            expect(await row(a.take)).toMatchObject({ status: 'active', released: true, has_checkpoint: true });

            // The nightly's isolated checks (closed-tab-retention.billing.spec.ts) move exactly this take to its keep with
            // these statements, on a stack this suite can't start: run here against the same migrations.
            const psql = async (statement: string) => (await db.exec(statement)).flatMap((r) => r.rows).map((r) => String(Object.values(r as object)[0])).join('\n');
            const other = await recording('released-other');
            await speaks(other);
            expect(keepBoundaryOf(await psql(keepBoundarySql(other.uid, a.take, false))), 'another account\'s take is never moved').toBeNull();
            const charged = await psql(chargeSql(a.uid));
            const late = keepBoundarySql(a.uid, a.take, false).replace("now() - interval '1 second' AS by", 'now() AS by');
            expect(keepBoundaryOf(await psql(keepBoundarySql(a.uid, a.take, true))))
                .toEqual({ keptBefore: true, goneAt: true, onlyCheckpointChanged: true });
            expect(await row(a.take)).toMatchObject({ status: 'active', released: true, has_checkpoint: false });
            expect((await row(other.take)).has_checkpoint, 'a live take keeps its checkpoint').toBe(true);
            expect(await psql(chargeSql(a.uid))).toBe(charged);
            // Moved to the keep itself, not 1 s before it: the first read must say the checkpoint was already gone.
            const b2 = await recording('released-at-keep');
            await speaks(b2);
            expect(keepBoundaryOf(await psql(late.replaceAll(a.take, b2.take).replaceAll(a.uid, b2.uid))))
                .toMatchObject({ keptBefore: false });
            expect(await psql(ENFORCE_SQL.split('\n')[1])).toBe(`enforced|${enforced}`);
            // A case that stopped early holds no facts, so its receipt is HOLD whatever status it is given; a malformed identity is null.
            expect(retentionReceipt('never_return', 'tab_closed', 'take_read_failed', null, 'PASS', { GITHUB_RUN_ID: '126', GITHUB_RUN_ATTEMPT: 'x' }))
                .toMatchObject({ status: 'HOLD', stage: 'tab_closed', reason: 'take_read_failed', facts: null, enforcement: null, run: '126', attempt: null, release: null });
        });

        it('J4.a/J4.b: Stop\'s save lost (lease released, take unsaved): the job only deletes its checkpoint at the keep; the late Retry Save and its replay save it once, uncharged', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('stop-save-lost');
                await speaks(a);
                const c = checkpointAt(2);
                // Stop: its save request never reaches the server (J4.a). The page releases its lease and keeps the exact
                // save for Retry Save, and stays open; Retry Save is pressed only long after the take's checkpoint keep.
                expect(await one(a.uid, a.tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [a.lease])).toMatchObject({ released: true });
                const bill = await billing(a.uid);
                await ages(a.uid, (await keepLeft(a.take)) - 1000);
                await expiryRuns();
                const early = await row(a.take);
                await ages(a.uid, 1000);
                const beforeJob = await fullRow(a.take);
                await expiryRuns();
                const atKeep = await row(a.take);
                const jobChanged = changed(beforeJob, await fullRow(a.take));
                await ages(a.uid, 24 * 3_600_000);
                await expiryRuns();
                const retry = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                // Its response is lost too (J4.b): the page sends the same save again.
                const again = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                const saved = await row(a.take);
                return {
                    oneSecondBefore: { status: early.status, has_checkpoint: early.has_checkpoint },
                    atKeep: { status: atKeep.status, released: atKeep.released, has_checkpoint: atKeep.has_checkpoint },
                    jobChanged,
                    retry: retry.success ?? retry, again: again.success ?? again,
                    saved: { status: saved.status, status_reason: saved.status_reason, total_words: saved.total_words,
                        transcript: saved.transcript, next_action_signal: saved.next_action_signal,
                        interrupted_metrics: saved.interrupted_metrics, has_checkpoint: saved.has_checkpoint },
                    history: await interrupted(a.uid), completed: (await completed(a.uid)).length, rows: (await rowsOf(a.uid)).length,
                    billingUnchanged: JSON.stringify(await billing(a.uid)) === JSON.stringify(bill),
                };
            };
            const c = checkpointAt(2);
            const broken = await provenBy(M.jobEndsTakes(), scenario, {
                oneSecondBefore: { status: 'active', has_checkpoint: true },
                atKeep: { status: 'active', released: true, has_checkpoint: false },
                jobChanged: ['take_checkpoint', 'take_checkpoint_instance'],
                retry: true, again: true,
                saved: { status: 'completed', status_reason: null, total_words: c.total_words, transcript: SPOKEN[2],
                    next_action_signal: nextOf(c), interrupted_metrics: null, has_checkpoint: false },
                history: [], completed: 1, rows: 1, billingUnchanged: true,
            });
            // Ending a stopped take at its keep (the job as first written) turns the exact save into a partial one and
            // refuses the device's Retry Save.
            expect(broken).toMatchObject({ atKeep: { status: 'failed' } });
            expect(broken.retry).not.toBe(true);
        });

        it.each([{ recoveredFirst: false }, { recoveredFirst: true }])('ambiguous Stop (neither its release nor its save landed; its page keeps the exact save), recovered first: $recoveredFirst; only the expired checkpoint goes: the late Retry Save and its replay save it once, exactly, uncharged', async ({ recoveredFirst }) => {
            requireFix();
            const scenario = async () => {
                const a = await recording(`ambiguous-${recoveredFirst}`);
                await speaks(a);
                const c = checkpointAt(2);
                const bill = await billing(a.uid);
                // Stop: neither its lease release nor its save reached the server. The page keeps the exact save for Retry
                // Save. It sends nothing more for the take (its lease lapses).
                let recovery: unknown = null;
                let backAdmitted: boolean | null = null;
                if (recoveredFirst) {
                    // Meanwhile another page of the account opens, once the take's own page can no longer be recording it
                    // (ON: that page lost its slot), and recovers the take as interrupted.
                    await lapses(a.uid);
                    const b = reopen(a.tab);
                    await open(a.uid, b);
                    await waitPasses(a.uid, b);
                    recovery = ((await settle(a.uid, b))?.saved as { session_id: string; duration_seconds: number }[])
                        .map((x) => ({ take: x.session_id === a.take, duration_seconds: x.duration_seconds }));
                    // ON: that other page closes; the take's own page opens its instance again and is admitted.
                    if (enforced) {
                        await one(a.uid, b, 'SELECT public.close_app_instance($1::uuid) AS r', [b.instance]);
                        backAdmitted = await open(a.uid, a.tab);
                    }
                }
                await ages(a.uid, (await keepLeft(a.take)) - 1000);
                await expiryRuns();
                const early = await row(a.take);
                await ages(a.uid, 1000);
                const beforeJob = await fullRow(a.take);
                await expiryRuns();
                const atKeep = await row(a.take);
                const jobChanged = changed(beforeJob, await fullRow(a.take));
                // Retry Save is pressed a day later; its response is lost and the page sends it again (the lost-response control).
                await ages(a.uid, 24 * 3_600_000);
                await expiryRuns();
                const retry = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                const again = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                const saved = await row(a.take);
                return {
                    recovery, backAdmitted,
                    oneSecondBefore: { status: early.status, has_checkpoint: early.has_checkpoint, recovered: early.interrupted_metrics !== null },
                    atKeep: { status: atKeep.status, released: atKeep.released, has_checkpoint: atKeep.has_checkpoint,
                        recovered: atKeep.interrupted_metrics !== null },
                    jobChanged,
                    retry: retry.success ?? retry, again: again.success ?? again,
                    saved: { status: saved.status, status_reason: saved.status_reason, total_words: saved.total_words,
                        transcript: saved.transcript, next_action_signal: saved.next_action_signal,
                        interrupted_metrics: saved.interrupted_metrics, has_checkpoint: saved.has_checkpoint },
                    history: await interrupted(a.uid), completed: (await completed(a.uid)).length, rows: (await rowsOf(a.uid)).length,
                    billingUnchanged: JSON.stringify(await billing(a.uid)) === JSON.stringify(bill),
                };
            };
            const c = checkpointAt(2);
            const expected = {
                recovery: recoveredFirst ? [{ take: true, duration_seconds: 15 }] : null,
                backAdmitted: recoveredFirst && enforced ? true : null,
                oneSecondBefore: { status: 'active', has_checkpoint: !recoveredFirst, recovered: recoveredFirst },
                atKeep: { status: 'active', released: false, has_checkpoint: false, recovered: recoveredFirst },
                jobChanged: recoveredFirst ? [] : ['take_checkpoint', 'take_checkpoint_instance'],
                retry: true, again: true,
                saved: { status: 'completed', status_reason: null, total_words: c.total_words, transcript: SPOKEN[2],
                    next_action_signal: nextOf(c), interrupted_metrics: null, has_checkpoint: false },
                history: [], completed: 1, rows: 1, billingUnchanged: true,
            };
            type Run = Awaited<ReturnType<typeof scenario>>;
            const proofs: { guard: string; broke: (b: Run) => boolean }[] = recoveredFirst ? [
                // A recovery that ends the take (as first written) refuses the late Retry Save.
                { guard: M.settleEndsTakes(), broke: (b) => b.retry !== true },
                // A late exact save that keeps the recovery leaves the take half saved, half interrupted (or refused).
                { guard: M.exactSaveKeepsRecovery(), broke: (b) => !(b.retry === true && b.saved.interrupted_metrics === null && b.history.length === 0) },
            ] : [
                // A job that ends the take at its keep turns the exact save into a partial one and refuses Retry Save.
                { guard: M.jobEndsTakes(), broke: (b) => b.atKeep.status === 'failed' && b.retry !== true },
            ];
            for (const p of proofs) expect(p.broke(await provenBy(p.guard, scenario, expected))).toBe(true);
        });

        it('no checkpoint (closed before 5 s or before any speech): unsaved, and left exactly as it was', async () => {
            requireFix();
            const a = await recording('no-checkpoint');
            expect(buildTakeCheckpoint({ transcript: SPOKEN[0], durationSeconds: 4 })).toBeNull();
            expect(buildTakeCheckpoint({ transcript: '[blank_audio]', durationSeconds: 12 })).toBeNull();
            const b = await leftAndBack(a, false);
            await waitPasses(a.uid, b);
            expect(await settle(a.uid, b)).toEqual({ success: true, saved: [], pending: [], unsaved: [{ session_id: a.take, reason: 'no_checkpoint' }] });
            expect(await row(a.take)).toMatchObject({ status: 'active', has_checkpoint: false, total_words: 0 });
            expect(await interrupted(a.uid)).toEqual([]);
        });

        it('a displaced take (the next Start came after its lease lapsed) is recovered in that same write, so nothing is left that nobody may write; the new take records', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('displaced');
                const b = await leftAndBack(a);
                const next = randomUUID();
                const acquired = (await acquire(a.uid, b, next)).acquired;
                const d = await row(a.take);
                const nextTake = await startTake(a.uid, b, next);
                const settled = await settle(a.uid, b, [nextTake]);
                // Nobody comes back to it: its keep passes and the job runs. Only its own clocks move; the new take records on.
                await ages(a.uid, await keepLeft(a.take), [a.take]);
                await expiryRuns();
                const k = await row(a.take);
                // OFF: a displaced take may still END from its own page (#1476): its own Stop save, late, replaces the
                // recovery. (ON: that page is no longer admitted, as on main.)
                let own: unknown = null;
                if (!enforced) {
                    const c = checkpointAt(2);
                    const answer = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                    const x = await row(a.take);
                    own = { answer: answer.success ?? answer, status: x.status, interrupted_metrics: x.interrupted_metrics };
                }
                return {
                    acquired,
                    displaced: { status: d.status, fenced: d.recording_fenced_reason, has_checkpoint: d.has_checkpoint,
                        interrupted_metrics: d.interrupted_metrics },
                    settled,
                    afterKeep: { status: k.status, has_checkpoint: k.has_checkpoint, recovered: k.interrupted_metrics !== null },
                    own,
                    newTake: { beat: (await leaseBeat(a.uid, b, next)).valid, status: (await row(nextTake)).status },
                    history: (await interrupted(a.uid)).length,
                };
            };
            const broken = await provenBy(M.noDisplacementTrigger(), scenario, {
                acquired: true,
                displaced: { status: 'active', fenced: 'displaced', has_checkpoint: false, interrupted_metrics: checkpointAt(2) },
                settled: { success: true, saved: [], pending: [], unsaved: [] },
                afterKeep: { status: 'active', has_checkpoint: false, recovered: true },
                own: enforced ? null : { answer: true, status: 'completed', interrupted_metrics: null },
                newTake: { beat: true, status: 'active' },
                history: enforced ? 1 : 0,
            });
            // Without it the fenced take keeps its checkpoint, which neither settle nor the job may then write: it outlives
            // its keep.
            expect(broken).toMatchObject({ displaced: { has_checkpoint: true }, afterKeep: { has_checkpoint: true } });
        });

        it('an offline tab is never displaced, recovered behind its back or charged again: back online, it records on and saves its own take once', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('offline');
                await speaks(a);
                const bill = await billing(a.uid);
                // The network drops for 60 s and nothing is sent: its lease's last beat is 60 s old (lapsed), and under ON
                // its slot still has 30 s. The page keeps recording (a network error is not a revocation).
                await ages(a.uid, 60_000, null, true);
                const answer = (r: Json | null) => (r && 'error' in r ? r : { saved: r?.saved, unsaved: r?.unsaved,
                    pending: pendingOf(r).map((p) => ({ take: p.session_id === a.take, reason: p.reason })) });
                // Meanwhile another page of the account opens and asks. ON: it is not admitted (the slot is still held), so
                // it cannot decide. OFF: it is told the take may still resume. Nothing is recovered, ended or charged.
                const other = reopen(a.tab);
                const otherOpens = await open(a.uid, other);
                const otherAsks = answer(await settle(a.uid, other));
                // The offline page reconnects. Its online retry asks first, in the worst case without naming its own take.
                const ownAsks = answer(await settle(a.uid, a.tab));
                const meanwhile = await row(a.take);
                // It records on: its lease beat, its billing beat and one more checkpoint, then Stop's own save, once.
                const beat = await leaseBeat(a.uid, a.tab, a.lease);
                const billed = await billingBeat(a.uid, a.tab, a.take);
                const c = { ...checkpointAt(2), duration_seconds: 20 };
                const more = await checkpoint(a.uid, a.tab, a.take, c);
                const stop = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                const x = await row(a.take);
                return {
                    otherOpens, otherAsks, ownAsks,
                    meanwhile: { status: meanwhile.status, has_checkpoint: meanwhile.has_checkpoint, interrupted_metrics: meanwhile.interrupted_metrics },
                    beat: beat.valid, billed: billed.success, more, stop: stop.success ?? stop.refused,
                    row: { status: x.status, status_reason: x.status_reason, interrupted_metrics: x.interrupted_metrics,
                        has_checkpoint: x.has_checkpoint, kept_transcript: x.transcript !== null, duration: x.duration },
                    history: await interrupted(a.uid), completed: (await completed(a.uid)).length,
                    // Only the reconnected page's own billing beat; the recovery itself never charges.
                    beats: Number((await billing(a.uid)).beats) - Number(bill.beats),
                    again: await settle(a.uid, a.tab),
                };
            };
            const resumes = { saved: [], unsaved: [], pending: [{ take: true, reason: 'may_resume' }] };
            const broken = await provenBy(M.recoversResumableTakes(), scenario, {
                otherOpens: enforced ? false : null,
                otherAsks: enforced ? { success: false, error: 'app_instance_not_admitted' } : resumes,
                ownAsks: resumes,
                meanwhile: { status: 'active', has_checkpoint: true, interrupted_metrics: null },
                beat: true, billed: true, more: { success: true }, stop: true,
                row: { status: 'completed', status_reason: null, interrupted_metrics: null, has_checkpoint: false, kept_transcript: true, duration: 20 },
                history: [], completed: 1, beats: 1,
                again: { success: true, saved: [], pending: [], unsaved: [] },
            });
            // Without the guard the take is reported recovered (interrupted) while its own page is still recording it.
            expect(broken.meanwhile).toMatchObject({ status: 'active', interrupted_metrics: expect.anything() });
        });

        it('an offline tab back after another page recovered its take records on: the recovery gives way, and it saves its own take once', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('resumes');
                await speaks(a);
                const bill = await billing(a.uid);
                // The page goes offline and sends nothing until it can no longer be the one recording (ON: its slot's
                // deadline passed; OFF: the take's server expiry passed). Another page of the account opens and recovers it.
                await lapses(a.uid);
                const b = reopen(a.tab);
                const otherOpens = await open(a.uid, b);
                await waitPasses(a.uid, b);
                const recovery = (await settle(a.uid, b))?.saved;
                const away = await interrupted(a.uid);
                // ON: that page closes, and with it its slot. The offline page is back online (ON: it opens its instance again).
                if (enforced) await one(a.uid, b, 'SELECT public.close_app_instance($1::uuid) AS r', [b.instance]);
                const back = enforced ? await open(a.uid, a.tab) : null;
                const beat = await leaseBeat(a.uid, a.tab, a.lease);
                const billed = await billingBeat(a.uid, a.tab, a.take);
                const c = { ...checkpointAt(2), duration_seconds: 20 };
                const more = await checkpoint(a.uid, a.tab, a.take, c);
                const whileRecording = { history: await interrupted(a.uid), recovered: (await row(a.take)).interrupted_metrics !== null };
                const stop = await stops(a.uid, a.tab, a.take, c, nextOf(c), SPOKEN[2]);
                const x = await row(a.take);
                return {
                    otherOpens, recovery, away: away.length, back,
                    beat: beat.valid, billed: billed.success, more, whileRecording, stop: stop.success ?? stop,
                    row: { status: x.status, status_reason: x.status_reason, interrupted_metrics: x.interrupted_metrics,
                        has_checkpoint: x.has_checkpoint, kept_transcript: x.transcript !== null, duration: x.duration },
                    history: await interrupted(a.uid), completed: (await completed(a.uid)).length,
                    beats: Number((await billing(a.uid)).beats) - Number(bill.beats),
                    again: await settle(a.uid, a.tab),
                };
            };
            const broken = await provenBy(M.recordsAgainKeepsRecovery(), scenario, {
                otherOpens: enforced ? true : null,
                recovery: [{ session_id: expect.any(String), duration_seconds: 15 }],
                away: 1,
                back: enforced ? true : null,
                beat: true, billed: true, more: { success: true },
                whileRecording: { history: [], recovered: false },
                stop: true,
                row: { status: 'completed', status_reason: null, interrupted_metrics: null, has_checkpoint: false, kept_transcript: true, duration: 20 },
                history: [], completed: 1, beats: 1,
                again: { success: true, saved: [], pending: [], unsaved: [] },
            });
            // Without it the take shows in History as interrupted while its own page records it again.
            expect(broken.whileRecording).toEqual({ history: [expect.any(String)], recovered: true });
        });

        it('consent: with saving off nothing is kept, so nothing is recovered', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('saving-off', false);
                const answers = [];
                for (let i = 0; i < 3; i += 1) {
                    await leaseBeat(a.uid, a.tab, a.lease);
                    answers.push(await checkpoint(a.uid, a.tab, a.take, checkpointAt(i)));
                }
                const kept = (await row(a.take)).has_checkpoint;
                const b = await leftAndBack(a, false);
                const r = await settle(a.uid, b);
                return { answers, kept, saved: r?.saved, history: await interrupted(a.uid), words: (await row(a.take)).total_words };
            };
            const off = { success: false, error: 'saving_not_opted_in' };
            const broken = await provenBy(M.checkpointIgnoresConsent(), scenario, { answers: [off, off, off], kept: false, saved: [], history: [], words: 0 });
            // Without the guard the numbers of a take with saving off are kept on the server.
            expect(broken).toMatchObject({ answers: [{ success: true }, { success: true }, { success: true }], kept: true });
        });

        it('consent: turning saving off mid-take drops what was kept, at the next checkpoint', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('off-mid-take');
                await speaks(a);
                const keptBefore = (await row(a.take)).has_checkpoint;
                await setSaving(a.uid, a.tab, false);
                await leaseBeat(a.uid, a.tab, a.lease);
                const answer = await checkpoint(a.uid, a.tab, a.take, { ...checkpointAt(2), duration_seconds: 20 });
                return { keptBefore, answer, keptAfter: (await row(a.take)).has_checkpoint };
            };
            const broken = await provenBy(M.checkpointIgnoresConsent(), scenario,
                { keptBefore: true, answer: { success: false, error: 'saving_not_opted_in' }, keptAfter: false });
            expect(broken).toMatchObject({ answer: { success: true }, keptAfter: true });
        });

        it('consent: turning saving off after the tab closed drops what was kept at the next settle; nothing is recovered', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('off-after-close');
                await speaks(a);
                await closesTab(a);
                await setSaving(a.uid, null, false);
                await lapses(a.uid);
                const b = reopen(a.tab);
                await open(a.uid, b);
                // OFF: until its expiry the take may still resume, so nothing is decided, but its numbers go now.
                const first = await waitPasses(a.uid, b);
                const keptAfterFirst = (await row(a.take)).has_checkpoint;
                const r = await settle(a.uid, b);
                const x = await row(a.take);
                return { first: first === null ? null : pendingOf(first).map((p) => p.reason), keptAfterFirst, settled: r,
                    row: { status: x.status, status_reason: x.status_reason, interrupted_metrics: x.interrupted_metrics,
                        has_checkpoint: x.has_checkpoint }, history: await interrupted(a.uid) };
            };
            // ON: the admitted page decides at once: not recovered, and its numbers dropped. OFF: its numbers are dropped
            // while it may still resume, so afterwards there is nothing left to recover. Either way the take is left as main
            // leaves it.
            const anyTake = expect.any(String);
            const leftAsMain = { status: 'active', status_reason: null, interrupted_metrics: null, has_checkpoint: false };
            const broken = await provenBy(M.settleIgnoresConsent(), scenario, enforced ? {
                first: null, keptAfterFirst: true,
                settled: { success: true, saved: [], pending: [], unsaved: [{ session_id: anyTake, reason: 'saving_not_opted_in' }] },
                row: leftAsMain, history: [] } : {
                first: ['may_resume'], keptAfterFirst: false,
                settled: { success: true, saved: [], pending: [], unsaved: [{ session_id: anyTake, reason: 'no_checkpoint' }] },
                row: leftAsMain, history: [] });
            // Without the guard a take whose owner turned saving off is recovered into History anyway.
            expect(broken).toMatchObject({ row: { interrupted_metrics: expect.anything() }, history: [expect.any(String)] });
        });

        it('cleanup: whatever settles or ends the take (Stop, the recovery, displacement, the next Start\'s sweep, any writer) leaves no checkpoint', async () => {
            requireFix();
            const scenario = async () => {
                const left: Json = {};
                // Stop's own save.
                const s = await recording('cleanup-stop');
                await speaks(s);
                const c = checkpointAt(2);
                await stops(s.uid, s.tab, s.take, c, nextOf(c), SPOKEN[2]);
                left.stop = (await row(s.take)).has_checkpoint;
                // The recovery.
                const r = await recording('cleanup-recovery');
                const rb = await leftAndBack(r);
                await waitPasses(r.uid, rb);
                await settle(r.uid, rb);
                left.recovery = (await row(r.take)).has_checkpoint;
                // Displacement: the next Start after its lease lapsed.
                const d = await recording('cleanup-displaced');
                const dback = await leftAndBack(d);
                await acquire(d.uid, dback, randomUUID());
                const dx = await row(d.take);
                left.displaced = dx.recording_fenced_reason === 'displaced' ? dx.has_checkpoint : 'not displaced';
                // The next Start's expiry sweep, of a take its page released (Stop's save lost) and that then expired.
                const e = await recording('cleanup-sweep');
                await speaks(e);
                await one(e.uid, e.tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [e.lease]);
                const eb = await leftAndBack(e, false);
                await harness("UPDATE public.sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [e.take]);
                const lease = randomUUID();
                await acquire(e.uid, eb, lease);
                await startTake(e.uid, eb, lease);
                const ex = await row(e.take);
                left.sweep = ex.status === 'failed' ? ex.has_checkpoint : 'not swept';
                // A privileged writer that skips every RPC.
                const w = await recording('cleanup-writer');
                await speaks(w);
                await harness("UPDATE public.sessions SET status = 'failed' WHERE id = $1", [w.take]);
                left.writer = (await row(w.take)).has_checkpoint;
                return left;
            };
            const none = { stop: false, recovery: false, displaced: false, sweep: false, writer: false };
            // Without the end trigger every way a take ends leaves its checkpoint behind.
            expect(await provenBy(M.noCleanupTrigger(), scenario, none)).toEqual({ ...none, stop: true, sweep: true, writer: true });
            // Without the displacement trigger a displaced take keeps it.
            expect(await provenBy(M.noDisplacementTrigger(), scenario, none)).toEqual({ ...none, displaced: true });
        });

        it('account deletion, as on main: a left take holds it until main ends the take; the recovery changes neither, and the take goes with the account', async () => {
            requireFix();
            const a = await recording('delete');
            const b = await leftAndBack(a);
            const pending = async () => (await db.query<{ n: number }>(
                "SELECT count(*)::int AS n FROM public.account_save_obligations WHERE user_id = $1 AND phase <> 'completed'", [a.uid])).rows[0].n;
            const deletes = async () => {
                try { await harness('DELETE FROM auth.users WHERE id = $1', [a.uid]); return 'ok'; } catch (e) { return (e as Error).message; }
            };
            expect(await pending()).toBeGreaterThan(0);
            expect(await deletes()).toMatch(/account admitted save unsettled/);
            await waitPasses(a.uid, b);
            expect(await settle(a.uid, b)).toMatchObject({ saved: [{ session_id: a.take }] });
            // The recovery ends nothing, so the take's save obligation stands exactly as main leaves it.
            expect(await pending()).toBeGreaterThan(0);
            expect(await deletes()).toMatch(/account admitted save unsettled/);
            // Main's own end: the take's server expiry passes, and the next Start's sweep ends it (kept as interrupted). The
            // new take is stopped and saved.
            const ms = Number((await db.query<{ ms: string }>(
                'SELECT ceil(extract(epoch FROM (expires_at - now())) * 1000)::bigint AS ms FROM public.sessions WHERE id = $1', [a.take])).rows[0].ms);
            await ages(a.uid, ms + 1000);
            await stopsAndSaves(a.uid, b, SPOKEN[0]);
            expect(await row(a.take)).toMatchObject({ status: 'failed', status_reason: 'tab_closed_saved_from_checkpoint', interrupted_metrics: checkpointAt(2) });
            expect(await pending()).toBe(0);
            expect(await deletes()).toBe('ok');
            expect((await db.query('SELECT 1 FROM public.sessions WHERE user_id = $1', [a.uid])).rows).toEqual([]);
        });

        it('no second charge: billing is untouched by a recovery, and the recovered length never exceeds what was billed', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('billing');
                await speaks(a);
                // A checkpoint past what was billed (30 s at Start): the recovered take is never longer than the billed one.
                const long = buildTakeCheckpoint({ transcript: SPOKEN[2], durationSeconds: 40, pauseMetrics: PAUSES });
                await leaseBeat(a.uid, a.tab, a.lease);
                await checkpoint(a.uid, a.tab, a.take, long);
                const before = await billing(a.uid);
                const b = await leftAndBack(a, false);
                await waitPasses(a.uid, b);
                await settle(a.uid, b);
                await settle(a.uid, b);
                return { billingUnchanged: JSON.stringify(await billing(a.uid)) === JSON.stringify(before), billed: before.billed,
                    saved: ((await row(a.take)).interrupted_metrics as Json | null)?.duration_seconds ?? null };
            };
            const expected = { billingUnchanged: true, billed: 30, saved: 30 };
            expect(await provenBy(M.savesMoreThanBilled(), scenario, expected)).toMatchObject({ billingUnchanged: true, saved: 40 });
            expect(await provenBy(M.billsTheRecovery(), scenario, expected)).toMatchObject({ billingUnchanged: false, saved: 30 });
        });

        it('a checkpoint never moves back', async () => {
            requireFix();
            const a = await recording('monotonic');
            expect(await checkpoint(a.uid, a.tab, a.take, checkpointAt(2))).toEqual({ success: true });
            expect(await checkpoint(a.uid, a.tab, a.take, checkpointAt(0))).toEqual({ success: true, kept: 'newer' });
            expect((await db.query<{ d: number }>("SELECT (take_checkpoint->>'duration_seconds')::int AS d FROM public.sessions WHERE id = $1", [a.take])).rows[0].d).toBe(15);
        });
        it('numbers only: text, coaching, prose keys and bad shapes are refused generically, never echoed, never stored', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('strict');
                const good = checkpointAt(0) as unknown as Json;
                const said = 'so um today I want to talk';
                const bad: unknown[] = [
                    { ...good, transcript: said },
                    { ...good, next_action: deriveNextActionSignal({ durationSeconds: 5, wordCount: 30, wpm: 120, countedFillerTotal: 0, clarityScore: 90 }) },
                    { ...good, filler_counts: { 'my confidential phrase': 1 } },
                    { ...good, pause_metrics: { notes: 1 } },
                    { ...good, wpm: '120' },
                    { ...good, duration_seconds: 4 },
                    { ...good, duration_seconds: 601 },
                    { ...good, total_words: 0 },
                    said,
                    null,
                ];
                const answers = [];
                for (const c of bad) answers.push(await checkpoint(a.uid, a.tab, a.take, c));
                return { answers, echoed: JSON.stringify(answers).includes('today') || JSON.stringify(answers).includes('confidential'),
                    kept: (await row(a.take)).has_checkpoint };
            };
            const refused = { success: false, error: 'invalid_checkpoint' };
            const broken = await provenBy(M.acceptsAnyShape(), scenario, { answers: Array(10).fill(refused), echoed: false, kept: false });
            expect(broken.kept).toBe(true);
        });

        it('only the live take measures: a lapsed, released or another account\'s take cannot checkpoint', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('lapsed');
                await lapses(a.uid);
                return { answer: await attempt(a.uid, a.tab, 'SELECT public.checkpoint_session($1::uuid,$2::jsonb) AS r', [a.take, JSON.stringify(checkpointAt(0))]),
                    kept: (await row(a.take)).has_checkpoint };
            };
            await provenBy(M.lapsedLeaseMeasures(), scenario, { answer: { success: false, error: 'lease_not_live' }, kept: false });

            const c = await recording('released-measure');
            await one(c.uid, c.tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [c.lease]);
            expect(await checkpoint(c.uid, c.tab, c.take, checkpointAt(0))).toEqual({ success: false, error: 'not_recording' });
            const other = await recording('other');
            expect(await checkpoint(other.uid, other.tab, c.take, checkpointAt(0))).toEqual({ success: false, error: 'session_not_found' });
            expect(await row(c.take)).toMatchObject({ has_checkpoint: false });
        });

        it('p_except skips the page\'s own take; another account\'s rows are untouched', async () => {
            requireFix();
            const a = await recording('except');
            const other = await recording('bystander');
            await speaks(other);
            const b = await leftAndBack(a);
            await lapses(other.uid);
            expect(await settle(a.uid, b, [a.take])).toEqual({ success: true, saved: [], pending: [], unsaved: [] });
            expect(await row(a.take)).toMatchObject({ status: 'active' });
            await waitPasses(a.uid, b, [], [a.take]);
            expect(await settle(a.uid, b)).toMatchObject({ saved: [{ session_id: a.take }] });
            expect(await row(other.take)).toMatchObject({ status: 'active', has_checkpoint: true });
        });


        it('never coming back: the checkpoint is deleted on the server\'s own keep with nobody signing in, and not one second before; the take is left as main leaves it', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('never-returns');
                await speaks(a);
                await closesTab(a);
                const bill = await billing(a.uid);
                // Nobody ever signs in again. Only time passes and the scheduled job runs. The keep is the server's own.
                const keep = await keepLeft(a.take);
                await ages(a.uid, keep - 1000);
                await expiryRuns();
                const early = await row(a.take);
                await ages(a.uid, 1000);
                const beforeJob = await fullRow(a.take);
                await expiryRuns();
                const x = await row(a.take);
                const jobChanged = changed(beforeJob, await fullRow(a.take));
                // A month later, after many more runs, nothing has changed and nothing is left.
                await ages(a.uid, 30 * 24 * 3_600_000);
                await expiryRuns();
                await expiryRuns();
                const monthLater = await row(a.take);
                const owed = (await db.query<{ n: number }>(
                    "SELECT count(*)::int AS n FROM public.account_save_obligations WHERE user_id = $1 AND phase <> 'completed'", [a.uid])).rows[0].n;
                return {
                    keepIsAnHourAfterExpiry: keep > 3_600_000 && keep <= 3_900_000,
                    oneSecondBefore: { status: early.status, has_checkpoint: early.has_checkpoint },
                    atKeep: { status: x.status, status_reason: x.status_reason, interrupted_metrics: x.interrupted_metrics,
                        has_checkpoint: x.has_checkpoint, transcript: x.transcript, next_action_signal: x.next_action_signal },
                    jobChanged,
                    monthLater: { status: monthLater.status, has_checkpoint: monthLater.has_checkpoint, interrupted_metrics: monthLater.interrupted_metrics },
                    history: await interrupted(a.uid), completed: (await completed(a.uid)).length,
                    billingUnchanged: JSON.stringify(await billing(a.uid)) === JSON.stringify(bill),
                    // As on main: a take nobody ends keeps its save obligation (its account's deletion waits for the take's
                    // own end). The fix neither adds nor settles it.
                    stillOwed: owed > 0,
                };
            };
            const expected = {
                keepIsAnHourAfterExpiry: true,
                oneSecondBefore: { status: 'active', has_checkpoint: true },
                atKeep: { status: 'active', status_reason: null, interrupted_metrics: null, has_checkpoint: false, transcript: null,
                    next_action_signal: null },
                jobChanged: ['take_checkpoint', 'take_checkpoint_instance'],
                monthLater: { status: 'active', has_checkpoint: false, interrupted_metrics: null },
                history: [], completed: 0, billingUnchanged: true, stillOwed: true,
            };
            // Without the job the checkpoint survives indefinitely (still there a month later).
            expect(await provenBy(M.noExpiryJob(), scenario, expected)).toMatchObject({
                atKeep: { has_checkpoint: true }, monthLater: { has_checkpoint: true } });
            // A job that does not wait for the keep deletes it while the take may still be recovered.
            expect(await provenBy(M.expiresEarly(), scenario, expected)).toMatchObject({ oneSecondBefore: { has_checkpoint: false } });
            // A job that ends the take at its keep (as first written) changes what its own page may still do with it.
            expect(await provenBy(M.jobEndsTakes(), scenario, expected)).toMatchObject({ atKeep: { status: 'failed' } });
        });

        it('never coming back with saving turned off: nothing is recovered, and the checkpoint is still deleted on its keep', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('never-returns-off');
                await speaks(a);
                await closesTab(a);
                await setSaving(a.uid, null, false);
                await ages(a.uid, await keepLeft(a.take));
                await expiryRuns();
                const x = await row(a.take);
                return { row: { status: x.status, status_reason: x.status_reason, interrupted_metrics: x.interrupted_metrics, has_checkpoint: x.has_checkpoint },
                    history: await interrupted(a.uid) };
            };
            const broken = await provenBy(M.noExpiryJob(), scenario, {
                row: { status: 'active', status_reason: null, interrupted_metrics: null, has_checkpoint: false }, history: [] });
            expect(broken).toMatchObject({ row: { has_checkpoint: true } });
        });

        it('the expiry job never touches a take still recording, even one whose billing beats stopped landing', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('job-live');
                await speaks(a);
                // Its billed expiry passed two hours ago, but its page still beats its lease.
                await harness('SET session_replication_role = replica');
                await harness("UPDATE public.sessions SET expires_at = now() - interval '2 hours', updated_at = now() - interval '2 hours' WHERE id = $1", [a.take]);
                await harness('SET session_replication_role = DEFAULT');
                await leaseBeat(a.uid, a.tab, a.lease);
                await expiryRuns();
                const x = await row(a.take);
                return { status: x.status, has_checkpoint: x.has_checkpoint, beat: (await leaseBeat(a.uid, a.tab, a.lease)).valid,
                    more: await checkpoint(a.uid, a.tab, a.take, checkpointAt(2)) };
            };
            const broken = await provenBy(M.keepIgnoresLease(), scenario, { status: 'active', has_checkpoint: true, beat: true, more: { success: true } });
            expect(broken.has_checkpoint).toBe(false);
        });

        it('main\'s end by expiry keeps a recovered take as interrupted: displaced by the next Start, then ended by its sweep', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('sweep-keeps');
                const b = await leftAndBack(a);
                // The take's server expiry (5 min after its last billed beat) passes, read from the server.
                const ms = Number((await db.query<{ ms: string }>(
                    'SELECT ceil(extract(epoch FROM (expires_at - now())) * 1000)::bigint AS ms FROM public.sessions WHERE id = $1', [a.take])).rows[0].ms);
                await ages(a.uid, ms + 1000);
                // The person presses Start in the new page: it displaces the left take (recovered in that write), and its
                // sweep ends it (#1360).
                const next = randomUUID();
                await acquire(a.uid, b, next);
                const nextTake = await startTake(a.uid, b, next);
                const x = await row(a.take);
                return { row: { status: x.status, status_reason: x.status_reason, fenced: x.recording_fenced_reason,
                    interrupted_metrics: x.interrupted_metrics, has_checkpoint: x.has_checkpoint },
                    history: await interrupted(a.uid), completed: (await completed(a.uid)).length,
                    newTake: (await row(nextTake)).status, settled: await settle(a.uid, b, [nextTake]) };
            };
            const broken = await provenBy(M.sweepDropsTheRecovery(), scenario, {
                row: { status: 'failed', status_reason: 'tab_closed_saved_from_checkpoint', fenced: 'displaced',
                    interrupted_metrics: checkpointAt(2), has_checkpoint: false },
                history: [expect.any(String)], completed: 0, newTake: 'active',
                settled: { success: true, saved: [], pending: [], unsaved: [] } });
            // Without it the sweep ends the take with its numbers dropped: lost, as before the fix.
            expect(broken).toMatchObject({ row: { status: 'failed', status_reason: null, interrupted_metrics: null }, history: [] });
        });

        it.each([{ saveOn: true }, { saveOn: false }])('an end by expiry recovers a take not recovered yet exactly as settle would (saving on: $saveOn): a released take whose Stop save was lost, swept by the next Start', async ({ saveOn }) => {
            requireFix();
            const scenario = async () => {
                const a = await recording(`sweep-recovers-${saveOn}`);
                await speaks(a);
                // Stop's save is lost (its lease released); the page closes. Settle never recovers a released take.
                await one(a.uid, a.tab, 'SELECT public.release_recording_lease($1::uuid) AS r', [a.lease]);
                if (!saveOn) await setSaving(a.uid, a.tab, false);
                const b = await leftAndBack(a, false);
                const ms = Number((await db.query<{ ms: string }>(
                    'SELECT ceil(extract(epoch FROM (expires_at - now())) * 1000)::bigint AS ms FROM public.sessions WHERE id = $1', [a.take])).rows[0].ms);
                await ages(a.uid, ms + 1000);
                const next = randomUUID();
                await acquire(a.uid, b, next);
                const nextTake = await startTake(a.uid, b, next);
                const x = await row(a.take);
                return { row: { status: x.status, status_reason: x.status_reason, interrupted_metrics: x.interrupted_metrics, has_checkpoint: x.has_checkpoint },
                    history: (await interrupted(a.uid)).length, completed: (await completed(a.uid)).length, newTake: (await row(nextTake)).status };
            };
            const expected = {
                row: saveOn
                    ? { status: 'failed', status_reason: 'tab_closed_saved_from_checkpoint', interrupted_metrics: checkpointAt(2), has_checkpoint: false }
                    : { status: 'failed', status_reason: null, interrupted_metrics: null, has_checkpoint: false },
                history: saveOn ? 1 : 0, completed: 0, newTake: 'active',
            };
            // Saving on: without it the sweep ends the take with its numbers dropped, lost as before the fix. Saving off:
            // without the consent guard a take whose owner turned saving off is recovered anyway.
            const proof = saveOn
                ? { guard: M.expiryDropsTheTake(), broken: { row: { interrupted_metrics: null }, history: 0 } }
                : { guard: M.expiryIgnoresConsent(), broken: { history: 1 } };
            expect(await provenBy(proof.guard, scenario, expected)).toMatchObject(proof.broken);
        });
        it('the expiry job is scheduled every 5 minutes through Supabase Cron, once on replay, and only the owner can run it', async () => {
            requireFix();
            await ready;
            const begin = CANDIDATE_SQL.indexOf('DO $schedule$');
            const block = CANDIDATE_SQL.slice(begin, CANDIDATE_SQL.indexOf('$schedule$;', begin) + '$schedule$;'.length);
            expect(block).toContain("cron.schedule('j5c-take-checkpoint-expiry-v1', '*/5 * * * *',");
            // This chain has no Cron: the migration applied without it and scheduled nothing.
            expect((await db.query('SELECT to_regprocedure(\'cron.schedule(text,text,text)\') IS NULL AS none')).rows[0]).toEqual({ none: true });
            // With Cron present (a stand-in with its signature and its upsert by job name), the migration's own block,
            // applied twice as a replay would, leaves exactly this one job, and its command runs as the owner.
            await harness('SELECT 1');
            let jobs: unknown[] = [];
            let ran: unknown = null;
            await db.exec('BEGIN');
            try {
                await db.exec(`CREATE SCHEMA cron;
                    CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
                    CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $c$
                        INSERT INTO cron.job (jobname, schedule, command) VALUES (job_name, schedule, command)
                        ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command RETURNING jobid $c$;`);
                await db.exec(block);
                await db.exec(block);
                jobs = (await db.query('SELECT jobname, schedule, command FROM cron.job')).rows;
                ran = typeof (await db.query<{ n: unknown }>('SELECT public.expire_take_checkpoints_j5c() AS n')).rows[0].n;
            } finally {
                await db.exec('ROLLBACK');
            }
            expect(jobs).toEqual([{ jobname: 'j5c-take-checkpoint-expiry-v1', schedule: '*/5 * * * *', command: 'SELECT public.expire_take_checkpoints_j5c()' }]);
            expect(ran).toBe('number');
            // Nobody else can run it or read its keep.
            const a = await recording('job-owner');
            for (const [role, tab] of [['authenticated', a.tab], ['anon', null], ['service_role', null]] as const) {
                expect(await refusal(a.uid, tab, 'SELECT public.expire_take_checkpoints_j5c()', [], role)).toMatch(/permission denied/);
                expect(await refusal(a.uid, tab, 'SELECT public._ss_take_checkpoint_kept_until_j5c(now(), now(), now())', [], role)).toMatch(/permission denied/);
            }
        });

        it('anon cannot call either function', async () => {
            requireFix();
            const a = await recording('anon');
            expect(await refusal(a.uid, null, 'SELECT public.settle_closed_tab_takes(NULL)', [], 'anon')).toMatch(/permission denied/);
            expect(await refusal(a.uid, null, 'SELECT public.checkpoint_session($1::uuid,$2::jsonb)', [a.take, JSON.stringify(checkpointAt(0))], 'anon'))
                .toMatch(/permission denied/);
        });


        it('consent: a take displaced after its owner turned saving off is not recovered, and keeps nothing', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('displaced-off');
                await speaks(a);
                await closesTab(a);
                await setSaving(a.uid, null, false);
                await lapses(a.uid);
                const b = reopen(a.tab);
                await open(a.uid, b);
                await acquire(a.uid, b, randomUUID());
                const x = await row(a.take);
                return { fenced: x.recording_fenced_reason, interrupted_metrics: x.interrupted_metrics, has_checkpoint: x.has_checkpoint,
                    history: await interrupted(a.uid) };
            };
            const broken = await provenBy(M.displacementIgnoresConsent(), scenario,
                { fenced: 'displaced', interrupted_metrics: null, has_checkpoint: false, history: [] });
            expect(broken).toMatchObject({ interrupted_metrics: checkpointAt(2), history: [expect.any(String)] });
        });

        it('#1306 atomic save and transcript retention are not replaced: the fix adds its own and changes nothing else', async () => {
            requireFix();
            const before = beforeFix as Snapshot;
            const keys = (o: Record<string, string>) => Object.keys(o).sort();
            const scenario = async () => {
                const now = await snapshot();
                return {
                    changedFunctions: keys(before.functions).filter((k) => before.functions[k] !==
                        (laterChangedFunctions.includes(k) || laterRemovedFunctions.includes(k) ? (j5cInstalled as Snapshot).functions[k] : now.functions[k])),
                    addedFunctions: keys(now.functions).filter((k) => !(k in before.functions) && !laterFunctions.includes(k)),
                    changedTriggers: keys(before.triggers).filter((k) => before.triggers[k] !== now.triggers[k]),
                    addedTriggers: keys(now.triggers).filter((k) => !(k in before.triggers) && !laterTriggers.includes(k)),
                    policiesSame: JSON.stringify(now.policies) === JSON.stringify(before.policies),
                    sessionGrantsSame: JSON.stringify(now.sessionGrants) === JSON.stringify(before.sessionGrants),
                };
            };
            // Only these later RPC changes follow J5.c: J6's app-instance RPCs, the feedback fence open (owner row lock, #2223), and
            // the J7.c run-owned start recovery's four new service-role-only functions, and its one pin repair. The refused-save fix
            // replaces the create RPC and adds the J1.e recovery and its install check, both service-role-only.
            // For a changed one, compare the immediate post-J5.c snapshot to prove J5.c did not change it.
            // Never-billed account deletion adds its activation, eligibility and owner-only recovery functions (none service-role
            // writable except confirmation), and touches no recording or save function. Deletion admission (20261223020000) replaces the
            // two closure-request entry points with scope-carrying signatures and adds their private admission check; it drops exactly
            // the two old request signatures and touches no recording or save function.
            // Deletion for paying customers (20261227190000) replaces the never-billed rule, the activation and the recovery functions, and adds
            // the per-account portal reservation: none is a recording or save function.
            expect(laterRemovedFunctions).toEqual(['begin_account_closure_pending(p_user_id uuid, p_token_hash text, p_confirm_irreversible boolean)',
                'issue_account_closure_pending_token(p_user_id uuid, p_token_hash text)']);
            expect(laterFunctions).toEqual(['_account_closure_admission_v1(p_user_id uuid, p_scope_digest text)',
                '_account_completion_activation_refusal_v1()',
                '_account_completion_carried_verified_v1(p_user_id uuid, p_request_id uuid, p_scope_digest text)',
                '_account_completion_general_live_v1(p_scope_digest text)',
                '_account_completion_stage_evidence_v1(p_user_id uuid, p_claimed_email text, p_key text)',
                '_account_completion_superseded_immutable_v1()',
                '_account_completion_unbegun_v1(p_user_id uuid, p_request_id uuid)',
                '_account_deletion_eligible_v1(p_user_id uuid, p_execution_id uuid)',
                '_account_workers_settled_v1(p_workers jsonb)',
                'begin_account_closure_pending(p_user_id uuid, p_token_hash text, p_confirm_irreversible boolean, p_scope_digest text)',
                'begin_account_portal_v1(p_user_id uuid, p_request jsonb)',
                'confirm_account_completion_activation_v1(p_activation_id uuid, p_challenge text, p_scope_digest text)',
                // The daily coaching charge, once per admitted operation (20261231213500): it charges the allowance only, never a recording or save.
                'consume_ai_suggestion_quota_once_v1(p_operation_id uuid, p_session_id uuid, p_limit integer)',
                'deactivate_account_completion_activation_v1(p_release_ref text, p_activation_id uuid)',
                'deactivate_account_completion_v1(p_release_ref text)',
                'finish_account_portal_v1(p_user_id uuid, p_operation_id uuid)',
                // Transcript points: the save of an AI-scored transcript and the guard on its own column.
                'guard_transcript_points_write_v1()',
                'handoff_app_instance(p_from_instance_id uuid, p_to_instance_id uuid)',
                'inspect_account_portal_v1(p_user_id uuid)',
                'issue_account_closure_pending_token(p_user_id uuid, p_token_hash text, p_scope_digest text)',
                'propose_account_completion_activation_v2(p_release_ref text, p_scope_digest text, p_challenge_hash text, p_workers jsonb)',
                'read_run_owned_j1e_recovery_install_v1()',
                'read_run_owned_start_recovery_account_v1(p_target text, p_owner_digest text)',
                'read_run_owned_start_recovery_v1(p_target text)',
                'reconcile_interrupted_account_completion_v2(p_execution_id uuid, p_scope_digest text)',
                'recover_run_owned_interrupted_start_v1(p_target text, p_owner_digest text)',
                'recover_run_owned_j1e_completed_take_v1(p_owner_digest text)',
                'register_run_owned_start_recovery_pin_v1(p_target text, p_owner_digest text)',
                'release_app_instance(p_instance_id uuid)',
                'release_unstarted_account_completion_v2(p_execution_id uuid, p_scope_digest text)',
                // A person removes one saved transcript (20270102150000): it clears text, never a recording or save.
                'remove_saved_transcript_v1(p_session_id uuid)',
                // The one J7.c recovery-pin repair: one more service-role-only function.
                'repin_run_owned_start_recovery_j7c_v1(p_from text)',
                'resume_interrupted_account_completion_v2(p_execution_id uuid, p_scope_digest text)',
                'retire_disabled_account_completion_coverage_v2(p_request_id uuid, p_scope_digest text)',
                'save_transcript_points_v1(p_session_id uuid, p_user_id uuid, p_choice_revision integer, p_suggestions jsonb, p_points jsonb)']);
            // The later triggers are never-billed deletion's three no-update guards, on its own history tables, and on sessions only the
            // two that guard the transcript-points column.
            expect(laterTriggers).toEqual(['account_completion_retired_coverage.account_completion_retired_coverage_immutable',
                'account_completion_superseded_executions.account_completion_superseded_executions_immutable',
                'account_completion_superseded_stages.account_completion_superseded_stages_immutable',
                'sessions.a_guard_transcript_points_insert', 'sessions.a_guard_transcript_points_update']);
            // #2079 replaces the shared expiry-admission helper after J5.c; the immediate post-J5.c snapshot
            // still proves the original checkpoint migration did not change it.
            // Never-billed deletion replaces exactly six account-completion functions; none is a recording or save function.
            // One coaching generation per take replaces the coaching admission only; it is not a recording or save function.
            // The charged-day fix replaces the coaching quota charge only, so its answer names the day it charged; same exclusion.
            // The deciding check of each Focus point replaces the finalize body only: it writes point results, never a recording or save.
            // The finished zero filler count (20261231140000) replaces the Progress evaluation.
            // The all-session average pace, measured one way (20270102140000), replaces the read-only analytics summary body.
            expect(laterChangedFunctions).toEqual([
                '_account_completion_lock_v1(p_user_id uuid, p_request_id uuid, p_execution_id uuid, p_scope_digest text)',
                '_ss_take_admitted_in_trial_1900(p_user_id uuid, p_session_id uuid)',
                'acknowledge_account_completion_status_v1(p_user_id uuid, p_request_id uuid, p_scope_digest text, p_token_hash text)',
                'begin_account_checkout(p_user_id uuid)',
                'begin_account_coaching_v1(p_user_id uuid, p_session_id uuid, p_operation_id uuid)',
                'begin_account_completion_stage_v1(p_user_id uuid, p_request_id uuid, p_execution_id uuid, p_scope_digest text, p_key text)',
                'claim_account_pending_completion_v1(p_user_id uuid, p_request_id uuid, p_scope_digest text)',
                'consume_ai_suggestion_quota__unguarded(p_limit integer)',
                'create_session_and_update_usage(p_session_data jsonb, p_engine_type text, p_idempotency_key uuid, p_engine_version text, p_model_name text, p_device_type text)',
                // The feedback reply address: cleared by the report's own ownership trigger.
                'enforce_report_session_ownership()',
                'get_analytics_summary__unguarded(p_user_id uuid)',
                'objective_finalize_evidence_v1__unguarded(p_session_id uuid, p_signals jsonb)',
                'open_rwt_feedback_fence_v1(p_owner uuid, p_binding jsonb, p_case text, p_key_cap integer)',
                'read_account_completion_status_v1(p_request_id uuid, p_token_hash text, p_scope_digest text)',
                'record_progress_evaluation(p_session_id uuid)',
                'renew_app_instance(p_instance_id uuid)']);
            // The #1306 save and retention functions are among those checked unchanged.
            expect(keys(before.functions).filter((k) => /^complete_session_v2\(|retention|retained|transcript/.test(k)).length).toBeGreaterThan(2);
            // Mutant: a candidate that also re-creates the #1306 save (any change to its definition).
            const recreatesSave = `DO $m$ DECLARE f oid; BEGIN
                FOR f IN SELECT oid FROM pg_proc WHERE proname = 'complete_session_v2' LOOP
                    EXECUTE replace(pg_get_functiondef(f), 'AS $function$', E'AS $function$\n-- re-created by the candidate\n');
                END LOOP; END $m$;`;
            const broken = await provenBy(recreatesSave, scenario, {
                changedFunctions: [],
                addedFunctions: ['_ss_take_checkpoint_ends_with_take_j5c()',
                    '_ss_take_checkpoint_kept_until_j5c(p_expires_at timestamp with time zone, p_lease_beat timestamp with time zone, p_updated_at timestamp with time zone)',
                    '_ss_take_checkpoint_not_inserted_j5c()',
                    '_ss_take_checkpoint_ok_j5c(c jsonb)', '_ss_take_checkpoint_on_displacement_j5c()',
                    'checkpoint_session(p_session_id uuid, p_checkpoint jsonb)',
                    'expire_take_checkpoints_j5c()', 'settle_closed_tab_takes(p_except uuid[])'],
                changedTriggers: [],
                addedTriggers: ['sessions.take_checkpoint_not_inserted_j5c', 'sessions.zz_take_checkpoint_ends_with_take_j5c',
                    'sessions.zz_take_checkpoint_on_displacement_j5c'],
                policiesSame: true,
                sessionGrantsSame: true,
            });
            expect(broken.changedFunctions.some((k) => k.startsWith('complete_session_v2('))).toBe(true);
        });

        it('no text can be stored as a checkpoint by any writer; grants and search paths meet the grant check', async () => {
            requireFix();
            const a = await recording('shape');
            // Even a privileged writer that skips the RPC cannot store text or an unknown shape on the row.
            let direct = 'ok';
            try {
                await harness('UPDATE public.sessions SET take_checkpoint = $2::jsonb WHERE id = $1',
                    [a.take, JSON.stringify({ ...checkpointAt(0), transcript: 'so um today I want to talk' })]);
            } catch (e) { direct = (e as Error).message; }
            expect(direct).toMatch(/sessions_take_checkpoint_shape_j5c/);
            expect(await row(a.take)).toMatchObject({ has_checkpoint: false });
            // Interrupted numbers are numbers only, and sit only on a take still open or one main ended by expiry: never on
            // a saved take, a legacy row with no status (read as completed), or one ended without the label. (Written with
            // triggers off, so only the constraint decides; a NULL status or reason must fail it, not pass it.)
            const writes: [string | null, string | null, unknown][] = [
                ['active', null, { ...checkpointAt(0), transcript: 'so um today I want to talk' }],
                ['completed', null, checkpointAt(0)],
                [null, null, checkpointAt(0)],
                ['failed', null, checkpointAt(0)],
                ['failed', 'tab_closed_not_saved', checkpointAt(0)],
            ];
            for (const [status, reason, value] of writes) {
                let onIt = 'ok';
                await harness('SET session_replication_role = replica');
                try {
                    await harness('UPDATE public.sessions SET status = $2, status_reason = $3, interrupted_metrics = $4::jsonb WHERE id = $1',
                        [a.take, status, reason, JSON.stringify(value)]);
                } catch (e) { onIt = (e as Error).message; } finally {
                    await harness('SET session_replication_role = DEFAULT');
                }
                expect({ status, onIt }).toMatchObject({ status, onIt: expect.stringMatching(/sessions_interrupted_metrics_j5c/) });
            }
            // And no client can write either column on an existing row.
            for (const column of ['take_checkpoint', 'interrupted_metrics']) {
                expect(await refusal(a.uid, a.tab, `UPDATE public.sessions SET ${column} = $2::jsonb WHERE id = $1`, [a.take, JSON.stringify(checkpointAt(0))]))
                    .toMatch(/permission denied/);
            }
            // Nor the instance that wrote the checkpoint (under ON it decides whose page may still be recording the take).
            expect(await refusal(a.uid, a.tab, 'UPDATE public.sessions SET take_checkpoint_instance = $2::uuid WHERE id = $1', [a.take, randomUUID()]))
                .toMatch(/permission denied/);
            expect(await row(a.take)).toMatchObject({ has_checkpoint: false, interrupted_metrics: null, status: 'active' });
            const fns = (await db.query<{ name: string; anon: boolean; pub: boolean; auth: boolean; svc: boolean; path: string }>(
                `SELECT p.proname AS name, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                        has_function_privilege('public', p.oid, 'EXECUTE') AS pub,
                        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
                        has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc,
                        array_to_string(p.proconfig, ',') AS path
                 FROM pg_proc p WHERE p.proname IN ('checkpoint_session','settle_closed_tab_takes','_ss_take_checkpoint_ok_j5c',
                     '_ss_take_checkpoint_ends_with_take_j5c','_ss_take_checkpoint_not_inserted_j5c','_ss_take_checkpoint_kept_until_j5c',
                     '_ss_take_checkpoint_on_displacement_j5c','expire_take_checkpoints_j5c')
                 ORDER BY 1`)).rows;
            expect(fns.map((f) => ({ name: f.name, anon: f.anon, pub: f.pub, auth: f.auth }))).toEqual([
                { name: '_ss_take_checkpoint_ends_with_take_j5c', anon: false, pub: false, auth: false },
                { name: '_ss_take_checkpoint_kept_until_j5c', anon: false, pub: false, auth: false },
                { name: '_ss_take_checkpoint_not_inserted_j5c', anon: false, pub: false, auth: false },
                { name: '_ss_take_checkpoint_ok_j5c', anon: false, pub: false, auth: true },
                { name: '_ss_take_checkpoint_on_displacement_j5c', anon: false, pub: false, auth: false },
                { name: 'checkpoint_session', anon: false, pub: false, auth: true },
                { name: 'expire_take_checkpoints_j5c', anon: false, pub: false, auth: false },
                { name: 'settle_closed_tab_takes', anon: false, pub: false, auth: true },
            ]);
            for (const f of fns) expect(f.path).toMatch(/(^|,)search_path=.*pg_temp$/);
            expect(fns.map((f) => f.svc)).toEqual([false, false, false, true, false, false, false, false]);
        });
        it('a client may insert its own sessions rows, but never one carrying a checkpoint or interrupted numbers', async () => {
            requireFix();
            const scenario = async () => {
                const a = await recording('insert');
                const answers: Record<string, string> = {};
                for (const column of ['take_checkpoint', 'interrupted_metrics']) {
                    answers[column] = await refusal(a.uid, a.tab,
                        `INSERT INTO public.sessions(user_id, title, duration, status, status_reason, ${column})
                         VALUES ($1, 'direct', 15, 'failed', 'tab_closed_saved_from_checkpoint', $2::jsonb)`, [a.uid, JSON.stringify(checkpointAt(2))]);
                }
                return { answers, history: await interrupted(a.uid) };
            };
            const door = /written only by checkpoint_session and settle_closed_tab_takes/;
            const broken = await provenBy('DROP TRIGGER take_checkpoint_not_inserted_j5c ON public.sessions;', scenario,
                { answers: { take_checkpoint: expect.stringMatching(door), interrupted_metrics: expect.stringMatching(door) }, history: [] });
            // Without the guard a client could put a made-up interrupted take, with made-up numbers, into its History.
            expect(broken).toEqual({ answers: { take_checkpoint: 'ok', interrupted_metrics: 'ok' }, history: [expect.any(String)] });
        });

        // This scenario has no OFF equivalent; don't register a skipped test in that suite.
        if (enforced) it('under ON, a page without its admitted instance cannot save the left take', async () => {
            requireFix();
            const a = await recording('not-admitted');
            await speaks(a);
            await closesTab(a);
            await lapses(a.uid);
            const stray = reopen(a.tab); // never admitted
            const scenario = async () => ({ answer: await settle(a.uid, stray), row: await row(a.take) });
            await provenBy(M.anyPageDecides(), scenario, { answer: { success: false, error: 'app_instance_not_admitted' },
                row: expect.objectContaining({ status: 'active', has_checkpoint: true }) });
        });
    });
});
