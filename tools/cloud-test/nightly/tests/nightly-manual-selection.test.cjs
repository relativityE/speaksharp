"use strict";
// Sam 12-17 (option B): a subset is authorized only by a reviewed, pinned one-run approval (nightly-manual-once/v2), and
// the issuer plans exactly that, intersected with the reviewed standing nightly legs. Dispatch inputs are requests only.
// A schedule run and a v1 approval stay the full nightly.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { FILES, buildNightlyAuthorityFiles } = require('../make-nightly-authority-files.cjs');
const { verifyManualOccurrence, manualSelection } = require('../manual-occurrence.cjs');
const { nightlyPlan } = require('../prepare-hosted-browser-admission.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');

const sha = (c) => c.repeat(40);
const hash = (b) => createHash('sha256').update(b).digest('hex');
const repo = 'relativityE/speaksharp';
const workflow = '.github/workflows/nightly-node.yml';
const base = (selection = null) => ({
    reviewedSource: { servedSha: sha('a'), sourceSha: sha('b'), gitDiffSha256: 'c'.repeat(64) },
    orchestrationSha: sha('d'), stateRoot: sha('e'), domain: 'fixture.example.test', actorId: 37, nonce: 'f'.repeat(64),
    notBefore: '2026-12-15T03:10:00Z', notAfter: '2026-12-15T04:10:00Z', selection,
});
const run = { id: 4242, run_attempt: 1, event: 'workflow_dispatch', status: 'in_progress', head_branch: 'main', head_sha: sha('d'),
    path: workflow, repository: { full_name: repo }, head_repository: { full_name: repo }, actor: { id: 37 }, triggering_actor: { id: 37 },
    created_at: '2026-12-15T03:12:00Z' };
const binding = { repo, workflow, ref: 'refs/heads/main', refProtected: true, attempt: 1, runId: '4242', checkoutSha: sha('d'), servedSha: sha('a') };
const inputs = { mode: 'full-once', approval_nonce: 'f'.repeat(64), expected_release_sha: sha('a') };
function admit(bytes) {
    return verifyManualOccurrence({ run, inputs, binding, bytes, digest: hash(bytes), now: Date.parse('2026-12-15T03:13:00Z') });
}
const J4A = { request: { mode: 'custom', ids: ['J4.a'] }, authorized: ['J4.a'] };

test('v2 approval: the pinned selection reaches the issuer, which plans exactly J4.a on ordinary-j4-a', () => {
    const built = buildNightlyAuthorityFiles(base(J4A));
    const bytes = built.files.get(FILES.manual);
    assert.equal(JSON.parse(bytes).schema, 'nightly-manual-once/v2');
    const r = admit(bytes);
    assert.equal(r.admitted, true, r.reason);
    assert.deepEqual(manualSelection(r.occurrence), { request: J4A.request, authorized: ['J4.a'] });
    const plan = nightlyPlan(r.occurrence, sha('a'));
    assert.equal(plan.admitted, true, plan.reason);
    assert.equal(plan.plan.scope, 'subset');
    assert.deepEqual(plan.plan.legs, ['J4.a']);
    assert.deepEqual(plan.plan.runs.map(x => x.job), ['ordinary-j4-a']);
    assert.equal(plan.plan.run.runId, '4242');
    assert.equal(plan.plan.run.sourceSha, sha('d'));
});

test('v1 approval and the schedule stay the full nightly', () => {
    const r = admit(buildNightlyAuthorityFiles(base()).files.get(FILES.manual));
    assert.equal(r.admitted, true, r.reason);
    assert.equal(manualSelection(r.occurrence), null);
    const full = nightlyPlan(r.occurrence, sha('a'));
    assert.equal(full.plan.scope, 'full');
    assert.deepEqual([...full.plan.legs].sort(), [...REQUIRED].sort());
    const sched = nightlyPlan({ name: 'schedule', runId: '9', attempt: 1, sha: sha('d') }, sha('a'));
    assert.equal(sched.plan.scope, 'full');
});

test('authority is the pinned approval intersected with the reviewed legs; requests never widen it', () => {
    // Selection beyond its own pinned authority: refused before any reservation.
    const wider = admit(buildNightlyAuthorityFiles(base({ request: { mode: 'custom', ids: ['J4.a', 'J6'] }, authorized: ['J4.a'] }))
        .files.get(FILES.manual));
    assert.equal(wider.admitted, true);
    assert.equal(nightlyPlan(wider.occurrence, sha('a')).reason, 'nightly-plan-plan-scope-not-authorized');
    // A leg outside the reviewed standing set cannot be authorized by the approval either.
    const outside = admit(buildNightlyAuthorityFiles(base({ request: { mode: 'custom', ids: ['J4.a'] }, authorized: ['J4.a', 'J9.b'] }))
        .files.get(FILES.manual));
    assert.equal(nightlyPlan(outside.occurrence, sha('a')).plan.legs.includes('J9.b'), false);
    // A prerequisite (J7.d's runner also runs J1.f, which needs J1.e) must be authorized too: never added silently.
    const prereq = admit(buildNightlyAuthorityFiles(base({ request: { mode: 'custom', ids: ['J7.d'] }, authorized: ['J7.d'] }))
        .files.get(FILES.manual));
    assert.equal(nightlyPlan(prereq.occurrence, sha('a')).reason, 'nightly-plan-plan-scope-not-authorized');
    // An occurrence the verifier did not issue carries no selection: refused, never planned as full.
    assert.equal(nightlyPlan({ ...wider.occurrence }, sha('a')).reason, 'nightly-plan-selection-unverified');
    assert.equal(nightlyPlan({ name: 'repository_dispatch', runId: '9', attempt: 1, sha: sha('d') }, sha('a')).reason,
        'nightly-plan-occurrence-unknown');
});

test('a malformed v2 approval is refused by the verifier (no partial or default selection)', () => {
    const good = JSON.parse(buildNightlyAuthorityFiles(base(J4A)).files.get(FILES.manual));
    for (const bad of [{ ...good, selection: { mode: 'everything' } }, { ...good, authorizedLegs: [] },
        { ...good, authorizedLegs: ['J4.a', 'J4.a'] }, { ...good, authorizedLegs: ['not-a-leg'] }, { ...good, extra: 1 },
        (({ selection, ...rest }) => rest)(good), { ...good, schema: 'nightly-manual-once/v1' }]) {
        assert.equal(admit(Buffer.from(JSON.stringify(bad))).admitted, false, JSON.stringify(bad).slice(0, 80));
    }
    assert.throws(() => buildNightlyAuthorityFiles(base({ request: { mode: 'custom', ids: ['J4.a'] }, authorized: [] })), /selection-invalid/);
});
