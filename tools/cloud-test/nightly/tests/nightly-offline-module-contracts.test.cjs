'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readBounded } = require('../next-safe-cli.cjs');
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
