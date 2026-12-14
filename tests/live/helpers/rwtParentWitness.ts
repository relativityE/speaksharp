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

export type ParentWitnessWait = 'not_requested' | 'witnessed' | 'timeout' | 'unavailable';

export async function awaitParentTakeWitness(o: {
    dir?: string; alive?: () => boolean; now?: () => number; sleep?: (ms: number) => Promise<void>; waitMs?: number;
} = {}): Promise<ParentWitnessWait> {
    const dir = o.dir ?? process.env.RWT_NIGHTLY_HANDOFF_DIR ?? '';
    if (!dir) return 'not_requested';
    if (!isAbsolute(dir)) return 'unavailable';
    const now = o.now ?? Date.now;
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    try {
        // `wx`: one request per run. A second call, or a file already there, is not a new request.
        await writeFile(join(dir, 'ready'), '', { flag: 'wx', mode: 0o600 });
        const deadline = now() + (o.waitMs ?? PARENT_WITNESS_POLL_MS);
        while (now() < deadline && (o.alive?.() ?? true)) {
            if (await lstat(join(dir, 'witnessed')).then(() => true, () => false)) return 'witnessed';
            await sleep(POLL_EVERY_MS);
        }
        return 'timeout';
    } catch {
        return 'unavailable';
    }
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
