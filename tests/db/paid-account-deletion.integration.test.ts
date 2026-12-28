// @vitest-environment node
// Account deletion for paying customers (20261227190000) on its real predecessor chain, in PostgreSQL WASM. Synthetic ids only.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { completionBootstrap } from './account-completion-fixture.mjs';
import { buildActivePostflightSql, buildPreEnablePostflightSql } from '../../scripts/lib/accountCompletionActivePostflight.mjs';

const MIG = 'backend/supabase/migrations';
const CHAIN = ['20261020230653_account_pending_completion_journal_1643.sql', '20260810120000_retention_purge_ai_suggestions.sql',
    '20261024083000_account_coaching_unknown_fence_1643.sql', '20261027192550_account_completion_billing_settlement.sql',
    '20261110173548_account_coaching_local_retirement.sql', '20261128220000_account_completion_qualification_single_use.sql'];
const CANDIDATE = `${MIG}/20261227190000_account_deletion_for_paying_customers.sql`;
const POSTFLIGHT = 'scripts/account-deletion-db-postflight.sql';
const asOwner = (file: string) => `SET ROLE closure_owner; ${readFileSync(file, 'utf8')} RESET ROLE;`;
const scope = 'd'.repeat(64); const REL = '52000000000-1'; const CHALLENGE = '7'.repeat(64);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
let db: PGlite; let serial = 0;

const chain = async (d: PGlite) => {
    await d.exec(completionBootstrap());
    await d.exec('ALTER ROLE closure_owner BYPASSRLS');
    for (const file of CHAIN) await d.exec(asOwner(`${MIG}/${file}`));
    const wall = readFileSync(`${MIG}/20261114170000_payment_wall_product_access_1863.sql`, 'utf8');
    await d.exec(`SET ROLE closure_owner; ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.sessions TO authenticated;
        ${wall.slice(wall.indexOf('CREATE OR REPLACE FUNCTION public.account_has_product_access'), wall.indexOf('DROP POLICY IF EXISTS "objective_action_select_own"'))} RESET ROLE;`);
    for (const file of ['20261129233000_account_closure_terminal_email_minimization.sql', '20261222160000_account_completion_never_billed_activation.sql',
        '20261223020000_account_closure_admission_requires_live_completion.sql']) await d.exec(asOwner(`${MIG}/${file}`));
};
async function rows<T extends Record<string, unknown>>(text: string, args: unknown[] = [], role?: string) {
    await db.exec('RESET ROLE'); if (role) await db.exec(`SET ROLE ${role}`);
    try { return (await db.query<T>(text, args)).rows; } finally { await db.exec('RESET ROLE'); }
}
const one = async (text: string, args: unknown[] = [], role?: string) => Object.values((await rows(text, args, role))[0] ?? {})[0] as never;
const service = (text: string, args: unknown[] = []) => one(text, args, 'service_role');

type Account = { user: string; email: string };
async function account(billing: { customer?: string; subscription?: string; status?: string } = {}): Promise<Account> {
    const n = ++serial; const user = `a5270000-0000-4000-8000-${String(n).padStart(12, '0')}`; const email = `person-${n}@example.invalid`;
    await rows('INSERT INTO auth.users VALUES($1,$2,now())', [user, email]);
    await rows('UPDATE user_profiles SET stripe_customer_id=$2,stripe_subscription_id=$3,subscription_status=$4 WHERE id=$1',
        [user, billing.customer ?? null, billing.subscription ?? null, billing.status ?? 'free']);
    return { user, email };
}
const paying = () => account({ customer: `cus_${serial + 1}`, subscription: `sub_${serial + 1}`, status: 'pro' });
const RELEASE = 'a'.repeat(40);
const worker = (over: Record<string, unknown> = {}) => ({ version: '240', release: RELEASE, deployedAt: new Date(Date.now() - 20 * 60_000).toISOString(), ...over });
const workers = (): Record<string, unknown> => ({ 'account-closure': worker(), 'stripe-billing-portal': worker(), 'stripe-checkout': worker(), 'stripe-webhook': worker() });
const propose = (evidence: unknown) => one('SELECT propose_account_completion_activation_v2($1,$2,$3,$4::jsonb)', [REL, scope, sha(CHALLENGE), JSON.stringify(evidence)]) as Promise<Record<string, unknown>>;
async function activate() {
    const proposal = await propose(workers()); expect(proposal.outcome).toBe('proposed');
    expect((await service('SELECT confirm_account_completion_activation_v1($1,$2,$3)', [proposal.activationId, CHALLENGE, scope]) as { outcome: string }).outcome).toBe('activated');
}
/** The owner asks for deletion and acknowledges it: what the deployed function does before its worker starts. */
async function request(a: Account) {
    const token = sha(`token-${a.user}`), status = sha(`status-${a.user}`);
    await service('SELECT issue_account_closure_pending_token($1,$2,$3)', [a.user, token, scope]);
    const id = await one('SELECT request_id FROM account_closure_tokens WHERE user_id=$1', [a.user]) as string | undefined;
    if (!id) return null;
    await service('SELECT begin_account_closure_pending($1,$2,true,$3)', [a.user, token, scope]);
    await service('SELECT issue_account_completion_status_v1($1,$2,$3,$4)', [a.user, id, scope, status]);
    await service('SELECT acknowledge_account_completion_status_v1($1,$2,$3,$4)', [a.user, id, scope, status]);
    return id;
}
/** The owner's page asks again, as it does while a request is waiting. */
const askAgain = (a: Account, id: string) => service('SELECT acknowledge_account_completion_status_v1($1,$2,$3,$4)', [a.user, id, scope, sha(`status-${a.user}`)]);
const claim = (a: Account, id: string) => service('SELECT claim_account_pending_completion_v1($1,$2,$3)', [a.user, id, scope]) as Promise<{ executionId?: string } | null>;
const begin = async (a: Account, id: string, exec: string, key: string) =>
    (await service('SELECT begin_account_completion_stage_v1($1,$2,$3,$4,$5)', [a.user, id, exec, scope, key]) as { phase: string } | null)?.phase;
const finish = async (a: Account, id: string, exec: string, key: string) =>
    (await service('SELECT finish_account_completion_stage_v1($1,$2,$3,$4,$5,$6)', [a.user, id, exec, scope, key, 'completed']) as { phase: string } | null)?.phase;
const settle = (a: Account, id: string, exec: string, sub: string) => service('SELECT settle_account_completion_billing_v1($1,$2,$3,$4,$5::jsonb)',
    [a.user, id, exec, scope, JSON.stringify([{ id: sub, status: 'canceled' }])]);
const complete = (a: Account, id: string, exec: string) => service('SELECT complete_account_pending_completion_v1($1,$2,$3,$4)', [a.user, id, exec, scope]) as Promise<{ phase: string } | null>;
const profile = async (a: Account) => (await rows<{ c: string; s: string }>('SELECT stripe_customer_id c,stripe_subscription_id s FROM user_profiles WHERE id=$1', [a.user]))[0];
const checkout = (a: Account) => service('SELECT begin_account_checkout($1)', [a.user]);
const portalRequest = (over: Record<string, unknown> = {}) => (customer: string) => JSON.stringify({ customer, flow: 'manage', subscription: null, returnUrl: 'https://app.example/account', credential: 'a1b2c3d4'.repeat(8), ...over });
const openPortal = async (a: Account, make = portalRequest()) => await service('SELECT begin_account_portal_v1($1,$2::jsonb)', [a.user, make((await profile(a)).c)]) as string | null;
const closePortal = (a: Account, op: string) => service('SELECT finish_account_portal_v1($1,$2)', [a.user, op]);

const fileSha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const consumed = [CANDIDATE, POSTFLIGHT].map(file => ({ file, sha256: fileSha(file) }));
beforeAll(async () => { db = new PGlite(); await chain(db); await db.exec(asOwner(CANDIDATE)); }, 60_000);
beforeEach(async () => {
    await rows('UPDATE account_completion_activations SET deactivated_at=now(),deactivation_ref=$1 WHERE deactivated_at IS NULL', [REL]);
    await rows('UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
    await rows('UPDATE account_completion_coverage SET consumed_at=now() WHERE consumed_at IS NULL');
});
afterAll(async () => {
    await db?.close();
    const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
    if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
        bindingSha256: sha(JSON.stringify(binding)), consumer: 'tests/db/paid-account-deletion.integration.test.ts',
        consumed: consumed.map(item => ({ ...item, beforeSha256: item.sha256, afterSha256: fileSha(item.file) })) }));
});

describe('applying it', () => {
    it('switches nothing on, and refuses to apply while deletion is on', async () => {
        const d = new PGlite();
        try {
            await chain(d);
            await d.exec(`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`);
            await expect(d.exec(asOwner(CANDIDATE))).rejects.toThrow('completion must remain disabled');
            await d.exec('ROLLBACK; RESET ROLE; UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL');
            await d.exec(asOwner(CANDIDATE));
            expect((await d.query('SELECT enabled FROM account_completion_configuration')).rows).toEqual([{ enabled: false }]);
        } finally { await d.close(); }
    }, 60_000);
    it('no app role can activate or recover, and only the server opens a portal', async () => {
        for (const role of ['anon', 'authenticated', 'service_role']) {
            await expect(rows('SELECT propose_account_completion_activation_v2($1,$2,$3,$4::jsonb)', [REL, scope, sha(CHALLENGE), '{}'], role)).rejects.toThrow(/permission denied/);
            for (const fn of ['reconcile_interrupted_account_completion_v2', 'release_unstarted_account_completion_v2', 'resume_interrupted_account_completion_v2'])
                await expect(rows(`SELECT ${fn}($1,$2)`, [crypto.randomUUID(), scope], role)).rejects.toThrow(/permission denied/);
            await expect(rows('SELECT * FROM account_portal_operations', [], role)).rejects.toThrow(/permission denied/);
        }
        for (const role of ['anon', 'authenticated']) {
            await expect(rows("SELECT begin_account_portal_v1($1,'{}')", [crypto.randomUUID()], role)).rejects.toThrow(/permission denied/);
            await expect(rows('SELECT inspect_account_portal_v1($1)', [crypto.randomUUID()], role)).rejects.toThrow(/permission denied/);
        }
    });
});

describe('the read-only check after applying, and before and after switching on', () => {
    const LEDGER = `CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);
        INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222160000'),('20261223020000') ON CONFLICT DO NOTHING;`;
    const refuses = (d: PGlite, sql: string, message: string) => expect(d.exec(sql)).rejects.toThrow(message);
    it('passes on the exact dormant install and refuses each drift', async () => {
        const d = new PGlite(); const check = readFileSync(POSTFLIGHT, 'utf8');
        try {
            await chain(d); await d.exec(asOwner(CANDIDATE)); await d.exec(LEDGER);
            await refuses(d, check, 'account deletion ledger rows absent');
            await d.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227190000')");
            await d.exec(check);
            for (const [drift, message, restore] of [
                ['GRANT EXECUTE ON FUNCTION public.propose_account_completion_activation_v2(text,text,text,jsonb) TO service_role',
                    'deletion routine grants differ: public.propose_account_completion_activation_v2', 'REVOKE EXECUTE ON FUNCTION public.propose_account_completion_activation_v2(text,text,text,jsonb) FROM service_role'],
                ['GRANT EXECUTE ON FUNCTION public.begin_account_portal_v1(uuid,jsonb) TO authenticated',
                    'deletion routine grants differ: public.begin_account_portal_v1', 'REVOKE EXECUTE ON FUNCTION public.begin_account_portal_v1(uuid,jsonb) FROM authenticated'],
                ['GRANT SELECT ON public.account_portal_operations TO service_role', 'portal openings are not closed to the API roles', 'REVOKE SELECT ON public.account_portal_operations FROM service_role'],
                ['CREATE FUNCTION public._account_never_billed_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $f$ SELECT true $f$',
                    'a replaced deletion routine is still present: public._account_never_billed_v1', 'DROP FUNCTION public._account_never_billed_v1(uuid,uuid)'],
                [`UPDATE account_completion_configuration SET enabled=true,scope_digest='${scope}'`, 'deletion is not dormant after apply', 'UPDATE account_completion_configuration SET enabled=false,scope_digest=NULL'],
            ]) { await d.exec(drift); await refuses(d, check, message); await d.exec(restore); await d.exec(check); }
            // A weakened eligibility rule is caught by its body, even with the same signature and grants.
            await d.exec(`SET ROLE closure_owner; CREATE OR REPLACE FUNCTION public._account_deletion_eligible_v1(p_user_id uuid,p_execution_id uuid) RETURNS boolean
                LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$ SELECT true $f$; RESET ROLE;`);
            await refuses(d, check, 'deletion routine differs: public._account_deletion_eligible_v1');
            expect((await d.query('SELECT enabled FROM account_completion_configuration')).rows).toEqual([{ enabled: false }]);
        } finally { await d.close(); }
    }, 60_000);
    it('the pre-enable and active checks carry every routine check, and each reads the real switch', async () => {
        const install = readFileSync(POSTFLIGHT, 'utf8'); const pins = install.match(/\('public\.[^\n]+, '[0-9a-f]{64}', (?:true|false)\)/g) ?? [];
        expect(pins).toHaveLength(28);
        const active = (id: unknown, s = scope) => buildActivePostflightSql({ activationId: String(id), scopeDigest: s });
        const pre = buildPreEnablePostflightSql(); const ANY = '11111111-1111-4111-8111-111111111111';
        for (const sql of [pre, active(ANY)]) for (const pin of pins) expect(sql).toContain(pin);
        expect(() => active("x'; DROP TABLE t; --")).toThrow('ACCOUNT_COMPLETION_POSTFLIGHT_INPUT_INVALID');
        expect(() => active(ANY, 'SCOPE')).toThrow('ACCOUNT_COMPLETION_POSTFLIGHT_INPUT_INVALID');
        expect(() => buildPreEnablePostflightSql(install.replace('deletion is not dormant after apply', 'reworded'))).toThrow('ACCOUNT_COMPLETION_POSTFLIGHT_SOURCE_CHANGED');
        await db.exec(LEDGER); await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227190000') ON CONFLICT DO NOTHING");
        await db.exec(pre);
        const { activationId } = await propose(workers());
        await refuses(db, pre, 'deletion is not dormant before enable');
        await refuses(db, active(activationId), 'deletion is not enabled for the expected scope');
        // An unconfirmed proposal past its window can never be confirmed, so it does not block the next attempt.
        await rows("UPDATE account_completion_activations SET proposed_at=now()-interval '20 minutes',confirm_by=now()-interval '11 minutes' WHERE activation_id=$1", [activationId]);
        await db.exec(pre);
        await rows("UPDATE account_completion_activations SET proposed_at=clock_timestamp(),confirm_by=clock_timestamp()+interval '9 minutes' WHERE activation_id=$1", [activationId]);
        expect((await service('SELECT confirm_account_completion_activation_v1($1,$2,$3)', [activationId, CHALLENGE, scope]) as { outcome: string }).outcome).toBe('activated');
        await db.exec(active(activationId));
        await refuses(db, pre, 'deletion is not dormant before enable');
        await refuses(db, active(activationId, 'e'.repeat(64)), 'deletion is not enabled for the expected scope');
        await refuses(db, active(ANY), 'the expected activation is not the one confirmed open activation');
        await rows('UPDATE account_completion_activations SET deactivated_at=now(),deactivation_ref=$1 WHERE activation_id=$2', [REL, activationId]);
        await refuses(db, active(activationId), 'the expected activation is not the one confirmed open activation');
    }, 60_000);
});

describe('switching deletion on', () => {
    it('needs all four workers on one released version, each deployed at least 15 minutes ago', async () => {
        const without = workers(); delete without['stripe-webhook'];
        const bad: Array<[string, unknown]> = [['missing', without], ['extra', { ...workers(), 'create-user': worker() }],
            ['different release', { ...workers(), 'stripe-checkout': worker({ release: 'b'.repeat(40) }) }], ['no release', { ...workers(), 'account-closure': worker({ release: undefined }) }],
            ['just deployed', { ...workers(), 'stripe-billing-portal': worker({ deployedAt: new Date(Date.now() - 14 * 60_000).toISOString() }) }],
            ['in the future', { ...workers(), 'stripe-webhook': worker({ deployedAt: new Date(Date.now() + 60_000).toISOString() }) }], ['nothing', null]];
        for (const [name, evidence] of bad) expect([name, await propose(evidence)]).toEqual([name, { outcome: 'refused', reason: 'workers_not_settled' }]);
        expect((await propose(workers())).outcome).toBe('proposed');
    });
    it("one person's unfinished checkout does not stop everyone else's deletion", async () => {
        const buyer = await account(); await checkout(buyer);
        await activate();
        expect(await request(await paying())).toBeTruthy();
        // CONTROL: the buyer's own deletion waits until that checkout is settled, then goes ahead.
        const id = (await request(buyer))!;
        expect((await claim(buyer, id))?.executionId).toBeUndefined();
        await rows("UPDATE account_checkout_operations SET phase='settled' WHERE user_id=$1", [buyer.user]);
        await askAgain(buyer, id);
        expect((await claim(buyer, id))?.executionId).toBeTruthy();
    });
});

describe('a paying customer deletes their account', () => {
    it('cancels and settles billing before the customer and the account go, in that order', async () => {
        await activate(); const a = await paying(); const { c, s } = await profile(a); const other = await paying(); const otherBefore = await profile(other);
        const id = (await request(a))!; const exec = (await claim(a, id))!.executionId!;
        expect(exec).toBeTruthy();
        for (const key of [`cancel:${s}`]) { expect(await begin(a, id, exec, key)).toBe('dispatch'); expect(await finish(a, id, exec, key)).toBe('completed'); }
        // The account cannot be reported deleted while billing is unsettled.
        expect(await complete(a, id, exec)).toBeNull();
        expect(await begin(a, id, exec, 'settle_billing')).toBe('dispatch');
        expect(await settle(a, id, exec, s)).toBe(true);
        expect((await rows('SELECT customer_id,terminal_status FROM stripe_subscription_tombstones WHERE subscription_id=$1', [s]))).toEqual([{ customer_id: c, terminal_status: 'canceled' }]);
        for (const key of ['delete_customer', 'retain_trial', 'remove_storage', 'delete_auth']) {
            expect([key, await begin(a, id, exec, key)]).toEqual([key, 'dispatch']);
            if (key === 'retain_trial') await db.exec(`SET ROLE closure_owner; SELECT preserve_account_trial_email('${a.user}'); RESET ROLE;`);
            if (key === 'delete_auth') await rows('DELETE FROM auth.users WHERE id=$1', [a.user]);
            expect([key, await finish(a, id, exec, key)]).toEqual([key, 'completed']);
        }
        expect((await complete(a, id, exec))?.phase).toBe('completed');
        expect(await profile(a)).toBeUndefined();
        expect(await profile(other)).toEqual(otherBefore);
    });
    it('refuses an account with paid history but no Stripe customer to settle; two accounts can never share one', async () => {
        await activate();
        await account({ customer: 'cus_shared', status: 'pro' });
        await expect(account({ customer: 'cus_shared' })).rejects.toThrow('user_profiles_stripe_customer_id_unique');
        for (const a of [await account({ status: 'pro' }), await account({ subscription: 'sub_orphan' })]) {
            const id = await request(a).catch(() => null); expect((id ? await claim(a, id) : null)?.executionId).toBeUndefined(); }
        const good = await paying(); expect((await claim(good, (await request(good))!))?.executionId).toBeTruthy();
    });
});

describe('payment and deletion exclude each other', () => {
    it('no new checkout or billing page once deletion is requested; other people are unaffected', async () => {
        await activate(); const leaving = await account(), staying = await account();
        await request(leaving);
        await expect(checkout(leaving)).rejects.toThrow('billing operation pending');
        expect(await openPortal(leaving)).toBeNull();
        expect(await checkout(staying)).toBeTruthy();
        expect(await openPortal(await paying())).toBeTruthy();
    });
    it('a billing page being opened holds the deletion until its result is known', async () => {
        await activate(); const a = await paying(); const op = (await openPortal(a))!;
        // The request is refused outright while Stripe may still be answering, so nothing is left half-started.
        expect(await request(a).catch(() => null)).toBeNull();
        // Someone else's receipt cannot clear it.
        expect(await closePortal(await paying(), op)).toBe(false);
        expect(await one('SELECT _account_deletion_eligible_v1($1,NULL)', [a.user])).toBe(false);
        expect(await closePortal(a, op)).toBe(true);
        const id = (await request(a))!; expect((await claim(a, id))?.executionId).toBeTruthy();
    });
    it('a lost answer holds for as long as it is unknown, and keeps exactly what was asked', async () => {
        const a = await paying(); const c = (await profile(a)).c; const op = (await openPortal(a, portalRequest({ flow: 'cancel', subscription: 'sub_1' })))!;
        for (const age of ['16 minutes', '25 hours', '400 days']) {
            await rows(`UPDATE account_portal_operations SET opened_at=now()-interval '${age}' WHERE user_id=$1`, [a.user]);
            expect(await one('SELECT _account_deletion_eligible_v1($1,NULL)', [a.user])).toBe(false);
        }
        // The owner still gets a new billing page, and that never forgets the one still unanswered.
        const next = (await openPortal(a))!; expect(next).not.toBe(op); expect(await closePortal(a, next)).toBe(true);
        expect(await one('SELECT _account_deletion_eligible_v1($1,NULL)', [a.user])).toBe(false);
        expect(await rows('SELECT * FROM inspect_account_portal_v1($1)', [a.user], 'service_role')).toEqual([
            { operation_id: op, answerable: false, request: { customer: c, flow: 'cancel', subscription: 'sub_1', returnUrl: 'https://app.example/account', credential: 'a1b2c3d4'.repeat(8) } }]);
        // It can be answered by asking Stripe again only while Stripe surely remembers its key (24 hours; 20 leaves room).
        for (const [age, answerable] of [['0 minutes', true], ['19 hours 59 minutes', true], ['20 hours 1 minute', false], ['24 hours', false]] as const) {
            await rows(`UPDATE account_portal_operations SET opened_at=now()-interval '${age}' WHERE user_id=$1`, [a.user]);
            expect([age, await one('SELECT answerable FROM inspect_account_portal_v1($1)', [a.user], 'service_role')]).toEqual([age, answerable]);
        }
        expect(await rows('SELECT * FROM inspect_account_portal_v1($1)', [(await paying()).user], 'service_role')).toEqual([]);
        expect(await closePortal(a, op)).toBe(true); expect(await one('SELECT _account_deletion_eligible_v1($1,NULL)', [a.user])).toBe(true);
    });
    it('records only this account\'s own customer and a request that can be asked again', async () => {
        const a = await paying(); const other = (await profile(await paying())).c;
        await expect(openPortal(a, () => portalRequest()(other))).rejects.toThrow('portal customer mismatch');
        for (const over of [{ flow: 'other' }, { flow: 'cancel' }, { subscription: 'sub_1' }, { returnUrl: null }, { url: 'https://billing.example' },
            { credential: undefined }, { credential: 'sk_live_whole_key' }, { credential: 'a1b2c3d4' }])
            await expect(openPortal(a, portalRequest(over))).rejects.toThrow(/check constraint/);
        expect(await one('SELECT _account_deletion_eligible_v1($1,NULL)', [a.user])).toBe(true);
    });
});

describe('an interrupted deletion', () => {
    const recover = (fn: string, exec: string) => one(`SELECT ${fn}($1,$2)`, [exec, scope]) as Promise<Record<string, unknown>>;
    const ended = (exec: string, minutes: number) => rows(`UPDATE account_completion_executions SET expires_at=now()-interval '${minutes} minutes' WHERE execution_id=$1`, [exec]);
    it('stays closed to payment, waits, and never treats unproven billing as done', async () => {
        await activate(); const a = await paying(); const id = (await request(a))!; const exec = (await claim(a, id))!.executionId!;
        expect(await begin(a, id, exec, 'settle_billing')).toBe('dispatch');
        await ended(exec, 10);
        for (const fn of ['reconcile_interrupted_account_completion_v2', 'resume_interrupted_account_completion_v2'])
            expect(await recover(fn, exec)).toEqual({ outcome: 'refused', reason: 'execution_live' });
        await ended(exec, 16);
        expect((await recover('reconcile_interrupted_account_completion_v2', exec)).outcome).toBe('held');
        expect(await openPortal(a)).toBeNull();
        await expect(checkout(a)).rejects.toThrow();
        // Resuming starts a fresh worker that must read Stripe again: no billing step is carried over as done.
        expect((await recover('resume_interrupted_account_completion_v2', exec)).outcome).toBe('resumed');
        const next = (await claim(a, id))!.executionId!; expect(next).not.toBe(exec);
        expect(await begin(a, id, next, 'settle_billing')).toBe('dispatch');
        expect(await openPortal(a)).toBeNull();
    });
    it('one that never started a step is released back to pending, still closed to payment', async () => {
        await activate(); const a = await paying(); const id = (await request(a))!; const exec = (await claim(a, id))!.executionId!;
        await ended(exec, 16);
        expect((await recover('release_unstarted_account_completion_v2', exec)).outcome).toBe('released');
        expect(await openPortal(a)).toBeNull();
        expect((await claim(a, id))?.executionId).toBeTruthy();
    });
});
