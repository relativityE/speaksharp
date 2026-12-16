"use strict";
// Sam, 12-16: the run-wide inventory is pinned to manual occurrence 2026-12-16-run-49809044924 (attempt 1, source and served
// 1bfc0c4c). No input selects it. These are the exact-binding controls: wrong run, manual key, nonzero and unreadable.
const test = require('node:test');
const assert = require('node:assert/strict');
const { NIGHTLY_RUN_INVENTORY_TARGET: T, targetKey, claimIsInventoryTarget, buildRunInventoryRecord, runInventoryClears } =
    require('../nightly-run-inventory-record.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');

const SHA = '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0';
const KEY = '2026-12-16-run-49809044924';
const SOURCES = ['accounts', 'fences', 'journal', 'trial', 'spend', 'feedback'];
// The claim exactly as stored on the state ref (policy digest included: the binding ignores it, as before).
const claim = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-16T03:00:00Z', runId: '49809044924', attempt: 1,
    sourceSha: SHA, servedSha: SHA, policyDigest: 'd'.repeat(64) });
const zero = () => Object.fromEntries(SOURCES.map((k) => [k, { state: 'read', count: 0 }]));
const report = (over = {}) => ({ status: 'CLEARED', runId: '49809044924', attempt: 1, sources: zero(), unreadableSurfaces: [], ...over });
const inventory = { runId: '49900000001', attempt: 1, sha: 'c'.repeat(40) };

test('the reviewed target is exactly the manual 12-16 occurrence, frozen, under its own run key', () => {
    assert.deepEqual({ ...T }, { slot: '2026-12-16T03:00:00Z', runId: '49809044924', attempt: 1, sourceSha: SHA, servedSha: SHA, manual: true });
    assert.ok(Object.isFrozen(T));
    assert.equal(targetKey(T), KEY);
    assert.equal(claimIsInventoryTarget(claim), true);
    const record = buildRunInventoryRecord({ claim, report: report(), inventory });
    assert.deepEqual(record.evidence, Object.fromEntries(SOURCES.map((k) => [k, 0])));
    assert.equal(runInventoryClears(record, claim, '2026-12-16', undefined, KEY), true);
});

test('wrong run: any other run, attempt, slot, source or served release binds nothing', () => {
    const wrong = [{ runId: '49809044925' }, { runId: '49002004878' }, { attempt: 2 }, { attempt: '1' }, { slot: '2026-12-15T03:00:00Z' },
        { sourceSha: 'a'.repeat(40) }, { servedSha: 'b'.repeat(40) }, { schema: 'speaksharp-nightly-claim/v2' }];
    for (const over of wrong) {
        const c = { ...claim, ...over };
        assert.equal(claimIsInventoryTarget(c), false, JSON.stringify(over));
        assert.equal(buildRunInventoryRecord({ claim: c, report: report(), inventory }), null, JSON.stringify(over));
    }
    for (const over of [{ runId: '49809044925' }, { attempt: 2 }])
        assert.equal(buildRunInventoryRecord({ claim, report: report(over), inventory }), null, `a report for ${JSON.stringify(over)}`);
    assert.equal(buildRunInventoryRecord({ claim, report: report(), inventory: { ...inventory, runId: '49809044924' } }), null,
        'the inventory cannot be the run it inventories');
});

test('manual key: only the run key clears; a date-key copy of the same claim and record never does', () => {
    const record = buildRunInventoryRecord({ claim, report: report(), inventory });
    for (const key of ['2026-12-16', undefined, `${KEY}x`, '2026-12-16-run-49809044925'])
        assert.equal(runInventoryClears(record, claim, '2026-12-16', undefined, key), false, String(key));
    const atRunKey = priorCleanupAdmission({ baselineDate: '2026-12-13',
        files: { [`occurrence/${KEY}.json`]: claim, [`recovery/${KEY}/run.json`]: record } });
    assert.deepEqual(atRunKey, { admitted: true, checked: 1 });
    const atDateKey = priorCleanupAdmission({ baselineDate: '2026-12-13',
        files: { 'occurrence/2026-12-16.json': claim, 'recovery/2026-12-16/run.json': record } });
    assert.deepEqual(atDateKey, { admitted: false, reason: 'nightly-prior-run-inventory-unproven', slot: '2026-12-16' });
    const crossed = priorCleanupAdmission({ baselineDate: '2026-12-13',
        files: { [`occurrence/${KEY}.json`]: claim, 'recovery/2026-12-16/run.json': record } });
    assert.deepEqual(crossed, { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: KEY });
});

test('nonzero, unreadable, missing or extra sources never build or clear a record: unknown is never zero', () => {
    for (const k of SOURCES) {
        for (const bad of [{ state: 'read', count: 1 }, { state: 'unreadable', reason: 'x' }, { state: 'read' }, { state: 'read', count: '0' },
            { state: 'read', count: -0.5 }, null]) {
            const sources = { ...zero(), [k]: bad };
            assert.equal(buildRunInventoryRecord({ claim, report: report({ sources }), inventory }), null, `${k}: ${JSON.stringify(bad)}`);
        }
        const { [k]: _dropped, ...missing } = zero();
        assert.equal(buildRunInventoryRecord({ claim, report: report({ sources: missing }), inventory }), null, `${k} missing`);
    }
    assert.equal(buildRunInventoryRecord({ claim, report: report({ sources: { ...zero(), billing: { state: 'read', count: 0 } } }), inventory }), null);
    for (const over of [{ status: 'RESIDUE' }, { status: 'UNREADABLE' }, { unreadableSurfaces: ['coaching_fallback_attempts'] }, { unreadableSurfaces: null }])
        assert.equal(buildRunInventoryRecord({ claim, report: report(over), inventory }), null, JSON.stringify(over));
    const record = buildRunInventoryRecord({ claim, report: report(), inventory });
    for (const k of SOURCES) {
        const forged = { ...record, evidence: { ...record.evidence, [k]: 1 } };
        assert.equal(runInventoryClears(forged, claim, '2026-12-16', undefined, KEY), false, `a stored record with ${k}=1`);
    }
});

test('manual key, writer itself: a state tree holding the claim only under the date key writes nothing', async () => {
    const { writeRunInventoryRecord } = require('../nightly-run-inventory-record.cjs');
    const record = buildRunInventoryRecord({ claim, report: report(), inventory });
    const OLD = '1'.repeat(40);
    const TREE = '2'.repeat(40);
    const calls = [];
    const stateTree = (path) => async (method, endpoint) => {
        calls.push(`${method} ${endpoint}`);
        if (method !== 'GET') throw new Error('no write may be attempted');
        if (endpoint.endsWith('/git/ref/heads/nightly-regression-state')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: OLD } };
        if (endpoint.endsWith(`/git/commits/${OLD}`)) return { sha: OLD, tree: { sha: TREE } };
        if (endpoint.endsWith(`/git/trees/${TREE}?recursive=1`)) return { sha: TREE, truncated: false, tree: [{ path, type: 'blob', sha: '3'.repeat(40) }] };
        throw new Error(`unexpected ${endpoint}`);
    };
    assert.deepEqual(await writeRunInventoryRecord({ claim, record, api: stateTree('occurrence/2026-12-16.json') }),
        { written: false, reason: 'nightly-run-inventory-claim-key-mismatch' });
    assert.equal(calls.some((c) => !c.startsWith('GET ') || c.includes('/git/blobs/')), false);
});

test('reverse (Sam, 12-16): the 12-16 all-zero record never clears a scheduled claim or another manual run on that date', () => {
    const record = buildRunInventoryRecord({ claim, report: report(), inventory });
    const scheduled = { ...claim, runId: '49800000001', policyDigest: 'e'.repeat(64) };
    const otherManual = { ...claim, runId: '49809044925' };
    // Directly: neither claim is the target, under any key.
    for (const [c, key] of [[scheduled, '2026-12-16'], [scheduled, KEY], [otherManual, '2026-12-16-run-49809044925'], [otherManual, KEY]])
        assert.equal(runInventoryClears(record, c, '2026-12-16', undefined, key), false, `${c.runId} @ ${key}`);
    // Through the gate, with the record copied beside each claim: both refuse, and so does the night as a whole.
    const scheduledNight = priorCleanupAdmission({ baselineDate: '2026-12-13',
        files: { 'occurrence/2026-12-16.json': scheduled, 'recovery/2026-12-16/run.json': record } });
    assert.deepEqual(scheduledNight, { admitted: false, reason: 'nightly-prior-run-inventory-unproven', slot: '2026-12-16' });
    const otherManualNight = priorCleanupAdmission({ baselineDate: '2026-12-13',
        files: { 'occurrence/2026-12-16-run-49809044925.json': otherManual, 'recovery/2026-12-16-run-49809044925/run.json': record } });
    assert.deepEqual(otherManualNight, { admitted: false, reason: 'nightly-prior-run-inventory-unproven', slot: '2026-12-16-run-49809044925' });
    const both = priorCleanupAdmission({ baselineDate: '2026-12-13', files: {
        [`occurrence/${KEY}.json`]: claim, [`recovery/${KEY}/run.json`]: record,
        'occurrence/2026-12-16-run-49809044925.json': otherManual, 'recovery/2026-12-16-run-49809044925/run.json': record } });
    assert.equal(both.admitted, false, 'clearing this run never clears its neighbour');
});

test('one active target: the reviewed Dec 12 occurrence no longer clears by default (its record stays history)', () => {
    const DEC12 = require('./historical-dec12-inventory-target.cjs');
    const dec12Claim = { schema: 'speaksharp-nightly-claim/v1', ...DEC12 };
    const dec12Record = buildRunInventoryRecord({ claim: dec12Claim, report: report({ runId: DEC12.runId }), inventory, target: DEC12 });
    assert.ok(dec12Record, 'the historical record is still well formed against its own target');
    assert.equal(claimIsInventoryTarget(dec12Claim), false);
    assert.equal(runInventoryClears(dec12Record, dec12Claim, '2026-12-12', undefined, '2026-12-12'), false);
    assert.equal(targetKey(DEC12), '2026-12-12');
});

test('manual key, reader itself: the write CLI never reads a date-key copy of the manual claim', async () => {
    const { readTargetClaim } = require('../nightly-run-inventory-write-cli.cjs');
    const OLD = '1'.repeat(40);
    const TREE = '2'.repeat(40);
    const BLOB = '3'.repeat(40);
    const read = async (path) => {
        const calls = [];
        const api = async (method, endpoint) => {
            calls.push(endpoint);
            if (endpoint.endsWith('/git/ref/heads/nightly-regression-state')) return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: OLD } };
            if (endpoint.endsWith(`/git/commits/${OLD}`)) return { sha: OLD, tree: { sha: TREE } };
            if (endpoint.endsWith(`/git/trees/${TREE}?recursive=1`)) return { sha: TREE, truncated: false, tree: [{ path, type: 'blob', sha: BLOB }] };
            if (endpoint.endsWith(`/git/blobs/${BLOB}`)) return { sha: BLOB, encoding: 'base64', content: Buffer.from(JSON.stringify(claim)).toString('base64') };
            throw new Error(`unexpected ${endpoint}`);
        };
        return { claim: await readTargetClaim({ api }), blobRead: calls.some((c) => c.includes('/git/blobs/')) };
    };
    assert.deepEqual(await read(`occurrence/${KEY}.json`), { claim, blobRead: true });
    assert.deepEqual(await read('occurrence/2026-12-16.json'), { claim: null, blobRead: false });
});
