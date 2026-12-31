// @vitest-environment node
/**
 * Single-target nightly leg recovery (Sam, 12-13): at most ONE account, the pinned leg's, is ever handed to the cleanup, and
 * only when its id, address and server-written run binding all agree. Other legs, other runs and near misses are never
 * touched. The account must also be the one the owner audited: its id must hash to the target's pinned digest, so a unique,
 * well-bound account with any other id holds. `CLEARED` needs found-one, deleted and the same identity proven gone; an empty
 * lookup or an incomplete or unreadable readback never clears. With the delete acknowledgement, only `CLEARED` passes the run.
 * The entry point checks authority and the state ref's claim before any credential exists.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MIN_AGE_MS, RWT_JOURNEY_LABELS, recoveryDeleteAck, selectInterruptedRunAccounts, type AuthUserLike } from '../live/helpers/rwtInterruptedRunRecovery';
import {
    RESIDUE_REASONS, j7cRepairInput, legAgeFloorMs, legCredentialVerdict, legRecoveryReportLine, legRecoveryVerdict,
    type LegRecoveryAdmin, type LegRecoveryReport, type ResidueReason,
} from '../live/helpers/rwtNightlyLegRecovery';
import * as legs from '../live/helpers/rwtNightlyLegRecovery';

type LegTarget = { slot: string; runId: string; attempt: number; leg: string; sourceSha: string; servedSha: string; accountLabel: string };
const requireCjs = createRequire(import.meta.url);
const record = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-record.cjs')) as {
    legAccountDigest: (accountId: unknown, target?: unknown) => string | null;
    buildRecoveryRecord: (i: { claim: unknown; report: unknown; recovery: { runId: string; attempt: number; sha: string }; target?: unknown }) => Record<string, unknown> | null;
};
// These assertions were written for the Dec 12 J7.a target and stay bound to it (frozen); the active target is covered by
// tests/unit/rwtNightlyLegRecoveryTarget.test.ts. Every helper below defaults to the frozen target, never the active one.
const TARGET = requireCjs(resolve(__dirname, '../../tools/cloud-test/nightly/tests/historical-dec12-leg-recovery-target.cjs')) as LegTarget;
const nightly = {
    legAccountDigest: (accountId: unknown, target: unknown = TARGET) => record.legAccountDigest(accountId, target),
    buildRecoveryRecord: (i: { claim: unknown; report: unknown; recovery: { runId: string; attempt: number; sha: string } }) => record.buildRecoveryRecord({ target: TARGET, ...i }),
};
const nightlyLegBinding = (target: LegTarget = TARGET) => legs.nightlyLegBinding(target);
const legAccountPrefix = (target: LegTarget = TARGET) => legs.legAccountPrefix(target);
const selectNightlyLegTarget = (users: Parameters<typeof legs.selectNightlyLegTarget>[0], p: Parameters<typeof legs.selectNightlyLegTarget>[1]) =>
    legs.selectNightlyLegTarget(users, { target: TARGET, ...p });
const recoverNightlyLeg = (p: Parameters<typeof legs.recoverNightlyLeg>[0]) => legs.recoverNightlyLeg({ target: TARGET, ...p });
const readNightlyClaim = (fetchImpl?: typeof fetch, target: LegTarget = TARGET) => legs.readNightlyClaim(fetchImpl, target);
const NOW = Date.parse('2026-12-13T20:00:00Z');
const old = new Date(NOW - MIN_AGE_MS - 60_000).toISOString();
const fresh = new Date(NOW - 10 * 60_000).toISOString();
const SHA = 'a'.repeat(40);
const ACK = recoveryDeleteAck(SHA);
const D = 'rwt.example.org';
const RUN = TARGET.runId;
const BINDING = nightlyLegBinding()!;
const CLAIM = { schema: 'speaksharp-nightly-claim/v1', slot: TARGET.slot, runId: RUN, attempt: 1, sourceSha: TARGET.sourceSha, servedSha: TARGET.servedSha, policyDigest: 'd'.repeat(64) };
const uuid = (n: number) => `0000000${n % 10}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;
const address = (label: string, run = RUN, domain = D, ms = 1797000000000) => `rwt-journey-${label}-${ms}-${run}@${domain}`;
const bound = (run = RUN, over: Record<string, unknown> = {}) => ({ ct_run: { ...BINDING, runId: run, ...over } });
const acct = (n: number, email: string, app_metadata: unknown = bound(), created_at = old): AuthUserLike =>
    ({ id: uuid(n), email, created_at, app_metadata: app_metadata as AuthUserLike['app_metadata'] });
/** The leg's one account, and the pin of it the owner would supply as a protected input (a synthetic id here). */
const TARGET_ACCOUNT = acct(1, address('adverse-mic-denied'));
const PIN = nightly.legAccountDigest(uuid(1), TARGET) as string;
/** Everything that must never be touched: other legs of the same run, the same leg of other runs, and people. */
const BYSTANDERS: AuthUserLike[] = [
    acct(2, address('adverse-download-fails')),                               // J7.b, same run
    acct(3, address('adverse-offline-mid-download')),                         // J7.c, same run
    acct(4, address('open-mic')),                                             // J1, same run
    acct(5, address('adverse-mic-denied', '49100000000'), bound('49100000000')), // J7.a of another run
    acct(6, 'person@gmail.com', {}),
    acct(7, address('one-instance')),                                         // J6, same run
];

const fakeAdmin = (initial: AuthUserLike[], opts: { fences?: unknown; fencesAfter?: unknown; fenceError?: string; fenceErrorWithList?: boolean; fenceThrows?: boolean; noRpc?: boolean; journal?: unknown[];
    perPageLimit?: number; getUserById?: LegRecoveryAdmin['auth']['admin']['getUserById'] } = {}) => {
    const users = [...initial];
    const journal = [...(opts.journal ?? [])];
    const listUsers = vi.fn(async ({ page, perPage }: { page: number; perPage: number }) => {
        const size = Math.min(perPage, opts.perPageLimit ?? Number.POSITIVE_INFINITY);
        return { data: { users: users.slice((page - 1) * size, page * size) }, error: null };
    });
    const getUserById = vi.fn(opts.getUserById ?? (async (id: string) => {
        const user = users.find((u) => u.id === id);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } };
    }));
    let fenceReads = 0;
    // Production has both listing functions: by default each answers a complete, empty list.
    const rpc = vi.fn<(fn: string, args?: unknown) => Promise<unknown>>(async (fn) => {
        if (fn === 'list_unresolved_rwt_feedback_fences_v1') {
            fenceReads += 1;
            if (opts.fenceThrows) throw new Error('network');
            if (opts.fenceError) return { data: null, error: { code: opts.fenceError } };
            if (opts.fenceErrorWithList) return { data: [], error: { code: 'XX000' } };
            return { data: fenceReads > 1 && 'fencesAfter' in opts ? opts.fencesAfter : 'fences' in opts ? opts.fences : [], error: null };
        }
        // Each read takes the next scripted inventory answer; the last one repeats.
        const next = journal.length > 1 ? journal.shift() : journal[0];
        return next ?? { data: { claims: 0, live: 0, unbound: 0, runs: [] }, error: null };
    });
    const admin = { auth: { admin: { listUsers, getUserById } }, ...(opts.noRpc ? {} : { rpc }) } as unknown as LegRecoveryAdmin;
    const cleanup = vi.fn(async ({ capturedUid }: { capturedUid: string }) => {
        users.splice(users.findIndex((u) => u.id === capturedUid), 1);
        return capturedUid;
    });
    return { admin, cleanup, users, getUserById, rpc };
};
const terminal = async () => 'terminal' as const;
// The settlement gate is covered in rwtNightlyLegRecoveryTarget.test.ts; these Dec 12 assertions inject proof so they test what follows it.
const settled = async () => 'settled' as const;
const recover = (p: Partial<Parameters<typeof recoverNightlyLeg>[0]> & { admin: LegRecoveryAdmin }) =>
    recoverNightlyLeg({ nowMs: NOW, ack: ACK, sha: SHA, domain: D, claim: CLAIM, runState: terminal, accountDigest: PIN, writerSettlement: settled, ...p });
const RECOVERY_RUN = { runId: '49200000001', attempt: 1, sha: SHA };
const missing = { data: null, error: { code: 'PGRST202' } };
const inventory = (runs: Array<{ binding: unknown; claims: number; recent: number }>, live = 0) =>
    ({ data: { claims: live + runs.reduce((n, r) => n + r.claims, 0), live, unbound: 0, runs }, error: null });

describe('the target binding and prefix', () => {
    it('is the nightly workflow on main, the pinned run, first attempt', () => {
        expect(BINDING).toEqual({ repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
            runId: '49002004878', runAttempt: '1', role: 'rwt-journey' });
        expect(legAccountPrefix()).toBe('rwt-journey-adverse-mic-denied-');
        expect(nightlyLegBinding({ ...TARGET, attempt: 2 })).toBeNull();
        expect(nightlyLegBinding({ ...TARGET, runId: 'abc' })).toBeNull();
    });
    it('the broad sweep is not widened: it still does not recognise the adverse label', () => {
        expect(RWT_JOURNEY_LABELS).not.toContain('adverse-mic-denied');
        const broad = selectInterruptedRunAccounts([TARGET_ACCOUNT], NOW, D);
        expect([broad.eligible.length, broad.counts.ownershipUnproven]).toEqual([0, 1]);
    });
});

describe('selection: identity, not an address pattern', () => {
    const select = (users: AuthUserLike[], over: Partial<Parameters<typeof selectNightlyLegTarget>[1]> = {}) =>
        selectNightlyLegTarget(users, { domain: D, nowMs: NOW, accountDigest: PIN, ...over });
    it('picks exactly the pinned leg account among other legs, other runs and people', () => {
        expect(select([...BYSTANDERS, TARGET_ACCOUNT])).toEqual({ status: 'ONE', account: { id: uuid(1), email: address('adverse-mic-denied') }, otherLegs: 4, nearMiss: 0 });
    });
    it('an empty lookup is NOTHING_FOUND, never an account', () => {
        expect(select(BYSTANDERS)).toEqual({ status: 'NOTHING_FOUND', otherLegs: 4, nearMiss: 0 });
        expect(select([])).toEqual({ status: 'NOTHING_FOUND', otherLegs: 0, nearMiss: 0 });
    });
    it('CASUALTY: the leg address without exactly the run binding is a near miss and holds, even beside a real match', () => {
        for (const meta of [{}, null, { ct_run: null }, { ct_run: 'x' }, bound('49100000000'), bound(RUN, { runAttempt: '2' }),
            bound(RUN, { workflow: 'relativityE/speaksharp/.github/workflows/rc-gates.yml@refs/heads/main' }),
            bound(RUN, { workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/feature' }),
            bound(RUN, { repository: 'someone/fork' }), bound(RUN, { role: 'other' }), bound(RUN, { extra: 'key' })]) {
            const miss = acct(1, address('adverse-mic-denied'), meta);
            expect({ meta, got: select([miss]) }).toEqual({ meta, got: { status: 'HOLD_IDENTITY_UNPROVEN', otherLegs: 0, nearMiss: 1 } });
            expect(select([TARGET_ACCOUNT, { ...miss, email: address('adverse-mic-denied', RUN, D, 1797000000001) }]).status).toBe('HOLD_IDENTITY_UNPROVEN');
        }
    });
    it('CASUALTY: the leg address at any other domain holds, bound or not', () => {
        for (const domain of ['gmail.com', `${D}.evil.io`, `sub.${D}`, 'example.com']) {
            expect(select([acct(8, address('adverse-mic-denied', RUN, domain))])).toEqual({ status: 'HOLD_IDENTITY_UNPROVEN', otherLegs: 0, nearMiss: 1 });
        }
    });
    it('an address that only resembles the leg is not this leg: a bound one is another leg, an unbound one is nobody', () => {
        const lookalikes = ['rwt-journey-adverse-mic-denied-179700000000-49002004878', 'rwt-journey-adverse-mic-denied-1797000000000-490020048780',
            'rwt-journey-adverse-mic-denied-1797000000000-49002004878-x', 'xrwt-journey-adverse-mic-denied-1797000000000-49002004878',
            'rwt-journey-adverse-mic-denied2-1797000000000-49002004878'].map((local, i) => acct(10 + i, `${local}@${D}`));
        expect(select(lookalikes)).toEqual({ status: 'NOTHING_FOUND', otherLegs: lookalikes.length, nearMiss: 0 });
        expect(select(lookalikes.map((u) => ({ ...u, app_metadata: {} })))).toEqual({ status: 'NOTHING_FOUND', otherLegs: 0, nearMiss: 0 });
    });
    it('two matching accounts, or a duplicated id or address, are ambiguous', () => {
        const second = acct(9, address('adverse-mic-denied', RUN, D, 1797000000002));
        expect(select([TARGET_ACCOUNT, second]).status).toBe('HOLD_AMBIGUOUS');
        expect(select([TARGET_ACCOUNT, { ...acct(9, 'person@gmail.com', {}), id: uuid(1) }]).status).toBe('HOLD_AMBIGUOUS');
        // The same address on a second row is a second candidate when bound, a near miss when not: never ONE.
        expect(select([TARGET_ACCOUNT, { ...acct(9, 'x@y.io'), email: address('adverse-mic-denied').toUpperCase() }]).status).toBe('HOLD_AMBIGUOUS');
        expect(select([TARGET_ACCOUNT, { ...acct(9, 'x@y.io', {}), email: address('adverse-mic-denied').toUpperCase() }]).status).toBe('HOLD_IDENTITY_UNPROVEN');
    });
    it('a fresh, future-dated or undated account is not eligible', () => {
        for (const over of [{ created_at: fresh }, { created_at: new Date(NOW + 60_000).toISOString() }, { created_at: 'yesterday' }, { created_at: undefined }]) {
            expect({ over, got: select([{ ...TARGET_ACCOUNT, ...over } as AuthUserLike]).status }).toEqual({ over, got: 'HOLD_NOT_ELIGIBLE' });
        }
    });
    it('CASUALTY (Sam): a wrong-but-unique id is not the audited account, however well it fits', () => {
        // Same leg address shape, same run binding, old enough, the only such row: every check but the protected one passes.
        const impostor = acct(8, address('adverse-mic-denied'));
        expect(select([impostor, ...BYSTANDERS])).toEqual({ status: 'HOLD_IDENTITY_MISMATCH', otherLegs: 4, nearMiss: 0 });
        // Control: the identical row with the audited id is the one.
        expect(select([{ ...impostor, id: uuid(1) }, ...BYSTANDERS]).status).toBe('ONE');
        // A malformed id has no digest, so it can never match.
        for (const id of ['not-a-uuid', 7, '', null, uuid(1) + '0']) expect(select([{ ...TARGET_ACCOUNT, id } as AuthUserLike]).status).toBe('HOLD_IDENTITY_MISMATCH');
        // The digest is bound to the run and leg as well as the id.
        expect(select([TARGET_ACCOUNT], { accountDigest: nightly.legAccountDigest(uuid(1), { ...TARGET, leg: 'J7.b' }) }).status).toBe('HOLD_IDENTITY_MISMATCH');
        expect(select([{ ...TARGET_ACCOUNT, id: uuid(1).toUpperCase() }]).status).toBe('ONE');
    });
    it('Sam: the pin is a protected input, not source; without a well-formed one the route is unpinned and can only hold', () => {
        // Nothing about which account it is lives in the reviewed constant or the module's source.
        expect(Object.keys(TARGET).sort()).toEqual(['accountLabel', 'attempt', 'leg', 'runId', 'servedSha', 'slot', 'sourceSha']);
        const source = readFileSync(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-record.cjs'), 'utf8');
        expect(source).not.toMatch(/[a-f0-9]{64}/);
        expect(select([TARGET_ACCOUNT], { accountDigest: null })).toEqual({ status: 'HOLD_IDENTITY_UNPINNED', otherLegs: 0, nearMiss: 0 });
        for (const accountDigest of ['', 'abc', PIN.toUpperCase(), 'g'.repeat(64), PIN.slice(1), PIN + 'a', ` ${PIN}`, 7, undefined, {}]) {
            expect({ accountDigest, got: select([TARGET_ACCOUNT], { accountDigest: accountDigest as never }).status }).toEqual({ accountDigest, got: 'HOLD_IDENTITY_UNPINNED' });
        }
        // An unpinned route still tells an empty lookup from a held one.
        expect(select(BYSTANDERS, { accountDigest: null }).status).toBe('NOTHING_FOUND');
    });
    it('the age floor can be raised, never lowered', () => {
        expect([0, -1, 60_000, Number.NaN, Number.POSITIVE_INFINITY, undefined].map((ms) => legAgeFloorMs(ms))).toEqual(Array(6).fill(MIN_AGE_MS));
        expect(legAgeFloorMs(MIN_AGE_MS + 1)).toBe(MIN_AGE_MS + 1);
        for (const minAgeMs of [0, -1, Number.NaN]) {
            expect(select([{ ...TARGET_ACCOUNT, created_at: fresh }], { minAgeMs }).status).toBe('HOLD_NOT_ELIGIBLE');
            expect(select([{ ...TARGET_ACCOUNT, created_at: new Date(NOW + 60_000).toISOString() }], { minAgeMs }).status).toBe('HOLD_NOT_ELIGIBLE');
        }
        expect(select([TARGET_ACCOUNT], { minAgeMs: MIN_AGE_MS + 120_000 }).status).toBe('HOLD_NOT_ELIGIBLE');
        expect(select([TARGET_ACCOUNT], { minAgeMs: 0 }).status).toBe('ONE');
    });
    it('no deletion domain, the legacy domain or an invalid target select nothing', () => {
        for (const domain of [null, '', 'example.com', 'not a domain']) expect(select([TARGET_ACCOUNT], { domain }).status).toBe('HOLD_NO_DOMAIN');
        expect(select([TARGET_ACCOUNT], { target: { ...TARGET, attempt: 2 } }).status).toBe('HOLD_TARGET_INVALID');
        expect(select([TARGET_ACCOUNT], { target: { ...TARGET, accountLabel: 'adverse-.*' } }).status).toBe('HOLD_TARGET_INVALID');
    });
});

describe('recovery: one delete at most, and only a proven one clears', () => {
    it('deletes exactly the pinned account through the cleanup recovery path, then proves the same identity gone', async () => {
        const f = fakeAdmin([...BYSTANDERS, TARGET_ACCOUNT]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
        expect(report).toEqual({ status: 'CLEARED', mode: 'delete', runId: RUN, attempt: 1, leg: 'J7.a', scanned: 7, found: 1, deleted: 1, remaining: 0, otherLegs: 4, nearMiss: 0, residueReason: null });
        expect(f.cleanup.mock.calls).toEqual([[{ admin: f.admin, capturedUid: uuid(1), createdEmail: address('adverse-mic-denied'), runOwnedPrefix: 'rwt-journey-adverse-mic-denied-',
            recovery: { originalBinding: BINDING, dispatchSha: SHA, deleteAck: ACK, minAgeMs: MIN_AGE_MS, refuseBeforeWrite: true } }]]);
        // A caller cannot lower the floor the cleanup is given.
        const low = fakeAdmin([TARGET_ACCOUNT]);
        await recover({ admin: low.admin, cleanup: low.cleanup as never, minAgeMs: 0 });
        expect((low.cleanup.mock.calls[0][0] as unknown as { recovery: { minAgeMs: number } }).recovery.minAgeMs).toBe(MIN_AGE_MS);
        // Isolation: every bystander is still there, untouched.
        expect(f.users).toEqual(BYSTANDERS);
        expect(f.getUserById).toHaveBeenCalledWith(uuid(1));
        // The record builder accepts exactly this report.
        expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: RECOVERY_RUN })?.outcome).toBe('cleared');
    });
    it('NO FALSE CLEAR: an empty first lookup is NOTHING_FOUND, deletes nothing and can build no record', async () => {
        const f = fakeAdmin(BYSTANDERS);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
        expect([report.status, report.found, report.deleted, report.remaining, f.cleanup.mock.calls.length]).toEqual(['NOTHING_FOUND', 0, 0, null, 0]);
        expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: RECOVERY_RUN })).toBeNull();
        expect(f.users).toEqual(BYSTANDERS);
    });
    it('every hold deletes nothing', async () => {
        const cases: Array<[LegRecoveryReport['status'], Partial<Parameters<typeof recoverNightlyLeg>[0]>, AuthUserLike[], Parameters<typeof fakeAdmin>[1]?]> = [
            ['HOLD_CLAIM_MISMATCH', { claim: { ...CLAIM, servedSha: 'b'.repeat(40) } }, [TARGET_ACCOUNT]],
            ['HOLD_CLAIM_MISMATCH', { claim: { ...CLAIM, sourceSha: 'b'.repeat(40) } }, [TARGET_ACCOUNT]],
            ['HOLD_CLAIM_MISMATCH', { claim: { ...CLAIM, attempt: 2 } }, [TARGET_ACCOUNT]],
            ['HOLD_CLAIM_MISMATCH', { claim: null }, [TARGET_ACCOUNT]],
            ['HOLD_NO_DOMAIN', { domain: null }, [TARGET_ACCOUNT]],
            ['HOLD_NO_ACK', { ack: '' }, [TARGET_ACCOUNT]],
            // Sam: a unique, well-bound account that is not the audited one, an unpinned target and a malformed pin never delete.
            ['HOLD_IDENTITY_MISMATCH', {}, [acct(8, address('adverse-mic-denied'))]],
            ['HOLD_IDENTITY_UNPINNED', { accountDigest: null }, [TARGET_ACCOUNT]],
            ['HOLD_IDENTITY_UNPINNED', { accountDigest: 'abc' }, [TARGET_ACCOUNT]],
            ['HOLD_IDENTITY_MISMATCH', { accountDigest: nightly.legAccountDigest(uuid(8), TARGET) }, [TARGET_ACCOUNT]],
            ['HOLD_NO_ACK', { ack: recoveryDeleteAck('b'.repeat(40)) }, [TARGET_ACCOUNT]],
            ['HOLD_NO_ACK', { ack: 'RWT-DISPOSABLE-ACCOUNT-WRITES' }, [TARGET_ACCOUNT]],
            ['HOLD_ACTIVE_RUN', { runState: async () => 'active' }, [TARGET_ACCOUNT]],
            ['HOLD_ACTIVE_RUN', { runState: async () => 'unverifiable' }, [TARGET_ACCOUNT]],
            ['HOLD_INCOMPLETE_LISTING', { perPage: 2, maxPages: 1 }, [...BYSTANDERS, TARGET_ACCOUNT]],
            ['HOLD_AMBIGUOUS', {}, [TARGET_ACCOUNT, acct(9, address('adverse-mic-denied', RUN, D, 1797000000002))]],
            ['HOLD_IDENTITY_UNPROVEN', {}, [TARGET_ACCOUNT, acct(9, address('adverse-mic-denied', RUN, D, 1797000000002), {})]],
            ['HOLD_NOT_ELIGIBLE', {}, [{ ...TARGET_ACCOUNT, created_at: fresh }]],
            // A fence or an open claim bound to this run cannot be attributed to one leg: held for the governed recovery.
            ['HOLD_RUN_RESIDUE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: BINDING }] }],
            ['HOLD_RUN_RESIDUE', {}, [TARGET_ACCOUNT], { journal: [inventory([{ binding: BINDING, claims: 1, recent: 0 }])] }],
            // Sam: the fence and journal readback must be complete. A missing function, an error, a malformed answer or row, or
            // a claim that cannot be attributed is unreadable, never zero.
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [{ data: null, error: { code: '54000' } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [{ data: { claims: 3, live: 0, unbound: 0, runs: [] }, error: null }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [{ data: null, error: { code: '42501' } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [missing] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [inventory([], 1)] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: 'not-a-list' }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: null }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [null] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: ['x'] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k' }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: 'x' }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: [BINDING] }] }],
            // Review: a binding that is not a complete run binding can never equal this run, so it would read as zero.
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: {} }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { runId: BINDING.runId } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { ...BINDING, role: undefined } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { ...BINDING, runAttempt: 1 } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { ...BINDING, runId: '' } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { ...BINDING, extra: 'x' } }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { ...BINDING, runId: '49100000000' } }, { run_key: 'j', binding: {} }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [inventory([{ binding: {}, claims: 1, recent: 0 }])] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [inventory([{ binding: { runId: BINDING.runId }, claims: 1, recent: 0 }])] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { journal: [inventory([{ binding: { ...BINDING, extra: 'x' }, claims: 1, recent: 0 }])] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: { ...BINDING, runId: '1' } }, { run_key: 'j', binding: null }] }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fenceError: '42501' }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fenceError: 'PGRST202' }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fenceErrorWithList: true }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { fenceThrows: true }],
            ['HOLD_RESIDUE_UNREADABLE', {}, [TARGET_ACCOUNT], { noRpc: true }],
        ];
        for (const [status, over, users, opts] of cases) {
            const f = fakeAdmin(users, opts);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ...over });
            expect({ status, got: report.status, deleted: report.deleted, cleanups: f.cleanup.mock.calls.length, left: f.users.length })
                .toEqual({ status, got: status, deleted: 0, cleanups: 0, left: users.length });
            expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: RECOVERY_RUN })).toBeNull();
            // Sam: in delete mode a hold must not look like a successful recovery.
            expect(legRecoveryVerdict({ ...report, mode: 'delete' }).ok).toBe(false);
        }
    });
    it('the fence and journal lists are read with no age filter, so none can hide a claim of this run', async () => {
        const f = fakeAdmin([TARGET_ACCOUNT]);
        await recover({ admin: f.admin, cleanup: f.cleanup as never });
        expect(f.rpc.mock.calls.length).toBe(4);
        for (const [, args] of f.rpc.mock.calls) expect(args).toEqual({ p_min_age_seconds: 0 });
        // A fence opened a moment ago by this run holds: nothing about its age excuses it.
        const young = fakeAdmin([TARGET_ACCOUNT], { fences: [{ run_key: 'k', state: 'open', binding: BINDING, opened_at: new Date(NOW).toISOString() }] });
        expect((await recover({ admin: young.admin, cleanup: young.cleanup as never })).status).toBe('HOLD_RUN_RESIDUE');
    });
    it('a claim mismatch is refused before the listing is even read', async () => {
        const f = fakeAdmin([TARGET_ACCOUNT]);
        await recover({ admin: f.admin, cleanup: f.cleanup as never, claim: { ...CLAIM, runId: '49002004879' } });
        expect((f.admin.auth.admin.listUsers as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
        expect(f.rpc.mock.calls.length).toBe(0);
    });
    it('residue of OTHER runs does not hold this leg and is never finished here', async () => {
        const other = { ...BINDING, runId: '49100000000' };
        const f = fakeAdmin([TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: other }], journal: [inventory([{ binding: other, claims: 2, recent: 0 }])] });
        expect((await recover({ admin: f.admin, cleanup: f.cleanup as never })).status).toBe('CLEARED');
        // After the delete the target is no longer live, so a claim of its own would be listed under its run: another live
        // account's claim appearing then is not this identity's residue.
        const later = fakeAdmin([TARGET_ACCOUNT], { journal: [inventory([]), inventory([], 1)] });
        expect((await recover({ admin: later.admin, cleanup: later.cleanup as never })).status).toBe('CLEARED');
        // Read only: the two listing functions, nothing that closes, cleans or resumes.
        expect([...new Set(f.rpc.mock.calls.map((c) => c[0]))].sort()).toEqual(['list_unfinished_account_save_journal_cleanup_runs_v1', 'list_unresolved_rwt_feedback_fences_v1']);
    });
    it('a cleanup that cannot prove deletion fails or holds; nothing is recorded as deleted', async () => {
        for (const [message, status] of [['cleanup_recovery_eligibility_unproven (HOLD)', 'HOLD_RECOVERY_ELIGIBILITY'], ['cleanup_run_binding_mismatch (fail closed)', 'FAILED'],
            ['cleanup deleteUser failed (fail closed): x', 'FAILED']] as const) {
            const f = fakeAdmin([TARGET_ACCOUNT]);
            const report = await recover({ admin: f.admin, cleanup: (async () => { throw new Error(message); }) as never });
            expect([report.status, report.deleted, report.remaining]).toEqual([status, 0, null]);
        }
    });
    it('NO FALSE CLEAR: after a delete, anything short of proof that the same identity is gone is not CLEARED', async () => {
        const notFound = { data: { user: null }, error: { status: 404, code: 'user_not_found', message: 'User not found' } };
        const variants: Array<[string, LegRecoveryReport['status'], number | null, (f: ReturnType<typeof fakeAdmin>) => Partial<Parameters<typeof recoverNightlyLeg>[0]>, Parameters<typeof fakeAdmin>[1]?]> = [
            ['the cleanup returned but the account is still listed', 'FAILED', 1, () => ({ cleanup: (async () => 'x') as never })],
            ['getUserById answers null without the documented not-found', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { getUserById: async () => ({ data: { user: null }, error: null }) }],
            ['getUserById fails with another error', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { getUserById: async () => ({ data: null, error: { status: 500, message: 'boom' } }) }],
            ['getUserById throws', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { getUserById: async () => { throw new Error('network'); } }],
            ['a 404 that is not the not-found answer', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { getUserById: async () => ({ data: null, error: { status: 404, message: 'route missing: gateway' } }) }],
            ['the id is gone but the address is still listed under another id', 'FAILED', 2, (f) => ({ cleanup: (async () => { f.users[0] = { ...f.users[0], id: uuid(8) }; return 'x'; }) as never }), { getUserById: async () => notFound }],
            ['an open claim bound to the run appears after the delete', 'FAILED', 1, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), inventory([{ binding: BINDING, claims: 1, recent: 1 }])] }],
            ['a fence with an empty binding appears after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { fencesAfter: [{ run_key: 'k', binding: {} }] }],
            ['a claim under an empty binding appears after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), inventory([{ binding: {}, claims: 1, recent: 1 }])] }],
            ['the claim inventory cannot be read after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), { data: null, error: { code: '54000' } }] }],
            ['the claim inventory answers no such function after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), missing] }],
            ['the claim inventory does not add up after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), { data: { claims: 2, live: 0, unbound: 0, runs: [] }, error: null }] }],
            ['a fence bound to the run appears after the delete', 'FAILED', 1, (f) => ({ cleanup: f.cleanup as never }), { fencesAfter: [{ run_key: 'k', binding: BINDING }] }],
            ['the fence list is malformed after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { fencesAfter: [{ run_key: 'k' }] }],
            ['the fence list is not a list after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { fencesAfter: null }],
        ];
        for (const [name, status, remaining, over, opts] of variants) {
            const f = fakeAdmin([TARGET_ACCOUNT], opts);
            const report = await recover({ admin: f.admin, ...over(f) });
            expect({ name, status: report.status, deleted: report.deleted, remaining: report.remaining }).toEqual({ name, status, deleted: 1, remaining });
            expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: RECOVERY_RUN })).toBeNull();
            expect(legRecoveryVerdict(report).ok).toBe(false);
        }
    });
    it('NO FALSE CLEAR: an incomplete listing after the delete is unproven', async () => {
        const f = fakeAdmin([...BYSTANDERS, TARGET_ACCOUNT]);
        const listUsers = f.admin.auth.admin.listUsers;
        f.admin.auth.admin.listUsers = (async (o: { page: number; perPage: number }) =>
            // After the delete every page comes back full, so the page cap is reached and more may exist.
            (f.cleanup.mock.calls.length === 0 ? listUsers(o) : { data: { users: f.users.slice(0, o.perPage) }, error: null })) as never;
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, perPage: 6, maxPages: 2 });
        expect([report.status, report.deleted, report.remaining]).toEqual(['DELETED_READBACK_UNPROVEN', 1, null]);
    });
    it('a second run finds nothing and still does not clear', async () => {
        const f = fakeAdmin([...BYSTANDERS, TARGET_ACCOUNT]);
        expect((await recover({ admin: f.admin, cleanup: f.cleanup as never })).status).toBe('CLEARED');
        expect((await recover({ admin: f.admin, cleanup: f.cleanup as never })).status).toBe('NOTHING_FOUND');
        expect(f.cleanup).toHaveBeenCalledTimes(1);
    });
    it('the report is content-safe: the public run, counts and a status; never an id or address', async () => {
        const f = fakeAdmin([...BYSTANDERS, TARGET_ACCOUNT]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
        const line = legRecoveryReportLine(report);
        expect(line).toBe('NIGHTLY_LEG_RECOVERY mode=delete status=CLEARED run=49002004878 attempt=1 leg=J7.a scanned=7 found=1 deleted=1 remaining=0 other_legs=4 near_miss=0 residue_reason=not_applicable');
        for (const secret of [uuid(1), '@', D, 'rwt-journey', '1797000000000', PIN]) {
            expect(`${line} ${JSON.stringify(report)} ${legRecoveryVerdict(report).message}`).not.toContain(secret);
        }
        // A held, mismatched pin is not echoed either.
        const held = await recover({ admin: fakeAdmin([acct(8, address('adverse-mic-denied'))]).admin, cleanup: f.cleanup as never });
        expect(`${legRecoveryReportLine(held)} ${JSON.stringify(held)} ${legRecoveryVerdict(held).message}`).not.toContain(PIN);
        expect(legRecoveryReportLine({ ...report, status: 'NOTHING_FOUND', remaining: null })).toContain('remaining=unmeasured');
    });
});

describe('why the cleanup check was unreadable (run 49170302021 held without saying which read failed)', () => {
    const SECRET = 'leak-7f3a9c';
    const OTHER = { ...BINDING, runId: '49100000000' };
    const causes: Array<[ResidueReason, Parameters<typeof fakeAdmin>[1]]> = [
        ['fences_error', { noRpc: true }],
        ['fences_error', { fenceThrows: true }],
        ['fences_error', { fenceError: '42501' }],
        ['fences_error', { fenceErrorWithList: true }],
        ['fences_absent', { fenceError: 'PGRST202' }],
        ['fence_shape', { fences: 'not-a-list' }],
        ['fence_shape', { fences: null }],
        ['fence_shape', { fences: [null] }],
        ['fence_shape', { fences: [SECRET] }],
        ['fence_binding', { fences: [{ run_key: SECRET }] }],
        ['fence_binding', { fences: [{ run_key: SECRET, binding: {} }] }],
        ['fence_binding', { fences: [{ run_key: SECRET, binding: { ...BINDING, extra: SECRET } }] }],
        ['fence_binding', { fences: [{ run_key: 'k', binding: OTHER }, { run_key: 'j', binding: { runId: SECRET } }] }],
        ['journal_absent', { journal: [missing] }],
        ['journal_incomplete', { journal: [{ data: null, error: { code: '54000' } }] }],
        ['journal_incomplete', { journal: [{ data: { claims: 3, live: 0, unbound: 0, runs: [] }, error: null }] }],
        ['journal_error', { journal: [{ data: null, error: { code: '42501', message: SECRET } }] }],
        ['journal_binding', { journal: [inventory([{ binding: {}, claims: 1, recent: 0 }])] }],
        ['journal_binding', { journal: [inventory([{ binding: { ...BINDING, extra: SECRET }, claims: 1, recent: 0 }])] }],
        ['live_claims', { journal: [inventory([], 1)] }],
        ['live_claims', { journal: [inventory([{ binding: OTHER, claims: 2, recent: 0 }], 3)] }],
    ];
    const LINE = /^NIGHTLY_LEG_RECOVERY mode=(delete|detect) status=[A-Z_]+ run=\d+ attempt=\d+ leg=J7\.a scanned=\d+ found=\d+ deleted=\d+ remaining=(\d+|unmeasured) other_legs=\d+ near_miss=\d+ residue_reason=([a-z_]+)$/;

    it('names the one read that failed, in detect and in delete mode, and deletes nothing', async () => {
        expect(new Set(causes.map(([reason]) => reason))).toEqual(new Set(RESIDUE_REASONS));
        for (const ack of ['', ACK]) {
            for (const [reason, opts] of causes) {
                const f = fakeAdmin([...BYSTANDERS, TARGET_ACCOUNT], opts);
                const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ack });
                expect({ reason, opts, status: report.status, got: report.residueReason, found: report.found, deleted: report.deleted, cleanups: f.cleanup.mock.calls.length })
                    .toEqual({ reason, opts, status: 'HOLD_RESIDUE_UNREADABLE', got: reason, found: 1, deleted: 0, cleanups: 0 });
                const line = legRecoveryReportLine(report);
                expect(LINE.exec(line)?.[3]).toBe(reason);
                expect(`${line} ${JSON.stringify(report)} ${legRecoveryVerdict(report).message}`).not.toContain(SECRET);
            }
        }
    });
    it('the reasons are a closed, fixed list: nothing read from the database can become one', () => {
        expect([...RESIDUE_REASONS]).toEqual(['fences_error', 'fences_absent', 'fence_shape', 'fence_binding',
            'journal_absent', 'journal_incomplete', 'journal_error', 'journal_binding', 'live_claims']);
        expect(Object.isFrozen(RESIDUE_REASONS)).toBe(true);
        for (const reason of RESIDUE_REASONS) expect(reason).toMatch(/^[a-z_]{1,24}$/);
        // A report carrying anything else (a forged or future value) is printed as `invalid`, never echoed.
        const forged = { status: 'HOLD_RESIDUE_UNREADABLE', mode: 'detect', runId: RUN, attempt: 1, leg: 'J7.a', scanned: 1, found: 1, deleted: 0, remaining: null,
            otherLegs: 0, nearMiss: 0, residueReason: `${SECRET} status=CLEARED` } as unknown as LegRecoveryReport;
        expect(legRecoveryReportLine(forged)).toMatch(/ residue_reason=invalid$/);
        expect(legRecoveryReportLine(forged)).not.toContain(SECRET);
    });
    it('the first failing read wins, in the order the reads are made', async () => {
        const order: Array<[ResidueReason, Parameters<typeof fakeAdmin>[1]]> = [
            ['fences_error', { fenceError: '42501', journal: [inventory([], 1)] }],
            ['fence_shape', { fences: [null, { run_key: 'k', binding: {} }], journal: [missing] }],
            ['fence_binding', { fences: [{ run_key: 'k', binding: {} }], journal: [missing] }],
            ['journal_binding', { journal: [inventory([{ binding: {}, claims: 1, recent: 0 }], 2)] }],
        ];
        for (const [reason, opts] of order) {
            const f = fakeAdmin([TARGET_ACCOUNT], opts);
            expect((await recover({ admin: f.admin, cleanup: f.cleanup as never, ack: '' })).residueReason).toBe(reason);
        }
    });
    it('NEGATIVE CONTROL: a readable check carries no reason, whatever the outcome', async () => {
        const readable: Array<[LegRecoveryReport['status'], Partial<Parameters<typeof recoverNightlyLeg>[0]>, AuthUserLike[], Parameters<typeof fakeAdmin>[1]?]> = [
            ['CLEARED', {}, [TARGET_ACCOUNT]],
            ['HOLD_NO_ACK', { ack: '' }, [TARGET_ACCOUNT]],
            ['HOLD_ACTIVE_RUN', { runState: async () => 'active' }, [TARGET_ACCOUNT]],
            ['HOLD_RUN_RESIDUE', {}, [TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: BINDING }] }],
            ['HOLD_RUN_RESIDUE', {}, [TARGET_ACCOUNT], { journal: [inventory([{ binding: BINDING, claims: 1, recent: 0 }], 4)] }],
            ['NOTHING_FOUND', {}, []],
            ['HOLD_CLAIM_MISMATCH', { claim: null }, [TARGET_ACCOUNT], { fenceThrows: true }],
            ['HOLD_IDENTITY_UNPINNED', { accountDigest: null }, [TARGET_ACCOUNT], { journal: [missing] }],
            ['HOLD_INCOMPLETE_LISTING', { perPage: 2, maxPages: 1 }, [...BYSTANDERS, TARGET_ACCOUNT], { noRpc: true }],
        ];
        for (const [status, over, users, opts] of readable) {
            const f = fakeAdmin(users, opts);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ...over });
            expect({ status, got: report.status, reason: report.residueReason }).toEqual({ status, got: status, reason: null });
            expect(legRecoveryReportLine(report)).toMatch(/ residue_reason=not_applicable$/);
        }
    });
    it('after a delete, an unreadable readback says why; an unproven listing or a found residue does not invent a reason', async () => {
        const after: Array<[LegRecoveryReport['status'], ResidueReason | null, Parameters<typeof fakeAdmin>[1]]> = [
            ['DELETED_READBACK_UNPROVEN', 'journal_error', { journal: [inventory([]), { data: null, error: { code: '42501' } }] }],
            ['DELETED_READBACK_UNPROVEN', 'journal_absent', { journal: [inventory([]), missing] }],
            ['DELETED_READBACK_UNPROVEN', 'fence_binding', { fencesAfter: [{ run_key: 'k', binding: {} }] }],
            ['DELETED_READBACK_UNPROVEN', 'fence_shape', { fencesAfter: 'not-a-list' }],
            // After the delete the target is no longer live, so claims on live accounts are other people's: not a reason to hold.
            ['CLEARED', null, { journal: [inventory([]), inventory([], 5)] }],
            ['FAILED', null, { fencesAfter: [{ run_key: 'k', binding: BINDING }] }],
        ];
        for (const [status, reason, opts] of after) {
            const f = fakeAdmin([TARGET_ACCOUNT], opts);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
            expect({ status, got: report.status, reason: report.residueReason, cleanups: f.cleanup.mock.calls.length }).toEqual({ status, got: status, reason, cleanups: 1 });
            expect(legRecoveryVerdict(report).ok).toBe(status === 'CLEARED');
        }
    });
});

describe('what the operator sees (Sam: in delete mode a HOLD must not look like a successful recovery)', () => {
    const base: LegRecoveryReport = { status: 'CLEARED', mode: 'delete', runId: RUN, attempt: 1, leg: 'J7.a', scanned: 7, found: 1, deleted: 1, remaining: 0, otherLegs: 4, nearMiss: 0, residueReason: null };
    const holds: Array<LegRecoveryReport['status']> = ['NOTHING_FOUND', 'HOLD_NO_DOMAIN', 'HOLD_TARGET_INVALID', 'HOLD_IDENTITY_UNPROVEN', 'HOLD_AMBIGUOUS',
        'HOLD_IDENTITY_UNPINNED', 'HOLD_IDENTITY_MISMATCH', 'HOLD_NOT_ELIGIBLE', 'HOLD_CLAIM_MISMATCH', 'HOLD_INCOMPLETE_LISTING', 'HOLD_RUN_RESIDUE',
        'HOLD_RESIDUE_UNREADABLE', 'HOLD_NO_ACK', 'HOLD_ACTIVE_RUN', 'HOLD_RECOVERY_ELIGIBILITY'];
    it('with the delete acknowledgement only a proven clear passes', () => {
        expect(legRecoveryVerdict(base)).toEqual({ ok: true, message: 'recovered: one account deleted and proven gone' });
        for (const status of [...holds, 'FAILED', 'DELETED_READBACK_UNPROVEN'] as const) {
            const verdict = legRecoveryVerdict({ ...base, status, found: 0, deleted: 0, remaining: null });
            expect({ status, ok: verdict.ok }).toEqual({ status, ok: false });
            expect(verdict.message).toBe(`NOT RECOVERED (status=${status}): nothing was proven cleared; no recovery record may be written`);
        }
        // "CLEARED" without the three proofs is not a clear either.
        for (const over of [{ found: 0 }, { deleted: 0 }, { remaining: null }, { remaining: 1 }]) expect(legRecoveryVerdict({ ...base, ...over }).ok).toBe(false);
    });
    it('without it the run only detects: a hold is an outcome, a deletion is a failure', () => {
        for (const status of holds) expect({ status, ok: legRecoveryVerdict({ ...base, mode: 'detect', status, found: 0, deleted: 0, remaining: null }).ok }).toEqual({ status, ok: true });
        // Each of these statuses fails on its own, whatever the counts say.
        for (const status of ['FAILED', 'DELETED_READBACK_UNPROVEN', 'CLEARED'] as const) {
            expect({ status, ok: legRecoveryVerdict({ ...base, mode: 'detect', status, found: 0, deleted: 0, remaining: null }).ok }).toEqual({ status, ok: false });
        }
        expect(legRecoveryVerdict({ ...base, mode: 'detect', status: 'HOLD_NO_ACK', deleted: 1 }).ok).toBe(false);
    });
    it('the mode comes from the acknowledgement presented, accepted or not', async () => {
        for (const [ack, mode, status] of [['', 'detect', 'HOLD_NO_ACK'], [recoveryDeleteAck('b'.repeat(40)), 'delete', 'HOLD_NO_ACK'], [ACK, 'delete', 'CLEARED']] as const) {
            const f = fakeAdmin([TARGET_ACCOUNT]);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ack });
            expect([report.mode, report.status]).toEqual([mode, status]);
            expect(legRecoveryReportLine(report)).toContain(`NIGHTLY_LEG_RECOVERY mode=${mode} status=${status} `);
            // A wrongly bound acknowledgement is an attempted delete that held: the run fails.
            expect(legRecoveryVerdict(report).ok).toBe(status === 'CLEARED' || mode === 'detect');
        }
    });
});

describe('credentials (review: an acknowledged delete run with missing credentials must fail, not skip)', () => {
    const all = [true, false].flatMap((deleteAuthorized) => [true, false].flatMap((hasUrl) => [true, false].map((hasServiceRole) => ({ deleteAuthorized, hasUrl, hasServiceRole }))));
    it('runs only with both credentials; without them a detect-only run skips and a delete run fails', () => {
        expect(all.map((p) => legCredentialVerdict(p).action)).toEqual(['run', 'fail', 'fail', 'fail', 'run', 'skip', 'skip', 'skip']);
        const messages = (action: string) => [...new Set(all.map((p) => legCredentialVerdict(p)).filter((v) => v.action === action).map((v) => v.message))];
        expect(messages('fail')).toEqual(['NOT RECOVERED: the delete was acknowledged but SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured; nothing was read or removed']);
        expect(messages('skip')).toEqual(['HOLD: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured for this detect-only run']);
        expect(messages('run')).toEqual(['credentials configured']);
    });
    it('anything but an explicit detect-only run fails closed, and presence is a strict true', () => {
        for (const deleteAuthorized of [undefined, null, 'false', 0, 1, 'true']) {
            expect(legCredentialVerdict({ deleteAuthorized: deleteAuthorized as never, hasUrl: false, hasServiceRole: true }).action).toBe('fail');
        }
        for (const present of [undefined, null, 'x', 1]) {
            expect(legCredentialVerdict({ deleteAuthorized: true, hasUrl: present as never, hasServiceRole: true }).action).toBe('fail');
            expect(legCredentialVerdict({ deleteAuthorized: false, hasUrl: true, hasServiceRole: present as never }).action).toBe('skip');
        }
    });
});

describe('the state-ref claim read and the entry point', () => {
    const file = (value: unknown, over: Record<string, unknown> = {}) => {
        const bytes = Buffer.from(JSON.stringify(value));
        return { ok: true, json: async () => ({ type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64'), ...over }) };
    };
    it('reads the pinned occurrence from the fixed public origin, read-only and without credentials', async () => {
        const fetchImpl = vi.fn(async () => file(CLAIM));
        expect(await readNightlyClaim(fetchImpl as never)).toEqual(CLAIM);
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
        expect(url).toBe('https://api.github.com/repos/relativityE/speaksharp/contents/occurrence/2026-12-12.json?ref=nightly-regression-state');
        expect(init.redirect).toBe('error');
        expect(init.method ?? 'GET').toBe('GET');
        expect(Object.keys(init.headers)).toEqual(['Accept']);
    });
    it('any doubt reads as null, which the route treats as a mismatch', async () => {
        const size = Buffer.from(JSON.stringify(CLAIM)).length;
        for (const answer of [{ ...file(CLAIM), ok: false }, file(CLAIM, { size: 9999 }), file(CLAIM, { size: size + 1 }), file(CLAIM, { size: size - 1 }), file(CLAIM, { size: 0 }), file(CLAIM, { type: 'dir' }), file(CLAIM, { encoding: 'utf-8' }),
            file([CLAIM]), file('x'), file(CLAIM, { content: 'x'.repeat(20000), size: 20000 }), { ok: true, json: async () => { throw new Error('bad'); } }]) {
            expect(await readNightlyClaim((async () => answer) as never)).toBeNull();
        }
        expect(await readNightlyClaim((async () => { throw new Error('offline'); }) as never)).toBeNull();
        const f = fakeAdmin([TARGET_ACCOUNT]);
        expect((await recover({ admin: f.admin, cleanup: f.cleanup as never, claim: await readNightlyClaim((async () => file({ ...CLAIM, runId: '1' })) as never) })).status).toBe('HOLD_CLAIM_MISMATCH');
    });
    it('the J7.c repair input: the shared value only as `from`; missing or malformed refuses with no value', () => {
        const OLD = 'a'.repeat(64);
        expect(j7cRepairInput({ shared: OLD })).toEqual({ ok: true, repinFrom: OLD });
        for (const shared of ['', undefined, null, 1, 'A'.repeat(64), OLD.slice(1), `${OLD} `]) {
            const verdict = j7cRepairInput({ shared });
            expect({ shared, ok: verdict.ok }).toEqual({ shared, ok: false });
            // A refusal carries no value at all, and never a pin field.
            expect(Object.keys(verdict).sort()).toEqual(['message', 'ok']);
            expect(JSON.stringify(verdict)).not.toMatch(/[aA]{63}/);
            expect((verdict as { message: string }).message).toMatch(/^NOT RECOVERED: .*nothing was read or removed$/);
        }
    });
    it('the spec checks authority and the claim BEFORE the service-role client exists, takes no selector, and writes nothing to GitHub', () => {
        const spec = readFileSync(resolve(__dirname, '../live/nightly-leg-recovery.live.spec.ts'), 'utf8');
        const client = spec.indexOf('createClient(SUPABASE_URL, SERVICE_ROLE');
        for (const before of ['const authority = recoveryAuthority({', "attempt: process.env.GITHUB_RUN_ATTEMPT ?? '',", 'if (!authority.ok) throw new Error(',
            'const claim = await readNightlyClaim();', 'if (!claimIsTarget(claim)) throw new Error(']) {
            expect(spec.indexOf(before)).toBeGreaterThan(-1);
            expect(spec.indexOf(before)).toBeLessThan(client);
        }
        expect(spec).toContain("ack: authority.deleteAuthorized ? ACK : ''");
        // Missing credentials: decided by the verdict (fail in delete mode), before the client, and the only skip there is.
        const credentialCheck = "const credentials = legCredentialVerdict({ deleteAuthorized: authority.deleteAuthorized, hasUrl: SUPABASE_URL !== '', hasServiceRole: SERVICE_ROLE !== '' });\n"
            + "        if (credentials.action === 'fail') throw new Error(credentials.message);\n"
            + "        test.skip(credentials.action !== 'run', credentials.message);";
        expect(spec).toContain(credentialCheck);
        expect(spec.indexOf(credentialCheck)).toBeLessThan(client);
        expect(spec.indexOf(credentialCheck)).toBeGreaterThan(spec.indexOf('if (!claimIsTarget(claim)) throw new Error('));
        expect(spec.match(/test\.skip\(/g)?.length).toBe(1);
        // The run's result is the verdict, so a hold in delete mode fails it.
        expect(spec).toContain('const verdict = legRecoveryVerdict(report);\n        expect(verdict.ok, verdict.message).toBe(true);');
        // #2225: delete mode's result is the committed-receipt recovery; only CLEARED passes, before any report is written.
        expect(spec).toContain('expect(recovered.cleared, runOwnedStartRecoveryLine(recovered)).toBe(true);\n            writeFileSync(REPORT_FILE,');
        expect(spec.match(/expect\(/g)?.length).toBe(2);
        // The only environment it reads: the Supabase pair, the acknowledgement, and GitHub's own run facts.
        expect([...new Set([...spec.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort())
            .toEqual(['GITHUB_REF', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SHA', 'NIGHTLY_LEG_ACCOUNT_DIGEST', 'NIGHTLY_RECOVERY_REPORT_FILE', 'RWT_WRITES_ACK', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
        // The pin is passed to the route and nowhere else: never printed, and no pin in the workflow or the spec's source.
        expect(spec.match(/ACCOUNT_DIGEST/g)?.length).toBe(4);
        expect(spec).toContain('accountDigest: ACCOUNT_DIGEST || null,');
        // The one J7.c pin repair (20261217140000): in an acknowledged delete the shared value is only the repair's `from`, a
        // missing one refuses before the client and the collector, and the collector is given no pin (the database derives it).
        const repinCheck = 'const repair = j7cRepairInput({ shared: ACCOUNT_DIGEST });\n'
            + '        if (authority.deleteAuthorized && !repair.ok) throw new Error(repair.message);';
        expect(spec).toContain(repinCheck);
        expect(spec.indexOf(repinCheck)).toBeGreaterThan(spec.indexOf('if (!claimIsTarget(claim)) throw new Error('));
        expect(spec.indexOf(repinCheck)).toBeLessThan(spec.indexOf(credentialCheck));
        expect(spec.indexOf(repinCheck)).toBeLessThan(client);
        const collect = '{ admin, repinFrom: repair.repinFrom, target: NIGHTLY_LEG_RECOVERY_TARGET, occurrenceKey: targetKey() })';
        expect(spec.match(/collectRunOwnedStartRecoveryFromAdmin\(/g)?.length).toBe(1);
        expect(spec).toContain(`if (!repair.ok) throw new Error(repair.message);\n            const recovered = await collectRunOwnedStartRecoveryFromAdmin(${collect}`);
        // The shared value is never the delete-mode pin, and there is no separate J7.c secret to supply.
        expect(spec).not.toMatch(/recoveryPin|\bpin: |J7C_ACCOUNT_DIGEST|NIGHTLY_J7C/);
        expect(spec.match(/console\.log\(/g)?.length).toBe(2);
        expect(spec).toContain('console.log(legRecoveryReportLine(report));');
        expect(spec).toContain('console.log(runOwnedStartRecoveryLine(recovered));');
        expect(spec).not.toMatch(/[a-f0-9]{64}/);
        expect(spec).not.toMatch(/writeRecoveryRecord|GITHUB_TOKEN|method: 'P(OST|ATCH|UT)'/);
        const helper = readFileSync(resolve(__dirname, '../live/helpers/rwtNightlyLegRecovery.ts'), 'utf8');
        expect(helper).not.toMatch(/writeRecoveryRecord|GITHUB_TOKEN|process\.env|closeFeedbackFence|cleanAndVerifyFeedbackFence|finishRunSaveJournalCleanups/);
    });
    it('the workflow gives the protected pin to the exact recovery spec only, as a secret, and a missing pin holds', async () => {
        const wf = readFileSync(resolve(__dirname, '../../.github/workflows/rc-gates.yml'), 'utf8');
        const RECOVERY_SPEC = 'tests/live/nightly-leg-recovery.live.spec.ts';
        const PIN_LINE = "          NIGHTLY_LEG_ACCOUNT_DIGEST: ${{ steps.recovery_authority.outputs.leg_recovery_spec == 'true' && steps.recovery_authority.outputs.j1e_recovery_spec != 'true' && steps.recovery_authority.outputs.j1ab_recovery_spec != 'true' && secrets.NIGHTLY_LEG_ACCOUNT_DIGEST || '' }}";
        // One non-comment mention in the whole workflow: this exact gated secret reference. No other step or job, no input, no literal.
        expect(wf.split('\n').filter((line) => line.includes('NIGHTLY_LEG_ACCOUNT_DIGEST') && !line.trim().startsWith('#'))).toEqual([PIN_LINE]);
        expect(wf.match(/secrets\.NIGHTLY_LEG_ACCOUNT_DIGEST/g)?.length).toBe(1);
        // No separate J7.c secret exists: the database derives the corrected pin.
        expect(wf).not.toContain('NIGHTLY_J7C');
        expect(wf).not.toMatch(/inputs\.[a-z_]*(digest|account_pin)/i);
        const pinAt = wf.indexOf(PIN_LINE);
        const stepAt = wf.lastIndexOf('\n      - name: ', pinAt) + 1;
        expect(wf.slice(stepAt, wf.indexOf('\n', stepAt))).toBe('      - name: Run DAST Live Gate (DIAGNOSTIC single spec — NOT a Gate 3 pass)');
        expect(wf.indexOf('\n      - name: ', pinAt)).toBeGreaterThan(wf.indexOf('        run: |', pinAt));

        // Review (Sam): an expression's == ignores case, so the gate is a boolean the credential-free step emits from a
        // literal, case-sensitive shell comparison. That step is the one directly before the diagnostic step and holds no secret.
        const guardAt = wf.indexOf('      - name: Interrupted-run recovery authority (default branch, exact SHA; credential-free)');
        const guard = wf.slice(guardAt, stepAt);
        expect(guardAt).toBeGreaterThan(-1);
        expect(guard.match(/\n {6}- name: /g)).toBeNull();
        expect(guard).toContain('\n        id: recovery_authority\n');
        expect(wf.match(/id: recovery_authority\n/g)?.length).toBe(1);
        expect(guard).toContain('          DIAGNOSTIC_SPEC: ${{ github.event.inputs.diagnostic_dast_spec }}\n');
        expect(guard).not.toMatch(/secrets\.|SERVICE_ROLE|SUPABASE_URL/);
        expect(wf.split('\n').filter((line) => line.includes('leg_recovery_spec') && !line.trim().startsWith('#')).map((line) => line.trim())).toEqual([
            'echo "leg_recovery_spec=true" >> "$GITHUB_OUTPUT"', 'echo "leg_recovery_spec=true" >> "$GITHUB_OUTPUT"', 'echo "leg_recovery_spec=true" >> "$GITHUB_OUTPUT"', 'echo "leg_recovery_spec=false" >> "$GITHUB_OUTPUT"', PIN_LINE.trim(),
            // #2225: the report file path, and the credential-free hand-off step, both for the exact spec only.
            "NIGHTLY_RECOVERY_REPORT_FILE: ${{ steps.recovery_authority.outputs.leg_recovery_spec == 'true' && format('{0}/nightly-recovery-report-{1}-{2}.json', runner.temp, github.run_id, github.run_attempt) || '' }}",
            "if: ${{ success() && steps.recovery_authority.outputs.leg_recovery_spec == 'true' && github.event.inputs.rwt_writes_ack == format('RWT-INTERRUPTED-RUN-RECOVERY-DELETE@{0}', github.sha) }}",
        ]);
        expect(wf).not.toMatch(/diagnostic_dast_spec == '[^']*' && secrets\./);

        // The step's own script, executed: only the exact path, in its exact case, yields true.
        const script = guard.slice(guard.indexOf('        run: |\n') + '        run: |\n'.length).split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');
        const dir = mkdtempSync(join(tmpdir(), 'leg-recovery-authority-'));
        writeFileSync(join(dir, 'git'), '#!/bin/sh\nprintf "%s\\n" "$FAKE_HEAD"\n', { mode: 0o755 });
        let n = 0;
        const decide = (spec: string, over: Record<string, string> = {}) => {
            const out = join(dir, `out-${n += 1}`);
            writeFileSync(out, '');
            const run = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_OUTPUT: out, GITHUB_RUN_ATTEMPT: '1',
                GITHUB_REF: 'refs/heads/main', GITHUB_SHA: SHA, FAKE_HEAD: SHA, RECOVERY_ACK: '', DIAGNOSTIC_SPEC: spec, ...over } });
            return { status: run.status, output: readFileSync(out, 'utf8') };
        };
        expect(decide(RECOVERY_SPEC)).toEqual({ status: 0, output: 'leg_recovery_spec=true\n' });
        expect(decide(RECOVERY_SPEC, { RECOVERY_ACK: ACK })).toEqual({ status: 0, output: 'leg_recovery_spec=true\n' });
        const j1e = 'tests/live/nightly-j1e-recovery.live.spec.ts';
        expect(decide(j1e,{RECOVERY_ACK:ACK})).toEqual({status:0,output:'leg_recovery_spec=true\nj1e_recovery_spec=true\n'});
        expect(decide(j1e.toUpperCase(),{RECOVERY_ACK:ACK})).toEqual({status:0,output:'leg_recovery_spec=false\n'});
        // Run 51804393186's J1 recovery: delete-only (no acknowledgement fails here), exact path and case only.
        const j1ab = 'tests/live/nightly-j1-recovery.live.spec.ts';
        expect(decide(j1ab, { RECOVERY_ACK: ACK })).toEqual({ status: 0, output: 'leg_recovery_spec=true\nj1ab_recovery_spec=true\n' });
        expect(decide(j1ab)).toEqual({ status: 1, output: '' });
        expect(decide(j1ab.toUpperCase(), { RECOVERY_ACK: ACK })).toEqual({ status: 0, output: 'leg_recovery_spec=false\n' });
        // Its own protected pin: one gated secret reference, never either existing leg pin, never the J1.e or leg spec.
        expect(wf.split('\n').filter((line) => line.includes('NIGHTLY_J1AB_ACCOUNT_DIGEST') && !line.trim().startsWith('#'))).toEqual([
            "          NIGHTLY_J1AB_ACCOUNT_DIGEST: ${{ steps.recovery_authority.outputs.j1ab_recovery_spec == 'true' && github.event.inputs.rwt_writes_ack == format('RWT-INTERRUPTED-RUN-RECOVERY-DELETE@{0}', github.sha) && secrets.NIGHTLY_J1AB_ACCOUNT_DIGEST || '' }}",
        ]);
        // Gate 3 rejects every diagnostic run as release qualification after the recovery, so the J1 state writer takes the
        // intentionally failed producer only with its own successful report publication, as J1.e does. The rejection stays.
        expect(wf).toContain("(github.event.inputs.diagnostic_dast_spec == '" + j1ab + "' && needs.gate-3-dast.result == 'failure' && needs.gate-3-dast.outputs.recovery_publish_outcome == 'success')");
        expect(wf).not.toContain("(github.event.inputs.diagnostic_dast_spec == '" + j1ab + "' && needs.gate-3-dast.result == 'success')");
        const reject = wf.slice(wf.indexOf('      - name: Reject diagnostic run as release qualification'));
        expect(reject).toMatch(/^ {6}- name: Reject diagnostic run as release qualification\n {8}timeout-minutes: 1\n {8}if: \$\{\{ always\(\) && github\.event\.inputs\.diagnostic_dast_spec != '' \}\}\n {8}run: \|\n[^\n]+\n {10}exit 1\n/);
        expect(decide(RECOVERY_SPEC, { RECOVERY_ACK: ACK }).output).not.toContain('j1ab');
        expect(decide(j1e, { RECOVERY_ACK: ACK }).output).not.toContain('j1ab');
        expect(wf.split('\n').filter((line) => line.includes('secrets.NIGHTLY_J1E_ACCOUNT_DIGEST'))).toEqual([
            "          NIGHTLY_J1E_ACCOUNT_DIGEST: ${{ steps.recovery_authority.outputs.j1e_recovery_spec == 'true' && github.event.inputs.rwt_writes_ack == format('RWT-INTERRUPTED-RUN-RECOVERY-DELETE@{0}', github.sha) && secrets.NIGHTLY_J1E_ACCOUNT_DIGEST || '' }}",
        ]);
        for (const other of [RECOVERY_SPEC.toUpperCase(), 'tests/live/Nightly-Leg-Recovery.live.spec.ts', 'Tests/live/nightly-leg-recovery.live.spec.ts', 'tests/live/nightly-leg-recovery.live.spec.TS',
            '', 'tests/live/interrupted-run-recovery.live.spec.ts', 'tests/live/rwt-open-mic-first-session.live.spec.ts', `${RECOVERY_SPEC} `, ` ${RECOVERY_SPEC}`,
            RECOVERY_SPEC.slice(0, -3), `x/${RECOVERY_SPEC}`, `${RECOVERY_SPEC},tests/live/auth.live.spec.ts`, 'tests/live/*.live.spec.ts']) {
            expect({ other, ...decide(other) }).toEqual({ other, status: 0, output: 'leg_recovery_spec=false\n' });
        }
        // A failed authority check stops the job and emits no boolean at all.
        for (const over of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_REF: 'refs/heads/feature' }, { FAKE_HEAD: 'b'.repeat(40) }, { RECOVERY_ACK: recoveryDeleteAck('b'.repeat(40)) }]) {
            expect({ over, ...decide(RECOVERY_SPEC, over) }).toEqual({ over, status: 1, output: '' });
        }
        rmSync(dir, { recursive: true, force: true });

        // The gate itself: the secret only for the literal 'true'; a skipped step (no output), 'false' or an unset secret give ''.
        const given = (flag: string, secret: string) => (flag.toLowerCase() === 'true' && secret) || '';
        expect(given('true', PIN)).toBe(PIN);
        expect([given('false', PIN), given('', PIN), given('true', '')]).toEqual(['', '', '']);
        // A missing pin: the spec turns '' into null, the route holds before any delete and the run fails.
        const spec = readFileSync(resolve(__dirname, '../live/nightly-leg-recovery.live.spec.ts'), 'utf8');
        expect(spec).toContain("const ACCOUNT_DIGEST = process.env.NIGHTLY_LEG_ACCOUNT_DIGEST ?? '';");
        expect(spec).toContain('accountDigest: ACCOUNT_DIGEST || null,');
        const f = fakeAdmin([TARGET_ACCOUNT]);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, accountDigest: given('true', '') || null });
        expect(report).toMatchObject({ status: 'HOLD_IDENTITY_UNPINNED', mode: 'delete', deleted: 0 });
        expect(f.cleanup).not.toHaveBeenCalled();
        expect(f.users).toEqual([TARGET_ACCOUNT]);
        expect(legRecoveryVerdict(report)).toEqual({ ok: false, message: 'NOT RECOVERED (status=HOLD_IDENTITY_UNPINNED): nothing was proven cleared; no recovery record may be written' });
    });
    it('the workflow guard covers the new spec in its credential-free step and grants it no write permission', () => {
        const wf = readFileSync(resolve(__dirname, '../../.github/workflows/rc-gates.yml'), 'utf8');
        const guardAt = wf.indexOf('      - name: Interrupted-run recovery authority (default branch, exact SHA; credential-free)');
        const dastAt = wf.indexOf('      - name: Run DAST Live Gate (DIAGNOSTIC single spec — NOT a Gate 3 pass)');
        const guard = wf.slice(guardAt, dastAt);
        expect(guardAt).toBeGreaterThan(-1);
        expect(guard).toContain("github.event.inputs.diagnostic_dast_spec == 'tests/live/nightly-leg-recovery.live.spec.ts'");
        expect(guard).not.toMatch(/secrets\.|SERVICE_ROLE|SUPABASE_URL/);
        // #2225: the one write in the workflow is the separate state-writer job; gate 3, which runs the spec, gets none.
        expect(wf.match(/contents: write/g)?.length).toBe(1);
        const gate3 = wf.slice(wf.indexOf('\n  gate-3-dast:\n'), wf.indexOf('\n  nightly-recovery-state-writer:\n'));
        expect(gate3).not.toMatch(/contents: write/);
    });
});
