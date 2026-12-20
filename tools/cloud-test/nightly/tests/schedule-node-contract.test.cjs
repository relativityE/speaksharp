"use strict";
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { ALL_LEGS } = require('../journey-plan.cjs');
const { exerciseScheduledContract } = require('../schedule-node-contract.cjs');

const sha = 'a'.repeat(40);
const slot = '2026-12-11T03:00:00Z';
const expected = ALL_LEGS.map(({id}) => id).filter(id => id !== 'J9.b');
const sandbox = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
const modeFor = id => sandbox.has(id) ? 'stripe-test-mode-sandbox' : 'disposable-fixture';
const signs = p => { const policyBytes = Buffer.from(JSON.stringify(p)); return {
    policyBytes, pinnedPolicyDigest: createHash('sha256').update(policyBytes).digest('hex'),
}; };
function fixture({ fail, failCleanup, read } = {}) {
    const calls = [];
    const claimed = new Set();
    const policy = { mode: 'offline-disposable-contract', slot, sha, adapters: expected.map(id => ({ id, mode: modeFor(id) })) };
    const args = {
        event: { name: 'schedule', ref: 'refs/heads/main', attempt: 1, slot, sha },
        registry: Object.fromEntries(expected.map(id => [id, { mode: modeFor(id), async execute() {
            calls.push(id);
            return { outcome: id === fail ? 'FAIL' : 'PASS', reason: id === fail ? 'product-fixture-failed' : 'fixture-passed', cleanupVerified: id !== failCleanup };
        } }])),
        viewRelease: read ?? (async () => ({ served: sha, main: sha })),
        claimOccurrence: async value => {
            if (claimed.has(value)) return false;
            claimed.add(value);
            return true;
        },
        ...signs(policy),
    };
    return { args, policy, calls, claimed };
}
test('canonical manifest produces nine rows, explicit excluded paid leg and complete ordinary failures', async () => {
    const {args,calls} = fixture({fail:'J5.b'});
    const r = await exerciseScheduledContract(args);
    assert.equal(r.proofScope, 'offline-disposable-contract');
    assert.equal(r.journeys.length, 9);
    assert.equal(r.completed, expected.length);
    assert.deepEqual(calls, expected);
    assert.deepEqual(r.journeys[4].subtests.map(({outcome}) => outcome), ['PASS','FAIL','PASS']);
    assert.equal(r.journeys[4].subtests[1].reason, 'product-fixture-failed');
    assert.equal(r.journeys[8].subtests[0].mode, 'stripe-test-mode-sandbox');
    assert.equal(r.journeys[8].subtests[1].outcome, 'NOT RUN');
});
test('rerunning the same occurrence runs no second adapter', async () => {
    const {args,calls,policy} = fixture();
    assert.equal((await exerciseScheduledContract(args)).admitted, true);
    const nextSha = 'b'.repeat(40);
    assert.deepEqual(await exerciseScheduledContract({ ...args, event: {...args.event, sha:nextSha},
        ...signs({...policy,sha:nextSha}), viewRelease:async () => ({served:nextSha,main:nextSha}) }),
    { admitted:false, reason:'occurrence-already-claimed-or-unavailable' });
    assert.deepEqual(calls, expected);
});
for (const [name, reason, edit] of [
    ['no policy', 'standing-policy-not-verified', ({args}) => { delete args.policyBytes; }],
    ['wrong pinned policy', 'standing-policy-not-verified', ({args}) => { args.pinnedPolicyDigest = '0'.repeat(64); }],
    ['authenticated bytes for a wrong policy', 'standing-policy-scope-mismatch', ({args,policy}) => Object.assign(args, signs({...policy,mode:'live'}))],
    ['unsupported required adapter', 'required-adapter-missing-or-unapproved', ({args}) => { delete args.registry['J1.e']; }],
    ['paid-live adapter', 'required-adapter-missing-or-unapproved', ({args}) => { args.registry.J2.mode = 'stripe-live'; }],
    ['paid-live excluded route', 'required-adapter-missing-or-unapproved', ({args}) => { args.registry['J9.b'] = args.registry.J2; }],
    ['stale served build', 'stale-or-unverified-release', ({args}) => { args.viewRelease = async () => ({served:'b'.repeat(40),main:sha}); }],
    ['manual dispatch', 'invalid-scheduled-occurrence', ({args}) => { args.event.name = 'workflow_dispatch'; }],
    ['rerun of a scheduled attempt', 'invalid-scheduled-occurrence', ({args}) => { args.event.attempt = 2; }],
]) test(name + ' never claims or executes', async () => {
    const f = fixture();
    edit(f);
    assert.deepEqual(await exerciseScheduledContract(f.args), {admitted:false, reason});
    assert.deepEqual(f.calls, []);
    assert.equal(f.claimed.size, 0);
});
test('unsafe teardown remains a hard stop rather than a product failure', async () => {
    const {args,calls} = fixture({failCleanup:'J5.b'});
    const r = await exerciseScheduledContract(args);
    assert.equal(r.stop, 'adapter-evidence-unverified');
    assert.equal(r.journeys[4].subtests[1].outcome, 'HOLD');
    assert.equal(r.journeys[4].subtests[2].outcome, 'NOT RUN');
    assert.equal(calls.at(-1), 'J5.b');
});
