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
// J6 G0 diagnostic (Sam, 20 Dec): of the unanswered calls, how many were followed by an OBSERVED new-document load in tab A, and
// the first such document's page kind, from a closed set. No-load-seen is not proof the page stayed (an interrupted or unobserved
// load counts there). Counts must add up to the unanswered total; `none` exactly when no load was observed after any of them.
const LEAVE_COUNTS = Object.freeze(['g0UnansweredAfterLoadSeen', 'g0UnansweredNoLoadSeen']);
const LEAVE_KINDS = Object.freeze(['signin', 'signup', 'session', 'home', 'other', 'none']);
const LEAVE_KEYS = Object.freeze([...LEAVE_COUNTS, 'g0LeaveTo']);
// Receipts written before the leave fields (e.g. run 50672132865) keep their exact legacy shape; a receipt carrying any leave
// field must carry all three, validated together. A partial extension is rejected.
const LEGACY_TRACE_GAP_KEYS = Object.freeze(['g0TraceOverflow', ...GAP_COUNTS, ...DRAIN_KEYS]);
const TRACE_GAP_KEYS = Object.freeze([...LEGACY_TRACE_GAP_KEYS, ...LEAVE_KEYS]);
// #2262 review item 4: each unanswered close labelled by its transport. The sign-out's direct keepalive close carries no
// `X-Client-Info` header; the SDK's close (the lease release) does. Both counts or neither, after the leave fields, summing
// to the unanswered-close total. Receipts without them keep their earlier exact shapes.
const TRANSPORT_KEYS = Object.freeze(['g0UnansweredCloseDirect', 'g0UnansweredCloseSdk']);
const TRANSPORT_TRACE_GAP_KEYS = Object.freeze([...TRACE_GAP_KEYS, ...TRANSPORT_KEYS]);

function instanceTraceGaps(value, fromEvidence = false) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const leaveFields = LEAVE_KEYS.filter(k => Object.hasOwn(value, k)).length;
    if (leaveFields !== 0 && leaveFields !== LEAVE_KEYS.length) return null;
    const transportFields = TRANSPORT_KEYS.filter(k => Object.hasOwn(value, k)).length;
    if (transportFields !== 0 && (transportFields !== TRANSPORT_KEYS.length || leaveFields === 0)) return null;
    const keys = leaveFields === 0 ? LEGACY_TRACE_GAP_KEYS : transportFields === 0 ? TRACE_GAP_KEYS : TRANSPORT_TRACE_GAP_KEYS;
    if ((!fromEvidence && Object.keys(value).length !== keys.length)
        || !keys.every(k => Object.hasOwn(value, k))
        || typeof value.g0TraceOverflow !== 'boolean'
        || !DRAIN_KEYS.every(k => value[k] === 'settled' || value[k] === 'timeout')) return null;
    const bounded = k => Number.isInteger(value[k]) && value[k] >= 0 && value[k] <= TRACE_GAP_CAP;
    const unanswered = UNANSWERED_GAPS.reduce((sum, k) => sum + value[k], 0);
    if (!GAP_COUNTS.every(bounded) || unanswered > TRACE_GAP_CAP) return null;
    if (keys === TRANSPORT_TRACE_GAP_KEYS && (!TRANSPORT_KEYS.every(bounded)
        || value.g0UnansweredCloseDirect + value.g0UnansweredCloseSdk !== value.g0UnansweredClose)) return null;
    if (keys !== LEGACY_TRACE_GAP_KEYS && (!LEAVE_COUNTS.every(bounded)
        || value.g0UnansweredAfterLoadSeen + value.g0UnansweredNoLoadSeen !== unanswered
        || !LEAVE_KINDS.includes(value.g0LeaveTo) || (value.g0LeaveTo === 'none') !== (value.g0UnansweredAfterLoadSeen === 0))) return null;
    return Object.fromEntries(keys.map(k => [k, value[k]]));
}

module.exports = { INSTANCE_TIMELINE_CAP, instanceTimeline, instanceTraceGaps };
