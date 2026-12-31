// @vitest-environment node
/**
 * Single-target nightly leg recovery (J7.a): the cleanup refuses BEFORE it writes anything, and its trial entitlement goes
 * only AFTER the Auth deletion is proven, and only while it is still the row read before any write, with no owner.
 *
 * Why: the shared cleanup deleted `trial_entitlements` before `deleteUser`, which the database's deletion guard can still
 * refuse. And an address-only delete after the deletion is unsafe: signing up again with the address re-binds the same row to
 * the new account. Both orders of that race are proven against the real schema in
 * tests/db/deleted-account-save-journal-cleanup-realpg.test.mjs; these controls drive the REAL cleanup against a fake admin
 * that records every call in order. Nothing reaches Supabase.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import type { RunBinding } from '../live/helpers/runBinding';
import { PRE_DELETE_TABLES, cleanupFailureStep, cleanupRunOwnedAccount, deleteUnownedTrialEntitlement } from '../live/helpers/runOwnedCleanup';
import { RWT_ACCOUNT_PREFIX } from '../live/helpers/rwtJourney';

const ENV = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'relativityE/speaksharp', GITHUB_RUN_ID: '42800000001', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_WORKFLOW_REF: 'relativityE/speaksharp/.github/workflows/rc-gates.yml@refs/heads/main' };
const B: RunBinding = { repository: ENV.GITHUB_REPOSITORY, workflow: ENV.GITHUB_WORKFLOW_REF, runId: ENV.GITHUB_RUN_ID, runAttempt: '1', role: 'rwt-journey' };
const EMAIL = `${RWT_ACCOUNT_PREFIX}adverse-mic-denied-1794310000000-42800000001@example.com`;
const UID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SHA = 'a'.repeat(40);
const RECOVERY = { originalBinding: B, dispatchSha: SHA, deleteAck: `RWT-INTERRUPTED-RUN-RECOVERY-DELETE@${SHA}`, minAgeMs: 135 * 60_000 };
const OPT_IN = { ...RECOVERY, refuseBeforeWrite: true as const };
const HOLD = 'cleanup_recovery_eligibility_unproven (HOLD)';
/** The entitlement's stamp as first read, and the stamp a later re-bind gives it. */
const STAMP = '2026-12-12T03:04:05.123456+00:00';
const LATER = '2026-12-14T00:00:00.654321+00:00';

type Take = { id: string; status: string; lease_id: string | null; recording_fenced_at: string | null };
type Options = {
    takes?: Take[]; leases?: Array<{ lease_id: string; heartbeat_at: string }>;
    /** The entitlement rows at the address; default one row owned by the account. */
    entitlement?: Array<{ email: string; user_id: string | null; updated_at?: string | null }>;
    failRead?: 'sessions' | 'active_recording_lease' | 'trial_entitlements';
    /** The deletion guard refuses: a writer became active after the early read. */
    guardRefuses?: boolean;
    /** The address is signed up again right after the Auth deletion: the orphaned row is re-bound to another account. */
    reboundAfterDelete?: boolean;
    /** ...and that account is deleted too: the row has no owner again, but it is no longer the row that was read. */
    reorphanedAfterDelete?: boolean;
    /** The account is already gone in Auth and its cleanup claim is still open (a restart). */
    alreadyDeleted?: boolean;
    failUnownedDelete?: boolean;
};

/** A fake account that logs every call in order. Writes are the entries that start with `WRITE`. */
function account(o: Options = {}) {
    const log: string[] = [];
    let gone = o.alreadyDeleted === true;
    const rows: Array<{ email: string; user_id: string | null; updated_at: string | null }> =
        (o.entitlement ?? [{ email: EMAIL.toLowerCase(), user_id: gone ? null : UID }]).map((r) => ({ updated_at: STAMP, ...r }));
    const user = { id: UID, email: EMAIL, created_at: new Date(Date.now() - 300 * 60_000).toISOString(), app_metadata: { provider: 'email', ct_run: B } };
    const failed = (table: string) => (o.failRead === table ? { data: null, count: null, error: { message: 'x' } } : null);
    const admin = {
        auth: { admin: {
            listUsers: vi.fn(),
            getUserById: async () => { log.push('read getUserById');
                return gone ? { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'x' } } : { data: { user }, error: null }; },
            deleteUser: async () => { log.push('WRITE deleteUser');
                if (o.guardRefuses) return { error: { message: 'Database error deleting user' } };
                gone = true;
                for (const r of rows) {
                    if (r.user_id !== UID) continue;
                    r.user_id = null;                                                              // ON DELETE SET NULL: the stamp is kept
                    if (o.reboundAfterDelete || o.reorphanedAfterDelete) { r.user_id = OTHER; r.updated_at = LATER; }   // the re-bind stamps it
                    if (o.reorphanedAfterDelete) r.user_id = null;                                  // that account deleted too
                }
                return { error: null }; },
        } },
        from: (table: string) => ({
            select: (columns: string, options?: { head?: boolean }) => ({ eq: async (column: string, value: unknown) => {
                log.push(`read ${table}.${options?.head ? 'count' : columns}`);
                const bad = failed(table);
                // An errored entitlement read that still carries a plausible row: the error alone must refuse.
                if (bad) return table === 'trial_entitlements' ? { ...bad, data: rows.map((r) => ({ ...r })) } : bad;
                // A residue readback (`head`) counts rows; after the deletion only an entitlement can remain.
                if (options?.head && table !== 'trial_entitlements') return { count: 0, error: null };
                if (table === 'sessions') return { data: (o.takes ?? []).map((t) => ({ ...t, created_at: null, expires_at: null, updated_at: null })), count: null, error: null };
                if (table === 'active_recording_lease') return { data: o.leases ?? [], count: null, error: null };
                if (table === 'trial_entitlements') {
                    const hit = rows.filter((r) => r[column as 'email'] === value);
                    return options?.head ? { count: hit.length, error: null } : { data: hit.map((r) => ({ ...r })), count: null, error: null };
                }
                return { data: [], count: 0, error: null };
            } }),
            delete: () => {
                const eqs: Array<[string, unknown]> = [];
                let nullColumn: string | null = null;
                // Awaited after one `.eq()`: the pre-delete by account id. Ended with `.select()`: the narrowed unowned delete.
                const chain = {
                    eq: (column: string, value: unknown) => { eqs.push([column, value]); return chain; },
                    is: (column: string, nothing: null) => { expect(nothing).toBeNull(); nullColumn = column; return chain; },
                    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => (async () => {
                        const [column, value] = eqs[0];
                        log.push(`WRITE ${table}.delete(${column})`);
                        for (let i = rows.length - 1; i >= 0; i--) if (table === 'trial_entitlements' && rows[i][column as 'user_id'] === value) rows.splice(i, 1);
                        return { error: null };
                    })().then(ok, no),
                    select: async () => {
                        log.push(`WRITE ${table}.delete(${eqs.map(([c]) => c).join(', ')}, ${nullColumn} is null)`);
                        if (o.failUnownedDelete) return { data: [], error: { code: '57014', message: 'x' } };   // an error is never read as "none removed"
                        const removed: Array<{ email: string }> = [];
                        for (let i = rows.length - 1; i >= 0; i--) {
                            const r = rows[i] as Record<string, unknown>;
                            if (eqs.every(([c, v]) => r[c] === v) && (nullColumn === null || r[nullColumn] === null)) removed.push({ email: rows.splice(i, 1)[0].email });
                        }
                        return { data: removed, error: null };
                    },
                };
                return chain;
            },
        }),
        rpc: async (fn: string) => {
            log.push(`${fn.startsWith('count_') || fn.startsWith('list_') ? 'read' : 'WRITE'} ${fn}`);
            if (fn === 'resume_run_account_save_journal_cleanups_v1') return { data: { count: 0, ids: [] }, error: null };
            if (fn === 'claim_account_save_journal_cleanup_v1' && gone) return { data: null, error: { code: 'P0002', message: 'account not found' } };
            if (fn === 'resume_account_save_journal_cleanup_v1' && !gone) return { data: null, error: { code: '55000', message: 'account still exists' } };
            return { data: 0, error: null };
        },
    };
    return { admin, log, rows, writes: () => log.filter((l) => l.startsWith('WRITE')) };
}

const run = (a: ReturnType<typeof account>, recovery?: Parameters<typeof cleanupRunOwnedAccount>[0]['recovery']) =>
    cleanupRunOwnedAccount({ admin: a.admin as never, capturedUid: UID, createdEmail: EMAIL, runOwnedPrefix: RWT_ACCOUNT_PREFIX, recovery });
const stepOf = async (p: Promise<unknown>) => p.then(() => 'resolved', (e) => cleanupFailureStep(e));
const UNOWNED = 'WRITE trial_entitlements.delete(email, updated_at, user_id is null)';
const PRE = 'WRITE trial_entitlements.delete(user_id)';

beforeEach(() => {
    // The recovery run: a different run from the one that owns the account, on main at the acknowledged commit.
    for (const [k, v] of Object.entries({ ...ENV, GITHUB_RUN_ID: '42800000009', GITHUB_SHA: SHA, GITHUB_REF: 'refs/heads/main' })) vi.stubEnv(k, v);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: Number(B.runId), run_attempt: 1,
        repository: { full_name: B.repository }, path: '.github/workflows/rc-gates.yml', status: 'completed', conclusion: 'cancelled' }) })));
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('single-target recovery (opt-in): refuse before any write', () => {
    it('an idle account with its own entitlement: claim, delete, then the unowned entitlement; nothing is pre-deleted', async () => {
        const a = account();
        await expect(run(a, OPT_IN)).resolves.toBe(UID);
        expect(a.writes()).toEqual(['WRITE claim_account_save_journal_cleanup_v1', 'WRITE deleteUser', UNOWNED, 'WRITE delete_deleted_account_save_journal_v1']);
        expect(a.rows).toEqual([]);
        // Every read the refusal rests on happened before the first write.
        const firstWrite = a.log.findIndex((l) => l.startsWith('WRITE'));
        for (const read of ['read sessions.id,status,lease_id,recording_fenced_at,created_at,expires_at,updated_at', 'read active_recording_lease.lease_id,heartbeat_at', 'read trial_entitlements.email,user_id,updated_at']) {
            const at = a.log.indexOf(read); expect([read, at >= 0 && at < firstWrite]).toEqual([read, true]);
        }
    });

    it.each([
        ['a lease row', { leases: [{ lease_id: '10000000-0000-4000-8000-000000000001', heartbeat_at: new Date().toISOString() }] }],
        ['an open take under a lease', { takes: [{ id: '20000000-0000-4000-8000-000000000001', status: 'active', lease_id: '10000000-0000-4000-8000-000000000001', recording_fenced_at: null }] }],
        ['an open take with no lease or fence', { takes: [{ id: '20000000-0000-4000-8000-000000000001', status: 'active', lease_id: null, recording_fenced_at: null }] }],
        ['a failed take that settles nothing', { takes: [{ id: '20000000-0000-4000-8000-000000000001', status: 'failed', lease_id: null, recording_fenced_at: null }] }],
        ['the takes read failing', { failRead: 'sessions' }],
        ['the lease read failing', { failRead: 'active_recording_lease' }],
        ['the entitlement read failing', { failRead: 'trial_entitlements' }],
        ['no entitlement at the address', { entitlement: [] }],
        ['an entitlement owned by another account', { entitlement: [{ email: EMAIL.toLowerCase(), user_id: OTHER }] }],
        ['an entitlement with no owner', { entitlement: [{ email: EMAIL.toLowerCase(), user_id: null }] }],
        ['an entitlement with no readable stamp', { entitlement: [{ email: EMAIL.toLowerCase(), user_id: UID, updated_at: null }] }],
        ['an entitlement whose stamp is not a time', { entitlement: [{ email: EMAIL.toLowerCase(), user_id: UID, updated_at: 'soon' }] }],
        ['two rows answering for the address', { entitlement: [{ email: EMAIL.toLowerCase(), user_id: UID }, { email: EMAIL.toLowerCase(), user_id: UID }] }],
    ] as Array<[string, Options]>)('HOLD with nothing written: %s', async (_name, options) => {
        const a = account(options);
        await expect(run(a, OPT_IN)).rejects.toThrow(HOLD);
        expect(a.writes()).toEqual([]);
        expect(a.rows).toEqual((options.entitlement ?? [{ email: EMAIL.toLowerCase(), user_id: UID }]).map((r) => ({ updated_at: STAMP, ...r })));
    });

    it('settled takes do not hold: completed, and failed under a lease or a fence', async () => {
        const a = account({ takes: [
            { id: '20000000-0000-4000-8000-000000000001', status: 'completed', lease_id: null, recording_fenced_at: null },
            { id: '20000000-0000-4000-8000-000000000002', status: 'failed', lease_id: '10000000-0000-4000-8000-000000000001', recording_fenced_at: null },
            { id: '20000000-0000-4000-8000-000000000003', status: 'failed', lease_id: null, recording_fenced_at: '2026-12-12T03:10:00Z' }] });
        await expect(run(a, OPT_IN)).resolves.toBe(UID);
    });

    it('a writer becomes active after the read: the guard refuses the delete and the entitlement is never touched', async () => {
        const a = account({ guardRefuses: true });
        expect(await stepOf(run(a, OPT_IN))).toBe('delete_user');
        expect(a.writes()).toEqual(['WRITE claim_account_save_journal_cleanup_v1', 'WRITE deleteUser']);
        expect(a.rows).toEqual([{ email: EMAIL.toLowerCase(), user_id: UID, updated_at: STAMP }]);
        // NEGATIVE CONTROL: the order every other caller keeps deletes the entitlement before that same refusal.
        const b = account({ guardRefuses: true });
        expect(await stepOf(run(b, RECOVERY))).toBe('delete_user');
        expect(b.writes()).toEqual(['WRITE claim_account_save_journal_cleanup_v1', PRE, 'WRITE deleteUser']);
        expect(b.rows).toEqual([]);
    });

    it('the address is signed up again after the deletion: nothing more is deleted and the run fails closed', async () => {
        const a = account({ reboundAfterDelete: true });
        expect(await stepOf(run(a, OPT_IN))).toBe('entitlement_rebound');
        expect(a.writes()).toEqual(['WRITE claim_account_save_journal_cleanup_v1', 'WRITE deleteUser', UNOWNED]);
        expect(a.rows).toEqual([{ email: EMAIL.toLowerCase(), user_id: OTHER, updated_at: LATER }]);     // the new owner's row is intact
    });

    it('the address was signed up again and that account deleted too: the row has no owner but is not the one read, so it stays', async () => {
        const a = account({ reorphanedAfterDelete: true });
        expect(await stepOf(run(a, OPT_IN))).toBe('entitlement_rebound');
        expect(a.writes()).toEqual(['WRITE claim_account_save_journal_cleanup_v1', 'WRITE deleteUser', UNOWNED]);
        expect(a.rows).toEqual([{ email: EMAIL.toLowerCase(), user_id: null, updated_at: LATER }]);
    });

    it('a failed unowned delete fails closed with a closed code', async () => {
        const a = account({ failUnownedDelete: true });
        expect(await stepOf(run(a, OPT_IN))).toBe('entitlement_unowned_delete');
        expect(a.rows).toEqual([{ email: EMAIL.toLowerCase(), user_id: null, updated_at: STAMP }]);
    });

    it('never together with the synthetic discard, whose take is still open: refused before anything is read or written', async () => {
        const a = account();
        await expect(run(a, { ...OPT_IN, syntheticDiscard: { accountDigest: 'b'.repeat(64) } })).rejects.toThrow('cleanup_recovery_options_conflict (fail closed)');
        expect(a.log).toEqual([]);
    });

    it('RESTART after the Auth deletion: the row was never read by this process, so nothing is deleted and the residue fails closed', async () => {
        const a = account({ alreadyDeleted: true });
        expect(await stepOf(run(a, OPT_IN))).toBe('residue_found:trial_entitlements');
        expect(a.writes()).toEqual(['WRITE resume_account_save_journal_cleanup_v1']);
        expect(a.rows).toEqual([{ email: EMAIL.toLowerCase(), user_id: null, updated_at: STAMP }]);
        // The same as every other caller's restart.
        const b = account({ alreadyDeleted: true });
        expect(await stepOf(run(b, RECOVERY))).toBe('residue_found:trial_entitlements');
        expect(b.writes()).toEqual(a.writes());
    });
});

describe('every other caller is unchanged', () => {
    it('the interrupted-run recovery keeps its order and does not refuse early', async () => {
        const a = account();
        await expect(run(a, RECOVERY)).resolves.toBe(UID);
        expect(a.writes()).toEqual(['WRITE claim_account_save_journal_cleanup_v1', PRE, 'WRITE deleteUser', 'WRITE delete_deleted_account_save_journal_v1']);
        expect(a.log).not.toContain('read trial_entitlements.email,user_id,updated_at');
        // A lease row is not an early refusal there: it proceeds to the claim and the delete, where the guard decides, as before.
        const b = account({ leases: [{ lease_id: '10000000-0000-4000-8000-000000000001', heartbeat_at: new Date().toISOString() }] });
        await expect(run(b, RECOVERY)).resolves.toBe(UID);
        expect(b.writes().slice(0, 3)).toEqual(['WRITE claim_account_save_journal_cleanup_v1', PRE, 'WRITE deleteUser']);
        // Nor is an entitlement another account owns: nothing of it is pre-deleted and the residue readback reports it, as before.
        const c = account({ entitlement: [{ email: EMAIL.toLowerCase(), user_id: OTHER }] });
        expect(await stepOf(run(c, RECOVERY))).toBe('residue_found:trial_entitlements');
        expect(c.rows).toEqual([{ email: EMAIL.toLowerCase(), user_id: OTHER, updated_at: STAMP }]);
    });

    it('ordinary teardown by the owning run keeps its order', async () => {
        for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
        const a = account();
        await expect(run(a)).resolves.toBe(UID);
        expect(a.writes().slice(0, 4)).toEqual(['WRITE claim_account_save_journal_cleanup_v1', PRE, 'WRITE deleteUser', 'WRITE delete_deleted_account_save_journal_v1']);
        expect(a.writes()).not.toContain(UNOWNED);
        expect(a.log).not.toContain('read trial_entitlements.email,user_id,updated_at');
    });

    it('only the single-target leg recovery opts in, and the pre-delete list is exactly the one table this path moves', () => {
        const source = (file: string) => readFileSync(resolve(__dirname, '../live/helpers', file), 'utf8');
        expect(source('rwtNightlyLegRecovery.ts').split('refuseBeforeWrite: true').length).toBe(2);
        expect(source('rwtInterruptedRunRecovery.ts')).not.toContain('refuseBeforeWrite');
        const others = ['rwtJourney.ts', 'rwtAdverseJourney.ts', 'rwtDisposableAccount.ts', 'proofAuthority.ts'].filter((f) => source(f).includes('refuseBeforeWrite'));
        expect(others).toEqual([]);
        // A second pre-delete table would be a write the opt-in path silently skips: adding one must be a decision here.
        expect([...PRE_DELETE_TABLES]).toEqual(['trial_entitlements']);
    });
});

describe('the unowned delete as the real client sends it', () => {
    it('one DELETE, by exact address AND the stamp read AND no owner, returning the removed rows', async () => {
        const requests: Array<{ method: string; url: URL; prefer: string | null }> = [];
        const answer = (rows: unknown) => async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input as RequestInfo, init);
            requests.push({ method: request.method, url: new URL(request.url), prefer: request.headers.get('prefer') });
            return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } });
        };
        const client = (rows: unknown) => createClient('https://project.supabase.co', 'service-role-placeholder', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: answer(rows) as typeof fetch } });
        expect(await deleteUnownedTrialEntitlement(client([{ email: EMAIL.toLowerCase() }]) as never, EMAIL.toUpperCase(), STAMP)).toBe(1);
        expect(await deleteUnownedTrialEntitlement(client([]) as never, EMAIL, STAMP)).toBe(0);
        for (const r of requests) {
            expect(r.method).toBe('DELETE');
            expect(r.url.pathname).toBe('/rest/v1/trial_entitlements');
            expect(Object.fromEntries(r.url.searchParams)).toEqual({ email: `eq.${EMAIL.toLowerCase()}`, updated_at: `eq.${STAMP}`, user_id: 'is.null', select: 'email' });
            expect(r.prefer).toContain('return=representation');
        }
        expect(requests).toHaveLength(2);
        // More than one row at a primary-key address, or anything that is not a list, is not an answer.
        await expect(deleteUnownedTrialEntitlement(client([{ email: 'a' }, { email: 'b' }]) as never, EMAIL, STAMP)).rejects.toThrow('cleanup trial_entitlements unowned delete failed (fail closed)');
        await expect(deleteUnownedTrialEntitlement(client({ email: 'a' }) as never, EMAIL, STAMP)).rejects.toThrow('cleanup trial_entitlements unowned delete failed (fail closed)');
    });
});

/**
 * The bound delete rests on one property of the product schema: a trial record that gets an owner is stamped
 * (`updated_at = now()`) in the same statement, and nothing else moves the stamp. These read the migrations and the product's
 * own code, so a new write path that re-owns the row without stamping it, or sets the stamp to anything but now(), fails here.
 * (The real-schema cases in tests/db prove the same for the signup trigger and for the deletion's SET NULL.)
 */
describe('the stamp names the row: every supported write that gives the trial record an owner stamps it', () => {
    const root = resolve(__dirname, '../..');
    const migrations = join(root, 'backend/supabase/migrations');
    /** Every statement in every migration that updates the trial record, with its SET clause. */
    const writes = readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort().flatMap((file) => {
        const sql = readFileSync(join(migrations, file), 'utf8').replace(/--[^\n]*/g, '');
        const found = [...sql.matchAll(/\bUPDATE\s+(?:public\.)?trial_entitlements\b[\s\S]*?;/gi),
            ...sql.matchAll(/\bINSERT\s+INTO\s+(?:public\.)?trial_entitlements\b[\s\S]*?;/gi)].map((m) => m[0]);
        return found.map((statement) => {
            const set = /\bSET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|;)/i.exec(statement)?.[1] ?? '';
            return { file, statement: statement.replace(/\s+/g, ' '), set: set.replace(/\s+/g, ' ') };
        });
    });

    it('in the migrations: an owner is never set without a stamp, and the stamp is only ever now()', () => {
        const reowning = writes.filter((w) => /\buser_id\s*=/.test(w.set));
        // The signup trigger (through its versions) and the closure re-bind: found, or this scan is reading nothing.
        expect(reowning.length).toBeGreaterThanOrEqual(2);
        expect(reowning.map((w) => w.file)).toContain('20261013180000_account_closure_tokens.sql');
        expect(reowning.filter((w) => !/\bupdated_at\s*=\s*now\(\)/i.test(w.set)).map((w) => `${w.file}: ${w.statement}`)).toEqual([]);
        const stamps = writes.flatMap((w) => [...w.set.matchAll(/\bupdated_at\s*=\s*([^,]+?)\s*(?:,|$)/gi)].map((m) => `${w.file}: ${m[1].trim().toLowerCase()}`));
        expect(stamps.length).toBeGreaterThanOrEqual(2);
        expect(stamps.filter((x) => !x.endsWith(': now()'))).toEqual([]);
        // No trigger stamps the row on its own: the only trigger on the table guards the closure reference.
        const triggers = readdirSync(migrations).filter((f) => f.endsWith('.sql')).flatMap((file) =>
            [...readFileSync(join(migrations, file), 'utf8').matchAll(/CREATE\s+TRIGGER\s+(\w+)[\s\S]*?\bON\s+(?:public\.)?trial_entitlements\b/gi)]
                .filter((m) => !/;/.test(m[0])).map((m) => m[1]));
        expect(triggers).toEqual(['keep_closure_trial_binding_v1']);
    });

    it('in the product code: no Edge function or frontend module writes the trial record directly', () => {
        const walk = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((name) => {
            const full = join(dir, name);
            if (name === 'node_modules' || name === 'dist') return [];
            return statSync(full).isDirectory() ? walk(full) : (/\.(ts|tsx|js|mjs)$/.test(name) ? [full] : []);
        }) : []);
        const files = [...walk(join(root, 'backend/supabase/functions')), ...walk(join(root, 'frontend/src'))];
        expect(files.length).toBeGreaterThan(100);
        expect(files.filter((f) => /from\(\s*['"`]trial_entitlements['"`]\s*\)/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length + 1))).toEqual([]);
    });
});
