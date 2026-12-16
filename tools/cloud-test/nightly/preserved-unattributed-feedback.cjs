"use strict";
/**
 * One-run exception for the ownerless synthetic feedback reports found after manual nightly run 49809044924 attempt 1
 * (Sam, 12-16). Those reports can no longer be tied to any run, so the run-wide inventory reads them as unreadable, never zero.
 * This pin does not delete, clear or zero them: it lets that one run's inventory report them as PRESERVED (an exact, known set
 * left intact), as its own outcome. All-zero CLEARED is unchanged; no other run, attempt or slot can use the pin.
 *
 * Fail-closed:
 *   - `digest: null` = disabled. The inventory behaves exactly as before. The digest needs one separately approved
 *     count-and-digest read (no ids), so it ships disabled.
 *   - A non-null pin that is not exactly well-formed is malformed: the feedback source is unreadable, never zero.
 *   - With the pin active, the set must be read in ONE bounded snapshot (rows and the exact count in the same response) and
 *     match the pinned count and digest exactly. Zero rows, one more, one less, or the same count with a different id is set
 *     drift, never zero and never cleared.
 *
 * The digest is sha256 of the lowercase ids, sorted by code point (the same order as COLLATE "C"), joined by "\n". Ids are
 * never logged or returned; callers see counts, the digest and literal reasons only.
 */
const crypto = require('node:crypto');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const RUN = /^[1-9]\d{0,15}$/;
const SLOT = /^\d{4}-\d{2}-\d{2}T03:00:00Z$/;
/** The snapshot asks for at most this many rows; a larger set is malformed, never truncated into a match. */
const PRESERVED_SNAPSHOT_BOUND = 200;

const PRESERVED_UNATTRIBUTED_PIN = Object.freeze({
    slot: '2026-12-16T03:00:00Z',
    runId: '49809044924',
    attempt: 1,
    count: 33,
    digest: null,
});

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 'disabled' (digest null), 'active' (every field exact) or 'malformed' (anything else). */
function preservedPinState(pin) {
    if (!plain(pin)) return 'malformed';
    if (pin.digest === null && Object.keys(pin).length === 5) return 'disabled';
    const exact = Object.keys(pin).sort().join() === 'attempt,count,digest,runId,slot';
    return exact && SLOT.test(pin.slot ?? '') && RUN.test(pin.runId ?? '') && pin.attempt === 1 && Number.isSafeInteger(pin.count) &&
        pin.count > 0 && pin.count <= PRESERVED_SNAPSHOT_BOUND && HEX64.test(pin.digest ?? '') ? 'active' : 'malformed';
}

/** The pin applies only to its own run, attempt and slot: never replayed under another target. */
const preservedPinMatchesTarget = (pin, target) => plain(pin) && plain(target) && pin.slot === target.slot &&
    pin.runId === target.runId && pin.attempt === target.attempt;

function digestPreservedIds(ids) {
    const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return crypto.createHash('sha256').update(sorted.join('\n'), 'utf8').digest('hex');
}

/**
 * Judge ONE snapshot answer `{ data, count, error }` against an active pin. Returns `{ ok: true, unresolved, digest }` or
 * `{ ok: false, reason }` with a literal reason. Never returns ids.
 */
function judgePreservedSnapshot(answer, pin) {
    if (preservedPinState(pin) !== 'active') return { ok: false, reason: 'feedback_malformed' };
    if (!plain(answer) || answer.error) return { ok: false, reason: 'feedback_error' };
    const { data, count } = answer;
    if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) return { ok: false, reason: 'feedback_malformed' };
    if (count > PRESERVED_SNAPSHOT_BOUND || data.length > PRESERVED_SNAPSHOT_BOUND) return { ok: false, reason: 'feedback_malformed' };
    if (count !== data.length) return { ok: false, reason: 'feedback_read_drift' };
    const ids = data.map((row) => (plain(row) && typeof row.id === 'string' ? row.id : null));
    if (!ids.every((id) => id !== null && UUID.test(id)) || new Set(ids).size !== ids.length) return { ok: false, reason: 'feedback_malformed' };
    const digest = digestPreservedIds(ids);
    if (count !== pin.count || digest !== pin.digest) return { ok: false, reason: 'feedback_set_drift' };
    return { ok: true, unresolved: count, digest };
}

module.exports = {
    PRESERVED_UNATTRIBUTED_PIN, PRESERVED_SNAPSHOT_BOUND, preservedPinState, preservedPinMatchesTarget, digestPreservedIds,
    judgePreservedSnapshot,
};
