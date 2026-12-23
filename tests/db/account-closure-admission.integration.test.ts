// @vitest-environment node
// Account deletion admission (20261223020000): a new request is admitted only when general completion is live for the deployed
// worker's own scope and the account is never-billed, decided at issuance and again at confirmation. Executes the real migration
// chain in PostgreSQL WASM. A request created under the prior schema (before this migration) keeps its acknowledgement and
// recovery paths. Every refusal has a positive control.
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
const NEVER_BILLED = `${MIG}/20261222160000_account_completion_never_billed_activation.sql`;
const ADMISSION = `${MIG}/20261223020000_account_closure_admission_requires_live_completion.sql`;
const scope = 'd'.repeat(64);
const otherScope = 'e'.repeat(64);
const REL = '46100000000-1';
const CONTEXT = { candidateSha: 'c'.repeat(40), configDigest: 'd'.repeat(64), migrationDigest: 'e'.repeat(64),
    projectId: 'disposable-closure', environment: 'disposable' };
const BINDING = 'b'.repeat(64);
const CHALLENGE = '7'.repeat(64);
let db: PGlite; let serial = 0;

async function rows<T extends Record<string, unknown>>(text: string, args: unknown[] = [], role?: string) {
    await db.exec('RESET ROLE'); if (role) await db.exec(`SET ROLE ${role}`);
    try { return (await db.query<T>(text, args)).rows; } finally { await db.exec('RESET ROLE'); }
}
const one = async (text: string, args: unknown[] = [], role?: string) => Object.values((await rows(text, args, role))[0] ?? {})[0];
const asOwner = (file: string) => `SET ROLE closure_owner; ${readFileSync(file, 'utf8')} RESET ROLE;`;
const quote = (v: unknown) => JSON.stringify(v);
const sha256 = async (t: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))),
    x => x.toString(16).padStart(2, '0')).join('');

/** The prior schema: the same chain and payment-wall narrowing as the never-billed integration test, then #2291's migration. */
async function applyPrior(d: PGlite) {
    await d.exec(completionBootstrap());
    await d.exec('ALTER ROLE closure_owner BYPASSRLS');
    for (const f of CHAIN) await d.exec(asOwner(`${MIG}/${f}`));
    const wall = readFileSync(`${MIG}/20261114170000_payment_wall_product_access_1863.sql`, 'utf8');
    const productAccess = wall.slice(wall.indexOf('CREATE OR REPLACE FUNCTION public.account_has_product_access'),
        wall.indexOf('DROP POLICY IF EXISTS "objective_action_select_own"'));
    if (!productAccess.includes('CREATE POLICY "Users can read own sessions"')) throw new Error('shipped saved-session policy missing');
    await d.exec(`SET ROLE closure_owner; ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
        GRANT SELECT ON public.sessions TO authenticated; ${productAccess} RESET ROLE;`);
    await d.exec(asOwner(`${MIG}/20261129233000_account_closure_terminal_email_minimization.sql`));
    await d.exec(asOwner(NEVER_BILLED));
}

type Account = { user: string; hash: string; status: string };
async function account(billed: 'none' | 'customer' | 'checkout' = 'none'): Promise<Account> {
    const n = ++serial; const user = `a9230000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, `admission-${n}@example.invalid`]);
    if (billed === 'customer') await rows("UPDATE user_profiles SET stripe_customer_id='cus_synthetic' WHERE id=$1", [user]);
    if (billed === 'checkout') await rows("INSERT INTO account_checkout_operations(user_id,phase) VALUES($1,'settled')", [user]);
    return { user, hash: String(n).padStart(64, 'a'), status: String(n).padStart(64, 'c') };
}
const issue = (a: Account, s: string | null = scope) =>
    one('SELECT issue_account_closure_pending_token($1,$2,$3)', [a.user, a.hash, s], 'service_role') as Promise<Record<string, unknown>>;
const begin = (a: Account, s: string | null = scope) =>
    one('SELECT begin_account_closure_pending($1,$2,true,$3)', [a.user, a.hash, s], 'service_role') as Promise<Record<string, unknown> | null>;
/** Every row a request can write, for one account. */
const written = async (a: Account) => ({
    tokens: await one('SELECT count(*)::int FROM account_closure_tokens WHERE user_id=$1', [a.user]),
    attempts: await one('SELECT count(*)::int FROM account_closure_attempts WHERE user_id=$1', [a.user]),
    fences: await one('SELECT count(*)::int FROM account_billing_fences WHERE user_id=$1', [a.user]),
});
const NOTHING = { tokens: 0, attempts: 0, fences: 0 };

async function drain() {
    const id = `d9230000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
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
const propose = async () => {
    const d = await drain();
    const p = await one('SELECT propose_account_completion_activation_v1($1,$2,$3,$4,$5,$6,$7::jsonb)', [REL, scope,
        await sha256(CHALLENGE), d.id, d.generation, BINDING, quote(CONTEXT)]) as Record<string, unknown>;
    expect(p.outcome).toBe('proposed');
    return p.activationId;
};
/** The reviewed activation: owner proposal, then the worker's confirmation for its own scope. */
const activate = async () => {
    const r = await one('SELECT confirm_account_completion_activation_v1($1,$2,$3)', [await propose(), CHALLENGE, scope], 'service_role') as Record<string, unknown>;
    expect(r.outcome).toBe('activated');
};
const deactivate = async () => expect((await one('SELECT deactivate_account_completion_v1($1)', [REL]) as Record<string, unknown>).outcome).toBeTruthy();

// The request created before this migration, under the prior schema, with completion off.
let legacy: Account; let legacyRequest: string;

beforeAll(async () => {
    db = new PGlite(); await applyPrior(db);
    legacy = await account();
    await one('SELECT issue_account_closure_pending_token($1,$2)', [legacy.user, legacy.hash], 'service_role');
    await one('SELECT begin_account_closure_pending($1,$2,true)', [legacy.user, legacy.hash], 'service_role');
    legacyRequest = String(await one("SELECT request_id FROM account_closure_attempts WHERE user_id=$1 AND phase='pending'", [legacy.user]));
    await db.exec(asOwner(ADMISSION));
}, 60_000);
beforeEach(async () => {
    await rows('UPDATE account_completion_activations SET deactivated_at=now(),deactivation_ref=$1 WHERE deactivated_at IS NULL', [REL]);
    await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
    await rows('UPDATE account_completion_qualification_grants SET ended_at=now(),end_reason=$1 WHERE ended_at IS NULL', ['revoked']);
    await rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE consumed_at IS NULL');
});
// SQL evidence witness: the exact candidate and postflight bytes this file executes in PGlite, unchanged across the run. PGlite
// is WASM, not native PostgreSQL; the native two-session races (and the postflight again) run in
// tests/db/account-closure-admission-realpg.test.mjs.
const fileSha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const POSTFLIGHT = 'scripts/deletion-admission-db-postflight.sql';
const consumedBefore = [ADMISSION, POSTFLIGHT].map(file => ({ file, sha256: fileSha(file) }));
afterAll(async () => {
    await db?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
        bindingSha256: createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
        consumer: 'tests/db/account-closure-admission.integration.test.ts',
        consumed: consumedBefore.map(item => ({ ...item, beforeSha256: item.sha256, afterSha256: fileSha(item.file) })) }));
});

describe('a new request needs live general completion for the worker scope', () => {
    it('positive control: live completion for this scope and a never-billed account issues, then confirms to pending', async () => {
        await activate(); const a = await account();
        expect((await issue(a)).outcome).toBe('issued');
        const pending = await begin(a);
        expect(pending).toMatchObject({ phase: 'pending', destructiveEnabled: false });
        expect(await written(a)).toEqual({ tokens: 1, attempts: 1, fences: 1 });
    });
    it('deletion off: issuance answers unavailable and writes nothing', async () => {
        const a = await account();
        expect(await issue(a)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual(NOTHING);
    });
    it('enabled but unconfirmed (a raw configuration write, no activation) is not availability', async () => {
        await rows('UPDATE account_completion_configuration SET enabled=true,scope_digest=$1', [scope]);
        const a = await account();
        expect(await issue(a)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual(NOTHING);
    });
    it('a proposal that is not yet confirmed is not availability', async () => {
        await propose(); const a = await account();
        expect(await issue(a)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual(NOTHING);
    });
    it('a deactivated activation is not availability', async () => {
        await activate(); await deactivate(); const a = await account();
        expect(await issue(a)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual(NOTHING);
    });
    it('an open qualification grant is not general availability', async () => {
        await activate(); const a = await account();
        await rows('INSERT INTO account_completion_qualification_grants(run_ref,user_id,request_id,scope_digest) VALUES($1,$2,gen_random_uuid(),$3)',
            ['46100000001-1', a.user, scope]);
        expect(await issue(a)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual(NOTHING);
    });
    for (const [label, s] of [['another scope', otherScope], ['no scope (no verified worker)', null], ['a malformed scope', 'D'.repeat(64)]] as const) {
        it(`live completion, but the worker supplies ${label}: unavailable`, async () => {
            await activate(); const a = await account();
            expect(await issue(a, s)).toEqual({ outcome: 'unavailable' });
            expect(await written(a)).toEqual(NOTHING);
        });
    }
    for (const billed of ['customer', 'checkout'] as const) {
        it(`a billed account (${billed}) has no general completion path, so it is not admitted`, async () => {
            await activate(); const a = await account(billed);
            expect(await issue(a)).toEqual({ outcome: 'unavailable' });
            expect(await written(a)).toEqual(NOTHING);
        });
    }
    it('the existing rate refusal is unchanged (busy) when deletion is available', async () => {
        await activate(); const a = await account();
        expect((await issue(a)).outcome).toBe('issued');
        expect(await issue({ ...a, hash: 'b'.repeat(64) })).toEqual({ outcome: 'busy' });
    });
});

describe('availability is decided again at confirmation', () => {
    it('availability that ends between request and confirmation refuses there, with no attempt, fence or token change', async () => {
        await activate(); const a = await account();
        expect((await issue(a)).outcome).toBe('issued');
        const token = await rows('SELECT phase,consumed_at FROM account_closure_tokens WHERE user_id=$1', [a.user]);
        await deactivate();
        expect(await begin(a)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual({ tokens: 1, attempts: 0, fences: 0 });
        expect(await rows('SELECT phase,consumed_at FROM account_closure_tokens WHERE user_id=$1', [a.user])).toEqual(token);
    });
    it('a confirmation from a worker with another scope refuses (control: same token confirms with the live scope)', async () => {
        await activate(); const a = await account();
        expect((await issue(a)).outcome).toBe('issued');
        expect(await begin(a, otherScope)).toEqual({ outcome: 'unavailable' });
        expect(await written(a)).toEqual({ tokens: 1, attempts: 0, fences: 0 });
        expect(await begin(a)).toMatchObject({ phase: 'pending' });
    });
    it('a wrong token still refuses with null before any availability decision', async () => {
        await activate(); const a = await account();
        expect((await issue(a)).outcome).toBe('issued');
        expect(await begin({ ...a, hash: 'f'.repeat(64) })).toBeNull();
    });
});

describe('a request created before this migration keeps its paths', () => {
    it('the original defect: under the prior schema, deletion off still wrote a pending attempt and a billing fence', async () => {
        expect(await written(legacy)).toEqual({ tokens: 1, attempts: 1, fences: 1 });
        expect(await one('SELECT phase FROM account_billing_fences WHERE user_id=$1', [legacy.user])).toBe('pending');
    });
    it('its duplicate acknowledgement and owner status still answer pending while deletion is off', async () => {
        expect(await begin(legacy, null)).toMatchObject({ requestId: legacyRequest, phase: 'pending' });
        expect(await one('SELECT inspect_account_closure_pending($1)', [legacy.user], 'service_role'))
            .toMatchObject({ requestId: legacyRequest, phase: 'pending' });
    });
    it('after activation, its acknowledgement still writes coverage, so it can complete', async () => {
        await activate();
        await one('SELECT issue_account_completion_status_v1($1,$2,$3,$4)', [legacy.user, legacyRequest, scope, legacy.status], 'service_role');
        await one('SELECT acknowledge_account_completion_status_v1($1,$2,$3,$4)', [legacy.user, legacyRequest, scope, legacy.status], 'service_role');
        expect(await one('SELECT count(*)::int FROM account_completion_coverage WHERE user_id=$1 AND request_id=$2 AND consumed_at IS NULL',
            [legacy.user, legacyRequest])).toBe(1);
    });
});

describe('catalog', () => {
    it('the two-argument entry points are gone, so a stale caller fails closed', async () => {
        const a = await account();
        await expect(one('SELECT issue_account_closure_pending_token($1,$2)', [a.user, a.hash], 'service_role')).rejects.toThrow(/does not exist/);
        await expect(one('SELECT begin_account_closure_pending($1,$2,true)', [a.user, a.hash], 'service_role')).rejects.toThrow(/does not exist/);
        expect(await written(a)).toEqual(NOTHING);
    });
    it('only service_role may call the entry points; the admission helper is callable by no API role', async () => {
        const grants = await rows<{ fn: string; role: string; ok: boolean }>(`SELECT f AS fn, r AS role, has_function_privilege(r, f, 'EXECUTE') AS ok
            FROM unnest(ARRAY['public.issue_account_closure_pending_token(uuid,text,text)','public.begin_account_closure_pending(uuid,text,boolean,text)',
              'public._account_closure_admission_v1(uuid,text)']) f CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r ORDER BY 1,2`);
        expect(grants.filter(g => g.ok).map(g => `${g.fn} ${g.role}`)).toEqual([
            'public.begin_account_closure_pending(uuid,text,boolean,text) service_role',
            'public.issue_account_closure_pending_token(uuid,text,text) service_role',
        ]);
    });
    it('all three are SECURITY DEFINER with an empty search_path', async () => {
        const defs = await rows<{ name: string; definer: boolean; config: string[] }>(`SELECT proname AS name, prosecdef AS definer, proconfig AS config
            FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
            ('issue_account_closure_pending_token','begin_account_closure_pending','_account_closure_admission_v1') ORDER BY 1`);
        expect(defs).toEqual(['_account_closure_admission_v1', 'begin_account_closure_pending', 'issue_account_closure_pending_token']
            .map(name => ({ name, definer: true, config: ['search_path=""'] })));
    });
});

describe('install postflight', () => {
    it('passes on the exact dormant install and refuses each drift', async () => {
        const postflight = readFileSync(POSTFLIGHT, 'utf8');
        const d = new PGlite();
        try {
            await applyPrior(d);
            await d.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
            await d.exec(asOwner(ADMISSION));
            // Negative control: no ledger row.
            await expect(d.exec(postflight)).rejects.toThrow('deletion admission ledger row absent');
            await d.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261223020000')");
            await d.exec(postflight);
            // Negative control: the helper is no longer SECURITY DEFINER.
            await d.exec('SET ROLE closure_owner; ALTER FUNCTION public._account_closure_admission_v1(uuid,text) SECURITY INVOKER; RESET ROLE;');
            await expect(d.exec(postflight)).rejects.toThrow('deletion admission routine differs: public._account_closure_admission_v1(uuid,text)');
            await d.exec('SET ROLE closure_owner; ALTER FUNCTION public._account_closure_admission_v1(uuid,text) SECURITY DEFINER; RESET ROLE;');
            await d.exec(postflight);
            // Negative control: a request entry point widened to signed-in users.
            await d.exec('GRANT EXECUTE ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text) TO authenticated');
            await expect(d.exec(postflight)).rejects.toThrow('deletion admission routine grants differ: public.issue_account_closure_pending_token(uuid,text,text)');
            await d.exec('REVOKE EXECUTE ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text) FROM authenticated');
            await d.exec(postflight);
            // Negative control: an old, unadmitted signature reappears.
            await d.exec("SET ROLE closure_owner; CREATE FUNCTION public.issue_account_closure_pending_token(p_user_id uuid, p_token_hash text) RETURNS void LANGUAGE sql AS 'SELECT NULL'; RESET ROLE;");
            await expect(d.exec(postflight)).rejects.toThrow('an unadmitted deletion entry point remains');
            await d.exec('SET ROLE closure_owner; DROP FUNCTION public.issue_account_closure_pending_token(uuid,text); RESET ROLE;');
            await d.exec(postflight);
            // Negative control: deletion switched on.
            await d.exec(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
            await expect(d.exec(postflight)).rejects.toThrow('deletion is not dormant after apply');
        } finally { await d.close(); }
    }, 60_000);
});

describe('release snapshot', () => {
    it('pins exactly the two replacement entry points and the helper, removes the dropped signatures, and moves on any drift', async () => {
        const source = readFileSync('scripts/lib/t2MigrationPostflight.mjs', 'utf8');
        const block = source.slice(source.indexOf('[DELETION_ADMISSION_MIGRATION, {'));
        const entries = [...block.slice(0, block.indexOf('}],')).matchAll(/'(function:public\.[^']+)': (null|'([0-9a-f]{32})')/g)];
        const removed = entries.filter(m => m[2] === 'null').map(m => m[1]).sort();
        const pins = Object.fromEntries(entries.filter(m => m[2] !== 'null').map(m => [m[1], m[3]]));
        expect(removed).toEqual(['function:public.begin_account_closure_pending(uuid, text, boolean)',
            'function:public.issue_account_closure_pending_token(uuid, text)']);
        const names = [...new Set(Object.keys(pins).map(key => key.slice('function:public.'.length).split('(')[0]))].sort();
        expect(names).toEqual(['_account_closure_admission_v1', 'begin_account_closure_pending', 'issue_account_closure_pending_token']);
        const query = t2CatalogQuery({ functions: names, tables: ['no_such_table'], triggers: ['no_such_trigger'] });
        const snapshot = async (d: PGlite) => JSON.parse(Object.values((await d.query<Record<string, string>>(query.replace(/;\s*$/, ''))).rows[0])[0]) as Record<string, string>;
        const d = new PGlite();
        try {
            await applyPrior(d);
            const before = await snapshot(d);
            // The replay reproduces the current release pins of the two dropped signatures exactly.
            expect(Object.fromEntries(removed.map(key => [key, before[key]]))).toEqual({
                'function:public.begin_account_closure_pending(uuid, text, boolean)': '36c64175b123523b29f396118c6953bd',
                'function:public.issue_account_closure_pending_token(uuid, text)': 'bf91f23a8d54c93a7c04e94af69b42b8' });
            await d.exec(asOwner(ADMISSION));
            expect(await snapshot(d)).toEqual(pins);
            // Drift control: a widened grant moves exactly that function off its pin.
            await d.exec('GRANT EXECUTE ON FUNCTION public.issue_account_closure_pending_token(uuid,text,text) TO authenticated');
            const drifted = await snapshot(d);
            expect(Object.keys(pins).filter(key => drifted[key] !== pins[key])).toEqual(['function:public.issue_account_closure_pending_token(uuid, text, text)']);
        } finally { await d.close(); }
    }, 60_000);
});
