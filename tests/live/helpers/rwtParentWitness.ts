/**
 * Nightly take witness, the test's side (tools/cloud-test/nightly/ordinary-take-witness.cjs has the parent's).
 *
 * A browser test checks its own claim about the saved take. So that something outside the test can look too, the test, with
 * every page it owns already closed and BEFORE it deletes its account, creates the empty file `ready` in the directory the
 * parent job named, and waits a bounded time for the parent's empty `witnessed`. The parent finds the account from its own
 * reservation, never from this file: `ready` carries nothing and proves nothing.
 *
 * It cannot change the journey: it reads and writes no receipt row, never throws, and returns after at most
 * PARENT_WITNESS_POLL_MS whether or not the parent answered, so the owned cleanup that follows runs exactly as before. With
 * no directory named (every run but the nightly leg that has a reviewed witness) it returns at once and touches nothing.
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { RWT_ACCOUNT_PREFIX } from './rwtJourney';

/** How long the test waits for the parent. Below the step bound the spec gives it, and above the parent's own 35 s ceiling. */
export const PARENT_WITNESS_POLL_MS = 40_000;
const POLL_EVERY_MS = 250;

export type ParentWitnessWait = 'not_requested' | 'witnessed' | 'refused' | 'timeout' | 'unavailable';

/**
 * The two handoffs. `final`: every owned page closed, before the account is deleted (the parent looks for the one saved take).
 * `blocked` (J7.b/c, Sam 15 Dec): while the model download is still blocked and BEFORE recovery may start (the parent looks
 * for no take and no lease on the run's account). The parent's names are fixed in ordinary-take-witness.cjs.
 */
// `refusal` (blocked only, Sam 15 Dec): the parent's look did NOT verify the zero, so recovery must not start.
const HANDOFF_FILES = {
    final: { request: 'ready', answer: 'witnessed', refusal: null },
    blocked: { request: 'blocked', answer: 'blocked-witnessed', refusal: 'blocked-refused' },
    // J7.c (Sam, 12-18): after the network returns and BEFORE Retry, the parent looks for the held lease cleared and still no take.
    reconnected: { request: 'reconnected', answer: 'reconnected-witnessed', refusal: 'reconnected-refused' },
} as const;
export type ParentWitnessPhase = keyof typeof HANDOFF_FILES;
/**
 * J7.c: the localStorage prefix of the app's own record of a lease release it could not reach (recordingLease.ts
 * UNSETTLED_STARTS_KEY_PREFIX, pinned in rwtParentWitness.test.ts). The app drops the record once the server took the release.
 */
export const APP_UNSETTLED_LEASE_RECORD_PREFIX = 'speaksharp.recordingLease.unsettledStart.v2:';

export async function awaitParentTakeWitness(o: {
    dir?: string; alive?: () => boolean; now?: () => number; sleep?: (ms: number) => Promise<void>; waitMs?: number; phase?: ParentWitnessPhase;
    /** J7.c blocked request only: this Start's lease digest (startLeaseDigest), or null when it is unknown (sent empty). */
    leaseDigest?: string | null;
} = {}): Promise<ParentWitnessWait> {
    const files = HANDOFF_FILES[o.phase ?? 'final'];
    if (!files) return 'unavailable';
    if (o.leaseDigest !== undefined && (o.phase !== 'blocked' || (o.leaseDigest !== null && !/^[a-f0-9]{64}$/.test(o.leaseDigest)))) return 'unavailable';
    const dir = o.dir ?? process.env.RWT_NIGHTLY_HANDOFF_DIR ?? '';
    if (!dir) return 'not_requested';
    if (!isAbsolute(dir)) return 'unavailable';
    const now = o.now ?? Date.now;
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    try {
        // Empty requests are complete at exclusive creation. The digest needs to be written before publication.
        const request = join(dir, files.request);
        if (o.leaseDigest === undefined) {
            await writeFile(request, '', { flag: 'wx', mode: 0o600 });
        } else {
            // One writer in this leg's private directory. Keep the empty claim after success, even after consumption.
            const claim = join(dir, '.blocked-claim');
            await mkdir(claim, { mode: 0o700 });
            const staged = join(claim, 'digest');
            let published = false;
            try {
                await writeFile(staged, o.leaseDigest ?? '', { flag: 'wx', mode: 0o600 });
                const exists = await lstat(request).then(() => true, (e: NodeJS.ErrnoException) => {
                    if (e.code !== 'ENOENT') throw e;
                    return false;
                });
                if (exists) return 'unavailable';
                await rename(staged, request); // same filesystem; the parent only observes or removes this name
                published = true;
            } finally {
                if (!published) {
                    await unlink(staged).catch((e: NodeJS.ErrnoException) => {
                        if (e.code !== 'ENOENT') throw e;
                    });
                    await rmdir(claim);
                }
            }
        }
        const deadline = now() + (o.waitMs ?? PARENT_WITNESS_POLL_MS);
        while (now() < deadline && (o.alive?.() ?? true)) {
            if (files.refusal && await lstat(join(dir, files.refusal)).then(() => true, () => false)) return 'refused';
            if (await lstat(join(dir, files.answer)).then(() => true, () => false)) return 'witnessed';
            await sleep(POLL_EVERY_MS);
        }
        return 'timeout';
    } catch {
        return 'unavailable';
    }
}

/** The lease id an `acquire_recording_lease` request body named (`p_lease_id`), or null. Kept in memory only. */
export function requestLeaseId(postData: string | null): string | null {
    try {
        const id = (JSON.parse(postData ?? 'null') as { p_lease_id?: unknown } | null)?.p_lease_id;
        return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
    } catch {
        return null;
    }
}

/**
 * J7.c (PO/Sam, 12-18, temporary fingerprint): sha256 of `<run>:<attempt>:<lease id>` for the ONE acquire this Start sent, bound
 * to the run and attempt the parent reserved (ordinary-take-witness.cjs startLeaseDigest computes the same). Null unless exactly
 * one acquire with a well-formed id was seen and the run and attempt are well formed: no guess, no first-of-many.
 */
export function startLeaseDigest(acquired: ReadonlyArray<string | null>, env: Record<string, string | undefined> = process.env): string | null {
    const runId = env.GITHUB_RUN_ID ?? '';
    const attempt = env.GITHUB_RUN_ATTEMPT ?? '';
    if (acquired.length !== 1 || acquired[0] === null || !/^[1-9]\d{0,19}$/.test(runId) || !/^[1-9]\d{0,3}$/.test(attempt)) return null;
    return createHash('sha256').update(`${runId}:${attempt}:${acquired[0]}`).digest('hex');
}

/**
 * J7.b/c: whether recovery may start after the blocked-phase handoff. Outside the nightly leg nothing was asked, and recovery runs
 * as before. When the nightly asked, recovery starts only after the parent answered: a recovered take is never claimed without the
 * parent's zero before it (a timeout or an unusable handoff holds the recovery row instead).
 */
// A refused zero (`refused`) is never a start: only a verified zero or no request at all.
export function recoveryMayStart(wait: ParentWitnessWait): boolean {
    return wait === 'not_requested' || wait === 'witnessed';
}

/**
 * The address the parent job reserved for this leg, or null when it reserved none. With the parent's own 13-digit stamp in
 * RWT_NIGHTLY_ACCOUNT_STAMP the address is the usual run-owned one with that stamp in place of this process's clock, so the
 * parent knows the one address the leg may sign up with before the browser starts. Anything that is not exactly 13 digits is
 * no reservation: the caller mints its address as before.
 */
export function parentReservedEmail(label: string, env: Record<string, string | undefined> = process.env): string | null {
    const stamp = env.RWT_NIGHTLY_ACCOUNT_STAMP ?? '';
    if (!/^\d{13}$/.test(stamp)) return null;
    return `${RWT_ACCOUNT_PREFIX}${label}-${stamp}-${env.GITHUB_RUN_ID ?? 'local'}@${env.LIVE_TEST_EMAIL_DOMAIN || 'example.com'}`;
}
