/**
 * #1476 — ONE ACCOUNT MAY ONLY RUN ONE STT ENGINE AT A TIME, across tabs and devices (PO rule).
 *
 * The client side of the account-keyed recording lease. The SERVER is the authority and fences what a client cannot —
 * another device, an old bundle, a displaced holder (migration 20260923120000_one_active_engine_per_account_1476).
 * This module is how a current client takes part:
 *  - acquire BEFORE engine preparation (one lease id per take), failing CLOSED when the authority cannot answer;
 *  - heartbeat through preparation and recording; a server `valid:false` means another device took over, so the take
 *    must stop — a transient network failure is NOT that, and never interrupts a recording;
 *  - release on Stop. Releasing is what marks the take as ended normally, so its save (or Retry Save) is still
 *    accepted after another device starts;
 *  - #1643: a Start that ended before it recorded anything settles its lease as ABANDONED instead (`startFailed`), so
 *    the server's admitted save obligation for that lease does not stay open forever;
 *  - `currentTakeLeaseId()` is what session creation sends as `p_session_data.lease_id`.
 * A device never blocks itself: acquiring a new take first releases any lease this device still holds.
 */
import { getSupabaseClient } from '@/lib/supabaseClient';
import { buildHolderLabel, interpretAcquireResult, isLeaseRevoked, type AcquireLeaseResult, type LeaseDecision } from './recordingLeasePolicy';
import { authEpoch, currentOwnerId } from './loginSessionLog';
import { safeLocalStorageGet, safeLocalStorageRemove, safeLocalStorageSet } from '@/lib/safeStorage';
import { isKeptCustomPicksRecord } from '@/lib/progressCustomPicks';
import { isKeptProgressFocusRecord } from '@/lib/progressFocusPreference';
import { isKeptProgressGoalsRecord } from '@/lib/progressGoals';

export type LeaseRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

const defaultRpc: LeaseRpc = async (fn, args) => {
    const { data, error } = await getSupabaseClient().rpc(fn, args);
    return { data, error };
};

const HEARTBEAT_INTERVAL_MS = 5000;

let heldLeaseId: string | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
/** Set when the server reports this device's take lease is no longer its own; cleared by the next acquire. */
let revoked = false;

const newLeaseId = (): string =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

function stopHeartbeat(): void {
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
}

/** The lease the current take holds, if any — sent with session creation. */
export function currentTakeLeaseId(): string | null {
    return heldLeaseId;
}

/** Acquire the account's lease for a NEW take. Never throws; an unanswerable authority is `action: 'error'`. */
export async function acquireTakeLease(opts: { force?: boolean; rpc?: LeaseRpc; holderLabel?: string } = {}): Promise<LeaseDecision> {
    const rpc = opts.rpc ?? defaultRpc;
    // J7.c (Elon's review, P2): ONE total wait for every remembered lease together, never one wait per lease. Entries still
    // unanswered when it runs out stay remembered (uncertain) and keep settling in the background.
    await withinDeadline(retryUnreachedAbandons({ rpc }));
    if (heldLeaseId !== null) await releaseTakeLease({ rpc });
    revoked = false;

    const leaseId = newLeaseId();
    const owner = currentOwnerId();
    let result: AcquireLeaseResult | null = null;
    try {
        const { data, error } = await rpc('acquire_recording_lease', {
            p_lease_id: leaseId,
            p_holder_label: opts.holderLabel ?? buildHolderLabel(),
            p_force: opts.force === true,
        });
        // A server with NO lease functions (PostgREST PGRST202) has no fence to take part in: that is a CAPABILITY GAP,
        // not an unanswerable authority. Recording proceeds exactly as it did before #1476, holding no lease. An outage
        // or any other error still fails closed below.
        if ((error as { code?: string } | null)?.code === 'PGRST202') return { action: 'start', tookOver: false };
        result = error ? null : (data as AcquireLeaseResult | null);
    } catch {
        result = null;
    }
    const decision = interpretAcquireResult(result);
    if (decision.action === 'start') {
        heldLeaseId = leaseId;
        // J7.c (Sam 1795530421): the lease belongs to the account that acquired it, whoever is signed in when it settles.
        leaseOwners.set(leaseId, owner);
    }
    return decision;
}

/**
 * Heartbeat the held lease. `onRevoked` runs once when the server reports the lease is no longer ours (another device
 * took over): the caller must stop the take. Network errors are ignored.
 */
export function startLeaseHeartbeat(onRevoked: () => void, opts: { rpc?: LeaseRpc; intervalMs?: number } = {}): void {
    const rpc = opts.rpc ?? defaultRpc;
    stopHeartbeat();
    if (heldLeaseId === null) return;
    const leaseId = heldLeaseId;
    heartbeatTimer = setInterval(() => {
        void (async () => {
            if (heldLeaseId !== leaseId) { stopHeartbeat(); return; }
            let result: unknown = null;
            try {
                const { data, error } = await rpc('heartbeat_recording_lease', { p_lease_id: leaseId });
                result = error ? null : data;
            } catch {
                result = null;
            }
            if (heldLeaseId !== leaseId) return;
            if (isLeaseRevoked(result as { valid?: boolean } | null)) {
                stopHeartbeat();
                heldLeaseId = null;
                revoked = true;
                onRevoked();
            }
        })();
    }, opts.intervalMs ?? HEARTBEAT_INTERVAL_MS);
}

/** The answer to "may this device begin engine work now?" — only `held` admits it. */
export type TakeLeaseConfirmation = 'held' | 'revoked' | 'unconfirmed';

/**
 * #1476 PM RETURN on 040da46a — REVALIDATE BEFORE ENGINE WORK. Called immediately before model preparation and before
 * the controller resumes a held Start after a download.
 * PM RETURN on 54576db9 — ADMISSION FAILS CLOSED. A running take tolerates a transient heartbeat failure; a Start waiting
 * for final authority does not: a server error or a throw is `unconfirmed`, never `held`. No lease held at all (a server
 * without the lease functions — the reported capability gap) has nothing to revalidate and stays `held`.
 */
export async function confirmTakeLease(opts: { rpc?: LeaseRpc } = {}): Promise<TakeLeaseConfirmation> {
    if (revoked) return 'revoked';
    const leaseId = heldLeaseId;
    if (leaseId === null) return 'held';
    const rpc = opts.rpc ?? defaultRpc;
    let data: unknown;
    try {
        const res = await rpc('heartbeat_recording_lease', { p_lease_id: leaseId });
        if (res.error) return 'unconfirmed';
        data = res.data;
    } catch {
        return 'unconfirmed';
    }
    // PM pre-push reviews: the answer is only as fresh as the request, and only about the lease it asked about.
    //  - A periodic heartbeat reported THIS lease revoked while the request was in flight → `revoked`.
    //  - The lease is no longer held (this device released it, or acquired a new take B) → the answer is about a lease
    //    this device no longer holds: `unconfirmed`, and it must NOT touch lease state — a stale invalid answer for A
    //    would otherwise mark B revoked.
    if (heldLeaseId !== leaseId) return revoked ? 'revoked' : 'unconfirmed';
    if (isLeaseRevoked(data as { valid?: boolean } | null)) {
        stopHeartbeat();
        heldLeaseId = null;
        revoked = true;
        return 'revoked';
    }
    return (data as { valid?: boolean } | null)?.valid === true ? 'held' : 'unconfirmed';
}

/**
 * Release the held lease (Stop, a refused/failed Start, sign-out). Idempotent; never throws.
 *
 * #1643 missing-Start (Sam, 2026-11-12): acquiring a lease opens an admitted save obligation on the server, and a plain
 * release never settles it. Pass `startFailed` with the exact lease a Start acquired when that Start failed or was
 * cancelled without recording: the server then settles that identity as abandoned and not recorded, and fences it for
 * good, but only after proving no take exists for it. A refusal (a take exists), an error, or a server without the
 * function falls back to the ordinary release of that same lease, so this is never weaker than releasing. Only that
 * lease is touched: a newer take's lease is never cleared here.
 *
 * J7.c run 45364395660: a Start that fails because the browser went offline cannot reach the server either, and the
 * one call was lost, leaving the admitted obligation open. If the abandon call itself is unreached (a thrown or
 * transport error, no answer from the server), the exact lease is kept and the same call is retried when the browser
 * comes back online (`window` `online`), and again before the next release or acquire. Only the server's own answer
 * ends the retry: `abandoned`, or a definite refusal (a take exists, an unknown identity, another account), after which
 * the ordinary release runs as before. The server still proves no take exists; nothing here is a weaker settle.
 */
export async function releaseTakeLease(opts: { rpc?: LeaseRpc; startFailed?: string } = {}): Promise<void> {
    const rpc = opts.rpc ?? defaultRpc;
    // J7.c (Elon's review, P1 and P2): the lease this call is about is captured and cleared HERE, synchronously, before any
    // await, so a late release can never reach a lease a newer take acquires while it waits. Old remembered abandons are
    // only kicked, never awaited: Stop does not wait on an older take's retries.
    if (opts.startFailed !== undefined) {
        const leaseId = opts.startFailed;
        if (heldLeaseId === leaseId) {
            stopHeartbeat();
            heldLeaseId = null;
        }
        const owner = leaseOwners.has(leaseId) ? leaseOwners.get(leaseId) ?? null : currentOwnerId();
        leaseOwners.delete(leaseId);
        void retryUnreachedAbandons({ rpc });
        // J7.c (Codex on #1968): remembered (and stored) BEFORE the first attempt, with the `online` listener armed, so a
        // reload or a reconnect during that attempt can never lose it. While in flight, passes skip it; a reconnect seen
        // meanwhile runs one follow-up pass after the attempt, if it did not settle the lease.
        const entry = rememberUnreachedAbandon(leaseId, rpc, owner);
        entry.inFlight = true;
        const epoch = authEpoch();
        const outcome = await abandonStart(rpc, leaseId);
        entry.inFlight = false;
        // A refusal heard after the signed-in account changed may be about the wrong account: kept, never trusted.
        const settled = outcome === 'abandoned' || (outcome === 'refused' && sameAccount(owner, epoch));
        if (settled) { if (unreachedAbandons.get(leaseId) === entry) forget(leaseId, owner); } else {
            // Re-assert its own record (a no-op if present): a storage write during the attempt may have been refused or cleared.
            storeChange(owner, leaseId, null);
            if (entry.onlineDuringFlight) {
                entry.onlineDuringFlight = false;
                void retryUnreachedAbandons({ rpc });
            }
        }
        if (outcome === 'abandoned') return;
        await releaseLease(rpc, leaseId);
        return;
    }
    stopHeartbeat();
    const leaseId = heldLeaseId;
    heldLeaseId = null;
    void retryUnreachedAbandons({ rpc });
    if (leaseId === null) return;
    leaseOwners.delete(leaseId);
    await releaseLease(rpc, leaseId);
}

/**
 * J7.c (Sam's review 1795522438, finding 2): every settle call — the abandon and the release that follows a refusal or an
 * unreached abandon — waits at most this long, and so does a Start's ONE wait on the whole retry pass (Elon's P2: the
 * pass settles its leases in parallel, so N hung leases cost a Start one budget, not N). Stop never waits on the pass. A call that runs out of time is treated as unreached: the exact lease stays remembered
 * for the next retry (its answer is uncertain, never assumed), and the server still expires an unreleased lease after
 * 15 s without heartbeats. The call itself is not cancelled; only the wait for it ends.
 */
export const LEASE_SETTLE_RPC_DEADLINE_MS = 4_000;

const TIMED_OUT = Symbol('lease-settle-timed-out');

/** Resolve with the call's answer, or `TIMED_OUT` after the deadline. A thrown call still throws. */
function withinDeadline<T>(call: Promise<T>): Promise<T | typeof TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), LEASE_SETTLE_RPC_DEADLINE_MS); });
    return Promise.race([call, deadline]).finally(() => clearTimeout(timer));
}

/** The server expires an unreleased lease 15 s after its last heartbeat. */
const SERVER_LEASE_EXPIRY_MS = 15_000;
let releasesInFlight = 0;
let lastReleaseUnansweredAt: number | null = null;

async function releaseLease(rpc: LeaseRpc, leaseId: string): Promise<void> {
    releasesInFlight += 1;
    let answered = false;
    try {
        const answer = await withinDeadline(rpc('release_recording_lease', { p_lease_id: leaseId }));
        answered = answer !== TIMED_OUT && !answer.error
            && (answer.data as { reason?: unknown } | null)?.reason !== 'unauthenticated';
    } catch {
        // The server expires an unreleased lease after 15 s without heartbeats; nothing else to do here.
    } finally {
        releasesInFlight -= 1;
        lastReleaseUnansweredAt = answered ? null : Date.now();
    }
}

/**
 * J1.e sign-out: where this device's take lease stands, read-only. `held` while a take holds it, `releasing` while the
 * Stop path's release is in flight, `unconfirmed` when the last release got no server answer and the lease may still be
 * live (until the server's 15 s expiry), `released` otherwise. Sign-out never releases on this answer; it only waits.
 */
export function takeLeaseReleaseState(): 'held' | 'releasing' | 'unconfirmed' | 'released' {
    if (heldLeaseId !== null) return 'held';
    if (releasesInFlight > 0) return 'releasing';
    if (lastReleaseUnansweredAt !== null && Date.now() - lastReleaseUnansweredAt < SERVER_LEASE_EXPIRY_MS) return 'unconfirmed';
    return 'released';
}

/** Long enough for the Stop path's own release deadline (4 s) and the engine-off proof before it. */
export const TAKE_LEASE_RELEASE_WAIT_MS = 8_000;

/**
 * J5.b: leaving the page mid-recording. The next page cannot open the account's app slot while this take's lease is live,
 * and a page that navigates away cuts the release off. So after Stop has finished, the leaving page waits, bounded, for the
 * release to be answered. Read-only: it never releases, saves or discards. False when the server has not confirmed it
 * (no answer, or out of time); the caller leaves anyway and the server's expiry stays the fallback.
 */
export async function waitForTakeLeaseRelease(boundMs = TAKE_LEASE_RELEASE_WAIT_MS): Promise<boolean> {
    const until = Date.now() + boundMs;
    let state = takeLeaseReleaseState();
    while ((state === 'held' || state === 'releasing') && Date.now() < until) {
        await new Promise((resolve) => { setTimeout(resolve, 50); });
        state = takeLeaseReleaseState();
    }
    return state === 'released';
}

type AbandonOutcome = 'abandoned' | 'refused' | 'unreached';

/**
 * One abandon call, bounded by `LEASE_SETTLE_RPC_DEADLINE_MS`. `refused` only when the server itself answered without
 * abandoning for this account; anything else, a call that ran out of time included, is `unreached`.
 *  - J7.c (Elon's DB repro 1795530380): a server with no abandon function at all (PostgREST PGRST202) can never settle
 *    it, so it is `refused`: the ordinary release runs and nothing is kept to retry forever.
 *  - `unauthenticated` is an answer about the caller (signed out), not about the lease: the obligation is still open, so
 *    it is `unreached` and kept for when its account is back.
 */
async function abandonStart(rpc: LeaseRpc, leaseId: string): Promise<AbandonOutcome> {
    try {
        const answered = await withinDeadline(rpc('abandon_recording_start_v1', { p_lease_id: leaseId }));
        if (answered === TIMED_OUT) return 'unreached';
        const { data, error } = answered;
        if (error) return (error as { code?: string }).code === 'PGRST202' ? 'refused' : 'unreached';
        const answer = data as { abandoned?: unknown; reason?: unknown } | null;
        if (answer?.abandoned === true) return 'abandoned';
        if (answer?.reason === 'unauthenticated') return 'unreached';
        return answer?.abandoned === false && typeof answer.reason === 'string' ? 'refused' : 'unreached';
    } catch {
        return 'unreached';
    }
}

/**
 * Failed Starts whose abandon never reached the server, by exact lease, with the account that acquired it and the rpc that
 * should settle it.
 *
 * J7.c (Elon's DB repro 1795530380, Sam 1795530421): an uncertain lease is NEVER dropped. On the server, acquiring writes an
 * admitted save obligation that only the abandon (or a saved take) settles; the 15 s lease expiry and a plain release do
 * not. Dropping the lease here, by a cap, a retry count or a page reload, recreated the stuck J7.c state: an obligation
 * with no take that blocks run-owned cleanup and account deletion. So:
 *  - the remembered set has no cap and no retry limit; only the server's own answer for that account ends an entry;
 *  - what IS bounded is the work: a retry runs only on an event (an acquire, a release, the browser coming back online),
 *    one pass at a time, at most `MAX_ABANDONS_PER_PASS` calls per pass (oldest first; the rest wait for the next pass),
 *    each call within `LEASE_SETTLE_RPC_DEADLINE_MS`, and a Start waits on the pass for one budget only;
 *  - entries are kept per account in localStorage (lease ids only, nothing the person said), so a reload or navigation
 *    resumes them on the next acquire, release or reconnect. Each lease has its OWN key (Codex on 260bfd5a): adding or
 *    removing one is a single write to that key, never a read-modify-write of a shared list, so two tabs of one account
 *    writing at the same moment can never overwrite each other's leases;
 *  - a pass only replays the signed-in account's own entries, and a refusal heard after the signed-in account changed is
 *    not trusted: another account never settles, releases or forgets this account's leases.
 */
export const MAX_ABANDONS_PER_PASS = 8;
export const UNSETTLED_STARTS_KEY_PREFIX = 'speaksharp.recordingLease.unsettledStart.v2:';
/** One lease's durable record: `<prefix><owner>:<leaseId>`, valued with when it was recorded (ms), for oldest-first order. */
export const unsettledStartKey = (owner: string, leaseId: string): string => `${UNSETTLED_STARTS_KEY_PREFIX}${owner}:${leaseId}`;
type Unsettled = { rpc: LeaseRpc | null; owner: string | null; inFlight?: boolean; onlineDuringFlight?: boolean };
const unreachedAbandons = new Map<string, Unsettled>();
/** The account that acquired each lease this page still knows about. */
const leaseOwners = new Map<string, string | null>();
let retrying: Promise<void> | null = null;
/**
 * A pass asked for while another was running: run once after it (coalesced), with the latest caller's rpc, over only the
 * leases the running pass did not cover. A lease that pass just tried waits for the next trigger like any other, except
 * after a reconnect seen while it ran (`onOnline`), which asks for that pass's leases too.
 */
let rerunRequested: { rpc?: LeaseRpc; only: Set<string> } | null = null;
/** The leases the running pass covers. */
let runningBatch = new Set<string>();
let onlineListening = false;
/** A reconnect seen before any account was signed in on this page. */
let reconnectAwaitingOwner = false;

const isKeyPart = (x: string): boolean => x.length > 0 && x.length <= 64 && !x.includes(':');
const recordedAt = (v: string | null): number => (v !== null && /^\d{1,16}$/.test(v) ? Number(v) : 0);
/** Strictly increasing within a page, so records written in the same millisecond keep their order. */
let lastRecordedAt = 0;
const nextRecordedAt = (): number => (lastRecordedAt = Math.max(Date.now(), lastRecordedAt + 1));
/** The owner and lease a durable record's key names, or null when the key is not exactly one lease record. */
function parseUnsettledKey(key: string): { owner: string; leaseId: string } | null {
    if (!key.startsWith(UNSETTLED_STARTS_KEY_PREFIX)) return null;
    const parts = key.slice(UNSETTLED_STARTS_KEY_PREFIX.length).split(':');
    return parts.length === 2 && isKeyPart(parts[0]) && isKeyPart(parts[1]) ? { owner: parts[0], leaseId: parts[1] } : null;
}

/**
 * The account's recorded leases, oldest first. No count limit: work is bounded per pass (`MAX_ABANDONS_PER_PASS`), and a
 * record is never deleted on read. The lease id is in the key, so even a garbled value keeps the lease (ordered first).
 */
function storedFor(owner: string): string[] {
    const found: Array<[string, number]> = [];
    try {
        for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);
            const parsed = key === null ? null : parseUnsettledKey(key);
            if (key !== null && parsed !== null && parsed.owner === owner) found.push([parsed.leaseId, recordedAt(window.localStorage.getItem(key))]);
        }
    } catch { return []; }
    return found.sort((x, y) => x[1] - y[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map(([leaseId]) => leaseId);
}

/** One write to the one lease's own key: never a read-modify-write of anything another tab can also be changing. */
function storeChange(owner: string | null, add: string | null, remove: string | null): void {
    if (owner === null) return; // no account to keep it under: memory only for this page
    if (remove !== null) safeLocalStorageRemove(unsettledStartKey(owner, remove));
    // Kept as first recorded if already there (its age orders the passes).
    if (add !== null && safeLocalStorageGet(unsettledStartKey(owner, add)) === null) safeLocalStorageSet(unsettledStartKey(owner, add), String(nextRecordedAt()));
}

/** Merge the account's stored leases (another tab's, or this tab's before a reload) into memory. */
function loadStored(owner: string | null): void {
    if (owner === null) return;
    for (const id of storedFor(owner)) if (!unreachedAbandons.has(id)) unreachedAbandons.set(id, { rpc: null, owner });
}

function sameAccount(owner: string | null, epoch: number): boolean {
    return authEpoch() === epoch && currentOwnerId() === owner;
}

function listenForOnline(): void {
    if (!onlineListening && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', onOnline);
        onlineListening = true;
    }
}

function rememberUnreachedAbandon(leaseId: string, rpc: LeaseRpc, owner: string | null): Unsettled {
    let entry = unreachedAbandons.get(leaseId);
    if (entry) entry.rpc = rpc;
    else { entry = { rpc, owner }; unreachedAbandons.set(leaseId, entry); }
    storeChange(owner, leaseId, null);
    listenForOnline();
    return entry;
}

function forget(leaseId: string, owner: string | null): void {
    unreachedAbandons.delete(leaseId);
    storeChange(owner, null, leaseId);
}

function onOnline(): void {
    // J7.c (Codex on b0b720f3): no account yet (a reload before authentication restores it): the pass below has nothing to
    // replay, so the reconnect is kept for `resumeReconnectForSignedInOwner`.
    if (currentOwnerId() === null) reconnectAwaitingOwner = true;
    // An attempt still in flight cannot be retried now; it runs one follow-up pass when it ends unsettled.
    for (const entry of unreachedAbandons.values()) if (entry.inFlight) entry.onlineDuringFlight = true;
    // J7.c (Codex on 260bfd5a): a running pass may have sent its requests before this reconnect. Once it ends, one rerun
    // retries its leases still unsettled. Only this event asks for it; a pass never schedules itself.
    if (retrying) requestRerun([...runningBatch], undefined);
    void retryUnreachedAbandons();
}
/**
 * AuthProvider calls this right after it applies a signed-in owner. If the browser reconnected while no account was known
 * yet, one pass runs now, for that account's own leases only; otherwise nothing happens. Once per such reconnect.
 */
export function resumeReconnectForSignedInOwner(): void {
    if (!reconnectAwaitingOwner || currentOwnerId() === null) return;
    reconnectAwaitingOwner = false;
    void retryUnreachedAbandons();
}
function requestRerun(leaseIds: string[], rpc: LeaseRpc | undefined): void {
    if (leaseIds.length === 0) return;
    rerunRequested = { rpc: rpc ?? rerunRequested?.rpc, only: new Set([...(rerunRequested?.only ?? []), ...leaseIds]) };
}

/**
 * J7.c sign-out storage cleanup (Codex on #1968; Sam 12:41; Codex on b0b720f3). Removes every localStorage key one by one
 * EXCEPT exact one-lease records, which only their own account settles (a pass replays only the signed-in account's own), and
 * each account's saved Progress focus, Custom cards and goals, which name no account (PO 2026-12-24, 12-26 and 12-27,
 * lib/progressFocusPreference, lib/progressCustomPicks, lib/progressGoals).
 * It never calls `clear()` and never rewrites a record, so a record another tab writes during the cleanup is never deleted.
 */
export function clearLocalStorageExceptUnsettledStarts(preserveKey?: string): void {
    let keys: string[] = [];
    try {
        keys = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)).filter((k): k is string => k !== null);
    } catch { return; /* storage unreadable: nothing to clear */ }
    for (const key of keys) {
        if (key === preserveKey || isKeptProgressFocusRecord(key, safeLocalStorageGet(key)) || isKeptCustomPicksRecord(key, safeLocalStorageGet(key))
            || isKeptProgressGoalsRecord(key, safeLocalStorageGet(key))) continue;
        if (parseUnsettledKey(key) === null) { safeLocalStorageRemove(key); continue; }
        // A record keeps only its recorded time (Sam 12:41): anything else stored at a record key is replaced, in place.
        const value = safeLocalStorageGet(key);
        if (value !== null && String(recordedAt(value)) !== value) safeLocalStorageSet(key, '0');
    }
}

/**
 * One retry pass for the signed-in account: its oldest `MAX_ABANDONS_PER_PASS` unsettled leases, in parallel, each call
 * bounded. Only the server's answer for this account ends an entry; everything else stays remembered. Never throws; one
 * pass at a time.
 */
export function retryUnreachedAbandons(opts: { rpc?: LeaseRpc } = {}): Promise<void> {
    return runPass(opts, null);
}

function runPass(opts: { rpc?: LeaseRpc }, only: Set<string> | null): Promise<void> {
    const owner = currentOwnerId();
    loadStored(owner);
    const batch = [...unreachedAbandons]
        .filter(([leaseId, e]) => e.owner === owner && !e.inFlight && (only === null || only.has(leaseId)))
        .slice(0, MAX_ABANDONS_PER_PASS);
    if (batch.length === 0) return retrying ?? Promise.resolve();
    listenForOnline();
    // J7.c (Jack on 6093a9ac): a pass asked for while another runs is not dropped. It is coalesced into ONE more pass after the
    // busy one ends. Only a caller asks for it, never the pass itself, so passes cannot schedule themselves without end.
    // Only when this call has a lease the running pass does not cover: a repeat ask for the same leases adds no call.
    if (retrying) {
        requestRerun(batch.map(([leaseId]) => leaseId).filter((leaseId) => !runningBatch.has(leaseId)), opts.rpc);
        return retrying;
    }
    runningBatch = new Set(batch.map(([leaseId]) => leaseId));
    retrying = (async () => {
        const epoch = authEpoch();
        try {
            await Promise.allSettled(batch.map(async ([leaseId, entry]) => {
                const rpc = entry.rpc ?? opts.rpc ?? defaultRpc;
                const outcome = await abandonStart(rpc, leaseId);
                if (unreachedAbandons.get(leaseId) !== entry) return; // settled meanwhile by another call
                if (outcome === 'abandoned') { forget(leaseId, entry.owner); return; }
                if (outcome === 'unreached' || !sameAccount(entry.owner, epoch)) return; // still uncertain: kept
                forget(leaseId, entry.owner);
                await releaseLease(rpc, leaseId);
            }));
        } finally {
            retrying = null;
            runningBatch = new Set();
            const rerun = rerunRequested;
            rerunRequested = null;
            if (rerun) void runPass({ rpc: rerun.rpc }, rerun.only);
        }
    })();
    return retrying;
}

/** Test seam: the exact leases still waiting for an abandon the server never received. */
export function __unreachedAbandonsForTests(): string[] {
    return [...unreachedAbandons.keys()];
}
/** The account's durable records as a reload would read them, oldest first. */
export function __storedUnsettledStartsForTests(owner: string): string[] {
    return storedFor(owner);
}

/** Test seam: forget any held lease and timer without calling the server. */
export function __resetTakeLeaseForTests(): void {
    stopHeartbeat();
    heldLeaseId = null;
    revoked = false;
    releasesInFlight = 0;
    lastReleaseUnansweredAt = null;
    unreachedAbandons.clear();
    leaseOwners.clear();
    retrying = null;
    rerunRequested = null;
    runningBatch = new Set();
    reconnectAwaitingOwner = false;
    if (onlineListening && typeof window !== 'undefined') window.removeEventListener('online', onOnline);
    onlineListening = false;
}

// J7.c (Codex on 6093a9ac): armed when the module loads, so after a reload the browser coming back online alone resumes the
// signed-in account's stored unsettled Starts (onOnline loads that account's list; another account's is never replayed).
listenForOnline();
