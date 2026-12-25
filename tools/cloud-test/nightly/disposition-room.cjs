"use strict";
/** Every reader refuses a disposition over 8,192 bytes, so evidence must never be what makes a leg unreadable. */
const DISPOSITION_ROOM = 7800; // the coaching CLI adds its binding, its route and one digest after this.
/**
 * `disposition` with each evidence field added in order while the file still fits. `fields` maps a key to its forms, fullest first; an
 * absent or empty value adds nothing. A field published in a shorter form, or left out, is counted in `evidenceLeftOut`.
 */
function withEvidence(disposition, fields) {
    let out = disposition, left = 0;
    for (const [key, forms] of Object.entries(fields)) {
        if (forms[0] === null || forms[0] === undefined || (Array.isArray(forms[0]) && !forms[0].length)) continue;
        const fits = forms.findIndex((v) => Buffer.byteLength(JSON.stringify({ ...out, [key]: v, evidenceLeftOut: 9 })) + 1 <= DISPOSITION_ROOM);
        if (fits >= 0) out = { ...out, [key]: forms[fits] };
        if (fits !== 0) left += 1;
    }
    return left ? { ...out, evidenceLeftOut: left } : out;
}
module.exports = { DISPOSITION_ROOM, withEvidence };
