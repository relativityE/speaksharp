"use strict";
// PO, 12-15: an occurrence with no `cleanup/<date>.json` (run 49002004878 died before any cleanup writer) may be cleared by
// ONE bound run-wide inventory record, `recovery/<date>/run.json`, proving nothing from that run remains on production
// today. Only an exact, cleared, bound record clears it; residue, unreadable, another run, another build or another night
// refuses, and every existing path (cleanup record, per-leg recovery) behaves exactly as before.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const gate = require('../prior-cleanup-gate.cjs');
const { UNREADABLE } = gate;
const { REQUIRED } = require('../schedule-node-contract.cjs');
// Historical Dec 12 assertions, unchanged (Sam, 12-16): bound explicitly to the reviewed Dec 12 target, which is no longer active.
const T = require('./historical-dec12-inventory-target.cjs');
const priorCleanupAdmission = (o) => gate.priorCleanupAdmission({ inventoryTarget: T, ...o });

const DATE = '2026-12-12';
const ZERO = Object.freeze({ accounts: 0, fences: 0, journal: 0, trial: 0, spend: 0, feedback: 0 });
const claim = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: 1,
    sourceSha: T.sourceSha, servedSha: T.servedSha, policyDigest: 'd'.repeat(64) });
const inventory = (over = {}) => ({ schema: 'speaksharp-nightly-run-inventory/v1', slot: T.slot, runId: T.runId, attempt: 1,
    sourceSha: T.sourceSha, servedSha: T.servedSha, outcome: 'cleared', evidence: { ...ZERO },
    inventory: { runId: '49300000001', attempt: 1, sha: 'c'.repeat(40) }, ...over });
const decide = (extra) => priorCleanupAdmission({ baselineDate: DATE, files: { [`occurrence/${DATE}.json`]: claim, ...extra } });
const RUN_JSON = `recovery/${DATE}/run.json`;

test('without a cleanup record, a bound cleared run inventory clears the whole occurrence', () => {
    assert.deepEqual(decide({}), { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: DATE });
    assert.deepEqual(decide({ [RUN_JSON]: inventory() }), { admitted: true, checked: 1 });
    // The two older owner-disposition files already on the state ref (other run ids) do not change the answer.
    assert.deepEqual(decide({ [RUN_JSON]: inventory(), [`recovery/${DATE}/48964884535-1.json`]: { cleanupVerified: false } }),
        { admitted: true, checked: 1 });
});

test('residue, unreadable or any unbound field refuses: unknown is never zero', () => {
    const refused = { admitted: false, reason: 'nightly-prior-run-inventory-unproven', slot: DATE };
    for (const rec of [
        inventory({ outcome: 'residue' }), inventory({ outcome: 'unreadable' }), inventory({ outcome: undefined }),
        ...Object.keys(ZERO).flatMap(k => [
            inventory({ evidence: { ...ZERO, [k]: 1 } }), inventory({ evidence: { ...ZERO, [k]: '0' } }),
            inventory({ evidence: Object.fromEntries(Object.entries(ZERO).filter(([key]) => key !== k)) })]),
        inventory({ evidence: { accounts: 0, fences: 0, journal: 0, trial: 0, spend: 0 } }),   // without the feedback source
        inventory({ evidence: { ...ZERO, extra: 0 } }), inventory({ evidence: null }),
        inventory({ runId: '49002004879' }), inventory({ attempt: 2 }), inventory({ sourceSha: 'a'.repeat(40) }),
        inventory({ servedSha: 'b'.repeat(40) }), inventory({ slot: '2026-12-13T03:00:00Z' }),
        inventory({ schema: 'speaksharp-nightly-recovery/v1' }),
        inventory({ inventory: { runId: T.runId, attempt: 1, sha: 'c'.repeat(40) } }),     // the run cannot clear itself
        inventory({ inventory: { runId: '49300000001', attempt: 2, sha: 'c'.repeat(40) } }),
        inventory({ inventory: { runId: '49300000001', attempt: 1, sha: 'main' } }), inventory({ inventory: undefined }),
        null, [], 'cleared',
    ]) assert.deepEqual(decide({ [RUN_JSON]: rec }), refused, JSON.stringify(rec));
    assert.deepEqual(decide({ [RUN_JSON]: UNREADABLE }), { admitted: false, reason: 'nightly-prior-recovery-unreadable', slot: DATE });
    // Another readable recovery file of that night may not be unreadable either.
    assert.deepEqual(decide({ [RUN_JSON]: inventory(), [`recovery/${DATE}/J7.a.json`]: UNREADABLE }),
        { admitted: false, reason: 'nightly-prior-recovery-unreadable', slot: DATE });
});

test('another night\'s inventory, or one at another path, does not clear this night', () => {
    const other = { ...inventory(), slot: '2026-12-11T03:00:00Z' };
    assert.equal(decide({ 'recovery/2026-12-11/run.json': other }).reason, 'nightly-prior-cleanup-record-missing');
    assert.equal(decide({ [`recovery/${DATE}/J7.a.json`]: inventory() }).reason, 'nightly-prior-cleanup-record-missing');
    assert.equal(decide({ [`recovery/${DATE}/run.json.bak`]: inventory() }).reason, 'nightly-prior-cleanup-record-missing');
});

test('existing paths are unchanged: an existing cleanup record still decides, and run.json never overrides it', () => {
    const unproven = Object.fromEntries(REQUIRED.map(id => [id, { mayHaveLaunched: true, cleanup: 'complete' }]));
    unproven['J7.a'] = { mayHaveLaunched: true, cleanup: 'unproven' };
    const cleanup = { schema: 'speaksharp-nightly-cleanup/v1', slot: T.slot, runId: T.runId, attempt: 1, sourceSha: T.sourceSha,
        servedSha: T.servedSha, legs: unproven };
    assert.deepEqual(decide({ [`cleanup/${DATE}.json`]: cleanup, [RUN_JSON]: inventory() }),
        { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: DATE, leg: 'J7.a' });
    const recovered = { schema: 'speaksharp-nightly-recovery/v1', slot: T.slot, runId: T.runId, attempt: 1, leg: 'J7.a',
        sourceSha: T.sourceSha, servedSha: T.servedSha, outcome: 'cleared' };
    assert.deepEqual(decide({ [`cleanup/${DATE}.json`]: cleanup, [`recovery/${DATE}/J7.a.json`]: recovered }),
        { admitted: true, checked: 1 });
});

test('no generic bypass: a bound, cleared run.json for any claim other than the pinned 12-12 occurrence refuses', () => {
    const other = { ...claim, slot: '2026-12-13T03:00:00Z', runId: '49100000000' };
    const rec = inventory({ slot: other.slot, runId: other.runId });
    const r = priorCleanupAdmission({ baselineDate: DATE, files: { 'occurrence/2026-12-13.json': other,
        'recovery/2026-12-13/run.json': rec } });
    assert.deepEqual(r, { admitted: false, reason: 'nightly-prior-run-inventory-unproven', slot: '2026-12-13' });
    // Same run id and slot, but the claim on the ref names another source or served build: not the reviewed occurrence.
    for (const c of [{ ...claim, sourceSha: 'a'.repeat(40) }, { ...claim, servedSha: 'b'.repeat(40) }]) {
        const rr = priorCleanupAdmission({ baselineDate: DATE, files: { [`occurrence/${DATE}.json`]: c,
            [RUN_JSON]: inventory({ sourceSha: c.sourceSha, servedSha: c.servedSha }) } });
        assert.equal(rr.reason, 'nightly-prior-run-inventory-unproven');
    }
});

test('a cleared inventory for one night does not clear a later unproven night', () => {
    const later = { ...claim, slot: '2026-12-13T03:00:00Z', runId: '49100000000' };
    const r = priorCleanupAdmission({ baselineDate: DATE, files: { [`occurrence/${DATE}.json`]: claim, [RUN_JSON]: inventory(),
        'occurrence/2026-12-13.json': later } });
    assert.deepEqual(r, { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-13' });
});

// The issuer's reader must actually hand the gate `recovery/<date>/run.json` from the state ref; otherwise a written record
// could never clear anything. Only that exact lower-case name is added to what the reader loads.
test('the state reader loads recovery/<date>/run.json, and an unreadable one refuses', async () => {
    const reader = require('../prior-cleanup-read.cjs');
    const { readPriorCleanupFiles } = reader;
    const admitAfterPriorCleanup = (o) => reader.admitAfterPriorCleanup({ inventoryTarget: T, ...o });
    const BASE = '1'.repeat(40), TIP = '2'.repeat(40), TREE = '3'.repeat(40);
    const sha = (n) => String(n).padStart(40, '4');
    const enc = (o) => { const s = Buffer.from(JSON.stringify(o)); return { content: s.toString('base64'), size: s.length }; };
    const api = (entries, blobs) => async (method, endpoint) => {
        assert.equal(method, 'GET');
        if (endpoint.endsWith('/git/ref/heads/nightly-regression-state')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: TIP } };
        if (endpoint.includes('/compare/')) return { status: 'ahead', behind_by: 0, base_commit: { sha: BASE } };
        if (endpoint.endsWith(`/git/commits/${TIP}`)) return { sha: TIP, tree: { sha: TREE } };
        if (endpoint.includes(`/git/trees/${TREE}`)) return { sha: TREE, truncated: false, tree: entries };
        const m = /\/git\/blobs\/([0-9a-f]{40})$/.exec(endpoint);
        if (m && blobs[m[1]]) return { sha: m[1], encoding: 'base64', ...blobs[m[1]] };
        throw Error(`unexpected ${endpoint}`);
    };
    const env = { NIGHTLY_CLEANUP_BASELINE_COMMIT: BASE, NIGHTLY_CLEANUP_BASELINE_DATE: DATE };
    const entries = [{ path: `occurrence/${DATE}.json`, type: 'blob', sha: sha(1) }, { path: RUN_JSON, type: 'blob', sha: sha(2) },
        { path: `recovery/${DATE}/48964884535-1.json`, type: 'blob', sha: sha(3) }, { path: `recovery/${DATE}/runs.json`, type: 'blob', sha: sha(3) },
        { path: `recovery/${DATE}/run.json.bak`, type: 'blob', sha: sha(3) }, { path: `recovery/${DATE}/sub/run.json`, type: 'blob', sha: sha(3) }];
    const read = await readPriorCleanupFiles({ api: api(entries, { [sha(1)]: enc(claim), [sha(2)]: enc(inventory()) }), baselineCommit: BASE, baselineDate: DATE });
    assert.deepEqual(Object.keys(read.files).sort(), [`occurrence/${DATE}.json`, RUN_JSON].sort());
    assert.deepEqual(await admitAfterPriorCleanup({ api: api(entries, { [sha(1)]: enc(claim), [sha(2)]: enc(inventory()) }), env }), { admitted: true, stateHead: TIP });
    assert.deepEqual(await admitAfterPriorCleanup({ api: api(entries, { [sha(1)]: enc(claim), [sha(2)]: enc(inventory({ outcome: 'residue' })) }), env }),
        { admitted: false, reason: 'nightly-prior-run-inventory-unproven' });
    assert.deepEqual(await admitAfterPriorCleanup({ api: api(entries, { [sha(1)]: enc(claim), [sha(2)]: { content: 'bm9wZQ==', size: 4 } }), env }),
        { admitted: false, reason: 'nightly-prior-recovery-unreadable' });
    assert.deepEqual(await admitAfterPriorCleanup({ api: api(entries.filter(e => e.path !== RUN_JSON), { [sha(1)]: enc(claim) }), env }),
        { admitted: false, reason: 'nightly-prior-cleanup-record-missing' });
});
