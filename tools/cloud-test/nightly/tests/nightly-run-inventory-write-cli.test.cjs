"use strict";
// The once-only writer of the pinned occurrence's run-wide inventory record (PO 12-15). It trusts only what it re-reads: the
// inventory run through the API, that run's own Gate 3 log, and the claim on the state ref. Anything short of a verified,
// CLEARED, all-zero result writes nothing.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { NIGHTLY_RUN_INVENTORY_TARGET: T, targetKey } = require('../nightly-run-inventory-record.cjs');
const KEY = targetKey(T);
const { run, reportFromLog } = require('../nightly-run-inventory-write-cli.cjs');

const REPO = 'relativityE/speaksharp';
const RUN_ID = '49500000001';
const HEAD = 'c'.repeat(40), OLD = '1'.repeat(40), OLD_TREE = '2'.repeat(40), CLAIM_BLOB = '3'.repeat(40), NEW_TREE = '5'.repeat(40), NEW = '6'.repeat(40);
const SPEC = 'tests/live/nightly-run-inventory.live.spec.ts';
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: 1, sourceSha: T.sourceSha, servedSha: T.servedSha, policyDigest: 'd'.repeat(64) };
const zero = { state: 'read', count: 0 };
const cleared = { status: 'CLEARED', runId: T.runId, attempt: 1, scanned: 40, sources: { accounts: zero, fences: zero, journal: zero, trial: zero, spend: zero, feedback: zero },
    accountsByLabel: {}, unreadableSurfaces: [], history: { spendSettled: 0, spendBindings: 0 } };
const receiptOf = (report, over = {}) => ({ schema: 'speaksharp-nightly-run-inventory-receipt/v1', spec: SPEC,
    inventory: { runId: RUN_ID, attempt: '1', sha: HEAD }, report, ...over });
const logOf = (report, { spec = SPEC, grep = '<none>', times = 1 } = {}) => [
    '2026-12-15T02:00:00.0000000Z DIAGNOSTIC_SINGLE_SPEC=true', `2026-12-15T02:00:01.0000000Z spec=${spec} grep=${grep}`,
    ...Array.from({ length: times }, () => `2026-12-15T02:00:09.0000000Z \u001b[1A\u001b[2KNIGHTLY_RUN_INVENTORY ${JSON.stringify(report)}`),
    '2026-12-15T02:00:10.0000000Z   1 passed (9.0s)', ''].join('\r\n');
const runMeta = (over = {}) => ({ id: Number(RUN_ID), repository: { full_name: REPO }, head_repository: { full_name: REPO }, path: '.github/workflows/rc-gates.yml',
    event: 'workflow_dispatch', head_branch: 'main', status: 'completed', conclusion: 'failure', run_attempt: 1, head_sha: HEAD, ...over });
const SPEC_STEP = 'Run DAST Live Gate (DIAGNOSTIC single spec — NOT a Gate 3 pass)';
const REJECT_STEP = 'Reject diagnostic run as release qualification';
const step = (name, conclusion) => ({ name, status: 'completed', conclusion });
const steps = (over = {}) => [step('Set up job', 'success'), step('Run DAST Local Gate', 'skipped'), step(SPEC_STEP, over.spec ?? 'success'),
    step('Diagnostic single-spec notice (NOT a Gate 3 pass)', over.notice ?? 'success'), step(REJECT_STEP, over.reject ?? 'failure'), step('Complete job', 'success')];
const job = (over = {}) => ({ id: 777, name: 'Gate 3 - DAST / Running App', conclusion: 'failure', steps: steps(), run_attempt: 1, head_sha: HEAD, ...over });

function world(o = {}) {
    const calls = [];
    const fetched = [];
    let tip = OLD;
    const tree = o.tree ?? [{ path: `occurrence/${KEY}.json`, type: 'blob', sha: CLAIM_BLOB }];
    const api = async (method, endpoint, body) => {
        calls.push(`${method} ${endpoint}`);
        if (endpoint === `/repos/${REPO}/actions/runs/${RUN_ID}`) return 'run' in o ? o.run : runMeta();
        if (endpoint === `/repos/${REPO}/compare/${HEAD}...main`) return o.cmp ?? { status: 'ahead', behind_by: 0, base_commit: { sha: HEAD } };
        if (endpoint === `/repos/${REPO}/actions/runs/${RUN_ID}/jobs?per_page=100`) return o.jobs ?? { total_count: 2, jobs: [job({ id: 5, name: 'Gate 2' }), job()] };
        if (method === 'GET' && endpoint.endsWith('/git/ref/heads/nightly-regression-state')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: tip } };
        if (endpoint.endsWith(`/git/commits/${OLD}`)) return { sha: OLD, tree: { sha: OLD_TREE } };
        if (endpoint.endsWith(`/git/trees/${OLD_TREE}?recursive=1`)) return { sha: OLD_TREE, truncated: false, tree };
        if (endpoint.endsWith(`/git/blobs/${CLAIM_BLOB}`)) return { sha: CLAIM_BLOB, encoding: 'base64', content: Buffer.from(JSON.stringify(o.storedClaim ?? claim)).toString('base64') };
        if (method === 'POST' && endpoint.endsWith('/git/trees')) { o.written = body; return { sha: NEW_TREE }; }
        if (method === 'POST' && endpoint.endsWith('/git/commits')) return { sha: NEW, tree: { sha: NEW_TREE }, parents: [{ sha: OLD }] };
        if (method === 'PATCH' && endpoint.endsWith('/git/refs/heads/nightly-regression-state')) { assert.equal(body.force, false); tip = NEW; return {}; }
        throw Error(`unexpected ${method} ${endpoint}`);
    };
    const fetchImpl = async (url, init) => {
        fetched.push({ url, init });
        if (url === `https://api.github.com/repos/${REPO}/actions/jobs/777/logs`)
            return { status: o.logStatus ?? 302, headers: { get: () => o.location ?? 'https://results.example.net/signed?sig=abc' } };
        const text = o.log ?? logOf(o.receipt ?? receiptOf(o.report ?? cleared), o.logOptions);
        return { ok: o.logOk ?? true, arrayBuffer: async () => Buffer.from(text) };
    };
    return { o, calls, fetched, api, fetchImpl, go: (extra = {}) => run({ runId: RUN_ID, sha: HEAD, api, fetchImpl, token: 'tkn', ...extra }) };
}
const writes = (w) => w.calls.filter(c => !c.startsWith('GET '));

test('a verified, cleared inventory run is recorded once, bound to that run and commit', async () => {
    const w = world();
    assert.deepEqual(await w.go(), { written: true, stateCommit: NEW });
    assert.deepEqual(writes(w).map(c => c.split(' ')[0]), ['POST', 'POST', 'PATCH']);
    const [entry] = w.o.written.tree;
    assert.equal(entry.path, `recovery/${KEY}/run.json`);
    assert.deepEqual(JSON.parse(entry.content), { schema: 'speaksharp-nightly-run-inventory/v1', slot: T.slot, runId: T.runId, attempt: 1,
        sourceSha: T.sourceSha, servedSha: T.servedSha, outcome: 'cleared', evidence: { accounts: 0, fences: 0, journal: 0, trial: 0, spend: 0, feedback: 0 },
        inventory: { runId: RUN_ID, attempt: 1, sha: HEAD } });
    // The token goes to api.github.com only; the signed log URL gets none.
    assert.equal(w.fetched[0].init.headers.authorization, 'Bearer tkn');
    assert.equal(w.fetched[0].init.redirect, 'manual');
    assert.equal(w.fetched[1].url, 'https://results.example.net/signed?sig=abc');
    assert.equal(w.fetched[1].init.headers, undefined);
    assert.equal(w.fetched[1].init.redirect, 'error');
});

test('--check reads everything and writes nothing', async () => {
    const w = world();
    const r = await w.go({ check: true });
    assert.equal(r.written, false);
    assert.equal(r.reason, 'nightly-run-inventory-check-only');
    assert.equal(r.record.outcome, 'cleared');
    assert.deepEqual(writes(w), []);
});

test('a run that is not exactly a successful first-attempt rc-gates dispatch on main is refused before its log is read', async () => {
    for (const o of [
        { run: runMeta({ path: '.github/workflows/ci.yml' }) }, { run: runMeta({ event: 'push' }) }, { run: runMeta({ head_branch: 'feature' }) },
        { run: runMeta({ conclusion: 'success' }) }, { run: runMeta({ conclusion: 'cancelled' }) }, { run: runMeta({ status: 'in_progress', conclusion: null }) }, { run: runMeta({ run_attempt: 2 }) },
        { run: runMeta({ head_repository: { full_name: 'fork/speaksharp' } }) }, { run: runMeta({ id: 1 }) }, { run: runMeta({ head_sha: 'short' }) }, { run: null },
        { sha: OLD },                                                      // a successful run of any other commit, ancestor or not
        { cmp: { status: 'diverged', behind_by: 1, base_commit: { sha: HEAD } } }, { cmp: { status: 'behind', behind_by: 3, base_commit: { sha: HEAD } } },
        { cmp: { status: 'ahead', behind_by: 0, base_commit: { sha: OLD } } },
        { jobs: { total_count: 1, jobs: [job({ conclusion: 'success' })] } }, { jobs: { total_count: 1, jobs: [job({ conclusion: 'cancelled' })] } },
        // The job fails by design, so only its steps say whether the spec passed: a failed, skipped or missing spec step, another
        // failed step, a rejection that did not fire, or no step list at all is no result.
        { jobs: { total_count: 1, jobs: [job({ steps: steps({ spec: 'failure' }) })] } }, { jobs: { total_count: 1, jobs: [job({ steps: steps({ spec: 'skipped' }) })] } },
        { jobs: { total_count: 1, jobs: [job({ steps: steps({ notice: 'failure' }) })] } }, { jobs: { total_count: 1, jobs: [job({ steps: steps({ notice: 'cancelled' }) })] } },
        { jobs: { total_count: 1, jobs: [job({ steps: steps({ reject: 'success' }) })] } }, { jobs: { total_count: 1, jobs: [job({ steps: steps().filter(s => s.name !== SPEC_STEP) })] } },
        { jobs: { total_count: 1, jobs: [job({ steps: [...steps(), step(SPEC_STEP, 'success')] })] } }, { jobs: { total_count: 1, jobs: [job({ steps: undefined })] } },
        { jobs: { total_count: 1, jobs: [job({ steps: [] })] } }, { jobs: { total_count: 1, jobs: [job({ steps: steps().map(s => ({ ...s, status: 'in_progress' })) })] } }, { jobs: { total_count: 2, jobs: [job(), job({ id: 778 })] } },
        { jobs: { total_count: 1, jobs: [job({ name: 'Gate 2' })] } }, { jobs: { total_count: 101, jobs: [job()] } },
        { jobs: { total_count: 1, jobs: [job({ run_attempt: 2 })] } }, { jobs: { total_count: 1, jobs: [job({ head_sha: OLD })] } },
    ]) {
        const w = world(o);
        assert.deepEqual(await w.go(o.sha ? { sha: o.sha } : {}), { written: false, reason: 'nightly-run-inventory-run-unverified' });
        assert.deepEqual(w.fetched, []);
        assert.deepEqual(writes(w), []);
    }
});

test('no result, two results, another spec, a grep or an unreadable log is no result', async () => {
    for (const o of [
        { logOptions: { times: 0 } }, { logOptions: { times: 2 } }, { logOptions: { spec: 'tests/live/nightly-leg-recovery.live.spec.ts' } },
        { logOptions: { grep: 'count' } }, { log: `x spec=${SPEC} grep=<none>\nNIGHTLY_RUN_INVENTORY {not json}\n` },
        { log: `x spec=${SPEC} grep=<none>\nNIGHTLY_RUN_INVENTORY [1]\n` }, { log: '' }, { logStatus: 200 }, { logStatus: 404 }, { logOk: false },
        { location: 'http://results.example.net/x' }, { location: 'https://user:pw@results.example.net/x' }, { location: 'not a url' },
        // The receipt must name exactly this run, first attempt, this commit and this spec; a bare report is not a receipt.
        { receipt: cleared }, { receipt: receiptOf(cleared, { inventory: { runId: '49500000002', attempt: '1', sha: HEAD } }) },
        { receipt: receiptOf(cleared, { inventory: { runId: RUN_ID, attempt: '2', sha: HEAD } }) },
        { receipt: receiptOf(cleared, { inventory: { runId: RUN_ID, attempt: '1', sha: OLD } }) },
        { receipt: receiptOf(cleared, { inventory: { runId: RUN_ID, attempt: '1', sha: HEAD, extra: 1 } }) },
        { receipt: receiptOf(cleared, { spec: 'tests/live/other.live.spec.ts' }) }, { receipt: receiptOf(cleared, { schema: 'other/v1' }) },
        { receipt: receiptOf(cleared, { extra: true }) }, { receipt: receiptOf(null) }, { receipt: receiptOf([cleared]) },
    ]) {
        const w = world(o);
        assert.deepEqual(await w.go(), { written: false, reason: 'nightly-run-inventory-result-unreadable' }, JSON.stringify(o));
        assert.deepEqual(writes(w), []);
    }
    assert.equal(reportFromLog(undefined), null);
    assert.equal(reportFromLog(logOf(receiptOf(cleared))), null);
    assert.deepEqual(reportFromLog(logOf(receiptOf(cleared)), { runId: RUN_ID, sha: HEAD }), cleared);
});

test('residue, unreadable or a forged cleared result is never recorded', async () => {
    const one = { state: 'read', count: 1 };
    for (const report of [
        { ...cleared, status: 'RESIDUE', sources: { ...cleared.sources, accounts: one } }, { ...cleared, status: 'UNREADABLE', unreadableSurfaces: ['account_coaching_local_fences'] },
        { ...cleared, sources: { ...cleared.sources, journal: one } }, { ...cleared, sources: { ...cleared.sources, spend: { state: 'unreadable', reason: 'spend_error' } } },
        { ...cleared, sources: { accounts: zero, fences: zero, journal: zero, trial: zero, spend: zero } }, { ...cleared, sources: { ...cleared.sources, coaching: zero } }, { ...cleared, unreadableSurfaces: ['x'] }, { ...cleared, unreadableSurfaces: undefined },
        { ...cleared, runId: '49170302021' }, { ...cleared, attempt: 2 }, { status: 'CLEARED' },
    ]) {
        const w = world({ report });
        assert.deepEqual(await w.go(), { written: false, reason: 'nightly-run-inventory-not-cleared' }, JSON.stringify(report));
        assert.deepEqual(writes(w), []);
    }
});

test('the claim on the state ref must be the pinned occurrence, and an existing record or cleanup record refuses', async () => {
    for (const storedClaim of [{ ...claim, runId: '49170302021' }, { ...claim, servedSha: 'e'.repeat(40) }, { ...claim, attempt: 2 }]) {
        const w = world({ storedClaim });
        assert.deepEqual(await w.go(), { written: false, reason: 'nightly-run-inventory-claim-unverified' });
        assert.deepEqual(writes(w), []);
    }
    assert.equal((await world({ tree: [] }).go()).reason, 'nightly-run-inventory-claim-unverified');
    const base = { path: `occurrence/${KEY}.json`, type: 'blob', sha: CLAIM_BLOB };
    const again = world({ tree: [base, { path: `recovery/${KEY}/run.json`, type: 'blob', sha: '9'.repeat(40) }] });
    assert.deepEqual(await again.go(), { written: false, reason: 'nightly-run-inventory-record-already-written' });
    const cleaned = world({ tree: [base, { path: `cleanup/${KEY}.json`, type: 'blob', sha: '9'.repeat(40) }] });
    assert.deepEqual(await cleaned.go(), { written: false, reason: 'nightly-run-inventory-cleanup-record-exists' });
    assert.deepEqual([...writes(again), ...writes(cleaned)], []);
});

test('bad input, or a failing API, writes nothing', async () => {
    const w = world();
    for (const extra of [{ runId: T.runId }, { runId: 'abc' }, { runId: undefined }, { sha: undefined }, { sha: 'c0ffee' }, { token: '' }, { api: undefined }, { fetchImpl: undefined }])
        assert.deepEqual(await w.go(extra), { written: false, reason: 'nightly-run-inventory-writer-input-invalid' });
    assert.deepEqual(w.calls, []);
    assert.deepEqual(await run({ runId: RUN_ID, sha: HEAD, api: async () => { throw Error('down'); }, fetchImpl: w.fetchImpl, token: 't' }),
        { written: false, reason: 'nightly-run-inventory-writer-failed' });
});

test('the step names the writer trusts are the ones rc-gates.yml runs, and a diagnostic dispatch always ends in the rejection', () => {
    const yml = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../../.github/workflows/rc-gates.yml'), 'utf8');
    assert.equal(yml.split(`      - name: ${SPEC_STEP}\n`).length, 2);
    const reject = yml.split(`      - name: ${REJECT_STEP}\n`);
    assert.equal(reject.length, 2);
    const body = reject[1].split('      - name: ')[0];
    assert.match(body, /if: \$\{\{ always\(\) && github\.event\.inputs\.diagnostic_dast_spec != '' \}\}/);
    assert.match(body, /\n\s+exit 1\n/);
});

test('manual-key control (Sam, 12-16): the manual target\'s claim under a date key is never read or written beside', async () => {
    const dateKey = T.slot.slice(0, 10);
    assert.notEqual(dateKey, KEY);
    const w = world({ tree: [{ path: `occurrence/${dateKey}.json`, type: 'blob', sha: CLAIM_BLOB }] });
    const r = await w.go();
    assert.equal(r.written, false);
    assert.deepEqual(writes(w), [], 'nothing is written beside a date-key copy');
    assert.equal(w.calls.some(c => c.includes('/git/blobs/')), false, 'the date-key claim is not even read');
});
