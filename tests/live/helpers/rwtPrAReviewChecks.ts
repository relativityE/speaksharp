/**
 * Nightly audit Dec 23, J1 #2 and #6, against #2300 (PR-A, merged 1dae5123). Pure verdicts that compare what the review shows,
 * through #2300's markers, with the take's SAVED row. The J1 spec calls them once per saved review.
 *
 * #2300's markers, as rendered on main (frontend/src/components/session/ThisRunCard.tsx, RunShape.tsx):
 *   this-run-card-filler-rate        rendered ONLY when the rate is known (data-state="measured"); text = rate.toFixed(1)
 *   this-run-card-pauses             data-state="measured"; text = calculateRatePerMinute(transition + extended pauses, saved s, 1)
 *   this-run-card-pauses-unavailable data-state="unavailable", data-reason, text "—"; with this-run-card-pauses-reason
 *   run-shape-legend                 data-filler-count and data-mark-count, both ABSENT when the count is not claimable
 *   session-row-pace-<id>, session-row-pauses-<id>, session-row-fillers-<id> (Progress; used by draft-pr-a-j3 A20)
 * #2300 renders NO data-value on these markers, so the visible number is the value: it must equal the saved value as the
 * product rounds it (one decimal). A data-value, if a later build adds one, must also equal the saved value.
 * No data-offset-ms or data-word on waveform marks, so the marks are judged by count only (legend vs saved), never by word or time.
 *
 * Left to #2300's own tests, not duplicated here: the one-next-step contract, "you know" in J1's headline (the caller passes
 * #2300's counted keys: um, uh, ah, you_know), the four Progress read shapes and the leftover coaching text check.
 */
export type DraftVerdict = { verdict: 'PASS' | 'FAIL' | 'HOLD'; reason: string; evidence: Record<string, unknown> };

export const PR_A_MARKERS = Object.freeze({
    thisRunFillerRate: 'this-run-card-filler-rate',
    thisRunPauses: 'this-run-card-pauses', thisRunPausesUnavailable: 'this-run-card-pauses-unavailable', thisRunPausesReason: 'this-run-card-pauses-reason',
    runShapeLegend: 'run-shape-legend',
    sessionRow: (kind: 'pace' | 'pauses' | 'fillers', id: string) => `session-row-${kind}-${id}`,
} as const);

/** The approved persisted filler keys (frontend/src/contracts/fillerCounts.ts APPROVED_FILLER_KEYS). */
const APPROVED_FILLER_KEYS = new Set(['um', 'uh', 'ah', 'like', 'you_know', 'so', 'actually', 'oh', 'i_mean', 'basically', 'literally', 'kind_of', 'sort_of']);
/** #38 (#2300 COUNTED_FILLER_KEYS): the counted fillers. */
export const COUNTED_FILLER_KEYS = Object.freeze(['um', 'uh', 'ah', 'you_know'] as const);

/**
 * The saved counted-filler total from the per-word map for the caller's counted keys, or null (unavailable) for a missing,
 * malformed, legacy, total-only or unknown-key map — the whole map, never a partial sum and never a zero for missing evidence.
 * A 0 is returned only when the count ran: every counted key is in the map with its own 0 (contracts/fillerEvidence.ts).
 */
export function countedFillerTotal(raw: unknown, keys: readonly string[] = COUNTED_FILLER_KEYS): number | null {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entries = Object.entries(raw as Record<string, unknown>);
    if (!entries.every(([k, v]) => APPROVED_FILLER_KEYS.has(k) && typeof v === 'number' && Number.isInteger(v) && v >= 0)) return null;
    const map = raw as Record<string, number>;
    const total = keys.reduce((n, k) => n + (map[k] ?? 0), 0);
    return total === 0 && !keys.every((k) => k in map) ? null : total;
}

/** A per-minute rate as the review computes it (sessionAnalysis.ts calculateRatePerMinute, one decimal), or null when unknown. */
export function savedRatePerMinute(count: number | null, durationSeconds: unknown): number | null {
    if (count === null || typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
    return Number((count / (durationSeconds / 60)).toFixed(1));
}

const PAUSE_FIELDS = ['silencePercentage', 'transitionPauses', 'extendedPauses', 'longestPause'] as const;
/**
 * The saved take's pause count as the review counts it (savedTakeMetrics.ts resolveReviewPauses: transition + extended pauses),
 * from a complete pause snapshot (pauseEvidence.ts). `all_zero`: a complete all-zero snapshot, which only the take's own
 * detector can call measured, so the review may show 0.0 OR "not known" with a reason. `unavailable`: incomplete or missing.
 */
export function savedPauseCount(pauseMetrics: unknown): { kind: 'measured'; count: number } | { kind: 'all_zero' } | { kind: 'unavailable' } {
    if (pauseMetrics === null || typeof pauseMetrics !== 'object' || Array.isArray(pauseMetrics)) return { kind: 'unavailable' };
    const r = pauseMetrics as Record<string, unknown>;
    if (!PAUSE_FIELDS.every((f) => typeof r[f] === 'number' && Number.isFinite(r[f] as number))) return { kind: 'unavailable' };
    if (r.pausesMeasured !== 1 && PAUSE_FIELDS.every((f) => r[f] === 0)) return { kind: 'all_zero' };
    return { kind: 'measured', count: (r.transitionPauses as number) + (r.extendedPauses as number) };
}

/** One marker as read in the page: its attributes and its visible text (null when the node is absent). */
export interface MarkerRead { state: string | null; value: string | null; reason: string | null; text: string | null }

/** The first number in a visible text ("6.2 filler words a minute" → 6.2), or null. */
export function shownNumber(text: string | null): { value: number; decimals: number } | null {
    const m = /(\d+(?:\.(\d+))?)/.exec(text ?? '');
    return m ? { value: Number(m[1]), decimals: m[2]?.length ?? 0 } : null;
}

/**
 * #2: one measured marker against its saved value. Saved known → data-state measured, the visible number equal to the saved
 * value as the product rounds it (`decimals` places, one for both review rates) and, if a data-value is present, that equal to
 * the saved value. Saved unknown → data-state unavailable with a data-reason (or the separate reason node), no number shown —
 * never a 0. Node absent → HOLD (a caller that knows the product withholds the row passes `cardRead`, see fillerRateVerdict).
 */
export function markerValueVerdict(name: string, m: MarkerRead | null, saved: number | null, reasonText?: string | null, decimals = 1): DraftVerdict {
    const shown = shownNumber(m?.text ?? null);
    const evidence = { marker: name, state: m?.state ?? null, savedKnown: saved !== null, shownNumber: shown !== null };
    if (!m) return { verdict: 'HOLD', reason: 'marker-unread', evidence };
    if (saved === null) {
        if (m.state !== 'unavailable') return { verdict: 'FAIL', reason: 'unknown-shown-as-measured', evidence };
        if (!(m.reason || reasonText)) return { verdict: 'FAIL', reason: 'unavailable-without-reason', evidence };
        if ((m.value !== null && m.value !== '') || shown !== null) return { verdict: 'FAIL', reason: 'unavailable-carries-number', evidence };
        return { verdict: 'PASS', reason: 'unavailable-explained', evidence };
    }
    if (m.state !== 'measured') return { verdict: 'FAIL', reason: 'measured-shown-as-unavailable', evidence };
    if (m.value !== null && m.value !== '') {
        const v = Number(m.value);
        if (!Number.isFinite(v) || Math.abs(v - saved) > 1e-6) return { verdict: 'FAIL', reason: 'marker-differs-from-saved', evidence };
    }
    if (!shown) return { verdict: 'FAIL', reason: 'visible-number-missing', evidence };
    if (shown.decimals !== decimals) return { verdict: 'FAIL', reason: 'visible-rounding-differs', evidence };
    if (Number(saved.toFixed(decimals)) !== shown.value) return { verdict: 'FAIL', reason: 'visible-differs-from-saved', evidence };
    return { verdict: 'PASS', reason: 'visible-matches-saved', evidence };
}

/**
 * #2: the review's filler rate. #2300 renders this-run-card-filler-rate only when the rate is known, so with the card read:
 * known saved rate → the marker must show it; unknown (no claimable counted filler, or no saved duration) → the row must be
 * ABSENT (a shown rate, even 0.0, FAILs). Card unread → HOLD.
 */
export function fillerRateVerdict(o: { cardRead: boolean; marker: MarkerRead | null; saved: number | null }): DraftVerdict {
    const evidence = { cardRead: o.cardRead, markerShown: o.marker !== null, savedKnown: o.saved !== null };
    if (!o.cardRead) return { verdict: 'HOLD', reason: 'card-unread', evidence };
    if (o.saved === null) {
        return o.marker === null ? { verdict: 'PASS', reason: 'unknown-rate-withheld', evidence }
            : { verdict: 'FAIL', reason: 'unknown-shown-as-measured', evidence };
    }
    if (o.marker === null) return { verdict: 'FAIL', reason: 'visible-number-missing', evidence };
    return markerValueVerdict(PR_A_MARKERS.thisRunFillerRate, o.marker, o.saved);
}

/**
 * #2: the review's pauses are shown as EXACTLY one of this-run-card-pauses (measured, rate = saved) or
 * this-run-card-pauses-unavailable with this-run-card-pauses-reason (saved unknown). Both, or neither, FAILs/HOLDs. `saved` is
 * the saved rate (savedRatePerMinute of savedPauseCount), null when unavailable, or 'all_zero' (either form, a measured one at 0.0).
 */
export function thisRunPausesVerdict(o: { measured: MarkerRead | null; unavailable: MarkerRead | null; reasonText: string | null;
    saved: number | null | 'all_zero'; read: boolean }): DraftVerdict {
    const evidence = { measuredShown: o.measured !== null, unavailableShown: o.unavailable !== null, savedKnown: o.saved !== null, allZero: o.saved === 'all_zero' };
    if (!o.read) return { verdict: 'HOLD', reason: 'pauses-unread', evidence };
    if (o.measured && o.unavailable) return { verdict: 'FAIL', reason: 'pauses-shown-both-ways', evidence };
    if (!o.measured && !o.unavailable) return { verdict: 'FAIL', reason: 'pauses-not-shown', evidence };
    if (o.unavailable) {
        if (o.saved !== null && o.saved !== 'all_zero') return { verdict: 'FAIL', reason: 'measured-shown-as-unavailable', evidence };
        if (!o.reasonText || o.reasonText.trim() === '') return { verdict: 'FAIL', reason: 'unavailable-without-reason', evidence };
        if ((o.unavailable.value !== null && o.unavailable.value !== '') || shownNumber(o.unavailable.text) !== null) {
            return { verdict: 'FAIL', reason: 'unavailable-carries-number', evidence };
        }
        return { verdict: 'PASS', reason: 'unavailable-explained', evidence };
    }
    // A complete all-zero snapshot shown as measured must read 0.0 (the take's own detector heard audio).
    return markerValueVerdict(PR_A_MARKERS.thisRunPauses, { ...o.measured!, state: o.measured!.state ?? 'measured' }, o.saved === 'all_zero' ? 0 : o.saved);
}

/**
 * #6: the run-shape legend. Its data-filler-count equals the saved counted total, its data-mark-count equals that count (one
 * mark per counted filler; "you know" is one highlighted phrase, highlightUtils.ts), and its visible number agrees. Saved
 * unavailable → no counts at all; a counted 0 → 0 and no marks. Unread → HOLD.
 */
export function runShapeLegendVerdict(o: { read: boolean; fillerCount: string | null; markCount: string | null; text: string | null;
    savedCounted: number | null }): DraftVerdict {
    const asCount = (s: string | null) => (s !== null && /^\d+$/.test(s) ? Number(s) : null);
    const fillers = asCount(o.fillerCount);
    const marks = asCount(o.markCount);
    const evidence = { fillerCount: fillers, markCount: marks, savedCounted: o.savedCounted };
    if (!o.read) return { verdict: 'HOLD', reason: 'legend-unread', evidence };
    if (o.savedCounted === null) {
        return fillers === null && marks === null ? { verdict: 'PASS', reason: 'no-counts-when-unavailable', evidence }
            : { verdict: 'FAIL', reason: 'counts-shown-when-unavailable', evidence };
    }
    if (fillers === null || marks === null) return { verdict: 'FAIL', reason: 'legend-counts-missing', evidence };
    if (fillers !== o.savedCounted) return { verdict: 'FAIL', reason: 'legend-fillers-differ-from-saved', evidence };
    if (marks !== fillers) return { verdict: 'FAIL', reason: marks > fillers ? 'marks-invented' : 'marks-missing', evidence };
    const shown = shownNumber(o.text);
    if (shown !== null && shown.value !== fillers) return { verdict: 'FAIL', reason: 'visible-differs-from-legend', evidence };
    return { verdict: 'PASS', reason: 'legend-matches-saved', evidence };
}

/** The worst of several verdicts (FAIL over HOLD over PASS); nothing checked is HOLD. */
export function worstDraft(vs: readonly DraftVerdict[]): DraftVerdict {
    return vs.find((v) => v.verdict === 'FAIL') ?? vs.find((v) => v.verdict === 'HOLD') ?? vs[0] ?? { verdict: 'HOLD', reason: 'nothing-checked', evidence: {} };
}
