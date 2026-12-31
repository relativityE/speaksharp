// @vitest-environment node
// Nightly J3.a, Dec 31: the daily coaching charge may be asked twice when it gives no answer. One coaching operation costs one unit,
// however often it is asked, and nothing once it is settled. Real migration chain, offline (PGlite; one connection, so the
// two-connection race is in coaching-charge-once-realpg.test.mjs).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { isProductReplayMigration } from '../helpers/productReplayMigrations.mjs';

const DIR = resolve(process.cwd(), 'backend/supabase/migrations');
const MIGRATION = '20261231213500_coaching_charge_once_per_operation.sql';
const BOOTSTRAP = readFileSync(resolve(process.cwd(), 'tests/db/trial-read-access-current-chain.integration.test.ts'), 'utf8')
    .split('const BOOTSTRAP = `')[1].split('`;')[0];
type Charge = { allowed: boolean; used: number; remaining: number; usage_date: string };

describe('one coaching operation costs one daily unit', () => {
    let db: PGlite;
    let chargeBefore: string, chargeAfter: string;
    const as = async <T>(role: 'authenticated' | 'service_role' | 'anon', uid: string | null, sql: string, params: unknown[] = []): Promise<T> => {
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)", [uid ?? '', role]);
        await db.exec(`SET ROLE ${role}`);
        try { return (await db.query<{ r: T }>(sql, params)).rows[0].r; } finally { await db.exec('RESET ROLE'); }
    };
    type Operation = { id: string | null; session: string | null };
    const once = (uid: string | null, operation: Operation, limit: number | null = 3) =>
        as<Charge>('authenticated', uid, 'SELECT public.consume_ai_suggestion_quota_once_v1($1::uuid,$2::uuid,$3) AS r', [operation.id, operation.session, limit]);
    const spent = async (uid: string) => (await db.query<{ n: number }>(
        'SELECT coalesce(sum(request_count),0)::int AS n FROM public.ai_suggestion_usage_daily WHERE user_id=$1', [uid])).rows[0].n;
    const account = async () => {
        const uid = randomUUID();
        await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [uid, `once-${uid}@example.test`]);
        return uid;
    };
    const admitted = async (uid: string) => {
        const session = randomUUID(), id = randomUUID();
        await db.query("INSERT INTO public.sessions(id,user_id,status) VALUES($1,$2,'completed')", [session, uid]);
        const answer = await as<{ admitted: boolean }>('service_role', null, 'SELECT public.begin_account_coaching_v1($1,$2,$3) AS r', [uid, session, id]);
        expect(answer.admitted).toBe(true);
        return { id, session };
    };
    const definition = async () => (await db.query<{ d: string }>(
        "SELECT pg_get_functiondef('public.consume_ai_suggestion_quota(integer)'::regprocedure) || coalesce(proacl::text,'') AS d FROM pg_proc WHERE oid='public.consume_ai_suggestion_quota(integer)'::regprocedure")).rows[0].d;

    beforeAll(async () => {
        db = new PGlite();
        await db.exec(BOOTSTRAP);
        const files = readdirSync(DIR).filter(isProductReplayMigration).sort();
        if (!files.includes(MIGRATION)) throw new Error(`${MIGRATION} is not in the replayed chain`);
        for (const file of files) {
            if (file === MIGRATION) chargeBefore = await definition();
            await db.exec(readFileSync(resolve(DIR, file), 'utf8'));
            if (file === MIGRATION) chargeAfter = await definition();
        }
    }, 120_000);
    afterAll(async () => { await db?.close(); });

    it('asked twice, it charges once and gives the same receipt; the next operation is charged on its own', async () => {
        const uid = await account();
        const first = await admitted(uid);
        const receipt = await once(uid, first);
        expect(receipt).toMatchObject({ allowed: true, used: 1, remaining: 2 });
        expect(await once(uid, first)).toEqual(receipt);
        expect(await spent(uid)).toBe(1);
        expect(await once(uid, await admitted(uid))).toMatchObject({ allowed: true, used: 2 });
        expect(await spent(uid)).toBe(2);
        expect(await once(uid, first), 'the first receipt never changes').toEqual(receipt);
    });

    it('a refusal at the limit is kept too, and costs nothing', async () => {
        const uid = await account();
        await once(uid, await admitted(uid), 1);
        const over = await admitted(uid);
        const refusal = await once(uid, over, 1);
        expect(refusal).toMatchObject({ allowed: false, used: 1 });
        expect(await once(uid, over, 1)).toEqual(refusal);
        expect(await spent(uid)).toBe(1);
    });

    it.each(['refused', 'completed', 'unknown'])('a charge that arrives after its operation is %s is refused and costs nothing', async (phase) => {
        const uid = await account();
        const operation = await admitted(uid);
        await db.query("UPDATE public.account_coaching_operations SET phase=$2, suggestion_sha256=repeat('a',64) WHERE operation_id=$1", [operation.id, phase]);
        await expect(once(uid, operation)).rejects.toThrow('coaching operation not admitted');
        expect(await spent(uid)).toBe(0);
    });

    it('asked again with another limit, it refuses instead of guessing, and keeps the receipt', async () => {
        const uid = await account();
        const operation = await admitted(uid);
        const receipt = await once(uid, operation);
        await expect(once(uid, operation, 4)).rejects.toThrow('coaching charge unconfirmed');
        expect(await once(uid, operation)).toEqual(receipt);
        expect(await spent(uid)).toBe(1);
    });

    it('asked before midnight UTC and again after it, the receipt still names the charged day, and the new day is not charged', async () => {
        const uid = await account();
        const operation = await admitted(uid);
        await once(uid, operation);
        // Move the charge back one day: the ledger a second ask after midnight finds.
        await db.query('UPDATE public.ai_suggestion_usage_daily SET usage_date=usage_date-1 WHERE user_id=$1', [uid]);
        await db.query(`UPDATE public.account_coaching_operations SET quota_receipt=jsonb_set(quota_receipt,'{usage_date}',
            to_jsonb((quota_receipt->>'usage_date')::date-1)) WHERE operation_id=$1`, [operation.id]);
        const ledger = (await db.query<{ d: string; n: number }>('SELECT usage_date::text AS d, request_count AS n FROM public.ai_suggestion_usage_daily WHERE user_id=$1', [uid])).rows;
        expect(await once(uid, operation)).toMatchObject({ allowed: true, used: 1, usage_date: ledger[0].d });
        expect(ledger).toHaveLength(1);
        expect(await spent(uid)).toBe(1);
    });

    // Every way a receipt can be wrong, as edits of a right one ("allowed": true, 1 of 3 used).
    const MALFORMED: Array<[string, Record<string, unknown> | null]> = [
        ['no decision', { allowed: null }], ['a decision that is text', { allowed: 'true' }], ['another limit', { limit: 4 }], ['a limit that is text', { limit: '3' }],
        ['no count', { used: null }], ['a count that is text', { used: '1' }], ['a fraction', { used: 1.5 }], ['a negative count', { used: -1 }],
        ['allowed with nothing used', { used: 0, remaining: 3 }], ['allowed past the limit', { used: 4, remaining: 0 }],
        ['counts that do not add up', { remaining: 1 }], ['no remaining', { remaining: null }], ['refused under the limit', { allowed: false, remaining: 0 }],
        ['refused with some remaining', { allowed: false, used: 3, remaining: 1 }], ['no day', { usage_date: null }], ['a time, not a day', { usage_date: '2026-12-31T00:00:00Z' }],
        ['a day that does not exist', { usage_date: '2026-02-30' }], ['another date format', { usage_date: '12/31/2026' }], ['a day that is a number', { usage_date: 20261231 }],
        ['not a receipt at all', null],
    ];

    it.each(MALFORMED)('a stored receipt with %s is refused, and nothing more is charged', async (_name, change) => {
        const uid = await account();
        const operation = await admitted(uid);
        await once(uid, operation);
        await db.query('UPDATE public.account_coaching_operations SET quota_receipt=CASE WHEN $2::jsonb IS NULL THEN \'[]\'::jsonb ELSE quota_receipt||$2::jsonb END WHERE operation_id=$1',
            [operation.id, change && JSON.stringify(change)]);
        await expect(once(uid, operation)).rejects.toThrow(/coaching charge unconfirmed|date\/time field value out of range/);
        expect(await spent(uid)).toBe(1);
    });

    it.each(MALFORMED)('a new receipt with %s is refused, and its charge is taken back', async (_name, change) => {
        const uid = await account();
        const operation = await admitted(uid);
        const original = (await db.query<{ d: string }>("SELECT pg_get_functiondef('public.consume_ai_suggestion_quota(integer)'::regprocedure) AS d")).rows[0].d;
        const receipt = change && { allowed: true, used: 1, remaining: 2, limit: 3, usage_date: '2026-12-31', ...change };
        const broken = original.replace('RETURN public.consume_ai_suggestion_quota__unguarded(p_limit);',
            `PERFORM public.consume_ai_suggestion_quota__unguarded(p_limit); RETURN '${JSON.stringify(receipt ?? [])}'::jsonb;`);
        expect(broken).not.toBe(original);
        await db.exec(broken);
        try { await expect(once(uid, operation)).rejects.toThrow(/coaching charge unconfirmed|date\/time field value out of range/); }
        finally { await db.exec(original); }
        expect(await spent(uid)).toBe(0);
        expect(await once(uid, operation), 'the operation can still be charged').toMatchObject({ allowed: true, used: 1 });
    });

    it('charge and receipt land together or not at all', async () => {
        const uid = await account();
        const operation = await admitted(uid);
        await db.exec(`CREATE FUNCTION pg_temp.fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'receipt lost'; END $f$;
            CREATE TRIGGER fail_receipt BEFORE UPDATE OF quota_receipt ON public.account_coaching_operations FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_receipt()`);
        try { await expect(once(uid, operation)).rejects.toThrow('receipt lost'); }
        finally { await db.exec('DROP TRIGGER fail_receipt ON public.account_coaching_operations'); }
        expect(await spent(uid)).toBe(0);
        expect(await once(uid, operation)).toMatchObject({ allowed: true, used: 1 });
    });

    it("another person's operation, an unknown one, another take's, and no identity are refused and cost nothing", async () => {
        const owner = await account(), other = await account();
        const operation = await admitted(owner);
        await expect(once(other, operation)).rejects.toThrow('coaching operation not admitted');
        await expect(once(owner, { ...operation, id: randomUUID() })).rejects.toThrow('coaching operation not admitted');
        await expect(once(owner, { ...operation, session: (await admitted(owner)).session })).rejects.toThrow('coaching operation not admitted');
        await expect(once(owner, { ...operation, id: null })).rejects.toThrow('coaching identity required');
        await expect(once(owner, { ...operation, session: null })).rejects.toThrow('coaching identity required');
        await expect(once(owner, operation, null)).rejects.toThrow('coaching identity required');
        await expect(once(null, operation)).rejects.toThrow('coaching identity required');
        expect([await spent(owner), await spent(other)]).toEqual([0, 0]);
    });

    it('only a signed-in caller may run it, the receipt is not readable directly, and the existing charge is unchanged', async () => {
        for (const role of ['anon', 'service_role'] as const) {
            await expect(as(role, null, 'SELECT public.consume_ai_suggestion_quota_once_v1(gen_random_uuid(),gen_random_uuid(),3) AS r')).rejects.toThrow(/permission denied/);
        }
        await expect(as('authenticated', randomUUID(), 'SELECT quota_receipt AS r FROM public.account_coaching_operations')).rejects.toThrow(/permission denied/);
        expect(chargeAfter).toBe(chargeBefore);
    });
});
