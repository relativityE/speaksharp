// @vitest-environment node
/**
 * The disposable stack's journey reads (accountDeletionLocalStack.mjs closurePhaseSql, retainedDataSql, localDbUrl), executed
 * against the actual closure chain in PostgreSQL WASM. The stack never writes completion coverage or configuration: the helper
 * has no coverage writer and the journey only checks that general completion is live; the acknowledged request writes its own
 * coverage (native proof: tests/db/account-closure-admission-realpg.test.mjs, disposable stack seed).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { completionBootstrap } from '../db/account-completion-fixture.mjs';
import * as stackHelper from '../billing/user-journey/accountDeletionLocalStack.mjs';
import { closurePhaseSql, localDbUrl, retainedDataSql } from '../billing/user-journey/accountDeletionLocalStack.mjs';
import { classifyRetainedData, retainedGaps } from '../billing/user-journey/accountDeletionJourney';

let db: PGlite; let serial = 0;
const one = async (text: string, args: unknown[] = [], role?: string) => {
    await db.exec('RESET ROLE'); if (role) await db.exec(`SET ROLE ${role}`);
    const rows = (await db.query<Record<string, unknown>>(text, args)).rows; await db.exec('RESET ROLE');
    return Object.values(rows[0] ?? {})[0];
};
async function pendingUser() {
    const n = ++serial; const user = `d0110000-0000-4000-8000-${String(n).padStart(12, '0')}`; const hash = String(n).padStart(64, 'e');
    await one('INSERT INTO auth.users VALUES($1,$2,now())', [user, `coverage-${n}@example.invalid`]);
    await one('SELECT issue_account_closure_pending_token($1,$2)', [user, hash], 'service_role');
    const request = await one('SELECT request_id FROM account_closure_tokens WHERE user_id=$1', [user]) as string;
    await one('SELECT begin_account_closure_pending($1,$2,true)', [user, hash], 'service_role');
    return { user, request };
}
beforeAll(async () => {
    db = new PGlite(); await db.exec(completionBootstrap());
    await db.exec(readFileSync('backend/supabase/migrations/20261020230653_account_pending_completion_journal_1643.sql', 'utf8'));
}, 30_000);

describe('the disposable stack writes no completion coverage or configuration of its own', () => {
    it('the helper exports no coverage writer, and none of its SQL builders touches coverage or the completion configuration', () => {
        expect(Object.keys(stackHelper).filter((k) => /coverage/i.test(k))).toEqual([]);
        const source = readFileSync('tests/billing/user-journey/accountDeletionLocalStack.mjs', 'utf8');
        expect(source).not.toMatch(/(INSERT INTO|UPDATE)\s+public\.account_completion_(coverage|configuration)/i);
    });
    it('the closure phase is unreadable as service_role (run 45407419238) and readable over the stack database', async () => {
        const { user } = await pendingUser();
        await db.exec('SET ROLE service_role');
        const denied = await db.query("SELECT phase FROM public.account_closure_attempts WHERE user_id=$1", [user]).then(() => 'read', (e: { code?: string }) => e.code);
        await db.exec('RESET ROLE');
        expect(denied).toBe('42501');
        expect((await db.query<{ phase: string }>(closurePhaseSql(user))).rows.map((r) => r.phase)).toEqual(['pending']);
    });
    it('refuses a non-loopback database', () => {
        expect(localDbUrl('postgresql://postgres:postgres@127.0.0.1:54322/postgres')).toContain('127.0.0.1:54322');
        for (const url of ['postgresql://postgres:postgres@db.example.supabase.co:5432/postgres', 'http://127.0.0.1:54322', 'nonsense']) {
            expect(() => localDbUrl(url)).toThrow();
        }
    });
    it('the journey writes no coverage: it requires general completion live before each leg and never seeds anything during the loop', () => {
        const spec = readFileSync('tests/billing/user-journey/account-deletion.billing.spec.ts', 'utf8');
        expect(spec).not.toMatch(/coverageSql|seedCoverage|(INSERT INTO|UPDATE)\s+(public\.)?account_completion_(coverage|configuration)/i);
        const loop = spec.slice(spec.indexOf('async function confirmAndComplete'), spec.indexOf('function expireDisposableReplay'));
        expect(loop.length).toBeGreaterThan(500);
        expect(loop).not.toContain('execFileSync');
        expect(spec).toContain("expect(completionLive(), 'general completion is live for this stack\\'s served worker scope').toBe('live');");
        expect(spec.indexOf("expect(completionLive()")).toBeLessThan(spec.indexOf('const { facts, reuse } = await runLeg(leg, browser);'));
        expect(spec).toContain('await confirmAndComplete(page, () => { facts.deletionConfirmed = true; })');
    });
});

/**
 * psql, as the spec runs it (`psql -X -q -tA` with the script on stdin), for this script's three statement kinds: `\\set` (skipped:
 * PGlite stops on error anyway), statements ending in `;`, and the one catalog statement ending in `\\gexec`, whose every result
 * cell is run as its own statement. Output: each result's first column, one line per row.
 */
async function psqlScript(script: string): Promise<string> {
    const out: string[] = []; let buf: string[] = [];
    const firsts = async (q: string) => (await db.query<Record<string, unknown>>(q)).rows.map((r) => String(Object.values(r)[0]));
    for (const line of script.split('\n').filter((l) => !l.startsWith('\\set'))) {
        buf.push(line); const t = line.trimEnd();
        if (t.endsWith('\\gexec')) {
            const q = buf.join('\n').replace(/\\gexec\s*$/, ''); buf = [];
            for (const generated of await firsts(q)) out.push(...await firsts(generated));
        } else if (t.endsWith(';')) { const q = buf.join('\n'); buf = []; out.push(...await firsts(q)); }
    }
    expect(buf.join('').trim(), 'every statement terminated').toBe('');
    return out.join('\n');
}

describe('retained data after deletion, counted from the live catalog (retainedDataSql) on the real closure chain', () => {
    it('after the Auth user is gone: every keyed type is counted, the trial email is kept unlinked, and a kept journal is named as a GAP', async () => {
        const { user } = await pendingUser();
        const email = (await one('SELECT email FROM auth.users WHERE id=$1', [user])) as string;
        await one('INSERT INTO public.trial_entitlements(email,user_id) VALUES($1,$2) ON CONFLICT (email) DO UPDATE SET user_id=excluded.user_id', [email, user]);
        await one('DELETE FROM auth.users WHERE id=$1', [user]);
        const out = await psqlScript(retainedDataSql(user, email));
        expect(out).not.toContain(user); expect(out).not.toContain(email);
        const r = classifyRetainedData(out);
        const types = r.records.map((x) => x.type);
        // The catalog walk found the FK-keyed and the deliberately FK-less user-keyed tables alike.
        for (const t of ['auth.users.id', 'storage.owned.objects', 'public.trial_entitlements.user_id', 'public.sessions.user_id',
            'public.account_closure_attempts.user_id']) expect(types).toContain(t);
        expect(r.records.find((x) => x.type === 'public.trial_entitlements.email')?.verdict).toBe('retained_allowed');
        // The closure journal outlives Auth with the claimed address: the deletion page's notice does not name it.
        expect(r.records.find((x) => x.type === 'public.account_closure_attempts.user_id')).toEqual(
            { type: 'public.account_closure_attempts.user_id', count: 1, withEmail: 1, verdict: 'gap' });
        expect(r.verdict).toBe('GAP');
        expect(retainedGaps(r)).toContain('public.account_closure_attempts.user_id');
    });
    it('counts each row carrying an email at most once, however many email fields it has, and the trial row as carrying one', async () => {
        const { user } = await pendingUser();
        const email = (await one('SELECT email FROM auth.users WHERE id=$1', [user])) as string;
        await one('INSERT INTO public.trial_entitlements(email,user_id) VALUES($1,$2) ON CONFLICT (email) DO UPDATE SET user_id=excluded.user_id', [email, user]);
        // A synthetic user-keyed table with two email fields: one row with both set, one with neither.
        await db.exec('CREATE TABLE IF NOT EXISTS public.zz_two_email_probe(user_id uuid, email text, contact_email text)');
        await one("INSERT INTO public.zz_two_email_probe VALUES($1,'a@example.invalid','b@example.invalid'),($1,NULL,NULL)", [user]);
        await one('DELETE FROM auth.users WHERE id=$1', [user]);
        try {
            const r = classifyRetainedData(await psqlScript(retainedDataSql(user, email)));
            expect(r.records.find((x) => x.type === 'public.zz_two_email_probe.user_id')).toEqual({ type: 'public.zz_two_email_probe.user_id', count: 2, withEmail: 1, verdict: 'gap' });
            expect(r.records.find((x) => x.type === 'public.trial_entitlements.email')).toMatchObject({ count: 1, withEmail: 1 });
            expect(r.records.find((x) => x.type === 'public.trial_entitlements.email_unlinked')).toMatchObject({ count: 1, withEmail: 1 });
        } finally { await db.exec('DROP TABLE public.zz_two_email_probe'); }
    });
    it('a user who still exists is FAIL (the Auth user is counted), and the read changes nothing', async () => {
        const { user } = await pendingUser();
        const email = (await one('SELECT email FROM auth.users WHERE id=$1', [user])) as string;
        const before = await one('SELECT count(*)::int FROM account_closure_attempts');
        const r = classifyRetainedData(await psqlScript(retainedDataSql(user, email)));
        expect(r.records.find((x) => x.type === 'auth.users.id')).toMatchObject({ count: 1, verdict: 'violation' });
        expect(r.verdict).toBe('FAIL');
        expect(await one('SELECT count(*)::int FROM account_closure_attempts')).toBe(before);
    });
});
