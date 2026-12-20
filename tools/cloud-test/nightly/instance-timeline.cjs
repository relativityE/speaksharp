"use strict";
// J6 G0 (Sam, 12-18): the content-free timeline of one page's app-instance calls, as the live helper records it
// (tests/live/helpers/rwtOneInstance.ts encodeInstanceTrace: `op:status:result:doc:login`, comma-joined). Rebuilt here from
// fixed words only, capped to the last INSTANCE_TIMELINE_CAP calls, and all-or-nothing: one malformed or extra part drops the
// whole timeline, so no free value can ride along. Published only for a non-passing G0 row.
const INSTANCE_TIMELINE_CAP = 12;
const MAX_ENCODED = 1024;
const WORDS = Object.freeze({ op: ['open', 'renew', 'close', 'release', 'handoff'], result: ['true', 'false', 'null', 'other', 'unobserved'],
    doc: ['first', 'later', 'unknown'], login: ['same', 'stale', 'new', 'unknown'] });

function instanceTimeline(value) {
    // An already-parsed timeline (the runner's, re-validated at the upload boundary) is re-encoded from its five fields only,
    // then parsed with the same rules: any other key or value fails the parse.
    const encoded = Array.isArray(value)
        ? value.map((e) => (typeof e === 'object' && e !== null && Object.keys(e).length === 5
            ? [e.op, e.status === null ? '-' : e.status, e.result, e.doc, e.login].join(':') : '')).join(',')
        : value;
    if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > MAX_ENCODED) return null;
    const out = [];
    for (const step of encoded.split(',').slice(-INSTANCE_TIMELINE_CAP)) {
        const parts = step.split(':');
        if (parts.length !== 5) return null;
        const [op, status, result, doc, login] = parts;
        if (!(status === '-' || /^[1-5]\d\d$/.test(status))) return null;
        const entry = { op, status: status === '-' ? null : Number(status), result, doc, login };
        if (!Object.keys(WORDS).every((k) => WORDS[k].includes(entry[k]))) return null;
        out.push(entry);
    }
    return out;
}

// Match the browser capture's bounded 2 * INSTANCE_TRACE_CAP; no raw evidence is published.
const TRACE_GAP_CAP = 2 * INSTANCE_TIMELINE_CAP;
const UNANSWERED_GAPS = Object.freeze(['g0UnansweredOpen', 'g0UnansweredRenew', 'g0UnansweredClose', 'g0UnansweredRelease', 'g0UnansweredHandoff']);
const GAP_COUNTS = Object.freeze(['g0UnreadBodies', ...UNANSWERED_GAPS]);
const DRAIN_KEYS = Object.freeze(['g0FirstDrain', 'g0FinalDrain']);
const TRACE_GAP_KEYS = Object.freeze(['g0TraceOverflow', ...GAP_COUNTS, ...DRAIN_KEYS]);

function instanceTraceGaps(value, fromEvidence = false) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    if ((!fromEvidence && Object.keys(value).length !== TRACE_GAP_KEYS.length)
        || !TRACE_GAP_KEYS.every(k => Object.hasOwn(value, k))
        || typeof value.g0TraceOverflow !== 'boolean'
        || !DRAIN_KEYS.every(k => value[k] === 'settled' || value[k] === 'timeout')) return null;
    const bounded = k => Number.isInteger(value[k]) && value[k] >= 0 && value[k] <= TRACE_GAP_CAP;
    if (!GAP_COUNTS.every(bounded)
        || UNANSWERED_GAPS.reduce((sum, k) => sum + value[k], 0) > TRACE_GAP_CAP) return null;
    return Object.fromEntries(TRACE_GAP_KEYS.map(k => [k, value[k]]));
}

module.exports = { INSTANCE_TIMELINE_CAP, instanceTimeline, instanceTraceGaps };
