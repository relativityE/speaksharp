// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { billingAccount } from '../../backend/supabase/functions/_shared/billingAccount';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8');
const FILE = 'scripts/enroll-live-customer.sql';
const SCRIPT = read(FILE);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const ID = '11111111-1111-4111-8111-111111111111';
type Row = { email: string; email_confirmed_at: string | null; app_metadata: Record<string, unknown> };

describe('enrolling one invited person for LIVE Stripe', () => {
    let db: PGlite;
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(`CREATE SCHEMA auth;
            CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
            CREATE TABLE public.user_profiles (id uuid PRIMARY KEY, stripe_customer_id text, stripe_subscription_id text, subscription_id text);`);
    });
    afterAll(async () => {
        await db.close();
        const binding = JSON.parse(process.env.TEST_EFFICACY_BINDING ?? 'null');
        if (binding?.sql) writeFileSync(binding.sql.witnessFile, JSON.stringify({ schemaVersion: 1, phaseId: binding.phaseId,
            bindingSha256: sha(JSON.stringify(binding)), consumer: 'tests/db/enroll-live-customer.integration.test.ts',
            consumed: [{ file: FILE, sha256: sha(SCRIPT), beforeSha256: sha(SCRIPT), afterSha256: sha(read(FILE)) }] }));
    });
    beforeEach(async () => { await db.exec('DELETE FROM auth.users; DELETE FROM public.user_profiles;'); });

    const add = async (email: string, meta: unknown = { provider: 'email' }, confirmed = true, customer: string | null = null, id = ID) => {
        await db.query('INSERT INTO auth.users VALUES ($1,$2,$3,$4)', [id, email, confirmed ? '2026-12-27T00:00:00Z' : null, JSON.stringify(meta)]);
        await db.query('INSERT INTO public.user_profiles VALUES ($1,$2,NULL,NULL)', [id, customer]);
    };
    const enroll = async (address: string) => {
        expect(SCRIPT).toContain("'REPLACE_WITH_THEIR_ADDRESS'");
        try { await db.exec(SCRIPT.replace('REPLACE_WITH_THEIR_ADDRESS', address)); return 'enrolled'; } catch (e) { return (e as Error).message; }
    };
    // Exactly what the Edge function decides from the account the auth service returns.
    const decision = async (id = ID) => {
        const row = (await db.query<Row>('SELECT email, email_confirmed_at::text, raw_app_meta_data AS app_metadata FROM auth.users WHERE id=$1', [id])).rows[0];
        return billingAccount(row);
    };

    it('makes only the named account a customer, and keeps its other metadata', async () => {
        const other = '22222222-2222-4222-8222-222222222222';
        await add('Person@customer-mail.com');
        await add('someone@customer-mail.com', { provider: 'email' }, true, null, other);
        expect(await decision()).toBe('unverified');
        expect(await enroll(' person@customer-mail.com ')).toBe('enrolled');
        expect([await decision(), await decision(other)]).toEqual(['customer', 'unverified']);
        expect((await db.query('SELECT raw_app_meta_data AS m FROM auth.users WHERE id=$1', [ID])).rows).toEqual([{ m: { provider: 'email', live_customer: true } }]);
    });

    it.each([
        ['an address nobody has', 'nobody@customer-mail.com', {}, true, null, /no single account/],
        ['the placeholder left in place', 'REPLACE_WITH_THEIR_ADDRESS', {}, true, null, /no single account/],
        ['an unconfirmed address', 'person@customer-mail.com', {}, false, null, /not confirmed/],
        ['an account with an older Stripe link', 'person@customer-mail.com', {}, true, 'cus_old', /already has a Stripe link/],
        ...['test_account', 'internal_tester', 'canary'].map((claim) => [`a ${claim}`, 'person@customer-mail.com', { [claim]: true }, true, null, /test account/] as const),
        ...['canary_run', 'ct_run', 'rwt_evidence_run'].map((claim) => [`a ${claim}`, 'person@customer-mail.com', { [claim]: '1-1' }, true, null, /test account/] as const),
        ...['rwt-journey-j4-1@real-mail.com', 'soak-test3@test.com', 'a@example.com', 'a@mail.example.org', 'a@example.test', 'a@b.invalid']
            .map((address) => [address, address, {}, true, null, /test account/] as const),
    ])('refuses %s and writes nothing', async (_name, address, meta, confirmed, customer, reason) => {
        await add(/nobody|REPLACE/.test(address) ? 'person@customer-mail.com' : address, meta, confirmed, customer);
        const before = (await db.query('SELECT * FROM auth.users')).rows;
        expect(await enroll(address)).toMatch(reason);
        expect((await db.query('SELECT * FROM auth.users')).rows).toEqual(before);
        expect(await decision()).not.toBe('customer');
    });

    it('every account our own code creates outside a local stack is marked as a test account', () => {
        const LOCAL_STACK_ONLY = /^tests\/(billing\/user-journey|smoke)\/|\.localstack\.mjs$/;
        const files = execFileSync('git', ['grep', '-lF', 'auth.admin.createUser({'], { encoding: 'utf8' }).trim().split('\n')
            .filter((file) => !LOCAL_STACK_ONLY.test(file) && file !== 'tests/db/enroll-live-customer.integration.test.ts');
        expect(files.length).toBeGreaterThan(3);
        const unmarked = files.flatMap((file) => read(file).split('auth.admin.createUser({').slice(1)
            .filter((call) => !/app_metadata: \{ (?:test_account: true|\[BINDING_KEY\]: binding) \}/.test(call.slice(0, 400))).map(() => file));
        expect(unmarked).toEqual([]);
    });
});
