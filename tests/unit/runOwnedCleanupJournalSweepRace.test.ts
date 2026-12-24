// @vitest-environment node
/**
 * w7-time §1b (nightly audit Dec 23): two legs of ONE nightly run tear down at the same time. They share the run binding, and each
 * leg's teardown ends with the run-wide sweep (`finishRunSaveJournalCleanups`). When leg B's sweep lands between leg A's Auth
 * deletion and A's own journal delete, B re-keys and finishes A's journal, and A's delete is refused with 42501. Before the fix
 * A's cleanup failed closed (stopping its lane and J6) although nothing was left. the PM's ruling, option 1 narrowly: that 42501
 * counts as done ONLY via `journalDenialSettledVerdict` (this run/leg/owner/claim's deletion proven, residue zero, a fresh zero
 * owner-bound readback after the denial). Everything else keeps failing closed, at the same step as before.
 *
 * Both legs run the REAL cleanupRunOwnedAccount. The fake database models the 20261119200000 save-journal functions for many
 * accounts at once (claim / delete / count / resume-by-run), exactly as the SQL writes them; the real-SQL interleaving is
 * tests/db/save-journal-run-sweep-race-realpg.test.mjs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import {
    cleanupFailureStep, cleanupRunOwnedAccount, clearOwnDeletedAccountSaveJournal, clearSweptDeletedAccountSaveJournal, finishRunSaveJournalCleanups,
    saveJournalClaimId,
} from '../live/helpers/runOwnedCleanup';
import { canonicalRunKey } from '../live/helpers/saveJournalDenialVerdict';

const ENV = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'relativityE/speaksharp', GITHUB_RUN_ID: '51100986170', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_WORKFLOW_REF: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main' };
const BINDING = { repository: ENV.GITHUB_REPOSITORY, workflow: ENV.GITHUB_WORKFLOW_REF, runId: ENV.GITHUB_RUN_ID, runAttempt: '1', role: 'rwt-journey' };
const PREFIX = 'rwt-journey-';
const A = { uid: '00000000-0000-4000-8000-00000000000a', email: `${PREFIX}j4-a-1798000000000-51100986170@example.com` };
const B = { uid: '00000000-0000-4000-8000-00000000000b', email: `${PREFIX}j5-a-1798000000001-51100986170@example.com` };
const DELETE_FN = 'delete_deleted_account_save_journal_v1';
const COUNT_FN = 'count_account_save_journal_v1';
const RUN_RESUME_FN = 'resume_run_account_save_journal_cleanups_v1';

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const canon = (v: unknown): string => (v && typeof v === 'object' ? JSON.stringify(Object.entries(v as object).sort(([x], [y]) => x.localeCompare(y))) : JSON.stringify(v));
type Rpc = { data: unknown; error: { code?: string; message: string } | null };

/** One database shared by every leg: auth.users, the finished journal rows per account, and the cleanup claims. */
function database() {
    const auth = new Map<string, { email: string; app_metadata: Record<string, unknown> }>();
    const journal = new Map<string, number>();
    const claims = new Map<string, { binding: string | null; token: string }>();
    const add = (who: { uid: string; email: string }, rows: number, meta: Record<string, unknown> = { ct_run: BINDING }) => {
        auth.set(who.uid, { email: who.email, app_metadata: meta }); journal.set(who.uid, rows);
    };
    /** The 20261119200000 functions, as service_role. */
    const call = (fn: string, args: Record<string, unknown>): Rpc => {
        const uid = String(args.p_user_id ?? '');
        if (fn === 'claim_account_save_journal_cleanup_v1') {
            const u = auth.get(uid);
            if (!u) return { data: null, error: { code: 'P0002', message: 'account not found' } };
            const owner = (u.app_metadata.ct_run as object | undefined) ?? null;
            if (canon(args.p_run_binding ?? null) !== canon(owner)) return { data: null, error: { code: '42501', message: 'account is not owned by this run' } };
            claims.set(uid, { binding: owner ? canon(owner) : null, token: sha(String(args.p_token)) });
            return { data: null, error: null };
        }
        if (fn === DELETE_FN) {
            if (auth.has(uid)) return { data: null, error: { code: '55000', message: 'account still exists' } };
            const c = claims.get(uid);
            if (!c || c.token !== sha(String(args.p_token))) return { data: null, error: { code: '42501', message: 'account save journal not claimed by this run' } };
            journal.set(uid, 0); claims.delete(uid);
            return { data: 0, error: null };
        }
        if (fn === COUNT_FN) return { data: journal.get(uid) ?? 0, error: null };
        if (fn === RUN_RESUME_FN) {
            if (!args.p_run_binding || typeof args.p_run_binding !== 'object') return { data: null, error: { code: '22004', message: 'run binding required' } };
            const ids: string[] = [];
            for (const [id, c] of [...claims].sort(([x], [y]) => x.localeCompare(y))) {
                if (c.binding === canon(args.p_run_binding) && !auth.has(id)) { c.token = sha(String(args.p_token)); ids.push(id); }
            }
            return { data: { count: ids.length, ids }, error: null };
        }
        return { data: null, error: { code: '42883', message: 'function does not exist' } };
    };
    return { auth, journal, claims, add, call };
}

/**
 * One leg's own service-role admin client over the shared database. `afterDelete` runs right after this leg's Auth deletion (the
 * interleaving point); `rpc` may override one answer.
 */
function legAdmin(db: ReturnType<typeof database>, o: { afterDelete?: () => Promise<void>; rpc?: (fn: string, args: Record<string, unknown>, real: () => Rpc) => Rpc | undefined;
    /** Runs right after an rpc's answer came back (the sweep's interleaving point). */
    afterRpc?: (fn: string) => Promise<void>;
    /** May override one Auth read. */
    getUser?: (uid: string) => { data: unknown; error: { status?: number; code?: string; message: string } | null } | undefined } = {}) {
    const calls: string[] = [];
    const admin = {
        auth: { admin: {
            listUsers: async () => ({ data: { users: [] }, error: null }),
            getUserById: async (uid: string) => {
                const overridden = o.getUser?.(uid);
                if (overridden) return overridden;
                const u = db.auth.get(uid);
                return u ? { data: { user: { id: uid, email: u.email, app_metadata: u.app_metadata } }, error: null }
                    : { data: null, error: { status: 404, code: 'user_not_found', message: 'User not found' } };
            },
            deleteUser: async (uid: string) => { db.auth.delete(uid); calls.push('deleteUser'); if (o.afterDelete) await o.afterDelete(); return { error: null }; },
        } },
        from: (table: string) => ({
            delete: () => ({ eq: async () => ({ error: null }) }),
            select: (columns: string, opts?: { head?: boolean }) => ({ eq: async () => (opts?.head ? { count: 0, error: null }
                : { data: [], count: null, error: null }) }),
            table,
        }),
        rpc: vi.fn(async (fn: string, args: Record<string, unknown> = {}) => {
            calls.push(fn);
            const real = () => db.call(fn, args);
            const answer = o.rpc?.(fn, args, real) ?? real();
            if (o.afterRpc) await o.afterRpc(fn);
            return answer;
        }),
    };
    return { admin, calls };
}

const cleanup = (who: { uid: string; email: string }, admin: unknown) =>
    cleanupRunOwnedAccount({ admin: admin as never, capturedUid: who.uid, createdEmail: who.email, runOwnedPrefix: PREFIX });
const lines = () => (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
const verdictLines = () => lines().filter((l) => l.startsWith('RUN_OWNED_CLEANUP'));
const denialLines = () => lines().filter((l) => l.startsWith('RUN_SAVE_JOURNAL_DENIAL'));
/** The content-free acceptance lines: they name no sweep (the final exact-run inventory decides whether a claim is outstanding). */
const OWN_ACCEPTED = 'RUN_SAVE_JOURNAL_DENIAL denial accepted: proven scope, zero readback';
const SWEEP_ACCEPTED = 'RUN_SAVE_JOURNAL_SWEEP_DENIAL denial accepted: proven scope, zero readback';
const failed = async (p: Promise<unknown>) => p.then(() => { throw new Error('expected the cleanup to fail closed'); }, (e: Error) => e);

beforeEach(() => { for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('two legs of one run tearing down at once: the run-wide sweep race (w7-time §1b)', () => {
    it('CONTROL (serial, today\'s ordinary chain): A then B, both verified, no denial', async () => {
        const db = database(); db.add(A, 2); db.add(B, 1);
        await expect(cleanup(A, legAdmin(db).admin)).resolves.toBe(A.uid);
        await expect(cleanup(B, legAdmin(db).admin)).resolves.toBe(B.uid);
        expect(verdictLines()).toHaveLength(2);
        expect(denialLines()).toEqual([]);
        expect([...db.journal.values()]).toEqual([0, 0]);
        expect(db.claims.size).toBe(0);
    });

    it('FAIL-before / PASS-after: B\'s sweep lands between A\'s Auth deletion and A\'s journal delete; A\'s 42501 is settled only by a fresh zero readback', async () => {
        const db = database(); db.add(A, 2); db.add(B, 1);
        const legB = legAdmin(db);
        const legA = legAdmin(db, { afterDelete: async () => { await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid); } });
        // Before the fix this rejected at save_journal_delete:account_save_obligations, stopping A's lane and J6.
        await expect(cleanup(A, legA.admin)).resolves.toBe(A.uid);
        // B's own sweep finished A's journal (B re-keyed A's claim) ...
        expect(legB.calls).toEqual(['claim_account_save_journal_cleanup_v1', 'deleteUser', DELETE_FN, COUNT_FN, RUN_RESUME_FN, DELETE_FN, COUNT_FN]);
        // ... so A's own delete was refused, and A proved the end state with ONE owner-bound readback taken after the refusal.
        expect(legA.calls).toEqual(['claim_account_save_journal_cleanup_v1', 'deleteUser', DELETE_FN, COUNT_FN, RUN_RESUME_FN]);
        const countArgs = (legA.admin.rpc.mock.calls as Array<[string, Record<string, unknown>]>).filter(([fn]) => fn === COUNT_FN).map(([, a]) => a);
        expect(countArgs).toEqual([{ p_user_id: A.uid }]);
        expect(denialLines()).toEqual([OWN_ACCEPTED]);
        expect(verdictLines()).toHaveLength(2);                   // one verdict line per leg, as before
        expect(lines().some((l) => l.includes(A.uid) || l.includes(A.email))).toBe(false);
        expect([db.journal.get(A.uid), db.journal.get(B.uid), db.claims.size]).toEqual([0, 0, 0]);
    });

    it('NEGATIVE (nonzero): a sibling re-keyed A\'s claim but has not finished it; A\'s 42501 with rows still there FAILS, no verdict line', async () => {
        const db = database(); db.add(A, 2);
        const legA = legAdmin(db, { afterDelete: async () => { db.call(RUN_RESUME_FN, { p_run_binding: BINDING, p_token: randomBytes(32).toString('hex') }); } });
        const err = await failed(cleanup(A, legA.admin));
        expect(cleanupFailureStep(err)).toBe('save_journal_delete:account_save_obligations');
        expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): 42501 fail=journal_nonzero');
        expect(verdictLines()).toEqual([]);
        expect(denialLines()).toEqual([]);
        expect(db.journal.get(A.uid)).toBe(2);
        expect(legA.calls.at(-1)).toBe(COUNT_FN);                // stopped at the readback; no sweep after a failed cleanup
    });

    it('NEGATIVE (unreadable / uncounted readback after the denial): HOLD, same failed step, no verdict line', async () => {
        for (const [answer, reason] of [[{ data: null, error: { code: '57014', message: 'canceling statement' } }, 'readback_unreadable'],
            [{ data: null, error: null }, 'readback_uncounted'], [{ data: '0', error: null }, 'readback_uncounted']] as const) {
            (console.log as unknown as { mockClear: () => void }).mockClear();
            const db = database(); db.add(A, 2); db.add(B, 1);
            const legB = legAdmin(db);
            let denied = false;
            const legA = legAdmin(db, {
                afterDelete: async () => { await cleanup(B, legB.admin); },
                rpc: (fn, _args, real) => { if (fn === DELETE_FN) { const r = real(); denied = r.error?.code === '42501'; return r; }
                    return fn === COUNT_FN && denied ? answer as Rpc : undefined; },
            });
            const err = await failed(cleanup(A, legA.admin));
            expect(cleanupFailureStep(err)).toBe('save_journal_delete:account_save_obligations');
            expect(err.message).toBe(`cleanup account_save_obligations delete failed (fail closed): 42501 hold=${reason}`);
            expect(verdictLines()).toHaveLength(1);              // B's only; A's is never written on a HOLD
            expect(denialLines()).toEqual([]);
        }
    });

    it('NEGATIVE (a different error code): 42P01, 23503, 55000 are refused exactly as before, with no readback after the delete', async () => {
        for (const code of ['42P01', '23503', '55000']) {
            (console.log as unknown as { mockClear: () => void }).mockClear();
            const db = database(); db.add(A, 0);
            const legA = legAdmin(db, { rpc: (fn) => (fn === DELETE_FN ? { data: null, error: { code, message: 'x' } } : undefined) });
            const err = await failed(cleanup(A, legA.admin));
            expect(err.message).toBe(`cleanup account_save_obligations delete failed (fail closed): ${code}`);
            expect(legA.calls.at(-1)).toBe(DELETE_FN);
            expect(verdictLines()).toEqual([]);
        }
    });

    it('NEGATIVE (unbound account): a 42501 on an unbound claim is never settled, even with a zero journal (no sibling sweep can re-key it)', async () => {
        vi.unstubAllEnvs();                                         // a local run binds nothing
        const db = database(); db.add(A, 0, {});
        const legA = legAdmin(db, { rpc: (fn, args, real) => (fn === DELETE_FN ? db.call(fn, { ...args, p_token: 'f'.repeat(64) }) : real()) });
        const err = await failed(cleanup(A, legA.admin));
        expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): 42501 fail=no_sibling_sweep_scope');
        expect(verdictLines()).toEqual([]);
    });

    it('NEGATIVE (another run\'s sweep): another attempt of the same run never re-keys this run\'s claims, so nothing is settled for it', async () => {
        const db = database(); db.add(A, 2);
        const legA = legAdmin(db, { afterDelete: async () => {
            expect(db.call(RUN_RESUME_FN, { p_run_binding: { ...BINDING, runAttempt: '2' }, p_token: randomBytes(32).toString('hex') }).data).toEqual({ count: 0, ids: [] });
        } });
        await expect(cleanup(A, legA.admin)).resolves.toBe(A.uid);  // A's own secret still holds: the ordinary path, no denial
        expect(denialLines()).toEqual([]);
    });
});

/** SW: three legs of one run. L is a leftover (its leg died after its Auth deletion, before its journal delete); B and C tear down. */
const C = { uid: '00000000-0000-4000-8000-00000000000c', email: `${PREFIX}j6-a-1798000000002-51100986170@example.com` };
const L = '00000000-0000-4000-8000-0000000000aa';
const sweepDenialLines = () => lines().filter((l) => l.startsWith('RUN_SAVE_JOURNAL_SWEEP_DENIAL'));
const leftover = (db: ReturnType<typeof database>, rows: number) => {
    db.journal.set(L, rows); db.claims.set(L, { binding: canon(BINDING), token: sha(randomBytes(32).toString('hex')) });
};
/** A sibling's sweep stopped right after its re-key. */
const siblingRekey = (db: ReturnType<typeof database>) => db.call(RUN_RESUME_FN, { p_run_binding: BINDING, p_token: randomBytes(32).toString('hex') });
/** A sibling's whole sweep of L: re-key with its own secret, then the delete with it. */
const siblingFinishes = (db: ReturnType<typeof database>) => {
    const secret = randomBytes(32).toString('hex');
    db.call(RUN_RESUME_FN, { p_run_binding: BINDING, p_token: secret });
    expect(db.call(DELETE_FN, { p_user_id: L, p_token: secret })).toEqual({ data: 0, error: null });
};
const once = (f: () => Promise<void> | void) => { let done = false; return async (fn: string) => { if (fn === RUN_RESUME_FN && !done) { done = true; await f(); } }; };

describe('three legs of one run: a sibling sweep re-keys and finishes the claim this sweep re-keyed (SW, PM option A)', () => {
    it('FAIL-before / PASS-after: C\'s whole teardown runs between B\'s re-key and B\'s delete; B\'s 42501 settles only via the sweep verdict', async () => {
        const db = database(); db.add(B, 1); db.add(C, 1); leftover(db, 2);
        const legC = legAdmin(db);
        const legB = legAdmin(db, { afterRpc: once(async () => { await expect(cleanup(C, legC.admin)).resolves.toBe(C.uid); }) });
        // Before the fix this rejected `cleanup account_save_obligations delete failed (fail closed): 42501` after B's verdict line.
        await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid);
        expect(legC.calls.slice(-3)).toEqual([RUN_RESUME_FN, DELETE_FN, COUNT_FN]);                 // C finished L
        expect(legB.calls.slice(-3)).toEqual([RUN_RESUME_FN, DELETE_FN, COUNT_FN]);                 // B: refused, then ONE readback
        const countArgs = (legB.admin.rpc.mock.calls as Array<[string, Record<string, unknown>]>).filter(([fn]) => fn === COUNT_FN).map(([, a]) => a);
        expect(countArgs).toEqual([{ p_user_id: B.uid }, { p_user_id: L }]);
        expect(sweepDenialLines()).toEqual([SWEEP_ACCEPTED]);
        expect(verdictLines()).toHaveLength(2);
        expect(lines().filter((l) => l.startsWith('RUN_SAVE_JOURNAL_SWEEP finished='))).toEqual(['RUN_SAVE_JOURNAL_SWEEP finished=1', 'RUN_SAVE_JOURNAL_SWEEP finished=1']);
        expect(lines().some((l) => [B.uid, C.uid, L, B.email, C.email].some((x) => l.includes(x)))).toBe(false);
        expect([db.journal.get(L), db.journal.get(B.uid), db.journal.get(C.uid), db.claims.size]).toEqual([0, 0, 0, 0]);
    });

    it('NEGATIVE (sibling re-keyed, not finished): rows left, FAIL journal_nonzero at the same step; nothing deleted', async () => {
        const db = database(); db.add(B, 1); leftover(db, 2);
        const legB = legAdmin(db, { afterRpc: once(() => { expect(siblingRekey(db).data).toEqual({ count: 1, ids: [L] }); }) });
        const err = await failed(cleanup(B, legB.admin));
        expect(cleanupFailureStep(err)).toBe('save_journal_delete:account_save_obligations');
        expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): 42501 sweep_fail=journal_nonzero');
        expect(sweepDenialLines()).toEqual([]);
        expect([db.journal.get(L), db.claims.has(L)]).toEqual([2, true]);
    });

    it('CRASH AFTER RE-KEY with the journal already 0: the sweep verdict accepts it, but the claim row is still there (the exact-run inventory counts it)', async () => {
        const db = database(); db.add(B, 1); leftover(db, 0);
        const legB = legAdmin(db, { afterRpc: once(() => { siblingRekey(db); }) });
        await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid);
        expect(sweepDenialLines()).toEqual([SWEEP_ACCEPTED]);
        expect([db.journal.get(L), db.claims.has(L)]).toEqual([0, true]);
    });

    it('NEGATIVE (HOLD): no not-found Auth re-read of the id, or an unreadable / uncounted readback, keeps the sweep failed closed', async () => {
        const cases: Array<[NonNullable<Parameters<typeof legAdmin>[1]>, string]> = [
            [{ getUser: (uid) => (uid === L ? { data: null, error: { status: 500, code: 'unexpected_failure', message: 'x' } } : undefined) }, 'sweep_hold=deletion_unproven'],
            [{ getUser: (uid) => (uid === L ? { data: { user: { id: L, email: 'x' } }, error: null } : undefined) }, 'sweep_hold=deletion_unproven'],
            [{ rpc: (fn, args) => (fn === COUNT_FN && args.p_user_id === L ? { data: null, error: { code: '57014', message: 'x' } } : undefined) }, 'sweep_hold=readback_unreadable'],
            [{ rpc: (fn, args) => (fn === COUNT_FN && args.p_user_id === L ? { data: '0', error: null } : undefined) }, 'sweep_hold=readback_uncounted'],
        ];
        const got: string[] = [];
        for (const [o, reason] of cases) {
            const db = database(); db.add(B, 1); leftover(db, 2);
            const legB = legAdmin(db, { ...o, afterRpc: once(() => siblingFinishes(db)) });
            got.push(`${reason}: ${(await failed(cleanup(B, legB.admin))).message}`);
        }
        expect(got).toEqual(cases.map(([, reason]) => `${reason}: cleanup account_save_obligations delete failed (fail closed): 42501 ${reason}`));
    });

    it('NEGATIVE (another code on the sweep\'s delete): refused exactly as before, no readback, no verdict', async () => {
        const db = database(); db.add(B, 1); leftover(db, 2);
        const legB = legAdmin(db, { rpc: (fn, args) => (fn === DELETE_FN && args.p_user_id === L ? { data: null, error: { code: '55000', message: 'x' } } : undefined) });
        const err = await failed(cleanup(B, legB.admin));
        expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): 55000');
        expect(legB.calls.at(-1)).toBe(DELETE_FN);
    });

    it('NARROW: the sweep without the ordinary-teardown option (the interrupted-run recovery, the canary) answers the same collision exactly as before', async () => {
        const db = database(); db.add(C, 1); leftover(db, 2);
        const legC = legAdmin(db);
        const sweeper = legAdmin(db, { afterRpc: once(async () => { await cleanup(C, legC.admin); }) });
        const err = await failed(finishRunSaveJournalCleanups(sweeper.admin as never, BINDING));
        expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): 42501');
        expect(sweeper.calls).toEqual([RUN_RESUME_FN, DELETE_FN]);
        expect(sweepDenialLines()).toEqual([]);
    });
});

/**
 * CB (PM, on RF-0001): both wrappers take the secret separately from their proof. Before any delete call, the SHA-256 of the
 * secret actually supplied must be the claim the proof names (own path: the scope's and the deletion proof's claim id; sweep: the
 * claim its own resume call re-keyed to). Called here as the REAL exported wrappers over the modelled SQL, with a wrong secret.
 * FAIL-before: the wrapper sent the wrong secret to the delete, got 42501, read a zero journal and PASSed with the claim row left.
 */
describe('CB: the secret a wrapper presents is bound to the claim its proof names, before any delete', () => {
    const now = (() => { let t = 1_000; return () => (t += 1); })();
    /** A's claim held by `secret`, A already gone from Auth, its journal at `rows` (0: a zero readback is all a denial would see). */
    const claimed = (rows: number) => {
        const db = database(); db.add(A, rows);
        const secret = randomBytes(32).toString('hex');
        expect(db.call('claim_account_save_journal_cleanup_v1', { p_user_id: A.uid, p_run_binding: BINDING, p_token: secret }).error).toBeNull();
        db.auth.delete(A.uid);
        return { db, secret };
    };
    const ownProof = (secret: string) => {
        const scope = { run: canonicalRunKey(BINDING), leg: A.email, ownerId: A.uid, claimId: saveJournalClaimId(secret) };
        const deletion = { ...scope, provenAt: now() };
        return { scope, deletion, residue: { run: scope.run, leg: scope.leg, ownerId: A.uid, count: 0, readAt: now() } };
    };

    it('own path: a wrong secret makes NO delete call and FAILs wrong_claim (zero-row and two-row journals); the right secret then deletes', async () => {
        for (const rows of [0, 2]) {
            (console.log as unknown as { mockClear: () => void }).mockClear();
            const { db, secret } = claimed(rows);
            const leg = legAdmin(db);
            const err = await failed(clearOwnDeletedAccountSaveJournal(leg.admin as never, ownProof(secret), randomBytes(32).toString('hex'), now));
            expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): claim fail=wrong_claim');
            expect(cleanupFailureStep(err)).toBe('save_journal_delete:account_save_obligations');
            expect(leg.calls).toEqual([]);                                     // no delete, no readback
            expect(denialLines()).toEqual([]);
            expect([db.journal.get(A.uid), db.claims.has(A.uid)]).toEqual([rows, true]);   // the claim is still outstanding
            // Second attempt, same proof, the secret it names: the ordinary delete, no denial.
            await expect(clearOwnDeletedAccountSaveJournal(leg.admin as never, ownProof(secret), secret, now)).resolves.toBeUndefined();
            expect(leg.calls).toEqual([DELETE_FN, COUNT_FN]);
            expect([db.journal.get(A.uid), db.claims.has(A.uid)]).toEqual([0, false]);
        }
    });

    it('own path: the scope and the deletion proof must both name the presented claim; an uncomputable digest HOLDs, still no delete', async () => {
        const { db, secret } = claimed(0);
        const leg = legAdmin(db);
        const p = ownProof(secret);
        const other = saveJournalClaimId(randomBytes(32).toString('hex'));
        const got: string[] = [];
        for (const [label, proof, given] of [
            ['scope names another claim', { ...p, scope: { ...p.scope, claimId: other } }, secret],
            ['deletion proof names another claim', { ...p, deletion: { ...p.deletion, claimId: other } }, secret],
            ['scope claim empty', { ...p, scope: { ...p.scope, claimId: '' } }, secret],
            ['no secret', p, undefined],
            ['empty secret', p, ''],
        ] as const) got.push(`${label}: ${(await failed(clearOwnDeletedAccountSaveJournal(leg.admin as never, proof as never, given as never, now))).message}`);
        const msg = (r: string) => `cleanup account_save_obligations delete failed (fail closed): claim ${r}`;
        expect(got).toEqual([`scope names another claim: ${msg('fail=wrong_claim')}`, `deletion proof names another claim: ${msg('fail=wrong_claim')}`,
            `scope claim empty: ${msg('fail=wrong_claim')}`, `no secret: ${msg('hold=claim_digest_unknown')}`, `empty secret: ${msg('hold=claim_digest_unknown')}`]);
        expect(leg.calls).toEqual([]);
        expect(db.claims.has(A.uid)).toBe(true);
    });

    it('sweep path: a secret other than the one its resume call re-keyed to makes NO delete call and FAILs wrong_claim; the right one then deletes', async () => {
        const db = database(); leftover(db, 0);
        const resumeSecret = randomBytes(32).toString('hex');
        const answer = db.call(RUN_RESUME_FN, { p_run_binding: BINDING, p_token: resumeSecret });
        expect(answer.data).toEqual({ count: 1, ids: [L] });
        const sweeper = legAdmin(db);
        const proof = () => ({ authority: { binding: BINDING, ids: [L], answeredAt: now(), claimId: saveJournalClaimId(resumeSecret) },
            target: { binding: BINDING, ownerId: L }, residue: { ownerId: L, count: 0, readAt: now() } });
        const err = await failed(clearSweptDeletedAccountSaveJournal(sweeper.admin as never, proof(), randomBytes(32).toString('hex'), now));
        expect(err.message).toBe('cleanup account_save_obligations delete failed (fail closed): claim sweep_fail=wrong_claim');
        expect(cleanupFailureStep(err)).toBe('save_journal_delete:account_save_obligations');
        expect(sweeper.calls).toEqual([]);
        expect(sweepDenialLines()).toEqual([]);
        expect(db.claims.has(L)).toBe(true);
        const hold = await failed(clearSweptDeletedAccountSaveJournal(sweeper.admin as never, proof(), undefined as never, now));
        expect(hold.message).toBe('cleanup account_save_obligations delete failed (fail closed): claim sweep_hold=claim_digest_unknown');
        expect(sweeper.calls).toEqual([]);
        // Second attempt with the secret its resume call presented: the ordinary delete.
        await expect(clearSweptDeletedAccountSaveJournal(sweeper.admin as never, proof(), resumeSecret, now)).resolves.toBe('deleted');
        expect(sweeper.calls).toEqual([DELETE_FN, COUNT_FN]);
        expect([db.journal.get(L), db.claims.has(L)]).toEqual([0, false]);
    });

    it('wired sweep: the answer\'s claim is the digest of the very secret presented to the resume call (a sibling\'s collision still accepted)', async () => {
        const db = database(); db.add(B, 1); leftover(db, 2);
        const legB = legAdmin(db, { afterRpc: once(() => siblingFinishes(db)) });
        await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid);
        const rpcCalls = legB.admin.rpc.mock.calls as Array<[string, Record<string, unknown>]>;
        const resumeToken = rpcCalls.find(([fn]) => fn === RUN_RESUME_FN)?.[1].p_token;
        const sweepDelete = rpcCalls.filter(([fn, a]) => fn === DELETE_FN && a.p_user_id === L).map(([, a]) => a.p_token);
        expect(sweepDelete).toEqual([resumeToken]);
        expect(sweepDenialLines()).toEqual([SWEEP_ACCEPTED]);
    });
});

/**
 * A01 (PM, on set-claim-bind): the deletion proof both wrappers hand their verdict is an Auth re-read, and `data?.user ?? null`
 * read a malformed "success" ({data: undefined}, {data: {}}, {data: {user: undefined}}) as not-found. With a ZERO journal that was
 * the whole proof a 42501 needed: the denial was accepted on a deletion nobody proved. Now only the recognized not-found error or an
 * explicit `data.user === null` proves it (`authUserGoneVerdict`); everything else, a missing answer included, keeps the cleanup
 * failed closed. FAIL-before: every malformed case below resolved, printing the acceptance line.
 */
describe('A01: a malformed or missing Auth re-read never proves the deletion a 42501 acceptance needs (zero journal)', () => {
    const MALFORMED: ReadonlyArray<readonly [string, unknown]> = [
        ['{data: undefined, error: null}', { data: undefined, error: null }],
        ['{data: {}, error: null}', { data: {}, error: null }],
        ['{data: {user: undefined}, error: null}', { data: { user: undefined }, error: null }],
        ['{data: {user: null}} with no error field', { data: { user: null } }],
        ['no answer (undefined)', undefined],
        ['a 404 that is not the not-found answer', { data: { user: null }, error: { status: 404, code: 'route_missing', message: 'gateway' } }],
    ];
    /** Every Auth read of `who` after `when()` answers `answer` (the earlier reads, B's own identity checks, stay real). */
    const authAnswer = (admin: { auth: { admin: { getUserById: (uid: string) => Promise<unknown> } } }, who: string, answer: unknown, when: () => boolean = () => true) => {
        const real = admin.auth.admin.getUserById;
        admin.auth.admin.getUserById = async (uid: string) => (uid === who && when() ? answer : real(uid));
    };

    it('sweep path (crash after re-key, journal 0): each malformed re-read of the swept id HOLDs deletion_unproven; no acceptance line', async () => {
        const got: string[] = [];
        for (const [label, answer] of MALFORMED) {
            const db = database(); db.add(B, 1); leftover(db, 0);
            const legB = legAdmin(db, { afterRpc: once(() => { siblingRekey(db); }) });
            authAnswer(legB.admin as never, L, answer);
            const before = sweepDenialLines().length;
            const err = await cleanup(B, legB.admin).then(() => null, (e: Error) => e);
            got.push(`${label}: ${err ? err.message : 'resolved'} | ${sweepDenialLines().length - before} acceptance line(s) | claim kept ${db.claims.has(L)}`);
        }
        expect(got).toEqual(MALFORMED.map(([label]) =>
            `${label}: cleanup account_save_obligations delete failed (fail closed): 42501 sweep_hold=deletion_unproven | 0 acceptance line(s) | claim kept true`));
    });

    it('sweep path controls: the explicit {data: {user: null}, error: null} and the recognized not-found error still prove it (accepted)', async () => {
        for (const answer of [{ data: { user: null }, error: null }, { data: null, error: { status: 404, code: 'user_not_found', message: 'User not found' } }]) {
            const db = database(); db.add(B, 1); leftover(db, 0);
            const legB = legAdmin(db, { afterRpc: once(() => { siblingRekey(db); }) });
            authAnswer(legB.admin as never, L, answer);
            const before = sweepDenialLines().length;
            await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid);
            expect(sweepDenialLines().length - before).toBe(1);
        }
    });

    it('own path (B\'s sweep finishes A between A\'s Auth deletion and A\'s journal delete, journal 0): a malformed post-delete re-read fails post_delete_verify before any journal delete; no acceptance line', async () => {
        const got: string[] = [];
        for (const [label, answer] of MALFORMED) {
            const db = database(); db.add(A, 2); db.add(B, 1);
            const legB = legAdmin(db);
            let deleted = false;
            const legA = legAdmin(db, { afterDelete: async () => { deleted = true; await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid); } });
            authAnswer(legA.admin as never, A.uid, answer, () => deleted);
            const before = denialLines().length;
            const err = await cleanup(A, legA.admin).then(() => null, (e: Error) => e);
            got.push(`${label}: ${err ? cleanupFailureStep(err) : 'resolved'} | ${denialLines().length - before} acceptance line(s) | ${legA.calls.filter((c) => c === DELETE_FN).length} journal delete(s)`);
        }
        expect(got).toEqual(MALFORMED.map(([label]) => `${label}: post_delete_verify | 0 acceptance line(s) | 0 journal delete(s)`));
    });

    it('own path controls: an explicit null user or the recognized not-found error after the deletion still lets the 42501 be accepted', async () => {
        for (const answer of [{ data: { user: null }, error: null }, { data: null, error: { status: 404, code: 'user_not_found', message: 'User not found' } }]) {
            const db = database(); db.add(A, 2); db.add(B, 1);
            const legB = legAdmin(db);
            let deleted = false;
            const legA = legAdmin(db, { afterDelete: async () => { deleted = true; await expect(cleanup(B, legB.admin)).resolves.toBe(B.uid); } });
            authAnswer(legA.admin as never, A.uid, answer, () => deleted);
            const before = denialLines().length;
            await expect(cleanup(A, legA.admin)).resolves.toBe(A.uid);
            expect(denialLines().slice(before)).toEqual([OWN_ACCEPTED]);
        }
    });
});
