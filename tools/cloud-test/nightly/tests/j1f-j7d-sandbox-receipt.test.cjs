"use strict";
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreSandboxDeletion } = require('../j1f-j7d-sandbox-receipt.cjs');
const { deletionFixture: fixture, hash, combinedName, checksumName } = require('./deletion-sandbox-fixture.cjs');
test('maps two independent pre-teardown deletions without deployed credit', async () => {
    const result = await scoreSandboxDeletion(await fixture());
    assert.equal(result.proofScope,'stripe-test-mode-sandbox');
    assert.equal(result.countsAsDeployedExecution,false);
    assert.deepEqual(Object.values(result.legs).map(x=>x.outcome),['PASS','PASS']);
    assert.ok(!JSON.stringify(result).includes(hash('owner-a')));
});
test('sharing cleanup does not credit an account which fallback removed', async () => {
    const result = await scoreSandboxDeletion(await fixture({extra:{fallbackCleanup:'RAN'}}));
    assert.deepEqual(Object.values(result.legs).map(x=>x.outcome),['HOLD','PASS']);
    assert.equal(result.legs['J1.f'].reason,'fallback_cleanup_ran');
});
test('destroyed stack is no substitute for browser journey success or a Stripe test receipt', async () => {
    for (const [edit,reason] of [[{journeys:'failure'},'journey_step_failed'],[{stripeMode:'live'},'stripe_mode']]) {
        const result = await scoreSandboxDeletion(await fixture(edit));
        for (const v of Object.values(result.legs)) { assert.equal(v.outcome,'HOLD'); assert.match(v.reason,new RegExp(reason)); }
    }
});
test('wrong attempt, workflow or release cannot bind the receipt', async () => {
    for (const edit of [{attempt:2},{path:'.github/workflows/other.yml'},{headSha:'b'.repeat(40)},{event:'schedule'}]) {
        const f = await fixture();
        const result = await scoreSandboxDeletion({...f,run:{...f.run,...edit}});
        assert.deepEqual(Object.values(result.legs).map(x=>x.reason),Array(2).fill('sandbox-run-identity-mismatch'));
    }
});
test('rewriting the scored receipt and its checksum cannot override raw evidence', async () => {
    const f = await fixture({extra:{fallbackCleanup:'RAN'}});
    const combined = JSON.parse(f.files.get(combinedName));
    combined.legs['J1.f'] = 'PASSED';
    const changed = Buffer.from(JSON.stringify(combined));
    f.files.set(combinedName,changed);
    assert.equal((await scoreSandboxDeletion(f)).legs['J1.f'].reason,'sandbox-combined-digest-mismatch');
    f.files.set(checksumName,Buffer.from(`${hash(changed)}  ${combinedName}\n`));
    assert.equal((await scoreSandboxDeletion(f)).legs['J1.f'].reason,'sandbox-combined-rescore-mismatch');
});
