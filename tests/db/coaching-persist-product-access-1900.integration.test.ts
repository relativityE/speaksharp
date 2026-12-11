// @vitest-environment node
// #1900: persist_account_coaching_with_consent_v1 (20261117105700) locked the profile but never checked product access, so
// a coaching request admitted before a trial expired could still store its result after expiry. The issue's criteria:
// "The product-access check runs inside the persistence transaction, so a result whose account lost product access before
// commit is refused and not stored", and "Evaluate the canonical entitlement rules at actual wall-clock time (for example
// clock_timestamp()), not transaction-start time."
//
// Real migration chain, offline (PGlite). Each case is admitted while the trial is live (quota consumed, operation begun),
// exactly as the Edge function does before the provider call; only the persist runs after the trial ends. The
// native two-session proof (persistence waiting on the profile lock across the instant) is
// tests/db/coaching-persist-product-access-1900-realpg.test.mjs.
//
// One-instance enforcement (20261203180000, #2055) runs OFF and ON for the persistence cases. The take is saved from the
// account's admitted browser (its auth session and app instance, as the release client does); the persist itself is the Edge
// function's service-role call, which the admission trigger leaves to the Edge's own instance check. Under both settings the
// coaching must be refused after expiry.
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
const MODEL = JSON.parse(readFileSync(resolve(process.cwd(), 'backend/supabase/functions/get-ai-suggestions/contract.json'), 'utf8')).model as string;
const PAYLOAD = '{"version":"gemini_coaching_v1","what_worked":"Synthetic control","what_to_try_next":"Synthetic next step"}';
const NEXT_ACTION = JSON.stringify({
    reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
    value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1',
});
type Admitted = { uid: string; session: string; operation: string };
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
const CANDIDATE = 'backend/supabase/migrations/20261205030000_take_crosses_trial_expiry_1900.sql';
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
/** The #1900 migration bytes as executed (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS witness). */
const consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string }[] = [];

async function chain(record = false, enforced = false): Promise<PGlite> {
    const db = new PGlite();
    await db.exec(BOOTSTRAP);
    await db.exec(SIGN_IN);
    for (const file of readdirSync(DIR).filter(isProductReplayMigration).sort()) {
        const bytes = readFileSync(resolve(DIR, file));
        await db.exec(bytes.toString('utf8'));
        if (record && `backend/supabase/migrations/${file}` === CANDIDATE) {
            const beforeSha256 = sha256(bytes);
            const afterSha256 = sha256(readFileSync(resolve(process.cwd(), CANDIDATE)));
            expect(afterSha256).toBe(beforeSha256);
            consumed.push({ file: CANDIDATE, sha256: beforeSha256, beforeSha256, afterSha256 });
        }
    }
    await db.exec('GRANT SELECT ON public.user_profiles TO authenticated');
    await db.exec('ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz');
    // The operator switch, as production sets it; read back so a silent no-op cannot pass as ON.
    await db.query('SELECT public.set_app_instance_enforcement($1)', [enforced]);
    const state = (await db.query<{ enforced: boolean }>('SELECT enforced FROM public.app_instance_rollout WHERE singleton')).rows;
    if (state.length !== 1 || state[0].enforced !== enforced) throw new Error(`enforcement is not ${enforced}`);
    return db;
}

function fixtures(db: () => PGlite, enforced = false) {
    /** The browser each account signed in from: its auth session and the app instance its page opened. */
    const browsers = new Map<string, { session: string; instance: string }>();
    async function as<T>(role: 'authenticated' | 'service_role', uid: string | null, work: () => Promise<T>): Promise<T> {
        await db().query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid ?? '']);
        await db().query("SELECT set_config('request.jwt.claim.role',$1,false)", [role]);
        // A user call carries its token's session claim and its page's app-instance header; the service-role call neither.
        const browser = role === 'authenticated' && uid ? browsers.get(uid) : undefined;
        await db().query("SELECT set_config('request.jwt.claim.session_id',$1,false), set_config('request.headers',$2,false)",
            [browser?.session ?? '', JSON.stringify(browser ? { 'x-speaksharp-app-instance': browser.instance } : {})]);
        await db().exec(`SET ROLE ${role}`);
        try { return await work(); } finally { await db().exec('RESET ROLE'); }
    }
    const one = async <T = Record<string, unknown>>(role: 'authenticated' | 'service_role', uid: string | null, sql: string, params: unknown[] = []) =>
        as(role, uid, async () => (await db().query<{ r: T }>(sql, params)).rows[0].r);

    /** A trial account that saved a take and was admitted to coach it, all while the trial is live (as the Edge does). */
    async function admitted(): Promise<Admitted> {
        const uid = randomUUID();
        await db().query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `coach-1900-${uid}@example.test`]);
        const browser = { session: randomUUID(), instance: randomUUID() };
        await db().query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [browser.session, uid]);
        browsers.set(uid, browser);
        const opened = await as('authenticated', uid, async () => (await db().query<{ r: boolean | null }>(
            'SELECT public.open_app_instance($1::uuid) AS r', [browser.instance])).rows[0].r);
        expect(opened).toBe(enforced ? true : null);
        const lease = randomUUID();
        const session = await as('authenticated', uid, async () => {
            await db().query('SELECT public.set_practice_privacy_choices_v1(true,true,NULL)');
            await db().query("SELECT public.acquire_recording_lease($1::uuid,'coach-1900',false)", [lease]);
            const created = (await db().query<{ r: { new_session: { id: string } } }>(
                "SELECT public.create_session_and_update_usage($1::jsonb,'private') AS r",
                [JSON.stringify({ title: 'synthetic coaching take', duration: 0, total_words: 0, lease_id: lease })])).rows[0].r;
            const id = created.new_session.id;
            const done = (await db().query<{ r: { success: boolean } }>(`SELECT public.complete_session_v2(
                p_session_id => $1::uuid, p_status => 'completed', p_final_duration => 42, p_next_action => $2::jsonb,
                p_total_words => 120, p_clarity_score => 80, p_wpm => 130, p_filler_counts => '{}'::jsonb,
                p_final_transcript => 'synthetic coaching words') AS r`, [id, NEXT_ACTION])).rows[0].r;
            expect(done).toMatchObject({ success: true });
            await db().query('SELECT public.release_recording_lease($1)', [lease]);
            await db().query('SELECT public.consume_ai_suggestion_quota(3)');
            return id;
        });
        const operation = randomUUID();
        expect(await one('service_role', null, 'SELECT public.begin_account_coaching_v1($1,$2,$3) AS r', [uid, session, operation]))
            .toMatchObject({ admitted: true });
        return { uid, session, operation };
    }
    const persistSql = `SELECT public.persist_account_coaching_with_consent_v1($1,true,$2,$3,'${PAYLOAD}'::jsonb,
        'google_gemini','${MODEL}','user_utc_day',CURRENT_DATE,3,1,1) AS r`;
    const persist = async (a: Admitted) => {
        try { return { ok: await one('service_role', null, persistSql, [a.operation, a.session, a.uid]) }; }
        catch (e) { return { error: (e as Error).message }; }
    };
    /** What a refused persist must not leave behind: no stored coaching, the operation not persisted. */
    const stored = async (a: Admitted) => ({
        coaching: (await db().query<{ n: number }>('SELECT count(*)::int AS n FROM public.sessions WHERE id=$1 AND ai_suggestions IS NOT NULL', [a.session])).rows[0].n,
        phase: (await db().query<{ phase: string }>('SELECT phase FROM public.account_coaching_operations WHERE operation_id=$1', [a.operation])).rows[0].phase,
    });
    return { as, admitted, persist, persistSql, stored };
}

describe.each(MODES)('#1900: coaching persistence checks product access inside its own transaction, $mode', ({ enforced }) => {
    let db: PGlite;
    const f = fixtures(() => db, enforced);
    beforeAll(async () => {
        // The SQL witness records the OFF chain only, so its consumed list is unchanged; the ON chain executes the same bytes.
        db = await chain(!enforced, enforced);
        // Setup guard: the candidate migration was applied exactly once (a throw here fails every case below).
        if (consumed.length !== 1) throw new Error(`candidate migration consumed ${consumed.length} times, expected once`);
    }, 120_000);
    afterAll(async () => {
        await db?.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
            phaseId: binding.phaseId, bindingSha256: sha256(JSON.stringify(binding)),
            consumer: 'tests/db/coaching-persist-product-access-1900.integration.test.ts', consumed }));
    });

    it('CONTROL: admitted and persisted while the trial is live, the coaching is stored', async () => {
        const a = await f.admitted();
        expect((await f.persist(a)).error).toBeUndefined();
        expect(await f.stored(a)).toEqual({ coaching: 1, phase: 'completed' });
    });

    it('admitted in trial, persisted after expiry: refused with payment_required and nothing stored', async () => {
        const a = await f.admitted();
        await wait(25);
        await db.query("UPDATE public.user_profiles SET trial_expires_at=now()-interval '1 millisecond' WHERE id=$1", [a.uid]);
        expect((await f.persist(a)).error).toMatch(/payment_required/);
        expect(await f.stored(a)).toEqual({ coaching: 0, phase: 'admitted' });
    });

    it('wall clock, not transaction start: the trial ends inside the persisting transaction and the persist is refused', async () => {
        const a = await f.admitted();
        const outcome = await f.as('service_role', null, async () => {
            await db.exec('BEGIN');
            try {
                // The transaction starts with the trial live (now() is fixed here), then the trial ends before the persist.
                await db.exec("RESET ROLE; UPDATE public.user_profiles SET trial_expires_at=clock_timestamp()+interval '200 milliseconds' "
                    + `WHERE id='${a.uid}'; SET ROLE service_role;`);
                await db.query('SELECT pg_sleep(0.3)');
                await db.exec('RESET ROLE');
                // At transaction start the trial was live; at the wall clock it has ended.
                expect((await db.query<{ tx_live: boolean; clock_live: boolean }>(
                    `SELECT trial_expires_at > now() AS tx_live, trial_expires_at > clock_timestamp() AS clock_live
                       FROM public.user_profiles WHERE id='${a.uid}'`)).rows[0]).toEqual({ tx_live: true, clock_live: false });
                await db.exec('SET ROLE service_role');
                await db.query(f.persistSql, [a.operation, a.session, a.uid]);
                await db.exec('COMMIT');
                return 'persisted';
            } catch (e) {
                await db.exec('ROLLBACK');
                return (e as Error).message;
            }
        });
        expect(outcome).toMatch(/payment_required/);
        expect(await f.stored(a)).toEqual({ coaching: 0, phase: 'admitted' });
    });

    // The issue: "Account deletion remains reachable for an expired, unpaid account." After the refusal the Edge function
    // retires the admission it holds (finish_account_coaching_local_v1, its finally block); the account then deletes.
    it('after the refusal, the retired admission leaves the expired unpaid account deletable', async () => {
        const a = await f.admitted();
        await wait(25);
        await db.query("UPDATE public.user_profiles SET trial_expires_at=now()-interval '1 millisecond' WHERE id=$1", [a.uid]);
        expect((await f.persist(a)).error).toMatch(/payment_required/);
        const remove = async () => {
            try { await db.query('DELETE FROM auth.users WHERE id=$1', [a.uid]); return 'deleted'; } catch (e) { return (e as Error).message; }
        };
        // Control: while the admission is still open, the account cannot be deleted under it.
        expect(await remove()).not.toBe('deleted');
        const retired = await f.as('service_role', null, async () => (await db.query<{ r: boolean }>(
            'SELECT public.finish_account_coaching_local_v1($1,$2,$3) AS r', [a.uid, a.session, a.operation])).rows[0].r);
        expect(retired).toBe(true);
        expect(await remove()).toBe('deleted');
        expect((await db.query('SELECT 1 FROM public.user_profiles WHERE id=$1', [a.uid])).rows).toHaveLength(0);
    });

    it('paid accounts are unaffected: a paid account whose trial ended long ago persists', async () => {
        const a = await f.admitted();
        await db.query(`UPDATE public.user_profiles SET trial_expires_at=now()-interval '40 days', subscription_status='pro',
            stripe_subscription_id='sub_synthetic_coach_'||id::text WHERE id=$1`, [a.uid]);
        expect((await f.persist(a)).error).toBeUndefined();
        expect(await f.stored(a)).toEqual({ coaching: 1, phase: 'completed' });
    });

    it('consent is still checked: an account without the coaching choice is refused with coaching_consent_required', async () => {
        const a = await f.admitted();
        await db.query('UPDATE public.practice_privacy_choices SET ai_coaching=false WHERE user_id=$1', [a.uid]);
        expect((await f.persist(a)).error).toMatch(/coaching_consent_required/);
        expect(await f.stored(a)).toEqual({ coaching: 0, phase: 'admitted' });
    });
});

describe('#1900: the wall-clock rule is load-bearing (a now()-based check would store the result)', () => {
    let db: PGlite;
    const f = fixtures(() => db);
    beforeAll(async () => {
        db = await chain();
        // MUTANT, isolated database only: the same helper evaluated at transaction start instead of the wall clock.
        const def = (await db.query<{ d: string }>(
            "SELECT pg_get_functiondef('public._ss_product_access_at_clock_1900(uuid)'::regprocedure) AS d")).rows[0].d;
        // Setup guard: the helper reads the wall clock exactly once, so the mutant replaces exactly that read.
        if (def.split('clock_timestamp()').length !== 2) throw new Error('helper does not read clock_timestamp() exactly once');
        await db.exec(def.replace('clock_timestamp()', 'now()'));
    }, 120_000);
    afterAll(async () => { await db?.close(); });

    it('MUTANT: the trial ending inside the transaction is missed and the coaching is stored', async () => {
        const a = await f.admitted();
        await f.as('service_role', null, async () => {
            await db.exec('BEGIN');
            await db.exec("RESET ROLE; UPDATE public.user_profiles SET trial_expires_at=clock_timestamp()+interval '200 milliseconds' "
                + `WHERE id='${a.uid}'; SET ROLE service_role;`);
            await db.query('SELECT pg_sleep(0.3)');
            await db.query(f.persistSql, [a.operation, a.session, a.uid]);
            await db.exec('COMMIT');
        });
        expect(await f.stored(a)).toEqual({ coaching: 1, phase: 'completed' });
    });
});
