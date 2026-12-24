// @vitest-environment node
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const consumer = 'tests/unit/goalSyncMigration.test.js';
const pre = 'scripts/goal-sync-db-preflight.sql';
const migration = 'backend/supabase/migrations/20261224025117_goal_sync_weekly_column_grant_29.sql';
const post = 'scripts/goal-sync-db-postflight.sql';
const inverse = 'backend/supabase/rollbacks/20261224025117_goal_sync_weekly_column_grant_29.rollback.sql';
const files = [migration, inverse, pre, post];
const hashes = new Map();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const C = '00000000-0000-4000-8000-000000000003';
const X = '00000000-0000-4000-8000-000000000004';
let db;
async function run(file) {
    const bytes = readFileSync(file);
    await db.exec(bytes.toString('utf8'));
    expect(sha(readFileSync(file))).toBe(sha(bytes));
    hashes.set(file, sha(bytes));
}
async function refuse(file, reason) {
    await expect(db.exec(readFileSync(file,'utf8'))).rejects.toThrow(reason);
    await db.exec('ROLLBACK');
}
async function as(role, id, sql, args = []) {
    await db.exec('SET ROLE ' + role);
    try {
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id]);
        return (await db.query(sql,args)).rows;
    } finally { await db.exec('RESET ROLE'); }
}
const rows = async () => (await db.query('SELECT * FROM public.user_goals ORDER BY user_id')).rows;
const save = (owner, id, n) => as('authenticated',owner,
    'INSERT INTO public.user_goals(user_id,weekly_goal) VALUES ($1,$2) ON CONFLICT(user_id) DO UPDATE SET user_id=EXCLUDED.user_id,weekly_goal=EXCLUDED.weekly_goal RETURNING *',[id,n]);
beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
        GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
    `);
    const fixture = execFileSync('python3',['-B','scripts/goal-sync-postgrest-bootstrap.py'],{encoding:'utf8'});
    await db.exec(fixture);
},20_000);
afterAll(async () => {
    if (db) await db.close();
    const witness = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (!witness?.sql || !files.every(file => hashes.has(file))) return;
    const consumed = files.map(file => {
        const beforeSha256 = hashes.get(file);
        const afterSha256 = sha(readFileSync(file));
        assert.equal(afterSha256,beforeSha256);
        return {file,sha256:beforeSha256,beforeSha256,afterSha256};
    });
    writeFileSync(witness.sql.witnessFile,JSON.stringify({schemaVersion:1,phaseId:witness.phaseId,
        bindingSha256:sha(JSON.stringify(witness)),consumer,consumed}));
});
it('exact read-only guards, weekly-only grant, owner/access controls and inverse',async () => {
    const before = await rows();
    await run(pre);
    await refuse(post,/GOAL_SYNC_STOP/);
    await expect(as('authenticated',A,'SELECT * FROM public.user_goals')).rejects.toThrow(/permission denied/);
    await expect(save(A,A,6)).rejects.toThrow(/permission denied/);
    await run(migration);
    await run(post);
    expect(await rows()).toEqual(before);
    await refuse(pre,/GOAL_SYNC_STOP/);
    expect((await save(C,C,3))[0].weekly_goal).toBe(3);
    expect((await save(C,C,4))[0].weekly_goal).toBe(4);
    expect((await save(A,A,6))[0].clarity_goal).toBe(94);
    expect(await as('authenticated',B,'SELECT * FROM public.user_goals WHERE user_id=$1',[A])).toEqual([]);
    await expect(save(B,A,9)).rejects.toThrow(/row-level security/);
    expect(await as('authenticated',X,'SELECT * FROM public.user_goals WHERE user_id=$1',[X])).toEqual([]);
    await expect(save(X,X,9)).rejects.toThrow(/row-level security/);
    await expect(as('anon','','SELECT * FROM public.user_goals')).rejects.toThrow(/permission denied/);
    await expect(as('authenticated',A,'UPDATE public.user_goals SET clarity_goal=100 WHERE user_id=$1',[A])).rejects.toThrow(/permission denied/);
    await expect(as('authenticated',A,'DELETE FROM public.user_goals WHERE user_id=$1',[A])).rejects.toThrow(/permission denied/);
    // The app's automatic retry (goalsService.saveUnsaved), as the signed-in owner under exactly this grant: it lands only on
    // the row version it was chosen from, and without a version it only creates.
    const version = async id => (await as('authenticated',id,'SELECT updated_at::text AS v FROM public.user_goals WHERE user_id=$1',[id]))[0].v;
    const retry = (id, n, v) => as('authenticated',id,'UPDATE public.user_goals SET weekly_goal=$2 WHERE user_id=$1 AND updated_at=$3::timestamptz RETURNING *',[id,n,v]);
    const createOnly = (id, n) => as('authenticated',id,'INSERT INTO public.user_goals(user_id,weekly_goal) VALUES ($1,$2) ON CONFLICT(user_id) DO NOTHING RETURNING *',[id,n]);
    const chosenFrom = await version(A);
    expect((await retry(A,8,chosenFrom))[0].weekly_goal).toBe(8);
    expect(await version(A)).not.toBe(chosenFrom);
    expect(await retry(A,2,chosenFrom)).toEqual([]); // the row has moved on, as when another device saved first
    expect(await createOnly(A,2)).toEqual([]);
    expect(await retry(B,2,await version(A))).toEqual([]); // the version of another owner's row reaches nothing
    expect((await rows()).find(row => row.user_id === A).weekly_goal).toBe(8);
    const saved = await rows();
    await run(inverse);
    await run(pre);
    expect(await rows()).toEqual(saved);
    await expect(save(A,A,7)).rejects.toThrow(/permission denied/);
},20_000);
