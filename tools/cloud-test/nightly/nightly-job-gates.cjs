"use strict";
/**
 * The exact `needs:` and `if:` of every leg job in .github/workflows/nightly-node.yml (Sam 12-17, option B). Pure.
 *
 * A leg job runs only when the issuer admitted a full-once run, the issuer's reviewed plan (`plan_legs`) selects it, and
 * every job it WAITS ON that the plan selected proved next_safe. A job it waits on that the plan did not select imposes
 * nothing: GitHub skips it and its cleanup is recorded no-effects. A selected job it waits on that was skipped, failed or
 * unproven has no next_safe 'true', so that path stops there: a missing receipt is never read as safe.
 *
 * Layout A (PO 12-22 00:33Z, Sam's go 01:22Z): J1 then J1.e run first, one after the other. Then three lanes run side by
 * side, each one job after another: coaching (J3.a, J3.b, J8), ordinary (J4.a to J7.c, J6 taken out) and Stripe test mode
 * (J1.f/J7.d, J2, J9.a), which is the only lane that calls the local-stack workflow and so the only one inside its
 * stripe-commercial-lifecycle concurrency group. A lane job waits on J1, J1.e and every earlier job of its own lane, and on
 * nothing in another lane, so a stop in one lane never stops the others. J6 runs alone after every other leg job and waits
 * on all of them, as before. Within a lane this is the same gate as the old serial chain, never weaker.
 *
 * The job table is the cleanup writer's (WRITER_JOBS), so jobs and their legs have one source; the lanes below must
 * name every one of its jobs exactly once (checked at load). Adding a leg job is a workflow edit, a WRITER_JOBS row and a
 * place in LAYOUT.
 */
const { WRITER_JOBS } = require('./nightly-cleanup-writer-cli.cjs');

const ISSUER = 'reviewed-browser-issuer';
const I = `needs.${ISSUER}.outputs`;
const selected = (leg) => `contains(fromJSON(${I}.plan_legs), '${leg}')`;
/** Every leg job, in the writer's record order, with the one leg that selects it (a job always runs all its legs together). */
const LEG_JOBS = Object.freeze(WRITER_JOBS.map(row => Object.freeze({ job: row.job, leg: row.legs[0], legs: [...row.legs] })));

const LAYOUT = Object.freeze({
    prefix: Object.freeze(['coaching-j1', 'trial-j1-e']),
    lanes: Object.freeze({
        coaching: Object.freeze(['coaching-j3-a', 'coaching-j3-b', 'coaching-j8']),
        ordinary: Object.freeze(['ordinary-j4-a', 'ordinary-j4-b', 'ordinary-j5-a', 'ordinary-j5-b', 'ordinary-j5-c',
            'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c']),
        stripe: Object.freeze(['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a']),
    }),
    last: 'ordinary-j6',
});
const LANE_JOBS = Object.freeze(Object.values(LAYOUT.lanes).flat());
const LAYOUT_JOBS = Object.freeze([...LAYOUT.prefix, ...LANE_JOBS, LAYOUT.last]);
{
    const want = LEG_JOBS.map(j => j.job).sort();
    if (new Set(LAYOUT_JOBS).size !== LAYOUT_JOBS.length || JSON.stringify([...LAYOUT_JOBS].sort()) !== JSON.stringify(want))
        throw new Error('nightly layout must name every leg job exactly once');
}

/** The lane a job runs in: 'prefix', a lane name, or 'last'; null for a job that is not a leg job. */
function laneOf(job) {
    if (LAYOUT.prefix.includes(job)) return 'prefix';
    if (job === LAYOUT.last) return 'last';
    return Object.entries(LAYOUT.lanes).find(([, jobs]) => jobs.includes(job))?.[0] ?? null;
}

/** The leg jobs `job` waits on, in a fixed order (prefix, then its own lane's earlier jobs; J6: every other leg job). */
function waitsOn(job) {
    const lane = laneOf(job);
    if (lane === null) return null;
    if (lane === 'prefix') return LAYOUT.prefix.slice(0, LAYOUT.prefix.indexOf(job));
    if (lane === 'last') return [...LAYOUT.prefix, ...LANE_JOBS];
    const own = LAYOUT.lanes[lane];
    return [...LAYOUT.prefix, ...own.slice(0, own.indexOf(job))];
}

function needsFor(job) {
    const before = waitsOn(job);
    return before === null ? null : [ISSUER, ...before];
}

const legOf = (job) => LEG_JOBS.find(j => j.job === job).leg;
function gateFor(job) {
    const before = waitsOn(job);
    if (before === null) return null;
    const terms = [...(before.length === 0 ? [] : ['!cancelled()']), `${I}.run_mode == 'full-once'`, `${I}.admitted == 'true'`,
        selected(legOf(job)),
        ...before.map(e => `(!${selected(legOf(e))} || needs.${e}.outputs.next_safe == 'true')`)];
    return terms.join(' && ');
}

module.exports = { ISSUER, LEG_JOBS, LAYOUT, LAYOUT_JOBS, laneOf, waitsOn, needsFor, gateFor, selected };

/**
 * The selected jobs that refused `job` under its own gate (gateFor): every job it waits on that the plan selected and whose
 * next_safe is not exactly 'true'. Pure, and the same terms as gateFor, so the report can name WHY a leg did not run
 * instead of a quiet NOT RUN. `nextSafe`: job name → its next_safe output as GitHub gives it (absent or '' when the job was
 * skipped or never wrote it). Empty when the job's predecessors did not stop it; null for a job that is not a leg job.
 */
function refusedBy(job, { planLegs, nextSafe } = {}) {
    const before = waitsOn(job);
    if (before === null) return null;
    const plan = Array.isArray(planLegs) ? planLegs : [];
    return before.filter(e => plan.includes(legOf(e)) && (nextSafe?.[e] ?? '') !== 'true');
}

module.exports.refusedBy = refusedBy;
module.exports.legOf = legOf;
