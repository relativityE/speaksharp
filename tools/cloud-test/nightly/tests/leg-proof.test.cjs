'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { legProof, stripeProof } = require('../leg-proof.cjs');

const O = 'a'.repeat(40), S = 'b'.repeat(40), RUN = '48964884535';
const B = { runId: RUN, attempt: 1, orchestrationSha: O, servedSha: S };
const j = v => Buffer.from(JSON.stringify(v));

const fixtures = {
    ordinary: (o = {}) => ({ qualification: 'nightly-only', admitted: true, executed: true, cleanup: 'verified',
        identity: { ...B, dispatchId: 'J4.a' }, legs: { 'J4.a': 'FAIL' }, ...o }),
    coaching: (o = {}) => ({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD' }, binding: B, ...o }),
    trial: (o = {}) => ({ admitted: true, executed: true, stop: false, cleanupVerified: true, binding: B, rows: { crossing: 'FAIL' }, ...o }),
    sandbox: (schema, o = {}) => ({ schema, journey: 'conversion', release: O, stackRun: `billing-local-stack-${RUN}-1`, result: 'NOT_PROVEN',
        stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED', ...o }),
};
const ord = { ...B, dispatchId: 'J4.a' };
const J1 = { ...B, dispatchId: 'J1' };
const J1E = { ...B, dispatchId: 'J1.e' };
const sbx = { runId: RUN, attempt: 1, orchestrationSha: O, journey: 'conversion' };

test('a failed check with proven cleanup lets the next leg start, for every kind', () => {
    for (const [kind, binding, d] of [
        ['ordinary', ord, fixtures.ordinary()],
        ['coaching', J1, fixtures.coaching()],
        ['trial', J1E, fixtures.trial()],
        ['sandbox-billing', sbx, fixtures.sandbox('billing-local-stack-combined/v4')],
        ['sandbox-deletion', sbx, fixtures.sandbox('account-deletion-combined/v1')],
    ]) assert.equal(legProof({ kind, binding, testStep: 'failure', bytes: j(d) }).nextSafe, true, kind);
});

test('success is not a bypass: a passing step with missing or malformed proof stops the chain', () => {
    for (const bytes of [null, Buffer.alloc(0), Buffer.from('{'), Buffer.from('[]'), Buffer.alloc(9000, 32)])
        assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'success', bytes }).nextSafe, false);
});

test('a failure without cleanup proof stops the chain (this morning\'s J1 shape)', () => {
    const j1 = { admitted: true, executed: false, reason: 'coaching-launched-without-exact-proof', stop: true, binding: B };
    assert.deepEqual(legProof({ kind: 'coaching', binding: J1, testStep: 'failure', bytes: j(j1) }),
        { nextSafe: false, reason: 'disposition-not-bound-to-this-leg' });
    assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'failure',
        bytes: j(fixtures.coaching({ stop: true })) }).nextSafe, false);
    assert.equal(legProof({ kind: 'ordinary', binding: ord, testStep: 'failure',
        bytes: j(fixtures.ordinary({ cleanup: 'unverified' })) }).nextSafe, false);
    assert.equal(legProof({ kind: 'trial', binding: J1E, testStep: 'failure',
        bytes: j(fixtures.trial({ cleanupVerified: false, stop: true })) }).nextSafe, false);
    assert.equal(legProof({ kind: 'sandbox-billing', binding: sbx, testStep: 'failure',
        bytes: j(fixtures.sandbox('billing-local-stack-combined/v4', { stripeFixturesRemoved: 'FAILED' })) }).nextSafe, false);
});

test('proof from another run, attempt, build or leg never counts', () => {
    const other = { ...B, runId: '1' };
    assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'success', bytes: j(fixtures.coaching({ binding: other })) }).nextSafe, false);
    assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'success', bytes: j(fixtures.coaching({ binding: { ...B, servedSha: O } })) }).nextSafe, false);
    assert.equal(legProof({ kind: 'ordinary', binding: { ...ord, dispatchId: 'J4.b' }, testStep: 'success', bytes: j(fixtures.ordinary()) }).nextSafe, false);
    assert.equal(legProof({ kind: 'sandbox-billing', binding: sbx, testStep: 'success',
        bytes: j(fixtures.sandbox('account-deletion-combined/v1')) }).nextSafe, false, 'wrong receipt schema');
    assert.equal(legProof({ kind: 'sandbox-billing', binding: sbx, testStep: 'success',
        bytes: j(fixtures.sandbox('billing-local-stack-combined/v4', { stackRun: `billing-local-stack-${RUN}-2` })) }).nextSafe, false);
    assert.equal(legProof({ kind: 'coaching', binding: { ...J1, attempt: 2 }, testStep: 'success', bytes: j(fixtures.coaching()) }).nextSafe, false);
    assert.equal(legProof({ kind: 'mystery', binding: B, testStep: 'success', bytes: j(fixtures.coaching()) }).nextSafe, false);
});

test('Sam safeguard: empty, partial or wrong-leg evidence never lets the next leg start', () => {
    const no = (kind, binding, d) => assert.equal(legProof({ kind, binding, testStep: 'failure', bytes: j(d) }).nextSafe, false);
    // empty: no legs reported
    no('coaching', J1, fixtures.coaching({ executedLegs: [] }));
    no('coaching', J1, fixtures.coaching({ executedLegs: undefined }));
    no('ordinary', ord, fixtures.ordinary({ legs: {} }));
    no('trial', J1E, fixtures.trial({ rows: undefined }));
    // partial: one resource's teardown unknown
    for (const k of ['stackStopped', 'stackDestroyed', 'stripeFixturesRemoved'])
        no('sandbox-billing', sbx, fixtures.sandbox('billing-local-stack-combined/v4', { [k]: undefined }));
    // wrong leg: another dispatch's legs, a duplicated leg, no dispatch, or another sandbox journey
    no('coaching', J1, fixtures.coaching({ executedLegs: ['J3.a'] }));
    no('coaching', J1, fixtures.coaching({ executedLegs: ['J1.a', 'J1.a'] }));
    no('coaching', { ...B, dispatchId: 'J8' }, fixtures.coaching());
    no('coaching', B, fixtures.coaching());
    no('ordinary', ord, fixtures.ordinary({ legs: { 'J4.b': 'FAIL' } }));
    no('sandbox-billing', { ...sbx, journey: 'paid_account_kept' }, fixtures.sandbox('billing-local-stack-combined/v4'));
});

test('Sam finding: a same-dispatch PARTIAL leg set never proves cleanup; coverage must be exact', () => {
    const no = (kind, binding, d) => assert.equal(legProof({ kind, binding, testStep: 'failure', bytes: j(d) }).nextSafe, false);
    const all = { 'J1.a': 'FAIL', 'J1.b': 'HOLD' };
    // J1 owns J1.a and J1.b (G10: J1.c and J1.d are their own dispatches): reporting only some is partial coverage, even with
    // stop:false, and claiming a leg it no longer owns is not exact coverage either.
    no('coaching', J1, fixtures.coaching({ legs: { 'J1.a': 'FAIL' } }));
    no('coaching', J1, fixtures.coaching({ legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD', 'J1.c': 'HOLD' } }));
    no('coaching', J1, fixtures.coaching({ legs: { ...all, 'J1.d': 'HOLD' } }));
    no('coaching', J1, fixtures.coaching({ legs: { ...all, 'J3.a': 'HOLD' } }));
    no('coaching', J1, fixtures.coaching({ legs: all, executedLegs: ['J1.a', 'J3.a'] }));
    no('coaching', { ...B, dispatchId: 'J8' }, fixtures.coaching({ legs: { 'J8.a': 'FAIL', 'J8.b': 'HOLD' }, executedLegs: ['J8.a'] }));
    // exact coverage passes, whichever subset of legs produced a verdict
    assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'failure',
        bytes: j(fixtures.coaching({ legs: all, executedLegs: ['J1.a'] })) }).nextSafe, true);
    assert.equal(legProof({ kind: 'coaching', binding: { ...B, dispatchId: 'J8' }, testStep: 'failure',
        bytes: j(fixtures.coaching({ legs: { 'J8.a': 'FAIL', 'J8.b': 'HOLD', 'J8.c': 'HOLD' }, executedLegs: ['J8.a'] })) }).nextSafe, true);
});

test('a credentialed step that never started created nothing; a cancelled one is unknown', () => {
    assert.deepEqual(legProof({ kind: 'coaching', binding: J1, testStep: 'skipped', bytes: null }),
        { nextSafe: true, reason: 'credentialed-step-not-started' });
    assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'cancelled', bytes: j(fixtures.coaching()) }).nextSafe, false);
    assert.equal(legProof({ kind: 'coaching', binding: { ...J1, runId: 'x' }, testStep: 'skipped', bytes: null }).nextSafe, false);
});

test('the CLI writes next_safe to GITHUB_OUTPUT and never fails the job', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'next-safe-'));
    try {
        const disposition = path.join(dir, 'd.json'), out = path.join(dir, 'out');
        fs.writeFileSync(disposition, JSON.stringify(fixtures.coaching()));
        const env = { PATH: process.env.PATH, GITHUB_OUTPUT: out, GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1',
            NIGHTLY_ORCHESTRATION_SHA: O, NIGHTLY_SERVED_SHA: S, NIGHTLY_COACHING_DISPATCH: 'J1' };
        const cli = path.join(__dirname, '..', 'next-safe-cli.cjs');
        execFileSync(process.execPath, [cli, 'coaching', disposition, 'failure'], { env });
        assert.equal(fs.readFileSync(out, 'utf8'), 'next_safe=true\nnext_safe_reason=run-owned-cleanup-verified\n');
        fs.writeFileSync(out, '');
        execFileSync(process.execPath, [cli, 'coaching', path.join(dir, 'missing.json'), 'success'], { env });
        assert.match(fs.readFileSync(out, 'utf8'), /^next_safe=false\n/);
        fs.writeFileSync(out, '');
        execFileSync(process.execPath, [cli, 'coaching', disposition, 'success'], { env: { ...env, GITHUB_RUN_ATTEMPT: '2' } });
        assert.match(fs.readFileSync(out, 'utf8'), /^next_safe=false\n/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


// G8 (NOT-RUN-GATES.md): a coaching refusal before any reservation or launch created nothing, so it never stops the next leg.
// Only the producer's explicit pre-launch marker counts, bound to this exact run; a refusal after reservation stays unsafe.
test('G8: a bound coaching refusal before launch is no-effects; unbound, unmarked or post-reservation refusals stay unsafe', () => {
    const early = { admitted: false, executed: false, qualification: 'nightly-only', reason: 'coaching-run-grant-unverified',
        refusedBeforeLaunch: true, binding: B };
    for (const testStep of ['failure', 'success'])
        assert.deepEqual(legProof({ kind: 'coaching', binding: J1, testStep, bytes: j(early) }),
            { nextSafe: true, reason: 'refused-before-launch' }, testStep);
    // The J8 parent CLI's own refusal shape (stop:true) is the same pre-launch fact.
    assert.equal(legProof({ kind: 'coaching', binding: { ...B, dispatchId: 'J8' }, testStep: 'failure',
        bytes: j({ ...early, stop: true, reason: 'j8-served-build-unverified' }) }).nextSafe, true);
    const unsafe = [
        { ...early, refusedBeforeLaunch: undefined },            // no marker: unknown means stop
        { ...early, binding: undefined },                         // unbound
        { ...early, binding: { ...B, runId: '1' } },              // another run
        { ...early, binding: { ...B, servedSha: O } },            // another build
        { ...early, admitted: true, stop: true },                 // reservation taken (the catch after reserve)
        { ...early, executed: true },                             // contradicts itself
        { ...early, refusedBeforeLaunch: 'true' },                // not the literal marker
    ];
    for (const d of unsafe) assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'failure', bytes: j(d) }).nextSafe,
        false, JSON.stringify(d));
    // A cancelled step is never trusted, marker or not; and the marker means nothing for any other kind.
    assert.equal(legProof({ kind: 'coaching', binding: J1, testStep: 'cancelled', bytes: j(early) }).nextSafe, false);
    for (const [kind, binding] of [['ordinary', ord], ['trial', J1E]])
        assert.equal(legProof({ kind, binding, testStep: 'failure', bytes: j({ ...early, identity: { ...ord } }) }).nextSafe, false, kind);
});

// G5 (review: a verified local stack failure can be separated from real Stripe residue if the proof is explicit and exact).
test('G5: stripeProof reads only the shared Stripe account: stack unproven but residue check passed is clean; residue, unbound or unknown is not', () => {
    const del = { runId: RUN, attempt: 1, orchestrationSha: O };
    const at = (kind, binding, d, testStep = 'failure') => stripeProof({ kind, binding, testStep, bytes: d === null ? null : j(d) });
    const deletion = (o) => fixtures.sandbox('account-deletion-combined/v1', o);
    const billing = (o) => fixtures.sandbox('billing-local-stack-combined/v4', o);
    // The #29 shape: no stack, stop passed, destruction not proven, the account-wide residue check passed.
    assert.deepEqual(at('sandbox-deletion', del, deletion({ stackDestroyed: 'NOT_PROVEN' })), { stripeClean: true, reason: 'stripe-fixtures-removed' });
    assert.deepEqual(at('sandbox-deletion', del, deletion({ stackStopped: 'NOT_PROVEN', stackDestroyed: 'NOT_PROVEN' })).stripeClean, true);
    assert.equal(legProof({ kind: 'sandbox-deletion', binding: del, testStep: 'failure', bytes: j(deletion({ stackDestroyed: 'NOT_PROVEN' })) }).nextSafe,
        false, 'the leg\'s own teardown proof is unchanged');
    assert.deepEqual(at('sandbox-billing', sbx, billing({ stackDestroyed: 'NOT_PROVEN' })), { stripeClean: true, reason: 'stripe-fixtures-removed' });
    // The stack step never started: only GET checks ran, nothing was created. That proves no NEW effects only: the shared
    // account is clean only when the leg's own account-wide precheck succeeded (review, #2312: a skipped start is not a clean
    // account). A failed precheck is the dirty-account or credential refusal; skipped or unknown is not a precheck at all.
    const skipped = (kind, binding, stripeCheck) => stripeProof({ kind, binding, testStep: 'skipped', bytes: null, stripeCheck });
    for (const [kind, b] of [['sandbox-deletion', del], ['sandbox-billing', sbx]]) {
        assert.deepEqual(skipped(kind, b, 'success'), { stripeClean: true, reason: 'stripe-precheck-clean-nothing-started' });
        for (const check of ['failure', 'skipped', 'cancelled', '', undefined, 'true'])
            assert.deepEqual(skipped(kind, b, check), { stripeClean: false, reason: 'stripe-precheck-not-clean' }, `${kind} precheck ${check}`);
    }
    assert.deepEqual(at('sandbox-deletion', del, null, 'skipped'), { stripeClean: false, reason: 'stripe-precheck-not-clean' },
        'a skipped start with no precheck outcome is never clean');
    // Real residue, or anything not exactly bound to this run, is not clean.
    assert.deepEqual(at('sandbox-deletion', del, deletion({ stripeFixturesRemoved: 'NOT_PROVEN' })), { stripeClean: false, reason: 'stripe-residue-unproven' });
    for (const d of [deletion({ stackRun: 'billing-local-stack-1-1' }), deletion({ release: S }), deletion({ schema: 'billing-local-stack-combined/v4' })])
        assert.deepEqual(at('sandbox-deletion', del, d), { stripeClean: false, reason: 'disposition-not-bound-to-this-leg' });
    assert.equal(at('sandbox-billing', sbx, billing({ journey: 'paid_account_kept' })).stripeClean, false);
    assert.equal(at('sandbox-billing', { ...sbx, journey: undefined }, billing()).stripeClean, false);
    assert.deepEqual(at('sandbox-deletion', del, deletion(), 'cancelled'), { stripeClean: false, reason: 'test-step-cancelled' });
    assert.equal(stripeProof({ kind: 'sandbox-deletion', binding: del, testStep: 'failure', bytes: Buffer.from('{') }).stripeClean, false);
    assert.equal(stripeProof({ kind: 'sandbox-deletion', binding: del, testStep: 'failure', bytes: null }).stripeClean, false);
    assert.equal(stripeProof({ kind: 'sandbox-deletion', binding: { ...del, attempt: 2 }, testStep: 'skipped', bytes: null, stripeCheck: 'success' }).stripeClean, false);
    // Production kinds have no Stripe proof at all.
    assert.equal(stripeProof({ kind: 'ordinary', binding: ord, testStep: 'failure', bytes: j(fixtures.ordinary()) }), null);
});

test('G5: the CLI writes stripe_clean beside next_safe for a Stripe-lane leg, and nothing extra for a production leg', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'next-safe-g5-'));
    try {
        const disposition = path.join(dir, 'd.json'), out = path.join(dir, 'out');
        fs.writeFileSync(disposition, JSON.stringify(fixtures.sandbox('account-deletion-combined/v1', { stackDestroyed: 'NOT_PROVEN' })));
        const env = { PATH: process.env.PATH, GITHUB_OUTPUT: out, GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1', NIGHTLY_ORCHESTRATION_SHA: O };
        const cli = path.join(__dirname, '..', 'next-safe-cli.cjs');
        execFileSync(process.execPath, [cli, 'sandbox-deletion', disposition, 'failure'], { env });
        assert.equal(fs.readFileSync(out, 'utf8'), 'next_safe=false\nnext_safe_reason=sandbox-teardown-unverified\n' +
            'stripe_clean=true\nstripe_clean_reason=stripe-fixtures-removed\n');
        fs.writeFileSync(out, '');
        execFileSync(process.execPath, [cli, 'sandbox-deletion', path.join(dir, 'missing.json'), 'failure'], { env });
        assert.match(fs.readFileSync(out, 'utf8'), /\nstripe_clean=false\nstripe_clean_reason=disposition-missing-or-malformed\n$/);
        fs.writeFileSync(out, '');
        fs.writeFileSync(disposition, JSON.stringify(fixtures.ordinary()));
        execFileSync(process.execPath, [cli, 'ordinary', disposition, 'failure'], { env: { ...env, NIGHTLY_SERVED_SHA: S, NIGHTLY_JOURNEY_DISPATCH: 'J4.a' } });
        assert.equal(fs.readFileSync(out, 'utf8'), 'next_safe=true\nnext_safe_reason=run-owned-cleanup-verified\n');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
