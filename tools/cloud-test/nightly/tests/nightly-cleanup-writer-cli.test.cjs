"use strict";
// The writer job rebuilds each child's cleanup from that child's own same-run receipt and exported step outcome, then
// writes once beside this run's own claim. Everything else (missing need, attempt 2, ambiguous claim) writes nothing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { WRITER_JOBS, writerJobs, run } = require('../nightly-cleanup-writer-cli.cjs');
const { buildCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');

const RUN = '700';
const SRC = 'a'.repeat(40), SERVED = 'b'.repeat(40);
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-14T03:00:00Z', runId: RUN, attempt: 1,
    sourceSha: SRC, servedSha: SERVED, policyDigest: 'c'.repeat(64) };
const legsOf = (id) => Object.values(DISPATCHES.find(d => d.id === id).suites).flat();

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function artifacts(overrides = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-writer-'));
    made.push(root);
    const put = (dir, file, body) => {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
        fs.writeFileSync(path.join(root, dir, file), JSON.stringify(body));
    };
    const pinned = { runId: RUN, attempt: 1, orchestrationSha: SRC, servedSha: SERVED };
    for (const row of WRITER_JOBS) {
        if (overrides[row.job] === 'absent') continue;
        let body;
        if (row.kind === 'ordinary') body = { qualification: 'nightly-only', admitted: true, executed: true,
            identity: { ...pinned, dispatchId: row.dispatchId }, legs: Object.fromEntries(row.legs.map(l => [l, 'PASS'])),
            cleanup: 'verified' };
        else if (row.kind === 'coaching') body = { qualification: 'nightly-only', admitted: true, executed: true, binding: pinned,
            legs: Object.fromEntries(legsOf(row.dispatchId).map(l => [l, 'PASS'])), executedLegs: legsOf(row.dispatchId), stop: false };
        else if (row.kind === 'trial') body = { admitted: true, executed: true, binding: pinned, rows: {}, cleanupVerified: true };
        else body = { schema: row.kind === 'sandbox-billing' ? 'billing-local-stack-combined/v4' : 'account-deletion-combined/v1',
            release: SRC, stackRun: `billing-local-stack-${RUN}-1`, journey: row.journey,
            stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED' };
        put(row.artifact(RUN), row.file, { ...body, ...(overrides[row.job] ?? {}) });
    }
    return root;
}
const allRan = () => Object.fromEntries(WRITER_JOBS.map(r => [r.job, { result: 'success', outputs: { test_step: 'success' } }]));

test('the job table owns each of the 23 issuer legs exactly once', () => {
    assert.deepEqual(WRITER_JOBS.flatMap(j => j.legs).sort(), [...REQUIRED].sort());
});

test('every child proved its own cleanup: all 23 legs complete', async () => {
    const jobs = await writerJobs({ root: artifacts(), needs: allRan(), claim });
    const rec = buildCleanupRecord({ claim, jobs });
    assert.ok(Object.values(rec.legs).every(l => l.cleanup === 'complete'), JSON.stringify(rec.legs));
});

test('J7.a shape: ordinary child failed with no executed receipt → J7.a unproven; later skipped jobs → no-effects', async () => {
    const needs = allRan();
    needs['ordinary-j7-a'] = { result: 'failure', outputs: { test_step: 'failure' } };
    for (const job of ['ordinary-j7-b', 'ordinary-j7-c', 'coaching-j8', 'sandbox-j9-a'])
        needs[job] = { result: 'skipped', outputs: {} };
    const root = artifacts({ 'ordinary-j7-a': { executed: false, cleanup: 'not-run' }, 'ordinary-j7-b': 'absent',
        'ordinary-j7-c': 'absent', 'coaching-j8': 'absent', 'sandbox-j9-a': 'absent' });
    const rec = buildCleanupRecord({ claim, jobs: await writerJobs({ root, needs, claim }) });
    assert.deepEqual(rec.legs['J7.a'], { mayHaveLaunched: true, cleanup: 'unproven' });
    for (const leg of ['J7.b', 'J7.c', 'J8.a', 'J8.b', 'J8.c', 'J9.a']) assert.equal(rec.legs[leg].cleanup, 'no-effects', leg);
    assert.equal(rec.legs['J6'].cleanup, 'complete');
});

test('a job missing from needs, or with a blank result, is unproven even with a clean receipt', async () => {
    const needs = allRan();
    delete needs['ordinary-j6'];
    needs['sandbox-j2'] = { result: '', outputs: { test_step: 'success' } };
    const rec = buildCleanupRecord({ claim, jobs: await writerJobs({ root: artifacts(), needs, claim }) });
    assert.equal(rec.legs['J6'].cleanup, 'unproven');
    assert.equal(rec.legs['J2'].cleanup, 'unproven');
});

// ---- run(): find this run's own claim on the issuer's state commit, then write once ----
function stateApi(claims, { calls = [], paths = [], writes = [], itemOverrides = [], blobOverrides = [] } = {}) {
    const HEAD = '1'.repeat(40), TREE0 = '2'.repeat(40), TREE1 = '3'.repeat(40), NEW = '4'.repeat(40);
    const blobs = Object.fromEntries(claims.map((c, i) => [String(i + 5).repeat(40), c]));
    const tree = Object.entries(blobs).map(([sha, c], i) => ({ path: paths[i] ?? `occurrence/${c.slot.slice(0, 10)}.json`, type: 'blob', sha, ...itemOverrides[i] }));
    let patched = false;
    return { calls, api: async (method, endpoint, body) => {
        calls.push(method);
        if (endpoint.endsWith('/git/ref/heads/nightly-regression-state'))
            return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: patched ? NEW : HEAD } };
        if (endpoint.endsWith(`/git/commits/${HEAD}`)) return { sha: HEAD, tree: { sha: TREE0 } };
        if (endpoint.includes(`/git/trees/${TREE0}`)) return { sha: TREE0, truncated: false, tree };
        const m = /\/git\/blobs\/([0-9a-f]{40})$/.exec(endpoint);
        if (m) return { sha: m[1], encoding: 'base64', content: Buffer.from(JSON.stringify(blobs[m[1]])).toString('base64'), ...blobOverrides[Object.keys(blobs).indexOf(m[1])] };
        if (method === 'POST' && endpoint.endsWith('/git/trees')) { writes.push(...body.tree); return { sha: TREE1 }; }
        if (method === 'POST' && endpoint.endsWith('/git/commits')) return { sha: NEW, tree: { sha: TREE1 }, parents: [{ sha: HEAD }] };
        if (method === 'PATCH') { patched = true; return {}; }
        throw Error(`unexpected ${method} ${endpoint}`);
    } };
}
const env = (root, over = {}) => ({ GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1', NIGHTLY_STATE_COMMIT: '1'.repeat(40),
    NIGHTLY_DISPOSITIONS_DIRECTORY: root, NIGHTLY_NEEDS: JSON.stringify(allRan()), ...over });

test('run() writes the record beside this run\'s own claim', async () => {
    const s = stateApi([{ ...claim, slot: '2026-12-12T03:00:00Z', runId: '49002004878' }, claim]);
    const r = await run(env(artifacts()), { api: s.api });
    assert.equal(r.written, true, JSON.stringify(r));
    assert.deepEqual(s.calls.filter(m => m !== 'GET'), ['POST', 'POST', 'PATCH']);
});

test('run() writes nothing on attempt 2, unreadable needs, or a missing or ambiguous own claim', async () => {
    const root = artifacts();
    const cases = [
        [env(root, { GITHUB_RUN_ATTEMPT: '2' }), [claim], 'nightly-cleanup-writer-attempt-invalid'],
        [env(root, { NIGHTLY_NEEDS: '{' }), [claim], 'nightly-cleanup-needs-unreadable'],
        [env(root), [{ ...claim, runId: '701' }], 'nightly-cleanup-own-claim-unverified'],
        [env(root), [claim, { ...claim, slot: '2026-12-15T03:00:00Z' }], 'nightly-cleanup-own-claim-unverified'],
        [env(root, { NIGHTLY_STATE_COMMIT: 'nope' }), [claim], 'nightly-cleanup-own-claim-unverified'],
    ];
    for (const [e, claims, reason] of cases) {
        const s = stateApi(claims);
        const r = await run(e, { api: s.api });
        assert.deepEqual({ written: r.written, reason: r.reason }, { written: false, reason });
        assert.ok(s.calls.every(m => m === 'GET'));
    }
});

test('manual writer uses its own run key without accepting a mismatched or duplicate authority', async () => {
    const root = artifacts();
    const ownPath = 'occurrence/2026-12-14-run-700.json';
    const neighbor = { ...claim, runId: '701' };
    const writes = [];
    const otherPath = 'occurrence/2026-12-14-run-701.json';
    const good = stateApi([claim, neighbor], { paths: [ownPath, otherPath], writes });
    const result = await run(env(root), { api: good.api });
    assert.equal(result.written, true, JSON.stringify(result));
    assert.deepEqual(writes.map((w) => w.path), ['cleanup/2026-12-14-run-700.json']);

    const badCases = [
        [[neighbor], [ownPath]],
        [[claim], [otherPath]],
        [[{ ...claim, attempt: 2 }], [ownPath]],
        [[{ ...claim, slot: '2026-12-15T03:00:00Z' }], [ownPath]],
        [[claim, claim], [ownPath, 'occurrence/2026-12-14.json']],
        [[claim, claim], [ownPath, ownPath]],
        [[neighbor, claim], [ownPath, 'occurrence/2026-12-14.json']],
    ];
    for (const [claims, paths] of badCases) {
        const bad = stateApi(claims, { paths });
        assert.deepEqual(await run(env(root), { api: bad.api }),
            { written: false, reason: 'nightly-cleanup-own-claim-unverified' });
        assert.ok(bad.calls.every(m => m === 'GET'));
    }

    // Even if a valid legacy date claim exists, never use it to override an unusable run-keyed claim.
    const corrupt = [
        { itemOverrides: [{ type: 'tree' }] },
        { itemOverrides: [{ sha: 'unreadable-sha' }] },
        { blobOverrides: [{ sha: '9'.repeat(40) }] },
        { blobOverrides: [{ encoding: 'utf-8' }] },
        { blobOverrides: [{ content: Buffer.from('{').toString('base64') }] },
    ];
    for (const shape of corrupt) {
        const bad = stateApi([claim, claim], { paths: [ownPath, 'occurrence/2026-12-14.json'], ...shape });
        assert.deepEqual(await run(env(root), { api: bad.api }),
            { written: false, reason: 'nightly-cleanup-own-claim-unverified' });
        assert.ok(bad.calls.every(m => m === 'GET'));
    }

    const incomplete = await run(env(artifacts({ 'ordinary-j7-c': { cleanup: 'unverified' } })),
        { api: stateApi([claim], { paths: [ownPath] }).api });
    assert.equal(incomplete.legs['J7.c'].cleanup, 'unproven');
});
