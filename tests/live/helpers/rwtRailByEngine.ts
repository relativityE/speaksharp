/**
 * Nightly audit Dec 23, finding #18 (a red rail and verdict words under a keyword verdict), on #2302's rail. Pure verdicts for
 * the two rows `railStateRows` (rwtJourney.ts) writes.
 *
 * #2302's rail (frontend/src/components/session/FocusPointsRail.tsx), as rendered:
 *  - the legend (`focus-points-legend`, :182-191) lists the result states only when the take's points were checked by meaning
 *    (`semantic`); otherwise, and always before a take, it lists only "Not heard yet" (no key for colours that are not shown);
 *  - a row (`focus-point-<i>`, :212) is green "Detected", yellow "Partly detected" or red "Not detected" only when its result is
 *    meaning-verified; any other finished row is `data-status="unverified"`, a neutral marker and the words "Meaning unverified";
 *  - the detection note (`focus-points-detection-note`, :276-281) carries data-engine "nli" exactly when the rail is semantic.
 * The old rows required all four legend words before Stop (FAIL on a correct #2302 rail) and failed every unverified row, but
 * passed a red "Not detected" row under keywords, which is #18 itself.
 */
export type RailVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string };

/** One finished rail row as read in the page: its marker kind, data-status, whether its colours are the product's roles, its words. */
export interface RailRowObservation {
    kind: string | null;
    status: string | null;
    /** The marker's background is the green / yellow role, or its border the red role. */
    green: boolean;
    yellow: boolean;
    red: boolean;
    text: string;
    /** The point's own wording as shown, used only to see whether an action names it. */
    label?: string;
}

export const PENDING_WORDS = 'Not heard yet';
export const UNVERIFIED_WORDS = 'Meaning unverified';
const VERDICT_WORDS = /etected/;
/** PO 2026-12-24 (#47): after Stop the key names only final states. "Not heard yet" there is a FAIL. */
const FINAL_LEGEND = ['Partly detected', 'Detected', 'Not detected'] as const;

/** 'rail legend', before the take: it explains the pending state and shows no key for verdict colours that cannot appear yet. */
export function legendBeforeVerdict(legend: string | null): RailVerdict {
    if (legend === null) return { status: 'FAIL', reason: 'legend_missing' };
    if (!legend.includes(PENDING_WORDS)) return { status: 'FAIL', reason: 'pending_state_unexplained' };
    if (VERDICT_WORDS.test(legend)) return { status: 'FAIL', reason: 'verdict_key_before_stop' };
    return { status: 'PASS', reason: 'pending_only' };
}

/**
 * 'final rail colours and words', after Stop. `engine` is the detection note's data-engine (null when absent). Meaning: every
 * row keeps its verdict colour and words, and the legend explains the final states only. Not meaning: every row is neutral and says
 * "Meaning unverified" — never red, green or yellow — and the legend names no verdict.
 *
 * Meaning may finish for some points only (review ruling, 2026-12-24): a truthful mix of verified rows and neutral unverified ones is
 * correct here. An unverified point that is coloured, given a verdict or named by the shown action (`action`: its title) is not.
 * Whether an EXPECTED point was verified at all is judged by the separate outcome and timing rows, never excused by this one.
 */
export function finalRailByEngineVerdict(o: { rows: readonly (RailRowObservation | null)[]; legend: string | null; engine: string | null; action?: string | null }): RailVerdict {
    if (o.rows.length === 0 || o.rows.some((r) => r === null)) return { status: 'FAIL', reason: 'row_absent' };
    const rows = o.rows as RailRowObservation[];
    const action = (o.action ?? '').toLowerCase();
    if (rows.some((r) => r.status === 'unverified' && r.label && action.includes(r.label.toLowerCase()))) return { status: 'FAIL', reason: 'unverified_point_named_as_action' };
    if (o.engine === 'nli') {
        for (const r of rows) {
            if (r.status === 'unverified') {
                if (r.green || r.yellow || r.red || r.kind !== 'pending' || VERDICT_WORDS.test(r.text) || !r.text.includes(UNVERIFIED_WORDS)) return { status: 'FAIL', reason: 'unverified_point_credited' };
                continue;
            }
            if (r.kind === 'covered') { if (!r.green || !/Detected/.test(r.text)) return { status: 'FAIL', reason: 'covered_wrong' }; continue; }
            if (r.kind === 'partial') { if (!r.yellow || !/Partly detected/.test(r.text)) return { status: 'FAIL', reason: 'partial_wrong' }; continue; }
            if (r.kind === 'missed') { if (!r.red || !/Not detected/.test(r.text)) return { status: 'FAIL', reason: 'missed_wrong' };
                // #48: said once per point.
                if ((r.text.match(/Not detected/g) ?? []).length !== 1) return { status: 'FAIL', reason: 'missed_said_twice' };
                continue; }
            return { status: 'FAIL', reason: 'final_row_unexpected' }; // a final row may not stay pending
        }
        // The product shows the meaning note and the full key only when at least one point is verified.
        if (rows.every((r) => r.status === 'unverified')) return { status: 'FAIL', reason: 'meaning_note_without_verified_point' };
        if (o.legend === null || !FINAL_LEGEND.every((w) => o.legend!.includes(w))) return { status: 'FAIL', reason: 'legend_incomplete' };
        if (o.legend.includes(PENDING_WORDS)) return { status: 'FAIL', reason: 'live_state_after_stop' };
        return { status: 'PASS', reason: rows.some((r) => r.status === 'unverified') ? 'meaning_verdicts_part_verified' : 'meaning_verdicts' };
    }
    for (const r of rows) {
        if (r.red || r.kind === 'missed') return { status: 'FAIL', reason: 'red_under_keyword' };
        if (r.green || r.yellow) return { status: 'FAIL', reason: 'colour_under_keyword' };
        if (VERDICT_WORDS.test(r.text)) return { status: 'FAIL', reason: 'verdict_words_under_keyword' };
        if (r.status !== 'unverified' || !r.text.includes(UNVERIFIED_WORDS)) return { status: 'FAIL', reason: 'not_neutral' };
    }
    if (o.legend !== null && o.legend.includes(PENDING_WORDS)) return { status: 'FAIL', reason: 'live_state_after_stop' };
    if (o.legend !== null && VERDICT_WORDS.test(o.legend)) return { status: 'FAIL', reason: 'verdict_key_under_keyword' };
    return { status: 'PASS', reason: 'neutral_unverified' };
}
