"use strict";
/**
 * Every child job of nightly-node.yml with the legs it owns, and one buildCleanupRecord entry per job. Its own file, so that
 * the cleanup writer, the issuer and the plan can each load it without loading each other: run 53012000944's writer loaded
 * itself back through the issuer while this table was still undefined, and recorded nothing.
 */
const { DISPATCHES } = require('./regression-sequence.cjs');

const legsOf = (id) => Object.values(DISPATCHES.find(d => d.id === id).suites).flat();
const ordinary = (job, id) => ({ job, kind: 'ordinary', dispatchId: id, legs: legsOf(id),
    artifact: (run) => `nightly-disposition-${id}-${run}-1`, file: 'nightly-disposition.json' });
const coaching = (job, id, file) => ({ job, kind: 'coaching', dispatchId: id, legs: legsOf(id),
    artifact: (run) => `nightly-coaching-${id}-${run}-1`, file });
const sandbox = (job, kind, journey, legs, artifact, file) => ({ job, kind, journey, legs, artifact, file });

/** Every child job of nightly-node.yml, in run order, with the legs it owns and where its own receipt lands. */
const WRITER_JOBS = Object.freeze([
    coaching('coaching-j1', 'J1', 'nightly-coaching-disposition.json'),
    { job: 'trial-j1-e', kind: 'trial', legs: ['J1.e'], artifact: (run) => `nightly-trial-J1e-${run}-1`,
        file: 'nightly-trial-browser-disposition.json' },
    sandbox('sandbox-deletion', 'sandbox-deletion', undefined, ['J1.f', 'J7.d'], (run) => `account-deletion-local-stack-${run}`,
        'account-deletion-combined.json'),
    sandbox('sandbox-j2', 'sandbox-billing', 'conversion', ['J2'], (run) => `billing-local-stack-conversion-${run}`,
        'billing-local-stack-combined.json'),
    coaching('coaching-j3-a', 'J3.a', 'nightly-coaching-disposition.json'),
    coaching('coaching-j3-b', 'J3.b', 'nightly-coaching-disposition.json'),
    // G10 (Dec 25): J1.c and J1.d, each on its own run-owned account, in its own job beside J1.
    ...['J1.c', 'J1.d', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']
        .map(id => ordinary(`ordinary-${id.toLowerCase().replace('.', '-')}`, id)),
    coaching('coaching-j8', 'J8', 'nightly-j8-disposition.json'),
    sandbox('sandbox-j9-a', 'sandbox-billing', 'paid_account_kept', ['J9.a'],
        (run) => `billing-local-stack-paid_account_kept-${run}`, 'billing-local-stack-combined.json'),
]);

/** One buildCleanupRecord entry per WRITER_JOBS row. `needs` is GitHub's result for each job; `bytesOf(row)` its own receipt. */
async function writerEntries({ needs, claim, bytesOf }) {
    const jobs = [];
    for (const row of WRITER_JOBS) {
        const need = needs[row.job];
        const binding = { runId: claim.runId, attempt: 1, orchestrationSha: claim.sourceSha, servedSha: claim.servedSha,
            ...(row.dispatchId ? { dispatchId: row.dispatchId } : {}), ...(row.journey ? { journey: row.journey } : {}) };
        // Sandbox receipts bind to the release and stack run, not the served build, as legProof requires.
        if (row.kind.startsWith('sandbox-')) delete binding.servedSha;
        jobs.push({ legs: row.legs, admitted: true, kind: row.kind, binding,
            jobResult: typeof need?.result === 'string' ? need.result : undefined,
            testStep: typeof need?.outputs?.test_step === 'string' ? need.outputs.test_step : undefined,
            bytes: await bytesOf(row) });
    }
    return jobs;
}

module.exports = { WRITER_JOBS, writerEntries };
