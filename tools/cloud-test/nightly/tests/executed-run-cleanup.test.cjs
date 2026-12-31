"use strict";
// Run 53012000944 (12-31): both legs ran and cleaned up, then the cleanup writer crashed on load. The next issuer writes that
// run's record from its own claim, plan, job results and receipts, for that run only. Every doubt still refuses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KEY, RECORD } = require('../executed-run-cleanup.cjs');
const { WRITER_JOBS, writerEntries } = require('../cleanup-writer-jobs.cjs');
const { buildCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { RUN, SOURCE, SERVED, claim, planFor, BOTH, github } = require('./executed-run-github.cjs');

test('the ordinary builder gives exactly the stored record from two receipts that prove their cleanup, and not otherwise', async () => {
    const built = async (stop) => buildCleanupRecord({ claim, plan: planFor(RUN, BOTH), jobs: await writerEntries({ claim,
        needs: Object.fromEntries(WRITER_JOBS.map(({ job, legs }) => [job, Object.hasOwn(RECORD.legs, legs[0]) ? { result: 'success', outputs: { test_step: 'success' } } : { result: 'skipped' }])),
        bytesOf: async ({ legs: [leg] }) => (Object.hasOwn(RECORD.legs, leg) ? Buffer.from(JSON.stringify({ qualification: 'nightly-only', admitted: true, executed: true,
            stop: stop === leg, executedLegs: [leg], legs: { [leg]: 'PASS' }, binding: { runId: RUN, attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED } })) : null) }) });
    assert.deepEqual(await built(), RECORD);
    assert.equal((await built('J3.b')).legs['J3.b'].cleanup, 'unproven');
});

test('the run\'s own evidence gives both legs complete, written once, and the unchanged gate admits', async () => {
    const g = github();
    assert.equal(g.jobs.length, 29);
    assert.equal((await g.admit()).admitted, true);
    assert.deepEqual(g.store.files()[`cleanup/${KEY}.json`], { schema: 'speaksharp-nightly-cleanup/v1', slot: claim.slot, runId: RUN, attempt: 1,
        sourceSha: SOURCE, servedSha: SERVED, legs: { 'J3.a': { mayHaveLaunched: true, cleanup: 'complete' }, 'J3.b': { mayHaveLaunched: true, cleanup: 'complete' } } });
    assert.equal(g.writes(), 3);
    assert.equal((await g.admit()).admitted, true);
    assert.equal(g.writes(), 3, 'a second admission writes nothing more');
});

const REFUSED = {
    'the state moved on since that run': () => github({ head: 'e'.repeat(40) }),
    'another run\'s key': () => github({ key: '2026-12-31-run-7', own: { ...claim, runId: '7' }, plan: planFor('7', BOTH) }),
    'a claim for another live version': () => github({ own: { ...claim, servedSha: 'b'.repeat(40) }, plan: null }),
    'no stored plan': () => github({ plan: null }),
    'a plan with one of the legs': () => github({ plan: planFor(RUN, BOTH.slice(0, 1)) }),
};
const changed = (name, change) => { REFUSED[name] = () => { const g = github(); change(g); return g; }; };
for (const leg of ['coaching-j3-a', 'coaching-j3-b']) {
    const named = (g) => g.named(`${leg} / coaching`);
    changed(`${leg} failed`, g => { named(g).conclusion = 'failure'; });
    changed(`${leg}'s test step failed`, g => { named(g).steps[1].conclusion = 'failure'; });
    changed(`${leg}'s test step is missing`, g => { named(g).steps.pop(); });
    changed(`${leg}'s test step is listed twice`, g => { named(g).steps.push(named(g).steps[1]); });
    changed(`${leg}'s other job ran`, g => { Object.assign(g.named(`${leg} / ordinary`), { conclusion: 'success', steps: [{}] }); });
}
changed('another leg ran', g => { Object.assign(g.named('ordinary-j6'), { conclusion: 'success', steps: [{}] }); });
changed('the cleanup writer passed', g => { g.named('nightly-cleanup-writer').conclusion = 'success'; });
changed('the report failed', g => { g.named('nightly-journey-report').conclusion = 'failure'; });
changed('a job is missing', g => { g.jobs.pop(); });
changed('a re-run', g => { g.run.run_attempt = 2; });
changed('another commit', g => { g.run.head_sha = SERVED; });
for (const [name, make] of Object.entries(REFUSED)) test(`${name}: nothing is written and the gate still refuses`, async () => {
    const g = make();
    const r = await g.admit();
    assert.equal(r.admitted, false);
    assert.match(r.reason, /^nightly-prior-(cleanup-record-missing|plan-unverified)$/);
    assert.equal(g.writes(), 0);
});
