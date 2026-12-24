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
//
// One-instance enforcement (20261203180000, #2055) is a separate switch on the same chain, so every case runs with it OFF
// and ON. Each account signs in from one browser (an auth session) and opens that browser's app instance before it writes,
// as the release client does; under ON every product write must come from that admitted instance. The other browser is a
// second sign-in of the same account: under ON it is refused admission and every write, and the take still saves once.
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { collectRunOwnedStartRecovery } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';

const { makeTrialRefusalPlan } = createRequire(import.meta.url)('../../tools/cloud-test/nightly/trial-refusal-call-plan.cjs');
const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
// The operations-only recovery of J1.e's one leftover account; 20261219235500 replaces it, so this chain installs both in order.
const J1E_RECOVERY = '20261219210000_recover_j1e_completed_take.sql';
const J1E_TARGET = '2026-12-19-run-50509789181/J1.e';
const CONTRACT = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8');
const BOOTSTRAP = CONTRACT.split('const BOOTSTRAP = `')[1].split('`;')[0];
const NEXT_ACTION = JSON.stringify({
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
    value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1',
});
type Json = Record<string, unknown>;
/** One sign-in: the auth session its token names, and the app instance its page opened. */
type Browser = { session: string; instance: string };
// Supabase's auth.sessions and the JWT session claim, which the one-instance functions read (only 20261203180000 reads
// auth.jwt(); the bootstrap's stub returns no claims, so without this no instance could ever be admitted under ON).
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

describe.each(MODES)('J1.e: a take that crosses the trial expiry (#1900), $mode', ({ enforced }) => {
    let db: PGlite;
    /** The browser each account's take runs in. */
    const browsers = new Map<string, Browser>();
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        await db.exec(SIGN_IN);
        await db.exec("ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}'::jsonb");
        for (const file of readdirSync(DIR).filter(f => isProductReplayMigration(f) || f === J1E_RECOVERY).sort()) {
            await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
        }
        await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
        await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
        // The operator switch, as production sets it; read back so a silent no-op cannot pass as ON.
        await db.query('SELECT public.set_app_instance_enforcement($1)', [enforced]);
        const state = (await db.query<{ enforced: boolean }>('SELECT enforced FROM public.app_instance_rollout WHERE singleton')).rows;
        if (state.length !== 1 || state[0].enforced !== enforced) throw new Error(`enforcement is not ${enforced}`);
    }, 120_000);
    afterAll(async () => { await db?.close(); });

    async function asUser<T>(uid: string, work: () => Promise<T>, browser = browsers.get(uid)): Promise<T> {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid]);
        await db.query("SELECT set_config('request.jwt.claim.role','authenticated',false)");
        // The token's session claim and the page's app-instance header, as PostgREST passes them on every call.
        await db.query("SELECT set_config('request.jwt.claim.session_id',$1,false), set_config('request.headers',$2,false)",
            [browser?.session ?? '', JSON.stringify(browser ? { 'x-speaksharp-app-instance': browser.instance } : {})]);
        await db.exec('SET ROLE authenticated');
        try { return await work(); } finally { await db.exec('RESET ROLE'); }
    }
    const one = async (uid: string, sql: string, params: unknown[] = [], browser?: Browser) =>
        asUser(uid, async () => (await db.query<{ r: Json }>(sql, params)).rows[0].r, browser);
    const refusal = async (uid: string, sql: string, params: unknown[] = [], browser?: Browser) => {
        try { await one(uid, sql, params, browser); return 'ok'; } catch (e) { return (e as Error).message; }
    };
    /** A sign-in from a new browser: its auth session, then its page opens its app instance (OFF answers NULL, never a grant). */
    const signIn = async (uid: string) => {
        const browser: Browser = { session: randomUUID(), instance: randomUUID() };
        await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [browser.session, uid]);
        const opened = await asUser(uid, async () => (await db.query<{ r: boolean | null }>(
            'SELECT public.open_app_instance($1::uuid) AS r', [browser.instance])).rows[0].r, browser);
        return { browser, opened };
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
        const { browser, opened } = await signIn(uid);
        expect(opened).toBe(enforced ? true : null);
        browsers.set(uid, browser);
        return uid;
    };
    const acquire = (uid: string, lease: string) =>
        one(uid, "SELECT public.acquire_recording_lease($1::uuid,'j1e-take',false) AS r", [lease]);
    const create = (uid: string, lease: string | null, duration: number) =>
        one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
            [JSON.stringify({ title: 'synthetic J1.e take', duration, total_words: 0, ...(lease ? { lease_id: lease } : {}) })]);
    const heartbeat = (uid: string, session: string, seconds: number, browser?: Browser) =>
        one(uid, 'SELECT public.heartbeat_session($1::uuid,$2) AS r', [session, seconds], browser);
    const complete = (uid: string, session: string, status = 'completed', browser?: Browser) =>
        one(uid, `SELECT public.complete_session_v2(
                 p_session_id => $1::uuid, p_status => $2, p_final_duration => 42, p_next_action => $3::jsonb,
                 p_total_words => 120, p_clarity_score => 80, p_wpm => 130, p_filler_counts => '{}'::jsonb,
                 p_final_transcript => CASE WHEN $2 = 'completed' THEN 'synthetic J1.e words' END) AS r`,
        [session, status, NEXT_ACTION], browser);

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

    it("Sam's flow, lease released before the first save lands: the take still saves exactly once, and its replay is idempotent", async () => {
        // Codex 4826867682: release deletes the lease row, which held the only record of when the lease was acquired.
        const { uid, lease } = await admittedLease('late-create-released');
        const before = await sessions(uid);
        await expire(uid);
        const created = await create(uid, lease, 42);
        expect(created.error ?? null).toBeNull();
        const id = (created.new_session as { id: string }).id;
        expect(await refusal(uid, 'SELECT public.release_recording_lease($1) AS r', [lease])).toBe('ok');
        expect(await complete(uid, id)).toMatchObject({ success: true, idempotent: false, final_status: 'completed' });
        expect(await complete(uid, id)).toMatchObject({ success: true, idempotent: true });
        expect(await sessions(uid)).toBe(before + 1);
        expect(await row(id)).toMatchObject({ status: 'completed', lease_id: lease });
        // Still the one take: a new start stays refused.
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
    });

    it('release changes nothing: a take whose lease was acquired again after expiry is refused before and after release', async () => {
        // Acquiring the same lease again restarts it (started_at = now()), so it no longer started in trial. The start kept
        // past release follows the lease row, so release neither restores the old start nor admits the take.
        const { uid, lease } = await admittedLease('reacquired');
        await expire(uid);
        const created = await create(uid, lease, 42);
        expect(created.error ?? null).toBeNull();
        const id = (created.new_session as { id: string }).id;
        expect(await acquire(uid, lease)).toMatchObject({ acquired: true });
        expect(await complete(uid, id)).toMatchObject({ success: false, error: 'trial_expired' });
        expect(await refusal(uid, 'SELECT public.release_recording_lease($1) AS r', [lease])).toBe('ok');
        expect(await complete(uid, id)).toMatchObject({ success: false, error: 'trial_expired' });
        expect(await row(id)).toMatchObject({ status: 'active' });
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

    const SAVE = "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r";
    /** The answer to a call, or the error it raised (so OFF and ON outcomes compare without branching). */
    const settle = async (call: () => Promise<Json>): Promise<Json | string> => {
        try { return await call(); } catch (e) { return (e as Error).message; }
    };
    /** A save of the take under its lease: 'saved', the refusal the save answered, or the error it raised. */
    const saveTake = async (uid: string, lease: string, title: string, browser?: Browser) => {
        const r = await settle(() => one(uid, SAVE, [JSON.stringify({ title, duration: 42, total_words: 0, lease_id: lease })], browser));
        return typeof r === 'string' ? r : (r.new_session ? 'saved' : `refused: ${String(r.error)}`);
    };
    const leasesOf = async (uid: string) =>
        (await db.query<{ lease_id: string }>('SELECT lease_id FROM public.sessions WHERE user_id=$1', [uid])).rows.map((r) => r.lease_id);

    it("the other browser saves first, Sam's flow: OFF it is the one save, ON it is refused and the take's browser saves; one session", async () => {
        const { uid, lease } = await admittedLease('other-late-create');
        // A second sign-in of the same account in another browser, while the take's browser holds the app instance.
        const { browser: other, opened } = await signIn(uid);
        expect(opened).toBe(enforced ? false : null);
        const before = await sessions(uid);
        await expire(uid);
        // OFF: the account may save from either browser, so this is the take's one save. ON: not admitted, nothing written.
        expect(await saveTake(uid, lease, 'synthetic J1.e other browser', other)).toMatch(enforced ? /app_instance_not_admitted/ : /^saved$/);
        expect(await sessions(uid)).toBe(enforced ? before : before + 1);
        // The take's own browser: ON, this is the one save; OFF, the take is already saved under its lease.
        expect(await saveTake(uid, lease, 'synthetic J1.e take')).toMatch(enforced ? /^saved$/ : /recording save identity already bound/);
        // Exactly once: any further save is refused from either browser, and one session holds the take's lease.
        expect(await saveTake(uid, lease, 'synthetic J1.e again, other browser', other))
            .toMatch(enforced ? /app_instance_not_admitted/ : /recording save identity already bound/);
        expect(await saveTake(uid, lease, 'synthetic J1.e again')).toMatch(/recording save identity already bound/);
        expect(await sessions(uid)).toBe(before + 1);
        expect(await leasesOf(uid)).toEqual([lease]);
        // Neither browser's sign-in is a way to start after expiry.
        expect(await one(uid, 'SELECT public.check_usage_limit() AS r', [], other)).toMatchObject({ can_start: false, error: 'trial_expired' });
        expect(await usage(uid)).toMatchObject({ can_start: false, error: 'trial_expired' });
    });

    it('the other browser, ordinary take: OFF it may bill and complete it, ON both are refused; one completion either way', async () => {
        const { uid, lease, session } = await startedTake('other-ordinary');
        const { browser: other, opened } = await signIn(uid);
        expect(opened).toBe(enforced ? false : null);
        await expire(uid);
        const refused = expect.stringMatching(/app_instance_not_admitted/);
        const billed = expect.objectContaining({ success: true, accepted_seconds: 30 });
        const completed = expect.objectContaining({ success: true, idempotent: false });
        expect(await settle(() => heartbeat(uid, session, 30, other)))
            .toEqual(enforced ? refused : billed);
        expect((await row(session)).duration).toBe(enforced ? 0 : 30);
        // The take's own browser still bills it after expiry.
        expect(await heartbeat(uid, session, 30)).toMatchObject({ success: true, accepted_seconds: 30 });
        // The same completion from the other browser first: OFF it is the completion, ON it is refused and changes nothing.
        expect(await settle(() => complete(uid, session, 'completed', other)))
            .toEqual(enforced ? refused : completed);
        expect((await row(session)).status).toBe(enforced ? 'active' : 'completed');
        expect(await complete(uid, session)).toMatchObject({ success: true, idempotent: !enforced });
        expect(await row(session)).toEqual({ status: 'completed', duration: 42, transcript: 'synthetic J1.e words', lease_id: lease });
        // Once: an identical repeat is answered as the #1306 replay (idempotent: true) and writes nothing, from either browser;
        // under ON too, because the replay path makes no sessions write for the admission trigger to refuse. No second row.
        expect(await complete(uid, session)).toMatchObject({ success: true, idempotent: true });
        expect(await settle(() => complete(uid, session, 'completed', other))).toMatchObject({ success: true, idempotent: true });
        expect(await sessions(uid)).toBe(1);
        expect(await row(session)).toEqual({ status: 'completed', duration: 42, transcript: 'synthetic J1.e words', lease_id: lease });
    });

    // Registered under ON only, never as a skipped OFF case: the full-evidence efficacy gate refuses any test that does not run.
    if (enforced) it('ON only: the other browser can neither open while the take\'s browser holds the instance nor hold a recording lease', async () => {
        const { uid, lease } = await admittedLease('other-lease');
        const { browser: other, opened } = await signIn(uid);
        expect(opened).toBe(false);
        await expire(uid);
        // Asked again after expiry: still refused while the take's browser holds it; its lease and the take stay untouched.
        expect(await one(uid, 'SELECT public.open_app_instance($1::uuid) AS r', [other.instance], other)).toBe(false);
        expect(await one(uid, "SELECT public.acquire_recording_lease($1::uuid,'j1e-other',false) AS r", [randomUUID()], other))
            .toMatchObject({ acquired: false, reason: 'app_instance_not_admitted' });
        expect((await db.query<{ lease_id: string }>('SELECT lease_id FROM public.active_recording_lease WHERE user_id=$1', [uid])).rows)
            .toEqual([{ lease_id: lease }]);
        expect(await saveTake(uid, lease, 'synthetic J1.e take')).toBe('saved');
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

    const obligations = async (uid: string) => (await db.query(
        'SELECT to_jsonb(o) AS r FROM public.account_save_obligations o WHERE user_id=$1 ORDER BY lease_id', [uid])).rows;
    /** The nightly's refused-save probe: a signed-in save that carries no lease. */
    const saveWithoutLease = (uid: string) => one(uid, 'SELECT public.create_session_and_update_usage(p_session_data => $1::jsonb, '
        + "p_engine_type => 'private', p_idempotency_key => $2::uuid) AS r",
    [JSON.stringify({ save_only: true, duration: 42, total_words: 1, product: 'open_mic' }), randomUUID()]);
    /** #2079: the new client's durable save identity is the admitted lease UUID, frozen on this take. */
    const retryMissingRow = (uid: string, lease: string, key = lease) => one(uid,
        "SELECT public.create_session_and_update_usage($1::jsonb,'private',$2::uuid) AS r",
        [JSON.stringify({ title: 'synthetic #2079 retry', save_only: true, duration: 42, total_words: 0, product: 'open_mic', lease_id: lease }), key]);
    const billedSeconds = async (uid: string) => Number((await db.query<{ n: number }>(
        'SELECT coalesce(sum(incremental_seconds),0)::int AS n FROM public.usage_checkpoints WHERE user_id=$1', [uid])).rows[0].n);

    it.each([false, true])('#2079: missing-row Retry Save after trial expiry, lease released=%s, saves the admitted take exactly once', async (released) => {
        const { uid, lease } = await admittedLease(`save-only-released-${released}`);
        expect(await sessions(uid)).toBe(0);
        await expire(uid);
        const releasedResult = released ? await refusal(uid, 'SELECT public.release_recording_lease($1) AS r', [lease]) : 'ok';
        expect(releasedResult).toBe('ok');
        const saved = await retryMissingRow(uid, lease);
        expect(saved.error ?? null).toBeNull();
        expect(saved).toMatchObject({ usage_exceeded: false });
        const id = (saved.new_session as { id: string }).id;
        const actual = (await db.query('SELECT lease_id,idempotency_key,recording_fenced_at,recording_fenced_reason FROM public.sessions WHERE id=$1', [id])).rows[0];
        expect(actual).toMatchObject({ lease_id: lease, idempotency_key: lease, recording_fenced_reason: 'save_only' });
        expect(actual.recording_fenced_at).not.toBeNull();
        expect(await sessions(uid)).toBe(1);
        expect(await billedSeconds(uid)).toBe(42);
        expect(await refusal(uid, 'SELECT public.heartbeat_session($1::uuid,$2) AS r', [id, 43])).toMatch(/lease_revoked|recording_fenced/);
        expect(await retryMissingRow(uid, lease)).toMatchObject({ new_session: { id }, is_duplicate: true });
        expect(await complete(uid, id)).toMatchObject({success: true, final_status: 'completed'});
        expect(await complete(uid, id)).toMatchObject({success: true, idempotent: true});
        expect(await row(id)).toMatchObject({status: 'completed', duration: 42, lease_id: lease});
        expect(await retryMissingRow(uid, lease)).toMatchObject({ new_session: { id }, is_duplicate: true });
        expect(await sessions(uid)).toBe(1);
        expect(await billedSeconds(uid)).toBe(42);
        expect(await usage(uid)).toMatchObject({can_start: false, error: 'trial_expired'});
        expect(await refusal(uid, 'SELECT public.consume_ai_suggestion_quota(3) AS r')).toMatch(/payment_required/);
        expect(await retryMissingRow(uid, lease, randomUUID())).toMatchObject({new_session: null});
        expect(await sessions(uid)).toBe(1);
        expect(await billedSeconds(uid)).toBe(42);
    });

    it('#2079: only one original take can consume this account’s trial-expiry save qualification', async () => {
        const { uid, lease } = await admittedLease('one-expiry-admission');
        const other = randomUUID();
        // Disposable database fixture: two server-owned admissions already exist, but expiry permits just one recovery.
        await db.query('INSERT INTO public.account_save_obligations(user_id,lease_id,lease_started_at) VALUES($1,$2,now())', [uid, other]);
        await expire(uid);
        const saved = await retryMissingRow(uid, lease);
        expect(saved.error ?? null).toBeNull();
        const id = (saved.new_session as { id: string }).id;
        expect(await complete(uid, id)).toMatchObject({success:true});
        const billed = await billedSeconds(uid);
        expect(await retryMissingRow(uid, other)).toMatchObject({new_session:null, error:'trial_expired'});
        expect(await sessions(uid)).toBe(1);
        expect(await billedSeconds(uid)).toBe(billed);
        expect(await retryMissingRow(uid, lease)).toMatchObject({new_session:{id}, is_duplicate:true});
        expect(await complete(uid, id)).toMatchObject({success:true, idempotent:true});
        // The receipt is private and survives removal of the completed take; it is not a new entitlement.
        const marks = (await db.query('SELECT lease_id,session_id FROM public.trial_expiry_save_admissions WHERE user_id=$1', [uid])).rows;
        expect(marks).toEqual([{lease_id:lease,session_id:id}]);
        await expect(asUser(uid, () => db.query('SELECT * FROM public.trial_expiry_save_admissions'))).rejects.toThrow(/permission denied/);
        await db.query('DELETE FROM public.sessions WHERE id=$1', [id]);
        expect((await db.query('SELECT lease_id,session_id FROM public.trial_expiry_save_admissions WHERE user_id=$1', [uid])).rows).toEqual(marks);
        expect(await retryMissingRow(uid, other)).toMatchObject({new_session:null, error:'trial_expired'});
    });
    it('#2079: the existing-row expiry save and missing-row retry share the same account qualification', async () => {
        const { uid, lease, session } = await startedTake('one-admission-existing-row');
        const other = randomUUID();
        // The second internal test fixture must not get a second expiry exception.
        await db.query('INSERT INTO public.account_save_obligations(user_id,lease_id,lease_started_at) VALUES($1,$2,now())', [uid, other]);
        await expire(uid);
        expect(await complete(uid, session)).toMatchObject({success:true});
        const billed = await billedSeconds(uid);
        expect(await retryMissingRow(uid, other)).toMatchObject({new_session:null, error:'trial_expired'});
        expect(await sessions(uid)).toBe(1);
        expect(await billedSeconds(uid)).toBe(billed);
        expect(await complete(uid, session)).toMatchObject({success:true, idempotent:true});
        expect((await row(session)).lease_id).toBe(lease);
    });
    it('#2079: forged, foreign, mismatched-key, expired or abandoned leases confer no save-only access', async () => {
        const { uid, lease } = await admittedLease('save-only-negative');
        const other = await admittedLease('save-only-other');
        await expire(uid);
        const before = await obligations(uid);
        for (const [candidate, key] of [[randomUUID(), randomUUID()], [other.lease, other.lease], [lease, randomUUID()]]) {
            expect(await retryMissingRow(uid, candidate, key)).toMatchObject({new_session: null});
            expect(await sessions(uid)).toBe(0);
            expect(await billedSeconds(uid)).toBe(0);
            expect(await obligations(uid)).toEqual(before);
        }
        const expired = await account('save-only-after-expiry');
        await expire(expired);
        const fresh = randomUUID();
        expect(await acquire(expired, fresh)).toMatchObject({acquired: true});
        expect(await retryMissingRow(expired, fresh)).toMatchObject({new_session: null});
        expect(await sessions(expired)).toBe(0);
        const abandoned = await admittedLease('save-only-abandoned');
        expect(await one(abandoned.uid, 'SELECT public.abandon_recording_start_v1($1::uuid) AS r',[abandoned.lease])).toMatchObject({abandoned: true});
        await expire(abandoned.uid);
        expect(await retryMissingRow(abandoned.uid, abandoned.lease)).toMatchObject({new_session: null});
        expect(await sessions(abandoned.uid)).toBe(0);
    });

    const openObligations = async (uid: string) => (await db.query<{ lease_id: string; phase: string }>(
        "SELECT lease_id, phase FROM public.account_save_obligations WHERE user_id=$1 AND phase<>'completed'", [uid])).rows;

    it('#2079 A: Retry Save during live trial settles the original save obligation', async () => {
        const { uid, lease } = await admittedLease('probe-live');
        const saved = await retryMissingRow(uid, lease);
        expect(saved.error ?? null).toBeNull();
        expect(await complete(uid, (saved.new_session as { id: string }).id)).toMatchObject({ success: true });
        await refusal(uid, 'SELECT public.release_recording_lease($1) AS r', [lease]);
        expect(await openObligations(uid)).toEqual([]);
    });
    it('#2079 A control: ordinary late create settles the original save obligation', async () => {
        const { uid, lease } = await admittedLease('probe-live-control');
        const saved = await create(uid, lease, 42);
        expect(await complete(uid, (saved.new_session as { id: string }).id)).toMatchObject({ success: true });
        expect(await openObligations(uid)).toEqual([]);
    });
    it('#2079 B: retry creates in trial, completion succeeds after expiry', async () => {
        const { uid, lease } = await admittedLease('probe-between');
        const saved = await retryMissingRow(uid, lease);
        expect(saved.error ?? null).toBeNull();
        await expire(uid);
        expect(await complete(uid, (saved.new_session as { id: string }).id)).toMatchObject({ success: true });
        expect(await openObligations(uid)).toEqual([]);
        expect(await sessions(uid)).toBe(1);
        expect(await billedSeconds(uid)).toBe(42);
    });
    it('#2079 C: stale lease displaced; ordinary Stop refused, same-take retry accepted', async () => {
        const { uid, lease } = await admittedLease('probe-displaced');
        await db.query("UPDATE public.active_recording_lease SET heartbeat_at=now()-interval '1 minute' WHERE user_id=$1", [uid]);
        expect(await one(uid, "SELECT public.acquire_recording_lease($1::uuid,'other',false) AS r", [randomUUID()])).toMatchObject({ acquired: true });
        expect((await create(uid, lease, 42)).error).toBe('lease_not_held');
        const saved = await retryMissingRow(uid, lease);
        expect(saved.error ?? null).toBeNull();
        expect(await complete(uid, (saved.new_session as { id: string }).id)).toMatchObject({ success: true });
        const open = await openObligations(uid);
        expect(open.map(o => o.lease_id)).not.toContain(lease);
    });

    it('#2079: the new exact lease/key shape cannot fall back to an unrelated save while access is live', async () => {
        const first = await admittedLease('live-owner');
        const foreignUid = await account('live-foreign');
        for (const candidate of [first.lease, randomUUID()]) {
            expect(await retryMissingRow(foreignUid, candidate)).toMatchObject({ new_session: null });
        }
        expect(await sessions(foreignUid)).toBe(0);
        expect(await billedSeconds(foreignUid)).toBe(0);
        expect(await sessions(first.uid)).toBe(0);
        expect(await openObligations(first.uid)).toMatchObject([{ lease_id: first.lease, phase: 'admitted' }]);
    });

    it('#2079: a lapsed paid account cannot use the missing-row exception', async () => {
        const uid = await account('save-only-paid-lapse');
        await db.query(`UPDATE public.user_profiles SET trial_expires_at=now()-interval '40 days', subscription_status='pro', stripe_subscription_id='sub_synthetic_j1e_'||id::text WHERE id=$1`, [uid]);
        const lease = randomUUID();
        expect(await acquire(uid, lease)).toMatchObject({acquired: true});
        await db.query("UPDATE public.user_profiles SET subscription_status='free', stripe_subscription_id=NULL WHERE id=$1", [uid]);
        expect(await retryMissingRow(uid,lease)).toMatchObject({new_session: null});
        expect(await sessions(uid)).toBe(0);
        expect(await billedSeconds(uid)).toBe(0);
    });

    /** Runs `work` as the service, then rolls everything it did back. */
    const undone = async <T>(work: () => Promise<T>): Promise<T> => {
        await db.query("SELECT set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claim.role','service_role',false), set_config('request.jwt.claim.session_id','',false), set_config('request.headers','{}',false)");
        await db.exec('BEGIN');
        try { return await work(); } finally { await db.exec('ROLLBACK'); }
    };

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

        // A refused save changes no save record, so the account can still be deleted. It used to leave an `admitted` record
        // that no take could settle, and the Auth delete guard then refused (nightly J1.e, 2026-12-19).
        const settled = await obligations(uid);
        expect(settled).toHaveLength(1);
        expect(await saveWithoutLease(uid)).toMatchObject({ new_session: null, usage_exceeded: true, error: 'trial_expired' });
        expect(await obligations(uid)).toEqual(settled);
        const remove = () => db.query('DELETE FROM auth.users WHERE id=$1', [uid]);
        await undone(remove);
        // Housekeeping that every save call does first is kept on a refusal: the account's own take past its `expires_at` is
        // closed as failed, which settles its save record, and nothing else of it changes. The refused save adds no record.
        const stale = await startedTake('expired-take');
        await db.query("UPDATE public.sessions SET expires_at=now()-interval '1 minute' WHERE id=$1", [stale.session]);
        await expire(stale.uid);
        const open = await obligations(stale.uid) as { r: Json }[];
        expect(open.map(o => [o.r.phase, o.r.session_id])).toEqual([['admitted', stale.session]]);
        expect(await saveWithoutLease(stale.uid)).toMatchObject({ new_session: null, error: 'trial_expired' });
        expect(await row(stale.session)).toMatchObject({ status: 'failed', duration: 0, transcript: null, lease_id: stale.lease });
        expect(await sessions(stale.uid)).toBe(1);
        expect(await obligations(stale.uid)).toEqual([{ r: { ...open[0].r, phase: 'completed' } }]);

        // The one account it already happened to: the recovery removes exactly that refused record besides the saved take's own.
        const target = (await db.query<Json>('SELECT * FROM public.run_owned_start_recovery_targets WHERE target_key=$1', [J1E_TARGET])).rows[0];
        await db.query('UPDATE auth.users SET email=$2, raw_app_meta_data=$3::jsonb WHERE id=$1', [uid,
            'rwt-journey-trial-crossing-1797697800000-50509789181@speaksharp.test', JSON.stringify({ ct_run: target.run_binding, canary: true })]);
        const digest = createHash('sha256').update(['speaksharp-nightly-leg-account/v1', target.run_id, target.run_attempt, 'J1.e', uid].join('\n')).digest('hex');
        await db.query('UPDATE public.run_owned_start_recovery_targets SET owner_digest=$1, pinned_at=now() WHERE target_key=$2', [digest, J1E_TARGET]);
        await db.query("UPDATE public.active_app_instance SET deadline=now()-interval '1 second' WHERE user_id=$1", [uid]);
        await db.query("UPDATE public.active_recording_lease SET heartbeat_at=now()-interval '2 minutes' WHERE user_id=$1", [uid]);
        const extra = randomUUID();
        const bystander = await account('bystander');
        const ADD = `INSERT INTO public.account_save_obligations(user_id,lease_id,session_id,phase,lease_started_at)`;
        const REFUSED = `${ADD} VALUES('${uid}','${extra}','${extra}','admitted',NULL)`;
        const recoverAfter = (leftover: string) => undone(async () => {
            await db.exec(leftover);
            const result = (await db.query<{ r: Json }>('SELECT public.recover_run_owned_j1e_completed_take_v1($1) AS r', [digest])).rows[0].r;
            const left = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM auth.users WHERE id=$1', [uid])).rows[0].n;
            return [result.status, result.reason ?? null, left, (await obligations(uid)).length];
        });
        await expect(undone(async () => { await db.exec(REFUSED); await remove(); })).rejects.toThrow(/account admitted save unsettled/);
        expect(await recoverAfter(REFUSED)).toEqual(['CLEARED', null, 0, 0]);
        const held = (records: number) => ['HOLD_SHAPE', 'writer_not_settled', 1, records];
        // Anything that could still be unfinished work is refused, and nothing is removed.
        const own = `WHERE user_id='${uid}' AND lease_id='${extra}'`;
        for (const [records, leftover] of [
            [2, `${REFUSED}; UPDATE public.account_save_obligations SET session_id=NULL ${own}`],
            [2, `${REFUSED}; UPDATE public.account_save_obligations SET lease_id=gen_random_uuid() ${own}`],
            [2, `${REFUSED}; UPDATE public.account_save_obligations SET lease_started_at=now() ${own}`],
            [3, `${REFUSED}; ${REFUSED.replaceAll(extra, randomUUID())}`],
            [3, `${REFUSED}; ${REFUSED.replaceAll(extra, randomUUID()).replace("'admitted'", "'completed'")}`],
            // A lease that still names the record, idle or beating; and a take that still carries it, with no lease left.
            [2, `${REFUSED}; DELETE FROM public.active_recording_lease WHERE user_id='${uid}'; INSERT INTO public.active_recording_lease(user_id,lease_id,heartbeat_at) VALUES('${uid}','${extra}',now()-interval '2 minutes')`],
            [2, `${REFUSED}; DELETE FROM public.active_recording_lease WHERE user_id='${uid}'; INSERT INTO public.active_recording_lease(user_id,lease_id,heartbeat_at) VALUES('${uid}','${extra}',now())`],
            [2, `${REFUSED}; DELETE FROM public.active_recording_lease WHERE user_id='${uid}'; UPDATE public.sessions SET lease_id='${extra}' WHERE id='${session}'`],
            // Even a lease held under another account's name.
            [2, `${REFUSED}; INSERT INTO public.active_recording_lease(user_id,lease_id,heartbeat_at) VALUES('${bystander}','${extra}',now())`],
        ] as const) expect([leftover, await recoverAfter(leftover)]).toEqual([leftover, held(records)]);

        // The cleanup route, end to end on this account with its one completed record, which the uncorrected recovery would
        // delete too. It must hold before it registers the pin unless both migrations and the corrected code are installed.
        const route = (installed: string) => undone(async () => {
            await db.exec(`CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);
                INSERT INTO supabase_migrations.schema_migrations VALUES ('20261219210000'),('20261219235500');
                UPDATE public.run_owned_start_recovery_targets SET owner_digest=NULL, pinned_at=NULL WHERE target_key='${J1E_TARGET}'; ${installed}`);
            const calls: string[] = [];
            const result = await collectRunOwnedStartRecovery({
                target: { key: J1E_TARGET, runId: '50509789181', attempt: 1, leg: 'J1.e' }, pin: digest,
                rpc: async (name: string, args: Json) => {
                    calls.push(name);
                    const keys = Object.keys(args);
                    await db.exec('SAVEPOINT call');
                    try {
                        return (await db.query<{ r: Json }>(`SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`,
                            keys.map(k => args[k]))).rows[0].r;
                    } catch (e) { await db.exec('ROLLBACK TO SAVEPOINT call'); throw e; }
                },
                getUserById: async (id: string) => ({
                    status: (await db.query('SELECT 1 FROM auth.users WHERE id=$1', [id])).rows.length === 0 ? 'not_found' : 'found' }),
            });
            const left = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM auth.users WHERE id=$1', [uid])).rows[0].n;
            return [result.reason ?? 'cleared', left, calls.filter(name => !name.startsWith('read_'))];
        });
        const uncorrected = readFileSync(resolve(DIR, J1E_RECOVERY), 'utf8')
            .match(/CREATE FUNCTION public\.recover_run_owned_j1e_completed_take_v1[\s\S]*?\$\$;/)![0].replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION');
        const unrecorded = (version: string) => `UPDATE supabase_migrations.schema_migrations SET version='none' WHERE version='${version}'`;
        expect(await recoverAfter(uncorrected)).toEqual(['CLEARED', null, 0, 0]); // what the gate prevents
        for (const [state, installed] of [
            ['only the first migration landed', `${uncorrected} ALTER FUNCTION public.read_run_owned_j1e_recovery_install_v1() RENAME TO not_installed; ${unrecorded('20261219235500')}`],
            ['the correction is not in the ledger', unrecorded('20261219235500')],
            ['the first is not in the ledger', unrecorded('20261219210000')],
            ['the recovery body is the uncorrected one', uncorrected],
        ]) expect([state, ...await route(installed)]).toEqual([state, 'recovery-not-installed', 1, []]);
        const cleared = ['cleared', 0, ['register_run_owned_start_recovery_pin_v1', 'recover_run_owned_j1e_completed_take_v1']];
        expect(await route('')).toEqual(cleared);
        expect(await route(REFUSED)).toEqual(cleared);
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
        // The nightly's own new-save check (its exact planned request). The trial refuses it only when the request names the page's
        // admitted instance. Without that name, enforcement ON refuses it first, which says nothing about the trial.
        const plan = makeTrialRefusalPlan({ origin: 'https://yxlapjuovrsvjswkwnrk.supabase.co', expectedRelease: 'a'.repeat(40),
            ownedAccount: uid, saveRequestId: randomUUID(), coachingRequestId: randomUUID(), ownedSavedTake: randomUUID() });
        const before = await sessions(uid);
        const save = (browser?: Browser) => one(uid, "SELECT public.create_session_and_update_usage($1::jsonb,'private',$2::uuid) AS r",
            [JSON.stringify(plan.save.body.p_session_data), plan.save.body.p_idempotency_key], browser);
        expect(await save()).toMatchObject({ new_session: null, usage_exceeded: true, error: 'trial_expired' });
        const unnamed = await save({ session: browsers.get(uid)!.session, instance: '' }).then((r) => r.error, (e: Error) => e.message);
        expect(unnamed).toBe(enforced ? 'app_instance_not_admitted' : 'trial_expired');
        expect(await sessions(uid)).toBe(before);
    });
});
