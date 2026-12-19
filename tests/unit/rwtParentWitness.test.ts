// @vitest-environment node
/**
 * Nightly take witness, the test's side: the bounded handoff (tests/live/helpers/rwtParentWitness.ts) and the parent-stamped
 * address (newDisposableEmail). Offline; nothing here touches a browser or the network.
 */
import { lstat, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { APP_UNSETTLED_LEASE_RECORD_PREFIX, PARENT_WITNESS_POLL_MS, awaitParentTakeWitness, parentReservedEmail, recoveryMayStart, requestLeaseId,
    startLeaseDigest } from '../live/helpers/rwtParentWitness';
import { newDisposableEmail } from '../live/helpers/rwtJourney';

const made: string[] = [];
const dirOf = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'parent-witness-')); made.push(d); return d; };
afterEach(async () => {
    delete process.env.RWT_NIGHTLY_HANDOFF_DIR; delete process.env.RWT_NIGHTLY_ACCOUNT_STAMP;
    await Promise.all(made.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
/** A clock the fake sleep advances, so the wait is exact and instant. */
const clock = (onSleep?: (elapsed: number) => Promise<void> | void) => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => { t += ms; await onSleep?.(t); }, elapsed: () => t };
};

describe('awaitParentTakeWitness', () => {
    it('asks once with an empty `ready` and returns as soon as the parent answers', async () => {
        const dir = await dirOf();
        const c = clock(async (elapsed) => { if (elapsed === 750) await writeFile(join(dir, 'witnessed'), ''); });
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep })).toBe('witnessed');
        expect(c.elapsed()).toBe(750);
        expect(await readFile(join(dir, 'ready'), 'utf8')).toBe('');
        expect((await readdir(dir)).sort()).toEqual(['ready', 'witnessed']);
    });

    it('NEGATIVE CONTROL: with no parent it gives up at its bound, and never throws or waits longer', async () => {
        const dir = await dirOf();
        const c = clock();
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep })).toBe('timeout');
        expect(c.elapsed()).toBe(PARENT_WITNESS_POLL_MS);
        // The bound is below the 45 s step the spec gives it and above the parent's 35 s ceiling.
        expect(PARENT_WITNESS_POLL_MS).toBe(40_000);
    });

    it('NEGATIVE CONTROL: not requested, unusable, repeated or abandoned, it returns at once and writes nothing more', async () => {
        // No directory named: every run except the nightly leg with a reviewed witness.
        expect(await awaitParentTakeWitness()).toBe('not_requested');
        expect(await awaitParentTakeWitness({ dir: '' })).toBe('not_requested');
        expect(await awaitParentTakeWitness({ dir: 'relative/dir' })).toBe('unavailable');
        expect(await awaitParentTakeWitness({ dir: join(await dirOf(), 'missing') })).toBe('unavailable');
        // A second request in the same run is not a new request.
        const dir = await dirOf();
        const c = clock(async () => { await writeFile(join(dir, 'witnessed'), '').catch(() => undefined); });
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep })).toBe('witnessed');
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep })).toBe('unavailable');
        // A step that has already timed out stops waiting.
        const late = await dirOf();
        const d = clock();
        expect(await awaitParentTakeWitness({ dir: late, alive: () => false, now: d.now, sleep: d.sleep })).toBe('timeout');
        expect(d.elapsed()).toBe(0);
        // The directory comes from the environment the parent set.
        const fromEnv = await dirOf();
        process.env.RWT_NIGHTLY_HANDOFF_DIR = fromEnv;
        const e = clock(async () => { await writeFile(join(fromEnv, 'witnessed'), '').catch(() => undefined); });
        expect(await awaitParentTakeWitness({ now: e.now, sleep: e.sleep })).toBe('witnessed');
    });
});

describe('parentReservedEmail', () => {
    const env = { GITHUB_RUN_ID: '501', LIVE_TEST_EMAIL_DOMAIN: 'nightly.example.test' };

    it('is the usual run-owned address with the parent\'s stamp, so the parent knows it before the browser starts', () => {
        const reserved = parentReservedEmail('save-retry-request-lost', { ...env, RWT_NIGHTLY_ACCOUNT_STAMP: '1797300000000' });
        expect(reserved).toBe('rwt-journey-save-retry-request-lost-1797300000000-501@nightly.example.test');
        // The same shape the unreserved address has: only the stamp's source differs.
        process.env.GITHUB_RUN_ID = '501'; process.env.LIVE_TEST_EMAIL_DOMAIN = 'nightly.example.test';
        const minted = newDisposableEmail('save-retry-request-lost');
        delete process.env.GITHUB_RUN_ID; delete process.env.LIVE_TEST_EMAIL_DOMAIN;
        expect(minted.replace(/-\d{13}-/, '-1797300000000-')).toBe(reserved);
    });

    it('NEGATIVE CONTROL: anything that is not exactly 13 digits is no reservation', () => {
        for (const bad of [undefined, '', '17973', '17973000000001', '179730000000x', ' 1797300000000', '1797300000000\n', 'x@evil.example']) {
            expect(parentReservedEmail('save-retry-request-lost', { ...env, RWT_NIGHTLY_ACCOUNT_STAMP: bad })).toBeNull();
        }
        expect(parentReservedEmail('save-retry-request-lost', {})).toBeNull();
    });
});

// J7.b/c (Sam, 15 Dec): a server-side, run-owned zero before recovery may start.
describe('J7.b/c blocked-phase handoff', () => {
    it('asks with its own empty `blocked` and waits for `blocked-witnessed`, never the final pair', async () => {
        const dir = await dirOf();
        const c = clock(async (elapsed) => {
            if (elapsed === 250) await writeFile(join(dir, 'witnessed'), ''); // the final answer is not this phase's answer
            if (elapsed === 1000) await writeFile(join(dir, 'blocked-witnessed'), '');
        });
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep, phase: 'blocked' })).toBe('witnessed');
        expect(c.elapsed()).toBe(1000);
        expect(await readFile(join(dir, 'blocked'), 'utf8')).toBe('');
        expect((await readdir(dir)).sort()).toEqual(['blocked', 'blocked-witnessed', 'witnessed']);
        // J7.c (Sam, 12-18): the reconnect look has its own pair; neither earlier answer releases it, its refusal stops Retry.
        const c2 = clock(async (elapsed) => { if (elapsed === 500) await writeFile(join(dir, 'reconnected-witnessed'), ''); });
        expect(await awaitParentTakeWitness({ dir, now: c2.now, sleep: c2.sleep, phase: 'reconnected' })).toBe('witnessed');
        expect(c2.elapsed()).toBe(500);
        const refusedDir = await dirOf();
        await writeFile(join(refusedDir, 'reconnected-refused'), '');
        await writeFile(join(refusedDir, 'blocked-witnessed'), '');
        const c3 = clock();
        expect(await awaitParentTakeWitness({ dir: refusedDir, now: c3.now, sleep: c3.sleep, phase: 'reconnected' })).toBe('refused');
        // The app's own unreached-release record prefix, as the live helper waits on it.
        expect(readFileSync(join(__dirname, '../../frontend/src/services/recordingLease.ts'), 'utf8'))
            .toContain(`export const UNSETTLED_STARTS_KEY_PREFIX = '${APP_UNSETTLED_LEASE_RECORD_PREFIX}';`);
        // J7.c (PO/Sam, 12-18): this Start's one acquire id, digested with run and attempt, is the blocked request's only content.
        const ID = '3f6c1d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
        const env = { GITHUB_RUN_ID: '50298575125', GITHUB_RUN_ATTEMPT: '1' };
        expect(requestLeaseId(JSON.stringify({ p_lease_id: ID.toUpperCase(), p_force: false }))).toBe(ID);
        for (const bad of [null, '', 'x', JSON.stringify({ p_lease_id: 'nope' }), JSON.stringify({ lease_id: ID })]) expect(requestLeaseId(bad)).toBeNull();
        const digest = startLeaseDigest([ID], env);
        expect(digest).toBe(createHash('sha256').update(`50298575125:1:${ID}`).digest('hex'));
        for (const [acquired, e] of [[[], env], [[ID, ID], env], [[null], env], [[ID], { GITHUB_RUN_ID: 'x', GITHUB_RUN_ATTEMPT: '1' }],
            [[ID], { GITHUB_RUN_ID: '1' }]] as const) expect(startLeaseDigest(acquired, e)).toBeNull();
        const dd = await dirOf();
        const c4 = clock(async (elapsed) => { if (elapsed === 250) await writeFile(join(dd, 'blocked-witnessed'), ''); });
        expect(await awaitParentTakeWitness({ dir: dd, now: c4.now, sleep: c4.sleep, phase: 'blocked', leaseDigest: digest })).toBe('witnessed');
        expect(await readFile(join(dd, 'blocked'), 'utf8')).toBe(digest);
        const published = await lstat(join(dd, 'blocked'));
        expect([published.size, published.nlink, published.mode & 0o777]).toEqual([64, 1, 0o600]);
        expect(await readdir(join(dd, '.blocked-claim'))).toEqual([]);
        await unlink(join(dd, 'blocked')); // parent consumes the digest
        expect(await awaitParentTakeWitness({ dir: dd, phase: 'blocked', leaseDigest: digest })).toBe('unavailable');
        expect(await awaitParentTakeWitness({ dir: dd, phase: 'blocked', leaseDigest: null })).toBe('unavailable');
        expect((await readdir(dd)).sort()).toEqual(['.blocked-claim', 'blocked-witnessed']);
        const collision = await dirOf();
        await writeFile(join(collision, 'blocked'), 'already there');
        expect(await awaitParentTakeWitness({ dir: collision, phase: 'blocked', leaseDigest: digest })).toBe('unavailable');
        expect(await readFile(join(collision, 'blocked'), 'utf8')).toBe('already there');
        expect(await readdir(collision)).toEqual(['blocked']); // staging data and the failed claim are gone
        const race = await dirOf();
        const requests = [digest, 'a'.repeat(64)];
        const results = await Promise.all(requests.map((leaseDigest) => awaitParentTakeWitness({
            dir: race, phase: 'blocked', leaseDigest, waitMs: 0,
        })));
        expect(results.toSorted()).toEqual(['timeout', 'unavailable']);
        expect(await readFile(join(race, 'blocked'), 'utf8')).toBe(requests[results.indexOf('timeout')]);
        // A digest only on the blocked request, and only well formed; nothing is written otherwise.
        const de = await dirOf();
        expect(await awaitParentTakeWitness({ dir: de, phase: 'reconnected', leaseDigest: digest })).toBe('unavailable');
        expect(await awaitParentTakeWitness({ dir: de, phase: 'blocked', leaseDigest: digest.toUpperCase() })).toBe('unavailable');
        expect(await readdir(de)).toEqual([]);
    });

    it('the blocked request leaves the final request free, so both phases happen once each', async () => {
        const dir = await dirOf();
        await writeFile(join(dir, 'blocked-witnessed'), '');
        await writeFile(join(dir, 'witnessed'), '');
        const c = clock();
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep, phase: 'blocked' })).toBe('witnessed');
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep })).toBe('witnessed');
        // A second blocked request is not a new request.
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep, phase: 'blocked' })).toBe('unavailable');
    });

    it('NEGATIVE CONTROL: recovery starts only when nothing was asked or the parent answered', async () => {
        expect(recoveryMayStart('not_requested')).toBe(true);
        expect(recoveryMayStart('witnessed')).toBe(true);
        expect(recoveryMayStart('timeout')).toBe(false);
        expect(recoveryMayStart('refused')).toBe(false);
        expect(recoveryMayStart('unavailable')).toBe(false);
        const dir = await dirOf();
        const c = clock();
        expect(recoveryMayStart(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep, phase: 'blocked' }))).toBe(false);
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep, phase: 'bogus' as never })).toBe('unavailable');
    });
});

describe('J7.b/c blocked-phase refusal (Sam, 15 Dec)', () => {
    it('a parent refusal returns `refused` at once, even if a stale answer file also exists, and recovery does not start', async () => {
        const dir = await dirOf();
        const c = clock(async (elapsed) => { if (elapsed === 500) await writeFile(join(dir, 'blocked-refused'), ''); });
        const wait = await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep, phase: 'blocked' });
        expect(wait).toBe('refused');
        expect(c.elapsed()).toBe(500);
        expect(recoveryMayStart(wait)).toBe(false);
        const both = await dirOf();
        await writeFile(join(both, 'blocked-refused'), ''); await writeFile(join(both, 'blocked-witnessed'), '');
        expect(await awaitParentTakeWitness({ dir: both, now: c.now, sleep: c.sleep, phase: 'blocked' })).toBe('refused');
    });
    it('the final phase has no refusal answer: a `blocked-refused` file never ends its wait', async () => {
        const dir = await dirOf();
        await writeFile(join(dir, 'blocked-refused'), '');
        const c = clock(async (elapsed) => { if (elapsed === 250) await writeFile(join(dir, 'witnessed'), ''); });
        expect(await awaitParentTakeWitness({ dir, now: c.now, sleep: c.sleep })).toBe('witnessed');
    });
});
