'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readBounded } = require('../next-safe-cli.cjs');
const { spawnSync } = require('node:child_process');
const { INSTANCE_TIMELINE_CAP, instanceTimeline, instanceTraceGaps } = require('../instance-timeline.cjs');
const { REPEAT_STOP_CODES, REPEAT_STOP_FAIL_CODES } = require('../repeat-stop-codes.cjs');
const { trialCrossingVerdicts } = require('../oracles/trial-crossing.cjs');
const { NIGHTLY, STRICT, preflightMatches, trustedNightlyKickoff } = require('../release-binding-policy.cjs');

test('the continuation reader accepts bounded local receipts and rejects missing or oversized evidence', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'continuation-packet-'));
    try {
        const receipt = path.join(dir, 'receipt.json');
        fs.writeFileSync(receipt, '{}');
        assert.deepEqual(readBounded(receipt), Buffer.from('{}'));
        for (const invalid of ['receipt.json', dir, path.join(dir, 'absent')])
            assert.equal(readBounded(invalid), null);
        fs.writeFileSync(receipt, Buffer.alloc(8193, ' '));
        assert.equal(readBounded(receipt), null);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('J1.e only credits a same-take save whose expiry crossing was observed', () => {
    const facts = { ownershipVerified: true, releaseVerified: true, expiryReadBack: true,
        admittedAt: 1, expiryObservedAt: 2, stoppedAt: 3, settledAt: 4,
        completedRowsForTake: 1, otherCompletedRows: 0, sameAdmittedTake: true, saveConfirmed: true };
    assert.equal(trialCrossingVerdicts(facts).crossing.outcome, 'PASS');
    assert.equal(trialCrossingVerdicts({ ...facts, expiryReadBack: false }).crossing.outcome, 'HOLD');
    assert.equal(trialCrossingVerdicts({ ...facts, sameAdmittedTake: false }).crossing.outcome, 'FAIL');
    assert.equal(trialCrossingVerdicts(facts).nextSignIn.outcome, 'HOLD');
});

test('trusted nightly allows source/build drift but never a mismatched served release', async () => {
    const served = 'a'.repeat(40), main = 'b'.repeat(40);
    assert.equal(preflightMatches(NIGHTLY, { served, main }, served), true);
    assert.equal(preflightMatches(STRICT, { served, main }, served), false);
    assert.equal(preflightMatches(NIGHTLY, { served: main, main }, served), false);
    const request = { releaseSha: served, orchestrationSha: main };
    assert.equal(await trustedNightlyKickoff({ ...request,
        discover: async () => ({ allowed: true, state: 'SERVED', releaseSha: served }) }), true);
    assert.equal(await trustedNightlyKickoff({ ...request,
        discover: async () => ({ allowed: true, state: 'SERVED', releaseSha: main }) }), false);
    assert.equal(await trustedNightlyKickoff({ ...request,
        discover: async () => { throw new Error('unavailable'); } }), false);
});

test('the J6 call timeline keeps the last fixed-word calls only, and one malformed or extra part drops it whole', () => {
    const call = 'close:200:true:first:same';
    assert.deepEqual(instanceTimeline(`open:-:unobserved:unknown:new,${call}`), [
        { op: 'open', status: null, result: 'unobserved', doc: 'unknown', login: 'new' },
        { op: 'close', status: 200, result: 'true', doc: 'first', login: 'same' }]);
    assert.equal(instanceTimeline(Array(INSTANCE_TIMELINE_CAP + 3).fill(call).join(',')).length, INSTANCE_TIMELINE_CAP);
    assert.deepEqual(instanceTimeline(instanceTimeline(call)), instanceTimeline(call));
    for (const bad of ['', null, `${call}:extra`, 'close:200:true:first', 'close:999:true:first:same', 'close:200:true:first:someone', `${call},free text`,
        [{ ...instanceTimeline(call)[0], note: 'free text' }], 'x'.repeat(1025)]) assert.equal(instanceTimeline(bad), null, String(bad).slice(0, 40));
});

test('the J6 trace gaps publish only their closed counts, and counts that do not add up are refused', () => {
    const gaps = { g0TraceOverflow: false, g0UnreadBodies: 0, g0UnansweredOpen: 0, g0UnansweredRenew: 1, g0UnansweredClose: 1, g0UnansweredRelease: 0,
        g0UnansweredHandoff: 0, g0FirstDrain: 'settled', g0FinalDrain: 'timeout' };
    const leave = { ...gaps, g0UnansweredAfterLoadSeen: 1, g0UnansweredNoLoadSeen: 1, g0LeaveTo: 'signin' };
    for (const good of [gaps, leave, { ...leave, g0UnansweredCloseDirect: 1, g0UnansweredCloseSdk: 0 }]) assert.deepEqual(instanceTraceGaps(good), good);
    for (const bad of [null, [], { ...gaps, note: 'free text' }, { ...gaps, g0FirstDrain: 'later' }, { ...gaps, g0UnreadBodies: -1 }, { ...gaps, g0LeaveTo: 'none' },
        { ...leave, g0UnansweredNoLoadSeen: 0 }, { ...leave, g0LeaveTo: 'none' }, { ...leave, g0UnansweredCloseDirect: 0, g0UnansweredCloseSdk: 0 }])
        assert.equal(instanceTraceGaps(bad), null, JSON.stringify(bad));
});

test('a failed repeat stop can publish every closed code except the passing one', () => {
    assert.equal(new Set(REPEAT_STOP_CODES).size, REPEAT_STOP_CODES.length);
    assert.ok(REPEAT_STOP_CODES.includes('none'));
    assert.deepEqual([...REPEAT_STOP_FAIL_CODES, 'none'].sort(), [...REPEAT_STOP_CODES].sort());
});

test('the lane timing command writes its file, says unavailable and exits 0 when it can read nothing', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'lane-timing-'));
    try {
        const out = path.join(dir, 'timing.json');
        const ran = spawnSync(process.execPath, [require.resolve('../nightly-lane-timing-cli.cjs'), out], { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 20_000 });
        assert.equal(ran.status, 0, ran.stderr);
        assert.match(ran.stdout, /unavailable/);
        assert.equal(typeof JSON.parse(fs.readFileSync(out, 'utf8')), 'object');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
