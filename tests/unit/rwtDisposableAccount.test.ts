// @vitest-environment node
/**
 * The run-owned disposable account a scenario starts from (tests/live/helpers/rwtDisposableAccount.ts), driven offline: its
 * collaborators in rwtJourney are replaced, so nothing here touches a browser, the network or Production.
 * What is pinned: nothing is written before the preflight and the separate acknowledgement hold; the address is the parent
 * job's reserved one when it reserved one, and otherwise minted here as before; a missing canary claim holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const journey = vi.hoisted(() => ({
    preconditions: [] as string[], authorized: true, identity: [] as string[], claimed: true,
    signUps: [] as string[], calls: [] as string[],
}));
vi.mock('../live/helpers/rwtJourney', async (importOriginal) => ({
    ...await importOriginal<typeof import('../live/helpers/rwtJourney')>(),
    rwtPreconditionFailures: () => [...journey.preconditions],
    canaryClaimAuthorized: () => journey.authorized,
    installMicAcquisitionCounter: async () => { journey.calls.push('mic counter'); },
    requireApprovedSurface: async () => { journey.calls.push('surface'); },
    signUpDisposableAccount: async (_page: unknown, email: string) => {
        journey.calls.push('signup'); journey.signUps.push(email);
        return { uid: 'uid-1', signInOn: async () => {}, signOutAndSignIn: async () => { journey.calls.push('fresh sign-in'); } };
    },
    runOwnedIdentityFailures: async () => { journey.calls.push('identity'); return [...journey.identity]; },
    markRunOwnedAccountCanary: async () => { journey.calls.push('claim'); return journey.claimed; },
}));

import { prepareRunOwnedAccount, type RunOwner } from '../live/helpers/rwtDisposableAccount';
import { RWT_ACCOUNT_PREFIX, RWT_CANARY_CLAIM_ACK_VALUE } from '../live/helpers/rwtJourney';

const receiptOf = () => {
    const seen = { halts: [] as string[], rows: [] as string[], forbidden: [] as string[] };
    return { seen, receipt: {
        halt: (step: string, why: string) => { seen.halts.push(`${step}: ${why}`); },
        row: (name: string, verdict: string) => { seen.rows.push(`${name}=${verdict}`); },
        forbid: (...values: string[]) => { seen.forbidden.push(...values); },
    } };
};
const pageOf = (hasClaim = true) => ({ goto: async (path: string) => { journey.calls.push(`goto ${path}`); }, evaluate: async () => hasClaim });
const prepare = (r: ReturnType<typeof receiptOf>, owner: RunOwner, page = pageOf()) =>
    prepareRunOwnedAccount(page as never, r.receipt as never, owner, 'save-retry-request-lost', {}, 'service-role-placeholder');

beforeEach(() => {
    Object.assign(journey, { preconditions: [], authorized: true, identity: [], claimed: true, signUps: [], calls: [] });
    vi.stubEnv('RWT_CANARY_CLAIM_ACK', RWT_CANARY_CLAIM_ACK_VALUE);
    vi.stubEnv('GITHUB_RUN_ID', '49000000001');
    vi.stubEnv('LIVE_TEST_EMAIL_DOMAIN', 'example.test');
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('prepareRunOwnedAccount', () => {
    it('with a parent reservation it signs up exactly the reserved address, which the parent knew before the browser started', async () => {
        vi.stubEnv('RWT_NIGHTLY_ACCOUNT_STAMP', '1794310000000');
        const r = receiptOf(); const owner: RunOwner = { email: '', uid: '' };
        expect(await prepare(r, owner)).toBe(true);
        const reserved = `${RWT_ACCOUNT_PREFIX}save-retry-request-lost-1794310000000-49000000001@example.test`;
        expect(journey.signUps).toEqual([reserved]);
        expect(owner).toMatchObject({ email: reserved, uid: 'uid-1' });
        expect(r.seen.forbidden).toEqual([reserved, 'service-role-placeholder']);
        expect(journey.calls).toEqual(['mic counter', 'goto /auth/signup', 'surface', 'signup', 'identity', 'claim', 'fresh sign-in']);
        expect(r.seen.rows).toEqual(['run-owned signup=PASS', 'canary claim in fresh login=PASS']);
    });

    it('NEGATIVE CONTROL: with no reservation, or one that is not exactly 13 digits, the address is minted here as before', async () => {
        for (const stamp of [undefined, '179431000000', '17943100000000', 'x794310000000']) {
            journey.signUps = [];
            if (stamp === undefined) vi.stubEnv('RWT_NIGHTLY_ACCOUNT_STAMP', ''); else vi.stubEnv('RWT_NIGHTLY_ACCOUNT_STAMP', stamp);
            const before = Date.now();
            const r = receiptOf(); const owner: RunOwner = { email: '', uid: '' };
            expect(await prepare(r, owner)).toBe(true);
            const minted = /^rwt-journey-save-retry-request-lost-(\d{13})-49000000001@example\.test$/.exec(journey.signUps[0] ?? '');
            expect([stamp, minted !== null]).toEqual([stamp, true]);
            expect(Number(minted?.[1])).toBeGreaterThanOrEqual(before);
            expect(Number(minted?.[1])).toBeLessThanOrEqual(Date.now());
            expect(journey.signUps[0]).not.toContain(`-${stamp}-`);
        }
    });

    it('holds before any write when a precondition or the separate acknowledgement is missing', async () => {
        const cases: Array<() => void> = [
            () => { journey.preconditions = ['missing base URL']; },
            () => { journey.authorized = false; },
            () => { vi.stubEnv('RWT_CANARY_CLAIM_ACK', 'yes'); },
        ];
        for (const arrange of cases) {
            Object.assign(journey, { preconditions: [], authorized: true, calls: [], signUps: [] });
            vi.stubEnv('RWT_CANARY_CLAIM_ACK', RWT_CANARY_CLAIM_ACK_VALUE);
            arrange();
            const r = receiptOf(); const owner: RunOwner = { email: '', uid: '' };
            expect(await prepare(r, owner)).toBe(false);
            expect(journey.calls).toEqual([]);
            expect(owner).toEqual({ email: '', uid: '' });
            expect(r.seen.halts).toHaveLength(1);
            expect(r.seen.halts[0]).toMatch(/^preflight: HOLD before Production writes: /);
        }
    });

    it('an unverified identity throws; a claim that was not applied, or is absent from the fresh sign-in, holds', async () => {
        journey.identity = ['profile missing'];
        await expect(prepare(receiptOf(), { email: '', uid: '' })).rejects.toThrow('run-owned identity preflight failed: profile missing');
        journey.identity = []; journey.claimed = false;
        const notApplied = receiptOf();
        expect(await prepare(notApplied, { email: '', uid: '' })).toBe(false);
        expect(notApplied.seen.halts).toEqual(['canary claim: HOLD before qualifying traffic: the run-owned canary claim was not applied']);
        journey.claimed = true;
        const absent = receiptOf();
        expect(await prepare(absent, { email: '', uid: '' }, pageOf(false))).toBe(false);
        expect(absent.seen.rows).toContain('canary claim in fresh login=FAIL');
        expect(absent.seen.halts).toEqual(['canary claim: HOLD before scenario traffic: the fresh-login canary claim was absent']);
    });
});
