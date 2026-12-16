'use strict';
// Sam, 12-16: the pinned run's ownerless synthetic feedback reports are PRESERVED as an exact set, never zero and never
// cleared. Offline: the pin, the one-snapshot judge, and the record (which never clears by itself).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const P = require('../preserved-unattributed-feedback.cjs');
const R = require('../nightly-run-inventory-record.cjs');

const ids = (n, seed = 'a') => Array.from({ length: n }, (_, i) =>
    crypto.createHash('sha256').update(`${seed}${i}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5'));
const SET = ids(33);
const TARGET = R.NIGHTLY_RUN_INVENTORY_TARGET;
const pinFor = (set = SET, over = {}) => ({ slot: TARGET.slot, runId: TARGET.runId, attempt: TARGET.attempt, count: set.length,
    digest: P.digestPreservedIds(set), ...over });
const answer = (set, over = {}) => ({ data: set.map(id => ({ id })), count: set.length, error: null, ...over });

test('the shipped pin is the target run and DISABLED (digest null)', () => {
    assert.equal(P.preservedPinState(P.PRESERVED_UNATTRIBUTED_PIN), 'disabled');
    assert.ok(P.preservedPinMatchesTarget(P.PRESERVED_UNATTRIBUTED_PIN, TARGET));
    assert.equal(P.PRESERVED_UNATTRIBUTED_PIN.count, 33);
});

test('a non-null pin that is not exact is malformed', () => {
    const good = pinFor();
    assert.equal(P.preservedPinState(good), 'active');
    for (const bad of [{ ...good, extra: 1 }, { ...good, slot: '2026-12-16T04:00:00Z' }, { ...good, attempt: 2 }, { ...good, count: 0 },
        { ...good, count: 201 }, { ...good, digest: 'x'.repeat(64) }, { ...good, runId: '0' }, null, [], { ...good, digest: undefined }]) {
        assert.equal(P.preservedPinState(bad), 'malformed', JSON.stringify(bad));
    }
});

test('cross-run replay: the pin never applies to another run, attempt or slot', () => {
    const pin = pinFor();
    assert.ok(P.preservedPinMatchesTarget(pin, TARGET));
    for (const other of [{ ...TARGET, runId: '49809044925' }, { ...TARGET, attempt: 2 }, { ...TARGET, slot: '2026-12-17T03:00:00Z' }]) {
        assert.equal(P.preservedPinMatchesTarget(pin, other), false);
    }
});

test('judge: the exact set is preserved with its count and digest, never zero', () => {
    const judged = P.judgePreservedSnapshot(answer([...SET].reverse()), pinFor());
    assert.deepEqual(judged, { ok: true, unresolved: 33, digest: P.digestPreservedIds(SET) });
});

test("judge: Sam's negatives each refuse with a literal reason and no ids", () => {
    const pin = pinFor();
    const cases = [
        ['34 rows', answer([...SET, ...ids(1, 'b')]), 'feedback_set_drift'],
        ['32 rows', answer(SET.slice(1)), 'feedback_set_drift'],
        ['same count, one id swapped', answer([...SET.slice(1), ...ids(1, 'c')]), 'feedback_set_drift'],
        ['zero rows under the pin', answer([]), 'feedback_set_drift'],
        ['count differs from rows', answer(SET, { count: 34 }), 'feedback_read_drift'],
        ['over the bound', answer(SET, { count: 201 }), 'feedback_malformed'],
        ['malformed id', answer([...SET.slice(1), 'not-a-uuid']), 'feedback_malformed'],
        ['duplicate id', answer([...SET.slice(1), SET[1]]), 'feedback_malformed'],
        ['read error', { data: null, count: null, error: { code: '42501' } }, 'feedback_error'],
        ['no answer', null, 'feedback_error'],
    ];
    for (const [name, a, reason] of cases) {
        const judged = P.judgePreservedSnapshot(a, pin);
        assert.deepEqual(judged, { ok: false, reason }, name);
        assert.doesNotMatch(JSON.stringify(judged), /[0-9a-f]{8}-[0-9a-f]{4}-/, `${name}: no id leaks`);
    }
    assert.deepEqual(P.judgePreservedSnapshot(answer(SET), P.PRESERVED_UNATTRIBUTED_PIN), { ok: false, reason: 'feedback_malformed' },
        'a disabled pin never judges a snapshot as preserved');
});

const CLAIM = { schema: 'speaksharp-nightly-claim/v1', slot: TARGET.slot, runId: TARGET.runId, attempt: TARGET.attempt,
    sourceSha: TARGET.sourceSha, servedSha: TARGET.servedSha };
const zero = { state: 'read', count: 0 };
const preservedReport = (pin, over = {}) => ({ status: 'PRESERVED_UNATTRIBUTED', runId: TARGET.runId, attempt: TARGET.attempt, scanned: 1,
    sources: { accounts: zero, fences: zero, journal: zero, trial: zero, spend: zero,
        feedback: { state: 'preserved', unresolved: pin.count, digest: pin.digest } },
    accountsByLabel: {}, unreadableSurfaces: [], history: { spendSettled: 0, spendBindings: 0 }, ...over });
const INV = { runId: '49900000001', attempt: 1, sha: 'a'.repeat(40) };

test('record: an exact preserved report builds a preserved_unattributed record that never clears', () => {
    assert.ok(R.claimIsInventoryTarget(CLAIM, TARGET));
    const pin = pinFor();
    const record = R.buildPreservedInventoryRecord({ claim: CLAIM, report: preservedReport(pin), inventory: INV, pin });
    assert.equal(record.outcome, 'preserved_unattributed');
    assert.deepEqual(record.evidence.feedback, { preserved: 33, digest: pin.digest });
    assert.notEqual(record.evidence.feedback, 0);
    assert.equal(R.runInventoryClears(record, CLAIM, TARGET.slot.slice(0, 10), TARGET, R.targetKey(TARGET)), false);
    assert.equal(R.buildRunInventoryRecord({ claim: CLAIM, report: preservedReport(pin), inventory: INV }), null, 'never a cleared record');
});

test('record: refused when the pin is disabled, mismatched, or any other source is not zero', () => {
    assert.ok(R.claimIsInventoryTarget(CLAIM, TARGET));
    const pin = pinFor();
    const build = (report, p = pin) => R.buildPreservedInventoryRecord({ claim: CLAIM, report, inventory: INV, pin: p });
    assert.equal(build(preservedReport(pin), P.PRESERVED_UNATTRIBUTED_PIN), null, 'disabled pin');
    assert.equal(build(preservedReport(pin), pinFor(SET, { runId: '49809044925' })), null, 'pin for another run');
    assert.equal(build(preservedReport({ ...pin, count: 32 })), null, 'count differs from the pin');
    assert.equal(build(preservedReport(pin, { status: 'CLEARED' })), null);
    assert.equal(build(preservedReport(pin, { unreadableSurfaces: ['x'] })), null);
    const residue = preservedReport(pin); residue.sources.accounts = { state: 'read', count: 1 };
    assert.equal(build(residue), null, 'an account left behind');
    const zeroFeedback = preservedReport(pin); zeroFeedback.sources.feedback = zero;
    assert.equal(build(zeroFeedback), null, 'feedback read as zero is not the preserved set');
});
