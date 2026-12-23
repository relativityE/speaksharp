// @vitest-environment node
// Never-billed account deletion (20261222160000): owner-only general activation, coverage written server-side at the
// owner's status acknowledgement for never-billed accounts only, never-billed re-read at every irreversible step, and
// mutual exclusion with checkout admission. Executes the actual migration chain in PostgreSQL WASM; every gate has a
// negative control.
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { completionBootstrap } from './account-completion-fixture.mjs';
import { t2CatalogQuery } from '../../scripts/lib/t2MigrationPostflight.mjs';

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
// Native SQL evidence witness: the exact candidate and postflight bytes this file executes, unchanged across the run.
const POSTFLIGHT = 'scripts/never-billed-deletion-db-postflight.sql';
const fileSha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const consumedBefore = [CANDIDATE, POSTFLIGHT].map(file => ({ file, sha256: fileSha(file) }));
afterAll(async () => {
    await db?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
        bindingSha256: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
        consumer: 'tests/db/account-completion-never-billed.integration.test.ts',
        consumed: consumedBefore.map(item => ({ ...item, beforeSha256: item.sha256, afterSha256: fileSha(item.file) })) }));
});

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
            // Negative control: superseded history opened to an API role, then left mutable.
            await d.exec('GRANT SELECT ON public.account_completion_superseded_stages TO service_role');
            await expect(d.exec(postflight)).rejects.toThrow('superseded history is not closed to the API roles: public.account_completion_superseded_stages');
            await d.exec('REVOKE SELECT ON public.account_completion_superseded_stages FROM service_role');
            await d.exec('SET ROLE closure_owner; ALTER TABLE public.account_completion_superseded_executions DISABLE TRIGGER account_completion_superseded_executions_immutable; RESET ROLE;');
            await expect(d.exec(postflight)).rejects.toThrow('superseded history is not immutable: public.account_completion_superseded_executions');
            await d.exec('SET ROLE closure_owner; ALTER TABLE public.account_completion_superseded_executions ENABLE TRIGGER account_completion_superseded_executions_immutable; RESET ROLE;');
            // Negative control: a replaced stage-begin routine.
            await d.exec(`SET ROLE closure_owner; CREATE OR REPLACE FUNCTION public.begin_account_completion_stage_v1(p_user_id uuid,p_request_id uuid,p_execution_id uuid,p_scope_digest text,p_key text)
                RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $f$ SELECT NULL::jsonb $f$; RESET ROLE;`);
            await expect(d.exec(postflight)).rejects.toThrow('never-billed routine differs: public.begin_account_completion_stage_v1');
            const begin = readFileSync(CANDIDATE, 'utf8');
            const from = begin.indexOf('CREATE OR REPLACE FUNCTION public.begin_account_completion_stage_v1');
            await d.exec(`SET ROLE closure_owner; ${begin.slice(from, begin.indexOf('END $$;', from) + 7)} RESET ROLE;`);
            await d.exec(postflight);
            // Negative control: deletion switched on.
            await d.exec(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
            await expect(d.exec(postflight)).rejects.toThrow('deletion is not dormant after apply');
        } finally { await d.close(); }
    }, 60_000);
    it('the pre-enable and active postflights are the install postflight with only the state assertion changed, each with drift controls', async () => {
        const { buildActivePostflightSql, buildPreEnablePostflightSql } = await import('../../scripts/lib/accountCompletionActivePostflight.mjs');
        const install = readFileSync('scripts/never-billed-deletion-db-postflight.sql', 'utf8');
        // Same pins by construction: every routine row of the install postflight is carried into both variants.
        const pins = install.match(/\('public\.[^\n]+\)/g) ?? [];
        expect(pins.length).toBeGreaterThan(15);
        const OTHER_SCOPE = 'e'.repeat(64);
        for (const sql of [buildPreEnablePostflightSql(), buildActivePostflightSql({ activationId: '11111111-1111-4111-8111-111111111111', scopeDigest: scope })])
            for (const pin of pins) expect(sql).toContain(pin);
        expect(() => buildActivePostflightSql({ activationId: "x'; DROP TABLE t; --", scopeDigest: scope })).toThrow('ACCOUNT_COMPLETION_POSTFLIGHT_INPUT_INVALID');
        expect(() => buildActivePostflightSql({ activationId: '11111111-1111-4111-8111-111111111111', scopeDigest: 'SCOPE' })).toThrow('ACCOUNT_COMPLETION_POSTFLIGHT_INPUT_INVALID');
        expect(() => buildPreEnablePostflightSql(install.replace('deletion is not dormant after apply', 'reworded'))).toThrow('ACCOUNT_COMPLETION_POSTFLIGHT_SOURCE_CHANGED');
        await db.exec("CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY); INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222160000') ON CONFLICT DO NOTHING;");
        const pre = buildPreEnablePostflightSql();
        // Pre-enable: closed activation history from earlier cases is fine; an open proposal is not.
        await db.exec(pre);
        const p = await propose();
        await expect(db.exec(pre)).rejects.toThrow('deletion is not dormant before enable');
        // An unconfirmed proposal past its window can never be confirmed, so it does not block the next enable.
        await rows("UPDATE account_completion_activations SET proposed_at=now()-interval '20 minutes',confirm_by=now()-interval '11 minutes' WHERE activation_id=$1", [p.activationId]);
        await db.exec(pre);
        await rows("UPDATE account_completion_activations SET proposed_at=clock_timestamp(),confirm_by=clock_timestamp()+interval '9 minutes' WHERE activation_id=$1", [p.activationId]);
        await expect(db.exec(pre)).rejects.toThrow('deletion is not dormant before enable');
        const active = (id: unknown, s = scope) => buildActivePostflightSql({ activationId: String(id), scopeDigest: s });
        // Active: a proposal alone is not active.
        await expect(db.exec(active(p.activationId))).rejects.toThrow('deletion is not enabled for the expected scope');
        expect((await confirm(p.activationId)).outcome).toBe('activated');
        await db.exec(active(p.activationId));
        await expect(db.exec(pre)).rejects.toThrow('deletion is not dormant before enable');
        // Drift controls: another scope, another activation id, a widened grant, an open qualification grant.
        await expect(db.exec(active(p.activationId, OTHER_SCOPE))).rejects.toThrow('deletion is not enabled for the expected scope');
        await expect(db.exec(active('22222222-2222-4222-8222-222222222222'))).rejects.toThrow('the expected activation is not the one confirmed open activation');
        await db.exec('GRANT EXECUTE ON FUNCTION public.deactivate_account_completion_activation_v1(text,uuid) TO service_role');
        await expect(db.exec(active(p.activationId))).rejects.toThrow('never-billed routine grants differ: public.deactivate_account_completion_activation_v1');
        await db.exec('REVOKE EXECUTE ON FUNCTION public.deactivate_account_completion_activation_v1(text,uuid) FROM service_role');
        await db.exec(active(p.activationId));
        // Enabled configuration whose activation was closed behind its back is not active.
        await rows('UPDATE account_completion_activations SET deactivated_at=now(),deactivation_ref=$1 WHERE activation_id=$2', [REL, p.activationId]);
        await expect(db.exec(active(p.activationId))).rejects.toThrow('the expected activation is not the one confirmed open activation');
    }, 60_000);
    it('the release snapshot pins exactly the six inventoried functions this migration replaces; any drift changes a fingerprint', async () => {
        const source = readFileSync('scripts/lib/t2MigrationPostflight.mjs', 'utf8');
        const block = source.slice(source.indexOf('[NEVER_BILLED_DELETION_MIGRATION, {'));
        const pins = Object.fromEntries([...block.slice(0, block.indexOf('}],')).matchAll(/'(function:public\.[^']+)': '([0-9a-f]{32})'/g)].map(m => [m[1], m[2]]));
        const names = Object.keys(pins).map(key => key.slice('function:public.'.length).split('(')[0]).sort();
        expect(names).toEqual(['_account_completion_lock_v1', 'acknowledge_account_completion_status_v1', 'begin_account_checkout',
            'begin_account_completion_stage_v1', 'claim_account_pending_completion_v1', 'read_account_completion_status_v1']);
        const query = t2CatalogQuery({ functions: names, tables: ['no_such_table'], triggers: ['no_such_trigger'] });
        const snapshot = async (d: PGlite) => JSON.parse(Object.values((await d.query<Record<string, string>>(query.replace(/;\s*$/, ''))).rows[0])[0]) as Record<string, string>;
        const d = new PGlite();
        try {
            await applyChain(d);
            const before = await snapshot(d);
            await d.exec(candidate());
            const after = await snapshot(d);
            expect(after).toEqual(pins);
            // The migration really replaces each of the six: none keeps its pre-apply fingerprint.
            for (const key of Object.keys(pins)) expect(before[key]).not.toBe(after[key]);
            // Negative drift controls: a changed body, and a widened grant, each move the fingerprint off its pin.
            const begin = 'function:public.begin_account_completion_stage_v1(uuid, uuid, uuid, text, text)';
            const claimKey = 'function:public.claim_account_pending_completion_v1(uuid, uuid, text)';
            await d.exec('GRANT EXECUTE ON FUNCTION public.claim_account_pending_completion_v1(uuid,uuid,text) TO authenticated');
            await d.exec(`SET ROLE closure_owner; CREATE OR REPLACE FUNCTION public.begin_account_completion_stage_v1(p_user_id uuid,p_request_id uuid,p_execution_id uuid,p_scope_digest text,p_key text)
                RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN RETURN NULL; END $$; RESET ROLE;`);
            const drifted = await snapshot(d);
            expect(drifted[begin]).not.toBe(pins[begin]);
            expect(drifted[claimKey]).not.toBe(pins[claimKey]);
            expect(Object.keys(pins).filter(key => drifted[key] !== pins[key]).sort()).toEqual([begin, claimKey].sort());
        } finally { await d.close(); }
    }, 120_000);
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
    it('operation-scoped rollback closes exactly the named activation, enforced by the mutation itself', async () => {
        const exact = (id: unknown, rel = REL) => one('SELECT deactivate_account_completion_activation_v1($1,$2)', [rel, id]) as Promise<Record<string, unknown>>;
        const UNKNOWN = '99999999-9999-4999-8999-999999999999';
        expect(await exact(UNKNOWN, 'bad')).toEqual({ outcome: 'refused', reason: 'release_ref_invalid' });
        expect(await exact(null)).toEqual({ outcome: 'refused', reason: 'activation_invalid' });
        // An earlier operation's proposal expires; a later operation's activation goes live.
        const mine = await propose();
        await owner(`UPDATE account_completion_activations SET proposed_at=now()-interval '11 minutes',confirm_by=now()-interval '1 minute' WHERE activation_id='${mine.activationId}';`);
        const theirs = await activate();
        const live = await config(); expect(live).toEqual([{ enabled: true, scope_digest: scope }]);
        // The earlier operation's rollback names its own activation: nothing of the live one changes.
        expect(await exact(mine.activationId)).toEqual({ outcome: 'already_closed', activationId: mine.activationId });
        expect(await exact(UNKNOWN)).toEqual({ outcome: 'not_found' });
        expect(await config()).toEqual(live);
        expect(await one('SELECT count(*)::int FROM account_completion_activations WHERE activation_id=$1 AND deactivated_at IS NULL AND confirmed_at IS NOT NULL', [theirs.activationId])).toBe(1);
        expect(await one('SELECT deactivation_ref FROM account_completion_activations WHERE activation_id=$1', [mine.activationId])).toBe('expired');
        // Positive control: the live activation's own id switches deletion off, once.
        expect(await exact(theirs.activationId)).toEqual({ outcome: 'deactivated', activationId: theirs.activationId, wasConfirmed: true });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        expect(await exact(theirs.activationId)).toEqual({ outcome: 'already_closed', activationId: theirs.activationId });
        // An unconfirmed proposal closes without touching the (disabled) configuration.
        const p = await propose();
        expect(await exact(p.activationId)).toEqual({ outcome: 'deactivated', activationId: p.activationId, wasConfirmed: false });
        expect(await confirm(p.activationId)).toEqual({ outcome: 'refused', reason: 'not_confirmable' });
        expect(await config()).toEqual([{ enabled: false, scope_digest: null }]);
        for (const role of ['service_role', 'authenticated', 'anon'])
            await expect(rows('SELECT deactivate_account_completion_activation_v1($1,$2)', [REL, UNKNOWN], role)).rejects.toThrow(/permission denied/);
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
    it('owner reconciliation recognizes an Auth delete whose reply was lost (stage unknown); with the identity still present it holds', async () => {
        const reconcile = async (exec: string) => { const d = await drain();
            return one('SELECT reconcile_interrupted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)', [exec, scope, d.id, d.generation, BINDING, quote(CONTEXT)], 'closure_owner'); };
        const toUnknownAuthDelete = async (deleted: boolean) => {
            const { a, exec } = await claimed();
            for (const key of ['retain_trial', 'remove_storage']) {
                expect((await stage(a, exec, 'begin', key))?.phase).toBe('dispatch');
                if (key === 'retain_trial') await owner(`SELECT preserve_account_trial_email('${a.user}');`);
                expect((await stage(a, exec, 'finish', key))?.phase).toBe('completed');
            }
            expect((await stage(a, exec, 'begin', 'delete_auth'))?.phase).toBe('dispatch');
            if (deleted) await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
            // The worker recorded that it could not read the outcome, then vanished; deletion was switched off.
            expect((await one('SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)', [a.user, a.request, exec, scope, 'delete_auth', 'unknown'], 'service_role') as { phase: string } | null)?.phase).toBe('unknown');
            // The worker itself can never complete on an unknown outcome, whether or not the identity is gone.
            expect(await complete(a, exec)).toBeNull();
            await rows("UPDATE account_completion_executions SET expires_at=now()-interval '1 second' WHERE execution_id=$1", [exec]);
            expect((await deactivate()).outcome).toBe('deactivated');
            return { a, exec };
        };
        // Negative control: the identity is still there, so the unknown outcome is not treated as deleted.
        const kept = await toUnknownAuthDelete(false);
        expect(await reconcile(kept.exec)).toEqual({ outcome: 'held', reason: 'stage_unverified', stage: 'delete_auth' });
        expect(await coverage(kept.a)).toBe(1);
        await rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE consumed_at IS NULL');
        const gone = await toUnknownAuthDelete(true);
        expect(await reconcile(gone.exec)).toEqual({ outcome: 'completed', requestId: gone.a.request });
        expect(await coverage(gone.a)).toBe(0);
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
            // The claim is superseded, not erased: its record remains, request-bound, with no stage.
            expect(await rows('SELECT execution_id,reason FROM account_completion_superseded_executions WHERE request_id=$1', [a.request]))
                .toEqual([{ execution_id: exec, reason: 'unstarted' }]);
            expect(await one('SELECT count(*)::int FROM account_completion_superseded_stages WHERE execution_id=$1', [exec])).toBe(0);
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
        ])('refuses once a stage is recorded as %s: that request belongs to resume or reconciliation', async (phase, advance) => {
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
    describe('resume of an interrupted completion between stages', () => {
        const expire = (exec: string) => rows("UPDATE account_completion_executions SET expires_at=now()-interval '1 second' WHERE execution_id=$1", [exec]);
        const recover = async (fn: 'resume_interrupted' | 'release_unstarted', exec: string, sc = scope, role = 'closure_owner') => {
            const d = await drain();
            return one(`SELECT ${fn}_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)`,
                [exec, sc, d.id, d.generation, BINDING, quote(CONTEXT)], role) as Promise<Record<string, unknown>>;
        };
        const resume = (exec: string, sc = scope, role = 'closure_owner') => recover('resume_interrupted', exec, sc, role);
        const finishAs = (a: Account, exec: string, key: string, outcome: 'completed' | 'unknown') => one('SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)',
            [a.user, a.request, exec, scope, key, outcome], 'service_role') as Promise<{ phase: string } | null>;
        const history = (a: Account) => rows<{ execution_id: string; reason: string; keys: string | null }>(
            `SELECT h.execution_id,h.reason,(SELECT string_agg(s.key||':'||s.phase,',' ORDER BY s.key) FROM account_completion_superseded_stages s
               WHERE s.execution_id=h.execution_id) AS keys
             FROM account_completion_superseded_executions h WHERE h.request_id=$1 ORDER BY h.superseded_at`, [a.request]);
        const state = async (a: Account) => ({
            executions: await one('SELECT count(*)::int FROM account_completion_executions WHERE user_id=$1', [a.user]),
            attempt: await one('SELECT phase FROM account_closure_attempts WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
            fence: await one('SELECT phase FROM account_billing_fences WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
            stages: await one("SELECT coalesce(string_agg(s.key||':'||s.phase,',' ORDER BY s.key),'') FROM account_completion_stages s JOIN account_completion_executions e USING(execution_id) WHERE e.user_id=$1", [a.user]),
            coverage: await coverage(a),
        });
        const PENDING = { executions: 0, attempt: 'pending', fence: 'pending', stages: '', coverage: 1 };
        const held = (stages: string) => ({ executions: 1, attempt: 'processing', fence: 'closing', stages, coverage: 1 });
        // The external effect each stage stands for, and a ledger of every dispatch granted for a request across all executions.
        const effects: Record<string, (a: Account) => Promise<unknown>> = {
            retain_trial: a => owner(`SELECT preserve_account_trial_email('${a.user}');`),
            remove_storage: async () => undefined,
            delete_auth: a => rows('DELETE FROM auth.users WHERE id=$1', [a.user]),
        };
        const dispatched = new Map<string, Record<string, number>>();
        const run = async (a: Account, exec: string, key: string) => {
            const phase = (await stage(a, exec, 'begin', key))?.phase;
            const counts = dispatched.get(a.request) ?? {}; dispatched.set(a.request, counts);
            const granted = phase === 'dispatch';
            counts[key] = (counts[key] ?? 0) + Number(granted);
            const finished = granted ? (await effects[key](a), (await finishAs(a, exec, key, 'completed'))?.phase) : null;
            return { phase, finished };
        };
        const reclaim = async (a: Account, previous: string) => {
            const c = await claim(a);
            expect(c?.executionId).toBeTruthy(); expect(c?.executionId).not.toBe(previous);
            return c!.executionId as string;
        };
        const interruptedAfter = async (keys: string[]) => {
            const { a, exec } = await claimed();
            for (const key of keys) expect(await run(a, exec, key)).toEqual({ phase: 'dispatch', finished: 'completed' });
            await expire(exec);
            return { a, exec };
        };

        it('carries the completed stage, dispatches only what never began, and completes once', async () => {
            const { a, exec } = await interruptedAfter(['retain_trial']);
            // Before the resume the request is stuck: no claim, release refuses, reconciliation cannot begin a stage.
            expect(await claim(a)).toBeNull();
            expect(await recover('release_unstarted', exec)).toEqual({ outcome: 'refused', reason: 'stage_recorded' });
            expect(await state(a)).toEqual(held('retain_trial:completed'));
            expect(await resume(exec)).toEqual({ outcome: 'resumed', requestId: a.request });
            expect(await state(a)).toEqual(PENDING);
            expect(await history(a)).toEqual([{ execution_id: exec, reason: 'resumed', keys: 'retain_trial:completed' }]);
            // A stale worker holding the superseded grant can begin, finish and complete nothing.
            for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
                expect(await stage(a, exec, 'begin', key)).toBeNull();
                expect(await finishAs(a, exec, key, 'completed')).toBeNull();
                expect(await finishAs(a, exec, key, 'unknown')).toBeNull();
            }
            expect(await complete(a, exec)).toBeNull();
            expect(await state(a)).toEqual(PENDING);
            expect(await resume(exec)).toEqual({ outcome: 'refused', reason: 'execution_unknown' });
            const next = await reclaim(a, exec);
            expect(await run(a, next, 'retain_trial')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, next, 'remove_storage')).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect(await run(a, next, 'delete_auth')).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect((await complete(a, next))?.phase).toBe('completed');
            expect(dispatched.get(a.request)).toEqual({ retain_trial: 1, remove_storage: 1, delete_auth: 1 });
            expect(await coverage(a)).toBe(0);
        });
        it('repeated interruptions never dispatch a stage twice: resume, resume, release, then complete', async () => {
            const { a, exec: first } = await interruptedAfter(['retain_trial']);
            expect((await resume(first)).outcome).toBe('resumed');
            const second = await reclaim(a, first);
            expect(await run(a, second, 'retain_trial')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, second, 'remove_storage')).toEqual({ phase: 'dispatch', finished: 'completed' });
            await expire(second);
            expect((await resume(second)).outcome).toBe('resumed');
            // Third execution is interrupted before any step: nothing is on it, so it is released, and the carried history stands.
            const third = await reclaim(a, second);
            await expire(third);
            expect(await resume(third)).toEqual({ outcome: 'refused', reason: 'stage_not_recorded' });
            expect((await recover('release_unstarted', third)).outcome).toBe('released');
            expect(await history(a)).toEqual([
                { execution_id: first, reason: 'resumed', keys: 'retain_trial:completed' },
                { execution_id: second, reason: 'resumed', keys: 'remove_storage:completed,retain_trial:completed' },
                { execution_id: third, reason: 'unstarted', keys: null },
            ]);
            const fourth = await reclaim(a, third);
            // Every superseded grant is dead.
            for (const stale of [first, second, third]) expect(await stage(a, stale, 'begin', 'delete_auth')).toBeNull();
            expect(await run(a, fourth, 'retain_trial')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, fourth, 'remove_storage')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, fourth, 'delete_auth')).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect((await complete(a, fourth))?.phase).toBe('completed');
            expect(dispatched.get(a.request)).toEqual({ retain_trial: 1, remove_storage: 1, delete_auth: 1 });
        });
        it.each<[string, string, (a: Account, exec: string) => Promise<unknown>]>([
            ['started', 'retain_trial', async () => 'started'],
            ['unknown', 'retain_trial', async (a, exec) => (await finishAs(a, exec, 'retain_trial', 'unknown'))?.phase],
            ['started', 'delete_auth', async () => 'started'],
        ])('holds a %s %s: an effect without a completed receipt is never carried or replayed', async (phase, key, advance) => {
            const before = key === 'delete_auth' ? ['retain_trial', 'remove_storage'] : [];
            const { a, exec } = await claimed();
            for (const k of before) expect(await run(a, exec, k)).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect((await stage(a, exec, 'begin', key))?.phase).toBe('dispatch');
            expect(await advance(a, exec)).toBe(phase);
            await expire(exec);
            const stages = [...before.map(k => `${k}:completed`), `${key}:${phase}`].sort().join(',');
            expect(await resume(exec)).toEqual({ outcome: 'held', reason: 'stage_unverified', stage: key });
            expect(await state(a)).toEqual(held(stages));
            expect(await history(a)).toEqual([]);
        });
        it('holds a late completion: the effect lands after expiry, the stale finish is refused, the stage stays started', async () => {
            const { a, exec } = await claimed();
            expect((await stage(a, exec, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
            await expire(exec);
            await effects.retain_trial(a);
            expect(await finishAs(a, exec, 'retain_trial', 'completed')).toBeNull();
            // The state now looks done, but no completed receipt exists for it: held.
            expect(await resume(exec)).toEqual({ outcome: 'held', reason: 'stage_unverified', stage: 'retain_trial' });
            expect(await state(a)).toEqual(held('retain_trial:started'));
        });
        it('holds a completed receipt whose state no longer verifies (control: restored state resumes)', async () => {
            const { a, exec } = await interruptedAfter(['retain_trial', 'remove_storage']);
            await rows("INSERT INTO storage.objects VALUES('audio',$1,$2)", [`${a.user}/late.webm`, a.user]);
            expect(await resume(exec)).toEqual({ outcome: 'held', reason: 'stage_unverified', stage: 'remove_storage' });
            expect(await state(a)).toEqual(held('remove_storage:completed,retain_trial:completed'));
            await rows('DELETE FROM storage.objects WHERE owner_id=$1', [a.user]);
            const kept = await rows('SELECT * FROM trial_entitlements WHERE email=$1', [a.email]);
            expect(kept).toHaveLength(1);
            await rows('DELETE FROM trial_entitlements WHERE email=$1', [a.email]);
            expect(await resume(exec)).toEqual({ outcome: 'held', reason: 'stage_unverified', stage: 'retain_trial' });
            await effects.retain_trial(a);
            expect((await resume(exec)).outcome).toBe('resumed');
        });
        it('rechecks carried evidence at claim and before every later step: lost evidence dispatches nothing', async () => {
            const { a, exec } = await interruptedAfter(['retain_trial', 'remove_storage']);
            expect((await resume(exec)).outcome).toBe('resumed');
            const object = () => rows("INSERT INTO storage.objects VALUES('audio',$1,$2)", [`${a.user}/late.webm`, a.user]);
            const clear = () => rows('DELETE FROM storage.objects WHERE owner_id=$1', [a.user]);
            // At claim: no execution is issued.
            await object();
            expect(await claim(a)).toEqual({ outcome: 'pending' });
            expect(await state(a)).toEqual(PENDING);
            await clear();
            const next = await reclaim(a, exec);
            expect(await run(a, next, 'retain_trial')).toEqual({ phase: 'carried', finished: null });
            // Before the irreversible step: neither the carried stage nor the Auth delete is granted.
            await object();
            expect(await stage(a, next, 'begin', 'remove_storage')).toBeNull();
            expect(await stage(a, next, 'begin', 'delete_auth')).toBeNull();
            expect(await state(a)).toEqual(held('retain_trial:completed'));
            expect(await one('SELECT count(*)::int FROM auth.users WHERE id=$1', [a.user])).toBe(1);
            // Control: with the evidence back, the same execution proceeds.
            await clear();
            expect(await run(a, next, 'remove_storage')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, next, 'delete_auth')).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect((await complete(a, next))?.phase).toBe('completed');
            expect(dispatched.get(a.request)).toEqual({ retain_trial: 1, remove_storage: 1, delete_auth: 1 });
        });
        it('treats unreadable evidence as held at resume, at claim and at a stage step, never as absence', async () => {
            const { a, exec } = await interruptedAfter(['retain_trial', 'remove_storage']);
            const original = await one("SELECT pg_get_functiondef('public.list_account_closure_storage(uuid)'::regprocedure)") as string;
            const unreadable = () => owner(`CREATE OR REPLACE FUNCTION public.list_account_closure_storage(p_user_id uuid)
                RETURNS TABLE(bucket_id text, name text) LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
                BEGIN RAISE EXCEPTION 'storage listing unavailable'; END $f$;`);
            const readable = () => owner(`${original};`);
            const outcomes: unknown[] = [];
            await unreadable();
            outcomes.push(await resume(exec).finally(readable));
            expect((await resume(exec)).outcome).toBe('resumed');
            await unreadable();
            outcomes.push(await claim(a).finally(readable));
            const next = await reclaim(a, exec);
            await unreadable();
            outcomes.push(await stage(a, next, 'begin', 'retain_trial').finally(readable));
            expect(outcomes).toEqual([
                { outcome: 'held', reason: 'stage_unverified', stage: 'remove_storage' }, { outcome: 'pending' }, null]);
            expect(await state(a)).toEqual(held(''));
            // Control: readable again, the same execution carries and finishes.
            expect(await run(a, next, 'retain_trial')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, next, 'remove_storage')).toEqual({ phase: 'carried', finished: null });
            expect(await run(a, next, 'delete_auth')).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect((await complete(a, next))?.phase).toBe('completed');
        });
        it('refuses a live execution, a wrong scope, an unknown id and every API role', async () => {
            const { a, exec } = await claimed();
            expect(await run(a, exec, 'retain_trial')).toEqual({ phase: 'dispatch', finished: 'completed' });
            expect(await resume(exec)).toEqual({ outcome: 'refused', reason: 'execution_live' });
            await expire(exec);
            expect(await resume(exec, 'e'.repeat(64))).toEqual({ outcome: 'refused', reason: 'execution_unknown' });
            expect(await resume(exec, 'not-a-digest')).toEqual({ outcome: 'refused', reason: 'input_invalid' });
            expect(await resume('00000000-0000-4000-8000-000000000000')).toEqual({ outcome: 'refused', reason: 'execution_unknown' });
            for (const role of ['service_role', 'authenticated', 'anon']) await expect(resume(exec, scope, role)).rejects.toThrow(/permission denied/);
            const d = await drain();
            expect(await one('SELECT resume_interrupted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)',
                [exec, scope, d.id, Number(d.generation) + 1, BINDING, quote(CONTEXT)], 'closure_owner'))
                .toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
            expect(await state(a)).toEqual(held('retain_trial:completed'));
            expect(await history(a)).toEqual([]);
        });
        it.each<[string, (a: Account) => Promise<unknown>]>([
            ['the fence is not closing', a => rows("UPDATE account_billing_fences SET phase='pending' WHERE user_id=$1", [a.user])],
            ['the attempt is not processing', a => rows("UPDATE account_closure_attempts SET phase='pending' WHERE user_id=$1", [a.user])],
            ['the coverage is consumed', a => rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE user_id=$1', [a.user])],
            ['the coverage is not from general activation', a => rows("UPDATE account_completion_coverage SET legacy_producer_evidence='qualification' WHERE user_id=$1", [a.user])],
            ['a billing link appeared', a => rows("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [a.user])],
        ])('refuses when %s, and leaves the execution and its stages in place', async (_name, breakIt) => {
            const { a, exec } = await interruptedAfter(['retain_trial']);
            await breakIt(a);
            expect(await resume(exec)).toEqual({ outcome: 'refused', reason: 'not_general_never_billed' });
            expect(await one('SELECT count(*)::int FROM account_completion_stages WHERE execution_id=$1', [exec])).toBe(1);
            expect(await history(a)).toEqual([]);
        });
        it('history keeps the superseded execution\'s own scope, and history from any other scope is never carried (claim and stage hold)', async () => {
            const { a, exec } = await interruptedAfter(['retain_trial']);
            expect((await resume(exec)).outcome).toBe('resumed');
            expect(await rows('SELECT scope_digest FROM account_completion_superseded_executions WHERE request_id=$1', [a.request])).toEqual([{ scope_digest: scope }]);
            const foreign = 'a9229999-0000-4000-8000-000000000001';
            const addForeign = () => rows("INSERT INTO account_completion_superseded_executions(execution_id,request_id,scope_digest,expires_at,reason) VALUES($1,$2,$3,now(),'resumed')",
                [foreign, a.request, 'f'.repeat(64)]);
            const dropForeign = () => rows('DELETE FROM account_completion_superseded_executions WHERE execution_id=$1', [foreign]);
            // Claim: history under another scope holds the request pending; nothing is claimed.
            await addForeign();
            expect((await claim(a))?.executionId).toBeUndefined();
            expect(await state(a)).toEqual(PENDING);
            // Negative control: with only same-scope history the same request is claimed and its finished stage is carried.
            await dropForeign();
            const next = await reclaim(a, exec);
            // Stage: the same recheck runs before every later step of the new execution.
            await addForeign();
            expect(await stage(a, next, 'begin', 'retain_trial')).toBeNull();
            expect(await stage(a, next, 'begin', 'remove_storage')).toBeNull();
            await dropForeign();
            expect((await run(a, next, 'retain_trial')).phase).toBe('carried');
            expect((await run(a, next, 'remove_storage')).phase).toBe('dispatch');
            expect(dispatched.get(a.request)).toEqual({ retain_trial: 1, remove_storage: 1 });
        });
        it('history is request-bound, closed to the API roles, immutable, and leaves with the request', async () => {
            const { a, exec } = await interruptedAfter(['retain_trial']);
            expect((await resume(exec)).outcome).toBe('resumed');
            const columns = await rows<{ t: string; c: string }>(`SELECT table_name AS t,column_name AS c FROM information_schema.columns
                WHERE table_schema='public' AND table_name LIKE 'account_completion_superseded_%' ORDER BY 1,2`);
            expect(columns.map(x => `${x.t.replace('account_completion_superseded_', '')}.${x.c}`)).toEqual([
                'executions.execution_id', 'executions.expires_at', 'executions.reason', 'executions.request_id', 'executions.scope_digest',
                'executions.superseded_at', 'stages.execution_id', 'stages.key', 'stages.phase']);
            for (const table of ['account_completion_superseded_executions', 'account_completion_superseded_stages']) {
                for (const role of ['service_role', 'authenticated', 'anon']) await expect(rows(`SELECT 1 FROM ${table}`, [], role)).rejects.toThrow(/permission denied/);
            }
            await expect(rows("UPDATE account_completion_superseded_executions SET reason='unstarted' WHERE execution_id=$1", [exec])).rejects.toThrow(/immutable/);
            await expect(rows("UPDATE account_completion_superseded_stages SET key='remove_storage' WHERE execution_id=$1", [exec])).rejects.toThrow(/immutable/);
            // Only a completed retain_trial or remove_storage can be recorded as carried at all.
            await expect(rows("INSERT INTO account_completion_superseded_stages VALUES($1,'delete_auth','completed')", [exec])).rejects.toThrow(/check constraint/);
            await expect(rows("INSERT INTO account_completion_superseded_stages VALUES($1,'remove_storage','started')", [exec])).rejects.toThrow(/check constraint/);
            expect(await history(a)).toEqual([{ execution_id: exec, reason: 'resumed', keys: 'retain_trial:completed' }]);
            // Retention: history has exactly one owner, the closure attempt, and both links cascade; nothing else can keep it.
            expect(await rows(`SELECT c.conrelid::regclass::text AS t,c.confrelid::regclass::text AS f,c.confdeltype::text AS d FROM pg_constraint c
                WHERE c.contype='f' AND c.conrelid::regclass::text LIKE 'account_completion_superseded_%' ORDER BY 1`)).toEqual([
                { t: 'account_completion_superseded_executions', f: 'account_closure_attempts', d: 'c' },
                { t: 'account_completion_superseded_stages', f: 'account_completion_superseded_executions', d: 'c' }]);
            // The existing terminal sweep deletes the attempt; history cascades from it.
            await rows('DELETE FROM account_closure_attempts WHERE request_id=$1', [a.request]);
            expect(await history(a)).toEqual([]);
            expect(await one('SELECT count(*)::int FROM account_completion_superseded_stages WHERE execution_id=$1', [exec])).toBe(0);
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

describe('coverage left outstanding by a disable', () => {
    const retire = async (a: Account, o: { scope?: string; role?: string; drain?: Drain } = {}) => {
        const d = o.drain ?? await drain();
        return one('SELECT retire_disabled_account_completion_coverage_v1($1,$2,$3,$4,$5,$6::jsonb)',
            [a.request, o.scope ?? scope, d.id, d.generation, BINDING, quote(CONTEXT)], o.role ?? 'closure_owner') as Promise<Record<string, unknown>>;
    };
    const state = async (a: Account) => ({
        coverage: await one('SELECT count(*)::int FROM account_completion_coverage WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
        retired: await one('SELECT count(*)::int FROM account_completion_retired_coverage WHERE request_id=$1', [a.request]),
        capability: await one('SELECT count(*)::int FROM account_completion_status_capabilities WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
        attempt: await one('SELECT phase FROM account_closure_attempts WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
        fence: await one('SELECT phase FROM account_billing_fences WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
        token: await one('SELECT phase FROM account_closure_tokens WHERE user_id=$1 AND request_id=$2', [a.user, a.request]),
        identity: await one('SELECT count(*)::int FROM auth.users WHERE id=$1', [a.user]),
    });
    const STRANDED = { coverage: 1, retired: 0, capability: 1, attempt: 'pending', fence: 'pending', token: 'processing', identity: 1 };
    const RETIRED = { ...STRANDED, coverage: 0, retired: 1, capability: 0 };
    /** Acknowledged under a live activation, then deletion is disabled before anything is claimed. */
    async function stranded() {
        const activation = (await activate()).activationId as string; const a = await pendingAccount();
        expect(await acknowledge(a)).toBe(true);
        expect(await deactivate()).toMatchObject({ outcome: 'deactivated' });
        return { a, activation };
    }
    /** One changed fact inside a transaction that is rolled back, so the next control starts from the same stranded request. */
    async function withChange(change: string, args: unknown[], check: () => Promise<void>) {
        await db.exec('BEGIN');
        try { await rows(change, args); await check(); }
        catch (error) { throw new Error(`control failed: ${change.slice(0, 80)}: ${(error as Error).message}`); }
        finally { await db.exec('ROLLBACK'); }
    }

    it('reproduces the strand, then retires it: history kept, fence kept, and only a new acknowledgement can be claimed', async () => {
        const { a, activation } = await stranded();
        // The strand: every later proposal is refused, and the request cannot be claimed while deletion is off.
        expect(await propose()).toEqual({ outcome: 'refused', reason: 'coverage_active' });
        expect(await claim(a)).toBeNull();
        expect(await state(a)).toEqual(STRANDED);
        expect(await retire(a)).toEqual({ outcome: 'retired', requestId: a.request });
        expect(await state(a)).toEqual(RETIRED);
        expect(await rows('SELECT scope_digest,activation_id FROM account_completion_retired_coverage WHERE request_id=$1', [a.request]))
            .toEqual([{ scope_digest: scope, activation_id: activation }]);
        // History is immutable, and a second retirement finds nothing.
        await expect(rows('UPDATE account_completion_retired_coverage SET retired_at=now() WHERE request_id=$1', [a.request])).rejects.toThrow(/immutable/);
        expect(await retire(a)).toEqual({ outcome: 'refused', reason: 'coverage_unknown' });
        // Deletion can be enabled again. The old acknowledgement is not carried: nothing is claimable until the owner acknowledges anew.
        const next = (await activate()).activationId as string;
        expect(next).not.toBe(activation);
        expect(await claim(a)).toEqual({ outcome: 'pending' });
        expect(await state(a)).toEqual(RETIRED);
        expect(await acknowledge(a)).toBe(true);
        expect(await one('SELECT legacy_producer_evidence FROM account_completion_coverage WHERE user_id=$1 AND request_id=$2 AND consumed_at IS NULL', [a.user, a.request]))
            .toBe(`general-activation:${next}`);
        const c = await claim(a); expect(c?.executionId).toBeTruthy();
        for (const key of ['retain_trial', 'remove_storage', 'delete_auth']) {
            expect((await stage(a, c!.executionId as string, 'begin', key))?.phase).toBe('dispatch');
            if (key === 'delete_auth') await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
            expect((await stage(a, c!.executionId as string, 'finish', key))?.phase).toBe('completed');
        }
        expect((await complete(a, c!.executionId as string))?.phase).toBe('completed');
    });

    it('a released, retired request is claimable under a redeployed worker scope: unstarted history carries nothing and does not bind the old scope', async () => {
        const next = 'e'.repeat(64);
        await activate(); const a = await pendingAccount(); expect(await acknowledge(a)).toBe(true);
        const exec = (await claim(a))!.executionId as string;
        await deactivate();
        await rows("UPDATE account_completion_executions SET expires_at=now()-interval '1 second' WHERE execution_id=$1", [exec]);
        const d = await drain();
        expect(await one('SELECT release_unstarted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)', [exec, scope, d.id, d.generation, BINDING, quote(CONTEXT)], 'closure_owner'))
            .toEqual({ outcome: 'released', requestId: a.request });
        expect(await retire(a)).toEqual({ outcome: 'retired', requestId: a.request });
        expect(await rows('SELECT reason,scope_digest FROM account_completion_superseded_executions WHERE request_id=$1', [a.request])).toEqual([{ reason: 'unstarted', scope_digest: scope }]);
        // The worker is redeployed: a different scope is activated and the owner acknowledges under it.
        expect((await activateRaw({ scope: next })).outcome).toBe('activated');
        expect(await acknowledge(a, next)).toBe(true);
        const claimNext = () => one('SELECT claim_account_pending_completion_v1($1,$2,$3)', [a.user, a.request, next], 'service_role') as Promise<Record<string, unknown> | null>;
        // Negative control: history that carries a stage from the old scope still holds the claim.
        await db.exec('BEGIN');
        try {
            await rows('ALTER TABLE account_completion_superseded_executions DISABLE TRIGGER USER');
            await rows("UPDATE account_completion_superseded_executions SET reason='resumed' WHERE request_id=$1", [a.request]);
            expect(await claimNext()).toEqual({ outcome: 'pending' });
        } finally { await db.exec('ROLLBACK'); }
        expect((await claimNext())?.executionId).toBeTruthy();
    });

    it('is owner-only, needs deletion disabled with nothing open, the exact scope, and current drain authority', async () => {
        const activation = (await activate()).activationId as string; const a = await pendingAccount();
        expect(await acknowledge(a)).toBe(true);
        // While deletion is enabled the coverage is in use, not stranded.
        expect(await retire(a)).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' });
        expect(await deactivate()).toMatchObject({ outcome: 'deactivated' });
        for (const role of ['service_role', 'authenticated', 'anon']) await expect(retire(a, { role })).rejects.toThrow(/permission denied/);
        expect(await retire(a, { scope: 'e'.repeat(64) })).toEqual({ outcome: 'refused', reason: 'coverage_unknown' });
        expect(await retire(a, { scope: 'not-a-scope' })).toEqual({ outcome: 'refused', reason: 'input_invalid' });
        const stale = await drain();
        await rows('UPDATE account_closure_attestation_state SET generation=generation+1');
        expect(await retire(a, { drain: stale })).toEqual({ outcome: 'refused', reason: 'drain_authority_unavailable' });
        // An open proposal (unexpired, unconfirmed) is not "disabled".
        await withChange("UPDATE account_completion_activations SET deactivated_at=NULL,deactivation_ref=NULL,confirmed_at=NULL,confirm_by=clock_timestamp()+interval '5 minutes' WHERE activation_id=$1",
            [activation], async () => { expect(await retire(a)).toEqual({ outcome: 'refused', reason: 'completion_not_disabled' }); });
        expect(await state(a)).toEqual(STRANDED);
        // Control: with the same request and fresh authority it retires.
        expect(await retire(a)).toEqual({ outcome: 'retired', requestId: a.request });
    });

    it('holds unless every piece of request-bound evidence is present; each missing fact holds and changes nothing', async () => {
        const { a } = await stranded();
        const held = (reason: string) => async () => {
            expect(await retire(a)).toEqual({ outcome: 'held', reason });
            expect(await one('SELECT count(*)::int FROM account_completion_retired_coverage WHERE request_id=$1', [a.request])).toBe(0);
            expect(await coverage(a)).toBe(1);
        };
        await withChange("UPDATE account_billing_fences SET phase='closing' WHERE user_id=$1", [a.user], held('fence_not_pending'));
        await withChange("UPDATE account_closure_attempts SET phase='processing' WHERE user_id=$1", [a.user], held('request_not_pending'));
        await withChange("UPDATE account_closure_tokens SET phase='failed' WHERE user_id=$1", [a.user], held('request_unbound'));
        await withChange("UPDATE auth.users SET email='someone-else@example.invalid' WHERE id=$1", [a.user], held('identity_unverified'));
        await withChange("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [a.user], held('not_never_billed'));
        // Coverage that does not name a confirmed, ended activation of the same scope is not retired.
        await withChange("UPDATE account_completion_coverage SET legacy_producer_evidence='general-activation:'||gen_random_uuid()::text WHERE user_id=$1",
            [a.user], held('activation_unverified'));
        await withChange("UPDATE account_completion_coverage SET legacy_producer_evidence='qualification-grant' WHERE user_id=$1", [a.user],
            async () => { expect(await retire(a)).toEqual({ outcome: 'refused', reason: 'not_general_coverage' }); });
        // A failed evidence read is not absence.
        await withChange('ALTER TABLE account_billing_fences RENAME TO account_billing_fences_unreadable', [], held('evidence_unreadable'));
        // Control: untouched, the same request retires.
        expect(await retire(a)).toEqual({ outcome: 'retired', requestId: a.request });
    });

    it('a claimed request is held until its execution is released; one that recorded a stage stays an activation blocker', async () => {
        const release = async (exec: string) => { const d = await drain();
            return one('SELECT release_unstarted_account_completion_v1($1,$2,$3,$4,$5,$6::jsonb)', [exec, scope, d.id, d.generation, BINDING, quote(CONTEXT)], 'closure_owner'); };
        const expire = (exec: string) => rows("UPDATE account_completion_executions SET expires_at=now()-interval '1 second' WHERE execution_id=$1", [exec]);
        // Claimed, no stage, then disabled: retirement waits for the existing release, then proceeds.
        await activate(); const a = await pendingAccount(); expect(await acknowledge(a)).toBe(true);
        const exec = (await claim(a))!.executionId as string;
        await deactivate(); await expire(exec);
        expect(await retire(a)).toEqual({ outcome: 'held', reason: 'execution_present' });
        expect(await release(exec)).toEqual({ outcome: 'released', requestId: a.request });
        expect(await retire(a)).toEqual({ outcome: 'retired', requestId: a.request });
        // Claimed and a stage begun, then disabled: an effect may have started. Retirement holds, and re-enable stays refused.
        await activate(); const b = await pendingAccount(); expect(await acknowledge(b)).toBe(true);
        const started = (await claim(b))!.executionId as string;
        expect((await stage(b, started, 'begin', 'retain_trial'))?.phase).toBe('dispatch');
        await deactivate(); await expire(started);
        expect(await retire(b)).toEqual({ outcome: 'held', reason: 'execution_present' });
        expect(await release(started)).toEqual({ outcome: 'refused', reason: 'stage_recorded' });
        expect(await propose()).toEqual({ outcome: 'refused', reason: 'coverage_active' });
        // History that carries a completed stage holds too, even with no live execution.
        await withChange(`INSERT INTO account_completion_superseded_executions(execution_id,request_id,scope_digest,expires_at,reason)
              SELECT execution_id,request_id,scope_digest,expires_at,'resumed' FROM account_completion_executions WHERE execution_id=$1`, [started], async () => {
            await rows("INSERT INTO account_completion_superseded_stages(execution_id,key,phase) VALUES($1,'retain_trial','completed')", [started]);
            await rows('DELETE FROM account_completion_stages WHERE execution_id=$1', [started]);
            await rows('DELETE FROM account_completion_executions WHERE execution_id=$1', [started]);
            await rows("UPDATE account_closure_attempts SET phase='pending' WHERE user_id=$1", [b.user]);
            await rows("UPDATE account_billing_fences SET phase='pending' WHERE user_id=$1", [b.user]);
            expect(await retire(b)).toEqual({ outcome: 'held', reason: 'effect_recorded' });
        });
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
