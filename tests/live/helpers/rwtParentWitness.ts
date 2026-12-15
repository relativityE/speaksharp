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
import { lstat, writeFile } from 'node:fs/promises';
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
} as const;
export type ParentWitnessPhase = keyof typeof HANDOFF_FILES;

export async function awaitParentTakeWitness(o: {
    dir?: string; alive?: () => boolean; now?: () => number; sleep?: (ms: number) => Promise<void>; waitMs?: number; phase?: ParentWitnessPhase;
} = {}): Promise<ParentWitnessWait> {
    const files = HANDOFF_FILES[o.phase ?? 'final'];
    if (!files) return 'unavailable';
    const dir = o.dir ?? process.env.RWT_NIGHTLY_HANDOFF_DIR ?? '';
    if (!dir) return 'not_requested';
    if (!isAbsolute(dir)) return 'unavailable';
    const now = o.now ?? Date.now;
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    try {
        // `wx`: one request per run. A second call, or a file already there, is not a new request.
        await writeFile(join(dir, files.request), '', { flag: 'wx', mode: 0o600 });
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
