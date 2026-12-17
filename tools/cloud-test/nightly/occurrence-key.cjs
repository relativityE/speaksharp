"use strict";
/**
 * Where a nightly occurrence keeps its records on the state ref.
 *
 * A scheduled night keeps one record per UTC date, `occurrence/<date>.json`, so the schedule still runs once a day.
 * A manual run (PO, 12-15: "we can run manual nightly as many times as we want at any time we want") keeps its own
 * records keyed by its Actions run id, `occurrence/<date>-run-<runId>.json`, with `cleanup/<key>.json` and
 * `recovery/<key>/` beside it. A second manual run on the same date therefore never displaces another run's claim or
 * cleanup proof. Manual claims made before this change used the date key and are still read there.
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RUN = /^[1-9]\d{0,15}$/;
const PATH = /^occurrence\/(\d{4}-\d{2}-\d{2})(?:-run-([1-9]\d{0,15}))?\.json$/;

function occurrenceKey({ slot, runId, manual } = {}) {
    const date = typeof slot === 'string' ? slot.slice(0, 10) : '';
    if (!DATE.test(date) || typeof manual !== 'boolean' || (manual && !RUN.test(runId ?? ''))) return null;
    return manual ? `${date}-run-${runId}` : date;
}

/** The keys a stored claim may live under: its own run key first, then the date key. */
function claimKeys(claim) {
    const date = typeof claim?.slot === 'string' ? claim.slot.slice(0, 10) : '';
    if (!DATE.test(date)) return [];
    return RUN.test(claim?.runId ?? '') ? [`${date}-run-${claim.runId}`, date] : [date];
}

/**
 * The key of the occurrence file in a listed state tree that holds this claim, or null. Run ids are unique, so the run
 * key can only hold this run's claim; the date key is the scheduled night or a manual claim made before this change.
 * Callers still compare the stored bytes with the claim before writing anything beside it.
 */
function claimKeyIn(tree, claim) {
    if (!Array.isArray(tree)) return null;
    for (const key of claimKeys(claim))
        if (tree.some(item => item?.path === `occurrence/${key}.json` && item.type === 'blob')) return key;
    return null;
}

/** Parse an occurrence path into { key, date, runId } (runId null for a date key), or null. */
function parseOccurrencePath(path) {
    const m = PATH.exec(path ?? '');
    return m ? { key: m[2] ? `${m[1]}-run-${m[2]}` : m[1], date: m[1], runId: m[2] ?? null } : null;
}

module.exports = { occurrenceKey, claimKeys, claimKeyIn, parseOccurrencePath };
