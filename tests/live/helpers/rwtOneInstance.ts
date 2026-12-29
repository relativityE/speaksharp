/**
 * J6 strict one-instance (PO 2026-12-06: "One-instance rule for MVP --- keeps strict refusal"; "a user login is a valid
 * session, even if there are errors or issues. It must be closed for a new session to be valid.").
 *
 * The rule J6 proves on an enforced release (migration 20261203180000_strict_app_instance.sql, AccountAppInstance.tsx):
 *  - G0  enforcement is ON for THIS run: the first browser's own `open_app_instance` answered exactly `true`. `null` is the
 *        server saying rollout is OFF; anything else is unverified. Only G0 sets the receipt meta the runner requires.
 *  - G1  a second tab of the same browser is refused by this browser's own tab lock (SingleBrowserInstance.tsx, Web Locks),
 *        before any server check: its wording shown, no open admitted, no app content, no microphone, no model request; A
 *        keeps recording.
 *  - G2  another device is refused at the server boundary (AccountAppInstance.tsx): every one of its opens answered `false`,
 *        the admission screen with the occupied copy, nothing started; and its explicit Try again while A is live is refused
 *        again.
 *  - G3  A stops, its take saves once and reopens by id (reviewReopenVerdict, rwtAdverseRecovery.ts).
 *  - G4  the other device enters only after A's explicit close of ITS OWN admitted instance was CONFIRMED (an authenticated
 *        200 `true`; earlier 401s are allowed), never before it, and early enough that the slot could not have lapsed on its
 *        own (independent slot evidence: entry precedes A's last renewal + the 90 s deadline, with a margin). Without a
 *        confirmed close, or too near the lapse, entry is not judged (HOLD).
 *  - G4b the other device stays signed in through one normal auth refresh after A signed out, and still reaches the app
 *        (Sam, 12-06: admission on a cached access token alone does not pass). Reported apart from admission.
 *  - G4c A's sign-out reached the server, scoped to the closing login only (`scope=local`, never every device), AND A's old
 *        login is proven revoked: its own prior refresh credential, replayed inside A's page after sign-out, is refused. A 2xx
 *        logout alone is not proof (Sam, 12-06).
 *
 * Free of Playwright so each rule is unit-tested with its failing controls. Inputs are content-free: HTTP statuses, the
 * boolean/null RPC bodies, booleans and counts. Every row fails closed: what could not be observed is HOLD, never PASS.
 */

/** The receipt suite this journey writes; the nightly runner binds J6 to it (regression-sequence.cjs). */
export const ONE_INSTANCE_SUITE = 'one-instance-strict';
/** Receipt meta the runner requires for J6 (`requireMeta`); set only from G0. */
export const ONE_INSTANCE_META_KEY = 'oneInstance';
export const STRICT_ENFORCED = 'STRICT_ENFORCED';
/** AccountAppInstance.tsx: the admission screen and its occupied wording, whole text. */
export const ADMISSION_TEST_ID = 'app-instance-admission';
/** J5.c (Sam, Dec 7): `APP_INSTANCE_OCCUPIED_MESSAGE` in appInstance.ts, neutral for an instance open elsewhere and a tab just closed. */
export const OCCUPIED_COPY =
    'SpeakSharp is open elsewhere on your account, or was just closed and hasn’t cleared yet. If it was just closed, this page opens by itself once it clears, usually within about 90 seconds. If it’s still open, close it there, then press Try again.';
/** SingleBrowserInstance.tsx: this browser's own tab-lock refusal, whole text. It has no test id. */
export const SAME_BROWSER_COPY = 'SpeakSharp is already open in another tab. Close that tab before continuing here.';
/** The RPC paths the app sends (appInstance.ts); matched on the request URL's path only. */
export const OPEN_RPC = /\/rest\/v1\/rpc\/open_app_instance$/;
export const CLOSE_RPC = /\/rest\/v1\/rpc\/close_app_instance$/;
export const RENEW_RPC = /\/rest\/v1\/rpc\/renew_app_instance$/;
/** J6 sign-in handoff (AccountAppInstance.tsx): a refused first open releases this tab's own predecessor, then moves the slot. */
export const RELEASE_RPC = /\/rest\/v1\/rpc\/release_app_instance$/;
export const HANDOFF_RPC = /\/rest\/v1\/rpc\/handoff_app_instance$/;
/** The auth endpoints a normal refresh and a sign-out use (path only; tokens are never read). */
export const AUTH_TOKEN_PATH = /\/auth\/v1\/token$/;
export const AUTH_LOGOUT_PATH = /\/auth\/v1\/logout$/;
/** The server's slot deadline (open/renew set `now + 90 seconds`) and the margin G4 keeps from it. */
export const SLOT_DEADLINE_MS = 90_000;
export const LAPSE_MARGIN_MS = 10_000;

export type Status = 'PASS' | 'FAIL' | 'HOLD';
export type Verdict = { status: Status; detail: string };

/** One RPC answer as the page received it: the HTTP status and the parsed JSON body, or why it was not observed. */
export type RpcRead =
    | { state: 'observed'; status: number; body: unknown; at: number; instance?: string | null }
    /** `at`: the answer arrived then, but its body did not follow. */
    | { state: 'unobserved'; reason: string; instance?: string | null; at?: number };

export type Enforcement = 'STRICT_ENFORCED' | 'OFF' | 'REFUSED' | 'UNVERIFIED';

/** G0's reading of one open answer. Exact values only: a string "true", a 201 or an error body are UNVERIFIED. */
export function enforcementOf(read: RpcRead): Enforcement {
    if (read.state !== 'observed' || read.status !== 200) return 'UNVERIFIED';
    if (read.body === true) return 'STRICT_ENFORCED';
    if (read.body === null) return 'OFF';
    if (read.body === false) return 'REFUSED';
    return 'UNVERIFIED';
}

/** G0: the first browser's FIRST open decides. The meta value is the enforcement word, so only STRICT_ENFORCED satisfies the runner. */
export function enforcementVerdict(first: RpcRead | null): Verdict & { mode: Enforcement } {
    const mode = first ? enforcementOf(first) : 'UNVERIFIED';
    switch (mode) {
        case 'STRICT_ENFORCED':
            return { mode, status: 'PASS', detail: 'the first browser\'s own open was admitted with enforcement on' };
        case 'OFF':
            return { mode, status: 'HOLD', detail: 'the server answered that one-instance enforcement is OFF on this release, so the strict rule cannot be judged' };
        case 'REFUSED':
            return { mode, status: 'FAIL', detail: 'the first browser of a fresh run-owned account was refused' };
        default:
            return { mode, status: 'HOLD', detail: first?.state === 'unobserved'
                ? `the first browser's open answer was not observed (${first.reason})`
                : 'the first browser\'s open answer was not an exact true, false or null, so enforcement is unverified' };
    }
}

/**
 * Why a refusal row did not pass, as one fixed code (nightly 52581830652: both second-device rows held with no published reason).
 * An answer that never came, one whose body was lost and a real admission are different causes, and none of them is a refusal.
 */
export type RefusalReason = 'no_answer_seen' | 'request_failed' | 'answer_body_unread' | 'answer_body_late' | 'admitted' | 'enforcement_off' | 'answer_not_boolean'
    | 'page_unread' | 'refusal_screen_missing' | 'app_shown' | 'start_activity_unread' | 'microphone_used' | 'model_requested' | 'first_browser_unread'
    | 'first_browser_stopped';
type ReasonedVerdict = Verdict & { reason?: RefusalReason };
export const REQUEST_FAILED = 'the request failed without an answer';
const UNANSWERED = 'the request has no answer yet';
const unreadReason = (read: RpcRead): RefusalReason => (read.state === 'observed' ? 'answer_not_boolean' : read.reason === UNANSWERED ? 'no_answer_seen'
    : read.reason === REQUEST_FAILED ? 'request_failed' : read.reason === BODY_LATE ? 'answer_body_late' : 'answer_body_unread');

/**
 * Every open one page SENT, each bound to its own answer. A phase (first load, Try again) is judged by the requests it sent, not
 * by when answers arrive: a late answer to an earlier request is never a fresh refusal, and a request without an answer is unknown.
 */
export function openLedger<K extends object>() {
    const sent: Array<{ at: number; read?: RpcRead }> = [];
    const byRequest = new WeakMap<K, { at: number; read?: RpcRead }>();
    const since = (from: number) => sent.filter((o) => o.at >= from);
    return {
        sent: (request: K, at: number): void => { const open = { at }; sent.push(open); byRequest.set(request, open); },
        answered: (request: K, read: RpcRead): void => { const open = byRequest.get(request); if (open) open.read = read; },
        /** At least one open was sent from then on, and each of them has its answer. */
        complete: (from: number): boolean => since(from).length > 0 && since(from).every((o) => o.read !== undefined),
        reads: (from: number): RpcRead[] => since(from).map((o) => o.read ?? { state: 'unobserved', reason: UNANSWERED }),
    };
}

/** Every open a refused page sent must have been answered `false`; one `true` is an admission whatever else is unknown, in any order. */
function opensRefused(opens: readonly RpcRead[]): ReasonedVerdict | null {
    if (opens.length === 0) return { status: 'HOLD', reason: 'no_answer_seen', detail: 'no open answer was observed on the refused page' };
    if (opens.some((read) => enforcementOf(read) === 'STRICT_ENFORCED')) return { status: 'FAIL', reason: 'admitted', detail: 'the server admitted the second place while the first held the account' };
    for (const read of opens) {
        const mode = enforcementOf(read);
        if (mode === 'OFF') return { status: 'HOLD', reason: 'enforcement_off', detail: 'the server answered the second place that enforcement is OFF' };
        if (mode === 'UNVERIFIED') return { status: 'HOLD', reason: unreadReason(read), detail: 'an open answer on the refused page was not observed or not an exact boolean' };
    }
    return null;
}

export interface StartedObservation {
    /** Any app control behind the boundary (an Open Mic start control or the recorder) rendered on this page. */
    appContentShown: boolean | null;
    micAcquisitions: number | null;
    modelRequests: number | null;
    /** The first browser at the end of the window. */
    a: { recording: boolean | null; liveTracks: number | null };
}

/** Shared by G1 and G2: nothing started behind the refusal, and the first browser untouched. */
function nothingStarted(place: string, o: StartedObservation): ReasonedVerdict | null {
    if (o.appContentShown === null) return { status: 'HOLD', reason: 'page_unread', detail: `${place}: the page could not be read, so what it showed is unknown` };
    if (o.appContentShown) return { status: 'FAIL', reason: 'app_shown', detail: `${place}: app controls rendered behind the refusal` };
    if (o.micAcquisitions === null || o.modelRequests === null) return { status: 'HOLD', reason: 'start_activity_unread', detail: `${place}: microphone or model activity was not observed` };
    if (o.micAcquisitions > 0) return { status: 'FAIL', reason: 'microphone_used', detail: `${place}: the microphone was acquired while refused` };
    if (o.modelRequests > 0) return { status: 'FAIL', reason: 'model_requested', detail: `${place}: model files were requested while refused` };
    if (o.a.recording === null || o.a.liveTracks === null) return { status: 'HOLD', reason: 'first_browser_unread', detail: `${place}: the first browser's recording could not be read` };
    if (!o.a.recording || o.a.liveTracks < 1) return { status: 'FAIL', reason: 'first_browser_stopped', detail: `${place}: the first browser stopped recording` };
    return null;
}

export interface SameBrowserObservation extends StartedObservation {
    /** Every `open_app_instance` answer this tab received; the tab lock refuses before any is sent, but none may admit. */
    opens: readonly RpcRead[];
    localCopyShown: boolean | null;
}

/** G1: refused by this browser's own tab lock, never admitted by the server, nothing started, A untouched. */
export function sameBrowserTabVerdict(o: SameBrowserObservation): Verdict {
    const place = 'same-browser tab';
    if (o.opens.some((r) => enforcementOf(r) === 'STRICT_ENFORCED')) return { status: 'FAIL', detail: `${place}: the server admitted a second tab while the first held the account` };
    if (o.opens.some((r) => r.state !== 'observed')) return { status: 'HOLD', detail: `${place}: an open answer was not observed` };
    if (o.localCopyShown === null) return { status: 'HOLD', detail: `${place}: the page could not be read, so what it showed is unknown` };
    if (!o.localCopyShown) return { status: 'FAIL', detail: `${place}: not told that SpeakSharp is already open in another tab` };
    return nothingStarted(place, o) ?? { status: 'PASS', detail: `${place}: refused by this browser's own tab lock with nothing started, and the first browser kept recording` };
}

export interface RefusalObservation extends StartedObservation {
    /** The answer to every `open_app_instance` this page sent in the phase (first load, or after Try again); see openLedger. */
    opens: readonly RpcRead[];
    admissionShown: boolean | null;
    occupiedCopyShown: boolean | null;
}

/** G2: refused at the server boundary, nothing started, and the first browser untouched. */
export function refusedAtBoundaryVerdict(place: string, o: RefusalObservation): ReasonedVerdict {
    const opens = opensRefused(o.opens);
    if (opens) return { ...opens, detail: `${place}: ${opens.detail}` };
    if (o.admissionShown === null || o.occupiedCopyShown === null) {
        return { status: 'HOLD', reason: 'page_unread', detail: `${place}: the page could not be read, so what it showed is unknown` };
    }
    if (!o.admissionShown || !o.occupiedCopyShown) return { status: 'FAIL', reason: 'refusal_screen_missing', detail: `${place}: refused by the server but not shown that SpeakSharp is open elsewhere` };
    return nothingStarted(place, o) ?? { status: 'PASS', detail: `${place}: refused at the app boundary with nothing started, and the first browser kept recording` };
}

export interface CloseThenAdmitObservation {
    /** Every `open_app_instance` and `renew_app_instance` answer the first browser received, with the instance it named. */
    held: readonly RpcRead[];
    /**
     * Every `handoff_app_instance` answer the first browser received, with the instance it moved the slot to. A reload gives
     * the page a new instance whose open is refused while its own predecessor still holds the slot; the app then admits it by
     * the same-login handoff (AccountAppInstance.tsx), so a true handoff is how the first browser came to hold its CURRENT slot.
     */
    handoffs: readonly RpcRead[];
    /** Every `close_app_instance` answer the first browser received during its sign-out, with the instance it named. */
    closes: readonly RpcRead[];
    /** Every `open_app_instance` answer the other device received from its Try again onward. */
    opens: readonly RpcRead[];
    /** The other device left the admission screen and shows app content. */
    admitted: boolean | null;
}

const isTrue200 = (r: RpcRead): r is Extract<RpcRead, { state: 'observed' }> => r.state === 'observed' && r.status === 200 && r.body === true;

/**
 * Report-only observation categories (#2272 item 4). They describe what the run OBSERVED, not the first browser's state at
 * sign-out, carry no instance, timing or body detail, and are never a verdict input: `missing` or `unverified` establishes
 * neither success nor a product failure.
 * - firstBrowserLastSlotAnswer: the last open/renew answer the first browser was observed to receive — `verified` (exact
 *   200 `true`), `refused` (exact 200 `false`), `unverified` (an answer that was not exact) or `missing` (none observed).
 * - firstBrowserClose: the close answer observed for the first browser — `verified` (its own close confirmed), `unverified`
 *   (a close observed but not confirmed) or `missing` (no close observed).
 */
export const SLOT_ANSWER_OBSERVATIONS = ['verified', 'refused', 'unverified', 'missing'] as const;
export const CLOSE_OBSERVATIONS = ['verified', 'unverified', 'missing'] as const;
export type SlotAnswerObservation = typeof SLOT_ANSWER_OBSERVATIONS[number];
export type CloseObservation = typeof CLOSE_OBSERVATIONS[number];

export function lastSlotAnswerObservation(held: readonly RpcRead[]): SlotAnswerObservation {
    if (held.length === 0) return 'missing';
    // An untimed entry is an answer whose body could not be read (readRpc's catch). Its place in time is unknown, so it may
    // be the latest answer: conservatively report unverified rather than let an earlier success stand as verified.
    if (held.some((r) => typeof r.at !== 'number')) return 'unverified';
    const last = held.reduce((a, b) => ((b.at as number) >= (a.at as number) ? b : a));
    if (last.state !== 'observed' || last.status !== 200) return 'unverified';
    return last.body === true ? 'verified' : last.body === false ? 'refused' : 'unverified';
}

export type CloseEvidence = {
    instanceKnown: boolean; closeAnswers: number; unauthenticatedCloses: number; closeConfirmed: boolean;
    openedBeforeClose: number; admittingOpens: number; lapseMarginMs: number;
    firstBrowserLastSlotAnswer: SlotAnswerObservation; firstBrowserClose: CloseObservation;
};

/**
 * G4: entry only after a CONFIRMED close of A's own admitted instance, and before that slot could have lapsed by itself.
 * The admitted instance is the one named by A's latest `true` open. Its first authenticated 200 `true` close is the release;
 * an open admitted before it is a FAIL. Entry later than A's last `true` open/renew + 90 s − margin is HOLD: the slot could
 * have expired on its own, and a lapse is not a close.
 */
export function admittedAfterCloseVerdict(o: CloseThenAdmitObservation): Verdict & { evidence: CloseEvidence } {
    // A's slot is named by its latest true open, renew OR handoff: after a reload only the handoff names the current instance.
    const slotAnswers = [...o.held, ...o.handoffs];
    const heldTrue = slotAnswers.filter(isTrue200).sort((x, y) => x.at - y.at);
    const instance = heldTrue.length ? heldTrue[heldTrue.length - 1].instance ?? null : null;
    const mine = o.closes.filter((r) => instance !== null && r.instance === instance);
    const closed = mine.filter(isTrue200).sort((x, y) => x.at - y.at)[0] ?? null;
    const admits = o.opens.filter(isTrue200).sort((x, y) => x.at - y.at);
    const early = closed ? admits.filter((r) => r.at < closed.at).length : admits.length;
    const lastHeld = closed ? heldTrue.filter((r) => r.instance === instance && r.at <= closed.at).pop() ?? null : null;
    const lapseMarginMs = lastHeld && admits.length ? lastHeld.at + SLOT_DEADLINE_MS - admits[0].at : -1;
    const evidence: CloseEvidence = {
        instanceKnown: instance !== null, closeAnswers: mine.length,
        unauthenticatedCloses: mine.filter((r) => r.state === 'observed' && r.status === 401).length,
        closeConfirmed: closed !== null, openedBeforeClose: early, admittingOpens: admits.length, lapseMarginMs,
        // Report-only: computed after the verdict inputs above and never read by the decisions below.
        firstBrowserLastSlotAnswer: lastSlotAnswerObservation(slotAnswers),
        firstBrowserClose: closed !== null ? 'verified' : o.closes.length > 0 ? 'unverified' : 'missing',
    };
    if (instance === null) return { status: 'HOLD', detail: 'the first browser\'s admitted instance is unknown, so its close cannot be bound to it', evidence };
    if (closed && early > 0) return { status: 'FAIL', detail: 'the other device was admitted before the first browser\'s close was confirmed', evidence };
    if (!closed) {
        return { status: 'HOLD', detail: mine.length === 0
            ? 'the first browser sent no observed close for its own instance, so an entry could only rest on the slot lapsing'
            : 'the first browser\'s close was never an authenticated exact true, so an entry could only rest on the slot lapsing', evidence };
    }
    if (admits.length === 0) return { status: 'FAIL', detail: 'after the confirmed close, the other device\'s Try again was not admitted', evidence };
    if (lapseMarginMs < LAPSE_MARGIN_MS) {
        return { status: 'HOLD', detail: 'the other device entered too near the first slot\'s own deadline to tell a close from a lapse', evidence };
    }
    if (o.admitted === null) return { status: 'HOLD', detail: 'the other device\'s page could not be read after admission', evidence };
    if (!o.admitted) return { status: 'FAIL', detail: 'the server admitted the other device but its page stayed on the admission screen', evidence };
    return { status: 'PASS', detail: 'the other device entered only after the first browser\'s own close was confirmed, well before its slot could lapse', evidence };
}

export interface RefreshObservation {
    /** Status of each auth refresh the other device sent after the forced expiry; empty when none was sent. */
    refreshes: readonly number[] | null;
    /** The other device still holds a session for the run's account after the refresh. */
    signedIn: boolean | null;
    /** It still shows the app, not the admission screen or sign-in. */
    reachesApp: boolean | null;
}

/** G4b: one normal refresh after A signed out succeeds, and B is still signed in and in the app. */
export function staysSignedInVerdict(o: RefreshObservation): Verdict {
    if (o.refreshes === null) return { status: 'HOLD', detail: 'the other device\'s auth refresh could not be observed' };
    if (o.refreshes.length === 0) return { status: 'HOLD', detail: 'no auth refresh was sent, so the other device\'s login was not tested' };
    if (!o.refreshes.some((status) => status === 200)) {
        return { status: 'FAIL', detail: `the other device's normal auth refresh was refused (${o.refreshes.join(', ')}): signing out the first browser also signed it out` };
    }
    if (o.signedIn === null || o.reachesApp === null) return { status: 'HOLD', detail: 'the other device could not be read after its refresh' };
    if (!o.signedIn) return { status: 'FAIL', detail: 'the other device lost its session after the refresh' };
    if (!o.reachesApp) return { status: 'FAIL', detail: 'the other device refreshed but no longer reaches the app' };
    return { status: 'PASS', detail: 'the other device stayed signed in through a normal auth refresh and still reaches the app' };
}

/**
 * The Auth `error_code`s that explicitly say a refresh credential's session no longer exists (revoked by sign-out). Only these
 * prove revocation; a rate limit, timeout, generic error or missing answer proves nothing (Sam, 12-06).
 */
export const REVOKED_SESSION_CODES = ['refresh_token_not_found', 'session_not_found'] as const;
export type PriorLoginProbe = { status: number; code: (typeof REVOKED_SESSION_CODES)[number] | 'other' | 'none' } | null;

/** Reduce an Auth answer body to a closed code, so no other text (and never a credential) leaves the page. */
export function revokedCodeOf(body: unknown): 'refresh_token_not_found' | 'session_not_found' | 'other' | 'none' {
    const code = (body as { error_code?: unknown } | null)?.error_code;
    if (code === undefined || code === null) return 'none';
    return (REVOKED_SESSION_CODES as readonly unknown[]).includes(code) ? code as (typeof REVOKED_SESSION_CODES)[number] : 'other';
}

export interface SignOutObservation {
    /** Every auth logout the first browser sent during sign-out: its HTTP status and the `scope` query it named. */
    logouts: ReadonlyArray<{ status: number; scope: string | null }> | null;
    /**
     * The Auth answer to A's own prior refresh credential, replayed inside A's page after sign-out (the credential never leaves
     * the page): its status and closed error code; null when the probe could not run or got no answer.
     */
    priorRefresh: PriorLoginProbe;
}

/**
 * G4c: A's login revoked on the server — one accepted logout scoped to this login, and the server explicitly rejecting A's
 * prior credential because its session is gone. Anything less explicit is HOLD, never proof of sign-out.
 */
export function serverSignOutVerdict(o: SignOutObservation): Verdict {
    if (o.logouts === null) return { status: 'HOLD', detail: 'the first browser\'s sign-out requests could not be observed' };
    if (o.logouts.length === 0) return { status: 'FAIL', detail: 'no sign-out request reached the server, so the first browser\'s login stays valid there' };
    const accepted = o.logouts.filter((l) => l.status >= 200 && l.status < 300);
    if (accepted.length === 0) return { status: 'FAIL', detail: `the server refused the first browser's sign-out (${o.logouts.map((l) => l.status).join(', ')})` };
    if (accepted.some((l) => l.scope !== 'local')) {
        return { status: 'FAIL', detail: 'the first browser\'s sign-out was not scoped to its own login (it can sign every device out)' };
    }
    const probe = o.priorRefresh;
    if (probe === null) return { status: 'HOLD', detail: 'the first browser\'s old login could not be probed, so its revocation is unproven' };
    if (probe.status >= 200 && probe.status < 300) return { status: 'FAIL', detail: 'the first browser\'s old login still refreshes after sign-out' };
    if (probe.code === 'refresh_token_not_found' || probe.code === 'session_not_found') {
        return { status: 'PASS', detail: 'the first browser\'s sign-out was scoped to its own login, and Auth rejects its old login as revoked' };
    }
    return { status: 'HOLD', detail: `the old-login probe answered ${probe.status} without an explicit revoked-session code, so revocation is unproven` };
}

/**
 * Parse one RPC response body as JSON; an unreadable body is unobserved, never a value. `at` is taken when the response event
 * is handled, BEFORE the body is awaited, so a slow body read cannot move an early admission after a later close. The body has
 * `RPC_BODY_MS` to arrive: J6 run 50514741032 waited its whole 30 minutes before its first check, with no bound on this read.
 */
const RPC_BODY_MS = 10_000;
const BODY_LATE = 'the response body did not arrive in time';
export const LATE = Symbol('late');
/** The promise's own outcome, or LATE once `ms` passes. Its timer ends with it, so an answered wait is never called late afterwards. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), ms); });
    try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}
export async function readRpc(response: { status(): number; text(): Promise<string> }, now: () => number = Date.now, instance: string | null = null,
    bodyMs = RPC_BODY_MS): Promise<RpcRead> {
    const at = now();
    try {
        const status = response.status();
        const text = await within(response.text(), bodyMs);
        if (text === LATE) return { state: 'unobserved', reason: BODY_LATE, instance, at };
        return { state: 'observed', status, body: JSON.parse(text) as unknown, at, instance };
    } catch {
        return { state: 'unobserved', reason: 'the response body could not be read', instance };
    }
}

/**
 * The login a request was sent under: its bearer token's `session_id` claim, read in memory only to compare logins inside one
 * recorder. Never stored in a receipt, never returned by a trace (Sam, 12-18: no raw IDs or tokens). Null when unreadable.
 */
export function requestLogin(authorization: string | undefined): string | null {
    try {
        const payload = (authorization ?? '').replace(/^Bearer\s+/i, '').split('.')[1];
        if (!payload) return null;
        const json = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { session_id?: unknown };
        return typeof json.session_id === 'string' && json.session_id.length > 0 ? json.session_id : null;
    } catch {
        return null;
    }
}

/**
 * One app-instance answer in the page's own arrival order, as recorded (in memory; ids are compared, never retained). A handoff's
 * instance is its TARGET (`p_to_instance_id`): the document the slot was moved to.
 */
export type InstanceCall = { op: 'open' | 'renew' | 'close' | 'release' | 'handoff'; read: RpcRead; login: string | null };
/**
 * J6 G0 (Sam, 12-18): the ordered trace of one page's instance calls with content-free fields only. `doc`: the call's instance
 * is the first this page used, or a later one (a successor document). `login`: the same login as the page's latest, an earlier
 * (stale) login of this page, or a login not seen before on this page (`new`). `result`: the exact JSON answer word.
 */
export type InstanceTraceEntry = {
    op: InstanceCall['op']; status: number | null; result: 'true' | 'false' | 'null' | 'other' | 'unobserved';
    doc: 'first' | 'later' | 'unknown'; login: 'same' | 'stale' | 'new' | 'unknown';
};
type OrdinalEntry = InstanceTraceEntry & { docN: number | null; loginN: number | null };

function ordinalTrace(calls: readonly InstanceCall[]): OrdinalEntry[] {
    const instances: string[] = [];
    const logins: string[] = [];
    let latest: number | null = null;
    return calls.map(({ op, read, login }) => {
        const instance = read.instance ?? null;
        let docN: number | null = null;
        if (instance !== null) {
            if (!instances.includes(instance)) instances.push(instance);
            docN = instances.indexOf(instance);
        }
        let loginN: number | null = null;
        let flag: InstanceTraceEntry['login'] = 'unknown';
        if (login !== null) {
            if (!logins.includes(login)) {
                logins.push(login);
                flag = 'new';
                latest = logins.length - 1;
            } else {
                flag = logins.indexOf(login) === latest ? 'same' : 'stale';
            }
            loginN = logins.indexOf(login);
        }
        const observed = read.state === 'observed';
        const body = observed ? read.body : undefined;
        return {
            op, status: observed ? read.status : null,
            result: !observed ? 'unobserved' : body === true ? 'true' : body === false ? 'false' : body === null ? 'null' : 'other',
            doc: docN === null ? 'unknown' : docN === 0 ? 'first' : 'later', login: flag, docN, loginN,
        };
    });
}

/** The fixed cap on a published timeline (tools/cloud-test/nightly/instance-timeline.cjs keeps the same). */
export const INSTANCE_TRACE_CAP = 12;
/** The content-free trace, its last INSTANCE_TRACE_CAP calls: the ordinals used to classify are dropped. */
export function instanceTrace(calls: readonly InstanceCall[]): InstanceTraceEntry[] {
    return ordinalTrace(calls).map(({ op, status, result, doc, login }) => ({ op, status, result, doc, login })).slice(-INSTANCE_TRACE_CAP);
}

/**
 * The trace as one receipt value (receipt evidence is flat): `op:status:result:doc:login` per call, comma-joined, status `-` when
 * unobserved. Only the fixed words above and a 3-digit status appear (tools/cloud-test/nightly/instance-timeline.cjs parses it).
 */
export function encodeInstanceTrace(trace: readonly InstanceTraceEntry[]): string {
    return trace.map((e) => [e.op, e.status === null ? '-' : String(e.status), e.result, e.doc, e.login].join(':')).join(',');
}

/** G0's extra evidence (Sam, 12-18): nothing on PASS; otherwise the capped trace, and on FAIL the one fixed refusal class. */
export function g0Evidence(status: Status, calls: readonly InstanceCall[], complete = true): { traceA?: string; g0RefusalKind?: G0RefusalKind | null } {
    if (status === 'PASS') return {};
    return { traceA: encodeInstanceTrace(instanceTrace(calls)), ...(status === 'FAIL' ? { g0RefusalKind: g0RefusalKind(calls, complete) } : {}) };
}

/** The fixed classes a G0 refusal is published as (coaching-row-allowlist.cjs `enforcement-on-for-this-run`). */
export const G0_REFUSAL_KINDS = Object.freeze([
    'g0-handoff-not-ready', 'g0-refused-stale-login', 'g0-refused-held-same-login-other-document', 'g0-refused-held-prior-login',
    'g0-refused-held-unseen', 'g0-refused-unclassified', 'g0-trace-incomplete', 'g0-pre-handoff-mismatch', 'g0-handoff-target-mismatch', 'g0-post-handoff-mismatch',
] as const);
export type G0RefusalKind = typeof G0_REFUSAL_KINDS[number];

/**
 * J6 G0 sign-in handoff (Sam, 12-18), the app's actual admission path (AccountAppInstance.tsx): the page's LAST open answered
 * 200 `false`; after it, only 200 `true` releases of ANOTHER document of this page; then its FIRST handoff answered 200 `true`
 * to THAT SAME document; after it, only 200 `true` renews of that document. Every call from the refused open on carries the exact
 * current login (the page's latest, readable). A changed or unreadable login, a stale or other target, a refused or unanswered
 * handoff, any later refusal or other answer, or an incomplete capture does not count.
 */
export function g0HandoffAdmitted(calls: readonly InstanceCall[], complete: boolean): boolean {
    return g0HandoffProblem(calls, complete) === null;
}

function g0HandoffProblem(calls: readonly InstanceCall[], complete: boolean): G0RefusalKind | 'no-candidate' | null {
    if (!complete) return 'g0-trace-incomplete';
    const trace = ordinalTrace(calls);
    let r = -1;
    trace.forEach((e, i) => { if (e.op === 'open') r = i; });
    if (r < 0) return 'no-candidate';
    const refused = trace[r];
    const current = Math.max(-1, ...trace.map((e) => e.loginN ?? -1));
    if (refused.status !== 200 || refused.result !== 'false' || refused.docN === null || refused.loginN === null
        || refused.loginN !== current) return 'no-candidate';
    const after = trace.slice(r + 1);
    if (after.some((e) => e.loginN !== refused.loginN)) return 'no-candidate';
    const h = after.findIndex((e) => e.op === 'handoff');
    if (h < 0) return 'no-candidate';
    const ok = (e: OrdinalEntry) => e.status === 200 && e.result === 'true';
    if (!after.slice(0, h).every((e) => e.op === 'release' && ok(e) && e.docN !== null && e.docN !== refused.docN)) return 'g0-pre-handoff-mismatch';
    if (!ok(after[h])) return 'no-candidate';
    if (after[h].docN !== refused.docN) return 'g0-handoff-target-mismatch';
    return after.slice(h + 1).every((e) => e.op === 'renew' && ok(e) && e.docN === refused.docN)
        ? null : 'g0-post-handoff-mismatch';
}

/**
 * What one G0 look reads in the page (Sam, 12-18). `onSession`: the URL is `/session`. `appVisibleReady`: the shared
 * `waitForAppVisibleReady` barrier passed (app boot, `data-app-visible-ready="true"`, a shell with rendered text). `sessionControl`: the Open Mic page (`session-page`) shows its mic control (`mic-download`,
 * `mic-start` or `mic-retry`, MicCard.tsx). `admission`: the account admission screen is absent, still `checking` (no button
 * yet, AccountAppInstance.tsx), or `terminal` (it offers its button). `tabLock`: this browser's tab-lock wording is shown. The
 * global Products menu is NOT evidence: it is on every page.
 */
export type G0ViewFacts = {
    onSession: boolean; appVisibleReady: boolean; sessionControl: boolean; admission: 'none' | 'checking' | 'terminal'; tabLock: boolean;
};
/** One look: `ready` only on the Open Mic page with its control and the app's ready marker; `checking` is not terminal. */
export type G0View = 'ready' | 'blocked' | 'checking' | 'unknown';
export function classifyG0View(facts: G0ViewFacts | null): G0View {
    if (!facts) return 'unknown';
    if (facts.admission === 'terminal' || facts.tabLock) return 'blocked';
    if (facts.admission === 'checking') return 'checking';
    return facts.onSession && facts.appVisibleReady && facts.sessionControl ? 'ready' : 'unknown';
}
/** The stable Open Mic view G0 needs: two looks, both `ready`. */
export function g0UiReady(looks: readonly G0View[]): boolean {
    return looks.length >= 2 && looks.every((v) => v === 'ready');
}

/**
 * G0: the first browser's own latest open decides, as before; an exact `true` is the only plain admission. A refused open is
 * still an admission when the strict sign-in handoff above completed AND the page then showed the stable ready view; the same
 * handoff without the ready view is FAIL `g0-handoff-not-ready`. Everything else is enforcementVerdict's.
 */
export function g0Verdict(latestOpen: RpcRead | null, calls: readonly InstanceCall[], complete: boolean, uiReady: boolean | null | 'unread'):
    Verdict & { mode: Enforcement; admittedBy: 'open' | 'handoff' | null } {
    const base = enforcementVerdict(latestOpen);
    if (base.mode === 'STRICT_ENFORCED') return { ...base, admittedBy: 'open' };
    if (base.mode !== 'REFUSED' || !g0HandoffAdmitted(calls, complete)) return { ...base, admittedBy: null };
    if (uiReady === true) {
        return { mode: 'STRICT_ENFORCED', status: 'PASS', admittedBy: 'handoff',
            detail: 'the first browser was refused on open, then admitted by its own same-login handoff and showed the ready Open Mic view' };
    }
    if (uiReady === 'unread') {
        return { mode: 'UNVERIFIED', status: 'HOLD', admittedBy: null, detail: 'the first browser\'s page did not answer, so its Open Mic view is unread' };
    }
    return { mode: 'REFUSED', status: 'FAIL', admittedBy: null,
        detail: 'the first browser\'s own handoff was answered true, but the stable ready Open Mic view was not shown' };
}

/** The whole wait for every recorded answer; each body has its own shorter bound, so this only ends a wait nothing else ended. */
const SETTLE_MS = 15_000;
export const settleWithin = async (pending: readonly Promise<unknown>[], ms = SETTLE_MS): Promise<boolean> =>
    await within(Promise.allSettled(pending), ms) !== LATE;

/** Drain late responses and body reads against one fixed deadline. */
export async function settleG0Trace(
    hasPending: () => boolean, ms = SETTLE_MS, now = () => performance.now(),
    pause: (ms: number) => Promise<void> = delay => new Promise(resolve => setTimeout(resolve, delay)),
): Promise<boolean> {
    const deadline = now() + ms;
    while (hasPending()) {
        const remaining = deadline - now();
        if (remaining <= 0) return false;
        await pause(Math.min(25, remaining));
    }
    return now() <= deadline;
}

/**
 * The newest open that was ANSWERED, whether or not its body has been read: an unread one stands as unobserved (HOLD) and never
 * gives way to an older accepted open. A request that failed without an answer counts only when nothing was answered.
 */
export function newestOpen(answered: ReadonlyArray<{ at: number; instance: string | null; read?: RpcRead }>, failed: readonly RpcRead[]): RpcRead | null {
    const last = answered[answered.length - 1];
    if (!last) return failed[failed.length - 1] ?? null;
    return last.read ?? { state: 'unobserved', reason: 'the response body is still unread', instance: last.instance, at: last.at };
}

/** Which bounded wait ran out first before G0 decided. Fixed codes, published with a HOLD only (regression-run.cjs). */
export type G0Wait = 'g0-body-timeout' | 'g0-settle-timeout' | 'g0-page-read-timeout';
export const bodyTimedOut = (read: RpcRead): boolean => read.state === 'unobserved' && read.reason === BODY_LATE;

/** One look's own time, and the pause between its reads and between the two looks. */
const LOOK_MS = 15_000, LOOK_PAUSE_MS = 250, LOOKS_APART_MS = 1_500;
/**
 * The two looks at the Open Mic view. A look reads until the view is terminal or its own time ends, and every read gets only what
 * is left of that time. The last ANSWER stands: a page that answered without the view and then hung is a page without the view
 * (FAIL). Null when a look never got one answer: unread (HOLD).
 */
export async function g0Looks(page: {
    appReady: () => Promise<boolean>; read: (appVisibleReady: boolean) => Promise<G0ViewFacts | null>; pause: (ms: number) => Promise<unknown>;
}, waits: Set<G0Wait>, lookMs = LOOK_MS): Promise<G0View[] | null> {
    const look = async (): Promise<G0View | null> => {
        const appVisibleReady = await page.appReady(), until = Date.now() + lookMs;
        let last: G0View | null = null;
        do {
            const facts = await within(page.read(appVisibleReady), Math.max(0, until - Date.now()));
            if (facts === LATE) {
                if (last === null) waits.add('g0-page-read-timeout');
                return last;
            }
            if (facts !== null) last = classifyG0View(facts);
            if (last === 'ready' || last === 'blocked') return last;
            await page.pause(LOOK_PAUSE_MS);
        } while (Date.now() < until);
        return last;
    };
    const first = await look();
    if (first === null) return null;
    await page.pause(LOOKS_APART_MS);
    const second = await look();
    return second === null ? null : [first, second];
}

type G0Capture = { latestOpen: RpcRead | null; calls: readonly InstanceCall[]; complete: boolean };

/** Decide from one final snapshot; an intervening open invalidates the earlier readiness observation. */
export async function captureG0Decision(
    settle: (phase: 'first' | 'final') => Promise<void>, snapshot: () => G0Capture, readViews: () => Promise<readonly G0View[] | null>,
) {
    await settle('first');
    const initial = snapshot().latestOpen;
    const views = initial && enforcementOf(initial) === 'REFUSED' ? await readViews() : [];
    const ready = views === null ? 'unread' as const : g0UiReady(views);
    await settle('final');
    const final = snapshot();
    const verdict = g0Verdict(final.latestOpen, final.calls, final.complete, final.latestOpen === initial ? ready : null);
    return { verdict, evidence: g0Evidence(verdict.status, final.calls, final.complete) };
}

/**
 * Why the page's LAST refused open (200 `false`) was refused, from its own earlier calls only. First: the strict sign-in handoff
 * above completed (so the only failure left is the view, `g0-handoff-not-ready`). Otherwise:
 *  - stale-login: the refused open itself was sent under an earlier login of this page (open_app_instance case (a));
 *  - held-same-login-other-document: the same login had an admitted (true) open or renew from another instance of this page,
 *    with no confirmed (true) close of that instance before the refusal — the sign-in race (case (b));
 *  - held-prior-login: an earlier login of this page held an admission with no confirmed close before the refusal;
 *  - held-unseen: nothing on this page was admitted before the refusal (the slot was held outside this page's view);
 *  - unclassified: anything else. Null when no 200 `false` open was recorded.
 */
export function g0RefusalKind(calls: readonly InstanceCall[], complete = true): G0RefusalKind | null {
    const trace = ordinalTrace(calls);
    let r = -1;
    trace.forEach((e, i) => { if (e.op === 'open' && e.status === 200 && e.result === 'false') r = i; });
    if (r < 0) return null;
    const refused = trace[r];
    const problem = g0HandoffProblem(calls, complete);
    if (problem === null) return 'g0-handoff-not-ready';
    if (problem !== 'no-candidate' && trace.slice(r + 1).some(e => e.op === 'handoff' && e.status === 200 && e.result === 'true')) {
        return problem;
    }
    if (refused.login === 'stale') return 'g0-refused-stale-login';
    const before = trace.slice(0, r);
    const heldOpen = (pred: (e: OrdinalEntry) => boolean) => before.some((e, i) => (e.op === 'open' || e.op === 'renew')
        && e.result === 'true' && e.docN !== null && pred(e)
        && !before.slice(i + 1).some((c) => c.op === 'close' && c.result === 'true' && c.docN === e.docN));
    if (refused.loginN !== null && heldOpen((e) => e.loginN === refused.loginN && e.docN !== refused.docN)) {
        return 'g0-refused-held-same-login-other-document';
    }
    if (refused.loginN !== null && heldOpen((e) => e.loginN !== null && e.loginN < refused.loginN!)) return 'g0-refused-held-prior-login';
    if (!before.some((e) => (e.op === 'open' || e.op === 'renew') && e.result === 'true')) return 'g0-refused-held-unseen';
    return 'g0-refused-unclassified';
}

/** J6 G0 diagnostic (Sam, 20 Dec): the closed words a newly loaded main-frame document is published as. */
export const G0_PAGE_KINDS = Object.freeze(['signin', 'signup', 'session', 'home', 'other'] as const);
export type G0PageKind = typeof G0_PAGE_KINDS[number];
/** The page kind of a document's address: its path only, never the query, hash or origin's value. */
export function g0PageKind(url: string): G0PageKind {
    try {
        const path = new URL(url).pathname.replace(/\/+$/, '') || '/';
        return path === '/auth/signin' ? 'signin' : path === '/auth/signup' ? 'signup' : path === '/session' ? 'session'
            : path === '/' ? 'home' : 'other';
    } catch {
        return 'other';
    }
}
/**
 * J6 G0 diagnostic only (Sam, 20 Dec: diagnostic first, existing completeness and admission unchanged). For each call still
 * unanswered, `sentAt` is how many main-frame documents tab A had loaded when the call was sent; `loaded` is how many it has
 * loaded now and `kinds` their page kinds in load order (capped). A call counts as after-load-seen when a new document's load was
 * OBSERVED after it was sent, otherwise no-load-seen. No-load-seen is not proof the page stayed: an interrupted or unobserved
 * load still counts there (Sam, 20 Dec). `g0LeaveTo` is the kind of the first document observed loading after the EARLIEST
 * unanswered call, or `none` when no new-document load was observed after any unanswered call (not "no navigation").
 * Counts and fixed words only; nothing here decides or changes a verdict.
 */
export function g0UnansweredLeave(sentAt: readonly number[], loaded: number, kinds: readonly G0PageKind[]):
    { g0UnansweredAfterLoadSeen: number; g0UnansweredNoLoadSeen: number; g0LeaveTo: G0PageKind | 'none' } {
    const left = sentAt.filter((n) => n < loaded);
    const first = left.length ? Math.min(...left) : null;
    return {
        g0UnansweredAfterLoadSeen: left.length,
        g0UnansweredNoLoadSeen: sentAt.length - left.length,
        g0LeaveTo: first === null ? 'none' : (kinds[first] ?? 'other'),
    };
}

/** A handoff's target (`p_to_instance_id`), or null. Same rules as requestInstance. */
export function requestHandoffTarget(postData: string | null): string | null {
    try {
        const id = (JSON.parse(postData ?? 'null') as { p_to_instance_id?: unknown } | null)?.p_to_instance_id;
        return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
    } catch {
        return null;
    }
}

/** The instance id a request named (`p_instance_id` in its JSON body), or null. The id is a random UUID, kept out of receipts. */
export function requestInstance(postData: string | null): string | null {
    try {
        const id = (JSON.parse(postData ?? 'null') as { p_instance_id?: unknown } | null)?.p_instance_id;
        return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
    } catch {
        return null;
    }
}

/**
 * How the other device got in once the first browser's close was sent. A refused device asks again by itself every 15 s
 * (`HEARTBEAT_MS` in frontend/src/services/appInstance.ts), so it may be admitted before the spec reaches its Try again.
 * Click Try again only while the refusal screen still offers it. `own-recheck` requires the screen to have DETACHED; a screen
 * that is merely hidden is `unknown`. This decides only the route, never the verdict: `admittedAfterCloseVerdict` still
 * requires the other device's admitting open to follow the first browser's confirmed close.
 */
export type EntryPath = 'try-again' | 'own-recheck' | 'no-button' | 'unknown';
export interface AdmissionScreen {
    waitFor(options: { state: 'detached'; timeout: number }): Promise<unknown>;
    isVisible(): Promise<boolean>;
    getByRole(role: 'button', options: { name: 'Try again' }): {
        waitFor(options: { state: 'visible'; timeout: number }): Promise<unknown>;
        click(options: { timeout: number }): Promise<unknown>;
    };
}
export async function otherDeviceEntersAfterClose(admission: AdmissionScreen, timeoutMs = 15_000): Promise<EntryPath> {
    const tryAgain = admission.getByRole('button', { name: 'Try again' });
    const first = await Promise.race([
        tryAgain.waitFor({ state: 'visible', timeout: timeoutMs }).then(() => 'button' as const),
        admission.waitFor({ state: 'detached', timeout: timeoutMs }).then(() => 'gone' as const),
    ]).catch(() => 'neither' as const);
    if (first === 'gone') return 'own-recheck';
    if (first === 'neither') return 'no-button';
    try {
        await tryAgain.click({ timeout: timeoutMs });
        return 'try-again';
    } catch (error) {
        // The button may unmount between being seen and being clicked if the device's own re-check admits it first; only a
        // detached screen counts as that. A screen still shown means the click itself failed.
        if (await admission.waitFor({ state: 'detached', timeout: 2_000 }).then(() => true, () => false)) return 'own-recheck';
        if (await admission.isVisible().catch(() => true)) throw error;
        return 'unknown';
    }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Nightly audit Dec 23 (#34 and J6's fixed waits): another window must not reset consent or lose the saved take.
// ---------------------------------------------------------------------------------------------------------------------------

/** J6 #34's row: the other device, once it entered, is a second window of the same account. */
export const OTHER_WINDOW_ROW = 'another window keeps the privacy choice and the saved take';
/**
 * #34 (no new take): after the other device entered, (1) its Practice shows NO privacy prompt (the owner already chose), (2) the
 * owner's consent row read back on the server is still the run's fixed choice, and (3) the first browser's saved take reopens on
 * the other device by id with the same transcript digest (`reopen`, the reopen row's verdict). A prompt, a changed or missing
 * consent row, or a lost take FAILs; an unreadable part HOLDs.
 */
export function otherWindowKeepsChoiceVerdict(o: {
    promptShown: boolean | null; choice: { verdict: 'PASS' | 'FAIL'; reason: string } | null; reopen: Verdict;
}): Verdict {
    if (o.promptShown === true) return { status: 'FAIL', detail: 'the other window asked the owner\'s privacy choice again' };
    if (o.choice !== null && o.choice.verdict === 'FAIL' && o.choice.reason !== 'unreadable') {
        return { status: 'FAIL', detail: `the owner's consent row after the other window entered is ${o.choice.reason}` };
    }
    if (o.reopen.status === 'FAIL') return { status: 'FAIL', detail: `on the other window, ${o.reopen.detail}` };
    if (o.promptShown === null) return { status: 'HOLD', detail: 'the other window\'s Practice page could not be read' };
    if (o.choice === null || o.choice.verdict !== 'PASS') return { status: 'HOLD', detail: 'the owner\'s consent row could not be read back' };
    if (o.reopen.status !== 'PASS') return { status: 'HOLD', detail: `on the other window, ${o.reopen.detail}` };
    return { status: 'PASS', detail: 'the other window showed no privacy prompt, the owner\'s choice is unchanged on the server, and the first browser\'s take reopens there with its saved transcript' };
}

/**
 * J6 G4's former fixed 2 s after the product sign-out, as a condition: a 2xx close of A's instance answered at or after the
 * sign-out began, and a new logout answer. The caller polls until this holds or its cap passes.
 */
export function signOutLanded(o: { closes: readonly RpcRead[]; closedFrom: number; logoutsBefore: number; logoutsNow: number }): boolean {
    const closed = o.closes.some((r) => r.state === 'observed' && r.at >= o.closedFrom && r.status >= 200 && r.status < 300);
    return closed && o.logoutsNow > o.logoutsBefore;
}
