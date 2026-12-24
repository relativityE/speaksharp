/**
 * Nightly audit Dec 23, finding #14 (missing Focus telemetry), on PR-B (#2302, which sends the event).
 *
 * #14 is ONE event per take, not one receipt per point: the app sends one `focus_points_decided` event for each take, carrying
 * every point's result in point order, the engine that decided them (`decided_by`) and the fallback reason (`fallback_reason`).
 * With no words to judge it sends decided_by 'none', fallback_reason 'no_words', points_decided 0 and an empty point_verdicts.
 *
 * Every field name and value below is read from #2302 (head 41375d94; main ff66ca57 since it merged), not assumed:
 *  - frontend/src/services/telemetryAllowlist.ts:463-468 — the event's schema: decided_by ∈ meaning|keyword|none, fallback_reason ∈
 *    none|feature_off|not_ready|timeout|error|no_result|no_words|unknown, points_decided int 0..100, point_verdicts enum[] of
 *    covered|partial|missing (≤ 100);
 *  - frontend/src/services/telemetry/focusMeaningTelemetry.ts:32-50 — the emitter: 'meaning' with 'none' when the meaning model
 *    (engine 'nli') decided; 'keyword' with the matcher's reason, 'feature_off' when the meaning feature is off, 'unknown' only
 *    when keywords decided and nothing said why; point_verdicts = the saved coverage statuses, in order; the zero-word event;
 *  - frontend/src/services/objective/objectiveCoverage.ts:122 — the matcher's reasons (not_ready|timeout|error|no_result) and
 *    :149-169 — 'nli' never carries a reason, 'keyword' always does;
 *  - frontend/src/services/SpeechRuntimeController.ts:7655-7658 — sent once per take, from the saved result (objResult.coverage,
 *    in brief order), after a successful finalize, only while the take still owns the shared rail;
 *  - SpeechRuntimeController.ts:7634 + :7657 — the zero-word form is sent ONLY when the meaning engine decided:
 *    `nothingToJudge: objResult.engine === 'nli' && nothingToJudge`. 'nli' is the coverage engine's internal id
 *    (objectiveCoverage.ts:113 CoverageEngine); the event never carries it: focusMeaningTelemetry.ts:45 maps it to decided_by
 *    'meaning'. With the model not ready, or the feature off, a take with no words sends decided_by 'keyword', its reason
 *    (not_ready | feature_off | …) and every point 'missing', and nothing in it says there were no words (SILENT_TAKE_LIMITATION).
 *  - frontend/src/services/objective/objectiveCoverage.ts:86-89 + backend migration 20261127210000:63-72 — what is saved per point:
 *    covered → verdict 'detected' + coverage 'covered'; partial → 'detected' + 'partial'; missing → 'not_detected' (coverage null).
 *
 * The take is bound by its telemetry attempt, not by the saved session UUID: no telemetry event carries the database session id
 * (journeyIdentity.ts: it was removed from the analytics payload as re-identifying). The journey binds the take's attempt
 * (`takeStartedAfter`, the take's own canary `session_started`) to its saved id through the take's window and its monitor-bound
 * save (row 'Focus first take saved row is this take'); this verdict requires the event's attempt to be that attempt.
 *
 * Pure: imports nothing, so rwtJourney.ts (the journey author's) can import `focusDecidedFieldsOf` for its tap without a cycle.
 * Fail closed: unread or hidden evidence is HOLD, a contradiction is FAIL, PASS only when every part is proved.
 */

export type FocusDecidedVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

export const FOCUS_DECIDED_ROW = 'Focus points decided: one ordered event for this take';

/** Field names and values, as #2302 sends them (see the header for file:line). Change them here, nowhere else. */
export const FOCUS_DECIDED_CONTRACT = Object.freeze({
    event: 'focus_points_decided',
    decidedBy: 'decided_by',
    fallbackReason: 'fallback_reason',
    pointsDecided: 'points_decided',
    /** A list of result enums whose index is the point's position (telemetryAllowlist.ts:467 `enum[]`; emitter `[...verdicts]`). */
    pointVerdicts: 'point_verdicts',
    /** decided_by when the take had no words to judge, and its reason (focusMeaningTelemetry.ts:40). */
    noWordsEngine: 'none',
    noWordsReason: 'no_words',
    /** decided_by when the on-device meaning model decided (engine 'nli'), with nothing fallen back (focusMeaningTelemetry.ts:45-46). */
    meaningEngine: 'meaning',
    meaningDecidedReason: 'none',
    keywordEngine: 'keyword',
});
/**
 * Why keywords decided a take (focusMeaningTelemetry.ts:46; objectiveCoverage.ts:122): the meaning feature is off, or the matcher
 * was not ready, timed out, threw or returned nothing usable. 'unknown' (`input.fallbackReason ?? 'unknown'`) is reached only when
 * the engine is 'keyword' and no reason came with it. On ff66ca57 that cannot happen on a working build: engine 'keyword' is made
 * only by computeObjectiveCoverageWithMatcher's `keyword(fallbackReason)` (objectiveCoverage.ts:149-153), whose every call passes
 * a reason (:154, :164, :165, :168), and finalize copies it through (finalizeObjectiveSessionOnSave.ts:131, :166). So 'unknown' means
 * the reason was lost on the way — the gap #14 is about — and it is never accepted here (FAIL 'reason_unknown').
 */
export const KEYWORD_FALLBACK_REASONS: ReadonlySet<string> = new Set(['feature_off', 'not_ready', 'timeout', 'error', 'no_result']);
/**
 * Known telemetry limitation (#14 residual, PM + journey author, Dec 24; no app change): a silent take cannot be observed from this event.
 * Its two correct forms are 'none'/'no_words'/0/[] (meaning engine) and 'keyword' + its reason + every point 'missing' (meaning
 * not ready, or the feature off), and the keyword form is the same event as a take whose words matched no point. So neither form
 * is counted as observed: both HOLD 'silent_take_not_observable', and a keyword take with every point missing HOLDs
 * 'indistinguishable_from_silent'. A contradiction in either form still FAILs.
 */
export const SILENT_TAKE_LIMITATION = 'known telemetry limitation: the app sends nothing that says a take had no words unless the meaning '
    + 'engine decided it (keyword fallback: every point missing with its reason), so this take\'s decision is not observed and not counted';
export const FOCUS_DECIDED_UNOBSERVABLE: ReadonlySet<string> = new Set(['silent_take_not_observable', 'indistinguishable_from_silent']);
/** The three results the event may carry (telemetryAllowlist.ts:467). */
export const POINT_RESULTS: ReadonlySet<string> = new Set(['covered', 'partial', 'missing']);

/** One point as saved: `objective_evidence.verdict` and its `coverage` column (migration 20261127210000). */
export interface SavedPointRow { brief_point_id: string; verdict: string; coverage?: string | null }
/**
 * A saved row → the result the event must carry for that point (objectiveCoverage.ts:86-89, migration 20261127210000:63-72):
 * detected+covered → covered, detected+partial → partial, not_detected → missing. A detected row without its coverage, an
 * 'unavailable' row or anything else has no single event result: null (the row HOLDs rather than guess).
 */
export function savedResultOf(row: { verdict: string; coverage?: string | null }): 'covered' | 'partial' | 'missing' | null {
    if (row.verdict === 'not_detected') return (row.coverage ?? null) === null ? 'missing' : null;
    if (row.verdict !== 'detected') return null;
    return row.coverage === 'covered' ? 'covered' : row.coverage === 'partial' ? 'partial' : null;
}

/** What the tap keeps of one `focus_points_decided` event: closed enums and integers only, never content. */
export interface FocusDecidedFields {
    decidedBy: string | null;
    fallbackReason: string | null;
    pointsDecided: number | null;
    /** In point order (index = position); a non-enum item reads as null. null when point_verdicts is absent or not a list. */
    pointVerdicts: (string | null)[] | null;
}

const ENUM = /^[a-z][a-z0-9_]{0,39}$/;
const enumOf = (v: unknown): string | null => (typeof v === 'string' && ENUM.test(v) ? v : null);
const intOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100 ? v : null);

/** For the tap (rwtJourney.ts readEvents, the journey author's hunk E-F14): the event's governed fields, nothing else. Bounded to 100 points. */
export function focusDecidedFieldsOf(props: Readonly<Record<string, unknown>>): FocusDecidedFields {
    const C = FOCUS_DECIDED_CONTRACT;
    const list = props[C.pointVerdicts];
    return {
        decidedBy: enumOf(props[C.decidedBy]),
        fallbackReason: enumOf(props[C.fallbackReason]),
        pointsDecided: intOf(props[C.pointsDecided]),
        pointVerdicts: Array.isArray(list) && list.length <= 100 ? list.map(enumOf) : null,
    };
}

/**
 * The saved result per point position (brief sort_order): 'covered' | 'partial' | 'missing', or null where a point has no single
 * saved row or its row maps to no event result. null overall = unmappable (no points, or a row for a point not in the brief).
 */
export function savedVerdictsByPosition(
    points: readonly { id: string; sort_order: number }[],
    evidence: readonly SavedPointRow[],
): (string | null)[] | null {
    const ordered = [...points].sort((a, b) => a.sort_order - b.sort_order);
    const ids = new Set(ordered.map((p) => p.id));
    if (ordered.length === 0 || evidence.some((r) => !ids.has(r.brief_point_id))) return null;
    return ordered.map((p) => {
        const rows = evidence.filter((r) => r.brief_point_id === p.id);
        return rows.length === 1 ? savedResultOf(rows[0]) : null;
    });
}

export interface FocusDecidedEventRead {
    event: string;
    attemptId?: string;
    journeyId?: string;
    /** Absent when the tap did not keep the event's fields (no E-F14 hunk, or a body it could not read). */
    focusDecided?: FocusDecidedFields;
}
export interface FocusDecidedInput {
    /** Every event the tap decoded (all takes): the verdict binds by attempt, so a later take's event is never this take's. */
    events: readonly FocusDecidedEventRead[];
    /** The take's own attempt and journey, from its canary session_started (takeStartedAfter); null = not bound. */
    take: { attemptId: string; journeyId: string } | null;
    /** The fixture's point count (the brief the leg typed). */
    expectedPoints: number;
    /** The saved result per point position (savedVerdictsByPosition); null = not read. */
    savedVerdicts: readonly (string | null)[] | null;
    /** Whether the take had words to judge ('none' = a zero-word take; its decision is never counted as observed). */
    words: 'spoken' | 'none';
    /** PostHog requests with a hidden body between the take's Stop and the next take's Start (could hide or duplicate the event). */
    blindInWindow: number;
}

/** #14: exactly one `focus_points_decided` for the exact take, with every point in order, its engine and its reason. */
export function focusDecidedEventVerdict(input: FocusDecidedInput): FocusDecidedVerdict {
    const C = FOCUS_DECIDED_CONTRACT;
    if (!input.take) return { status: 'HOLD', reason: 'take_unbound' };
    const all = input.events.filter((e) => e.event === C.event);
    const mine = all.filter((e) => e.attemptId === input.take!.attemptId);
    if (mine.length > 1) return { status: 'FAIL', reason: 'duplicate_for_take' };
    if (mine.length === 0) {
        if (input.blindInWindow > 0) return { status: 'HOLD', reason: 'blind_beacon' };
        return { status: 'FAIL', reason: all.length > 0 ? 'wrong_take' : 'not_sent' };
    }
    const [e] = mine;
    if (e.journeyId !== input.take.journeyId) return { status: 'FAIL', reason: 'wrong_journey' };
    const f = e.focusDecided;
    if (!f) return { status: 'HOLD', reason: 'unreadable' };
    if (f.decidedBy === null) return { status: 'FAIL', reason: 'missing_engine' };
    if (f.fallbackReason === null) return { status: 'FAIL', reason: 'missing_reason' };
    if (f.pointVerdicts === null) return { status: 'FAIL', reason: 'missing_point_list' };
    if (f.pointsDecided === null || f.pointsDecided !== f.pointVerdicts.length) return { status: 'FAIL', reason: 'points_count_mismatch' };
    const settled = (pass: FocusDecidedVerdict): FocusDecidedVerdict =>
        // One visible event with a hidden body in the window could still be a second one for this take.
        input.blindInWindow > 0 ? { status: 'HOLD', reason: 'duplicate_unproven' } : pass;

    if (input.words === 'none') {
        // journey author: accept either form, but never count a silent take as observed (SILENT_TAKE_LIMITATION). Contradictions FAIL.
        const unobservable: FocusDecidedVerdict = { status: 'HOLD', reason: 'silent_take_not_observable' };
        if (f.decidedBy === C.noWordsEngine) {
            if (f.fallbackReason !== C.noWordsReason) return { status: 'FAIL', reason: 'zero_word_reason' };
            if (f.pointVerdicts.length !== 0) return { status: 'FAIL', reason: 'zero_word_points' };
            return unobservable;
        }
        // The meaning engine with no words sends the zero-word form (SpeechRuntimeController.ts:7657), never 'meaning'.
        if (f.decidedBy === C.meaningEngine) return { status: 'FAIL', reason: 'zero_word_decided_by_meaning' };
        if (f.decidedBy !== C.keywordEngine) return { status: 'FAIL', reason: 'unknown_engine' };
        if (f.fallbackReason === C.meaningDecidedReason || f.fallbackReason === C.noWordsReason) return { status: 'FAIL', reason: 'reason_inconsistent' };
        if (!KEYWORD_FALLBACK_REASONS.has(f.fallbackReason)) return { status: 'FAIL', reason: 'reason_unknown' };
        if (f.pointVerdicts.length < input.expectedPoints) return { status: 'FAIL', reason: 'missing_point' };
        if (f.pointVerdicts.length > input.expectedPoints) return { status: 'FAIL', reason: 'extra_point' };
        if (f.pointVerdicts.some((v) => v === null || !POINT_RESULTS.has(v))) return { status: 'FAIL', reason: 'unknown_point_verdict' };
        // With no words the keyword rules can find no point: anything but 'missing' contradicts the take.
        if (f.pointVerdicts.some((v) => v !== 'missing')) return { status: 'FAIL', reason: 'zero_word_point_found' };
        const savedSilent = input.savedVerdicts;
        if (savedSilent !== null && savedSilent.length === input.expectedPoints && savedSilent.some((s) => s !== null && s !== 'missing')) {
            return { status: 'FAIL', reason: 'verdict_differs_from_saved' };
        }
        return unobservable;
    }

    if (f.decidedBy === C.noWordsEngine || f.fallbackReason === C.noWordsReason) return { status: 'FAIL', reason: 'no_words_on_spoken_take' };
    if (f.decidedBy === C.meaningEngine) {
        if (f.fallbackReason !== C.meaningDecidedReason) return { status: 'FAIL', reason: 'reason_inconsistent' };
    } else if (f.decidedBy === C.keywordEngine) {
        if (f.fallbackReason === C.meaningDecidedReason) return { status: 'FAIL', reason: 'reason_inconsistent' };
        if (!KEYWORD_FALLBACK_REASONS.has(f.fallbackReason)) return { status: 'FAIL', reason: 'reason_unknown' };
    } else {
        return { status: 'FAIL', reason: 'unknown_engine' };
    }
    if (f.pointVerdicts.length < input.expectedPoints) return { status: 'FAIL', reason: 'missing_point' };
    if (f.pointVerdicts.length > input.expectedPoints) return { status: 'FAIL', reason: 'extra_point' };
    if (f.pointVerdicts.some((v) => v === null || !POINT_RESULTS.has(v))) return { status: 'FAIL', reason: 'unknown_point_verdict' };
    const saved = input.savedVerdicts;
    if (saved === null || saved.length !== input.expectedPoints || saved.some((s) => s === null)) return { status: 'HOLD', reason: 'saved_unread' };
    const results = f.pointVerdicts as string[];
    if (results.some((r, i) => r !== saved[i])) {
        // The same results in another order (the list carries order only by index) is an order fault, not a value fault.
        const sameSet = [...results].sort().join(',') === [...(saved as string[])].sort().join(',');
        return { status: 'FAIL', reason: sameSet ? 'wrong_order' : 'verdict_differs_from_saved' };
    }
    // Keywords with every point missing is the very event a silent take sends when meaning was not ready: it says nothing about
    // whether there were words, so it is not counted as observed (SILENT_TAKE_LIMITATION). Meaning only decides a take with words.
    if (f.decidedBy === C.keywordEngine && results.every((r) => r === 'missing')) return { status: 'HOLD', reason: 'indistinguishable_from_silent' };
    return settled({ status: 'PASS', reason: f.decidedBy === C.meaningEngine ? 'decided_by_meaning' : 'decided_by_keyword' });
}

/** The receipt's words for a verdict: the known limitation is said as such, never as an unread or missing read. */
export function focusDecidedDetail(v: FocusDecidedVerdict): string {
    if (v.status === 'PASS') return 'one focus_points_decided event for this take: every point in order with its engine and reason, each equal to the saved verdict';
    if (v.status === 'HOLD' && FOCUS_DECIDED_UNOBSERVABLE.has(v.reason)) return SILENT_TAKE_LIMITATION;
    if (v.status === 'HOLD') return 'the take, its saved verdicts or the event\'s fields were not read, or a hidden PostHog body could hide or repeat it';
    return 'the take\'s focus_points_decided event is missing, repeated, for another take, or wrong in its points, order, engine or reason';
}

/** Content-free row evidence: closed enums and counts only. */
export function focusDecidedEvidence(input: FocusDecidedInput): Record<string, string | number> {
    const mine = input.take ? input.events.filter((e) => e.event === FOCUS_DECIDED_CONTRACT.event && e.attemptId === input.take!.attemptId) : [];
    const f = mine.length === 1 ? mine[0].focusDecided : undefined;
    return {
        sentForTake: mine.length,
        sentAllTakes: input.events.filter((e) => e.event === FOCUS_DECIDED_CONTRACT.event).length,
        decidedBy: f?.decidedBy ?? 'unread',
        fallbackReason: f?.fallbackReason ?? 'unread',
        pointsDecided: f?.pointsDecided ?? -1,
        pointVerdicts: f?.pointVerdicts ? f.pointVerdicts.map((v, i) => `${i}:${v ?? '?'}`).join(',') : 'unread',
        expectedPoints: input.expectedPoints,
        saved: input.savedVerdicts ? input.savedVerdicts.map((s) => s ?? '?').join(',') : 'unread',
        blindInWindow: input.blindInWindow,
    };
}
