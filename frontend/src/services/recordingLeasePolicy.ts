/**
 * ACCOUNT-REC-LEASE — pure client-side interpretation of the server recording-lease RPCs.
 *
 * The DB (acquire/heartbeat/release_recording_lease) is the AUTHORITY; this module just turns its
 * results into a client action + friendly copy, so the controller/UX logic is unit-testable and the
 * messaging never leaks raw ids. Decisions (locked with product): one active recording per account;
 * a live other device blocks, with no takeover.
 */

export interface AcquireLeaseResult {
    acquired?: boolean;
    reason?: string;
    holder_label?: string | null;
    started_at?: string | null;
    took_over?: boolean;
}

export type LeaseDecision =
    | { action: 'start'; tookOver: boolean }
    | { action: 'blocked'; holderLabel: string; startedAt: string | null; message: string }
    | { action: 'error'; reason: string; message: string };

/**
 * J5.c (Sam, Dec 7): the account's lease is held by another take. The server cannot tell a take still recording in
 * another tab or on another device from one whose tab was just closed: a closed tab's lease stays live until 15 s after
 * its last 5 s heartbeat. So the copy names neither place and claims nothing it cannot know (the holder's own label reads
 * "this browser" wherever it is shown), and gives both truthful ways forward: stop it where it runs, or wait out the window.
 */
export const LEASE_BUSY_MESSAGE =
    'A recording on your account is still running elsewhere, or was just closed and is still ending. ' +
    'If it’s still running, stop it there. Otherwise wait about 15 seconds, then try again here.';

/** Interpret an `acquire_recording_lease` RPC result into a client action + user-facing copy. */
export function interpretAcquireResult(result: AcquireLeaseResult | null | undefined): LeaseDecision {
    if (!result) {
        return { action: 'error', reason: 'no_response', message: LEASE_UNCONFIRMED_MESSAGE };
    }
    if (result.acquired) {
        return { action: 'start', tookOver: Boolean(result.took_over) };
    }
    if (result.reason === 'held_by_other') {
        const holderLabel = (result.holder_label && result.holder_label.trim()) || 'another device';
        return { action: 'blocked', holderLabel, startedAt: result.started_at ?? null, message: LEASE_BUSY_MESSAGE };
    }
    if (result.reason === 'unauthenticated') {
        return { action: 'error', reason: 'unauthenticated', message: 'Please sign in again to start recording.' };
    }
    return { action: 'error', reason: result.reason ?? 'unknown', message: 'Could not start recording. Please try again.' };
}

export interface HeartbeatLeaseResult {
    valid?: boolean;
    reason?: string;
}

/**
 * True when the lease is no longer ours (another device took over, or it was released) — the caller
 * must stop recording. A network error (undefined) is NOT treated as revoked; transient failures
 * should not interrupt an in-progress recording.
 */
export function isLeaseRevoked(result: HeartbeatLeaseResult | null | undefined): boolean {
    return result != null && result.valid === false;
}

/** A short, non-sensitive device label for the lease holder (no auth/PII). */
export function buildHolderLabel(platform?: string): string {
    const p = (platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '') ?? '').trim();
    return p ? `this browser on ${p}` : 'this browser';
}

/**
 * #1476: the server refused this take's session because another device holds the account's lease (it took over
 * between this device's acquire and its create). Starts with "Recording could not start" so the controller surfaces it.
 */
/** #1476: the lease authority could not answer, so a Start is not admitted (fail closed). */
export const LEASE_UNCONFIRMED_MESSAGE = 'Could not check your other devices. Please try again.';

export const LEASE_NOT_HELD_MESSAGE =
    'Recording could not start: another device is recording on this account. Stop it there before trying again here.';

/** #1476: this device's take was displaced — another device took over the account's one engine. */
export const LEASE_REVOKED_MESSAGE =
    'This recording stopped because SpeakSharp could no longer confirm its recording lease. What was recorded here is being saved.';
