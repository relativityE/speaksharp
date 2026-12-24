"use strict";
/**
 * The nightly's time limit: strictly under 60 minutes from the run's creation through the verified report AND the cleanup
 * record, or the run is not a pass. Pure. GitHub's own run creation time and its job list for attempt 1 are the only inputs.
 *
 * - WITHIN: every time is possible, both closing jobs (the report and the cleanup writer) are in the list exactly once and
 *   succeeded, and the last job to finish (this gate aside) finished less than 60:00 after the run was created.
 * - OVER: the last job finished 60:00 or more after creation. Over is never a pass.
 * - NOT_PROVEN: a time is unreadable or impossible (a job, other than one GitHub skipped, with no readable start, or that starts
 *   before the run was created, ends before it was created, or starts after it ended), or a closing job is missing,
 *   duplicated, unfinished or did not succeed, or another job is unfinished. Never a pass.
 * Elapsed time is whole seconds, shown as MM:SS, so 59:59 and 60:00 never read the same.
 */
const LIMIT_MINUTES = 60;
const GATE_JOB = 'nightly-duration-gate';
const CLOSING_JOBS = Object.freeze(['nightly-journey-report', 'nightly-cleanup-writer']);
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const ms = (t) => (typeof t === 'string' && TIME.test(t) ? Date.parse(t) : NaN);
const clock = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

function runDuration({ createdAt, jobs, limitMinutes = LIMIT_MINUTES } = {}) {
    const out = (verdict, reason, seconds = null) => ({ schema: 'nightly-duration/v2', verdict, reason, seconds,
        elapsed: seconds === null ? null : clock(seconds), limitMinutes });
    const start = ms(createdAt);
    if (!Number.isFinite(start) || !Array.isArray(jobs)) return out('NOT_PROVEN', 'run-times-unreadable');
    // A job GitHub skipped never ran: its times say nothing about the run (GitHub can stamp it as starting after it ended, or
    // give it none), so it is left out of every check and of the elapsed time. Every other job must have a readable start, and
    // must not start before the run was created, end before it was created, or start after it ended.
    const others = jobs.filter(j => j && j.name !== GATE_JOB && j.conclusion !== 'skipped');
    for (const j of others) {
        const begun = ms(j.started_at), ended = ms(j.completed_at);
        if (!Number.isFinite(begun)) return out('NOT_PROVEN', 'a-job-start-unreadable');
        if (begun < start) return out('NOT_PROVEN', 'a-job-starts-before-run-creation');
        if (Number.isFinite(ended) && ended < start) return out('NOT_PROVEN', 'a-job-ends-before-run-creation');
        if (Number.isFinite(ended) && begun > ended) return out('NOT_PROVEN', 'a-job-starts-after-it-ends');
    }
    const ends = others.map(j => ms(j.completed_at)).filter(Number.isFinite);
    // The last job to finish, among the jobs that finished: an unfinished job can only make the run longer.
    const seconds = ends.length ? Math.floor((Math.max(...ends) - start) / 1000) : null;
    if (seconds !== null && seconds >= limitMinutes * 60) return out('OVER', 'at-or-over-the-limit', seconds);
    for (const name of CLOSING_JOBS) {
        const own = others.filter(j => j.name === name);
        if (own.length !== 1) return out('NOT_PROVEN', `${name}-${own.length ? 'duplicated' : 'missing'}`, seconds);
        if (!Number.isFinite(ms(own[0].completed_at))) return out('NOT_PROVEN', `${name}-unfinished`, seconds);
        if (own[0].conclusion !== 'success') return out('NOT_PROVEN', `${name}-not-successful`, seconds);
    }
    if (others.some(j => !Number.isFinite(ms(j.completed_at)))) return out('NOT_PROVEN', 'a-job-unfinished', seconds);
    return out('WITHIN', 'under-the-limit', seconds);
}

function renderRunDuration(d) {
    const took = d.elapsed === null ? 'unavailable' : `${d.elapsed} (${d.seconds} s)`;
    const verdict = d.verdict === 'WITHIN' ? 'under the limit'
        : d.verdict === 'OVER' ? `OVER: ${d.limitMinutes}:00 or more is not under the limit, so the nightly is not a pass`
            : `not proven (${d.reason}): the nightly is not a pass`;
    return [`### Nightly duration: ${took}, limit under ${d.limitMinutes}:00, from run creation through the report and the cleanup record`, '', `Result: ${verdict}.`].join('\n');
}

module.exports = { runDuration, renderRunDuration, LIMIT_MINUTES, GATE_JOB, CLOSING_JOBS };
