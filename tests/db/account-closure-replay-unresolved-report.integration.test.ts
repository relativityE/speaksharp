// @vitest-environment node
// scripts/retention/account-closure-replay-unresolved-report.sql, run exactly as written on a disposable PGlite with the
// shipped closure chain and sweep (20261129233000). Counts and reasons only; negative controls where nothing is skipped.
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

afterAll(async () => {
    await db?.close();
    // Execution-evidence witness (scripts/lib/nativeTestExecutionEvidence.mjs SQL_CONTRACTS): written only when the quality
    // run binds this consumer, and only after the report file, unchanged on disk, actually ran.
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (!binding?.sql || reportRuns === 0) return;
    const beforeSha256 = sha(REPORT_BYTES); const afterSha256 = sha(readFileSync(REPORT_FILE));
    if (afterSha256 !== beforeSha256) throw new Error('the report file changed while the suite ran');
    writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
        bindingSha256: sha(JSON.stringify(binding)), consumer: 'tests/db/account-closure-replay-unresolved-report.integration.test.ts',
        consumed: [{ file: REPORT_FILE, sha256: beforeSha256, beforeSha256, afterSha256 }] }));
});

async function begin(a: Account) {
    await statusCapability(a);
    expect(await grant(a)).toMatchObject({ outcome: 'granted' });
    const execution = (await claim(a))?.executionId as string;
    expect(execution).toBeTypeOf('string');
    return execution;
}



const REPORT_FILE = 'scripts/retention/account-closure-replay-unresolved-report.sql';
const REPORT_BYTES = readFileSync(REPORT_FILE);
const REPORT = REPORT_BYTES.toString('utf8');
let reportRuns = 0;
const T3 = ['account_closure_attempts', 'account_completion_executions', 'account_completion_status_capabilities'] as const;
const count = (table: string, user: string) => one(`SELECT count(*)::int FROM public.${table} WHERE user_id=$1`, [user]) as Promise<number>;
const counts = async (user: string) => Object.fromEntries(await Promise.all(T3.map(async (t) => [t, await count(t, user)])));
const sweep = () => one('SELECT public.purge_expired_account_closure_replay_v1()', [], 'closure_owner') as Promise<number>;
const age = (user: string) => rows("UPDATE public.account_completion_status_capabilities SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1", [user]);
const ref = (user: string) => one('SELECT completed_trial_ref FROM public.account_closure_attempts WHERE user_id=$1', [user]) as Promise<string>;
const purgeable = { account_closure_attempts: 0, account_completion_executions: 0, account_completion_status_capabilities: 0 };
const kept = { account_closure_attempts: 1, account_completion_executions: 1, account_completion_status_capabilities: 1 };
async function completedAccount() {
    const a = await pendingAccount(); const execution = await begin(a); await effects(a, execution);
    expect((await complete(a, execution))?.phase).toBe('completed');
    return a;
}
/** Runs the report file exactly as written (its own BEGIN READ ONLY ... ROLLBACK) as the sweep's owner role. */
async function report(sql = REPORT) {
    await db.exec('RESET ROLE; SET ROLE closure_owner');
    try {
        const results = await db.exec(sql);
        if (sql === REPORT) reportRuns++;
        const out = results.find((r) => r.fields.some((f) => f.name === 'reason'));
        expect(out?.fields.map((f) => f.name)).toEqual(['reason', 'n']);
        return out!.rows as { reason: string; n: number }[];
    } finally { await db.exec('RESET ROLE'); }
}
/** Every expired, completed attempt the sweep left behind (the report's whole population, read here for the check only). */
const remainingExpired = () => one(`SELECT count(*)::int FROM public.account_closure_attempts a WHERE a.phase='completed'
    AND a.claimed_email IS NULL AND coalesce((SELECT max(c.expires_at) FROM public.account_completion_status_capabilities c
    WHERE c.user_id=a.user_id AND c.request_id=a.request_id), a.updated_at+interval '15 minutes') <= clock_timestamp()`) as Promise<number>;
const total = (r: { n: number }[]) => r.reduce((s, x) => s + x.n, 0);

it('setup: the shipped minimization migration (with the sweep) is installed', async () => { await applyMinimization(); expect(consumed).toBeDefined(); });

it('negative control: nothing skipped means an empty report, before and after the sweep', async () => {
    const normal = await completedAccount();   // expired and eligible: the next sweep purges it, so it is not unresolved
    const live = await completedAccount();     // still inside its window: not counted either
    await age(normal.user);
    expect(await report()).toEqual([]);
    expect(await sweep()).toBe(1);
    expect(await counts(normal.user)).toEqual(purgeable);
    expect(await counts(live.user)).toEqual(kept);
    expect(await report()).toEqual([]);
    expect(await remainingExpired()).toBe(0);
    await age(live.user); expect(await sweep()).toBe(1);
    expect(await report()).toEqual([]);
});

it('counts every skipped row by reason, matches what the sweep leaves, and selects nothing identifying', async () => {
    const missing = await completedAccount();
    const relinked = await completedAccount();
    const residue = await completedAccount();
    const waiting = await completedAccount();
    const normal = await completedAccount();
    const live = await completedAccount();
    // One break each, at exactly the predicate the sweep checks.
    await rows('DELETE FROM public.trial_entitlements WHERE closure_receipt_ref=$1', [await ref(missing.user)]);
    const other = `a9120000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [other, `other-${serial}@example.invalid`]);
    await rows('UPDATE public.trial_entitlements SET user_id=$1 WHERE closure_receipt_ref=$2', [other, await ref(relinked.user)]);
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [residue.user, `back-${serial}@example.invalid`]);
    await rows(`INSERT INTO public.account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest)
                VALUES('1-1',$1,gen_random_uuid(),$2)`, [waiting.user, scope]);
    for (const a of [missing, relinked, residue, waiting, normal]) await age(a.user);   // live keeps its window
    const expected = [
        { reason: 'grant_open', n: 1 }, { reason: 'residue_not_verified', n: 1 },
        { reason: 'trial_reference_missing', n: 1 }, { reason: 'trial_reference_relinked', n: 1 },
    ];
    const before = await report();
    expect(before).toEqual(expected);
    // The sweep purges only the normal account; the report is unchanged and accounts for every expired row left.
    expect(await sweep()).toBe(1);
    expect(await counts(normal.user)).toEqual(purgeable);
    for (const a of [missing, relinked, residue, waiting, live]) expect(await counts(a.user)).toEqual(kept);
    const after = await report();
    expect(after).toEqual(expected);
    expect(total(after)).toBe(await remainingExpired());
    expect(await sweep()).toBe(0);
    // Counts and reasons only: no id, email, token or reference value appears anywhere in the output.
    const text = JSON.stringify(after);
    for (const a of [missing, relinked, residue, waiting]) {
        for (const secret of [a.user, a.request, a.email, a.status, await ref(a.user)]) expect(text).not.toContain(secret);
    }
    // A confirmed skip condition: ending that other-request grant does NOT release the row. It moves to its own bucket,
    // and the sweep still skips it, because it only detaches ended grants for the completed request itself.
    await rows("UPDATE public.account_completion_qualification_grants SET ended_at=clock_timestamp(),end_reason='revoked' WHERE user_id=$1 AND ended_at IS NULL", [waiting.user]);
    const moved = [{ reason: 'grant_other_request_ended', n: 1 }, ...expected.filter((r) => r.reason !== 'grant_open')];
    expect(await report()).toEqual(moved);
    expect(await sweep()).toBe(0);
    expect(await counts(waiting.user)).toEqual(kept);
    // Only removing the other request's grant moves the row out of the report, and then the next sweep purges it.
    await rows('DELETE FROM public.account_completion_qualification_grants WHERE user_id=$1 AND request_id<>$2', [waiting.user, waiting.request]);
    expect(await report()).toEqual(expected.filter((r) => r.reason !== 'grant_open'));
    expect(await sweep()).toBe(1);
    expect(await counts(waiting.user)).toEqual(purgeable);
});

it('each sweep blocker has its own bucket: sibling execution (both halves), same-request open grant, other-request ended grant', async () => {
    const base = await report();
    const execProcessing = await completedAccount();
    const execOther = await completedAccount();
    const grantSame = await completedAccount();
    const grantOtherEnded = await completedAccount();
    const normal = await completedAccount();
    // The user's one execution row: the same request but not completed, or a different request.
    await rows("UPDATE public.account_completion_executions SET phase='processing' WHERE user_id=$1", [execProcessing.user]);
    await rows('UPDATE public.account_completion_executions SET request_id=gen_random_uuid() WHERE user_id=$1', [execOther.user]);
    // An unended grant for the completed request itself (only one grant may be live at a time).
    await rows(`INSERT INTO public.account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest)
                VALUES('2-1',$1,$2,$3)`, [grantSame.user, grantSame.request, scope]);
    // An ended grant for a different request.
    await rows(`INSERT INTO public.account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest,ended_at,end_reason)
                VALUES('3-1',$1,gen_random_uuid(),$2,clock_timestamp(),'consumed')`, [grantOtherEnded.user, scope]);
    for (const a of [execProcessing, execOther, grantSame, grantOtherEnded, normal]) await age(a.user);
    const added = { execution_open: 2, grant_open: 1, grant_other_request_ended: 1 };
    const expected = [...base.filter((r) => !(r.reason in added)), ...Object.entries(added).map(([reason, n]) =>
        ({ reason, n: n + (base.find((b) => b.reason === reason)?.n ?? 0) }))].sort((a, b) => a.reason.localeCompare(b.reason));
    expect(await report()).toEqual(expected);
    expect(await sweep()).toBe(1);
    expect(await counts(normal.user)).toEqual(purgeable);
    for (const a of [execOther, grantSame, grantOtherEnded]) expect(await counts(a.user)).toEqual(kept);
    expect(await count('account_closure_attempts', execProcessing.user)).toBe(1);
    expect(await report()).toEqual(expected);
    expect(total(await report())).toBe(await remainingExpired());
    // Contrast: once the SAME-request grant ends, it is no blocker; the row leaves the report and the sweep purges it,
    // detaching that grant. An ended grant for a different request stays in its bucket.
    await rows("UPDATE public.account_completion_qualification_grants SET ended_at=clock_timestamp(),end_reason='revoked' WHERE user_id=$1 AND ended_at IS NULL", [grantSame.user]);
    expect((await report()).find((r) => r.reason === 'grant_open')?.n ?? 0).toBe(expected.find((r) => r.reason === 'grant_open')!.n - 1);
    expect(await sweep()).toBe(1);
    expect(await counts(grantSame.user)).toEqual(purgeable);
    expect(await one('SELECT count(*)::int FROM public.account_completion_qualification_grants WHERE user_id=$1', [grantSame.user])).toBe(0);
    expect((await report()).find((r) => r.reason === 'grant_other_request_ended')?.n).toBe(added.grant_other_request_ended);
    expect(total(await report())).toBe(await remainingExpired());
});

it('negative control: the report really is read-only; a write slipped into it is refused and nothing changes', async () => {
    const before = await one('SELECT count(*)::int FROM public.account_closure_attempts');
    const tampered = REPORT.replace('WITH expired AS', 'DELETE FROM public.account_closure_attempts; WITH expired AS');
    expect(tampered).not.toBe(REPORT);
    await db.exec('RESET ROLE; SET ROLE closure_owner');
    await expect(db.exec(tampered)).rejects.toThrow(/read-only transaction/);
    await db.exec('ROLLBACK; RESET ROLE');
    expect(await one('SELECT count(*)::int FROM public.account_closure_attempts')).toBe(before);
    expect(REPORT.trimStart().split('\n').filter((l) => !l.startsWith('--'))[0]).toBe('BEGIN READ ONLY;');
    expect(REPORT.trimEnd().endsWith('ROLLBACK;')).toBe(true);
});
