/**
 * AHT-05/06 (save retry, request lost / response lost): the harness checks the spec lacked, as pure verdicts.
 *  - `completion-attempts`: mirrors tools/cloud-test/harness/bundle/harness/completion-attempts.cjs (`CompletionAttempts.summary`):
 *    for the faulted take's OWN session only, exactly 2 completion POSTs: #1 the injected fault before Retry, #2 after the explicit
 *    Retry Save with the same request-body sha and a 2xx answer. A third or late attempt, a changed body, or a non-completed status
 *    for that session is a FAIL. A later, deliberately started take (another session id) is outside this scope, as in the harness.
 *    Scope is the same as the harness's: the browser's outbound requests and HTTP answers, never server logs.
 *  - `retry-saved-once` (exact): mirrors tools/cloud-test/harness/draft-adapters/durable-save-oracle.cjs `compareSavedRows` (source
 *    pin 5a7bf6a1): the one saved row is the Start session, keeps the Start row's idempotency key and lease, and holds exactly the
 *    values of the completion payload (null means unchanged, duration clamped to 0..600), with a retained transcript.
 *    tests/unit/rwtSaveRetryAttempts.test.ts runs this port and the harness function on the same inputs and requires agreement.
 *
 * Case-only helper: nothing AHT-01 loads imports it (rwtSaveRetry.ts is loaded by rwtAcceptance.ts, so it is left unchanged).
 * Request bodies and rows stay in memory; only verdicts, booleans and counts reach a receipt.
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Verdict } from './rwtSaveRetry';

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
/** The harness's canonical session id (fault-contract.cjs / durable-save-oracle.cjs). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** One completion POST as the route saw it. `body` is kept in memory only (the exact check needs the dropped payload). */
export type CompletionAttempt = {
    ordinal: number;
    /** `p_session_id` of the JSON body, or null when the body was unreadable. */
    sessionId: string | null;
    /** `p_status` of the JSON body, or null when unreadable. */
    status: string | null;
    bodySha: string;
    /** Set when the request arrived after the explicit Retry Save mark (the flag is set immediately before the click). */
    afterRetry: boolean;
    /** The one request the journey altered. */
    dropped: boolean;
    /** The HTTP status the page received, or null when it received none. */
    httpStatus: number | null;
    body: Record<string, unknown> | null;
};

/** Parse one route-seen completion POST into an attempt (the body never leaves memory). */
export function parseCompletionAttempt(ordinal: number, raw: Buffer | string | null, afterRetry: boolean, dropped: boolean): CompletionAttempt {
    const bytes = raw ?? '';
    let body: Record<string, unknown> | null = null;
    try {
        const parsed: unknown = JSON.parse(typeof bytes === 'string' ? bytes : bytes.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { body = null; }
    return {
        ordinal,
        sessionId: body && typeof body.p_session_id === 'string' ? body.p_session_id : null,
        status: body && typeof body.p_status === 'string' ? body.p_status : null,
        bodySha: sha256(bytes),
        afterRetry,
        dropped,
        httpStatus: null,
        body,
    };
}

/** Content-free evidence for a receipt: ordinal, scope, phase, body-sha prefix, status. Never the body. */
export function attemptEvidence(attempts: readonly CompletionAttempt[], takeSessionId: string | null): string {
    return attempts.map((a) => {
        const scope = a.sessionId === null ? 'unreadable' : a.sessionId === takeSessionId ? 'take' : 'other';
        return `${a.ordinal}:${scope}:${a.dropped ? 'fault' : a.afterRetry ? 'retry' : 'initial'}:${a.bodySha.slice(0, 12)}:${a.httpStatus ?? 'none'}`;
    }).join(',');
}

/**
 * `completion-attempts`. The take's session is the one the first (faulted) attempt names. Judged at the FINAL boundary (after every
 * owned page closed), as final-attempts.cjs `classifyAttempt(record, 2)` does, so an attempt that arrives after the in-journey
 * checks still counts. FAIL on a proven violation: an extra or late attempt for the take, a changed body, a second attempt before
 * the explicit Retry, a non-completed status, a non-canonical id, or an unreadable body beside the take's. HOLD when the sequence
 * is incomplete (no fault, no Retry attempt, a Retry not answered 2xx) or the faulted request's scope is unreadable: the harness
 * reports those NOT RUN, never an invented resend.
 */
export function completionAttemptsVerdict(attempts: readonly CompletionAttempt[]): Verdict {
    const first = attempts.find((a) => a.dropped);
    if (!first) return { status: 'HOLD', detail: 'no completion attempt was altered, so the faulted save never happened (incomplete)' };
    if (first.sessionId === null) return { status: 'HOLD', detail: 'the faulted completion request had no readable session id, so its scope is unknown' };
    if (!UUID.test(first.sessionId)) return { status: 'FAIL', detail: 'the faulted completion named a non-canonical session id' };
    const own = attempts.filter((a) => a.sessionId === first.sessionId);
    if (attempts.some((a) => a.sessionId === null)) {
        return { status: 'FAIL', detail: 'a completion request had an unreadable body, so it could be an extra attempt for the take' };
    }
    if (own.some((a) => a.status !== 'completed')) return { status: 'FAIL', detail: 'a completion attempt for the take did not ask for status completed' };
    if (own[0] !== first || first.afterRetry) return { status: 'FAIL', detail: 'the take\'s first completion attempt was not the injected fault before Retry' };
    if (own.length > 2) return { status: 'FAIL', detail: `${own.length} completion attempts for the take; exactly 2 (the fault and one Retry) are allowed` };
    if (own.length < 2) return { status: 'HOLD', detail: 'no Retry Save attempt for the take was observed (incomplete)' };
    const retry = own[1];
    if (!retry.afterRetry) return { status: 'FAIL', detail: 'the take\'s second completion attempt came before the explicit Retry Save' };
    if (retry.bodySha !== first.bodySha) return { status: 'FAIL', detail: 'the Retry Save attempt changed the completion payload' };
    if (retry.httpStatus === null || retry.httpStatus < 200 || retry.httpStatus >= 300) {
        return { status: 'HOLD', detail: `the Retry Save attempt was not answered 2xx (${retry.httpStatus ?? 'no answer'}), so the pair is incomplete` };
    }
    return { status: 'PASS', detail: 'exactly two completion attempts for the take: the injected fault, then one Retry Save with the same payload, answered 2xx' };
}

/** The durable-save-oracle columns, read from the run-owned account by id; kept in memory only. */
export const SAVED_ROW_COLUMNS = 'id,user_id,status,idempotency_key,lease_id,duration,status_reason,total_words,clarity_score,wpm,filler_counts,pause_metrics,next_action_signal,transcript,transcript_state';
export type SavedRow = Record<string, unknown>;

/** Why `savedRowForTake` bound a row, or why it did not. Anything but `bound` leaves the comparison without a saved row (HOLD). */
export type TakeBindingReason = 'bound' | 'unread' | 'no_take' | 'missing' | 'duplicate' | 'wrong_owner';

/**
 * the PM's review of set 2: a shown value is compared only with THIS owner's THIS take, checked on the saved row itself, not just by
 * the query that fetched it. `rows` is what the owner-filtered read returned (null: the read failed); `ownerId` the run-owned
 * account; `takeId` the page-bound id of the take on screen. Exactly one row must carry the take id and it must be the owner's
 * (`user_id`, so every read that feeds this selects it). A missing, duplicated or other owner's row binds nothing.
 */
export function savedRowForTake(rows: readonly SavedRow[] | null | undefined, ownerId: string | null | undefined,
    takeId: string | null | undefined): { row: SavedRow | null; reason: TakeBindingReason } {
    if (!Array.isArray(rows)) return { row: null, reason: 'unread' };
    if (typeof ownerId !== 'string' || ownerId === '' || typeof takeId !== 'string' || takeId === '') return { row: null, reason: 'no_take' };
    const matches = rows.filter((r) => r !== null && typeof r === 'object' && r.id === takeId);
    if (matches.length === 0) return { row: null, reason: 'missing' };
    if (matches.length > 1) return { row: null, reason: 'duplicate' };
    if (matches[0].user_id !== ownerId) return { row: null, reason: 'wrong_owner' };
    return { row: matches[0], reason: 'bound' };
}

/** The bound take's saved transcript, for `shownTranscriptVerdict` (null when nothing is bound). In memory only. */
export function savedTranscriptForTake(rows: readonly SavedRow[] | null | undefined, ownerId: string | null | undefined,
    takeId: string | null | undefined): { state: unknown; text: unknown } | null {
    const { row } = savedRowForTake(rows, ownerId, takeId);
    return row ? { state: row.transcript_state, text: row.transcript } : null;
}

const COMPLETION_ARGS = ['p_session_id', 'p_status', 'p_final_duration', 'p_reason', 'p_next_action', 'p_total_words', 'p_clarity_score', 'p_wpm', 'p_filler_counts', 'p_pause_metrics', 'p_final_transcript'] as const;
const ROW_COLUMNS = SAVED_ROW_COLUMNS.split(',');

function rowShape(row: SavedRow | null | undefined): row is SavedRow {
    if (!row || typeof row !== 'object' || Array.isArray(row) || ROW_COLUMNS.some((k) => !Object.prototype.hasOwnProperty.call(row, k))) return false;
    if (typeof row.id !== 'string' || !UUID.test(row.id) || typeof row.user_id !== 'string' || !UUID.test(row.user_id)) return false;
    if (typeof row.idempotency_key !== 'string' || !row.idempotency_key || typeof row.lease_id !== 'string' || !row.lease_id) return false;
    for (const k of ['duration', 'total_words', 'clarity_score', 'wpm']) {
        if (row[k] !== null && (typeof row[k] !== 'number' || !Number.isFinite(row[k] as number))) return false;
    }
    for (const k of ['status_reason', 'transcript']) if (row[k] !== null && typeof row[k] !== 'string') return false;
    return true;
}

/**
 * `retry-saved-once`, exact. `body` is the faulted completion payload, `before` the take's own row read while it was still active
 * (the Start session), `rows` every session row of the account after Retry Save. The checks and their order follow
 * `compareSavedRows`; the detail names the first that failed, never a value.
 */
export function exactRetrySaveVerdict(body: Record<string, unknown> | null, before: SavedRow | null, rows: readonly SavedRow[], savedId: string | null): Verdict {
    const fail = (detail: string): Verdict => ({ status: 'FAIL', detail });
    if (!body || Object.keys(body).length !== COMPLETION_ARGS.length || COMPLETION_ARGS.some((k) => !Object.prototype.hasOwnProperty.call(body, k))) {
        return { status: 'HOLD', detail: 'the faulted completion payload was not the 11-argument completion, so the save cannot be compared' };
    }
    if (body.p_status !== 'completed' || typeof body.p_session_id !== 'string' || !UUID.test(body.p_session_id)) return fail('the faulted payload did not complete a canonical session');
    if (!before) return { status: 'HOLD', detail: 'the take\'s row was not read while it was active, so the Start session is unknown' };
    if (!rowShape(before) || before.id !== body.p_session_id || before.status !== 'active') return fail('the completion did not name the session created at Start');
    if (savedId !== body.p_session_id) return fail('the page bound a different session than the one the completion saved');
    if (rows.length !== 1) return fail(`${rows.length} session rows after Retry Save; exactly 1 is allowed`);
    const row = rows[0];
    if (!rowShape(row) || row.id !== body.p_session_id || row.user_id !== before.user_id || row.status !== 'completed') return fail('the saved row is not the completed Start session');
    if (row.idempotency_key !== before.idempotency_key || row.lease_id !== before.lease_id) return fail('the saved row changed its idempotency key or lease');
    if (body.p_final_duration !== null && !Number.isInteger(body.p_final_duration)) return fail('the payload duration was not a whole number');
    const duration = Math.min(600, Math.max(0, (body.p_final_duration as number | null) ?? (before.duration as number | null) ?? 0));
    if (row.duration !== duration) return fail('the saved duration differs from the payload (after the 0..600 clamp)');
    if (body.p_next_action === null || !isDeepStrictEqual(row.next_action_signal, body.p_next_action)) return fail('the saved next action differs from the payload');
    const pairs: [string, string][] = [['p_reason', 'status_reason'], ['p_total_words', 'total_words'], ['p_clarity_score', 'clarity_score'], ['p_wpm', 'wpm'],
        ['p_filler_counts', 'filler_counts'], ['p_pause_metrics', 'pause_metrics'], ['p_final_transcript', 'transcript']];
    for (const [arg, column] of pairs) {
        if (!isDeepStrictEqual(row[column], body[arg] ?? before[column])) return fail(`the saved ${column} differs from the payload`);
    }
    if (row.filler_counts === null || row.transcript_state !== 'available' || typeof row.transcript !== 'string' || !row.transcript.trim()) {
        return fail('the saved take has no filler counts or no retained transcript');
    }
    return { status: 'PASS', detail: 'Retry Save saved the Start session once, with the exact completion payload and its key and lease kept' };
}

/** `review-reopen`: the take reopened from Analytics shows the saved transcript, before and after a reload (digests only). */
export function reviewReopenVerdict(savedDigest: string | null, opened: boolean, before: string | null, after: string | null): Verdict {
    if (savedDigest === null) return { status: 'HOLD', detail: 'the saved transcript was not read, so the reopened review cannot be compared' };
    if (!opened) return { status: 'FAIL', detail: 'the saved take could not be opened from Analytics' };
    if (before !== savedDigest) return { status: 'FAIL', detail: 'the reopened review does not show the saved transcript' };
    if (after !== savedDigest) return { status: 'FAIL', detail: 'after a reload the review does not show the saved transcript' };
    return { status: 'PASS', detail: 'the take reopened from Analytics shows the saved transcript, before and after a reload' };
}

/** What one reopen read: the transcript digests and the detail route's session id, before and after the reload. */
export type ReopenRead = { opened: boolean; before: string | null; after: string | null; routeBefore: string | null; routeAfter: string | null };
export const NOT_REOPENED: ReopenRead = Object.freeze({ opened: false, before: null, after: null, routeBefore: null, routeAfter: null });
const DETAIL_ROUTE = /^\/progress\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
/** The session id in the saved-session detail route (`/progress/:sessionId`, AnalyticsDashboard's Open link), or null. */
export function detailRouteSessionId(url: string): string | null {
    try { return DETAIL_ROUTE.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? null; } catch { return null; }
}
/**
 * Sam, Dec 15: both J4.b takes speak the same fixture, so equal transcripts cannot show WHICH take opened. A reopen that otherwise
 * passes is PASS only when the detail route names exactly the expected take, before and after the reload; any other id FAILs.
 */
export function routeBoundReopenVerdict(id: string | null, read: Pick<ReopenRead, 'routeBefore' | 'routeAfter'>, reopen: Verdict): Verdict {
    if (reopen.status !== 'PASS') return reopen;
    if (id === null) return { status: 'HOLD', detail: 'no take id was bound, so the opened route cannot be compared' };
    const want = id.toLowerCase();
    if (read.routeBefore !== want) return { status: 'FAIL', detail: 'the opened detail route names a different session than the take opened' };
    if (read.routeAfter !== want) return { status: 'FAIL', detail: 'after a reload the detail route names a different session than the take opened' };
    return reopen;
}

/**
 * J4.b (Sam, Dec 15): the ORIGINAL Retry Save take must reopen from Analytics too, not only the repeat take. Judged on its own
 * row, so a run where only the repeat reopens can never pass it. The two takes must be different saved ids: the Retry Save take
 * reopening as the repeat take's id would prove nothing about the take the Retry saved.
 */
export function retrySaveReopenVerdict(o: { savedId: string | null; nextId: string | null; savedDigest: string | null }
    & ReopenRead): Verdict {
    if (o.savedId === null) return { status: 'HOLD', detail: 'no Retry Save take id was bound, so it cannot be reopened' };
    if (o.nextId !== null && o.savedId === o.nextId) return { status: 'FAIL', detail: 'the Retry Save take and the repeat take have the same id' };
    const v = routeBoundReopenVerdict(o.savedId, o, reviewReopenVerdict(o.savedDigest, o.opened, o.before, o.after));
    return v.status === 'PASS' ? { status: 'PASS', detail: 'the Retry Save take reopened from Analytics shows its saved transcript, before and after a reload' } : v;
}

/** What the next take's start showed: the saved take's route and its Practice action, then the Start presses around it. */
export type NextTakeOrigin = { route: string | null; practiceEnabled: boolean; sessionOpened: boolean; pressesBefore: number; pressesAfter: number };
/**
 * J4.b (Sam, Dec 20): the next take must come from the saved Retry take's own enabled Practice action, and be the journey's
 * second and last Start press. A saved next take without that witness is a HOLD, never a PASS; a take that did not save as it
 * should keeps its own verdict.
 */
export function nextTakeOriginVerdict(savedId: string | null, o: NextTakeOrigin, take: Verdict): Verdict {
    if (take.status !== 'PASS') return take;
    if (savedId === null || o.route !== savedId || !o.practiceEnabled || !o.sessionOpened) {
        return { status: 'HOLD', detail: 'the next take was not shown to start from the saved Retry take\'s own Practice action' };
    }
    if (o.pressesBefore !== 1 || o.pressesAfter !== 2) return { status: 'HOLD', detail: 'the two takes were not shown to be exactly one Start press each' };
    return take;
}

export const transcriptDigest = (text: string): string => sha256(text.trim());
/** The digest of a saved transcript, or null when none was read or it is blank: blank text is never reopen evidence. */
export const savedTranscriptDigest = (text: unknown): string | null =>
    typeof text === 'string' && text.trim() ? transcriptDigest(text) : null;

/**
 * #9 (J4.a, Sam 16 Dec) — THE TAKE THE READBACK BINDS IS THE ONE TAKE THE DATABASE SAVED.
 *
 * No telemetry field carries the database session id, so this is corroboration under a PROVEN one-Start/one-saved-take
 * constraint, never an id join. Every part is required:
 *  - exactly one eligible Start press across `mic-download` (a cold model's one press downloads AND starts) and `mic-start`,
 *    and, by the final parity count, no other Start control pressed at all (a late extra Start rules the take out);
 *  - the parity tap's one take wrote only the dropped session, with no stray save;
 *  - every completion post, the dropped one and at least one Retry, named the dropped session;
 *  - the owner holds exactly that one session row;
 *  - exactly one canary `session_started`, of ANY shape, was sent from the take's Start to the end of the run, and that one
 *    carries its full identity (a malformed extra Start is ambiguous, a malformed sole Start is no take).
 * The result is the take, or a closed reason the readback plan records as a named missing binding (so the leg HOLDs).
 */
export type J4aTakeMiss = 'no_take' | 'ambiguous_take' | 'db_take_mismatch';
export type J4aRetrySaveTake = { take: { attemptId: string; journeyId: string } } | { reason: J4aTakeMiss };
export interface J4aTakeEvidence {
    events: readonly { event: string; journeyId?: string; attemptId?: string; trafficType?: string }[];
    fromIndex: number;
    toIndex: number;
    /** The parity tap's FINAL per-control Start press counts. */
    presses: Readonly<Record<string, number>>;
    /** The parity tap's per-press saved ids (`HarnessParityTap.takeBindings()`), read at the end. */
    takeBindings: { takes: readonly { control: string; ids: readonly string[] }[]; stray: readonly string[] };
    completionSessionIds: readonly (string | null)[];
    droppedSessionId: string | null;
    ownerSessionIds: readonly string[] | null;
}
const ELIGIBLE_TAKE_STARTS: readonly string[] = ['mic-download', 'mic-start'];

export function j4aRetrySaveTake(e: J4aTakeEvidence): J4aRetrySaveTake {
    const count = (control: string) => (Number.isInteger(e.presses[control]) ? e.presses[control] : 0);
    const eligible = ELIGIBLE_TAKE_STARTS.reduce((n, c) => n + count(c), 0);
    const others = Object.keys(e.presses).filter((c) => !ELIGIBLE_TAKE_STARTS.includes(c)).reduce((n, c) => n + count(c), 0);
    if (eligible > 1 || others > 0) return { reason: 'ambiguous_take' };
    if (eligible === 0) return { reason: 'no_take' };
    // Count EVERY canary Start in the window first; identity is required of the sole one afterwards. Filtering malformed
    // Starts out before counting would let a second, id-less Start hide behind the valid one (Sam's #2224 review).
    const sent = e.events.slice(Math.max(0, e.fromIndex), Math.max(0, e.toIndex))
        .filter((x) => x.event === 'session_started' && x.trafficType === 'canary');
    if (sent.length > 1) return { reason: 'ambiguous_take' };
    if (sent.length === 0) return { reason: 'no_take' };
    const sole = sent[0];
    if (typeof sole.journeyId !== 'string' || sole.journeyId === '' || typeof sole.attemptId !== 'string' || sole.attemptId === '') {
        return { reason: 'no_take' };
    }
    const id = e.droppedSessionId;
    const one = e.takeBindings.takes;
    const dbProven = typeof id === 'string' && id !== ''
        && one.length === 1 && ELIGIBLE_TAKE_STARTS.includes(one[0].control) && one[0].ids.length === 1 && one[0].ids[0] === id
        && e.takeBindings.stray.length === 0
        && e.completionSessionIds.length >= 2 && e.completionSessionIds.every((s) => s === id)
        && e.ownerSessionIds !== null && e.ownerSessionIds.length === 1 && e.ownerSessionIds[0] === id;
    if (!dbProven) return { reason: 'db_take_mismatch' };
    return { take: { attemptId: sole.attemptId, journeyId: sole.journeyId } };
}

/**
 * J4.a: what the browser was seen sending after the Retry Save click. `this_take` only when a receipt's SUBJECT and its boot are
 * those of the one take started since `takeFrom`; a receipt for another take, or with no single identified take to compare, is only
 * `family_only` (Sam, 20 Dec). An observation for the run's notes, never a verdict: the independent readback alone decides.
 * With `expectedPath` (Sam V2 review, 20 Dec), `this_take` also needs that closed `receipt_path`: a receipt for this take on another
 * path is `this_take_other_path`, so the bounded wait keeps watching for the expected path instead of ending on any same-take receipt.
 */
export type RetryReceiptSighting = 'this_take' | 'this_take_other_path' | 'family_only' | 'not_seen';
type SightedEvent = {
    event: string; journeyId?: string; attemptId?: string; bootId?: string; subjectJourneyId?: string; subjectAttemptId?: string; receiptPath?: string;
};
export function retryReceiptSighting(events: readonly SightedEvent[], takeFrom: number, retryFrom: number, expectedPath?: string): RetryReceiptSighting {
    const receipts = events.slice(Math.max(0, retryFrom)).filter((e) => e.event === 'model_attribution_receipt');
    if (receipts.length === 0) return 'not_seen';
    const starts = events.slice(Math.max(0, takeFrom)).filter((e) => e.event === 'session_started');
    const take = starts.length === 1 ? starts[0] : null;
    if (!take?.journeyId || !take.attemptId || !take.bootId) return 'family_only';
    const mine = receipts.filter((r) => r.subjectAttemptId === take.attemptId && r.subjectJourneyId === take.journeyId && r.bootId === take.bootId);
    if (mine.length === 0) return 'family_only';
    if (expectedPath === undefined) return 'this_take';
    return mine.some((r) => r.receiptPath === expectedPath) ? 'this_take' : 'this_take_other_path';
}

/**
 * J4.a diagnostic (#2262, runs 50678081753 and 50687470855): the browser sent a `retry_full_save` receipt naming the take, yet
 * the readback, which selects by the ENVELOPE `journey_id`, received none. Which envelope journey did the receipts naming this
 * take go out under? `same-journey` (all under the take's journey), `other-journey` (all under another), `mixed`, `none` (no
 * receipt names the take) or `take-unidentified`. Closed words only; never a verdict.
 */
// Sam (6cd2a664): a receipt whose envelope names no journey is `envelope-unknown`, never inferred to be another journey.
export const RECEIPT_ENVELOPE_JOURNEYS = Object.freeze(['same-journey', 'other-journey', 'mixed', 'envelope-unknown', 'none', 'take-unidentified'] as const);
export function retryReceiptEnvelopeJourney(events: readonly SightedEvent[], takeFrom: number, retryFrom: number): typeof RECEIPT_ENVELOPE_JOURNEYS[number] {
    const starts = events.slice(Math.max(0, takeFrom)).filter((e) => e.event === 'session_started');
    const take = starts.length === 1 ? starts[0] : null;
    if (!take?.journeyId || !take.attemptId || !take.bootId) return 'take-unidentified';
    const mine = events.slice(Math.max(0, retryFrom)).filter((r) => r.event === 'model_attribution_receipt'
        && r.subjectAttemptId === take.attemptId && r.subjectJourneyId === take.journeyId && r.bootId === take.bootId);
    if (mine.length === 0) return 'none';
    if (mine.some((r) => typeof r.journeyId !== 'string' || r.journeyId.trim() === '')) return 'envelope-unknown';
    const same = mine.filter((r) => r.journeyId === take.journeyId).length;
    return same === mine.length ? 'same-journey' : same === 0 ? 'other-journey' : 'mixed';
}

/**
 * J4.a diagnostic (Sam, 20 Dec; PO 12-20 "every finding a measurable result"): the receipts naming the ONE take started since
 * `takeFrom`, counted by their closed `receipt_path` (`first_try`, `retry_attribution`, `retry_full_save`, anything else
 * `other`), plus receipts naming another take. One closed string for the receipt's meta; `take-unidentified` when no single
 * identified take was started. Observation only: never a verdict, and the independent readback alone still decides. A SNAPSHOT
 * of what the browser had sent when the bounded wait ended (Sam V2 review): not proof that no later receipt or path followed.
 */
export const RECEIPT_PATHS = Object.freeze(['first_try', 'retry_attribution', 'retry_full_save'] as const);
export function retryReceiptPathCounts(events: readonly SightedEvent[], takeFrom: number): string {
    const since = events.slice(Math.max(0, takeFrom));
    const starts = since.filter((e) => e.event === 'session_started');
    const take = starts.length === 1 ? starts[0] : null;
    if (!take?.journeyId || !take.attemptId || !take.bootId) return 'take-unidentified';
    const counts: Record<string, number> = { first_try: 0, retry_attribution: 0, retry_full_save: 0, other: 0, other_take: 0 };
    for (const r of since.filter((e) => e.event === 'model_attribution_receipt')) {
        const mine = r.subjectAttemptId === take.attemptId && r.subjectJourneyId === take.journeyId && r.bootId === take.bootId;
        if (!mine) counts.other_take += 1;
        else counts[(RECEIPT_PATHS as readonly string[]).includes(r.receiptPath ?? '') ? r.receiptPath as string : 'other'] += 1;
    }
    return Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(',');
}

/** Waits, bounded, until `read` says `this_take`; otherwise returns the last sighting. Never throws and never sends anything. */
export async function awaitRetryReceipt(
    page: { waitForTimeout(ms: number): Promise<void>; isClosed(): boolean }, read: () => RetryReceiptSighting, timeoutMs = 8_000, pollMs = 100,
): Promise<RetryReceiptSighting> {
    for (let waited = 0; read() !== 'this_take' && waited < timeoutMs && !page.isClosed(); waited += pollMs) {
        try { await page.waitForTimeout(pollMs); } catch { break; }
    }
    return read();
}

// ---------------------------------------------------------------------------------------------------------------------------
// Nightly audit Dec 23 (#8, #36, #7): what the person SEES equals what was SAVED. Pure, shared by J4, J5.c, J6 and J7.
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * The words of a transcript as a person reads them: lower case, every run of characters that is not a letter or a digit
 * (punctuation, apostrophes, whitespace) turned into one space. The review renders the saved text through its own tokenizer, which separates fillers from
 * punctuation and joins tokens with single spaces (SessionOverhaulView.tsx renderedReviewText; LiveTranscript.tsx), so a raw
 * text digest would call an honest review different. This compares WORDS: a dropped, added, changed or reordered word differs.
 */
export const normalizedWords = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** SHA-256 of `normalizedWords`, or null when there is no text or no word in it (blank text is never evidence). */
export const wordSequenceDigest = (text: unknown): string | null => {
    if (typeof text !== 'string') return null;
    const words = normalizedWords(text);
    return words === '' ? null : sha256(words);
};

/** One read of a transcript surface on the page: which surface showed text (null: none did), and that text (memory only). */
export type ShownTranscript = { surface: string | null; text: string | null } | null;
/**
 * #36 / #7: the transcript the person sees right after the take (or after Retry Save) holds exactly the saved words. A saved
 * transcript that is not available, or empty, HOLDs (nothing to compare); an unreadable page HOLDs; a review with no transcript
 * surface or different words FAILs.
 */
export function shownTranscriptVerdict(o: { savedState: unknown; savedText: unknown; shown: ShownTranscript; where: string }): Verdict & { reason: string } {
    const saved = o.savedState === 'available' ? wordSequenceDigest(o.savedText) : null;
    if (saved === null) return { status: 'HOLD', reason: 'saved_unavailable', detail: `the saved transcript is not available, so ${o.where} cannot be compared` };
    if (o.shown === null) return { status: 'HOLD', reason: 'page_unreadable', detail: `${o.where} could not be read` };
    if (o.shown.surface === null) return { status: 'FAIL', reason: 'no_transcript_shown', detail: `${o.where} shows no transcript although one was saved` };
    const shown = wordSequenceDigest(o.shown.text);
    if (shown === null) return { status: 'FAIL', reason: 'blank_transcript_shown', detail: `${o.where} shows a blank transcript although one was saved` };
    if (shown !== saved) return { status: 'FAIL', reason: 'words_differ', detail: `${o.where} shows different words than the saved transcript` };
    return { status: 'PASS', reason: 'words_equal', detail: `${o.where} shows exactly the saved transcript's words` };
}

/** The approved persisted filler keys (frontend/src/contracts/fillerCounts.ts APPROVED_FILLER_KEYS), and the #38 counted keys. */
const APPROVED_FILLER_KEYS = new Set(['um', 'uh', 'ah', 'like', 'you_know', 'so', 'actually', 'oh', 'i_mean', 'basically', 'literally', 'kind_of', 'sort_of']);
// #38 (#2300, settled by PM and journey author): the counted fillers are exactly um, uh, ah and you_know; the other nine
// approved keys are discourse and never count.
export const HEADLINE_FILLER_KEYS = Object.freeze(['um', 'uh', 'ah', 'you_know'] as const);
/**
 * The saved take's filler headline as the saved detail shows it since #2300 (PR-A): the sum of `um`, `uh`, `ah` and `you_know` from a VALID
 * flat persisted map (#38). Missing, malformed, legacy (nested `{ count }` values, display-cased keys such as "You Know", a
 * `total`), total-only or unapproved maps, and a take with no saved words, are `unavailable` — the whole map, never a partial sum
 * and never a 0. A valid map whose counted sum is 0 (`{}`, discourse only) is `zero` (shown as "Not enough data", never a
 * fabricated 0). Only `measured` carries a number.
 */
export type FillerHeadline = { kind: 'measured'; value: number } | { kind: 'zero' } | { kind: 'unavailable' };
export function savedFillerHeadline(fillerCounts: unknown, totalWords: unknown): FillerHeadline {
    if (fillerCounts === null || typeof fillerCounts !== 'object' || Array.isArray(fillerCounts)) return { kind: 'unavailable' };
    const entries = Object.entries(fillerCounts as Record<string, unknown>);
    if (entries.some(([k, v]) => !APPROVED_FILLER_KEYS.has(k) || !Number.isSafeInteger(v) || (v as number) < 0)) return { kind: 'unavailable' };
    if (!Number.isSafeInteger(totalWords) || (totalWords as number) <= 0) return { kind: 'unavailable' };
    const value = HEADLINE_FILLER_KEYS.reduce((sum, k) => sum + (((fillerCounts as Record<string, number>)[k]) ?? 0), 0);
    return value > 0 ? { kind: 'measured', value } : { kind: 'zero' };
}

/**
 * One read of a saved-detail stat card's value (AnalyticsDashboard StatCard: the value span carries `data-evidence`
 * present|missing). null: unreadable. `absent`: no such card on the page.
 */
export type StatRead = { absent: true } | { absent: false; evidence: string | null; text: string | null } | null;
const shownNumber = (r: StatRead): number | 'missing' | 'absent' | null => {
    if (r === null) return null;
    if (r.absent === true) return 'absent';
    // harness author S2-1: `'text' in r` narrows the union in both tsconfig.live.json (strict) and tsconfig.e2e.json (not strict, where the
    // `absent` check alone does not); a read without its fields is unreadable, as before.
    if (!('text' in r)) return null;
    if (r.evidence === 'missing') return 'missing';
    if (r.evidence !== 'present' || r.text === null || r.text.trim() === '') return null;
    const n = Number(r.text.trim());
    return Number.isFinite(n) ? n : null;
};
/** A shown pace equals the saved wpm, as stored or rounded to the whole number the review prints. */
const paceMatches = (shown: number, wpm: number): boolean => shown === wpm || shown === Math.round(wpm);

/**
 * #8 (J4.b, J5.c, J6 reopen): a reopened saved take's detail shows the SAVED pace (`stat-card-speaking_pace`) and the SAVED filler
 * headline (`filler-count-value`), on every read given (before and after a reload). A mismatch, a card missing, a number shown
 * for a take with no measured headline, or "Not enough data" for a saved value FAILs. A saved take whose headline is zero or
 * unavailable must show "Not enough data" (the product's rule: never a fabricated 0); that is compared, not skipped. An unreadable
 * card, or a saved row without a pace (nothing measured to compare), HOLDs.
 */
export function savedStatsShownVerdict(o: { row: SavedRow | null; reads: readonly { pace: StatRead; fillers: StatRead }[] }): Verdict & { reason: string } {
    if (!o.row) return { status: 'HOLD', reason: 'row_unread', detail: 'the saved row was not read, so the shown numbers cannot be compared' };
    if (o.reads.length === 0) return { status: 'HOLD', reason: 'not_read', detail: 'the reopened detail was not read' };
    const wpm = typeof o.row.wpm === 'number' && Number.isFinite(o.row.wpm) ? o.row.wpm : null;
    const headline = savedFillerHeadline(o.row.filler_counts, o.row.total_words);
    let unreadable = false;
    for (const read of o.reads) {
        const pace = shownNumber(read.pace);
        const fillers = shownNumber(read.fillers);
        if (pace === 'absent' || fillers === 'absent') return { status: 'FAIL', reason: 'card_missing', detail: 'the reopened detail does not show its pace or filler card' };
        if (pace === null || fillers === null) { unreadable = true; continue; }
        if (wpm !== null && (pace === 'missing' || !paceMatches(pace, wpm))) {
            return { status: 'FAIL', reason: 'pace_differs', detail: 'the reopened detail shows a different pace than the saved wpm' };
        }
        if (wpm === null && pace !== 'missing') return { status: 'FAIL', reason: 'pace_without_saved', detail: 'the reopened detail shows a pace the saved take does not hold' };
        if (headline.kind === 'measured' && fillers !== headline.value) {
            return { status: 'FAIL', reason: 'fillers_differ', detail: 'the reopened detail shows a different filler count than the saved um/uh/ah headline' };
        }
        if (headline.kind !== 'measured' && fillers !== 'missing') {
            return { status: 'FAIL', reason: 'fillers_without_saved', detail: 'the reopened detail shows a filler number the saved take does not measure' };
        }
    }
    if (unreadable) return { status: 'HOLD', reason: 'card_unreadable', detail: 'a reopened stat card could not be read' };
    if (wpm === null) return { status: 'HOLD', reason: 'nothing_measured', detail: 'the saved take holds no pace, so the shown numbers prove nothing' };
    const fillers = headline.kind === 'measured' ? 'the saved um/uh/ah filler headline' : `"Not enough data" for its ${headline.kind} filler headline`;
    return { status: 'PASS', reason: 'equal', detail: `the reopened detail shows the saved pace and ${fillers} on ${o.reads.length} read(s)` };
}

/** One read of the after-take review's ThisRunCard row (`this-run-card-words` / `this-run-card-pace`). null: unreadable. */
export type CardRowRead = { absent: true } | { absent: false; text: string } | null;
/**
 * #8 (J5.c successor, J6 first browser): the review right after Stop shows the SAVED words (`total_words`) and pace
 * (`Math.round(wpm)`, as ThisRunCard prints it). A row omitted while the saved take holds a value, or a different number, FAILs
 * (the PO's 135 → 121 words / 92 → 81 wpm). Unreadable rows, or a saved take without words or wpm, HOLD.
 */
export function reviewShownValuesVerdict(o: { row: SavedRow | null; words: CardRowRead; pace: CardRowRead }): Verdict & { reason: string } {
    if (!o.row) return { status: 'HOLD', reason: 'row_unread', detail: 'the saved row was not read, so the review cannot be compared' };
    const totalWords = Number.isSafeInteger(o.row.total_words) && (o.row.total_words as number) > 0 ? o.row.total_words as number : null;
    const wpm = typeof o.row.wpm === 'number' && Number.isFinite(o.row.wpm) ? o.row.wpm : null;
    if (totalWords === null || wpm === null) return { status: 'HOLD', reason: 'nothing_saved', detail: 'the saved take holds no word count or no wpm to compare' };
    if (o.words === null || o.pace === null) return { status: 'HOLD', reason: 'review_unreadable', detail: 'the review\'s words or pace could not be read' };
    if (o.words.absent === true || o.pace.absent === true) return { status: 'FAIL', reason: 'value_omitted', detail: 'the review omits its words or pace although the saved take holds them' };
    // harness author S2-1: narrowed with `in` so both tsconfigs type-check; a read without its text is unreadable.
    if (!('text' in o.words) || !('text' in o.pace) || typeof o.words.text !== 'string' || typeof o.pace.text !== 'string') {
        return { status: 'HOLD', reason: 'review_unreadable', detail: 'the review\'s words or pace could not be read' };
    }
    const words = Number(o.words.text.trim());
    const pace = Number(o.pace.text.trim());
    if (!Number.isFinite(words) || !Number.isFinite(pace)) return { status: 'HOLD', reason: 'review_unreadable', detail: 'the review\'s words or pace is not a number' };
    if (words !== totalWords) return { status: 'FAIL', reason: 'words_differ', detail: 'the review shows a different word count than the saved take' };
    if (pace !== Math.round(wpm)) return { status: 'FAIL', reason: 'pace_differs', detail: 'the review shows a different pace than the saved take' };
    return { status: 'PASS', reason: 'equal', detail: 'the review right after Stop shows the saved word count and pace' };
}

/**
 * Runs IN THE PAGE (passed as is to `page.evaluate`; it uses nothing outside itself): the after-take review's transcript and the
 * surface that showed it. The saved review renders `review-transcript` (SessionAfterState.tsx, LiveTranscript tokens); a take
 * whose transcript is not saved shows its local text in `local-review-transcript` (SessionOverhaulView.tsx). The text stays in
 * test memory and is reduced to a word digest at once; it never reaches a receipt.
 */
export function shownReviewTranscriptInPage(): { surface: string | null; text: string | null } {
    const review = document.querySelector('[data-testid="review-transcript"]');
    if (review && (review.textContent ?? '').trim() !== '') return { surface: 'review-transcript', text: review.textContent };
    const local = document.querySelector('[data-testid="local-review-transcript"] p:last-of-type');
    if (local && (local.textContent ?? '').trim() !== '') return { surface: 'local-review-transcript', text: local.textContent };
    return { surface: null, text: null };
}

/**
 * Runs IN THE PAGE: the saved detail's pace and filler stat cards (AnalyticsDashboard StatCard testIds `stat-card-speaking_pace`
 * and `filler-count-value`; the value span carries `data-evidence`). Scoped to the stat card's value span, so the filler
 * breakdown card's own `filler-count-value` span is never read as the headline.
 */
export function savedStatCardsInPage(): { pace: StatRead; fillers: StatRead } {
    const card = (id: string): StatRead => {
        const value = document.querySelector(`[data-testid="${id}"] [data-evidence]`);
        if (value) return { absent: false, evidence: value.getAttribute('data-evidence'), text: (value.textContent ?? '').trim() };
        return document.querySelector(`[data-testid="${id}"]`) ? { absent: false, evidence: null, text: null } : { absent: true };
    };
    return { pace: card('stat-card-speaking_pace'), fillers: card('filler-count-value') };
}

/** Runs IN THE PAGE: the after-take review's ThisRunCard words and pace rows (absent when the card omits them). */
export function reviewCardRowsInPage(): { words: CardRowRead; pace: CardRowRead } {
    const row = (id: string): CardRowRead => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        return el ? { absent: false, text: (el.textContent ?? '').trim() } : { absent: true };
    };
    return { words: row('this-run-card-words'), pace: row('this-run-card-pace') };
}
