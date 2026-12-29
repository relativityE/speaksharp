/**
 * Nightly audit Dec 24, M8 (#2/#26/#38; R1 + R2 + R3): the exported session PDF prints only measured numbers and only the counted
 * fillers. Sam's ruling (Dec 24, Slack): unknown values read "Not measured"; no fake zeros and no discourse words listed as
 * fillers. Pure: a text parser and the verdict. No Playwright import.
 *
 * v5 (frontend/src/lib/pdfGenerator.ts at v5): "Duration: 0 seconds" for an unknown length (formatDuration :37-38, :181); "Short
 * Pauses (0.5-1.5s)" and "Long Pauses (>1.5s)" fall back to '0' when the take has no pause snapshot (:200-201) while the other
 * unknowns read 'N/A' (:26-27, :150-151); the "Filler Word | Frequency" table lists every saved key with a count, discourse words
 * included (getFillerTableData :30-35, :49-53).
 * v6b2 (this tree, pdfGenerator.ts): every unknown is NOT_MEASURED = 'Not measured' (:28; formatOptionalNumber :30-31,
 * formatDuration :33-34, derivedCell :145-146); the four pause rows print only a snapshot that `hasValidPauseEvidence` accepts
 * (:151, :188-191; contracts/pauseEvidence.ts: complete and not all zero), else "Not measured"; "Total Filler Words" is the counted
 * headline (:152, utils/sessionAnalysis.ts getSessionAnalysisMetrics: a number only for observed counted fillers, the rule
 * `countedFillerEvidence` states); the table holds only COUNTED_FILLER_KEYS with a count, "you know" spelled out (:45-54), and is
 * left out when empty (:202-210); no "Clear-delivery evidence" row and no "Comparable Progress" page.
 * The verdict applies the app's own rules (hasValidPauseEvidence, countedFillerEvidence), imported, not copied.
 *
 * Wiring: J9.a's seeded older session (Sam's billing spec, journey.billing.spec.ts; hunk in sam-hunks/): saved with duration,
 * words and pace but no pause snapshot and no filler map, so v5 prints "Short Pauses (0.5-1.5s) 0" on every run and the fix prints
 * "Not measured". J1.d's Recent-row PDF was dropped (HOLDS-BARS.md §3): J1's takes usually measure pauses and say no discourse
 * word, so whether it could FAIL v5 depended on the run.
 */
import { COUNTED_FILLER_KEYS } from '../../../frontend/src/contracts/fillerCounts';
import { countedFillerEvidence } from '../../../frontend/src/contracts/fillerEvidence';
import { hasValidPauseEvidence } from '../../../frontend/src/contracts/pauseEvidence';

export const PDF_TRUTH_ROW = 'session-pdf-shows-only-measured-values';

/** What the PDF prints for a value the take did not measure (Sam's ruling): v6b2's NOT_MEASURED (pdfGenerator.ts:28, not exported;
 * the unit test pins this copy to that line). */
export const PDF_NOT_MEASURED = 'Not measured';

/** The saved columns the PDF prints from (pdfGenerator.ts generateSessionPdf). */
export interface PdfSavedRow { duration?: unknown; total_words?: unknown; wpm?: unknown; filler_counts?: unknown; pause_metrics?: unknown }

/** The columns to read back (as the member) for the verdict. */
export const PDF_SAVED_COLUMNS = 'id,duration,total_words,wpm,filler_counts,pause_metrics';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The value printed after `label` in the extracted text: "Not measured", "N/A", or the first number-like token; null when absent. */
export function pdfValueOf(text: string, label: string): string | null {
    const m = new RegExp(`${esc(label)}\\s+(${esc(PDF_NOT_MEASURED)}|N/A|-?\\d+(?:\\.\\d+)?%?(?: seconds?| minutes?)?)`).exec(text);
    return m ? m[1] : null;
}

/** The "Filler Word / Frequency" table's rows, in order; [] when the PDF has no table. */
export function pdfFillerTableOf(text: string): Array<[string, number]> {
    const at = text.indexOf('Filler Word Frequency');
    if (at < 0) return [];
    let seg = text.slice(at + 'Filler Word Frequency'.length);
    const end = seg.search(/\n|Page \d+ of \d+|SpeakSharp|Focus Points results|\bTranscript\b|Your Next Action|Comparable Progress/);
    if (end >= 0) seg = seg.slice(0, end);
    const rows: Array<[string, number]> = [];
    for (const m of seg.matchAll(/([A-Za-z_'][A-Za-z_' ]*?)\s+(\d+)(?=\s|$)/g)) rows.push([m[1].trim(), Number(m[2])]);
    return rows;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fillerKey = (w: string) => w.trim().toLowerCase().replace(/\s+/g, '_');

/** The downloaded file's name is the plain numbered one: no account id, email or take id. The name itself never enters a detail. */
export function pdfFileNameIsPlain(name: string | null | undefined): boolean {
    return /^SpeakSharp_session_\d{1,4}_\d{8}\.pdf$/.test(name ?? '');
}

export type PdfTruthVerdict = { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string };

/**
 * `text`: the PDF's extracted text (null: no PDF); `saved`: the take's saved row (null: unread).
 * HOLD: either unread, or a value's line missing. FAIL: an unknown value printed as 0 or as anything but "Not measured"; a known
 * pause count other than the saved one; a counted total other than the saved counted total; a table key outside the counted set;
 * table counts that do not sum to the saved counted total (an unobserved total has no table). PASS otherwise.
 */
export function pdfTruthVerdict(o: { text: string | null | undefined; saved: PdfSavedRow | null | undefined }): PdfTruthVerdict {
    if (!o.text) return { status: 'HOLD', reason: 'pdf_unread', detail: 'the session PDF was not downloaded or has no text' };
    if (!o.saved) return { status: 'HOLD', reason: 'saved_unread', detail: 'the take\'s saved row was not read' };
    // The app's own rules: pauses only from a complete, not all-zero snapshot; the filler total only for observed counted fillers.
    const pm = (hasValidPauseEvidence(o.saved.pause_metrics) ? o.saved.pause_metrics : {}) as Record<string, unknown>;
    const fillers = countedFillerEvidence({ filler_counts: o.saved.filler_counts, total_words: o.saved.total_words });
    const fields: Array<[label: string, known: boolean, exact?: number]> = [
        ['Duration:', num(o.saved.duration) && o.saved.duration > 0],
        ['Total Words', num(o.saved.total_words)],
        ['Speaking Pace (WPM)', num(o.saved.wpm)],
        ['Silence Percentage', num(pm.silencePercentage)],
        ['Short Pauses (0.5-1.5s)', num(pm.transitionPauses), num(pm.transitionPauses) ? pm.transitionPauses : undefined],
        ['Long Pauses (>1.5s)', num(pm.extendedPauses), num(pm.extendedPauses) ? pm.extendedPauses : undefined],
        ['Longest Pause', num(pm.longestPause)],
        ['Total Filler Words', fillers.kind === 'observed', fillers.kind === 'observed' ? fillers.total : undefined],
    ];
    const shown = fields.map(([label]) => pdfValueOf(o.text!, label));
    const unread = fields.find((_f, i) => shown[i] === null);
    if (unread) return { status: 'HOLD', reason: 'value_unread', detail: `the PDF's "${unread[0]}" value could not be read` };
    // Fake zeros first (the worst lie), then an unknown not stated as such, then a known count that is not the saved one.
    const zero = fields.find(([, known], i) => !known && /^0(?:\.0+)?(?:%| seconds?)?$/.test(shown[i]!));
    if (zero) return { status: 'FAIL', reason: 'unknown_printed_as_zero', detail: `the PDF prints ${zero[0]} as 0 for a value the take did not measure` };
    const unstated = fields.find(([, known], i) => !known && shown[i] !== PDF_NOT_MEASURED);
    if (unstated) return { status: 'FAIL', reason: 'unknown_not_stated', detail: `the PDF does not say "${PDF_NOT_MEASURED}" for ${unstated[0]}` };
    const wrong = fields.find(([, known, exact], i) => known && exact !== undefined && Number(shown[i]) !== exact);
    if (wrong) return { status: 'FAIL', reason: wrong[0] === 'Total Filler Words' ? 'total_not_counted' : 'pauses_not_saved', detail: `the PDF's ${wrong[0]} is not the saved count` };
    const rows = pdfFillerTableOf(o.text);
    const counted = new Set<string>(COUNTED_FILLER_KEYS);
    if (rows.some(([w]) => !counted.has(fillerKey(w)))) return { status: 'FAIL', reason: 'discourse_listed_as_filler', detail: 'the PDF lists a word that is not a counted filler' };
    const tableSum = rows.reduce((n, [, c]) => n + c, 0);
    if (tableSum !== (fillers.kind === 'observed' ? fillers.total : 0)) return { status: 'FAIL', reason: 'table_not_total', detail: 'the PDF\'s filler table does not add up to its saved counted total' };
    const metricsStart = o.text.indexOf('Session Metrics');
    if (metricsStart < 0) return { status: 'HOLD', reason: 'value_unread', detail: 'the PDF metric section could not be read' };
    const metricSection = o.text.slice(metricsStart).split(/Filler Word Frequency|Focus Points results|\bTranscript\b|Your Next Action|SpeakSharp|Page \d+ of/)[0];
    if (/\b(?:Session ID|Engine Details)\b/.test(metricSection)) return { status: 'FAIL', reason: 'internal_metadata_present', detail: 'the report metric section exposes unnecessary internal metadata' };
    return { status: 'PASS', reason: 'measured_only', detail: 'the PDF prints only measured numbers, "Not measured" for the rest, and only the counted fillers' };
}
