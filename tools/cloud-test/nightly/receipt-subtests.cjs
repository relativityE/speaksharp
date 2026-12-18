"use strict";
/**
 * Sam 12-17 20:03, option A: the plan's selectable subtests for an ordinary leg are that leg's reviewed, versioned receipt
 * row ids (coaching-row-allowlist.cjs REQUIRED_PRODUCT_IDS). They are never ids discovered from what a run returns. A leg
 * with no reviewed list keeps its journey-plan catalog rows. The catalog rows of a receipt-id leg stay visible as uncovered
 * design requirements: no reviewed mapping exists, so none of them is ever a pass. The catalog digest the plan binds covers
 * these ids, so a changed reviewed list is a different catalog (versioned), never a silently different expectation.
 */
const journeyPlan = require('./journey-plan.cjs');
const selector = require('./test-selection.cjs');
const { DISPATCHES } = require('./regression-sequence.cjs');
const { REQUIRED_PRODUCT_IDS } = require('./coaching-row-allowlist.cjs');
const { CONFIG, runnerGroups } = require('./nightly-selection-config.cjs');
const { ordinaryBrowserCommand } = require('./ordinary-browser-command.cjs');

const suitesOf = (legId) => DISPATCHES.flatMap(d => Object.entries(d.suites ?? {})
    .filter(([, legs]) => legs.includes(legId)).map(([suite]) => suite));

/** The reviewed receipt row ids of `legId`, or null when any suite bound to it has no reviewed list. */
function receiptRowsForLeg(legId) {
    const owned = suitesOf(legId);
    if (owned.length === 0 || !owned.every(s => REQUIRED_PRODUCT_IDS.has(s))) return null;
    return Object.freeze([...new Set(owned.flatMap(s => REQUIRED_PRODUCT_IDS.get(s)))]);
}

/**
 * True when the hosted report can carry an evaluated {rowId, verdict} for `legId`: the leg has reviewed receipt rows AND is
 * owned by an ordinary browser dispatch, whose collector is the only adapter that publishes evaluated rows. Coaching, trial,
 * sandbox and billing legs have no such adapter, so as a subset they could launch but never earn a row verdict (Codex P2).
 */
function hasEvaluatedRowAdapter(legId) {
    if (receiptRowsForLeg(legId) === null) return false;
    return DISPATCHES.some(d => ordinaryBrowserCommand(d.id) && Object.values(d.suites ?? {}).some(legs => legs.includes(legId)));
}

/** The selector's catalog input: reviewed receipt ids where they exist, otherwise the journey-plan rows. */
const SELECTION_PLAN = Object.freeze({
    ALL_LEGS: journeyPlan.ALL_LEGS,
    rowsForLeg: (id) => receiptRowsForLeg(id) ?? journeyPlan.rowsForLeg(id),
});

/** The journey-plan design rows of a receipt-id leg: visible as uncovered, never a pass. Empty for a catalog-row leg. */
function uncoveredDesignRows(legId) {
    return receiptRowsForLeg(legId) ? [...journeyPlan.rowsForLeg(legId)] : [];
}

/** The one catalog the coordinator plans from and the report verifies against. */
function selectionCatalog() {
    const groups = runnerGroups(DISPATCHES);
    if (!groups) return { ok: false, reason: 'selection-runner-groups-invalid' };
    return selector.buildCatalog(SELECTION_PLAN, { ...CONFIG, runnerGroups: groups });
}

module.exports = { receiptRowsForLeg, hasEvaluatedRowAdapter, uncoveredDesignRows, selectionCatalog, SELECTION_PLAN };
