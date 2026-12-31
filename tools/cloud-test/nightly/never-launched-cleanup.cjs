"use strict";
/**
 * A nightly whose issuer reserved its slot and then refused never starts a leg, and its cleanup writer never runs. Its claim
 * would block every later nightly for a cleanup record nothing can write. The next issuer calls this before its own claim.
 *
 * It writes that run's ordinary cleanup record, every planned leg `no-effects`, only from GitHub's own record of the exact
 * claimed run: its only attempt, on main at the claimed commit, started the way its claim key says, completed and failed; its
 * job list is exactly nightly-node.yml's; the issuer job failed; and every other job was skipped without a single step. The
 * write builds only on the exact state commit that was read. Anything missing, unreadable, doubled, re-run, moved or executed
 * writes nothing, and prior-cleanup-gate.cjs (unchanged) keeps refusing.
 */
const { WRITER_JOBS } = require('./cleanup-writer-jobs.cjs');
const { buildCleanupRecord, writeCleanupRecord } = require('./nightly-cleanup-record.cjs');
const { parseOccurrencePath } = require('./occurrence-key.cjs');

const REPO = 'relativityE/speaksharp';
const ISSUER = 'reviewed-browser-issuer';
/** Every job of nightly-node.yml; a test holds this to the workflow. A run listing any other set is not decided here. */
const RUN_JOBS = Object.freeze([ISSUER, 'preflight', 'weekly-billing-single-account', 'local-j5c-retention', 'playwright-cache-warm',
    ...WRITER_JOBS.map(row => row.job), 'nightly-journey-report', 'nightly-cleanup-writer', 'nightly-duration-gate']);
const sorted = (names) => [...names].sort().join('\n');

/** GitHub's own complete job list for the claimed run: its only attempt, finished and failed, listing exactly `names`; else null. */
async function failedRunJobs({ key, claim, api, names }) {
    const occurrence = parseOccurrencePath(`occurrence/${key}.json`);
    if (!occurrence || (occurrence.runId !== null && occurrence.runId !== claim.runId)) return null;
    const event = occurrence.runId === null ? 'schedule' : 'workflow_dispatch';
    const onlyAttemptFailed = async () => {
        const run = await api('GET', `/repos/${REPO}/actions/runs/${claim.runId}`);
        return String(run?.id) === claim.runId && run.run_attempt === 1 && run.event === event && run.path === '.github/workflows/nightly-node.yml' &&
            run.repository?.full_name === REPO && run.head_repository?.full_name === REPO && run.head_branch === 'main' &&
            run.head_sha === claim.sourceSha && run.status === 'completed' && run.conclusion === 'failure';
    };
    if (!(await onlyAttemptFailed())) return null;
    const listed = await api('GET', `/repos/${REPO}/actions/runs/${claim.runId}/attempts/1/jobs?per_page=100`);
    const jobs = listed?.jobs;
    if (!Array.isArray(jobs) || jobs.length > 100 || listed.total_count !== jobs.length ||
        sorted(jobs.map(j => j?.name)) !== sorted(names) ||
        !jobs.every(j => Number.isSafeInteger(j.id) && j.id > 0) || new Set(jobs.map(j => j.id)).size !== jobs.length ||
        !jobs.every(j => String(j.run_id) === claim.runId && j.run_attempt === 1 && j.head_sha === claim.sourceSha &&
            j.status === 'completed' && Array.isArray(j.steps))) return null;
    return (await onlyAttemptFailed()) ? jobs : null;
}
const startedNothing = (j) => j.conclusion === 'skipped' && j.steps.length === 0;

/** GitHub shows that the claimed run started nothing. */
async function neverLaunched({ key, claim, api }) {
    const jobs = await failedRunJobs({ key, claim, api, names: RUN_JOBS });
    const issuer = jobs?.find(j => j.name === ISSUER);
    return issuer?.conclusion === 'failure' && jobs.filter(j => j !== issuer).every(startedNothing);
}

/** True only when the record was written and read back. `files` is the state just read by prior-cleanup-read.cjs. */
async function recordNeverLaunched({ key, files, stateHead, api, wait } = {}) {
    try {
        const claim = files[`occurrence/${key}.json`];
        const plan = files[`plan/${key}.json`];
        if (typeof claim?.runId !== 'string' || !/^[1-9]\d{0,15}$/.test(claim.runId) || !(await neverLaunched({ key, claim, api }))) return false;
        const jobs = WRITER_JOBS.map(row => ({ legs: row.legs, admitted: false, kind: row.kind, jobResult: 'skipped', bytes: null, testStep: '' }));
        const record = buildCleanupRecord({ claim, plan, jobs });
        return record !== null && (await writeCleanupRecord({ claim, record, api, plan, wait, expectedHead: stateHead })).written === true;
    } catch { return false; }
}

module.exports = { RUN_JOBS, failedRunJobs, startedNothing, neverLaunched, recordNeverLaunched };
