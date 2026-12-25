/**
 * J1.e / J9: the server's authoritative refusal of recording access, remembered until a fresh answer says otherwise.
 *
 * THE GAP. When the server refuses a take's usage (a paid account that lapsed mid-take: heartbeat `trial_expired`; or
 * the placeholder save of a new take refused as `usage_exceeded`), the take ends. But the trial-ended screen and the
 * Start gate read the cached `check_usage_limit` answer, which is refreshed only on mount, focus, checkout or a
 * successful save. Until something refreshes it, the cache still says recording is allowed: the recorder returns to
 * "Ready to record", the next Start is accepted, the engine opens the microphone, and only then does the server refuse
 * the save. The person can repeat that indefinitely.
 *
 * THE RULE. A refusal is recorded here SYNCHRONOUSLY, before the failure transition, so an immediate second Start is
 * refused before any engine opens, whatever the cache says. The refusal also asks for a fresh usage answer. It is
 * cleared only by an answer from a request that saw that exact refusal before it started and says recording is allowed, so a
 * stale cached "allowed" can never reopen it, and renewed access (a payment, a fixed clock) can.
 *
 * Scoped to the account that was refused: a different signed-in account is not affected.
 */

export interface AccessRefusal {
    /** The account the server refused. */
    ownerId: string | null;
    /** The server's own reason, e.g. `trial_expired`. */
    reason: string;
}

type Listener = (refusal: AccessRefusal) => void;

const refusals = new Map<string | null, AccessRefusal>();
const listeners = new Set<Listener>();

/** Records the server's refusal for `ownerId` and notifies listeners (which refresh the usage answer). */
export function noteAccessRefused(ownerId: string | null, reason: string): void {
    const refusal = { ownerId, reason };
    refusals.set(ownerId, refusal);
    listeners.forEach((listener) => {
        try { listener(refusal); } catch { /* a listener must never break the failure path */ }
    });
}

/** The standing refusal for this account, or null. */
export function accessRefusalFor(ownerId: string | null | undefined): AccessRefusal | null {
    return refusals.get(ownerId ?? null) ?? null;
}

/**
 * Clears the refusal for `ownerId` when a usage answer fetched AFTER the refusal allows recording.
 * Returns true when it cleared one.
 */
export function clearAccessRefusalOnFreshAllow(
    ownerId: string | null | undefined,
    answer: { can_start?: boolean } | null | undefined,
    refusalAtRequestStart: AccessRefusal | null,
): boolean {
    const refusal = accessRefusalFor(ownerId);
    if (!refusal || refusal !== refusalAtRequestStart || answer?.can_start !== true) return false;
    refusals.delete(refusal.ownerId);
    return true;
}

export function subscribeAccessRefusal(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/**
 * What the person reads. Never "used up", "limit" or "allowance": a lapsed account has not used anything up.
 * `trial_expired` is the server's reason for an account without paid access; any other refusal says only that
 * recording is not available, which is all the reason supports.
 */
export function accessRefusalCopy(reason: string | null | undefined): { message: string } {
    return reason === 'trial_expired'
        ? { message: 'Your access has ended.' }
        : { message: "Recording isn't available on this account right now." };
}

/** The status for a take that the refusal ended: nothing from it was kept. */
export function refusedTakeStatus(reason: string | null | undefined): { message: string; detail: string } {
    return { ...accessRefusalCopy(reason), detail: 'This recording was not saved.' };
}

/** The server reason carried in a `Usage limit exceeded: <reason>` error, or null. */
export function usageRefusalReason(error: unknown): string | null {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    const match = /^Usage limit exceeded(?::\s*(\S+))?/.exec(message);
    if (!match) return null;
    return match[1] ?? 'usage_exceeded';
}

/**
 * N1: the takes whose COMPLETING save the server itself refused because the trial had ended. The database gives that
 * answer only for a take it did not admit while the trial was live, so it is final for that take: sending the same
 * save again gets the same refusal. The payment wall reads this so it says the recording was not saved, and offers
 * Retry Save only for a failure that a retry can still fix. Tab-local and content-free: an account id and the opaque
 * attempt id, never a session id or any text.
 */
const MAX_REFUSED_SAVES = 16;
const refusedSaves = new Set<string>();

export function noteTrialEndedSaveRefused(ownerId: string | null | undefined, attemptId: string | null | undefined): void {
    if (!ownerId || !attemptId) return;
    const key = `${ownerId}:${attemptId}`;
    refusedSaves.delete(key);
    refusedSaves.add(key);
    while (refusedSaves.size > MAX_REFUSED_SAVES) {
        const oldest = refusedSaves.values().next().value;
        if (oldest === undefined) break;
        refusedSaves.delete(oldest);
    }
}

/** True only for the exact account and recording attempt whose completing save the server refused as trial-ended. */
export function trialEndedSaveRefused(ownerId: string | null | undefined, attemptId: string | null | undefined): boolean {
    return Boolean(ownerId && attemptId) && refusedSaves.has(`${ownerId}:${attemptId}`);
}

export function __resetAccessRefusalForTests(): void {
    refusals.clear();
    listeners.clear();
    refusedSaves.clear();
}
