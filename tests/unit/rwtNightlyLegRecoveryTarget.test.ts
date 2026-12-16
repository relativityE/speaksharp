// @vitest-environment node
/**
 * The active single-leg recovery target (Sam, 12-16): J7.c of manual occurrence 2026-12-16-run-49809044924, the one account
 * the bound read-only inventory (rc-gates 49838220220) found. These tests use the production defaults, never a passed target:
 * exactly that run, attempt and leg; its own manual run key only; wrong run/attempt/leg or a duplicate refused; detect-only
 * mutates nothing; no deletion without one unique, pinned account and the original run proven terminal. The Dec 12 J7.a
 * target and its evidence are frozen, not rewritten.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MIN_AGE_MS, recoveryDeleteAck, type AuthUserLike } from '../live/helpers/rwtInterruptedRunRecovery';
import {
    legAccountPrefix, legRecoveryVerdict, nightlyLegBinding, ownerWriterSettlement, readNightlyClaim, recoverNightlyLeg, selectNightlyLegTarget, type LegRecoveryAdmin,
} from '../live/helpers/rwtNightlyLegRecovery';

type Target = { slot: string; runId: string; attempt: number; leg: string; sourceSha: string; servedSha: string; accountLabel: string; manual?: boolean };
const requireCjs = createRequire(import.meta.url);
const record = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-record.cjs')) as {
    NIGHTLY_LEG_RECOVERY_TARGET: Target; targetKey: (t?: unknown) => string | null; claimIsTarget: (c: unknown, t?: unknown) => boolean;
    legAccountDigest: (id: unknown, t?: unknown) => string | null;
    buildRecoveryRecord: (i: { claim: unknown; report: unknown; recovery: unknown; target?: unknown }) => Record<string, unknown> | null;
};
const DEC12 = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/tests/historical-dec12-leg-recovery-target.cjs')) as Target;
const T = record.NIGHTLY_LEG_RECOVERY_TARGET;
const RUN = '49809044924';
const BUILD = '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0';
const KEY = '2026-12-16-run-49809044924';
const NOW = Date.parse('2026-12-16T17:00:00Z');
const old = new Date(NOW - MIN_AGE_MS - 60_000).toISOString();
const SHA = 'b'.repeat(40);
const ACK = recoveryDeleteAck(SHA);
const D = 'rwt.example.org';
const CLAIM = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-16T03:00:00Z', runId: RUN, attempt: 1, sourceSha: BUILD, servedSha: BUILD, policyDigest: 'd'.repeat(64) });
const BINDING = nightlyLegBinding()!;
const uuid = (n: number) => `0000000${n % 10}-cccc-4ddd-8eee-${String(n).padStart(12, '0')}`;
const address = (label: string, run = RUN, ms = 1797400000000) => `rwt-journey-${label}-${ms}-${run}@${D}`;
const bound = (run = RUN, over: Record<string, unknown> = {}) => ({ ct_run: { ...BINDING, runId: run, ...over } });
const acct = (n: number, email: string, app_metadata: unknown = bound()): AuthUserLike =>
    ({ id: uuid(n), email, created_at: old, app_metadata: app_metadata as AuthUserLike['app_metadata'] });
const J7C = acct(1, address('adverse-offline-mid-download'));
const PIN = record.legAccountDigest(uuid(1)) as string;
const BYSTANDERS = [
    acct(2, address('adverse-download-fails')),                                 // J7.b, same run
    acct(3, address('adverse-mic-denied')),                                     // J7.a, same run
    acct(4, address('adverse-offline-mid-download', '49570277411'), bound('49570277411')), // J7.c of Dec 15
    acct(5, 'person@gmail.com', {}),
];

const fakeAdmin = (initial: AuthUserLike[]) => {
    const users = [...initial];
    const listUsers = vi.fn(async ({ page, perPage }: { page: number; perPage: number }) => ({ data: { users: users.slice((page - 1) * perPage, page * perPage) }, error: null }));
    const getUserById = vi.fn(async (id: string) => {
        const user = users.find((u) => u.id === id);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } };
    });
    const rpc = vi.fn(async (fn: string) => (fn === 'list_unresolved_rwt_feedback_fences_v1'
        ? { data: [], error: null } : { data: { claims: 0, live: 0, unbound: 0, runs: [] }, error: null }));
    const admin = { auth: { admin: { listUsers, getUserById } }, rpc } as unknown as LegRecoveryAdmin;
    const cleanup = vi.fn(async ({ capturedUid }: { capturedUid: string }) => {
        users.splice(users.findIndex((u) => u.id === capturedUid), 1);
        return capturedUid;
    });
    return { admin, cleanup, users };
};
const terminal = async () => 'terminal' as const;
const settled = async () => 'settled' as const;
/** Every condition met except where a test overrides it; settlement proof is injected so the earlier gates are what is tested. */
const recover = (p: Partial<Parameters<typeof recoverNightlyLeg>[0]> & { admin: LegRecoveryAdmin }) =>
    recoverNightlyLeg({ nowMs: NOW, ack: ACK, sha: SHA, domain: D, claim: CLAIM, runState: terminal, accountDigest: PIN, writerSettlement: settled, ...p });
/** A server answering the owner's lease and take reads (the default settlement reader's only reads). */
const tables = (answers: { leases?: unknown; takes?: unknown; throws?: boolean }) => vi.fn((table: string) => ({
    select: () => ({ eq: async (key: string, value: string) => {
        if (answers.throws) throw new Error('network');
        expect([key, value]).toEqual(['user_id', uuid(1)]);
        return { data: table === 'active_recording_lease' ? answers.leases ?? [] : answers.takes ?? [], error: null };
    } }),
}));

describe('the active target is exactly J7.c of the Dec 16 manual run', () => {
    it('pins the run, attempt, leg, build and account label the inventory found, as a manual occurrence', () => {
        expect(T).toEqual({ slot: '2026-12-16T03:00:00Z', runId: RUN, attempt: 1, leg: 'J7.c', sourceSha: BUILD, servedSha: BUILD,
            accountLabel: 'adverse-offline-mid-download', manual: true });
        expect(Object.isFrozen(T)).toBe(true);
        expect(BINDING).toEqual({ repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
            runId: RUN, runAttempt: '1', role: 'rwt-journey' });
        expect(legAccountPrefix()).toBe('rwt-journey-adverse-offline-mid-download-');
    });

    it('binds only its own manual run key, never the date key', () => {
        expect(record.targetKey()).toBe(KEY);
        expect(record.targetKey({ ...T, manual: false })).toBe('2026-12-16');
        expect(record.targetKey({ ...T, manual: undefined })).toBe('2026-12-16');
    });

    it('reads the claim from the run-keyed file only', async () => {
        const urls: string[] = [];
        const bytes = Buffer.from(JSON.stringify(CLAIM));
        const fetchImpl = vi.fn(async (url: string) => {
            urls.push(url);
            return { ok: true, json: async () => ({ type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }) };
        });
        expect(await readNightlyClaim(fetchImpl as never)).toEqual(CLAIM);
        expect(urls).toEqual([`https://api.github.com/repos/relativityE/speaksharp/contents/occurrence/${KEY}.json?ref=nightly-regression-state`]);
    });
});

describe('wrong run, attempt or leg, or a duplicate, is refused', () => {
    it('a claim for any other run, attempt, slot or build is not the target, and the route holds before listing', async () => {
        expect(record.claimIsTarget(CLAIM)).toBe(true);
        for (const over of [{ runId: '49570277411' }, { attempt: 2 }, { slot: '2026-12-15T03:00:00Z' }, { sourceSha: 'c'.repeat(40) },
            { servedSha: 'c'.repeat(40) }, { schema: 'speaksharp-nightly-claim/v2' }]) {
            const f = fakeAdmin([J7C]);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, claim: { ...CLAIM, ...over } });
            expect(report.status).toBe('HOLD_CLAIM_MISMATCH');
            expect(f.cleanup).not.toHaveBeenCalled();
            expect(f.admin.auth.admin.listUsers).not.toHaveBeenCalled();
        }
        // The Dec 12 claim is not this target, and this claim is not the Dec 12 target.
        expect(record.claimIsTarget({ ...CLAIM, slot: DEC12.slot, runId: DEC12.runId, sourceSha: DEC12.sourceSha, servedSha: DEC12.servedSha })).toBe(false);
        expect(record.claimIsTarget(CLAIM, DEC12)).toBe(false);
    });

    it('selects only J7.c of this run: other legs, other runs and people are never the target', () => {
        expect(selectNightlyLegTarget([...BYSTANDERS, J7C], { domain: D, nowMs: NOW, accountDigest: PIN }))
            .toEqual({ status: 'ONE', account: { id: uuid(1), email: address('adverse-offline-mid-download') }, otherLegs: 2, nearMiss: 0 });
        expect(selectNightlyLegTarget(BYSTANDERS, { domain: D, nowMs: NOW, accountDigest: PIN }).status).toBe('NOTHING_FOUND');
    });

    it('a second J7.c account of this run, or the same id twice, is ambiguous and deletes nothing', async () => {
        for (const users of [[J7C, acct(9, address('adverse-offline-mid-download', RUN, 1797400000001))],
            [J7C, { ...acct(9, 'x@y.io'), id: uuid(1) }]]) {
            const f = fakeAdmin(users);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
            expect(report.status).toBe('HOLD_AMBIGUOUS');
            expect(report.deleted).toBe(0);
            expect(f.cleanup).not.toHaveBeenCalled();
        }
    });

    it('a cleared report for another run, attempt or leg builds no record', () => {
        const cleared = { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: RUN, attempt: 1, leg: 'J7.c' };
        const recovery = { runId: '49900000001', attempt: 1, sha: SHA };
        expect(record.buildRecoveryRecord({ claim: CLAIM, report: cleared, recovery })).toMatchObject({ leg: 'J7.c', runId: RUN, outcome: 'cleared' });
        for (const over of [{ runId: '49570277411' }, { attempt: 2 }, { leg: 'J7.a' }, { leg: 'J7.b' }])
            expect(record.buildRecoveryRecord({ claim: CLAIM, report: { ...cleared, ...over }, recovery })).toBeNull();
    });
});

describe('detect-only mutates nothing', () => {
    it('without the acknowledgement it finds the one account, holds, and never calls the cleanup', async () => {
        const f = fakeAdmin([...BYSTANDERS, J7C]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ack: '' });
        expect(report).toMatchObject({ status: 'HOLD_NO_ACK', mode: 'detect', found: 1, deleted: 0, remaining: null, leg: 'J7.c', runId: RUN });
        expect(f.cleanup).not.toHaveBeenCalled();
        expect(f.users).toHaveLength(BYSTANDERS.length + 1);
        expect(legRecoveryVerdict(report).ok).toBe(true);
    });

    it('an acknowledgement bound to any other commit is not accepted and deletes nothing', async () => {
        const f = fakeAdmin([J7C]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ack: recoveryDeleteAck('c'.repeat(40)) });
        expect(report.status).toBe('HOLD_NO_ACK');
        expect(f.cleanup).not.toHaveBeenCalled();
        expect(legRecoveryVerdict(report).ok).toBe(false);
    });
});

describe('no deletion without one unique, pinned account and the original run proven terminal', () => {
    it('unpinned, or pinned to another id, holds and deletes nothing', async () => {
        for (const [accountDigest, status] of [[null, 'HOLD_IDENTITY_UNPINNED'], [record.legAccountDigest(uuid(2)), 'HOLD_IDENTITY_MISMATCH'],
            [record.legAccountDigest(uuid(1), DEC12), 'HOLD_IDENTITY_MISMATCH']] as const) {
            const f = fakeAdmin([J7C]);
            expect((await recover({ admin: f.admin, cleanup: f.cleanup as never, accountDigest })).status).toBe(status);
            expect(f.cleanup).not.toHaveBeenCalled();
        }
    });

    it('an original run that is not proven terminal holds and deletes nothing', async () => {
        const f = fakeAdmin([J7C]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, runState: async () => 'unverifiable' as never });
        expect(report.status).toBe('HOLD_ACTIVE_RUN');
        expect(f.cleanup).not.toHaveBeenCalled();
    });

    it('with every condition met it deletes exactly that one account and proves it gone', async () => {
        const f = fakeAdmin([...BYSTANDERS, J7C]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
        expect(report).toMatchObject({ status: 'CLEARED', mode: 'delete', found: 1, deleted: 1, remaining: 0, leg: 'J7.c', runId: RUN });
        expect(f.cleanup).toHaveBeenCalledTimes(1);
        expect(f.cleanup.mock.calls[0][0]).toMatchObject({ capturedUid: uuid(1), runOwnedPrefix: 'rwt-journey-adverse-offline-mid-download-' });
        expect(f.users.map((u) => u.id)).toEqual(BYSTANDERS.map((u) => u.id));
    });
});

describe('fail closed: no delete without proof the selected owner\'s writer has settled (Sam, 12-16)', () => {
    it('BY DEFAULT the delete holds HOLD_WRITER_UNSETTLED, even on a quiet, terminal server state, and never reaches the cleanup', async () => {
        const f = fakeAdmin([...BYSTANDERS, J7C]);
        const from = tables({ leases: [], takes: [{ id: uuid(20), status: 'completed' }] });
        const admin = { ...f.admin, from } as unknown as LegRecoveryAdmin;
        const report = await recoverNightlyLeg({ admin, cleanup: f.cleanup as never, nowMs: NOW, ack: ACK, sha: SHA, domain: D, claim: CLAIM, runState: terminal, accountDigest: PIN });
        expect(report).toMatchObject({ status: 'HOLD_WRITER_UNSETTLED', mode: 'delete', found: 1, deleted: 0, remaining: null });
        expect(f.cleanup).not.toHaveBeenCalled();
        expect(f.users).toHaveLength(BYSTANDERS.length + 1);
        expect(legRecoveryVerdict(report).ok).toBe(false);
    });

    it('anything but exactly `settled` holds: unverifiable, active, a throw, or an answer off the list', async () => {
        for (const writerSettlement of [async () => 'unverifiable' as const, async () => 'active' as const,
            async () => { throw new Error('read failed'); }, async () => 'SETTLED' as never, async () => true as never, async () => undefined as never]) {
            const f = fakeAdmin([J7C]);
            expect((await recover({ admin: f.admin, cleanup: f.cleanup as never, writerSettlement })).status).toBe('HOLD_WRITER_UNSETTLED');
            expect(f.cleanup).not.toHaveBeenCalled();
        }
    });

    it('is asked about exactly the selected owner and this run\'s binding, after the terminal-run check and before the cleanup', async () => {
        const order: string[] = [];
        const f = fakeAdmin([...BYSTANDERS, J7C]);
        const writerSettlement = vi.fn(async () => { order.push('settlement'); return 'settled' as const; });
        const cleanup = vi.fn(async (a: { capturedUid: string }) => { order.push('cleanup'); return f.cleanup(a); });
        const runState = vi.fn(async () => { order.push('run'); return 'terminal' as const; });
        expect((await recover({ admin: f.admin, cleanup: cleanup as never, writerSettlement, runState })).status).toBe('CLEARED');
        expect(writerSettlement.mock.calls).toEqual([[{ id: uuid(1), binding: BINDING }]]);
        expect(order).toEqual(['run', 'settlement', 'cleanup']);
        // A run not proven terminal never even asks.
        const g = fakeAdmin([J7C]);
        const asked = vi.fn(settled);
        expect((await recover({ admin: g.admin, cleanup: g.cleanup as never, writerSettlement: asked, runState: async () => 'unverifiable' as never })).status).toBe('HOLD_ACTIVE_RUN');
        expect(asked).not.toHaveBeenCalled();
    });

    it('detect-only never asks for settlement and never deletes', async () => {
        const f = fakeAdmin([J7C]);
        const writerSettlement = vi.fn(settled);
        expect((await recover({ admin: f.admin, cleanup: f.cleanup as never, writerSettlement, ack: '' })).status).toBe('HOLD_NO_ACK');
        expect(writerSettlement).not.toHaveBeenCalled();
        expect(f.cleanup).not.toHaveBeenCalled();
    });

    it('the default reader tells `active` apart (a held lease, a nonterminal take) and otherwise never answers `settled`', async () => {
        const ask = (answers: Parameters<typeof tables>[0], admin: unknown = { from: tables(answers) }) =>
            ownerWriterSettlement(admin as never)({ id: uuid(1), binding: BINDING });
        expect(await ask({ leases: [{ lease_id: 'x' }] })).toBe('active');
        for (const status of ['active', 'paused', 'stopping', ''])
            expect(await ask({ takes: [{ id: uuid(20), status: 'completed' }, { id: uuid(21), status }] })).toBe('active');
        expect(await ask({ leases: [], takes: [] })).toBe('unverifiable');
        expect(await ask({ leases: [], takes: [{ id: uuid(20), status: 'completed' }, { id: uuid(21), status: 'failed' }] })).toBe('unverifiable');
        expect(await ask({ throws: true })).toBe('unverifiable');
        expect(await ask({ leases: null })).toBe('unverifiable');
        expect(await ask({ takes: [{ id: uuid(20) }] })).toBe('unverifiable');
        expect(await ask({}, {})).toBe('unverifiable');
        const errored = { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: { code: 'XX000' } }) }) }) };
        expect(await ask({}, errored)).toBe('unverifiable');
    });
});

describe('the Dec 12 target stays frozen', () => {
    it('keeps the reviewed J7.a values and its date key; the active target is a different run and leg', () => {
        expect(DEC12).toEqual({ slot: '2026-12-12T03:00:00Z', runId: '49002004878', attempt: 1, leg: 'J7.a',
            sourceSha: '3310f665e7095f63b893414060b7a8f21842646d', servedSha: '3d0680d0edba3153ff3d24445d17c4a492101381', accountLabel: 'adverse-mic-denied' });
        expect(record.targetKey(DEC12)).toBe('2026-12-12');
        expect([T.runId, T.leg]).not.toEqual([DEC12.runId, DEC12.leg]);
    });
});
