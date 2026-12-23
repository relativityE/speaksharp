/**
 * J3.b evidence-only diagnostic (Sam, Dec 20, after two non-qualifying `session_interrupted_repeat` reads on cef9b755).
 *
 * The readback HOLDs when no `ai_coaching_lifecycle` `stage=requested` row names the interrupted take as its
 * `origin_attempt_id` (completenessGate.ts, "R — one request under origin A"). This observes, from the run's OWN analytics
 * tap and coaching-request tap, what the page actually emitted for that take, so the next run can say which of these it is:
 * no request observed, a request bound to another take, a request with no origin, or a correctly bound request the readback
 * still does not qualify. It never changes a verdict, the readback, or attribution acceptance, and it asserts nothing about
 * emission or delivery: an unobserved row is `none-observed`, never "not emitted".
 *
 * Window (Sam correction 1): from the take's own `session_started` to the end of the tap, through the Repeat press and any
 * late flush, never from the save (a request can precede the saved event or its delivery). Producer order (`producer_ts`)
 * is reported apart from observation order (the tap index, i.e. flush/arrival), and a window the tap could not fully read
 * is `window-unproven`.
 *
 * Closed words and bounded counts only: no ids, content or timestamps reach the receipt.
 */

export const INTERRUPTED_COACHING_ORIGINS = Object.freeze([
    'own-take', 'other-take', 'no-origin', 'mixed', 'none-observed', 'take-unidentified', 'window-unproven',
] as const);
export type InterruptedCoachingOrigin = typeof INTERRUPTED_COACHING_ORIGINS[number];

/** Producer order of the OWN-take request against the take's `session_saved` (Sam correction 1). */
export const INTERRUPTED_COACHING_PRODUCER_ORDER = Object.freeze([
    'before-save', 'after-save', 'producer-time-missing', 'not-applicable',
] as const);
export type InterruptedCoachingProducerOrder = typeof INTERRUPTED_COACHING_PRODUCER_ORDER[number];

/** The coaching endpoint POSTs the browser was SEEN to send after the take started (Sam correction 2: not delivery proof). */
export const INTERRUPTED_COACHING_HTTP = Object.freeze([
    'http-observed-own', 'http-observed-other', 'http-observed-mixed', 'http-not-observed', 'unreadable',
] as const);
export type InterruptedCoachingHttp = typeof INTERRUPTED_COACHING_HTTP[number];

/**
 * Sam (Dec 20, from run 2's receipt: repeat prompt binding PASS, both pairs saved, exact repeat card match): correlate the
 * exact-session ANSWERED coaching exchange with the observed lifecycle, by request id, in memory. A row with the right origin
 * but a different request is a decoy, never a match.
 */
export const INTERRUPTED_COACHING_REQUEST_CORRELATION = Object.freeze([
    'own-origin-same-request', 'own-origin-other-request', 'request-under-other-origin', 'request-under-blank-origin',
    'request-ambiguous', 'request-not-observed', 'no-answered-exchange', 'answered-unreadable', 'not-applicable',
] as const);
export type InterruptedCoachingRequestCorrelation = typeof INTERRUPTED_COACHING_REQUEST_CORRELATION[number];

/** Sam: an own-origin row under the take's own journey vs a different ambient journey (the readback selects by envelope). */
export const INTERRUPTED_COACHING_JOURNEY = Object.freeze(['take-journey', 'other-journey', 'mixed', 'journey-missing', 'not-applicable'] as const);
export type InterruptedCoachingJourney = typeof INTERRUPTED_COACHING_JOURNEY[number];

const COUNT_CAP = 20;
const cap = (n: number) => Math.min(n, COUNT_CAP);

export interface OriginTapEvent {
    readonly event: string;
    readonly journeyId?: string;
    readonly attemptId?: string;
    readonly diagnosticRequestId?: string;
    readonly bootId?: string;
    readonly releaseSha?: string;
    readonly trafficType?: string;
    readonly stage?: string;
    readonly originAttemptId?: string;
    readonly originBootId?: string;
    readonly producerTs?: number;
}

export interface InterruptedCoachingObservation {
    readonly origin: InterruptedCoachingOrigin;
    /** Bounded counts of in-scope `requested` rows (this boot and release, inside the window) by origin relation. */
    readonly counts: { readonly own: number; readonly other: number; readonly blank: number; readonly outOfScope: number };
    readonly producerOrder: InterruptedCoachingProducerOrder;
    /** Own-take `requested` rows observed only after the window's last index at the take's save, i.e. flushed late. */
    readonly ownObservedAfterSave: number;
    readonly http: InterruptedCoachingHttp;
    readonly requestCorrelation: InterruptedCoachingRequestCorrelation;
    readonly ownOriginJourney: InterruptedCoachingJourney;
}

const nonBlank = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/**
 * @param events the whole analytics tap, in observation order
 * @param takeWindow the repeat take's own BOUNDED window [open, close) (Sam, 6cd2a664): its one canary Start must be found
 *   inside it, so a later take's Start can never stand in for it. Observation continues past `close` (late flushes).
 * @param captureComplete false when the tap could not read every analytics body (undecodable or blind): window-unproven
 * @param sent the coaching tap's send log from the same window start (null when it cannot be read)
 * @param answered request ids of the exact-session ANSWERED coaching exchanges (2xx), null when unreadable; [] when none
 */
export function interruptedCoachingRequestOrigin(
    events: readonly OriginTapEvent[],
    takeWindow: readonly [number, number] | null,
    captureComplete: boolean,
    sent: readonly { readonly attemptId: string | null }[] | null,
    answered: readonly (string | null)[] | null = null,
): InterruptedCoachingObservation {
    const empty = { own: 0, other: 0, blank: 0, outOfScope: 0 };
    const http = httpWord(sent, null);
    const na = { requestCorrelation: 'not-applicable', ownOriginJourney: 'not-applicable' } as const;
    const [open, close] = takeWindow ?? [NaN, NaN];
    if (takeWindow === null || !Number.isInteger(open) || !Number.isInteger(close) || open < 0 || close < open || close > events.length) {
        return { origin: 'window-unproven', counts: empty, producerOrder: 'not-applicable', ownObservedAfterSave: 0, http, ...na };
    }
    const starts = events.slice(open, close).filter((e) => e.event === 'session_started' && e.trafficType === 'canary');
    // More than one canary Start inside the take's own window is ambiguous: unproven, never the first one by precedence.
    if (starts.length > 1) return { origin: 'window-unproven', counts: empty, producerOrder: 'not-applicable', ownObservedAfterSave: 0, http, ...na };
    const windowed = events.slice(open);
    const start = starts[0];
    if (!start || !nonBlank(start.attemptId) || !nonBlank(start.bootId) || !nonBlank(start.releaseSha)) {
        return { origin: 'take-unidentified', counts: empty, producerOrder: 'not-applicable', ownObservedAfterSave: 0, http, ...na };
    }
    const take = start.attemptId;
    const takeHttp = httpWord(sent, take);
    if (!captureComplete) {
        return { origin: 'window-unproven', counts: empty, producerOrder: 'not-applicable', ownObservedAfterSave: 0, http: takeHttp, ...na };
    }
    const requested = windowed.filter((e) => e.event === 'ai_coaching_lifecycle' && e.stage === 'requested');
    // In scope: the take's traffic class, boot and release (Sam, 6cd2a664). Anything else is counted apart, never own/other.
    const inScope = requested.filter((e) => e.trafficType === 'canary' && e.bootId === start.bootId && e.releaseSha === start.releaseSha);
    const own = inScope.filter((e) => e.originAttemptId === take);
    const blank = inScope.filter((e) => !nonBlank(e.originAttemptId));
    const other = inScope.filter((e) => nonBlank(e.originAttemptId) && e.originAttemptId !== take);
    const counts = { own: cap(own.length), other: cap(other.length), blank: cap(blank.length), outOfScope: cap(requested.length - inScope.length) };
    const kinds = [own, other, blank].filter((list) => list.length > 0).length;
    // Sam correction 3: conflicting evidence is its own state, never resolved by precedence.
    const origin: InterruptedCoachingOrigin = kinds === 0 ? 'none-observed' : kinds > 1 ? 'mixed'
        : own.length > 0 ? 'own-take' : other.length > 0 ? 'other-take' : 'no-origin';

    const savedIndex = windowed.findIndex((e) => e.event === 'session_saved' && e.attemptId === take);
    const saved = savedIndex >= 0 ? windowed[savedIndex] : null;
    let producerOrder: InterruptedCoachingProducerOrder = 'not-applicable';
    if (own.length > 0) {
        const times = own.map((e) => e.producerTs);
        const savedAt = saved?.producerTs;
        producerOrder = !saved || typeof savedAt !== 'number' || !Number.isFinite(savedAt) || times.some((t) => typeof t !== 'number' || !Number.isFinite(t))
            ? 'producer-time-missing'
            : Math.min(...(times as number[])) <= savedAt ? 'before-save' : 'after-save';
    }
    const ownObservedAfterSave = savedIndex < 0 ? 0 : cap(own.filter((e) => windowed.indexOf(e) > savedIndex).length);
    return {
        origin, counts, producerOrder, ownObservedAfterSave, http: takeHttp,
        requestCorrelation: correlate(answered, own, other, blank),
        ownOriginJourney: journeyWord(own, start.journeyId),
    };
}

function correlate(
    answered: readonly (string | null)[] | null,
    own: readonly OriginTapEvent[], other: readonly OriginTapEvent[], blank: readonly OriginTapEvent[],
): InterruptedCoachingRequestCorrelation {
    if (answered === null || !Array.isArray(answered)) return 'answered-unreadable';
    if (answered.length === 0) return 'no-answered-exchange';
    if (answered.some((id) => !nonBlank(id))) return 'answered-unreadable';
    const ids = new Set(answered as string[]);
    const hit = (rows: readonly OriginTapEvent[]) => rows.some((r) => nonBlank(r.diagnosticRequestId) && ids.has(r.diagnosticRequestId));
    const where = [hit(own) ? 'own' : null, hit(other) ? 'other' : null, hit(blank) ? 'blank' : null].filter(Boolean);
    if (where.length > 1) return 'request-ambiguous';
    if (where[0] === 'own') return 'own-origin-same-request';
    if (where[0] === 'other') return 'request-under-other-origin';
    if (where[0] === 'blank') return 'request-under-blank-origin';
    // The answered request appears on no in-scope row. An own-origin row naming a DIFFERENT request is a decoy, not a match.
    return own.length > 0 ? 'own-origin-other-request' : 'request-not-observed';
}

function journeyWord(own: readonly OriginTapEvent[], takeJourney: string | undefined): InterruptedCoachingJourney {
    if (own.length === 0) return 'not-applicable';
    if (!nonBlank(takeJourney) || own.some((r) => !nonBlank(r.journeyId))) return 'journey-missing';
    const same = own.filter((r) => r.journeyId === takeJourney).length;
    return same === own.length ? 'take-journey' : same === 0 ? 'other-journey' : 'mixed';
}

function httpWord(sent: readonly { readonly attemptId: string | null }[] | null, take: string | null): InterruptedCoachingHttp {
    if (sent === null || !Array.isArray(sent)) return 'unreadable';
    if (sent.length === 0) return 'http-not-observed';
    if (take === null) return 'unreadable';
    const own = sent.filter((s) => s?.attemptId === take).length;
    const other = sent.length - own;
    return own > 0 && other > 0 ? 'http-observed-mixed' : own > 0 ? 'http-observed-own' : 'http-observed-other';
}
