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
 *  - G4  the other device enters only after A's explicit close was CONFIRMED (`close_app_instance` answered `true`), never
 *        before it, and never on a timer: without a confirmed close, entry is not judged (HOLD).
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
export const OCCUPIED_COPY = 'SpeakSharp is already open on another device. Close it there, then try again here.';
/** SingleBrowserInstance.tsx: this browser's own tab-lock refusal, whole text. It has no test id. */
export const SAME_BROWSER_COPY = 'SpeakSharp is already open in another tab. Close that tab before continuing here.';
/** The RPC paths the app sends (appInstance.ts); matched on the request URL's path only. */
export const OPEN_RPC = /\/rest\/v1\/rpc\/open_app_instance$/;
export const CLOSE_RPC = /\/rest\/v1\/rpc\/close_app_instance$/;

export type Status = 'PASS' | 'FAIL' | 'HOLD';
export type Verdict = { status: Status; detail: string };

/** One RPC answer as the page received it: the HTTP status and the parsed JSON body, or why it was not observed. */
export type RpcRead = { state: 'observed'; status: number; body: unknown; at: number } | { state: 'unobserved'; reason: string };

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

/** Every open a refused page sent must have been answered `false`; one `true` is an admission, anything else is unknown. */
function opensRefused(opens: readonly RpcRead[]): Verdict | null {
    if (opens.length === 0) return { status: 'HOLD', detail: 'no open answer was observed on the refused page' };
    for (const read of opens) {
        const mode = enforcementOf(read);
        if (mode === 'STRICT_ENFORCED') return { status: 'FAIL', detail: 'the server admitted the second place while the first held the account' };
        if (mode === 'OFF') return { status: 'HOLD', detail: 'the server answered the second place that enforcement is OFF' };
        if (mode === 'UNVERIFIED') return { status: 'HOLD', detail: 'an open answer on the refused page was not observed or not an exact boolean' };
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
function nothingStarted(place: string, o: StartedObservation): Verdict | null {
    if (o.appContentShown === null) return { status: 'HOLD', detail: `${place}: the page could not be read, so what it showed is unknown` };
    if (o.appContentShown) return { status: 'FAIL', detail: `${place}: app controls rendered behind the refusal` };
    if (o.micAcquisitions === null || o.modelRequests === null) return { status: 'HOLD', detail: `${place}: microphone or model activity was not observed` };
    if (o.micAcquisitions > 0) return { status: 'FAIL', detail: `${place}: the microphone was acquired while refused` };
    if (o.modelRequests > 0) return { status: 'FAIL', detail: `${place}: model files were requested while refused` };
    if (o.a.recording === null || o.a.liveTracks === null) return { status: 'HOLD', detail: `${place}: the first browser's recording could not be read` };
    if (!o.a.recording || o.a.liveTracks < 1) return { status: 'FAIL', detail: `${place}: the first browser stopped recording` };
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
    /** Every `open_app_instance` answer this page received in the window (initial load, or after Try again). */
    opens: readonly RpcRead[];
    admissionShown: boolean | null;
    occupiedCopyShown: boolean | null;
}

/** G2: refused at the server boundary, nothing started, and the first browser untouched. */
export function refusedAtBoundaryVerdict(place: string, o: RefusalObservation): Verdict {
    const opens = opensRefused(o.opens);
    if (opens) return { status: opens.status, detail: `${place}: ${opens.detail}` };
    if (o.admissionShown === null || o.occupiedCopyShown === null) {
        return { status: 'HOLD', detail: `${place}: the page could not be read, so what it showed is unknown` };
    }
    if (!o.admissionShown || !o.occupiedCopyShown) return { status: 'FAIL', detail: `${place}: refused by the server but not shown that SpeakSharp is open elsewhere` };
    return nothingStarted(place, o) ?? { status: 'PASS', detail: `${place}: refused at the app boundary with nothing started, and the first browser kept recording` };
}

export interface CloseThenAdmitObservation {
    /** Every `close_app_instance` answer the first browser received during its sign-out. */
    closes: readonly RpcRead[];
    /** Every `open_app_instance` answer the other device received from its Try again onward. */
    opens: readonly RpcRead[];
    /** The other device left the admission screen and shows app content. */
    admitted: boolean | null;
}

/**
 * G4: entry only after a CONFIRMED close. The first `true` close is the release; every open answered before it must be
 * `false`, and the first `true` open must come at or after it. No confirmed close: HOLD, because an entry could then rest on
 * the slot lapsing, which the PO's rule does not count as a close.
 */
export function admittedAfterCloseVerdict(o: CloseThenAdmitObservation): Verdict & { evidence: { closeConfirmed: boolean; openedBeforeClose: number; admittingOpens: number } } {
    const closed = o.closes.find((r) => r.state === 'observed' && r.status === 200 && r.body === true);
    const closedAt = closed && closed.state === 'observed' ? closed.at : null;
    const truthy = o.opens.filter((r) => enforcementOf(r) === 'STRICT_ENFORCED');
    const early = closedAt === null ? truthy.length : truthy.filter((r) => r.state === 'observed' && r.at < closedAt).length;
    const evidence = { closeConfirmed: closedAt !== null, openedBeforeClose: early, admittingOpens: truthy.length };
    if (closedAt !== null && early > 0) return { status: 'FAIL', detail: 'the other device was admitted before the first browser\'s close was confirmed', evidence };
    if (closedAt === null) {
        return { status: 'HOLD', detail: o.closes.length === 0
            ? 'the first browser sent no observed close, so an entry could only rest on the slot lapsing'
            : 'the first browser\'s close was not confirmed (no exact true), so an entry could only rest on the slot lapsing', evidence };
    }
    if (truthy.length === 0) return { status: 'FAIL', detail: 'after the confirmed close, the other device\'s Try again was not admitted', evidence };
    if (o.admitted === null) return { status: 'HOLD', detail: 'the other device\'s page could not be read after admission', evidence };
    if (!o.admitted) return { status: 'FAIL', detail: 'the server admitted the other device but its page stayed on the admission screen', evidence };
    return { status: 'PASS', detail: 'the other device entered only after the first browser\'s close was confirmed', evidence };
}

/**
 * Parse one RPC response body as JSON; an unreadable body is unobserved, never a value. `at` is taken when the response event
 * is handled, BEFORE the body is awaited, so a slow body read cannot move an early admission after a later close.
 */
export async function readRpc(response: { status(): number; text(): Promise<string> }, now: () => number = Date.now): Promise<RpcRead> {
    const at = now();
    try {
        const status = response.status();
        const text = await response.text();
        return { state: 'observed', status, body: JSON.parse(text) as unknown, at };
    } catch {
        return { state: 'unobserved', reason: 'the response body could not be read' };
    }
}
