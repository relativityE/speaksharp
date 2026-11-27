// @vitest-environment node
// Account-completion qualification (20261127100000): a hard server-side expiry on completion coverage and a grant/revoke pair for
// one marked disposable account and one pending request. Executes the actual migration chain in PostgreSQL WASM. Each gate has a
// negative control. Native concurrency (two sessions racing a grant) is not provable on one WASM connection; here the advisory
// lock is present in source and the one-live-grant index is exercised directly as the backstop.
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
const CANDIDATE = `${MIG}/20261127100000_account_completion_qualification_expiry.sql`;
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
/** A confirmed account with one pending closure request and an acknowledged status capability (the page's own path). */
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
async function statusCapability(a: Account) {
    await one('UPDATE account_completion_configuration SET enabled=true,scope_digest=$1', [scope]);
    await one('SELECT issue_account_completion_status_v1($1,$2,$3,$4)', [a.user, a.request, scope, a.status], 'service_role');
    expect(await one('SELECT acknowledge_account_completion_status_v1($1,$2,$3,$4)', [a.user, a.request, scope, a.status], 'service_role')).toBe(true);
    await one('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
}
const grant = (a: Pick<Account, 'user' | 'request'>, o: { run?: string; ttl?: number | null; scope?: string; evidence?: string[] } = {}) =>
    one('SELECT grant_account_completion_qualification_v1($1,$2,$3,$4,$5,$6,$7)',
        [o.run ?? RUN, a.user, a.request, o.scope ?? scope, o.ttl === undefined ? 600 : o.ttl, ...(o.evidence ?? EVIDENCE)]) as Promise<Record<string, unknown>>;
const revoke = (run: string, id: unknown) => one('SELECT revoke_account_completion_qualification_v1($1,$2)', [run, id]) as Promise<Record<string, unknown>>;
const claim = (a: Account) => one('SELECT claim_account_pending_completion_v1($1,$2,$3)', [a.user, a.request, scope], 'service_role') as Promise<Record<string, unknown> | null>;
const stage = (a: Account, exec: string, fn: 'begin' | 'finish', key: string, outcome = 'completed') => one(fn === 'begin'
    ? 'SELECT begin_account_completion_stage_v1($1,$2,$3,$4,$5)' : 'SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)',
    fn === 'begin' ? [a.user, a.request, exec, scope, key] : [a.user, a.request, exec, scope, key, outcome], 'service_role') as Promise<{ phase: string } | null>;
const status = (a: Account) => one("SELECT read_account_completion_status_v1($1,$2,$3)-'expiresAt'", [a.request, a.status, scope], 'service_role') as Promise<Record<string, unknown> | null>;
const config = () => rows<{ enabled: boolean; scope_digest: string | null }>('SELECT enabled,scope_digest FROM account_completion_configuration');
/** Simulate time passing for one grant: its row and its coverage end in the past (the CHECK keeps granted_at < expires_at). */
const expireGrant = (id: unknown) => rows(`WITH g AS (UPDATE account_completion_qualification_grants SET granted_at=clock_timestamp()-interval '10 minutes',
    expires_at=clock_timestamp()-interval '1 second' WHERE grant_id=$1 RETURNING *)
    UPDATE account_completion_coverage c SET expires_at=g.expires_at FROM g WHERE c.user_id=g.user_id AND c.request_id=g.request_id`, [id]);
async function cleanSlate() {
    const live = await rows<{ grant_id: string; run_ref: string }>('SELECT grant_id,run_ref FROM account_completion_qualification_grants WHERE revoked_at IS NULL');
    for (const g of live) await revoke(g.run_ref, g.grant_id);
    await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
}

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
let consumed: { file: string; sha256: string; beforeSha256: string; afterSha256: string } | null = null;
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
        bindingSha256: sha(JSON.stringify(binding)), consumer: 'tests/db/account-completion-qualification.integration.test.ts', consumed: [consumed] }));
});

describe('apply: schema only, fail closed', () => {
    it('refuses to apply while completion is enabled, and turns every existing coverage row into an already-expired one', async () => {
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
            expect((await d.query<{ e: string }>("SELECT expires_at::text AS e FROM account_completion_coverage")).rows).toEqual([{ e: '-infinity' }]);
            // A new coverage row must name its own expiry: no default survives.
            await expect(d.exec(`INSERT INTO account_completion_coverage VALUES('a9100000-0000-4000-8000-000000000003','a9100000-0000-4000-8000-000000000004','${scope}','x','x')`))
                .rejects.toThrow(/expires_at|null value/);
            expect((await d.query('SELECT enabled,scope_digest FROM account_completion_configuration')).rows).toEqual([{ enabled: false, scope_digest: null }]);
        } finally { await d.close(); }
    }, 60_000);
});

describe('grant: one marked disposable account, one pending request, 1..900 s', () => {
    it('rejects a missing, zero, negative or over-cap TTL, and changes nothing', async () => {
        const a = await pendingAccount();
        for (const ttl of [null, 0, -1, 901, 86_400]) expect({ ttl, r: await grant(a, { ttl }) }).toEqual({ ttl, r: { outcome: 'refused', reason: 'ttl_invalid' } });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await one('SELECT count(*)::int FROM account_completion_qualification_grants')).toBe(0);
    });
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
    });
    it('grants exactly one: coverage for that request with the grant\'s expiry, completion enabled for that scope only', async () => {
        const a = await pendingAccount();
        const g = await grant(a);
        expect(g).toMatchObject({ outcome: 'granted', runRef: RUN });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await rows('SELECT user_id,request_id FROM account_completion_coverage WHERE expires_at>clock_timestamp()')).toEqual([{ user_id: a.user, request_id: a.request }]);
        expect(await one('SELECT bool_and(c.expires_at=q.expires_at AND q.expires_at<=q.granted_at+interval \'900 seconds\') FROM account_completion_coverage c JOIN account_completion_qualification_grants q USING (user_id,request_id)')).toBe(true);
    });
    it('serializes: a second grant while one is live is refused, and the one-live index refuses a second unrevoked row outright', async () => {
        const first = await grant(await pendingAccount());
        expect(first.outcome).toBe('granted');
        expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'grant_active' });
        await expect(rows(`INSERT INTO account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest,expires_at)
            VALUES($1,gen_random_uuid(),gen_random_uuid(),$2,clock_timestamp()+interval '1 minute')`, [RUN, scope])).rejects.toThrow(/unique|duplicate/i);
        const source = readFileSync(CANDIDATE, 'utf8');
        expect(source.match(/pg_advisory_xact_lock\(hashtextextended\('account-completion-qualification',0\)\)/g)).toHaveLength(2);
    });
    it('never takes over an enablement it did not make, nor runs beside other unexpired coverage', async () => {
        await rows('UPDATE account_completion_configuration SET enabled=true,scope_digest=$1', [scope]);
        expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' });
        await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=$1', ['c'.repeat(64)]);
        expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' });
        await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
        const other = await pendingAccount();
        await rows("INSERT INTO account_completion_coverage VALUES($1,$2,$3,'x','x',clock_timestamp()+interval '5 minutes')", [other.user, other.request, scope]);
        try { expect(await grant(await pendingAccount())).toEqual({ outcome: 'refused', reason: 'coverage_active' }); }
        finally { await rows('DELETE FROM account_completion_coverage WHERE user_id=$1', [other.user]); }
    });
    it('only the database owner may grant or revoke: no client role, not even service_role', async () => {
        const a = await pendingAccount();
        for (const role of ['service_role', 'authenticated', 'anon']) {
            await expect(one('SELECT grant_account_completion_qualification_v1($1,$2,$3,$4,600,$5,$6)', [RUN, a.user, a.request, scope, ...EVIDENCE], role)).rejects.toThrow(/permission denied/);
            await expect(one('SELECT revoke_account_completion_qualification_v1($1,gen_random_uuid())', [RUN], role)).rejects.toThrow(/permission denied/);
            await expect(one('SELECT count(*) FROM account_completion_qualification_grants', [], role)).rejects.toThrow(/permission denied/);
        }
    });
});

describe('hard server-side expiry at every irreversible step', () => {
    it('a grant whose coverage would expire before the execution deadline cannot be claimed', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        expect((await grant(a, { ttl: 200 })).outcome).toBe('granted');
        expect(await claim(a)).toEqual({ outcome: 'pending' });
    });
    it('an execution issued before expiry is refused after it, while the unknown path for an in-flight action stays open', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        const g = await grant(a);
        const issued = await claim(a); const exec = issued?.executionId as string;
        expect(exec).toBeTypeOf('string');
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        await expireGrant(g.grantId);
        // Negative controls: every lock-gated step now refuses.
        expect(await stage(a, exec, 'begin', 'remove_storage')).toBeNull();
        expect(await stage(a, exec, 'finish', 'retain_trial', 'completed')).toBeNull();
        expect(await one('SELECT inspect_account_pending_completion_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope], 'service_role')).toBeNull();
        expect(await one('SELECT complete_account_pending_completion_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope], 'service_role')).toBeNull();
        expect(await one('SELECT public._account_completion_lock_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope])).toBe(false);
        // An external action already dispatched can still record that its outcome is unknown.
        expect((await stage(a, exec, 'finish', 'retain_trial', 'unknown'))?.phase).toBe('unknown');
    });
    it('the same steps pass while the coverage is live (the positive control for the test above)', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        await grant(a);
        const exec = (await claim(a))?.executionId as string;
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        expect((await stage(a, exec, 'finish', 'retain_trial'))?.phase).toBe('completed');
        expect(await one('SELECT public._account_completion_lock_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope])).toBe(true);
    });
    it('the status reader treats expired coverage as no coverage', async () => {
        const a = await pendingAccount(); await statusCapability(a);
        const g = await grant(a);
        expect(await status(a)).toMatchObject({ outcome: 'pending', reason: 'ready' });
        await expireGrant(g.grantId);
        expect(await status(a)).toMatchObject({ outcome: 'pending', reason: 'coverage_unverified' });
        expect(await claim(a)).toEqual({ outcome: 'pending' });
    });
});

describe('revoke and retirement: bound to the exact run and grant', () => {
    it('revokes only with the exact run and grant, reads back the state it leaves, and is idempotent', async () => {
        const a = await pendingAccount();
        const g = await grant(a);
        expect(await revoke('45000000000-1', g.grantId)).toEqual({ outcome: 'not_found' });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await revoke(RUN, g.grantId)).toEqual({ outcome: 'revoked', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await revoke(RUN, g.grantId)).toEqual({ outcome: 'already_revoked', grantCoverageRows: 0, liveGrants: 0, completionEnabled: false });
    });
    it('an expired grant is retired by the next grant, and a late cleanup for it cannot disable or delete the newer grant', async () => {
        const old = await grant(await pendingAccount());
        await expireGrant(old.grantId);
        const b = await pendingAccount();
        const newer = await grant(b);
        expect(newer.outcome).toBe('granted');
        expect(await one('SELECT revoke_reason FROM account_completion_qualification_grants WHERE grant_id=$1', [old.grantId])).toBe('expired');
        expect(await revoke(RUN, old.grantId)).toMatchObject({ outcome: 'already_revoked', liveGrants: 1, completionEnabled: true });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await rows('SELECT user_id FROM account_completion_coverage WHERE expires_at>clock_timestamp()')).toEqual([{ user_id: b.user }]);
    });
});
