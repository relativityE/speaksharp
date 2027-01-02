/**
 * Nightly audit Dec 23: #17 (J3 Focus delivery detail), #24/#25/#26 and #2 (J9.a Progress rows), against #2300 (PR-A, merged
 * 1dae5123). Pure: no Playwright, no I/O. (Was rwtDeliveryMarkers.draft.ts in draft-pr-a-j3.)
 *
 * #2300's markers, as rendered on main:
 *   Progress history row, per session id <id> (AnalyticsDashboard.tsx RowMetric):
 *     `session-row-pace-<id>`, `session-row-pauses-<id>`, `session-row-fillers-<id>`, each with `data-state` ('measured' |
 *     'unavailable'), `data-value` (the number shown, measured only) and `data-reason` (when unavailable).
 *   Focus review delivery detail (FocusDeliveryStrip.tsx):
 *     `focus-delivery-pace`, `focus-delivery-pauses`, `focus-delivery-fillers`, each with `data-state` and `data-value`; the reason
 *     text for unavailable signals is in `focus-delivery-signals-reason`.
 * A marker must agree with the VISIBLE value AND with the independent saved row (read by the test as the service role or the
 * member, never from the page). A marker alone is never evidence.
 *
 * The saved values, as #2300 computes them (the draft's open placeholders, now read from main):
 *   pace    the saved `wpm` (Focus shows it rounded, Progress as stored);
 *   pauses  (transitionPauses + extendedPauses) per minute of the part they were measured over, one decimal (savedPauseSeconds below;
 *           AnalyticsDashboard.tsx takeRates), only from a COMPLETE pause snapshot
 *           (pauseEvidence.ts: silencePercentage, transitionPauses, extendedPauses, longestPause all finite) that is not
 *           all zero. A complete all-zero snapshot is unavailable on a reopened row; right after the save the take's own
 *           detector may call it measured, so the Focus review may show 0.0 there (`allZeroPauses: 'either'`).
 *           (Not `pause_metrics.pausesPerMinute`, which the draft assumed.)
 *   fillers #38 counted fillers (um, uh, ah, you_know) per minute of `duration`, one decimal. The whole map is refused, as
 *           fillerCounts.ts validatePersistedFillerCounts does, for any unapproved key (a `total` beside per-word keys
 *           included), a malformed count or a non-object; no counted filler is unavailable, never 0.
 */

export type DeliveryKey = 'pace' | 'pauses' | 'fillers';
export const DELIVERY_KEYS: readonly DeliveryKey[] = Object.freeze(['pace', 'pauses', 'fillers']);
/** A marker as read from the page: null when the element is absent; undefined when the read itself failed. */
export interface MarkerRead { state: string | null; value: string | null; reason: string | null; text: string | null }
export type SavedSignal = { state: 'measured'; value: number } | { state: 'unavailable'; reason: string } | { state: 'unread' }
    // A complete all-zero pause snapshot right after the save: a measured 0 or unavailable with a reason, nothing else.
    | { state: 'either_zero'; reason: string };
export type MarkerVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

export const COUNTED_FILLER_KEYS = Object.freeze(['um', 'uh', 'ah', 'you_know'] as const);
const DISCOURSE_KEYS = new Set(['like', 'so', 'actually', 'oh', 'i_mean', 'basically', 'literally', 'kind_of', 'sort_of']);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** A saved rate exactly as the product shows it: one decimal (sessionAnalysis.ts calculateRatePerMinute). 2 in 51 s is 2.4, never 2. */
const shownRate = (count: number, seconds: number): number => Number((count / (seconds / 60)).toFixed(1));

/** #38 filler rate from the saved per-word map (the same rule as #2300's countedFillerEvidence; it is not importable here). */
export function savedFillerRate(fillerCounts: unknown, durationSec: unknown): SavedSignal {
    if (fillerCounts === null || fillerCounts === undefined) return { state: 'unavailable', reason: 'no_filler_map' };
    if (typeof fillerCounts !== 'object' || Array.isArray(fillerCounts)) return { state: 'unavailable', reason: 'malformed_filler_map' };
    const entries = Object.entries(fillerCounts as Record<string, unknown>);
    // malformed anywhere → the whole map is unavailable
    if (entries.length > 0 && entries.every(([k]) => k === 'total')) return { state: 'unavailable', reason: 'total_only' };
    if (entries.some(([k, v]) => !isCount(v) || (!DISCOURSE_KEYS.has(k) && !(COUNTED_FILLER_KEYS as readonly string[]).includes(k)))) {
        return { state: 'unavailable', reason: 'malformed_filler_map' };
    }
    const counted = COUNTED_FILLER_KEYS.reduce((n, k) => n + (((fillerCounts as Record<string, number>)[k]) ?? 0), 0);
    // A real count writes its own 0 for every counted word (contracts/fillerEvidence.ts fillerCountRan): that is a best-effort 0, shown as 0.0.
    if (counted === 0 && !COUNTED_FILLER_KEYS.every((k) => k in fillerCounts)) return { state: 'unavailable', reason: 'no_counted_filler' };
    if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) return { state: 'unavailable', reason: 'no_duration' };
    return { state: 'measured', value: shownRate(counted, durationSec) };
}

/** The saved mark of a take whose pauses and pace were measured from its first speech to its last: that part's length in seconds. */
const SPEECH_SPAN = 'speechSpanSeconds';
/**
 * The part of a take its pauses and pace were measured over (contracts/pauseMethod.ts, restated here so the check stays its own witness):
 * its speech when it saved that length, else the whole recording. null when that can't be read, or is a length this take can't have.
 */
export function savedPauseSeconds(pauseMetrics: unknown, duration: unknown): { method: 'whole_recording' | 'speech_span'; seconds: number } | null {
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return null;
    if (pauseMetrics !== null && pauseMetrics !== undefined && (typeof pauseMetrics !== 'object' || Array.isArray(pauseMetrics))) return null;
    if (!pauseMetrics || !Object.prototype.hasOwnProperty.call(pauseMetrics, SPEECH_SPAN)) return { method: 'whole_recording', seconds: duration };
    const span = (pauseMetrics as Record<string, unknown>)[SPEECH_SPAN];
    // The take's clock and the detector's start moments apart, so a few seconds over the saved length is still that take.
    return typeof span === 'number' && Number.isFinite(span) && span > 0 && span <= 3_600 && span <= duration + 5 ? { method: 'speech_span', seconds: span } : null;
}

const PAUSE_FIELDS = ['silencePercentage', 'transitionPauses', 'extendedPauses', 'longestPause'] as const;

/**
 * The three saved signals of one row. `row` null = the saved row was not read (HOLD), never a guess. `allZeroPauses`:
 * 'unavailable' for a reopened row (Progress), 'either' right after the save (Focus review), where a complete all-zero
 * snapshot may be shown as a measured 0.0 or as unavailable with a reason. `pace`: Progress shows the stored wpm; the Focus
 * review shows it 'rounded'. Every measured value here is the exact number the page must show.
 */
export function savedDeliverySignals(row: { wpm?: unknown; duration?: unknown; filler_counts?: unknown; pause_metrics?: unknown } | null,
    opts: { allZeroPauses?: 'unavailable' | 'either'; pace?: 'stored' | 'rounded' } = {}): Record<DeliveryKey, SavedSignal> {
    if (row === null) return { pace: { state: 'unread' }, pauses: { state: 'unread' }, fillers: { state: 'unread' } };
    const wpm = row.wpm;
    const pace: SavedSignal = typeof wpm === 'number' && Number.isFinite(wpm) && wpm > 0 ? { state: 'measured', value: opts.pace === 'rounded' ? Math.round(wpm) : wpm } : { state: 'unavailable', reason: 'no_pace' };
    const pm = row.pause_metrics;
    const duration = row.duration;
    const hasLength = typeof duration === 'number' && Number.isFinite(duration) && duration > 0;
    let pauses: SavedSignal;
    if (pm === null || pm === undefined || typeof pm !== 'object' || Array.isArray(pm)) pauses = { state: 'unavailable', reason: 'no_pause_metrics' };
    else {
        const r = pm as Record<string, unknown>;
        const over = savedPauseSeconds(pm, duration);
        if (!PAUSE_FIELDS.every((f) => typeof r[f] === 'number' && Number.isFinite(r[f] as number))) pauses = { state: 'unavailable', reason: 'incomplete_pause_metrics' };
        else if (!hasLength) pauses = { state: 'unavailable', reason: 'no_duration' };
        // PM/journey author pause-witness ruling: an untouched all-zero saved object is unavailable on a reopened row, never a measured 0.
        // Zeros the take's own detector measured carry its mark (contracts/pauseEvidence.ts) and are an exact 0 everywhere.
        else if (r.pausesMeasured !== 1 && PAUSE_FIELDS.every((f) => r[f] === 0)) {
            pauses = opts.allZeroPauses === 'either' ? { state: 'either_zero', reason: 'all_zero_pause_metrics' } : { state: 'unavailable', reason: 'all_zero_pause_metrics' };
        } else pauses = over === null ? { state: 'unavailable', reason: 'unusable_speech_span' }
            : { state: 'measured', value: shownRate((r.transitionPauses as number) + (r.extendedPauses as number), over.seconds) };
    }
    return { pace, pauses, fillers: savedFillerRate(row.filler_counts, row.duration) };
}

/**
 * One Progress row's three markers, read IN the page (Playwright serializes this function, so it uses only its argument). By marker
 * id, never by a label's wording. null = marker absent; the caller turns a failed read into `undefined`.
 */
export function readSessionRowMarkersInPage(ids: Record<DeliveryKey, string>): Record<DeliveryKey, MarkerRead | null> {
    return Object.fromEntries(Object.entries(ids).map(([key, id]) => {
        const found = Array.from(document.querySelectorAll(`[data-testid="${id}"]`));
        if (found.length === 0) return [key, null];
        if (found.length > 1) return [key, { state: 'duplicated', value: null, reason: null, text: null }];
        const el = found[0];
        return [key, { state: el.getAttribute('data-state'), value: el.getAttribute('data-value'), reason: el.getAttribute('data-reason'), text: el.textContent }];
    })) as Record<DeliveryKey, MarkerRead | null>;
}

const NUMBER = /-?\d+(?:\.\d+)?/;

/**
 * CP-1 (can't-pass audit at ab2c1001): an unavailable signal's reason must be about THAT signal. The Focus strip has one shared
 * reason sentence for all three (FocusDeliveryStrip.tsx `focus-delivery-signals-reason`), so a pause reason stood in for a missing
 * filler rate. Progress rows carry one reason per signal (AnalyticsDashboard.tsx RowMetric), each naming it.
 */
export const SIGNAL_REASON_WORDS: Readonly<Record<DeliveryKey, RegExp>> = Object.freeze({
    pace: /\bpace\b|\bwpm\b|\bwords? (?:a|per) minute\b/i,
    pauses: /\bpaus/i,
    fillers: /\bfiller/i,
});

/**
 * The Focus strip's own reason sentences (Elon's combined UI fix v4, SessionOverhaulView.tsx:14-20, joined into the one
 * `focus-delivery-signals-reason` by `reviewRatesUnavailable`, :690-698). COPIED, not imported: SessionOverhaulView.tsx cannot load
 * in the nightly's Node process (its import graph reaches Vite-only asset imports, e.g.
 * services/transcription/engines/transformersV2WasmAssets.ts:6 `@xenova/transformers/dist/ort-wasm.wasm?url` and
 * engines/TransformersJSEngine.ts:27 `./transformers-js.worker.ts?worker&url`). tests/unit/rwtDeliveryMarkers.test.ts pins each
 * string to the exported constant in the source. Several may show together, so each is matched by containment.
 */
export const FOCUS_STRIP_REASONS = Object.freeze({
    /** SAVED_NUMBERS_UNAVAILABLE_REASON: none of the take's numbers can be read (covers every signal). */
    savedNumbers: "This take's saved numbers aren't available, so they aren't shown.",
    /** SAVED_PACE_UNAVAILABLE_REASON. */
    savedPace: "Pace wasn't saved with this take, so it isn't shown.",
    /** FILLER_RATE_UNAVAILABLE_REASON (v4): the filler rate's own reason. */
    fillerRate: "Fillers couldn't be confirmed for this take, so no filler rate is shown.",
    /** RATE_LENGTH_UNAVAILABLE_REASON (v4): a count with no saved length has no per-minute rate (pauses and fillers). */
    rateLength: "This take has no saved length, so its pause and filler rates aren't shown.",
});

/** How an unavailable marker's reason is judged: named (Progress rows: the reason names its signal) or the Focus strip's sentences. */
export type ReasonRule = 'named' | 'focus_strip';

/**
 * The Focus strip, per signal: SAVED_NUMBERS covers all; fillers need the filler-rate sentence itself (or, when the saved take
 * has counted fillers but no length, the rate-length sentence); pace and pauses need a sentence that names them (the pause
 * reasons, savedTakeMetrics.ts PAUSES_*, and the rate-length sentence all do).
 */
function focusStripReasonVerdict(reason: string, saved: SavedSignal, key: DeliveryKey): MarkerVerdict | null {
    if (reason.includes(FOCUS_STRIP_REASONS.savedNumbers)) return null;
    if (key === 'fillers') {
        const lengthCase = saved.state === 'unavailable' && saved.reason === 'no_duration' && reason.includes(FOCUS_STRIP_REASONS.rateLength);
        return reason.includes(FOCUS_STRIP_REASONS.fillerRate) || lengthCase ? null : { status: 'FAIL', reason: 'filler_reason_missing' };
    }
    return SIGNAL_REASON_WORDS[key].test(reason) ? null : { status: 'FAIL', reason: 'reason_not_about_signal' };
}

/**
 * One marker against what the page shows and what was saved. `key`, when given, also requires an unavailable marker's reason to
 * be about that signal: `rule` 'named' (default) — the reason names it (SIGNAL_REASON_WORDS), FAIL reason_not_about_signal;
 * 'focus_strip' — the strip's own sentences (FOCUS_STRIP_REASONS), FAIL filler_reason_missing / reason_not_about_signal.
 *  FAIL: marker absent; unknown state; a measured value where the saved row has none (an invented number, a "0" included);
 *        unavailable where the saved row has a value; a measured value that is not a number, differs from the visible number, or
 *        differs at all from the saved value as the product rounds it; unavailable without a reason, or showing a number.
 *  A complete all-zero pause snapshot right after the save (`either_zero`) accepts exactly a measured 0 or unavailable with a reason.
 *  HOLD: the marker read or the saved read failed.
 */
export function deliveryMarkerVerdict(marker: MarkerRead | null | undefined, saved: SavedSignal, key?: DeliveryKey, rule: ReasonRule = 'named'): MarkerVerdict {
    if (marker === undefined) return { status: 'HOLD', reason: 'marker_unread' };
    if (saved.state === 'unread') return { status: 'HOLD', reason: 'saved_unread' };
    if (marker === null) return { status: 'FAIL', reason: 'marker_missing' };
    const text = (marker.text ?? '').trim();
    if (saved.state === 'either_zero') {
        if (marker.state === 'measured') return deliveryMarkerVerdict(marker, { state: 'measured', value: 0 }, key, rule);
        if (marker.state === 'unavailable') return deliveryMarkerVerdict(marker, { state: 'unavailable', reason: saved.reason }, key, rule);
        return { status: 'FAIL', reason: 'unknown_state' };
    }
    if (marker.state === 'measured') {
        if (saved.state === 'unavailable') return { status: 'FAIL', reason: 'invented_value' };
        const raw = (marker.value ?? '').trim();
        if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return { status: 'FAIL', reason: 'value_not_number' };
        const shown = text.match(NUMBER);
        if (!shown || Number(shown[0]) !== Number(raw)) return { status: 'FAIL', reason: 'visible_differs' };
        if (Number(raw) !== saved.value) return { status: 'FAIL', reason: 'not_saved' };
        return { status: 'PASS', reason: 'measured_equals_saved' };
    }
    if (marker.state === 'unavailable') {
        if (saved.state === 'measured') return { status: 'FAIL', reason: 'saved_value_hidden' };
        if (!marker.reason || marker.reason.trim() === '') return { status: 'FAIL', reason: 'no_reason' };
        if ((marker.value ?? '').trim() !== '' || NUMBER.test(text)) return { status: 'FAIL', reason: 'unavailable_shows_number' };
        if (key && rule === 'focus_strip') { const bad = focusStripReasonVerdict(marker.reason, saved, key); if (bad) return bad; }
        else if (key && !SIGNAL_REASON_WORDS[key].test(marker.reason)) return { status: 'FAIL', reason: 'reason_not_about_signal' };
        return { status: 'PASS', reason: 'unavailable_with_reason' };
    }
    return { status: 'FAIL', reason: 'unknown_state' };
}

/**
 * All three signals of one surface: the worst verdict decides (FAIL over HOLD over PASS); reasons are kept per key. Each key is
 * judged with its own name, so an unavailable signal needs a reason about itself (CP-1).
 */
export function deliverySignalsVerdict(markers: Record<DeliveryKey, MarkerRead | null | undefined>, saved: Record<DeliveryKey, SavedSignal>,
    rule: ReasonRule = 'named'): MarkerVerdict & { perKey: Record<DeliveryKey, string> } {
    const per = Object.fromEntries(DELIVERY_KEYS.map((k) => [k, deliveryMarkerVerdict(markers[k], saved[k], k, rule)])) as Record<DeliveryKey, MarkerVerdict>;
    const all = Object.values(per);
    const status = all.some((v) => v.status === 'FAIL') ? 'FAIL' : all.some((v) => v.status === 'HOLD') ? 'HOLD' : 'PASS';
    const first = all.find((v) => v.status === status)!;
    return { status, reason: first.reason, perKey: Object.fromEntries(DELIVERY_KEYS.map((k) => [k, per[k].reason])) as Record<DeliveryKey, string> };
}

/** The page's own save marker, read at the Focus delivery step: html `data-session-persisted` and `data-session-persisted-id`. */
export interface SaveConfirmationRead { persisted: string | null; id: string | null }

/**
 * A21 (J3 #17): is the save of THIS take confirmed on the page? #2300 renders the Focus delivery signals only after the save is
 * confirmed (SessionOverhaulView.tsx: `signals` only when `reviewPauses.kind !== 'live'`; savedTakeMetrics.ts resolveReviewPauses:
 * 'live' = save not confirmed). The page's confirmation is its save marker for the take (forensicAnchors.ts syncSessionPersisted:
 * data-session-persisted 'true' and data-session-persisted-id, published in the same callback as completedSessionId). A marker for
 * another take, a missing id or an unread page is not a confirmation.
 */
export function deliverySaveConfirmed(confirmation: SaveConfirmationRead | null | undefined, persistedId: string | null): boolean {
    return !!persistedId && !!confirmation && confirmation.persisted === 'true' && confirmation.id === persistedId;
}

/**
 * A21 (J3 #17): the Focus review's delivery signals, judged only after the save of this take is confirmed. Before, the step waited
 * a fixed 5 s for the panel whatever the save state, so a save confirmed after 5 s gave FAIL marker_missing for a correct review.
 *  HOLD confirmation_unread: the page's save marker could not be read.
 *  HOLD no_saved_take: this take has no saved id.
 *  HOLD save_unconfirmed: the page has not confirmed this take's save (no marker, another take's id); no marker is judged.
 *  Otherwise exactly deliverySignalsVerdict: after a confirmed save an absent marker FAILs (marker_missing), as before.
 */
export function focusDeliveryAfterSaveVerdict(o: {
    confirmation: SaveConfirmationRead | null | undefined; persistedId: string | null;
    markers: Record<DeliveryKey, MarkerRead | null | undefined>; saved: Record<DeliveryKey, SavedSignal>;
}): MarkerVerdict & { perKey: Record<DeliveryKey, string> } {
    const hold = (reason: string) => ({ status: 'HOLD' as const, reason,
        perKey: Object.fromEntries(DELIVERY_KEYS.map((k) => [k, reason])) as Record<DeliveryKey, string> });
    if (o.confirmation === undefined) return hold('confirmation_unread');
    if (!o.persistedId) return hold('no_saved_take');
    if (!deliverySaveConfirmed(o.confirmation, o.persistedId)) return hold('save_unconfirmed');
    // The strip's one shared reason: each unavailable signal needs its own sentence in it (CP-1, FOCUS_STRIP_REASONS).
    return deliverySignalsVerdict(o.markers, o.saved, 'focus_strip');
}
