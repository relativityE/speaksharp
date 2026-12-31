"use strict";
// What GitHub held after run 53012000944 (12-31): the state commit it left and its 29 job results, in memory. Shared by the
// recovery's own tests and by the test that starts the issuer as a process.
const { gitStore } = require('./git-store.cjs');
const { KEY, STATE_COMMIT, RECORD } = require('../executed-run-cleanup.cjs');
const { WRITER_JOBS } = require('../cleanup-writer-jobs.cjs');
const { admitAfterPriorCleanup } = require('../prior-cleanup-read.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');

const REPO = 'relativityE/speaksharp', RUN = '53012000944';
const SOURCE = 'ea9ece8237a88570c08902a0c9af251a161fe524', SERVED = '7d91ff05cd0fcae3945f74a9548faf251436d254';
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-31T03:00:00Z', runId: RUN, attempt: 1, sourceSha: SOURCE, servedSha: SERVED,
    policyDigest: '1'.repeat(64) };
const planFor = (runId, ids) => selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE, input: { runId, attempt: 1,
    request: { mode: 'custom', ids }, authorized: ['J3.a', 'J3.b'] } }).plan;
const BOTH = ['J3.a::AHT-02:same-target-numeric', 'J3.b::AHT-03:same-target-numeric'];
const TEST_STEP = 'Run the named one-account test with private evidence and exact readback';

/** The state ref that run left, at its real commit id, beside GitHub's own list of its 29 jobs. */
function github({ key = KEY, own = claim, plan = planFor(RUN, BOTH), head = STATE_COMMIT, cleanup = false } = {}) {
    const json = (v) => `${JSON.stringify(v)}\n`;
    const store = gitStore({ [`occurrence/${key}.json`]: json(own), ...(plan ? { [`plan/${key}.json`]: json(plan) } : {}),
        ...(cleanup ? { [`cleanup/${key}.json`]: json(RECORD) } : {}) });
    const renamed = (v, from, to) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replaceAll(from, to)));
    let id = 0;
    const job = (name, conclusion, steps = []) => ({ id: (id += 1), name, run_id: Number(RUN), run_attempt: 1, head_sha: SOURCE, status: 'completed', conclusion, steps });
    const ran = (name) => job(name, 'success', [{ name: 'Set up job', conclusion: 'success' }, { name: TEST_STEP, conclusion: 'success' }]);
    const g = { store, writes: store.writes, base: store.base };
    g.run = { id: Number(RUN), run_attempt: 1, event: 'workflow_dispatch', path: '.github/workflows/nightly-node.yml', repository: { full_name: REPO },
        head_repository: { full_name: REPO }, head_branch: 'main', head_sha: SOURCE, status: 'completed', conclusion: 'failure' };
    g.jobs = [...['reviewed-browser-issuer', 'playwright-cache-warm', 'nightly-journey-report'].map(n => job(n, 'success', [{}])),
        ...['nightly-cleanup-writer', 'nightly-duration-gate'].map(n => job(n, 'failure', [{}])),
        ...['preflight', 'weekly-billing-single-account', 'local-j5c-retention'].map(n => job(n, 'skipped')),
        ...WRITER_JOBS.flatMap(({ job: n, legs }) => (Object.hasOwn(RECORD.legs, legs[0]) ? [ran(`${n} / coaching`), job(`${n} / ordinary`, 'skipped')] : [job(n, 'skipped')]))];
    g.named = (name) => g.jobs.find(j => j.name === name);
    g.api = async (method, endpoint, body) => {
        if (endpoint === `/repos/${REPO}/actions/runs/${RUN}`) return g.run;
        if (endpoint === `/repos/${REPO}/actions/runs/${RUN}/attempts/1/jobs?per_page=100`) return { total_count: g.jobs.length, jobs: g.jobs };
        return renamed(await store.api(method, endpoint.replaceAll(head, store.base), renamed(body, head, store.base)), store.base, head);
    };
    g.admit = () => admitAfterPriorCleanup({ api: g.api, env: { NIGHTLY_CLEANUP_BASELINE_COMMIT: head, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-13' }, wait: async () => {} });
    return g;
}

module.exports = { RUN, SOURCE, SERVED, claim, planFor, BOTH, github };
