"use strict";
// A nightly may claim today's slot only when every claim since the verified baseline has proven cleanup for every leg it
// launched, or a recovery bound to that exact run, attempt and leg. Missing, unreadable or unknown evidence refuses.
// Pure: the caller reads the state tree; this decides before any claim() is made (Sam, 12-13, after run 49002004878).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { priorCleanupAdmission, UNREADABLE } = require('../prior-cleanup-gate.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');

const SRC = 'a'.repeat(40);
const SERVED = 'b'.repeat(40);
const claim = (date, runId = '100') => ({ schema: 'speaksharp-nightly-claim/v1', slot: `${date}T03:00:00Z`, runId, attempt: 1,
    sourceSha: SRC, servedSha: SERVED, policyDigest: 'c'.repeat(64) });
const cleanup = (date, legs, runId = '100') => ({ schema: 'speaksharp-nightly-cleanup/v1', slot: `${date}T03:00:00Z`, runId,
    attempt: 1, sourceSha: SRC, servedSha: SERVED, legs });
const recovery = (date, leg, over = {}) => ({ schema: 'speaksharp-nightly-recovery/v1', slot: `${date}T03:00:00Z`, runId: '100',
    attempt: 1, leg, sourceSha: SRC, servedSha: SERVED, outcome: 'cleared', ...over });
const clean = Object.fromEntries(REQUIRED.map(id => [id, { mayHaveLaunched: true, cleanup: 'complete' }]));
clean['J7.b'] = { mayHaveLaunched: false, cleanup: 'no-effects' };
const unproven = { mayHaveLaunched: true, cleanup: 'unproven' };
const decide = (files, baseline = '2026-12-10') => priorCleanupAdmission({ baselineDate: baseline, files });

test('every leg that launched since the baseline proved cleanup: admitted', () => {
    const r = decide({
        'occurrence/2026-12-11.json': claim('2026-12-11', '99'), 'cleanup/2026-12-11.json': cleanup('2026-12-11', clean, '99'),
        'occurrence/2026-12-12.json': claim('2026-12-12'), 'cleanup/2026-12-12.json': cleanup('2026-12-12', clean),
    });
    assert.deepEqual(r, { admitted: true, checked: 2 });
});

test('a launched leg whose cleanup did not run refuses, naming the claim and leg (J7.a, run 49002004878)', () => {
    const r = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12'),
        'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': unproven }) });
    assert.deepEqual(r, { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: '2026-12-12', leg: 'J7.a' });
});

test('an older unresolved claim still blocks when a later night was clean: every claim since the baseline is scanned', () => {
    const r = decide({
        'occurrence/2026-12-11.json': claim('2026-12-11', '99'),
        'cleanup/2026-12-11.json': cleanup('2026-12-11', { ...clean, 'J1.a': unproven }, '99'),
        'occurrence/2026-12-12.json': claim('2026-12-12'), 'cleanup/2026-12-12.json': cleanup('2026-12-12', clean),
    });
    assert.equal(r.admitted, false);
    assert.equal(r.slot, '2026-12-11');
});

test('claims before the verified baseline are not re-litigated', () => {
    const r = decide({ 'occurrence/2026-12-09.json': claim('2026-12-09') }, '2026-12-10');
    assert.deepEqual(r, { admitted: true, checked: 0 });
});

test('a recovery bound to the exact run, attempt and leg clears that leg', () => {
    const r = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12'),
        'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': unproven }),
        'recovery/2026-12-12/J7.a.json': recovery('2026-12-12', 'J7.a') });
    assert.deepEqual(r, { admitted: true, checked: 1 });
});

test('negative control: a recovery for another run, attempt, leg, source or served build does not clear it', () => {
    for (const over of [{ runId: '101' }, { attempt: 2 }, { leg: 'J7.b' }, { sourceSha: 'd'.repeat(40) },
        { servedSha: 'e'.repeat(40) }, { outcome: 'pending' }]) {
        const r = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': unproven }),
            'recovery/2026-12-12/J7.a.json': recovery('2026-12-12', 'J7.a', over) });
        assert.equal(r.admitted, false, JSON.stringify(over));
    }
});

test('a claim with no cleanup record refuses: the run may have died before its writer (fails closed)', () => {
    const r = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12') });
    assert.deepEqual(r, { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-12' });
});

test('unreadable, malformed or mismatched evidence refuses', () => {
    const cases = [
        { 'occurrence/2026-12-12.json': UNREADABLE },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'), 'cleanup/2026-12-12.json': UNREADABLE },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'), 'cleanup/2026-12-12.json': cleanup('2026-12-12', clean, '101') },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': { ...cleanup('2026-12-12', clean), servedSha: 'e'.repeat(40) } },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'), 'cleanup/2026-12-12.json': cleanup('2026-12-12', {}) },
        { 'occurrence/2026-12-12.json': { ...claim('2026-12-12'), slot: '2026-12-13T03:00:00Z' } },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { cleanup: 'complete' } }) },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { launched: true, cleanup: 'complete' } }) },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { mayHaveLaunched: false, cleanup: 'complete' } }) },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { mayHaveLaunched: true, cleanup: 'not-run' } }) },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { mayHaveLaunched: true, cleanup: 'maybe' } }) },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', clean), 'recovery/2026-12-12/J1.a.json': UNREADABLE },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'), 'cleanup/2026-12-12.json': cleanup('2026-12-12',
            Object.fromEntries(Object.entries(clean).filter(([id]) => id !== 'J9.a'))) },
        { 'occurrence/2026-12-12.json': claim('2026-12-12'),
            'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J10': { mayHaveLaunched: false, cleanup: 'no-effects' } }) },
    ];
    for (const files of cases) assert.equal(decide(files).admitted, false, JSON.stringify(Object.keys(files)));
});

test('unknown launch evidence blocks even when cleanup says complete', () => {
    const r = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12'),
        'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J1.a': { mayHaveLaunched: 'maybe', cleanup: 'complete' } }) });
    assert.equal(r.admitted, false);
});

test('trusted pre-action no-effects proof clears an admitted leg; executed:false alone never does', () => {
    const ok = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12'),
        'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { mayHaveLaunched: true, cleanup: 'no-effects' } }) });
    assert.equal(ok.admitted, true);
    const executedFalse = decide({ 'occurrence/2026-12-12.json': claim('2026-12-12'),
        'cleanup/2026-12-12.json': cleanup('2026-12-12', { ...clean, 'J7.a': { mayHaveLaunched: true, cleanup: 'unproven', executed: false } }) });
    assert.equal(executedFalse.admitted, false);
});

test('an invalid baseline or file map refuses', () => {
    for (const args of [{ baselineDate: '12/10', files: {} }, { baselineDate: '2026-12-10', files: null },
        { baselineDate: '2026-12-10', files: [] }, {}])
        assert.equal(priorCleanupAdmission(args).admitted, false);
});

// PO, 12-15: manual runs start whenever the PO says, so one date can hold several; each keeps its own claim and cleanup.
test('same-date manual runs are each checked on their own record; one unproven run blocks, naming its own key', () => {
    const d = '2026-12-15';
    const files = {
        'occurrence/2026-12-15.json': claim(d, '99'), 'cleanup/2026-12-15.json': cleanup(d, clean, '99'),
        'occurrence/2026-12-15-run-601.json': claim(d, '601'), 'cleanup/2026-12-15-run-601.json': cleanup(d, clean, '601'),
        'occurrence/2026-12-15-run-602.json': claim(d, '602'),
        'cleanup/2026-12-15-run-602.json': cleanup(d, { ...clean, 'J4.a': unproven }, '602'),
    };
    assert.deepEqual(decide(files), { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: '2026-12-15-run-602', leg: 'J4.a' });
    // CONTROL: once 602 proves cleanup too, all three records on the date are checked and admitted.
    assert.deepEqual(decide({ ...files, 'cleanup/2026-12-15-run-602.json': cleanup(d, clean, '602') }), { admitted: true, checked: 3 });
    // Another run's cleanup never clears a manual run: 602 with no record of its own is missing, not borrowed from 601.
    const { 'cleanup/2026-12-15-run-602.json': _gone, ...without } = files;
    assert.deepEqual(decide(without), { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-15-run-602' });
});

test('a manual claim stored under another run id is unreadable, never trusted', () => {
    const d = '2026-12-15';
    assert.deepEqual(decide({ 'occurrence/2026-12-15-run-601.json': claim(d, '602'), 'cleanup/2026-12-15-run-601.json': cleanup(d, clean, '602') }),
        { admitted: false, reason: 'nightly-prior-claim-unreadable', slot: '2026-12-15-run-601' });
});
