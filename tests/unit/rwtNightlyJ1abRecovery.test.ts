// @vitest-environment node
/**
 * Run 51804393186 (J1.a and J1.b, one account): its ended run left one take active, anchored to its lease, with an admitted
 * save obligation, so the guarded delete was refused. The single-target route may close exactly that one take as a synthetic
 * discard inside the existing recovery cleanup, then delete as usual. These tests pin the target, the reader that may answer
 * `closable`, the route's gates for this target only, the J1.a/J1.b records and the converge base. The database side (both race
 * orders, the exact inventory, the post-delete journal clear) is tests/db/run-owned-take-close-recovery-realpg.test.mjs.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MIN_AGE_MS, recoveryDeleteAck, type AuthUserLike } from '../live/helpers/rwtInterruptedRunRecovery';
import { j1abRecoveryInput, nightlyLegBinding, ownerWriterSettlement, recoverNightlyLeg, stateWriterReport, stoppedTakeSettlement, storedCleanupIsPinned, type LegRecoveryAdmin } from '../live/helpers/rwtNightlyLegRecovery';
import { SYNTHETIC_DISCARD_LINE, canonicalUtcMicros, syntheticDiscardStoppedTake, syntheticDiscardTargetHolds } from '../live/helpers/runOwnedCleanup';

type Target = { slot: string; runId: string; attempt: number; leg: string; sourceSha: string; servedSha: string; accountLabel: string;
    manual?: boolean; stoppedTake?: string; legs?: readonly string[] };
const requireCjs = createRequire(import.meta.url);
const record = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-record.cjs')) as {
    NIGHTLY_LEG_RECOVERY_TARGET: Target; J1AB_RECOVERY_TARGET: Target; targetKey: (t?: unknown) => string | null;
    claimIsTarget: (c: unknown, t?: unknown) => boolean; legAccountDigest: (id: unknown, t?: unknown) => string | null;
    buildJ1abRecoveryRecords: (i: { claim: unknown; report: unknown; recovery: unknown }) => Record<string, unknown>[] | null;
};
type Converged = Promise<{ written: unknown; reason?: string; paths?: string[] }>;
const converge = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-converge.cjs')) as {
    DEC25_CLEANUP_BASE_BYTES: string; DEC25_CLEANUP_BASE_SHA256: string;
    convergeRecoveryState: (i: Record<string, unknown>) => Converged; convergeJ1abRecoveryState: (i: Record<string, unknown>) => Converged;
};
const T = record.J1AB_RECOVERY_TARGET;
const RUN = '51804393186';
const BUILD = '21ee29d367cdcf2afce61e55fd73b4e5fd14e13c';
const CLAIM = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-25T03:00:00Z', runId: RUN, attempt: 1, sourceSha: BUILD, servedSha: BUILD,
    policyDigest: 'faab848e6ebcc5bd7f06c074b8c214fad24fc8b42b590ac5fa647f780d724e2b' });
const NOW = Date.parse('2026-12-25T19:00:00Z');
const old = new Date(NOW - MIN_AGE_MS - 60_000).toISOString();
const SHA = 'c'.repeat(40);
const ACK = recoveryDeleteAck(SHA);
const D = 'rwt.example.org';
const BINDING = nightlyLegBinding(T as never)!;
const uuid = (n: number) => `0000000${n % 10}-cccc-4ddd-8eee-${String(n).padStart(12, '0')}`;
const address = (label: string, run = RUN) => `rwt-journey-${label}-1797700000000-${run}@${D}`;
const acct = (n: number, email: string, app_metadata: unknown = { ct_run: { ...BINDING } }): AuthUserLike =>
    ({ id: uuid(n), email, created_at: old, app_metadata: app_metadata as AuthUserLike['app_metadata'] });
const J1 = acct(1, address('open-mic'));
const PIN = record.legAccountDigest(uuid(1), T) as string;

/**
 * `others`: open claims on other live accounts. `own`: the target already holds a claim. `ownLeft`: its claim survives the delete.
 * `during`: claims other accounts gain (or lose) while the cleanup claims the target. Claiming an account that holds none adds one.
 */
const fakeAdmin = (initial: AuthUserLike[], journal: { others?: number; own?: boolean; ownLeft?: boolean; during?: number; rows?: number; resumeError?: string } = {}) => {
    const users = [...initial];
    let deleted = false;
    let own = journal.own ?? true;
    let others = journal.others ?? 0;
    const listUsers = vi.fn(async ({ page, perPage }: { page: number; perPage: number }) => ({ data: { users: users.slice((page - 1) * perPage, page * perPage) }, error: null }));
    const getUserById = vi.fn(async (id: string) => {
        const user = users.find((u) => u.id === id);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } };
    });
    const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
        if (fn === 'list_unresolved_rwt_feedback_fences_v1') return { data: [], error: null };
        if (fn === 'resume_account_save_journal_cleanup_v1') {
            if (journal.resumeError) return { data: null, error: { code: journal.resumeError } };
            return args?.p_user_id === initial[0].id && own ? { data: null, error: null } : { data: null, error: { code: 'P0002' } };
        }
        if (fn === 'count_account_save_journal_v1') return { data: journal.rows ?? 0, error: null };
        const live = others + (own && !deleted ? 1 : 0);
        return { data: { claims: live, live, unbound: 0, runs: [] }, error: null };
    });
    const admin = { auth: { admin: { listUsers, getUserById } }, rpc } as unknown as LegRecoveryAdmin;
    const cleanup = vi.fn(async ({ capturedUid, recovery }: { capturedUid: string; recovery?: { claimCountsUnchanged?: () => Promise<boolean> } }) => {
        own = true;
        others += journal.during ?? 0;
        if (recovery?.claimCountsUnchanged && !(await recovery.claimCountsUnchanged())) throw new Error('cleanup_recovery_eligibility_unproven (HOLD)');
        own = journal.ownLeft ?? false;
        users.splice(users.findIndex((u) => u.id === capturedUid), 1);
        deleted = true;
        return capturedUid;
    });
    return { admin, cleanup, users, rpc };
};
const terminal = async () => 'terminal' as const;
const closable = async () => 'closable' as const;
const recover = (p: Partial<Parameters<typeof recoverNightlyLeg>[0]> & { admin: LegRecoveryAdmin }) =>
    recoverNightlyLeg({ nowMs: NOW, ack: ACK, sha: SHA, domain: D, claim: CLAIM, runState: terminal, accountDigest: PIN, target: T as never, writerSettlement: closable,
        storedCleanup: async () => converge.DEC25_CLEANUP_BASE_BYTES, ...p });
const tables = (answers: { leases?: unknown; takes?: unknown }) => vi.fn((table: string) => ({
    select: () => ({ eq: async () => ({ data: table === 'active_recording_lease' ? answers.leases ?? [] : answers.takes ?? [], error: null }) }),
}));
const take = (status: string, lease: string | null = 'l1', fenced: string | null = null) => ({ id: 's', status, lease_id: lease, recording_fenced_at: fenced });
const J1_SHAPE = [take('completed'), take('completed'), take('completed'), take('failed'), take('active')];

describe('the J1.a/J1.b target is exactly run 51804393186 on 21ee29d3', () => {
    it('pins the run, attempt, release, label, both legs and the synthetic discard', () => {
        expect(T).toEqual({ slot: '2026-12-25T03:00:00Z', runId: RUN, attempt: 1, leg: 'J1.a', sourceSha: BUILD, servedSha: BUILD,
            accountLabel: 'open-mic', manual: true, stoppedTake: 'synthetic-discard', auditedExpiresAt: '2026-12-25T15:22:55.363970Z', auditedFencedAt: '2026-12-25T15:18:28.010697Z', auditedFenceReason: 'displaced', legs: ['J1.a', 'J1.b'] });
        expect(Object.isFrozen(T) && Object.isFrozen(T.legs)).toBe(true);
        expect(record.targetKey(T)).toBe('2026-12-25-run-51804393186');
        expect(record.claimIsTarget(CLAIM, T)).toBe(true);
        expect(record.claimIsTarget({ ...CLAIM, servedSha: 'f'.repeat(40) }, T)).toBe(false);
        expect(record.claimIsTarget({ ...CLAIM, attempt: 2 }, T)).toBe(false);
        // The active J7.c target is unchanged and carries no stopped-take close.
        expect(record.NIGHTLY_LEG_RECOVERY_TARGET.stoppedTake).toBeUndefined();
    });
});

describe('stoppedTakeSettlement: `closable` only for one active anchored take, never `settled`', () => {
    const read = (answers: Parameters<typeof tables>[0]) => stoppedTakeSettlement({ from: tables(answers) })({ id: uuid(1), binding: BINDING });
    it('the J1 shape (no lease, 3 completed, 1 failed, 1 active anchored) is closable', async () => {
        expect(await read({ takes: J1_SHAPE })).toBe('closable');
        expect(await read({ takes: [take('failed'), take('active', null, '2026-12-25T15:20:00Z')] })).toBe('closable');
    });
    it('a held lease is active; two open takes, an unanchored take, an unknown status or a bad read are unverifiable', async () => {
        expect(await read({ leases: [{ lease_id: 'l1' }], takes: J1_SHAPE })).toBe('active');
        expect(await read({ takes: [...J1_SHAPE, take('active')] })).toBe('unverifiable');
        expect(await read({ takes: [take('completed'), take('active', null, null)] })).toBe('unverifiable');
        expect(await read({ takes: [take('completed'), take('pending')] })).toBe('unverifiable');
        expect(await read({ takes: [take('completed')] })).toBe('unverifiable');
        expect(await read({ takes: 'nope' })).toBe('unverifiable');
        expect(await stoppedTakeSettlement({})({ id: uuid(1), binding: BINDING })).toBe('unverifiable');
    });
    it('the default reader still never answers settled or closable for the same shape', async () => {
        expect(await ownerWriterSettlement({ from: tables({ takes: J1_SHAPE }) })({ id: uuid(1), binding: BINDING })).toBe('active');
        expect(await ownerWriterSettlement({ from: tables({ takes: J1_SHAPE.slice(0, 4) }) })({ id: uuid(1), binding: BINDING })).toBe('unverifiable');
    });
});

describe('the route closes the one take only for this target, only when closable, and clears only with no claim left', () => {
    it('closable on the J1 target: the cleanup is asked for the pinned synthetic discard, then CLEARED', async () => {
        const { admin, cleanup } = fakeAdmin([J1]);
        const r = await recover({ admin, cleanup: cleanup as never });
        expect(r).toMatchObject({ status: 'CLEARED', found: 1, deleted: 1, remaining: 0, leg: 'J1.a', runId: RUN });
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(cleanup.mock.calls[0][0]).toMatchObject({ capturedUid: uuid(1), runOwnedPrefix: 'rwt-journey-open-mic-',
            recovery: { originalBinding: BINDING, dispatchSha: SHA, deleteAck: ACK, syntheticDiscard: { accountDigest: PIN } } });
    });
    it('settled (not closable) on the J1 target deletes without asking for a close', async () => {
        const { admin, cleanup } = fakeAdmin([J1]);
        expect((await recover({ admin, cleanup: cleanup as never, writerSettlement: async () => 'settled' })).status).toBe('CLEARED');
        expect(cleanup.mock.calls[0][0].recovery.syntheticDiscard).toBeUndefined();
        expect(cleanup.mock.calls[0][0].recovery.refuseBeforeWrite).toBe(true);
    });
    it('the default reader is the stopped-take reader for this target', async () => {
        const { admin, cleanup } = fakeAdmin([J1]);
        (admin as unknown as { from: unknown }).from = tables({ takes: J1_SHAPE });
        expect((await recover({ admin, cleanup: cleanup as never, writerSettlement: undefined })).status).toBe('CLEARED');
        expect(cleanup.mock.calls[0][0].recovery.syntheticDiscard).toEqual({ accountDigest: PIN });
        expect(cleanup.mock.calls[0][0].recovery.refuseBeforeWrite).toBeUndefined();
    });
    it('closable on any other target holds, and nothing is deleted', async () => {
        const other = record.NIGHTLY_LEG_RECOVERY_TARGET;
        const otherBinding = nightlyLegBinding(other as never)!;
        const acc = { ...acct(9, `rwt-journey-${other.accountLabel}-1797700000000-${other.runId}@${D}`, { ct_run: { ...otherBinding } }) };
        const { admin, cleanup } = fakeAdmin([acc], { own: false });
        const claim = { schema: 'speaksharp-nightly-claim/v1', slot: other.slot, runId: other.runId, attempt: 1, sourceSha: other.sourceSha, servedSha: other.servedSha };
        const r = await recover({ admin, cleanup: cleanup as never, target: other as never, claim, accountDigest: record.legAccountDigest(uuid(9), other) });
        expect(r.status).toBe('HOLD_WRITER_UNSETTLED');
        expect(cleanup).not.toHaveBeenCalled();
    });
    it('active, unverifiable or a throwing reader holds', async () => {
        for (const reader of [async () => 'active' as const, async () => 'unverifiable' as const, async () => { throw new Error('x'); }]) {
            const { admin, cleanup } = fakeAdmin([J1]);
            expect((await recover({ admin, cleanup: cleanup as never, writerSettlement: reader as never })).status).toBe('HOLD_WRITER_UNSETTLED');
            expect(cleanup).not.toHaveBeenCalled();
        }
    });
    it('another live account of the run holds before anything (its claim could be this run\'s)', async () => {
        const { admin, cleanup } = fakeAdmin([J1, acct(2, address('returning-signout'))]);
        expect((await recover({ admin, cleanup: cleanup as never })).status).toBe('HOLD_RUN_RESIDUE');
        expect(cleanup).not.toHaveBeenCalled();
    });
    // Run 51854870996: two live claims, one the target's and one on an account this route may never touch.
    it.each([1, 3])('%i open claims on other accounts: the target alone is cleared, asked about by its own id, address and run', async (others) => {
        const { admin, cleanup, rpc } = fakeAdmin([J1], { others });
        expect(await recover({ admin, cleanup: cleanup as never })).toMatchObject({ status: 'CLEARED', deleted: 1, remaining: 0 });
        expect(cleanup).toHaveBeenCalledTimes(1);
        const asked = rpc.mock.calls.filter(([fn]) => fn !== 'list_unresolved_rwt_feedback_fences_v1' && fn !== 'list_unfinished_account_save_journal_cleanup_runs_v1');
        expect(asked.map(([fn, a]) => [fn, a?.p_user_id])).toEqual([['resume_account_save_journal_cleanup_v1', J1.id], ['count_account_save_journal_v1', J1.id]]);
        expect(asked[0][1]).toMatchObject({ p_email: J1.email, p_run_binding: BINDING });
    });
    it('no live claim at all holds before the cleanup', async () => {
        const { admin, cleanup } = fakeAdmin([J1], { own: false });
        expect(await recover({ admin, cleanup: cleanup as never })).toMatchObject({ status: 'HOLD_RESIDUE_UNREADABLE', residueReason: 'live_claims' });
        expect(cleanup).not.toHaveBeenCalled();
    });
    it.each([
        ['the open claims were all other accounts\'', { others: 1, own: false }],
        ['another account\'s claim appeared meanwhile', { others: 1, during: 1 }],
        ['another account\'s claim went away meanwhile', { others: 2, during: -1 }],
    ] as const)('the open-claim counts changed, so nothing is deleted: %s', async (_label, journal) => {
        const { admin, cleanup, users } = fakeAdmin([J1], { ...journal });
        expect(await recover({ admin, cleanup: cleanup as never })).toMatchObject({ status: 'HOLD_RECOVERY_ELIGIBILITY', deleted: 0 });
        expect(users).toHaveLength(1);
    });
    it('a refused claim (wrong or missing binding, not a test account) is never a clear, and nothing is deleted', async () => {
        const { admin, users } = fakeAdmin([J1], { others: 1 });
        const cleanup = vi.fn(async () => { throw new Error('cleanup account_save_journal claim failed (fail closed): 42501'); });
        const r = await recover({ admin, cleanup: cleanup as never });
        expect(r.status).not.toBe('CLEARED');
        expect(r.deleted).toBe(0);
        expect(users).toHaveLength(1);
    });
    it('after the delete, only the target\'s own proof clears it: a claim or a row still there, or an unreadable answer, does not', async () => {
        const run = async (journal: Parameters<typeof fakeAdmin>[1]) => { const f = fakeAdmin([J1], journal); return recover({ admin: f.admin, cleanup: f.cleanup as never }); };
        expect(await run({ others: 1, ownLeft: true })).toMatchObject({ status: 'FAILED', remaining: 1 });
        expect(await run({ others: 1, rows: 1 })).toMatchObject({ status: 'DELETED_READBACK_UNPROVEN' });
        for (const resumeError of ['42501', '55000', '22023', 'PGRST202', 'XX000']) {
            expect({ resumeError, status: (await run({ others: 1, resumeError })).status }).toEqual({ resumeError, status: 'DELETED_READBACK_UNPROVEN' });
        }
    });
    it('the real cleanup asks right after its claim and before any close or delete, and anything but true holds', () => {
        const src = readFileSync(resolve(__dirname, '../live/helpers/runOwnedCleanup.ts'), 'utf8');
        const claimed = src.indexOf('await claimSaveJournalCleanup(admin, capturedUid,');
        const asked = src.indexOf('(await params.recovery.claimCountsUnchanged().catch(() => false)) !== true');
        expect(claimed).toBeGreaterThan(0);
        expect(asked).toBeGreaterThan(claimed);
        for (const later of ['takes = await syntheticDiscardStoppedTake(', 'for (const table of PRE_DELETE_TABLES)', 'admin.auth.admin.deleteUser(capturedUid)']) {
            expect(src.indexOf(later)).toBeGreaterThan(asked);
        }
    });
    it('a cleanup HOLD (the original attempt end unproven, or not exactly one closable take) is a HOLD, never a clear', async () => {
        const { admin } = fakeAdmin([J1]);
        const cleanup = vi.fn(async () => { throw new Error('cleanup_recovery_eligibility_unproven (HOLD)'); });
        expect((await recover({ admin, cleanup: cleanup as never })).status).toBe('HOLD_RECOVERY_ELIGIBILITY');
    });
    it('no ack, no pin or a wrong pin never reaches the cleanup', async () => {
        for (const over of [{ ack: '' }, { accountDigest: null }, { accountDigest: record.legAccountDigest(uuid(2), T) }]) {
            const { admin, cleanup } = fakeAdmin([J1]);
            expect((await recover({ admin, cleanup: cleanup as never, ...over })).status).not.toBe('CLEARED');
            expect(cleanup).not.toHaveBeenCalled();
        }
    });
});

const CLEARED = { mode: 'delete', status: 'CLEARED', runId: RUN, attempt: 1, leg: 'J1.a', scanned: 3, found: 1, deleted: 1, remaining: 0, otherLegs: 0, nearMiss: 0, residueReason: null };
const RECOVERY = { runId: '51900000000', attempt: 1, sha: SHA };

describe('one clear writes the J1.a and J1.b records, both or neither', () => {
    it('both records, each for its own leg, same proof', () => {
        const records = record.buildJ1abRecoveryRecords({ claim: CLAIM, report: CLEARED, recovery: RECOVERY })!;
        expect(records.map((r) => r.leg)).toEqual(['J1.a', 'J1.b']);
        for (const r of records) expect(r).toMatchObject({ runId: RUN, slot: CLAIM.slot, sourceSha: BUILD, servedSha: BUILD, outcome: 'cleared', evidence: { found: 1, deleted: 1, remaining: 0 } });
    });
    it('nothing for a hold, a J1.b report, another run or the original run as writer', () => {
        expect(record.buildJ1abRecoveryRecords({ claim: CLAIM, report: { ...CLEARED, status: 'HOLD_RUN_RESIDUE' }, recovery: RECOVERY })).toBeNull();
        expect(record.buildJ1abRecoveryRecords({ claim: CLAIM, report: { ...CLEARED, leg: 'J1.b' }, recovery: RECOVERY })).toBeNull();
        expect(record.buildJ1abRecoveryRecords({ claim: { ...CLAIM, runId: '1' }, report: CLEARED, recovery: RECOVERY })).toBeNull();
        expect(record.buildJ1abRecoveryRecords({ claim: CLAIM, report: CLEARED, recovery: { ...RECOVERY, runId: RUN } })).toBeNull();
        expect(record.buildJ1abRecoveryRecords({ claim: CLAIM, report: null, recovery: RECOVERY })).toBeNull();
    });
});

describe('the exact audited candidate, and negatives for another account, run or attempt', () => {
    it('only the open-mic account of this run and attempt, with the pinned id, is the candidate', async () => {
        const cases: Array<[AuthUserLike, string]> = [
            [acct(1, address('open-mic', '51804393187'), { ct_run: { ...BINDING, runId: '51804393187' } }), 'NOTHING_FOUND'],
            [acct(1, address('open-mic'), { ct_run: { ...BINDING, runAttempt: '2' } }), 'HOLD_IDENTITY_UNPROVEN'],
            [acct(1, address('open-mic'), {}), 'HOLD_IDENTITY_UNPROVEN'],
            [acct(1, address('open-mic').replace(D, 'gmail.com')), 'HOLD_IDENTITY_UNPROVEN'],
            [acct(3, address('open-mic')), 'HOLD_IDENTITY_MISMATCH'],
            [{ ...J1, created_at: new Date(NOW - 60_000).toISOString() }, 'HOLD_NOT_ELIGIBLE'],
        ];
        for (const [user, status] of cases) {
            const { admin, cleanup } = fakeAdmin([user]);
            expect({ status: (await recover({ admin, cleanup: cleanup as never })).status }).toEqual({ status });
            expect(cleanup).not.toHaveBeenCalled();
        }
        // Two exact candidates (the pinned one and another) are ambiguous, never a pick.
        const two = fakeAdmin([J1, acct(4, address('open-mic').replace('1797700000000', '1797700000001'))]);
        expect((await recover({ admin: two.admin, cleanup: two.cleanup as never })).status).toBe('HOLD_AMBIGUOUS');
    });
    it('the pin is per run and leg: the same id under another target never matches', () => {
        expect(record.legAccountDigest(uuid(1), T)).not.toBe(record.legAccountDigest(uuid(1), record.NIGHTLY_LEG_RECOVERY_TARGET));
        expect(record.legAccountDigest(uuid(1), T)).not.toBe(record.legAccountDigest(uuid(1), { ...T, leg: 'J1.b' }));
        expect(record.legAccountDigest('not-a-uuid', T)).toBeNull();
    });
});

describe('the entry point refuses before any credential without its own pin, the acknowledgement or the report file', () => {
    const base = { authorityOk: true, deleteAuthorized: true, pin: 'a'.repeat(64), reportFile: '/tmp/r.json', hasUrl: true, hasServiceRole: true };
    it('all present: go on, with the pin and file as given', () => {
        expect(j1abRecoveryInput(base)).toEqual({ ok: true, pin: 'a'.repeat(64), reportFile: '/tmp/r.json' });
    });
    it('a missing or malformed pin, no ack, refused authority, no report file or no credential refuses, echoing nothing', () => {
        for (const over of [{ pin: undefined }, { pin: '' }, { pin: 'A'.repeat(64) }, { pin: 'a'.repeat(63) }, { pin: 'a'.repeat(64) + ' ' },
            { deleteAuthorized: false }, { authorityOk: false }, { reportFile: '' }, { reportFile: undefined }, { hasUrl: false }, { hasServiceRole: false }]) {
            const r = j1abRecoveryInput({ ...base, ...over } as never);
            expect({ over, ok: r.ok }).toEqual({ over, ok: false });
            expect(JSON.stringify(r)).not.toContain('aaaa');
        }
    });
    it('the state writer gets exactly the 8 content-free keys', () => {
        const r = { status: 'CLEARED', mode: 'delete', runId: RUN, attempt: 1, leg: 'J1.a', scanned: 9, found: 1, deleted: 1, remaining: 0, otherLegs: 0, nearMiss: 0, residueReason: null } as const;
        expect(Object.keys(stateWriterReport(r as never)).sort()).toEqual(['attempt', 'deleted', 'found', 'leg', 'mode', 'remaining', 'runId', 'status']);
    });
});


// ---------------------------------------------------------------------------------------------------------------------------
// Review point 1: a distinct synthetic-discard path under the product's own expiry rule, with no writer-stop or save evidence.
// Review point 2: the exact pinned account and the exact audited shape, re-read at mutation time.
// ---------------------------------------------------------------------------------------------------------------------------
describe('syntheticDiscardTargetHolds: only the pinned account of the pinned run', () => {
    const EMAIL = address('open-mic');
    it('the audited id, exact address, exact binding and protected pin hold', () => {
        expect(syntheticDiscardTargetHolds({ accountDigest: PIN }, uuid(1), EMAIL, BINDING)).toBe(true);
    });
    it('a wrong, malformed or missing pin, another id, address, run, attempt or role never holds', () => {
        const cases: Array<[unknown, string, string, Record<string, string>]> = [
            [record.legAccountDigest(uuid(2), T), uuid(1), EMAIL, BINDING], [PIN.toUpperCase(), uuid(1), EMAIL, BINDING], ['', uuid(1), EMAIL, BINDING],
            [undefined, uuid(1), EMAIL, BINDING], [record.legAccountDigest(uuid(1), { ...T, leg: 'J1.b' }), uuid(1), EMAIL, BINDING],
            [PIN, uuid(2), EMAIL, BINDING], [PIN, uuid(1), address('returning-signout'), BINDING], [PIN, uuid(1), address('open-mic', '51804393187'), BINDING],
            [PIN, uuid(1), EMAIL, { ...BINDING, runId: '51804393187' }], [PIN, uuid(1), EMAIL, { ...BINDING, runAttempt: '2' }],
            [PIN, uuid(1), EMAIL, { ...BINDING, role: 'canary' }], [PIN, uuid(1), EMAIL, { ...BINDING, workflow: BINDING.workflow.replace('nightly-node', 'rc-gates') }],
        ];
        for (const [pin, id, email, binding] of cases) expect({ pin, id, email, binding, holds: syntheticDiscardTargetHolds({ accountDigest: pin }, id, email, binding as never) })
            .toEqual({ pin, id, email, binding, holds: false });
    });
});

describe('canonicalUtcMicros: a database timestamp to the microsecond, never through Date', () => {
    it('keeps every microsecond and accepts only UTC', () => {
        expect(canonicalUtcMicros('2026-12-25T15:22:55.36397+00:00')).toBe('2026-12-25T15:22:55.363970Z');
        expect(canonicalUtcMicros('2026-12-25 15:22:55.36397+00')).toBe('2026-12-25T15:22:55.363970Z');
        expect(canonicalUtcMicros('2026-12-25T15:22:55.363970Z')).toBe('2026-12-25T15:22:55.363970Z');
        expect(canonicalUtcMicros('2026-12-25T15:22:55+00:00')).toBe('2026-12-25T15:22:55.000000Z');
        for (const v of ['2026-12-25T10:22:55.36397-05:00', '2026-12-25T15:22:55.3639701+00:00', '2026-12-25T15:22+00:00', '', null, 17])
            expect({ v, out: canonicalUtcMicros(v) }).toEqual({ v, out: null });
        // A JS Date would have lost the last three digits.
        expect(new Date('2026-12-25T15:22:55.36397Z').toISOString()).toBe('2026-12-25T15:22:55.363Z');
    });
});

describe('syntheticDiscardStoppedTake: the exact audited shape, the product\'s expiry rule, one guarded update', () => {
    // As PostgREST returns it: Postgres drops the trailing zero of the microseconds.
    const AUDITED = '2026-12-25T15:22:55.36397+00:00';
    const FENCE = '2026-12-25T15:18:28.010697+00:00';
    const row = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, status, lease_id: 'l', recording_fenced_at: null, recording_fenced_reason: null, expires_at: AUDITED, ...over });
    const J1_ROWS = () => [row('a', 'completed'), row('b', 'completed'), row('c', 'completed'), row('d', 'failed'),
        row('e', 'active', { recording_fenced_at: FENCE, recording_fenced_reason: 'displaced' })];
    type Opts = { leases?: unknown[]; journal?: unknown; journalError?: boolean; profiles?: unknown[]; noRpc?: boolean;
        before?: (rows: Array<Record<string, unknown>>) => void };
    /** A server with the account's rows; the update matches only the row that is still active and expired before the cutoff. */
    const server = (rows: Array<Record<string, unknown>>, o: Opts = {}) => {
        const updates: unknown[] = [];
        const from = (table: string) => ({
            select: () => ({ eq: async () => ({ data: table === 'sessions' ? rows.map((r) => ({ ...r })) : table === 'user_profiles'
                ? (o.profiles ?? [{ id: uuid(1), stripe_customer_id: null }]) : (o.leases ?? []), error: null }) }),
            update: (patch: Record<string, unknown>) => {
                const where: Record<string, unknown> = {};
                const chain: Record<string, unknown> = {
                    eq: (k: string, v: unknown) => { where[k] = v; return chain; },
                    select: async () => {
                        o.before?.(rows);
                        updates.push({ patch, where });
                        // The database compares timestamptz values: equal instants match, however the string is written.
                        const hit = rows.filter((r) => r.id === where.id && where.user_id === uuid(1) && r.lease_id === where.lease_id && r.status === where.status
                            && canonicalUtcMicros(r.expires_at) !== null && canonicalUtcMicros(r.expires_at) === canonicalUtcMicros(where.expires_at)
                            && canonicalUtcMicros(r.recording_fenced_at) !== null && canonicalUtcMicros(r.recording_fenced_at) === canonicalUtcMicros(where.recording_fenced_at)
                            && r.recording_fenced_reason === where.recording_fenced_reason);
                        hit.forEach((r) => Object.assign(r, patch));
                        return { data: hit.map((r) => ({ id: r.id })), error: null };
                    },
                };
                return chain;
            },
        });
        const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
            expect([fn, args]).toEqual(['count_account_save_journal_v1', { p_user_id: uuid(1) }]);
            return o.journalError ? { data: null, error: { code: 'XX000', message: 'x' } } : { data: o.journal ?? 5, error: null };
        });
        return { admin: (o.noRpc ? { from } : { from, rpc }) as never, rows, updates };
    };
    const run = (s: ReturnType<typeof server>) => syntheticDiscardStoppedTake(s.admin, uuid(1));
    const HOLD = 'cleanup_recovery_eligibility_unproven (HOLD)';

    it('closes exactly the one take with the audited expiry, filtered on the string the database returned, and logs a discard, never a save', async () => {
        const s = server(J1_ROWS());
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        expect(await run(s)).toEqual({ closed: 1, unsettleable: 0, leaseOnly: 0, notStopped: 0 });
        expect(s.updates).toEqual([{ patch: { status: 'failed' }, where: { id: 'e', user_id: uuid(1), lease_id: 'l', status: 'active',
            expires_at: AUDITED, recording_fenced_at: FENCE, recording_fenced_reason: 'displaced' } }]);
        expect(s.rows.map((r) => r.status)).toEqual(['completed', 'completed', 'completed', 'failed', 'failed']);
        expect(log.mock.calls.flat()).toEqual([`${SYNTHETIC_DISCARD_LINE} fence_reason=displaced`]);
        expect(SYNTHETIC_DISCARD_LINE).toBe('RUN_TAKE_SYNTHETIC_DISCARD discarded=1 saved=0');
        log.mockRestore();
    });

    it('every audited field that differs holds before any update', async () => {

        const cases: Array<[string, Array<Record<string, unknown>>, Opts]> = [
            ['2 completed', [row('b', 'completed'), row('c', 'completed'), row('d', 'failed'), row('x', 'failed'), row('e', 'active')], {}],
            ['4 completed', [row('a', 'completed'), row('b', 'completed'), row('c', 'completed'), row('x', 'completed'), row('e', 'active')], {}],
            ['0 failed', [row('a', 'completed'), row('b', 'completed'), row('c', 'completed'), row('e', 'active')], {}],
            ['2 active', [...J1_ROWS().slice(0, 4), row('e', 'active'), row('f', 'active')], {}],
            ['0 active', J1_ROWS().slice(0, 4).concat(row('e', 'failed')), {}],
            ['6 takes', [...J1_ROWS(), row('f', 'completed')], {}],
            ['other status', [...J1_ROWS().slice(0, 4), row('e', 'pending')], {}],
            ['unleased active', [...J1_ROWS().slice(0, 4), row('e', 'active', { lease_id: null })], {}],
            ['empty lease id', [...J1_ROWS().slice(0, 4), row('e', 'active', { lease_id: '' })], {}],
            ['unfenced active', [...J1_ROWS().slice(0, 4), row('e', 'active')], {}],
            ['fence one microsecond later', [...J1_ROWS().slice(0, 4), row('e', 'active', { recording_fenced_at: '2026-12-25T15:18:28.010698+00:00' })], {}],
            ['fence at millisecond precision', [...J1_ROWS().slice(0, 4), row('e', 'active', { recording_fenced_at: '2026-12-25T15:18:28.010+00:00' })], {}],
            ['another fence', [...J1_ROWS().slice(0, 4), row('e', 'active', { recording_fenced_at: '2026-12-25T15:30:00+00:00' })], {}],
            ['fence in another offset', [...J1_ROWS().slice(0, 4), row('e', 'active', { recording_fenced_at: '2026-12-25T10:18:28.010697-05:00' })], {}],
            ['another fence reason', [...J1_ROWS().slice(0, 4), row('e', 'active', { recording_fenced_at: FENCE, recording_fenced_reason: 'save_only' })], {}],
            ['no fence reason', [...J1_ROWS().slice(0, 4), row('e', 'active', { recording_fenced_at: FENCE, recording_fenced_reason: null })], {}],
            ['no expiry', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: null })], {}],
            ['expiry one microsecond later', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: '2026-12-25T15:22:55.363971+00:00' })], {}],
            ['expiry one microsecond earlier', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: '2026-12-25T15:22:55.363969+00:00' })], {}],
            ['expiry at millisecond precision', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: '2026-12-25T15:22:55.363+00:00' })], {}],
            ['an extended expiry', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: '2026-12-25T15:27:55.36397+00:00' })], {}],
            ['expiry in another offset', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: '2026-12-25T10:22:55.36397-05:00' })], {}],
            ['unparseable expiry', [...J1_ROWS().slice(0, 4), row('e', 'active', { expires_at: 'soon' })], {}],
            ['malformed row', [...J1_ROWS().slice(0, 4), { id: 'e', status: 'active' }], {}],
            ['a live lease', J1_ROWS(), { leases: [{ lease_id: 'l' }] }],
            ['4 journal rows', J1_ROWS(), { journal: 4 }],
            ['6 journal rows', J1_ROWS(), { journal: 6 }],
            ['journal count as text', J1_ROWS(), { journal: '5' }],
            ['journal count error', J1_ROWS(), { journalError: true }],
            ['no rpc', J1_ROWS(), { noRpc: true }],
            ['no profile', J1_ROWS(), { profiles: [] }],
            ['two profiles', J1_ROWS(), { profiles: [{ id: uuid(1), stripe_customer_id: null }, { id: uuid(1), stripe_customer_id: null }] }],
            ['another profile id', J1_ROWS(), { profiles: [{ id: uuid(2), stripe_customer_id: null }] }],
            ['a billing customer', J1_ROWS(), { profiles: [{ id: uuid(1), stripe_customer_id: 'cus_x' }] }],
            ['billing customer unread', J1_ROWS(), { profiles: [{ id: uuid(1) }] }],
        ];
        for (const [name, rows, o] of cases) {
            const s = server(rows, o);
            expect({ name, result: await run(s).catch((e: Error) => e.message) }).toEqual({ name, result: HOLD });
            expect({ name, updates: s.updates }).toEqual({ name, updates: [] });
        }
    });

    it('races: a save landing first, a heartbeat moving expires_at, a re-fence or a re-bound lease close nothing and hold', async () => {
        const saved = server(J1_ROWS(), { before: (rows) => { rows[4].status = 'completed'; } });
        await expect(run(saved)).rejects.toThrow(HOLD);
        expect(saved.rows[4].status).toBe('completed');
        const heartbeat = server(J1_ROWS(), { before: (rows) => { rows[4].expires_at = '2026-12-25T17:10:00.000001+00:00'; } });
        await expect(run(heartbeat)).rejects.toThrow(HOLD);
        expect(heartbeat.rows[4].status).toBe('active');
        // A re-fence between the read and the update (a later displacement): the exact-fence predicate matches nothing.
        const fenced = server(J1_ROWS(), { before: (rows) => { rows[4].recording_fenced_at = '2026-12-25T17:00:00.000001+00:00'; } });
        await expect(run(fenced)).rejects.toThrow(HOLD);
        expect(fenced.rows[4].status).toBe('active');
        // The fence's reason changing between the read and the update: the exact-reason predicate matches nothing.
        const reasoned = server(J1_ROWS(), { before: (rows) => { rows[4].recording_fenced_reason = 'save_only'; } });
        await expect(run(reasoned)).rejects.toThrow(HOLD);
        expect(reasoned.rows[4].status).toBe('active');
        // The take re-bound to another lease between the read and the update is not the same take: nothing closes.
        const relet = server(J1_ROWS(), { before: (rows) => { rows[4].lease_id = 'l2'; } });
        await expect(run(relet)).rejects.toThrow(HOLD);
        expect(relet.rows[4].status).toBe('active');
        // Another take changing between the reads is not the audited shape either.
        const moved = server(J1_ROWS(), { before: (rows) => { rows[0].status = 'failed'; } });
        await expect(run(moved)).rejects.toThrow(HOLD);
    });
});

describe('the stored cleanup record is re-checked immediately before anything destructive', () => {
    it('only the exact pinned bytes pass', () => {
        expect(storedCleanupIsPinned(converge.DEC25_CLEANUP_BASE_BYTES, T as never)).toBe(true);
        expect(storedCleanupIsPinned(converge.DEC25_CLEANUP_BASE_BYTES.replace('"unproven"', '"complete"'), T as never)).toBe(false);
        expect(storedCleanupIsPinned(converge.DEC25_CLEANUP_BASE_BYTES.trimEnd(), T as never)).toBe(false);
        expect(storedCleanupIsPinned(null, T as never)).toBe(false);
        expect(storedCleanupIsPinned(converge.DEC25_CLEANUP_BASE_BYTES, record.NIGHTLY_LEG_RECOVERY_TARGET as never)).toBe(false);
    });
    it('a different, missing or unreadable stored record holds after every other gate and before the cleanup', async () => {
        for (const reader of [async () => null, async () => converge.DEC25_CLEANUP_BASE_BYTES.replace('J1.b', 'J1.c'), async () => { throw new Error('net'); }]) {
            const { admin, cleanup } = fakeAdmin([J1]);
            expect((await recover({ admin, cleanup: cleanup as never, storedCleanup: reader as never })).status).toBe('HOLD_CLEANUP_RECORD_MISMATCH');
            expect(cleanup).not.toHaveBeenCalled();
        }
    });
    it('the read comes after the settlement read and right before the cleanup', async () => {
        const order: string[] = [];
        const { admin, cleanup } = fakeAdmin([J1]);
        await recover({ admin, cleanup: vi.fn(async (a: { capturedUid: string }) => { order.push('cleanup'); return cleanup(a as never); }) as never,
            writerSettlement: async () => { order.push('settlement'); return 'closable'; },
            storedCleanup: async () => { order.push('stored'); return converge.DEC25_CLEANUP_BASE_BYTES; } });
        expect(order).toEqual(['settlement', 'stored', 'cleanup']);
    });
});

// ---------------------------------------------------------------------------------------------------------------------------
// Review point 3: both records in one tree, one commit and one non-forced ref update, or none.
// ---------------------------------------------------------------------------------------------------------------------------
describe('convergeJ1abRecoveryState: J1.a and J1.b together or not at all', () => {
    const KEY = '2026-12-25-run-51804393186';
    const state = (files: Record<string, string>, o: { moveRefBeforePatch?: boolean } = {}) => {
        const blobs = new Map<string, string>();
        const tree = Object.entries(files).map(([path, text], i) => { const sha = String(i + 1).padStart(40, '0'); blobs.set(sha, text); return { path, type: 'blob', sha }; });
        const commits: unknown[] = [];
        let head = 'a'.repeat(40);
        const api = vi.fn(async (method: string, path: string, body?: { tree?: unknown[]; sha?: string; force?: boolean }) => {
            if (method === 'GET' && path.endsWith('/ref/heads/nightly-regression-state')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: head } };
            if (method === 'GET' && path.includes('/commits/')) return { sha: 'a'.repeat(40), tree: { sha: 'b'.repeat(40) } };
            if (method === 'GET' && path.includes('/trees/')) return { sha: 'b'.repeat(40), truncated: false, tree };
            if (method === 'GET' && path.includes('/blobs/')) { const sha = path.split('/').pop()!; return { sha, encoding: 'base64', content: Buffer.from(blobs.get(sha) ?? '').toString('base64') }; }
            if (method === 'POST' && path.endsWith('/trees')) { commits.push(body?.tree); return { sha: 'd'.repeat(40) }; }
            if (method === 'POST' && path.endsWith('/commits')) return { sha: 'e'.repeat(40), tree: { sha: 'd'.repeat(40) }, parents: [{ sha: 'a'.repeat(40) }] };
            if (method === 'PATCH') {
                expect(body?.force).toBe(false);
                if (o.moveRefBeforePatch) { head = 'f'.repeat(40); throw new Error('422 not a fast forward'); }
                head = body!.sha!; return {};
            }
            throw new Error(`${method} ${path}`);
        });
        return { api, commits };
    };
    const base = { [`occurrence/${KEY}.json`]: JSON.stringify(CLAIM), [`cleanup/${KEY}.json`]: converge.DEC25_CLEANUP_BASE_BYTES };
    const records = () => record.buildJ1abRecoveryRecords({ claim: CLAIM, report: CLEARED, recovery: RECOVERY })!;

    it('writes both records in one tree and one commit, and a second run writes nothing', async () => {
        const s = state(base);
        expect(await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: records(), api: s.api }))
            .toMatchObject({ written: true, paths: [`recovery/${KEY}/J1.a.json`, `recovery/${KEY}/J1.b.json`] });
        expect(s.commits).toHaveLength(1);
        expect((s.commits[0] as unknown[]).length).toBe(2);
        const done = state({ ...base, [`recovery/${KEY}/J1.a.json`]: JSON.stringify(records()[0]), [`recovery/${KEY}/J1.b.json`]: JSON.stringify(records()[1]) });
        expect((await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: records(), api: done.api })).written).toBe('existing');
        expect(done.commits).toHaveLength(0);
    });
    it('a lost race on the ref is unconfirmed, never a partial or forced write', async () => {
        const s = state(base, { moveRefBeforePatch: true });
        expect(await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: records(), api: s.api })).toEqual({ written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' });
    });
    it('one of the two already stored, even a clearing one, holds and writes nothing: a partial state is never completed', async () => {
        for (const [leg, i] of [['J1.a', 0], ['J1.b', 1]] as const) {
            const one = state({ ...base, [`recovery/${KEY}/${leg}.json`]: JSON.stringify(records()[i]) });
            expect((await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: records(), api: one.api })).reason).toBe('nightly-recovery-record-partial');
            expect(one.commits).toHaveLength(0);
        }
    });
    it('both stored: idempotent only when both clear from one and the same proof; mixed or wrong holds', async () => {
        const [a, b] = records();
        const other = { ...b, recovery: { ...b.recovery as Record<string, unknown>, runId: '51900000001' } };
        for (const [stored, reason] of [[[a, other], 'nightly-recovery-record-already-written'], [[a, { ...b, outcome: 'held' }], 'nightly-recovery-record-already-written'],
            [[b, a], 'nightly-recovery-record-already-written']] as const) {
            const s = state({ ...base, [`recovery/${KEY}/J1.a.json`]: JSON.stringify(stored[0]), [`recovery/${KEY}/J1.b.json`]: JSON.stringify(stored[1]) });
            expect((await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: records(), api: s.api })).reason).toBe(reason);
            expect(s.commits).toHaveLength(0);
        }
        // Stored by an earlier dispatch's one proof: converged, and this dispatch's records are not written over them.
        const earlier = record.buildJ1abRecoveryRecords({ claim: CLAIM, report: CLEARED, recovery: { ...RECOVERY, runId: '51900000002' } })!;
        const done = state({ ...base, [`recovery/${KEY}/J1.a.json`]: JSON.stringify(earlier[0]), [`recovery/${KEY}/J1.b.json`]: JSON.stringify(earlier[1]) });
        expect((await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: records(), api: done.api })).written).toBe('existing');
        expect(done.commits).toHaveLength(0);
    });
    it('two records from two different proofs are refused before any read', async () => {
        const [a, b] = records();
        const s = state(base);
        const r = await converge.convergeJ1abRecoveryState({ claim: CLAIM, records: [a, { ...b, recovery: { ...b.recovery as Record<string, unknown>, sha: 'd'.repeat(40) } }], api: s.api });
        expect(r.reason).toBe('nightly-recovery-record-unbound');
        expect(s.api).not.toHaveBeenCalled();
    });
    it('refuses one record alone, swapped records, a missing or different cleanup record, another claim or a caller-supplied base', async () => {
        const [a, b] = records();
        const cases: Array<[Record<string, unknown>, Record<string, string>, string]> = [
            [{ records: [a] }, base, 'nightly-recovery-record-unbound'],
            [{ records: [b, a] }, base, 'nightly-recovery-record-unbound'],
            [{ records: [a, { ...b, evidence: { found: 1, deleted: 1, remaining: 1 } }] }, base, 'nightly-recovery-record-unbound'],
            [{ records: [a, b] }, { [`occurrence/${KEY}.json`]: JSON.stringify(CLAIM) }, 'nightly-recovery-base-missing'],
            [{ records: [a, b] }, { ...base, [`cleanup/${KEY}.json`]: converge.DEC25_CLEANUP_BASE_BYTES.replace('"unproven"', '"complete"') }, 'nightly-recovery-base-differs'],
            [{ records: [a, b] }, { ...base, [`occurrence/${KEY}.json`]: JSON.stringify({ ...CLAIM, policyDigest: '0'.repeat(64) }) }, 'nightly-recovery-claim-mismatch'],
            [{ records: [a, b], claim: { ...CLAIM, runId: '1' } }, base, 'nightly-recovery-claim-unbound'],
            [{ records: [a, b], baseBytes: 'x' }, base, 'nightly-recovery-base-override'],
            [{ records: [a, b], target: T }, base, 'nightly-recovery-base-override'],
        ];
        for (const [over, files, reason] of cases) {
            const s = state(files);
            expect({ reason: (await converge.convergeJ1abRecoveryState({ claim: CLAIM, api: s.api, ...over })).reason }).toEqual({ reason });
            expect(s.commits).toHaveLength(0);
        }
    });
    it('the single-record writer refuses the J1 target, so the two legs can never be written apart', async () => {
        const s = state(base);
        expect((await converge.convergeRecoveryState({ claim: CLAIM, record: records()[0], api: s.api, target: T })).reason).toBe('nightly-recovery-target-not-single');
        expect((await converge.convergeRecoveryState({ claim: CLAIM, record: records()[1], api: s.api, target: { ...T, leg: 'J1.b' } })).reason).toBe('nightly-recovery-target-not-single');
        expect(s.commits).toHaveLength(0);
    });
});

describe('end to end: the cleared account, its published report, then both records from the intentionally rejected producer', () => {
    const cli = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-converge-cli.cjs')) as {
        run: (env: Record<string, string>, o: { api: unknown }) => Promise<{ written: unknown; records?: string; reason?: string }>;
        publishableReport: (text: string, target: unknown) => string | null;
    };
    const { gitStore } = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/tests/git-store.cjs')) as {
        gitStore: (files: Record<string, string>) => { api: unknown; text: (p: string) => string; writes: () => number; base: string };
    };
    const KEY = '2026-12-25-run-51804393186';
    const produce = async () => {
        const { admin, cleanup } = fakeAdmin([J1]);
        const report = await recover({ admin, cleanup: cleanup as never });
        expect(report.status).toBe('CLEARED');
        // The spec's report file, then the credential-free publish step's job output.
        const published = cli.publishableReport(`${JSON.stringify(stateWriterReport(report))}\n`, T);
        expect(published).not.toBeNull();
        return published as string;
    };
    const env = (s: { base: string }, report: string, over: Record<string, string> = {}) => ({
        GITHUB_RUN_ID: '51900000000', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA, GITHUB_REF: 'refs/heads/main', NIGHTLY_RECOVERY_ACK: ACK,
        NIGHTLY_RECOVERY_SPEC: 'tests/live/nightly-j1-recovery.live.spec.ts', NIGHTLY_RECOVERY_REPORT: report,
        // Gate 3 then fails the diagnostic run as release qualification; its publish step succeeded.
        NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId: '51900000000', attempt: 1, sha: SHA, conclusion: 'failure' }), NIGHTLY_RECOVERY_PUBLISH_OUTCOME: 'success',
        NIGHTLY_CLEANUP_BASELINE_COMMIT: s.base, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-25', ...over });
    const files = () => ({ [`occurrence/${KEY}.json`]: `${JSON.stringify(CLAIM)}\n`, [`cleanup/${KEY}.json`]: converge.DEC25_CLEANUP_BASE_BYTES });
    it('one cleared account gives J1.a and J1.b records on the stored cleanup record, confirmed on one snapshot', async () => {
        const report = await produce();
        const s = gitStore(files());
        const r = await cli.run(env(s, report), { api: s.api });
        expect(r.records).toBe('confirmed');
        for (const leg of ['J1.a', 'J1.b']) expect(JSON.parse(s.text(`recovery/${KEY}/${leg}.json`))).toMatchObject({ leg, outcome: 'cleared', recovery: RECOVERY });
        expect(s.text(`cleanup/${KEY}.json`)).toBe(converge.DEC25_CLEANUP_BASE_BYTES);
    });
    it('an actually failed producer (no successful publication), a passed one, another run\'s, or an unbound report writes nothing', async () => {
        const report = await produce();
        for (const over of [{ NIGHTLY_RECOVERY_PUBLISH_OUTCOME: 'failure' }, { NIGHTLY_RECOVERY_PUBLISH_OUTCOME: 'skipped' },
            { NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId: '51900000000', attempt: 1, sha: SHA, conclusion: 'success' }) },
            { NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId: '51900000001', attempt: 1, sha: SHA, conclusion: 'failure' }) },
            { NIGHTLY_RECOVERY_REPORT: report.replace('"J1.a"', '"J1.b"') }, { NIGHTLY_RECOVERY_REPORT: report.replace('"CLEARED"', '"HOLD_RUN_RESIDUE"') }]) {
            const s = gitStore(files());
            const before = s.writes();
            expect({ over, written: (await cli.run(env(s, report, over), { api: s.api })).written }).toEqual({ over, written: false });
            expect(s.writes()).toBe(before);
        }
    });
});
