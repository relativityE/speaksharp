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

module.exports = { INSTANCE_TIMELINE_CAP, instanceTimeline };
