'use strict';
// The two release policies a nightly run can be bound to. Strict release needs the served build and main to be the
// release; a trusted nightly needs only the served build, because main may move on while the nightly runs. The
// nightly kickoff trusts the served build only on an explicit, matching SERVED answer.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { NIGHTLY, STRICT, preflightMatches, trustedNightlyKickoff } = require('../release-binding-policy.cjs');

const R = 'a'.repeat(40), MAIN = 'b'.repeat(40), OTHER = 'c'.repeat(40), ORCH = 'd'.repeat(40);

test('the policy names are the two the callers compare against', () => {
    assert.equal(STRICT, 'strict-release');
    assert.equal(NIGHTLY, 'trusted-nightly');
    assert.notEqual(STRICT, NIGHTLY);
});

test('strict release needs both the served build and main to be the release', () => {
    assert.equal(preflightMatches(STRICT, { served: R, main: R }, R), true);
    assert.equal(preflightMatches(STRICT, { served: R, main: MAIN }, R), false);
    assert.equal(preflightMatches(STRICT, { served: OTHER, main: R }, R), false);
    assert.equal(preflightMatches(STRICT, { served: R }, R), false);
});

test('a trusted nightly needs the served build to be the release, whatever main is', () => {
    assert.equal(preflightMatches(NIGHTLY, { served: R, main: R }, R), true);
    assert.equal(preflightMatches(NIGHTLY, { served: R, main: MAIN }, R), true);
    assert.equal(preflightMatches(NIGHTLY, { served: R }, R), true);
    assert.equal(preflightMatches(NIGHTLY, { served: OTHER, main: R }, R), false);
    assert.equal(preflightMatches(NIGHTLY, { served: R.toUpperCase(), main: R }, R), false);
});

test('a missing preflight never matches, under either policy', () => {
    for (const policy of [STRICT, NIGHTLY])
        for (const preflight of [undefined, null, {}])
            assert.equal(preflightMatches(policy, preflight, R), false, `${policy} ${JSON.stringify(preflight)}`);
});

test('an unknown policy is held to the strict rule', () => {
    for (const policy of [undefined, '', 'nightly', 'TRUSTED-NIGHTLY']) {
        assert.equal(preflightMatches(policy, { served: R, main: MAIN }, R), false, String(policy));
        assert.equal(preflightMatches(policy, { served: R, main: R }, R), true, String(policy));
    }
});

test('the nightly kickoff trusts an allowed, SERVED answer for exactly this release', async () => {
    let calls = 0;
    const discover = async () => { calls += 1; return { allowed: true, state: 'SERVED', releaseSha: R }; };
    assert.equal(await trustedNightlyKickoff({ discover, releaseSha: R, orchestrationSha: ORCH }), true);
    assert.equal(calls, 1);
    // A synchronous answer is trusted the same way.
    assert.equal(await trustedNightlyKickoff({ discover: () => ({ allowed: true, state: 'SERVED', releaseSha: R }),
        releaseSha: R, orchestrationSha: R }), true);
});

test('a malformed release or orchestration sha is refused before discovery is asked', async () => {
    let calls = 0;
    const discover = async () => { calls += 1; return { allowed: true, state: 'SERVED', releaseSha: R }; };
    for (const shas of [
        { releaseSha: undefined, orchestrationSha: ORCH }, { releaseSha: R.toUpperCase(), orchestrationSha: ORCH },
        { releaseSha: R.slice(1), orchestrationSha: ORCH }, { releaseSha: `${R}\n`, orchestrationSha: ORCH },
        { releaseSha: R, orchestrationSha: undefined }, { releaseSha: R, orchestrationSha: 'main' },
        { releaseSha: R, orchestrationSha: `${ORCH}0` },
    ]) assert.equal(await trustedNightlyKickoff({ discover, ...shas }), false, JSON.stringify(shas));
    assert.equal(calls, 0);
});

test('without a discovery function the kickoff is refused', async () => {
    for (const discover of [undefined, null, { allowed: true, state: 'SERVED', releaseSha: R }, 'discover'])
        assert.equal(await trustedNightlyKickoff({ discover, releaseSha: R, orchestrationSha: ORCH }), false);
});

test('a discovery that throws or rejects refuses the kickoff instead of failing it open', async () => {
    assert.equal(await trustedNightlyKickoff({ discover: () => { throw new Error('network'); }, releaseSha: R, orchestrationSha: ORCH }), false);
    assert.equal(await trustedNightlyKickoff({ discover: async () => { throw new Error('timeout'); }, releaseSha: R, orchestrationSha: ORCH }), false);
});

test('anything short of an explicit allowed, SERVED answer for this release is refused', async () => {
    const ok = { allowed: true, state: 'SERVED', releaseSha: R };
    for (const answer of [
        undefined, null, {}, { ...ok, allowed: false }, { ...ok, allowed: 'true' }, { ...ok, allowed: 1 }, { ...ok, allowed: undefined },
        { ...ok, state: 'UNVERIFIED' }, { ...ok, state: 'served' }, { ...ok, state: undefined },
        { ...ok, releaseSha: OTHER }, { ...ok, releaseSha: R.toUpperCase() }, { ...ok, releaseSha: undefined },
    ]) {
        const result = await trustedNightlyKickoff({ discover: async () => answer, releaseSha: R, orchestrationSha: ORCH });
        assert.equal(result, false, JSON.stringify(answer));
    }
});
