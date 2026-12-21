/**
 * #1354 — the authority on whether a new recording may start.
 *
 * WHY THIS IS NOT JUST THE STORE. The store gate is a UI signal; it is per-tab, it can be stale, and a
 * second already-open tab never sees debt that another tab queued (browser `storage` events notify
 * OTHER tabs, never the writer). Enforcement therefore reads the VERIFIED durable queue on every real
 * Start attempt and never trusts the store for the decision.
 *
 * Fail-closed throughout: an unreadable or corrupt queue blocks, because "we could not tell" is not
 * "there is no debt".
 */
import { getQueueEntriesForUser, PROGRESS_QUEUE_STORAGE_KEY as QUEUE_KEY, PROGRESS_QUEUE_V2_PREFIX } from './progressReconcileQueue';
import type { QueueEntry, QueueFailure } from './progressReconcileQueue';

export type StartGateVerdict =
    | { allowed: true }
    | { allowed: false; reason: 'queued_debt'; sessionId: string }
    | { allowed: false; reason: 'queue_unreadable'; failure: QueueFailure }
    | { allowed: false; reason: 'in_flight'; sessionId: string }
    | { allowed: false; reason: 'unresolved_evidence'; sessionId: string };

/**
 * RWT-20 C2 — IN-PAGE HOLD EXPIRY (PM RETURN 5668961740, Codex 4008444044).
 *
 * Lock ownership governs who may MUTATE the shared queue; it must not govern how long the user waits. When this page's
 * bounded retry schedule reaches an obligation's release deadline while another context still owns its attempt lock,
 * the release cannot be written safely, so the hold expires here instead: in memory, for this page. Nothing is written
 * and no success is claimed. The entry stays durable and unreleased, and the owning context or a later load still
 * records or releases it. Keyed by owner and by the obligation's own enqueue time, so a later obligation for the same
 * session is never expired in advance.
 */
type HoldIdentity = Pick<QueueEntry, 'sessionId' | 'enqueuedAtIso'>;
const expiredHolds = new Set<string>();
const holdKey = (ownerId: string, entry: HoldIdentity) => `${ownerId}\u0000${entry.sessionId}\u0000${entry.enqueuedAtIso}`;

export function expireProgressDebtHold(ownerId: string, entry: HoldIdentity): void {
    expiredHolds.add(holdKey(ownerId, entry));
}

export function isProgressDebtHoldExpired(ownerId: string, entry: HoldIdentity): boolean {
    return expiredHolds.has(holdKey(ownerId, entry));
}

/** Test-only: forget this page's hold expiries between cases. */
export function __resetProgressDebtHoldExpiryForTests(): void {
    expiredHolds.clear();
}

/**
 * Decide from the DURABLE queue alone, for this exact owner.
 *
 * `ownerId` is required: debt belongs to an account, and another account's debt must never block the
 * current user. A missing owner means we cannot scope the question, so nothing is blocked here — the
 * in-flight store gate still applies, and a save without an owner already fails closed at the seam.
 */
export function evaluateDurableStartGate(ownerId: string | null | undefined): StartGateVerdict {
    if (!ownerId) return { allowed: true };
    const owed = getQueueEntriesForUser(ownerId);
    if (!owed.ok) return { allowed: false, reason: 'queue_unreadable', failure: owed.failure };
    // RWT-20: debt whose bounded retries are exhausted is RELEASED. It stays durable and is still retried on later
    // loads, but it no longer holds Start — an unbounded hold locked a Production user out for ~88 minutes. Only
    // debt still inside its retry bound blocks. C2: neither does a hold this page expired at its release deadline.
    const blocking = owed.entries.find((e) => !e.releasedAtIso && !isProgressDebtHoldExpired(ownerId, e));
    if (blocking) return { allowed: false, reason: 'queued_debt', sessionId: blocking.sessionId };
    return { allowed: true };
}

/**
 * The full Start decision: durable debt first, then any IN-FLIGHT evaluation for this owner.
 *
 * The in-flight state cannot live in the queue — nothing is queued while an evaluation is still
 * resolving — so it is the one input taken from the store. It is still owner-checked: a `resolving`
 * gate left behind by a PREVIOUS account must not block the current one, and equally must not be
 * cleared by that account's late-arriving result.
 */
export function evaluateStartGate(
    ownerId: string | null | undefined,
    inFlight: { sessionId: string; ownerId: string | null; state: 'resolving' | 'queued' | 'unresolved' } | null,
): StartGateVerdict {
    const durable = evaluateDurableStartGate(ownerId);
    if (!durable.allowed) return durable;
    if (inFlight && inFlight.ownerId === (ownerId ?? null)) {
        // The gate's STATE must survive into the verdict: `resolving`, `queued` and `unresolved` are
        // three different situations for the user and get three different actionable messages.
        // Collapsing them to one reason lost that distinction.
        if (inFlight.state === 'queued') return { allowed: false, reason: 'queued_debt', sessionId: inFlight.sessionId };
        if (inFlight.state === 'unresolved') return { allowed: false, reason: 'unresolved_evidence', sessionId: inFlight.sessionId };
        return { allowed: false, reason: 'in_flight', sessionId: inFlight.sessionId };
    }
    return { allowed: true };
}

/** The last session is still being saved: the Progress gate's in-flight notice, and the returned page's while a take it left saves. */
export const FINISHING_LAST_SESSION = 'Finishing up your last session — one moment.';

/** Content-free, actionable copy. Never names a session, an account, or an error body. */
export function startGateMessage(verdict: StartGateVerdict): string | null {
    if (verdict.allowed) return null;
    switch (verdict.reason) {
        case 'in_flight':
            return FINISHING_LAST_SESSION;
        case 'queued_debt':
            return 'Finishing up your last session — this will retry automatically. You can start again once it completes.';
        // #1354: both of these mean the same thing to the user — we cannot PROVE the last session's
        // progress was recorded — and both are usually browser storage being unavailable (private
        // browsing, a full quota, site data blocked). Saying "reload to retry" alone was misleading:
        // a reload does not fix unavailable storage, and there is deliberately no "continue anyway".
        case 'unresolved_evidence':
        case 'queue_unreadable':
            return "We couldn't confirm your last session's progress was saved. Check that browser storage is available, then reload to retry.";
    }
}

/**
 * Canary 36142201470 — is this recorder message a refusal the Progress gate itself produced? Used to clear exactly that
 * copy once the same owner's gate clears, and never anything else (a mic, model or save error keeps its message).
 */
const GATE_REFUSAL_MESSAGES: ReadonlySet<string> = new Set(
    (['in_flight', 'queued_debt', 'unresolved_evidence', 'queue_unreadable'] as const)
        .map((reason) => startGateMessage(reason === 'queue_unreadable'
            ? { allowed: false, reason, failure: 'corrupt' }
            : { allowed: false, reason, sessionId: '' }) as string),
);
export function isProgressGateRefusalMessage(message: string | null | undefined): boolean {
    return typeof message === 'string' && GATE_REFUSAL_MESSAGES.has(message);
}

/**
 * The user-facing notice for the CURRENT gate, or null when nothing is blocking.
 *
 * Shares `startGateMessage` so the rendered copy and the controller's refusal message can never drift
 * apart, and takes the resolved-owner as an input so the "we have not looked yet" window gets honest
 * copy of its own instead of silently reading as "ready".
 */
export function progressGateNotice(gate: GateState, resolvedForOwner: boolean): string | null {
    if (!resolvedForOwner) return 'Checking your last session…';
    if (!gate) return null;
    const reason = gate.state === 'resolving' ? 'in_flight'
        : gate.state === 'queued' ? 'queued_debt'
        : 'unresolved_evidence';
    return startGateMessage({ allowed: false, reason, sessionId: gate.sessionId });
}

/**
 * localStorage key the durable queue lives under — exported so the cross-tab listener can filter.
 * #1354: RE-EXPORTED from the queue module, which owns it. A second literal here would be a second
 * production authority for the same key, free to drift from the one the writer actually uses.
 */
export { PROGRESS_QUEUE_STORAGE_KEY } from './progressReconcileQueue';

export type GateState = { sessionId: string; ownerId: string | null; state: 'resolving' | 'queued' | 'unresolved' } | null;

/**
 * Rebuild the VISIBLE gate from the durable queue.
 *
 * Used on load (reload starts blocked until this has run and found nothing owed) and whenever another
 * tab changes the queue. It never invents an in-flight state — only durable debt is reconstructable,
 * because an in-flight evaluation belongs to the tab that started it.
 *
 * Returns the gate to publish; `null` means nothing is owed by this owner.
 */
export function reconstructGateFromQueue(ownerId: string | null | undefined): GateState {
    const verdict = evaluateDurableStartGate(ownerId);
    if (verdict.allowed) return null;
    if (verdict.reason === 'queued_debt') {
        return { sessionId: verdict.sessionId, ownerId: ownerId ?? null, state: 'queued' };
    }
    // Unreadable: we cannot name the session, but we must still show blocked.
    return { sessionId: '', ownerId: ownerId ?? null, state: 'unresolved' };
}

/**
 * Subscribe to CROSS-TAB queue changes.
 *
 * Browser `storage` events fire in OTHER tabs, never in the writer — so the writing tab updates its own
 * state directly (the controller already does, via the gate it publishes) and this exists purely so an
 * already-open second tab reacts. Controller enforcement never depends on this firing: Start re-reads
 * the durable queue every time regardless.
 */
export function subscribeCrossTabProgressGate(
    getOwnerId: () => string | null | undefined,
    publish: (gate: GateState) => void,
): () => void {
    if (typeof window === 'undefined') return () => {};
    const onStorage = (e: StorageEvent) => {
        // `key === null` is a whole-storage clear, which also invalidates our view. #1476: the queue now lives in
        // per-entry v2 keys, and a tab still running older code writes the v1 aggregate, so both must wake the gate.
        if (e.key !== null && e.key !== QUEUE_KEY && !e.key.startsWith(PROGRESS_QUEUE_V2_PREFIX)) return;
        publish(reconstructGateFromQueue(getOwnerId()));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
}
