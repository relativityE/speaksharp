"use strict";
// PO, 12-15: manual nightly runs start whenever the PO says; each keeps its own records. The schedule keeps one per date.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { occurrenceKey, claimKeys, claimKeyIn, parseOccurrencePath } = require('../occurrence-key.cjs');

const slot = '2026-12-15T03:00:00Z';

test('the schedule keeps the date key; a manual run keys by its own run id', () => {
    assert.equal(occurrenceKey({ slot, runId: '501', manual: false }), '2026-12-15');
    assert.equal(occurrenceKey({ slot, runId: '601', manual: true }), '2026-12-15-run-601');
    for (const bad of [{ slot, runId: '0', manual: true }, { slot, runId: '601' }, { slot: 'x', runId: '601', manual: true },
        { slot, runId: '6O1', manual: true }]) assert.equal(occurrenceKey(bad), null);
});

test('a claim is found under its own run key first, else the date key; never under another run', () => {
    const claim = { slot, runId: '601' };
    assert.deepEqual(claimKeys(claim), ['2026-12-15-run-601', '2026-12-15']);
    const blob = (path) => ({ path, type: 'blob' });
    assert.equal(claimKeyIn([blob('occurrence/2026-12-15.json'), blob('occurrence/2026-12-15-run-601.json')], claim), '2026-12-15-run-601');
    assert.equal(claimKeyIn([blob('occurrence/2026-12-15.json')], claim), '2026-12-15', 'a manual claim made before this change');
    assert.equal(claimKeyIn([blob('occurrence/2026-12-15-run-602.json')], claim), null);
    assert.equal(claimKeyIn([{ path: 'occurrence/2026-12-15-run-601.json', type: 'tree' }], claim), null);
});

test('occurrence paths parse into key, date and run id; anything else is not an occurrence', () => {
    assert.deepEqual(parseOccurrencePath('occurrence/2026-12-15.json'), { key: '2026-12-15', date: '2026-12-15', runId: null });
    assert.deepEqual(parseOccurrencePath('occurrence/2026-12-15-run-601.json'), { key: '2026-12-15-run-601', date: '2026-12-15', runId: '601' });
    for (const p of ['occurrence/2026-12-15-run-0.json', 'occurrence/2026-12-15-run-601.json.bak', 'cleanup/2026-12-15.json', 'occurrence/x.json'])
        assert.equal(parseOccurrencePath(p), null, p);
});
