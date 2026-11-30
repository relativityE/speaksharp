// @vitest-environment node
// Disposable PGlite: actual closure chain, exact new migration, and original payment-wall policy slices.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { completionBootstrap } from './account-completion-fixture.mjs';

const MIG = 'backend/supabase/migrations';
// The current definitions of every coverage reader, in the order the existing coaching fixture applies them.
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
    '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
    '20261110173548_account_coaching_local_retirement.sql'];
const PREDECESSOR = `${MIG}/20261128220000_account_completion_qualification_single_use.sql`;
const CANDIDATE = `${MIG}/20261129233000_account_closure_terminal_email_minimization.sql`;
const scope = 'b'.repeat(64);
const RUN = '45999999999-1';
const EVIDENCE = ['qualification legacy drain ref 1', 'qualification portal settlement ref 1'];
let db: PGlite; let serial = 0;

async function rows<T extends Record<string, unknown>>(text: string, args: unknown[] = [], role?: string) {
    await db.exec('RESET ROLE'); if (role) await db.exec(`SET ROLE ${role}`);
    try { return (await db.query<T>(text, args)).rows; } finally { await db.exec('RESET ROLE'); }
}
const one = async (text: string, args: unknown[] = [], role?: string) => Object.values((await rows(text, args, role))[0] ?? {})[0];
const applyChain = async (d: PGlite) => {
    await d.exec(completionBootstrap());
    // The existing native fixture's hosted-owner shape (FORCE-RLS authority receipts): this disposable in-memory role only.
    await d.exec('ALTER ROLE closure_owner BYPASSRLS');
    for (const f of CHAIN) await d.exec(`SET ROLE closure_owner; ${readFileSync(`${MIG}/${f}`, 'utf8')} RESET ROLE;`);
};


type Account = { user: string; request: string; email: string; status: string };
/** A confirmed account with one pending closure request. */
async function pendingAccount(): Promise<Account> {
    const n = ++serial; const user = `a9110000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const email = `acq-${RUN}-${n}@example.invalid`; const hash = String(n).padStart(64, 'e'); const status = String(n).padStart(64, 'c');
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, email]);
    await one('SELECT issue_account_closure_pending_token($1,$2)', [user, hash], 'service_role');
    const request = await one('SELECT request_id FROM account_closure_tokens WHERE user_id=$1', [user]) as string;
    await one('SELECT begin_account_closure_pending($1,$2,true)', [user, hash], 'service_role');
    return { user, request, email, status };
}
const config = () => rows<{ enabled: boolean; scope_digest: string | null }>('SELECT enabled,scope_digest FROM account_completion_configuration');
/** The owner's acknowledged status capability (the page's own path), issued under the scope, leaving config as it was. */
async function statusCapability(a: Account) {
    const [before] = await config();
    await rows('UPDATE account_completion_configuration SET enabled=true,scope_digest=$1', [scope]);
    await one('SELECT issue_account_completion_status_v1($1,$2,$3,$4)', [a.user, a.request, scope, a.status], 'service_role');
    expect(await one('SELECT acknowledge_account_completion_status_v1($1,$2,$3,$4)', [a.user, a.request, scope, a.status], 'service_role')).toBe(true);
    await rows('UPDATE account_completion_configuration SET enabled=$1,scope_digest=$2', [before.enabled, before.scope_digest]);
}
const grant = (a: Pick<Account, 'user' | 'request'>, o: { run?: string; scope?: string; evidence?: string[] } = {}) =>
    one('SELECT grant_account_completion_qualification_v1($1,$2,$3,$4,$5,$6)',
        [o.run ?? RUN, a.user, a.request, o.scope ?? scope, ...(o.evidence ?? EVIDENCE)]) as Promise<Record<string, unknown>>;
const claim = (a: Account) => one('SELECT claim_account_pending_completion_v1($1,$2,$3)', [a.user, a.request, scope], 'service_role') as Promise<Record<string, unknown> | null>;
const stage = (a: Account, exec: string, fn: 'begin' | 'finish', key: string, outcome = 'completed') => one(fn === 'begin'
    ? 'SELECT begin_account_completion_stage_v1($1,$2,$3,$4,$5)' : 'SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)',
    fn === 'begin' ? [a.user, a.request, exec, scope, key] : [a.user, a.request, exec, scope, key, outcome], 'service_role') as Promise<{ phase: string } | null>;
const complete = (a: Account, exec: string) => one('SELECT complete_account_pending_completion_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope], 'service_role') as Promise<Record<string, unknown> | null>;
const status = (a: Account) => one("SELECT read_account_completion_status_v1($1,$2,$3)-'expiresAt'", [a.request, a.status, scope], 'service_role') as Promise<Record<string, unknown> | null>;
/** The free-account effect stages and actual Auth deletion: everything the completion step requires. */
async function effects(a: Account, exec: string) {
    for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
        expect((await stage(a, exec, 'begin', key))?.phase).toBe('dispatch');
        if (key === 'retain_trial') await db.exec(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}'); RESET ROLE;`);
        if (key === 'delete_auth') await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
        expect((await stage(a, exec, 'finish', key))?.phase).toBe('completed');
    }
}

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
let consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string } | undefined;

async function applyMinimization() {
    const bytes = readFileSync(CANDIDATE);
    const beforeSha256 = sha(bytes);
    await db.exec(`SET ROLE closure_owner; ${bytes.toString('utf8')} RESET ROLE;`);
    const afterSha256 = sha(readFileSync(CANDIDATE));
    expect(afterSha256).toBe(beforeSha256);
    consumed = { file: CANDIDATE, sha256: beforeSha256, beforeSha256, afterSha256 };
}

beforeAll(async () => {
    db = new PGlite(); await applyChain(db);
    await db.exec(`SET ROLE closure_owner; ${readFileSync(PREDECESSOR, 'utf8')} RESET ROLE;`);
    // Narrow the real payment wall to the functions and policy this disposable schema supports.
    const wall = readFileSync(`${MIG}/20261114170000_payment_wall_product_access_1863.sql`, 'utf8');
    const productAccess = wall.slice(wall.indexOf('CREATE OR REPLACE FUNCTION public.account_has_product_access'),
        wall.indexOf('DROP POLICY IF EXISTS "objective_action_select_own"'));
    if (!productAccess.includes('CREATE POLICY "Users can read own sessions"')) throw new Error('shipped saved-session policy missing');
    await db.exec(`SET ROLE closure_owner; ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
        GRANT SELECT ON public.sessions TO authenticated; ${productAccess} RESET ROLE;`);
}, 30_000);

afterAll(async () => { await db?.close(); });

async function begin(a: Account) {
    await statusCapability(a);
    expect(await grant(a)).toMatchObject({ outcome: 'granted' });
    const execution = (await claim(a))?.executionId as string;
    expect(execution).toBeTypeOf('string');
    return execution;
}

it('removes the extra address after verified completion, including historical completions; keeps only the unlinked trial record and recovers a lost response', async () => {
    const historical = await pendingAccount();
    const historicalExecution = await begin(historical);
    await effects(historical, historicalExecution);
    expect((await complete(historical, historicalExecution))?.phase).toBe('completed');
    expect(await one('SELECT claimed_email FROM account_closure_attempts WHERE user_id=$1', [historical.user])).toBe(historical.email);
    const pending = await pendingAccount();
    await applyMinimization();
    expect(await one('SELECT claimed_email IS NULL AND completed_trial_ref IS NOT NULL FROM account_closure_attempts WHERE user_id=$1', [historical.user])).toBe(true);
    expect(await status(historical)).toMatchObject({ outcome: 'completed', accountDeleted: true, canRetry: false });
    expect(await one('SELECT claimed_email FROM account_closure_attempts WHERE user_id=$1', [pending.user])).toBe(pending.email);

    const execution = await begin(pending);
    await effects(pending, execution);
    expect(await one('SELECT claimed_email FROM account_closure_attempts WHERE user_id=$1', [pending.user])).toBe(pending.email);
    expect(await rows('UPDATE public.trial_entitlements SET email=$2 WHERE email=$1 RETURNING email', [pending.email, 'different@example.invalid'])).toHaveLength(1);
    expect(await complete(pending, execution)).toBeNull();
    expect(await one('SELECT claimed_email FROM account_closure_attempts WHERE user_id=$1', [pending.user])).toBe(pending.email);
    await rows("UPDATE public.trial_entitlements SET email=$1 WHERE email='different@example.invalid'", [pending.email]);

    // Discard the response, as if the completion commit reply was lost. An
    // authenticated retry may not run deletion again; the status capability can recover.
    await complete(pending, execution);
    expect(await one('SELECT claimed_email IS NULL AND completed_trial_ref IS NOT NULL FROM account_closure_attempts WHERE user_id=$1 AND phase=\'completed\'', [pending.user])).toBe(true);
    expect(await one('SELECT count(*)::int FROM public.trial_entitlements WHERE email=$1 AND user_id IS NULL', [pending.email])).toBe(1);
    expect(await complete(pending, execution)).toBeNull();
    expect(await status(pending)).toMatchObject({ outcome: 'completed', requestId: pending.request, accountDeleted: true, canRetry: false });
    expect(await status({ ...pending, status: '0'.repeat(64) })).toBeNull();

    // A moved/missing retained row never repairs itself or gets treated as clean.
    await expect(rows('UPDATE public.trial_entitlements SET email=$2 WHERE email=$1',
        [pending.email, 'not-the-retained-address@example.invalid'])).rejects.toThrow('terminal trial binding cannot change');
    await rows('DELETE FROM public.trial_entitlements WHERE email=$1', [pending.email]);
    expect(await status(pending)).toMatchObject({ outcome: 'verification_pending', reason: 'completion_unverified' });
    expect(await one('SELECT claimed_email IS NULL FROM account_closure_attempts WHERE user_id=$1', [pending.user])).toBe(true);

    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql && consumed) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1,
        phaseId: binding.phaseId, bindingSha256: sha(JSON.stringify(binding)),
        consumer: 'tests/db/account-closure-terminal-email.integration.test.ts', consumed: [consumed] }));
}, 30_000);

it('removes consumed coverage now and purges only expired, verified terminal replay', async () => {
    const completed = await pendingAccount();
    const execution = await begin(completed);
    await effects(completed, execution);
    expect((await complete(completed, execution))?.phase).toBe('completed');

    const kept = await pendingAccount();
    await statusCapability(kept);
    await rows("UPDATE public.account_completion_status_capabilities SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1", [kept.user]);
    const doneGrant = await one('SELECT grant_id FROM public.account_completion_qualification_grants WHERE user_id=$1', [completed.user]);
    const count = (table: string, user: string) => one(`SELECT count(*)::int FROM public.${table} WHERE user_id=$1`, [user]);
    const sweep = (role?: string) => one('SELECT public.purge_expired_account_closure_replay_v1()', [], role);
    expect(await count('account_completion_coverage', completed.user)).toBe(0);
    expect(await status(completed)).toMatchObject({ outcome: 'completed', accountDeleted: true, canRetry: false });
    for (const role of ['anon', 'authenticated', 'service_role']) await expect(sweep(role)).rejects.toThrow(/permission denied/);
    await sweep('closure_owner');
    expect(await count('account_closure_attempts', completed.user)).toBe(1);

    // No injected clock into the privileged function: age only this fixture's recorded deadline.
    await rows("UPDATE public.account_completion_status_capabilities SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1", [completed.user]);
    expect(await status(completed)).toBeNull();
    await sweep('closure_owner');
    for (const table of ['account_completion_coverage', 'account_closure_attempts', 'account_completion_executions',
        'account_completion_status_capabilities', 'account_completion_qualification_grants'])
        expect(await count(table, completed.user)).toBe(0);
    expect(await one('SELECT count(*)::int FROM public.account_completion_stages WHERE execution_id=$1', [execution])).toBe(0);
    expect(await one("SELECT user_id IS NULL AND request_id IS NULL AND end_reason='consumed' FROM public.account_completion_qualification_grants WHERE run_ref=$1 ORDER BY granted_at DESC LIMIT 1", [RUN])).toBe(true);
    expect(await one('SELECT count(*)::int FROM public.trial_entitlements WHERE email=$1 AND user_id IS NULL', [completed.email])).toBe(1);
    expect(await count('account_closure_attempts', kept.user)).toBe(1);
    expect(await count('account_completion_status_capabilities', kept.user)).toBe(1);
    expect(await one('SELECT revoke_account_completion_qualification_v1($1,$2)', [RUN,doneGrant],'closure_owner'))
        .toMatchObject({outcome:'already_ended',grantCoverageRows:0});
    expect(await sweep('closure_owner')).toBe(0);
});

it('purges eligible replay even when 100 older records are not verifiable', async () => {
    const a = await pendingAccount();
    const execution = await begin(a);
    await effects(a, execution);
    expect((await complete(a, execution))?.phase).toBe('completed');
    await rows(
        `INSERT INTO public.account_closure_attempts(user_id,request_id,phase,claimed_email,completed_trial_ref,updated_at)
         SELECT gen_random_uuid(),gen_random_uuid(),'completed',NULL,gen_random_uuid(),clock_timestamp()-interval '2 hours'
           FROM generate_series(1,100)`);
    await rows("UPDATE public.account_completion_status_capabilities SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1", [a.user]);
    const sweep = () => one('SELECT public.purge_expired_account_closure_replay_v1()', [], 'closure_owner');
    const older = () => one("SELECT count(*)::int FROM public.account_closure_attempts WHERE updated_at < clock_timestamp()-interval '1 hour'");
    expect(await older()).toBe(100);
    expect(await sweep()).toBe(1);
    expect(await one('SELECT count(*)::int FROM public.account_closure_attempts WHERE user_id=$1', [a.user])).toBe(0);
    expect(await older()).toBe(100);
    expect(await sweep()).toBe(0);
});

it('keeps the original protected recovery transition replayable without any stored journal email', async () => {
    const a = await pendingAccount();
    await one('SELECT preserve_account_trial_email($1)', [a.user], 'closure_owner');
    await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
    // This fixture represents the already-reconciled Auth-absent stage from the
    // legacy recovery path. The actual terminal RPC and residue check run below.
    await rows('DELETE FROM public.account_billing_fences WHERE user_id=$1', [a.user]);
    await rows("UPDATE public.account_closure_attempts SET phase='auth_deleted' WHERE user_id=$1", [a.user]);
    const record = () => one("SELECT public.record_account_closure_auth_state($1,$2,'completed')",
        [a.user, a.request], 'closure_owner');
    await record();
    await record();
    expect(await one('SELECT claimed_email IS NULL AND completed_trial_ref IS NOT NULL FROM account_closure_attempts WHERE user_id=$1', [a.user])).toBe(true);
    await expect(one('SELECT public._account_closure_attempt_email_v1(NULL::public.account_closure_attempts)',
        [], 'authenticated')).rejects.toThrow(/permission denied/);
    await rows('DELETE FROM public.trial_entitlements WHERE email=$1', [a.email]);
    await expect(record()).rejects.toThrow('account residue remains');
});

it('an already-issued subject cannot read deleted work or acquire a fresh recording lease', async () => {
    const user = 'a9110000-0000-4000-8000-000000009991';
    const session = 'a9110000-0000-4000-8000-000000009992';
    const lease = 'a9110000-0000-4000-8000-000000009993';
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, 'previous-tab@example.invalid']);
    await rows( "INSERT INTO public.sessions(id,user_id,transcript,status) VALUES ($1,$2,$3,'completed')", [session,user,'synthetic']);
    const tab = <T extends Record<string, unknown>>(sql: string, parameters: unknown[] = []) => db.transaction(async tx => {
        await tx.exec('SET LOCAL ROLE authenticated');
        await tx.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [user]);
        return (await tx.query<T>(sql, parameters)).rows;
    });
    expect(await tab('SELECT id FROM public.sessions WHERE id=$1', [session])).toEqual([{ id: session }]);
    // Fixture Auth deletion, with actual Auth foreign keys cascading; the 'tab'
    // reuses its old subject exactly rather than asking Auth for a new identity.
    await rows('DELETE FROM auth.users WHERE id=$1', [user]);
    expect(await tab('SELECT id FROM public.sessions WHERE id=$1', [session])).toEqual([]);
    expect(await tab("SELECT public.acquire_recording_lease($1,'synthetic',false) AS result", [lease]))
        .toEqual([{ result: expect.objectContaining({ acquired: false }) }]);
});
