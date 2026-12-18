"use strict";
/**
 * The nightly selections config (Sam 12-17, option B: the nightly coordinator calls the selector and records the plan).
 * Data only. Adding a compatible test is a journey-plan or config change; adding a leg type still needs its adapter and job.
 *
 * Runner groups are DERIVED from regression-sequence.cjs DISPATCHES (every dispatch that runs two or more legs in one
 * Playwright test). `extraRunnerGroups` lists only the shared jobs that live outside DISPATCHES, each with the workflow job
 * that runs it, so a drift test can check the job still runs exactly those legs together.
 */
const EXTRA_RUNNER_GROUPS = Object.freeze([
    Object.freeze({ legs: Object.freeze(['J1.f', 'J7.d']), job: 'sandbox-deletion' }),
]);

const CONFIG = Object.freeze({
    /** Legs switched off without a code change (none today). */
    disabled: Object.freeze([]),
    /** Feature tag -> leg or LEG::row ids. Empty until a subset is asked for; the selector refuses unknown tags. */
    tags: Object.freeze({}),
    /** Named selections: name -> { ids, tags }. Empty until one is agreed. */
    named: Object.freeze({}),
});

/** Runner groups for buildCatalog: multi-leg dispatches plus the extra shared jobs. Refuses overlap or a one-leg group. */
function runnerGroups(dispatches, extra = EXTRA_RUNNER_GROUPS) {
    if (!Array.isArray(dispatches)) return null;
    const groups = dispatches.map(d => [...new Set(Object.values(d?.suites ?? {}).flat())]).filter(g => g.length >= 2);
    for (const e of extra) groups.push([...e.legs]);
    const seen = new Set();
    for (const g of groups) for (const id of g) { if (seen.has(id)) return null; seen.add(id); }
    return groups.map(g => [...g].sort());
}

module.exports = { CONFIG, EXTRA_RUNNER_GROUPS, runnerGroups };
