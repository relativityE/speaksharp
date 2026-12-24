/**
 * J9.a (nightly audit Dec 23, #24): the Progress list's own numbers for the two sessions this journey owns, read from each row's
 * labelled cells (`session-history-item-<id>`, AnalyticsDashboard.tsx RowMetric; the same locator analytics-truth.e2e uses).
 * The older row was seeded with fixed metrics and no filler map or clarity; the newest is a real save read back from the server.
 *  - Pace (wpm): older = the seeded wpm, newest = its saved wpm (#24).
 *  - Fillers (/min) on the seeded row: never a number, since nothing was measured (guard only; the reason it must show, and the
 *    pauses and filler-rate values against the saved row, are rwtDeliveryMarkers.ts over #2300's session-row-* markers).
 *  - Clear delivery: #2300 (PO Dec 22: clarity is diagnostic only) took the clarity cell off every row, so a row that shows one
 *    again FAILs. `clarityCells` is the number of "Clear delivery" cells in the row (counted, no wait); null when unread.
 * Returns the first failure as a content-free code, or null. An unread cell is its own code: missing evidence never passes.
 */
export interface ProgressRowCells { pace: string | null; fillers: string | null; clarityCells: number | null }

const NUMBER = /^-?\d+(?:\.\d+)?$/;

export function progressRowValuesFailure(rows: { older: ProgressRowCells | null; newest: ProgressRowCells | null },
    saved: { olderWpm: number; newestWpm: number | null }): string | null {
    if (!rows.older || rows.older.pace === null) return 'progress_older_row_unread';
    if (!rows.newest || rows.newest.pace === null) return 'progress_newest_row_unread';
    if (!Number.isFinite(saved.newestWpm)) return 'progress_newest_saved_wpm_unread';
    if (rows.older.pace !== String(saved.olderWpm)) return 'progress_older_pace_not_saved';
    if (rows.newest.pace !== String(saved.newestWpm)) return 'progress_newest_pace_not_saved';
    if (rows.older.fillers === null || rows.older.clarityCells === null || rows.newest.clarityCells === null) return 'progress_older_row_unread';
    if (NUMBER.test(rows.older.fillers)) return 'progress_older_fillers_invented';
    if (rows.older.clarityCells > 0) return 'progress_older_clarity_shown';
    if (rows.newest.clarityCells > 0) return 'progress_newest_clarity_shown';
    return null;
}
