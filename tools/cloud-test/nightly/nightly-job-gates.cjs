"use strict";
/**
 * The exact `needs:` and `if:` of every leg job in .github/workflows/nightly-node.yml (Sam 12-17, option B). Pure.
 *
 * A leg job runs only when the issuer admitted a full-once run, the issuer's reviewed plan (`plan_legs`) selects it, and
 * every EARLIER job the plan selected proved next_safe. An earlier job the plan did not select imposes nothing: GitHub
 * skips it and its cleanup is recorded no-effects. A selected earlier job that was skipped, failed or unproven has no
 * next_safe 'true', so the chain stops there: a missing receipt is never read as safe. For the full plan every earlier job
 * is selected, so this is the same gate as before (each job after every earlier job's next_safe), never weaker.
 *
 * The job table is the cleanup writer's (WRITER_JOBS), so jobs, their legs and their order have one source. Adding a leg
 * job is a workflow edit plus this table; adding a test to an existing leg is not.
 */
const { WRITER_JOBS } = require('./nightly-cleanup-writer-cli.cjs');

const ISSUER = 'reviewed-browser-issuer';
const I = `needs.${ISSUER}.outputs`;
const selected = (leg) => `contains(fromJSON(${I}.plan_legs), '${leg}')`;
/** Every leg job, in run order, with the one leg that selects it (a job always runs all of its legs together). */
const LEG_JOBS = Object.freeze(WRITER_JOBS.map(row => Object.freeze({ job: row.job, leg: row.legs[0], legs: [...row.legs] })));

function needsFor(job) {
    const i = LEG_JOBS.findIndex(j => j.job === job);
    if (i < 0) return null;
    return [ISSUER, ...LEG_JOBS.slice(0, i).map(j => j.job)];
}

function gateFor(job) {
    const i = LEG_JOBS.findIndex(j => j.job === job);
    if (i < 0) return null;
    const terms = [...(i === 0 ? [] : ['!cancelled()']), `${I}.run_mode == 'full-once'`, `${I}.admitted == 'true'`,
        selected(LEG_JOBS[i].leg),
        ...LEG_JOBS.slice(0, i).map(e => `(!${selected(e.leg)} || needs.${e.job}.outputs.next_safe == 'true')`)];
    return terms.join(' && ');
}

module.exports = { ISSUER, LEG_JOBS, needsFor, gateFor, selected };
