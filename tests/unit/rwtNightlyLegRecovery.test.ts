// @vitest-environment node
/**
 * Single-target nightly leg recovery (Sam, 12-13): at most ONE account, the pinned leg's, is ever handed to the cleanup, and
 * only when its id, address and server-written run binding all agree. Other legs, other runs and near misses are never
 * touched. `CLEARED` needs found-one, deleted and the same identity proven gone; an empty lookup or an incomplete readback
 * never clears. The entry point checks authority and the state ref's claim before any credential exists.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MIN_AGE_MS, RWT_JOURNEY_LABELS, recoveryDeleteAck, selectInterruptedRunAccounts, type AuthUserLike } from '../live/helpers/rwtInterruptedRunRecovery';
import {
    legAccountPrefix, legAgeFloorMs, legRecoveryReportLine, nightlyLegBinding, readNightlyClaim, recoverNightlyLeg, selectNightlyLegTarget,
    type LegRecoveryAdmin, type LegRecoveryReport,
} from '../live/helpers/rwtNightlyLegRecovery';

const nightly = createRequire(import.meta.url)(resolve(__dirname, '../../tools/cloud-test/nightly/nightly-recovery-record.cjs')) as {
    NIGHTLY_LEG_RECOVERY_TARGET: { slot: string; runId: string; attempt: number; leg: string; sourceSha: string; servedSha: string; accountLabel: string };
    buildRecoveryRecord: (i: { claim: unknown; report: unknown; recovery: { runId: string; attempt: number; sha: string } }) => Record<string, unknown> | null;
};
const TARGET = nightly.NIGHTLY_LEG_RECOVERY_TARGET;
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
/** The leg's one real account. */
const TARGET_ACCOUNT = acct(1, address('adverse-mic-denied'));
/** Everything that must never be touched: other legs of the same run, the same leg of other runs, and people. */
const BYSTANDERS: AuthUserLike[] = [
    acct(2, address('adverse-download-fails')),                               // J7.b, same run
    acct(3, address('adverse-offline-mid-download')),                         // J7.c, same run
    acct(4, address('open-mic')),                                             // J1, same run
    acct(5, address('adverse-mic-denied', '49100000000'), bound('49100000000')), // J7.a of another run
    acct(6, 'person@gmail.com', {}),
    acct(7, address('one-instance')),                                         // J6, same run
];

const fakeAdmin = (initial: AuthUserLike[], opts: { fences?: unknown; fenceError?: string; journal?: unknown[]; perPageLimit?: number; getUserById?: LegRecoveryAdmin['auth']['admin']['getUserById'] } = {}) => {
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
    const rpc = vi.fn(async (fn: string) => {
        if (fn === 'list_unresolved_rwt_feedback_fences_v1' && opts.fenceError) return { data: null, error: { code: opts.fenceError } };
        if (fn === 'list_unresolved_rwt_feedback_fences_v1') return opts.fences === undefined ? { data: null, error: { code: 'PGRST202' } } : { data: opts.fences, error: null };
        // Each read takes the next scripted inventory answer; the last one repeats. None scripted = a database before the migration.
        const next = journal.length > 1 ? journal.shift() : journal[0];
        return next === undefined ? { data: null, error: { code: 'PGRST202' } } : next;
    });
    const admin = { auth: { admin: { listUsers, getUserById } }, rpc } as unknown as LegRecoveryAdmin;
    const cleanup = vi.fn(async ({ capturedUid }: { capturedUid: string }) => {
        users.splice(users.findIndex((u) => u.id === capturedUid), 1);
        return capturedUid;
    });
    return { admin, cleanup, users, getUserById, rpc };
};
const terminal = async () => 'terminal' as const;
const recover = (p: Partial<Parameters<typeof recoverNightlyLeg>[0]> & { admin: LegRecoveryAdmin }) =>
    recoverNightlyLeg({ nowMs: NOW, ack: ACK, sha: SHA, domain: D, claim: CLAIM, runState: terminal, ...p });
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
        selectNightlyLegTarget(users, { domain: D, nowMs: NOW, ...over });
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
            const miss = acct(8, address('adverse-mic-denied'), meta);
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
    it('a fresh, future-dated or malformed account is not eligible', () => {
        for (const over of [{ created_at: fresh }, { created_at: new Date(NOW + 60_000).toISOString() }, { created_at: 'yesterday' }, { created_at: undefined }, { id: 'not-a-uuid' }, { id: 7 }]) {
            expect({ over, got: select([{ ...TARGET_ACCOUNT, ...over } as AuthUserLike]).status }).toEqual({ over, got: 'HOLD_NOT_ELIGIBLE' });
        }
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
        expect(report).toEqual({ status: 'CLEARED', runId: RUN, attempt: 1, leg: 'J7.a', scanned: 7, found: 1, deleted: 1, remaining: 0, otherLegs: 4, nearMiss: 0 });
        expect(f.cleanup.mock.calls).toEqual([[{ admin: f.admin, capturedUid: uuid(1), createdEmail: address('adverse-mic-denied'), runOwnedPrefix: 'rwt-journey-adverse-mic-denied-',
            recovery: { originalBinding: BINDING, dispatchSha: SHA, deleteAck: ACK, minAgeMs: MIN_AGE_MS } }]]);
        // A caller cannot lower the floor the cleanup is given.
        const low = fakeAdmin([TARGET_ACCOUNT]);
        await recover({ admin: low.admin, cleanup: low.cleanup as never, minAgeMs: 0 });
        expect((low.cleanup.mock.calls[0][0] as unknown as { recovery: { minAgeMs: number } }).recovery.minAgeMs).toBe(MIN_AGE_MS);
        // Isolation: every bystander is still there, untouched.
        expect(f.users).toEqual(BYSTANDERS);
        expect(f.getUserById).toHaveBeenCalledWith(uuid(1));
        // The record builder accepts exactly this report.
        expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: { runId: '49200000001', attempt: 1, sha: SHA } })?.outcome).toBe('cleared');
    });
    it('NO FALSE CLEAR: an empty first lookup is NOTHING_FOUND, deletes nothing and can build no record', async () => {
        const f = fakeAdmin(BYSTANDERS);
        const report = await recover({ admin: f.admin, cleanup: f.cleanup as never });
        expect([report.status, report.found, report.deleted, report.remaining, f.cleanup.mock.calls.length]).toEqual(['NOTHING_FOUND', 0, 0, null, 0]);
        expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: { runId: '49200000001', attempt: 1, sha: SHA } })).toBeNull();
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
            ['HOLD_INCOMPLETE_LISTING', {}, [TARGET_ACCOUNT], { journal: [{ data: null, error: { code: '54000' } }] }],
            ['HOLD_INCOMPLETE_LISTING', {}, [TARGET_ACCOUNT], { journal: [{ data: { claims: 3, live: 0, unbound: 0, runs: [] }, error: null }] }],
            ['FAILED', {}, [TARGET_ACCOUNT], { journal: [{ data: null, error: { code: '42501' } }] }],
            ['FAILED', {}, [TARGET_ACCOUNT], { fences: 'not-a-list' }],
            ['FAILED', {}, [TARGET_ACCOUNT], { fenceError: '42501' }],
        ];
        for (const [status, over, users, opts] of cases) {
            const f = fakeAdmin(users, opts);
            const report = await recover({ admin: f.admin, cleanup: f.cleanup as never, ...over });
            expect({ status, got: report.status, deleted: report.deleted, cleanups: f.cleanup.mock.calls.length, left: f.users.length })
                .toEqual({ status, got: status, deleted: 0, cleanups: 0, left: users.length });
            expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: { runId: '49200000001', attempt: 1, sha: SHA } })).toBeNull();
        }
    });
    it('a claim mismatch is refused before the listing is even read', async () => {
        const f = fakeAdmin([TARGET_ACCOUNT]);
        await recover({ admin: f.admin, cleanup: f.cleanup as never, claim: { ...CLAIM, runId: '49002004879' } });
        expect((f.admin.auth.admin.listUsers as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
        expect(f.rpc.mock.calls.length).toBe(0);
    });
    it('residue of OTHER runs does not hold this leg and is never finished here', async () => {
        const other = { ...BINDING, runId: '49100000000' };
        const f = fakeAdmin([TARGET_ACCOUNT], { fences: [{ run_key: 'k', binding: other }], journal: [inventory([{ binding: other, claims: 2, recent: 0 }], 1)] });
        expect((await recover({ admin: f.admin, cleanup: f.cleanup as never })).status).toBe('CLEARED');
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
            ['the claim inventory cannot be read after the delete', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), { data: null, error: { code: '54000' } }] }],
            ['the claim inventory was readable and now answers no such function', 'DELETED_READBACK_UNPROVEN', null, (f) => ({ cleanup: f.cleanup as never }), { journal: [inventory([]), { data: null, error: { code: 'PGRST202' } }] }],
        ];
        for (const [name, status, remaining, over, opts] of variants) {
            const f = fakeAdmin([TARGET_ACCOUNT], opts);
            const report = await recover({ admin: f.admin, ...over(f) });
            expect({ name, status: report.status, deleted: report.deleted, remaining: report.remaining }).toEqual({ name, status, deleted: 1, remaining });
            expect(nightly.buildRecoveryRecord({ claim: CLAIM, report, recovery: { runId: '49200000001', attempt: 1, sha: SHA } })).toBeNull();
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
        expect(line).toBe('NIGHTLY_LEG_RECOVERY status=CLEARED run=49002004878 attempt=1 leg=J7.a scanned=7 found=1 deleted=1 remaining=0 other_legs=4 near_miss=0');
        for (const secret of [uuid(1), '@', D, 'rwt-journey', '1797000000000']) expect(`${line} ${JSON.stringify(report)}`).not.toContain(secret);
        expect(legRecoveryReportLine({ ...report, status: 'NOTHING_FOUND', remaining: null })).toContain('remaining=unmeasured');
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
    it('the spec checks authority and the claim BEFORE the service-role client exists, takes no selector, and writes nothing to GitHub', () => {
        const spec = readFileSync(resolve(__dirname, '../live/nightly-leg-recovery.live.spec.ts'), 'utf8');
        const client = spec.indexOf('createClient(SUPABASE_URL, SERVICE_ROLE');
        for (const before of ['const authority = recoveryAuthority({', "attempt: process.env.GITHUB_RUN_ATTEMPT ?? '',", 'if (!authority.ok) throw new Error(',
            'const claim = await readNightlyClaim();', 'if (!claimIsTarget(claim)) throw new Error(']) {
            expect(spec.indexOf(before)).toBeGreaterThan(-1);
            expect(spec.indexOf(before)).toBeLessThan(client);
        }
        expect(spec).toContain("ack: authority.deleteAuthorized ? ACK : ''");
        // The only environment it reads: the Supabase pair, the acknowledgement, and GitHub's own run facts.
        expect([...new Set([...spec.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]))].sort())
            .toEqual(['GITHUB_REF', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SHA', 'RWT_WRITES_ACK', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
        expect(spec).not.toMatch(/writeRecoveryRecord|GITHUB_TOKEN|method: 'P(OST|ATCH|UT)'/);
        const helper = readFileSync(resolve(__dirname, '../live/helpers/rwtNightlyLegRecovery.ts'), 'utf8');
        expect(helper).not.toMatch(/writeRecoveryRecord|GITHUB_TOKEN|process\.env|closeFeedbackFence|cleanAndVerifyFeedbackFence|finishRunSaveJournalCleanups/);
    });
    it('the workflow guard covers the new spec in its credential-free step and grants it no write permission', () => {
        const wf = readFileSync(resolve(__dirname, '../../.github/workflows/rc-gates.yml'), 'utf8');
        const guardAt = wf.indexOf('      - name: Interrupted-run recovery authority (default branch, exact SHA; credential-free)');
        const dastAt = wf.indexOf('      - name: Run DAST Live Gate (DIAGNOSTIC single spec — NOT a Gate 3 pass)');
        const guard = wf.slice(guardAt, dastAt);
        expect(guardAt).toBeGreaterThan(-1);
        expect(guard).toContain("github.event.inputs.diagnostic_dast_spec == 'tests/live/nightly-leg-recovery.live.spec.ts'");
        expect(guard).not.toMatch(/secrets\.|SERVICE_ROLE|SUPABASE_URL/);
        expect(wf).not.toMatch(/contents: write/);
    });
});
