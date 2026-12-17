// The caller must independently authenticate the workflow and verify the exact
// checkout/artifact. This selects the only prior run it may try to verify.
import { REQUIRED_RELEASE_JOBS } from '../production-release-policy.mjs';
const SHA = /^[a-f0-9]{40}$/;
const isSha = value => typeof value === 'string' && SHA.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const review = new Set(['exact-head-review-qualification', 'merge-qualification']);
export const READY_REUSE_REQUIRED = Object.freeze([
    ...REQUIRED_RELEASE_JOBS.filter(name => !review.has(name)),
    'scope', 'report', 'quality', 'sca-osv', 'zero-reference scan', 'deps-prep (U3 reviewed head)', 'cross-page-evidence',
]);
const WORKFLOW = '.github/workflows/ci.yml';
const newestFirst = (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id;
const hold = reason => ({ eligible: false, reason });

export function priorReadyRun({ history, currentRunId, head, repository }) {
    if (!positive(currentRunId) || !isSha(head) || !Array.isArray(history?.workflow_runs)
        || history.total_count !== history.workflow_runs.length || history.total_count > 100
        || history.workflow_runs.some(run => !positive(run?.id) || !Number.isFinite(Date.parse(run.created_at)))
        || new Set(history.workflow_runs.map(run => run.id)).size !== history.workflow_runs.length) {
        return hold('ready-run-history-unverified');
    }
    const [current, source] = history.workflow_runs.filter(run => run.head_sha === head).sort(newestFirst);
    // The current Ready run must be newest. Never search past a different run:
    // that could hide a change in inputs or a genuine failure.
    if (current?.id !== currentRunId || !source) return hold('ready-run-history-unverified');
    const exact = run => run.event === 'pull_request' && run.path === WORKFLOW
        && run.repository?.full_name === repository && run.head_repository?.full_name === repository;
    if (!exact(current) || !exact(source) || source.status !== 'completed' || !positive(source.run_attempt)
        || !['success', 'failure'].includes(source.conclusion)) return hold('ready-prior-run-unverified');
    return { eligible: true, run: source };
}

export function verifyReadyRunJobs({ run, response }) {
    const jobs = response?.jobs;
    if (!Array.isArray(jobs) || response.total_count !== jobs.length || jobs.length > 100
        || new Set(jobs.map(job => job?.id)).size !== jobs.length
        || new Set(jobs.map(job => job?.name)).size !== jobs.length
        || jobs.some(job => !positive(job?.id) || job.run_id !== run.id || job.head_sha !== run.head_sha
            || (Object.hasOwn(job, 'run_attempt') && job.run_attempt !== run.run_attempt) || job.status !== 'completed')) {
        return hold('ready-prior-jobs-unverified');
    }
    const byName = new Map(jobs.map(job => [job.name, job.conclusion]));
    if (READY_REUSE_REQUIRED.some(name => byName.get(name) !== 'success')) return hold('ready-prior-engineering-check-not-green');
    const failed = jobs.filter(job => job.conclusion !== 'success' && job.conclusion !== 'skipped');
    if (failed.some(job => !review.has(job.name) || job.conclusion !== 'failure')
        || (run.conclusion === 'failure') !== (failed.length > 0)) return hold('ready-prior-run-has-real-failure');
    return { eligible: true, runId: run.id };
}
