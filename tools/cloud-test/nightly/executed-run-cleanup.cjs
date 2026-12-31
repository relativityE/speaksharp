"use strict";
/**
 * Run 53012000944 (12-31): J3.a and J3.b ran and each proved its own cleanup, then the cleanup writer crashed while loading
 * (cleanup-writer-jobs.cjs) and recorded nothing, so its claim blocks every later nightly. The next issuer calls this before
 * its own claim, for this one run only, and writes the record that writer would have written.
 *
 * The two legs' states below are not a guess: the ordinary builder (nightly-cleanup-record.cjs, leg-proof.cjs) gave exactly this
 * record from the claim and plan stored on the state commit that run left, GitHub's result for each of its jobs, and the two
 * legs' own receipts. GitHub deletes the receipts after a day and this repository is public, so only their SHA-256 is kept.
 * Before writing, the claim, the plan, the state commit and all of GitHub's job results are read and checked again. Anything
 * changed or unreadable writes nothing, and prior-cleanup-gate.cjs (unchanged) keeps refusing.
 */
const { isDeepStrictEqual } = require('node:util');
const { writeCleanupRecord } = require('./nightly-cleanup-record.cjs');
const { expectedLegsFor } = require('./test-selection.cjs');
const { RUN_JOBS, failedRunJobs, startedNothing } = require('./never-launched-cleanup.cjs');

const KEY = '2026-12-31-run-53012000944';
const STATE_COMMIT = 'cd856d2e78e3f0f5d53ce1d9aafa69c9189559ea';
const TEST_STEP = 'Run the named one-account test with private evidence and exact readback';
/** Each leg's job and the SHA-256 of the receipt that proved its cleanup. */
const RECEIPT_SHA256 = Object.freeze({
    'coaching-j3-a': 'fefdef8282638bf091c3083c606365a82f8145720ddbf5490136d1e93e210726',
    'coaching-j3-b': 'a12dd13faa8993384665dddc706da3524b1fc9672d1ff15f58c1d3e2eb7b2e3b',
});
const RECORD = Object.freeze({ schema: 'speaksharp-nightly-cleanup/v1', slot: '2026-12-31T03:00:00Z', runId: '53012000944', attempt: 1,
    sourceSha: 'ea9ece8237a88570c08902a0c9af251a161fe524', servedSha: '7d91ff05cd0fcae3945f74a9548faf251436d254',
    legs: { 'J3.a': { mayHaveLaunched: true, cleanup: 'complete' }, 'J3.b': { mayHaveLaunched: true, cleanup: 'complete' } } });
const PASSED = new Set(['reviewed-browser-issuer', 'playwright-cache-warm', 'nightly-journey-report', ...Object.keys(RECEIPT_SHA256)]);
const FAILED = new Set(['nightly-cleanup-writer', 'nightly-duration-gate']);
/** GitHub lists a caller that ran by each job of the workflow it called (here one ran, one was skipped), a skipped caller by its own name. */
const listedAs = (job) => (Object.hasOwn(RECEIPT_SHA256, job) ? `${job} / coaching` : job);
const LISTED = Object.freeze([...RUN_JOBS.map(listedAs), ...Object.keys(RECEIPT_SHA256).map(job => `${job} / ordinary`)]);

/** The record, once the claim, the plan and GitHub's job results still match that run; otherwise null. Reads only. */
async function executedRunRecord({ key, files, api }) {
    const claim = files[`occurrence/${key}.json`];
    const plan = files[`plan/${key}.json`];
    if (key !== KEY || plan === undefined || !['slot', 'runId', 'attempt', 'sourceSha', 'servedSha'].every(k => claim?.[k] === RECORD[k]) ||
        !isDeepStrictEqual([...(expectedLegsFor(claim, plan) ?? [])].sort(), Object.keys(RECORD.legs))) return null;
    const listed = await failedRunJobs({ key, claim, api, names: LISTED });
    if (!listed) return null;
    const jobOf = (name) => listed.find(j => j.name === listedAs(name));
    if (!Object.keys(RECEIPT_SHA256).every(job => startedNothing(listed.find(j => j.name === `${job} / ordinary`)))) return null;
    if (!RUN_JOBS.every(name => (PASSED.has(name) ? jobOf(name).conclusion === 'success'
        : FAILED.has(name) ? jobOf(name).conclusion === 'failure' : startedNothing(jobOf(name))))) return null;
    const passedTest = (job) => { const steps = jobOf(job).steps.filter(s => s?.name === TEST_STEP); return steps.length === 1 && steps[0].conclusion === 'success'; };
    return Object.keys(RECEIPT_SHA256).every(passedTest) ? { claim, plan, record: RECORD } : null;
}

/** True only when the record was written and read back. `files` and `stateHead` are the state prior-cleanup-read.cjs just read. */
async function recordExecutedRun({ key, files, stateHead, api, wait } = {}) {
    try {
        if (stateHead !== STATE_COMMIT) return false;
        const built = await executedRunRecord({ key, files, api });
        return built !== null && (await writeCleanupRecord({ ...built, api, wait, expectedHead: stateHead })).written === true;
    } catch { return false; }
}

module.exports = { KEY, STATE_COMMIT, RECORD, executedRunRecord, recordExecutedRun };
