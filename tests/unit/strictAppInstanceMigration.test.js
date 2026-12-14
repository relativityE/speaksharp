import { strict as assert } from 'node:assert';
// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const migrationFile = 'backend/supabase/migrations/20261203180000_strict_app_instance.sql';
const sqlConsumer = 'tests/unit/strictAppInstanceMigration.test.js';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const consumed = [];
const U = '10000000-0000-4000-8000-000000000001';
const V = '10000000-0000-4000-8000-000000000002';
const A = '20000000-0000-4000-8000-000000000001';
const B = '20000000-0000-4000-8000-000000000002';
const C = '20000000-0000-4000-8000-000000000003';
const X = '30000000-0000-4000-8000-000000000001';
const Y = '30000000-0000-4000-8000-000000000002';
const Z = '30000000-0000-4000-8000-000000000003';
const take = '40000000-0000-4000-8000-000000000001';
let db;

async function identity(user, session, header) {
    await db.exec('RESET ROLE; SET ROLE authenticated;');
    await db.query("SELECT set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)", [
        JSON.stringify({ role: 'authenticated', sub: user, session_id: session }),
        JSON.stringify(header ? { 'x-speaksharp-app-instance': header } : {}),
    ]);
}
async function ownerSql(sql, ids = []) {
    await db.exec("RESET ROLE; SELECT set_config('request.jwt.claims', '', false);");
    return db.query(sql, ids);
}
async function call(name, id) {
    const result = await db.query('SELECT public.' + name + '($1::uuid) AS v', [id]);
    return result.rows[0].v;
}

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE SCHEMA auth;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
        CREATE TABLE auth.users (id uuid PRIMARY KEY);
        CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id));
        CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
            SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb;
        $$;
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid; $$;
        CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'role'; $$;
        CREATE TABLE public.sessions (id uuid PRIMARY KEY, user_id uuid, status text);
        GRANT INSERT, UPDATE, DELETE, SELECT ON public.sessions TO authenticated;
        CREATE TABLE public.active_recording_lease (user_id uuid PRIMARY KEY, lease_id uuid, state text, heartbeat_at timestamptz);
        CREATE FUNCTION public.acquire_recording_lease(p_lease_id uuid, p_holder_label text DEFAULT NULL, p_force boolean DEFAULT false)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
        BEGIN
          INSERT INTO public.active_recording_lease AS r VALUES (auth.uid(), p_lease_id, 'recording', clock_timestamp())
          ON CONFLICT (user_id) DO UPDATE SET lease_id = EXCLUDED.lease_id, heartbeat_at = EXCLUDED.heartbeat_at
          WHERE r.state <> 'recording' OR p_force;
          RETURN jsonb_build_object('acquired', FOUND, 'force', p_force);
        END;
        $$;
    `);
    await db.query('INSERT INTO auth.users VALUES ($1), ($2)', [U, V]);
    await db.query('INSERT INTO auth.sessions VALUES ($1,$4), ($2,$4), ($3,$5)', [A, B, C, U, V]);
    const bytes = readFileSync(migrationFile);
    const beforeSha256 = sha256(bytes);
    await db.exec(bytes.toString('utf8'));
    const afterSha256 = sha256(readFileSync(migrationFile));
    assert.equal(afterSha256, beforeSha256, "SQL bytes remain unchanged across execution");
    consumed.push({ file: migrationFile, sha256: beforeSha256, beforeSha256, afterSha256 });
}, 20_000);
afterAll(async () => {
    if (db) await db.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({
        schemaVersion: 1,
        phaseId: binding.phaseId,
        bindingSha256: sha256(JSON.stringify(binding)),
        consumer: sqlConsumer,
        consumed,
    }));
});

describe('strict app-instance migration, disposable in-memory schema', () => {
    it('fails closed on a missing setting but lets the operator restore OFF without granting activation', async () => {
        await ownerSql('DELETE FROM public.app_instance_rollout WHERE singleton');
        try {
            expect((await ownerSql('SELECT public._ss_app_instance_enforced() AS v')).rows[0].v).toBe(true);
            await expect(ownerSql('SELECT public.set_app_instance_enforcement(true)')).rejects.toThrow('app_instance_rollout_missing');
            await identity(U, A);
            await expect(db.query('SELECT public.set_app_instance_enforcement(false)')).rejects.toMatchObject({ code: '42501' });
            expect(await call('check_app_instance', null)).toBe(false);
            await ownerSql('SELECT public.set_app_instance_enforcement(false)');
            expect((await ownerSql('SELECT singleton, enforced FROM public.app_instance_rollout')).rows).toEqual([
                { singleton: true, enforced: false },
            ]);
            await identity(U, A);
            expect(await call('check_app_instance', null)).toBe(true);
        } finally {
            await ownerSql('INSERT INTO public.app_instance_rollout VALUES (true, false) ON CONFLICT (singleton) DO NOTHING');
        }
    });

    it('takes the activation lock before an implicit legacy lease insert even with enforcement OFF', async () => {
        await ownerSql('GRANT INSERT ON public.active_recording_lease TO authenticated');
        await identity(U, A);
        await db.exec('BEGIN');
        try {
            await db.query("INSERT INTO public.active_recording_lease VALUES ($1,$2,'recording',clock_timestamp())", [U,take]);
            const { rows } = await db.query(`SELECT mode, granted FROM pg_locks WHERE locktype='advisory'
                AND classid=80341595::oid AND objid=2055::oid AND pid=pg_backend_pid()`);
            expect(rows).toEqual([{ mode: 'ShareLock', granted: true }]);
        } finally { await db.exec('ROLLBACK'); }
    });

    it('installs default off, lets a legacy take save, and refuses to activate over its live recording', async () => {
        await identity(U, A);
        expect(await call('open_app_instance', X)).toBeNull();
        expect(await call('check_app_instance', null)).toBe(true);
        await expect(db.query('SELECT public.set_app_instance_enforcement(true)')).rejects.toMatchObject({ code: '42501' });
        expect(await call('acquire_recording_lease', take)).toEqual({ acquired: true, force: false });
        await db.query('INSERT INTO public.sessions VALUES ($1,$2,$3)', [take,U,'active']);
        await expect(ownerSql('SELECT public.set_app_instance_enforcement(true)')).rejects.toMatchObject({ code: '55000' });
        await identity(U, A);
        await db.query("UPDATE public.sessions SET status='completed' WHERE id=$1", [take]);
        expect((await db.query('SELECT status FROM public.sessions WHERE id=$1', [take])).rows[0].status).toBe('completed');
        await ownerSql("DELETE FROM public.sessions");
        await ownerSql("DELETE FROM public.active_recording_lease");
        await ownerSql('SELECT public.set_app_instance_enforcement(true)');
        await identity(U, A);
        expect(await call('check_app_instance', null)).toBe(false);
        expect(await call('acquire_recording_lease', take)).toEqual({ acquired: false, reason: 'app_instance_not_admitted' });
    });

    it('keeps the first recording and exact save intact while refusing every second-instance attempt', async () => {
        await identity(U, A, X);
        expect(await call('open_app_instance', X)).toBe(true);
        expect(await call('check_app_instance', X)).toBe(true);
        expect(await call('acquire_recording_lease', take)).toEqual({ acquired: true, force: false });
        await db.query('INSERT INTO public.sessions VALUES ($1,$2,$3)', [take,U,'active']);

        await identity(U, B, Y);
        expect(await call('open_app_instance', Y)).toBe(false);
        expect(await call('check_app_instance', X)).toBe(false);
        expect(await call('close_app_instance', X)).toBe(false);
        expect(await call('renew_app_instance', X)).toBe(false);
        const attempted = await db.query('SELECT public.acquire_recording_lease($1, NULL, true) AS v', [Y]);
        expect(attempted.rows[0].v).toEqual({ acquired: false, reason: 'app_instance_not_admitted' });
        await expect(db.query("UPDATE public.sessions SET status='tampered' WHERE id=$1", [take])).rejects.toMatchObject({ code: '42501' });
        await expect(db.query('SELECT * FROM public.active_app_instance')).rejects.toMatchObject({ code: '42501' });
        expect((await ownerSql('SELECT lease_id FROM public.active_recording_lease WHERE user_id=$1', [U])).rows[0].lease_id).toBe(take);

        await identity(U, A, X);
        const forced = await db.query('SELECT public.acquire_recording_lease($1, NULL, true) AS v', [Y]);
        expect(forced.rows[0].v).toEqual({ acquired: false, force: false });
        expect(await call('close_app_instance', X)).toBe(false);
        expect(await call('renew_app_instance', X)).toBe(true);
        await db.query("UPDATE public.sessions SET status='completed' WHERE id=$1", [take]);
        expect((await db.query('SELECT status FROM public.sessions WHERE id=$1', [take])).rows[0].status).toBe('completed');

        await ownerSql("UPDATE public.active_recording_lease SET state='released' WHERE user_id=$1", [U]);
        await identity(U, A, X);
        expect(await call('close_app_instance', X)).toBe(true);
        await identity(U, B, Y);
        expect(await call('open_app_instance', Y)).toBe(true);
    });

    it('recovers from a stale holder, does not displace a fresh recording, and fences old or forged claimants', async () => {
        await ownerSql("UPDATE public.active_app_instance SET deadline=clock_timestamp()-interval '1 second' WHERE user_id=$1", [U]);
        await ownerSql("UPDATE public.active_recording_lease SET state='recording', heartbeat_at=clock_timestamp() WHERE user_id=$1", [U]);
        await identity(U, A, X);
        expect(await call('open_app_instance', X)).toBe(false);
        await ownerSql("UPDATE public.active_recording_lease SET heartbeat_at=clock_timestamp()-interval '2 minutes' WHERE user_id=$1", [U]);
        await identity(U, A, X);
        expect(await call('open_app_instance', X)).toBe(true);
        await identity(U, B, Y);
        expect(await call('renew_app_instance', Y)).toBe(false);
        expect(await call('close_app_instance', Y)).toBe(false);
        await expect(db.query("UPDATE public.sessions SET status='tampered' WHERE id=$1", [take])).rejects.toMatchObject({ code: '42501' });
        await expect(db.query('SELECT public._ss_acquire_recording_lease_before_app_instance($1,NULL,true)', [Y])).rejects.toMatchObject({ code: '42501' });

        await identity(V, A, Z);
        expect(await call('open_app_instance', Z)).toBe(false);
        await identity(V, C, Z);
        expect(await call('open_app_instance', Z)).toBe(true);
        expect(await call('check_app_instance', X)).toBe(false);
        await identity(U, A, 'not a UUID');
        await expect(db.query('DELETE FROM public.sessions WHERE id=$1', [take])).rejects.toMatchObject({ code: '42501' });
        await identity(U, A, X);
        expect(await call('check_app_instance', X)).toBe(true);
    });

    it('lets a same-session reload hand off from its own old document, and a late old close never revokes the successor', async () => {
        const W = '30000000-0000-4000-8000-000000000004';
        await ownerSql("UPDATE public.active_recording_lease SET state='released' WHERE user_id=$1", [U]);
        await identity(U, A, X);
        expect(await call('check_app_instance', X)).toBe(true);
        // The reloaded document (same login session, new instance) is refused while the old one holds.
        await identity(U, A, W);
        expect(await call('open_app_instance', W)).toBe(false);
        // Handoff: it closes exactly the old instance with its own session, then opens.
        expect(await call('close_app_instance', X)).toBe(true);
        expect(await call('open_app_instance', W)).toBe(true);
        // Negative control: the old document's delayed keepalive close lands afterwards and changes nothing.
        await identity(U, A, X);
        expect(await call('close_app_instance', X)).toBe(false);
        await identity(U, A, W);
        expect(await call('check_app_instance', W)).toBe(true);
        // Negative control: an interrupted recording keeps its document's slot; the reload's close is refused.
        await ownerSql("UPDATE public.active_recording_lease SET state='recording', heartbeat_at=clock_timestamp() WHERE user_id=$1", [U]);
        const R = '30000000-0000-4000-8000-000000000005';
        await identity(U, A, R);
        expect(await call('open_app_instance', R)).toBe(false);
        expect(await call('close_app_instance', W)).toBe(false);
        expect(await call('open_app_instance', R)).toBe(false);
        await identity(U, A, W);
        expect(await call('check_app_instance', W)).toBe(true);
        await ownerSql("UPDATE public.active_recording_lease SET state='released' WHERE user_id=$1", [U]);
        // Negative control: another login session of the same user can never close the successor.
        await identity(U, B, Y);
        expect(await call('close_app_instance', W)).toBe(false);
        await identity(U, A, W);
        expect(await call('check_app_instance', W)).toBe(true);
    });
});
