"use strict";
/**
 * Which receipt steps a selected nightly's journey must record before it may stop early (tests/live/helpers/rwtCheckpointStop.ts), and what
 * its receipt then says about a leg it never entered. Pure: the verified plan and one receipt in, names out.
 */
const { verifyPlan, isFailedLegsPlan, TEST_SEP } = require('./test-selection.cjs');
const { sourcesOf, RECEIPT_STEPS, unavailableReason } = require('./planned-checks.cjs');
const { ORDINARY_ROW_ALLOWLIST, SETUP_STEPS } = require('./coaching-row-allowlist.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { J8_RECEIPT_MAP, takesNeverBegan } = require('./j8-receipt-mapping.cjs');

/** The dispatches whose journey calls stopAtCheckpoint between its steps. Every other leg always runs its whole journey. */
const CHECKPOINT_DISPATCHES = Object.freeze(['J1', 'J1.c', 'J1.d', 'J3.a', 'J3.b', 'J8', 'J4.b', 'J5.a', 'J5.b', 'J6', 'J7.a']);
/**
 * The checks of an ordinary leg that its journey records before a place it can stop at. Every other check of the leg (its finalization's own rows
 * included) keeps the whole journey.
 */
const ORDINARY_STOP_ROWS = Object.freeze({
    'J1.c': Object.freeze(['j1c-fixture-first-take-saved']),
    'J1.d': Object.freeze(['j1d-fixture-three-takes-saved']),
    'J4.b': Object.freeze(['completion-request-altered-once', 'recovery-banner-is-truthful', 'no-discard-after-the-save-resolves',
        'retry-save-leaves-one-saved-session', 'retry-save-saved-the-exact-payload-once', 'open-mic-start-no-clarity-score']),
    'J5.a': Object.freeze(['cold-start-is-pending', 'start-transition-observed', 'abandoned-start-settles-after-leaving', 'leaving-pending-start-releases-microphone',
        'leaving-pending-start-creates-no-session', 'return-to-open-mic-exposes-truthful-start-state', 'return-does-not-resume-abandoned-recording']),
    'J5.b': Object.freeze(['cold-first-press-mic-disabled-while-loading', 'no-sound-before-recording-said-and-recovers', 'take-is-recording-before-leaving', 'muted-mic-said-and-clears', 'leave-prompt-answered-leave',
        'leaving-mid-recording-releases-the-microphone', 'return-does-not-resume-the-abandoned-take', 'leaving-saved-the-left-take', 'recovery-notice-is-truthful']),
    'J6': Object.freeze(['enforcement-on-for-this-run', 'second-tab-refused', 'other-device-refused', 'try-again-still-refused', 'first-browser-take-saved-once',
        'first-browser-review-shows-saved-values', 'first-browser-take-reopens']),
    'J7.a': Object.freeze(['blocked-microphone-is-stated-truthfully', 'no-take-is-saved-after-the-blocked-start']),
});
/** The account and first save that every check of a leg rests on, under this assertion in each leg's own list. */
const SETUP_ROW = 'owner-bound';
/** J8.a's last step. J8 has one stop, right after it, and only J8.a's own checks may ask for it. */
const J8A_LAST_STEP = 'J8.a: no coaching before any take';
/** Journey-wide end checks: they speak for the journey that ran, so a pick of one keeps the whole journey. */
const J8_WHOLE_JOURNEY_ROWS = Object.freeze(['no-cloud-stt', 'owned-pages-closed']);
const j8Steps = (picked, rows) => (picked.length === 1 && picked[0] === 'J8.a' && rows.every((r) => Object.hasOwn(J8_RECEIPT_MAP['J8.a'], r)
    && !J8_WHOLE_JOURNEY_ROWS.includes(r.split(':').pop())) ? [J8A_LAST_STEP] : null);
/** The picked rows' own receipt steps and the leg's setup steps, or null when any picked row is recorded after the last stop. */
function ordinarySteps(leg, rows) {
    if (rows.length === 0 || !rows.every((r) => ORDINARY_STOP_ROWS[leg].includes(r))) return null;
    const suite = Object.keys(DISPATCHES.find((d) => d.id === leg).suites)[0];
    const steps = [...ORDINARY_ROW_ALLOWLIST.get(suite)].filter(([, of]) => rows.includes(of.id)).map(([step]) => step);
    return [...Object.values(SETUP_STEPS), ...steps].sort();
}
const legsOf = (dispatch) => Object.values(DISPATCHES.find((d) => d.id === dispatch)?.suites ?? {}).flat();

/**
 * The sorted steps for one dispatch, or null: run the whole journey. Null for a full nightly, for the failed-legs diagnostic, and whenever a
 * leg of the dispatch is asked for whole or is needed by another one, because then every step of that leg is owed.
 */
function checkpointSteps(plan, dispatch) {
    if (!CHECKPOINT_DISPATCHES.includes(dispatch) || !verifyPlan(plan) || plan.scope !== 'subset' || isFailedLegsPlan(plan)) return null;
    const legs = legsOf(dispatch);
    const picked = legs.filter((leg) => plan.reportFilters.includes(leg));
    if (picked.length === 0 || legs.some((leg) => !picked.includes(leg) && !plan.companions?.includes(leg))) return null;
    if (Object.hasOwn(ORDINARY_STOP_ROWS, dispatch)) return ordinarySteps(dispatch, plan.tests.filter((t) => t.split(TEST_SEP)[0] === dispatch).map((t) => t.split(TEST_SEP)[1]));
    if (dispatch === 'J8') return j8Steps(picked, plan.tests.filter((t) => t.split(TEST_SEP)[0] === 'J8.a').map((t) => t.split(TEST_SEP)[1]));
    const steps = picked.flatMap((leg) => [SETUP_ROW, ...plan.tests.filter((t) => t.split(TEST_SEP)[0] === leg).map((t) => t.split(TEST_SEP)[1])]
        .flatMap((row) => (unavailableReason(leg, row) ? [null] : sourcesOf(leg, row) ?? [null])));
    // A check with no listed step cannot be waited for, so nothing is stopped early on its account.
    return steps.includes(null) ? null : [...new Set(steps)].sort();
}

/** Every place J1 may stop before its repeat take, in order. The last one is the repeat itself, where J1.b begins. */
const J1_STOPS_BEFORE_REPEAT = Object.freeze([
    'row 4 — fillers against the saved row and the corpus',
    'Products menu opened on the session page (inventory, recording journey)',
    'Back from Progress restores the saved session',
    'row 6 — Analytics action, PDF, session detail and reload',
    'row 4 (continued) — known script retained, saved and reopened',
    'row 7 — share feedback',
    'row 7 — feedback diagnostic chain',
    'Progress evaluation recorded; nothing owed',
    'Practice again — Analytics action, then the completed review\'s repeat action',
]);

/**
 * ['J1.b'] when J1's receipt says outright that its repeat take never began, ['J8.b', 'J8.c'] when J8's says the same of its takes
 * (takesNeverBegan), else []. No other leg can be left untouched by a stopped journey. J1.b needs the journey's own entry witness to be exactly false, a stop at one of the places before the repeat, and no step that
 * belongs to J1.b alone. A missing, malformed, true or contradicted witness says nothing, so the leg is held.
 */
function neverEntered(dispatch, receipt) {
    if (dispatch === 'J8') return takesNeverBegan(receipt) ? ['J8.b', 'J8.c'] : [];
    if (dispatch !== 'J1' || receipt?.meta?.repeatEntered !== false || !J1_STOPS_BEFORE_REPEAT.includes(receipt.meta.checkpointStoppedBefore)
        || !Array.isArray(receipt.rows)) return [];
    const shared = new Set(Object.values(RECEIPT_STEPS['J1.a']).flat());
    const own = Object.values(RECEIPT_STEPS['J1.b']).flat().filter((s) => !shared.has(s));
    return receipt.rows.some((r) => own.includes(r?.step)) ? [] : ['J1.b'];
}
module.exports = { CHECKPOINT_DISPATCHES, J8A_LAST_STEP, J1_STOPS_BEFORE_REPEAT, ORDINARY_STOP_ROWS, SETUP_ROW, checkpointSteps, neverEntered };
