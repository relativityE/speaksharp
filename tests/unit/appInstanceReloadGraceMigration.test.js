// @vitest-environment node
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

// J6 (nightly 49570277411): a reload of the admitted tab must not hand the account to a device that is waiting.
const strictFile = 'backend/supabase/migrations/20261203180000_strict_app_instance.sql';
const graceFile = 'backend/supabase/migrations/20261215170000_app_instance_reload_grace_j6.sql';
const postflightFile = 'scripts/app-instance-reload-handoff-db-postflight.sql';
const consumer = 'tests/unit/appInstanceReloadGraceMigration.test.js';
const consumedSql = new Map();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const U = '10000000-0000-4000-8000-000000000001';
const A = '20000000-0000-4000-8000-000000000001'; // the tab's login session
const B = '20000000-0000-4000-8000-000000000002'; // the other device's login session (same account)
const OLD = '30000000-0000-4000-8000-000000000001'; // the tab's document before the reload
const NEW = '30000000-0000-4000-8000-000000000002'; // the same tab's document after the reload
const DEV = '30000000-0000-4000-8000-000000000003'; // the waiting device's document
let db;

async function identity(user, session) {
    await db.exec('RESET ROLE; SET ROLE authenticated;');
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [
        JSON.stringify({ role: 'authenticated', sub: user, session_id: session }),
    ]);
}
async function ownerSql(sql, ids = []) {
    await db.exec("RESET ROLE; SELECT set_config('request.jwt.claims', '', false);");
    return db.query(sql, ids);
}
async function call(name, id) {
    return (await db.query('SELECT public.' + name + '($1::uuid) AS v', [id])).rows[0].v;
}
/** The deadline passes without waiting 10 s of wall time. */
async function lapse() {
    await ownerSql("UPDATE public.active_app_instance SET deadline = clock_timestamp() - interval '1 second' WHERE user_id = $1", [U]);
}
async function remainingSeconds() {
    const { rows } = await ownerSql('SELECT extract(epoch FROM deadline - clock_timestamp())::float AS s FROM public.active_app_instance WHERE user_id = $1', [U]);
    return rows[0]?.s ?? null;
}

async function executeReviewedSql(file) {
    const bytes = readFileSync(file);
    const beforeSha256 = sha256(bytes);
    await db.exec(bytes.toString('utf8'));
    assert.equal(sha256(readFileSync(file)), beforeSha256, 'SQL bytes remain unchanged across execution');
    consumedSql.set(file, beforeSha256);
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
        CREATE TABLE public.active_recording_lease (user_id uuid PRIMARY KEY, lease_id uuid, state text, heartbeat_at timestamptz);
        CREATE FUNCTION public.acquire_recording_lease(p_lease_id uuid, p_holder_label text DEFAULT NULL, p_force boolean DEFAULT false)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
        BEGIN RETURN jsonb_build_object('acquired', false); END;
        $$;
    `);
    await db.query('INSERT INTO auth.users VALUES ($1)', [U]);
    await db.query('INSERT INTO auth.sessions VALUES ($1,$3), ($2,$3)', [A, B, U]);
    await db.exec(readFileSync(strictFile, 'utf8'));
    await executeReviewedSql(graceFile);
    await ownerSql('SELECT public.set_app_instance_enforcement(true)');
}, 20_000);
afterAll(async () => {
    if (db) await db.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    const files = [graceFile, postflightFile];
    if (!binding?.sql || !files.every(file => consumedSql.has(file))) return;
    const consumed = files.map(file => {
        const beforeSha256 = consumedSql.get(file);
        const afterSha256 = sha256(readFileSync(file));
        assert.equal(afterSha256, beforeSha256, 'SQL bytes remain unchanged after the suite');
        return { file, sha256: beforeSha256, beforeSha256, afterSha256 };
    });
    writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
        bindingSha256: sha256(JSON.stringify(binding)), consumer, consumed }));
});
beforeEach(async () => {
    await ownerSql('DELETE FROM public.active_app_instance');
    await ownerSql('DELETE FROM public.active_recording_lease');
    // The tab is admitted; the other device was refused on its first admission and keeps asking (#2119).
    await identity(U, A);
    assert.equal(await call('open_app_instance', OLD), true, 'the tab is admitted');
    await identity(U, B);
    assert.equal(await call('open_app_instance', DEV), false, 'the other device is refused and waiting');
});

async function handoff(from, to) {
    return (await db.query('SELECT public.handoff_app_instance($1::uuid, $2::uuid) AS v', [from, to])).rows[0].v;
}

it('runs the unchanged read-only postflight on the installed reload-handoff contract', async () => {
    await ownerSql('RESET ROLE');
    await executeReviewedSql(postflightFile);
    expect(consumedSql.get(postflightFile)).toBe(sha256(readFileSync(postflightFile)));
});

describe('J6: a reload of the admitted tab keeps its slot from a waiting device', () => {
    it('reproduces the defect with the old pagehide close: the waiting device takes the slot and the reloaded tab is refused', async () => {
        await identity(U, A);
        expect(await call('close_app_instance', OLD)).toBe(true); // what pagehide sends on served 2db1d175
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(true); // its 15 s heartbeat lands in the gap
        await identity(U, A);
        expect(await call('open_app_instance', NEW)).toBe(false);
        expect(await call('close_app_instance', OLD)).toBe(false); // the #2207 note cannot recover it
        expect(await call('open_app_instance', NEW)).toBe(false);
    });

    it('reproduces the second gap: #2207 close-then-open frees the slot between its two RPCs', async () => {
        await identity(U, A);
        expect(await call('close_app_instance', OLD)).toBe(true); // the successor's note close
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(true); // the waiting device lands between close and open
        await identity(U, A);
        expect(await call('open_app_instance', NEW)).toBe(false);
    });

    it('with release + atomic handoff, the waiting device is refused at every step and the same tab enters at once', async () => {
        await identity(U, A);
        expect(await call('release_app_instance', OLD)).toBe(true);
        const left = await remainingSeconds(); // reads as the owner; each call below sets its identity again
        expect(left).toBeGreaterThan(0);
        expect(left).toBeLessThanOrEqual(10);
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(false); // heartbeat after the release, inside the grace
        await identity(U, A);
        expect(await call('open_app_instance', NEW)).toBe(false); // the successor's first open is refused, as on served
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(false); // heartbeat between the refusal and the handoff
        await identity(U, A);
        expect(await handoff(OLD, NEW)).toBe(true);
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(false); // heartbeat right after the handoff
        expect(await remainingSeconds()).toBeGreaterThan(80); // the successor holds a full 90 s slot
        await identity(U, A);
        expect(await call('check_app_instance', NEW)).toBe(true);
        expect(await call('renew_app_instance', NEW)).toBe(true);
        expect(await handoff(OLD, NEW)).toBe(false); // used once: the predecessor no longer holds the slot
    });

    it('a real tab close still frees the account once the short grace passes', async () => {
        await identity(U, A);
        expect(await call('release_app_instance', OLD)).toBe(true);
        await lapse();
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(true);
        await identity(U, A);
        expect(await handoff(OLD, NEW)).toBe(false); // too late: the slot moved on
    });

    it('a heartbeat arriving after release cannot extend the closed tab grace', async () => {
        await identity(U, A);
        expect(await call('renew_app_instance', OLD)).toBe(true); // while the tab is active
        expect(await call('release_app_instance', OLD)).toBe(true);
        await identity(U, A);
        expect(await call('renew_app_instance', OLD)).toBe(false); // late in-flight heartbeat
        expect(await remainingSeconds()).toBeLessThanOrEqual(10);
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(false);
        await lapse();
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(true);
        expect(await call('renew_app_instance', DEV)).toBe(true);
    });

    it('never hands off a predecessor that did not release (the #2207 lost-keepalive case keeps its own path)', async () => {
        await identity(U, A);
        expect(await handoff(OLD, NEW)).toBe(false);
        expect(await call('check_app_instance', OLD)).toBe(true);
    });

    it('a stale release from the old document cannot shorten the successor, and release never lengthens a slot', async () => {
        await ownerSql("UPDATE public.active_app_instance SET deadline = clock_timestamp() + interval '3 seconds' WHERE user_id = $1", [U]);
        await identity(U, A);
        expect(await call('release_app_instance', OLD)).toBe(true);
        expect(await remainingSeconds()).toBeLessThanOrEqual(3);
        await identity(U, A);
        expect(await handoff(OLD, NEW)).toBe(true);
        expect(await call('release_app_instance', OLD)).toBe(false); // a late duplicate pagehide of the old document
        expect(await remainingSeconds()).toBeGreaterThan(80);
        await identity(U, A);
        expect(await handoff(NEW, OLD)).toBe(false); // the successor was never released
    });

    it('refuses release and handoff from another login session, for another instance, or to itself', async () => {
        await identity(U, B);
        expect(await call('release_app_instance', OLD)).toBe(false);
        await identity(U, A);
        expect(await call('release_app_instance', DEV)).toBe(false);
        expect(await call('release_app_instance', OLD)).toBe(true);
        await identity(U, B);
        expect(await handoff(OLD, DEV)).toBe(false); // same account, other login session
        await identity(U, A);
        expect(await handoff(OLD, OLD)).toBe(false);
        expect(await handoff(OLD, null)).toBe(false);
        await identity(U, B);
        expect(await call('open_app_instance', DEV)).toBe(false); // still inside the grace
    });

    it('keeps the full slot while a recording is live: no release, no handoff', async () => {
        await ownerSql("INSERT INTO public.active_recording_lease VALUES ($1, $2, 'recording', clock_timestamp())", [U, OLD]);
        await identity(U, A);
        expect(await call('release_app_instance', OLD)).toBe(false);
        expect(await remainingSeconds()).toBeGreaterThan(80);
        // Released before the recording went live (not reachable from the app); the handoff still refuses.
        await ownerSql('UPDATE public.active_app_instance SET released_instance_id = instance_id WHERE user_id = $1', [U]);
        await identity(U, A);
        expect(await handoff(OLD, NEW)).toBe(false);
    });

    it('is callable only by signed-in users', async () => {
        await ownerSql('RESET ROLE');
        await db.exec('SET ROLE anon');
        await expect(db.query('SELECT public.release_app_instance($1::uuid)', [OLD])).rejects.toMatchObject({ code: '42501' });
        await expect(db.query('SELECT public.handoff_app_instance($1::uuid, $2::uuid)', [OLD, NEW])).rejects.toMatchObject({ code: '42501' });
        await db.exec('RESET ROLE');
    });
});
