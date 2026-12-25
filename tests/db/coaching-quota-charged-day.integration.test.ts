// @vitest-environment node
// CR-3: a coaching request charged at 23:59 UTC and answered after 00:00 UTC. The charge returns the UTC day it counted, and
// the save must name that day. Real migration chain, offline (PGlite). "Yesterday" is reproduced by moving the charged row
// back one day, which is the ledger a request that crossed midnight finds.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const MIGRATION = '20261225100000_coaching_quota_charged_day.sql';
const BOOTSTRAP = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8')
    .split('const BOOTSTRAP = `')[1].split('`;')[0];
const MODEL = JSON.parse(readFileSync(resolve(process.cwd(), 'backend/supabase/functions/get-ai-suggestions/contract.json'), 'utf8')).model as string;
type Charge = { allowed: boolean; used: number; limit: number; usage_date?: string; error?: string };

describe('CR-3: coaching is saved against the day it was charged to', () => {
    let db: PGlite;
    const as = async <T>(role: 'authenticated' | 'service_role' | 'anon', uid: string | null, sql: string, params: unknown[] = []): Promise<T> => {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)", [uid ?? '', role]);
        await db.exec(`SET ROLE ${role}`);
        try { return (await db.query<{ r: T }>(sql, params)).rows[0].r; } finally { await db.exec('RESET ROLE'); }
    };
    const charge = (uid: string | null, limit = 3) => as<Charge>('authenticated', uid, 'SELECT public.consume_ai_suggestion_quota($1) AS r', [limit]);
    const account = async () => {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `cr3-${uid}@example.test`]);
        return uid;
    };
    const utcToday = async () => (await db.query<{ d: string }>("SELECT (now() AT TIME ZONE 'UTC')::date::text AS d")).rows[0].d;
    const ledger = async (uid: string) => (await db.query<{ d: string; n: number }>(
        'SELECT usage_date::text AS d, request_count AS n FROM public.ai_suggestion_usage_daily WHERE user_id=$1 ORDER BY 1', [uid])).rows;
    /** The receipt step inside the coaching service's save, which holds the ledger check. No caller may run it directly, so the owner does. */
    const save = async (uid: string, session: string, day: string, number: number) => {
        try {
            await db.query(`SELECT public.persist_ai_suggestion_with_authority_v1(p_session_id=>$1::uuid,p_user_id=>$2::uuid,
                p_suggestions=>'{"what_worked":"a","what_to_try_next":"b"}'::jsonb,p_provider=>'google_gemini',p_model=>$3,p_quota_scope=>'user_utc_day',
                p_quota_utc_date=>$4::date,p_quota_limit=>3,p_quota_request_number=>$5::integer)`, [session, uid, MODEL, day, number]);
            return 'saved';
        } catch (e) { return (e as Error).message; }
    };

    type Shape = { body: string; owner: string; acl: string; definer: boolean; config: string };
    let before: { counting: Shape; wrapper: Shape }, after: { counting: Shape; wrapper: Shape };
    const functions = async () => {
        const shape = async (name: string) => (await db.query<Shape>(`SELECT md5(prosrc) AS body, proowner::regrole::text AS owner,
            coalesce(proacl::text,'') AS acl, prosecdef AS definer, coalesce(proconfig::text,'') AS config FROM pg_proc WHERE oid=$1::regprocedure`, [`public.${name}(integer)`])).rows[0];
        return { counting: await shape('consume_ai_suggestion_quota__unguarded'), wrapper: await shape('consume_ai_suggestion_quota') };
    };
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        const files = readdirSync(DIR).filter(isProductReplayMigration).sort();
        if (!files.includes(MIGRATION)) throw new Error(`${MIGRATION} is not in the replayed chain`);
        for (const file of files) {
            if (file === MIGRATION) before = await functions();
            await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
            if (file === MIGRATION) after = await functions();
        }
    }, 120_000);
    afterAll(async () => { await db?.close(); });

    it('the charge names the UTC day it counted, and a refusal at the limit names it too', async () => {
        const uid = await account();
        const day = await utcToday();
        expect(await charge(uid, 1)).toMatchObject({ allowed: true, used: 1, limit: 1, usage_date: day });
        expect(await charge(uid, 1)).toMatchObject({ allowed: false, used: 1, usage_date: day });
        expect(await ledger(uid)).toEqual([{ d: day, n: 1 }]);
    });

    it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('a connection set to %s is still counted on the UTC day', async (zone) => {
        const uid = await account();
        const day = await utcToday();
        await db.query("SELECT set_config('TimeZone',$1,false)", [zone]);
        try { expect((await charge(uid)).usage_date).toBe(day); } finally { await db.exec("SET TimeZone='UTC'"); }
        expect(await ledger(uid)).toEqual([{ d: day, n: 1 }]);
    });

    it('a request that crossed midnight saves once on its charged day, with or without a row for the new day', async () => {
        const uid = await account();
        const charged = await charge(uid);
        const day = await utcToday();
        await db.query('UPDATE public.ai_suggestion_usage_daily SET usage_date = usage_date - 1 WHERE user_id=$1', [uid]);
        const [{ d: yesterday }] = await ledger(uid);
        const session = randomUUID();
        await db.query("INSERT INTO public.sessions(id,user_id,status) VALUES($1,$2,'completed')", [session, uid]);
        // The defect: naming the day the answer came back finds no charge.
        expect(await save(uid, session, day, charged.used)).toMatch(/not backed by the usage ledger/);
        expect(await save(uid, session, yesterday, charged.used)).toBe('saved');
        await charge(uid); // the next day's own first request
        expect(await save(uid, session, yesterday, charged.used)).toBe('saved');
        expect(await ledger(uid)).toEqual([{ d: yesterday, n: 1 }, { d: day, n: 1 }]);
        // An ordinal the charged day never reached is still refused, and so is another person's charge.
        expect(await save(uid, session, yesterday, 2)).toMatch(/not backed by the usage ledger/);
        expect(await save(await account(), session, yesterday, 1)).toMatch(/not backed by the usage ledger/);
    });

    it('changes only that function: refuses any other predecessor, and leaves the access wrapper, owner and grants as they were', async () => {
        expect(after.wrapper).toEqual(before.wrapper);
        expect({ ...after.counting, body: '' }).toEqual({ ...before.counting, body: '' });
        expect(after.counting.body).not.toBe(before.counting.body);
        // Applied already, so the exact predecessor is gone: a second apply is refused and changes nothing.
        await expect(db.exec(readFileSync(resolve(DIR, MIGRATION), 'utf8'))).rejects.toThrow('exact coaching quota predecessor required');
        await db.exec('ROLLBACK');
        expect(await functions()).toEqual(after);
    });

    it('the counting function stays closed to every caller, and the guarded one to signed-out callers', async () => {
        for (const role of ['anon', 'authenticated', 'service_role'] as const) {
            await expect(as(role, null, 'SELECT public.consume_ai_suggestion_quota__unguarded(3) AS r')).rejects.toThrow(/permission denied/);
        }
        await expect(as('anon', null, 'SELECT public.consume_ai_suggestion_quota(3) AS r')).rejects.toThrow(/permission denied/);
    });
});
