// @vitest-environment node
// Account-completion qualification (20261128220000): SINGLE-USE completion coverage (PO 11-27: nothing time-based) and a
// grant/revoke pair for one marked disposable account and one pending request. Executes the actual migration chain in
// PostgreSQL WASM. Each gate has a negative control. Native concurrency (two sessions racing a grant) is the realpg proof;
// here the advisory lock is present in source and the one-live-grant index is exercised directly as the backstop.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { completionBootstrap } from './account-completion-fixture.mjs';

const MIG = 'backend/supabase/migrations';
// The current definitions of every coverage reader, in the order the existing coaching fixture applies them.
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
    '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
    '20261110173548_account_coaching_local_retirement.sql'];
const CANDIDATE = `${MIG}/20261128220000_account_completion_qualification_single_use.sql`;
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
const candidate = () => `SET ROLE closure_owner; ${readFileSync(CANDIDATE, 'utf8')} RESET ROLE;`;

type Account = { user: string; request: string; email: string; status: string };
/** A confirmed account with one pending closure request. */
async function pendingAccount(local = `acq-${RUN}-${serial + 1}`, billed = false): Promise<Account> {
    const n = ++serial; const user = `a9110000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const email = `${local}@example.invalid`; const hash = String(n).padStart(64, 'e'); const status = String(n).padStart(64, 'c');
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, email]);
    // Billing state is set before the closure request: once a closure is pending, the fence refuses billing changes.
    if (billed) await rows("UPDATE user_profiles SET stripe_customer_id='cus_synthetic' WHERE id=$1", [user]);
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
const revoke = (run: string, id: unknown) => one('SELECT revoke_account_completion_qualification_v1($1,$2)', [run, id]) as Promise<Record<string, unknown>>;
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
async function cleanSlate() {
    const live = await rows<{ grant_id: string; run_ref: string }>('SELECT grant_id,run_ref FROM account_completion_qualification_grants WHERE ended_at IS NULL');
    for (const g of live) await revoke(g.run_ref, g.grant_id);
    await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
}

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Consumed = { file: string; sha256: string; beforeSha256: string; afterSha256: string };
let consumed: Consumed | null = null;
const consumedInvariants: Consumed[] = [];
const INVARIANTS = 'tests/db/account-completion-qualification-full-chain-invariants.sql';
beforeAll(async () => {
    db = new PGlite(); await applyChain(db);
    // The exact candidate bytes are executed, unchanged across execution (native SQL evidence witness).
    const bytes = readFileSync(CANDIDATE); const beforeSha256 = sha(bytes);
    await db.exec(`SET ROLE closure_owner; ${bytes.toString('utf8')} RESET ROLE;`);
    const afterSha256 = sha(readFileSync(CANDIDATE));
    if (afterSha256 !== beforeSha256) throw new Error('SQL bytes changed across actual execution');
    consumed = { file: CANDIDATE, sha256: beforeSha256, beforeSha256, afterSha256 };
}, 60_000);
beforeEach(cleanSlate);
afterAll(async () => {
    await db?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql && consumed) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
        bindingSha256: sha(JSON.stringify(binding)), consumer: 'tests/db/account-completion-qualification.integration.test.ts', consumed: [consumed, ...consumedInvariants] }));
});

describe('apply: schema only, fail closed, no clock', () => {
    it('refuses to apply while completion is enabled, and treats every existing coverage row as already consumed', async () => {
        const d = new PGlite();
        try {
            await applyChain(d);
            await d.exec("UPDATE account_completion_configuration SET enabled=true,scope_digest='" + scope + "'");
            await expect(d.exec(candidate())).rejects.toThrow('completion must remain disabled');
            await d.exec('ROLLBACK; RESET ROLE;');
            await d.exec('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
            await d.exec(`INSERT INTO auth.users VALUES('a9100000-0000-4000-8000-000000000001','old@example.invalid',now());
                INSERT INTO account_completion_coverage VALUES('a9100000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000002','${scope}','old','old')`);
            await d.exec(candidate());
            expect((await d.query<{ c: boolean }>('SELECT consumed_at IS NOT NULL AS c FROM account_completion_coverage')).rows).toEqual([{ c: true }]);
            // No time column decides anything in the qualification objects.
            expect((await d.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid IN
                ('public.account_completion_qualification_grants'::regclass,'public.account_completion_coverage'::regclass)
                AND attname IN ('expires_at','ttl_seconds') AND NOT attisdropped`)).rows).toEqual([{ n: 0 }]);
            expect(readFileSync(CANDIDATE, 'utf8')).not.toMatch(/p_ttl|make_interval|interval '900/);
            expect((await d.query('SELECT enabled,scope_digest FROM account_completion_configuration')).rows).toEqual([{ enabled: false, scope_digest: null }]);
        } finally { await d.close(); }
    }, 60_000);
});

describe('grant: one marked disposable account, one pending request', () => {
    it('rejects an account that is not this run\'s marked disposable account, a billed account, or a request that is not pending', async () => {
        expect(await grant(await pendingAccount('customer.person'))).toEqual({ outcome: 'refused', reason: 'account_not_marked_disposable' });
        expect(await grant(await pendingAccount(`acq-45000000000-1-${serial + 1}`))).toEqual({ outcome: 'refused', reason: 'account_not_marked_disposable' });
        expect(await grant(await pendingAccount(undefined, true))).toEqual({ outcome: 'refused', reason: 'account_has_billing' });
        const a = await pendingAccount();
        expect(await grant({ user: a.user, request: 'a9119999-0000-4000-8000-000000000000' })).toEqual({ outcome: 'refused', reason: 'request_not_pending' });
        expect(await grant(a, { run: 'not-a-run' })).toEqual({ outcome: 'refused', reason: 'run_ref_invalid' });
        expect(await grant(a, { evidence: ['', 'x'] })).toEqual({ outcome: 'refused', reason: 'evidence_invalid' });
        expect(await grant(a, { evidence: ['someone@example.invalid', 'x'] })).toEqual({ outcome: 'refused', reason: 'evidence_invalid' });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await one('SELECT count(*)::int FROM account_completion_qualification_grants')).toBe(0);
    });
    it('grants exactly one: unconsumed coverage for that request, completion enabled for that scope only', async () => {
        const a = await pendingAccount();
        expect(await grant(a)).toMatchObject({ outcome: 'granted', runRef: RUN });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await rows('SELECT user_id,request_id FROM account_completion_coverage WHERE consumed_at IS NULL')).toEqual([{ user_id: a.user, request_id: a.request }]);
    });
    it('serializes: a second grant while one is live is refused, and the one-live index refuses a second open row outright', async () => {
        expect((await grant(await pendingAccount())).outcome).toBe('granted');
        expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'grant_active' });
        await expect(rows(`INSERT INTO account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest)
            VALUES($1,gen_random_uuid(),gen_random_uuid(),$2)`, [RUN, scope])).rejects.toThrow(/unique|duplicate/i);
        expect(readFileSync(CANDIDATE, 'utf8').match(/pg_advisory_xact_lock\(hashtextextended\('account-completion-qualification',0\)\)/g)).toHaveLength(2);
    });
    it('never takes over an enablement it did not make, nor runs beside other unconsumed coverage', async () => {
        await rows('UPDATE account_completion_configuration SET enabled=true,scope_digest=$1', [scope]);
        expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' });
        await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=$1', ['c'.repeat(64)]);
        expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' });
        await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
        const other = await pendingAccount();
        await rows("INSERT INTO account_completion_coverage VALUES($1,$2,$3,'x','x')", [other.user, other.request, scope]);
        try { expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'coverage_active' }); }
        finally { await rows('DELETE FROM account_completion_coverage WHERE user_id=$1', [other.user]); }
    });
    it('only the database owner may grant or revoke: no client role, not even service_role', async () => {
        const a = await pendingAccount();
        for (const role of ['service_role', 'authenticated', 'anon']) {
            await expect(one('SELECT grant_account_completion_qualification_v1($1,$2,$3,$4,$5,$6)', [RUN, a.user, a.request, scope, ...EVIDENCE], role)).rejects.toThrow(/permission denied/);
            await expect(one('SELECT revoke_account_completion_qualification_v1($1,gen_random_uuid())', [RUN], role)).rejects.toThrow(/permission denied/);
            await expect(one('SELECT count(*) FROM account_completion_qualification_grants', [], role)).rejects.toThrow(/permission denied/);
        }
    });
});

describe('single use: the one successful completion consumes the grant and turns completion off', () => {
    it('completes once, consumes coverage and grant, disables completion, and nothing else can then be claimed', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        const g = await grant(a);
        const exec = (await claim(a))?.executionId as string;
        expect(exec).toBeTypeOf('string');
        await effects(a, exec);
        expect((await complete(a, exec))?.phase).toBe('completed');
        // Consumed in the same transaction: coverage, grant, and the enablement this grant made.
        expect(await one('SELECT consumed_at IS NOT NULL FROM account_completion_coverage WHERE user_id=$1', [a.user])).toBe(true);
        expect(await rows('SELECT end_reason FROM account_completion_qualification_grants WHERE grant_id=$1', [g.grantId])).toEqual([{ end_reason: 'consumed' }]);
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        // Every lock-gated step refuses; no claim for any other account under the same scope.
        expect(await one('SELECT public._account_completion_lock_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope])).toBe(false);
        const b = await pendingAccount(); await statusCapability(b);
        expect(await claim(b)).toBeNull();
        // A late revoke from the same run changes nothing and reads back the off state.
        expect(await revoke(RUN, g.grantId)).toEqual({ outcome: 'already_ended', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false });
    });
    it('review of #2005: the acknowledged status capability still reads the completed result after consumption turns completion off', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        await grant(a);
        const exec = (await claim(a))?.executionId as string;
        await effects(a, exec);
        expect((await complete(a, exec))?.phase).toBe('completed');
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await status(a)).toEqual({ outcome: 'completed', requestId: a.request, accountDeleted: true, canRetry: false });
        // CONTROL: turning completion off still hides every request whose grant was not consumed by its completion.
        const b = await pendingAccount(); await statusCapability(b);
        expect(await status(b)).toBeNull();
    });
    it('an unconsumed grant only ever reaches its own request: another account cannot claim under it', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        await grant(a);
        const b = await pendingAccount(); await statusCapability(b);
        expect(await claim(b)).toEqual({ outcome: 'pending' });
        expect(await status(b)).toMatchObject({ outcome: 'pending', reason: 'coverage_unverified' });
        expect(await status(a)).toMatchObject({ outcome: 'pending', reason: 'ready' });
    });
    it('consumed coverage is no coverage for the lock and every irreversible step; unknown stays recordable', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        await grant(a);
        const exec = (await claim(a))?.executionId as string;
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        // Positive control on the same execution while the coverage is unconsumed.
        expect(await one('SELECT public._account_completion_lock_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope])).toBe(true);
        await rows('UPDATE account_completion_coverage SET consumed_at=clock_timestamp() WHERE user_id=$1', [a.user]);
        expect(await one('SELECT public._account_completion_lock_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope])).toBe(false);
        expect(await stage(a, exec, 'begin', 'remove_storage')).toBeNull();
        expect(await stage(a, exec, 'finish', 'retain_trial', 'completed')).toBeNull();
        expect(await complete(a, exec)).toBeNull();
        // An external action already dispatched can still record that its outcome is unknown.
        expect((await stage(a, exec, 'finish', 'retain_trial', 'unknown'))?.phase).toBe('unknown');
    });
});

describe('crash before consumption, revoke mid-execution, and retries (review asks, 11-27)', () => {
    const lock = (u: string, r: string, e: string) => one('SELECT public._account_completion_lock_v1($1,$2,$3,$4)', [u, r, e, scope]);
    it('switch left on after a crash: the unconsumed grant authorizes no other account or request, even with an issued execution', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        await grant(a);
        const exec = (await claim(a))?.executionId as string;
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        // The run "crashes" here: no revoke. Completion stays enabled for this scope.
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        const b = await pendingAccount(); await statusCapability(b);
        // Another account: no claim, and A's already-issued execution cannot be used for B's account or request.
        expect(await claim(b)).toEqual({ outcome: 'pending' });
        expect(await lock(b.user, b.request, exec)).toBe(false);
        expect(await lock(a.user, b.request, exec)).toBe(false);
        expect(await lock(b.user, a.request, exec)).toBe(false);
        expect(await one('SELECT begin_account_completion_stage_v1($1,$2,$3,$4,$5)', [b.user, b.request, exec, scope, 'retain_trial'], 'service_role')).toBeNull();
        expect(await one('SELECT complete_account_pending_completion_v1($1,$2,$3,$4)', [b.user, b.request, exec, scope], 'service_role')).toBeNull();
        // Another request for the same account: refused.
        expect(await lock(a.user, 'a9119999-0000-4000-8000-000000000000', exec)).toBe(false);
        // A second claim for A (a retry) issues nothing new: one execution per account.
        expect(await claim(a)).toBeNull();
        // Positive control: only A's own request and execution are covered.
        expect(await lock(a.user, a.request, exec)).toBe(true);
    });
    it('an exact revoke mid-execution denies every irreversible path while finish(unknown) still records the in-flight action', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        const g = await grant(a);
        const exec = (await claim(a))?.executionId as string;
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        expect((await revoke(RUN, g.grantId)).outcome).toBe('revoked');
        expect(await lock(a.user, a.request, exec)).toBe(false);
        expect(await stage(a, exec, 'begin', 'remove_storage')).toBeNull();
        expect(await stage(a, exec, 'finish', 'retain_trial', 'completed')).toBeNull();
        expect(await one('SELECT inspect_account_pending_completion_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope], 'service_role')).toBeNull();
        expect(await complete(a, exec)).toBeNull();
        await expect(one('SELECT settle_account_completion_billing_v1($1,$2,$3,$4,$5::jsonb)', [a.user, a.request, exec, scope, '[]'], 'service_role'))
            .rejects.toThrow(/completion settlement unavailable/);
        expect(await claim(a)).toBeNull();
        expect((await stage(a, exec, 'finish', 'retain_trial', 'unknown'))?.phase).toBe('unknown');
    });
    it('after consumption every irreversible path is denied, and a retry of the same request cannot repeat a settled action', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        await grant(a);
        const exec = (await claim(a))?.executionId as string;
        // Before completion: a repeated begin of an already-completed stage is NOT a new dispatch.
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        await db.exec(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}'); RESET ROLE;`);
        expect((await stage(a, exec, 'finish', 'retain_trial'))?.phase).toBe('completed');
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('completed');
        for (const key of ['remove_storage', 'delete_auth']) {
            expect((await stage(a, exec, 'begin', key))?.phase).toBe('dispatch');
            if (key === 'delete_auth') await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
            expect((await stage(a, exec, 'finish', key))?.phase).toBe('completed');
        }
        expect((await complete(a, exec))?.phase).toBe('completed');
        // Retries of the same request after consumption: nothing dispatches, completes, settles or claims again.
        expect(await lock(a.user, a.request, exec)).toBe(false);
        for (const key of ['retain_trial', 'remove_storage', 'delete_auth', 'settle_billing']) expect(await stage(a, exec, 'begin', key)).toBeNull();
        expect(await complete(a, exec)).toBeNull();
        await expect(one('SELECT settle_account_completion_billing_v1($1,$2,$3,$4,$5::jsonb)', [a.user, a.request, exec, scope, '[]'], 'service_role'))
            .rejects.toThrow(/completion settlement unavailable/);
        expect(await claim(a)).toBeNull();
        // Nothing is in flight after a completed execution, so there is no unknown to record.
        expect(await stage(a, exec, 'finish', 'retain_trial', 'unknown')).toBeNull();
        expect(await one('SELECT count(*)::int FROM account_completion_executions WHERE user_id=$1', [a.user])).toBe(1);
    });
});

describe('revoke: bound to the exact run and grant', () => {
    it('revokes only with the exact run and grant, reads back the state it leaves, and is idempotent', async () => {
        const a = await pendingAccount();
        const g = await grant(a);
        expect(await revoke('45000000000-1', g.grantId)).toEqual({ outcome: 'not_found' });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await revoke(RUN, g.grantId)).toEqual({ outcome: 'revoked', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await revoke(RUN, g.grantId)).toEqual({ outcome: 'already_ended', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false });
    });
    it('a late revoke for an ended grant cannot disable or delete a newer grant', async () => {
        const old = await grant(await pendingAccount());
        expect((await revoke(RUN, old.grantId)).outcome).toBe('revoked');
        const b = await pendingAccount();
        expect((await grant(b)).outcome).toBe('granted');
        expect(await revoke(RUN, old.grantId)).toMatchObject({ outcome: 'already_ended', liveGrants: 1, completionEnabled: true });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await rows('SELECT user_id FROM account_completion_coverage WHERE consumed_at IS NULL')).toEqual([{ user_id: b.user }]);
    });
});

describe('the full-chain SQL oracle, executed in PGlite as a syntax/logic preflight (the native run is profile 137)', () => {
    it('runs the exact invariants bytes to its PASSED marker and leaves completion off with nothing granted', async () => {
        // The fixture has a minimal Auth schema; these two unused metadata columns only permit the real-chain INSERT syntax
        // (as in the billing oracle's preflight). The hosted replay still proves real Auth behaviour.
        await db.exec('RESET ROLE; ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb, ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb;');
        const grantsBefore = await rows('SELECT count(*)::int AS n FROM account_completion_qualification_grants');
        const bytes = readFileSync(INVARIANTS); const beforeSha256 = sha(bytes);
        const results = await db.exec(`RESET ROLE; ${bytes.toString('utf8')}`);
        const afterSha256 = sha(readFileSync(INVARIANTS));
        expect(afterSha256).toBe(beforeSha256);
        expect(results.some((r) => r.rows.some((row) => Object.values(row).includes('ACCOUNT COMPLETION QUALIFICATION REAL-SCHEMA INVARIANTS PASSED')))).toBe(true);
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        // The oracle rolls back: no grant row survives it, and none is left live.
        expect(await rows('SELECT count(*)::int AS n FROM account_completion_qualification_grants')).toEqual(grantsBefore);
        expect(await rows('SELECT count(*)::int AS n FROM account_completion_qualification_grants WHERE ended_at IS NULL')).toEqual([{ n: 0 }]);
        consumedInvariants.push({ file: INVARIANTS, sha256: beforeSha256, beforeSha256, afterSha256 });
    });
});
