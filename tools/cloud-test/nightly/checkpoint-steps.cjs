"use strict";
/**
 * Which receipt steps a selected nightly's journey must record before it may stop early (tests/live/helpers/rwtCheckpointStop.ts), and what
 * its receipt then says about a leg it never entered. Pure: the verified plan and one receipt in, names out.
 */
const { verifyPlan, isFailedLegsPlan, TEST_SEP } = require('./test-selection.cjs');
const { sourcesOf, RECEIPT_STEPS, unavailableReason } = require('./planned-checks.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');

/** The dispatches whose journey calls stopAtCheckpoint between its steps. Every other leg always runs its whole journey. */
const CHECKPOINT_DISPATCHES = Object.freeze(['J1', 'J3.a', 'J3.b']);
/** The account and first save that every check of a leg rests on, under this assertion in each leg's own list. */
const SETUP_ROW = 'owner-bound';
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
    const steps = picked.flatMap((leg) => [SETUP_ROW, ...plan.tests.filter((t) => t.split(TEST_SEP)[0] === leg).map((t) => t.split(TEST_SEP)[1])]
        .flatMap((row) => (unavailableReason(leg, row) ? [null] : sourcesOf(leg, row) ?? [null])));
    // A check with no listed step cannot be waited for, so nothing is stopped early on its account.
    return steps.includes(null) ? null : [...new Set(steps)].sort();
}

/**
 * The legs of a dispatch that its one receipt shows were never entered: the journey stopped at its checkpoint and recorded none of the steps
 * that belong to that leg alone. Empty unless the receipt itself says where it stopped.
 */
function neverEntered(dispatch, receipt) {
    if (!CHECKPOINT_DISPATCHES.includes(dispatch) || typeof receipt?.meta?.checkpointStoppedBefore !== 'string' || !Array.isArray(receipt.rows)) return [];
    const stepsOf = (leg) => new Set(Object.values(RECEIPT_STEPS[leg]).flat());
    const legs = legsOf(dispatch);
    return legs.filter((leg) => {
        const others = legs.filter((l) => l !== leg).map(stepsOf);
        const own = [...stepsOf(leg)].filter((s) => !others.some((o) => o.has(s)));
        return others.length > 0 && own.length > 0 && !receipt.rows.some((r) => own.includes(r?.step));
    });
}
module.exports = { CHECKPOINT_DISPATCHES, SETUP_ROW, checkpointSteps, neverEntered };
