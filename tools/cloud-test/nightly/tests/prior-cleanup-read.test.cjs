"use strict";
// The issuer reads the state ref into the pre-claim gate. Any doubt about the state (not descended from the baseline,
// truncated listing, unreadable blob, API failure) refuses or becomes UNREADABLE, so admission never proceeds on it.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readPriorCleanupFiles } = require('../prior-cleanup-read.cjs');
const { priorCleanupAdmission, UNREADABLE } = require('../prior-cleanup-gate.cjs');

const BASE = '1'.repeat(40);
const TIP = '2'.repeat(40);
const TREE = '3'.repeat(40);
const blobSha = (n) => String(n).padStart(40, '4');
const enc = (o) => { const s = Buffer.from(JSON.stringify(o)); return { content: s.toString('base64'), size: s.length }; };

function fakeApi({ entries, cmp = { status: 'ahead', behind_by: 0, base_commit: { sha: BASE } }, truncated = false,
    blobs = {}, calls = [] } = {}) {
    return async (method, endpoint) => {
        calls.push(`${method} ${endpoint}`);
        if (method !== 'GET') throw Error('write attempted');
        if (endpoint.endsWith('/git/ref/heads/nightly-regression-state'))
            return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: TIP } };
        if (endpoint.includes('/compare/')) return cmp;
        if (endpoint.endsWith(`/git/commits/${TIP}`)) return { sha: TIP, tree: { sha: TREE } };
        if (endpoint.includes(`/git/trees/${TREE}`)) return { sha: TREE, truncated, tree: entries };
        const m = /\/git\/blobs\/([0-9a-f]{40})$/.exec(endpoint);
        if (m && blobs[m[1]] === 'throw') throw Error('blob refused');
        if (m && blobs[m[1]]) return { sha: m[1], encoding: 'base64', ...blobs[m[1]] };
        throw Error(`unexpected ${endpoint}`);
    };
}
const args = (api) => ({ api, baselineCommit: BASE, baselineDate: '2026-12-10' });
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-12T03:00:00Z', runId: '49002004878', attempt: 1,
    sourceSha: 'a'.repeat(40), servedSha: 'b'.repeat(40), policyDigest: 'c'.repeat(64) };

test('reads only dated records on or after the baseline, read-only, and the 49002004878 claim alone blocks', async () => {
    const calls = [];
    const api = fakeApi({ calls, entries: [
        { path: 'occurrence/2026-12-12.json', type: 'blob', sha: blobSha(1) },
        { path: 'occurrence/2026-12-09.json', type: 'blob', sha: blobSha(2) },
        { path: 'README.md', type: 'blob', sha: blobSha(3) },
        { path: 'occurrence', type: 'tree', sha: blobSha(4) },
    ], blobs: { [blobSha(1)]: enc(claim) } });
    const r = await readPriorCleanupFiles(args(api));
    assert.equal(r.read, true);
    assert.deepEqual(Object.keys(r.files), ['occurrence/2026-12-12.json']);
    assert.ok(calls.every(c => c.startsWith('GET ')));
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-10', files: r.files }),
        { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-12' });
});

test('an unreadable, oversized, mis-sized or non-JSON blob becomes UNREADABLE, and the gate refuses', async () => {
    const bad = [{ ...enc(claim), size: 99999 }, { ...enc(claim), size: 3 }, { content: Buffer.from('nope').toString('base64'), size: 4 },
        'throw', { content: Buffer.from('[1]').toString('base64'), size: 3 }];
    for (const blob of bad) {
        const r = await readPriorCleanupFiles(args(fakeApi({
            entries: [{ path: 'occurrence/2026-12-12.json', type: 'blob', sha: blobSha(1) }], blobs: { [blobSha(1)]: blob } })));
        assert.equal(r.files['occurrence/2026-12-12.json'], UNREADABLE);
        assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-10', files: r.files }).admitted, false);
    }
});

test('a state head not descended from the baseline, a truncated listing or an API failure refuses', async () => {
    const entries = [];
    for (const cmp of [{ status: 'diverged', behind_by: 1, base_commit: { sha: BASE } },
        { status: 'ahead', behind_by: 0, base_commit: { sha: TIP } }, { status: 'behind', behind_by: 2, base_commit: { sha: BASE } }])
        assert.deepEqual(await readPriorCleanupFiles(args(fakeApi({ entries, cmp }))),
            { read: false, reason: 'nightly-cleanup-baseline-not-ancestor' });
    assert.deepEqual(await readPriorCleanupFiles(args(fakeApi({ entries, truncated: true }))),
        { read: false, reason: 'nightly-state-tree-unverified' });
    assert.deepEqual(await readPriorCleanupFiles(args(async () => { throw Error('down'); })),
        { read: false, reason: 'nightly-cleanup-state-unavailable' });
});

test('a missing or malformed baseline is not installed: no read is attempted', async () => {
    for (const a of [{ baselineCommit: '', baselineDate: '2026-12-10' }, { baselineCommit: BASE, baselineDate: '' },
        { baselineCommit: BASE.slice(1), baselineDate: '2026-12-10' }]) {
        const calls = [];
        assert.deepEqual(await readPriorCleanupFiles({ api: fakeApi({ entries: [], calls }), ...a }),
            { read: false, reason: 'nightly-cleanup-baseline-not-installed' });
        assert.equal(calls.length, 0);
    }
});

test('a record path that is a tree, or has no blob sha, is UNREADABLE rather than skipped', async () => {
    const r = await readPriorCleanupFiles(args(fakeApi({ entries: [
        { path: 'occurrence/2026-12-12.json', type: 'blob', sha: blobSha(1) },
        { path: 'cleanup/2026-12-12.json', type: 'tree', sha: blobSha(5) },
    ], blobs: { [blobSha(1)]: enc(claim) } })));
    assert.equal(r.files['cleanup/2026-12-12.json'], UNREADABLE);
    assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-10', files: r.files }).admitted, false);
});

test('issuer pre-claim step: refuses on the unresolved 49002004878 claim, admits a fully cleared history', async () => {
    const { admitAfterPriorCleanup } = require('../prior-cleanup-read.cjs');
    const { REQUIRED } = require('../schedule-node-contract.cjs');
    const env = { NIGHTLY_CLEANUP_BASELINE_COMMIT: BASE, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-10' };
    const entries = [{ path: 'occurrence/2026-12-12.json', type: 'blob', sha: blobSha(1) }];
    assert.deepEqual(await admitAfterPriorCleanup({ env, api: fakeApi({ entries, blobs: { [blobSha(1)]: enc(claim) } }) }),
        { admitted: false, reason: 'nightly-prior-cleanup-record-missing' });
    const record = { schema: 'speaksharp-nightly-cleanup/v1', slot: claim.slot, runId: claim.runId, attempt: 1,
        sourceSha: claim.sourceSha, servedSha: claim.servedSha,
        legs: Object.fromEntries(REQUIRED.map(id => [id, { mayHaveLaunched: true, cleanup: 'complete' }])) };
    const cleared = await admitAfterPriorCleanup({ env, api: fakeApi({
        entries: [...entries, { path: 'cleanup/2026-12-12.json', type: 'blob', sha: blobSha(6) }],
        blobs: { [blobSha(1)]: enc(claim), [blobSha(6)]: enc(record) } }) });
    assert.deepEqual(cleared, { admitted: true, stateHead: TIP });
    assert.deepEqual(await admitAfterPriorCleanup({ env: {}, api: fakeApi({ entries }) }),
        { admitted: false, reason: 'nightly-cleanup-baseline-not-installed' });
});

test('the claim is pinned to the state head the cleanup decision read; a moved ref refuses the claim', async () => {
    const { pinStateHead } = require('../prior-cleanup-read.cjs');
    const { claimHostedNight } = require('../nightly-state-claim.cjs');
    const NEW = '5'.repeat(40);
    const writes = [];
    const base = (head) => async (method, endpoint, body) => {
        if (method !== 'GET') { writes.push(endpoint); }
        if (endpoint.endsWith('/git/ref/heads/nightly-regression-state'))
            return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: writes.some(w => w.includes('/refs/')) ? NEW : head } };
        if (endpoint.includes('/compare/')) return { status: 'ahead', behind_by: 0, base_commit: { sha: BASE } };
        if (endpoint.endsWith(`/git/commits/${head}`)) return { sha: head, tree: { sha: TREE } };
        if (endpoint.includes(`/git/trees/${TREE}`)) return { sha: TREE, truncated: false, tree: [] };
        if (endpoint.endsWith('/git/trees')) return { sha: '6'.repeat(40) };
        if (endpoint.endsWith('/git/commits')) return { sha: NEW, tree: { sha: '6'.repeat(40) }, parents: [{ sha: head }] };
        if (endpoint.includes('/git/refs/')) return {};
        throw Error(`unexpected ${endpoint}`);
    };
    const occurrence = { repo: 'relativityE/speaksharp', workflow: '.github/workflows/nightly-node.yml', name: 'schedule',
        ref: 'refs/heads/main', refProtected: true, attempt: 1, runId: '500', slot: '2026-12-14T03:00:00Z', sha: 'a'.repeat(40) };
    const args = { occurrence, servedSha: 'b'.repeat(40), policyDigest: 'c'.repeat(64), pinnedRoot: BASE };
    const ok = await claimHostedNight({ ...args, api: pinStateHead(base(TIP), TIP) });
    assert.equal(ok.admitted, true, JSON.stringify(ok));
    writes.length = 0;
    const moved = await claimHostedNight({ ...args, api: pinStateHead(base('7'.repeat(40)), TIP) });
    assert.deepEqual(moved, { admitted: false, reason: 'nightly-state-claim-not-confirmed' });
    assert.deepEqual(writes, []);
    assert.throws(() => pinStateHead(base(TIP), ''), /unpinned/);
});

test('a manual run keyed by its run id is read and reaches the gate; an unproven one blocks (PO, 12-15)', async () => {
    const manual = { ...claim, slot: '2026-12-15T03:00:00Z', runId: '601' };
    const api = fakeApi({ entries: [
        { path: 'occurrence/2026-12-15-run-601.json', type: 'blob', sha: blobSha(1) },
        { path: 'occurrence/2026-12-09-run-5.json', type: 'blob', sha: blobSha(2) },
        { path: 'occurrence/2026-12-15-run-0.json', type: 'blob', sha: blobSha(3) },
    ], blobs: { [blobSha(1)]: enc(manual) } });
    const r = await readPriorCleanupFiles(args(api));
    assert.deepEqual(Object.keys(r.files), ['occurrence/2026-12-15-run-601.json']);
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-10', files: r.files }),
        { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-15-run-601' });
});
