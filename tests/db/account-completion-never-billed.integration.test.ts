// @vitest-environment node
// Never-billed account deletion (20261222160000): owner-only general activation, coverage written server-side at the
// owner's status acknowledgement for never-billed accounts only, never-billed re-read at every irreversible step, and
// mutual exclusion with checkout admission. Executes the actual migration chain in PostgreSQL WASM; every gate has a
// negative control.
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { completionBootstrap } from './account-completion-fixture.mjs';

const MIG = 'backend/supabase/migrations';
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
    '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
    '20261110173548_account_coaching_local_retirement.sql', '20261128220000_account_completion_qualification_single_use.sql'];
const CANDIDATE = `${MIG}/20261222160000_account_completion_never_billed_activation.sql`;
const scope = 'd'.repeat(64);
const REL = '46000000000-1';
let db: PGlite; let serial = 0;

async function rows<T extends Record<string, unknown>>(text: string, args: unknown[] = [], role?: string) {
    await db.exec('RESET ROLE'); if (role) await db.exec(`SET ROLE ${role}`);
    try { return (await db.query<T>(text, args)).rows; } finally { await db.exec('RESET ROLE'); }
}
const one = async (text: string, args: unknown[] = [], role?: string) => Object.values((await rows(text, args, role))[0] ?? {})[0];
const owner = (sql: string) => db.exec(`SET ROLE closure_owner; ${sql} RESET ROLE;`);
const applyChain = async (d: PGlite) => {
    await d.exec(completionBootstrap());
    await d.exec('ALTER ROLE closure_owner BYPASSRLS');
    for (const f of CHAIN) await d.exec(`SET ROLE closure_owner; ${readFileSync(`${MIG}/${f}`, 'utf8')} RESET ROLE;`);
    // Production has the retention migration before this candidate (the apply gate requires it). It needs the real payment
    // wall, narrowed to the functions and policy this disposable schema supports, exactly as its own integration test does.
    const wall = readFileSync(`${MIG}/20261114170000_payment_wall_product_access_1863.sql`, 'utf8');
    const productAccess = wall.slice(wall.indexOf('CREATE OR REPLACE FUNCTION public.account_has_product_access'),
        wall.indexOf('DROP POLICY IF EXISTS "objective_action_select_own"'));
    if (!productAccess.includes('CREATE POLICY "Users can read own sessions"')) throw new Error('shipped saved-session policy missing');
    await d.exec(`SET ROLE closure_owner; ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
        GRANT SELECT ON public.sessions TO authenticated; ${productAccess} RESET ROLE;`);
    await d.exec(`SET ROLE closure_owner; ${readFileSync(`${MIG}/20261129233000_account_closure_terminal_email_minimization.sql`, 'utf8')} RESET ROLE;`);
};
const candidate = () => `SET ROLE closure_owner; ${readFileSync(CANDIDATE, 'utf8')} RESET ROLE;`;

type Account = { user: string; request: string; email: string; status: string };
async function pendingAccount(billed: 'none' | 'customer' | 'checkout' = 'none'): Promise<Account> {
    const n = ++serial; const user = `a9220000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const email = `user-${n}@example.invalid`; const hash = String(n).padStart(64, 'e'); const status = String(n).padStart(64, 'c');
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, email]);
    if (billed === 'customer') await rows("UPDATE user_profiles SET stripe_customer_id='cus_synthetic' WHERE id=$1", [user]);
    if (billed === 'checkout') await rows("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [user]);
    await one('SELECT issue_account_closure_pending_token($1,$2)', [user, hash], 'service_role');
    const request = await one('SELECT request_id FROM account_closure_tokens WHERE user_id=$1', [user]) as string;
    await one('SELECT begin_account_closure_pending($1,$2,true)', [user, hash], 'service_role');
    return { user, request, email, status };
}
const config = () => rows<{ enabled: boolean; scope_digest: string | null }>('SELECT enabled,scope_digest FROM account_completion_configuration');
const CONTEXT = { candidateSha: 'c'.repeat(40), configDigest: 'd'.repeat(64), migrationDigest: 'e'.repeat(64),
    projectId: 'disposable-closure', environment: 'disposable' };
const BINDING = 'b'.repeat(64);
const quote = (v: unknown) => JSON.stringify(v);
type Drain = { id: string; generation: string };
/** A fresh drain attestation through the real registration function (payments off in the attested release). */
async function drain(): Promise<Drain> {
    const id = `d9220000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
    const generation = String(await one('SELECT generation FROM account_closure_attestation_state'));
    const record = { version: 1, candidateSha: CONTEXT.candidateSha, mainSha: 'f'.repeat(40), migrationDigest: CONTEXT.migrationDigest,
        target: { projectId: CONTEXT.projectId, environment: CONTEXT.environment }, deployments: [], configDigest: CONTEXT.configDigest,
        payments: { frontendEnabled: false, backendEnabled: false }, operatorId: 'fixture',
        createdAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
        evidenceDigest: 'f'.repeat(64), bindingDigest: BINDING, legacyWriters: [], inventory: {} };
    const validation = { version: 1, validation: 'OFFLINE_VALID', activationAuthorized: false, bindingDigest: BINDING,
        evidenceDigest: record.evidenceDigest, quarantined: [] };
    await one('SELECT record_account_closure_drain_attestation($1,$2,$3::jsonb,$4::jsonb)', [id, generation, quote(record), quote(validation)], 'service_role');
    return { id, generation: String(await one('SELECT generation FROM account_closure_drain_attestations WHERE attestation_id=$1', [id])) };
}
const CHALLENGE = '7'.repeat(64);
const sha256 = async (t: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))),
    x => x.toString(16).padStart(2, '0')).join('');
const propose = async (o: { rel?: string; scope?: string; challengeHash?: string; drain?: Drain; context?: unknown } = {}) => {
    const d = o.drain ?? await drain();
    return one('SELECT propose_account_completion_activation_v1($1,$2,$3,$4,$5,$6,$7::jsonb)', [o.rel ?? REL, o.scope ?? scope,
        o.challengeHash ?? await sha256(CHALLENGE), d.id, d.generation, BINDING, quote(o.context ?? CONTEXT)]) as Promise<Record<string, unknown>>;
};
/** What the deployed worker calls, as service_role, with the scope computed from its own runtime identity. */
const confirm = (id: unknown, o: { challenge?: string; scope?: string } = {}) =>
    one('SELECT confirm_account_completion_activation_v1($1,$2,$3)', [id, o.challenge ?? CHALLENGE, o.scope ?? scope], 'service_role') as Promise<Record<string, unknown>>;
/** Proposal + confirmation; returns the first refusal, or the activation. */
const activateRaw = async (o: { rel?: string; scope?: string } = {}) => {
    const p = await propose(o); if (p.outcome !== 'proposed') return p;
    return confirm(p.activationId, { scope: o.scope });
};
/** Activation that must succeed (setup); refusals are asserted through activateRaw/propose/confirm. */
const activate = async () => { const r = await activateRaw(); expect(r.outcome).toBe('activated'); return r; };
const deactivate = () => one('SELECT deactivate_account_completion_v1($1)', [REL]) as Promise<Record<string, unknown>>;
const acknowledge = async (a: Account, s = scope) => {
    await one('SELECT issue_account_completion_status_v1($1,$2,$3,$4)', [a.user, a.request, s, a.status], 'service_role');
    return one('SELECT acknowledge_account_completion_status_v1($1,$2,$3,$4)', [a.user, a.request, s, a.status], 'service_role');
};
const coverage = (a: Account) => one('SELECT count(*)::int FROM account_completion_coverage WHERE user_id=$1 AND request_id=$2 AND consumed_at IS NULL', [a.user, a.request]);
const claim = (a: Account) => one('SELECT claim_account_pending_completion_v1($1,$2,$3)', [a.user, a.request, scope], 'service_role') as Promise<Record<string, unknown> | null>;
const stage = (a: Account, exec: string, fn: 'begin' | 'finish', key: string) => one(fn === 'begin'
    ? 'SELECT begin_account_completion_stage_v1($1,$2,$3,$4,$5)' : 'SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)',
    fn === 'begin' ? [a.user, a.request, exec, scope, key] : [a.user, a.request, exec, scope, key, 'completed'], 'service_role') as Promise<{ phase: string } | null>;
const complete = (a: Account, exec: string) => one('SELECT complete_account_pending_completion_v1($1,$2,$3,$4)', [a.user, a.request, exec, scope], 'service_role') as Promise<Record<string, unknown> | null>;
const checkout = (user: string) => one('SELECT begin_account_checkout($1)', [user], 'service_role');

beforeAll(async () => { db = new PGlite(); await applyChain(db); await db.exec(candidate()); }, 60_000);
beforeEach(async () => {
    await rows('UPDATE account_completion_activations SET deactivated_at=now(),deactivation_ref=$1 WHERE deactivated_at IS NULL', [REL]);
    await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
    await rows("DELETE FROM account_checkout_operations WHERE phase<>'settled'");
    // Each case starts with no live coverage: earlier cases' coverage counts as consumed.
    await rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE consumed_at IS NULL');
});
afterAll(async () => { await db?.close(); });

describe('apply: build only, nothing switched on', () => {
    it('refuses while completion is enabled and leaves completion disabled when it applies', async () => {
        const d = new PGlite();
        try {
            await applyChain(d);
            await d.exec(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
            await expect(d.exec(candidate())).rejects.toThrow('completion must remain disabled');
            await d.exec('ROLLBACK; RESET ROLE;');
            await d.exec('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
            await d.exec(candidate());
            expect((await d.query('SELECT enabled,scope_digest FROM account_completion_configuration')).rows).toEqual([{ enabled: false, scope_digest: null }]);
            expect((await d.query('SELECT count(*)::int AS n FROM account_completion_activations')).rows).toEqual([{ n: 0 }]);
        } finally { await d.close(); }
    }, 60_000);
    it('the read-only postflight passes on the exact dormant install and refuses each drift', async () => {
        const d = new PGlite();
        const postflight = readFileSync('scripts/never-billed-deletion-db-postflight.sql', 'utf8');
        try {
            await applyChain(d);
            await d.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
            await d.exec(candidate());
            // Negative control: no ledger row.
            await expect(d.exec(postflight)).rejects.toThrow('never-billed deletion ledger row absent');
            await d.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222160000')");
            await d.exec(postflight);
            // Negative control: a widened grant on the operator-only proposal.
            await d.exec('GRANT EXECUTE ON FUNCTION public.propose_account_completion_activation_v1(text,text,text,uuid,bigint,text,jsonb) TO service_role');
            await expect(d.exec(postflight)).rejects.toThrow('never-billed routine grants differ: public.propose_account_completion_activation_v1');
            await d.exec('REVOKE EXECUTE ON FUNCTION public.propose_account_completion_activation_v1(text,text,text,uuid,bigint,text,jsonb) FROM service_role');
            await d.exec(postflight);
            // Negative control: deletion switched on.
            await d.exec(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
            await expect(d.exec(postflight)).rejects.toThrow('deletion is not dormant after apply');
        } finally { await d.close(); }
    }, 60_000);
    it('proposal and deactivation are owner-only; confirmation is service_role only (the deployed worker)', async () => {
        for (const role of ['authenticated', 'anon'])
            await expect(rows('SELECT confirm_account_completion_activation_v1($1,$2,$3)', [scope.slice(0, 8) + '-0000-4000-8000-000000000000', CHALLENGE, scope], role)).rejects.toThrow(/permission denied/);
        for (const role of ['service_role', 'authenticated', 'anon']) {
            await expect(rows('SELECT propose_account_completion_activation_v1($1,$2,$3,$4,$5,$6,$7::jsonb)',
                [REL, scope, scope, scope.slice(0, 8) + '-0000-4000-8000-000000000000', 0, BINDING, quote(CONTEXT)], role)).rejects.toThrow(/permission denied/);
            await expect(rows('SELECT deactivate_account_completion_v1($1)', [REL], role)).rejects.toThrow(/permission denied/);
        }
    });
});

describe('activation', () => {
    it('activates once with a valid release ref and scope; deactivation switches completion off', async () => {
        expect(await activateRaw({ rel: 'bad' })).toEqual({ outcome: 'refused', reason: 'release_ref_invalid' });
        expect(await activateRaw({ scope: 'x' })).toEqual({ outcome: 'refused', reason: 'scope_invalid' });
        expect((await activate()).outcome).toBe('activated');
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await activateRaw()).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' });
        expect((await deactivate()).outcome).toBe('deactivated');
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await deactivate()).toEqual({ outcome: 'not_active' });
    });
    it('refuses while any checkout is unsettled (negative control: settled checkout does not block)', async () => {
        const a = await pendingAccount();
        await rows("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [a.user]);
        expect((await activate()).outcome).toBe('activated');
        await deactivate();
        await rows("INSERT INTO account_checkout_operations(user_id) VALUES($1)", [a.user]);
        expect(await activateRaw()).toEqual({ outcome: 'refused', reason: 'checkout_unsettled' });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
    });
    it('refuses while unconsumed coverage exists', async () => {
        const a = await pendingAccount();
        await rows('INSERT INTO account_completion_coverage(user_id,request_id,scope_digest,legacy_producer_evidence,portal_settlement_evidence) VALUES($1,$2,$3,$4,$4)', [a.user, a.request, scope, 'x']);
        expect(await activateRaw()).toEqual({ outcome: 'refused', reason: 'coverage_active' });
        await rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE user_id=$1', [a.user]);
        expect((await activate()).outcome).toBe('activated');
    });
});

describe('activation verifies the deployed scope and fresh drain authority', () => {
    it('a proposal enables nothing; only the matching scope and challenge confirm it, once', async () => {
        const p = await propose(); expect(p.outcome).toBe('proposed');
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        // A worker with a different runtime identity computes a different scope: refused, nothing enabled.
        expect(await confirm(p.activationId, { scope: 'a'.repeat(64) })).toEqual({ outcome: 'refused', reason: 'not_confirmable' });
        expect(await confirm(p.activationId, { challenge: '8'.repeat(64) })).toEqual({ outcome: 'refused', reason: 'not_confirmable' });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await confirm(p.activationId)).toEqual({ outcome: 'activated', activationId: p.activationId });
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
        expect(await confirm(p.activationId)).toEqual({ outcome: 'refused', reason: 'not_confirmable' });
    });
    it('refuses a proposal without current drain authority (invalidated, wrong context) — negative control: fresh drain proposes', async () => {
        const stale = await drain();
        await owner(`UPDATE account_closure_drain_attestations SET invalidated_at=now(),invalidation_reason='fixture' WHERE attestation_id='${stale.id}';`);
        expect(await propose({ drain: stale })).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
        expect(await propose({ context: { ...CONTEXT, candidateSha: '1'.repeat(40) } })).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
        expect(await one('SELECT count(*)::int FROM account_completion_activations WHERE deactivated_at IS NULL')).toBe(0);
        expect((await propose()).outcome).toBe('proposed');
    });
    it('re-requires the drain at confirmation: an authority invalidated after the proposal cannot enable deletion', async () => {
        const d = await drain(); const p = await propose({ drain: d });
        await owner(`UPDATE account_closure_drain_attestations SET invalidated_at=now(),invalidation_reason='fixture' WHERE attestation_id='${d.id}';`);
        expect(await confirm(p.activationId)).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
    });
    it('an unconfirmed proposal expires and can never be confirmed late; a new proposal replaces it', async () => {
        const p = await propose();
        await owner(`UPDATE account_completion_activations SET proposed_at=now()-interval '11 minutes',confirm_by=now()-interval '1 minute' WHERE activation_id='${p.activationId}';`);
        expect(await confirm(p.activationId)).toEqual({ outcome: 'refused', reason: 'not_confirmable' });
        const next = await propose(); expect(next.outcome).toBe('proposed');
        expect(await one('SELECT deactivation_ref FROM account_completion_activations WHERE activation_id=$1', [p.activationId])).toBe('expired');
        expect(await propose()).toEqual({ outcome: 'refused', reason: 'activation_open' });
    });
    it('re-checks every refusal at confirmation: a checkout admitted between proposal and confirmation blocks it', async () => {
        const p = await propose(); const a = await pendingAccount();
        await rows('INSERT INTO account_checkout_operations(user_id) VALUES($1)', [a.user]);
        expect(await confirm(p.activationId)).toEqual({ outcome: 'refused', reason: 'checkout_unsettled' });
        await rows("UPDATE account_checkout_operations SET phase='settled' WHERE user_id=$1", [a.user]);
        expect((await confirm(p.activationId)).outcome).toBe('activated');
    });
    it('deactivating an unconfirmed proposal ends it without touching configuration', async () => {
        const p = await propose();
        expect(await deactivate()).toEqual({ outcome: 'deactivated', activationId: p.activationId });
        expect(await confirm(p.activationId)).toEqual({ outcome: 'refused', reason: 'not_confirmable' });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
    });
});

describe('coverage at acknowledgement: never-billed only', () => {
    it('writes server-derived coverage for a never-billed account under live activation', async () => {
        await activate(); const a = await pendingAccount();
        expect(await acknowledge(a)).toBe(true);
        expect(await coverage(a)).toBe(1);
        const [row] = await rows<{ l: string; p: string }>('SELECT legacy_producer_evidence AS l,portal_settlement_evidence AS p FROM account_completion_coverage WHERE user_id=$1', [a.user]);
        expect(row.l).toMatch(/^general-activation:[0-9a-f-]{36}$/); expect(row.p).toBe('never-billed:no-checkout');
    });
    it('writes no coverage for an account with a Stripe customer or any recorded checkout', async () => {
        await activate();
        for (const kind of ['customer', 'checkout'] as const) {
            const a = await pendingAccount(kind);
            expect(await acknowledge(a)).toBe(true);
            expect(await coverage(a)).toBe(0);
            expect(await claim(a)).toEqual({ outcome: 'pending' });
        }
    });
    it('writes no coverage when a retained snapshot permit or billing permit attributes billing to the user', async () => {
        await activate();
        const s1 = await pendingAccount();
        await owner(`INSERT INTO account_checkout_snapshot_permits VALUES('${s1.user}',gen_random_uuid(),'${s1.request}','cus_x','sub_x',1);`);
        const s2 = await pendingAccount();
        await owner(`INSERT INTO account_closure_billing_permits VALUES('${s2.user}','${s2.request}',1);`);
        for (const a of [s1, s2]) { expect(await acknowledge(a)).toBe(true); expect(await coverage(a)).toBe(0); }
        const control = await pendingAccount(); expect(await acknowledge(control)).toBe(true); expect(await coverage(control)).toBe(1);
    });
    it('an absent profile qualifies only inside the same verified execution after its own Auth deletion began', async () => {
        const nb = (u: string, e: string | null) => one('SELECT _account_never_billed_v1($1,$2)', [u, e]);
        const a = await pendingAccount(); expect(await nb(a.user, null)).toBe(true);
        await owner(`DELETE FROM user_profiles WHERE id='${a.user}';`);
        expect(await nb(a.user, null)).toBe(false);
        expect(await nb(a.user, '00000000-0000-4000-8000-000000000000')).toBe(false);
    });
    it('writes no coverage without live activation or for a different scope (changed binding)', async () => {
        const a = await pendingAccount();
        expect(await acknowledge(a)).toBe(false);
        expect(await coverage(a)).toBe(0);
        await activate();
        expect(await acknowledge(a, 'e'.repeat(64))).toBe(false);
        expect(await coverage(a)).toBe(0);
    });
});

describe('completion under general activation', () => {
    async function claimed() {
        await activate(); const a = await pendingAccount();
        expect(await acknowledge(a)).toBe(true);
        const c = await claim(a); expect(c?.executionId).toBeTruthy();
        return { a, exec: c!.executionId as string };
    }
    it('completes a never-billed account end to end and stays active for the next request', async () => {
        const { a, exec } = await claimed();
        for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
            expect((await stage(a, exec, 'begin', key))?.phase).toBe('dispatch');
            if (key === 'retain_trial') await owner(`SELECT preserve_account_trial_email('${a.user}');`);
            if (key === 'delete_auth') await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
            expect((await stage(a, exec, 'finish', key))?.phase).toBe('completed');
        }
        expect((await complete(a, exec))?.phase).toBe('completed');
        expect(await coverage(a)).toBe(0);
        expect(await config()).toEqual([{ enabled: true, scope_digest: scope }]);
    });
    it('owner reconciliation completes an interrupted request from database evidence; the owner then reads completed', async () => {
        const { a, exec } = await claimed();
        for (const key of ['retain_trial', 'remove_storage']) {
            expect((await stage(a, exec, 'begin', key))?.phase).toBe('dispatch');
            if (key === 'retain_trial') await owner(`SELECT preserve_account_trial_email('${a.user}');`);
            expect((await stage(a, exec, 'finish', key))?.phase).toBe('completed');
        }
        expect((await stage(a, exec, 'begin', 'delete_auth'))?.phase).toBe('dispatch');
        // The Auth delete landed, its reply was lost, the worker vanished, and deletion was switched off.
        await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
        await rows("UPDATE account_completion_executions SET expires_at=now()-interval '1 second' WHERE execution_id=$1", [exec]);
        expect((await deactivate()).outcome).toBe('deactivated');
        const status = async () => (await one('SELECT read_account_completion_status_v1($1,$2,$3)', [a.request, a.status, scope], 'service_role') as Record<string, unknown> | null)?.outcome;
        expect(await status()).toBe('verification_pending');
        const d = await drain();
        const reconcile = () => one('SELECT reconcile_interrupted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)',
            [exec, scope, d.id, d.generation, BINDING, quote(CONTEXT)], 'closure_owner');
        await expect(rows('SELECT reconcile_interrupted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)',
            [exec, scope, d.id, d.generation, BINDING, quote(CONTEXT)], 'service_role')).rejects.toThrow(/permission denied/);
        expect(await reconcile()).toEqual({ outcome: 'completed', requestId: a.request });
        expect(await status()).toBe('completed');
        // Negative control: without a confirmed general activation for this scope, the finished request is not readable.
        const confirmed = await rows<{ activation_id: string; confirmed_at: string }>(
            'SELECT activation_id,confirmed_at FROM account_completion_activations WHERE scope_digest=$1 AND confirmed_at IS NOT NULL', [scope]);
        await rows('ALTER TABLE account_completion_activations DISABLE TRIGGER USER');
        await rows('UPDATE account_completion_activations SET confirmed_at=NULL WHERE scope_digest=$1', [scope]);
        expect(await status()).toBeUndefined();
        for (const r of confirmed) await rows('UPDATE account_completion_activations SET confirmed_at=$2 WHERE activation_id=$1', [r.activation_id, r.confirmed_at]);
        await rows('ALTER TABLE account_completion_activations ENABLE TRIGGER USER');
        expect(await status()).toBe('completed');
        expect(await coverage(a)).toBe(0);
        expect(await reconcile()).toEqual({ outcome: 'refused', reason: 'not_interrupted' });
    });
    describe('release of an interrupted completion that never began a stage', () => {
        const expire = (exec: string) => rows("UPDATE account_completion_executions SET expires_at=now()-interval '1 second' WHERE execution_id=$1", [exec]);
        const release = async (exec: string, sc = scope, role = 'closure_owner') => {
            const d = await drain();
            return one('SELECT release_unstarted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)',
                [exec, sc, d.id, d.generation, BINDING, quote(CONTEXT)], role) as Promise<Record<string, unknown>>;
        };
        const state = async (a: Account) => ({
            executions: await one('SELECT count(*)::int FROM account_completion_executions WHERE user_id=$1', [a.user]),
            attempt: await one('SELECT phase FROM account_closure_attempts WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
            fence: await one('SELECT phase FROM account_billing_fences WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
            stages: await one('SELECT count(*)::int FROM account_completion_stages s JOIN account_completion_executions e USING(execution_id) WHERE e.user_id=$1', [a.user]),
            coverage: await coverage(a),
        });
        const HELD = { executions: 1, attempt: 'processing', fence: 'closing', stages: 0, coverage: 1 };

        it('undoes exactly the claim, keeps the account fenced, and the same request then completes once', async () => {
            const { a, exec } = await claimed();
            await expire(exec);
            // Before the release the request is stuck: no second claim, and reconciliation cannot finish what never began.
            expect(await claim(a)).toBeNull();
            expect(await state(a)).toEqual(HELD);
            expect(await release(exec)).toEqual({ outcome: 'released', requestId: a.request });
            expect(await state(a)).toEqual({ executions: 0, attempt: 'pending', fence: 'pending', stages: 0, coverage: 1 });
            // A stale worker holding the released grant can begin, finish and complete nothing.
            for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
                expect(await stage(a, exec, 'begin', key)).toBeNull();
                expect(await stage(a, exec, 'finish', key)).toBeNull();
            }
            expect(await complete(a, exec)).toBeNull();
            expect(await state(a)).toEqual({ executions: 0, attempt: 'pending', fence: 'pending', stages: 0, coverage: 1 });
            // The second release finds nothing to release.
            expect(await release(exec)).toEqual({ outcome: 'refused', reason: 'execution_unknown' });
            // The owner's ordinary request claims afresh under a new execution and completes once.
            const again = await claim(a);
            expect(again?.executionId).toBeTruthy(); expect(again?.executionId).not.toBe(exec);
            const next = again!.executionId as string;
            for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
                expect((await stage(a, next, 'begin', key))?.phase).toBe('dispatch');
                if (key === 'retain_trial') await owner(`SELECT preserve_account_trial_email('${a.user}');`);
                if (key === 'delete_auth') await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
                expect((await stage(a, next, 'finish', key))?.phase).toBe('completed');
            }
            expect((await complete(a, next))?.phase).toBe('completed');
            expect(await coverage(a)).toBe(0);
        });
        it('refuses a live execution: the worker still owns its window', async () => {
            const { a, exec } = await claimed();
            expect(await release(exec)).toEqual({ outcome: 'refused', reason: 'execution_live' });
            expect(await state(a)).toEqual(HELD);
            // Control: the same execution is released once its window has expired.
            await expire(exec);
            expect((await release(exec)).outcome).toBe('released');
        });
        const finishAs = (a: Account, exec: string, outcome: 'completed' | 'unknown') => one('SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)',
            [a.user, a.request, exec, scope, 'retain_trial', outcome], 'service_role') as Promise<{ phase: string } | null>;
        it.each<[string, (a: Account, exec: string) => Promise<unknown>]>([
            ['started', async () => 'started'],
            ['unknown', async (a, exec) => (await finishAs(a, exec, 'unknown'))?.phase],
            ['completed', async (a, exec) => { await owner(`SELECT preserve_account_trial_email('${a.user}');`); return (await finishAs(a, exec, 'completed'))?.phase; }],
        ])('refuses once a stage is recorded as %s: that request belongs to reconciliation', async (phase, advance) => {
            const { a, exec } = await claimed();
            expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
            expect(await advance(a, exec)).toBe(phase);
            expect(await one('SELECT phase FROM account_completion_stages WHERE execution_id=$1', [exec])).toBe(phase);
            await expire(exec);
            expect(await release(exec)).toEqual({ outcome: 'refused', reason: 'stage_recorded' });
            expect(await state(a)).toEqual({ ...HELD, stages: 1 });
        });
        it.each<[string, (a: Account) => Promise<unknown>]>([
            ['the fence is not closing', a => rows("UPDATE account_billing_fences SET phase='pending' WHERE user_id=$1", [a.user])],
            ['the attempt is not processing', a => rows("UPDATE account_closure_attempts SET phase='pending' WHERE user_id=$1", [a.user])],
            ['the coverage is consumed', a => rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE user_id=$1', [a.user])],
            ['the coverage is not from general activation', a => rows("UPDATE account_completion_coverage SET legacy_producer_evidence='qualification' WHERE user_id=$1", [a.user])],
            ['a billing link appeared', a => rows("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [a.user])],
        ])('refuses when %s, and leaves the execution in place', async (_name, breakIt) => {
            const { a, exec } = await claimed();
            await expire(exec);
            await breakIt(a);
            expect(await release(exec)).toEqual({ outcome: 'refused', reason: 'not_general_never_billed' });
            expect(await one('SELECT count(*)::int FROM account_completion_executions WHERE execution_id=$1', [exec])).toBe(1);
        });
        it('refuses without current drain authority and changes nothing', async () => {
            const { a, exec } = await claimed();
            await expire(exec);
            const d = await drain();
            expect(await one('SELECT release_unstarted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)',
                [exec, scope, d.id, Number(d.generation) + 1, BINDING, quote(CONTEXT)], 'closure_owner'))
                .toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
            expect(await state(a)).toEqual(HELD);
        });
    });
    it('refuses every irreversible step if a billing link appears after acknowledgement', async () => {
        const { a, exec } = await claimed();
        await rows("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [a.user]);
        expect(await stage(a, exec, 'begin', 'retain_trial')).toBeNull();
        await rows('DELETE FROM account_checkout_operations WHERE user_id=$1', [a.user]);
        expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
    });
    it('refuses every irreversible step after deactivation (lost activation)', async () => {
        const { a, exec } = await claimed();
        await deactivate();
        expect(await stage(a, exec, 'begin', 'retain_trial')).toBeNull();
    });
});

describe('payments and deletion are mutually exclusive', () => {
    it('checkout admission refuses while deletion is active and admits again after deactivation', async () => {
        const n = ++serial; const user = `a9230000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, `buyer-${n}@example.invalid`]);
        await activate();
        await expect(rows('SELECT begin_account_checkout($1)', [user], 'service_role')).rejects.toThrow('payments unavailable while account deletion is active');
        expect(await one('SELECT count(*)::int FROM account_checkout_operations WHERE user_id=$1', [user])).toBe(0);
        await deactivate();
        expect(await checkout(user)).toBeTruthy();
    });
});
